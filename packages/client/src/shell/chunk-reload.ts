/**
 * After a deploy, an open tab still asks for the old build's chunks, which
 * are gone (404). A failed module import reloads the page, so the tab picks
 * up the new build. At most once per 30 s per tab: a second failure inside
 * that window is a real error and reaches the error boundary. While the
 * server is away (a deploy's restart, CB-108) the import fails too: the
 * reload waits for it to answer, so the tab never lands on the proxy's
 * error page. While the page is being left, a failed import says nothing
 * (the browser cancels it), and a reload would cancel the leaving: it waits
 * until the page turns out to stay (StartCheck.tsx, `__socioWhenStaying`),
 * and then for the server.
 */
import { waitForServer } from './reconnect';

/** `sessionStorage` key: when this tab last reloaded for a failed import. */
export const CHUNK_RELOAD_KEY = 'socio:chunk-reload-at';
export const CHUNK_RELOAD_WINDOW_MS = 30_000;
const HEALTH_LIMIT_MS = 5_000;

const staying = () => new Promise<void>((resolve) => (window.__socioWhenStaying ?? ((work) => work()))(resolve));
const isLeaving = () => !!window.__socioLeaving?.();

/** Until the page stays and the server has answered since: only then does a reload help. */
async function untilUp() {
    do {
        await staying();
        // A request that hangs counts as no answer, so the next one can find the server back.
        await waitForServer({
            request: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(HEALTH_LIMIT_MS) }),
        });
    } while (isLeaving());
}

let reloadedAt = -Infinity;
/** Reloads now. Two at the same moment (a lost import and React Router's) are one. */
function reload() {
    if (performance.now() - reloadedAt > 1_000) {
        reloadedAt = performance.now();
        location.reload();
    }
}

/** Reloads the page once the server is up (`waitForServer`), and never while it is being left. */
export const reloadWhenUp = () => void untilUp().then(reload);

/** Whether this tab may reload for a lost file: not in the last 30 s, and not without storage to note it in. */
function mayReload() {
    try {
        // Reading `sessionStorage` itself throws where storage is blocked.
        const since = Date.now() - Number(sessionStorage.getItem(CHUNK_RELOAD_KEY));
        return since < 0 || since >= CHUNK_RELOAD_WINDOW_MS;
    } catch {
        return false;
    }
}

let underway: Promise<boolean> | undefined;
/**
 * Reloads (`go`) once the page stays and the server is up, unless this tab
 * already did in the last 30 s. Resolves to whether it reloaded; several
 * calls at a time share one reload. The mark is set right before it, so a
 * page that is left meanwhile doesn't use it up for the next one. Without
 * storage (blocked or full), it never reloads: the guard against a reload
 * loop can't be kept.
 */
export function reloadOnce(go: () => void = reload): Promise<boolean> {
    underway ??= (async () => {
        await staying();
        if (!mayReload()) {
            return false;
        }
        await untilUp();
        try {
            sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
        } catch {
            return false;
        }
        go();
        return true;
    })().finally(() => {
        underway = undefined;
    });
    return underway;
}

/** Never settles: what an import returns while the page reloads. */
const reloading = <T>() => new Promise<T>(() => {});

/**
 * Wraps a module import: a failed import reloads the page once (`go`) and
 * then never settles, so no error screen flashes before the reload. When
 * Vite's preload handler already started the reload (below), the import
 * resolves to `undefined`; that waits for the reload too. When there is no
 * reload after all, it throws.
 */
export async function importOrReload<T>(load: () => Promise<T>, go?: () => void): Promise<T> {
    let module: T | undefined;
    let failure: unknown = new TypeError('A file of the app was lost');
    try {
        module = await load();
    } catch (error) {
        failure = error;
    }
    if (module !== undefined && module !== null) {
        return module;
    }
    if (await reloadOnce(go)) {
        return reloading<T>();
    }
    throw failure;
}

/**
 * Vite dispatches a cancelable `vite:preloadError` when a dynamic import
 * (a lazy route, the editor, the chat) or its CSS fails to load. This
 * reloads once on it; canceling it makes the import resolve to `undefined`
 * instead of throwing. A second failure inside the window is left to throw.
 *
 * React Router reloads at once, by itself, when a route's file is lost. On a
 * page that is being left, that is stopped here, and done once the page
 * stays and the server is up.
 */
export function installChunkReload(go?: () => void): () => void {
    const onError = (event: Event) => {
        if (underway || isLeaving() || mayReload()) {
            event.preventDefault();
            void reloadOnce(go);
        }
    };
    let owed = false;
    const onNavigate = (event: NavigateEvent) => {
        if (event.navigationType !== 'reload' || event.userInitiated || !event.cancelable || !isLeaving()) {
            return;
        }
        event.preventDefault();
        if (!owed) {
            owed = true;
            void untilUp().then(() => {
                owed = false;
                (go ?? reload)();
            });
        }
    };
    const { navigation } = window as { navigation?: Navigation };
    window.addEventListener('vite:preloadError', onError);
    navigation?.addEventListener('navigate', onNavigate);
    return () => {
        window.removeEventListener('vite:preloadError', onError);
        navigation?.removeEventListener('navigate', onNavigate);
    };
}

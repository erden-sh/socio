/**
 * After a deploy, an open tab still asks for the old build's chunks, which
 * are gone (404). A failed module import reloads the page, so the tab picks
 * up the new build: once the server is up (a deploy's restart, CB-108), at
 * most once per 30 s per tab, and never while the page is being left. The
 * path to that reload is `recover` in start-check.js, which is in the page
 * before any of this; here are the app's ways into it.
 */

/** `sessionStorage` key: when this tab last reloaded for a lost file. */
export const CHUNK_RELOAD_KEY = 'socio:chunk-reload-at';
export const CHUNK_RELOAD_WINDOW_MS = 30_000;

/** Reloads at once, for a reason of its own: someone pressed a button, or a page must be asked for again. */
export const reloadNow = () => (window.__socioReload ? window.__socioReload.now() : location.reload());

/** Reloads the page once the server is up, and never while it is being left. */
export const reloadWhenUp = () => (window.__socioReload ? window.__socioReload.whenUp() : location.reload());

/**
 * Wraps a module import: a failed import reloads the page, and stays pending
 * until then, so no error screen flashes before the reload. When it doesn't
 * come to a reload, the import fails.
 */
export async function importOrReload<T>(load: () => Promise<T>): Promise<T> {
    try {
        return await load();
    } catch (error) {
        await window.__socioReload?.recover();
        throw error;
    }
}

/**
 * The imports that `importOrReload` doesn't wrap (a library's own), and
 * React Router's reload.
 *
 * Vite dispatches `vite:preloadError` when a dynamic import or its CSS fails
 * to load. The import fails for its caller as well.
 *
 * React Router reloads at once, by itself, when a route's file is lost. The
 * browser's Navigation API can stop that, so it takes the same path; without
 * a reload, the page says so, until someone goes to another page. In
 * development (`dev`), Vite and React Router reload for a changed file.
 */
export function installChunkReload(dev = import.meta.env.DEV): () => void {
    const onError = () => void window.__socioReload?.recover();
    const onNavigate = (event: NavigateEvent) => {
        const page = window.__socioReload;
        if (event.navigationType !== 'reload') {
            page?.hide();
            return;
        }
        const stops = !event.userInitiated && event.cancelable && (!dev || page?.leaving());
        if (page && stops && !page.reloading()) {
            event.preventDefault();
            void page.recover().then(page.say);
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

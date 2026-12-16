/**
 * Iframe bridge client. The message schema lives in Socio's
 * `packages/shared/src/plugins/plugins.ts` (`parseHostToPlugin`, `bridgeOrigin`). This file
 * only mounts it: ready, theme and palette, open, deep links (route, navigate and
 * go-to, CB-446), and workspace data for the person (query, CB-452).
 */
import {
    PLUGIN_QUERY_BRIDGE_CODES,
    PLUGIN_QUERY_ID,
    PLUGIN_QUERY_MAX_BYTES,
    PLUGIN_QUERY_MAX_IN_FLIGHT,
    bridgeOrigin,
    parseHostToPlugin,
    pluginRoute,
    pluginRouteFromString,
    pluginRouteString,
    type PluginRoute,
    type PluginSettingsPath,
} from '@socio/shared/plugins/plugins';
import type { ThemeId } from '@socio/shared/settings/appearance';

const PARENT_META = 'socio-parent';

export function pluginParentOrigin() {
    if (typeof document === 'undefined') {
        return undefined;
    }
    return bridgeOrigin(document.querySelector(`meta[name="${PARENT_META}"]`)?.getAttribute('content') ?? '');
}

export function applyPluginTheme(theme: 'light' | 'dark') {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.style.colorScheme = theme;
}

/**
 * The workspace's palette on `<html data-theme>`, as the workspace's own
 * page carries it, so a plugin built on the client's `globals.css` takes
 * the same colors. The `dark` class stays `applyPluginTheme`'s.
 */
export function applyPluginPalette(themeId: ThemeId) {
    document.documentElement.dataset.theme = themeId;
}

/** Post `{ v: 1, source: 'socio-plugin', ... }` to the host. False when not embedded. */
export function postToPluginHost(
    message:
        | { type: 'ready' }
        | { type: 'resize'; height: number }
        | { type: 'open'; url: string }
        | { type: 'embed-refused' }
        | ({ type: 'route' } & PluginRoute)
        | { type: 'navigate'; path: string; replace: boolean }
        | { type: 'query'; id: string; body: Record<string, unknown> }
        | { type: 'open-settings'; path: PluginSettingsPath },
) {
    const parentOrigin = pluginParentOrigin();
    if (!parentOrigin || window.parent === window) {
        return false;
    }
    window.parent.postMessage({ v: 1, source: 'socio-plugin' as const, ...message }, parentOrigin);
    return true;
}

/**
 * Ask the host to open `url` in a new tab. Returns true when the message
 * was sent, so the caller can cancel the anchor's own navigation. Returns
 * false when the page is not inside the host iframe. The host opens a link
 * the manifest's `bridge.open` lists at once; with `bridge.openAnyHttps`,
 * any other https link after the person confirms it in the workspace's own
 * dialog; anything else (another scheme, or no declaration) not at all.
 * The host never answers, so a sent message isn't an opened tab.
 */
export function openInHost(url: string) {
    return postToPluginHost({ type: 'open', url });
}

/**
 * Ask the workspace to show one of its own settings pages in the same tab
 * (`PLUGIN_SETTINGS_PATHS`: `/settings/coding`, `/settings/inference`,
 * `/settings/operator`). The workspace always goes there (its own page
 * decides access, so the plugin learns nothing of it), and never answers. False when the page is not inside the
 * host iframe.
 */
export function openWorkspaceSettings(path: PluginSettingsPath) {
    return postToPluginHost({ type: 'open-settings', path });
}

/**
 * Ask the host to show `path` (`/path?query#hash`, the app's own) in its
 * address bar, for an app whose own URL doesn't change (a memory router).
 * An app whose URL does change needs nothing: `installPluginBridge`
 * reports every move (`route`). `replace` replaces the host's history
 * entry instead of adding one. Returns false when not embedded or the path
 * is refused (see `pluginRoutePath`).
 */
export function navigateInHost(path: string, options: { replace?: boolean } = {}) {
    const route = pluginRouteFromString(path);
    if (!route) {
        return false;
    }
    return postToPluginHost({ type: 'navigate', path: pluginRouteString(route), replace: options.replace ?? false });
}

/** This page's route as the bridge carries it, or undefined when the bridge would refuse it. */
export function currentPluginRoute(): PluginRoute | undefined {
    return pluginRoute(window.location.pathname, window.location.search, window.location.hash);
}

/**
 * The default `go-to`: the page's URL becomes the route, replacing the
 * current entry (the workspace already added one), and a `popstate` tells
 * the app's router, as Back would.
 */
export function goToPluginRoute(route: PluginRoute) {
    window.history.replaceState(window.history.state, '', pluginRouteString(route));
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
}

/**
 * Calls `onChange` after every location change of this page: `pushState`
 * and `replaceState` (wrapped), Back and Forward (`popstate`), and a
 * fragment change (`hashchange`). Returns a cleanup function.
 */
function watchLocation(onChange: () => void) {
    const history = window.history;
    const push = history.pushState;
    const replace = history.replaceState;
    const pushed: typeof push = function (this: History, ...args) {
        push.apply(this, args);
        onChange();
    };
    const replaced: typeof replace = function (this: History, ...args) {
        replace.apply(this, args);
        onChange();
    };
    history.pushState = pushed;
    history.replaceState = replaced;
    window.addEventListener('popstate', onChange);
    window.addEventListener('hashchange', onChange);
    return () => {
        // Only undo our own wrap: something wrapped after us keeps working.
        if (history.pushState === pushed) {
            history.pushState = push;
        }
        if (history.replaceState === replaced) {
            history.replaceState = replace;
        }
        window.removeEventListener('popstate', onChange);
        window.removeEventListener('hashchange', onChange);
    };
}

/**
 * Apply the system theme, tell the host the page is ready, and follow
 * later `theme` (light or dark: the `dark` class) and `palette` (the
 * workspace's palette: `data-theme`) messages. The host sends both after
 * every `ready` and whenever they change. Deep links (CB-446): report this page's route
 * (`{ path, query, hash }`, exactly its own location) to the host now and
 * after every location change, so the workspace address mirrors it; the
 * host ignores it unless the manifest has `bridge.routes`. A `go-to` from
 * the host (a workspace link into the open plugin, or Back) goes to
 * `onGoTo`, by default `goToPluginRoute`. Returns a cleanup function.
 */
export function installPluginBridge(options: { onGoTo?: (route: PluginRoute) => void } = {}) {
    const parentOrigin = pluginParentOrigin();
    if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
        applyPluginTheme('dark');
    }
    const embedded = !!parentOrigin && window.parent !== window;
    let reported = '';
    const report = () => {
        const route = currentPluginRoute();
        if (!route || pluginRouteString(route) === reported) {
            return;
        }
        reported = pluginRouteString(route);
        postToPluginHost({ type: 'route', ...route });
    };
    let unwatch = () => {};
    if (embedded) {
        window.parent.postMessage({ v: 1, source: 'socio-plugin', type: 'ready' }, parentOrigin);
        report();
        unwatch = watchLocation(report);
    }
    const onMessage = (event: MessageEvent) => {
        if (!parentOrigin || event.origin !== parentOrigin) {
            return;
        }
        if (event.source !== window.parent) {
            return;
        }
        const data = parseHostToPlugin(event.data);
        if (!data) {
            return;
        }
        if (data.type === 'result' || data.type === 'error') {
            // `queryHost`'s own listener answers these.
            return;
        }
        if (data.type === 'go-to') {
            const { path, query, hash } = data;
            (options.onGoTo ?? goToPluginRoute)({ path, query, hash });
            return;
        }
        if (data.type === 'palette') {
            applyPluginPalette(data.themeId);
            return;
        }
        applyPluginTheme(data.theme);
    };
    window.addEventListener('message', onMessage);
    return () => {
        unwatch();
        window.removeEventListener('message', onMessage);
    };
}

/** A query the host or the workspace refused: its status (0 when it never reached the server), code and English. */
export class PluginQueryError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly code: string,
    ) {
        super(message);
        this.name = 'PluginQueryError';
    }
}

/** The queries this page is waiting on, by id, and the one listener that answers them. */
const waiting = new Map<string, { resolve: (value: unknown) => void; reject: (error: PluginQueryError) => void }>();
let listening = false;
let counter = 0;

function listenForAnswers(parentOrigin: string) {
    if (listening) {
        return;
    }
    listening = true;
    window.addEventListener('message', (event: MessageEvent) => {
        if (event.origin !== parentOrigin || event.source !== window.parent) {
            return;
        }
        const data = parseHostToPlugin(event.data);
        if (!data || (data.type !== 'result' && data.type !== 'error')) {
            return;
        }
        const pending = waiting.get(data.id);
        if (!pending) {
            return;
        }
        waiting.delete(data.id);
        if (data.type === 'result') {
            pending.resolve(data.result);
        } else {
            pending.reject(new PluginQueryError(data.error, data.status, data.code));
        }
    });
}

const newQueryId = () => {
    counter += 1;
    const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}`;
    return `q${counter}-${random}`.slice(0, 64);
};

/**
 * Asks the host to read workspace data for the person (CB-452): `body` is
 * what `POST /api/dashboards/plugins/:id/query` takes, a `spec`, an
 * inline `dashboard` or a row's `detail`. Needs `bridge.query: true` in
 * the manifest. Resolves with the route's answer; rejects with a
 * `PluginQueryError`: the workspace's refusal (a dataset the plugin
 * doesn't reach is `dataspace.dataset_not_found`, as one that doesn't
 * exist), or the bridge's own (`PLUGIN_QUERY_BRIDGE_CODES`: at most
 * `PLUGIN_QUERY_MAX_IN_FLIGHT` waiting at once, more rejected at once
 * with `bridge.query_busy`; bodies up to
 * `PLUGIN_QUERY_MAX_BYTES`, `timeoutMs` to wait, 60 s by default). Not
 * embedded, it rejects at once.
 */
export function queryHost(
    body: Record<string, unknown>,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<unknown> {
    const parentOrigin = pluginParentOrigin();
    if (!parentOrigin || window.parent === window) {
        return Promise.reject(
            new PluginQueryError('This page isn’t open in the workspace.', 0, PLUGIN_QUERY_BRIDGE_CODES.failed),
        );
    }
    let size: number;
    try {
        size = new TextEncoder().encode(JSON.stringify(body)).length;
    } catch {
        size = Infinity;
    }
    if (size > PLUGIN_QUERY_MAX_BYTES) {
        return Promise.reject(
            new PluginQueryError('This query is too large to send.', 0, PLUGIN_QUERY_BRIDGE_CODES.tooLarge),
        );
    }
    // The host runs at most this many per frame; more wait for nothing.
    if (waiting.size >= PLUGIN_QUERY_MAX_IN_FLIGHT) {
        return Promise.reject(
            new PluginQueryError(
                'Too many queries at once: wait for one to finish.',
                0,
                PLUGIN_QUERY_BRIDGE_CODES.busy,
            ),
        );
    }
    listenForAnswers(parentOrigin);
    const id = newQueryId();
    if (!PLUGIN_QUERY_ID.test(id)) {
        return Promise.reject(
            new PluginQueryError('The query couldn’t be named.', 0, PLUGIN_QUERY_BRIDGE_CODES.failed),
        );
    }
    return new Promise((resolve, reject) => {
        const end = () => {
            waiting.delete(id);
            window.clearTimeout(timer);
            options.signal?.removeEventListener('abort', aborted);
        };
        const timer = window.setTimeout(() => {
            end();
            reject(new PluginQueryError('The workspace didn’t answer in time.', 0, PLUGIN_QUERY_BRIDGE_CODES.timeout));
        }, options.timeoutMs ?? 60_000);
        const aborted = () => {
            end();
            reject(new PluginQueryError('The query was canceled.', 0, PLUGIN_QUERY_BRIDGE_CODES.failed));
        };
        if (options.signal?.aborted) {
            aborted();
            return;
        }
        options.signal?.addEventListener('abort', aborted);
        waiting.set(id, {
            resolve: (value) => {
                end();
                resolve(value);
            },
            reject: (error) => {
                end();
                reject(error);
            },
        });
        postToPluginHost({ type: 'query', id, body });
    });
}

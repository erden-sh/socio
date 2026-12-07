import type { FetchFunction } from '../fetch-function';

// The factory app's transport through its signed-in web view. Cloudflare Access's cookie is HttpOnly,
// so no script (and no JavaScript fetch) can read it; the web view that did the Access login holds it,
// with the broker's own session cookie. So the app's requests run *inside* that web view, same-origin,
// and the answers come back by message. The browser adds the cookies and the right `Origin` itself.
// This file is the protocol only (no React Native), so Node tests hold it:
// - `fetch` is the app's `FetchFunction`: it runs `window.__factoryFetch(id, url, init)` in the page
//   (`run` injects the script) and resolves when `receive` gets that id's message back;
// - the page's helper is `PAGE_SCRIPT`, which every injected request carries itself (Android runs a
//   before-content script asynchronously, so it can land in the page that is being replaced);
// - a request the page can't take (the Access login page is showing) fails at once, never hangs.

/** The helper the web view defines in the broker's page; it answers through ReactNativeWebView. */
export const PAGE_SCRIPT = `
(function () {
  var post = function (message) { window.ReactNativeWebView.postMessage(JSON.stringify(message)); };
  var controllers = window.__factoryControllers || (window.__factoryControllers = {});
  window.__factoryAbort = function (id) {
    if (controllers[id]) { controllers[id].abort(); }
  };
  window.__factoryFetch = function (id, url, init) {
    var controller = new AbortController();
    controllers[id] = controller;
    fetch(url, Object.assign({}, init, { credentials: 'same-origin', redirect: 'manual', signal: controller.signal }))
      .then(function (response) {
        if (response.type === 'opaqueredirect') { post({ id: id, error: 'redirected' }); return; }
        return response.text().then(function (body) { post({ id: id, status: response.status, body: body }); });
      })
      .catch(function (error) { post({ id: id, error: String(error && error.message || error) }); })
      .then(function () { delete controllers[id]; });
  };
  // The broker's change signal (GET /api/events: type and task, nothing else), through the page's own
  // EventSource, which reconnects by itself. A reconnect may have missed signals, so it counts as one.
  // Defined once per page: every request injects this script again, and a fresh closure would reset the
  // retry wait.
  if (!window.__factoryListen) {
  var opened = 0;
  var failures = 0;
  window.__factoryListen = function () {
    var existing = window.__factoryEvents;
    if (existing && existing.readyState !== 2) { return; }
    // A source the browser closed for good (a reconnect answered 401) is replaced, and its first open counts
    // as a reconnect: signals may have been missed meanwhile.
    if (existing) { opened = 1; }
    var source = new EventSource('/api/events');
    window.__factoryEvents = source;
    // The browser closes a source for good after some answers (a 401 or 502 on a reconnect). The page then
    // opens a new one itself, with a growing wait (5 s up to a minute), so live updates come back with no
    // help from the app.
    source.onerror = function () {
      if (source.readyState !== 2 || window.__factoryEvents !== source) { return; }
      failures += 1;
      setTimeout(window.__factoryListen, Math.min(60000, 5000 * Math.pow(2, failures - 1)));
    };
    source.onopen = function () { failures = 0; opened += 1; if (opened > 1) { post({ change: { type: 'reconnected', task: null } }); } };
    source.onmessage = function (event) {
      try { var data = JSON.parse(event.data); post({ change: { type: String(data.type), task: data.task == null ? null : String(data.task) } }); } catch (error) {}
    };
  };
  }
  true;
})();
true;
`;

/** Headers a page may not set (the browser adds its own), left out of what is sent in. */
const BROWSER_OWN = new Set(['origin', 'cookie', 'host', 'content-length']);

export class BridgeError extends Error {
    /** `redirected`: the page was sent elsewhere (Access's login, after its cookie expired); else absent. */
    readonly reason: 'redirected' | null;
    constructor(message: string, reason: 'redirected' | null = null) {
        super(message);
        this.name = 'BridgeError';
        this.reason = reason;
    }
}

interface Pending {
    readonly resolve: (response: Response) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

/** The broker says something changed: its event type, and the task it is about (null: all of them). */
export interface Change {
    readonly type: string;
    readonly task: string | null;
}

export const LISTEN_SCRIPT = 'window.__factoryListen && window.__factoryListen(); true;';

export interface Bridge {
    readonly fetch: FetchFunction;
    /** One message from the page (`onMessage`'s data); anything that isn't an answer is ignored. */
    readonly receive: (data: string) => void;
    /** Hears the broker's change signals; the returned function stops listening. */
    readonly subscribe: (listener: (change: Change) => void) => () => void;
    /** Fails every request still waiting, as when the page navigates away. */
    readonly rejectAll: (reason: string) => void;
}

/** `run` injects a script into the page; false means there is no page to run it in. */
export function createBridge(run: (script: string) => boolean, timeoutMs = 30_000): Bridge {
    const pending = new Map<string, Pending>();
    const listeners = new Set<(change: Change) => void>();
    let next = 0;
    const settle = (id: string) => {
        const entry = pending.get(id);
        if (entry !== undefined) {
            clearTimeout(entry.timer);
            pending.delete(id);
        }
        return entry;
    };
    return {
        fetch: (url, init) =>
            new Promise<Response>((resolve, reject) => {
                if (init.signal?.aborted === true) {
                    reject(new BridgeError('The request was canceled.'));
                    return;
                }
                next += 1;
                const id = `r${next}`;
                const headers: Record<string, string> = {};
                for (const [name, value] of Object.entries(
                    Object.fromEntries(new Headers(init.headers ?? undefined)),
                )) {
                    if (!BROWSER_OWN.has(name.toLowerCase())) {
                        headers[name] = value;
                    }
                }
                const request = {
                    method: init.method ?? 'GET',
                    headers,
                    ...(typeof init.body === 'string' ? { body: init.body } : {}),
                };
                const timer = setTimeout(() => {
                    settle(id);
                    reject(new BridgeError('The factory did not answer in time.'));
                }, timeoutMs);
                pending.set(id, { resolve, reject, timer });
                init.signal?.addEventListener('abort', () => {
                    if (settle(id) !== undefined) {
                        run(`${PAGE_SCRIPT} window.__factoryAbort(${JSON.stringify(id)}); true;`);
                        reject(new BridgeError('The request was canceled.'));
                    }
                });
                const script = `${PAGE_SCRIPT} window.__factoryFetch(${JSON.stringify(id)}, ${JSON.stringify(url)}, ${JSON.stringify(request)}); true;`;
                if (!run(script)) {
                    settle(id);
                    reject(new BridgeError('The sign-in page is not ready.'));
                }
            }),
        receive: (data) => {
            let message: unknown;
            try {
                message = JSON.parse(data);
            } catch {
                return;
            }
            if (typeof message === 'object' && message !== null && 'change' in message) {
                const change = message.change;
                if (
                    typeof change === 'object' &&
                    change !== null &&
                    'type' in change &&
                    typeof change.type === 'string' &&
                    'task' in change &&
                    (change.task === null || typeof change.task === 'string')
                ) {
                    for (const listener of [...listeners]) {
                        listener({ type: change.type, task: change.task });
                    }
                }
                return;
            }
            if (
                typeof message !== 'object' ||
                message === null ||
                !('id' in message) ||
                typeof message.id !== 'string'
            ) {
                return;
            }
            const entry = settle(message.id);
            if (entry === undefined) {
                return;
            }
            if ('error' in message && typeof message.error === 'string') {
                entry.reject(
                    new BridgeError(
                        `The factory could not be reached (${message.error}).`,
                        message.error === 'redirected' ? 'redirected' : null,
                    ),
                );
            } else if ('status' in message && typeof message.status === 'number' && 'body' in message) {
                // A Response with a body-less status (204, 304) takes none.
                const bodyless = message.status === 204 || message.status === 304;
                entry.resolve(new Response(bodyless ? null : String(message.body), { status: message.status }));
            }
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        rejectAll: (reason) => {
            for (const id of [...pending.keys()]) {
                settle(id)?.reject(new BridgeError(reason));
            }
        },
    };
}

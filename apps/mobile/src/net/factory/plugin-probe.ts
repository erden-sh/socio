import { AbortedError } from '../errors';

import { FACTORY_STATUS_PATH, type OpenPluginSession, type StatusAnswer } from './plugin';

// The plugin check's web view, the protocol only (no React Native, so Node tests hold it). A launch URL is the
// plugin origin's sign-in handoff, whose session cookie is HttpOnly: the web view (src/factory/plugin-probe-view.tsx)
// loads it, and once a page of that origin has loaded, `probeScript` asks `/api/status` from inside, same origin,
// and posts the answer back. One probe at a time: `createProbeHost` holds it until its answer, a failure, or its
// signal. The web view keeps nothing: it is incognito, and it unmounts when the probe settles.

/** Runs in the plugin's page: asks `/api/status` with the page's cookie and posts `{probe, status, body}` or `{probe, error}`. */
export function probeScript(id: string): string {
    const probe = JSON.stringify(id);
    const path = JSON.stringify(FACTORY_STATUS_PATH);
    return `(function () {
  var post = function (message) { window.ReactNativeWebView.postMessage(JSON.stringify(message)); };
  fetch(${path}, { credentials: 'same-origin', redirect: 'manual', headers: { accept: 'application/json' } })
    .then(function (response) {
      return response.text().then(function (body) { post({ probe: ${probe}, status: response.status, body: body }); });
    })
    .catch(function (error) { post({ probe: ${probe}, error: String((error && error.message) || error) }); });
})();
true;`;
}

/** The answer in a web view message for probe `id`: the status and the body (parsed when it is JSON), an error, or null when the message isn't this probe's. */
export function readProbeMessage(data: string, id: string): StatusAnswer | { readonly error: string } | null {
    let message: unknown;
    try {
        message = JSON.parse(data);
    } catch {
        return null;
    }
    if (message === null || typeof message !== 'object' || (message as { probe?: unknown }).probe !== id) {
        return null;
    }
    const { status, body, error } = message as { status?: unknown; body?: unknown; error?: unknown };
    if (typeof status === 'number' && typeof body === 'string') {
        let parsed: unknown = null;
        try {
            parsed = JSON.parse(body);
        } catch {
            parsed = null;
        }
        return { status, body: parsed };
    }
    return { error: typeof error === 'string' ? error : 'The page sent no answer.' };
}

/** Whether `url` is on `origin`, the only place the probe's web view may go. */
export function onOrigin(url: string, origin: string): boolean {
    try {
        return new URL(url).origin === origin;
    } catch {
        return false;
    }
}

/** The probe the web view shows. */
export interface Probe {
    readonly id: string;
    readonly url: string;
    /** The launch URL's origin: the plugin's. */
    readonly origin: string;
}

export interface ProbeHost {
    /** Opens `url` and resolves with `/api/status`'s answer; rejects on a failure, with AbortedError on `signal`. */
    open(url: string, signal: AbortSignal): Promise<StatusAnswer>;
    /** The probe to show, or null. */
    current(): Probe | null;
    subscribe(listener: () => void): () => void;
    /** A web view message for probe `id`. */
    message(id: string, data: string): void;
    /** The web view couldn't load probe `id`'s page. */
    fail(id: string, reason: string): void;
}

/** One probe at a time; a new one ends the one before it. `newId` makes each probe's id. */
export function createProbeHost(newId: () => string): ProbeHost {
    let pending: { probe: Probe; settle: (outcome: StatusAnswer | Error) => void } | null = null;
    const listeners = new Set<() => void>();
    const changed = () => {
        for (const listener of [...listeners]) {
            listener();
        }
    };
    const end = (id: string, outcome: StatusAnswer | Error) => {
        if (pending?.probe.id !== id) {
            return;
        }
        const { settle } = pending;
        pending = null;
        changed();
        settle(outcome);
    };
    return {
        open(url, signal) {
            return new Promise<StatusAnswer>((resolve, reject) => {
                if (signal.aborted) {
                    reject(new AbortedError(url, signal.reason));
                    return;
                }
                if (pending !== null) {
                    end(pending.probe.id, new Error('Another check started.'));
                }
                const probe: Probe = { id: newId(), url, origin: new URL(url).origin };
                const onAbort = () => end(probe.id, new AbortedError(url, signal.reason));
                signal.addEventListener('abort', onAbort, { once: true });
                pending = {
                    probe,
                    settle: (outcome) => {
                        signal.removeEventListener('abort', onAbort);
                        if (outcome instanceof Error) {
                            reject(outcome);
                        } else {
                            resolve(outcome);
                        }
                    },
                };
                changed();
            });
        },
        current: () => pending?.probe ?? null,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        message(id, data) {
            const answer = readProbeMessage(data, id);
            if (answer === null) {
                return;
            }
            end(id, 'error' in answer ? new Error(answer.error) : answer);
        },
        fail: (id, reason) => end(id, new Error(reason)),
    };
}

/**
 * The probe web view's navigation and storage settings, for `os`.
 * - Every navigation is decided by the exact-origin rule alone: the whitelist takes everything (`*`), because
 *   react-native-webview opens a URL the whitelist refuses in the phone's browser before it asks
 *   `onShouldStartLoadWithRequest`; off the plugin's origin the page just doesn't go.
 * - iOS: incognito, a store that keeps nothing. Android's incognito clears the app's whole cookie store when it
 *   mounts (Cloudflare Access's and the broker's included) and keeps what comes after, so Android uses the app's
 *   store, and `forgettingCookies` expires the plugin origin's cookies once each check ends.
 */
export function probeWebViewSettings(
    origin: string,
    os: 'ios' | 'android',
): {
    readonly originWhitelist: string[];
    readonly onShouldStartLoadWithRequest: (request: { readonly url: string }) => boolean;
    readonly incognito: boolean;
} {
    return {
        originWhitelist: ['*'],
        onShouldStartLoadWithRequest: (request) => onOrigin(request.url, origin),
        incognito: os === 'ios',
    };
}

/**
 * `open`, with `forget` on the launch URL's origin before it and again on every ending (an answer, a failure, the
 * person going back, a newer check), awaited before the answer goes on: the plugin session the check's web view got
 * is not kept. The one before clears what a page still loading after an earlier check's end may have set. The stores
 * of other origins (Cloudflare Access's, the broker's) are `forget`'s to leave alone. A `forget` that fails or leaves
 * cookies is `onLeft`'s to say, and never changes the answer.
 */
export function forgettingCookies(
    open: OpenPluginSession,
    forget: (origin: string) => Promise<readonly string[]>,
    onLeft: (origin: string, left: readonly string[] | Error) => void,
): OpenPluginSession {
    const forgetOn = async (url: string) => {
        let origin: string | null = null;
        try {
            origin = new URL(url).origin;
            const left = await forget(origin);
            if (left.length > 0) {
                onLeft(origin, left);
            }
        } catch (error) {
            onLeft(origin ?? url, error instanceof Error ? error : new Error(String(error)));
        }
    };
    return async (url, signal) => {
        await forgetOn(url);
        try {
            return await open(url, signal);
        } finally {
            await forgetOn(url);
        }
    };
}

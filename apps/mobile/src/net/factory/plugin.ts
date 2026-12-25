import type { AuthedFetch } from '../authed-fetch';
import { AbortedError } from '../errors';
import { readJson, readText } from '../read-body';

// Whether a Socio workspace has the Factory plugin for this person, asked of the signed-in session right after
// sign-in and before anything is kept on the phone (the factory variant only; nothing in Socio's build imports it).
// It runs under Node in tests, so it loads no React Native package.
//
// The flow is the plugin's own contract (socio-plugins factory/plugin/README.md, "The phone app's route"):
// 1. `POST <workspace>/api/plugins/factory/launch {next: "/api/status"}` with the session. `200 {url}`: installed,
//    enabled and open to this person. 404, 403 and 400 are the launch handler's refusals: no Factory here for them.
//    401: the session is gone. Anything else (415, 5xx, a timeout, no answer) says nothing about the install.
// 2. `url` is the plugin origin's `/__cb/auth?code=…` (single use, under a minute). It answers with an HttpOnly
//    plugin session cookie, which no script can read, so it is opened in a web view (`open`, src/factory) that then
//    asks the plugin `GET /api/status` from inside, same origin.
// 3. `/api/status` answers `{factory: true, api: N, …}` to a member. `403 not_owner`: this person isn't a member;
//    `403 no_owner`: nobody is yet. A 404, or an `api` below 1, is a plugin older than this app.

/** The workspace's launch route for the Factory plugin. */
export const FACTORY_LAUNCH_PATH = '/api/plugins/factory/launch';
/** Where the launch sends the web view, on the plugin's origin. */
export const FACTORY_STATUS_PATH = '/api/status';
/** The plugin origin's sign-in handoff, the only path a launch URL may name (Socio's apps proxy). */
export const PLUGIN_AUTH_PATH = '/__cb/auth';
/** The lowest plugin API this app reads. */
export const FACTORY_API = 1;

/**
 * What the check found.
 * - `found`: Factory is there and this person is a member.
 * - `missing`: not installed, not enabled, or not open to this person (the launch can't tell these apart).
 * - `not-member`: installed, but this person isn't one of its members yet.
 * - `not-set-up`: installed, with no members yet.
 * - `too-old`: installed, but older than this app reads.
 * - `failed`: nothing could be said (offline, a timeout, a server error, the session gone). Never `missing`.
 */
export type PluginCheck = 'found' | 'missing' | 'not-member' | 'not-set-up' | 'too-old' | 'failed';

/** What the web view's `/api/status` request answered: its status and its body, JSON-parsed when it was JSON. */
export interface StatusAnswer {
    readonly status: number;
    readonly body: unknown;
}

/**
 * Opens a launch URL and asks `/api/status` with the plugin session it sets (plugin-open.ts, natively). Rejects
 * when the launch isn't taken or a request gets no answer; rejects with AbortedError when `signal` aborts.
 */
export type OpenPluginSession = (url: string, signal: AbortSignal) => Promise<StatusAnswer>;

/** What the check asks with: the staged session's requests and origin, and the way to open the plugin. */
export interface PluginCheckDeps {
    readonly request: AuthedFetch;
    /** The workspace's exact origin. */
    readonly origin: string;
    readonly open: OpenPluginSession;
}

/** How long the check waits in all before it says `failed`: a stalled answer is not a missing plugin. */
export const PLUGIN_CHECK_TIMEOUT_MS = 15_000;

/**
 * Asks the workspace, as `request`'s session, whether it has Factory for this person. Rejects only with
 * AbortedError, when `signal` aborts; running past `timeoutMs` is `failed`.
 */
export async function checkFactoryPlugin(
    { request, origin, open }: PluginCheckDeps,
    signal?: AbortSignal,
    timeoutMs = PLUGIN_CHECK_TIMEOUT_MS,
): Promise<PluginCheck> {
    const own = new AbortController();
    const timer = setTimeout(() => own.abort(), timeoutMs);
    const stop = () => own.abort(signal?.reason);
    if (signal?.aborted === true) {
        stop();
    } else {
        signal?.addEventListener('abort', stop, { once: true });
    }
    const outcome = await ask(request, origin, open, own.signal).then(
        (found) => ({ found }),
        (error: unknown) => ({ error }),
    );
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    // The person went back: whatever the answer was, it is not theirs to hear any more.
    if (signal?.aborted === true) {
        throw 'error' in outcome && outcome.error instanceof AbortedError
            ? outcome.error
            : new AbortedError(origin, signal.reason);
    }
    if ('error' in outcome) {
        return 'failed';
    }
    return outcome.found;
}

async function ask(
    request: AuthedFetch,
    origin: string,
    open: OpenPluginSession,
    signal: AbortSignal,
): Promise<PluginCheck> {
    const launched = await request(FACTORY_LAUNCH_PATH, {
        method: 'POST',
        json: { next: FACTORY_STATUS_PATH },
        signal,
    });
    if (launched.status !== 200) {
        // The body isn't needed; reading it frees the connection.
        await readText(launched, signal).catch(rethrowAbort);
        return launched.status === 404 || launched.status === 403 || launched.status === 400 ? 'missing' : 'failed';
    }
    const body = await readJson(launched, signal).catch((error: unknown) => {
        rethrowAbort(error);
        return null;
    });
    const url = launchUrl(body, origin);
    if (url === null) {
        return 'failed';
    }
    return statusCheck(await open(url, signal));
}

const rethrowAbort = (error: unknown) => {
    if (error instanceof AbortedError) {
        throw error;
    }
};

/**
 * The launch answer's URL, when it is one this app opens: https (http only for a workspace served over http, a
 * developer's own server), on the plugin's `/__cb/auth`. Null otherwise.
 */
export function launchUrl(body: unknown, workspaceOrigin: string): string | null {
    if (body === null || typeof body !== 'object' || typeof (body as { url?: unknown }).url !== 'string') {
        return null;
    }
    let url: URL;
    try {
        url = new URL((body as { url: string }).url);
    } catch {
        return null;
    }
    const http = workspaceOrigin.startsWith('http://');
    if (!(url.protocol === 'https:' || (http && url.protocol === 'http:'))) {
        return null;
    }
    if (url.pathname !== PLUGIN_AUTH_PATH || url.username !== '' || url.password !== '') {
        return null;
    }
    return url.href;
}

/** What `/api/status`'s answer says (README step 3). */
export function statusCheck({ status, body }: StatusAnswer): PluginCheck {
    const fields = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : null;
    if (status === 200) {
        if (fields === null) {
            return 'failed';
        }
        return fields.factory === true && typeof fields.api === 'number' && fields.api >= FACTORY_API
            ? 'found'
            : 'too-old';
    }
    if (status === 404) {
        // A plugin from before /api/status, after a launch that worked.
        return 'too-old';
    }
    if (status === 403) {
        if (fields?.error === 'not_owner') {
            return 'not-member';
        }
        if (fields?.error === 'no_owner') {
            return 'not-set-up';
        }
        return 'missing';
    }
    return 'failed';
}

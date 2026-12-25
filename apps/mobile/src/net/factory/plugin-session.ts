import type { AuthedFetch } from '../authed-fetch';
import { AbortedError } from '../errors';
import { type FetchFunction, mergeHeaders, setCookieHeaders } from '../fetch-function';
import { readJson, readText } from '../read-body';

import { FACTORY_LAUNCH_PATH, launchUrl, type StatusAnswer } from './plugin';

// The Factory plugin's session on the phone, held natively (socio-78 PR 6): no web view. The workspace session
// launches the plugin (`POST <workspace>/api/plugins/factory/launch {next}`, plugin.ts), and the launch URL, the
// plugin origin's `/__cb/auth?code=…` (single use, under a minute), is redeemed here with the redirect handed back:
// its 303 sets the plugin's session cookie, which this module keeps in memory, for that origin only, and sends by
// hand. HttpOnly binds a browser's scripts, not the app: the cookie is never written anywhere, and never sent to any
// other host. A request the plugin answers 401 (the session expired, or Socio signed it out) launches again once with
// the workspace session and goes again: Socio's proxy answers that 401 before the plugin sees the request, so nothing
// it asked was done. Node-only, like the rest of src/net, so its tests hand in the fetches.

/** What the session launches and redeems with. */
export interface PluginSessionDeps {
    /** The workspace session's requests (authedFetch on the workspace origin). */
    readonly request: AuthedFetch;
    /** The workspace's exact origin, which a launch URL is checked against (plugin.ts `launchUrl`). */
    readonly workspaceOrigin: string;
    /** The app's one fetch, for the plugin origin. */
    readonly fetch: FetchFunction;
    readonly userAgent: string;
}

/** A launch's refusal or a broken handoff: the plugin can't be opened with this workspace session now. */
export class PluginLaunchError extends Error {
    /** The launch's own status (404, 403 or 400: no Factory here for this person; 401: signed out), or null. */
    readonly status: number | null;
    constructor(status: number | null, message: string) {
        super(message);
        this.name = 'PluginLaunchError';
        this.status = status;
    }
}

export interface PluginSession {
    /** The plugin's origin, once a launch named it; null before. */
    origin(): string | null;
    /**
     * Launches the plugin and redeems the code, then asks `next` (a path on the plugin origin) with the new session:
     * the plugin check's `open` (plugin.ts), with `next` its `/api/status`.
     */
    open(next: string, signal?: AbortSignal): Promise<StatusAnswer>;
    /** A request to the plugin origin (`path` and its query), launching first when there is no session yet. */
    fetch(path: string, init?: PluginRequestInit): Promise<Response>;
    /** Drops the session (a sign-out): the next request launches again. */
    forget(): void;
}

export interface PluginRequestInit {
    readonly method?: 'GET' | 'POST';
    readonly headers?: Readonly<Record<string, string>>;
    /** A JSON body, already written. */
    readonly body?: string;
    readonly signal?: AbortSignal;
}

/** Headers this module sets itself. */
const RESERVED = ['cookie', 'origin', 'user-agent'];

export function createPluginSession(deps: PluginSessionDeps): PluginSession {
    let origin: string | null = null;
    let cookie: string | null = null;
    let launching: Promise<void> | null = null;

    /** The launch, the code redeemed, the cookie kept; resolves with where the handoff sent the session. */
    const launch = async (next: string, signal?: AbortSignal): Promise<string> => {
        const launched = await deps.request(FACTORY_LAUNCH_PATH, { method: 'POST', json: { next }, signal });
        if (launched.status !== 200) {
            await readText(launched, signal).catch(rethrowAbort);
            throw new PluginLaunchError(
                launched.status,
                `The workspace answered ${launched.status} to opening Factory.`,
            );
        }
        const url = launchUrl(await readJson(launched, signal).catch(nullUnlessAbort), deps.workspaceOrigin);
        if (url === null) {
            throw new PluginLaunchError(
                null,
                "The workspace's answer to opening Factory wasn't a Factory sign-in link.",
            );
        }
        const handoff = await send(url, { method: 'GET', headers: {}, signal }, null);
        await readText(handoff, signal).catch(rethrowAbort);
        const kept = sessionCookie(setCookieHeaders(handoff.headers));
        const there = new URL(url).origin;
        const location = handoff.headers.get('location');
        if (handoff.status !== 303 || kept === null || location === null) {
            throw new PluginLaunchError(null, 'Factory didn’t take its sign-in link. Open it again.');
        }
        const target = new URL(location, there);
        if (target.origin !== there) {
            throw new PluginLaunchError(null, 'Factory’s sign-in sent the app elsewhere.');
        }
        origin = there;
        cookie = kept;
        return `${target.pathname}${target.search}`;
    };

    const send = (
        url: string,
        init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
        withCookie: string | null,
    ) => {
        const headers = mergeHeaders(init.headers, { 'user-agent': deps.userAgent, cookie: withCookie }, RESERVED);
        if (init.body !== undefined) {
            headers.origin = new URL(url).origin;
        }
        return deps.fetch(url, {
            method: init.method,
            headers,
            ...(init.body === undefined ? {} : { body: init.body }),
            credentials: 'omit',
            redirect: 'manual',
            ...(init.signal === undefined ? {} : { signal: init.signal }),
        });
    };

    /** One launch at a time: every request waiting on a session shares it. */
    const ensure = (signal?: AbortSignal) => {
        launching ??= launch('/', signal)
            .then(() => undefined)
            .finally(() => {
                launching = null;
            });
        return launching;
    };

    const request = async (path: string, init: PluginRequestInit) => {
        const there = origin!;
        return send(
            `${there}${path}`,
            { method: init.method ?? 'GET', headers: { ...init.headers }, body: init.body, signal: init.signal },
            cookie,
        );
    };

    return {
        origin: () => origin,
        async open(next, signal) {
            const where = await launch(next, signal);
            const answer = await request(where, { signal });
            const body = await readJson(answer, signal).catch(nullUnlessAbort);
            return { status: answer.status, body };
        },
        async fetch(path, init = {}) {
            if (init.signal?.aborted) {
                throw new AbortedError(path, init.signal.reason);
            }
            if (origin === null || cookie === null) {
                await ensure(init.signal);
            }
            const first = await request(path, init);
            if (first.status !== 401) {
                return first;
            }
            // The session ended at Socio's proxy: launch again, once, and ask again.
            await readText(first, init.signal).catch(rethrowAbort);
            cookie = null;
            await ensure(init.signal);
            return request(path, init);
        },
        forget() {
            origin = null;
            cookie = null;
        },
    };
}

/** The plugin session's cookie from a handoff's Set-Cookie headers, as `name=value`: the first that sets one. */
export function sessionCookie(headers: readonly string[]): string | null {
    for (const header of headers) {
        const pair = header.split(';', 1)[0]!.trim();
        const at = pair.indexOf('=');
        if (
            at > 0 &&
            pair.length > at + 1 &&
            /^[A-Za-z0-9_.-]+$/.test(pair.slice(0, at)) &&
            !/max-age=0\b/i.test(header)
        ) {
            return pair;
        }
    }
    return null;
}

const rethrowAbort = (error: unknown) => {
    if (error instanceof AbortedError) {
        throw error;
    }
};

const nullUnlessAbort = (error: unknown) => {
    rethrowAbort(error);
    return null;
};

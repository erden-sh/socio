import type { AuthedFetch } from '../authed-fetch';
import { AbortedError, NetworkError } from '../errors';
import { type FetchFunction, mergeHeaders, setCookieHeaders } from '../fetch-function';
import { readText } from '../read-body';

import { FACTORY_LAUNCH_PATH, launchUrl } from './plugin';

// The Factory plugin's session on the phone, held natively (socio-78 PR 6): no web view. The workspace session
// launches the plugin (`POST <workspace>/api/plugins/factory/launch {next}`, plugin.ts), and the launch URL, the
// plugin origin's `/__cb/auth?code=…` (single use, under a minute), is redeemed here with the redirect handed back:
// its 303 sets the plugin's session cookie, which this module keeps in memory, for that origin only, and sends by
// hand. HttpOnly binds a browser's scripts, not the app: the cookie is never written anywhere, and never sent to any
// other host, and a path that would leave the plugin origin is refused before anything is sent. A 401 drops the
// session, so the next request launches again with the workspace session. Only a read (GET) goes again by itself,
// once: Socio's proxy passes a plugin's own 401 on unchanged, so a 401 doesn't prove a write wasn't done, and a write
// is never sent twice. A 401 to a session another request has already replaced goes again on the new one, with no
// launch.
//
// Everything is bound to the workspace scope's signal: once it aborts (a switch, a sign-out), every exchange stops
// and a launch still out keeps nothing. Each exchange has a deadline that covers its body as well as its headers
// (expo/fetch has none of its own), and its answer comes back already read. Node-only, like the rest of src/net,
// so its tests hand in the fetches.

/** How long one exchange may take, headers and body, unless its request says otherwise. */
export const PLUGIN_TIMEOUT_MS = 30_000;

/** What the session launches and redeems with. */
export interface PluginSessionDeps {
    /** The workspace session's requests (the scope's authedFetch on the workspace origin). */
    readonly request: AuthedFetch;
    /** The workspace's exact origin, which a launch URL is checked against (plugin.ts `launchUrl`). */
    readonly workspaceOrigin: string;
    /** The app's one fetch, for the plugin origin. */
    readonly fetch: FetchFunction;
    readonly userAgent: string;
    /** The workspace scope's signal: when it aborts, everything here stops for good. */
    readonly signal: AbortSignal;
    /** Each exchange's deadline (tests pass less). */
    readonly timeoutMs?: number;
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
     * A request to the plugin origin (`path` and its query), launching first when there is no session yet. The
     * answer comes back with its body already read, within the deadline: past it, a NetworkError.
     */
    fetch(path: string, init?: PluginRequestInit): Promise<Response>;
    /** Drops the session: the next request launches again, and a launch still out keeps nothing. */
    forget(): void;
}

export interface PluginRequestInit {
    readonly method?: 'GET' | 'POST';
    readonly headers?: Readonly<Record<string, string>>;
    /** A JSON body, already written. */
    readonly body?: string;
    readonly signal?: AbortSignal;
    /** This request's deadline, for one the plugin holds open (the change poll). */
    readonly timeoutMs?: number;
}

/** Headers this module sets itself. */
const RESERVED = ['cookie', 'origin', 'user-agent'];
/** Statuses a Response is made with no body for. */
const NO_BODY = new Set([101, 103, 204, 205, 304]);

interface Exchange {
    readonly status: number;
    readonly headers: Headers;
    readonly text: string | null;
}

interface ExchangeInit {
    readonly method: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string | undefined;
}

export function createPluginSession(deps: PluginSessionDeps): PluginSession {
    const timeoutMs = deps.timeoutMs ?? PLUGIN_TIMEOUT_MS;
    let origin: string | null = null;
    let cookie: string | null = null;
    /** Goes up with every forget: a launch begun before one keeps nothing. */
    let generation = 0;
    let launching: { readonly done: Promise<void>; readonly stop: AbortController } | null = null;

    /** One request and its body, within the deadline, stopped by the scope or any of `signals`. */
    const exchange = async (
        url: string,
        init: ExchangeInit,
        withCookie: string | null,
        signals: readonly (AbortSignal | undefined)[],
        ms: number,
    ): Promise<Exchange> => {
        const bound = bind([deps.signal, ...signals], ms);
        try {
            const headers = mergeHeaders(init.headers, { 'user-agent': deps.userAgent, cookie: withCookie }, RESERVED);
            if (init.body !== undefined) {
                headers.origin = new URL(url).origin;
            }
            const answer = await deps.fetch(url, {
                method: init.method,
                headers,
                ...(init.body === undefined ? {} : { body: init.body }),
                credentials: 'omit',
                redirect: 'manual',
                signal: bound.signal,
            });
            // Raced with the signal too: a body that stalls is given up on even where the fetch doesn't end it.
            const reading = NO_BODY.has(answer.status) ? null : readText(answer, bound.signal);
            reading?.catch(() => {});
            const text = reading === null ? null : await waitOn(reading, bound.signal);
            return { status: answer.status, headers: answer.headers, text };
        } catch (error) {
            if (bound.timedOut()) {
                throw new NetworkError(url, error);
            }
            if (bound.signal.aborted) {
                throw error instanceof AbortedError ? error : new AbortedError(url, bound.signal.reason);
            }
            // A fetch that fails, or a body that breaks off: no answer, as every request of the app's says it.
            throw error instanceof NetworkError ? error : new NetworkError(url, error);
        } finally {
            bound.release();
        }
    };

    /** The workspace's answer to the launch, its body read, within one exchange's deadline. */
    const launchAnswer = async (signal: AbortSignal) => {
        const bound = bind([signal], timeoutMs);
        try {
            const launched = await deps.request(FACTORY_LAUNCH_PATH, {
                method: 'POST',
                json: { next: '/' },
                signal: bound.signal,
            });
            const reading = readText(launched, bound.signal);
            reading.catch(() => {});
            // A body that breaks off is no answer (NetworkError); only one that isn't JSON is a broken launch.
            const text = await waitOn(reading, bound.signal);
            return { status: launched.status, body: parseJson(text) };
        } catch (error) {
            if (bound.timedOut()) {
                throw new NetworkError(FACTORY_LAUNCH_PATH, error);
            }
            throw error;
        } finally {
            bound.release();
        }
    };

    /** The launch, the code redeemed, the cookie kept, unless a forget or the scope's end came first. */
    const launch = async (signal: AbortSignal) => {
        const mine = generation;
        const { status, body } = await launchAnswer(signal);
        if (status !== 200) {
            throw new PluginLaunchError(status, `The workspace answered ${status} to opening Factory.`);
        }
        const url = launchUrl(body, deps.workspaceOrigin);
        if (url === null) {
            throw new PluginLaunchError(
                null,
                "The workspace's answer to opening Factory wasn't a Factory sign-in link.",
            );
        }
        const handoff = await exchange(url, { method: 'GET', headers: {} }, null, [signal], timeoutMs);
        const there = new URL(url).origin;
        const kept = sessionCookie(setCookieHeaders(handoff.headers), there);
        const location = handoff.headers.get('location');
        if (handoff.status !== 303 || kept === null || location === null) {
            throw new PluginLaunchError(null, 'Factory didn’t take its sign-in link. Open it again.');
        }
        if (new URL(location, there).origin !== there) {
            throw new PluginLaunchError(null, 'Factory’s sign-in sent the app elsewhere.');
        }
        if (mine !== generation || deps.signal.aborted || signal.aborted) {
            throw new AbortedError(url, signal.reason);
        }
        origin = there;
        cookie = kept;
    };

    /**
     * One launch at a time, on a signal of its own (the scope's and a deadline, never a caller's): every request
     * waiting on a session shares it, and each caller stops waiting on its own signal alone.
     */
    const ensure = (signal: AbortSignal | undefined) => {
        if (launching === null) {
            const stop = new AbortController();
            const bound = bind([deps.signal, stop.signal], null);
            const done = launch(bound.signal).finally(() => {
                bound.release();
                if (launching?.stop === stop) {
                    launching = null;
                }
            });
            // A launch nobody waits on any more fails quietly.
            done.catch(() => {});
            launching = { done, stop };
        }
        return waitOn(launching.done, signal);
    };

    const request = async (path: string, init: PluginRequestInit) => {
        const there = origin;
        const kept = cookie;
        if (there === null || kept === null) {
            throw new PluginLaunchError(null, 'Factory isn’t open. Open it again.');
        }
        const answer = await exchange(
            pluginUrl(there, path),
            { method: init.method ?? 'GET', headers: { ...init.headers }, body: init.body },
            kept,
            [init.signal],
            init.timeoutMs ?? timeoutMs,
        );
        return { answer, kept };
    };

    const forget = () => {
        generation += 1;
        launching?.stop.abort();
        launching = null;
        origin = null;
        cookie = null;
    };
    // The scope's end drops the cookie at once.
    deps.signal.addEventListener('abort', forget, { once: true });

    return {
        origin: () => origin,
        async fetch(path, init = {}) {
            const stopped = deps.signal.aborted ? deps.signal : init.signal?.aborted === true ? init.signal : null;
            if (stopped !== null) {
                throw new AbortedError(path, stopped.reason);
            }
            pluginUrl(origin ?? 'https://plugin.invalid', path);
            if (origin === null || cookie === null) {
                await ensure(init.signal);
            }
            let { answer, kept } = await request(path, init);
            if (answer.status === 401) {
                const replaced = cookie !== null && cookie !== kept;
                if (!replaced) {
                    // This session ended: the next request launches again.
                    cookie = null;
                }
                // A read goes again, once, on the session that replaced it, or a new launch's; a write never does.
                if ((init.method ?? 'GET') === 'GET') {
                    if (!replaced) {
                        await ensure(init.signal);
                    }
                    ({ answer } = await request(path, init));
                }
            }
            return new Response(answer.text, { status: answer.status, headers: answer.headers });
        },
        forget,
    };
}

/**
 * The plugin session's cookie from a handoff's Set-Cookie headers, as `name=value`: the apps proxy's own by name
 * (`__Host-cb_app` over https, `cb_app` over http: foundation's `appSessionCookieName`), never another cookie.
 */
export function sessionCookie(headers: readonly string[], origin: string): string | null {
    const name = new URL(origin).protocol === 'https:' ? '__Host-cb_app' : 'cb_app';
    for (const header of headers) {
        const pair = header.split(';', 1)[0]!.trim();
        const at = pair.indexOf('=');
        if (at > 0 && pair.slice(0, at) === name && pair.length > at + 1 && !/max-age=0\b/i.test(header)) {
            return pair;
        }
    }
    return null;
}

/** The plugin origin's URL for `path`, a root-relative path and its query; anything that would leave it throws. */
export function pluginUrl(origin: string, path: string): string {
    const url = new URL(path, origin);
    if (!path.startsWith('/') || path.startsWith('//') || url.origin !== origin || url.username || url.password) {
        throw new TypeError('A Factory request goes to the plugin’s own paths only.');
    }
    return url.href;
}

/** A body's JSON, or null when it isn't JSON. */
function parseJson(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return null;
    }
}

/**
 * A signal that aborts when any of `signals` does, or after `ms` (null: no deadline); `release` takes its listeners
 * and its timer away (Hermes has no AbortSignal.any or AbortSignal.timeout).
 */
export function bind(signals: readonly (AbortSignal | undefined)[], ms: number | null) {
    const controller = new AbortController();
    let late = false;
    const listening: (readonly [AbortSignal, () => void])[] = [];
    for (const signal of signals) {
        if (signal === undefined) {
            continue;
        }
        if (signal.aborted) {
            controller.abort(signal.reason);
            break;
        }
        const stop = () => controller.abort(signal.reason);
        signal.addEventListener('abort', stop, { once: true });
        listening.push([signal, stop]);
    }
    const timer =
        ms === null
            ? undefined
            : setTimeout(() => {
                  late = true;
                  controller.abort(new Error('deadline'));
              }, ms);
    return {
        signal: controller.signal,
        timedOut: () => late,
        release() {
            clearTimeout(timer);
            for (const [signal, stop] of listening) {
                signal.removeEventListener('abort', stop);
            }
        },
    };
}

/** `promise`, or AbortedError as soon as `signal` aborts, whichever comes first; the listener goes either way. */
export function waitOn<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (signal === undefined) {
        return promise;
    }
    if (signal.aborted) {
        return Promise.reject(new AbortedError('', signal.reason));
    }
    return new Promise<T>((resolve, reject) => {
        const stop = () => reject(new AbortedError('', signal.reason));
        signal.addEventListener('abort', stop, { once: true });
        promise.then(
            (value) => {
                signal.removeEventListener('abort', stop);
                resolve(value);
            },
            (error: unknown) => {
                signal.removeEventListener('abort', stop);
                reject(error);
            },
        );
    });
}

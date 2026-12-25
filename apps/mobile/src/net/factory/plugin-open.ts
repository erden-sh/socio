import { AbortedError, NetworkError } from '../errors';
import { type FetchFunction, setCookieHeaders } from '../fetch-function';
import { readText } from '../read-body';

import { FACTORY_STATUS_PATH, type OpenPluginSession } from './plugin';
import { bind, PLUGIN_TIMEOUT_MS, pluginUrl, sessionCookie } from './plugin-session';

// The plugin check's way to open the plugin (plugin.ts step 2), natively, as the plugin session does it
// (plugin-session.ts): the launch URL redeemed with redirects off, the plugin's session cookie taken from its
// answer, and `/api/status` asked with it. The cookie lives in this call alone and goes with it: nothing of the
// check is kept on the phone, no web view or cookie store is involved. Node-only, like the rest of src/net.

export interface PluginOpenDeps {
    /** The app's one fetch. */
    readonly fetch: FetchFunction;
    readonly userAgent: string;
    /** The whole open's deadline, both requests and their bodies (tests pass less). */
    readonly timeoutMs?: number;
}

/** Opens a launch URL natively and asks `/api/status`; rejects when there is no answer, AbortedError on `signal`. */
export function nativePluginOpener({
    fetch,
    userAgent,
    timeoutMs = PLUGIN_TIMEOUT_MS,
}: PluginOpenDeps): OpenPluginSession {
    return async (url, signal) => {
        const there = new URL(url).origin;
        const bound = bind([signal], timeoutMs);
        const ask = async (target: string, cookie: string | null) => {
            const answer = await fetch(target, {
                method: 'GET',
                headers: {
                    'user-agent': userAgent,
                    accept: 'application/json',
                    ...(cookie === null ? {} : { cookie }),
                },
                credentials: 'omit',
                redirect: 'manual',
                signal: bound.signal,
            });
            return { answer, text: await readText(answer, bound.signal) };
        };
        try {
            const handoff = await ask(url, null);
            const cookie = sessionCookie(setCookieHeaders(handoff.answer.headers), there);
            if (handoff.answer.status !== 303 || cookie === null) {
                throw new Error('Factory didn’t take its sign-in link.');
            }
            const status = await ask(pluginUrl(there, FACTORY_STATUS_PATH), cookie);
            return { status: status.answer.status, body: parseJson(status.text) };
        } catch (error) {
            if (signal.aborted) {
                throw error instanceof AbortedError ? error : new AbortedError(url, signal.reason);
            }
            // Past the deadline is no answer; the check says `failed` for any rejection but the person's going back.
            throw bound.timedOut() ? new NetworkError(url, error) : error;
        } finally {
            bound.release();
        }
    };
}

/** A body's JSON, or its text when it isn't JSON (the check reads only a JSON body's fields). */
function parseJson(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return text;
    }
}

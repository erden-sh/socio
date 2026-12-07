import type { AuthedFetch } from '../authed-fetch';
import { AbortedError } from '../errors';
import { readText } from '../read-body';

// Whether a Socio workspace has the Factory plugin, asked of the signed-in session right after sign-in
// and before anything is kept on the phone (the factory variant only; nothing in Socio's build imports
// it). It runs under Node in tests, so it loads no React Native package.
//
// The route is not agreed with the plugin yet: the one constant below is the only place it is named.

/** The plugin's status route on the workspace's server (the Socio server's plugin data surface). */
export const FACTORY_PLUGIN_STATUS_PATH = '/api/plugins/factory/status';

/**
 * What the check found.
 * - `found`: the plugin answered (200).
 * - `missing`: the workspace has no such plugin or route (404).
 * - `forbidden`: it has the plugin, and this person may not use it (403).
 * - `failed`: nothing could be said: offline, a timeout, a server error, anything else. Never "missing".
 */
export type PluginCheck = 'found' | 'missing' | 'forbidden' | 'failed';

/** How long the check waits before it says `failed`: a stalled answer is not a missing plugin. */
export const PLUGIN_CHECK_TIMEOUT_MS = 10_000;

/**
 * Asks `request` (a session on the workspace) for the plugin's status. Rejects only with AbortedError, when
 * `signal` aborts; running past PLUGIN_CHECK_TIMEOUT_MS is `failed`.
 */
export async function checkFactoryPlugin(
    request: AuthedFetch,
    signal?: AbortSignal,
    timeoutMs = PLUGIN_CHECK_TIMEOUT_MS,
): Promise<PluginCheck> {
    const own = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        own.abort();
    }, timeoutMs);
    const stop = () => own.abort(signal?.reason);
    if (signal?.aborted === true) {
        stop();
    } else {
        signal?.addEventListener('abort', stop, { once: true });
    }
    const outcome = await ask(request, own.signal).then(
        (found) => ({ found }),
        (error: unknown) => ({ error }),
    );
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    if ('error' in outcome) {
        if (outcome.error instanceof AbortedError && !timedOut) {
            throw outcome.error;
        }
        return 'failed';
    }
    return outcome.found;
}

async function ask(request: AuthedFetch, signal: AbortSignal): Promise<PluginCheck> {
    let answer: Response;
    try {
        answer = await request(FACTORY_PLUGIN_STATUS_PATH, { method: 'GET', signal });
    } catch (error) {
        if (error instanceof AbortedError) {
            throw error;
        }
        return 'failed';
    }
    // The body isn't needed; reading it frees the connection. A body that can't be read changes nothing.
    await readText(answer, signal).catch((error: unknown) => {
        if (error instanceof AbortedError) {
            throw error;
        }
    });
    if (answer.status === 200) {
        return 'found';
    }
    if (answer.status === 404) {
        return 'missing';
    }
    return answer.status === 403 ? 'forbidden' : 'failed';
}

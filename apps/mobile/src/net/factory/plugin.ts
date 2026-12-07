import type { AuthedFetch } from '../authed-fetch';
import { AbortedError } from '../errors';
import { readJson, readText } from '../read-body';

// Whether a Socio workspace has the Factory plugin, asked of the signed-in session right after sign-in
// and before anything is kept on the phone (the factory variant only; nothing in Socio's build imports
// it). It runs under Node in tests, so it loads no React Native package.
//
// The answer is the workspace view the app's own shell reads (`GET /api/workspace`, src/server/workspace/views.ts):
// its `plugins` lists the installed, enabled plugins this person may open, by audience, service plugins included
// (PluginService.launcher). Any signed-in member may ask, and the plugin needs to expose nothing: Factory is there
// when its id is listed. (A plugin data route would not do: the server serves those for bundled plugins only, and
// answers 403 for one that is not installed.) The path and the plugin's id are the two constants below.

/** The workspace view, where the person's plugins are listed. */
export const WORKSPACE_VIEW_PATH = '/api/workspace';

/** The Factory plugin's id in the workspace's plugin list. */
export const FACTORY_PLUGIN_ID = 'factory';

/**
 * What the check found.
 * - `found`: the person's plugin list has Factory.
 * - `missing`: the list was read and has no Factory: not installed, not enabled, or not open to this person (the
 *   server lists only what the person may open, so these look the same).
 * - `failed`: nothing could be said: offline, a timeout, a server error, an answer that isn't the workspace view.
 *   Never "missing".
 */
export type PluginCheck = 'found' | 'missing' | 'failed';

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
        answer = await request(WORKSPACE_VIEW_PATH, { method: 'GET', signal });
    } catch (error) {
        if (error instanceof AbortedError) {
            throw error;
        }
        return 'failed';
    }
    if (answer.status !== 200) {
        // The body isn't needed; reading it frees the connection. A body that can't be read changes nothing.
        await readText(answer, signal).catch((error: unknown) => {
            if (error instanceof AbortedError) {
                throw error;
            }
        });
        return 'failed';
    }
    let body: unknown;
    try {
        body = await readJson(answer, signal);
    } catch (error) {
        if (error instanceof AbortedError) {
            throw error;
        }
        return 'failed';
    }
    return pluginsOf(body) === null
        ? 'failed'
        : pluginsOf(body)?.includes(FACTORY_PLUGIN_ID) === true
          ? 'found'
          : 'missing';
}

/** The ids in the workspace view's `plugins` list, or null when the answer isn't a workspace view with one. */
export function pluginsOf(view: unknown): readonly string[] | null {
    if (typeof view !== 'object' || view === null || !('plugins' in view) || !Array.isArray(view.plugins)) {
        return null;
    }
    const ids: string[] = [];
    for (const entry of view.plugins as unknown[]) {
        if (typeof entry === 'object' && entry !== null && 'id' in entry && typeof entry.id === 'string') {
            ids.push(entry.id);
        }
    }
    return ids;
}

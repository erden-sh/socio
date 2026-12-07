import type { FetchFunction } from '../fetch-function';

import { BridgeError } from './bridge';

// Judging every request of a signed-in session, in one place, so no caller can bypass it (the
// screens' requests and the pairing's alike): a session that ended sends the person back to the
// step that fixes it. No React Native here, so Node tests hold it.

/**
 * What a finished request says about the sign-in: a 401 from the broker means its session ended (pair
 * again); a redirect the page was sent on means Access's cookie ended (Access's login again). Anything
 * else leaves the sign-in alone. The pairing request itself answers 401 for a wrong token, which is the
 * pairing screen's own to say.
 */
export function afterRequest(
    url: string,
    outcome: { readonly status: number } | { readonly redirected: true } | { readonly failed: true },
): 'pair' | 'access' | null {
    if ('redirected' in outcome) {
        return 'access';
    }
    if ('status' in outcome && outcome.status === 401 && !url.endsWith('/api/login')) {
        return 'pair';
    }
    return null;
}

export interface SessionEnded {
    /** Access's login must show again (its cookie ended); the page is reloaded to show it. */
    readonly access: () => void;
    /** The broker's session ended: pair again. */
    readonly pair: () => void;
}

/** `fetch` with every answer judged: the request still resolves or rejects as it would, after `ended` hears of it. */
export function guarded(fetch: FetchFunction, ended: SessionEnded): FetchFunction {
    return async (url, init) => {
        const response = await fetch(url, init).catch((error: unknown) => {
            if (error instanceof BridgeError && error.reason === 'redirected') {
                ended.access();
            }
            throw error;
        });
        if (afterRequest(url, { status: response.status }) === 'pair') {
            ended.pair();
        }
        return response;
    };
}

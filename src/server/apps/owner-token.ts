import type { DataTokenScope } from '@socio/foundation/http/app-env';

import { DataTokenScopeChanged, type DataTokensShape } from '../dataspace/contract.js';

/** How many times an app's token is issued again while its owner keeps changing. */
const OWNER_TOKEN_TRIES = 3;

/**
 * An app's data token for its owner as of now (CB-360). Issuing waits for
 * the database, so the app may change owner meanwhile, on any runtime: the
 * owner is checked again in the transaction that writes the row, and once
 * it is stored, and the token is issued again for the new owner when it
 * changed (the transfer's revocation ends a row it missed).
 */
export async function issueForOwner(
    tokens: Pick<DataTokensShape, 'issue'>,
    owner: () => string,
    scope: (userId: string) => Omit<DataTokenScope, 'expiresAt'>,
    ttlMs: number,
): Promise<{ token: string; userId: string }> {
    for (let tries = 1; ; tries++) {
        const userId = owner();
        try {
            const token = await tokens.issue(scope(userId), ttlMs, () => owner() === userId);
            if (owner() === userId) {
                return { token, userId };
            }
        } catch (error) {
            if (!(error instanceof DataTokenScopeChanged)) {
                throw error;
            }
        }
        if (tries >= OWNER_TOKEN_TRIES) {
            throw new DataTokenScopeChanged();
        }
    }
}

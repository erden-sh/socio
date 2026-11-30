/*
 * The refusal Space access throws (CB-181). Moved from
 * `src/server/spaces/contract.ts`, which re-exports it, so the workspace's
 * routes, which sit below spaces in the folder order, can catch it with
 * `instanceof` too.
 */
import type { ErrorParams } from '@socio/shared/api-error';

import { withErrorParams } from '../http/error-body.js';

/**
 * A refusal: 404 when the person can't see the Space, else 403, 409 or 400.
 * Caught with `instanceof` in spaces, workspace, pages, agents and web; kept a plain `Error` so its
 * name and message stay what they are today. `code` is the answer's error code
 * (`spaces.<reason>`, docs/I18N.md "Error codes"), and `params` the values its
 * English names, kept off the error's enumerable fields (`withErrorParams`).
 */
export class SpaceAccessError extends Error {
    constructor(
        message: string,
        readonly status: 400 | 403 | 404 | 409,
        readonly code: SpaceErrorCode,
        params?: ErrorParams,
    ) {
        super(message);
        this.name = 'SpaceAccessError';
        withErrorParams(this, params);
    }
}

/** A Spaces error code: `spaces.<reason>`, with its words in `errors:spaces.<reason>`. */
export type SpaceErrorCode = `spaces.${string}`;

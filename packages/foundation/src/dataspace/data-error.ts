/**
 * The data space's error (moved from `src/server/dataspace/sql.ts`, which
 * re-exports it): eight features throw or catch it, so it lives below them.
 * A plain `Error` subclass on purpose: its `name`, `String()` and JSON stay
 * what they were (a tagged error comes later, after a check of what callers
 * show).
 */

import type { ErrorParams } from '@socio/shared/api-error';

import { withErrorParams } from '../http/error-body.js';

/**
 * Raised for anything the caller can fix; the message is safe to show.
 * `code` is the answer's error code (`dataspace.<reason>`, docs/I18N.md
 * "Error codes"), and `params` the values its English names, kept off the
 * error's enumerable fields so no log prints them (`withErrorParams`).
 */
export class DataError extends Error {
    constructor(
        message: string,
        readonly status: 400 | 403 | 404 | 409 | 413 | 415 | 429 | 503 | 504 = 400,
        readonly code?: string,
        params?: ErrorParams,
    ) {
        super(message);
        withErrorParams(this, params);
    }
}

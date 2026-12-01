import { withErrorParams } from '@socio/foundation/http/error-body';
import type { InferencePurpose } from '@socio/foundation/turns/inference-purpose';
import type { ErrorParams } from '@socio/shared/api-error';

export const PERSONAL_PURPOSES: ReadonlySet<InferencePurpose> = new Set(['chat', 'scheduled', 'approval']);

/**
 * A failure a kind's `connect` reports to the user as is (HTTP `status`).
 * `code` is the answer's error code (`inference.<reason>`) where the text is
 * ours, `params` the values its English names, kept off the error's
 * enumerable fields (`withErrorParams`). Without a code (a sign-in
 * request's own words), the answer is the English alone.
 */
export class ByoError extends Error {
    constructor(
        message: string,
        readonly status: 400 | 404 | 409 | 429 | 502 = 400,
        readonly code?: string,
        params?: ErrorParams,
    ) {
        super(message);
        withErrorParams(this, params);
    }
}

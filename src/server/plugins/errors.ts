import { withErrorParams } from '@socio/foundation/http/error-body';
import type { ErrorParams } from '@socio/shared/api-error';

/**
 * A plugin tool's or data route's refusal: a sentence the caller can act
 * on, and the HTTP status it maps to. Never a stack. `code` is a data
 * route's answer code (`plugins.<reason>`, docs/I18N.md "Error codes"), and
 * `params` the values its English names, kept off the error's enumerable
 * fields (`withErrorParams`): a tool result carries the message alone.
 */
export class PluginToolError extends Error {
    constructor(
        message: string,
        readonly status: 400 | 403 | 404 | 409 = 400,
        readonly code?: string,
        params?: ErrorParams,
    ) {
        super(message);
        withErrorParams(this, params);
    }
}

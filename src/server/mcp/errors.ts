import { withErrorParams } from '@socio/foundation/http/error-body';
import type { ErrorParams } from '@socio/shared/api-error';

import { McpConnectionError } from './contract.js';

/**
 * A refused request: its message, the HTTP status to answer (400 unless
 * given), and the answer's error code (`mcp.<reason>`, docs/I18N.md "Error
 * codes") with the values its English names, kept off the error's
 * enumerable fields (`withErrorParams`).
 */
export const mcpError = (message: string, status = 400, code?: string, params?: ErrorParams) =>
    withErrorParams(new McpConnectionError({ message, status, ...(code ? { code } : {}) }), params);

export const mcpAssert: (
    value: unknown,
    message: string,
    status?: number,
    code?: string,
    params?: ErrorParams,
) => asserts value = (value, message, status, code, params) => {
    if (!value) {
        throw mcpError(message, status, code, params);
    }
};

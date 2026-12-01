/**
 * API error bodies on the server (`@socio/shared/api-error`, docs/I18N.md
 * "Error codes"): `{ error, code, params? }`.
 *
 * `params` may hold workspace data (an issue key, a component's name), so an
 * error keeps them where nothing that prints or copies it finds them: a
 * non-enumerable symbol property, which `console.error(error)`,
 * `util.inspect`, `JSON.stringify`, a spread and `structuredClone` all skip,
 * like Effect's own rendering of a failure. Only `errorBody` reads them back,
 * for the answer to the person who asked. Never log a body.
 */
import type { ApiErrorBody, ErrorParams } from '@socio/shared/api-error';

const PARAMS = Symbol('socio/error-params');

/** `error` with `params` kept out of sight (above); `error` itself, for a throw. */
export function withErrorParams<E extends object>(error: E, params: ErrorParams | undefined): E {
    if (params && Object.keys(params).length) {
        Object.defineProperty(error, PARAMS, { value: Object.freeze({ ...params }), enumerable: false });
    }
    return error;
}

/** The params `withErrorParams` kept on `error`, if any. */
export function errorParamsOf(error: unknown): ErrorParams | undefined {
    return error && typeof error === 'object' ? (error as { [PARAMS]?: ErrorParams })[PARAMS] : undefined;
}

/** An answer's body: the English, its code, and its params when there are any. */
export function errorBody(error: string, code: string, params?: ErrorParams): ApiErrorBody {
    return params && Object.keys(params).length ? { error, code, params } : { error, code };
}

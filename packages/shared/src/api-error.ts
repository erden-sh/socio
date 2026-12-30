/**
 * The body of an API error, for the server and every client (docs/I18N.md,
 * "Error codes"). No React and no platform: Hermes runs it too.
 *
 *     { error: 'Comment not found.', code: 'issues.comment_not_found' }
 *     { error: 'There is no CB-12.', code: 'issues.blocker_not_found', params: { issue: 'CB-12' } }
 *
 * - `error` is the server's English, always a plain string. A client that
 *   knows no code (an older build, an installed app) shows it as it is.
 * - `code` names what went wrong: `<feature>.<reason>` for new codes. The
 *   web translates it from the feature's namespace (`errors.<feature>:<reason>`,
 *   `errorEntry`) with `params` as the values, and falls back to `error` when
 *   its dictionary has no such key. The codes the
 *   server sent before (`client_update_required`, `draining`, `not_found`…)
 *   keep their exact ids: installed apps compare them.
 * - `params` hold the values the English names (an issue key, a limit, a
 *   component's name), for the translation to place. They may be workspace
 *   data: shown to the person who asked, never logged, and never part of
 *   anything that leaves the server.
 */

/** A translation's values: what `error` names, by the variable names the dictionary uses. */
export type ErrorParams = Readonly<Record<string, string | number>>;

/** An API error, as the server sends it and the clients read it. */
export interface ApiErrorBody {
    readonly error: string;
    readonly code?: string;
    readonly params?: ErrorParams;
}

/**
 * The shape of a new code: `<feature>.<reason>`, lowercase words joined by
 * `_` (`issues.comment_not_found`). The codes from before keep theirs.
 */
export const ERROR_CODE = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$/;

/**
 * i18next reads a key ending in a plural form (`_one`, `_many`, `_other`…)
 * as that form of another key, so two codes from before can't be keys as
 * they are: their keys are these. The codes on the wire stay the same.
 */
export const ERROR_KEY_EXCEPTIONS: Readonly<Record<string, string>> = {
    already_linked_other: 'already_linked_elsewhere',
    too_many: 'too_many_tries',
};

/** A key ending in a CLDR plural form, which i18next would read as a plural. */
export const PLURAL_SUFFIX = /_(?:zero|one|two|few|many|other)$/;

/** The error key for `code`: the code itself, but for ERROR_KEY_EXCEPTIONS. Its words are at `errorEntry(key)`. */
export const errorKey = (code: string) => ERROR_KEY_EXCEPTIONS[code] ?? code;

/** Where the codes from before, which name no feature, have their words. */
export const COMMON_ERRORS = 'errors.common';

/** The features whose words are in a namespace of another name. */
const ERROR_NAMESPACES: ReadonlyMap<string, string> = new Map([['workspace-secrets', 'workspace-vault']]);

/** A feature's part of an error key: what a namespace's name allows. */
const ERROR_FEATURE = /^[a-z][a-z0-9-]*$/;

/**
 * Where an error key's words are (docs/I18N.md, "Error codes"): one
 * namespace per feature, named by the key's first part (or by
 * ERROR_NAMESPACES), holding the rest of the key. `auth.consent_expired` is `consent_expired` in `errors.auth`, and
 * `auth.ba.invalid_token` is `ba.invalid_token` there; a key with no feature,
 * a code from before (`not_found`, `BANNED_USER`), is itself in
 * `errors.common`. Undefined for a key no namespace could hold (a feature
 * part in another shape, from a newer server): its English shows.
 */
export function errorEntry(key: string): { readonly ns: string; readonly key: string } | undefined {
    const dot = key.indexOf('.');
    if (dot === -1) {
        return key ? { ns: COMMON_ERRORS, key } : undefined;
    }
    const feature = key.slice(0, dot);
    const rest = key.slice(dot + 1);
    return ERROR_FEATURE.test(feature) && feature !== 'common' && rest
        ? { ns: `errors.${ERROR_NAMESPACES.get(feature) ?? feature}`, key: rest }
        : undefined;
}

/** At most this many params, each a name of up to 40 characters and a value of up to 500. */
const PARAMS_MAX = 8;
const PARAM_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const PARAM_VALUE_MAX = 500;

/** `params` as a client may pass them to a translation: only names and plain values, or nothing. */
function readParams(value: unknown): ErrorParams | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > PARAMS_MAX) {
        return undefined;
    }
    const params: Record<string, string | number> = {};
    for (const [name, one] of entries) {
        const plain =
            (typeof one === 'string' && one.length <= PARAM_VALUE_MAX) ||
            (typeof one === 'number' && Number.isFinite(one));
        if (!PARAM_NAME.test(name) || !plain) {
            return undefined;
        }
        params[name] = one;
    }
    return params;
}

/**
 * A body as a client read it: `paramsRejected` when it sent `params` that
 * weren't in shape, so they were dropped. A translation would miss its
 * values then, so the client shows `error` instead (the code stays, for
 * whatever compares it).
 */
export interface ReadApiErrorBody extends ApiErrorBody {
    readonly paramsRejected?: true;
}

/**
 * An error body read from an answer the client didn't check yet: the
 * `error` string, and `code` and `params` when they have the right shape
 * (a malformed `params` is dropped and marked `paramsRejected`).
 * Undefined when there is no `error` string.
 */
export function readApiErrorBody(data: unknown): ReadApiErrorBody | undefined {
    if (!data || typeof data !== 'object' || typeof (data as { error?: unknown }).error !== 'string') {
        return undefined;
    }
    const { error, code, params } = data as { error: string; code?: unknown; params?: unknown };
    const coded = typeof code === 'string' && code.length > 0 && code.length <= 100;
    const read = coded ? readParams(params) : undefined;
    return {
        error,
        ...(coded ? { code } : {}),
        ...(read && Object.keys(read).length ? { params: read } : {}),
        ...(coded && params !== undefined && !read ? { paramsRejected: true as const } : {}),
    };
}

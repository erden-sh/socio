import {
    cellConflict,
    type CellConflict,
    datasetFileUploaded,
    type DatasetFileUploaded,
    exportTooLarge,
    type ExportTooLarge,
    fieldConflict,
    type FieldConflict,
    type FieldSettingsRequest,
    fieldSettingsResponse,
    type FieldSettingsResponse,
    fieldSettingsSaved,
    type FieldSettingsSaved,
    invalidWrite,
    type InvalidWrite,
    type NewViewDefinition,
    optionsInUse,
    type OptionsInUse,
    PEOPLE_DIRECTORY_PATH,
    PEOPLE_LOOKUP_PATH,
    peopleDirectory,
    type PeopleDirectory,
    peopleLookup,
    type PeopleLookup,
    rowChanges,
    type RowChanges,
    rowLookup,
    type RowLookup,
    rowWritten,
    type RowWritten,
    VIEW_WRITE_LIMITS,
    viewConflict,
    type ViewConflict,
    viewDefinitionResponse,
    type ViewDefinitionResponse,
    viewDraftSaved,
    type ViewDraftSaved,
    viewExportSearch,
    viewIndexPage,
    type ViewIndexPage,
    type ViewIndexRequest,
    VIEW_READ_CODES,
    VIEW_STAMP_CODES,
    VIEW_WRITE_CODES,
    viewListResponse,
    type ViewListResponse,
    type ViewReadCode,
    type ViewRow,
    viewRoutes,
    viewRowsPage,
    type ViewRowsPage,
    type ViewRowsRequest,
    viewSaved,
    type ViewSaved,
    type WriteCell,
} from '@socio/shared/dataset-views/contract';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';
import { DATASET_VIEWS_SCHEMA } from '@socio/shared/dataset-views/schema';
import { changesAction, lookupBatches, planReconcile, reconcileOrRefetch } from '@socio/shared/dataset-views/sync';

import type { AuthedFetch, RawUpload } from '../net/authed-fetch';
import { readJson, readText } from '../net/read-body';

import { HttpError, httpError } from './errors';

// A dataset view's data (CB-469; CB-451), behind one
// interface, `ViewSource`, so the screens never know where it comes from:
// - `createLiveViewSource`: the contract's routes, every path from shared's
//   `viewRoutes` (key-safe: a row key is JCS JSON, always encoded), every
//   answer parsed by the shared zod schemas, the GETs conditional (an ETag kept
//   in memory, a 304 answered from the copy). Reads throw `ViewSourceError`
//   (a 404 is "not served": server v0.51.0 serves none of them).
//   Writes answer an outcome, never throw: saved, a conflict with what is
//   there now (`cell_conflict`, `view_conflict`, `field_conflict`), the
//   options still in use, a new row's problems, or `Refused`, whose `code` is
//   the server's (`VIEW_WRITE_CODES`) or the phone's own (`LOCAL_WRITE_CODES`),
//   worded by `refusalCopy` (src/shell/dataset-writes.ts), never by the
//   server's text.
// - `createFixtureViewSource` (fixture-source.ts): the shared fixtures, the
//   write fixtures included, until the server serves views.
// - `reconcileSpan`: a restore without a full resync, over either.
// No React Native: tests/sync runs it under Node.

/** What a cell edit sends: the field, the value as read, and the new one. */
export interface CellEdit {
    readonly field: string;
    /** The raw value as the phone read it: what the compare-and-set compares. */
    readonly from: unknown;
    readonly to: WriteCell;
}

/** The codes the phone gives a write the server didn't refuse in words of its own. */
export const LOCAL_WRITE_CODES = {
    /** No answer: offline, or the request broke off. */
    network: 'network',
    /** 429: too many at once (uploads). */
    rateLimited: 'rate_limited',
    /** A 404 with no code: a server before the route existed. */
    notServed: 'not_served',
    /** An answer that isn't the contract's shape. */
    unreadable: 'unreadable',
    /** Any other refusal without a code. */
    failed: 'failed',
} as const;

/** A write the server (or the network) refused, with what the screen needs to word it. */
export interface Refused {
    readonly outcome: 'refused';
    /** null: no answer. */
    readonly status: number | null;
    /** `VIEW_WRITE_CODES` or `LOCAL_WRITE_CODES`. */
    readonly code: string;
    /** The server's words, for logs only: the screens word the code. */
    readonly error: string;
    /** The refusal's body as parsed: a 400's problems, a 413's counts. */
    readonly body: unknown;
    /** A 429's Retry-After, in seconds. */
    readonly retryAfterSeconds?: number;
}

export type CellEditResult =
    | { readonly outcome: 'saved'; readonly written: RowWritten }
    /** `409 cell_conflict`: the value now there and the whole row, for Keep mine or Take theirs. */
    | { readonly outcome: 'conflict'; readonly conflict: CellConflict }
    | Refused;

export type DraftResult = { readonly outcome: 'saved'; readonly saved: ViewDraftSaved } | Refused;
export type DropDraftResult = { readonly outcome: 'saved' } | Refused;

export type ViewSaveResult =
    | { readonly outcome: 'saved'; readonly saved: ViewSaved }
    /** `409 view_conflict`: the stored view, who saved it and the difference. */
    | { readonly outcome: 'conflict'; readonly conflict: ViewConflict }
    | Refused;

export type ViewCreateResult = { readonly outcome: 'saved'; readonly saved: ViewSaved } | Refused;

export type RowCreateResult =
    /** `replayed`: a 200 for a `createId` already used, the row it made as it is now. */
    | { readonly outcome: 'created'; readonly written: RowWritten; readonly replayed: boolean }
    /** `400 invalid`: each problem with its path (`$.values.title`). */
    | { readonly outcome: 'invalid'; readonly invalid: InvalidWrite }
    | Refused;

export type FieldSaveResult =
    | { readonly outcome: 'saved'; readonly saved: FieldSettingsSaved }
    | { readonly outcome: 'conflict'; readonly conflict: FieldConflict }
    /** `409 options_in_use`: send again with `confirmRemovedOptions` to remove them anyway. */
    | { readonly outcome: 'in-use'; readonly inUse: OptionsInUse }
    | Refused;

export type UploadResult = { readonly outcome: 'uploaded'; readonly uploaded: DatasetFileUploaded } | Refused;

export type ExportResult =
    /** The CSV as the server wrote it, and the file name it gave. */
    | { readonly outcome: 'csv'; readonly name: string; readonly text: string }
    | { readonly outcome: 'too-large'; readonly tooLarge: ExportTooLarge }
    | Refused;

/** A new row's or a cell's file, as the attach picker gives it. */
export interface DatasetUpload {
    readonly body: RawUpload['body'];
    readonly name: string;
    /** Its MIME type, advisory (the server checks the content). */
    readonly type?: string;
    readonly bytes: number;
}

/** The field settings a save sends: `schema` is the source's. */
export type FieldSave = Omit<FieldSettingsRequest, 'schema'>;

/**
 * Why a read failed, in terms a screen can word:
 * - `not-served`: a 404 with no code of the data routes' (a server before step 8, or the
 *   `dataset-views` flag off: `flags.unavailable`);
 * - `gone`: a 404 the data routes coded (`dataspace.view_not_found`, a dataset the person
 *   no longer reads);
 * - `cursor-stale`: `409 cursor_stale`, the view changed since its first page, or a cursor the
 *   server didn't take (`dataspace.cursor_invalid`): read it again from the top, its definition
 *   with it;
 * - `analytical`: `dataspace.view_analytical`, an analytical table's views read no rows yet;
 * - `layout`: `dataspace.view_layout_unsupported`, a layout this server doesn't read yet;
 * - `invalid`: a 400 the read can't be sent as (`invalid`, `dataspace.spec_problems`,
 *   `dataspace.view_no_rowid`);
 * - `too-large`: a 413 (`dataspace.view_row_too_large`, `…view_index_incomplete`,
 *   `…view_key_too_long`, `…view_too_large`);
 * - `no-stamps`: an index of a table without a key (`dataspace.view_no_stamps`): read it again;
 * - `preparing`: a 503 while the dataset's row stamps are built in the background, after an
 *   upgrade (`dataspace.stamps_preparing`, with its progress in `params`, or
 *   `dataspace.stamps_not_ready`, the setup just starting): read it again shortly;
 * - `no-space`: `503 dataspace.stamps_no_space`, the server's disk can't hold the stamps: a read
 *   succeeds again only once an admin frees space;
 * - `refused`: 403;
 * - `offline`: no answer at all;
 * - `failed`: anything else (the query limits among them: `dataspace.query_rate_limited`,
 *   `dataspace.query_timeout`).
 */
export type ViewSourceErrorKind =
    | 'not-served'
    | 'gone'
    | 'cursor-stale'
    | 'analytical'
    | 'layout'
    | 'invalid'
    | 'too-large'
    | 'no-stamps'
    | 'preparing'
    | 'no-space'
    | 'refused'
    | 'offline'
    | 'failed';

/**
 * Every read code of the shared contract (`VIEW_READ_CODES`) and the kind a refused read with it
 * is. A `Record` over the codes, so a code shared adds fails the app's typecheck until it is
 * placed here (and worded: `READ_CODE_COPY`, src/shell/dataset-reads.ts).
 */
export const READ_CODE_KINDS: Readonly<Record<ViewReadCode, ViewSourceErrorKind>> = {
    [VIEW_READ_CODES.flagsUnavailable]: 'not-served',
    [VIEW_READ_CODES.datasetNotFound]: 'gone',
    [VIEW_READ_CODES.tableMissing]: 'gone',
    [VIEW_READ_CODES.viewNotFound]: 'gone',
    [VIEW_READ_CODES.tokenUserOnly]: 'refused',
    [VIEW_READ_CODES.viewAnalytical]: 'analytical',
    [VIEW_READ_CODES.viewLayoutUnsupported]: 'layout',
    [VIEW_READ_CODES.viewNoStamps]: 'no-stamps',
    [VIEW_READ_CODES.viewNoRowid]: 'invalid',
    [VIEW_READ_CODES.cursorInvalid]: 'cursor-stale',
    [VIEW_READ_CODES.cursorStale]: 'cursor-stale',
    [VIEW_READ_CODES.specProblems]: 'invalid',
    [VIEW_READ_CODES.viewIndexIncomplete]: 'too-large',
    [VIEW_READ_CODES.viewRowTooLarge]: 'too-large',
    [VIEW_READ_CODES.viewKeyTooLong]: 'too-large',
    [VIEW_READ_CODES.viewTooLarge]: 'too-large',
    [VIEW_READ_CODES.queryRateLimited]: 'failed',
    [VIEW_READ_CODES.queryTimeout]: 'failed',
};

/** Whether a code is one of the shared contract's read codes. */
export const isReadCode = (code: string | null | undefined): code is ViewReadCode =>
    typeof code === 'string' && Object.hasOwn(READ_CODE_KINDS, code);

export class ViewSourceError extends Error {
    override name = 'ViewSourceError';
    constructor(
        readonly kind: ViewSourceErrorKind,
        message: string,
        readonly status: number | null = null,
        /** The server's `code`, when it sent one. */
        readonly code: string | null = null,
        /** The refusal's `params` (a `preparing` read's `done`, `total` and `percent`), when it sent them. */
        readonly params: Readonly<Record<string, unknown>> | null = null,
        /** The answer's `Retry-After`, in seconds, when it sent one. */
        readonly retryAfterSeconds: number | null = null,
    ) {
        super(message);
    }
}

/** The ETags a live source sends back: kept in memory, or seeded from a stored copy (view-pages.ts). */
export interface ViewTags {
    get(path: string): { readonly etag: string; readonly body: unknown } | undefined;
    set(path: string, etag: string, body: unknown): void;
}

export function createViewTags(): ViewTags {
    const held = new Map<string, { etag: string; body: unknown }>();
    return {
        get: (path) => held.get(path),
        set: (path, etag, body) => void held.set(path, { etag, body }),
    };
}

/** Which table of which dataset. */
export interface TableRef {
    readonly datasetId: string;
    readonly table: string;
}

export interface ViewSource {
    /** Whether this source reads the workspace (false: the fixtures). */
    readonly live: boolean;
    /** The GETs' ETags, for a stored copy to keep and seed (the live source's only). */
    readonly tags?: ViewTags;
    list(ref: TableRef): Promise<ViewListResponse>;
    definition(ref: TableRef, viewId: string): Promise<ViewDefinitionResponse>;
    rows(ref: TableRef, viewId: string, request: ViewRowsRequest): Promise<ViewRowsPage>;
    index(ref: TableRef, viewId: string, request: ViewIndexRequest): Promise<ViewIndexPage>;
    lookup(ref: TableRef, keys: readonly string[]): Promise<RowLookup>;
    changes(ref: TableRef, since: string): Promise<RowChanges>;
    /** Every field's settings, with whether the person may change them. */
    fields(ref: TableRef): Promise<FieldSettingsResponse>;
    /** The workspace's active people, for a person field's picker. */
    people(): Promise<PeopleDirectory>;
    /** Names for person ids, deactivated people included (`active: false`), in batches of 500. */
    lookupPeople(ids: readonly string[]): Promise<PeopleLookup>;

    /** The person's draft of a view, saved whole, parts this client can't read included. */
    saveDraft(ref: TableRef, viewId: string, definition: ViewDefinition, baseVersion: number): Promise<DraftResult>;
    dropDraft(ref: TableRef, viewId: string): Promise<DropDraftResult>;
    /** Save for everyone (or the owner's personal view): `overwrite` is a conflict's Keep mine. */
    saveView(
        ref: TableRef,
        viewId: string,
        definition: ViewDefinition,
        baseVersion: number,
        overwrite?: boolean,
    ): Promise<ViewSaveResult>;
    /** Save as a new view; `fromDraft` names the view whose draft it was, which goes once saved. */
    createView(ref: TableRef, definition: NewViewDefinition, fromDraft?: string): Promise<ViewCreateResult>;
    editCell(ref: TableRef, key: string, edit: CellEdit): Promise<CellEditResult>;
    /** A new row; the same `createId` again answers the row it made (a replay adds nothing). */
    createRow(ref: TableRef, values: Readonly<Record<string, WriteCell>>, createId?: string): Promise<RowCreateResult>;
    saveField(ref: TableRef, field: string, save: FieldSave): Promise<FieldSaveResult>;
    /** One file into the dataset's attachments; a cell edit or a new row then names its id. */
    uploadFile(datasetId: string, upload: DatasetUpload): Promise<UploadResult>;
    /** The view as CSV, what it shows as the person; `useDraft` defaults to true, as a read. */
    exportCsv(ref: TableRef, viewId: string, options: { useDraft?: boolean; name: string }): Promise<ExportResult>;
}

/**
 * The view routes' URLs as the phone sends them: shared's `viewRoutes`, with the GETs' query
 * strings, and the rows' and index's `timeZone` (the device's IANA zone: relative dates resolve in
 * it, and a cursor holds to the zone its first page was read in).
 */
export function viewUrls({ datasetId, table }: TableRef, timeZone?: string) {
    const routes = viewRoutes(datasetId, table);
    const schema = `schema=${DATASET_VIEWS_SCHEMA}`;
    const zone = timeZone === undefined ? '' : `?timeZone=${encodeURIComponent(timeZone)}`;
    return {
        ...routes,
        rowsRead: (viewId: string) => `${routes.rowsPage(viewId)}${zone}`,
        indexRead: (viewId: string) => `${routes.index(viewId)}${zone}`,
        list: `${routes.views}?${schema}`,
        definition: (viewId: string) => `${routes.view(viewId)}?${schema}`,
        changesSince: (since: string) => `${routes.changes}?since=${encodeURIComponent(since)}&${schema}`,
        fieldList: `${routes.fields}?${schema}`,
        exportUrl: (viewId: string, useDraft?: boolean) =>
            `${routes.exportCsv(viewId)}?${viewExportSearch({
                schema: DATASET_VIEWS_SCHEMA,
                ...(useDraft === undefined ? {} : { useDraft }),
            })}`,
    };
}

/** The file name a `Content-Disposition` gives (RFC 6266, `filename*` first), made safe to write. */
export function attachmentName(header: string | null, fallback: string): string {
    let name: string | undefined;
    if (header !== null) {
        const star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(header);
        if (star?.[2] !== undefined) {
            try {
                name = decodeURIComponent(star[2].trim());
            } catch {
                name = undefined;
            }
        }
        if (name === undefined) {
            const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(header);
            name = (plain?.[1] ?? plain?.[2])?.trim();
        }
    }
    return safeFileName(name === undefined || name === '' ? fallback : name);
}

/** A file name with no path, control or reserved characters, at most 120 characters. */
export function safeFileName(name: string): string {
    // oxlint-disable-next-line no-control-regex -- control characters are what it removes
    const unsafe = /[\u0000-\u001f\u007f/\\:*?"<>|]+/g;
    const cleaned = name
        .replace(unsafe, '-')
        .replace(/^[.\s-]+/, '')
        .trim();
    return (cleaned === '' ? 'export.csv' : cleaned).slice(0, 120);
}

const NOT_SERVED = 'This server doesn’t serve dataset views yet.';

/** The kind a refused read with one of the stamp codes (`VIEW_STAMP_CODES`) is. */
const STAMP_CODE_KINDS: Readonly<Record<string, ViewSourceErrorKind>> = {
    [VIEW_STAMP_CODES.preparing]: 'preparing',
    [VIEW_STAMP_CODES.notReady]: 'preparing',
    [VIEW_STAMP_CODES.noSpace]: 'no-space',
};

/** A refusal's `params`, when its body is the API's JSON with an object of them. */
function paramsOf(payload: unknown): Readonly<Record<string, unknown>> | null {
    const params =
        payload !== null && typeof payload === 'object' ? (payload as { params?: unknown }).params : undefined;
    return params !== null && typeof params === 'object' && !Array.isArray(params)
        ? (params as Record<string, unknown>)
        : null;
}

/** `Retry-After` in seconds: a number of them, or an HTTP date from `now`; null when absent or unreadable. */
export function retryAfterSeconds(header: string | null | undefined, now = Date.now()): number | null {
    const value = header?.trim();
    if (value === undefined || value === '') {
        return null;
    }
    if (/^\d+$/.test(value)) {
        return Number(value);
    }
    const at = Date.parse(value);
    return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now) / 1000));
}

/** The data routes' own codes: a 404 with one is the view or dataset gone, not the route. */
const DATA_CODE = /^dataspace\./;

/**
 * What a refused read is, by its status and `code` alone (never the server's text): a stamp code
 * (`VIEW_STAMP_CODES`) `preparing` or `no-space` with its `params` and `Retry-After`, a shared read
 * code by `READ_CODE_KINDS`, with a 404's `flags.unavailable` and any uncoded 404 not served, and a
 * newer server's `dataspace.` 404 gone; otherwise by the status.
 */
export function readErrorOf(error: HttpError): ViewSourceError {
    const { status, code = null } = error;
    const stamps = code !== null && Object.hasOwn(STAMP_CODE_KINDS, code) ? STAMP_CODE_KINDS[code]! : null;
    if (stamps !== null) {
        return new ViewSourceError(
            stamps,
            error.message,
            status,
            code,
            paramsOf(error.payload),
            retryAfterSeconds(error.retryAfter),
        );
    }
    const known = isReadCode(code) ? READ_CODE_KINDS[code] : null;
    const kind: ViewSourceErrorKind =
        status === 404
            ? known === 'gone' || (known === null && code !== null && DATA_CODE.test(code))
                ? 'gone'
                : 'not-served'
            : known !== null
              ? known
              : status === 413
                ? 'too-large'
                : status === 400 && code === VIEW_WRITE_CODES.invalid
                  ? 'invalid'
                  : status === 403
                    ? 'refused'
                    : 'failed';
    return new ViewSourceError(kind, kind === 'not-served' ? NOT_SERVED : error.message, status, code);
}

async function failure(error: unknown): Promise<never> {
    if (error instanceof HttpError) {
        throw readErrorOf(error);
    }
    if (error instanceof ViewSourceError) {
        throw error;
    }
    // No answer: the request never reached the server, or its body broke off.
    throw new ViewSourceError('offline', error instanceof Error ? error.message : String(error));
}

/** A failed answer as `Refused`: its code, else the phone's for the status. */
export function refusedOf(status: number, body: unknown, retryAfter: string | null = null): Refused {
    const parsed = (body !== null && typeof body === 'object' ? body : {}) as { error?: unknown; code?: unknown };
    const given = typeof parsed.code === 'string' && parsed.code !== '' ? parsed.code : null;
    // A 404 the view routes didn't code (`flags.unavailable`, the API's `api.not_found`) is a route
    // this server doesn't serve: cell edits and new rows come after step 8.
    const notServed =
        status === 404 && (given === null || !(given === VIEW_WRITE_CODES.rowGone || DATA_CODE.test(given)));
    const code =
        given !== null && !notServed
            ? given
            : status === 429
              ? LOCAL_WRITE_CODES.rateLimited
              : status === 404
                ? LOCAL_WRITE_CODES.notServed
                : LOCAL_WRITE_CODES.failed;
    const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
    return {
        outcome: 'refused',
        status,
        code,
        error: typeof parsed.error === 'string' ? parsed.error : `HTTP ${status}`,
        body,
        ...(Number.isFinite(seconds) && seconds >= 0 ? { retryAfterSeconds: seconds } : {}),
    };
}

const noAnswer = (error: unknown): Refused => ({
    outcome: 'refused',
    status: null,
    code: LOCAL_WRITE_CODES.network,
    error: error instanceof Error ? error.message : String(error),
    body: null,
});

const unreadable = (status: number, body: unknown, detail: string): Refused => ({
    outcome: 'refused',
    status,
    code: LOCAL_WRITE_CODES.unreadable,
    error: detail,
    body,
});

/** Parses an answer with its schema, or calls it unreadable: a write's answer never throws. */
type Schema<T> = {
    safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: Error };
};

function parsed<T, R>(schema: Schema<T>, status: number, body: unknown, then: (value: T) => R): R | Refused {
    const result = schema.safeParse(body);
    return result.success ? then(result.data) : unreadable(status, body, result.error.message);
}

export interface LiveViewSourceOptions {
    readonly fetch: AuthedFetch;
    readonly signal?: AbortSignal;
    /** The device's IANA zone, sent with every rows and index read (`?timeZone=`). */
    readonly timeZone?: string;
    /** Where the GETs' ETags are kept; in memory by default. */
    readonly tags?: ViewTags;
}

type Answer = { readonly ok: true; readonly status: number; readonly body: unknown; readonly response: Response };

/** The contract's routes on the workspace (step 8 and later). */
export function createLiveViewSource({
    fetch,
    signal,
    timeZone,
    tags = createViewTags(),
}: LiveViewSourceOptions): ViewSource {
    async function get(path: string): Promise<unknown> {
        try {
            const copy = tags.get(path);
            const response = await fetch(
                path,
                copy === undefined ? undefined : { headers: { 'if-none-match': copy.etag } },
            );
            if (response.status === 304 && copy !== undefined) {
                return copy.body;
            }
            if (!response.ok) {
                throw await httpError(response, signal);
            }
            const body = await readJson(response, signal);
            const etag = response.headers.get('etag');
            if (etag !== null) {
                tags.set(path, etag, body);
            }
            return body;
        } catch (error) {
            return failure(error);
        }
    }
    const post = async (path: string, json: unknown) => {
        try {
            const response = await fetch(path, { method: 'POST', json });
            if (!response.ok) {
                throw await httpError(response, signal);
            }
            return await readJson(response, signal);
        } catch (error) {
            return failure(error);
        }
    };
    /** A write: the answer's body when it is 2xx, else `Refused` with the refusal's body. */
    async function write(
        path: string,
        init: { method: string; json?: unknown; upload?: RawUpload; headers?: Record<string, string> },
    ): Promise<Answer | Refused> {
        let response: Response;
        try {
            response = await fetch(path, init);
        } catch (error) {
            return noAnswer(error);
        }
        try {
            const text = await readText(response, signal);
            let body: unknown = null;
            if (text !== '') {
                try {
                    body = JSON.parse(text);
                } catch {
                    body = text;
                }
            }
            return response.ok
                ? { ok: true, status: response.status, body, response }
                : refusedOf(response.status, body, response.headers.get('retry-after'));
        } catch (error) {
            return noAnswer(error);
        }
    }
    const isRefused = (answer: Answer | Refused): answer is Refused => 'outcome' in answer;
    const conflictOf = <T>(answer: Refused, code: string, schema: Schema<T>): { readonly found: T } | Refused | null =>
        answer.status === 409 && answer.code === code
            ? parsed(schema, 409, answer.body, (found: T) => ({ found }))
            : null;

    return {
        live: true,
        tags,
        list: async (ref) => viewListResponse.parse(await get(viewUrls(ref).list)),
        definition: async (ref, viewId) => viewDefinitionResponse.parse(await get(viewUrls(ref).definition(viewId))),
        rows: async (ref, viewId, request) =>
            viewRowsPage.parse(
                await post(viewUrls(ref, timeZone).rowsRead(viewId), { ...request, schema: DATASET_VIEWS_SCHEMA }),
            ),
        index: async (ref, viewId, request) =>
            viewIndexPage.parse(
                await post(viewUrls(ref, timeZone).indexRead(viewId), { ...request, schema: DATASET_VIEWS_SCHEMA }),
            ),
        lookup: async (ref, keys) =>
            rowLookup.parse(await post(viewUrls(ref).lookup, { schema: DATASET_VIEWS_SCHEMA, keys: [...keys] })),
        changes: async (ref, since) => rowChanges.parse(await get(viewUrls(ref).changesSince(since))),
        fields: async (ref) => fieldSettingsResponse.parse(await get(viewUrls(ref).fieldList)),
        people: async () => peopleDirectory.parse(await get(PEOPLE_DIRECTORY_PATH)),
        async lookupPeople(ids) {
            const users: PeopleLookup['users'] = {};
            const unique = [...new Set(ids)];
            for (let at = 0; at < unique.length; at += VIEW_WRITE_LIMITS.lookupPeople) {
                const batch = unique.slice(at, at + VIEW_WRITE_LIMITS.lookupPeople);
                const answer = peopleLookup.parse(
                    await post(PEOPLE_LOOKUP_PATH, { schema: DATASET_VIEWS_SCHEMA, ids: batch }),
                );
                Object.assign(users, answer.users);
            }
            return { schema: DATASET_VIEWS_SCHEMA, users };
        },

        async saveDraft(ref, viewId, definition, baseVersion) {
            const answer = await write(viewUrls(ref).draft(viewId), {
                method: 'PUT',
                json: { schema: DATASET_VIEWS_SCHEMA, definition, baseVersion },
            });
            return isRefused(answer)
                ? answer
                : parsed(viewDraftSaved, answer.status, answer.body, (saved) => ({ outcome: 'saved' as const, saved }));
        },
        async dropDraft(ref, viewId) {
            const answer = await write(viewUrls(ref).draft(viewId), { method: 'DELETE' });
            return isRefused(answer) ? answer : { outcome: 'saved' };
        },
        async saveView(ref, viewId, definition, baseVersion, overwrite) {
            const answer = await write(viewUrls(ref).view(viewId), {
                method: 'PUT',
                json: {
                    schema: DATASET_VIEWS_SCHEMA,
                    definition,
                    baseVersion,
                    ...(overwrite === true ? { overwrite: true } : {}),
                },
            });
            if (isRefused(answer)) {
                const conflict = conflictOf<ViewConflict>(answer, VIEW_WRITE_CODES.viewConflict, viewConflict);
                return conflict === null
                    ? answer
                    : 'found' in conflict
                      ? { outcome: 'conflict', conflict: conflict.found }
                      : conflict;
            }
            return parsed(viewSaved, answer.status, answer.body, (saved) => ({ outcome: 'saved' as const, saved }));
        },
        async createView(ref, definition, fromDraft) {
            const answer = await write(viewUrls(ref).views, {
                method: 'POST',
                json: { schema: DATASET_VIEWS_SCHEMA, definition, ...(fromDraft === undefined ? {} : { fromDraft }) },
            });
            return isRefused(answer)
                ? answer
                : parsed(viewSaved, answer.status, answer.body, (saved) => ({ outcome: 'saved' as const, saved }));
        },
        async editCell(ref, key, edit) {
            const answer = await write(viewUrls(ref).row(key), {
                method: 'PATCH',
                json: { schema: DATASET_VIEWS_SCHEMA, field: edit.field, from: edit.from ?? null, to: edit.to },
            });
            if (isRefused(answer)) {
                const conflict = conflictOf<CellConflict>(answer, VIEW_WRITE_CODES.cellConflict, cellConflict);
                return conflict === null
                    ? answer
                    : 'found' in conflict
                      ? { outcome: 'conflict', conflict: conflict.found }
                      : conflict;
            }
            return parsed(rowWritten, answer.status, answer.body, (written) => ({
                outcome: 'saved' as const,
                written,
            }));
        },
        async createRow(ref, values, createId) {
            const answer = await write(viewUrls(ref).rows, {
                method: 'POST',
                json: { schema: DATASET_VIEWS_SCHEMA, values, ...(createId === undefined ? {} : { createId }) },
            });
            if (isRefused(answer)) {
                if (answer.status === 400 && answer.code === VIEW_WRITE_CODES.invalid) {
                    return parsed(invalidWrite, 400, answer.body, (invalid) => ({
                        outcome: 'invalid' as const,
                        invalid,
                    }));
                }
                return answer;
            }
            return parsed(rowWritten, answer.status, answer.body, (written) => ({
                outcome: 'created' as const,
                written,
                replayed: answer.status === 200,
            }));
        },
        async saveField(ref, field, save) {
            const answer = await write(viewUrls(ref).field(field), {
                method: 'PUT',
                json: { ...save, schema: DATASET_VIEWS_SCHEMA },
            });
            if (isRefused(answer)) {
                const conflict = conflictOf<FieldConflict>(answer, VIEW_WRITE_CODES.fieldConflict, fieldConflict);
                if (conflict !== null) {
                    return 'found' in conflict ? { outcome: 'conflict', conflict: conflict.found } : conflict;
                }
                const inUse = conflictOf<OptionsInUse>(answer, VIEW_WRITE_CODES.optionsInUse, optionsInUse);
                if (inUse !== null) {
                    return 'found' in inUse ? { outcome: 'in-use', inUse: inUse.found } : inUse;
                }
                return answer;
            }
            return parsed(fieldSettingsSaved, answer.status, answer.body, (saved) => ({
                outcome: 'saved' as const,
                saved,
            }));
        },
        async uploadFile(datasetId, upload) {
            // Dataset-wide: `files` takes no table.
            const answer = await write(viewRoutes(datasetId, '').files, {
                method: 'POST',
                upload: {
                    body: upload.body,
                    name: upload.name,
                    ...(upload.type === undefined ? {} : { type: upload.type }),
                },
            });
            return isRefused(answer)
                ? answer
                : parsed(datasetFileUploaded, answer.status, answer.body, (uploaded) => ({
                      outcome: 'uploaded' as const,
                      uploaded,
                  }));
        },
        async exportCsv(ref, viewId, { useDraft, name }) {
            let response: Response;
            try {
                response = await fetch(viewUrls(ref).exportUrl(viewId, useDraft), {
                    headers: { accept: 'text/csv' },
                });
            } catch (error) {
                return noAnswer(error);
            }
            try {
                const text = await readText(response, signal);
                if (response.ok) {
                    // TextDecoder drops the UTF-8 byte-order mark the server writes, which
                    // spreadsheets read the encoding by: the file the phone shares keeps it.
                    return {
                        outcome: 'csv',
                        name: attachmentName(response.headers.get('content-disposition'), `${name}.csv`),
                        text: text.startsWith('\uFEFF') ? text : `\uFEFF${text}`,
                    };
                }
                let body: unknown = text;
                try {
                    body = JSON.parse(text);
                } catch {
                    // Not the API's JSON: worded by its status.
                }
                const refused = refusedOf(response.status, body, response.headers.get('retry-after'));
                if (response.status === 413 && refused.code === VIEW_WRITE_CODES.tooManyRows) {
                    return parsed(exportTooLarge, 413, body, (tooLarge) => ({
                        outcome: 'too-large' as const,
                        tooLarge,
                    }));
                }
                return refused;
            } catch (error) {
                return noAnswer(error);
            }
        },
    };
}

// ----- A restore, reconciled -----

/** A span the phone cached: its first page's request, its rows with their stamps, and what it weighs. */
export interface CachedSpan {
    readonly viewId: string;
    /** The span's first page read, as it was sent: the index reads the same. */
    readonly request: ViewRowsRequest;
    readonly rows: readonly ViewRow[];
    /** The span's cached bytes: the index costs about 40 a row. */
    readonly bytes: number;
}

/** What a span became after a sync. */
export type SpanSync =
    /** `changes` applied: the rows to drop and replace, and the token to ask from next. */
    | {
          readonly kind: 'applied';
          readonly rows: readonly ViewRow[];
          readonly removed: readonly string[];
          readonly token: string;
      }
    /** Reconciled by its index: kept rows untouched, only changed and new keys fetched. */
    | {
          readonly kind: 'reconciled';
          readonly rows: readonly ViewRow[];
          readonly kept: number;
          readonly fetched: number;
          readonly next: string | null;
          readonly token: string;
      }
    /** Read again: no stamps (`resync`), nothing cached, or a cache lighter than its index. */
    | { readonly kind: 'refetch'; readonly why: 'resync' | 'no-cache' | 'cheaper' };

/**
 * Syncs one cached span from `since`: `changes` applies in place; `reconcile: true` (a
 * restore, or a `since` below the floor) reads the span's `{ key, stamp }` index with the span's
 * own first request, following `next` only as deep as the span cached, drops keys it no longer
 * lists, looks up only the keys whose stamp differs or that the phone doesn't hold (in batches of
 * 500), and keeps every other row as it is. Never a full resync, unless there is nothing to compare
 * (`resync`) or the cache costs less to read again than its index.
 */
export async function reconcileSpan(
    source: ViewSource,
    ref: TableRef,
    span: CachedSpan,
    since: string,
): Promise<SpanSync> {
    const changes = await source.changes(ref, since);
    const action = changesAction(changes);
    if (action === 'resync') {
        return { kind: 'refetch', why: 'resync' };
    }
    if (action === 'apply') {
        const removed = new Set(changes.deleted.map((d) => d.key));
        const changed = new Map(changes.upserts.map((row) => [row.key, row]));
        return {
            kind: 'applied',
            rows: span.rows.filter((row) => !removed.has(row.key)).map((row) => changed.get(row.key) ?? row),
            removed: [...removed],
            token: changes.token,
        };
    }
    const choice = reconcileOrRefetch({ rows: span.rows.length, bytes: span.bytes });
    if (choice === 'refetch') {
        return { kind: 'refetch', why: span.rows.length === 0 ? 'no-cache' : 'cheaper' };
    }
    const { cursor, around, group, range, useDraft } = span.request;
    const entries: Array<{ key: string; stamp: string }> = [];
    let next: string | null = null;
    let token = changes.token;
    let request: ViewIndexRequest = {
        schema: DATASET_VIEWS_SCHEMA,
        ...(cursor === undefined ? {} : { cursor }),
        ...(around === undefined ? {} : { around }),
        ...(group === undefined ? {} : { group }),
        ...(range === undefined ? {} : { range }),
        ...(useDraft === undefined ? {} : { useDraft }),
    };
    for (;;) {
        const page = await source.index(ref, span.viewId, request);
        entries.push(...page.entries);
        token = page.datasetToken;
        next = page.next;
        if (next === null || entries.length >= span.rows.length) {
            break;
        }
        // Later index pages go by their cursor alone: `around` opens only the first.
        request = {
            schema: DATASET_VIEWS_SCHEMA,
            cursor: next,
            ...(group === undefined ? {} : { group }),
            ...(range === undefined ? {} : { range }),
        };
    }
    const plan = planReconcile(span.rows, entries);
    const fetched = new Map<string, ViewRow>();
    for (const keys of lookupBatches(plan.fetch)) {
        const answer = await source.lookup(ref, keys);
        for (const row of answer.rows) {
            fetched.set(row.key, row);
        }
    }
    const held = new Map(span.rows.map((row) => [row.key, row]));
    const keep = new Set(plan.keep);
    const rows: ViewRow[] = [];
    const seen = new Set<string>();
    for (const key of plan.order) {
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        const row = keep.has(key) ? held.get(key) : fetched.get(key);
        if (row !== undefined) {
            rows.push(row);
        }
    }
    return { kind: 'reconciled', rows, kept: plan.keep.length, fetched: fetched.size, next, token };
}

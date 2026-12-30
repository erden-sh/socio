/**
 * Dataset views, table layout (CB-451, build step 8): the routes of the
 * native view contract (`@socio/shared/dataset-views/contract`) over one
 * table of a dataset, for the person asking.
 *
 * - **Definitions** live in the app database (`data_views`): shared views
 *   (`dataset`), saved by people who may write the dataset, and anyone's
 *   personal views. Every table also has the implicit `default` view,
 *   never stored. A person's draft of a view is theirs alone
 *   (`data_view_drafts`). Saving refuses (every problem, with its path);
 *   loading forgives (a part that no longer fits its table is skipped and
 *   listed in `skipped`).
 * - **Saving for everyone** is a version check: a save from an older
 *   version answers `409 view_conflict` with the current definition and
 *   `diffViews`; nothing is merged and nothing is overwritten silently.
 * - **Rows** compile through the query spec compiler (`compileSpec`) and run
 *   through the data space's read-only query as the person, so their own
 *   access always applies. Pages go by keyset on the view's order then
 *   the key, with cursors this server signs; every row carries its stamp.
 *
 * - **Row writes** (build step 9): a cell edit is a compare-and-set on
 *   one field (`PATCH …/rows/:key`, `409 cell_conflict`), a new row may
 *   carry a `createId` that makes a replay add nothing (`POST …/rows`),
 *   both by people who may write the dataset (`rights.write`), through
 *   the data space, so row history and the audit name them. Tables
 *   without a key, analytical tables and plugin-written datasets take no
 *   person's writes.
 * - **CSV export** (`GET …/views/:viewId/export.csv`): the view's rows,
 *   as the person, through `csvField`'s formula guard, at most
 *   `VIEW_WRITE_LIMITS.exportRows`.
 *
 * - **Layouts** (build step 10): a table, a list and a gallery read
 *   pages as above, and a date-ordered one opens at today (`around`,
 *   `opensAt`). A board's first page sends every column (its group
 *   field's options, in `options.columns` order) with its count, its
 *   totals and its own cursor, and fills the first visible columns; then
 *   each column pages alone (`group`). A board's "Move to" is a cell
 *   edit. A calendar reads the rows of one range (`range`, dates in the
 *   viewer's zone, as filters read them) whose dates meet it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import type { ZodError } from 'zod';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { AGENT_DRAFT_LIMITS } from '@socio/shared/dashboards/api';
import type { CellValue, ColumnInfo, QueryResult, TableInfo } from '@socio/shared/data-types';
import { baseColumnType, NUMBER_KINDS, type FieldKind, type FieldSetting } from '@socio/shared/dataset-query/kinds';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { FilterNode, QueryMeasure, QuerySort, QuerySpec, SpecProblem } from '@socio/shared/dataset-query/spec';
import { QUERY_SPEC_LIMITS, specPath, zodProblems } from '@socio/shared/dataset-query/spec';
import {
    cellEditRequest,
    diffViews,
    rowCreateRequest,
    rowLookupRequest,
    rowsLimit,
    spanReadProblems,
    VIEW_READ_LIMITS,
    VIEW_WRITE_CODES,
    VIEW_WRITE_LIMITS,
    viewCreateRequest,
    viewExportQuery,
    viewDraftRequest,
    viewIndexRequest,
    viewRowsRequest,
    viewSaveRequest,
    type Cell,
    type CellConflict,
    type DateSpan,
    type ExportTooLarge,
    type FieldDisplay,
    type InvalidWrite,
    type RowLookup,
    type RowWritten,
    type ViewConflict,
    type ViewDefinitionResponse,
    type ViewDraftSaved,
    type ViewFile,
    type ViewGroup,
    type ViewIndexPage,
    type ViewLayoutUnsupported,
    type ViewListResponse,
    type ViewRights,
    type ViewRow,
    type ViewRowsPage,
    type ViewSaved,
    type ViewSummary,
    type ViewUser,
    type WriteRefusal,
} from '@socio/shared/dataset-views/contract';
import {
    VIEW_LAYOUTS,
    VIEW_TOTAL_OPS,
    viewDefinition,
    viewDefinitionProblems,
    type ViewDefinition,
    type ViewQuery,
} from '@socio/shared/dataset-views/definition';
import { cellItems, UNKNOWN_OPTION } from '@socio/shared/dataset-views/format';
import { boardColumns, resolveCompact, visibleFields } from '@socio/shared/dataset-views/presentation';
import {
    answerSchema,
    DATASET_VIEWS_SCHEMA,
    parseRowKey,
    parseStamp,
    rowidKey,
    rowKey,
    type KeyValue,
} from '@socio/shared/dataset-views/schema';
import { viaOf } from '@socio/shared/dataspace/write-via';
import { canonicalJson } from '@socio/shared/jcs';
import { csvRow } from '@socio/shared/text/csv';

import {
    draftsOnly,
    readerOf,
    writerOf,
    writerReader,
    writerVia,
    type DataReader,
    type DataWriter,
} from './contract.js';
import type { StoredDraft, StoredView, ViewRepository } from './domain/repositories.js';
import { checkSpec, nestingDepth, specFields } from './query-spec/check.js';
import { compileSpec, type AfterValue, type SqlParam } from './query-spec/compile.js';
import type { CellEdit, CellEditOutcome, RowCreate, RowCreateOutcome, RowRef, StoredRow } from './row-edits.js';
import { identifier } from './sql.js';
import { checkWriteCell, exportCell, sameCell, why, type Why, type WriteRefs } from './view-writes.js';

/**
 * The signal of the request that is reading: a route runs a view read in
 * it, so a read whose request was abandoned stops its query.
 */
export const readAbort = new AsyncLocalStorage<AbortSignal>();

/** A stored view's new id. */
export const newViewId = () => `v_${randomBytes(12).toString('base64url')}`;

/** The implicit view's id, in every route. */
export const DEFAULT_VIEW_ID = 'default';
const DEFAULT_VIEW_NAME = 'All rows';

/** One table as the person asking may see it. */
export interface ViewTable {
    dataset: { id: string; name: string; spaceId: string | null; version: number };
    table: TableInfo;
    /** Every field in column order, then (for people who may save) settings whose column is gone. */
    fields: FieldDisplay[];
    /** The field settings the spec compiler reads. */
    settings: FieldSetting[];
    rights: ViewRights;
}

/** What the views read and write, always as the person asking. */
export interface TableViewSources {
    /** The table, through `DataSpace.readable` (the data space's own 404 otherwise). */
    table(userId: string, datasetId: string, table: string): ViewTable;
    /** The table's rows, counted up to `upTo` (one table's scan, bounded). */
    rowCount(datasetId: string, table: string, upTo: number): number;
    /** The data space's read-only query as the person, capped at `maxRows` (and its own caps). */
    query(
        userId: string,
        datasetId: string,
        sql: string,
        params: SqlParam[],
        maxRows: number,
        /** `signal`: stops the query when the request is abandoned. `free`: not charged to the person's query budget (an export's later pages). */
        options?: { signal?: AbortSignal; free?: boolean },
    ): Promise<QueryResult>;
    /** Some live rows' stamps by wire key, and the sync token they were read at. */
    stamps(
        datasetId: string,
        table: string,
        keys: ReadonlyArray<readonly KeyValue[]>,
    ): {
        token: string;
        stamps: Map<string, string>;
        /** The key columns in key order: a row key's values come in this order. */
        keys: string[];
        /** The table's rowid alias; none for a WITHOUT ROWID table. */
        rowid?: string;
    };
    /** An aggregate spec run as the person (`POST /api/data/specs/run`'s runner), relative dates as of `at`. */
    aggregate(userId: string, spec: QuerySpec, timeZone: string, at: number): Promise<SpecResult>;
    /** The workspace's people, deactivated ones too. */
    people(): ReadonlyArray<{ id: string; name: string; active: boolean }>;
    /**
     * A socio's reach into a dataset (step 14): its scratch dataset or a
     * grant, else the data space's 404. Without it a socio reaches nothing.
     */
    socioReach?(socio: Extract<DataReader, { kind: 'dot' }>, datasetId: string): void;
    audit(
        userId: string,
        datasetId: string,
        action: string,
        outcome: 'ok' | 'denied',
        target: string,
        detail?: string,
    ): void;
    /**
     * A person's row write through the data space, as theirs (row history
     * and the audit name them): its room, its sizes and its change. The
     * caller checked `rights.write`; the data space checks it again.
     */
    writeRow(
        userId: string,
        datasetId: string,
        write:
            | { op: 'edit_cell'; table: string; edit: CellEdit }
            | { op: 'create_row'; table: string; create: RowCreate },
    ): CellEditOutcome | RowCreateOutcome;
    /** Whether the table's primary key is SQLite's rowid, assigned to a new row that leaves it out. */
    keyIsRowid(datasetId: string, table: string): boolean;
    /** Whether a socio exists (a person field's `socio:<id>`). */
    socio(id: string): boolean;
    /** Which of these ids are files in the dataset's attachment namespace. */
    datasetFiles(datasetId: string, ids: readonly string[]): Set<string>;
    /** The `files` map of these ids: those in the dataset's namespace and not deleted. */
    fileMap(datasetId: string, ids: readonly string[]): Record<string, ViewFile>;
    /** The key cursors are signed with. */
    cursorKey: Uint8Array;
    now?(): number;
}

/** A refusal in the contract's shape (`WriteRefusal`, `InvalidWrite`, `ViewConflict`), with its status. */
export class ViewRefusal extends DataError {
    constructor(
        override readonly status: 400 | 403 | 404 | 409 | 413,
        readonly body: WriteRefusal,
    ) {
        // A `DataError`, so the engine passes one thrown in its write (a new
        // row's values checked after its create id) on as it is.
        super(body.error, status, body.code);
        this.name = 'ViewRefusal';
    }
}

const invalid = (problems: SpecProblem[]): ViewRefusal =>
    new ViewRefusal(400, {
        error: problems[0]?.message ?? 'Invalid request.',
        code: VIEW_WRITE_CODES.invalid,
        problems: problems.map((p) => ({ ...p })),
    } satisfies InvalidWrite);

/**
 * The deepest a request's JSON may nest before a view's recursive schemas
 * read it. A valid definition is far shallower (a filter group nests at most
 * `QUERY_SPEC_LIMITS.filterDepth` levels, inside the request and definition).
 */
const VIEW_MAX_NESTING = 64;

/**
 * Refuses a body nested too deeply, counted without recursion, before any
 * recursive schema reads it: a deep filter would overflow the stack instead
 * of answering a coded 400.
 */
function refuseTooDeep(raw: unknown, path = '$'): void {
    if (nestingDepth(raw, VIEW_MAX_NESTING) > VIEW_MAX_NESTING) {
        throw invalid([
            { path, message: `This is nested too deeply: at most ${VIEW_MAX_NESTING} levels of objects and lists.` },
        ]);
    }
}

/** Zod's issues as problems with JSON paths, under `prefix` (`$.definition`). */
const issues = (error: ZodError, input: unknown): SpecProblem[] => zodProblems(error, input);
const under = (prefix: string, problems: SpecProblem[]) =>
    problems.map((p) => ({ ...p, path: `${prefix}${p.path.slice(1)}` }));

const notFound = () => new DataError('View not found.', 404, 'dataspace.view_not_found');
const datasetNotFound = () => new DataError('Dataset not found.', 404, 'dataspace.dataset_not_found');
/** An agent's or a socio's shared save (decision 9): it saves for the person only. */
/** An agent's or a socio's new view or draft past what it may hold for the person. */
const draftLimitRefusal = () =>
    new DataError(
        `You already have ${AGENT_DRAFT_LIMITS.views} views and drafts of views made by agents. Delete some views or drafts first, then try again.`,
        429,
        'dataspace.view_draft_limit',
        { max: AGENT_DRAFT_LIMITS.views },
    );
const draftsOnlyRefusal = () =>
    new DataError(
        'Agents save views only for the person they act for: make a personal view, or change the person’s draft of this view.',
        403,
        'dataspace.view_drafts_only',
    );

/** The layouts this server reads rows for and saves (`ViewListResponse.layouts`): every one of schema 1. */
const SERVED_LAYOUTS: readonly string[] = VIEW_LAYOUTS;
/** What a board groups by, a calendar draws from and a gallery's cover is. */
const BOARD_KINDS: readonly string[] = ['select', 'person', 'checkbox'];
const CALENDAR_KINDS: readonly string[] = ['date', 'datetime'];
const COVER_KINDS: readonly string[] = ['file'];
/** The layouts a date-ordered view opens at today in (section 5.2). */
const OPENS_AT_TODAY: readonly string[] = ['table', 'list', 'gallery'];

/** A layout option that names a field, and what that field must be. */
const LAYOUT_FIELDS = {
    groupField: {
        layouts: ['board'],
        kinds: BOARD_KINDS,
        what: 'a board groups by a select, person or checkbox field',
    },
    dateField: { layouts: ['calendar'], kinds: CALENDAR_KINDS, what: 'a calendar reads a date or a date and time' },
    endField: { layouts: ['calendar'], kinds: CALENDAR_KINDS, what: 'a calendar’s end is a date or a date and time' },
    cardCover: { layouts: ['gallery'], kinds: COVER_KINDS, what: 'a gallery’s cover is a file field' },
} as const;
type LayoutField = keyof typeof LAYOUT_FIELDS;
/** `400 dataspace.view_layout_unsupported`: a layout read or saved that a later release serves. */
const layoutUnsupported = (layout: string) =>
    new ViewRefusal(400, {
        error: 'This view’s layout comes with a later release: open or save it as a table.',
        code: 'dataspace.view_layout_unsupported',
        layout,
        layouts: [...SERVED_LAYOUTS],
    } satisfies ViewLayoutUnsupported);

/** `404 row_gone`: the row was deleted since the client read it. */
const rowGone = () => new ViewRefusal(404, { error: 'This row was deleted.', code: VIEW_WRITE_CODES.rowGone });

/** How long a `createId` answers the row it made (section 5.11.7: a day). */
const CREATE_REPLAY_MS = 86_400_000;
/** Rows an export reads at a time: each page is written before the next is read. */
const EXPORT_PAGE_ROWS = 1_000;
const counted = new Intl.NumberFormat('en-US');

/** What a key value a new row sets lacks, by its column's type; undefined when it fits. */
/** Key field kinds held only to their column's type: a plain key (`id`), or no view writes their cells. */
const KEY_KINDS_UNCHECKED = new Set(['id', 'json', 'blob']);
function keyProblem(column: ColumnInfo, value: unknown): Why | undefined {
    if (value === null) {
        return why('key_empty', 'A key can’t be empty.');
    }
    const type = baseColumnType(column.type);
    if (type === 'INTEGER') {
        return typeof value === 'number' && Number.isSafeInteger(value)
            ? undefined
            : why('key_whole_number', 'This key is a whole number.');
    }
    if (type === 'TEXT') {
        return typeof value === 'string' && value !== '' ? undefined : why('key_text', 'This key is text.');
    }
    return typeof value === 'string' || typeof value === 'number'
        ? undefined
        : why('key_kind', 'Send the key as text or a number.');
}
/**
 * A row's wire key: its key values (`rowKey`) when they name it; its rowid
 * (`r:<n>`) when they can't: a NULL key value (SQLite lets rows share one,
 * and changes leave them to full reads), binary data, an integer past 2^53
 * (it reads back as text, so it would name a text key too), or a key too
 * long to send back. Such rows have no stamp; a lookup reads them by rowid.
 * `types` are the key values' SQLite types (`typeof()`).
 */
function rowName(keyed: boolean, values: readonly KeyValue[], rowid: unknown, types: readonly unknown[]): string {
    // A binary key value reaches the wire as { $blob: true }: it names no one row.
    if (
        keyed &&
        values.every(
            (v, i) => v !== null && typeof v !== 'object' && !(typeof v === 'string' && types[i] === 'integer'),
        )
    ) {
        const key = rowKey(values as KeyValue[]);
        if (key.length <= VIEW_READ_LIMITS.key) {
            return key;
        }
    }
    // A rowid past 2^53 reads back as its digits (an INTEGER PRIMARY KEY is the rowid).
    if (
        typeof rowid !== 'number' &&
        typeof rowid !== 'bigint' &&
        !(typeof rowid === 'string' && /^-?\d+$/.test(rowid))
    ) {
        // Only a WITHOUT ROWID table (whose keys are never NULL) gets here.
        throw new DataError(
            'A row’s key can’t be sent (it is too long, or binary data): a view can’t name the row.',
            413,
            'dataspace.view_key_too_long',
        );
    }
    return rowidKey(rowid as number | bigint | string);
}

/**
 * A measure name the query doesn't already use for a grouping or its
 * segment (a spec refuses a measure named as either): `base`, else `base_1`…
 */
function freeName(base: string, query: ViewQuery): string {
    const taken = new Set<string>([
        ...(query.groupBy ?? []).flatMap((g) => ('field' in g ? [g.field] : [])),
        ...[query.segments ?? []].flat().map((segment) => segment.name),
    ]);
    let name = base;
    for (let i = 1; taken.has(name); i++) {
        name = `${base}_${i}`;
    }
    return name;
}

/** A view's column totals as measures, named clear of the query's groupings. */
function totalMeasures(totals: ReadonlyArray<[string, string]>, query: ViewQuery) {
    const names = totals.map((_, i) => freeName(`t${i}`, query));
    const measures: QueryMeasure[] = totals.map(([field, op], i) => {
        const name = names[i]!;
        const where = (o: 'is_empty' | 'is_not_empty'): FilterNode => ({ field, op: o });
        return op === 'count'
            ? { name, op: 'count' }
            : op === 'filled'
              ? { name, op: 'count', where: where('is_not_empty') }
              : op === 'empty'
                ? { name, op: 'count', where: where('is_empty') }
                : { name, op: op as 'sum' | 'avg' | 'min' | 'max', field };
    });
    return { names, measures };
}

/** Totals by field from their measures' values: a count of no rows is 0, any other total of none is empty. */
function totalCells(
    totals: ReadonlyArray<[string, string]>,
    names: readonly string[],
    values: Record<string, unknown> | undefined,
): Record<string, Cell> {
    return Object.fromEntries(
        totals.map(([field, op], i) => {
            const v = values?.[names[i]!] ?? null;
            return [field, v === null && ['count', 'filled', 'empty'].includes(op) ? 0 : (v as Cell)];
        }),
    );
}

/** Whether a field's column is declared BLOB (a binary key has kind `id`, not `blob`). */
const binary = (t: ViewTable, name: string) =>
    t.table.columns.some((c) => c.name === name && c.type.toUpperCase() === 'BLOB');

/** A field a view can show: a live column that holds no binary data, by kind or by type. */
const showable = (t: ViewTable, f: FieldDisplay) => !f.missing && f.kind !== 'blob' && !binary(t, f.field);

/** A table with no key whose columns hide every rowid alias: nothing names its rows. */
const noRowid = (t: ViewTable) =>
    new DataError(
        `“${t.table.name}” has no key and its columns hide the rowid: a view can’t tell its rows apart.`,
        400,
        'dataspace.view_no_rowid',
        { table: t.table.name },
    );
/** `409 cursor_stale`: the definition changed since the page; the client reads from the top. */
const stale = () =>
    new ViewRefusal(409, {
        error: 'The view changed since this page was read: read it again from the top.',
        code: 'cursor_stale',
    });

/** A blob never leaves the server. */
const cell = (value: CellValue | undefined): Cell =>
    value === undefined ? null : value !== null && typeof value === 'object' ? { $blob: true } : value;

// Cursors ------------------------------------------------------------------------

/** What a cursor holds: whose read of which view it continues, and the last row's sort values. */
interface CursorState {
    user: string;
    dataset: string;
    table: string;
    view: string;
    version: number;
    /** The effective definition's hash: another one makes the cursor stale. */
    hash: string;
    /** The sync token of the read's first page: every page answers it. */
    token: string;
    /** The read's first page's time: relative dates resolve the same on every page. */
    now: number;
    after: AfterValue[];
}

const isAfterValue = (x: unknown) =>
    x === null ||
    typeof x === 'string' ||
    typeof x === 'number' ||
    (typeof x === 'object' &&
        Object.keys(x).length === 1 &&
        ((typeof (x as { blob?: unknown }).blob === 'string' &&
            /^(?:[0-9a-f]{2})*$/.test((x as { blob: string }).blob)) ||
            (typeof (x as { int?: unknown }).int === 'string' && /^-?\d{1,19}$/.test((x as { int: string }).int))));

const b64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64url');

function signCursor(key: Uint8Array, state: CursorState): string {
    const body = b64(
        JSON.stringify([
            state.user,
            state.dataset,
            state.table,
            state.view,
            state.version,
            state.hash,
            state.token,
            state.now,
            state.after,
        ]),
    );
    return `${body}.${b64(createHmac('sha256', key).update(body).digest())}`;
}

/** A cursor this server signed, or undefined for anything else. */
function readCursor(key: Uint8Array, text: string): CursorState | undefined {
    const dot = text.indexOf('.');
    if (dot < 1) {
        return undefined;
    }
    const body = text.slice(0, dot);
    const sent = Buffer.from(text.slice(dot + 1), 'base64url');
    const mac = createHmac('sha256', key).update(body).digest();
    if (sent.length !== mac.length || !timingSafeEqual(sent, mac)) {
        return undefined;
    }
    try {
        const v = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as unknown;
        if (
            !Array.isArray(v) ||
            v.length !== 9 ||
            !v.slice(0, 4).every((x) => typeof x === 'string') ||
            !Number.isInteger(v[4]) ||
            typeof v[5] !== 'string' ||
            typeof v[6] !== 'string' ||
            !Number.isSafeInteger(v[7]) ||
            !Array.isArray(v[8]) ||
            !v[8].every(isAfterValue)
        ) {
            return undefined;
        }
        const [user, dataset, table, view, version, hash, token, now, after] = v as [
            string,
            string,
            string,
            string,
            number,
            string,
            string,
            number,
            AfterValue[],
        ];
        return { user, dataset, table, view, version, hash, token, now, after };
    } catch {
        return undefined;
    }
}

// The service --------------------------------------------------------------------

/** A view as resolved for one person: its definition, their draft of it, and the stored row. */
interface Resolved {
    view: ViewDefinition;
    stored?: StoredView;
    draft?: StoredDraft;
}

/** The query a definition runs, with the parts that no longer fit skipped. */
interface Effective {
    query: ViewQuery;
    totals: Array<[string, string]>;
    skipped: Array<{ path: string; message: string }>;
}

/** A prepared read (`TableViews.prepare`). */
type Read = ReturnType<TableViews['prepare']>;

export class TableViews {
    private now: () => number;

    constructor(
        private repo: ViewRepository,
        private sources: TableViewSources,
    ) {
        this.now = sources.now ?? Date.now;
    }

    /**
     * The table as a reader opens it: a person's through the data space; a
     * socio's only within its reach too (its scratch dataset or a grant),
     * every table of it, analytical ones too, as its specs read (step 13,
     * CB-652): their views' definitions, not rows, which no view reads
     * from an analytical table yet (`requireTransactional`).
     */
    private tableFor(who: string | DataReader, datasetId: string, table: string): ViewTable {
        const reader = readerOf(who);
        if (reader.kind === 'dot') {
            if (!this.sources.socioReach) {
                throw datasetNotFound();
            }
            this.sources.socioReach(reader, datasetId);
        }
        return this.sources.table(reader.userId, datasetId, table);
    }

    /** The audit's detail for a write: what it came through, when an agent or a socio made it. */
    private through(who: string | DataWriter, detail?: string) {
        const via = writerVia(who);
        return via ? [detail, `through ${via}`].filter(Boolean).join('; ') : detail;
    }

    /** `GET …/views`: the table's fields, the person's rights and the views they can see. */
    list(who: string | DataReader, datasetId: string, table: string, schema: unknown): ViewListResponse {
        const userId = readerOf(who).userId;
        const t = this.tableFor(who, datasetId, table);
        const drafts = new Set(this.repo.draftsOf(t.dataset.id, t.table.name, userId).map((d) => d.viewId));
        const summary = (view: ViewDefinition, stored?: StoredView): ViewSummary => {
            const via = viaOf(stored?.createdVia);
            return {
                id: view.id,
                name: view.name,
                layout: view.layout,
                visibility: view.visibility,
                version: view.version,
                hasDraft: drafts.has(view.id),
                ...(via ? { createdVia: via } : {}),
            };
        };
        const stored = this.visible(t, userId);
        const views = [
            summary(this.defaultView(t)),
            ...stored.filter((v) => v.visibility === 'dataset').map((v) => summary(this.loaded(t, v), v)),
            ...stored.filter((v) => v.visibility === 'personal').map((v) => summary(this.loaded(t, v), v)),
        ];
        const last = this.repo.lastUsed(userId, t.dataset.id, t.table.name);
        return {
            schema: answerSchema(schema),
            dataset: t.dataset,
            table: {
                name: t.table.name,
                title: t.table.name,
                hasKey: t.table.columns.some((c) => c.primaryKey),
                analytical: t.table.kind === 'analytical',
            },
            rights: t.rights,
            fields: t.fields,
            views,
            lastUsedViewId: last && views.some((v) => v.id === last) ? last : DEFAULT_VIEW_ID,
            layouts: [...SERVED_LAYOUTS],
        };
    }

    /** `GET …/views/:viewId`: one view, the person's draft of it, and what was skipped. */
    get(
        who: string | DataReader,
        datasetId: string,
        table: string,
        viewId: string,
        schema: unknown,
    ): ViewDefinitionResponse {
        const userId = readerOf(who).userId;
        const t = this.tableFor(who, datasetId, table);
        const { view, draft, stored } = this.resolve(t, userId, viewId);
        const via = viaOf(stored?.createdVia);
        return {
            schema: answerSchema(schema),
            view,
            ...(draft
                ? {
                      draft: {
                          definition: draft.definition,
                          baseVersion: draft.baseVersion,
                          updatedAt: draft.updatedAt,
                      },
                  }
                : {}),
            skipped: this.effective(t, view).skipped,
            fields: t.fields,
            ...(via ? { createdVia: via } : {}),
        };
    }

    /** The names of the files among `ids` that are the dataset's, for who reads the table. */
    fileNames(who: string | DataReader, datasetId: string, table: string, ids: readonly string[]) {
        const t = this.tableFor(who, datasetId, table);
        const files = Object.entries(ids.length ? this.sources.fileMap(t.dataset.id, ids) : {});
        return Object.fromEntries(files.map(([id, { name }]) => [id, { name }]));
    }

    /** `POST …/views/:viewId/rows`: one page of the view's rows, as the person. */
    async rows(
        userId: string,
        datasetId: string,
        table: string,
        viewId: string,
        raw: unknown,
        timeZone: string,
    ): Promise<ViewRowsPage> {
        const parsed = viewRowsRequest.safeParse(raw);
        if (!parsed.success) {
            throw invalid(issues(parsed.error, raw));
        }
        const body = parsed.data;
        const read = this.prepare(userId, datasetId, table, viewId, body, timeZone);
        // A board column reads at most its 50 cards a page, however many are asked for.
        const asked = rowsLimit(read.def.layout, body.limit);
        const limit = read.groupField ? Math.min(asked, VIEW_READ_LIMITS.boardRows) : asked;
        const first = !body.cursor;
        const fields = read.t.fields.filter((f) => !f.missing);
        const shown = visibleFields(read.def, fields);
        const byName = new Map(fields.map((f) => [f.field, f]));
        let page: Awaited<ReturnType<TableViews['page']>>;
        let groups: ViewGroup[] | undefined;
        let totals: Record<string, Cell> | undefined;
        let total: number | undefined;
        let opensAt: ViewRowsPage['opensAt'];
        if (read.groupField) {
            // A board: every column on its first page, then one column at a time.
            const board = first ? await this.boardColumns(read, userId) : undefined;
            if (read.group === undefined) {
                const filled = await this.boardPage(read, limit, board!);
                page = { ...filled, truncated: filled.truncated || board!.truncated };
                groups = board!.groups;
                total = board!.truncated ? undefined : board!.groups.reduce((sum, c) => sum + c.count, 0);
            } else {
                page = await this.page(read, limit, false);
                // A column's first page: its own entry, with this page's cursor.
                const column = board?.groups.find((c) => c.key === read.group);
                groups = column ? [{ ...column, next: page.next, folded: false }] : undefined;
            }
        } else {
            const opening = body.around ? await this.opening(read, limit, false) : undefined;
            page = opening?.page ?? (await this.page(read, limit, false));
            opensAt = opening?.opensAt;
            [totals, groups] = first
                ? await Promise.all([this.totals(read, userId), this.groups(read, userId)])
                : [undefined, undefined];
            if (first) {
                total = read.calendar
                    ? // A range's rows: counted only when the page holds them all.
                      !page.next && !page.truncated
                        ? page.rows.length
                        : undefined
                    : await this.total(read, userId, page, totals, !opening);
            }
        }
        if (first) {
            this.repo.usedSoon(userId, read.t.dataset.id, read.t.table.name, read.view.id, this.now());
        }
        return {
            schema: answerSchema(body.schema),
            viewId: read.view.id,
            viewVersion: read.view.version,
            draftUsed: read.draftUsed,
            datasetToken: page.token,
            fields: shown.map((name) => byName.get(name)!),
            compact: resolveCompact(read.def, fields),
            rows: page.rows,
            ...(groups ? { groups } : {}),
            ...(totals ? { totals } : {}),
            users: this.users(page.rows, fields),
            files: this.files(read.t, page.rows),
            next: page.next,
            ...(opensAt ? { opensAt } : {}),
            ...(read.calendar ? { range: { ...read.calendar, timeZone } } : {}),
            truncated: page.truncated,
            ...(total !== undefined ? { total } : {}),
            at: this.now(),
        };
    }

    /** `POST …/views/:viewId/index`: a span's keys and stamps in view order. */
    async index(
        userId: string,
        datasetId: string,
        table: string,
        viewId: string,
        raw: unknown,
        timeZone: string,
    ): Promise<ViewIndexPage> {
        const parsed = viewIndexRequest.safeParse(raw);
        if (!parsed.success) {
            throw invalid(issues(parsed.error, raw));
        }
        const body = parsed.data;
        const read = this.prepare(userId, datasetId, table, viewId, body, timeZone);
        if (!read.t.table.columns.some((c) => c.primaryKey)) {
            throw new DataError(
                'A table without a primary key has no row stamps: read the view again instead.',
                400,
                'dataspace.view_no_stamps',
            );
        }
        const limit = Math.min(body.limit ?? VIEW_READ_LIMITS.indexEntries, VIEW_READ_LIMITS.indexEntries);
        if (read.groupField && read.group === undefined) {
            throw invalid([
                { path: '$.group', message: 'A board’s index reads one column: send its group, as its pages do.' },
            ]);
        }
        const opening = body.around && !read.groupField ? await this.opening(read, limit, true) : undefined;
        const page = opening?.page ?? (await this.page(read, limit, true));
        if (page.truncated) {
            // An index that stops short reads as complete: a client would drop live rows.
            throw new DataError(
                'This view’s order holds values too large to page by: sort it by a shorter field to keep it offline.',
                413,
                'dataspace.view_index_incomplete',
            );
        }
        return {
            schema: answerSchema(body.schema),
            viewId: read.view.id,
            viewVersion: read.view.version,
            datasetToken: page.token,
            // A row written while it was read has no stamp to trust: an empty one, so the client fetches it.
            entries: page.rows.map((row) => ({ key: row.key, stamp: row.stamp ?? '' })),
            next: page.next,
        };
    }

    /** `POST …/rows/lookup`: the current rows for up to 500 keys, all fields. */
    async lookup(userId: string, datasetId: string, table: string, raw: unknown): Promise<RowLookup> {
        const parsed = rowLookupRequest.safeParse(raw);
        if (!parsed.success) {
            throw invalid(issues(parsed.error, raw));
        }
        const t = this.sources.table(userId, datasetId, table);
        this.requireTransactional(t);
        // Key values in key order, as rows, stamps and changes name them.
        const { token, keys: keyCols, rowid } = this.sources.stamps(t.dataset.id, t.table.name, []);
        if (!keyCols.length && !rowid) {
            throw noRowid(t);
        }
        const problems: SpecProblem[] = [];
        const wanted = parsed.data.keys.flatMap((key, i) => {
            const read = parseRowKey(key);
            // A rowid key names a keyed table's row whose key holds a NULL (as reads send it).
            const fits = read && ('rowid' in read ? !keyCols.length || !!rowid : read.values.length === keyCols.length);
            if (!fits) {
                problems.push({ path: `$.keys[${i}]`, message: 'Not a row key of this table, as a read sent it.' });
                return [];
            }
            return [read];
        });
        if (problems.length) {
            throw invalid(problems);
        }
        const columns = t.table.columns.map((c) => c.name);
        // The rowid alias the columns leave free (a column may be named rowid).
        const rowidColumn = rowid ? identifier(rowid, 'column') : '';
        const keySelect = [
            ...keyCols.map((k) => identifier(k, 'column')),
            ...(!keyCols.length || rowid ? [rowidColumn] : []),
        ];
        const width = keySelect.length;
        // Every asked-for row or none: a key left out reads as a deleted row. A
        // read the query caps cut short is asked again in halves, down to one key.
        const read = async (part: typeof wanted): Promise<ViewRow[]> => {
            const params: SqlParam[] = [];
            const bind = (v: KeyValue) => {
                params.push(typeof v === 'boolean' ? Number(v) : v);
                return `?${params.length}`;
            };
            const where = part.map((key) =>
                'rowid' in key
                    ? // A rowid past 2^53 comes as digits: a checked integer literal, as SQLite's INTEGER.
                      `${rowidColumn} = ${typeof key.rowid === 'string' ? key.rowid : bind(key.rowid)}`
                    : // `=`: a NULL key value names no one row.
                      `(${keyCols.map((k, i) => `${identifier(k, 'column')} = ${bind(key.values[i]!)}`).join(' AND ')})`,
            );
            // The key values' types last: an integer past 2^53 reads back as text.
            const types = keyCols.map((k) => `typeof(${identifier(k, 'column')})`);
            const sql = `SELECT ${[...keySelect, ...columns.map((c) => identifier(c, 'column')), ...types].join(', ')} FROM ${identifier(t.table.name, 'table')} WHERE ${where.join(' OR ')}`;
            const result = await this.sources.query(userId, t.dataset.id, sql, params, VIEW_READ_LIMITS.lookupKeys, {
                signal: readAbort.getStore(),
            });
            if (result.truncated) {
                if (part.length === 1) {
                    throw new DataError(
                        'A row is larger than one read sends: read it in Data instead.',
                        413,
                        'dataspace.view_row_too_large',
                    );
                }
                const half = Math.ceil(part.length / 2);
                return [...(await read(part.slice(0, half))), ...(await read(part.slice(half)))];
            }
            return result.rows.map((row) => {
                const keyValues = row.slice(0, keyCols.length).map((v) => cell(v) as KeyValue);
                return {
                    key: rowName(
                        keyCols.length > 0,
                        keyValues,
                        rowid || !keyCols.length ? row[width - 1] : undefined,
                        row.slice(width + columns.length),
                    ),
                    stamp: null,
                    values: Object.fromEntries(columns.map((c, i) => [c, cell(row[width + i])])),
                };
            });
        };
        const rows = await read(wanted);
        const stamped = this.stamp(t, token, rows);
        const fields = t.fields.filter((f) => !f.missing);
        return {
            schema: answerSchema(parsed.data.schema),
            token,
            rows: stamped,
            users: this.users(stamped, fields),
            files: this.files(t, stamped),
        };
    }

    // Row writes (build step 9) ------------------------------------------------------

    /**
     * `PATCH …/rows/:key`: one cell as a compare-and-set. The cell is
     * written only while it holds `from`; one already at `to` answers 200
     * unchanged (a replayed edit), one changed since `409 cell_conflict`
     * with the row as it is.
     */
    editCell(userId: string, datasetId: string, table: string, key: string, raw: unknown): RowWritten {
        const parsed = cellEditRequest.safeParse(raw);
        if (!parsed.success) {
            throw invalid(issues(parsed.error, raw));
        }
        const body = parsed.data;
        const t = this.sources.table(userId, datasetId, table);
        this.requireRowWrites(t);
        const field = t.fields.find((f) => !f.missing && f.field === body.field);
        if (!field) {
            throw invalid([{ path: '$.field', message: `Table "${t.table.name}" has no field "${body.field}".` }]);
        }
        if (!field.editable) {
            throw this.fieldReadOnly(field);
        }
        const ref = this.rowRef(t, key);
        const checked = checkWriteCell(field, this.column(t, field), body.to, this.refs(t));
        // Refused in the write, once the cell is known not to hold `to`: a
        // replay that landed answers unchanged even if `to` no longer fits
        // (an option removed, a person deactivated since).
        const outcome = this.sources.writeRow(userId, t.dataset.id, {
            op: 'edit_cell',
            table: t.table.name,
            edit: {
                ref,
                field: field.field,
                value: () => {
                    if (!checked.ok) {
                        const { ok: _ok, ...reason } = checked;
                        throw invalid([{ path: '$.to', ...reason }]);
                    }
                    return checked.stored;
                },
                holds: (current) => sameCell(current, checked.ok ? checked.stored : body.to, field.kind),
                matches: (current) => sameCell(current, body.from, field.kind),
            },
        }) as CellEditOutcome;
        if (outcome.kind === 'gone') {
            throw rowGone();
        }
        const row = this.viewRow(t, outcome.row);
        const users = this.users([row], t.fields);
        if (outcome.kind === 'conflict') {
            throw new ViewRefusal(409, {
                error: 'Someone changed this cell since you read it. Keep yours or take theirs.',
                code: VIEW_WRITE_CODES.cellConflict,
                field: field.field,
                current: row.values[field.field] ?? null,
                row,
                users,
                files: this.files(t, [row]),
            } satisfies CellConflict);
        }
        return { schema: answerSchema(body.schema), row, users, files: this.files(t, [row]) };
    }

    /**
     * `POST …/rows` by a person: a new row from `values` by field, the
     * rest at their defaults. A single `INTEGER PRIMARY KEY` left out is
     * assigned; any other key must be sent, and a taken one is `409
     * key_taken`. A `createId` the person used within a day answers the
     * row it made (200) instead of adding another (201).
     */
    createRow(userId: string, datasetId: string, table: string, raw: unknown): { status: 200 | 201; body: RowWritten } {
        const parsed = rowCreateRequest.safeParse(raw);
        if (!parsed.success) {
            throw invalid(issues(parsed.error, raw));
        }
        const body = parsed.data;
        const t = this.sources.table(userId, datasetId, table);
        this.requireRowWrites(t);
        const byName = new Map(t.fields.filter((f) => !f.missing).map((f) => [f.field, f]));
        const keyColumns = t.table.columns.filter((c) => c.primaryKey);
        // Only a key that is SQLite's rowid is assigned when left out (not a
        // BIGINT key, a DESC one or a WITHOUT ROWID table's): SQLite says which.
        const assigned = keyColumns.length === 1 && this.sources.keyIsRowid(t.dataset.id, t.table.name);
        // Checked in the write, after a replayed create id is looked up: a
        // replay answers the row it made even if its values no longer fit
        // (an option removed, a person deactivated since).
        const checkValues = () => {
            const people = this.refs(t);
            const problems: SpecProblem[] = [];
            const values: Record<string, unknown> = {};
            for (const [name, value] of Object.entries(body.values)) {
                const path = specPath(['values', name]);
                const field = byName.get(name);
                if (!field) {
                    problems.push({ path, message: `Table "${t.table.name}" has no field "${name}".` });
                    continue;
                }
                const column = this.column(t, field);
                if (column.primaryKey) {
                    if (value === null && assigned) {
                        continue;
                    }
                    const problem = keyProblem(column, value);
                    if (problem) {
                        problems.push({ path, ...problem });
                        continue;
                    }
                    // A key is held to its field's kind too (an email, an
                    // option, a date): it can't be edited afterwards. A plain
                    // key (`id`), JSON and binary have nothing beyond their type.
                    if (KEY_KINDS_UNCHECKED.has(field.kind)) {
                        values[name] = value;
                        continue;
                    }
                    const checked = checkWriteCell(field, column, value, people);
                    const stored = checked.ok ? keyProblem(column, checked.stored) : checked;
                    if (checked.ok && !stored) {
                        values[name] = checked.stored;
                    } else {
                        const { ok: _ok, ...reason } = stored as Why & { ok?: boolean };
                        problems.push({ path, ...reason });
                    }
                    continue;
                }
                if (!field.editable) {
                    throw this.fieldReadOnly(field);
                }
                const checked = checkWriteCell(field, column, value, people);
                if (checked.ok) {
                    values[name] = checked.stored;
                } else {
                    const { ok: _ok, ...reason } = checked;
                    problems.push({ path, ...reason });
                }
            }
            for (const column of t.table.columns) {
                if (body.values[column.name] !== undefined) {
                    continue;
                }
                const path = specPath(['values', column.name]);
                if (column.primaryKey && !assigned) {
                    problems.push({ path, message: 'Send the new row’s key.' });
                } else if (!column.primaryKey && byName.get(column.name)?.required) {
                    problems.push({ path, message: `"${byName.get(column.name)!.label}" is required.` });
                }
            }
            if (problems.length) {
                throw invalid(problems);
            }
            return values;
        };
        const at = this.now();
        const outcome = this.sources.writeRow(userId, t.dataset.id, {
            op: 'create_row',
            table: t.table.name,
            create: {
                values: checkValues,
                ...(body.createId
                    ? { replay: { id: body.createId, user: userId, at, since: at - CREATE_REPLAY_MS } }
                    : {}),
            },
        }) as RowCreateOutcome;
        if (outcome.kind === 'taken') {
            throw new ViewRefusal(409, { error: 'A row with this key exists.', code: VIEW_WRITE_CODES.keyTaken });
        }
        if (outcome.kind === 'gone') {
            throw rowGone();
        }
        const row = this.viewRow(t, outcome.row);
        return {
            status: outcome.kind === 'created' ? 201 : 200,
            body: {
                schema: answerSchema(body.schema),
                row,
                users: this.users([row], t.fields),
                files: this.files(t, [row]),
            },
        };
    }

    /**
     * `GET …/views/:viewId/export.csv`: the view's rows as the person
     * reads them (its filter, sort and visible fields; their draft unless
     * `useDraft=false`), labels as headers, every field through `csvField`.
     * More rows than `VIEW_WRITE_LIMITS.exportRows` is `413 too_many_rows`
     * before any byte is sent; the rest is read a page at a time as the
     * answer is taken, and a stream that would pass the limit (rows added
     * while it is read) fails before it does, so it never reads as whole.
     * Audited as `export_csv` with the view's id.
     */
    async exportCsv(
        userId: string,
        datasetId: string,
        table: string,
        viewId: string,
        query: { schema?: string | undefined; useDraft?: string | undefined },
        timeZone: string,
    ): Promise<{ name: string; body: ReadableStream<Uint8Array> }> {
        const parsed = viewExportQuery.safeParse(query);
        if (!parsed.success) {
            throw invalid(issues(parsed.error, query));
        }
        const useDraft = parsed.data.useDraft !== 'false';
        // Every row the filter keeps, whatever the layout (a board's every column, a calendar's every date).
        let read = this.prepare(userId, datasetId, table, viewId, { useDraft }, timeZone, true);
        const { groupBy: _groupBy, sort: _sort, ...filter } = read.effective.query;
        const name = freeName('n', read.effective.query);
        const count = await this.sources.aggregate(
            userId,
            this.spec(read.t, filter, { measures: [{ name, op: 'count' }], timeZone }),
            timeZone,
            read.at,
        );
        const rows = Number(count.rows[0]?.values[name] ?? 0);
        const limit = VIEW_WRITE_LIMITS.exportRows;
        if (rows > limit) {
            throw new ViewRefusal(413, {
                error: `This view has ${counted.format(rows)} rows; export at most ${counted.format(limit)}. Narrow the filter or export the table.`,
                code: VIEW_WRITE_CODES.tooManyRows,
                rows,
                limit,
                // The words' variables, for a translation (`errors.common:too_many_rows`).
                params: { rows, limit },
            } satisfies ExportTooLarge);
        }
        const fields = read.t.fields.filter((f) => !f.missing);
        const byName = new Map(fields.map((f) => [f.field, f]));
        const shown = visibleFields(read.def, fields)
            .map((field) => byName.get(field)!)
            .filter((f) => showable(read.t, f));
        const ctx = { timeZone, people: new Map(this.sources.people().map((p) => [p.id, p.name])) };
        this.sources.audit(
            userId,
            read.t.dataset.id,
            'export_csv',
            'ok',
            this.target(read.t, read.view),
            `view ${read.view.id}; ${rows} row(s)`,
        );
        const encoder = new TextEncoder();
        // The stream's pulls run outside the request's context: keep its signal.
        const abort = readAbort.getStore();
        let started = false;
        let sent = 0;
        // An export spends one query of the person's budget, on its first page: its
        // pages follow one another as the reader takes them, and a large one would
        // otherwise spend the whole minute.
        let pages = 0;
        const body = new ReadableStream<Uint8Array>({
            pull: async (controller) => {
                try {
                    if (!started) {
                        started = true;
                        // A byte-order mark, so a spreadsheet reads it as UTF-8.
                        controller.enqueue(encoder.encode(`﻿${csvRow(shown.map((f) => f.label))}\r\n`));
                        return;
                    }
                    const page = await (abort
                        ? readAbort.run(abort, () => this.page(read, EXPORT_PAGE_ROWS, false, { free: pages++ > 0 }))
                        : this.page(read, EXPORT_PAGE_ROWS, false, { free: pages++ > 0 }));
                    sent += page.rows.length;
                    if (sent > limit) {
                        // Rows added since the count: an export cut here would read as whole.
                        controller.error(
                            new Error(`The view grew past ${counted.format(limit)} rows while it was exported.`),
                        );
                        return;
                    }
                    if (page.rows.length) {
                        const lines = page.rows.map((row) =>
                            csvRow(shown.map((f) => exportCell(row.values[f.field], f, ctx))),
                        );
                        controller.enqueue(encoder.encode(`${lines.join('\r\n')}\r\n`));
                    }
                    if (page.truncated) {
                        // A sort value no cursor holds: an export that stops here would read as whole.
                        controller.error(new Error('The view’s order holds values too large to page by.'));
                    } else if (!page.next) {
                        controller.close();
                    } else {
                        read = this.prepare(
                            userId,
                            datasetId,
                            table,
                            viewId,
                            { useDraft, cursor: page.next },
                            timeZone,
                            true,
                        );
                    }
                } catch (error) {
                    controller.error(error);
                }
            },
        });
        return { name: read.view.name, body };
    }

    /** People who may write the dataset change rows of its keyed, transactional tables. */
    private requireRowWrites(t: ViewTable) {
        const refuse = (error: string) => new ViewRefusal(403, { error, code: VIEW_WRITE_CODES.readOnly });
        if (t.rights.writtenBy) {
            throw refuse(`Written by ${t.rights.writtenBy}: only that plugin changes the rows of “${t.dataset.name}”.`);
        }
        if (!t.rights.write) {
            throw refuse(`Only people who may write “${t.dataset.name}” change its rows.`);
        }
        if (t.table.kind === 'analytical') {
            throw refuse(`“${t.table.name}” is an analytical table: its rows are appended, not edited.`);
        }
        if (!t.table.columns.some((c) => c.primaryKey)) {
            throw refuse(`“${t.table.name}” has no primary key: its rows are read-only in views.`);
        }
    }

    private fieldReadOnly(field: FieldDisplay) {
        return new ViewRefusal(403, {
            error: `"${field.label}" can’t be changed in a view.`,
            code: VIEW_WRITE_CODES.readOnly,
        });
    }

    private column(t: ViewTable, field: FieldDisplay): ColumnInfo {
        return t.table.columns.find((c) => c.name === field.field)!;
    }

    /** A row key from the address, as a read sent it, for this table's key. */
    private rowRef(t: ViewTable, key: string): RowRef {
        const read = parseRowKey(key);
        const keys = t.table.columns.filter((c) => c.primaryKey).length;
        if (!read || ('values' in read && read.values.length !== keys)) {
            throw invalid([{ path: '$.key', message: 'Not a row key of this table, as a read sent it.' }]);
        }
        return 'rowid' in read ? { rowid: read.rowid } : { values: read.values };
    }

    /** What a write's values may name: active people, socios, and the files uploaded to this dataset. */
    private refs(t: ViewTable): WriteRefs {
        const active = new Set(
            this.sources
                .people()
                .filter((p) => p.active)
                .map((p) => p.id),
        );
        return {
            person: (id) => active.has(id),
            socio: (id) => this.sources.socio(id),
            file: (id) => this.sources.datasetFiles(t.dataset.id, [id]).has(id),
        };
    }

    /** A row a write read in its transaction, as the wire carries it. */
    private viewRow(t: ViewTable, stored: StoredRow): ViewRow {
        return {
            key: rowName(
                t.table.columns.some((c) => c.primaryKey),
                stored.keyValues.map((v) => cell(v as CellValue) as KeyValue),
                stored.rowid,
                stored.keyTypes,
            ),
            stamp: stored.stamp,
            values: Object.fromEntries(Object.entries(stored.values).map(([name, v]) => [name, cell(v as CellValue)])),
        };
    }

    // Writes ---------------------------------------------------------------------

    /**
     * `PUT …/views/:viewId/draft`: the person's draft, whole. An agent or a
     * socio (step 14) writes it for the person, but never over a draft the
     * person already has unless it names that draft's `updatedAt`
     * (`409 dataspace.view_draft_exists` with it otherwise), so a person's
     * unsaved changes are never replaced by surprise. Each save's time is
     * later than the one it replaces.
     */
    saveDraft(
        who: string | DataWriter,
        datasetId: string,
        table: string,
        viewId: string,
        raw: unknown,
        { draftUpdatedAt }: { draftUpdatedAt?: number } = {},
    ): ViewDraftSaved {
        const writer = writerOf(who);
        const userId = writer.userId;
        refuseTooDeep(raw);
        const parsed = viewDraftRequest.safeParse(raw);
        if (!parsed.success) {
            throw invalid(issues(parsed.error, raw));
        }
        const t = this.tableFor(writerReader(writer), datasetId, table);
        const { draft: before } = this.resolve(t, userId, viewId);
        if (draftsOnly(writer) && before && before.updatedAt !== draftUpdatedAt) {
            throw new DataError(
                'The person already has a draft of this view. Read it first, and replace it only with its time.',
                409,
                'dataspace.view_draft_exists',
                { draftUpdatedAt: before.updatedAt },
            );
        }
        const definition = this.checked(t, { ...parsed.data.definition, version: parsed.data.baseVersion }, viewId);
        const draft: StoredDraft = {
            datasetId: t.dataset.id,
            tableName: t.table.name,
            viewId,
            userId,
            definition,
            baseVersion: parsed.data.baseVersion,
            updatedAt: Math.max(this.now(), (before?.updatedAt ?? 0) + 1),
            via: writerVia(writer),
        };
        // Replacing an agent's own draft adds none; a new one, or the person's, counts (one transaction).
        if (draftsOnly(writer)) {
            if (!this.repo.saveDraftCappedNow(draft, AGENT_DRAFT_LIMITS.views)) {
                throw draftLimitRefusal();
            }
        } else {
            this.repo.saveDraftNow(draft);
        }
        // A person's own draft isn't audited; one an agent or a socio writes for them names it.
        if (draftsOnly(writer)) {
            this.sources.audit(
                userId,
                t.dataset.id,
                'view_draft',
                'ok',
                this.target(t, definition),
                this.through(writer, before ? `replaced the draft of ${before.updatedAt}` : 'new draft'),
            );
        }
        return {
            schema: answerSchema(parsed.data.schema),
            draft: { definition, baseVersion: draft.baseVersion, updatedAt: draft.updatedAt },
        };
    }

    /** `DELETE …/views/:viewId/draft`: back to the view as saved. */
    deleteDraft(userId: string, datasetId: string, table: string, viewId: string) {
        const t = this.sources.table(userId, datasetId, table);
        this.resolve(t, userId, viewId);
        this.repo.deleteDraftNow(t.dataset.id, t.table.name, viewId, userId);
        return { ok: true as const };
    }

    /**
     * `POST …/views`: a new view, personal, or shared for people who may
     * save shared views. An agent's or a socio's is personal, for the person
     * it acts for (decision 9), and never takes the place of their draft.
     */
    create(who: string | DataWriter, datasetId: string, table: string, raw: unknown): ViewSaved {
        const writer = writerOf(who);
        const userId = writer.userId;
        refuseTooDeep(raw);
        const parsed = viewCreateRequest.safeParse(raw);
        if (!parsed.success) {
            throw invalid(issues(parsed.error, raw));
        }
        const t = this.tableFor(writerReader(writer), datasetId, table);
        const id = newViewId();
        const definition = this.checked(t, { ...parsed.data.definition, id, version: 1 }, id);
        if (draftsOnly(writer) && (definition.visibility !== 'personal' || parsed.data.fromDraft)) {
            throw draftsOnlyRefusal();
        }
        if (definition.visibility === 'dataset' && !t.rights.saveShared) {
            throw this.readOnly(t);
        }
        const at = this.now();
        const stored: StoredView = {
            id,
            datasetId: t.dataset.id,
            tableName: t.table.name,
            ownerUserId: userId,
            visibility: definition.visibility as StoredView['visibility'],
            definition,
            version: 1,
            updatedBy: userId,
            createdAt: at,
            updatedAt: at,
            createdVia: writerVia(writer),
        };
        if (draftsOnly(writer)) {
            if (!this.repo.insertCappedNow(stored, AGENT_DRAFT_LIMITS.views)) {
                throw draftLimitRefusal();
            }
        } else {
            this.repo.insertNow(stored);
        }
        if (parsed.data.fromDraft) {
            this.repo.deleteDraftNow(t.dataset.id, t.table.name, parsed.data.fromDraft, userId);
        }
        this.sources.audit(
            userId,
            t.dataset.id,
            'view_create',
            'ok',
            this.target(t, definition),
            this.through(writer, definition.visibility),
        );
        return { schema: answerSchema(parsed.data.schema), view: definition };
    }

    /**
     * A shared view a plugin's manifest declares (CB-451 follow-up), as the
     * data space stores it at install, enable or update with no person
     * present: checked against the table exactly as a person's save is,
     * with `id` and version 1. `fields` absent: every field the default
     * view shows. One that no longer fits the table answers its first
     * problem ("loading forgives"; the caller logs it). The caller stores,
     * records and audits it.
     */
    declaredDefinition(
        t: ViewTable,
        declared: Pick<ViewDefinition, 'name' | 'layout' | 'query' | 'options' | 'totals'> & {
            fields?: ViewDefinition['fields'];
        },
        id: string,
    ): { ok: true; view: ViewDefinition } | { ok: false; problem: string } {
        try {
            const view = this.checked(
                t,
                {
                    ...declared,
                    schema: DATASET_VIEWS_SCHEMA,
                    id,
                    dataset: t.dataset.id,
                    table: t.table.name,
                    fields: declared.fields ?? this.defaultView(t).fields,
                    visibility: 'dataset',
                    version: 1,
                },
                id,
            );
            return { ok: true, view };
        } catch (error) {
            if (error instanceof ViewRefusal) {
                const problem = (error.body as Partial<InvalidWrite>).problems?.[0];
                return { ok: false, problem: problem ? `${problem.path}: ${problem.message}` : error.body.error };
            }
            throw error;
        }
    }

    /**
     * `PUT …/views/:viewId`: saves a view while it is still at
     * `baseVersion`, else `409 view_conflict` with the difference. The
     * person's draft of it goes once it saves. An agent or a socio saves
     * only the person's own personal views, as they are (decision 9): a
     * shared view changes through the person's draft.
     */
    save(who: string | DataWriter, datasetId: string, table: string, viewId: string, raw: unknown): ViewSaved {
        const writer = writerOf(who);
        const userId = writer.userId;
        if (viewId === DEFAULT_VIEW_ID) {
            throw invalid([{ path: '$', message: 'The default view isn’t saved: save it as a new view.' }]);
        }
        refuseTooDeep(raw);
        const parsed = viewSaveRequest.safeParse(raw);
        if (!parsed.success) {
            throw invalid(issues(parsed.error, raw));
        }
        const t = this.tableFor(writerReader(writer), datasetId, table);
        const { stored } = this.resolve(t, userId, viewId);
        const request = parsed.data;
        const changesVisibility = request.definition.visibility !== stored!.visibility;
        if (draftsOnly(writer) && (stored!.visibility !== 'personal' || changesVisibility)) {
            throw draftsOnlyRefusal();
        }
        if (
            (stored!.visibility === 'dataset' && !t.rights.saveShared) ||
            (changesVisibility && (stored!.ownerUserId !== userId || !t.rights.saveShared))
        ) {
            throw this.readOnly(t);
        }
        const mine = this.checked(t, { ...request.definition, version: request.baseVersion }, viewId);
        const conflict = (current: StoredView) => {
            this.sources.audit(
                userId,
                t.dataset.id,
                'view_save',
                'denied',
                this.target(t, mine),
                this.through(writer, 'view_conflict'),
            );
            const theirs = this.loaded(t, current);
            const person = this.sources.people().find((p) => p.id === current.updatedBy);
            return new ViewRefusal(409, {
                error: 'Someone saved this view since you opened it. Keep yours, take theirs, or save yours as a new view.',
                code: VIEW_WRITE_CODES.viewConflict,
                current: theirs,
                diff: diffViews(mine, theirs),
                savedBy: current.updatedBy,
                savedAt: current.updatedAt,
                users: person ? { [person.id]: { name: person.name, avatar: null, active: person.active } } : {},
            } satisfies ViewConflict);
        };
        if (stored!.version !== request.baseVersion) {
            throw conflict(stored!);
        }
        const at = this.now();
        const saved = this.repo.saveNow(
            viewId,
            {
                definition: mine,
                visibility: mine.visibility as StoredView['visibility'],
                updatedBy: userId,
                updatedAt: at,
            },
            request.baseVersion,
        );
        if (!saved) {
            const now = this.repo.get(t.dataset.id, t.table.name, viewId);
            if (!now) {
                throw notFound();
            }
            throw conflict(now);
        }
        // A person's save takes the place of their draft; an agent's leaves it for them.
        if (!draftsOnly(writer)) {
            this.repo.deleteDraftNow(t.dataset.id, t.table.name, viewId, userId);
        }
        this.sources.audit(
            userId,
            t.dataset.id,
            'view_save',
            'ok',
            this.target(t, mine),
            this.through(
                writer,
                `version ${request.baseVersion + 1}${request.overwrite ? `; overwrote version ${request.baseVersion}` : ''}`,
            ),
        );
        return {
            schema: answerSchema(request.schema),
            view: this.loaded(t, this.repo.get(t.dataset.id, t.table.name, viewId)!),
        };
    }

    // Definitions ------------------------------------------------------------------

    /** The implicit view: every field a view can show, in column order, by key. */
    private defaultView(t: ViewTable): ViewDefinition {
        return {
            schema: DATASET_VIEWS_SCHEMA,
            id: DEFAULT_VIEW_ID,
            dataset: t.dataset.id,
            table: t.table.name,
            name: DEFAULT_VIEW_NAME,
            layout: 'table',
            query: {},
            fields: t.fields.filter((f) => showable(t, f)).map((f) => ({ field: f.field })),
            options: {},
            visibility: 'dataset',
            version: 0,
        };
    }

    /** The table's stored views this person may see: shared ones and their own. */
    private visible(t: ViewTable, userId: string) {
        return this.repo
            .forTable(t.dataset.id, t.table.name)
            .filter((v) => v.visibility === 'dataset' || v.ownerUserId === userId);
    }

    /**
     * A stored view as it is answered: its own id, place and version, and a
     * column added to the table since it was saved listed last, hidden, so a
     * new column never surprises its readers.
     */
    private loaded(t: ViewTable, stored: StoredView): ViewDefinition {
        const listed = new Set(stored.definition.fields.map((f) => f.field));
        const added = t.fields.filter((f) => showable(t, f) && !listed.has(f.field));
        return {
            ...stored.definition,
            id: stored.id,
            dataset: t.dataset.id,
            table: t.table.name,
            visibility: stored.visibility,
            version: stored.version,
            fields: [...stored.definition.fields, ...added.map((f) => ({ field: f.field, hidden: true }))],
        };
    }

    private resolve(t: ViewTable, userId: string, viewId: string): Resolved {
        const draft = this.repo.draftsOf(t.dataset.id, t.table.name, userId).find((d) => d.viewId === viewId);
        if (viewId === DEFAULT_VIEW_ID) {
            return { view: this.defaultView(t), ...(draft ? { draft } : {}) };
        }
        const stored = this.visible(t, userId).find((v) => v.id === viewId);
        if (!stored) {
            throw notFound();
        }
        return { view: this.loaded(t, stored), stored, ...(draft ? { draft } : {}) };
    }

    private readOnly(t: ViewTable) {
        return new ViewRefusal(403, {
            error: `Only people who may write “${t.dataset.name}” save its views for everyone. Save it as your own view instead.`,
            code: VIEW_WRITE_CODES.readOnly,
        });
    }

    private target(t: ViewTable, view: ViewDefinition) {
        return `${t.dataset.name}.${t.table.name}: ${view.name}`;
    }

    /**
     * A definition a write sent, checked whole ("saving refuses"): its shape,
     * the rules between its parts, that it is this route's, and that every
     * part fits the table. Every problem, with its path under `$.definition`.
     */
    private checked(t: ViewTable, input: ViewDefinition, viewId: string): ViewDefinition {
        // A layout this server doesn't serve, one of a later schema's included: that alone.
        if (typeof input.layout === 'string' && !SERVED_LAYOUTS.includes(input.layout)) {
            throw layoutUnsupported(input.layout);
        }
        refuseTooDeep(input, '$.definition');
        const shape = viewDefinition.safeParse(input);
        if (!shape.success) {
            throw invalid(under('$.definition', issues(shape.error, input)));
        }
        const view = shape.data as ViewDefinition;
        // The rules between its parts, and below, how it fits the table: every problem at once.
        const problems: SpecProblem[] = under('$.definition', viewDefinitionProblems(shape.data));
        const problem = (path: string, message: string) => problems.push({ path: `$.definition${path}`, message });
        if (view.id !== viewId) {
            problem('.id', 'The view’s id must be the one in the address.');
        }
        if (view.dataset !== t.dataset.id) {
            problem('.dataset', 'The view’s dataset must be the one in the address.');
        }
        if (view.table !== t.table.name) {
            problem('.table', 'The view’s table must be the one in the address.');
        }
        const byName = new Map(t.fields.filter((f) => !f.missing).map((f) => [f.field, f]));
        view.fields.forEach((f, i) => {
            const field = byName.get(f.field);
            if (!field) {
                problem(`.fields[${i}].field`, `Table "${t.table.name}" has no field "${f.field}".`);
            } else if (!showable(t, field)) {
                problem(`.fields[${i}].field`, `"${f.field}" holds binary data, which views never show.`);
            }
        });
        if (view.options.titleField !== undefined && !byName.has(view.options.titleField)) {
            problem('.options.titleField', `Table "${t.table.name}" has no field "${view.options.titleField}".`);
        }
        const spec = checkSpec(this.spec(t, view.query), { table: t.table, settings: t.settings });
        if (!spec.ok) {
            problems.push(
                ...under(
                    '$.definition.query',
                    spec.problems.filter((p) => !p.path.startsWith('$.source')),
                ),
            );
        }
        for (const [name, op] of Object.entries(view.totals ?? {})) {
            const message = this.totalProblem(t, byName.get(name), name, op);
            if (message) {
                problem(specPath(['totals', name]).slice(1), message);
            }
        }
        for (const p of this.layoutProblems(t, view, 'save')) {
            problem(p.path.slice(1), p.message);
        }
        if (problems.length) {
            throw invalid(problems);
        }
        return view;
    }

    /**
     * How a definition's layout fits the table, each problem with its path
     * (`$.options.groupField`): the fields its layout's options name (only
     * the options its layout reads; the rest are kept as they are), and a
     * board's or calendar's grouping. Saving also holds a board's columns
     * to its group field's values and its totals to one sum; loading leaves
     * those to `boardColumns`, which skips a column the field no longer has.
     */
    private layoutProblems(t: ViewTable, view: ViewDefinition, as: 'save' | 'load'): SpecProblem[] {
        const problems: SpecProblem[] = [];
        const byName = new Map(t.fields.filter((f) => showable(t, f)).map((f) => [f.field, f]));
        for (const [key, rule] of Object.entries(LAYOUT_FIELDS) as Array<
            [LayoutField, (typeof LAYOUT_FIELDS)[LayoutField]]
        >) {
            const name = view.options[key];
            if (name === undefined || !(rule.layouts as readonly string[]).includes(view.layout)) {
                continue;
            }
            const field = typeof name === 'string' ? byName.get(name) : undefined;
            const path = `$.options.${key}`;
            if (!field) {
                problems.push({ path, message: `Table "${t.table.name}" has no field "${String(name)}".` });
            } else if (!rule.kinds.includes(field.kind)) {
                problems.push({ path, message: `"${field.label}" is ${field.kind.replace('_', ' ')}: ${rule.what}.` });
            }
        }
        if ((view.layout === 'board' || view.layout === 'calendar') && view.query.groupBy?.length) {
            problems.push({
                path: '$.query.groupBy',
                message:
                    view.layout === 'board'
                        ? 'A board groups by its group field: leave out groupBy.'
                        : 'A calendar isn’t grouped: leave out groupBy.',
            });
        }
        if (as === 'load' || view.layout !== 'board') {
            return problems;
        }
        const group = byName.get(view.options.groupField ?? '');
        if (group && BOARD_KINDS.includes(group.kind)) {
            const options = group.kind === 'select' ? group.settings.options?.map((o) => o.id) : undefined;
            (view.options.columns ?? []).forEach((column, i) => {
                const value = column.value;
                const fits =
                    value === null
                        ? group.kind !== 'checkbox'
                        : group.kind === 'checkbox'
                          ? typeof value === 'boolean'
                          : typeof value === 'string' && (!options || options.includes(value));
                if (!fits) {
                    problems.push({
                        path: `$.options.columns[${i}].value`,
                        message:
                            group.kind === 'checkbox'
                                ? 'A checkbox board’s columns are true and false.'
                                : group.kind === 'select'
                                  ? `"${group.label}" has no option ${JSON.stringify(value)}.`
                                  : 'A person board’s columns are person ids, or null for no one.',
                    });
                }
            });
        }
        const totals = Object.entries(view.totals ?? {});
        if (totals.length > 1 || totals.some(([, op]) => op !== 'sum')) {
            problems.push({ path: '$.totals', message: 'A board sums one number field per column: one total, a sum.' });
        }
        return problems;
    }

    private totalProblem(t: ViewTable, field: FieldDisplay | undefined, name: string, op: string): string | undefined {
        if (!field || field.kind === 'blob' || binary(t, field.field)) {
            return `No field "${name}" to total.`;
        }
        if (!(VIEW_TOTAL_OPS as readonly string[]).includes(op)) {
            return `"${op}" is not a column total.`;
        }
        if (['sum', 'avg', 'min', 'max'].includes(op) && !NUMBER_KINDS.includes(field.kind as FieldKind)) {
            return `A ${op} totals a number field; "${name}" is ${field.kind}.`;
        }
        return undefined;
    }

    private spec(t: ViewTable, query: ViewQuery, extra: Partial<QuerySpec> = {}): QuerySpec {
        const { filter, sort, groupBy, segments } = query;
        return {
            source: { dataset: t.dataset.id, table: t.table.name },
            ...(filter ? { filter } : {}),
            ...(sort ? { sort } : {}),
            ...(groupBy ? { groupBy } : {}),
            ...(segments ? { segments } : {}),
            ...extra,
        } as QuerySpec;
    }

    /**
     * What a definition runs ("loading forgives"): a part that no longer
     * fits the table (a dropped field, an operator its kind no longer takes)
     * is skipped and listed, and the rest applies.
     */
    private effective(t: ViewTable, view: ViewDefinition): Effective {
        const skipped: Effective['skipped'] = this.layoutProblems(t, view, 'load');
        const query: ViewQuery = { ...view.query };
        if (skipped.some((p) => p.path === '$.query.groupBy')) {
            delete query.groupBy;
        }
        for (let round = 0; round < 4; round++) {
            const check = checkSpec(this.spec(t, query), { table: t.table, settings: t.settings });
            if (check.ok) {
                break;
            }
            const drop = { sort: new Set<number>(), groupBy: new Set<number>() };
            for (const p of check.problems) {
                const m = /^\$\.(filter|sort|groupBy|segments)(?:\[(\d+)\])?/.exec(p.path);
                const part = m?.[1] as 'filter' | 'sort' | 'groupBy' | 'segments' | undefined;
                if (!part || round === 3) {
                    // Nothing narrower to leave out: the whole query.
                    skipped.push({ ...p, path: '$.query' });
                    return { query: {}, totals: this.fittingTotals(t, view, skipped), skipped };
                }
                if ((part === 'sort' || part === 'groupBy') && m![2] !== undefined) {
                    drop[part].add(Number(m![2]));
                    skipped.push({ ...p, path: `$.query.${part}[${m![2]}]` });
                } else if (query[part] !== undefined) {
                    delete query[part];
                    skipped.push({ ...p, path: `$.query.${part}` });
                }
            }
            if (query.sort) {
                query.sort = query.sort.filter((_, i) => !drop.sort.has(i));
            }
            if (query.groupBy) {
                query.groupBy = query.groupBy.filter(
                    (g, i) => !drop.groupBy.has(i) && (query.segments !== undefined || !('segment' in g)),
                );
            }
        }
        // A calendar without an order lists its entries by their date.
        const date = view.layout === 'calendar' ? this.layoutField(t, view, skipped, 'dateField') : undefined;
        if (date && !query.sort?.length) {
            query.sort = [{ field: date.field, dir: 'asc' } satisfies QuerySort];
        }
        return { query, totals: this.fittingTotals(t, view, skipped), skipped };
    }

    /** A layout option's field, when it is set and fits (`layoutProblems` skipped it otherwise). */
    private layoutField(
        t: ViewTable,
        view: ViewDefinition,
        skipped: Effective['skipped'],
        key: LayoutField,
    ): FieldDisplay | undefined {
        const name = view.options[key];
        if (typeof name !== 'string' || skipped.some((p) => p.path === `$.options.${key}`)) {
            return undefined;
        }
        return t.fields.find((f) => !f.missing && f.field === name);
    }

    private fittingTotals(t: ViewTable, view: ViewDefinition, skipped: Effective['skipped']): Array<[string, string]> {
        const byName = new Map(t.fields.filter((f) => !f.missing).map((f) => [f.field, f]));
        return Object.entries(view.totals ?? {}).filter(([name, op]) => {
            const message = this.totalProblem(t, byName.get(name), name, op);
            if (message) {
                skipped.push({ path: specPath(['totals', name]), message });
            }
            return !message;
        });
    }

    // Layouts --------------------------------------------------------------------------

    /**
     * A board's columns, in the order to show them (`boardColumns`:
     * `options.columns`, then the field's other values, then "No
     * <field>"), each with its count and totals over every matching row.
     * A select's columns are its options, and any value rows hold that
     * the field no longer has (as "Unknown option"); a checkbox's, true
     * and false (an empty checkbox reads as false); a person field's, the
     * people rows name and the ids `options.columns` lists. Empty
     * columns stay, so a card can be moved into one.
     */
    private async boardColumns(read: Read, userId: string) {
        const field = read.groupField!;
        const { groupBy: _groupBy, sort: _sort, ...query } = read.effective.query;
        const grouped: ViewQuery = { ...query, groupBy: [{ field: field.field }] };
        const count = freeName('n', grouped);
        const { names, measures } = totalMeasures(read.effective.totals, grouped);
        const all: QueryMeasure[] = [{ name: count, op: 'count' }, ...measures];
        const byKey = new Map<string | null, Record<string, unknown>>();
        let truncated = false;
        // A spec takes so many measures: more go in further specs.
        for (let i = 0; i < all.length; i += QUERY_SPEC_LIMITS.measures) {
            const result = await this.sources.aggregate(
                userId,
                this.spec(read.t, grouped, {
                    measures: all.slice(i, i + QUERY_SPEC_LIMITS.measures),
                    timeZone: read.timeZone,
                }),
                read.timeZone,
                read.at,
            );
            // More columns than one read counts: the ones it counted, and the page says so.
            truncated ||= result.truncated;
            const column = result.columns.find((c) => c.role === 'group');
            for (const row of result.rows) {
                const v = column ? row.values[column.name] : null;
                const key = v === null || v === undefined ? null : String(v);
                byKey.set(key, { ...byKey.get(key), ...row.values });
            }
        }
        const people = new Map(this.sources.people().map((p) => [p.id, p.name]));
        const options = field.settings.options ?? [];
        const found = [...byKey.keys()].filter((k): k is string => k !== null);
        const values: Array<string | boolean> =
            field.kind === 'checkbox'
                ? [true, false]
                : field.kind === 'select'
                  ? [...options.map((o) => o.id), ...found.filter((k) => !options.some((o) => o.id === k))]
                  : [
                        ...new Set([
                            ...found,
                            // Listed people stay, someone no longer in the workspace too (by id).
                            ...(read.def.options.columns ?? []).flatMap((c) =>
                                typeof c.value === 'string' ? [c.value] : [],
                            ),
                        ]),
                    ];
        const columns = boardColumns(read.def, field, values).filter(
            (c) => !(field.kind === 'checkbox' && c.value === null),
        );
        const groups: ViewGroup[] = columns.map((c) => {
            const key = c.value === null ? null : String(c.value);
            const counted = byKey.get(key);
            const label =
                key === null
                    ? `No ${field.label}`
                    : field.kind === 'select'
                      ? (options.find((o) => o.id === key)?.label ?? UNKNOWN_OPTION)
                      : field.kind === 'person'
                        ? (people.get(key) ?? key)
                        : key === 'true'
                          ? 'Checked'
                          : 'Not checked';
            return {
                key,
                label,
                count: Number(counted?.[count] ?? 0),
                ...(names.length ? { totals: totalCells(read.effective.totals, names, counted) } : {}),
                next: null,
                folded: c.hidden,
            };
        });
        return { groups, hidden: columns.map((c) => c.hidden), truncated };
    }

    /** One column of a board as a read of its own: its rows, and cursors that go on in it only. */
    private boardColumn(read: Read, group: string | null): Read {
        return {
            ...read,
            group,
            within: this.columnFilter(read.groupField!, group),
            hash: read.hashFor(group),
            after: undefined,
        };
    }

    /**
     * A board's first page: the cards of its first visible columns, each
     * column with its own `next`. Hidden columns, and visible ones past
     * `VIEW_READ_LIMITS.boardColumns`, come folded with the cursor of
     * their first page. Every visible column within the limit is read,
     * whatever its count: a count is the aggregate's, read apart from the
     * rows, and a card moved in between must still show.
     */
    private async boardPage(read: Read, limit: number, board: Awaited<ReturnType<TableViews['boardColumns']>>) {
        const rows: ViewRow[] = [];
        let truncated = false;
        let filled = 0;
        for (const [i, group] of board.groups.entries()) {
            const column = this.boardColumn(read, group.key);
            if (board.hidden[i] || filled >= VIEW_READ_LIMITS.boardColumns) {
                group.folded = true;
                group.next = signCursor(this.sources.cursorKey, {
                    user: read.userId,
                    dataset: read.t.dataset.id,
                    table: read.t.table.name,
                    view: read.view.id,
                    version: read.view.version,
                    hash: column.hash,
                    token: read.before,
                    now: read.at,
                    after: [],
                });
                continue;
            }
            filled++;
            const page = await this.page(column, limit, false);
            rows.push(...page.rows);
            group.next = page.next;
            truncated ||= page.truncated;
        }
        return { rows, next: null, truncated, token: read.before };
    }

    /**
     * Where a date-ordered view opens (`around: 'today'`, section 5.2): a
     * table, list or gallery not grouped whose first sort is a date
     * ascending, empties last, opens at its first row on or after today in
     * the viewer's zone, when rows lie above it. The page then starts
     * there; its cursor goes on as any page's does. Undefined otherwise,
     * and when no row is on or after today: the view opens at the top.
     */
    private async opening(read: Read, limit: number, keysOnly: boolean) {
        if (!OPENS_AT_TODAY.includes(read.def.layout) || read.effective.query.groupBy?.length) {
            return undefined;
        }
        const sort = read.effective.query.sort?.[0];
        const field = sort && read.t.fields.find((f) => !f.missing && f.field === sort.field);
        if (!field || !CALENDAR_KINDS.includes(field.kind) || sort.dir === 'desc' || sort.empty === 'first') {
            return undefined;
        }
        // What lies above today in this order: a date before it (an empty one sorts last).
        const above: FilterNode = { field: field.field, op: 'before', value: 'today' };
        // Opening needs rows above and a dated row on or after today: an undated one isn't today.
        const exists = async (within: FilterNode) => (await this.page(read, 1, true, { within })).rows.length > 0;
        if (!(await exists(above)) || !(await exists({ field: field.field, op: 'on_or_after', value: 'today' }))) {
            return undefined;
        }
        const page = await this.page(read, limit, keysOnly, { skip: above });
        // Opened at the first row a rows read can send: an index reads it whole
        // too, so both open alike. None (too large to send, or deleted since):
        // read from the top, which says itself when it stops short.
        const row = keysOnly ? (await this.page(read, 1, false, { skip: above })).rows[0] : page.rows[0];
        return row ? { page, opensAt: { group: null, row: row.key } } : undefined;
    }

    // Reading rows -------------------------------------------------------------------

    private requireTransactional(t: ViewTable) {
        if (t.table.kind === 'analytical') {
            throw new DataError(
                `“${t.table.name}” is an analytical table: its views don’t read rows yet.`,
                400,
                'dataspace.view_analytical',
                { table: t.table.name },
            );
        }
    }

    /**
     * A rows or index read's view, definition, query and cursor, checked,
     * and its layout's span: a board's column (`group`) or a calendar's
     * `range`. `whole` (an export) reads every row the filter keeps,
     * whatever the layout.
     */
    private prepare(
        userId: string,
        datasetId: string,
        table: string,
        viewId: string,
        body: { useDraft?: boolean; cursor?: string; group?: string | null; range?: DateSpan },
        timeZone: string,
        whole = false,
    ) {
        const t = this.sources.table(userId, datasetId, table);
        this.requireTransactional(t);
        const { view, draft } = this.resolve(t, userId, viewId);
        const draftUsed = body.useDraft !== false && !!draft;
        const def = draftUsed ? { ...draft!.definition, version: view.version } : view;
        if (!SERVED_LAYOUTS.includes(def.layout)) {
            throw layoutUnsupported(def.layout);
        }
        if (body.group !== undefined && def.layout !== 'board') {
            throw invalid([{ path: '$.group', message: 'Only a board reads one column at a time; leave out group.' }]);
        }
        if (body.range !== undefined && def.layout !== 'calendar') {
            throw invalid([{ path: '$.range', message: 'Only a calendar reads a range; leave out range.' }]);
        }
        const effective = this.effective(t, def);
        // What the layout reads by: a field its options name, when it still fits the table.
        const needs = (key: LayoutField) => {
            const field = this.layoutField(t, def, effective.skipped, key);
            if (!field) {
                const skipped = effective.skipped.find((p) => p.path === `$.options.${key}`);
                throw invalid([
                    {
                        path: `$.options.${key}`,
                        message: skipped?.message ?? `This ${def.layout} needs its ${key}.`,
                    },
                ]);
            }
            return field;
        };
        let within: FilterNode | undefined;
        let groupField: FieldDisplay | undefined;
        let calendar: { from: string; to: string; dateField: string; endField?: string } | undefined;
        if (!whole && def.layout === 'board') {
            if (body.cursor !== undefined && body.group === undefined) {
                throw invalid([
                    {
                        path: '$.group',
                        message: 'A board pages one column at a time: send the column’s group with its cursor.',
                    },
                ]);
            }
            groupField = needs('groupField');
            if (body.group !== undefined) {
                within = this.columnFilter(groupField, body.group);
            }
        }
        if (!whole && def.layout === 'calendar') {
            const problems = spanReadProblems(body, def.layout);
            if (problems.length) {
                throw invalid(problems.map((message) => ({ path: '$.range', message })));
            }
            const date = needs('dateField');
            const end = this.layoutField(t, def, effective.skipped, 'endField');
            const { from, to } = body.range!;
            calendar = { from, to, dateField: date.field, ...(end ? { endField: end.field } : {}) };
            // An entry meets the range when it starts by its last day and, with an
            // end, ends on or after its first day; without one, starts within it.
            // Days in the viewer's zone, as a filter's dates are.
            within = end
                ? {
                      all: [
                          { field: date.field, op: 'on_or_before', value: to },
                          {
                              any: [
                                  { field: date.field, op: 'on_or_after', value: from },
                                  { field: end.field, op: 'on_or_after', value: from },
                              ],
                          },
                      ],
                  }
                : { field: date.field, op: 'between', value: [from, to] };
        }
        const { token: now, keys, rowid } = this.sources.stamps(t.dataset.id, t.table.name, []);
        if (!keys.length && !rowid) {
            throw noRowid(t);
        }
        // What a cursor's sort values mean: the definition as it applies now
        // (what loading skipped included), the table's columns and how rows
        // are named, and what the
        // compiler orders by besides it (option order, people's names). Any
        // change makes a cursor stale rather than skip or repeat rows.
        const ordered = [...(effective.query.sort ?? []), ...(effective.query.groupBy ?? [])].flatMap((term) =>
            'field' in term ? [term.field] : [],
        );
        const byPerson = t.fields.some(
            (f) => ordered.includes(f.field) && (f.kind === 'person' || f.kind === 'people'),
        );
        // A board column's cursor goes on in that column only; a calendar's in that range.
        const hashFor = (group: string | null | undefined) =>
            b64(
                createHash('sha256')
                    .update(
                        canonicalJson({
                            def: { ...def, version: 0 },
                            query: effective.query,
                            columns: t.table.columns.map((c) => [c.name, c.type, c.primaryKey]),
                            keys,
                            rowid: rowid ?? null,
                            draftUsed,
                            timeZone,
                            settings: t.settings,
                            ...(byPerson ? { people: this.sources.people().map((p) => [p.id, p.name]) } : {}),
                            ...(group !== undefined ? { group } : {}),
                            ...(calendar ? { range: [calendar.from, calendar.to] } : {}),
                        }),
                    )
                    .digest(),
            ).slice(0, 22);
        const hash = hashFor(whole ? undefined : body.group);
        let after: AfterValue[] | undefined;
        // Read before the rows: a write after it is in the next changes read.
        let before = now;
        // "Today" and other relative dates as the read's first page resolved them.
        let at = this.now();
        if (body.cursor) {
            const cursor = readCursor(this.sources.cursorKey, body.cursor);
            if (
                !cursor ||
                cursor.user !== userId ||
                cursor.dataset !== t.dataset.id ||
                cursor.table !== t.table.name ||
                cursor.view !== view.id
            ) {
                throw new DataError(
                    'cursor is not one this view’s read answered; send its next as it was.',
                    400,
                    'dataspace.cursor_invalid',
                );
            }
            if (cursor.version !== view.version || cursor.hash !== hash) {
                throw stale();
            }
            // No values: a board column's first page, sent with the board's.
            after = cursor.after.length ? cursor.after : undefined;
            // The read goes on from its first page's token: a write since is in
            // the changes after it, not left out of every page.
            before = cursor.token;
            at = cursor.now;
        }
        return {
            t,
            view,
            def,
            draftUsed,
            effective,
            hash,
            hashFor,
            after,
            userId,
            timeZone,
            before,
            keys,
            rowid,
            at,
            within,
            group: whole ? undefined : body.group,
            groupField,
            calendar,
        };
    }

    /** The rows of one board column: a group field's value, or `null` for "No <field>". */
    private columnFilter(field: FieldDisplay, group: string | null): FilterNode {
        if (group === null) {
            if (field.kind === 'checkbox') {
                throw invalid([{ path: '$.group', message: 'A checkbox board’s columns are "true" and "false".' }]);
            }
            return { field: field.field, op: 'is_empty' };
        }
        if (field.kind === 'checkbox') {
            if (group !== 'true' && group !== 'false') {
                throw invalid([{ path: '$.group', message: 'A checkbox board’s columns are "true" and "false".' }]);
            }
            return { field: field.field, op: 'is', value: group === 'true' };
        }
        return { field: field.field, op: 'is', value: group };
    }

    /**
     * One page of a view's rows by keyset, with stamps and the token read
     * at, in the read's span (a board column, a calendar's range); `extra`
     * narrows it further (`within`) or leaves rows out (`skip`).
     */
    private async page(
        read: Read,
        limit: number,
        keysOnly: boolean,
        extra: { within?: FilterNode; skip?: FilterNode; free?: boolean } = {},
    ) {
        const { t, effective, userId } = read;
        const within =
            read.within && extra.within ? { all: [read.within, extra.within] } : (read.within ?? extra.within);
        const spec = this.spec(t, effective.query, { timeZone: read.timeZone });
        const check = checkSpec(spec, { table: t.table, settings: t.settings });
        if (!check.ok || !check.spec) {
            throw invalid(under('$.query', check.problems));
        }
        const { before, keys, rowid } = read;
        const compile = (after?: AfterValue[]) =>
            compileSpec({
                spec: check.spec!,
                fields: specFields(t.table.columns, t.settings),
                table: { name: t.table.name, columns: t.table.columns },
                keys,
                timeZone: read.timeZone,
                now: read.at,
                me: userId,
                people: this.sources.people(),
                page: {
                    limit,
                    ...(after ? { after } : {}),
                    keysOnly,
                    ...(rowid ? { rowid } : {}),
                    ...(within ? { within } : {}),
                    ...(extra.skip ? { skip: extra.skip } : {}),
                },
            });
        // A cursor holds one value per sort term: any other count is from another order.
        if (read.after && read.after.length !== compile().plan.orderTerms) {
            throw stale();
        }
        const compiled = compile(read.after);
        const result = await this.sources.query(userId, t.dataset.id, compiled.sql, compiled.params, limit + 1, {
            signal: readAbort.getStore(),
            free: extra.free === true,
        });
        const plan = compiled.plan;
        const keyCount = Math.max(plan.keys.length, 1);
        const fields = keysOnly ? [] : plan.fields;
        const order = plan.orderTerms ?? 0;
        // The plan's groups end with segments shown as columns: a row's group is the first grouping's.
        const group = read.effective.query.groupBy?.length ? plan.groups[0] : undefined;
        const more = result.rows.length > limit;
        const kept = more ? result.rows.slice(0, limit) : result.rows;
        const rows: ViewRow[] = kept.map((row) => {
            const keyValues = row.slice(0, keyCount).map((v) => cell(v) as KeyValue);
            const out: ViewRow = {
                // A keyed page's order ends with the rowid (`rowid`): its last value.
                key: rowName(
                    plan.keys.length > 0,
                    keyValues,
                    // The rowid is the last sort value, before the sort values' types.
                    plan.keys.length ? (rowid ? row.at(-1 - order) : undefined) : keyValues[0],
                    // The key terms' types: just before the rowid's, at the end of the types.
                    row.slice(row.length - (rowid ? 1 : 0) - plan.keys.length, row.length - (rowid ? 1 : 0)),
                ),
                stamp: null,
                values: Object.fromEntries(fields.map((f, i) => [f.name, cell(row[keyCount + i])])),
            };
            if (read.group !== undefined) {
                // A board column's card: the column it was read in.
                out.group = read.group;
            } else if (group) {
                const v = row[keyCount + fields.length];
                out.group =
                    v === null || v === undefined
                        ? null
                        : group.labels && typeof v === 'number'
                          ? (group.labels[v] ?? null)
                          : group.checkbox
                            ? String(v === 1 || v === true)
                            : String(v);
            }
            return out;
        });
        let next: string | null = null;
        let truncated = false;
        const last = kept.at(-1);
        if (last && (more || result.truncated)) {
            // Binary sort values (a BLOB key) go in the cursor as hex; integers past
            // 2^53 (read back as text) as their digits, to compare as INTEGERs again.
            const types = last.slice(last.length - order);
            const values = last
                .slice(last.length - 2 * order, last.length - order)
                .map((v, i) =>
                    v !== null && typeof v === 'object' && '$blob' in v
                        ? { blob: Buffer.from(v.$blob, 'base64').toString('hex') }
                        : typeof v === 'string' && types[i] === 'integer'
                          ? { int: v }
                          : v,
                );
            if (values.every(isAfterValue)) {
                const cursor = signCursor(this.sources.cursorKey, {
                    user: userId,
                    dataset: t.dataset.id,
                    table: t.table.name,
                    view: read.view.id,
                    version: read.view.version,
                    hash: read.hash,
                    token: before,
                    now: read.at,
                    after: values as AfterValue[],
                });
                if (cursor.length <= VIEW_READ_LIMITS.cursor) {
                    next = cursor;
                } else {
                    truncated = true;
                }
            } else {
                // A sort value no cursor can hold: the read stops here.
                truncated = true;
            }
        } else if (!last && result.truncated) {
            // Its first row is larger than one read sends: nothing to go on after.
            truncated = true;
        }
        return { rows: this.stamp(t, before, rows), next, truncated, token: before };
    }

    /**
     * The rows' stamps. Read after the rows, so a stamp newer than the
     * token read before them may name a write the rows don't hold: it is
     * left out (null), and the next changes read sends that row again.
     */
    private stamp(t: ViewTable, before: string, rows: ViewRow[]): ViewRow[] {
        if (!rows.length || !t.table.columns.some((c) => c.primaryKey)) {
            return rows;
        }
        const keys = rows.map((row) => {
            const read = parseRowKey(row.key);
            return read && 'values' in read ? read.values : [];
        });
        const { token, stamps } = this.sources.stamps(t.dataset.id, t.table.name, keys);
        const was = parseStamp(before);
        const now = parseStamp(token);
        const trusted = (stamp: string) => {
            if (token === before) {
                return true;
            }
            const s = parseStamp(stamp);
            return (
                !!was &&
                !!now &&
                !!s &&
                was.generation === now.generation &&
                (s.generation !== now.generation || s.value <= was.value)
            );
        };
        return rows.map((row) => {
            const stamp = stamps.get(row.key);
            return { ...row, stamp: stamp && trusted(stamp) ? stamp : null };
        });
    }

    /** Column totals over every matching row (first page only). */
    private async totals(read: Read, userId: string): Promise<Record<string, Cell> | undefined> {
        const totals = read.effective.totals;
        if (!totals.length) {
            return undefined;
        }
        const { names, measures } = totalMeasures(totals, read.effective.query);
        // Totals are of every matching row: no grouping, and no order to sort by.
        // A spec takes so many measures: more go in further specs.
        const { groupBy: _groupBy, sort: _sort, ...query } = read.effective.query;
        const values: Record<string, unknown> = {};
        for (let i = 0; i < measures.length; i += QUERY_SPEC_LIMITS.measures) {
            const result = await this.sources.aggregate(
                userId,
                this.spec(read.t, query, {
                    measures: measures.slice(i, i + QUERY_SPEC_LIMITS.measures),
                    timeZone: read.timeZone,
                }),
                read.timeZone,
                read.at,
            );
            Object.assign(values, result.rows[0]?.values ?? {});
        }
        return totalCells(totals, names, values);
    }

    /**
     * The table's row count, capped just past `VIEW_READ_LIMITS.countRows`
     * (the schema lookup doesn't count rows: it would scan every table).
     */
    private rowsUpTo(read: Read): number {
        const known = read.t.table.rowCount;
        return Number.isNaN(known)
            ? this.sources.rowCount(read.t.dataset.id, read.t.table.name, VIEW_READ_LIMITS.countRows + 1)
            : known;
    }

    /**
     * A first page's `total`, the rows its filter matches, when it is cheap
     * (`ViewRowsPage.total`): the page holds them all, the view has no
     * filter (the table's row count, already read), a `count` total gives
     * it, or a COUNT over a table of at most `VIEW_READ_LIMITS.countRows`
     * rows. Undefined otherwise, and when the count fails: it is never
     * worth failing the page for.
     */
    private async total(
        read: Read,
        userId: string,
        page: { rows: ViewRow[]; next: string | null; truncated: boolean },
        totals: Record<string, Cell> | undefined,
        /** The page starts at the top (not at today): when it ends, it holds every row. */
        fromTop = true,
    ): Promise<number | undefined> {
        const { groupBy, sort: _sort, ...query } = read.effective.query;
        // A grouped page may list a multi-value row once per group.
        if (fromTop && !groupBy?.length && !page.next && !page.truncated) {
            return page.rows.length;
        }
        if (query.filter === undefined) {
            const rows = this.rowsUpTo(read);
            return rows > VIEW_READ_LIMITS.countRows ? undefined : rows;
        }
        const counted = read.effective.totals.find(([, op]) => op === 'count');
        const value = counted && totals?.[counted[0]];
        if (typeof value === 'number') {
            return value;
        }
        if (this.rowsUpTo(read) > VIEW_READ_LIMITS.countRows) {
            return undefined;
        }
        const name = freeName('n', query);
        try {
            const result = await this.sources.aggregate(
                userId,
                this.spec(read.t, query, { measures: [{ name, op: 'count' }], timeZone: read.timeZone }),
                read.timeZone,
                read.at,
            );
            const n = Number(result.rows[0]?.values[name] ?? 0);
            return result.truncated || !Number.isSafeInteger(n) ? undefined : n;
        } catch {
            return undefined;
        }
    }

    /** A grouped table's groups, in order, with their counts (first page only). */
    private async groups(read: Read, userId: string): Promise<ViewGroup[] | undefined> {
        const groupBy = read.effective.query.groupBy;
        if (!groupBy?.length) {
            return undefined;
        }
        const first = groupBy[0]!;
        const count = freeName('n', { ...read.effective.query, groupBy: [first] });
        const result = await this.sources.aggregate(
            userId,
            this.spec(
                read.t,
                { ...read.effective.query, sort: undefined, groupBy: [first] },
                {
                    measures: [{ name: count, op: 'count' }],
                    timeZone: read.timeZone,
                },
            ),
            read.timeZone,
            read.at,
        );
        if (result.truncated) {
            // More groups than one read counts: none rather than some that look like all.
            // The rows still carry their group.
            return undefined;
        }
        const column = result.columns.find((c) => c.role === 'group' || c.role === 'segment');
        const field = 'field' in first ? read.t.fields.find((f) => f.field === first.field) : undefined;
        const people = new Map(this.sources.people().map((p) => [p.id, p.name]));
        return result.rows.map((row) => {
            const v = column ? row.values[column.name] : null;
            const key = v === null || v === undefined ? null : String(v);
            let label = key ?? `No ${field?.label ?? 'value'}`;
            if (key !== null && field?.kind === 'select') {
                label = field.settings.options?.find((o) => o.id === key)?.label ?? UNKNOWN_OPTION;
            } else if (key !== null && field?.kind === 'person') {
                label = people.get(key) ?? key;
            } else if (key !== null && field?.kind === 'checkbox') {
                label = key === 'true' ? 'Checked' : 'Not checked';
            }
            return { key, label, count: Number(row.values[count] ?? 0), next: null, folded: false };
        });
    }

    /** Names, sizes and types of the files the rows' file fields hold, from the dataset's namespace only. */
    private files(t: ViewTable, rows: readonly ViewRow[]): Record<string, ViewFile> {
        const fileFields = t.fields.filter((f) => !f.missing && f.kind === 'file').map((f) => f.field);
        const ids = new Set<string>();
        for (const row of rows) {
            for (const name of fileFields) {
                for (const id of cellItems(row.values[name])) {
                    if (typeof id === 'string' && id) {
                        ids.add(id);
                    }
                }
            }
        }
        return ids.size ? this.sources.fileMap(t.dataset.id, [...ids]) : {};
    }

    /** Names for the people the rows' person fields hold. */
    private users(rows: readonly ViewRow[], fields: readonly FieldDisplay[]): Record<string, ViewUser> {
        const personFields = fields.filter((f) => f.kind === 'person' || f.kind === 'people').map((f) => f.field);
        if (!personFields.length || !rows.length) {
            return {};
        }
        const ids = new Set<string>();
        for (const row of rows) {
            for (const name of personFields) {
                const v = row.values[name];
                if (typeof v === 'string' && v.startsWith('[')) {
                    try {
                        const items: unknown = JSON.parse(v);
                        if (Array.isArray(items)) {
                            items.filter((x): x is string => typeof x === 'string').forEach((x) => ids.add(x));
                        }
                    } catch {
                        // Not a list: not a person id either.
                    }
                } else if (typeof v === 'string' && v) {
                    ids.add(v);
                } else if (Array.isArray(v)) {
                    v.filter((x): x is string => typeof x === 'string').forEach((x) => ids.add(x));
                }
            }
        }
        const out: Record<string, ViewUser> = {};
        for (const person of this.sources.people()) {
            if (ids.has(person.id)) {
                out[person.id] = { name: person.name, avatar: null, active: person.active };
            }
        }
        return out;
    }
}

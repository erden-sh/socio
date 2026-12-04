/**
 * Row writes from a table view (CB-451, step 9), the parts without React:
 *
 * - which cells a person may edit here, and with which editor;
 * - a cell's value as its editor holds it (a draft) and back as the
 *   `WriteCell` sent, by the same rules as the filters: numbers typed in
 *   the units people read and kept as stored, a `datetime` typed in the
 *   viewer's zone and sent as UTC, text kept as typed;
 * - the requests: `PATCH …/rows/:key` (a compare-and-set), `POST …/rows`
 *   with a `createId`, and the view's CSV export, each answer read into
 *   an outcome the view acts on.
 */
import {
    cellConflict,
    exportTooLarge,
    rowWritten,
    sameJson,
    viewExportSearch,
    viewRoutes,
    type Cell,
    type CellConflict,
    type ExportTooLarge,
    type FieldDisplay,
    type InvalidWrite,
    type RowWritten,
    type ViewListResponse,
    type ViewUser,
    type WriteCell,
} from '@socio/shared/dataset-views/contract';
import { canEditField, fieldShowsAs } from '@socio/shared/dataset-views/fallback';
import { cellDay, cellInstant, cellItems, isChecked } from '@socio/shared/dataset-views/format';
import { DATASET_VIEWS_SCHEMA } from '@socio/shared/dataset-views/schema';

import { postWrite } from '../../../lib/change-channel';

import { fromZonedInput, toDisplay, toStored, toZonedInput } from './view-model';

/** What edits a cell: the control a field's kind is typed in. */
export type EditorKind =
    | 'text'
    | 'long_text'
    | 'number'
    | 'date'
    | 'datetime'
    | 'checkbox'
    /** One of a list: a select's options, or a person. */
    | 'choice'
    /** Several of a list: a multi-select's options, or people. */
    | 'choices';

const EDITORS: Partial<Record<string, EditorKind>> = {
    text: 'text',
    url: 'text',
    email: 'text',
    phone: 'text',
    long_text: 'long_text',
    number: 'number',
    currency: 'number',
    percent: 'number',
    date: 'date',
    datetime: 'datetime',
    checkbox: 'checkbox',
    select: 'choice',
    person: 'choice',
    multi_select: 'choices',
    people: 'choices',
};

/** The editor of a field's kind; undefined for a kind edited elsewhere or not at all (file, JSON, an unknown kind). */
export function editorOf(field: Pick<FieldDisplay, 'kind' | 'fallback'>): EditorKind | undefined {
    const shows = fieldShowsAs(field);
    if (!shows.known) {
        return undefined;
    }
    // A plain key is typed as its type reads: a number or text.
    if (shows.kind === 'id') {
        return field.fallback === 'number' ? 'number' : 'text';
    }
    return EDITORS[shows.kind];
}

/**
 * Whether a view's rows take edits and new rows from this person: they may write the table, no
 * plugin writes it, and it is a transactional table with a key (a cell edit is a write by key).
 */
export function rowsWritable(list: Pick<ViewListResponse, 'rights' | 'table'>): boolean {
    return list.rights.write && !list.rights.writtenBy && list.table.hasKey && !list.table.analytical;
}

/** Whether one field's cells are edited in place here. */
export function cellEditable(field: FieldDisplay, list: Pick<ViewListResponse, 'rights' | 'table'>): boolean {
    return rowsWritable(list) && canEditField(field, list.rights) && editorOf(field) !== undefined;
}

/** A single key the server may number itself: one INTEGER key (SQLite's rowid), left empty. */
export function keyMayBeLeftOut(field: FieldDisplay, fields: readonly FieldDisplay[]): boolean {
    return field.isKey && field.fallback === 'number' && fields.filter((f) => f.isKey && !f.missing).length === 1;
}

/**
 * The draft of a date or time input left half typed: the browser reports it as empty, but it is
 * not a cleared value, so it reads as a problem until it is put right or canceled.
 */
export const INCOMPLETE = '\u0000incomplete';

/** A value as an editor holds it: text as typed, the ids chosen, or a box's state. */
export type Draft = string | string[] | boolean;

/** A cell's value as its editor starts: what the person reads, in the units and zone they read it in. */
export function draftOf(value: Cell | undefined, field: FieldDisplay, timeZone: string): Draft {
    const editor = editorOf(field);
    const v = value ?? null;
    switch (editor) {
        case 'checkbox':
            return isChecked(v);
        case 'choices':
            return cellItems(v).map(String);
        case 'number':
            return typeof v === 'number' ? String(toDisplay(field, v)) : typeof v === 'string' ? v : '';
        case 'date':
            return cellDay(v) ?? '';
        case 'datetime': {
            // A cell's text without an offset is UTC (unlike a filter's, which is wall time).
            const at = cellInstant(v);
            return at === undefined ? '' : toZonedInput(at, timeZone);
        }
        default:
            return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
    }
}

/** What a draft can't be sent as, in the editor's words. */
export type DraftProblem = 'number' | 'date' | 'datetime' | 'required';

export type DraftReading = { ok: true; value: WriteCell } | { ok: false; problem: DraftProblem };

/**
 * A draft as the value sent. Empty is null (a cleared cell); a required field can't be empty.
 * `original` is the cell as read: a `datetime` stored as milliseconds is written as milliseconds.
 */
export function readDraft(
    draft: Draft,
    field: FieldDisplay,
    timeZone: string,
    original: Cell | undefined = null,
): DraftReading {
    const editor = editorOf(field);
    const empty = draft === '' || (Array.isArray(draft) && !draft.length && editor !== 'choices');
    if (empty) {
        return field.required || field.isKey ? { ok: false, problem: 'required' } : { ok: true, value: null };
    }
    switch (editor) {
        case 'checkbox':
            return { ok: true, value: draft === true };
        case 'choices':
            return { ok: true, value: Array.isArray(draft) ? draft : [] };
        case 'number': {
            const text = String(draft).trim();
            const n = Number(text);
            if (!text || !Number.isFinite(n)) {
                return { ok: false, problem: 'number' };
            }
            // A value too large for its stored units (minor units, say) is not a number to save:
            // sent, it would read as null and clear the cell.
            const stored = toStored(field, n);
            return Number.isFinite(stored) ? { ok: true, value: stored } : { ok: false, problem: 'number' };
        }
        case 'date':
            return typeof draft === 'string' && cellDay(draft) === draft
                ? { ok: true, value: draft }
                : { ok: false, problem: 'date' };
        case 'datetime': {
            const iso = typeof draft === 'string' ? fromZonedInput(draft, timeZone) : undefined;
            // A time the clocks skip (a daylight-saving gap) reads back as another: not saved.
            if (!iso || toZonedInput(iso, timeZone) !== String(draft).slice(0, 16)) {
                return { ok: false, problem: 'datetime' };
            }
            return { ok: true, value: typeof original === 'number' ? Date.parse(iso) : iso };
        }
        default:
            return { ok: true, value: String(draft) };
    }
}

/**
 * Whether a value sent would leave the cell as it reads: nothing to send. Text cleared from
 * an empty cell, a list in another order of the same ids, a box as checked as before.
 */
export function unchanged(original: Cell | undefined, to: WriteCell, field: FieldDisplay): boolean {
    const from = original ?? null;
    const editor = editorOf(field);
    if (editor === 'checkbox') {
        return from !== null && isChecked(from) === to;
    }
    if (editor === 'choices') {
        const before = cellItems(from).map(String);
        const after = Array.isArray(to) ? to.map(String) : [];
        return before.length === after.length && before.every((id) => after.includes(id));
    }
    if (to === null) {
        return from === null || from === '';
    }
    return sameJson(from, to);
}

/** The people a person field offers: active ones the view has named, the one it holds kept. */
export function personChoices(users: Record<string, ViewUser>, held: readonly string[]) {
    const active = Object.entries(users)
        .filter(([, user]) => user.active)
        .map(([id, user]) => ({ id, label: user.name, muted: false }));
    const kept = held
        .filter((id) => id && !active.some((c) => c.id === id))
        .map((id) => ({ id, label: users[id]?.name, muted: true }));
    return [...active, ...kept];
}

/** A fresh create id: one per new row the person means, reused when the same one is sent again. */
export const newCreateId = () => crypto.randomUUID();

// Requests ----------------------------------------------------------------------

/** A refusal as the view acts on it: its status and body (`{ error, code, … }`), or no answer at all. */
export type Refused = { kind: 'refused'; status: number; body: unknown } | { kind: 'offline' };

export type CellEditOutcome =
    | { kind: 'written'; answer: RowWritten }
    | { kind: 'conflict'; conflict: CellConflict }
    | Refused;

export type RowCreateOutcome =
    | { kind: 'created'; answer: RowWritten; replayed: boolean }
    | { kind: 'invalid'; problems: InvalidWrite['problems'] }
    | Refused;

export type ExportOutcome =
    | { kind: 'file'; blob: Blob; name: string }
    | { kind: 'too_large'; refusal: ExportTooLarge }
    | Refused;

const codeOf = (body: unknown) => (body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined);

/** How long a write waits for its answer; past that it counts as unsent (it may have landed). */
export const WRITE_TIMEOUT_MS = 30_000;

async function sendJson(path: string, method: 'PATCH' | 'POST', body: unknown) {
    const response = await fetch(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
    });
    // A write answered as done whose answer can't be read may have landed: it is unsent, not
    // refused, so it is tried again unchanged (a replay the server answers as it is).
    const data: unknown = await response.json().catch((error: unknown) => {
        if (response.ok) {
            throw error;
        }
        return undefined;
    });
    if (response.ok) {
        // Other tabs showing this dataset read it again.
        postWrite(path.replace(/^\/api/, ''));
    }
    return { status: response.status, data };
}

/** `PATCH …/rows/:key`: one cell, written only while it still holds `from`. */
export async function sendCellEdit(
    datasetId: string,
    table: string,
    key: string,
    edit: { field: string; from: Cell; to: WriteCell },
): Promise<CellEditOutcome> {
    const path = viewRoutes(datasetId, table).row(key);
    let answer: { status: number; data: unknown };
    try {
        answer = await sendJson(path, 'PATCH', { schema: DATASET_VIEWS_SCHEMA, ...edit });
    } catch {
        return { kind: 'offline' };
    }
    const { status, data } = answer;
    if (status === 200) {
        const parsed = rowWritten.safeParse(data);
        return parsed.success ? { kind: 'written', answer: parsed.data } : { kind: 'refused', status, body: data };
    }
    if (status === 409 && codeOf(data) === 'cell_conflict') {
        const parsed = cellConflict.safeParse(data);
        if (parsed.success) {
            return { kind: 'conflict', conflict: parsed.data };
        }
    }
    return { kind: 'refused', status, body: data };
}

/**
 * Whether an answer settles a create id for certain: the row itself, or a refusal the server
 * gives only after looking the id up (`invalid` values, `key_taken`, or `row_gone`: the row this
 * id made was deleted since). Anything else may have made the row.
 */
export const settledBy = (outcome: RowCreateOutcome) =>
    outcome.kind === 'created' ||
    outcome.kind === 'invalid' ||
    (outcome.kind === 'refused' && (codeOf(outcome.body) === 'key_taken' || codeOf(outcome.body) === 'row_gone'));

/**
 * How long a create id may be sent again: the server knows one for a day, so a little less, for
 * clocks that differ. Past that a replay could add the row a second time.
 */
export const CREATE_REPLAY_MS = 23 * 60 * 60 * 1000;

/** `POST …/rows`: a new row; the same `createId` sent again answers the row it made. */
export async function sendRowCreate(
    datasetId: string,
    table: string,
    values: Record<string, WriteCell>,
    createId: string,
): Promise<RowCreateOutcome> {
    const path = viewRoutes(datasetId, table).rows;
    let answer: { status: number; data: unknown };
    try {
        answer = await sendJson(path, 'POST', { schema: DATASET_VIEWS_SCHEMA, values, createId });
    } catch {
        return { kind: 'offline' };
    }
    const { status, data } = answer;
    if (status === 200 || status === 201) {
        const parsed = rowWritten.safeParse(data);
        return parsed.success
            ? { kind: 'created', answer: parsed.data, replayed: status === 200 }
            : { kind: 'refused', status, body: data };
    }
    if (status === 400 && codeOf(data) === 'invalid') {
        const problems = (data as { problems?: unknown }).problems;
        if (Array.isArray(problems)) {
            return { kind: 'invalid', problems: problems as InvalidWrite['problems'] };
        }
    }
    return { kind: 'refused', status, body: data };
}

/** The file name an answer's `Content-Disposition` gives, else `fallback`. */
function attachmentName(header: string | null, fallback: string): string {
    if (header) {
        const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header);
        if (encoded) {
            try {
                return decodeURIComponent(encoded[1]!.trim());
            } catch {
                // Read the plain name instead.
            }
        }
        const plain = /filename="?([^";]+)"?/i.exec(header);
        if (plain) {
            return plain[1]!.trim();
        }
    }
    return fallback;
}

/**
 * `GET …/views/:viewId/export.csv`: what the view shows (the person's draft, as on screen).
 * Read whole before it is saved, so a refusal (`413 too_many_rows`) is told, not downloaded.
 */
export async function fetchExport(
    datasetId: string,
    table: string,
    viewId: string,
    timeZone: string,
    fallbackName: string,
): Promise<ExportOutcome> {
    const path = `${viewRoutes(datasetId, table).exportCsv(viewId)}?${viewExportSearch({ schema: DATASET_VIEWS_SCHEMA })}&timeZone=${encodeURIComponent(timeZone)}`;
    try {
        const response = await fetch(path);
        if (response.ok) {
            const blob = await response.blob();
            return {
                kind: 'file',
                blob,
                name: attachmentName(response.headers.get('Content-Disposition'), fallbackName),
            };
        }
        const data: unknown = await response.json().catch(() => undefined);
        if (response.status === 413 && codeOf(data) === 'too_many_rows') {
            const parsed = exportTooLarge.safeParse(data);
            if (parsed.success) {
                return { kind: 'too_large', refusal: parsed.data };
            }
        }
        return { kind: 'refused', status: response.status, body: data };
    } catch {
        return { kind: 'offline' };
    }
}

/** Hands a file to the browser as a download. */
export function saveFile(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.rel = 'noopener';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

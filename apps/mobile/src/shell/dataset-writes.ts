import type { FilterNode, QuerySort } from '@socio/shared/dataset-query/spec';
import {
    type Cell,
    DATASET_FILE_TYPES,
    type DirectoryPerson,
    type FieldDisplay,
    type FieldDisplayOption,
    type FieldSettingEntry,
    type FieldSettingsRequest,
    type InvalidWrite,
    type NewViewDefinition,
    VIEW_READ_CODES,
    VIEW_WRITE_CODES,
    VIEW_WRITE_LIMITS,
    type ViewDiff,
    type ViewReadCode,
    type ViewUser,
    type ViewWriteCode,
    type WriteCell,
} from '@socio/shared/dataset-views/contract';
import type { ViewDefinition, ViewField } from '@socio/shared/dataset-views/definition';
import { cellItems } from '@socio/shared/dataset-views/format';

import { datasets, dataspaceFields, dataspaceViews, type Line, type Say, type Words } from '../i18n/words';
import { isReadCode, LOCAL_WRITE_CODES, type Refused } from '../sync/view-source';

import { problemWords } from './dataset-problems';
import { READ_CODE_COPY } from './dataset-reads';
import { conditionText } from './dataset-view';

// A dataset view's writes on the phone (CB-469, CB-451), the
// words and view models the write screens draw from, with no React Native:
// - `refusalCopy`: every refusal's `code` (`VIEW_WRITE_CODES`, and the phone's
//   own `LOCAL_WRITE_CODES`) in plain words, never the server's text;
// - `conflictLines`: a `view_conflict`'s diff, part by part and field by field,
//   theirs beside yours;
// - field settings: the kinds' names, the settings each kind keeps, and a
//   form's draft and its request;
// - the person picker's rows: the directory's active people, those a cell
//   holds who are deactivated or unknown shown muted, kept but never offered;
// - the New row form: which fields it asks, its values, a 400's problems by
//   field, and the request.
// tests/shell/dataset-writes.test.ts runs it under Node.

// ----- Refusals -----

type LocalWriteCode = (typeof LOCAL_WRITE_CODES)[keyof typeof LOCAL_WRITE_CODES];

/**
 * Every refusal's line (`app.datasets:writes.*`), by code: the server's (`VIEW_WRITE_CODES`) and the
 * phone's own. A `Record` over both, so a write code shared adds fails the app's typecheck until it
 * is worded here.
 */
export const REFUSAL_COPY: Readonly<Record<ViewWriteCode | LocalWriteCode, Words>> = {
    [VIEW_WRITE_CODES.invalid]: datasets('writes.invalid'),
    [VIEW_WRITE_CODES.readOnly]: datasets('writes.read-only'),
    [VIEW_WRITE_CODES.rowGone]: datasets('writes.row-gone'),
    [VIEW_WRITE_CODES.viewConflict]: datasets('writes.view-conflict'),
    [VIEW_WRITE_CODES.cellConflict]: datasets('writes.cell-conflict'),
    [VIEW_WRITE_CODES.keyTaken]: datasets('writes.key-taken'),
    [VIEW_WRITE_CODES.fieldConflict]: datasets('writes.field-conflict'),
    [VIEW_WRITE_CODES.optionsInUse]: datasets('writes.options-in-use'),
    [VIEW_WRITE_CODES.tooManyRows]: datasets('writes.too-many-rows'),
    [VIEW_WRITE_CODES.fileTooLarge]: datasets('writes.file-too-large'),
    [VIEW_WRITE_CODES.unsupportedFile]: datasets('writes.unsupported-file'),
    [VIEW_WRITE_CODES.quotaFull]: datasets('writes.quota-full'),
    [VIEW_WRITE_CODES.databaseError]: datasets('writes.database-error'),
    [VIEW_WRITE_CODES.datasetBusy]: datasets('writes.dataset-busy'),
    [LOCAL_WRITE_CODES.network]: datasets('writes.network'),
    [LOCAL_WRITE_CODES.rateLimited]: datasets('writes.rate-limited'),
    [LOCAL_WRITE_CODES.notServed]: datasets('writes.not-served'),
    [LOCAL_WRITE_CODES.unreadable]: datasets('writes.unreadable'),
    [LOCAL_WRITE_CODES.failed]: datasets('writes.failed'),
};

const isWriteCode = (code: string): code is ViewWriteCode | LocalWriteCode => Object.hasOwn(REFUSAL_COPY, code);

/**
 * The read codes as a write meets them: a view, table or dataset gone, a body too large. Mostly
 * the reads' lines (`READ_CODE_COPY`); a few say what a write can't do.
 */
const WRITE_READ_COPY: Partial<Record<ViewReadCode, Words>> = {
    [VIEW_READ_CODES.viewAnalytical]: datasets('writes.analytical'),
    [VIEW_READ_CODES.viewLayoutUnsupported]: datasets('writes.layout'),
    [VIEW_READ_CODES.viewNoRowid]: datasets('writes.no-rowid'),
};

/** A refusal as a line: its code's, with the numbers its body carries. */
export function refusalCopy(refused: Pick<Refused, 'code' | 'body' | 'retryAfterSeconds'>): Words {
    const body = (refused.body ?? {}) as Record<string, unknown>;
    if (
        refused.code === VIEW_WRITE_CODES.tooManyRows &&
        typeof body.rows === 'number' &&
        typeof body.limit === 'number'
    ) {
        return datasets('writes.too-many-rows-count', { total: body.rows, limit: body.limit });
    }
    if (
        refused.code === LOCAL_WRITE_CODES.rateLimited &&
        refused.retryAfterSeconds !== undefined &&
        refused.retryAfterSeconds > 0
    ) {
        return datasets('writes.rate-limited-wait', { count: Math.ceil(refused.retryAfterSeconds) });
    }
    if (isWriteCode(refused.code)) {
        return REFUSAL_COPY[refused.code];
    }
    if (isReadCode(refused.code)) {
        return WRITE_READ_COPY[refused.code] ?? READ_CODE_COPY[refused.code];
    }
    return REFUSAL_COPY.failed;
}

/**
 * Why a new row wasn't added. `replay`: an earlier Save of this form got no clear answer, so this
 * one sent the same `createId` again; then `row_gone` is the row that Save made, deleted since
 * (the form takes a new `createId`, so Save adds it again), and `key_taken` may be that row itself.
 */
export function newRowRefusalCopy(
    refused: Pick<Refused, 'code' | 'body' | 'retryAfterSeconds'>,
    replay: boolean,
): Words {
    if (replay && refused.code === VIEW_WRITE_CODES.rowGone) {
        return datasets('writes.new-row-gone');
    }
    if (replay && refused.code === VIEW_WRITE_CODES.keyTaken) {
        return datasets('writes.new-row-key-taken');
    }
    if (refused.code === LOCAL_WRITE_CODES.network) {
        return datasets('writes.new-row-offline', { why: REFUSAL_COPY.network });
    }
    return refusalCopy(refused);
}

/**
 * Whether a Save got no clear answer, so the server may have added the row:
 * the next Save is a replay. A busy dataset's 503 is clear: nothing was saved.
 */
export const mayHaveSaved = (refused: Pick<Refused, 'status' | 'code'>) =>
    refused.code !== VIEW_WRITE_CODES.datasetBusy &&
    (refused.status === null || refused.status >= 500 || refused.code === LOCAL_WRITE_CODES.unreadable);

/** `options_in_use`'s question: which options, and how many rows hold each. */
export function optionsInUseCopy(inUse: readonly { label: string; rows: number }[]): {
    title: Words;
    message: Words;
} {
    const rows = inUse.reduce((n, o) => n + o.rows, 0);
    const names = joined(
        inUse.map((o) => datasets('field.in-use.name', { name: o.label })),
        'field.in-use.names',
    );
    return {
        title:
            inUse.length === 1
                ? datasets('field.in-use.title-one', { name: names })
                : datasets('field.in-use.title-many', { count: inUse.length }),
        message: datasets('field.in-use.message', {
            count: rows,
            names,
            unknown: dataspaceViews('cell.unknown-option'),
        }),
    };
}

/** A 400's problems by field (`$.values.title` → `title`), the first one each, and the rest, in words. */
export function problemsByField(invalid: Pick<InvalidWrite, 'problems'>): {
    fields: Record<string, Words>;
    other: Words[];
} {
    const fields: Record<string, Words> = {};
    const other: Words[] = [];
    for (const problem of invalid.problems) {
        const match = /^\$\.values\.([^.[\]]+)/.exec(problem.path);
        if (match?.[1] !== undefined) {
            fields[match[1]] ??= problemWords(problem);
        } else {
            other.push(problemWords(problem));
        }
    }
    return { fields, other };
}

// ----- A cell's conflict -----

/** A `cell_conflict` as the record sheet shows it: the field, theirs now and yours. */
export interface CellConflictView {
    readonly key: string;
    readonly field: string;
    readonly label: string;
    readonly theirs: string;
    readonly mine: string;
    /** What Keep mine sends: the same edit, from what is there now. */
    readonly retry: { readonly from: Cell; readonly to: WriteCell };
}

// ----- A view's conflict -----

/** One line of a view conflict's comparison: a part, theirs and yours. */
export interface ConflictLine {
    readonly part: string;
    readonly label: Line;
    readonly theirs: Line;
    readonly mine: Line;
}

/** A part's name, as the web's comparison says it; the layout's options are the phone's own words. */
const PART_LABELS: Readonly<Record<string, Words>> = {
    name: dataspaceViews('conflict.parts.name'),
    layout: dataspaceViews('conflict.parts.layout'),
    filter: dataspaceViews('conflict.parts.filter'),
    sort: dataspaceViews('conflict.parts.sort'),
    groupBy: dataspaceViews('conflict.parts.groupBy'),
    segments: dataspaceViews('conflict.parts.segments'),
    fields: dataspaceViews('conflict.parts.fields'),
    options: datasets('conflict.options'),
    totals: dataspaceViews('conflict.parts.totals'),
    visibility: dataspaceViews('conflict.parts.visibility'),
};

/** A layout's name, as the web's layout menu says it. */
const LAYOUT_LABELS: Readonly<Record<string, Words>> = {
    table: dataspaceViews('layout.kinds.table'),
    list: dataspaceViews('layout.kinds.list'),
    board: dataspaceViews('layout.kinds.board'),
    calendar: dataspaceViews('layout.kinds.calendar'),
    gallery: dataspaceViews('layout.kinds.gallery'),
};

/** A part with no value in a comparison, as the web's says it. */
const NONE: Words = dataspaceViews('conflict.nothing');

/** `parts` joined two at a time by `key` ("a and b and c"), each said where it is a line. */
const joined = (parts: readonly Line[], key: string): Line =>
    parts.slice(1).reduce<Line>((left, right) => datasets(key, { left, right }), parts[0]!);

function filterText(filter: unknown, fields: ReadonlyMap<string, FieldDisplay>): Line {
    if (filter === null || filter === undefined) {
        return datasets('conflict.no-filter');
    }
    const node = filter as FilterNode & { all?: FilterNode[]; any?: FilterNode[]; not?: FilterNode };
    if ('field' in node && typeof node.field === 'string') {
        return conditionText(node as Parameters<typeof conditionText>[0], fields);
    }
    const all = node.all;
    const any = node.any;
    if (Array.isArray(all) || Array.isArray(any)) {
        const parts = (all ?? any ?? []).map((n) => filterText(n, fields));
        return parts.length === 0
            ? datasets('conflict.no-filter')
            : joined(parts, Array.isArray(all) ? 'conflict.filter-and' : 'conflict.filter-or');
    }
    return datasets('conflict.filter-newer');
}

function sortText(sort: unknown, fields: ReadonlyMap<string, FieldDisplay>): Line {
    if (!Array.isArray(sort) || sort.length === 0) {
        return datasets('conflict.no-sort');
    }
    return joined(
        (sort as QuerySort[]).map((s) =>
            datasets(s.dir === 'desc' ? 'conflict.sort-desc' : 'conflict.sort-asc', {
                field: fields.get(s.field)?.label ?? s.field,
            }),
        ),
        'conflict.sort-then',
    );
}

function fieldEntryText(entry: ViewField | null): Words {
    if (entry === null) {
        return datasets('conflict.not-listed');
    }
    const parts: Words[] = [datasets(entry.hidden === true ? 'conflict.hidden' : 'conflict.shown')];
    if (typeof entry.priority === 'number') {
        parts.push(datasets('conflict.first'));
    }
    if (typeof entry.width === 'number') {
        parts.push(datasets('conflict.wide', { width: String(entry.width) }));
    }
    if (entry.wrap === true) {
        parts.push(datasets('conflict.wraps'));
    }
    return joined(parts, 'conflict.and') as Words;
}

function partText(part: string, value: unknown, fields: ReadonlyMap<string, FieldDisplay>): Line {
    switch (part) {
        case 'name':
            return typeof value === 'string' ? datasets('conflict.name', { name: value }) : '—';
        case 'layout':
            return LAYOUT_LABELS[String(value)] ?? String(value);
        case 'filter':
            return filterText(value, fields);
        case 'sort':
            return sortText(value, fields);
        case 'groupBy':
            return Array.isArray(value) && value.length > 0
                ? value.map((g: { field?: string }) => fields.get(g.field ?? '')?.label ?? g.field ?? '?').join(', ')
                : datasets('conflict.not-grouped');
        case 'visibility':
            return datasets(value === 'personal' ? 'conflict.only-owner' : 'conflict.everyone');
        case 'fields': {
            const list = Array.isArray(value) ? (value as ViewField[]) : [];
            const shown = list.filter((f) => f.hidden !== true).map((f) => fields.get(f.field)?.label ?? f.field);
            return shown.length === 0 ? datasets('conflict.no-fields') : shown.join(', ');
        }
        default: {
            if (value === null || value === undefined) {
                return NONE;
            }
            const keys = typeof value === 'object' ? Object.keys(value as object) : [];
            return keys.length === 0 ? NONE : keys.join(', ');
        }
    }
}

/**
 * A view conflict's comparison, theirs (the stored view) beside yours (the draft): each part
 * that differs, and under Fields each field entry added, removed, changed or moved.
 */
export function conflictLines(diff: ViewDiff, fields: readonly FieldDisplay[]): ConflictLine[] {
    const byName = new Map(fields.map((f) => [f.field, f]));
    const lines: ConflictLine[] = [];
    for (const part of diff.parts) {
        if (part.part === 'fields' && diff.fields.length > 0) {
            for (const field of diff.fields) {
                const label = byName.get(field.field)?.label ?? field.field;
                const side = (entry: ViewField | null): Words =>
                    entry !== null && field.moved
                        ? datasets('conflict.moved', { entry: fieldEntryText(entry) })
                        : fieldEntryText(entry);
                lines.push({
                    part: `field:${field.field}`,
                    label: datasets('conflict.fields', { field: label }),
                    theirs: side(field.theirs),
                    mine: side(field.mine),
                });
            }
            continue;
        }
        lines.push({
            part: part.part,
            label: PART_LABELS[part.part] ?? part.part,
            theirs: partText(part.part, part.theirs, byName),
            mine: partText(part.part, part.mine, byName),
        });
    }
    return lines;
}

/** Who saved the view now stored, the conflict sheet's first line. */
export function savedByLine(savedBy: string | null, users: Readonly<Record<string, ViewUser>>): Words {
    const name = savedBy === null ? undefined : users[savedBy]?.name;
    return name === undefined ? datasets('conflict.saved-by-someone') : datasets('conflict.saved-by', { name });
}

/** What the draft's Save offers: for everyone needs `saveShared` (a dataset view) and a stored view. */
export function saveChoices(
    view: Pick<ViewDefinition, 'id' | 'visibility'>,
    rights: { saveShared: boolean },
): { readonly save: 'everyone' | 'mine' | null; readonly asNew: boolean } {
    if (view.id === 'default') {
        return { save: null, asNew: true };
    }
    if (view.visibility === 'personal') {
        return { save: 'mine', asNew: true };
    }
    return { save: rights.saveShared ? 'everyone' : null, asNew: true };
}

/** "Save as new view"'s definition: the draft with no id or version, its name and who sees it. */
export function newViewDefinition(
    draft: ViewDefinition,
    name: string,
    visibility: 'personal' | 'dataset',
): NewViewDefinition {
    const { id: _id, version: _version, ...rest } = draft;
    return { ...rest, name: name.trim(), visibility };
}

/** The name "Save as new view" starts with, as the web's: "Bookings (copy)", said, within the limit. */
export const copyName = (name: string, say: Say) =>
    say(dataspaceViews('copy-name', { name })).slice(0, VIEW_WRITE_LIMITS.label);

// ----- Field settings -----

/** The kinds' names, as the web's field settings say them (`dataspace.fields:kinds.*`). */
export const KIND_LABELS: Readonly<Record<string, Words>> = {
    text: dataspaceFields('kinds.text'),
    long_text: dataspaceFields('kinds.long_text'),
    number: dataspaceFields('kinds.number'),
    currency: dataspaceFields('kinds.currency'),
    percent: dataspaceFields('kinds.percent'),
    checkbox: dataspaceFields('kinds.checkbox'),
    date: dataspaceFields('kinds.date'),
    datetime: dataspaceFields('kinds.datetime'),
    select: dataspaceFields('kinds.select'),
    multi_select: dataspaceFields('kinds.multi_select'),
    person: dataspaceFields('kinds.person'),
    people: dataspaceFields('kinds.people'),
    file: dataspaceFields('kinds.file'),
    url: dataspaceFields('kinds.url'),
    email: dataspaceFields('kinds.email'),
    phone: dataspaceFields('kinds.phone'),
    json: dataspaceFields('kinds.json'),
    id: dataspaceFields('kinds.id'),
    blob: dataspaceFields('kinds.blob'),
};

/** A kind's name; a kind this app doesn't know shows as it is sent. */
export const kindLabel = (kind: string): Line => KIND_LABELS[kind] ?? kind;

/** The settings each kind keeps; a save keeps only these. */
export const KIND_SETTING_KEYS: Readonly<Record<string, readonly SettingKey[]>> = {
    select: ['options'],
    multi_select: ['options'],
    currency: ['currency', 'minorUnits', 'decimals'],
    number: ['decimals', 'unit'],
    percent: ['decimals'],
    date: ['dateFormat'],
    datetime: ['dateFormat'],
    person: ['allowSocios'],
    people: ['allowSocios'],
};

export type FieldSettingsInput = FieldSettingsRequest['settings'];
type SettingKey = keyof FieldSettingsInput;

/** The settings a kind keeps, from any settings: what a save of that kind sends. */
export function settingsForKind(kind: string, settings: Readonly<Record<string, unknown>>): FieldSettingsInput {
    const out: Record<string, unknown> = {};
    for (const key of KIND_SETTING_KEYS[kind] ?? []) {
        if (settings[key] !== undefined) {
            out[key] =
                key === 'options'
                    ? (settings.options as FieldDisplayOption[]).map(({ id, label, color }) => ({ id, label, color }))
                    : settings[key];
        }
    }
    return out as FieldSettingsInput;
}

/** The option colors the web's palette names (`paletteTone`), in the picker's order. */
export const OPTION_COLORS = [
    'gray',
    'blue',
    'green',
    'teal',
    'yellow',
    'orange',
    'red',
    'pink',
    'purple',
    'indigo',
] as const;

/** The colors' names, as the option color menu says them. */
export const COLOR_LABELS: Readonly<Record<string, Words>> = {
    gray: datasets('field.colors.gray'),
    blue: datasets('field.colors.blue'),
    green: datasets('field.colors.green'),
    teal: datasets('field.colors.teal'),
    yellow: datasets('field.colors.yellow'),
    orange: datasets('field.colors.orange'),
    red: datasets('field.colors.red'),
    pink: datasets('field.colors.pink'),
    purple: datasets('field.colors.purple'),
    indigo: datasets('field.colors.indigo'),
};

/** A color's name; one this app doesn't know shows as it is sent. */
export const colorLabel = (color: string): Line => COLOR_LABELS[color] ?? color;

/** The field settings form's draft: what the person is changing. */
export interface FieldForm {
    readonly kind: string;
    readonly label: string;
    readonly options: readonly FieldDisplayOption[];
    readonly currency: string;
    readonly minorUnits: boolean;
    /** Typed: '' for none. */
    readonly decimals: string;
    readonly unit: string;
    readonly dateFormat: 'date' | 'datetime';
    readonly allowSocios: boolean;
}

export function fieldForm(entry: Pick<FieldSettingEntry, 'kind' | 'label' | 'settings'>): FieldForm {
    const s = entry.settings;
    return {
        kind: entry.kind,
        label: entry.label,
        options: (s.options ?? []).map(({ id, label, color }) => ({ id, label, color })),
        currency: s.currency ?? 'USD',
        minorUnits: s.minorUnits === true,
        decimals: s.decimals === undefined ? '' : String(s.decimals),
        unit: s.unit ?? '',
        dateFormat:
            s.dateFormat === 'datetime' || (s.dateFormat === undefined && entry.kind === 'datetime')
                ? 'datetime'
                : 'date',
        allowSocios: s.allowSocios === true,
    };
}

/** What the field form says is wrong before anything is sent, by its part; empty when it can save. */
export function fieldFormProblems(
    form: FieldForm,
): Partial<Record<'label' | 'options' | 'currency' | 'decimals' | 'unit', Words>> {
    const problems: Partial<Record<'label' | 'options' | 'currency' | 'decimals' | 'unit', Words>> = {};
    const keys = KIND_SETTING_KEYS[form.kind] ?? [];
    if (form.label.trim() === '') {
        problems.label = datasets('field.problems.name-empty');
    } else if (form.label.trim().length > VIEW_WRITE_LIMITS.label) {
        problems.label = datasets('field.problems.name-long', { max: VIEW_WRITE_LIMITS.label });
    }
    if (keys.includes('options')) {
        if (form.options.some((o) => o.label.trim() === '')) {
            problems.options = datasets('field.problems.option-empty');
        } else if (form.options.length > VIEW_WRITE_LIMITS.options) {
            problems.options = datasets('field.problems.options-many', { max: VIEW_WRITE_LIMITS.options });
        }
    }
    if (keys.includes('currency') && !/^[A-Z]{3}$/.test(form.currency.trim().toUpperCase())) {
        problems.currency = datasets('field.problems.currency');
    }
    if (keys.includes('decimals') && form.decimals.trim() !== '') {
        const n = Number(form.decimals);
        if (!Number.isInteger(n) || n < 0 || n > 20) {
            problems.decimals = datasets('field.problems.decimals', { min: 0, max: 20 });
        }
    }
    if (keys.includes('unit') && form.unit.length > VIEW_WRITE_LIMITS.unit) {
        problems.unit = datasets('field.problems.unit-long', { max: VIEW_WRITE_LIMITS.unit });
    }
    return problems;
}

/** The form as `PUT …/fields/:field` takes it (without `schema`), the kind's settings only. */
export function fieldSave(
    form: FieldForm,
    baseVersion: number,
    confirmRemovedOptions = false,
): Omit<FieldSettingsRequest, 'schema'> {
    const settings: Record<string, unknown> = {
        options: form.options.map((o) => ({ id: o.id, label: o.label.trim(), color: o.color })),
        currency: form.currency.trim().toUpperCase(),
        minorUnits: form.minorUnits,
        unit: form.unit,
        dateFormat: form.dateFormat,
        allowSocios: form.allowSocios,
        ...(form.decimals.trim() === '' ? {} : { decimals: Number(form.decimals) }),
    };
    return {
        kind: form.kind,
        label: form.label.trim(),
        settings: settingsForKind(form.kind, settings),
        baseVersion,
        ...(confirmRemovedOptions ? { confirmRemovedOptions: true as const } : {}),
    };
}

/** A new option: a fresh id (`random` gives its tail), no name yet, the next palette color. */
export function newOption(existing: readonly FieldDisplayOption[], random: string): FieldDisplayOption {
    const ids = new Set(existing.map((o) => o.id));
    let id = `opt_${random.replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || 'new'}`;
    for (let n = 2; ids.has(id); n += 1) {
        id = `${id}_${n}`;
    }
    return { id, label: '', color: OPTION_COLORS[existing.length % OPTION_COLORS.length]! };
}

/** The options a form moves one place up or down. */
export function movedOption(options: readonly FieldDisplayOption[], id: string, by: -1 | 1): FieldDisplayOption[] {
    const at = options.findIndex((o) => o.id === id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= options.length) {
        return [...options];
    }
    const next = [...options];
    const [moved] = next.splice(at, 1);
    next.splice(to, 0, moved!);
    return next;
}

/** Who declared a field's settings, by name: an extension's id without `plugin:`. */
export const declaredByName = (declaredBy: string) => declaredBy.replace(/^plugin:/, '');

/** A field's line on the Fields screen: its kind, and why it can't be changed when it can't. */
export function fieldLine(
    entry: FieldSettingEntry,
    canEdit: boolean,
): { kind: Line; note: Words | null; editable: boolean } {
    const note = entry.missing
        ? datasets('fields.removed')
        : entry.declaredBy !== undefined
          ? datasets('fields.set-by', { by: declaredByName(entry.declaredBy) })
          : entry.kinds.length <= 1 && (KIND_SETTING_KEYS[entry.kind]?.length ?? 0) === 0
            ? entry.isKey
                ? datasets('fields.key')
                : null
            : null;
    return {
        kind: kindLabel(entry.kind),
        note,
        editable: canEdit && entry.missing !== true && !(entry.isKey && entry.kinds.length <= 1),
    };
}

// ----- People -----

/** One row of the person picker. */
export interface PersonRow {
    readonly id: string;
    readonly name: string;
    readonly chosen: boolean;
    /** Deactivated or unknown: kept when chosen, never offered. */
    readonly muted: boolean;
    readonly note?: Words;
}

/**
 * The picker's rows: the cell's people first (a deactivated or unknown one muted, kept until
 * removed), then the directory's active people who match `query`, by name. `say` says an unknown
 * person's name ("Unknown person") so the query matches it as shown.
 */
export function personRows(
    directory: readonly DirectoryPerson[],
    held: readonly (string | number)[],
    known: Readonly<Record<string, ViewUser>>,
    query: string,
    say: Say,
): PersonRow[] {
    const chosen = held.map(String);
    const q = query.trim().toLocaleLowerCase('en-US');
    const matches = (name: string) => q === '' || name.toLocaleLowerCase('en-US').includes(q);
    const listed = new Map(directory.map((p) => [p.id, p]));
    const rows: PersonRow[] = [];
    for (const id of chosen) {
        const person = listed.get(id);
        const user = known[id];
        const name = person?.name ?? user?.name ?? say(dataspaceViews('cell.unknown-person'));
        if (!matches(name)) {
            continue;
        }
        // Not offered by the directory: deactivated (`active: false` from the lookup), or an id
        // the lookup left out ("Unknown person"). Someone the lookup calls active (a socio) is kept
        // as chosen, without a note.
        const note =
            person !== undefined
                ? null
                : user === undefined
                  ? datasets('pickers.not-in-workspace')
                  : user.active
                    ? null
                    : datasets('pickers.deactivated');
        rows.push({
            id,
            name,
            chosen: true,
            muted: person === undefined,
            ...(note === null ? {} : { note }),
        });
    }
    for (const person of directory) {
        if (!chosen.includes(person.id) && matches(person.name)) {
            rows.push({ id: person.id, name: person.name, chosen: false, muted: false });
        }
    }
    return rows;
}

/** A person cell after a pick: one person replaces (or clears), people toggle. */
export function pickedPeople(raw: unknown, id: string, many: boolean): WriteCell {
    const held = cellItems(raw).map(String);
    if (!many) {
        return held.includes(id) ? null : id;
    }
    return held.includes(id) ? held.filter((h) => h !== id) : [...held, id];
}

/** The ids a page's cells name that its `users` map doesn't: what `lookupPeople` resolves. */
export function unresolvedPeople(values: readonly unknown[], users: Readonly<Record<string, ViewUser>>): string[] {
    const out = new Set<string>();
    for (const value of values) {
        for (const id of cellItems(value)) {
            if (users[String(id)] === undefined) {
                out.add(String(id));
            }
        }
    }
    return [...out];
}

// ----- Files -----

/**
 * Whether the phone offers Add file in a dataset's file cells (the record sheet, New row).
 * Off until the server has `POST /api/data/datasets/:id/files` (CB-532): every upload fails
 * without it. Removing a file is a cell write and stays. The upload code
 * (`useDatasetUpload`, `DATASET_FILES_PATH`) stays too, so turning it on is this line.
 */
export const DATASET_FILE_UPLOADS = false;

/** Whether a file cell shows Add file: editable, and uploads on (`DATASET_FILE_UPLOADS`). */
export const offersFileAdd = (editable: boolean, uploads: boolean = DATASET_FILE_UPLOADS) => editable && uploads;

/** Whether a dataset takes a picked file's type, before it is sent (the server checks the content). */
export const datasetTakes = (mime: string) => (DATASET_FILE_TYPES as readonly string[]).includes(mime);

/** A file cell after an upload or a removal. */
export const withFile = (raw: unknown, id: string): WriteCell => [...cellItems(raw).map(String), id];
export const withoutFile = (raw: unknown, id: string): WriteCell =>
    cellItems(raw)
        .map(String)
        .filter((f) => f !== id);

// ----- A new row -----

/** One field of the New row form. */
export interface NewRowField {
    readonly field: FieldDisplay;
    readonly required: boolean;
}

/**
 * The fields New row asks for, in the view's order then the rest: every field a person may
 * write, the key's too unless the server assigns it (a single INTEGER key), never a kind the
 * phone can't write. `types` are the columns' stored types (`GET …/fields`), when read.
 */
export function newRowFields(
    view: Pick<ViewDefinition, 'fields'>,
    fields: readonly FieldDisplay[],
    types: Readonly<Record<string, string>>,
): { fields: NewRowField[]; keyAssigned: boolean } {
    const keys = fields.filter((f) => f.isKey);
    const keyAssigned = keys.length === 1 && (types[keys[0]!.field] ?? '').toUpperCase() === 'INTEGER';
    const order = [...view.fields.map((f) => f.field), ...fields.map((f) => f.field)];
    const seen = new Set<string>();
    const out: NewRowField[] = [];
    for (const name of order) {
        if (seen.has(name)) {
            continue;
        }
        seen.add(name);
        const field = fields.find((f) => f.field === name);
        if (field === undefined || field.missing) {
            continue;
        }
        if (field.isKey) {
            if (!keyAssigned) {
                out.push({
                    field: { ...field, editable: true, kind: field.kind === 'id' ? 'text' : field.kind },
                    required: true,
                });
            }
            continue;
        }
        if (field.editable && WRITABLE_KINDS.has(field.kind)) {
            out.push({ field, required: field.required });
        }
    }
    return { fields: out, keyAssigned };
}

const WRITABLE_KINDS = new Set([
    'text',
    'long_text',
    'url',
    'email',
    'phone',
    'number',
    'currency',
    'percent',
    'checkbox',
    'select',
    'multi_select',
    'person',
    'people',
    'file',
    'date',
    'datetime',
]);

/** The values New row sends: only what the person set (left out, a field takes its default). */
export function newRowValues(values: Readonly<Record<string, WriteCell>>): Record<string, WriteCell> {
    return Object.fromEntries(
        Object.entries(values).filter(([, v]) => v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)),
    );
}

/** The required fields still empty, by name, before anything is sent. */
export function missingRequired(
    fields: readonly NewRowField[],
    values: Readonly<Record<string, WriteCell>>,
): Record<string, Words> {
    const sent = newRowValues(values);
    return Object.fromEntries(
        fields
            .filter((f) => f.required && f.field.kind !== 'checkbox' && sent[f.field.field] === undefined)
            .map((f) => [f.field.field, datasets('new-row.required', { field: f.field.label })]),
    );
}

/** A `createId` (8 to 64 of `A-Z a-z 0-9 - _`) from random bytes as hex, made once per form. */
export function createIdOf(hex: string): string {
    const clean = hex.replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
    return `row-${clean.padEnd(8, '0')}`;
}

// ----- Dates -----

/**
 * The Date a picker opens on for a cell: a calendar date at noon UTC (the picker shows it in UTC,
 * so it is that day wherever the phone is), an instant as it is, today when the cell is empty.
 */
export function pickerDate(value: unknown, time: boolean, now: number = Date.now()): Date {
    if (!time) {
        const day = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
        if (day !== null) {
            return new Date(`${day}T12:00:00Z`);
        }
        const today = new Date(now);
        return new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate(), 12));
    }
    const at = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : Number.NaN;
    return new Date(Number.isFinite(at) ? at : now);
}

/** What a picked Date writes: `YYYY-MM-DD` (its UTC day: the picker shows UTC) or an ISO instant. */
export function pickedValue(date: Date, time: boolean): string {
    return time ? date.toISOString() : date.toISOString().slice(0, 10);
}

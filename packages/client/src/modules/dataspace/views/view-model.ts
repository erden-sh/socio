import { GROUPABLE_KINDS, SORTABLE_KINDS, type FieldKind } from '@socio/shared/dataset-query/kinds';
import { OP_VALUE_SHAPE, operatorsFor, type FilterOp } from '@socio/shared/dataset-query/operators';
/**
 * The table view's pure parts (CB-451): turning a view definition into
 * what its editors show, and their edits back into a whole definition.
 * Drafts are saved whole, so every edit starts from the definition as it
 * came and changes only its own part: parts this client can't read
 * (`readViewDefinition`) are never touched.
 */
import type { FilterCondition, FilterNode, FilterValue, QueryGroup, QuerySort } from '@socio/shared/dataset-query/spec';
import type { FieldDisplay, NewViewDefinition } from '@socio/shared/dataset-views/contract';
import type { ViewDefinition, ViewField } from '@socio/shared/dataset-views/definition';
import { isFieldKind } from '@socio/shared/dataset-views/fallback';
import { dateTimeFormat, numberFormat } from '@socio/shared/locale';

/** The implicit view's id in every route. */
export const DEFAULT_VIEW = 'default';

/** How the conditions of a flat filter combine. */
export type Match = 'all' | 'any';

/** A condition as the filter editor holds it: possibly unfinished (no value yet). */
export interface ConditionRow {
    field: string;
    op: FilterOp;
    value?: FilterValue;
    /** Stable while the editor is open, whatever is added or removed around it. */
    id?: string;
    /**
     * As saved, untouched in this editor: kept as it is even when it reads as unfinished
     * (an `is_not ''` the server takes), never dropped by an edit elsewhere.
     */
    saved?: boolean;
}

let conditionIds = 0;
const conditionId = () => `c${++conditionIds}`;

/**
 * A filter as the editor reads it: a flat list of conditions joined by
 * all or any. A filter with groups inside it (made by another client or
 * an agent) is `nested`: shown as set, kept as it is, not edited here.
 */
export type FilterReading =
    | { nested: false; match: Match; rows: ConditionRow[] }
    /** Kept as it is: groups inside it, or a value this editor has no control for. */
    | { nested: true; why: 'groups' | 'values' };

/**
 * Whether the editor has a control for a condition's value: a literal, a list of them,
 * "Me", or a relative range. Anything else (a calendar period, a dashboard parameter, a
 * token from a newer version) would be lost on the next edit, so the filter is kept as set.
 * On a date or datetime field, a text value must be one its input shows: a day on a date
 * field, a date and time on a datetime field (not `today`, nor a whole day on a datetime).
 */
function editableValue(value: unknown, kind?: string): boolean {
    const text = (v: string) => (kind === 'date' ? DAY.test(v) : kind === 'datetime' ? WALL_TIME.test(v) : true);
    const one = (v: unknown) =>
        v === null ||
        (typeof v === 'string' && text(v)) ||
        ['number', 'boolean'].includes(typeof v) ||
        (typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).join() === '$me');
    if (value === undefined || one(value)) {
        return true;
    }
    if (Array.isArray(value)) {
        return value.every(one);
    }
    return typeof value === 'object' && value !== null && 'relative' in value && Object.keys(value).length === 3;
}

const isCondition = (node: FilterNode): node is FilterCondition =>
    typeof node === 'object' && node !== null && 'field' in node;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A date and time, as the server's queries read it: no offset is the viewer's wall clock. */
const WALL_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

/** A filter as the editor reads it; with `fields`, values are checked against their field's kind. */
export function readFilter(filter: FilterNode | undefined, fields?: readonly FieldDisplay[]): FilterReading {
    const kindFor = (field: string) => fields?.find((f) => f.field === field)?.kind;
    if (!filter) {
        return { nested: false, match: 'all', rows: [] };
    }
    if (isCondition(filter)) {
        return editableValue(filter.value, kindFor(filter.field))
            ? { nested: false, match: 'all', rows: [{ ...filter, id: conditionId(), saved: true }] }
            : { nested: true, why: 'values' };
    }
    // A shape from a newer version (`not`, say) is kept as set, like groups.
    const nodes: unknown =
        typeof filter !== 'object'
            ? undefined
            : 'all' in filter
              ? filter.all
              : 'any' in filter
                ? filter.any
                : undefined;
    if (!Array.isArray(nodes)) {
        return { nested: true, why: 'groups' };
    }
    const match: Match = 'all' in filter ? 'all' : 'any';
    if (!(nodes as FilterNode[]).every(isCondition)) {
        return { nested: true, why: 'groups' };
    }
    if (!(nodes as FilterCondition[]).every((node) => editableValue(node.value, kindFor(node.field)))) {
        return { nested: true, why: 'values' };
    }
    return {
        nested: false,
        match,
        rows: (nodes as FilterCondition[]).map((node) => ({ ...node, id: conditionId(), saved: true })),
    };
}

/** Whether a condition has every value its operator takes. */
export function isComplete(row: ConditionRow): boolean {
    if (row.saved) {
        return true;
    }
    const shape = OP_VALUE_SHAPE[row.op];
    const v = row.value;
    switch (shape) {
        case 'none':
            return true;
        case 'one':
            return v !== undefined && v !== '' && !Array.isArray(v);
        case 'pair':
            return Array.isArray(v) && v.length === 2 && v.every((x) => x !== '' && x !== undefined);
        case 'list':
            return Array.isArray(v) && v.length > 0;
        case 'range':
            return typeof v === 'object' && v !== null && !Array.isArray(v) && 'relative' in v;
    }
}

/** The filter a list of conditions makes: the finished ones only; none is no filter. */
export function filterFrom(match: Match, rows: readonly ConditionRow[]): FilterNode | undefined {
    const done = rows
        .filter(isComplete)
        .map(({ field, op, value }): FilterCondition => (value === undefined ? { field, op } : { field, op, value }));
    if (!done.length) {
        return undefined;
    }
    return match === 'all' ? { all: done } : { any: done };
}

/** A field's kind as the editors use it: unknown kinds can't be filtered, sorted or grouped. */
const kindOf = (field: FieldDisplay): FieldKind | undefined =>
    isFieldKind(field.kind) && !field.missing ? field.kind : undefined;

/** The operators a field takes in a filter (an `id` by its fallback's type). */
export function operatorsOf(field: FieldDisplay): readonly FilterOp[] {
    const kind = kindOf(field);
    if (!kind) {
        return [];
    }
    return operatorsFor(kind, field.fallback === 'number' ? 'number' : 'text');
}

export const filterableFields = (fields: readonly FieldDisplay[]) => fields.filter((f) => operatorsOf(f).length > 0);
export const sortableFields = (fields: readonly FieldDisplay[]) =>
    fields.filter((f) => {
        const kind = kindOf(f);
        return !!kind && SORTABLE_KINDS.includes(kind);
    });
export const groupableFields = (fields: readonly FieldDisplay[]) =>
    fields.filter((f) => {
        const kind = kindOf(f);
        return !!kind && GROUPABLE_KINDS.includes(kind);
    });

/** A new condition on a field: its first operator, no value yet. */
export function newCondition(field: FieldDisplay): ConditionRow {
    return { field: field.field, op: operatorsOf(field)[0] ?? 'is_not_empty', id: conditionId() };
}

/** A condition moved to another operator: the value stays when it still fits the operator's shape. */
export function withOperator(row: ConditionRow, op: FilterOp): ConditionRow {
    const same = OP_VALUE_SHAPE[row.op] === OP_VALUE_SHAPE[op];
    return same && row.value !== undefined ? { field: row.field, op, value: row.value } : { field: row.field, op };
}

/**
 * The fields in view order, every field of the table once: the view's
 * entries as they are, then the fields it doesn't list, hidden (a field
 * a view doesn't list is hidden).
 */
export function fieldEntries(view: Pick<ViewDefinition, 'fields'>, fields: readonly FieldDisplay[]): ViewField[] {
    const present = new Set(fields.filter((f) => !f.missing && f.kind !== 'blob').map((f) => f.field));
    const listed = view.fields.filter((f) => present.has(f.field));
    const seen = new Set(listed.map((f) => f.field));
    return [
        ...listed,
        ...fields
            .filter((f) => present.has(f.field) && !seen.has(f.field))
            .map((f): ViewField => ({ field: f.field, hidden: true })),
    ];
}

/** A field shown or hidden; a hidden field gives up its priority, which only visible fields take. */
export function withShown(entries: readonly ViewField[], field: string, shown: boolean): ViewField[] {
    return entries.map((entry) => {
        if (entry.field !== field) {
            return entry;
        }
        const { hidden: _hidden, priority, ...rest } = entry;
        return shown ? { ...rest, ...(priority !== undefined ? { priority } : {}) } : { ...rest, hidden: true };
    });
}

/**
 * A field shown first on small screens, or no longer: one turned on comes after
 * those already on; turned off, the rest close up in their order, so the
 * priorities stay 1, 2, 3… and each is used once.
 */
export function withPriority(entries: readonly ViewField[], field: string, on: boolean): ViewField[] {
    const ranked = entries
        .filter((e) => typeof e.priority === 'number' && e.field !== field)
        .sort((a, b) => (a.priority as number) - (b.priority as number))
        .map((e) => e.field);
    if (on) {
        ranked.push(field);
    }
    return entries.map((entry) => {
        const { priority: _priority, ...rest } = entry;
        const at = ranked.indexOf(entry.field);
        return at < 0 ? rest : { ...rest, priority: at + 1 };
    });
}

/** A field moved one place up (-1) or down (1). */
export function withMoved(entries: readonly ViewField[], field: string, by: -1 | 1): ViewField[] {
    const from = entries.findIndex((entry) => entry.field === field);
    const to = from + by;
    if (from < 0 || to < 0 || to >= entries.length) {
        return [...entries];
    }
    const next = [...entries];
    [next[from], next[to]] = [next[to]!, next[from]!];
    return next;
}

/** The definition with one query part replaced (removed when undefined), every other part as it came. */
export function withQuery<K extends 'filter' | 'sort' | 'groupBy'>(
    view: ViewDefinition,
    part: K,
    value: ViewDefinition['query'][K] | undefined,
): ViewDefinition {
    const { [part]: _old, ...query } = view.query;
    const empty = value === undefined || (Array.isArray(value) && value.length === 0);
    return { ...view, query: empty ? query : { ...query, [part]: value } };
}

/** The first grouping's field, when it is a field (a segment grouping is kept, not edited here). */
export function groupField(groupBy: readonly QueryGroup[] | undefined): QueryGroup | undefined {
    return groupBy?.[0];
}

/** The groupings with the first one set (or removed), later ones kept. */
export function withGroup(groupBy: readonly QueryGroup[] | undefined, first: QueryGroup | undefined): QueryGroup[] {
    const rest = (groupBy ?? []).slice(1);
    return first ? [first, ...rest] : rest;
}

/** Sorts with one changed, removed or added. */
export const withSort = (sorts: readonly QuerySort[], index: number, sort: QuerySort | undefined): QuerySort[] =>
    sort === undefined
        ? sorts.filter((_, i) => i !== index)
        : index >= sorts.length
          ? [...sorts, sort]
          : sorts.map((s, i) => (i === index ? sort : s));

/** A definition as "Save as new view" sends it: no id or version, which the server gives. */
export function asNewView(view: ViewDefinition, name: string, visibility: 'personal' | 'dataset'): NewViewDefinition {
    const { id: _id, version: _version, ...rest } = view;
    return { ...rest, name, visibility };
}

/**
 * How a number field's stored value relates to what people read and type,
 * the same scale `formatCell` uses: a currency in minor units is stored in
 * cents (or the currency's smallest unit), a percent as a fraction. People
 * filter in what they read; the filter holds the stored value.
 */
export function numberScale(field: Pick<FieldDisplay, 'kind' | 'settings'>): number {
    return 10 ** scaleDigits(field);
}

/** The scale as a power of ten: stored = typed × 10^digits (-2 for a percent). */
function scaleDigits(field: Pick<FieldDisplay, 'kind' | 'settings'>): number {
    if (field.kind === 'percent') {
        return -2;
    }
    if (field.kind === 'currency' && field.settings.minorUnits && field.settings.currency) {
        try {
            return (
                numberFormat({ style: 'currency', currency: field.settings.currency }).resolvedOptions()
                    .maximumFractionDigits ?? 2
            );
        } catch {
            return 2;
        }
    }
    return 0;
}

/**
 * A number with its decimal point moved `digits` places, exactly as written: the
 * nearest number to the shifted decimal, not a product that picks up float error.
 */
function shifted(value: number, digits: number): number {
    if (digits === 0 || !Number.isFinite(value)) {
        return value;
    }
    const [mantissa, exponent = '0'] = String(value).split('e');
    return Number(`${mantissa}e${Number(exponent) + digits}`);
}

/** A value as typed (display units) to the value stored; minor units are whole. No unit, no change. */
export function toStored(field: Pick<FieldDisplay, 'kind' | 'settings'>, typed: number): number {
    const digits = scaleDigits(field);
    const stored = shifted(typed, digits);
    return field.kind === 'currency' && digits > 0 ? Math.round(stored) : stored;
}

/** A stored value as people read and type it, unrounded. No unit, no change. */
export function toDisplay(field: Pick<FieldDisplay, 'kind' | 'settings'>, stored: number): number {
    return shifted(stored, -scaleDigits(field));
}

/** What sits beside a number input: the currency's symbol, `%`, or the field's unit. */
export function numberAdornment(field: Pick<FieldDisplay, 'kind' | 'settings'>): string | undefined {
    if (field.kind === 'percent') {
        return '%';
    }
    if (field.kind === 'currency' && field.settings.currency) {
        try {
            return numberFormat({ style: 'currency', currency: field.settings.currency })
                .formatToParts(0)
                .find((part) => part.type === 'currency')?.value;
        } catch {
            return field.settings.currency;
        }
    }
    return field.settings.unit || undefined;
}

// Date and time filter values -------------------------------------------------

/** An instant's wall clock in `timeZone`. */
function wallClock(ms: number, timeZone: string) {
    const parts = dateTimeFormat(
        {
            timeZone,
            hourCycle: 'h23',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
        },
        'en-US',
    ).formatToParts(new Date(ms));
    const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
    return {
        year: part('year'),
        month: part('month'),
        day: part('day'),
        hour: part('hour'),
        minute: part('minute'),
        second: part('second'),
    };
}

/**
 * A datetime filter value as a `datetime-local` value in the viewer's zone (`''` for a value that
 * isn't one). As the server's queries read it, text without an offset is already the viewer's wall
 * clock (unlike a cell, where it is UTC); text with one, or a number (ms), is an instant.
 */
export function toZonedInput(value: unknown, timeZone: string): string {
    let ms: number;
    if (typeof value === 'number') {
        ms = value;
    } else if (typeof value === 'string' && WALL_TIME.test(value.trim())) {
        const text = value.trim().replace(' ', 'T');
        if (!/(Z|[+-]\d{2}:\d{2})$/.test(text)) {
            return text.slice(0, 16);
        }
        ms = Date.parse(text);
    } else {
        return '';
    }
    if (!Number.isFinite(ms)) {
        return '';
    }
    const w = wallClock(ms, timeZone);
    const pad = (n: number, width = 2) => String(n).padStart(width, '0');
    return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}`;
}

/** A `datetime-local` value, read in the viewer's zone, as a UTC ISO string. */
export function fromZonedInput(text: string, timeZone: string): string | undefined {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
    if (!m) {
        return undefined;
    }
    const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
    // The zone's offset at that moment; twice, for a time near a daylight-saving change.
    const offset = (ms: number) => {
        const w = wallClock(ms, timeZone);
        return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - ms;
    };
    let utc = wall - offset(wall);
    utc = wall - offset(utc);
    return new Date(utc).toISOString();
}

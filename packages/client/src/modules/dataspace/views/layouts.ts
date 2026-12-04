/**
 * The list, board, calendar and gallery layouts' pure parts (CB-451, step 10):
 * switching a view's layout into a definition the server takes, which fields
 * each layout option may name, a board card's column and the value a move
 * writes, and a calendar's days in the viewer's zone.
 *
 * A calendar's days are calendar dates (`YYYY-MM-DD`) counted in UTC, so a
 * daylight-saving change never makes a day 23 or 25 hours long here; only an
 * instant is read in the viewer's zone, as the server reads it.
 */
import type { Cell, FieldDisplay, WriteCell } from '@socio/shared/dataset-views/contract';
import type { BoardColumn, ViewDefinition, ViewLayout } from '@socio/shared/dataset-views/definition';
import { VIEW_TOTAL_OPS } from '@socio/shared/dataset-views/definition';
import { isFieldKind } from '@socio/shared/dataset-views/fallback';
import { cellDay, cellInstant, isChecked } from '@socio/shared/dataset-views/format';
import { activeLocale, dateTimeFormat } from '@socio/shared/locale';

/** The layout options that name a field, and the kinds each takes (as the server checks them). */
export const LAYOUT_FIELD_KINDS = {
    groupField: ['select', 'person', 'checkbox'],
    dateField: ['date', 'datetime'],
    endField: ['date', 'datetime'],
    cardCover: ['file'],
} as const;
export type LayoutFieldOption = keyof typeof LAYOUT_FIELD_KINDS;

/** The fields a layout option may name: present, of a known kind it takes. */
export function layoutFieldChoices(fields: readonly FieldDisplay[], option: LayoutFieldOption): FieldDisplay[] {
    const kinds: readonly string[] = LAYOUT_FIELD_KINDS[option];
    return fields.filter((f) => !f.missing && isFieldKind(f.kind) && kinds.includes(f.kind));
}

const NUMBER_KINDS = ['number', 'currency', 'percent'];
/** The fields a board may sum per column. */
export const summableFields = (fields: readonly FieldDisplay[]) =>
    fields.filter((f) => !f.missing && NUMBER_KINDS.includes(f.kind));

/** Whether a layout can be chosen for this table: a board needs a group field, a calendar a date field. */
export function layoutAvailable(layout: ViewLayout, fields: readonly FieldDisplay[]): boolean {
    if (layout === 'board') {
        return layoutFieldChoices(fields, 'groupField').length > 0;
    }
    if (layout === 'calendar') {
        return layoutFieldChoices(fields, 'dateField').length > 0;
    }
    return true;
}

/** The definition with one option set, or removed when `value` is undefined; every other part as it came. */
export function withOption<K extends keyof ViewDefinition['options']>(
    view: ViewDefinition,
    key: K,
    value: ViewDefinition['options'][K] | undefined,
): ViewDefinition {
    const { [key]: _old, ...options } = view.options;
    return { ...view, options: value === undefined ? options : { ...options, [key]: value } };
}

/**
 * The definition in another layout, as a draft the server takes: a board and a
 * calendar are never grouped (their `groupBy` goes), a board takes one total, a
 * sum, and each gets its field when it has none that fits (the first that does).
 * Options other layouts read are kept, so switching back finds them.
 */
export function withLayout(view: ViewDefinition, layout: ViewLayout, fields: readonly FieldDisplay[]): ViewDefinition {
    let next: ViewDefinition = { ...view, layout };
    const fits = (option: LayoutFieldOption, name: string | undefined) =>
        !!name && layoutFieldChoices(fields, option).some((f) => f.field === name);
    if (layout === 'board' || layout === 'calendar') {
        const { groupBy: _groupBy, ...query } = next.query;
        next = { ...next, query };
    }
    if (layout === 'board') {
        if (!fits('groupField', next.options.groupField)) {
            next = withOption(next, 'groupField', layoutFieldChoices(fields, 'groupField')[0]?.field);
            next = withOption(next, 'columns', undefined);
        }
        const sum = Object.entries(next.totals ?? {}).find(([, op]) => op === 'sum');
        const { totals: _totals, ...rest } = next;
        next = sum ? { ...rest, totals: { [sum[0]]: 'sum' } } : rest;
    }
    if (layout === 'calendar') {
        if (!fits('dateField', next.options.dateField)) {
            next = withOption(next, 'dateField', layoutFieldChoices(fields, 'dateField')[0]?.field);
        }
        const end = next.options.endField;
        if (end !== undefined && (!fits('endField', end) || end === next.options.dateField)) {
            next = withOption(next, 'endField', undefined);
        }
    }
    return next;
}

/** A board's per-column sum: the field summed, or none. Other totals are a table's. */
export function boardSum(view: ViewDefinition): string | undefined {
    return Object.entries(view.totals ?? {}).find(([, op]) => op === 'sum')?.[0];
}

/** The definition with its board sum set or removed. */
export function withBoardSum(view: ViewDefinition, field: string | undefined): ViewDefinition {
    const { totals: _totals, ...rest } = view;
    return field ? { ...rest, totals: { [field]: 'sum' } } : rest;
}

export const isTotalOp = (op: string) => (VIEW_TOTAL_OPS as readonly string[]).includes(op);

// Boards ------------------------------------------------------------------------

/** A column's key as the server names it: an option or person id, `"true"`/`"false"`, `null` for "No <field>". */
export function boardColumnKey(field: Pick<FieldDisplay, 'kind'>, value: Cell | undefined): string | null {
    if (field.kind === 'checkbox') {
        return isChecked(value) ? 'true' : 'false';
    }
    if (value === null || value === undefined || value === '') {
        return null;
    }
    return typeof value === 'string' || typeof value === 'number' ? String(value) : JSON.stringify(value);
}

/** The value a card moved into a column writes to its group field. */
export function boardColumnValue(field: Pick<FieldDisplay, 'kind'>, key: string | null): WriteCell {
    if (field.kind === 'checkbox') {
        return key === 'true';
    }
    return key;
}

/** A column key as `options.columns` lists it. */
export function columnOptionValue(field: Pick<FieldDisplay, 'kind'>, key: string | null): BoardColumn['value'] {
    return field.kind === 'checkbox' && key !== null ? key === 'true' : key;
}

/** A column's id among a board's state: its key as JSON, so `null` and `"null"` differ. */
export const columnId = (key: string | null) => JSON.stringify(key);

// Calendars ---------------------------------------------------------------------

/** A calendar's range on the web: a month grid of six weeks, or one week. */
export type CalendarSpan = 'month' | 'week';

const DAY_MS = 86_400_000;
const utcOf = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const dayOfUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The calendar date `days` after `day` (before, when negative). */
export const addDays = (day: string, days: number) => dayOfUtc(utcOf(day) + days * DAY_MS);
/** Days from `a` to `b`. */
export const daysBetween = (a: string, b: string) => Math.round((utcOf(b) - utcOf(a)) / DAY_MS);
/** The weekday of a date: 1 Monday … 7 Sunday, as `Intl.Locale` week info counts. */
export const weekdayOf = (day: string) => ((new Date(utcOf(day)).getUTCDay() + 6) % 7) + 1;

/** The day a week starts on in the viewer's locale (1 Monday … 7 Sunday); Sunday when the browser can't say. */
export function weekStart(locale: string = activeLocale()): number {
    try {
        const info = new Intl.Locale(locale) as Intl.Locale & {
            getWeekInfo?: () => { firstDay: number };
            weekInfo?: { firstDay: number };
        };
        return info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay ?? 7;
    } catch {
        return 7;
    }
}

/** The first day of the week holding `day`. */
export const startOfWeek = (day: string, firstDay: number) => addDays(day, -((weekdayOf(day) - firstDay + 7) % 7));

/** The days a calendar shows for `anchor`: six weeks around its month, or its week. */
export function calendarDays(anchor: string, span: CalendarSpan, firstDay: number): string[] {
    const start = span === 'week' ? startOfWeek(anchor, firstDay) : startOfWeek(`${anchor.slice(0, 7)}-01`, firstDay);
    return Array.from({ length: span === 'week' ? 7 : 42 }, (_, i) => addDays(start, i));
}

/** The anchor a step back (-1) or on (1) shows: the same day a month or a week away. */
export function shiftAnchor(anchor: string, span: CalendarSpan, by: -1 | 1): string {
    if (span === 'week') {
        return addDays(anchor, 7 * by);
    }
    const month = new Date(utcOf(`${anchor.slice(0, 7)}-01`));
    month.setUTCMonth(month.getUTCMonth() + by);
    return dayOfUtc(month.getTime());
}

/** An instant's calendar date in `timeZone`. */
export function dayIn(ms: number, timeZone: string): string {
    const parts = dateTimeFormat(
        { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' },
        'en-US',
    ).formatToParts(new Date(ms));
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Today in the viewer's zone. */
export const todayIn = (timeZone: string, now = Date.now()) => dayIn(now, timeZone);

/**
 * The day a calendar value falls on for the viewer: a `date` is its own day,
 * a `datetime` (ms, or text whose missing offset is UTC) the day of its instant
 * in the viewer's zone. Undefined for a value that names no day.
 */
export function valueDay(value: Cell | undefined, field: Pick<FieldDisplay, 'kind'>, timeZone: string) {
    if (field.kind === 'date') {
        return cellDay(value);
    }
    const at = cellInstant(value);
    return at === undefined ? undefined : dayIn(at, timeZone);
}

/** An entry's days: from its date to its end (when it has one on or after its start), both included. */
export interface EntryDays {
    start: string;
    end: string;
    /** When a `datetime` starts, in ms; undefined for a date. */
    at?: number;
}

export function entryDays(
    values: Record<string, Cell>,
    date: FieldDisplay,
    end: FieldDisplay | undefined,
    timeZone: string,
): EntryDays | undefined {
    const start = valueDay(values[date.field], date, timeZone);
    if (!start) {
        return undefined;
    }
    const last = end ? valueDay(values[end.field], end, timeZone) : undefined;
    const at = date.kind === 'datetime' ? cellInstant(values[date.field]) : undefined;
    return { start, end: last && last > start ? last : start, ...(at !== undefined ? { at } : {}) };
}

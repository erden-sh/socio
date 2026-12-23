import type { FieldKind } from '@socio/shared/dataset-query/kinds';
import { OP_VALUE_SHAPE, operatorsFor, type FilterOp, type OpValueShape } from '@socio/shared/dataset-query/operators';
import {
    DATE_PERIODS,
    RELATIVE_UNITS,
    type FilterCondition,
    type FilterNode,
    type QueryGroup,
    type QuerySort,
} from '@socio/shared/dataset-query/spec';
import type {
    Cell,
    FieldDisplay,
    ViewListResponse,
    ViewRow,
    ViewRowsPage,
    ViewRowsRequest,
} from '@socio/shared/dataset-views/contract';
import { rowsLimit, VIEW_READ_LIMITS, type ViewFile } from '@socio/shared/dataset-views/contract';
import {
    CALENDAR_MODES,
    type CalendarMode,
    type ViewDefinition,
    type ViewLayout,
} from '@socio/shared/dataset-views/definition';
import { canEditField, fieldShowsAs, readViewDefinition, type ViewReading } from '@socio/shared/dataset-views/fallback';
import { cellDay, cellInstant, cellItems, formatCell, isChecked } from '@socio/shared/dataset-views/format';
import {
    boardColumns,
    calendarOpening,
    resolveCompact,
    resolveTitleField,
    visibleFields,
} from '@socio/shared/dataset-views/presentation';
import { dateTimeFormat } from '@socio/shared/locale';

import { datasets, dataspaceViews, type Line, type Words } from '../i18n/words';
import type { ToneName } from '../theme/theme';

import { problemWords } from './dataset-problems';

// A dataset view on the phone (CB-469, CB-451), the view models every
// layout draws from, driven by @socio/shared/dataset-views: `readViewDefinition`
// (the fallbacks: an unknown layout opens as a list with its note, an unknown
// kind by its `fallback`, read-only), `formatCell`, `resolveCompact`,
// `boardColumns` and `calendarOpening`. Full parity: every visible field, every
// board column (hidden ones under "Hidden columns"), every calendar range is
// reachable; `priority` and `compact` only choose what shows first and in what
// order. What the person changes in a sheet (filters, sorts, grouping, fields,
// board columns, the calendar's fields) is a personal draft of the whole
// definition, parts this client can't read kept as they came; what they change
// in the layout (the column in focus, the calendar's range and day, a card
// expanded, a table read as a list) is view state on the device, never a draft.
// No React Native, so tests/shell runs it under Node with the shared fixtures.

export const UNTITLED_ROW = 'Untitled';

/** How the phone formats a page's cells: the viewer's zone, the page's people and files. */
export interface CellFormat {
    readonly timeZone: string;
    readonly locale?: string;
}

/** A view as the phone opens it: its reading, the layout, notes, and the fields by name. */
export interface OpenedView {
    readonly reading: ViewReading;
    readonly layout: ViewLayout;
    /** The notes over the view: a newer layout, a filter from a newer version, parts skipped (editors only). */
    /** The view's notes: shared's lines as they are, the skipped parts in words (`useSay`). */
    readonly notes: readonly Line[];
    readonly fields: ReadonlyMap<string, FieldDisplay>;
    readonly titleField: string | null;
    /** What a small screen shows first, in order (the page's `compact`, else resolved here). */
    readonly compact: readonly string[];
    /** Every visible field, in view order. */
    readonly visible: readonly string[];
}

/** The web's line over a stored view's skipped parts. */
export const SKIPPED_PARTS: Words = { key: 'dataspace.views:skipped' };

export function openView(
    list: Pick<ViewListResponse, 'fields' | 'rights'>,
    view: ViewDefinition,
    page: Pick<ViewRowsPage, 'compact'> | null,
    skipped: readonly { path: string; message: string; code?: unknown; params?: unknown }[] = [],
): OpenedView {
    const reading = readViewDefinition(view, 'phone');
    const fields = new Map(list.fields.map((f) => [f.field, f]));
    const notes = [
        reading.layoutNote,
        reading.queryNote,
        // The parts of the stored view the server skipped, worded by their code, under the web's line
        // that says so; never the server's English.
        ...(list.rights.saveShared && skipped.length > 0
            ? [SKIPPED_PARTS, ...skipped.map((part) => problemWords(part))]
            : []),
    ].filter((note): note is Line => note !== undefined && note !== null);
    return {
        reading,
        layout: reading.layout,
        notes,
        fields,
        titleField: resolveTitleField(reading.view, list.fields),
        compact: page?.compact ?? resolveCompact(reading.view, list.fields),
        visible: visibleFields(reading.view, list.fields),
    };
}

/** One cell as text, by its field's kind (or fallback), in the viewer's locale and zone. */
export function cellText(
    value: unknown,
    field: FieldDisplay,
    page: Pick<ViewRowsPage, 'users' | 'files'>,
    format: CellFormat,
) {
    return formatCell(value, field, { ...format, users: page.users, files: page.files });
}

/** A field and its value on a card, a line or the record sheet. */
export interface FieldValue {
    readonly field: string;
    readonly label: string;
    readonly text: string;
    /** An option's palette color (select and multi-select), for its chip. */
    readonly colors?: readonly string[];
}

const optionColors = (value: unknown, field: FieldDisplay): string[] | undefined => {
    const options = field.settings.options;
    if (options === undefined || !fieldShowsAs(field).known) {
        return undefined;
    }
    return cellItems(value)
        .map((id) => options.find((o) => o.id === id)?.color)
        .filter((c): c is string => typeof c === 'string');
};

function fieldValues(
    row: ViewRow,
    names: readonly string[],
    opened: OpenedView,
    page: Pick<ViewRowsPage, 'users' | 'files'>,
    format: CellFormat,
): FieldValue[] {
    return names.flatMap((name) => {
        const field = opened.fields.get(name);
        if (field === undefined) {
            return [];
        }
        const shows = fieldShowsAs(field);
        if (!shows.known && shows.fallback === 'hidden') {
            return [];
        }
        const colors = optionColors(row.values[name], field);
        return [
            {
                field: name,
                label: field.label,
                text: cellText(row.values[name], field, page, format),
                ...(colors === undefined || colors.length === 0 ? {} : { colors }),
            },
        ];
    });
}

/** A row as a list line, a card or a calendar entry: its title, the priority fields, and the rest. */
export interface RowCard {
    readonly key: string;
    readonly title: string;
    /** The priority fields after the title: the collapsed line or card. */
    readonly lead: readonly FieldValue[];
    /** Every other visible field, in view order: what expanding shows. */
    readonly more: readonly FieldValue[];
    readonly accessibilityLabel: string;
}

export function rowCard(
    row: ViewRow,
    opened: OpenedView,
    page: Pick<ViewRowsPage, 'users' | 'files'>,
    format: CellFormat,
): RowCard {
    const titleField = opened.titleField === null ? undefined : opened.fields.get(opened.titleField);
    const title =
        (titleField === undefined ? '' : cellText(row.values[titleField.field], titleField, page, format)).trim() ||
        UNTITLED_ROW;
    const leadNames = opened.compact.filter((name) => name !== opened.titleField);
    const lead = fieldValues(row, leadNames, opened, page, format);
    const moreNames = opened.visible.filter((name) => name !== opened.titleField && !leadNames.includes(name));
    const more = fieldValues(row, moreNames, opened, page, format);
    const said = lead.filter((f) => f.text !== '').map((f) => `${f.label} ${f.text}`);
    return { key: row.key, title, lead, more, accessibilityLabel: [title, ...said].join(', ') };
}

// ----- The first read -----

/**
 * The first page's read for a layout: a calendar's range, as many entries a page as a read takes
 * (the web's: a calendar shows every entry of its days); a table's and gallery's page size.
 */
export function firstRequest(
    view: ViewDefinition,
    layout: ViewLayout,
    range: { from: string; to: string } | null,
): ViewRowsRequest {
    if (layout === 'calendar') {
        return range === null ? { schema: 1 } : { schema: 1, range, limit: VIEW_READ_LIMITS.maxRows };
    }
    if (layout === 'table' || layout === 'gallery') {
        return { schema: 1, limit: rowsLimit(layout) };
    }
    // A list (and a gallery) reads from its top, never `around: 'today'` (the web's opening of a dated
    // list or gallery): that page leaves out the rows before today, and the phone has no "earlier" read
    // (`opensAt`) to reach them.
    return { schema: 1 };
}

// ----- Table (priority fields lead, a sticky first column, every other column sideways) -----

export interface TableColumn {
    readonly field: string;
    readonly label: string;
    /** Points: the view's width, which a phone may ignore, clamped to what a phone shows. */
    readonly width: number;
    readonly numeric: boolean;
}

export interface TableView {
    /** The sticky first column (the title, else the first visible field). */
    readonly sticky: TableColumn | null;
    readonly columns: readonly TableColumn[];
    readonly rows: readonly { readonly key: string; readonly first: string; readonly cells: readonly string[] }[];
    /** The totals row, formatted, by the sticky column then each column; null without totals. */
    readonly totals: { readonly first: string; readonly cells: readonly string[] } | null;
}

const NUMERIC: readonly string[] = ['number', 'currency', 'percent'];
const TOTAL_LABELS: Readonly<Record<string, string>> = {
    count: 'Count',
    filled: 'Filled',
    empty: 'Empty',
    sum: 'Sum',
    avg: 'Average',
    min: 'Min',
    max: 'Max',
};

/** A column total as the table's last row says it: "Sum $1,149.50", "Filled 3". */
export function totalText(op: string, value: Cell | undefined, field: FieldDisplay, format: CellFormat): string {
    if (value === undefined || value === null) {
        return '';
    }
    const label = TOTAL_LABELS[op] ?? op;
    const counted = op === 'count' || op === 'filled' || op === 'empty';
    const text = counted ? String(value) : formatCell(value, field, { ...format });
    return `${label} ${text}`;
}

/** Order on a phone: the priority fields first, then every other visible field, in view order. */
export const phoneOrder = (opened: OpenedView): string[] => [
    ...opened.compact.filter((name) => opened.visible.includes(name)),
    ...opened.visible.filter((name) => !opened.compact.includes(name)),
];

export function tableView(page: ViewRowsPage, opened: OpenedView, format: CellFormat): TableView {
    const order = phoneOrder(opened);
    const stickyName =
        opened.titleField !== null && order.includes(opened.titleField) ? opened.titleField : (order[0] ?? null);
    const column = (name: string): TableColumn => {
        const field = opened.fields.get(name)!;
        const width = opened.reading.view.fields.find((f) => f.field === name)?.width;
        return {
            field: name,
            label: field.label,
            width: Math.min(220, Math.max(96, width ?? 140)),
            numeric: NUMERIC.includes(field.kind),
        };
    };
    const names = order.filter((name) => name !== stickyName && opened.fields.has(name));
    const sticky = stickyName === null || !opened.fields.has(stickyName) ? null : column(stickyName);
    const text = (row: ViewRow, name: string) => cellText(row.values[name], opened.fields.get(name)!, page, format);
    const totals = opened.reading.view.totals;
    const totalOf = (name: string) =>
        totals?.[name] === undefined
            ? ''
            : totalText(totals[name]!, page.totals?.[name], opened.fields.get(name)!, format);
    return {
        sticky,
        columns: names.map(column),
        rows: page.rows.map((row) => ({
            key: row.key,
            first: stickyName === null ? '' : text(row, stickyName) || UNTITLED_ROW,
            cells: names.map((name) => text(row, name)),
        })),
        totals:
            page.totals === undefined || totals === undefined
                ? null
                : { first: stickyName === null ? '' : totalOf(stickyName), cells: names.map(totalOf) },
    };
}

// ----- Board (one column in focus, swipes, the column chips) -----

export interface BoardColumnView {
    /** The group key on the wire: an option or person id, `true`/`false`, or null for "No <field>". */
    readonly key: string | null;
    readonly label: string;
    readonly count: number;
    readonly hidden: boolean;
    /**
     * Folded on the first page (hidden by the view, or past `VIEW_READ_LIMITS.boardColumns`): the
     * page holds none of its cards, so focusing it reads its own first page (`group`).
     */
    readonly folded: boolean;
    /** The cursor of the column's next page, as the first page sent it; null at its end or folded. */
    readonly next: string | null;
    /** The column's sum, when the view sums a field. */
    readonly total: string | null;
}

export interface BoardView {
    /** Every column in the view's order, hidden ones included. */
    readonly columns: readonly BoardColumnView[];
    /** The columns a swipe moves between: the visible ones, then a hidden one the person chose. */
    readonly swipeable: readonly BoardColumnView[];
    readonly focus: number;
    readonly cards: readonly RowCard[];
    /** The cursor of the focused column's next page, null at its end (or before a folded one is read). */
    readonly more: string | null;
    /**
     * The focused column's read stopped short with no cursor to go on (`truncated` with no `next`,
     * such as a cursor past the server's size): cards it holds aren't shown, and no Load more reads them.
     */
    readonly incomplete: boolean;
}

/**
 * The row a record sheet shows: as the pages read hold it, else the last one it showed or wrote. A
 * board column's later card leaves the board when the view is read again after its edit (its column
 * reads it again only near the column's end), and the sheet stays on it.
 */
export function recordRowOf(key: string | null, rows: readonly ViewRow[], held: ViewRow | null): ViewRow | undefined {
    if (key === null) {
        return undefined;
    }
    return rows.find((row) => row.key === key) ?? (held?.key === key ? held : undefined);
}

/**
 * The focused column's own read state (Load more, its failure): another column's read in flight or
 * refused isn't this one's, so a column switched to after another's failure is idle.
 */
export function columnMoreOf(
    read: { readonly key: string | null; readonly state: 'loading' | 'failed' } | null,
    focused: string | null | undefined,
): 'idle' | 'loading' | 'failed' {
    return read !== null && focused !== undefined && read.key === focused ? read.state : 'idle';
}

/**
 * The folded column whose own first page to read: the focused one, while its cards aren't held and
 * the view isn't being read (the reader takes no column read then). A refresh that shows the stored
 * page while it reads, then fails, ends its read with the column still to read: it is read then.
 */
export function foldedToRead(
    focused: Pick<BoardColumnView, 'key' | 'folded'> | undefined,
    held: { readonly key: string | null } | null,
    opening: boolean,
): { readonly key: string | null } | null {
    if (focused === undefined || !focused.folded || opening || held?.key === focused.key) {
        return null;
    }
    return { key: focused.key };
}

/** Cards a column read apart from the first page: a folded column's, or a column's later pages. */
export interface ColumnRows {
    /** The column they are of: used only while it is the one in focus. */
    readonly key: string | null;
    readonly rows: readonly ViewRow[];
    /** The column's next cursor after them; null at its end. */
    readonly next: string | null;
    /** The last read stopped short with no cursor to go on (the server's `truncated`). */
    readonly truncated?: boolean;
}

const columnKey = (value: string | boolean | null) => (value === null ? null : String(value));

/**
 * The board's columns. A page with groups (the server sends every column's group on the first
 * page, in `options.columns` order, labeled, folded past the first 20 visible ones) gives them as
 * they came; without, they come from `boardColumns` and the group field. Each has its count and
 * its own cursor; the one in focus is the device's view state, the first visible column with cards
 * by default. A hidden column is listed under "Hidden columns" and may be focused like any other.
 * A folded column's cards, and any column's later pages, are `column`'s, read by the screen.
 */
export function boardView(
    page: ViewRowsPage,
    opened: OpenedView,
    format: CellFormat,
    focusKey: string | null | undefined,
    column?: ColumnRows,
): BoardView {
    const view = opened.reading.view;
    const groupField = opened.fields.get(view.options.groupField ?? '');
    const groups = new Map((page.groups ?? []).map((g) => [g.key, g]));
    const listed = new Map((view.options.columns ?? []).map((c) => [columnKey(c.value), c.hidden === true]));
    const sumField = Object.entries(view.totals ?? {}).find(([, op]) => op === 'sum')?.[0];
    const order: { key: string | null; hidden: boolean; folded: boolean }[] =
        page.groups !== undefined && page.groups.length > 0
            ? page.groups.map((g) => ({ key: g.key, hidden: listed.get(g.key) ?? false, folded: g.folded }))
            : (groupField === undefined ? [] : boardColumns(view, groupField)).map((c) => ({
                  key: columnKey(c.value),
                  hidden: c.hidden,
                  folded: c.hidden,
              }));
    const columns: BoardColumnView[] = order.map(({ key, hidden, folded }) => {
        const group = groups.get(key);
        const label =
            group?.label ??
            (key === null
                ? `No ${groupField?.label ?? 'value'}`
                : (groupField?.settings.options?.find((o) => o.id === key)?.label ?? key));
        const sum = sumField === undefined ? undefined : group?.totals?.[sumField];
        const field = sumField === undefined ? undefined : opened.fields.get(sumField);
        return {
            key,
            label,
            count: group?.count ?? 0,
            hidden,
            folded,
            next: folded ? null : (group?.next ?? null),
            total:
                field === undefined || sum === undefined || sum === null ? null : totalText('sum', sum, field, format),
        };
    });
    const visible = columns.filter((c) => !c.hidden);
    // Until the person picks one, the board opens on its first visible column with cards, as a
    // column of none would read as an empty view (the fixture's Room B leads with 0).
    const focused =
        columns.find((c) => c.key === focusKey) ?? visible.find((c) => c.count > 0) ?? visible[0] ?? columns[0];
    const swipeable = focused !== undefined && focused.hidden ? [...visible, focused] : visible;
    const focus = Math.max(
        0,
        swipeable.findIndex((c) => c.key === focused?.key),
    );
    // The first page's cards in the column, then the ones read apart, each card once.
    const read = column !== undefined && focused !== undefined && column.key === focused.key ? column : undefined;
    const seen = new Set<string>();
    const rows = [
        ...page.rows.filter((row) => (row.group ?? null) === (focused?.key ?? null)),
        ...(read?.rows ?? []),
    ].filter((row) => !seen.has(row.key) && seen.add(row.key) !== undefined);
    return {
        columns,
        swipeable,
        focus,
        cards: rows.map((row) => rowCard(row, opened, page, format)),
        more: read !== undefined ? read.next : (focused?.next ?? null),
        incomplete:
            read !== undefined
                ? read.next === null && read.truncated === true
                : focused !== undefined &&
                  !focused.folded &&
                  focused.next === null &&
                  page.truncated &&
                  rows.length < focused.count,
    };
}

/** The column picker's two lists: the visible columns, then "Hidden columns". */
export const columnPicker = (board: BoardView) => ({
    shown: board.columns.filter((c) => !c.hidden),
    hidden: board.columns.filter((c) => c.hidden),
});

/** A "Move to" choice for a card: every column, the one it is in checked. */
export function moveTargets(board: BoardView, current: string | null) {
    return board.columns.map((c) => ({ key: c.key, label: c.label, checked: c.key === current }));
}

/** The value a card moved into column `key` writes to the group field. */
export function columnValue(key: string | null, field: FieldDisplay): Cell {
    if (key === null) {
        return field.kind === 'checkbox' ? false : null;
    }
    return field.kind === 'checkbox' ? key === 'true' : key;
}

// ----- Gallery (a card per row, its cover over its title and fields) -----

/** The picture types the phone shows a cover of: what the image cache keeps. */
const COVER_TYPES = /^image\/(png|jpeg|gif|webp)\b/i;

/**
 * A gallery card's cover, the web's choice: the cover field's first image (a document before it
 * doesn't hide it), read from the dataset's own files by its id, never an address in the data.
 * `none` is a view without a cover field (the card has no cover); `missing`, a card whose field
 * holds no image the page names (empty, a PDF, a file gone or of a type the phone can't draw):
 * a placeholder.
 */
export type GalleryCover =
    | { readonly state: 'none' }
    | { readonly state: 'missing' }
    | { readonly state: 'image'; readonly fileId: string; readonly file: ViewFile };

export function galleryCover(
    row: ViewRow,
    coverField: string | undefined,
    files: Readonly<Record<string, ViewFile>>,
): GalleryCover {
    if (coverField === undefined) {
        return { state: 'none' };
    }
    for (const item of cellItems(row.values[coverField])) {
        const file = files[String(item)];
        if (file !== undefined && COVER_TYPES.test(file.type)) {
            return { state: 'image', fileId: String(item), file };
        }
    }
    return { state: 'missing' };
}

/** How many cards a gallery's row holds: two on a phone, more on a wider screen. */
export const galleryColumns = (width: number) => (width >= 900 ? 4 : width >= 600 ? 3 : 2);

/** A gallery row's place in the grid, as laid out: its top and its height. */
export interface RowBounds {
    readonly y: number;
    readonly height: number;
}

/**
 * Where a gallery row is: as laid out (`measured`, each row's own bounds, rows differing with their
 * titles and values), else, before its layout, after the nearest row above that was, the rest at
 * `estimate` each, `gap` apart.
 */
export function galleryRowBounds(
    row: number,
    measured: ReadonlyMap<number, RowBounds>,
    estimate: number,
    gap: number,
): RowBounds {
    const known = measured.get(row);
    if (known !== undefined) {
        return known;
    }
    for (let above = row - 1; above >= 0; above -= 1) {
        const base = measured.get(above);
        if (base !== undefined) {
            return { y: base.y + base.height + gap + (row - above - 1) * (estimate + gap), height: estimate };
        }
    }
    return { y: row * (estimate + gap), height: estimate };
}

/**
 * Whether a gallery row is near the screen, so its covers are read: within a screen above the
 * part shown and two below it. Its bounds are the grid's (`galleryRowBounds`); the grid's own top in
 * the screen's content, under a few lines, is inside that margin. Only rows the person scrolls
 * toward read their covers, so a long gallery never reads, nor holds in the cache, every page's
 * pictures at once.
 */
export function galleryNear(bounds: RowBounds, scrollY: number, screenHeight: number): boolean {
    return bounds.y + bounds.height >= scrollY - screenHeight && bounds.y <= scrollY + 2 * screenHeight;
}

// ----- Calendar (opens on the day, switches to week, month and agenda) -----

export const CALENDAR_LABELS: Readonly<Record<CalendarMode, string>> = {
    day: 'Day',
    week: 'Week',
    month: 'Month',
    agenda: 'Agenda',
};
export const PHONE_CALENDAR_MODES: readonly CalendarMode[] = CALENDAR_MODES;

/** The calendar's opening range on a phone (`calendarOpening`): the day, or the agenda. */
export const phoneCalendarOpening = (view: ViewDefinition) => calendarOpening(view, 'phone');

const ymd = (date: Date) => date.toISOString().slice(0, 10);
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
/** `day` moved by `n` days. */
export const addDays = (day: string, n: number) => ymd(new Date(utc(day).getTime() + n * 86_400_000));
/** The Sunday that starts `day`'s week (en-US weeks). */
export const weekStart = (day: string) => addDays(day, -utc(day).getUTCDay());

/**
 * The range a calendar reads for a mode around `day` (the visible range only, at most 92
 * days): a day, its week, the month grid's six weeks, or the agenda's next 30 days.
 */
export function calendarRange(mode: CalendarMode, day: string): { from: string; to: string } {
    switch (mode) {
        case 'day':
            return { from: day, to: day };
        case 'week': {
            const from = weekStart(day);
            return { from, to: addDays(from, 6) };
        }
        case 'month': {
            const from = weekStart(`${day.slice(0, 7)}-01`);
            return { from, to: addDays(from, 41) };
        }
        case 'agenda':
            return { from: day, to: addDays(day, 29) };
    }
}

/** Where Previous and Next take a mode's anchor day. */
export function stepCalendar(mode: CalendarMode, day: string, by: 1 | -1): string {
    if (mode === 'month') {
        const date = utc(`${day.slice(0, 7)}-01`);
        date.setUTCMonth(date.getUTCMonth() + by);
        return ymd(date);
    }
    return addDays(day, by * (mode === 'day' ? 1 : mode === 'week' ? 7 : 30));
}

/** One entry on the calendar: its card, its days, and (timed) its minutes in the day. */
export interface CalendarEntry {
    readonly card: RowCard;
    readonly startDay: string;
    readonly endDay: string;
    /** Minutes from midnight in the viewer's zone; null for an all-day (date) entry. */
    readonly startMinute: number | null;
    readonly endMinute: number | null;
    /** Spans more than one day: drawn across the top of a day or week, not on the time grid. */
    readonly multiDay: boolean;
    readonly time: string | null;
}

function zoned(at: number, timeZone: string): { day: string; minute: number } {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(at);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
    return {
        day: `${part('year')}-${part('month')}-${part('day')}`,
        minute: Number(part('hour')) * 60 + Number(part('minute')),
    };
}

/** The page's rows as calendar entries, by the answer's `range.dateField` and `endField` (never guessed). */
export function calendarEntries(page: ViewRowsPage, opened: OpenedView, format: CellFormat): CalendarEntry[] {
    const dateName = page.range?.dateField ?? opened.reading.view.options.dateField;
    const endName = page.range?.endField ?? opened.reading.view.options.endField;
    const dateField = dateName === undefined ? undefined : opened.fields.get(dateName);
    if (dateField === undefined) {
        return [];
    }
    const timed = dateField.kind === 'datetime';
    const time = dateTimeFormat({ timeZone: format.timeZone, hour: 'numeric', minute: '2-digit' }, format.locale);
    return page.rows.flatMap((row): CalendarEntry[] => {
        const start = row.values[dateField.field];
        const end = endName === undefined ? undefined : row.values[endName];
        const card = rowCard(row, opened, page, format);
        if (!timed) {
            const startDay = cellDay(start);
            if (startDay === undefined) {
                return [];
            }
            const endDay = cellDay(end) ?? startDay;
            return [
                { card, startDay, endDay, startMinute: null, endMinute: null, multiDay: endDay > startDay, time: null },
            ];
        }
        const at = cellInstant(start);
        if (at === undefined) {
            return [];
        }
        const until = cellInstant(end);
        const s = zoned(at, format.timeZone);
        const e =
            until === undefined
                ? { day: s.day, minute: Math.min(24 * 60, s.minute + 60) }
                : zoned(until, format.timeZone);
        return [
            {
                card,
                startDay: s.day,
                endDay: e.day < s.day ? s.day : e.day,
                startMinute: s.minute,
                endMinute: e.day > s.day ? 24 * 60 : Math.max(e.minute, s.minute + 15),
                multiDay: e.day > s.day,
                time: time.format(at),
            },
        ];
    });
}

/**
 * Whether a page holds the days a calendar shows: the server says which it read (`range`). A read
 * of these very days holds them (its next entries come as it pages). A read of more days holds
 * these only when it holds every entry it read for (no `next`, not `truncated`): a month read short
 * may have none of a later day's. A read of other days (the person moved on, and the read of these
 * failed) holds none, so they show as unread rather than as days with nothing. A page without a
 * `range` (the fixtures, a server before it) is taken as read for them.
 */
export function calendarHolds(
    page: Pick<ViewRowsPage, 'range' | 'next' | 'truncated'>,
    range: { from: string; to: string },
): boolean {
    if (page.range === undefined) {
        return true;
    }
    if (page.range.from === range.from && page.range.to === range.to) {
        return true;
    }
    const covers = page.range.from <= range.from && page.range.to >= range.to;
    return covers && page.next === null && !page.truncated;
}

/** A timed entry's place across its day's column: lane `lane` of `lanes` side by side. */
export interface TimedLane {
    readonly lane: number;
    readonly lanes: number;
}

/**
 * Side-by-side lanes for one day's timed entries, so entries at the same time never cover each
 * other: each run of entries that overlap (one after another, `minMinutes` the least an entry
 * takes, as drawn) shares its lanes, each entry in the first lane free at its start.
 */
export function timedLanes(
    entries: readonly CalendarEntry[],
    minMinutes = 0,
    gridEnd = 24 * 60,
): Map<string, TimedLane> {
    const span = (entry: CalendarEntry) => {
        // As drawn: at least `minMinutes`, lifted to end by the grid's end (`timedBox`).
        const start = Math.max(0, Math.min(entry.startMinute ?? 0, gridEnd - minMinutes));
        return { start, end: Math.max(entry.endMinute ?? start, start + minMinutes) };
    };
    const sorted = entries
        .map((entry) => ({ key: entry.card.key, ...span(entry) }))
        .sort((a, b) => a.start - b.start || b.end - a.end);
    const placed = new Map<string, TimedLane>();
    let run: { key: string; lane: number }[] = [];
    let ends: number[] = [];
    let runEnd = -Infinity;
    const close = () => {
        for (const { key, lane } of run) {
            placed.set(key, { lane, lanes: ends.length });
        }
        run = [];
        ends = [];
    };
    for (const entry of sorted) {
        if (entry.start >= runEnd) {
            close();
        }
        let lane = ends.findIndex((end) => end <= entry.start);
        if (lane === -1) {
            lane = ends.length;
            ends.push(entry.end);
        } else {
            ends[lane] = entry.end;
        }
        run.push({ key: entry.key, lane });
        runEnd = Math.max(runEnd, entry.end);
    }
    close();
    return placed;
}

/**
 * Where a timed entry is drawn on a grid of `hours` hours from `firstHour`, `hourHeight` each: its
 * minutes, at least `minHeight` tall, lifted when it would run past the grid's end (a 23:55 entry
 * ends at midnight, whole), never above its top.
 */
export function timedBox(
    entry: Pick<CalendarEntry, 'startMinute' | 'endMinute'>,
    grid: { firstHour: number; hours: number; hourHeight: number; minHeight: number },
): { top: number; height: number } {
    const total = grid.hours * grid.hourHeight;
    const start = entry.startMinute ?? 0;
    const height = Math.min(
        total,
        Math.max(grid.minHeight, (((entry.endMinute ?? start) - start) / 60) * grid.hourHeight),
    );
    const top = ((start - grid.firstHour * 60) / 60) * grid.hourHeight;
    return { top: Math.max(0, Math.min(top, total - height)), height };
}

/**
 * What a calendar shows for `range`: its days once the page was read for them (`days`; a page with
 * no `range`, the dev preview's, holds every day), "Reading these days…" while their read is on its
 * way or about to start (`reading`), and only the failure's banner once it failed (`unread`): never
 * another range's rows as these days', which would read as days with nothing on them.
 */
export function calendarShows(
    page: Pick<ViewRowsPage, 'range' | 'next' | 'truncated'>,
    range: { from: string; to: string },
    read: { opening: boolean; failed: boolean },
): 'days' | 'reading' | 'unread' {
    if (calendarHolds(page, range)) {
        return 'days';
    }
    return !read.opening && read.failed ? 'unread' : 'reading';
}

/** The entries on `day`. */
export const entriesOn = (entries: readonly CalendarEntry[], day: string) =>
    entries.filter((entry) => entry.startDay <= day && entry.endDay >= day);

/** The days of a range, in order. */
export function daysOf(range: { from: string; to: string }): string[] {
    const days: string[] = [];
    for (let day = range.from; day <= range.to; day = addDays(day, 1)) {
        days.push(day);
    }
    return days;
}

/**
 * "Wednesday, Nov 25", "November 2026", "Nov 22 – Nov 28": the calendar's heading for a mode, in
 * the app's language (a day is a calendar date, so it is formatted in UTC, never shifted by a zone).
 */
export function calendarTitle(mode: CalendarMode, day: string, locale?: string): string {
    const date = utc(day);
    const f = (options: Intl.DateTimeFormatOptions, at = date) =>
        dateTimeFormat({ timeZone: 'UTC', ...options }, locale).format(at);
    if (mode === 'month') {
        return f({ month: 'long', year: 'numeric' });
    }
    if (mode === 'day') {
        return f({ weekday: 'long', month: 'short', day: 'numeric' });
    }
    const range = calendarRange(mode, day);
    const short = { month: 'short', day: 'numeric' } as const;
    return `${f(short, utc(range.from))} – ${f(short, utc(range.to))}`;
}

/** A calendar date's weekday, in the app's language: "W" (narrow) or "Wed" (short). */
export const weekdayName = (day: string, style: 'narrow' | 'short', locale?: string) =>
    dateTimeFormat({ timeZone: 'UTC', weekday: style }, locale).format(utc(day));

/** An hour of the time grid's side, in the app's language: "8 AM". */
export const hourName = (hour: number, locale?: string) =>
    dateTimeFormat({ hour: 'numeric', timeZone: 'UTC' }, locale).format(Date.UTC(2026, 0, 1, hour));

/** Today in the viewer's zone. */
export const todayIn = (timeZone: string, now: number = Date.now()) => zoned(now, timeZone).day;

// ----- The record sheet (every field, hidden ones under "More fields") -----

/** How a field is edited on the phone, from its kind (the contract's `FieldDisplay`). */
export type FieldEditor =
    | { readonly kind: 'text'; readonly multiline: boolean; readonly keyboard: 'default' | 'url' | 'email' | 'phone' }
    | { readonly kind: 'number' }
    | { readonly kind: 'checkbox' }
    | { readonly kind: 'select'; readonly options: readonly { id: string; label: string; color: string }[] }
    | { readonly kind: 'multi'; readonly options: readonly { id: string; label: string; color: string }[] }
    | { readonly kind: 'person'; readonly many: boolean }
    | { readonly kind: 'date'; readonly time: boolean }
    | { readonly kind: 'file' }
    | { readonly kind: 'readonly' };

export function fieldEditor(
    field: FieldDisplay,
    rights: Pick<ViewListResponse['rights'], 'write' | 'writtenBy'>,
): FieldEditor {
    if (!canEditField(field, rights)) {
        return { kind: 'readonly' };
    }
    const kind = field.kind as FieldKind;
    switch (kind) {
        case 'text':
        case 'long_text':
            return { kind: 'text', multiline: kind === 'long_text', keyboard: 'default' };
        case 'url':
            return { kind: 'text', multiline: false, keyboard: 'url' };
        case 'email':
            return { kind: 'text', multiline: false, keyboard: 'email' };
        case 'phone':
            return { kind: 'text', multiline: false, keyboard: 'phone' };
        case 'number':
        case 'currency':
        case 'percent':
            return { kind: 'number' };
        case 'checkbox':
            return { kind: 'checkbox' };
        case 'select':
            return { kind: 'select', options: field.settings.options ?? [] };
        case 'multi_select':
            return { kind: 'multi', options: field.settings.options ?? [] };
        case 'person':
        case 'people':
            return { kind: 'person', many: kind === 'people' };
        case 'date':
        case 'datetime':
            return { kind: 'date', time: kind === 'datetime' };
        case 'file':
            return { kind: 'file' };
        default:
            return { kind: 'readonly' };
    }
}

/** One field on the record sheet. */
export interface RecordField extends FieldValue {
    readonly editor: FieldEditor;
    readonly raw: Cell;
}

export interface RecordView {
    readonly title: string;
    readonly fields: readonly RecordField[];
    /** The fields the view hides, still the record's: under "More fields". */
    readonly more: readonly RecordField[];
}

export function recordView(
    row: ViewRow,
    opened: OpenedView,
    rights: Pick<ViewListResponse['rights'], 'write' | 'writtenBy'>,
    page: Pick<ViewRowsPage, 'users' | 'files'>,
    format: CellFormat,
): RecordView {
    const card = rowCard(row, opened, page, format);
    const field = (name: string): RecordField[] => {
        const display = opened.fields.get(name);
        if (display === undefined || display.missing) {
            return [];
        }
        const shows = fieldShowsAs(display);
        if (!shows.known && shows.fallback === 'hidden') {
            return [];
        }
        const raw = (row.values[name] ?? null) as Cell;
        const colors = optionColors(raw, display);
        return [
            {
                field: name,
                label: display.label,
                text: cellText(raw, display, page, format),
                ...(colors === undefined || colors.length === 0 ? {} : { colors }),
                editor: fieldEditor(display, rights),
                raw,
            },
        ];
    };
    const shown = phoneOrder(opened);
    const rest = [...opened.fields.keys()].filter((name) => !shown.includes(name));
    return { title: card.title, fields: shown.flatMap(field), more: rest.flatMap(field) };
}

/** What a typed value becomes for a field, or why it can't (the edit's `to`). */
export function parseEdit(
    text: string,
    editor: FieldEditor,
): { ok: true; value: Cell } | { ok: false; message: Words } {
    const trimmed = text.trim();
    switch (editor.kind) {
        case 'text':
            return { ok: true, value: text === '' ? null : text };
        case 'number': {
            if (trimmed === '') {
                return { ok: true, value: null };
            }
            const value = Number(trimmed.replace(/,/g, ''));
            return Number.isFinite(value) ? { ok: true, value } : { ok: false, message: datasets('edit.type-number') };
        }
        case 'date': {
            if (trimmed === '') {
                return { ok: true, value: null };
            }
            if (!editor.time) {
                return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) && cellDay(trimmed) === trimmed
                    ? { ok: true, value: trimmed }
                    : { ok: false, message: datasets('edit.type-date') };
            }
            const at = cellInstant(trimmed);
            return at === undefined
                ? { ok: false, message: datasets('edit.type-datetime') }
                : { ok: true, value: new Date(at).toISOString() };
        }
        default:
            return { ok: false, message: datasets('edit.not-typed') };
    }
}

/** The text a field's prompt starts with: the raw value, as it would be typed. */
export function editText(raw: Cell, editor: FieldEditor): string {
    if (raw === null || raw === undefined) {
        return '';
    }
    if (editor.kind === 'date' && editor.time) {
        const at = cellInstant(raw);
        return at === undefined ? String(raw) : new Date(at).toISOString().slice(0, 16).replace('T', ' ');
    }
    return Array.isArray(raw) ? raw.join(', ') : String(raw);
}

/** A checkbox's value turned over, as the edit's `to`. */
export const toggled = (raw: Cell): Cell => !isChecked(raw);

/** A multi-select's value with option `id` turned on or off. */
export function toggledOption(raw: Cell, id: string): Cell {
    const items = cellItems(raw).map(String);
    return items.includes(id) ? items.filter((item) => item !== id) : [...items, id];
}

// ----- The sheets: filters, sorts, grouping, fields (drafts saved whole) -----

/** A filter as the sheet edits it: one level, all of or any of its conditions. */
export interface FilterDraft {
    readonly mode: 'all' | 'any';
    readonly conditions: readonly FilterCondition[];
}

/** The view's filter as the sheet shows it; a nested group shows as set and stays read-only. */
export function filterDraft(filter: FilterNode | undefined): FilterDraft & { readonly nested: boolean } {
    if (filter === undefined) {
        return { mode: 'all', conditions: [], nested: false };
    }
    if ('all' in filter || 'any' in filter) {
        const mode = 'all' in filter ? 'all' : 'any';
        const list = 'all' in filter ? filter.all : filter.any;
        const conditions = list.filter((n): n is FilterCondition => 'field' in n);
        return { mode, conditions, nested: conditions.length !== list.length };
    }
    return { mode: 'all', conditions: [filter], nested: false };
}

/** The sheet's filter as the definition's (none, one condition, or a group). */
export function filterNode(draft: FilterDraft): FilterNode | undefined {
    if (draft.conditions.length === 0) {
        return undefined;
    }
    if (draft.conditions.length === 1 && draft.mode === 'all') {
        return draft.conditions[0];
    }
    return draft.mode === 'all' ? { all: [...draft.conditions] } : { any: [...draft.conditions] };
}

/** The operators a field takes (every one the web has), with the value each wants. */
export function operatorChoices(field: FieldDisplay): readonly { op: FilterOp; label: Words; shape: OpValueShape }[] {
    if (!fieldShowsAs(field).known) {
        return [];
    }
    return operatorsFor(field.kind as FieldKind).map((op) => ({ op, label: OP_LABELS[op], shape: OP_VALUE_SHAPE[op] }));
}

/**
 * The operators' words: the web's (`dataspace.views:ops.*`), but for two the phone says its own way
 * ("doesn’t contain"; "is within", its value saying "the next 3 days" itself).
 */
export const OP_LABELS: Readonly<Record<FilterOp, Words>> = {
    is: dataspaceViews('ops.is'),
    is_not: dataspaceViews('ops.is_not'),
    contains: dataspaceViews('ops.contains'),
    not_contains: datasets('filter.ops.not-contains'),
    starts_with: dataspaceViews('ops.starts_with'),
    ends_with: dataspaceViews('ops.ends_with'),
    eq: dataspaceViews('ops.eq'),
    neq: dataspaceViews('ops.neq'),
    lt: dataspaceViews('ops.lt'),
    lte: dataspaceViews('ops.lte'),
    gt: dataspaceViews('ops.gt'),
    gte: dataspaceViews('ops.gte'),
    between: dataspaceViews('ops.between'),
    before: dataspaceViews('ops.before'),
    after: dataspaceViews('ops.after'),
    on_or_before: dataspaceViews('ops.on_or_before'),
    on_or_after: dataspaceViews('ops.on_or_after'),
    within: datasets('filter.ops.within'),
    is_any_of: dataspaceViews('ops.is_any_of'),
    is_none_of: dataspaceViews('ops.is_none_of'),
    has_any_of: dataspaceViews('ops.has_any_of'),
    has_all_of: dataspaceViews('ops.has_all_of'),
    has_none_of: dataspaceViews('ops.has_none_of'),
    is_empty: dataspaceViews('ops.is_empty'),
    is_not_empty: dataspaceViews('ops.is_not_empty'),
};

const isRelativeUnit = (unit: unknown): unit is (typeof RELATIVE_UNITS)[number] =>
    (RELATIVE_UNITS as readonly unknown[]).includes(unit);
const isDatePeriod = (period: unknown): period is (typeof DATE_PERIODS)[number] =>
    (DATE_PERIODS as readonly unknown[]).includes(period);

/** A relative range's key ("the past 3 days"), by direction and unit: a plural by its count. */
const RELATIVE_KEYS: Readonly<Record<'past' | 'next', Readonly<Record<(typeof RELATIVE_UNITS)[number], string>>>> = {
    past: {
        day: 'filter.relative.past-day',
        week: 'filter.relative.past-week',
        month: 'filter.relative.past-month',
        quarter: 'filter.relative.past-quarter',
        year: 'filter.relative.past-year',
    },
    next: {
        day: 'filter.relative.next-day',
        week: 'filter.relative.next-week',
        month: 'filter.relative.next-month',
        quarter: 'filter.relative.next-quarter',
        year: 'filter.relative.next-year',
    },
};

/** A whole calendar period's key ("this week"). */
const PERIOD_KEYS: Readonly<Record<(typeof DATE_PERIODS)[number], string>> = {
    this_week: 'filter.periods.this-week',
    this_month: 'filter.periods.this-month',
    this_quarter: 'filter.periods.this-quarter',
    this_year: 'filter.periods.this-year',
    previous_week: 'filter.periods.previous-week',
    previous_month: 'filter.periods.previous-month',
    previous_quarter: 'filter.periods.previous-quarter',
    previous_year: 'filter.periods.previous-year',
    next_week: 'filter.periods.next-week',
    next_month: 'filter.periods.next-month',
    next_quarter: 'filter.periods.next-quarter',
    next_year: 'filter.periods.next-year',
};

/** A field's name and an operator, a condition's start: "Room is not", "Due is empty". */
export const conditionStart = (field: string, op: Line): Words => datasets('filter.condition-start', { field, op });

/**
 * A condition said in words: "Room is not Room B". The field's name, an option's name and a typed
 * value are data; the operator, "me", a relative range ("the past 3 days") and a period ("this
 * week") are lines. A token from a newer version shows as it was sent.
 */
export function conditionText(condition: FilterCondition, fields: ReadonlyMap<string, FieldDisplay>): Line {
    const field = fields.get(condition.field);
    const label = field?.label ?? condition.field;
    const op: Line = OP_LABELS[condition.op] ?? condition.op;
    const value = condition.value;
    if (value === undefined) {
        return conditionStart(label, op);
    }
    const one = (v: unknown): Line => {
        if (v !== null && typeof v === 'object') {
            const token = v as { $me?: true; relative?: string; count?: number; unit?: string; period?: string };
            if (token.$me) {
                return datasets('filter.me');
            }
            if (
                (token.relative === 'past' || token.relative === 'next') &&
                typeof token.count === 'number' &&
                isRelativeUnit(token.unit)
            ) {
                return datasets(RELATIVE_KEYS[token.relative][token.unit], { count: token.count });
            }
            if (isDatePeriod(token.period)) {
                return datasets(PERIOD_KEYS[token.period]);
            }
            return JSON.stringify(v);
        }
        const option = field?.settings.options?.find((o) => o.id === v);
        return option?.label ?? String(v);
    };
    const said = Array.isArray(value)
        ? (value as unknown[])
              .map(one)
              .reduce<Line | null>(
                  (left, right) => (left === null ? right : datasets('filter.values', { left, right })),
                  null,
              )
        : one(value);
    return datasets('filter.condition', { field: label, op, value: said ?? '' });
}

/** The fields a filter, sort or grouping may name: known kinds the operators take. */
export const filterableFields = (fields: readonly FieldDisplay[]) =>
    fields.filter((f) => !f.missing && fieldShowsAs(f).known && operatorsFor(f.kind as FieldKind).length > 0);

/** The fields a grouping takes: select, person, checkbox, dates (by bucket) and numbers. */
export const groupableFields = (fields: readonly FieldDisplay[]) =>
    fields.filter(
        (f) =>
            !f.missing &&
            ['select', 'multi_select', 'person', 'people', 'checkbox', 'date', 'datetime', 'number', 'text'].includes(
                f.kind,
            ),
    );

/** A copy of the definition with its query's filter, sort or grouping replaced (the rest as it came). */
export function withQuery(
    view: ViewDefinition,
    change: { filter?: FilterNode | null; sort?: QuerySort[] | null; groupBy?: QueryGroup[] | null },
): ViewDefinition {
    const query = { ...view.query };
    for (const key of ['filter', 'sort', 'groupBy'] as const) {
        if (key in change) {
            const next = change[key];
            if (next === null || next === undefined || (Array.isArray(next) && next.length === 0)) {
                delete query[key];
            } else {
                (query as Record<string, unknown>)[key] = next;
            }
        }
    }
    return { ...view, query };
}

/** A copy with one field shown or hidden (a field the view doesn't list joins at the end). */
export function withFieldHidden(view: ViewDefinition, field: string, hidden: boolean): ViewDefinition {
    const listed = view.fields.some((f) => f.field === field);
    const fields = listed
        ? view.fields.map((f) => {
              if (f.field !== field) {
                  return f;
              }
              const { priority: _priority, ...rest } = f;
              return hidden ? { ...rest, hidden: true } : { ...f, hidden: false };
          })
        : [...view.fields, { field, ...(hidden ? { hidden: true } : {}) }];
    return { ...view, fields };
}

/** A copy with a field moved one place up or down in view order. */
export function withFieldMoved(view: ViewDefinition, field: string, by: -1 | 1): ViewDefinition {
    const index = view.fields.findIndex((f) => f.field === field);
    const to = index + by;
    if (index < 0 || to < 0 || to >= view.fields.length) {
        return view;
    }
    const fields = [...view.fields];
    [fields[index], fields[to]] = [fields[to]!, fields[index]!];
    return { ...view, fields };
}

/** A copy with "Show first on small screens" turned on (the next priority) or off, priorities kept unique. */
export function withPriority(view: ViewDefinition, field: string, on: boolean): ViewDefinition {
    const highest = Math.max(0, ...view.fields.map((f) => (typeof f.priority === 'number' ? f.priority : 0)));
    return {
        ...view,
        fields: view.fields.map((f) => {
            if (f.field !== field) {
                return f;
            }
            const { priority: _priority, ...rest } = f;
            return on ? { ...rest, hidden: false, priority: highest + 1 } : rest;
        }),
    };
}

/** A copy with an option set or cleared (unknown options kept as they came). */
export function withOption(view: ViewDefinition, key: string, value: unknown): ViewDefinition {
    const options = { ...view.options };
    if (value === undefined || value === null || value === '') {
        delete (options as Record<string, unknown>)[key];
    } else {
        (options as Record<string, unknown>)[key] = value;
    }
    return { ...view, options };
}

/** A copy with a board column shown or hidden (`options.columns`, every known column listed). */
export function withColumnHidden(
    view: ViewDefinition,
    board: BoardView,
    key: string | null,
    hidden: boolean,
): ViewDefinition {
    const columns = board.columns.map((c) => {
        const value = c.key === null ? null : c.key === 'true' ? true : c.key === 'false' ? false : c.key;
        const isIt = c.key === key;
        const hide = isIt ? hidden : c.hidden;
        return hide ? { value, hidden: true } : { value };
    });
    return withOption(view, 'columns', columns);
}

/** The layout icons the switcher draws, by layout (an unknown one as a list's). */
export const LAYOUT_ICONS: Readonly<Record<string, 'table' | 'list' | 'kanban' | 'calendar' | 'layout-grid'>> = {
    table: 'table',
    list: 'list',
    board: 'kanban',
    calendar: 'calendar',
    gallery: 'layout-grid',
};

export const layoutIcon = (layout: string) => LAYOUT_ICONS[layout] ?? 'list';

/** An option's palette color (a name, `FieldDisplayOption.color`) as one of the app's tones. */
const PALETTE_TONES: Readonly<Record<string, ToneName>> = {
    blue: 'sky',
    sky: 'sky',
    green: 'emerald',
    emerald: 'emerald',
    teal: 'mint',
    mint: 'mint',
    orange: 'orange',
    yellow: 'amber',
    amber: 'amber',
    red: 'rose',
    pink: 'rose',
    rose: 'rose',
    purple: 'violet',
    violet: 'violet',
    indigo: 'indigo',
    gray: 'slate',
    grey: 'slate',
    slate: 'slate',
};

export const paletteTone = (color: string | undefined): ToneName => PALETTE_TONES[color ?? ''] ?? 'slate';

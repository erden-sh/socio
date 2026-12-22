/**
 * The values a person writes from a dataset view, and the values a view's
 * CSV export writes (CB-451, build step 9).
 *
 * - `checkWriteCell`: a `WriteCell` checked against its field's kind,
 *   settings and column, and the value it is stored as.
 * - `sameCell`: a cell compared as a JSON value, the way a compare-and-set
 *   compares what the client read with what the row holds.
 * - `exportCell`: a cell as the export writes it (section 5.8): numbers as
 *   numbers, options and people by name, lists joined with "; ", dates as
 *   ISO dates in the view's zone.
 */
import type { ColumnInfo } from '@socio/shared/data-types';
import { baseColumnType } from '@socio/shared/dataset-query/kinds';
import { EXPORT_LIST_SEPARATOR, sameJson, type FieldDisplay } from '@socio/shared/dataset-views/contract';
import { fieldShowsAs } from '@socio/shared/dataset-views/fallback';
import { cellDay, cellInstant, cellItems, isChecked } from '@socio/shared/dataset-views/format';

/** Who a person or people field may name. */
export interface PeopleCheck {
    /** An active person of the workspace. */
    person(id: string): boolean;
    /** A socio of the workspace (`socio:<id>`, where `allowSocios`). */
    socio(id: string): boolean;
}

/** What a write's values may name: people and socios, and the dataset's own files. */
export interface WriteRefs extends PeopleCheck {
    /** A file in the dataset's attachment namespace (`data_dataset_files`). */
    file(id: string): boolean;
}

/** Why a value is refused: English for agents, and a code with params the clients word (`problems.<code>`). */
export interface Why {
    code: string;
    message: string;
    params?: Record<string, string | number>;
}
export type CellCheck = { ok: true; stored: unknown } | ({ ok: false } & Why);

const SOCIO_PREFIX = 'socio:';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[0-9][0-9 ().-]{1,30}[0-9]$/;

export const why = (code: string, message: string, params?: Record<string, string | number>): Why => ({
    code,
    message,
    ...(params ? { params } : {}),
});
const fail = (reason: Why): CellCheck => ({ ok: false, ...reason });

/** A stored date and time, as `cellInstant` reads it, in parts. */
const INSTANT = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:[Zz]|[+-](\d{2}):?(\d{2}))?)?$/;

/**
 * Whether text names a real instant: a day the calendar has and a time
 * of day and offset in range, not one JavaScript would roll over
 * (`2026-02-30T09:00:00Z` is not March 2).
 */
function realInstant(text: string): boolean {
    const match = INSTANT.exec(text);
    if (!match || cellDay(match[1]) !== match[1] || cellInstant(text) === undefined) {
        return false;
    }
    const [, , hour, minute, second, offsetHours, offsetMinutes] = match;
    const within = (part: string | undefined, max: number) => part === undefined || Number(part) <= max;
    return (
        within(hour, 23) &&
        within(minute, 59) &&
        within(second, 59) &&
        within(offsetHours, 14) &&
        within(offsetMinutes, 59)
    );
}

function urlProblem(text: string): Why | undefined {
    try {
        const url = new URL(text);
        return url.protocol === 'http:' || url.protocol === 'https:'
            ? undefined
            : why('cell_link_scheme', 'A link starts with http or https.');
    } catch {
        return why('cell_link_address', 'Not a link: send a full address, such as https://example.com.');
    }
}

function personProblem(id: unknown, field: FieldDisplay, people: PeopleCheck): Why | undefined {
    if (typeof id !== 'string' || !id) {
        return why('cell_person_id', 'A person is their user id.');
    }
    if (id.startsWith(SOCIO_PREFIX)) {
        return field.settings.allowSocios && people.socio(id.slice(SOCIO_PREFIX.length))
            ? undefined
            : field.settings.allowSocios
              ? why('cell_no_socio', `No socio "${id.slice(SOCIO_PREFIX.length, 80)}".`, {
                    id: id.slice(SOCIO_PREFIX.length, 80),
                })
              : why('cell_people_only', 'This field takes people, not socios.');
    }
    return people.person(id)
        ? undefined
        : why('cell_no_person', `No active person "${id.slice(0, 80)}".`, { id: id.slice(0, 80) });
}

function listOf(value: unknown, what: 'options' | 'people' | 'files'): Array<string | number> | Why {
    if (!Array.isArray(value)) {
        return why(`cell_${what}_list`, `Send ${what} as a list.`);
    }
    if (new Set(value).size !== value.length) {
        return why('cell_list_unique', 'A list names each item once.');
    }
    return value as Array<string | number>;
}

/**
 * A value a person writes into a field: checked against its kind and
 * settings (an option id, an active person, a day, a file of the
 * dataset's), and the value stored. Null clears a cell, except a NOT
 * NULL column's.
 */
export function checkWriteCell(field: FieldDisplay, column: ColumnInfo, value: unknown, people: WriteRefs): CellCheck {
    if (value === null) {
        return column.notNull
            ? fail(why('cell_empty', `"${field.label}" can’t be empty.`, { field: field.label }))
            : { ok: true, stored: null };
    }
    const type = baseColumnType(column.type);
    const shows = fieldShowsAs(field);
    if (!shows.known) {
        return fail(
            why('cell_unwritable_kind', `"${field.label}" is of a kind this server can’t write.`, {
                field: field.label,
            }),
        );
    }
    switch (shows.kind) {
        case 'text':
        case 'long_text':
            return typeof value === 'string' ? { ok: true, stored: value } : fail(why('cell_text', 'Send text.'));
        case 'url':
        case 'email':
        case 'phone': {
            if (typeof value !== 'string') {
                return fail(why('cell_text', 'Send text.'));
            }
            const text = value.trim();
            if (!text) {
                return { ok: true, stored: '' };
            }
            const problem =
                shows.kind === 'url'
                    ? urlProblem(text)
                    : shows.kind === 'email'
                      ? EMAIL.test(text)
                          ? undefined
                          : why('cell_email', 'Not an email address.')
                      : PHONE.test(text) && (text.match(/\d/g)?.length ?? 0) >= 3
                        ? undefined
                        : why('cell_phone', 'Not a phone number.');
            return problem ? fail(problem) : { ok: true, stored: text };
        }
        case 'number':
        case 'currency':
        case 'percent':
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                return fail(why('cell_number', 'Send a number.'));
            }
            return type === 'INTEGER' && !Number.isSafeInteger(value)
                ? fail(why('cell_whole_number', `"${field.label}" holds whole numbers.`, { field: field.label }))
                : { ok: true, stored: value };
        case 'checkbox':
            return typeof value === 'boolean'
                ? { ok: true, stored: value ? 1 : 0 }
                : value === 0 || value === 1
                  ? { ok: true, stored: value }
                  : fail(why('cell_boolean', 'Send true or false.'));
        case 'date':
            return typeof value === 'string' && value.length === 10 && cellDay(value) === value
                ? { ok: true, stored: value }
                : fail(why('cell_day', 'Send a day as YYYY-MM-DD.'));
        case 'datetime':
            if (type === 'INTEGER') {
                return typeof value === 'number' && Number.isSafeInteger(value) && cellInstant(value) !== undefined
                    ? { ok: true, stored: value }
                    : fail(why('cell_time_ms', 'Send the time in milliseconds since 1970.'));
            }
            return typeof value === 'string' && realInstant(value.trim())
                ? { ok: true, stored: value.trim() }
                : fail(why('cell_instant', 'Send a date and time as ISO 8601 (2026-01-31T09:30:00Z).'));
        case 'select': {
            const options = field.settings.options ?? [];
            return typeof value === 'string' && options.some((o) => o.id === value)
                ? { ok: true, stored: value }
                : fail(why('cell_option', `Not an option of "${field.label}".`, { field: field.label }));
        }
        case 'multi_select': {
            const items = listOf(value, 'options');
            if (!Array.isArray(items)) {
                return fail(items);
            }
            const options = field.settings.options ?? [];
            const unknown = items.find((id) => !options.some((o) => o.id === id));
            return unknown === undefined
                ? { ok: true, stored: items }
                : fail(
                      why(
                          'cell_option_named',
                          `"${String(unknown).slice(0, 80)}" is not an option of "${field.label}".`,
                          { value: String(unknown).slice(0, 80), field: field.label },
                      ),
                  );
        }
        case 'person': {
            const problem = personProblem(value, field, people);
            return problem ? fail(problem) : { ok: true, stored: value };
        }
        case 'people': {
            const items = listOf(value, 'people');
            if (!Array.isArray(items)) {
                return fail(items);
            }
            const problem = items.map((id) => personProblem(id, field, people)).find(Boolean);
            return problem ? fail(problem) : { ok: true, stored: items };
        }
        case 'file': {
            // One id, or a list of them: each a file uploaded to this dataset.
            const items = typeof value === 'string' ? [value] : listOf(value, 'files');
            if (!Array.isArray(items)) {
                return fail(items);
            }
            const foreign = items.find((id) => typeof id !== 'string' || !id || !people.file(id));
            return foreign === undefined
                ? { ok: true, stored: value }
                : fail(
                      why(
                          'cell_file',
                          `"${String(foreign).slice(0, 80)}" is not a file of this dataset: upload it to the dataset first.`,
                          { value: String(foreign).slice(0, 80) },
                      ),
                  );
        }
        default:
            return fail(why('cell_not_in_view', `"${field.label}" isn’t written in a view.`, { field: field.label }));
    }
}

/** Kinds whose cells hold a list or JSON: their text compares as the JSON it holds. */
const STRUCTURED_KINDS = new Set(['multi_select', 'people', 'file', 'json']);

/**
 * A value as a compare-and-set compares it: true and false as 1 and 0,
 * and, in a field of a structured kind, JSON text as what it holds. Text
 * of any other kind compares exactly (`[1,2]` is not `[1, 2]`).
 */
function comparable(value: unknown, structured: boolean): unknown {
    if (typeof value === 'boolean') {
        return value ? 1 : 0;
    }
    if (structured && typeof value === 'string' && /^\s*[[{]/.test(value)) {
        try {
            return JSON.parse(value) as unknown;
        } catch {
            return value;
        }
    }
    return value === undefined ? null : value;
}

/** Whether two cells of a field hold the same value, as JSON values (a list read as JSON text matches the list). */
export function sameCell(a: unknown, b: unknown, kind: string): boolean {
    const structured = STRUCTURED_KINDS.has(kind);
    return sameJson(comparable(a, structured), comparable(b, structured));
}

const pad = (n: number) => String(n).padStart(2, '0');

/** An instant as ISO 8601 in a zone (`2026-01-31T09:30:00-05:00`), or its day there. */
export function isoInZone(ms: number, timeZone: string, dayOnly = false): string {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', {
            timeZone,
            hourCycle: 'h23',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
        })
            .formatToParts(new Date(ms))
            .map((part) => [part.type, part.value]),
    ) as Record<string, string>;
    const year = parts.year!.padStart(4, '0');
    const day = `${year}-${parts.month}-${parts.day}`;
    if (dayOnly) {
        return day;
    }
    const local = Date.UTC(
        Number(parts.year),
        Number(parts.month) - 1,
        Number(parts.day),
        Number(parts.hour),
        Number(parts.minute),
        Number(parts.second),
    );
    const offset = Math.round((local - Math.floor(ms / 1000) * 1000) / 60_000);
    const zone =
        offset === 0
            ? 'Z'
            : `${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
    // Milliseconds when there are any: two instants never collapse into one.
    const fraction = ms % 1000 === 0 ? '' : `.${String(((ms % 1000) + 1000) % 1000).padStart(3, '0')}`;
    return `${day}T${parts.hour}:${parts.minute}:${parts.second}${fraction}${zone}`;
}

/** What an export needs beyond the field: the view's zone and people's names. */
export interface ExportContext {
    timeZone: string;
    people: ReadonlyMap<string, string>;
}

const isBlob = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

/**
 * A cell as a view's CSV export writes it, before `csvField` guards and
 * quotes it. Numbers of number kinds stay numbers; an option a field no
 * longer has, a person not in the workspace and a file are written as
 * their raw ids.
 */
export function exportCell(value: unknown, field: FieldDisplay, ctx: ExportContext): string | number | boolean | null {
    if (value === null || value === undefined || isBlob(value)) {
        return null;
    }
    const shows = fieldShowsAs(field);
    if (!shows.known) {
        return shows.fallback === 'hidden' ? null : typeof value === 'number' ? value : text(value);
    }
    const label = (id: string | number) => field.settings.options?.find((o) => o.id === id)?.label ?? String(id);
    const name = (id: string | number) => ctx.people.get(String(id)) ?? String(id);
    switch (shows.kind) {
        case 'number':
        case 'currency':
        case 'percent':
            return typeof value === 'number' ? value : text(value);
        case 'checkbox':
            return isChecked(value);
        case 'date':
            return cellDay(value) ?? text(value);
        case 'datetime': {
            // A day in a datetime column is a day, not midnight somewhere.
            if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
                return value.trim();
            }
            const at = cellInstant(value);
            return at === undefined ? text(value) : isoInZone(at, ctx.timeZone, field.settings.dateFormat === 'date');
        }
        case 'select':
            return typeof value === 'string' || typeof value === 'number' ? label(value) : text(value);
        case 'multi_select':
            return cellItems(value).map(label).join(EXPORT_LIST_SEPARATOR);
        case 'person':
        case 'people':
            return cellItems(value).map(name).join(EXPORT_LIST_SEPARATOR);
        case 'file':
            return cellItems(value).map(String).join(EXPORT_LIST_SEPARATOR);
        case 'json':
            return text(value);
        case 'blob':
            return null;
        default:
            return Array.isArray(value) ? value.join(EXPORT_LIST_SEPARATOR) : text(value);
    }
}

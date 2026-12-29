/**
 * An approval request's summary and details as structured words (docs/I18N.md
 * "Approval summaries"): a code and the values its words are written from,
 * stored beside the English the module that asked composed. Whoever shows the
 * request to a person (the web's card, bar and lists, the push, the Telegram
 * notice) writes them in that person's language with `approvalWordsText`; the
 * stored English stays what the socio, the auto review and the socio's
 * follow-up read, and what is shown when there are no words (an older
 * request, a capability that has none yet) or words this build can't read.
 *
 * In en-US the words give back the stored English byte for byte
 * (tests/approval-words-i18n.test.ts). What the socio wrote (a title, a
 * prompt, a job's name, a goal's details) is a value, never translated.
 */
import { dateTimeFormat } from './locale.js';
import { unitExample, unitSentence, type ColumnUnit } from './metrics/column-unit.js';
import { cadenceNotation, type CadenceKey, type CadencePhraseWords } from './schedules/cadence-words.js';

/**
 * A cadence written as a phrase (`every day at 09:00`), not a cron, as
 * structured words (`cadencePhrase`, as `GET /api/schedules` gives it):
 * written in the reader's words with `cadenceNotation`; null for a cron or
 * text that isn't a phrase's normalized form, which is shown as written.
 */
export type ApprovalCadencePhrase = CadencePhraseWords;

/** A schedule's request (`schedule.create`): what `schedule_create` asks. */
export interface ScheduleCreateWords {
    code: 'schedule.create';
    values: {
        /** The socio's title, as written. */
        title: string;
        /** The cadence as stored (normalized), shown as written when it can't be put in words. */
        cadence: string;
        cadencePhrase: ApprovalCadencePhrase | null;
        /** An IANA time zone, as written. */
        timezone: string;
        /** The first run, in ms. */
        firstRun: number;
        action: { kind: 'turn'; prompt: string } | { kind: 'job'; name: string; version: number; seconds: number };
    };
}

/** A goal's request (`goal.set`): what `goal_set` asks. */
export interface GoalSetWords {
    code: 'goal.set';
    values: {
        title: string;
        /** The cadence as the socio wrote it. */
        cadence: string;
        cadencePhrase: ApprovalCadencePhrase | null;
        /** The goal's details, as written; null when none. */
        detail: string | null;
    };
}

/** What a column holds (`column.unit`): what `propose_unit` asks. */
export interface ColumnUnitWords {
    code: 'column.unit';
    values: ColumnUnit & { dataset: string; table: string; column: string };
}

export type ApprovalWords = ScheduleCreateWords | GoalSetWords | ColumnUnitWords;

/** The keys `approvalWordsText` reads, all in the `approvals.requests` namespace. */
export type ApprovalWordsKey = `approvals.requests:${
    | 'schedule.summary'
    | 'schedule.cadence'
    | 'schedule.turn'
    | 'schedule.job'
    | 'schedule.manage'
    | 'goal.summary'
    | 'goal.runs'
    | 'column.cents'
    | 'column.smallest'
    | 'column.not-cents'
    | 'column.units'
    | 'column.percent'
    | 'column.number'
    | 'column.example'
    | 'column.effect'
    | 'column.undo'}`;

/** A translate function for `approvals.requests` and `schedules.cadence` (the client's `t`, or the server's). */
export type ApprovalWordsT = (key: ApprovalWordsKey | CadenceKey, values?: Record<string, unknown>) => string;

/** The cadence in `t`'s words when it is a phrase (`cadenceNotation`), else as written. */
const cadenceOf = (words: ScheduleCreateWords | GoalSetWords, t: ApprovalWordsT) => {
    const { cadence, cadencePhrase } = words.values;
    return (cadencePhrase && cadenceNotation(cadencePhrase, t)) || cadence;
};

/** The namespace of the requests' words. */
export const APPROVAL_WORDS_NAMESPACE = 'approvals.requests';

/** The bounds the server stores a request's text within (`ApprovalService.file`), kept here too. */
const SUMMARY_MAX = 300;
const DETAIL_MAX = 8192;

const isText = (value: unknown): value is string => typeof value === 'string';
const isCount = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000_000;
/** A time a `Date` can hold (±8.64e15 ms), which Intl can format. */
const isMs = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8.64e15;
/** An IANA time zone Intl knows: an unknown one would throw when the date is formatted. */
const isZone = (value: unknown): value is string => {
    if (typeof value !== 'string' || !value || value.length > 64) {
        return false;
    }
    try {
        dateTimeFormat({ timeZone: value }, 'en-US');
        return true;
    } catch {
        return false;
    }
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
/** Exactly these keys, the optional ones aside. */
const keysAre = (value: Record<string, unknown>, required: string[], optional: string[] = []) =>
    required.every((key) => key in value) &&
    Object.keys(value).every((key) => [...required, ...optional].includes(key));

const isClock = (value: unknown) =>
    isRecord(value) &&
    keysAre(value, ['hour', 'minute']) &&
    isCount(value.hour) &&
    value.hour < 24 &&
    isCount(value.minute) &&
    value.minute < 60;

function isPhrase(value: unknown): value is ApprovalCadencePhrase {
    if (!isRecord(value) || !isCount(value.every) || value.every < 1) {
        return false;
    }
    const at = value.at === undefined || isClock(value.at);
    switch (value.kind) {
        case 'minutes':
            return keysAre(value, ['kind', 'every']);
        case 'hours':
            return (
                keysAre(value, ['kind', 'every'], ['at', 'pastHour']) &&
                at &&
                (value.pastHour === undefined || (isCount(value.pastHour) && value.pastHour < 60))
            );
        case 'days':
            return keysAre(value, ['kind', 'every'], ['at']) && at;
        case 'weeks':
            return (
                keysAre(value, ['kind', 'every'], ['at', 'weekday']) &&
                at &&
                (value.weekday === undefined || (isCount(value.weekday) && value.weekday < 7))
            );
        default:
            return false;
    }
}

const isPhraseOrNull = (value: unknown) => value === null || isPhrase(value);

function isAction(value: unknown) {
    if (!isRecord(value)) {
        return false;
    }
    return value.kind === 'turn'
        ? keysAre(value, ['kind', 'prompt']) && isText(value.prompt)
        : value.kind === 'job' &&
              keysAre(value, ['kind', 'name', 'version', 'seconds']) &&
              isText(value.name) &&
              isCount(value.version) &&
              isCount(value.seconds);
}

/**
 * `value` when it is a request's words of a shape this build knows, all
 * the way down; else undefined (shown as its stored English instead). A
 * stored row may come from an older or a newer build.
 */
export function checkApprovalWords(value: unknown): ApprovalWords | undefined {
    if (!isRecord(value) || !keysAre(value, ['code', 'values']) || !isRecord(value.values)) {
        return undefined;
    }
    const v = value.values;
    switch (value.code) {
        case 'schedule.create':
            return keysAre(v, ['title', 'cadence', 'cadencePhrase', 'timezone', 'firstRun', 'action']) &&
                isText(v.title) &&
                isText(v.cadence) &&
                isPhraseOrNull(v.cadencePhrase) &&
                isZone(v.timezone) &&
                isMs(v.firstRun) &&
                isAction(v.action)
                ? (value as unknown as ScheduleCreateWords)
                : undefined;
        case 'goal.set':
            return keysAre(v, ['title', 'cadence', 'cadencePhrase', 'detail']) &&
                isText(v.title) &&
                isText(v.cadence) &&
                isPhraseOrNull(v.cadencePhrase) &&
                (v.detail === null || isText(v.detail))
                ? (value as unknown as GoalSetWords)
                : undefined;
        case 'column.unit':
            return keysAre(v, ['dataset', 'table', 'column', 'kind', 'currency', 'minorUnits'], ['decimals']) &&
                [v.dataset, v.table, v.column].every(isText) &&
                typeof v.minorUnits === 'boolean' &&
                (v.decimals === undefined || (isCount(v.decimals) && v.decimals <= 10)) &&
                (v.kind === 'currency'
                    ? isText(v.currency) && /^[A-Z]{3}$/.test(v.currency)
                    : (v.kind === 'percent' || v.kind === 'number') && v.currency === null)
                ? (value as unknown as ColumnUnitWords)
                : undefined;
        default:
            return undefined;
    }
}

/** Stored words (a column's JSON), or undefined for none or a value this build can't read. */
export function parseApprovalWords(stored: string | null | undefined): ApprovalWords | undefined {
    if (!stored) {
        return undefined;
    }
    try {
        return checkApprovalWords(JSON.parse(stored));
    } catch {
        return undefined;
    }
}

/**
 * When a schedule first runs, in its own time zone: day, month, year and a
 * 24-hour clock, as the English was always written (en-GB's medium date and
 * short time, `22 Dec 2026, 09:00`). en-US keeps that form, so its text is
 * the stored English byte for byte; other locales get their own.
 */
const firstRunText = (at: number, zone: string, locale: string) =>
    dateTimeFormat(
        { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' },
        locale === 'en-US' ? 'en-GB' : locale,
    ).format(at);

/** The summary in `t`'s language; '' when a word is missing from every dictionary. */
function summaryOf(words: ApprovalWords, t: ApprovalWordsT): string {
    if (words.code === 'column.unit') {
        const { dataset, table, column, currency } = words.values;
        const text = t(`approvals.requests:column.${unitSentence(words.values)}`, {
            dataset,
            table,
            column,
            ...(currency ? { currency } : {}),
        });
        return text.slice(0, SUMMARY_MAX);
    }
    const { title } = words.values;
    const cadence = cadenceOf(words, t);
    const said =
        words.code === 'schedule.create'
            ? t('approvals.requests:schedule.summary', { title, cadence })
            : t('approvals.requests:goal.summary', { title, cadence });
    return said.slice(0, SUMMARY_MAX);
}

/** The words' own detail lines in `t`'s language; undefined when a word is missing from every dictionary. */
function detailsOf(words: ApprovalWords, t: ApprovalWordsT, locale: string): string[] | undefined {
    let lines: string[];
    if (words.code === 'schedule.create') {
        const { timezone, firstRun, action } = words.values;
        const cadence = cadenceOf(words, t);
        lines = [
            t('approvals.requests:schedule.cadence', {
                cadence,
                zone: timezone,
                firstRun: firstRunText(firstRun, timezone, locale),
            }),
            action.kind === 'turn'
                ? t('approvals.requests:schedule.turn', { prompt: action.prompt })
                : t('approvals.requests:schedule.job', {
                      name: action.name,
                      version: action.version,
                      seconds: action.seconds,
                  }),
            t('approvals.requests:schedule.manage'),
        ];
    } else if (words.code === 'column.unit') {
        lines = [
            t('approvals.requests:column.example', unitExample(words.values, locale)),
            t('approvals.requests:column.effect'),
            t('approvals.requests:column.undo'),
        ];
    } else {
        const { detail } = words.values;
        lines = [...(detail ? [detail] : []), t('approvals.requests:goal.runs')];
    }
    return lines.some((line) => !line) ? undefined : lines.map((line) => line.slice(0, DETAIL_MAX));
}

type ShownRequest = {
    summary: string;
    /** Absent in a view a client was given partly (a list's item): none then. */
    details?: readonly string[] | undefined;
    words?: ApprovalWords | null | undefined;
};

/**
 * What a person sees of a request, in their words: `t` reads
 * `approvals.requests` and `schedules.cadence` in their locale, and `locale` formats the first run's
 * date. A request without words, or words this build can't read or that a
 * dictionary lacks in every locale (`t` gave ''), shows its stored English,
 * summary and details together, never half of each. Detail lines the words
 * don't cover (a room's line the server adds after them) stay as stored.
 * A phrase cadence is in their words too; a cron shows as written. Plain text: a caller writing HTML escapes it,
 * as it escapes the stored English.
 */
export function approvalText(
    view: ShownRequest,
    t: ApprovalWordsT,
    locale: string,
): { summary: string; details: string[] } {
    const stored = view.details ?? [];
    const fallback = { summary: view.summary, details: [...stored] };
    const words = checkApprovalWords(view.words);
    const written =
        words &&
        writeAll(t, (tracked) => ({
            summary: summaryOf(words, tracked),
            details: detailsOf(words, tracked, locale),
        }));
    if (!written?.summary || !written.details || written.details.length > stored.length) {
        return fallback;
    }
    return { summary: written.summary, details: [...written.details, ...stored.slice(written.details.length)] };
}

/** A request's one line in the reader's words (`approvalText`'s summary): for a push, which shows only that. */
export function approvalSummary(view: Omit<ShownRequest, 'details'>, t: ApprovalWordsT): string {
    const words = checkApprovalWords(view.words);
    return (words && writeAll(t, (tracked) => summaryOf(words, tracked))) || view.summary;
}

/**
 * `write` with a `t` that notes every word it lacks (`''`, a cadence's
 * clock or weekday included): undefined then, as when writing throws (a
 * value Intl can't format), so the caller shows the stored text whole,
 * never a sentence with a word left out.
 */
function writeAll<T>(t: ApprovalWordsT, write: (tracked: ApprovalWordsT) => T): T | undefined {
    let missing = false;
    const tracked: ApprovalWordsT = (key, values) => {
        const said = t(key, values);
        if (!said) {
            missing = true;
        }
        return said;
    };
    try {
        const written = write(tracked);
        return missing ? undefined : written;
    } catch {
        return undefined;
    }
}

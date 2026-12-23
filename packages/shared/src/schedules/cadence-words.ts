/**
 * A schedule's cadence as structured words (docs/I18N.md "Schedule
 * wording"): what the server's `cadenceInWords` says in English, as data
 * a client renders in the reader's language. The server builds it
 * (`cadenceWords` in src/server/schedules/cadence.ts) beside the English,
 * which stays in the API as the fallback for clients that don't read this.
 *
 * Times are wall-clock times in the schedule's own zone, never converted to
 * the reader's: `{ hour: 9, minute: 0 }` is 09:00 wherever the reader is.
 * Weekdays are 0 (Sunday) to 6, months 1 to 12.
 */
import { dateTimeFormat } from '../locale.js';

export interface CadenceClock {
    hour: number;
    minute: number;
}

/** How often a cron runs within a day it runs on. */
export type CadenceCronTimes =
    /** Once an hour, `minute` past it (0: on the hour). */
    | { kind: 'hourly'; minute: number }
    /** Every `minutes` minutes, all day. */
    | { kind: 'step'; minutes: number }
    /** At these times of day (at most four). */
    | { kind: 'at'; times: CadenceClock[] };

export type CadenceWords =
    /** `every 15 minutes` */
    | { kind: 'minutes'; every: number }
    /** `every 2 hours`, at a clock time (`at 09:15`) or minutes past the hour (`at :30`). */
    | { kind: 'hours'; every: number; at?: CadenceClock; pastHour?: number }
    /** `every 3 days at 07:00` */
    | { kind: 'days'; every: number; at?: CadenceClock }
    /** `every 2 weeks on friday at 17:00` */
    | { kind: 'weeks'; every: number; weekday?: number; at?: CadenceClock }
    /**
     * A cron spelled out: its times, and the days it runs on (any day when
     * neither list is given; either one when both are, as in cron) and its
     * months (every month when not given).
     */
    | {
          kind: 'cron';
          times: CadenceCronTimes;
          weekdays?: number[];
          monthDays?: number[];
          months?: number[];
      }
    /** Any other cron, shown as itself (`Cron: *\/15 9-17 * * 1-5`). */
    | { kind: 'cron-text'; cron: string }
    /** A cadence that no longer parses, shown as written. */
    | { kind: 'text'; text: string };

/**
 * A cadence written as a phrase (`every day at 09:00`), not a cron: what
 * `cadenceNotation` puts back in the reader's words.
 */
export type CadencePhraseWords = Extract<CadenceWords, { kind: 'minutes' | 'hours' | 'days' | 'weeks' }>;

/** The weekdays by number (0 is Sunday), as the notation's keys name them. */
const NOTATION_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

/**
 * The keys `cadenceSentence` reads, all in the `schedules.cadence`
 * namespace. Each variant (with a time, on a weekday, in some months) is
 * a key of its own rather than an i18next context: a locale that has the
 * plain form but not a variant then falls back to en-US's variant, never
 * to its own plain form, which would drop the time or the days.
 */
export type CadenceKey = `schedules.cadence:${
    | 'clock'
    | 'list.two'
    | 'list.more'
    | 'phrase.minutes'
    | 'phrase.hours'
    | 'phrase.hours-at'
    | 'phrase.hours-past'
    | 'phrase.days'
    | 'phrase.days-at'
    | 'phrase.weeks'
    | 'phrase.weeks-at'
    | 'phrase.weeks-on'
    | 'phrase.weeks-on-at'
    | 'cron.at'
    | 'cron.at-months'
    | 'cron.every'
    | 'cron.every-days'
    | 'cron.every-months'
    | 'cron.every-days-months'
    | 'cron.hourly'
    | 'cron.hourly-past'
    | 'cron.step'
    | 'cron.every-day'
    | 'cron.weekdays'
    | 'cron.weekdays-at'
    | 'cron.named'
    | 'cron.named-at'
    | 'cron.month-days'
    | 'cron.month-days-or-weekdays'
    | 'cron.month-days-or-named'
    | 'cron.raw'
    | 'notation.minutes'
    | 'notation.hours'
    | 'notation.hours-at'
    | 'notation.hours-past'
    | 'notation.days'
    | 'notation.days-at'
    | 'notation.weeks'
    | 'notation.weeks-at'
    | 'notation.weeks-on'
    | 'notation.weeks-on-at'
    | `notation.day.${(typeof NOTATION_DAYS)[number]}`}`;

/** A translate function for the `schedules.cadence` namespace (the client's `t`, or i18next's). */
export type CadenceT = (key: CadenceKey, values?: Record<string, unknown>) => string;

/** A fixed date for an hour and minute, read in UTC so the reader's zone never moves it. */
const clockDate = (at: CadenceClock) => new Date(Date.UTC(2023, 0, 1, at.hour, at.minute));
/** The dictionary's clock format, read in UTC: the time is the schedule's wall clock. */
const UTC = { at: { timeZone: 'UTC' } };

const pad = (n: number) => String(n).padStart(2, '0');

/** A weekday's name in `locale`, from Intl (2023-01-01 was a Sunday). */
export const weekdayName = (day: number, locale: string) =>
    dateTimeFormat({ weekday: 'long', timeZone: 'UTC' }, locale).format(new Date(Date.UTC(2023, 0, 1 + day)));

/** A month's name (1 to 12) in `locale`, from Intl. */
export const monthName = (month: number, locale: string) =>
    dateTimeFormat({ month: 'long', timeZone: 'UTC' }, locale).format(new Date(Date.UTC(2023, month - 1, 1)));

const upperFirst = (text: string, locale: string) => text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);

/**
 * The cadence in the reader's words: `t` reads `schedules.cadence` in
 * their locale, and `locale` names the weekdays and months (Intl). In
 * en-US it is `cadenceInWords`'s English, byte for byte
 * (tests/schedule-cadence-i18n.test.ts).
 */
export function cadenceSentence(words: CadenceWords, t: CadenceT, locale: string): string {
    const clock = (at: CadenceClock) => t('schedules.cadence:clock', { at: clockDate(at), formatParams: UTC });
    // "a, b and c": the dictionary's words, not Intl.ListFormat, whose
    // en-US adds a comma before "and" that the English never had.
    const list = (items: string[]): string =>
        items.length < 2
            ? items.join('')
            : items.length === 2
              ? t('schedules.cadence:list.two', { first: items[0], second: items[1] })
              : t('schedules.cadence:list.more', { first: items[0], rest: list(items.slice(1)) });
    switch (words.kind) {
        case 'text':
            return words.text;
        case 'cron-text':
            return t('schedules.cadence:cron.raw', { cron: words.cron });
        case 'minutes':
            return t('schedules.cadence:phrase.minutes', { count: words.every });
        case 'hours':
            return words.pastHour !== undefined
                ? t('schedules.cadence:phrase.hours-past', { count: words.every, minute: pad(words.pastHour) })
                : words.at
                  ? t('schedules.cadence:phrase.hours-at', { count: words.every, time: clock(words.at) })
                  : t('schedules.cadence:phrase.hours', { count: words.every });
        case 'days':
            return words.at
                ? t('schedules.cadence:phrase.days-at', { count: words.every, time: clock(words.at) })
                : t('schedules.cadence:phrase.days', { count: words.every });
        case 'weeks': {
            const count = words.every;
            const day = words.weekday === undefined ? undefined : weekdayName(words.weekday, locale);
            const time = words.at && clock(words.at);
            return day
                ? time
                    ? t('schedules.cadence:phrase.weeks-on-at', { count, day, time })
                    : t('schedules.cadence:phrase.weeks-on', { count, day })
                : time
                  ? t('schedules.cadence:phrase.weeks-at', { count, time })
                  : t('schedules.cadence:phrase.weeks', { count });
        }
        case 'cron':
            break;
    }
    const at = words.times.kind === 'at';
    const times =
        words.times.kind === 'at'
            ? list(words.times.times.map(clock))
            : words.times.kind === 'hourly'
              ? words.times.minute
                  ? t('schedules.cadence:cron.hourly-past', { minute: pad(words.times.minute) })
                  : t('schedules.cadence:cron.hourly')
              : t('schedules.cadence:cron.step', { count: words.times.minutes });
    const workweek = words.weekdays?.join() === '1,2,3,4,5';
    const named = words.weekdays && !workweek ? list(words.weekdays.map((day) => weekdayName(day, locale))) : '';
    const monthDays = words.monthDays && list(words.monthDays.map(String));
    const days = monthDays
        ? words.weekdays
            ? workweek
                ? t('schedules.cadence:cron.month-days-or-weekdays', { days: monthDays })
                : t('schedules.cadence:cron.month-days-or-named', { days: monthDays, weekdays: named })
            : t('schedules.cadence:cron.month-days', { days: monthDays })
        : words.weekdays
          ? workweek
              ? t(at ? 'schedules.cadence:cron.weekdays-at' : 'schedules.cadence:cron.weekdays')
              : t(at ? 'schedules.cadence:cron.named-at' : 'schedules.cadence:cron.named', { days: named })
          : at
            ? t('schedules.cadence:cron.every-day')
            : '';
    const months = words.months?.length ? list(words.months.map((month) => monthName(month, locale))) : '';
    const said = at
        ? months
            ? t('schedules.cadence:cron.at-months', { days, times, months })
            : t('schedules.cadence:cron.at', { days, times })
        : days && months
          ? t('schedules.cadence:cron.every-days-months', { times, days, months })
          : days
            ? t('schedules.cadence:cron.every-days', { times, days })
            : months
              ? t('schedules.cadence:cron.every-months', { times, months })
              : t('schedules.cadence:cron.every', { times });
    return upperFirst(said, locale);
}

/**
 * A phrase cadence as the person or socio wrote it, in the reader's words:
 * `every day at 09:00`, `every 2 weeks on friday at 17:00`. It reads
 * mid-sentence, after a socio's name or before the time zone (the
 * Schedules list, a goal's line, a socio's Scheduled panel). In en-US it
 * is the stored notation, byte for byte (tests/schedule-cadence-i18n.test.ts);
 * a cron has no words here and shows as written.
 */
export function cadenceNotation(words: CadencePhraseWords, t: CadenceT): string {
    const clock = (at: CadenceClock) => t('schedules.cadence:clock', { at: clockDate(at), formatParams: UTC });
    const count = words.every;
    switch (words.kind) {
        case 'minutes':
            return t('schedules.cadence:notation.minutes', { count });
        case 'hours':
            return words.pastHour !== undefined
                ? t('schedules.cadence:notation.hours-past', { count, minute: pad(words.pastHour) })
                : words.at
                  ? t('schedules.cadence:notation.hours-at', { count, time: clock(words.at) })
                  : t('schedules.cadence:notation.hours', { count });
        case 'days':
            return words.at
                ? t('schedules.cadence:notation.days-at', { count, time: clock(words.at) })
                : t('schedules.cadence:notation.days', { count });
        case 'weeks': {
            const day =
                words.weekday === undefined
                    ? undefined
                    : t(`schedules.cadence:notation.day.${NOTATION_DAYS[words.weekday]}`);
            const time = words.at && clock(words.at);
            return day
                ? time
                    ? t('schedules.cadence:notation.weeks-on-at', { count, day, time })
                    : t('schedules.cadence:notation.weeks-on', { count, day })
                : time
                  ? t('schedules.cadence:notation.weeks-at', { count, time })
                  : t('schedules.cadence:notation.weeks', { count });
        }
    }
}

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

/** The keys `cadenceSentence` reads, all in the `schedules.cadence` namespace. */
export type CadenceKey =
    | 'schedules.cadence:clock'
    | 'schedules.cadence:list.two'
    | 'schedules.cadence:list.more'
    | 'schedules.cadence:phrase.minutes'
    | 'schedules.cadence:phrase.hours'
    | 'schedules.cadence:phrase.days'
    | 'schedules.cadence:phrase.weeks'
    | 'schedules.cadence:cron.at'
    | 'schedules.cadence:cron.every'
    | 'schedules.cadence:cron.hourly'
    | 'schedules.cadence:cron.step'
    | 'schedules.cadence:cron.every-day'
    | 'schedules.cadence:cron.weekdays'
    | 'schedules.cadence:cron.named'
    | 'schedules.cadence:cron.month-days'
    | 'schedules.cadence:cron.month-days-or-weekdays'
    | 'schedules.cadence:cron.month-days-or-named'
    | 'schedules.cadence:cron.raw';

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
            return t('schedules.cadence:phrase.hours', {
                count: words.every,
                ...(words.pastHour !== undefined
                    ? { context: 'past', minute: pad(words.pastHour) }
                    : words.at
                      ? { context: 'at', time: clock(words.at) }
                      : {}),
            });
        case 'days':
            return t('schedules.cadence:phrase.days', {
                count: words.every,
                ...(words.at ? { context: 'at', time: clock(words.at) } : {}),
            });
        case 'weeks': {
            const day = words.weekday === undefined ? undefined : weekdayName(words.weekday, locale);
            const context = day ? (words.at ? 'on-at' : 'on') : words.at ? 'at' : undefined;
            return t('schedules.cadence:phrase.weeks', {
                count: words.every,
                ...(context ? { context } : {}),
                ...(day ? { day } : {}),
                ...(words.at ? { time: clock(words.at) } : {}),
            });
        }
        case 'cron':
            break;
    }
    const at = words.times.kind === 'at';
    const sentence = at ? 'at' : undefined;
    const times =
        words.times.kind === 'at'
            ? list(words.times.times.map(clock))
            : words.times.kind === 'hourly'
              ? t(
                    'schedules.cadence:cron.hourly',
                    words.times.minute ? { context: 'past', minute: pad(words.times.minute) } : {},
                )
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
              ? t('schedules.cadence:cron.weekdays', sentence ? { context: sentence } : {})
              : t('schedules.cadence:cron.named', { days: named, ...(sentence ? { context: sentence } : {}) })
          : at
            ? t('schedules.cadence:cron.every-day')
            : '';
    const months = words.months?.length ? list(words.months.map((month) => monthName(month, locale))) : '';
    const said = at
        ? t('schedules.cadence:cron.at', { days, times, ...(months ? { context: 'months', months } : {}) })
        : t('schedules.cadence:cron.every', {
              times,
              ...(days ? { days } : {}),
              ...(months ? { months } : {}),
              ...(days || months ? { context: days && months ? 'days-months' : days ? 'days' : 'months' } : {}),
          });
    return upperFirst(said, locale);
}

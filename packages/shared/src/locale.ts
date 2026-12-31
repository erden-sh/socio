/**
 * The one place that picks the locale for text the app sorts and formats.
 *
 * `APP_LOCALE` (en-US) is the default and the source language. The web
 * client sets the active locale to the UI's (`setActiveLocale`, called by
 * `@socio/i18n` when the language changes), so every helper here follows
 * the UI. A server-rendered page renders in the request's locale through a
 * reader scoped to that request (`scopeActiveLocale`), so it sorts and
 * formats the same way as the browser that hydrates it, whatever the
 * browser's or the server's own language (Node follows `LANG`; a Swedish
 * browser puts Ä after Z). Nothing else sets it, so the server's own text
 * stays en-US.
 *
 * The formatters these helpers make follow the active locale at each call,
 * so one made at module load or kept in a cache is safe across requests.
 * A cache of formatters made with `new Intl.*` must key on the locale
 * (tests/integration/intl-caches.test.ts).
 *
 * Times are separate: `<LocalTime>` renders UTC on the server and the
 * reader's own words after hydration.
 */
export const APP_LOCALE = 'en-US';

let active = APP_LOCALE;
let scoped: (() => string | undefined) | undefined;

/** The UI's locale: the request's while a page renders on the server, else the one set last (en-US by default). */
export const activeLocale = (): string => scoped?.() ?? active;

/** Sets the UI's locale (the web client, when its language changes). */
export function setActiveLocale(locale: string) {
    active = locale;
}

/**
 * Reads the active locale from somewhere scoped to one request (the page
 * renderer's async context); undefined there means the default. Pass
 * undefined to remove it.
 */
export function scopeActiveLocale(read: (() => string | undefined) | undefined) {
    scoped = read;
}

/** One instance per locale: building an Intl object is slow, and the set of locales is small. */
const perLocale = <T>(make: (locale: string) => T) => {
    const made = new Map<string, T>();
    return (locale: string): T => {
        let found = made.get(locale);
        if (found === undefined) {
            found = make(locale);
            made.set(locale, found);
        }
        return found;
    };
};

/**
 * A formatter that follows the active locale: each call (`format`,
 * `formatToParts`, `resolvedOptions`…) goes to the instance for the locale
 * active then, made once per locale. So a formatter made once at module
 * load, or kept in a cache, never carries one request's locale into
 * another's: the cache key needs no locale, because the formatter has one
 * per locale inside. With an explicit `locale`, the factories below return
 * a plain instance for it instead.
 */
function following<T extends object>(make: (locale: string) => T): T {
    const instance = perLocale(make);
    return new Proxy(instance(APP_LOCALE), {
        get(_target, property) {
            const current = instance(activeLocale()) as Record<PropertyKey, unknown>;
            const value = current[property];
            return typeof value === 'function' ? value.bind(current) : value;
        },
    });
}

const collator = perLocale((locale) => new Intl.Collator(locale));

/** Orders display text (names, titles) for `Array.prototype.sort`. */
export const compareText = (a: string, b: string) => collator(activeLocale()).compare(a, b);

/** Lower-cases text for matching a search, the same everywhere. */
export const lowerText = (text: string) => text.toLocaleLowerCase(activeLocale());

/** A number formatter in the active locale at each call (`1,234.5` in en-US), or in `locale`. */
export const numberFormat = (options?: Intl.NumberFormatOptions, locale?: string): Intl.NumberFormat =>
    locale === undefined
        ? following((active) => new Intl.NumberFormat(active, options))
        : new Intl.NumberFormat(locale, options);

const plain = numberFormat();

/** A count or amount in the active locale: `12,345`. */
export const formatNumber = (value: number) => plain.format(value);

/**
 * A date and time formatter in the active locale at each call (`Oct 15,
 * 3:04 PM` in en-US), or in `locale`. In the reader's time zone: render it
 * through `<LocalTime>`.
 */
export const dateTimeFormat = (options?: Intl.DateTimeFormatOptions, locale?: string): Intl.DateTimeFormat =>
    locale === undefined
        ? following((active) => new Intl.DateTimeFormat(active, options))
        : new Intl.DateTimeFormat(locale, options);

/** A relative time formatter (`in 3 days`, `yesterday`) in the active locale at each call, or in `locale`. */
export const relativeTimeFormat = (
    options?: Intl.RelativeTimeFormatOptions,
    locale?: string,
): Intl.RelativeTimeFormat =>
    locale === undefined
        ? following((active) => new Intl.RelativeTimeFormat(active, options))
        : new Intl.RelativeTimeFormat(locale, options);

/** A list formatter (`Ada, Alice, and Bob`) in the active locale at each call, or in `locale`. */
export const listFormat = (options?: Intl.ListFormatOptions, locale?: string): Intl.ListFormat =>
    locale === undefined
        ? following((active) => new Intl.ListFormat(active, options))
        : new Intl.ListFormat(locale, options);

/** The plural rules (`one`, `few`, `other`…) of the active locale at each call, or of `locale`. */
export const pluralRules = (options?: Intl.PluralRulesOptions, locale?: string): Intl.PluralRules =>
    locale === undefined
        ? following((active) => new Intl.PluralRules(active, options))
        : new Intl.PluralRules(locale, options);

/**
 * A language's name (`es-US` → `español (Estados Unidos)` in `es-US`,
 * `Spanish (United States)` in `en-US`), in `inLocale` (the active locale by
 * default); the tag itself where the engine can't name it.
 */
export function languageName(tag: string, inLocale: string = activeLocale()): string {
    try {
        return new Intl.DisplayNames([inLocale], { type: 'language' }).of(tag) ?? tag;
    } catch {
        return tag;
    }
}

/** A currency as amounts are said to be in it (`USD` → `US dollars`), in the active locale; the code itself where the engine can't name it. */
export function currencyName(code: string): string {
    try {
        const parts = numberFormat({ style: 'currency', currency: code, currencyDisplay: 'name' }).formatToParts(2);
        return parts.find(({ type }) => type === 'currency')?.value ?? code;
    } catch {
        return code;
    }
}

const daysFormat = dateTimeFormat({ dateStyle: 'medium', timeZone: 'UTC' });
const dayMonth = dateTimeFormat({ month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * Two calendar dates (`2026-11-30`) as one stretch: "Nov 30 – Dec 29, 2026". Hermes, which runs the
 * phone app, has no `formatRange`: there the two dates stand side by side, the year once when they share it.
 */
export function daysText(from: string, to: string): string {
    const [start, end] = [from, to].map((day) => Date.parse(`${day.slice(0, 10)}T00:00:00Z`)) as [number, number];
    if (typeof daysFormat.formatRange === 'function') {
        // oxlint-disable-next-line socio/hermes -- checked for above
        return daysFormat.formatRange(start, end);
    }
    if (start === end) {
        return daysFormat.format(end);
    }
    const first = from.slice(0, 4) === to.slice(0, 4) ? dayMonth : daysFormat;
    return `${first.format(start)}\u2009–\u2009${daysFormat.format(end)}`;
}

const shortMonth = dateTimeFormat({ month: 'short', timeZone: 'UTC' });
const monthYear = dateTimeFormat({ month: 'short', year: 'numeric', timeZone: 'UTC' });

/** The quarter that starts on a calendar date (`2026-04-01`), by its months: "Apr – Jun 2026", or without the year. */
export function quarterText(from: string, year: boolean): string {
    const start = Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
    const end = new Date(start).setUTCMonth(new Date(start).getUTCMonth() + 2);
    const format = year ? monthYear : shortMonth;
    if (typeof format.formatRange === 'function') {
        // oxlint-disable-next-line socio/hermes -- checked for above
        return format.formatRange(start, end);
    }
    return `${shortMonth.format(start)}\u2009–\u2009${format.format(end)}`;
}

import type { i18n as I18n } from 'i18next';

/**
 * Which locales translate every en-US string, by page instance: their
 * manifest coverage is 1. A complete locale's dictionary is enough by
 * itself; any other may be sparse, and needs en-US's words behind it, or
 * its missing keys would show (on-demand.tsx). page-instance.ts registers
 * each instance's manifest as it learns it.
 */
const coverage = new WeakMap<object, (locale: string) => number | undefined>();

const keyOf = (i18n: I18n) => (i18n as { __original?: object }).__original ?? i18n;

/** Registers how to read `i18n`'s manifest coverage (the latest manifest, at each call). */
export function registerCoverage(i18n: I18n, read: (locale: string) => number | undefined) {
    coverage.set(keyOf(i18n), read);
}

/**
 * Whether `locale` translates every en-US string, by `i18n`'s manifest.
 * An instance with no manifest (not a page's: one made by hand, in a
 * test) has only what it was given, and that counts as complete.
 */
export function isCompleteLocale(i18n: I18n, locale: string): boolean {
    const read = coverage.get(keyOf(i18n));
    return !read || (read(locale) ?? 0) >= 1;
}

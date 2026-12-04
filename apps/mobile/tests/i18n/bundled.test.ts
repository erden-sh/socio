import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { PSEUDO_LOCALE, SUPPORTED_LOCALES } from '@socio/i18n/registry';

import { APP_NAMESPACES, BUNDLED, bundledFrom } from '../../src/i18n/bundled';
import { appLocales } from '../../src/i18n/choice';
import { contextOf, localeFilesCall } from '../helpers/locale-files';

// Every shipped locale's file of an app namespace is bundled, as it is on disk, with no import to
// add: src/i18n/locale-files.ts finds the files as Metro bundles (require.context), and a
// translation export's pull request changes only locale files.
const locales = join(import.meta.dirname, '../../../../packages/i18n/locales');

/** What packages/i18n/locales holds of the app's namespaces, read from disk. */
function onDisk(root: string) {
    const found: Record<string, Record<string, unknown>> = {};
    for (const locale of readdirSync(root)) {
        for (const ns of APP_NAMESPACES) {
            const file = join(root, locale, `${ns}.json`);
            if (existsSync(file)) {
                found[locale] = { ...found[locale], [ns]: JSON.parse(readFileSync(file, 'utf8')) };
            }
        }
    }
    return found;
}

const scratch = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'socio-bundled-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('the bundled dictionaries', () => {
    it('are exactly the files of the app’s namespaces under packages/i18n/locales', () => {
        expect(BUNDLED).toEqual(onDisk(locales));
        expect(Object.keys(BUNDLED).every((locale) => SUPPORTED_LOCALES.includes(locale as never))).toBe(true);
        expect(BUNDLED).not.toHaveProperty(PSEUDO_LOCALE);
    });

    it('read packages/i18n/locales, and the filter names exactly APP_NAMESPACES’ files', () => {
        const { directory, filter } = localeFilesCall();
        expect(directory).toBe(locales);
        for (const ns of APP_NAMESPACES) {
            expect(filter.test(`./es-419/${ns}.json`), ns).toBe(true);
        }
        for (const key of [
            './es-419/activity.json',
            './es-419/app.getting-in.json.bak',
            './common.json',
            './es-419/x/common.json',
        ]) {
            expect(filter.test(key), key).toBe(false);
        }
    });

    it('take a locale’s file as soon as it exists, and bundled isn’t shown until it passes the gate', () => {
        // A copy of the locales with no es-419 file of the app's namespaces, then with one, as an
        // export would add it. The live catalog is left alone: which translations it holds changes
        // with every export, which may touch only locale files.
        const copy = join(scratch, 'locales');
        cpSync(locales, copy, { recursive: true });
        for (const ns of APP_NAMESPACES) {
            rmSync(join(copy, 'es-419', `${ns}.json`), { force: true });
        }
        const { filter } = localeFilesCall();
        const before = bundledFrom(contextOf(copy, filter));
        expect(before).not.toHaveProperty('es-419');
        expect(before['en-US']).toEqual(BUNDLED['en-US']);

        mkdirSync(join(copy, 'es-419'), { recursive: true });
        writeFileSync(
            join(copy, 'es-419', 'app.getting-in.json'),
            JSON.stringify({ probe: { empty: 'Ingresa la dirección.' } }),
        );
        const after = bundledFrom(contextOf(copy, filter));
        expect(after['es-419']).toEqual({ 'app.getting-in': { probe: { empty: 'Ingresa la dirección.' } } });
        expect(after['en-US']).toEqual(BUNDLED['en-US']);
        // Bundled is not shown: one string of the app's words is far under the coverage gate.
        expect(appLocales(after, APP_NAMESPACES).eligible).toEqual(['en-US']);
    });

    it('unwrap a module’s default and leave out other namespaces’ files', () => {
        const files = Object.assign(
            (key: string) => (key === './en-US/common.json' ? { default: { product: 'Socio' } } : { title: 'x' }),
            { keys: () => ['./en-US/common.json', './en-US/activity.json'] },
        );
        expect(bundledFrom(files)).toEqual({ 'en-US': { common: { product: 'Socio' } } });
    });
});

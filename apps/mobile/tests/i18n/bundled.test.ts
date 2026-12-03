import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { PSEUDO_LOCALE, SUPPORTED_LOCALES } from '@socio/i18n/registry';

import { APP_NAMESPACES, BUNDLED } from '../../src/i18n/bundled';

// Every shipped locale's file of an app namespace is bundled, as it is on disk.
const locales = join(import.meta.dirname, '../../../../packages/i18n/locales');

describe('the bundled dictionaries', () => {
    it('are exactly the files of the app’s namespaces under packages/i18n/locales', () => {
        const onDisk: Record<string, Record<string, unknown>> = {};
        for (const locale of readdirSync(locales)) {
            for (const ns of APP_NAMESPACES) {
                const file = join(locales, locale, `${ns}.json`);
                if (existsSync(file)) {
                    onDisk[locale] = { ...onDisk[locale], [ns]: JSON.parse(readFileSync(file, 'utf8')) };
                }
            }
        }
        expect(BUNDLED).toEqual(onDisk);
        expect(Object.keys(BUNDLED).every((locale) => SUPPORTED_LOCALES.includes(locale as never))).toBe(true);
        expect(BUNDLED).not.toHaveProperty(PSEUDO_LOCALE);
    });
});

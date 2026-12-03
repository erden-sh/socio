import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';

import { APP_NAMESPACES, BUNDLED } from '../../src/i18n/bundled';
import { appLocales, bundledEntry, resolveAppLocale } from '../../src/i18n/choice';

// Made-up dictionaries: es-419 translates common fully, es-US only differs in
// one word (sparse over es-419), pt-BR translates half.
const english: Dictionary = {
    product: 'Socio',
    save: 'Save',
    items_one: '{{count}} item',
    items_other: '{{count}} items',
};
const bundled: Record<string, Record<string, Dictionary>> = {
    'en-US': { common: english },
    'es-419': {
        common: {
            product: 'Socio',
            save: 'Guardar',
            items_one: '{{count}} elemento',
            items_other: '{{count}} elementos',
        },
    },
    'es-US': { common: { save: 'Salvar' } },
    'pt-BR': { common: { save: 'Salvar' } },
};
const locales = appLocales(bundled, ['common']);
const ALL = {
    eligible: ['en-US', 'es-419', 'es-US', 'pt-BR'],
    explicit: ['en-US', 'es-419', 'es-US', 'pt-BR', 'en-XA'],
};

describe('which locales the app may show', () => {
    it('takes en-US and each locale whose bundled words pass the gate through its chain', () => {
        expect(bundledEntry(bundled, ['common'], 'es-US')).toMatchObject({ coverage: 1, missingEssential: 0 });
        expect(bundledEntry(bundled, ['common'], 'pt-BR')).toMatchObject({ coverage: 1 / 3, missingEssential: 2 });
        expect(locales).toEqual({
            eligible: ['en-US', 'es-419', 'es-US'],
            explicit: ['en-US', 'es-419', 'es-US', 'en-XA'],
        });
    });

    it('in this build, en-US and Spanish: es-419 has the getting-in words, and es-US falls back to it', () => {
        expect(appLocales(BUNDLED, APP_NAMESPACES)).toEqual({
            eligible: ['en-US', 'es-419', 'es-US'],
            explicit: ['en-US', 'es-419', 'es-US', 'en-XA'],
        });
    });
});

describe('the app’s language: preference, then the device, then its closest locale, then en-US', () => {
    it('takes the workspace’s saved preference over the device', () => {
        expect(resolveAppLocale({ preference: 'es-US', device: ['en-US'] }, ALL)).toBe('es-US');
        expect(resolveAppLocale({ preference: 'en-XA', device: ['es-419'] }, ALL)).toBe('en-XA');
    });

    it('ignores a preference it can’t show: unregistered, not over the gate, or not written exactly', () => {
        expect(resolveAppLocale({ preference: 'pt-BR', device: ['es-MX'] }, locales)).toBe('es-419');
        expect(resolveAppLocale({ preference: 'fr-FR', device: ['es-US'] }, ALL)).toBe('es-US');
        expect(resolveAppLocale({ preference: 'es-us', device: [] }, ALL)).toBe('en-US');
    });

    it('takes the device’s language as it is, then its closest, in the device’s order', () => {
        expect(resolveAppLocale({ preference: null, device: ['es-US', 'en-US'] }, ALL)).toBe('es-US');
        expect(resolveAppLocale({ device: ['es-MX', 'en-US'] }, ALL)).toBe('es-419');
        expect(resolveAppLocale({ device: ['pt-PT'] }, ALL)).toBe('pt-BR');
        expect(resolveAppLocale({ device: ['de-DE', 'pt-BR'] }, ALL)).toBe('pt-BR');
    });

    it('falls back to en-US, and never negotiates the pseudo-locale', () => {
        expect(resolveAppLocale({ device: ['de-DE', 'fr-FR'] }, ALL)).toBe('en-US');
        expect(resolveAppLocale({ device: [] }, ALL)).toBe('en-US');
        expect(resolveAppLocale({ device: ['en-XA'] }, ALL)).toBe('en-US');
        // pt-BR's words aren't over the gate here: a Portuguese phone reads en-US.
        expect(resolveAppLocale({ device: ['pt-BR'] }, locales)).toBe('en-US');
    });
});

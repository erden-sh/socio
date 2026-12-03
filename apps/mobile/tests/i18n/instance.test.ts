import { afterEach, describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { setMissingKeyListener } from '@socio/i18n/missing-keys';
import { activeLocale, APP_LOCALE, setActiveLocale } from '@socio/shared/locale';

import { createAppI18n } from '../../src/i18n/instance';

afterEach(() => {
    setActiveLocale(APP_LOCALE);
    setMissingKeyListener(undefined);
});

const english: Dictionary = {
    product: 'Socio',
    title: 'Settings',
    files_one: '{{count, number}} file',
    files_other: '{{count, number}} files',
};
const bundled: Record<string, Record<string, Dictionary>> = {
    'en-US': { common: english },
    // es-419 lacks `title`.
    'es-419': {
        common: { product: 'Socio', files_one: '{{count, number}} archivo', files_other: '{{count, number}} archivos' },
    },
    'es-US': { common: { product: 'Socio US' } },
};

describe('the app’s i18next instance', () => {
    it('falls back to en-US for a key es-419 lacks, never to the key, and reports no miss', () => {
        const missed: string[] = [];
        setMissingKeyListener((key) => missed.push(key));
        const { i18n } = createAppI18n('es-419', bundled, ['common']);
        expect(i18n.language).toBe('es-419');
        expect(i18n.t('common:title')).toBe('Settings');
        expect(i18n.t('common:files', { count: 2 })).toBe('2 archivos');
        // es-US is sparse over es-419, then en-US.
        const us = createAppI18n('es-US', bundled, ['common']).i18n;
        expect(us.t('common:product')).toBe('Socio US');
        expect(us.t('common:files', { count: 1 })).toBe('1 archivo');
        expect(us.t('common:title')).toBe('Settings');
        expect(missed).toEqual([]);
    });

    it('switches language at once, and Intl follows it', () => {
        const app = createAppI18n('en-US', bundled, ['common']);
        app.setLanguage('es-419');
        expect(app.i18n.language).toBe('es-419');
        expect(activeLocale()).toBe('es-419');
        expect(app.i18n.t('common:files', { count: 1234 })).toBe('1,234 archivos');
    });

    it('shows en-XA as en-US’s words accented, with en-US’s Intl', () => {
        const app = createAppI18n('en-US', bundled, ['common']);
        app.setLanguage('en-XA');
        expect(app.i18n.t('common:title')).toBe('[Šéţţîñĝš ~~~]');
        expect(app.i18n.t('common:files', { count: 1234 })).toBe('[1,234 ƒîļéš ~~]');
        expect(activeLocale()).toBe('en-US');
    });

    it('takes a server’s copy of a namespace whole, and puts the bundled one back', () => {
        const app = createAppI18n('es-419', bundled, ['common']);
        app.setServerWords('es-419', 'common', { title: 'Ajustes' });
        expect(app.i18n.t('common:title')).toBe('Ajustes');
        // Whole: the bundled es-419 words it lacks fall through to en-US.
        expect(app.i18n.t('common:files', { count: 2 })).toBe('2 files');
        app.resetServerWords();
        expect(app.i18n.t('common:title')).toBe('Settings');
        expect(app.i18n.t('common:files', { count: 2 })).toBe('2 archivos');
    });

    it('makes en-XA again from a server’s en-US words', () => {
        const app = createAppI18n('en-XA', bundled, ['common']);
        app.setServerWords('en-US', 'common', { ...english, title: 'Preferences' });
        expect(app.i18n.t('common:title')).toMatch(/^\[Þŕéƒéŕéñçéš/);
        app.resetServerWords();
        expect(app.i18n.t('common:title')).toBe('[Šéţţîñĝš ~~~]');
    });
});

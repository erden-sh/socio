import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { relativeTimeFormat } from '@socio/shared/locale';

// The app's Intl polyfills (src/i18n/polyfills.ts) as Hermes gets them: Node has
// every constructor, so the ones Hermes lacks (PluralRules, RelativeTimeFormat,
// ListFormat, Locale) are taken away first, and NumberFormat is forced anyway.
// Then plurals and relative times go through i18next and Socio's formatters.

const MISSING = ['PluralRules', 'RelativeTimeFormat', 'ListFormat', 'Locale'] as const;
const intl = Intl as unknown as Record<string, unknown>;
const originals = new Map<string, PropertyDescriptor | undefined>();
const nbsp = (text: string) => text.replace(/[  ]/g, ' ');

beforeAll(async () => {
    for (const name of [...MISSING, 'NumberFormat']) {
        originals.set(name, Object.getOwnPropertyDescriptor(Intl, name));
    }
    originals.set('toLocaleString', Object.getOwnPropertyDescriptor(Number.prototype, 'toLocaleString'));
    for (const name of MISSING) {
        Reflect.deleteProperty(Intl, name);
    }
    await import('../../src/i18n/polyfills');
});

afterAll(() => {
    for (const [name, descriptor] of originals) {
        if (descriptor) {
            Object.defineProperty(name === 'toLocaleString' ? Number.prototype : Intl, name, descriptor);
        }
    }
});

describe('Intl through the polyfills, as on Hermes', () => {
    it('installs formatjs’s constructors, with data only for en, es and pt', () => {
        for (const name of [...MISSING, 'NumberFormat']) {
            expect(intl[name], name).not.toBe(originals.get(name)?.value);
        }
        expect(
            (Intl.PluralRules as unknown as { supportedLocalesOf(l: string[]): string[] }).supportedLocalesOf([
                'en-US',
                'es-419',
                'pt-BR',
                'de-DE',
            ]),
        ).toEqual(['en-US', 'es-419', 'pt-BR']);
        // A language it has no data for formats as en, never throws.
        expect(new Intl.NumberFormat('de-DE').format(1234.5)).toBe('1,234.5');
    });

    it('pluralizes through i18next in each shipped language', async () => {
        const { createAppI18n } = await import('../../src/i18n/instance');
        const bundled = {
            'en-US': { common: { files_one: '{{count, number}} file', files_other: '{{count, number}} files' } },
            'es-419': { common: { files_one: '{{count, number}} archivo', files_other: '{{count, number}} archivos' } },
            'pt-BR': {
                common: {
                    files_one: '{{count, number}} arquivo',
                    files_many: '{{count, number}} de arquivos',
                    files_other: '{{count, number}} arquivos',
                },
            },
        };
        const app = createAppI18n('en-US', bundled, ['common']);
        expect([1, 2].map((count) => app.i18n.t('common:files', { count }))).toEqual(['1 file', '2 files']);
        app.setLanguage('es-419');
        expect([1, 1234.5].map((count) => app.i18n.t('common:files', { count }))).toEqual([
            '1 archivo',
            '1,234.5 archivos',
        ]);
        app.setLanguage('pt-BR');
        expect([1, 2, 1_000_000].map((count) => app.i18n.t('common:files', { count }))).toEqual([
            '1 arquivo',
            '2 arquivos',
            '1.000.000 de arquivos',
        ]);
        expect(new Intl.PluralRules('en-US', { type: 'ordinal' }).select(2)).toBe('two');
    });

    it('formats relative times, lists and numbers in each shipped language', async () => {
        const { createAppI18n } = await import('../../src/i18n/instance');
        const words = { ago: '{{days, relativetime(range: day)}}', who: '{{names, list}}', size: '{{n, bytes}}' };
        const app = createAppI18n('en-US', { 'en-US': { common: words } }, ['common']);
        const say = () => [
            app.i18n.t('common:ago', { days: -1 }),
            app.i18n.t('common:ago', { days: 3 }),
            app.i18n.t('common:who', { names: ['Ada', 'Bob', 'Cy'] }),
            nbsp(app.i18n.t('common:size', { n: 2_500_000 })),
        ];
        expect(say()).toEqual(['yesterday', 'in 3 days', 'Ada, Bob, and Cy', '2.5 MB']);
        app.setLanguage('es-419');
        expect(say()).toEqual(['ayer', 'dentro de 3 días', 'Ada, Bob y Cy', '2.5 MB']);
        app.setLanguage('pt-BR');
        expect(say()).toEqual(['ontem', 'em 3 dias', 'Ada, Bob e Cy', '2,5 MB']);
        app.setLanguage('en-XA');
        expect(nbsp(relativeTimeFormat({ numeric: 'auto' }).format(-1, 'day'))).toBe('yesterday');
        // Compact notation and signDisplay, which iOS's Hermes ignores.
        expect(new Intl.NumberFormat('en-US', { notation: 'compact' }).format(1_234_567)).toBe('1.2M');
        expect(new Intl.NumberFormat('en-US', { signDisplay: 'always' }).format(5)).toBe('+5');
    });
});

describe('a dashboard chart’s tick labels through the polyfills, as on Hermes', () => {
    it('writes tiny, huge and minor-unit ticks apart, in scientific notation', async () => {
        const { tickLabels } = await import('../../src/shell/dashboard-chart');
        const usd = { kind: 'currency', currency: 'USD', minorUnits: true } as const;
        expect(tickLabels([0, 1e-100, 2e-100], undefined)).toEqual(['0', '1E-100', '2E-100']);
        expect(tickLabels([-1.7e308, 1.7e308], undefined)).toEqual(['-1.7E308', '1.7E308']);
        expect(tickLabels([-1000000000000000300, -1000000000000000100], usd)).toEqual([
            '-$1.0000000000000003E16',
            '-$1.0000000000000001E16',
        ]);
        expect(tickLabels([0, 5e-324, 1e-323], usd)).toEqual(['$0', '$4.9E-326', '$9.9E-326']);
        expect(tickLabels([0, 1e-100, 2e-100], { kind: 'percent' }).map(nbsp)).toEqual(['0%', '1E-98%', '2E-98%']);
    });
});

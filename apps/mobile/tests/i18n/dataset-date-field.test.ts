import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { pickerLocale } from '../../src/i18n/picker-locale';
import { datasets, DATASETS, dataspaceViews, say, type Translate } from '../../src/i18n/words';
import { DateField } from '../../src/screens/dataset-date-field';

// The phone's date field (socio-143), which the row sheet, New row and a dashboard's dates share,
// rendered: every word it shows or gives a screen reader goes through `app.datasets`'s
// `date-field.*` (and the web's Cancel), en-US as it was, byte for byte. React Native's views, the
// system picker and the app's primitives are stood in for by host elements with their props.

const os = vi.hoisted(() => ({ value: 'ios' as 'ios' | 'android' }));

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        View: host('View'),
        Pressable: host('Pressable'),
        Platform: {
            get OS() {
                return os.value;
            },
        },
    };
});

const androidOpen = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }));

vi.mock('@react-native-community/datetimepicker', () => ({
    default: (props: Record<string, unknown>): ReactNode => h('DateTimePicker', props),
    DateTimePickerAndroid: { open: (params: Record<string, unknown>) => void androidOpen.calls.push(params) },
}));

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { AppSymbol: host('AppSymbol'), Button: host('Button'), Text: host('Text') };
});

vi.mock('../../src/theme/scheme', () => ({
    useScheme: () => 'light',
    useColors: () => ({ primary: '#000' }),
}));

const language = vi.hoisted(() => ({ t: undefined as unknown, locale: 'en-US' }));

vi.mock('../../src/i18n/use-t', async () => {
    const words = await import('../../src/i18n/words');
    return {
        useSay: () => (line: unknown) =>
            typeof line === 'string' ? line : words.say(language.t as never, line as never),
        useLanguage: () => language.locale,
    };
});

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

const rendered: ReactTestRenderer[] = [];
afterEach(() => {
    for (const renderer of rendered.splice(0)) {
        act(() => renderer.unmount());
    }
    os.value = 'ios';
    language.locale = 'en-US';
    androidOpen.calls.length = 0;
});

/** The field rendered in `t`'s language: what it shows and says, as text. */
function render(t: Translate, props: { label: string; text: string; time: boolean }) {
    language.t = t;
    let renderer: ReactTestRenderer | undefined;
    act(() => {
        renderer = create(
            h(DateField, {
                ...props,
                value: props.text === '' ? null : props.text,
                timeZone: 'UTC',
                onChange: () => undefined,
                testID: 'due',
            }),
        );
    });
    rendered.push(renderer!);
    const root = renderer!.root;
    const byId = (id: string) => root.find((node) => node.props.testID === id);
    const textOf = (node: ReactTestInstance): string =>
        node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');
    const open = byId('due-open');
    return {
        shown: textOf(open.findByType('Text' as never)),
        label: String(open.props.accessibilityLabel),
        hint: String(open.props.accessibilityHint),
        clear: () => String(byId('due-clear').props.label),
        hasClear: () => root.findAll((node) => node.props.testID === 'due-clear').length > 0,
        press: () => act(() => open.props.onPress()),
        picker: () => root.find((node) => (node.type as unknown) === 'DateTimePicker'),
        buttons: () => root.findAll((node) => (node.type as unknown) === 'Button').map((b) => String(b.props.label)),
    };
}

describe('the date field in en-US', () => {
    it('says what it did before, byte for byte', () => {
        const date = render(en, { label: 'Due', text: '', time: false });
        expect(date.shown).toBe('Choose a date');
        expect(date.label).toBe('Due, none');
        expect(date.hint).toBe('Picks a date');
        expect(date.hasClear()).toBe(false);

        const at = render(en, { label: 'Starts', text: '', time: true });
        expect(at.shown).toBe('Choose a date and time');
        expect(at.label).toBe('Starts, none');
        expect(at.hint).toBe('Picks a date and time');

        const set = render(en, { label: 'Due', text: 'Nov 25, 2026', time: false });
        expect(set.shown).toBe('Nov 25, 2026');
        expect(set.label).toBe('Due, Nov 25, 2026');
        expect(set.clear()).toBe('Clear Due');
    });

    it('says Cancel and Save under the iPhone’s calendar', () => {
        const date = render(en, { label: 'Due', text: '', time: false });
        date.press();
        expect(date.buttons()).toEqual(['Cancel', 'Save']);
    });

    it('keeps names and values as data, unescaped', () => {
        const hostile = 'A<b & *c_d*';
        const set = render(en, { label: hostile, text: hostile, time: true });
        expect(set.shown).toBe(hostile);
        expect(set.label).toBe(`${hostile}, ${hostile}`);
        expect(set.clear()).toBe(`Clear ${hostile}`);
        expect(render(en, { label: hostile, text: '', time: false }).label).toBe(`${hostile}, none`);
    });
});

describe('the date field in another language', () => {
    it('en-XA: every word is said, with no raw key and no English left', () => {
        const t = translate('en-XA');
        const said: string[] = [];
        for (const time of [false, true]) {
            const empty = render(t, { label: 'Due', text: '', time });
            const set = render(t, { label: 'Due', text: 'Nov 25, 2026', time });
            set.press();
            said.push(empty.shown, empty.label, empty.hint, set.label, set.clear(), ...set.buttons());
        }
        const offenders = said.filter(
            (words) =>
                !words.startsWith('[') ||
                words.includes(`${DATASETS}:`) ||
                words.includes('date-field.') ||
                /\{\{/.test(words),
        );
        expect(offenders).toEqual([]);
        expect(said.length).toBe(16);
        // The data stays as it is inside the pseudo words.
        expect(render(t, { label: 'Due', text: 'Nov 25, 2026', time: false }).label).toContain('Due');
        expect(render(t, { label: 'Due', text: 'Nov 25, 2026', time: false }).label).toContain('Nov 25, 2026');
    });

    it('falls back to en-US’s words key by key, never the key', () => {
        const sparse = { [DATASETS]: { 'date-field': { choose: 'Elige una fecha' } } };
        const t = translate('es-419', { ...BUNDLED, 'es-419': sparse as Record<string, Dictionary> });
        const date = render(t, { label: 'Vence', text: '', time: false });
        expect(date.shown).toBe('Elige una fecha');
        expect(date.label).toBe('Vence, none');
        expect(date.hint).toBe('Picks a date');
        expect(render(t, { label: 'Vence', text: '', time: true }).shown).toBe('Choose a date and time');
    });

    it('two languages at once each say their own', () => {
        const xa = translate('en-XA');
        expect(say(en, datasets('date-field.choose'))).toBe('Choose a date');
        expect(say(xa, datasets('date-field.choose'))).not.toBe('Choose a date');
        expect(say(en, datasets('date-field.choose'))).toBe('Choose a date');
    });
});

describe('the date field’s keys', () => {
    const notes = (ns: string) =>
        JSON.parse(
            readFileSync(join(import.meta.dirname, '../../../../packages/i18n/notes', `${ns}.json`), 'utf8'),
        ) as Record<string, string>;

    it('reuses the web’s Cancel, with its note naming the phone’s date field', () => {
        expect(say(en, dataspaceViews('cancel'))).toBe('Cancel');
        expect(notes('dataspace.views').cancel).toMatch(/phone app's date field/);
    });

    it('has a translator note for every new key', () => {
        const all = notes(DATASETS);
        for (const key of ['choose', 'choose-time', 'hint', 'hint-time', 'label', 'label-empty', 'clear', 'save']) {
            expect(all[`date-field.${key}`], key).toMatch(/date field/);
        }
    });
});

// socio-145: the system picker's month and day names follow the app's language, not the phone's.
describe('the date picker’s locale', () => {
    it('is the app’s language, or its closest registered locale, else en-US', () => {
        expect(pickerLocale('en-US')).toBe('en-US');
        expect(pickerLocale('es-419')).toBe('es-419');
        expect(pickerLocale('es-US')).toBe('es-US');
        expect(pickerLocale('pt-BR')).toBe('pt-BR');
        // The pseudo-locale's dates are en-US's (Android's and iOS's own en-XA aren't Socio's).
        expect(pickerLocale('en-XA')).toBe('en-US');
        // No exact match: the closest registered locale, then en-US, the words' own fallback.
        expect(pickerLocale('es-MX')).toBe('es-419');
        expect(pickerLocale('es')).toBe('es-419');
        expect(pickerLocale('pt-PT')).toBe('pt-BR');
        expect(pickerLocale('en-GB')).toBe('en-US');
        expect(pickerLocale('fr-FR')).toBe('en-US');
        expect(pickerLocale('')).toBe('en-US');
        expect(pickerLocale(undefined)).toBe('en-US');
    });

    it('iOS: the calendar gets the app’s language as its locale', () => {
        for (const [app, locale] of [
            ['en-US', 'en-US'],
            ['es-419', 'es-419'],
            ['pt-BR', 'pt-BR'],
            ['en-XA', 'en-US'],
            ['es-MX', 'es-419'],
            ['fr-FR', 'en-US'],
        ] as const) {
            language.locale = app;
            for (const time of [false, true]) {
                const field = render(en, { label: 'Due', text: '', time });
                field.press();
                expect(field.picker().props.locale, `${app}, time ${time}`).toBe(locale);
            }
        }
    });

    it('iOS: the calendar follows a change of the app’s language', () => {
        language.locale = 'en-US';
        const field = render(en, { label: 'Due', text: '', time: false });
        field.press();
        expect(field.picker().props.locale).toBe('en-US');
        language.locale = 'es-419';
        act(() =>
            rendered.at(-1)!.update(
                h(DateField, {
                    label: 'Due',
                    text: '',
                    value: null,
                    time: false,
                    timeZone: 'UTC',
                    onChange: () => undefined,
                    testID: 'due',
                }),
            ),
        );
        expect(field.picker().props.locale).toBe('es-419');
    });

    it('Android: the system dialog opens as before, with no locale (it has no such setting)', () => {
        os.value = 'android';
        language.locale = 'es-419';
        render(en, { label: 'Due', text: '', time: false }).press();
        expect(androidOpen.calls).toHaveLength(1);
        expect(Object.keys(androidOpen.calls[0]!).sort()).toEqual(['mode', 'onValueChange', 'timeZoneName', 'value']);
    });
});

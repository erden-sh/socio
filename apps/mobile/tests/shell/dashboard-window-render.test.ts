import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ParamValue } from '@socio/shared/dashboards/resolve';
import { RELATIVE_UNITS } from '@socio/shared/dataset-query/spec';

import { CustomWindow, draftCount } from '../../src/screens/dashboard-window';
import type { CustomWindowRow } from '../../src/shell/dashboards';

// A dashboard window the person sets themself, rendered (#355): a unit tapped while a count is
// typed sends that count with the unit, and the sheet drawing again with the same saved value
// keeps the count being typed. React Native's views and the app's primitives are stood in for by
// host elements of the same names, with their props as given.

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { View: host('View'), Pressable: host('Pressable') };
});

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { AppSymbol: host('AppSymbol'), Field: host('Field'), Text: host('Text') };
});

vi.mock('../../src/screens/dataset-date-field', () => ({
    DateField: (props: Record<string, unknown>): ReactNode => h('DateField', props),
}));

vi.mock('../../src/i18n/use-t', () => ({
    useSay: () => (line: unknown) => (typeof line === 'string' ? line : JSON.stringify(line)),
}));

const rendered: ReactTestRenderer[] = [];
afterEach(() => {
    for (const renderer of rendered.splice(0)) {
        act(() => renderer.unmount());
    }
});

function render(custom: CustomWindowRow) {
    const chosen: ParamValue[] = [];
    const choose = (_: string, value: ParamValue) => chosen.push(value);
    let renderer: ReactTestRenderer | undefined;
    act(() => {
        renderer = create(h(CustomWindow, { name: 'span', custom, choose }));
    });
    rendered.push(renderer!);
    const byId = (id: string) => renderer!.root.find((node) => node.props.testID === id);
    return {
        chosen,
        count: () => String(byId('dashboard-param-span-count').props.value),
        type: (text: string) => act(() => byId('dashboard-param-span-count').props.onChangeText(text)),
        endEditing: () => act(() => byId('dashboard-param-span-count').props.onEndEditing()),
        tap: (unit: string) => act(() => byId(`dashboard-param-span-unit-${unit}`).props.onPress()),
        update: (next: CustomWindowRow) =>
            act(() => renderer!.update(h(CustomWindow, { name: 'span', custom: next, choose }))),
    };
}

describe('a Last… window, rendered', () => {
    it('sends the count being typed with the unit tapped, for every unit', () => {
        for (const unit of RELATIVE_UNITS) {
            const sheet = render({ kind: 'last', count: 30, unit: unit === 'day' ? 'week' : 'day' });
            sheet.type('7');
            // No end of editing first: the sheet keeps the keyboard's taps.
            sheet.tap(unit);
            expect(sheet.chosen, unit).toEqual([{ last_n: { count: 7, unit } }]);
        }
    });

    it('sends the saved count with a unit when the typed one isn’t a count, and puts it back', () => {
        for (const typed of ['', '0', '-3', '2.5', 'abc', '99999']) {
            const sheet = render({ kind: 'last', count: 30, unit: 'day' });
            sheet.type(typed);
            sheet.tap('month');
            expect(sheet.chosen, typed).toEqual([{ last_n: { count: 30, unit: 'month' } }]);
            expect(sheet.count()).toBe('30');
        }
    });

    it('sends a typed count with its own unit when typing ends, and nothing when nothing changed', () => {
        const sheet = render({ kind: 'last', count: 30, unit: 'day' });
        sheet.endEditing();
        sheet.tap('day');
        expect(sheet.chosen).toEqual([]);
        sheet.type('12');
        sheet.tap('day');
        expect(sheet.chosen).toEqual([{ last_n: { count: 12, unit: 'day' } }]);
    });

    it('keeps the count being typed when the sheet draws again with the same saved value', () => {
        const sheet = render({ kind: 'last', count: 30, unit: 'day' });
        sheet.type('7');
        // A run finishing, a detail coming in or another setting changing: a new row, the same value.
        sheet.update({ kind: 'last', count: 30, unit: 'day' });
        expect(sheet.count()).toBe('7');
        sheet.update({ kind: 'last', count: 30, unit: 'week' });
        expect(sheet.count()).toBe('7');
        // The saved count changing (here, or from another device's run) replaces the draft.
        sheet.update({ kind: 'last', count: 14, unit: 'week' });
        expect(sheet.count()).toBe('14');
    });

    it('takes only whole counts from 1 to the limit', () => {
        expect(draftCount('7')).toBe(7);
        expect(draftCount('3660')).toBe(3660);
        for (const text of ['', ' ', '0', '3661', '1.5', 'x']) {
            expect(draftCount(text), text).toBeNull();
        }
    });
});

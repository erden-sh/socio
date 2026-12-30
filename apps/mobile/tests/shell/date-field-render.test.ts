import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { DateField } from '../../src/screens/dataset-date-field';
import { SheetReveal } from '../../src/ui/in-sheet';

// The date field, rendered as on iOS; React Native's views and the system's calendar are host elements.

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { View: host('View'), Pressable: host('Pressable'), Platform: { OS: 'ios' } };
});
vi.mock('@react-native-community/datetimepicker', () => ({ default: 'Calendar', DateTimePickerAndroid: {} }));
vi.mock('../../src/ui', () => ({ AppSymbol: 'AppSymbol', Button: 'Button', Text: 'Text' }));
vi.mock('../../src/theme/scheme', () => ({ useScheme: () => 'light', useColors: () => ({ primary: '#000' }) }));
vi.mock('../../src/i18n/use-t', () => ({ useLanguage: () => 'en-US', useSay: () => (line: unknown) => line }));

const day = { label: 'From', text: 'Nov 30, 2026', value: '2026-11-30', time: false, timeZone: 'UTC', testID: 'day' };

it('tells the sheet it is in when its calendar opens, and when it closes', () => {
    const closed = vi.fn();
    const reveal = vi.fn(() => closed);
    const node = {};
    let made!: ReactTestRenderer;
    const field = h(DateField, { ...day, onChange: () => {} });
    act(() => {
        made = create(h(SheetReveal, { value: reveal as never }, field), { createNodeMock: () => node });
    });
    const press = () => act(() => made.root.findByProps({ testID: 'day-open' }).props.onPress());
    expect(reveal).not.toHaveBeenCalled();
    press();
    expect(reveal.mock.calls).toEqual([[node]]);
    expect(closed).not.toHaveBeenCalled();
    press();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledTimes(1);
    act(() => made.unmount());
});

it('never draws the calendar wider than what holds it, as it would at the largest text size', () => {
    let made!: ReactTestRenderer;
    act(() => {
        made = create(h(DateField, { ...day, onChange: () => {} }));
    });
    act(() => made.root.findByProps({ testID: 'day-open' }).props.onPress());
    expect(made.root.findByType('Calendar' as never).props.style).toEqual({ maxWidth: '100%' });
    act(() => made.unmount());
});

it('shows its name and no Clear when it always has a date, and Clear otherwise', () => {
    for (const required of [true, false]) {
        let made!: ReactTestRenderer;
        act(() => {
            made = create(h(DateField, { ...day, required, onChange: () => {} }));
        });
        const texts = made.root.findAllByType('Text' as never).map((node) => node.props.children);
        expect(texts).toEqual(required ? ['From', 'Nov 30, 2026'] : ['Nov 30, 2026']);
        expect(made.root.findAllByProps({ testID: 'day-clear' })).toHaveLength(required ? 0 : 1);
        act(() => made.unmount());
    }
});

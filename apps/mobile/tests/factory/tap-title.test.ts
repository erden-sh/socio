import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { TOUCH_TARGET_PT } from '../../src/factory/phone-rules';

// The chat's tappable title (Sol r1 on #248): its own box is the 48 pt target in both of its states,
// a header while the task isn't listed and a button after, whatever text it holds.

vi.mock('react-native', () => ({
    Pressable: (props: Record<string, unknown>) => h('pressable', props),
    ScrollView: ({ children }: { children: ReactNode }) => h('scroll', null, children),
    View: ({ children }: { children: ReactNode }) => h('view', null, children),
}));
vi.mock('../../src/ui', () => ({
    Button: () => null,
    Field: () => null,
    Text: ({ children }: { children: ReactNode }) => h('text', null, children),
}));

const { TapTitle } = await import('../../src/factory/phone-ui');

const pressable = (onPress: (() => void) | null) => {
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(
            h(TapTitle, { onPress, label: 'Ship it', hint: 'Shows details', children: h('text', null, 'Ship it') }),
        );
    });
    return tree.root.find((node) => (node.type as unknown) === 'pressable').props as Record<string, unknown>;
};

describe('TapTitle', () => {
    it('is at least 48 pt each way on its own, as a button and as a header', () => {
        for (const props of [pressable(() => {}), pressable(null)]) {
            const style = props.style as { minHeight: number; minWidth: number };
            expect(style.minHeight).toBeGreaterThanOrEqual(TOUCH_TARGET_PT);
            expect(style.minWidth).toBeGreaterThanOrEqual(TOUCH_TARGET_PT);
            expect(props.hitSlop).toBeUndefined();
        }
    });

    it('is a button with a hint when it opens something, and only the header otherwise', () => {
        expect(pressable(() => {})).toMatchObject({
            accessibilityRole: 'button',
            accessibilityHint: 'Shows details',
            disabled: false,
        });
        const header = pressable(null);
        expect(header).toMatchObject({ accessibilityRole: 'header', disabled: true });
        expect(header.accessibilityHint).toBeUndefined();
    });
});

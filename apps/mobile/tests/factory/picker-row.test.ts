import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { TOUCH_TARGET_PT } from '../../src/factory/phone-rules';

// New session's picker rows: a 48 pt target on their own, one button that says the field and the
// choice, "Choose" before one.

vi.mock('react-native', () => ({
    Pressable: (props: Record<string, unknown>) => h('pressable', props),
    ScrollView: ({ children }: { children: ReactNode }) => h('scroll', null, children),
    View: ({ children }: { children: ReactNode }) => h('view', null, children),
}));
vi.mock('../../src/ui', () => ({
    Button: () => null,
    Field: () => null,
    Text: (props: Record<string, unknown>) => h('text', props),
}));

const { PickerRow } = await import('../../src/factory/phone-ui');

const row = (value: string | null, disabled = false) => {
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(h(PickerRow, { title: 'Folder', value, hint: 'Chooses a folder.', onPress: () => {}, disabled }));
    });
    return tree;
};
const pressable = (tree: ReactTestRenderer) =>
    tree.root.find((node) => (node.type as unknown) === 'pressable').props as Record<string, unknown>;

describe('PickerRow', () => {
    it('is at least 48 pt tall on its own', () => {
        expect((pressable(row(null)).style as { minHeight: number }).minHeight).toBeGreaterThanOrEqual(TOUCH_TARGET_PT);
        expect(pressable(row(null)).hitSlop).toBeUndefined();
    });

    it('says the field and its choice, or that one is still to make', () => {
        expect(pressable(row('/home/ada/code/web'))).toMatchObject({
            accessibilityRole: 'button',
            accessibilityLabel: 'Folder, /home/ada/code/web',
            accessibilityHint: 'Chooses a folder.',
        });
        expect(pressable(row(null)).accessibilityLabel).toBe('Folder, Choose');
        expect(pressable(row('x', true))).toMatchObject({ disabled: true, accessibilityState: { disabled: true } });
    });

    it("keeps a long folder's end in view", () => {
        const value = row('/home/ada/code/a-very-long/path/web').root.findAll(
            (node) =>
                (node.type as unknown) === 'text' && node.props.children === '/home/ada/code/a-very-long/path/web',
        );
        expect(value[0]?.props.ellipsizeMode).toBe('head');
    });
});

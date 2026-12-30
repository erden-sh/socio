import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// What changes at the largest text sizes: a button beside a sheet's title stops growing with it, and a
// choice of two becomes rows. React Native's views are host elements.

const phone = vi.hoisted(() => ({ os: 'ios', fontScale: 1 }));
vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        ActivityIndicator: host('ActivityIndicator'),
        Platform: {
            get OS() {
                return phone.os;
            },
        },
        PlatformColor: (name: string) => name,
        Pressable: host('Pressable'),
        StyleSheet: { hairlineWidth: 1 },
        useWindowDimensions: () => ({ width: 402, height: 874, fontScale: phone.fontScale, scale: 3 }),
        View: host('View'),
    };
});
vi.mock('@react-native-segmented-control/segmented-control', () => ({
    default: (props: Record<string, unknown>): ReactNode => h('NativeSegments', props),
}));
vi.mock('../../src/theme/scheme', () => ({ useColors: () => ({}), useScheme: () => 'light' }));
vi.mock('../../src/theme/native-colors', () => ({ useColorValue: (name: string) => name }));
vi.mock('../../src/ui/app-symbol', () => ({ AppSymbol: 'AppSymbol' }));
vi.mock('../../src/ui/text', () => ({ Text: 'Text' }));

const { Button } = await import('../../src/ui/button');
const { ButtonTextLimit } = await import('../../src/ui/in-sheet');
const { SegmentedControl } = await import('../../src/ui/segmented-control');

let tree: ReactTestRenderer | undefined;
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    Object.assign(phone, { os: 'ios', fontScale: 1 });
});
afterEach(() => act(() => tree?.unmount()));
const draw = (element: ReactNode) => {
    act(() => void (tree = create(element as never)));
    return tree!.root;
};

it('a button’s words stop growing where the title beside it does, and it stays 44 pt to tap', () => {
    const button = h(Button, { label: 'Done', onPress: () => {} });
    const boxes = [button, h(ButtonTextLimit, { value: 1.35, children: button })].map((element) => {
        const root = draw(element);
        const box = root.findByType('Pressable' as never).props.className as string;
        return { limit: root.findByType('Text' as never).props.maxFontSizeMultiplier as number | undefined, box };
    });
    expect(boxes.map(({ limit }) => limit)).toEqual([undefined, 1.35]);
    expect(boxes[1]!.box).toBe(boxes[0]!.box);
    expect(boxes[0]!.box).toContain('min-h-11');
});

const picked = vi.fn();
const choice = (stacks: boolean) =>
    h(SegmentedControl<'member' | 'admin'>, {
        options: [
            { value: 'member', label: 'Member', testID: 'role-member' },
            { value: 'admin', label: 'Admin', testID: 'role-admin' },
        ],
        selected: 'member',
        onSelect: picked,
        accessibilityLabel: 'Role',
        testID: 'role',
        stacks,
    });

it.each(['ios', 'android'])('a choice that stacks is rows in the reader’s text size on %s', (os) => {
    Object.assign(phone, { os, fontScale: 3.1 });
    const root = draw(choice(true));
    expect(root.findAllByType('NativeSegments' as never)).toHaveLength(0);
    const group = root.findAllByType('View' as never)[0]!.props;
    expect(group).toMatchObject({ accessibilityRole: 'radiogroup', accessibilityLabel: 'Role', testID: 'role' });
    const rows = root.findAllByType('Pressable' as never);
    expect(rows.map(({ props }) => [props.accessibilityLabel, props.accessibilityState])).toEqual([
        ['Member', { checked: true }],
        ['Admin', { checked: false }],
    ]);
    expect(rows.map((row) => row.findAllByType('AppSymbol' as never).length)).toEqual([1, 0]);
    // Neither cut to a line nor held to a size.
    for (const { props } of root.findAllByType('Text' as never)) {
        expect(props).not.toHaveProperty('numberOfLines');
        expect(props).not.toHaveProperty('maxFontSizeMultiplier');
    }
    picked.mockClear();
    rows.forEach(({ props }) => (props.onPress as () => void)());
    expect(picked.mock.calls).toEqual([['admin']]);
});

it('stays the platform’s own control at the other text sizes, and where it isn’t asked to stack', () => {
    phone.fontScale = 1.35;
    expect(draw(choice(true)).findAllByType('NativeSegments' as never)).toHaveLength(1);
    phone.fontScale = 3.1;
    expect(draw(choice(false)).findAllByType('NativeSegments' as never)).toHaveLength(1);
});

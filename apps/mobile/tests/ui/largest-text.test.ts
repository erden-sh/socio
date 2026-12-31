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
const { ChoicePill } = await import('../../src/ui/choice-pill');
const { ButtonTextLimit } = await import('../../src/ui/in-sheet');
const { pillIcon, pillRadius } = await import('../../src/ui/pill');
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

it('the check beside a stacked choice grows with its words', () => {
    const size = () => draw(choice(true)).findByType('AppSymbol' as never).props.size as number;
    phone.fontScale = 1.5;
    const small = size();
    phone.fontScale = 3;
    expect(size()).toBeCloseTo(small * 2, -1);
    expect(size()).toBe(51);
});

const buttonShape = (props: object = {}, Shown = Button) => {
    const { style, className } = draw(h(Shown, { label: 'Add', onPress: () => {}, ...props })).findByType(
        'Pressable' as never,
    ).props as { style: (state: object) => (object | null)[]; className: string };
    return { radius: Object.assign({}, ...style({ pressed: false })).borderRadius as unknown, className };
};

it.each([
    ['ios', 'px-5', ''],
    ['android', 'px-6', ' border border-border'],
])('a button’s shape is the capsule it always was below the largest text sizes on %s', async (os, padding, outline) => {
    phone.os = os;
    // It picks its platform's look as it is loaded.
    vi.resetModules();
    const { Button: Own } = await import('../../src/ui/button');
    const boxes = {
        primary: ' disabled:bg-primary-disabled',
        tinted: ' bg-primary/10',
        secondary: outline,
        ghost: '',
        destructive: ' bg-destructive dark:bg-destructive/60',
    };
    for (const [variant, box] of Object.entries(boxes)) {
        for (const fontScale of [0.8, 1, 1.35]) {
            phone.fontScale = fontScale;
            const { radius, className } = buttonShape({ variant }, Own);
            // No corners of its own: the class alone draws them.
            expect(radius).toBeUndefined();
            const inside = variant === 'ghost' ? 'px-3' : padding;
            expect(className).toBe(
                `min-h-11 flex-row items-center justify-center gap-2 overflow-hidden rounded-full ${inside} py-2${box}`,
            );
        }
    }
});

it.each(['ios', 'android'])('a choice’s pill changes only at the largest text sizes on %s', (os) => {
    phone.os = os;
    const shape = (props: object = {}) => {
        const root = draw(
            h(ChoicePill, { role: 'radio', label: 'Bug', on: false, onPress: () => {}, testID: 'x', ...props }),
        );
        const { className, style } = root.findByType('Pressable' as never).props as Record<string, unknown>;
        return { className, style, words: root.findAllByType('Text' as never)[0]!.props.className as unknown };
    };
    const box = 'min-h-11 flex-row items-center gap-2 rounded-full border px-4';
    const off = 'border-border active:bg-accent/50';
    for (const fontScale of [0.8, 1, 1.35]) {
        phone.fontScale = fontScale;
        expect(shape()).toEqual({ className: `${box} ${off}`, style: null, words: undefined });
        expect(shape({ on: true, disabled: true }).className).toBe(`${box} border-primary bg-primary/10 opacity-50`);
    }
    // Its words wrap inside it there, and it inside its row.
    phone.fontScale = 3.1;
    expect(shape()).toEqual({
        className: `${box} ${off} max-w-full py-1.5`,
        style: pillRadius('subheadline', 7, 3.1, os),
        words: 'shrink',
    });
});

it('a button keeps the corners of one line at the largest text sizes, however many its words take', () => {
    expect(pillRadius('button', 9, 3.1, 'ios')).toEqual({ borderRadius: Math.ceil((20 * 3.1 + 18) / 2) });
    expect(pillRadius('button', 9, 2, 'android')).toEqual({ borderRadius: 29 });
    // Words that stop growing before are as at the other sizes.
    expect(pillRadius('button', 9, 3.1, 'ios', 1.35)).toBeNull();
    phone.fontScale = 3.1;
    expect(buttonShape().radius).toBe(40);
    // An icon alone has no words to cut.
    expect(buttonShape({ icon: 'check', iconOnly: true }).radius).toBeUndefined();
});

it.each(['ios', 'android'])('a button’s icon grows with its words from the largest text sizes on, on %s', (os) => {
    phone.os = os;
    const icon = (props: object = {}) =>
        draw(h(Button, { label: 'Add', icon: 'plus', onPress: () => {}, ...props })).findByType('AppSymbol' as never)
            .props.size as number;
    const sizes = (props?: object) =>
        [0.8, 1, 1.35, 1.5, 2, 3.1].map((fontScale) => {
            phone.fontScale = fontScale;
            return icon(props);
        });
    // To twice its size, so the words keep their room; alone, to what its circle holds.
    expect(sizes()).toEqual([16, 16, 16, 24, 32, 32]);
    expect(sizes({ iconOnly: true })).toEqual([16, 16, 16, 24, 24, 24]);
    // Where the words stop growing, so does it.
    expect(pillIcon(16, 3.1, { limit: 1.35 })).toBe(16);
});

it('an icon alone stays round beside words of any height, and as it was below the largest text sizes', () => {
    const shape = () => {
        const { style, className } = draw(
            h(Button, { label: 'Add', icon: 'plus', iconOnly: true, onPress: () => {} }),
        ).findByType('Pressable' as never).props as { style: (state: object) => (object | null)[]; className: string };
        const { width, height } = Object.assign({}, ...style({ pressed: false })) as Record<string, unknown>;
        return { width, height, className };
    };
    const { className, ...before } = shape();
    expect(before).toEqual({ width: undefined, height: undefined });
    phone.fontScale = 3.1;
    expect(shape()).toEqual({ width: 44, height: 44, className });
    expect(className).toContain('rounded-full');
});

it('a busy button’s spinner grows with its icon, beside words and alone', () => {
    const sizes = (props: object = {}) =>
        [1, 1.35, 1.5, 2, 3.1].map((fontScale) => {
            phone.fontScale = fontScale;
            return draw(h(Button, { label: 'Add', busy: true, onPress: () => {}, ...props })).findByType(
                'ActivityIndicator' as never,
            ).props.size as string;
        });
    expect(sizes()).toEqual(['small', 'small', 'small', 'large', 'large']);
    expect(sizes({ icon: 'x', iconOnly: true })).toEqual(['small', 'small', 'large', 'large', 'large']);
});

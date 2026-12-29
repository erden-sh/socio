import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fitsMedium } from '../../src/navigation/route-sheets';

// A picker's sheet opens at full height on iOS when what it holds doesn't fit
// the medium detent, whatever made it long. Heights are given, as the system
// would measure them; React Native's views are host elements.

/** An iPhone's window and status bar, in points: half of what is under the bar is 406. */
const WINDOW = { height: 874, top: 62, bottom: 34 };
/** The share sheet in points, measured on the simulator: all but its rows, a row, the longest sentence, its buttons. */
const NORMAL = { above: 128, row: 47, sentence: 94, buttons: 42 };
/** The same at the largest text size, where the rows alone begin under the medium detent. */
const LARGEST = { above: 630, row: 104, sentence: 700, buttons: 90 };
const share = (size: typeof NORMAL, spaces: number, chosen = true) =>
    size.above + spaces * size.row + (chosen ? size.sentence : 0) + size.buttons;

const native = vi.hoisted(() => ({ os: 'ios', height: 0, setOptions: vi.fn(), grow: (_height: number) => {} }));

vi.mock('react-native', () => ({
    View: (props: Record<string, unknown>): ReactNode => h('View', props),
    TextInput: (props: Record<string, unknown>): ReactNode => h('TextInput', props),
    ScrollView: (
        props: Record<string, unknown> & {
            innerViewRef: { current: unknown };
            onContentSizeChange: (width: number, height: number) => void;
        },
    ): ReactNode => {
        native.grow = (height) => props.onContentSizeChange(402, height);
        return h('ScrollView', {
            testID: props.testID,
            contentInset: props.contentInset,
            ref: () => {
                props.innerViewRef.current = { getBoundingClientRect: () => ({ height: native.height }) };
            },
            children: props.children as ReactNode,
        });
    },
    Platform: {
        get OS() {
            return native.os;
        },
    },
    useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
}));
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 62, bottom: 34, left: 0, right: 0 }),
}));
vi.mock('../../src/theme/scheme', () => ({ useColors: () => ({}), useScheme: () => 'light' }));
vi.mock('../../src/ui/text', () => ({ Text: 'Text' }));
vi.mock('../../src/ui/use-announcement', () => ({ useAnnouncement: () => {} }));
vi.mock('../../src/ui', () => ({ Text: 'Text', keyboardScroll: () => ({}) }));
const keyboard = vi.hoisted(() => ({
    height: 0,
    listeners: new Map<string, Set<(event: { height: number }) => void>>(),
}));
vi.mock('react-native-keyboard-controller', () => ({
    KeyboardController: { isVisible: () => keyboard.height > 0, state: () => ({ height: keyboard.height }) },
    KeyboardEvents: {
        addListener: (name: string, listener: (event: { height: number }) => void) => {
            const all = keyboard.listeners.get(name) ?? new Set();
            keyboard.listeners.set(name, all.add(listener));
            return { remove: () => all.delete(listener) };
        },
    },
}));
const route = vi.hoisted(() => ({ name: '', id: '' }));
vi.mock('@react-navigation/native', () => {
    const navigation = {
        setOptions: native.setOptions,
        goBack: vi.fn(),
        navigate: (name: string, params: { id: string }) => Object.assign(route, { name, id: params.id }),
    };
    return { useNavigation: () => navigation };
});

const { RouteSheetScreen, useRouteSheet } = await import('../../src/screens/route-sheet');
const { Field } = await import('../../src/ui/field');

const FULL = { sheetAllowedDetents: [1] };
let trees: ReactTestRenderer[] = [];
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    native.os = 'ios';
    keyboard.height = 0;
    native.setOptions.mockClear();
});
afterEach(() => {
    act(() => trees.forEach((tree) => tree.unmount()));
    trees = [];
});

/** Opens a sheet whose content ends at `end`. */
function open(end: number, tall = true, body: ReactNode = null) {
    native.height = end + 16 + WINDOW.bottom;
    const Opener = () => {
        useRouteSheet({ testID: 'sheet', title: 'Share', tall, body }, () => {});
        return null;
    };
    const mount = (element: ReturnType<typeof h>) => act(() => void trees.push(create(element)));
    mount(h(Opener));
    mount(h(RouteSheetScreen, { route: { params: { id: route.id } } } as never));
}

describe('a sheet’s height on iOS', () => {
    it.each([
        ['2 Spaces, one chosen', share(NORMAL, 2), true],
        ['15 Spaces, none chosen', share(NORMAL, 15, false), false],
        ['15 Spaces, one chosen', share(NORMAL, 15), false],
        ['2 Spaces at the largest text, none chosen', share(LARGEST, 2, false), false],
        ['15 Spaces at the largest text', share(LARGEST, 15), false],
    ])('for %s', (_name, end, fits) => {
        expect(fitsMedium(end, WINDOW.height, WINDOW.top)).toBe(fits);
        for (const tall of [true, false]) {
            native.setOptions.mockClear();
            open(end, tall);
            // Decided by the first layout, before the system says the content's size.
            expect(native.setOptions.mock.calls).toEqual(fits ? [] : [[FULL]]);
        }
    });

    it('grows to full height once its content does, and stays', () => {
        open(share(NORMAL, 4, false));
        expect(native.setOptions).not.toHaveBeenCalled();
        const size = (end: number) => act(() => native.grow(end + 16 + WINDOW.bottom));
        size(share(NORMAL, 4));
        expect(native.setOptions.mock.calls).toEqual([[FULL]]);
        size(share(NORMAL, 4, false));
        size(share(NORMAL, 4));
        expect(native.setOptions).toHaveBeenCalledTimes(1);
    });

    it('keeps its one height on Android, where its content scrolls to the end', () => {
        native.os = 'android';
        open(share(LARGEST, 15));
        expect(native.setOptions).not.toHaveBeenCalled();
    });
});

// What the sheet asks of UIKit, not what UIKit does with it: only a simulator shows that.
describe('a sheet’s room for the keyboard', () => {
    const KEYBOARD = 291;
    const press = (height: number) =>
        act(() => {
            keyboard.height = height;
            const name = height > 0 ? 'keyboardWillShow' : 'keyboardWillHide';
            keyboard.listeners.get(name)?.forEach((listener) => listener({ height }));
        });
    const room = () => trees.at(-1)!.root.findByType('ScrollView' as never).props.contentInset;
    const grown = () => act(() => native.grow(share(LARGEST, 15) + 16 + WINDOW.bottom));

    it.each([
        ['before the sheet opens', () => (press(KEYBOARD), open(share(NORMAL, 2)), grown())],
        [
            'between the sheet’s opening and its change to full height',
            () => (open(share(NORMAL, 2)), press(KEYBOARD), grown()),
        ],
        ['after it', () => (open(share(LARGEST, 2)), press(KEYBOARD))],
    ])('is the keyboard’s height when it comes %s', (_name, happen) => {
        happen();
        expect(native.setOptions.mock.calls).toEqual([[FULL]]);
        expect(room()).toEqual({ bottom: KEYBOARD });
        // It stays as the content grows, follows the keyboard's own change, and goes with it.
        grown();
        expect(room()).toEqual({ bottom: KEYBOARD });
        press(KEYBOARD + 45);
        expect(room()).toEqual({ bottom: KEYBOARD + 45 });
        press(0);
        expect(room()).toEqual({ bottom: 0 });
    });

    it('is Android’s own to keep', () => {
        native.os = 'android';
        open(share(LARGEST, 2));
        press(KEYBOARD);
        expect(room()).toBeUndefined();
    });
});

describe('a field that grows with its text', () => {
    const field = (props = {}) => h(Field, { label: 'Note', value: '', multiline: true, ...props });
    const input = () => trees.at(-1)!.root.findByType('TextInput' as never).props as Record<string, unknown>;
    const alone = (element: ReactNode) => act(() => void trees.push(create(element as never)));

    it('leaves the scrolling to the sheet it is in, however deep in it, on iOS', () => {
        open(share(NORMAL, 2), true, h('View', null, h('View', null, field())));
        expect(input().scrollEnabled).toBe(false);
        // One that stops at three lines has more to scroll, and a one-line field never took the swipe.
        for (const props of [{ numberOfLines: 3 }, { multiline: false }]) {
            open(share(NORMAL, 2), true, field(props));
            expect(input()).not.toHaveProperty('scrollEnabled');
        }
        native.os = 'android';
        open(share(NORMAL, 2), true, field());
        expect(input()).not.toHaveProperty('scrollEnabled');
    });

    it('is as it was anywhere else, also on a page under an open sheet', () => {
        open(share(NORMAL, 2), true, field());
        alone(field());
        // Exactly the props it had before sheets said so: nothing on scrolling.
        expect(Object.keys(input()).sort()).toEqual([
            'accessibilityHint',
            'accessibilityLabel',
            'accessibilityState',
            'className',
            'cursorColorClassName',
            'editable',
            'multiline',
            'onBlur',
            'onFocus',
            'placeholderTextColorClassName',
            'ref',
            'selectionColorClassName',
            'selectionHandleColorClassName',
            'style',
            'testID',
            'value',
        ]);
    });
});

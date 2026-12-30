import { createElement as h, type ReactNode, useContext, useRef } from 'react';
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

const native = vi.hoisted(() => ({
    os: 'ios',
    height: 0,
    setOptions: vi.fn(),
    grow: (_height: number) => {},
    scrollTo: vi.fn(),
    offset: 0,
    sheet: {} as Record<'onLayout' | 'onScroll' | 'onScrollBeginDrag', (event?: unknown) => void>,
}));

vi.mock('react-native', () => ({
    View: (props: Record<string, unknown>): ReactNode => h('View', props),
    TextInput: (props: Record<string, unknown>): ReactNode => h('TextInput', props),
    ScrollView: (
        props: Record<string, unknown> & {
            ref: { current: unknown };
            innerViewRef: { current: unknown };
            onContentSizeChange: (width: number, height: number) => void;
        },
    ): ReactNode => {
        native.grow = (height) => props.onContentSizeChange(402, height);
        Object.assign(native.sheet, props);
        return h('ScrollView', {
            testID: props.testID,
            contentInset: props.contentInset,
            ref: () => {
                props.innerViewRef.current = {
                    getBoundingClientRect: () => ({ top: -native.offset, height: native.height }),
                };
                props.ref.current = { scrollTo: native.scrollTo };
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
vi.mock('react-native-reanimated', () => ({ useReducedMotion: () => false }));
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 62, bottom: 34, left: 0, right: 0 }),
}));
vi.mock('../../src/theme/scheme', () => ({ useColors: () => ({}), useScheme: () => 'light' }));
vi.mock('../../src/ui/text', () => ({ Text: 'Text' }));
vi.mock('../../src/ui/use-announcement', () => ({ useAnnouncement: () => {} }));
vi.mock('../../src/ui', () => ({ Text: 'Text', keyboardScroll: () => ({}), BAR_TITLE_MAX_SCALE: 1.35 }));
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
const { ButtonTextLimit, revealOffset, SheetReveal } = await import('../../src/ui/in-sheet');

/** The title row's height. */
const TITLE = 60;
const FULL = { sheetAllowedDetents: [1] };
let trees: ReactTestRenderer[] = [];
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    native.os = 'ios';
    keyboard.height = 0;
    native.setOptions.mockClear();
    native.scrollTo.mockClear();
    native.offset = 0;
});
afterEach(() => {
    act(() => trees.forEach((tree) => tree.unmount()));
    trees = [];
});

/** Opens a sheet whose content ends at `end`. */
function open(end: number, tall = true, body: ReactNode = null, actions: ReactNode = null) {
    native.height = end + 16 + WINDOW.bottom;
    const Opener = () => {
        useRouteSheet({ testID: 'sheet', title: 'Share', tall, body, actions }, () => {});
        return null;
    };
    // Of the views, only the title row and what a test puts in the body are measured.
    const createNodeMock = ({ props }: { props: unknown }) => {
        const { rect } = props as { rect?: () => object };
        return { getBoundingClientRect: rect ?? (() => ({ top: 0, height: TITLE })) };
    };
    const mount = (element: ReturnType<typeof h>) => act(() => void trees.push(create(element, { createNodeMock })));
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

it('keeps its title to the size a bar’s stops at, and leaves what it holds alone', () => {
    open(share(NORMAL, 2), true, h('Text' as never, null, 'A row'));
    const texts = trees.at(-1)!.root.findAllByType('Text' as never);
    expect(texts.map(({ props }) => [props.children, props.maxFontSizeMultiplier])).toEqual([
        ['Share', 1.35],
        ['A row', undefined],
    ]);
});

it('holds the buttons beside its title to the same size, and no others', () => {
    const limits: Array<[string, number | undefined]> = [];
    const Reads = ({ place }: { place: string }) => {
        limits.push([place, useContext(ButtonTextLimit)]);
        return null;
    };
    open(share(NORMAL, 2), true, h(Reads, { place: 'body' }), h(Reads, { place: 'title' }));
    expect(Object.fromEntries(limits)).toEqual({ body: undefined, title: 1.35 });
});

describe('a part that opens in a sheet', () => {
    const sheet = { offset: 0, room: 800, title: TITLE };

    it.each([
        ['one that shows already', { top: 100, end: 500 }, 0, null],
        ['one whose end is below the edge', { top: 500, end: 950 }, 0, 150],
        ['one under the title row', { top: 500, end: 950 }, 460, 440],
        ['one taller than the room, by its beginning', { top: 500, end: 1500 }, 0, 440],
        ['one at the very top', { top: 20, end: 300 }, 30, 0],
    ])('scrolls to %s', (_name, part, offset, to) => {
        expect(revealOffset(part, { ...sheet, offset })).toBe(to);
    });

    /** A field `from` points down, in a sheet `room` points high, that `size` makes taller, as a date's calendar does. */
    function sheetWithPart(from = 500, room = 800) {
        const part = { height: 44, open: () => {}, close: () => {} };
        const rect = () => ({ top: from - native.offset, height: part.height });
        const Part = () => {
            const reveal = useContext(SheetReveal)!;
            const view = useRef<never>(null);
            part.open = () => {
                part.close = reveal(view.current!);
            };
            return h('View', { ref: view, rect } as never);
        };
        open(from + 60, true, h(Part));
        native.sheet.onLayout({ nativeEvent: { layout: { height: room } } });
        const size = (height: number) => {
            part.height = height;
            native.grow(from + height + 16 + WINDOW.bottom);
        };
        return { part, size };
    }

    it('comes into view once it has grown, with the room under the last line, and again as it grows', () => {
        const { part, size } = sheetWithPart();
        size(400);
        expect(native.scrollTo).not.toHaveBeenCalled();
        part.open();
        size(420);
        // It ends at 920, 50 points of room under it, in 800 points.
        expect(native.scrollTo.mock.calls).toEqual([[{ y: 170, animated: true }]]);
        native.offset = 170;
        native.sheet.onScroll({ nativeEvent: { contentOffset: { y: 170 } } });
        size(430);
        expect(native.scrollTo).toHaveBeenLastCalledWith({ y: 180, animated: true });
    });

    it('stays where the person scrolls it, or once it has closed', () => {
        const { part, size } = sheetWithPart();
        part.open();
        native.sheet.onScrollBeginDrag();
        size(420);
        part.open();
        part.close();
        size(430);
        expect(native.scrollTo).not.toHaveBeenCalled();
    });

    it('is looked at again once the sheet it made grow has its full height', () => {
        // At the medium detent, which all of it fits until the calendar opens.
        const { part, size } = sheetWithPart(340, 406);
        const scrolled = (y: number) => {
            native.offset = y;
            native.sheet.onScroll({ nativeEvent: { contentOffset: { y } } });
        };
        const full = () => native.sheet.onLayout({ nativeEvent: { layout: { height: 800 } } });
        expect(native.setOptions).not.toHaveBeenCalled();
        part.open();
        act(() => size(460));
        expect(native.setOptions.mock.calls).toEqual([[FULL]]);
        // Taller than that room, it goes right under the title row.
        expect(native.scrollTo.mock.calls).toEqual([[{ y: 280, animated: true }]]);
        // The sheet grew before the scroll got there: it ends at 850, in 800 points.
        scrolled(20);
        full();
        expect(native.scrollTo.mock.calls.slice(1)).toEqual([[{ y: 50, animated: true }]]);
        // Where all of it shows, it stays.
        scrolled(50);
        full();
        scrolled(280);
        full();
        expect(native.scrollTo).toHaveBeenCalledTimes(2);
    });
});

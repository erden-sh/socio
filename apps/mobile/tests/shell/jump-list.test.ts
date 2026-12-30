import { createElement as h, type ReactNode, useImperativeHandle } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Where a jump ends, with the list library itself over a scroll view that keeps to the limits of React
// Native's own on iOS (RCTScrollViewComponentView.mm, `scrollTo:y:animated:`), which don't know UIKit's
// automatic insets. Layout is the test's: every row has the height it was given, at the place the list
// gives it (by estimate, until it has measured the rows above).

const SCREEN = 874;
const BAR = 116;
const TABS = 83;
const HEADER = 40;
const PADDING = 16;

const device = vi.hoisted(() => ({
    y: 0,
    content: 0,
    header: 0,
    scroll: (_: number) => {},
}));

vi.mock('react-native', async () => {
    const react = await import('react');
    const Value = class {
        constructor(public value: number) {}
        setValue(value: number) {
            this.value = value;
        }
        addListener() {}
    };
    const ScrollView = ({ ref, ...props }: Record<string, unknown> & { ref?: never }) => {
        useImperativeHandle(ref, () => ({
            scrollTo: ({ y }: { y: number }) => {
                const most = Math.max(device.content - SCREEN, 0.01);
                device.scroll(props.scrollToOverflowEnabled ? y : Math.min(Math.max(y, 0), most));
            },
        }));
        return react.createElement('ScrollView', props, props.children as ReactNode);
    };
    return {
        Animated: { View: 'View', ScrollView, Value, event: () => () => {} },
        View: 'View',
        unstable_batchedUpdates: (run: () => void) => run(),
        Text: 'Text',
        ScrollView,
        RefreshControl: 'RefreshControl',
        Platform: { OS: 'ios', select: (of: Record<string, unknown>) => of.ios },
        PixelRatio: { get: () => 3, roundToNearestPixel: (size: number) => size },
        Dimensions: { get: () => ({ width: 402, height: SCREEN }) },
        I18nManager: { isRTL: false },
        StyleSheet: { create: <T>(of: T) => of, flatten: (of: unknown) => Object.assign({}, ...[of].flat(9)) },
    };
});
vi.mock('react-native-reanimated', () => ({ useReducedMotion: () => true }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: TABS }) }));
vi.mock('../../src/navigation/bar-inset', () => ({ useBarInset: () => BAR }));

const { JumpList } = await import('../../src/screens/jump-list');
type JumpListRef = import('../../src/screens/jump-list').JumpListRef;

let renderer: ReactTestRenderer | undefined;

afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.useRealTimers();
});

const heightOf = (node: ReactTestInstance) =>
    node.findAll((child) => String(child.type) === 'Box').reduce((sum, box) => sum + (box.props.height as number), 0);

const numberOf = (value: unknown) => (typeof value === 'number' ? value : (value as { value: number }).value);
const styleOf = (node: ReactTestInstance): Record<string, unknown> =>
    Object.assign({}, ...[node.props.style].flat(9).filter(Boolean));
const host = (match: (style: Record<string, unknown>, node: ReactTestInstance) => boolean) =>
    renderer!.root.find((node) => typeof node.type === 'string' && match(styleOf(node), node));
/** The view a list moves to have the scroll view move along when the rows above change (`ScrollAdjust`). */
const anchor = () =>
    numberOf(
        host(({ width, height, position }) => position === 'absolute' && width === 0 && height === 0).props.style.top,
    );
/** How tall the list has made its rows' view, measured rows and estimates together. */
const rowsHeight = () =>
    numberOf(styleOf(host(({ minWidth, height }) => minWidth === 0 && height !== undefined)).height);

/** Layout passes until nothing changes: every view with something in it hears its height. */
async function laidOut() {
    let at = anchor();
    for (let pass = 0; pass < 12; pass += 1) {
        await act(async () => {
            for (const node of renderer!.root.findAll(
                ({ type, props }) => typeof type === 'string' && typeof props.onLayout === 'function',
            )) {
                const height = String(node.type) === 'ScrollView' ? SCREEN : heightOf(node);
                if (height > 0) {
                    node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 370, height } } });
                }
            }
            await vi.advanceTimersByTimeAsync(50);
        });
        device.content = PADDING + device.header + rowsHeight() + PADDING;
        const moved = anchor() - at;
        at += moved;
        await act(async () => device.scroll(device.y + moved));
    }
}

/** Where a row's top is on the screen once the list has jumped to it; `during` runs as it is on its way. */
async function jumped(
    heights: readonly number[],
    index: number,
    {
        row: shown = index,
        during,
        after,
        header = HEADER,
        atOnce = false,
    }: {
        row?: number;
        during?: (list: JumpListRef) => void;
        after?: (list: JumpListRef) => Promise<void>;
        header?: number;
        /** Asked before anything is laid out, as a file just opened is. */
        atOnce?: boolean;
    } = {},
) {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 16));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    device.y = -BAR;
    const event = () => ({
        nativeEvent: {
            contentOffset: { x: 0, y: device.y },
            contentSize: { width: 402, height: device.content },
            layoutMeasurement: { width: 402, height: SCREEN },
            contentInset: { top: 0, bottom: 0, left: 0, right: 0 },
        },
    });
    device.scroll = (y) => {
        device.y = y;
        renderer!.root.find(({ type }) => String(type) === 'ScrollView').props.onScroll(event());
    };
    const ref: { current: JumpListRef | null } = { current: null };
    act(() => {
        renderer = create(
            h(JumpList<number>, {
                ref,
                data: heights,
                keyExtractor: (_, at) => String(at),
                estimatedItemSize: 160,
                ListHeaderComponent: h('Box', { height: header }),
                recycleItems: false,
                renderItem: ({ item, index: at }) => h('Box', { height: item, row: at }),
            }),
        );
    });
    device.header = header;
    if (!atOnce) {
        await laidOut();
    }
    // UIKit's own move to the start, before any touch.
    await act(async () => device.scroll(-BAR));
    let arrived: boolean | undefined;
    await act(async () => {
        void ref.current!.jump(index).then((did) => (arrived = did));
        during?.(ref.current!);
    });
    await laidOut();
    expect(arrived).toBe(during === undefined);
    if (after !== undefined) {
        await act(async () => after(ref.current!));
        await laidOut();
    }
    const row = renderer!.root.find((node) => String(node.type) === 'Box' && node.props.row === shown);
    let place = row.parent!;
    while (styleOf(place).position !== 'absolute') {
        place = place.parent!;
    }
    const top = PADDING + header + numberOf(styleOf(place).top);
    return { at: top - device.y, end: device.content + TABS - SCREEN - device.y };
}

/** Right below the bar. */
const BELOW = BAR + 8;

describe('a jump to a row', () => {
    // Shorter than the screen, taller than what the bars leave of it, as a small project's words are.
    const SHORT = [130, 200, 120, 220, 126];
    const LONG = Array.from({ length: 60 }, (_, i) => 90 + ((i * 37) % 150));

    it.each([
        ['the first, short', SHORT, 0],
        ['the first, long', LONG, 0],
        ['the second, long', LONG, 1],
        ['one in the middle, long', LONG, 30],
        ['one near the end, long', LONG, 50],
    ])('ends with it right below the bar: %s', async (_, heights, index) => {
        expect((await jumped(heights, index)).at).toBeCloseTo(BELOW, 0);
    });

    it.each([
        ['one in the middle, short', SHORT, 2],
        ['the last, short', SHORT, 4],
        ['the last, long', LONG, 59],
    ])('stops at the end above the tab bar, no further: %s', async (_, heights, index) => {
        const { at, end } = await jumped(heights, index);
        expect(end).toBeCloseTo(0, 0);
        expect(at).toBeGreaterThan(BELOW);
    });

    it('leaves the list to a later jump', async () => {
        const { at } = await jumped(LONG, 50, { row: 0, during: (list) => void list.jump(0) });
        expect(at).toBeCloseTo(BELOW, 0);
    });

    it('leaves the list to a finger', async () => {
        const drag = () => {
            const view = renderer!.root.find(({ type }) => String(type) === 'ScrollView');
            view.props.onScrollBeginDrag({ nativeEvent: {} });
            device.scroll(-BAR);
        };
        expect((await jumped(LONG, 50, { row: 0, during: drag })).at).toBeCloseTo(PADDING + HEADER + BAR, 0);
    });

    it.each([
        [900, 0],
        [900, 120],
        [40, 199],
    ])('waits for a list that has only just opened: under %i points, row %i', async (header, index) => {
        const { at, end } = await jumped(Array<number>(200).fill(20), index, { header, atOnce: true });
        if (index === 199) {
            expect(end).toBeCloseTo(0, 0);
        } else {
            expect(at).toBeCloseTo(BELOW, 0);
        }
    });

    it('goes back to where it started, and says how far it is from there', async () => {
        let by: number | undefined;
        const { at } = await jumped(LONG, 30, {
            row: 0,
            after: async (list) => {
                by = list.scrolledBy();
                list.toTop();
            },
        });
        expect(by).toBeGreaterThan(1000);
        expect(at).toBeCloseTo(PADDING + HEADER + BAR, 0);
    });
});

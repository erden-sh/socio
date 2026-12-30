import { LegendList, type LegendListProps, type LegendListRef } from '@legendapp/list/react-native';
import { type Ref, type RefObject, useImperativeHandle, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useBarInset } from '../navigation/bar-inset';
import { createScreenTopTracker } from '../ui/screen-top';

/** The space between the bar and a row jumped to. */
const GAP = 8;

/** Time for the rows that came into view to be drawn and measured, in ms, and how often a jump looks again. */
const MEASURED = 50;
const TURNS = 5;

const placeOf = (list: RefObject<LegendListRef | null>, index: number) =>
    list.current?.getState().positionAtIndex(index);

export interface JumpListRef {
    /**
     * Brings a row to the top, below the bar, or as near as the list's end lets it. False: another jump or
     * a finger on the list took over first.
     */
    readonly jump: (index: number) => Promise<boolean>;
    /** Goes back to where the page started. */
    readonly toTop: () => void;
    /** How far the page is from there, in points. */
    readonly scrolledBy: () => number;
}

/** A page's rows under the native bar, with a jump to one of them. */
export function JumpList<Row>({
    ref,
    ...props
}: Omit<LegendListProps<Row>, 'ref' | 'contentContainerStyle' | 'onScroll' | 'onScrollBeginDrag'> & {
    ref?: Ref<JumpListRef>;
}) {
    const insets = useSafeAreaInsets();
    const barInset = useBarInset();
    const reduceMotion = useReducedMotion();
    const list = useRef<LegendListRef>(null);
    /** Counts what moves the list: a jump goes on only while it is the last. */
    const moves = useRef(0);
    /** Where the page is, and where it started, which only UIKit knows (screen-top.ts). */
    const at = useRef<number | null>(null);
    const [start] = useState(() => createScreenTopTracker(Platform.OS));
    const ios = Platform.OS === 'ios';
    useImperativeHandle(ref, () => ({
        jump: async (index) => {
            const move = (moves.current += 1);
            // UIKit's inset for the tab bar, which the list doesn't see.
            list.current?.reportContentInset({ bottom: ios ? insets.bottom : 0 });
            // The rows around a far one are measured only once they show, which moves it: again, until it stays.
            let place: number | undefined;
            for (let turn = 0; turn < TURNS && place !== placeOf(list, index); turn += 1) {
                place = placeOf(list, index);
                // `viewPosition`: the last row too, which the list would otherwise put at its end.
                await list.current
                    ?.scrollToIndex({
                        index,
                        animated: turn === 0 && !reduceMotion,
                        viewOffset: barInset + GAP,
                        viewPosition: 0,
                    })
                    .catch(() => {});
                if (move !== moves.current) {
                    return false;
                }
                await new Promise((measured) => setTimeout(measured, MEASURED));
                if (move !== moves.current) {
                    return false;
                }
            }
            return true;
        },
        toTop: () => {
            moves.current += 1;
            // The scroll view's own: the list would keep to a start it only works out.
            const view = list.current?.getNativeScrollRef() as
                | { scrollTo: (to: { y: number; animated: boolean }) => void }
                | null
                | undefined;
            view?.scrollTo({ y: start.top() ?? -barInset, animated: !reduceMotion });
        },
        scrolledBy: () => (at.current === null ? 0 : at.current - (start.top() ?? at.current)),
    }));
    return (
        <LegendList
            {...(props as LegendListProps<Row>)}
            ref={list}
            onScroll={({ nativeEvent }) => {
                at.current = nativeEvent.contentOffset.y;
                start.scrolled(at.current);
            }}
            onScrollBeginDrag={() => {
                moves.current += 1;
                start.dragged();
            }}
            contentInsetAdjustmentBehavior="automatic"
            // UIKit's insets aren't in `contentInset`, all that React Native's `scrollTo` goes by: it would keep
            // a jump from the space under the bar and from the end over the tab bar
            // (RCTScrollViewComponentView.mm, `scrollTo:y:animated:`). The list itself keeps to the real ends,
            // which it knows from the two insets given here.
            scrollToOverflowEnabled
            contentInsetStartAdjustment={barInset}
            contentContainerStyle={{
                paddingHorizontal: 16,
                paddingTop: 16,
                paddingBottom: 16 + (ios ? 0 : insets.bottom),
            }}
        />
    );
}

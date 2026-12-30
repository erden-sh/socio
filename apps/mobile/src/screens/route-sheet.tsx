import { type StaticScreenProps, useNavigation } from '@react-navigation/native';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
    Platform,
    ScrollView,
    type ScrollViewInstance,
    useWindowDimensions,
    View,
    type ViewInstance,
} from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FULL_SHEET } from '../navigation/presets';
import { createRouteSheets, fitsMedium, newSheetId, sheetRoute } from '../navigation/route-sheets';
import { BAR_TITLE_MAX_SCALE, keyboardScroll, Text } from '../ui';
import { ButtonTextLimit, InSheet, revealOffset, SheetReveal } from '../ui/in-sheet';
import { useKeyboardHeight } from '../ui/use-keyboard-height';

// A screen's picker in a native sheet (CB-421, navigation/route-sheets.ts):
// the screen calls `useRouteSheet` with what the sheet shows, or null while
// it is closed; the `Sheet` and `TallSheet` routes draw it. On iOS the sheet's
// root is its ScrollView, its title row sticking at the top. That row's words, its
// buttons' too, stop growing where a bar's do: at the largest text sizes they would break within a word
// and stand over half of the sheet. There a sheet
// whose content doesn't fit the medium detent opens at full height: measured
// as it is first laid out, before it draws, and again as its content grows.
// Whatever its height, and whenever it changes, the content scrolls to its end
// above the keyboard: the sheet's bottom is the window's at every detent, so
// the room kept is the keyboard's height (`contentInset`). React Native's own
// insets are worked out once, as the keyboard moves, from where the sheet was
// just then; they keep the larger of the two, and bring the field into view.
// The fields in it leave the scrolling to the sheet (`InSheet`, ui/field.tsx).
// A part that opens in it, as a date's calendar does, comes into view under the
// title row (`SheetReveal`), and stays there while the content and the sheet
// still grow, until the person scrolls.

export interface RouteSheetContent {
    readonly testID: string;
    /** Its title row's words; none when the body draws its own (a memory's form). */
    readonly title?: string;
    /** A line under the title ("For 3 selected issues"). */
    readonly subtitle?: string;
    /** The title row's buttons (Clear, Done). */
    readonly actions?: ReactNode;
    readonly body: ReactNode;
    /** A list that can be long: medium, then large. A short one stays at medium. */
    readonly tall?: boolean;
}

/** The space under the content, over the system's own inset. */
const SHEET_BOTTOM = 16;

/**
 * Whether a sheet needs the full height. Never on Android, which lays a sheet out at the one detent it
 * keeps, so its content scrolls to the end there.
 */
const outgrows = (end: number, height: number, top: number) => Platform.OS === 'ios' && !fitsMedium(end, height, top);

const sheets = createRouteSheets<RouteSheetContent>();

/**
 * Shows `content` in a native sheet while it isn't null. `onDismiss` is the
 * swipe down (or Android's Back): what the screen's Done or Cancel does.
 * The screen setting it to null closes the sheet.
 */
export function useRouteSheet(content: RouteSheetContent | null, onDismiss: () => void): void {
    const navigation = useNavigation();
    const [id, setId] = useState<string | null>(null);
    const shown = content !== null;
    if (shown && id === null) {
        setId(newSheetId());
    } else if (!shown && id !== null) {
        setId(null);
    }
    useEffect(() => {
        if (id === null || content === null) {
            return;
        }
        if (sheets.get(id) === null) {
            sheets.present(id, content, onDismiss);
            navigation.navigate(sheetRoute(content.tall === true), { id });
        } else {
            sheets.update(id, content);
        }
    });
    useEffect(() => {
        if (id === null) {
            return;
        }
        return () => sheets.close(id);
    }, [id]);
}

export function RouteSheetScreen({ route }: StaticScreenProps<{ id: string }>) {
    const { id } = route.params;
    const navigation = useNavigation();
    const insets = useSafeAreaInsets();
    const content = useSyncExternalStore(sheets.subscribe, () => sheets.get(id));
    const closed = content === null;
    useEffect(() => {
        if (closed) {
            navigation.goBack();
        }
    }, [closed, navigation]);
    useEffect(() => () => sheets.dismissed(id), [id]);
    const { height } = useWindowDimensions();
    const inner = useRef<ViewInstance>(null);
    const keyboard = useKeyboardHeight();
    const bottom = SHEET_BOTTOM + insets.bottom;
    const [full, setFull] = useState(false);
    // Never back to medium: a sheet that shrinks and grows as its choices change would jump each time.
    const grow = (content: number) => {
        if (outgrows(content - bottom, height, insets.top)) {
            setFull(true);
        }
    };
    useLayoutEffect(() => {
        const content = inner.current?.getBoundingClientRect().height;
        if (content !== undefined && outgrows(content - bottom, height, insets.top)) {
            setFull(true);
        }
    }, [bottom, height, insets.top]);
    useLayoutEffect(() => {
        if (full) {
            navigation.setOptions(FULL_SHEET);
        }
    }, [full, navigation]);
    const reduceMotion = useReducedMotion();
    const scroller = useRef<ScrollViewInstance>(null);
    const title = useRef<ViewInstance>(null);
    const at = useRef({ offset: 0, room: 0 });
    const opened = useRef<ViewInstance | null>(null);
    const reveal = useCallback((part: ViewInstance) => {
        opened.current = part;
        return () => {
            if (opened.current === part) {
                opened.current = null;
            }
        };
    }, []);
    const showOpened = () => {
        const [part, content] = [opened.current, inner.current];
        if (part === null || content === null || at.current.room === 0) {
            return;
        }
        const box = part.getBoundingClientRect();
        const start = box.top - content.getBoundingClientRect().top;
        const y = revealOffset(
            // With the room the sheet's last line has under it.
            { top: start, end: start + box.height + bottom },
            {
                offset: at.current.offset,
                room: at.current.room - keyboard,
                title: title.current?.getBoundingClientRect().height ?? 0,
            },
        );
        if (y !== null) {
            scroller.current?.scrollTo({ y, animated: !reduceMotion });
        }
    };
    if (content === null) {
        return <View className="flex-1 bg-sheet" />;
    }
    return (
        <ScrollView
            testID={content.testID}
            className="bg-sheet"
            {...(content.title === undefined ? {} : { stickyHeaderIndices: [0] })}
            ref={scroller}
            innerViewRef={inner}
            onContentSizeChange={(_width, content) => {
                grow(content);
                showOpened();
            }}
            onLayout={(event) => {
                at.current.room = event.nativeEvent.layout.height;
                showOpened();
            }}
            onScroll={(event) => {
                at.current.offset = event.nativeEvent.contentOffset.y;
            }}
            scrollEventThrottle={16}
            onScrollBeginDrag={() => {
                opened.current = null;
            }}
            contentContainerStyle={{ paddingBottom: bottom }}
            // A field low in the sheet (a report's note, CB-382) stays above the keyboard on iOS.
            automaticallyAdjustKeyboardInsets
            {...(Platform.OS === 'ios' ? { contentInset: { bottom: keyboard } } : {})}
            {...keyboardScroll(Platform.OS)}
        >
            {content.title === undefined ? null : (
                <View ref={title} className="flex-row items-center gap-3 bg-sheet px-4 pt-5 pb-3">
                    <View className="min-w-0 flex-1">
                        <Text accessibilityRole="header" weight="medium" maxFontSizeMultiplier={BAR_TITLE_MAX_SCALE}>
                            {content.title}
                        </Text>
                        {content.subtitle === undefined ? null : (
                            <Text variant="footnote" tone="muted" maxFontSizeMultiplier={BAR_TITLE_MAX_SCALE}>
                                {content.subtitle}
                            </Text>
                        )}
                    </View>
                    <ButtonTextLimit value={BAR_TITLE_MAX_SCALE}>{content.actions}</ButtonTextLimit>
                </View>
            )}
            <InSheet value={true}>
                <SheetReveal value={reveal}>
                    <View className="gap-4 px-4">{content.body}</View>
                </SheetReveal>
            </InSheet>
        </ScrollView>
    );
}

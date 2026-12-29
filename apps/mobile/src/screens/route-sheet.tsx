import { type StaticScreenProps, useNavigation } from '@react-navigation/native';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, ScrollView, useWindowDimensions, View, type ViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FULL_SHEET } from '../navigation/presets';
import { createRouteSheets, fitsMedium, newSheetId, sheetRoute } from '../navigation/route-sheets';
import { keyboardScroll, Text } from '../ui';
import { InSheet } from '../ui/in-sheet';
import { useKeyboardHeight } from '../ui/use-keyboard-height';

// A screen's picker in a native sheet (CB-421, navigation/route-sheets.ts):
// the screen calls `useRouteSheet` with what the sheet shows, or null while
// it is closed; the `Sheet` and `TallSheet` routes draw it. On iOS the sheet's
// root is its ScrollView, its title row sticking at the top. There a sheet
// whose content doesn't fit the medium detent opens at full height: measured
// as it is first laid out, before it draws, and again as its content grows.
// Whatever its height, and whenever it changes, the content scrolls to its end
// above the keyboard: the sheet's bottom is the window's at every detent, so
// the room kept is the keyboard's height (`contentInset`). React Native's own
// insets are worked out once, as the keyboard moves, from where the sheet was
// just then; they keep the larger of the two, and bring the field into view.
// The fields in it leave the scrolling to the sheet (`InSheet`, ui/field.tsx).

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
    if (content === null) {
        return <View className="flex-1 bg-sheet" />;
    }
    return (
        <ScrollView
            testID={content.testID}
            className="bg-sheet"
            {...(content.title === undefined ? {} : { stickyHeaderIndices: [0] })}
            innerViewRef={inner}
            onContentSizeChange={(_width, content) => grow(content)}
            contentContainerStyle={{ paddingBottom: bottom }}
            // A field low in the sheet (a report's note, CB-382) stays above the keyboard on iOS.
            automaticallyAdjustKeyboardInsets
            {...(Platform.OS === 'ios' ? { contentInset: { bottom: keyboard } } : {})}
            {...keyboardScroll(Platform.OS)}
        >
            {content.title === undefined ? null : (
                <View className="flex-row items-center gap-3 bg-sheet px-4 pt-5 pb-3">
                    <View className="min-w-0 flex-1">
                        <Text accessibilityRole="header" weight="medium">
                            {content.title}
                        </Text>
                        {content.subtitle === undefined ? null : (
                            <Text variant="footnote" tone="muted">
                                {content.subtitle}
                            </Text>
                        )}
                    </View>
                    {content.actions}
                </View>
            )}
            <InSheet value={true}>
                <View className="gap-4 px-4">{content.body}</View>
            </InSheet>
        </ScrollView>
    );
}

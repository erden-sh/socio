import type { ReactNode } from 'react';
import { type ColorValue, Pressable, ScrollView, View, type ViewProps } from 'react-native';

import { Button, type ButtonProps, Field, type FieldProps, Text, useGroupedColor, useOnGroupedPage } from '../ui';

import { BUTTON_SLOP, shownText, TOUCH_TARGET_PT } from './phone-rules';

// The Factory app's phone rules as components (the rules themselves: phone-rules.ts). Factory screens
// use these, never the primitives they wrap: tests/factory/phone-rules.test.ts holds that.

/**
 * A card's fill, as the board draws it (L1–L4): on a grouped page (Inbox, Projects, Capacity) the
 * system's grouped cell, white on gray in Light; on a plain page (Sessions, a chat) the secondary
 * background, a faint gray on white. No border either way: iOS's own grouped rows have none.
 */
export function useCardColor(): ColorValue {
    return useGroupedColor(useOnGroupedPage() ? 'cell' : 'plainCell');
}

/** A card: a View on the card's fill. Its shape and padding come from `className`. */
export function FactoryCard({ style, ...props }: ViewProps & { readonly className?: string }) {
    const background = useCardColor();
    return <View {...props} style={[{ backgroundColor: background }, style]} />;
}

/** Socio's Button, with its touch area grown to 48 pt; it looks the same. */
export function FactoryButton(props: Omit<ButtonProps, 'hitSlop'>) {
    return <Button {...props} hitSlop={BUTTON_SLOP} />;
}

/** Socio's Field, its input 48 pt tall at least. */
export function FactoryField(props: Omit<FieldProps, 'minHeight'>) {
    return <Field {...props} minHeight={TOUCH_TARGET_PT} />;
}

/**
 * Content wider than the phone (a table, a log line, a folder path) in a box of its own that scrolls
 * sideways, so the page never widens or scrolls sideways itself.
 */
export function WideBox({ children, testID }: { readonly children: ReactNode; readonly testID?: string }) {
    return (
        <ScrollView
            horizontal
            nestedScrollEnabled
            showsHorizontalScrollIndicator
            contentContainerClassName="pr-4"
            testID={testID}
        >
            {children}
        </ScrollView>
    );
}

type TextProps = Parameters<typeof Text>[0];

/** A value as text, never "null": `fallback` ("unknown", "no session found") when there is none. */
export function ShownText({
    value,
    fallback,
    ...props
}: Omit<TextProps, 'children'> & {
    readonly value: string | number | null | undefined;
    readonly fallback: string;
}) {
    return <Text {...props}>{shownText(value, fallback)}</Text>;
}

/**
 * A row a person taps to open (a Sessions row), with nothing else to press inside it: one element for
 * screen readers, a button that says what it holds (`label`) and where it leads (`hint`). A row with a
 * button inside is a TapCard instead.
 */
export function TapRow({
    onPress,
    label,
    hint,
    children,
    testID,
}: {
    readonly onPress: (() => void) | null;
    readonly label: string;
    readonly hint?: string;
    readonly children: ReactNode;
    readonly testID?: string;
}) {
    const background = useCardColor();
    return (
        <Pressable
            accessible
            accessibilityRole={onPress === null ? undefined : 'button'}
            accessibilityLabel={label}
            {...(hint === undefined || onPress === null ? {} : { accessibilityHint: hint })}
            disabled={onPress === null}
            onPress={onPress ?? undefined}
            testID={testID}
            style={{ minHeight: TOUCH_TARGET_PT, backgroundColor: background }}
            className="rounded-3xl active:opacity-80"
        >
            <View className="gap-1 p-4">{children}</View>
        </Pressable>
    );
}

/**
 * A card a person taps to open (an Inbox item): the whole card is a target, 48 pt tall at least. It is
 * not an element of its own for screen readers, which would hide everything inside it (its buttons
 * included): a card holds a button that does the same, and that button is what VoiceOver reaches.
 */
export function TapCard({
    onPress,
    children,
    testID,
}: {
    readonly onPress: () => void;
    readonly children: ReactNode;
    readonly testID?: string;
}) {
    const background = useCardColor();
    return (
        <Pressable
            accessible={false}
            onPress={onPress}
            testID={testID}
            style={{ minHeight: TOUCH_TARGET_PT, backgroundColor: background }}
            className="rounded-3xl active:opacity-80"
        >
            <View className="gap-2 p-4">{children}</View>
        </Pressable>
    );
}

/**
 * A bar's title a person taps (a chat's, to open its info): at least 48 pt each way whatever it holds
 * (one line while the chat loads, two after), its text centered. With no `onPress` it is the bar's
 * header and nothing more. Its own size, not a slop: a slop sized for a 44 pt button left a one-line
 * title a 26 pt target (Sol r1 on #248).
 */
export function TapTitle({
    onPress,
    label,
    hint,
    children,
    testID,
}: {
    readonly onPress: (() => void) | null;
    readonly label: string;
    readonly hint: string;
    readonly children: ReactNode;
    readonly testID?: string;
}) {
    return (
        <Pressable
            accessible
            accessibilityRole={onPress === null ? 'header' : 'button'}
            accessibilityLabel={label}
            {...(onPress === null ? {} : { accessibilityHint: hint })}
            disabled={onPress === null}
            onPress={onPress ?? undefined}
            testID={testID}
            style={{ minHeight: TOUCH_TARGET_PT, minWidth: TOUCH_TARGET_PT }}
            className="max-w-64 items-center justify-center active:opacity-60"
        >
            {children}
        </Pressable>
    );
}

/**
 * A form's picker row (New session's profile, folder and kind): its name on the left, the choice on
 * the right ("Choose" before one), at least 48 pt tall, one button for screen readers that says both.
 * It opens the picker; it holds no choice itself.
 */
export function PickerRow({
    title,
    value,
    hint,
    onPress,
    disabled = false,
    testID,
}: {
    readonly title: string;
    /** The choice, or null before one. */
    readonly value: string | null;
    readonly hint: string;
    readonly onPress: () => void;
    readonly disabled?: boolean;
    readonly testID?: string;
}) {
    const shown = value ?? 'Choose';
    return (
        <Pressable
            accessible
            accessibilityRole="button"
            accessibilityLabel={`${title}, ${shown}`}
            accessibilityHint={hint}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={onPress}
            testID={testID}
            style={{ minHeight: TOUCH_TARGET_PT }}
            className="flex-row items-center gap-3 px-4 py-3 active:opacity-70"
        >
            <Text>{title}</Text>
            <Text
                tone={value === null ? 'primary' : 'muted'}
                numberOfLines={1}
                ellipsizeMode="head"
                className="min-w-0 flex-1 text-right"
            >
                {shown}
            </Text>
        </Pressable>
    );
}

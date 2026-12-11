import type { ReactNode } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import { Button, type ButtonProps, Field, type FieldProps, Text } from '../ui';

import { BUTTON_SLOP, shownText, TOUCH_TARGET_PT } from './phone-rules';

// The Factory app's phone rules as components (the rules themselves: phone-rules.ts). Factory screens
// use these, never the primitives they wrap: tests/factory/phone-rules.test.ts holds that.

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
 * A card a person taps to open (an Inbox item): the whole card is the target, 48 pt tall at least,
 * named for screen readers by `label`. Buttons inside it keep their own taps.
 */
export function TapCard({
    label,
    hint,
    onPress,
    children,
    testID,
}: {
    readonly label: string;
    readonly hint?: string;
    readonly onPress: () => void;
    readonly children: ReactNode;
    readonly testID?: string;
}) {
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint={hint}
            onPress={onPress}
            testID={testID}
            style={{ minHeight: TOUCH_TARGET_PT }}
            className="rounded-3xl border border-border bg-card active:opacity-80"
        >
            <View className="gap-2 p-4">{children}</View>
        </Pressable>
    );
}

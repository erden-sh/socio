import { type Ref, useState } from 'react';
import {
    Platform,
    Text as NativeText,
    TextInput,
    type TextInputInstance,
    useWindowDimensions,
    View,
} from 'react-native';

import {
    cleanCode,
    codeBoxes,
    codeBoxesValue,
    codeBoxMetrics,
    codeLength,
    type CodeSymbols,
} from '../shell/code-boxes';
import { useColors, useScheme } from '../theme/scheme';

import { cx } from './cx';
import { Text } from './text';
import { textMetrics } from './type-scale';
import { useAnnouncement } from './use-announcement';

// A one-time code in boxes, one symbol each, in groups with a minus between them: the web's
// shadcn/ui InputOTP (CB-575, packages/client/src/components/ui/input-otp.tsx), its slots in the
// app's tokens (border-input, the ring's border and 3 px halo on the active one, destructive with an
// error, input/30 in dark), at the Field's height and the body's size. One TextInput holds the code and is the one element screen readers
// find, named by the label; it lies over the boxes, its text and caret transparent, so a tap focuses
// it, a long press offers Paste, and the system's one-time-code autofill (iOS's `oneTimeCode` from
// Mail and Messages, Android's SMS OTP) fills it. The boxes only draw what it holds
// (src/shell/code-boxes.ts): the box the next symbol goes into is highlighted as the web's ring
// while the field has focus, every box red with an error. What is typed or pasted is cleaned before
// `onChangeText` hears it (no spaces or dashes, capitals; digits only for a numeric code), so a
// paste of "abcd efgh" or "123-456" fills every box. Sizes follow the row's width and the font
// scale (`codeBoxMetrics`), so text at twice the size grows the symbols and the boxes without
// clipping either or running off the screen. The hint or the error sits under the boxes, as
// Field's does, and an error is said as it appears.

export interface CodeBoxesProps {
    readonly label: string;
    /** The code so far, as `onChangeText` gave it (cleaned). */
    readonly value: string;
    readonly onChangeText: (code: string) => void;
    /** The boxes in their groups, e.g. [4, 4] for ABCD-EFGH or [3, 3] for 123-456. */
    readonly groups: readonly number[];
    readonly symbols: CodeSymbols;
    /** A line under the boxes on what to enter; an error takes its place. */
    readonly hint?: string;
    /** What's wrong with the code, said by screen readers when it appears or changes. */
    readonly error?: string;
    readonly editable?: boolean;
    /** Something is being done with the code: the boxes dim and keep the keyboard, as the field stays on. */
    readonly busy?: boolean;
    readonly autoFocus?: boolean;
    /** The keyboard's Go (the field also submits itself; this is for a key press on a whole code). */
    readonly onSubmitEditing?: () => void;
    /** How many characters the hidden field takes, a paste with its separators included. */
    readonly maxLength?: number;
    readonly testID?: string;
    readonly ref?: Ref<TextInputInstance>;
}

/**
 * The hidden field's text, which draws nothing (the boxes show the code). On iOS the caret is
 * pinned after the last symbol, so a tap anywhere in the row types on from there, and the text is
 * as tall as the row allows: React Native's keyboard insets scroll the caret above the keyboard,
 * not the field, and a small caret left the boxes half under it at large text sizes. On Android
 * the keyboard controller scrolls the whole field, and a pinned selection or a large font fights
 * the keyboard's composing text (Gboard draws it, and the code never went), so the text is 1 pt
 * there: all of it in the field's first point, every tap after it.
 */
function hiddenText(os: string, length: number, height: number) {
    const style = {
        position: 'absolute' as const,
        top: 0,
        left: 0,
        right: 0,
        height,
        color: 'transparent',
        backgroundColor: 'transparent',
        padding: 0,
    };
    return os === 'ios'
        ? { selection: { start: length, end: length }, style: { ...style, fontSize: Math.round(height * 0.6) } }
        : { style: { ...style, fontSize: 1 } };
}

export function CodeBoxes({
    label,
    value,
    onChangeText,
    groups,
    symbols,
    hint,
    error,
    editable = true,
    busy = false,
    autoFocus,
    onSubmitEditing,
    maxLength,
    testID,
    ref,
}: CodeBoxesProps) {
    const [focused, setFocused] = useState(false);
    const [room, setRoom] = useState(320);
    const { fontScale } = useWindowDimensions();
    const colors = useColors();
    const scheme = useScheme();
    const invalid = error !== undefined && error !== '';
    useAnnouncement(invalid ? error : undefined, { onAppear: true });

    const symbol = textMetrics('body', fontScale, Platform.OS).fontSize * fontScale;
    const metrics = codeBoxMetrics(room, groups, symbol);
    const boxes = codeBoxes(value, groups, focused && editable);
    const halo = invalid ? `${colors.destructive}${scheme === 'dark' ? '66' : '33'}` : `${colors.ring}80`;

    return (
        <View className="gap-1.5 self-stretch">
            <Text variant="subheadline" weight="medium" accessibilityElementsHidden importantForAccessibility="no">
                {label}
            </Text>
            <View
                className="self-stretch"
                onLayout={(event) => setRoom(event.nativeEvent.layout.width)}
                testID={testID === undefined ? undefined : `${testID}-boxes`}
            >
                <View
                    className={cx('flex-row items-center justify-center', (!editable || busy) && 'opacity-50')}
                    style={{ height: metrics.height }}
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    pointerEvents="none"
                >
                    {boxes.map((group, at) => (
                        <View key={at} className="flex-row items-center">
                            {at === 0 ? null : (
                                // The web's separator: lucide's minus, a 2 px stroke 14 wide in a 24 box.
                                <View
                                    className="items-center justify-center"
                                    style={{ width: metrics.separator, marginHorizontal: metrics.gap }}
                                >
                                    <View className="rounded-full bg-foreground" style={{ width: 14, height: 2 }} />
                                </View>
                            )}
                            {group.map((box, index) => (
                                <View
                                    key={index}
                                    className={cx(
                                        // The web's slot: a group's slots share their borders, its outer
                                        // corners rounded; the active one on top with the ring's border.
                                        'items-center justify-center border-y border-r bg-transparent dark:bg-input/30',
                                        index === 0 && 'rounded-l-md border-l',
                                        index === group.length - 1 && 'rounded-r-md',
                                        invalid ? 'border-destructive' : box.active ? 'border-ring' : 'border-input',
                                    )}
                                    style={[
                                        { width: metrics.width, height: metrics.height },
                                        box.active
                                            ? { zIndex: 1, outlineWidth: 3, outlineStyle: 'solid', outlineColor: halo }
                                            : null,
                                    ]}
                                >
                                    <NativeText
                                        allowFontScaling={false}
                                        numberOfLines={1}
                                        className="text-foreground"
                                        style={{
                                            fontSize: metrics.fontSize,
                                            lineHeight: Math.ceil(metrics.fontSize * 1.3),
                                            fontVariant: ['tabular-nums'],
                                        }}
                                    >
                                        {box.symbol}
                                    </NativeText>
                                </View>
                            ))}
                        </View>
                    ))}
                </View>
                <TextInput
                    ref={ref}
                    testID={testID}
                    value={value}
                    onChangeText={(text) => onChangeText(cleanCode(text, symbols))}
                    editable={editable}
                    autoFocus={autoFocus}
                    onSubmitEditing={onSubmitEditing}
                    returnKeyType="go"
                    keyboardType={symbols === 'digits' ? 'number-pad' : 'default'}
                    autoCapitalize={symbols === 'digits' ? 'none' : 'characters'}
                    autoCorrect={false}
                    spellCheck={false}
                    autoComplete={Platform.OS === 'android' ? 'sms-otp' : 'one-time-code'}
                    textContentType="oneTimeCode"
                    importantForAutofill="yes"
                    maxLength={maxLength ?? codeLength(groups) * 3}
                    accessibilityLabel={label}
                    accessibilityHint={invalid ? error : hint}
                    accessibilityValue={{ text: codeBoxesValue(value, groups) }}
                    accessibilityState={{ disabled: !editable, busy }}
                    onFocus={() => setFocused(true)}
                    onBlur={() => setFocused(false)}
                    caretHidden
                    contextMenuHidden={false}
                    allowFontScaling={false}
                    {...hiddenText(Platform.OS, value.length, metrics.height)}
                    selectionColor="transparent"
                    cursorColor="transparent"
                    underlineColorAndroid="transparent"
                />
            </View>
            {invalid ? (
                <Text tone="destructive" accessibilityRole="alert" accessibilityLiveRegion="polite">
                    {error}
                </Text>
            ) : hint === undefined ? null : (
                <Text variant="subheadline" tone="muted">
                    {hint}
                </Text>
            )}
        </View>
    );
}

import type { ReactNode } from 'react';
import {
    type ColorValue,
    Image,
    Platform,
    Pressable,
    ScrollView,
    Switch,
    TextInput,
    useWindowDimensions,
    View,
    type ViewProps,
} from 'react-native';

import {
    AppSymbol,
    Button,
    type ButtonProps,
    Field,
    type FieldProps,
    RowSeparator,
    Text,
    textMetrics,
    useCardSurface,
} from '../ui';
import type { SymbolName } from '../ui/symbols';

import { BUTTON_SLOP, shownText, slopTo, TOUCH_TARGET_PT } from './phone-rules';

// The Factory app's phone rules as components (the rules themselves: phone-rules.ts). Factory screens
// use these, never the primitives they wrap: tests/factory/phone-rules.test.ts holds that.

/**
 * A card, as the board draws it (L1–L4): white on a grouped page's gray in Light, a white cell with a
 * hairline ring on a plain page (`useCardSurface`). Its shape and padding come from `className`.
 */
export function FactoryCard({ style, ...props }: ViewProps & { readonly className?: string }) {
    const surface = useCardSurface();
    return <View {...props} style={[surface, style]} />;
}

/**
 * One card holding a list's rows, as the board groups accounts and machines (L4, C1): the card's
 * surface once, rows inside it `bare`, each after the first `separated` by a hairline.
 */
export function FactoryGroup({ children, testID }: { readonly children: ReactNode; readonly testID?: string }) {
    const surface = useCardSurface();
    return (
        <View testID={testID} style={surface} className="overflow-hidden rounded-3xl">
            {children}
        </View>
    );
}

/**
 * How a row sits in a list: on its own card (the default), or `bare` (in a `FactoryGroup`, or a plain
 * list on the page, as Sessions, L2), with a hairline above it when `separated`, from `inset` points in.
 */
export interface RowPlace {
    readonly bare?: boolean;
    readonly separated?: boolean;
    /** Where the hairline starts: the row's text (16, a group's padding), or 0 in a plain list. */
    readonly inset?: number;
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
 * A section's heading over its list (board C1's "Accounts", "Machines"): the words as written, in title case,
 * not iOS's uppercase grouped header, inset to the rows' text.
 */
export function SectionTitle({ children, testID }: { readonly children: ReactNode; readonly testID?: string }) {
    return (
        <Text variant="subheadline" weight="semibold" tone="muted" className="px-4" testID={testID}>
            {children}
        </Text>
    );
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
    bare = false,
    separated = false,
    inset = 16,
    chevron = false,
}: {
    readonly onPress: (() => void) | null;
    readonly label: string;
    readonly hint?: string;
    readonly children: ReactNode;
    readonly testID?: string;
    /** A chevron at its end, for a row that pushes a page (board P1, C1). */
    readonly chevron?: boolean;
} & RowPlace) {
    const card = useCardSurface();
    const surface = bare ? null : card;
    return (
        <Pressable
            accessible
            accessibilityRole={onPress === null ? undefined : 'button'}
            accessibilityLabel={label}
            {...(hint === undefined || onPress === null ? {} : { accessibilityHint: hint })}
            disabled={onPress === null}
            onPress={onPress ?? undefined}
            testID={testID}
            style={[{ minHeight: TOUCH_TARGET_PT }, surface]}
            className={bare ? 'active:opacity-80' : 'rounded-3xl active:opacity-80'}
        >
            {separated ? <RowSeparator inset={inset} /> : null}
            {chevron ? (
                <View
                    className={
                        bare && inset === 0 ? 'flex-row items-center gap-3 py-3' : 'flex-row items-center gap-3 p-4'
                    }
                >
                    <View className="min-w-0 flex-1 gap-1">{children}</View>
                    <AppSymbol name="chevron-right" size={14} color="muted-foreground" />
                </View>
            ) : (
                <View className={bare && inset === 0 ? 'gap-1 py-3' : 'gap-1 p-4'}>{children}</View>
            )}
        </Pressable>
    );
}

/**
 * A list row of its own layout that a person taps to open (the Inbox's Finished row), and that has accessibility
 * actions of its own (Dismiss): one element for screen readers, a button where it opens (`onPress`), plain where it
 * doesn't. 48 pt tall at least. The row draws its own fill, separator and padding inside.
 */
export function TapSurface({
    onPress,
    label,
    hint,
    actions,
    onAction,
    onLongPress,
    fill,
    children,
    testID,
}: {
    readonly onPress: (() => void) | null;
    readonly label: string;
    readonly hint?: string;
    readonly actions?: readonly { readonly name: string; readonly label: string }[];
    readonly onAction?: (name: string) => void;
    /** A long-press menu's row hands the hold to the menu (LONG_PRESS_TO_MENU), so it never ends in a tap. */
    readonly onLongPress?: () => void;
    /** Its background color, so a swipe's pane under it shows only as it moves. */
    readonly fill?: ColorValue | undefined;
    readonly children: ReactNode;
    readonly testID?: string;
}) {
    return (
        <Pressable
            accessible
            accessibilityRole={onPress === null ? undefined : 'button'}
            accessibilityLabel={label}
            {...(hint === undefined || onPress === null ? {} : { accessibilityHint: hint })}
            {...(actions === undefined ? {} : { accessibilityActions: [...actions] })}
            onAccessibilityAction={(event) => onAction?.(event.nativeEvent.actionName)}
            disabled={onPress === null}
            onPress={onPress ?? undefined}
            {...(onLongPress === undefined ? {} : { onLongPress })}
            testID={testID}
            style={[{ minHeight: TOUCH_TARGET_PT }, fill === undefined ? null : { backgroundColor: fill }]}
            className="active:opacity-80"
        >
            {children}
        </Pressable>
    );
}

/**
 * A row that is one switch, as Socio's App lock row is: the whole row (48 pt at least) toggles it and is
 * what screen readers reach, with the row's words; the drawn switch only shows the state.
 */
export function TapSwitchRow({
    label,
    hint,
    on,
    disabled,
    onToggle,
    trackOn,
    trackOff,
    children,
    testID,
}: {
    readonly label: string;
    readonly hint: string;
    readonly on: boolean;
    readonly disabled: boolean;
    readonly onToggle: () => void;
    readonly trackOn: ColorValue;
    readonly trackOff: ColorValue;
    readonly children: ReactNode;
    readonly testID?: string;
}) {
    return (
        <Pressable
            accessible
            accessibilityRole="switch"
            accessibilityLabel={label}
            accessibilityHint={hint}
            accessibilityState={{ checked: on, disabled }}
            disabled={disabled}
            onPress={onToggle}
            testID={testID}
            style={{ minHeight: TOUCH_TARGET_PT }}
            className="flex-row items-center gap-3 px-4 py-3 active:opacity-80"
        >
            {children}
            <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                <Switch
                    {...(testID === undefined ? {} : { testID: `${testID}-switch` })}
                    value={on}
                    disabled={disabled}
                    onValueChange={onToggle}
                    trackColor={{ false: trackOff, true: trackOn }}
                    ios_backgroundColor={trackOff}
                />
            </View>
        </Pressable>
    );
}

/**
 * A chip under a bar (board S2's goal): an icon and a short label on a pill, 28 pt tall, its touch area
 * grown to 48 pt. With no `onPress` it only shows (a screen reader reads it as text).
 */
export function TapChip({
    onPress,
    icon,
    label,
    hint,
    testID,
}: {
    readonly onPress: (() => void) | null;
    readonly icon: SymbolName;
    readonly label: string;
    readonly hint: string;
    readonly testID?: string;
}) {
    return (
        <Pressable
            accessible
            accessibilityRole={onPress === null ? 'text' : 'button'}
            accessibilityLabel={label}
            {...(onPress === null ? {} : { accessibilityHint: hint })}
            disabled={onPress === null}
            onPress={onPress ?? undefined}
            hitSlop={slopTo(CHIP_PT)}
            testID={testID}
            style={{ height: CHIP_PT, maxWidth: CHIP_MAX_PT }}
            className="flex-row items-center gap-1.5 self-center rounded-full bg-muted px-2.5 active:opacity-80"
        >
            <AppSymbol name={icon} size={13} color="muted-foreground" />
            <Text variant="meta" weight="medium" numberOfLines={1} className="shrink">
                {label}
            </Text>
        </Pressable>
    );
}

const CHIP_PT = 28;
const CHIP_MAX_PT = 260;

/**
 * A picture a person taps to see whole (a transcript's image): the picture is the target, its touch
 * area grown to 48 pt when it is smaller, one element for screen readers with its label.
 */
export function TapImage({
    onPress,
    label,
    hint,
    size,
    end = false,
    children,
    testID,
}: {
    readonly onPress: (() => void) | null;
    readonly label: string;
    readonly hint: string;
    readonly size: { readonly width: number; readonly height: number };
    /** On the person's side (the end), else the start. */
    readonly end?: boolean;
    readonly children: ReactNode;
    readonly testID?: string;
}) {
    return (
        <Pressable
            accessible
            accessibilityRole={onPress === null ? 'image' : 'imagebutton'}
            accessibilityLabel={label}
            {...(onPress === null ? {} : { accessibilityHint: hint })}
            disabled={onPress === null}
            onPress={onPress ?? undefined}
            hitSlop={slopTo(Math.min(size.width, size.height))}
            testID={testID}
            style={size}
            className={
                end
                    ? 'self-end overflow-hidden rounded-2xl bg-muted active:opacity-80'
                    : 'self-start overflow-hidden rounded-2xl bg-muted active:opacity-80'
            }
        >
            {children}
        </Pressable>
    );
}

/**
 * A small round or squircle target, a bar's avatar (board I1's workspace): a button the size of what it
 * shows, its touch area grown to 48 pt.
 */
export function TapAvatar({
    onPress,
    label,
    hint,
    size,
    children,
    testID,
}: {
    readonly onPress: () => void;
    readonly label: string;
    readonly hint: string;
    readonly size: number;
    readonly children: ReactNode;
    readonly testID?: string;
}) {
    return (
        <Pressable
            accessible
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint={hint}
            onPress={onPress}
            hitSlop={slopTo(size)}
            testID={testID}
            style={{ width: size, height: size }}
            className="active:opacity-70"
        >
            {children}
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
    bare = false,
    separated = false,
    inset = 16,
}: {
    readonly onPress: () => void;
    readonly children: ReactNode;
    readonly testID?: string;
} & RowPlace) {
    const card = useCardSurface();
    const surface = bare ? null : card;
    return (
        <Pressable
            accessible={false}
            onPress={onPress}
            testID={testID}
            style={[{ minHeight: TOUCH_TARGET_PT }, surface]}
            className={bare ? 'active:opacity-80' : 'rounded-3xl active:opacity-80'}
        >
            {separated ? <RowSeparator inset={inset} /> : null}
            <View className={bare && inset === 0 ? 'gap-2 py-3' : 'gap-2 p-4'}>{children}</View>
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

/**
 * A chat's one-line composer (board S2): a rounded field that grows with what is typed, its send button
 * inside it at the end, at least 48 pt tall. `label` is what screen readers call the field; the
 * placeholder ("Reply or steer…") is what shows while it is empty.
 */
export function FactoryComposer({
    label,
    placeholder,
    value,
    onChangeText,
    sendLabel,
    onSend,
    busy = false,
    canSend,
    leading,
    testID,
}: {
    readonly label: string;
    readonly placeholder: string;
    readonly value: string;
    readonly onChangeText: (text: string) => void;
    readonly sendLabel: string;
    readonly onSend: () => void;
    readonly busy?: boolean;
    /** Send is on: by default, while something is typed. A draft of pictures alone sends too. */
    readonly canSend?: boolean;
    /** What goes before the field, outside it (board S2's +). */
    readonly leading?: ReactNode;
    readonly testID?: string;
}) {
    const { fontScale } = useWindowDimensions();
    const field = (
        <View
            className="min-w-0 flex-1 flex-row items-end gap-1 rounded-3xl border border-input bg-card pr-1 pl-4 dark:bg-input/30"
            style={{ minHeight: TOUCH_TARGET_PT + 4 }}
            {...(leading === undefined ? { testID } : {})}
        >
            <TextInput
                accessibilityLabel={label}
                placeholder={placeholder}
                value={value}
                onChangeText={onChangeText}
                editable={!busy}
                multiline
                testID={testID === undefined ? undefined : `${testID}-input`}
                className="min-w-0 flex-1 py-3 text-foreground"
                style={[textMetrics('body', fontScale, Platform.OS), { minHeight: TOUCH_TARGET_PT, maxHeight: 160 }]}
                placeholderTextColorClassName="accent-muted-foreground"
                cursorColorClassName="accent-primary"
                selectionColorClassName="accent-primary"
                selectionHandleColorClassName="accent-primary"
            />
            <View className="py-0.5">
                <Button
                    label={sendLabel}
                    icon="send"
                    iconOnly
                    busy={busy}
                    disabled={!(canSend ?? value.trim() !== '')}
                    onPress={onSend}
                    hitSlop={BUTTON_SLOP}
                    {...(testID === undefined ? {} : { testID: `${testID}-send` })}
                />
            </View>
        </View>
    );
    if (leading === undefined) {
        return field;
    }
    return (
        <View className="flex-row items-end gap-2" testID={testID}>
            {leading}
            {field}
        </View>
    );
}

/** Board S2's + beside the composer: drawn only, inside the menu that takes its tap. */
export function ComposerPlus({ disabled = false }: { readonly disabled?: boolean }) {
    return (
        <View
            className={
                disabled
                    ? 'items-center justify-center rounded-full border border-input bg-card opacity-50 dark:bg-input/30'
                    : 'items-center justify-center rounded-full border border-input bg-card dark:bg-input/30'
            }
            style={{ width: TOUCH_TARGET_PT + 4, height: TOUCH_TARGET_PT + 4 }}
        >
            <AppSymbol name="plus" size={22} color="foreground" />
        </View>
    );
}

/** A picture waiting in a draft (board S2): its thumbnail and a button that takes it out. */
export function AttachmentChip({
    uri,
    label,
    removeLabel,
    onRemove,
    disabled = false,
    testID,
}: {
    readonly uri: string;
    /** What screen readers call the picture ("Picture 1 of 2"). */
    readonly label: string;
    readonly removeLabel: string;
    readonly onRemove: () => void;
    readonly disabled?: boolean;
    readonly testID?: string;
}) {
    return (
        <View className="flex-row items-center gap-1 rounded-2xl bg-muted p-1" testID={testID}>
            <Image
                source={{ uri }}
                accessible
                accessibilityRole="image"
                accessibilityLabel={label}
                resizeMode="cover"
                style={{ width: ATTACHMENT_THUMB_PT, height: ATTACHMENT_THUMB_PT, borderRadius: 12 }}
            />
            <Button
                label={removeLabel}
                icon="x"
                iconOnly
                variant="ghost"
                disabled={disabled}
                onPress={onRemove}
                hitSlop={BUTTON_SLOP}
                {...(testID === undefined ? {} : { testID: `${testID}-remove` })}
            />
        </View>
    );
}

const ATTACHMENT_THUMB_PT = 48;

/** "Working · 12 s" with the frame's three dots (S2): drawn still, so Reduce Motion has nothing to stop. */
export function WorkingLine({ text, testID }: { readonly text: string; readonly testID?: string }) {
    return (
        <View className="flex-row items-center gap-2" accessible accessibilityLabel={text} testID={testID}>
            <View className="flex-row gap-1">
                <View className="size-1.5 rounded-full bg-primary" />
                <View className="size-1.5 rounded-full bg-primary/60" />
                <View className="size-1.5 rounded-full bg-primary/30" />
            </View>
            <Text variant="meta" tone="muted">
                {text}
            </Text>
        </View>
    );
}

/**
 * A command to approve, in monospace that wraps (board I3, S2; factory-330): the person reads it
 * whole before deciding, where a WideBox would hide its end off the side. Text never grows wider
 * than its box, and a token longer than the line breaks inside itself, so the page still never
 * widens. `lines` caps it on a card; a sheet shows it all.
 */
export function CommandText({
    command,
    lines,
    testID,
}: {
    readonly command: string;
    readonly lines?: number;
    readonly testID?: string;
}) {
    return (
        <View className="rounded-xl bg-muted px-3 py-2">
            <Text
                mono
                variant="meta"
                tone="default"
                selectable
                {...(lines === undefined ? {} : { numberOfLines: lines })}
                {...(testID === undefined ? {} : { testID })}
            >
                {command}
            </Text>
        </View>
    );
}

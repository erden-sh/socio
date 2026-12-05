import { Image } from 'expo-image';
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from 'react';
import {
    Platform,
    Pressable,
    ScrollView,
    type ScrollViewInstance,
    StyleSheet,
    useWindowDimensions,
    View,
} from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue } from 'react-native-reanimated';

import type { CalendarMode } from '@socio/shared/dataset-views/definition';

import { useSay } from '../i18n/use-t';
import { datasets } from '../i18n/words';
import { useDatasetPicture } from '../platform/image-cache';
import { ACTIVE_OFFSET, FAIL_OFFSET, pageShift } from '../shell/board-swipe';
import {
    addDays,
    type BoardView,
    type CalendarEntry,
    calendarRange,
    calendarTitle,
    columnPicker,
    daysOf,
    entriesOn,
    type FieldValue,
    type GalleryCover,
    galleryColumns,
    galleryNear,
    galleryRowBounds,
    hourName,
    paletteTone,
    PHONE_CALENDAR_MODES,
    type RowBounds,
    type RowCard,
    type TableView,
    timedBox,
    timedLanes,
    weekdayName,
    weekStart,
} from '../shell/dataset-view';
import { LONG_PRESS_TO_MENU } from '../shell/native-menu';
import { useScheme } from '../theme/scheme';
import { theme } from '../theme/theme';
import { AppSymbol, Button, SegmentedControl, Text } from '../ui';
import { cx } from '../ui/cx';

import { ActionMenu } from './action-menu';
import { type BoardSwipe, boardSwipeCallbacks } from './board-swipe-gesture';

// The layouts of a dataset view on the phone (CB-469, CB-451), drawn from
// src/shell/dataset-view.ts's models. Only the presentation adapts; every field,
// column and range stays reachable:
// - table: a sticky first column beside a sideways scroll of every other
//   visible column (the priority fields first), the totals as its last row;
// - list: each row's title and priority fields, a chevron that expands it in
//   place to every visible field;
// - gallery: cards two to a row on a phone, each its cover (the cover field's
//   first image, from the dataset's files through the image cache, or a
//   placeholder), its title and its priority fields; a tap opens the row;
// - board: one column in focus, full width, the column chips above it (hidden
//   columns under "Hidden columns") and the Issues Board's sideways swipe
//   (CB-468's pan, board-swipe-gesture.ts) between the visible ones;
// - calendar: Day (with its week strip), Week, Month and Agenda in the
//   platform's segmented control, Previous, Today and Next; Day and Week draw
//   timed entries on a time grid and multi-day ones across the top; a month
//   day opens its Day.
// A row opens the record sheet (every field, with editing) through `onOpen`.

/** An option's chip in its palette color (a name, never a CSS value: `paletteTone`). */
export function OptionChip({ text, color }: { text: string; color?: string }) {
    const tone = theme[useScheme()].tones[paletteTone(color)];
    return (
        <View className="self-start rounded-full px-2 py-0.5" style={{ backgroundColor: tone.tint }}>
            <Text variant="footnote" weight="medium" numberOfLines={1} style={{ color: tone.foreground }}>
                {text}
            </Text>
        </View>
    );
}

function Value({ value }: { value: FieldValue }) {
    if (value.colors !== undefined && value.colors.length > 0) {
        const parts = value.text.split(', ');
        return (
            <View className="flex-row flex-wrap gap-1">
                {parts.map((part, index) => (
                    <OptionChip
                        key={`${part}-${index}`}
                        text={part}
                        {...(value.colors?.[index] === undefined ? {} : { color: value.colors[index] })}
                    />
                ))}
            </View>
        );
    }
    return (
        <Text variant="subheadline" numberOfLines={2} className="min-w-0 shrink">
            {value.text === '' ? '—' : value.text}
        </Text>
    );
}

/** A label and its value, on a card or an expanded line. */
function FieldLine({ value }: { value: FieldValue }) {
    return (
        <View className="flex-row items-start gap-3">
            <Text variant="footnote" tone="muted" numberOfLines={1} className="w-24 pt-0.5">
                {value.label}
            </Text>
            <View className="min-w-0 flex-1">
                <Value value={value} />
            </View>
        </View>
    );
}

/** A row's card: its title, the priority fields, and its other fields once expanded. */
export function RowCardView(props: {
    card: RowCard;
    expanded: boolean;
    onToggle: () => void;
    onOpen: () => void;
    cover?: ReactNode;
    /** A long-press opens the row's menu (a board card's Move to). */
    menu?: boolean;
    /** A board card's Move to…, also a screen reader's action on the card. */
    onMove?: () => void;
    testID: string;
}) {
    const { card, expanded } = props;
    const say = useSay();
    const more = card.more.length;
    return (
        <View className="overflow-hidden rounded-xl border border-border bg-card" testID={props.testID}>
            {props.cover ?? null}
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={card.accessibilityLabel}
                accessibilityHint={say(datasets('rows.opens'))}
                accessibilityState={more > 0 ? { expanded } : undefined}
                accessibilityActions={[
                    ...(more > 0
                        ? [{ name: 'expand', label: say(datasets(expanded ? 'rows.collapse' : 'rows.expand')) }]
                        : []),
                    ...(props.onMove === undefined
                        ? []
                        : [{ name: 'move', label: say(datasets('board.move-card', { card: card.title })) }]),
                ]}
                onAccessibilityAction={(event) =>
                    event.nativeEvent.actionName === 'move' ? props.onMove?.() : props.onToggle()
                }
                onPress={props.onOpen}
                {...(props.menu === true ? { onLongPress: LONG_PRESS_TO_MENU } : {})}
                className="gap-2 p-3 active:bg-accent"
            >
                <View className="flex-row items-center gap-2">
                    <Text variant="headline" numberOfLines={2} className="min-w-0 flex-1">
                        {card.title}
                    </Text>
                    {more > 0 ? (
                        <Pressable
                            hitSlop={12}
                            accessibilityElementsHidden
                            importantForAccessibility="no-hide-descendants"
                            onPress={props.onToggle}
                            testID={`${props.testID}-expand`}
                            className="size-8 items-center justify-center rounded-full active:bg-accent"
                        >
                            <AppSymbol
                                name={expanded ? 'chevron-up' : 'chevron-down'}
                                color="muted-foreground"
                                size={16}
                            />
                        </Pressable>
                    ) : null}
                </View>
                {card.lead.map((value) => (
                    <FieldLine key={value.field} value={value} />
                ))}
                {expanded ? card.more.map((value) => <FieldLine key={value.field} value={value} />) : null}
            </Pressable>
        </View>
    );
}

// ----- List and gallery -----

export function CardList(props: {
    cards: readonly RowCard[];
    expanded: ReadonlySet<string>;
    onToggle: (key: string) => void;
    onOpen: (key: string) => void;
    cover?: (key: string) => ReactNode;
    /** Wraps each card (a board card in its Move to menu). */
    wrap?: (key: string, card: ReactElement) => ReactNode;
    /** A board card's Move to…. */
    onMove?: (key: string) => void;
    empty: string;
    testID: string;
}) {
    if (props.cards.length === 0) {
        return (
            <Text variant="subheadline" tone="muted" className="py-8 text-center" testID={`${props.testID}-empty`}>
                {props.empty}
            </Text>
        );
    }
    return (
        <View className="gap-3" testID={props.testID}>
            {props.cards.map((card) => {
                const view = (
                    <RowCardView
                        key={card.key}
                        card={card}
                        expanded={props.expanded.has(card.key)}
                        onToggle={() => props.onToggle(card.key)}
                        onOpen={() => props.onOpen(card.key)}
                        cover={props.cover?.(card.key)}
                        menu={props.wrap !== undefined}
                        {...(props.onMove === undefined ? {} : { onMove: () => props.onMove?.(card.key) })}
                        testID={`${props.testID}-row-${card.key}`}
                    />
                );
                return props.wrap === undefined ? view : props.wrap(card.key, view);
            })}
        </View>
    );
}

// ----- Gallery -----

/** A gallery card: the cover over the title and the priority fields, each label over its value. */
export interface GalleryCard {
    readonly card: RowCard;
    readonly cover: GalleryCover;
}

/**
 * A gallery: its cards in rows of two on a phone (more on a wider screen), each opening the row.
 * A cover is the dataset's own file, read through the image cache; a card whose cover field holds
 * no image shows the placeholder, and a view without a cover field shows none.
 */
export function GalleryGrid(props: {
    cards: readonly GalleryCard[];
    datasetId: string;
    /** The workspace's files; the dev preview's fixtures have none to read. */
    live: boolean;
    /** How far the screen has scrolled: covers are read only for the rows near it (`galleryNear`). */
    scrollY: number;
    onOpen: (key: string) => void;
    empty: string;
    testID: string;
}) {
    const window = useWindowDimensions();
    const columns = galleryColumns(window.width);
    // Each row's bounds as laid out (rows differ with their titles and values); before that, a
    // cover and a few lines.
    const [measured, setMeasured] = useState<ReadonlyMap<number, RowBounds>>(() => new Map());
    const estimate = (window.width / columns) * 0.75 + 160;
    const measure = (row: number, bounds: RowBounds) =>
        setMeasured((was) => {
            const known = was.get(row);
            if (known !== undefined && known.y === bounds.y && known.height === bounds.height) {
                return was;
            }
            return new Map(was).set(row, bounds);
        });
    if (props.cards.length === 0) {
        return (
            <Text variant="subheadline" tone="muted" className="py-8 text-center" testID={`${props.testID}-empty`}>
                {props.empty}
            </Text>
        );
    }
    const rows = Array.from({ length: Math.ceil(props.cards.length / columns) }, (_, i) =>
        props.cards.slice(i * columns, i * columns + columns),
    );
    return (
        <View className="gap-3" testID={props.testID}>
            {rows.map((row, index) => (
                <View
                    key={row[0]!.card.key}
                    className="flex-row gap-3"
                    onLayout={(event: { nativeEvent: { layout: RowBounds } }) =>
                        measure(index, event.nativeEvent.layout)
                    }
                >
                    {row.map((entry) => (
                        <GalleryCardView
                            key={entry.card.key}
                            entry={entry}
                            datasetId={props.datasetId}
                            live={props.live}
                            near={galleryNear(
                                galleryRowBounds(index, measured, estimate, GALLERY_GAP),
                                props.scrollY,
                                window.height,
                            )}
                            onOpen={() => props.onOpen(entry.card.key)}
                            testID={`${props.testID}-row-${entry.card.key}`}
                        />
                    ))}
                    {Array.from({ length: columns - row.length }, (_, i) => (
                        <View key={`gap-${i}`} className="flex-1" />
                    ))}
                </View>
            ))}
        </View>
    );
}

/** The gallery's gap between rows (`gap-3`). */
const GALLERY_GAP = 12;

function GalleryCardView(props: {
    entry: GalleryCard;
    datasetId: string;
    live: boolean;
    /** The card is near the screen: its cover may be read. */
    near: boolean;
    onOpen: () => void;
    testID: string;
}) {
    const { card, cover } = props.entry;
    const say = useSay();
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={card.accessibilityLabel}
            accessibilityHint={say(datasets('rows.opens'))}
            onPress={props.onOpen}
            className="min-w-0 flex-1 overflow-hidden rounded-xl border border-border bg-card active:bg-accent"
            testID={props.testID}
        >
            {cover.state === 'none' ? null : cover.state === 'image' ? (
                <CoverImage
                    datasetId={props.datasetId}
                    fileId={cover.fileId}
                    live={props.live}
                    near={props.near}
                    testID={`${props.testID}-cover`}
                />
            ) : (
                <CoverPlaceholder testID={`${props.testID}-cover`} />
            )}
            <View className="gap-1.5 p-2.5">
                <Text variant="subheadline" weight="semibold" numberOfLines={2}>
                    {card.title}
                </Text>
                {card.lead.map((value) => (
                    <View key={value.field} className="gap-0.5">
                        <Text variant="footnote" tone="muted" numberOfLines={1}>
                            {value.label}
                        </Text>
                        <Value value={value} />
                    </View>
                ))}
            </View>
        </Pressable>
    );
}

/** A cover's frame: the Data tone's tint, 4:3, what a picture fills or the placeholder sits in. */
function CoverFrame({ children, testID }: { children?: ReactNode; testID: string }) {
    const tone = theme[useScheme()].tones.emerald;
    return (
        <View
            className="w-full items-center justify-center overflow-hidden"
            style={{ aspectRatio: 4 / 3, backgroundColor: tone.tint }}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            testID={testID}
        >
            {children}
        </View>
    );
}

/** No picture to show: an empty field, a document, or a file gone or of a type the phone can't draw. */
function CoverPlaceholder({ testID }: { testID: string }) {
    const tone = theme[useScheme()].tones.emerald;
    return (
        <CoverFrame testID={`${testID}-placeholder`}>
            <AppSymbol name="image-off" size={24} color={{ value: tone.foreground }} />
        </CoverFrame>
    );
}

/** The cover's picture from the image cache: the tint while it loads, the placeholder when it can't. */
function CoverImage(props: { datasetId: string; fileId: string; live: boolean; near: boolean; testID: string }) {
    const picture = useDatasetPicture(props.datasetId, props.fileId, props.live && props.near);
    if (props.live && !props.near && picture.state !== 'ready') {
        // Far from the screen and not held: the tint until the card comes near and its cover is read.
        return <CoverFrame testID={props.testID} />;
    }
    if (picture.state === 'gone' || picture.state === 'failed') {
        return <CoverPlaceholder testID={props.testID} />;
    }
    return (
        <CoverFrame testID={props.testID}>
            {picture.state === 'ready' ? (
                <Image
                    source={{ uri: picture.uri }}
                    cachePolicy="memory"
                    contentFit="cover"
                    style={StyleSheet.absoluteFill}
                    accessible={false}
                    testID={`${props.testID}-image`}
                />
            ) : null}
        </CoverFrame>
    );
}

// ----- Table -----

/** A table row at the default text size: the sticky column and the scrolled cells must match. */
const ROW = 44;

export function TableLayout({ table, onOpen }: { table: TableView; onOpen: (key: string) => void }) {
    const stickyWidth = table.sticky?.width ?? 0;
    // Both halves share one row height so they line up; it grows with the person's text size,
    // and every cell holds one line.
    const { fontScale } = useWindowDimensions();
    const rowHeight = Math.round(ROW * Math.max(1, fontScale));
    const header = (label: string, width: number, numeric: boolean, key: string) => (
        <View key={key} style={{ width, height: rowHeight }} className="justify-center border-b border-border px-2">
            <Text
                variant="footnote"
                weight="medium"
                tone="muted"
                numberOfLines={1}
                className={numeric ? 'text-right' : undefined}
            >
                {label}
            </Text>
        </View>
    );
    const cell = (text: string, width: number, numeric: boolean, key: string, strong = false) => (
        <View key={key} style={{ width, height: rowHeight }} className="justify-center border-b border-border px-2">
            <Text
                variant="subheadline"
                numberOfLines={1}
                weight={strong ? 'medium' : undefined}
                className={numeric ? 'text-right' : undefined}
            >
                {text}
            </Text>
        </View>
    );
    return (
        <View className="flex-row overflow-hidden rounded-xl border border-border bg-card" testID="dataset-table">
            {table.sticky === null ? null : (
                // The sticky first column: it stays while the rest scrolls sideways.
                <View
                    style={{ width: stickyWidth }}
                    className="border-r border-border bg-card"
                    testID="dataset-table-sticky"
                >
                    {header(table.sticky.label, stickyWidth, false, 'h')}
                    {table.rows.map((row) => (
                        <Pressable
                            key={row.key}
                            onPress={() => onOpen(row.key)}
                            accessibilityRole="button"
                            accessibilityLabel={row.first}
                            accessibilityHint="Opens the record"
                            className="active:bg-accent"
                        >
                            {cell(row.first, stickyWidth, false, 'c', true)}
                        </Pressable>
                    ))}
                    {table.totals === null ? null : cell(table.totals.first, stickyWidth, false, 't', true)}
                </View>
            )}
            <ScrollView horizontal showsHorizontalScrollIndicator testID="dataset-table-scroll" className="flex-1">
                <View>
                    <View className="flex-row">
                        {table.columns.map((column) =>
                            header(column.label, column.width, column.numeric, column.field),
                        )}
                    </View>
                    {table.rows.map((row) => (
                        <Pressable
                            key={row.key}
                            onPress={() => onOpen(row.key)}
                            className="flex-row active:bg-accent"
                            importantForAccessibility="no-hide-descendants"
                        >
                            {table.columns.map((column, index) =>
                                cell(row.cells[index] ?? '', column.width, column.numeric, column.field),
                            )}
                        </Pressable>
                    ))}
                    {table.totals === null ? null : (
                        <View className="flex-row" testID="dataset-table-totals">
                            {table.columns.map((column, index) =>
                                cell(
                                    table.totals?.cells[index] ?? '',
                                    column.width,
                                    column.numeric,
                                    column.field,
                                    true,
                                ),
                            )}
                        </View>
                    )}
                </View>
            </ScrollView>
        </View>
    );
}

// ----- Board -----

/** The column chips: every visible column with its count, then the hidden ones after a divider. */
function ColumnChips({ board, onFocus }: { board: BoardView; onFocus: (key: string | null) => void }) {
    const { shown, hidden } = columnPicker(board);
    const say = useSay();
    const focused = board.swipeable[board.focus]?.key;
    const reduceMotion = useReducedMotion();
    const scroller = useRef<ScrollViewInstance>(null);
    const spots = useRef(new Map<string, { x: number; width: number }>());
    const [viewport, setViewport] = useState(0);
    useEffect(() => {
        const spot = spots.current.get(String(focused));
        if (spot !== undefined && viewport > 0) {
            scroller.current?.scrollTo({
                x: Math.max(0, spot.x + spot.width / 2 - viewport / 2),
                animated: !reduceMotion,
            });
        }
    }, [focused, viewport, reduceMotion]);
    const chip = (column: BoardView['columns'][number]) => {
        const on = column.key === focused;
        return (
            <Pressable
                key={String(column.key)}
                onLayout={(event) => spots.current.set(String(column.key), event.nativeEvent.layout)}
                accessibilityRole="tab"
                accessibilityLabel={say(
                    datasets(column.hidden ? 'board.column-hidden' : 'board.column', {
                        column: column.label,
                        count: column.count,
                    }),
                )}
                accessibilityState={{ selected: on }}
                onPress={() => onFocus(column.key)}
                testID={`dataset-board-chip-${String(column.key)}`}
                className={cx(
                    'min-h-11 flex-row items-center gap-2 rounded-full border px-4',
                    on ? 'border-transparent bg-accent' : 'border-border active:bg-accent/50',
                    column.hidden && !on && 'border-dashed',
                )}
            >
                {column.hidden ? <AppSymbol name="eye-off" size={14} color="muted-foreground" /> : null}
                <Text variant="subheadline" weight="medium" tone={on ? 'default' : 'muted'}>
                    {column.label}
                </Text>
                <Text variant="meta">{column.count}</Text>
            </Pressable>
        );
    };
    return (
        <ScrollView
            ref={scroller}
            onLayout={(event) => setViewport(event.nativeEvent.layout.width)}
            horizontal
            showsHorizontalScrollIndicator={false}
            className="-mx-4 grow-0"
            contentContainerClassName="items-center gap-2 px-4"
            accessibilityRole="tablist"
            accessibilityLabel={say(datasets('board.columns'))}
            testID="dataset-board-columns"
        >
            {shown.map(chip)}
            {hidden.length === 0 ? null : (
                <Text variant="footnote" tone="muted" className="px-1" testID="dataset-board-hidden">
                    {say(datasets('board.hidden-columns'))}
                </Text>
            )}
            {hidden.map(chip)}
        </ScrollView>
    );
}

/** The cards of the column in focus, moved sideways with the swipe (CB-468's pan). */
function SwipeCards({ swipe, index, children }: { swipe: BoardSwipe; index: number; children: ReactNode }) {
    const style = useAnimatedStyle(() => ({
        transform: [
            { translateX: swipe.moving.get() === 0 ? 0 : pageShift(index, swipe.position.get(), swipe.width.get()) },
        ],
    }));
    return <Animated.View style={style}>{children}</Animated.View>;
}

/** The focused column's later cards: none to read, being read, or refused (try again). */
export type ColumnMore = 'idle' | 'loading' | 'failed';

export function BoardLayout(props: {
    board: BoardView;
    expanded: ReadonlySet<string>;
    onToggle: (key: string) => void;
    onOpen: (key: string) => void;
    onFocus: (key: string | null) => void;
    /** A card's Move to…, from its long-press menu: none when cards can't move here. */
    onMove?: (key: string) => void;
    /** The focused column's next cards: their state, and the read (`board.more`'s cursor). */
    more: ColumnMore;
    onMore: () => void;
}) {
    const { board, onMove } = props;
    const say = useSay();
    // A card's long-press: Move to…, which opens the sheet of the other columns (no dragging).
    const wrap =
        onMove === undefined
            ? undefined
            : (key: string, card: ReactElement) => (
                  <ActionMenu
                      key={key}
                      trigger="longPress"
                      request={{
                          actions: [{ name: 'move', label: say(datasets('board.move')), icon: 'arrow.right.square' }],
                          onAction: () => onMove(key),
                      }}
                  >
                      {card}
                  </ActionMenu>
              );
    const width = useWindowDimensions().width;
    const reduceMotion = useReducedMotion();
    const swipe: BoardSwipe = {
        position: useSharedValue(0),
        moving: useSharedValue(0),
        start: useSharedValue(0),
        current: useSharedValue(board.focus),
        count: useSharedValue(board.swipeable.length),
        width: useSharedValue(width),
        offsetY: useSharedValue(0),
        // The pan sits on the cards alone, so it may start anywhere in them.
        rowsStart: useSharedValue(0),
    };
    useEffect(() => {
        swipe.count.set(board.swipeable.length);
        swipe.width.set(width);
    }, [board.swipeable.length, width, swipe.count, swipe.width]);
    // Named apart: the hooks lint reads `swipe.current` as a ref's mutable value.
    const { current: swipeColumn, moving: swipeMoving } = swipe;
    useEffect(() => {
        swipeColumn.set(board.focus);
        swipeMoving.set(0);
    }, [board.focus, swipeColumn, swipeMoving]);
    const land = (index: number) => {
        const column = board.swipeable[index];
        if (column === undefined || index === board.focus) {
            swipe.moving.set(0);
            return;
        }
        props.onFocus(column.key);
    };
    const callbacks = boardSwipeCallbacks({ swipe, os: Platform.OS, reduceMotion, onLand: land });
    const pan = usePanGesture({
        enabled: board.swipeable.length > 1,
        activeOffsetX: [-ACTIVE_OFFSET, ACTIVE_OFFSET],
        failOffsetY: [-FAIL_OFFSET, FAIL_OFFSET],
        onBegin: callbacks.onBegin,
        onActivate: callbacks.onActivate,
        onUpdate: callbacks.onUpdate,
        onDeactivate: callbacks.onDeactivate,
    });
    const column = board.swipeable[board.focus];
    return (
        <View className="gap-3">
            <ColumnChips board={board} onFocus={props.onFocus} />
            {column?.total === null || column === undefined ? null : (
                <Text variant="footnote" tone="muted" testID="dataset-board-total">
                    {column.total}
                </Text>
            )}
            <GestureDetector gesture={pan}>
                <View collapsable={false} testID="dataset-board">
                    <SwipeCards swipe={swipe} index={board.focus}>
                        <CardList
                            cards={board.cards}
                            expanded={props.expanded}
                            onToggle={props.onToggle}
                            onOpen={props.onOpen}
                            empty={say(datasets(props.more === 'loading' ? 'board.loading' : 'board.empty'))}
                            {...(wrap === undefined || onMove === undefined ? {} : { wrap, onMove })}
                            testID="dataset-board-cards"
                        />
                    </SwipeCards>
                </View>
            </GestureDetector>
            {column === undefined ||
            (board.cards.length === 0 && props.more !== 'failed' && !board.incomplete) ? null : (
                <ColumnFooter
                    shown={board.cards.length}
                    count={column.count}
                    more={props.more}
                    next={board.more !== null}
                    incomplete={board.incomplete}
                    onMore={props.onMore}
                />
            )}
        </View>
    );
}

/** Under a column's cards: how many show of how many it holds, and its next cards' button. */
function ColumnFooter(props: {
    shown: number;
    count: number;
    more: ColumnMore;
    next: boolean;
    incomplete: boolean;
    onMore: () => void;
}) {
    const say = useSay();
    if (!props.next && props.more === 'idle') {
        return props.incomplete ? (
            <View className="items-center gap-2" testID="dataset-board-footer">
                <Text variant="footnote" tone="muted" className="text-center" testID="dataset-board-truncated">
                    {say(datasets('board.truncated'))}
                </Text>
            </View>
        ) : null;
    }
    return (
        <View className="items-center gap-2" testID="dataset-board-footer">
            <Text variant="footnote" tone="muted" className="text-center" testID="dataset-board-count">
                {props.more === 'failed'
                    ? say(datasets('board.failed'))
                    : say(datasets('board.shown', { shown: props.shown, count: Math.max(props.count, props.shown) }))}
            </Text>
            {props.more === 'loading' ? (
                <Text variant="footnote" tone="muted">
                    {say(datasets('board.loading'))}
                </Text>
            ) : (
                <Button
                    label={say(datasets(props.more === 'failed' ? 'board.try-again' : 'board.load-more'))}
                    variant="ghost"
                    onPress={props.onMore}
                    testID="dataset-board-more"
                />
            )}
        </View>
    );
}

// ----- Calendar -----

const HOUR = 48;
/** The least height a timed entry is drawn at. */
const MIN_ENTRY = 22;
const dateNumber = (day: string) => String(Number(day.slice(8, 10)));

/** Each range's words: its switch's label, and its arrows' (`app.datasets`). */
const RANGE_WORDS: Readonly<Record<CalendarMode, { name: string; previous: string; next: string }>> = {
    day: { name: 'calendar.day', previous: 'calendar.previous-day', next: 'calendar.next-day' },
    week: { name: 'calendar.week', previous: 'calendar.previous-week', next: 'calendar.next-week' },
    month: { name: 'calendar.month', previous: 'calendar.previous-month', next: 'calendar.next-month' },
    agenda: { name: 'calendar.agenda', previous: 'calendar.previous-agenda', next: 'calendar.next-agenda' },
};

export function CalendarHead(props: {
    mode: CalendarMode;
    day: string;
    today: string;
    onMode: (mode: CalendarMode) => void;
    onStep: (by: 1 | -1) => void;
    onToday: () => void;
    onDay: (day: string) => void;
}) {
    const { mode, day } = props;
    const say = useSay();
    return (
        <View className="gap-3">
            <SegmentedControl
                options={PHONE_CALENDAR_MODES.map((m) => ({
                    value: m,
                    label: say(datasets(RANGE_WORDS[m].name)),
                    testID: `dataset-calendar-${m}`,
                }))}
                selected={mode}
                onSelect={props.onMode}
                accessibilityLabel={say(datasets('calendar.range'))}
                testID="dataset-calendar-mode"
            />
            <View className="flex-row items-center gap-2">
                <Button
                    label={say(datasets(RANGE_WORDS[mode].previous))}
                    icon="chevron-left"
                    iconOnly
                    variant="ghost"
                    onPress={() => props.onStep(-1)}
                    testID="dataset-calendar-prev"
                />
                <Text
                    variant="headline"
                    className="min-w-0 flex-1 text-center"
                    numberOfLines={1}
                    testID="dataset-calendar-title"
                >
                    {calendarTitle(mode, day)}
                </Text>
                <Button
                    label={say(datasets(RANGE_WORDS[mode].next))}
                    icon="chevron-right"
                    iconOnly
                    variant="ghost"
                    onPress={() => props.onStep(1)}
                    testID="dataset-calendar-next"
                />
                <Button
                    label={say(datasets('calendar.today'))}
                    variant="tinted"
                    onPress={props.onToday}
                    disabled={day === props.today}
                    testID="dataset-calendar-today"
                />
            </View>
            {mode === 'day' ? (
                // The week strip: a tap changes the day.
                <View className="flex-row justify-between" accessibilityRole="tablist" testID="dataset-calendar-strip">
                    {daysOf({ from: weekStart(day), to: addDays(weekStart(day), 6) }).map((d) => {
                        const on = d === day;
                        return (
                            <Pressable
                                key={d}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: on }}
                                accessibilityLabel={calendarTitle('day', d)}
                                onPress={() => props.onDay(d)}
                                className="min-h-11 w-11 items-center justify-center gap-0.5 rounded-xl"
                                testID={`dataset-calendar-strip-${d}`}
                            >
                                <Text variant="footnote" tone="muted">
                                    {weekdayName(d, 'narrow')}
                                </Text>
                                <View
                                    className={cx(
                                        'size-8 items-center justify-center rounded-full',
                                        on && 'bg-primary',
                                    )}
                                >
                                    <Text
                                        variant="subheadline"
                                        weight="medium"
                                        tone={on ? 'on-primary' : d === props.today ? 'primary' : 'default'}
                                    >
                                        {dateNumber(d)}
                                    </Text>
                                </View>
                            </Pressable>
                        );
                    })}
                </View>
            ) : null}
        </View>
    );
}

function EntryBlock({ entry, onOpen, compact }: { entry: CalendarEntry; onOpen: () => void; compact: boolean }) {
    const tone = theme[useScheme()].tones.emerald;
    const say = useSay();
    return (
        <Pressable
            onPress={onOpen}
            accessibilityRole="button"
            accessibilityLabel={[entry.card.title, entry.time].filter(Boolean).join(', ')}
            accessibilityHint={say(datasets('rows.opens'))}
            className="flex-1 overflow-hidden rounded-md px-1.5 py-1"
            style={{ backgroundColor: tone.tint, borderLeftWidth: 3, borderLeftColor: tone.foreground }}
            testID={`dataset-calendar-entry-${entry.card.key}`}
        >
            <Text variant="footnote" weight="medium" numberOfLines={compact ? 1 : 2} style={{ color: tone.foreground }}>
                {entry.card.title}
            </Text>
            {compact || entry.time === null ? null : (
                <Text variant="footnote" tone="muted" numberOfLines={1}>
                    {entry.time}
                </Text>
            )}
        </Pressable>
    );
}

/** Day and Week: all-day and multi-day entries across the top, timed ones on the hours. */
export function TimeGrid(props: {
    days: readonly string[];
    entries: readonly CalendarEntry[];
    today: string;
    onOpen: (key: string) => void;
}) {
    const { days } = props;
    const shown = props.entries.filter((e) => e.startDay <= days[days.length - 1]! && e.endDay >= days[0]!);
    const timed = shown.filter((e) => e.startMinute !== null && !e.multiDay);
    const across = shown.filter((e) => e.startMinute === null || e.multiDay);
    const minutes = timed.flatMap((e) => [e.startMinute ?? 0, e.endMinute ?? 0]);
    const first = minutes.length === 0 ? 8 : Math.max(0, Math.floor(Math.min(...minutes) / 60) - 1);
    const last = minutes.length === 0 ? 18 : Math.min(24, Math.ceil(Math.max(...minutes) / 60) + 1);
    const hours = Array.from({ length: Math.max(1, last - first) }, (_, i) => first + i);
    // Entries at the same time sit side by side, never one over another (MIN_ENTRY: the least drawn).
    const grid = { firstHour: first, hours: hours.length, hourHeight: HOUR, minHeight: MIN_ENTRY };
    const timedOn = (d: string) => {
        const on = timed.filter((entry) => entry.startDay === d);
        const lanes = timedLanes(on, (MIN_ENTRY / HOUR) * 60, last * 60);
        return on.map((entry) => ({
            entry,
            lane: lanes.get(entry.card.key) ?? { lane: 0, lanes: 1 },
            box: timedBox(entry, grid),
        }));
    };
    const compact = days.length > 1;
    return (
        <View
            className="overflow-hidden rounded-xl border border-border bg-card"
            testID={days.length === 1 ? 'dataset-calendar-day' : 'dataset-calendar-week'}
        >
            {compact ? (
                <View className="flex-row border-b border-border" style={{ paddingLeft: 44 }}>
                    {days.map((d) => (
                        <View key={d} className="flex-1 items-center py-1">
                            <Text variant="footnote" tone="muted">
                                {weekdayName(d, 'narrow')}
                            </Text>
                            <Text
                                variant="subheadline"
                                weight="medium"
                                tone={d === props.today ? 'primary' : 'default'}
                            >
                                {dateNumber(d)}
                            </Text>
                        </View>
                    ))}
                </View>
            ) : null}
            {across.length === 0 ? null : (
                <View
                    className="gap-1 border-b border-border p-1"
                    style={{ paddingLeft: 44 }}
                    testID="dataset-calendar-allday"
                >
                    {across.map((entry) => {
                        const start = Math.max(0, days.indexOf(entry.startDay < days[0]! ? days[0]! : entry.startDay));
                        const endDay = entry.endDay > days[days.length - 1]! ? days[days.length - 1]! : entry.endDay;
                        const end = Math.max(start, days.indexOf(endDay));
                        const span = ((end - start + 1) / days.length) * 100;
                        return (
                            <View
                                key={entry.card.key}
                                className="flex-row"
                                style={{ marginLeft: `${(start / days.length) * 100}%`, width: `${span}%` }}
                            >
                                <EntryBlock entry={entry} compact onOpen={() => props.onOpen(entry.card.key)} />
                            </View>
                        );
                    })}
                </View>
            )}
            <View className="flex-row">
                <View style={{ width: 44 }}>
                    {hours.map((h) => (
                        <View key={h} style={{ height: HOUR }} className="items-end pr-1">
                            <Text variant="footnote" tone="muted">
                                {hourName(h)}
                            </Text>
                        </View>
                    ))}
                </View>
                {days.map((d) => (
                    <View key={d} className="flex-1 border-l border-border" style={{ height: hours.length * HOUR }}>
                        {hours.map((h) => (
                            <View key={h} style={{ height: HOUR }} className="border-t border-border" />
                        ))}
                        {timedOn(d).map(({ entry, lane, box }) => (
                            <View
                                key={entry.card.key}
                                className="absolute flex-row px-0.5"
                                style={{
                                    left: `${(lane.lane / lane.lanes) * 100}%`,
                                    width: `${100 / lane.lanes}%`,
                                    top: box.top,
                                    height: box.height,
                                }}
                            >
                                <EntryBlock
                                    entry={entry}
                                    compact={compact}
                                    onOpen={() => props.onOpen(entry.card.key)}
                                />
                            </View>
                        ))}
                    </View>
                ))}
            </View>
        </View>
    );
}

/** Month: the six-week grid, each day's entries as short lines; a day opens its Day. */
export function MonthGrid(props: {
    day: string;
    entries: readonly CalendarEntry[];
    today: string;
    onDay: (day: string) => void;
}) {
    const say = useSay();
    const days = daysOf(calendarRange('month', props.day));
    const month = props.day.slice(0, 7);
    const weeks = Array.from({ length: 6 }, (_, w) => days.slice(w * 7, w * 7 + 7));
    const tone = theme[useScheme()].tones.emerald;
    return (
        <View className="overflow-hidden rounded-xl border border-border bg-card" testID="dataset-calendar-month">
            <View className="flex-row border-b border-border">
                {weeks[0]!.map((d) => (
                    <Text key={d} variant="footnote" tone="muted" className="flex-1 py-1 text-center">
                        {weekdayName(d, 'narrow')}
                    </Text>
                ))}
            </View>
            {weeks.map((week) => (
                <View key={week[0]} className="flex-row">
                    {week.map((d) => {
                        const on = entriesOn(props.entries, d);
                        return (
                            <Pressable
                                key={d}
                                onPress={() => props.onDay(d)}
                                accessibilityRole="button"
                                accessibilityLabel={say(
                                    datasets('calendar.day-entries', {
                                        day: calendarTitle('day', d),
                                        count: on.length,
                                    }),
                                )}
                                className="min-h-16 flex-1 gap-0.5 border-t border-l border-border p-0.5 active:bg-accent"
                                testID={`dataset-calendar-month-${d}`}
                            >
                                <Text
                                    variant="footnote"
                                    weight={d === props.today ? 'medium' : undefined}
                                    tone={d.slice(0, 7) !== month ? 'muted' : d === props.today ? 'primary' : 'default'}
                                    className="text-center"
                                >
                                    {dateNumber(d)}
                                </Text>
                                {on.slice(0, 2).map((entry) => (
                                    <View
                                        key={entry.card.key}
                                        className="rounded-sm px-0.5"
                                        style={{ backgroundColor: tone.tint }}
                                    >
                                        <Text
                                            variant="footnote"
                                            numberOfLines={1}
                                            style={{ color: tone.foreground, fontSize: 10, lineHeight: 13 }}
                                        >
                                            {entry.card.title}
                                        </Text>
                                    </View>
                                ))}
                                {on.length > 2 ? (
                                    <Text variant="footnote" tone="muted" style={{ fontSize: 10, lineHeight: 13 }}>
                                        {say(datasets('calendar.more', { count: on.length - 2 }))}
                                    </Text>
                                ) : null}
                            </Pressable>
                        );
                    })}
                </View>
            ))}
        </View>
    );
}

/** Agenda: the range's days with entries, in order, each entry a card. */
export function AgendaList(props: {
    day: string;
    entries: readonly CalendarEntry[];
    expanded: ReadonlySet<string>;
    onToggle: (key: string) => void;
    onOpen: (key: string) => void;
}) {
    const say = useSay();
    const days = daysOf(calendarRange('agenda', props.day)).filter((d) => entriesOn(props.entries, d).length > 0);
    if (days.length === 0) {
        return (
            <Text
                variant="subheadline"
                tone="muted"
                className="py-8 text-center"
                testID="dataset-calendar-agenda-empty"
            >
                {say(datasets('calendar.agenda-empty'))}
            </Text>
        );
    }
    return (
        <View className="gap-4" testID="dataset-calendar-agenda">
            {days.map((d) => (
                <View key={d} className="gap-2">
                    <Text variant="section">{calendarTitle('day', d)}</Text>
                    <CardList
                        cards={entriesOn(props.entries, d).map((entry) => entry.card)}
                        expanded={props.expanded}
                        onToggle={props.onToggle}
                        onOpen={props.onOpen}
                        empty=""
                        testID={`dataset-calendar-agenda-${d}`}
                    />
                </View>
            ))}
        </View>
    );
}

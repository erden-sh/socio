import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
    useAnimatedReaction,
    useAnimatedStyle,
    useReducedMotion,
    useSharedValue,
} from 'react-native-reanimated';

import { accessibilityActionsOf } from '../chat/long-press';
import type { WorkspaceRow } from '../data/registry';
import { useSay } from '../i18n/use-t';
import { useHasWorkspaceScope, useWorkspaceScope } from '../live';
import type { MoreItem } from '../navigation/tabs';
import { listWorkspaces, reorderWorkspaces, startAdding, storeRoot, switchTo } from '../platform/active-scope';
import { useHaptics } from '../platform/device-settings';
import { moduleEntry, moduleTitleLine } from '../shell/modules';
import { LONG_PRESS_TO_MENU } from '../shell/native-menu';
import {
    CLOSE_DRAWER,
    type DrawerAction,
    DRAWER_FOOTER,
    DRAWER_SETTINGS,
    DRAWER_TITLE,
    type DrawerFooterRow,
    type DrawerWorkspace,
    drawerWorkspaces,
    MOVE_DOWN,
    MOVE_UP,
    moveWorkspace,
    OPENS_ON_THE_WEB,
    REMOVE_WORKSPACE,
    REORDER_DONE,
    REORDER_WORKSPACES,
    reorderActions,
    reorderHandleLabel,
    reorderRowLabel,
    WORKSPACE_SETTINGS,
    workspaceMenu,
} from '../shell/workspaces';
import { useScheme } from '../theme/scheme';
import { colorsOf } from '../theme/theme';
import { Button, AppSymbol, rowMinHeight, Text } from '../ui';
import { cx } from '../ui/cx';
import type { SymbolName } from '../ui/symbols';

import { ActionMenu } from './action-menu';
import { useOpenLink } from './open-link';
import { askThenRemoveWorkspace } from './remove-workspace';
import { CountBadge } from './shell-parts';
import { WorkspaceLogo } from './workspace-logo';
import { type ReorderList, reorderPanCallbacks, reorderRowReaction } from './workspace-reorder-gesture';

// What the workspace drawer shows (Slack's; src/shell/workspaces.ts):
// "Workspaces", then every workspace on the phone with its logo, name, host and
// unread, the open one highlighted; then Add a workspace, Settings and Help,
// the web's help center in the in-app browser, only while a workspace is
// open (the browser opens that workspace's).
// The header's Close is the way out VoiceOver can reach: the scrim is outside
// the panel's modal view.
// Tapping another workspace switches to it through the active scope:
// the app mounts again on that workspace's last screen. The list is read from
// the registry each time the drawer opens.
// A long-press on a row opens the system's menu (CB-573; src/shell/workspaces.ts
// `workspaceMenu`): the open workspace's Settings, and Remove from this device,
// which closes the drawer, asks first (Cancel the default), then signs out of
// that workspace on the phone (platform/sign-out.ts): the signing-out screen,
// then the open workspace again, or the most recently used one left when it
// was the open one, or Add workspace.
// Its Reorder workspaces (CB-590, two or more workspaces) turns the list into
// its edit mode: Done where Close was, no footer, each row with a handle on its
// trailing side that drags it (workspace-reorder-gesture.ts), and Move up and
// Move down as its accessibility actions. Each landing keeps the order in the
// registry (`reorderWorkspaces`); closing the drawer ends the edit mode.

const FOOTER_ICONS: Readonly<Record<DrawerFooterRow['key'], SymbolName>> = {
    'add-workspace': 'plus',
    settings: 'settings',
    help: 'circle-help',
};

export interface DrawerPanelProps {
    readonly open: boolean;
    readonly onSettings: (id: MoreItem, label: string) => void;
    readonly onClose: () => void;
}

export function DrawerPanel(props: DrawerPanelProps) {
    return useHasWorkspaceScope() ? <ScopedPanel {...props} /> : <PanelBody {...props} openId={null} onWeb={null} />;
}

function ScopedPanel(props: DrawerPanelProps) {
    const openLink = useOpenLink();
    return (
        <PanelBody
            {...props}
            openId={useWorkspaceScope().workspace.id}
            onWeb={(href) => openLink(href, { web: true })}
        />
    );
}

function PanelBody(props: DrawerPanelProps & { openId: string | null; onWeb: ((href: string) => void) | null }) {
    const { onWeb } = props;
    const say = useSay();
    const [rows, setRows] = useWorkspaces(props.open);
    const workspaces = rows === null ? [] : drawerWorkspaces(rows.list, props.openId, rows.root);
    const [reordering, setReordering] = useState(false);
    // The scroll holds still while a row is lifted, so the drag moves the row, not the list.
    const [lifted, setLifted] = useState(false);
    const editing = reordering && props.open && workspaces.length > 1;
    // Closing the drawer ends the edit mode.
    useEffect(() => {
        if (!props.open) {
            setReordering(false);
            setLifted(false);
        }
    }, [props.open]);
    // The order shown at once, then kept in the registry; one that doesn't take reads the registry again.
    const reorder = (ids: readonly string[]) => {
        if (rows === null || ids.join() === workspaces.map((row) => row.id).join()) {
            return;
        }
        setRows({
            ...rows,
            list: rows.list.map((row) => (ids.includes(row.id) ? { ...row, position: ids.indexOf(row.id) } : row)),
        });
        reorderWorkspaces(ids).catch((error: unknown) => {
            console.warn('[drawer] could not keep the order', error);
            listWorkspaces().then(
                (list) => setRows({ list, root: storeRoot() }),
                () => {},
            );
        });
    };
    const choose = (row: DrawerWorkspace) => {
        props.onClose();
        if (!row.active) {
            switchTo(row.id).catch((error: unknown) => console.warn('[drawer] could not switch', error));
        }
    };
    const footer = (row: DrawerFooterRow) => {
        switch (row.action.kind) {
            case 'add-workspace':
                props.onClose();
                startAdding();
                return;
            case 'settings':
                props.onSettings(row.action.id, say(moduleTitleLine(moduleEntry(row.action.id))));
                return;
            case 'web':
                props.onClose();
                onWeb?.(row.action.href);
                return;
        }
    };
    const act = (row: DrawerWorkspace, name: string) => {
        if (name === WORKSPACE_SETTINGS.name) {
            footer(DRAWER_SETTINGS);
        } else if (name === REORDER_WORKSPACES.name) {
            setReordering(true);
        } else if (name === REMOVE_WORKSPACE.name) {
            props.onClose();
            void askThenRemoveWorkspace(row.id, row.name, say);
        }
    };
    // A web row needs an open workspace: with none, it isn't shown.
    const footerRows = DRAWER_FOOTER.filter((row) => row.action.kind !== 'web' || onWeb !== null);
    return (
        <View className="flex-1" testID="drawer-panel">
            <ScrollView className="flex-1" contentContainerClassName="gap-1 px-2 pt-4 pb-3" scrollEnabled={!lifted}>
                <View className="flex-row items-center gap-1 pb-3 pl-2">
                    <Text
                        accessibilityRole="header"
                        variant="title1"
                        weight="semibold"

                        numberOfLines={1}
                        className="flex-1"
                    >
                        {say(DRAWER_TITLE)}
                    </Text>
                    {editing ? (
                        <Button
                            variant="ghost"
                            label={say(REORDER_DONE)}
                            onPress={() => setReordering(false)}
                            testID="reorder-done"
                        />
                    ) : (
                        <Button
                            variant="ghost"
                            iconOnly
                            icon="x"
                            label={say(CLOSE_DRAWER)}
                            onPress={props.onClose}
                            testID="close-drawer"
                        />
                    )}
                </View>
                {editing ? (
                    <ReorderListView workspaces={workspaces} onOrder={reorder} onLifted={setLifted} />
                ) : (
                    workspaces.map((row) => (
                        <WorkspaceRowView
                            key={row.id}
                            row={row}
                            count={workspaces.length}
                            onPress={() => choose(row)}
                            onAction={(name) => act(row, name)}
                        />
                    ))
                )}
            </ScrollView>
            {editing ? null : (
                <View className="border-t border-tab-bar-border px-2 py-2" testID="drawer-footer">
                    {footerRows.map((row) => (
                        <Pressable
                            key={row.key}
                            testID={row.testID}
                            accessibilityRole={row.action.kind === 'web' ? 'link' : 'button'}
                            accessibilityLabel={say(row.label)}
                            accessibilityHint={row.action.kind === 'web' ? say(OPENS_ON_THE_WEB) : undefined}
                            onPress={() => footer(row)}
                            className="min-h-11 flex-row items-center gap-3 rounded-md px-3 py-2 active:bg-tab-bar-active"
                        >
                            <AppSymbol name={FOOTER_ICONS[row.key]} size={20} color="tab-bar-muted-foreground" />
                            <Text className="min-w-0 flex-1">{say(row.label)}</Text>
                            {row.action.kind === 'web' ? (
                                <AppSymbol name="external-link" size={16} color="tab-bar-muted-foreground" />
                            ) : null}
                        </Pressable>
                    ))}
                </View>
            )}
        </View>
    );
}

/**
 * One workspace: its logo with its unread on the corner, its name and host; the
 * open one highlighted. A long-press opens its menu, whose items are its
 * accessibility actions too.
 */
function WorkspaceRowView({
    row,
    count,
    onPress,
    onAction,
}: {
    row: DrawerWorkspace;
    count: number;
    onPress: () => void;
    onAction: (name: string) => void;
}) {
    const colors = colorsOf(useScheme());
    const say = useSay();
    const actions = saidActions(workspaceMenu(row, count), say);
    return (
        <ActionMenu request={{ title: row.name, actions, onAction }} trigger="longPress">
            <Pressable
                testID={row.testID}
                accessibilityRole="button"
                accessibilityLabel={row.label.map(say).join(', ')}
                accessibilityState={{ selected: row.active }}
                accessibilityActions={accessibilityActionsOf(actions)}
                onAccessibilityAction={(event) => onAction(event.nativeEvent.actionName)}
                onPress={onPress}
                onLongPress={LONG_PRESS_TO_MENU}
                className={cx(
                    'flex-row items-center gap-3 rounded-xl px-2 py-2',
                    row.active ? 'bg-tab-bar-active' : 'active:bg-tab-bar-active',
                )}
                style={rowMinHeight(68)}
            >
                <View>
                    {/* The 44 pt logo and its ring (52 pt), with 8 pt above and below, as at the sides. */}
                    <WorkspaceLogo
                        path={row.logoPath}
                        size={44}
                        ring={row.active ? colors.foreground : 'transparent'}
                    />
                    {row.unreadLabel === null ? null : (
                        <View className="absolute -top-1 -right-1">
                            <CountBadge label={row.unreadLabel} />
                        </View>
                    )}
                </View>
                <View className="min-w-0 flex-1 gap-0.5">
                    <Text weight="semibold" numberOfLines={1}>
                        {row.name}
                    </Text>
                    <Text variant="footnote" tone="muted" numberOfLines={1}>
                        {row.notice === null ? row.host : `${row.host} · ${say(row.notice)}`}
                    </Text>
                </View>
            </Pressable>
        </ActionMenu>
    );
}

/** A drawer menu's actions with their labels said, as the system's menu and screen readers take them. */
const saidActions = (actions: readonly DrawerAction[], say: (line: DrawerAction['label']) => string) =>
    actions.map((action) => ({ ...action, label: say(action.label) }));

/** The registry's workspaces and the store's root, read again each time the drawer opens. */
type Rows = { list: readonly WorkspaceRow[]; root: string };

function useWorkspaces(open: boolean): [Rows | null, (rows: Rows) => void] {
    const [rows, setRows] = useState<Rows | null>(null);
    useEffect(() => {
        if (!open) {
            return;
        }
        let current = true;
        listWorkspaces().then(
            (list) => {
                if (current) {
                    setRows({ list, root: storeRoot() });
                }
            },
            (error: unknown) => console.warn('[drawer] could not list the workspaces', error),
        );
        return () => {
            current = false;
        };
    }, [open]);
    return [rows, setRows];
}

/** The gap between two rows (the list's `gap-1`), in points. */
const ROW_GAP = 4;
/** A slot before the rows are measured: a row's 68 pt and the gap. */
const FIRST_SLOT = 68 + ROW_GAP;

/**
 * The edit mode's list (CB-590): the rows laid out by their place in the
 * order, a shared value the drag changes on the UI thread, so React draws
 * them once and only the order a release lands on comes back (`onOrder`).
 */
function ReorderListView({
    workspaces,
    onOrder,
    onLifted,
}: {
    workspaces: readonly DrawerWorkspace[];
    onOrder: (ids: readonly string[]) => void;
    onLifted: (lifted: boolean) => void;
}) {
    const haptics = useHaptics();
    const ids = workspaces.map((row) => row.id);
    const order = useSharedValue<string[]>(ids);
    const dragging = useSharedValue<string | null>(null);
    const slot = useSharedValue(FIRST_SLOT);
    const list: ReorderList = { order, dragging, slot };
    // The order React holds, once no drag is moving the rows: a landing, a move by a screen reader.
    useEffect(() => {
        if (dragging.get() === null) {
            order.set(ids);
        }
    }, [ids, order, dragging]);
    const lift = () => {
        onLifted(true);
        if (haptics) {
            Haptics.selectionAsync().catch(() => {});
        }
    };
    const drop = (next: string[]) => {
        onLifted(false);
        onOrder(next);
    };
    const height = useAnimatedStyle(() => ({
        height: Math.max(0, order.get().length * slot.get() - ROW_GAP),
    }));
    return (
        <Animated.View style={height} testID="reorder-list">
            {workspaces.map((row, index) => (
                <ReorderRowView
                    key={row.id}
                    row={row}
                    index={index}
                    count={workspaces.length}
                    list={list}
                    onLift={lift}
                    onDrop={drop}
                    onMove={(to) => onOrder(moveWorkspace(ids, index, to))}
                />
            ))}
        </Animated.View>
    );
}

/** One row of the edit mode: its logo, name and host, and the handle that drags it. */
function ReorderRowView({
    row,
    index,
    count,
    list,
    onLift,
    onDrop,
    onMove,
}: {
    row: DrawerWorkspace;
    index: number;
    count: number;
    list: ReorderList;
    onLift: () => void;
    onDrop: (ids: string[]) => void;
    onMove: (to: number) => void;
}) {
    const reduceMotion = useReducedMotion();
    const top = useSharedValue(index * FIRST_SLOT);
    const startTop = useSharedValue(0);
    const place = { id: row.id, top, startTop };
    // Worklets from workspace-reorder-gesture.ts, named one by one: the worklets plugin reads this object.
    const reaction = reorderRowReaction({ list, row: place, os: Platform.OS, reduceMotion });
    useAnimatedReaction(reaction.prepare, reaction.react);
    const callbacks = reorderPanCallbacks({
        list,
        row: place,
        os: Platform.OS,
        reduceMotion,
        onLift,
        onDrop,
    });
    const pan = usePanGesture({
        minDistance: 0,
        onActivate: callbacks.onActivate,
        onUpdate: callbacks.onUpdate,
        onDeactivate: callbacks.onDeactivate,
    });
    const style = useAnimatedStyle(() => {
        const lifted = list.dragging.get() === row.id;
        return {
            top: top.get(),
            zIndex: lifted ? 1 : 0,
            transform: [{ scale: lifted ? 1.03 : 1 }],
        };
    });
    const say = useSay();
    const actions = saidActions(reorderActions(index, count), say);
    const move = (event: { nativeEvent: { actionName: string } }) => {
        const name = event.nativeEvent.actionName;
        if (name === MOVE_UP.name) {
            onMove(index - 1);
        } else if (name === MOVE_DOWN.name) {
            onMove(index + 1);
        }
    };
    const measure = (height: number) => {
        const next = Math.round(height) + ROW_GAP;
        if (next > 0 && next !== list.slot.get()) {
            list.slot.set(next);
        }
    };
    return (
        <Animated.View style={[{ position: 'absolute', left: 0, right: 0 }, style]}>
            <View
                testID={`reorder-workspace-${row.host}`}
                onLayout={(event) => measure(event.nativeEvent.layout.height)}
                className="flex-row items-center gap-3 rounded-xl bg-tab-bar px-2 py-2"
                style={rowMinHeight(68)}
            >
                {/* The row's words and its handle are two elements, as in iOS's own edit mode, each with Move up and Move down. */}
                <View
                    accessible
                    accessibilityLabel={say(reorderRowLabel(row, index, count))}
                    accessibilityActions={accessibilityActionsOf(actions)}
                    onAccessibilityAction={move}
                    className="min-w-0 flex-1 flex-row items-center gap-3"
                >
                    <WorkspaceLogo path={row.logoPath} size={44} ring="transparent" />
                    <View className="min-w-0 flex-1 gap-0.5">
                        <Text weight="semibold" numberOfLines={1}>
                            {row.name}
                        </Text>
                        <Text variant="footnote" tone="muted" numberOfLines={1}>
                            {row.host}
                        </Text>
                    </View>
                </View>
                <GestureDetector gesture={pan}>
                    <View
                        testID={`reorder-handle-${row.host}`}
                        accessible
                        accessibilityLabel={say(reorderHandleLabel(row))}
                        accessibilityActions={accessibilityActionsOf(actions)}
                        onAccessibilityAction={move}
                        className="min-h-11 w-11 items-center justify-center"
                    >
                        <AppSymbol name="grip-vertical" size={20} color="tab-bar-muted-foreground" />
                    </View>
                </GestureDetector>
            </View>
        </Animated.View>
    );
}

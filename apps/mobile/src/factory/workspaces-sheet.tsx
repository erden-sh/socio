import { useNavigation } from '@react-navigation/native';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { accessibilityActionsOf } from '../chat/long-press';
import type { WorkspaceRow } from '../data/registry';
import { useSay } from '../i18n/use-t';
import { useCollections, useHasWorkspaceScope, useLiveQuery, useWorkspaceScope } from '../live';
import { listWorkspaces, startAdding, storeRoot, switchTo } from '../platform/active-scope';
import { ActionMenu } from '../screens/action-menu';
import { askThenRemoveWorkspace } from '../screens/remove-workspace';
import { CountBadge } from '../screens/shell-parts';
import { askThenSignOut } from '../screens/sign-out-ask';
import { accountView } from '../shell/account';
import { LONG_PRESS_TO_MENU } from '../shell/native-menu';
import { shellQuery, shellRows } from '../shell/queries';
import { AppSymbol, RowSeparator, Text } from '../ui';

import { TOUCH_TARGET_PT } from './phone-rules';
import { FactoryGroup, TapAvatar, TapSurface } from './phone-ui';
import { SheetBody } from './sheet-parts';
import { WorkspacePicture } from './workspace-tile';
import {
    ADD_WORKSPACE,
    CLOSE,
    CLOSE_HINT,
    HOLD_TO_REMOVE,
    OTHERS_STAY,
    REMOVE_FROM_PHONE,
    signedInLine,
    signOutLabel,
    SWITCH_HINT,
    type WorkspaceSheetRow,
    type WorkspacesData,
    workspaceSheetRows,
    WORKSPACES_TITLE,
} from './workspaces-view';

// The Workspaces sheet (board U1; socio-226, socio-221), from the avatar on every tab: the workspaces on this phone,
// each with the account signed in there (one workspace is one factory), a tap to switch, a long-press to remove one;
// Add a workspace (U2: Socio's add-workspace screens, with Cancel); and Sign out of the open workspace only (Account's own ask, sign-out-ask.ts). The rows are Socio's switcher's.

/** The fixture build's workspaces (it opens none), loaded only behind __DEV__ and the fixture switch. */
const FIXTURE: WorkspacesData | null =
    __DEV__ && process.env.EXPO_PUBLIC_FACTORY_FIXTURE === '1'
        ? // oxlint-disable-next-line typescript/no-require-imports -- a static import would keep the fixtures in release bundles
          (require('./dev/fixture-workspaces') as typeof import('./dev/fixture-workspaces')).fixtureWorkspaces()
        : null;

const EMPTY: WorkspacesData = { rows: [], openName: null, signedIn: null };

export function WorkspacesSheet() {
    // The fixture build's Sign out signs nothing out: it has no workspace on the phone.
    return useHasWorkspaceScope() ? <ScopedWorkspaces /> : <Workspaces data={FIXTURE ?? EMPTY} signOut={() => {}} />;
}

function ScopedWorkspaces() {
    const scope = useWorkspaceScope();
    const collections = useCollections();
    const { data: shell } = useLiveQuery({ query: shellQuery(collections) });
    const { state, workspace } = shellRows(shell);
    const view = accountView(scope.workspace, workspace, state);
    const listed = useListedWorkspaces();
    const data: WorkspacesData = {
        rows: listed === null ? [] : workspaceSheetRows(listed.rows, scope.workspace.id, listed.root),
        openName: view.workspaceName,
        signedIn: signedInLine(view.personName ?? view.personEmail, view.role),
    };
    return <Workspaces data={data} signOut={() => void askThenSignOut(scope.workspace.id)} />;
}

/** The workspaces on the phone, read from the registry as the sheet opens. */
function useListedWorkspaces(): { readonly rows: readonly WorkspaceRow[]; readonly root: string } | null {
    const [listed, setListed] = useState<{ readonly rows: readonly WorkspaceRow[]; readonly root: string } | null>(
        null,
    );
    useEffect(() => {
        let current = true;
        listWorkspaces().then(
            (rows) => {
                if (current) {
                    setListed({ rows, root: storeRoot() });
                }
            },
            (error: unknown) => console.warn('[workspaces] could not list the workspaces', error),
        );
        return () => {
            current = false;
        };
    }, []);
    return listed;
}

/** The sheet itself, for what it is given: exported for the fixture build's test. */
export function Workspaces({ data, signOut }: { readonly data: WorkspacesData; readonly signOut: () => void }) {
    const navigation = useNavigation();
    const say = useSay();
    const close = () => navigation.goBack();
    const choose = (row: WorkspaceSheetRow) => {
        close();
        if (!row.open) {
            switchTo(row.id).catch((error: unknown) => console.warn('[workspaces] could not switch', error));
        }
    };
    const remove = (row: WorkspaceSheetRow) => {
        close();
        void askThenRemoveWorkspace(row.id, row.name, say);
    };
    const add = () => {
        close();
        startAdding();
    };
    return (
        <SheetBody testID="workspaces-sheet">
            <SheetTitle onClose={close} />
            <View className="gap-2">
                <FactoryGroup testID="workspaces-list">
                    {data.rows.map((row, index) => (
                        <WorkspaceChoice
                            key={row.id}
                            row={row}
                            separated={index > 0}
                            onPress={() => choose(row)}
                            onRemove={() => remove(row)}
                        />
                    ))}
                    <AddWorkspaceRow separated={data.rows.length > 0} onPress={add} />
                </FactoryGroup>
                {data.rows.length === 0 ? null : (
                    <Text variant="footnote" tone="muted" className="px-4">
                        {HOLD_TO_REMOVE}
                    </Text>
                )}
            </View>
            {data.openName === null ? null : (
                <SignOut workspace={data.openName} signedIn={data.signedIn} onPress={signOut} />
            )}
        </SheetBody>
    );
}

/** The sheet's head: the round close button at its start, the title centered (board U1). */
function SheetTitle({ onClose }: { readonly onClose: () => void }) {
    return (
        <View className="flex-row items-center justify-center" style={{ minHeight: TOUCH_TARGET_PT }}>
            <View className="absolute left-0">
                <TapAvatar testID="workspaces-close" label={CLOSE} hint={CLOSE_HINT} size={40} onPress={onClose}>
                    <View className="flex-1 items-center justify-center rounded-full bg-muted">
                        <AppSymbol name="x" size={17} weight="semibold" color="foreground" />
                    </View>
                </TapAvatar>
            </View>
            <Text variant="headline" accessibilityRole="header">
                {WORKSPACES_TITLE}
            </Text>
        </View>
    );
}

/** One workspace: its picture, name, host and the account signed in there; the open one checked, unread counted. */
function WorkspaceChoice({
    row,
    separated,
    onPress,
    onRemove,
}: {
    readonly row: WorkspaceSheetRow;
    readonly separated: boolean;
    readonly onPress: () => void;
    readonly onRemove: () => void;
}) {
    const actions = [REMOVE_FROM_PHONE];
    const onAction = (name: string) => {
        if (name === REMOVE_FROM_PHONE.name) {
            onRemove();
        }
    };
    return (
        <ActionMenu request={{ title: row.name, actions, onAction }} trigger="longPress">
            <TapSurface
                testID={row.testID}
                label={row.label}
                hint={row.open ? undefined : SWITCH_HINT}
                actions={accessibilityActionsOf(actions)}
                onAction={onAction}
                onPress={onPress}
                onLongPress={LONG_PRESS_TO_MENU}
            >
                {separated ? <RowSeparator inset={72} /> : null}
                <View className="flex-row items-center gap-3 px-4 py-3">
                    <WorkspacePicture name={row.name} logoPath={row.logoPath} size={44} />
                    <View className="min-w-0 flex-1 gap-0.5">
                        <Text weight={row.open ? 'semibold' : 'normal'} numberOfLines={1}>
                            {row.name}
                        </Text>
                        <Text variant="footnote" tone="muted" numberOfLines={1}>
                            {row.host}
                        </Text>
                        {row.account === null ? null : (
                            <Text variant="footnote" tone="muted" numberOfLines={1}>
                                {row.account}
                            </Text>
                        )}
                    </View>
                    {row.open ? <AppSymbol name="check" size={18} weight="semibold" color="primary" /> : null}
                    {row.unreadLabel === null ? null : <CountBadge label={row.unreadLabel} />}
                </View>
            </TapSurface>
        </ActionMenu>
    );
}

function AddWorkspaceRow({ separated, onPress }: { readonly separated: boolean; readonly onPress: () => void }) {
    return (
        <TapSurface testID="workspaces-add" label={ADD_WORKSPACE} onPress={onPress}>
            {separated ? <RowSeparator inset={72} /> : null}
            <View className="flex-row items-center gap-3 px-4 py-3">
                <View
                    className="items-center justify-center rounded-xl bg-primary/15"
                    style={{ width: 44, height: 44 }}
                >
                    <AppSymbol name="plus" size={20} weight="semibold" color="primary" />
                </View>
                <Text tone="primary" weight="medium">
                    {ADD_WORKSPACE}
                </Text>
            </View>
        </TapSurface>
    );
}

/** Who is signed in to the open workspace, and Sign out of it alone: the other workspaces stay. */
function SignOut({
    workspace,
    signedIn,
    onPress,
}: {
    readonly workspace: string;
    readonly signedIn: string | null;
    readonly onPress: () => void;
}) {
    const label = signOutLabel(workspace);
    return (
        <View className="gap-3 pt-2">
            {signedIn === null ? null : (
                <Text variant="footnote" tone="muted" className="text-center" testID="workspaces-signed-in">
                    {signedIn}
                </Text>
            )}
            <TapSurface testID="workspaces-sign-out" label={label} onPress={onPress}>
                <View
                    className="flex-row items-center justify-center gap-2 rounded-full bg-destructive/15 px-4"
                    style={{ minHeight: 52 }}
                >
                    <AppSymbol name="log-out" size={18} color="destructive" />
                    <Text tone="destructive" weight="semibold">
                        {label}
                    </Text>
                </View>
            </TapSurface>
            <Text variant="footnote" tone="muted" className="px-4 text-center">
                {OTHERS_STAY}
            </Text>
        </View>
    );
}

import type { StaticScreenProps } from '@react-navigation/native';
import type { ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { isAdmin } from '@socio/shared/roles';
import type { RoomView } from '@socio/shared/rooms/rooms';

import { saidMenu } from '../chat/long-press';
import {
    MEMBERS_OFFLINE,
    MEMBERS_TITLE,
    memberLabel,
    type MemberRow,
    membersView,
    PEOPLE_TITLE,
    SOCIOS_TITLE,
} from '../chat/room-people';
import { useSay } from '../i18n/use-t';
import type { Words } from '../i18n/words';
import { useBoundedState, useCollections, useHasWorkspaceScope, useLiveQuery, useWorkspaceScope } from '../live';
import { shellQuery, shellRows, sociosQuery } from '../shell/queries';
import {
    INVITE_SOMEONE,
    LEAVE_ROOM,
    LET_IN,
    letInLabel,
    memberActions,
    memberOptionsLabel,
    type RoomAbilities,
    roomAbilities,
    SOCIO_REMOVE,
    socioActions,
    socioRemoveLabel,
} from '../shell/room-admin';
import { AppSymbol, Button, Text } from '../ui';

import { ActionMenu } from './action-menu';
import { useOpenLink } from './open-link';
import { AdminLine, type RoomAdmin, useInviteSheet, useLeaveRoom, useRoomAdmin } from './room-admin-flow';
import { useCloseWhenLeft } from './room-left';
import { PersonAvatar, SocioMark } from './room-parts';

// A room's Members sheet, from the room header's socios: the people (the
// reader as "you", admins and invites said), then the socios (the lead said),
// then Leave room, the web's Members panel (MembersPanel.tsx) by its rules
// (src/shell/room-admin.ts). A room admin of a live room has Invite someone
// and, on each other person, an options button (Remove from room, or Take back
// invite; also the row's accessibility actions); on each socio that doesn't
// lead, Remove (one asked for too, which declines it). A workspace admin has
// Let in on a socio someone asked for. Each control is its own element for
// VoiceOver and TalkBack, beside the row's words. What the phone doesn't do
// yet (roles, the lead, asking for a socio, limits) stays behind "Manage on
// the web" through useOpenLink. Its root is the ScrollView (iOS takes the
// first one as the sheet's).

export function RoomMembersScreen({ route }: StaticScreenProps<{ id: string }>) {
    return useHasWorkspaceScope() ? <RoomMembers id={route.params.id} /> : null;
}

function RoomMembers({ id }: { id: string }) {
    const say = useSay();
    const scope = useWorkspaceScope();
    const insets = useSafeAreaInsets();
    const collections = useCollections();
    const { data: dots } = useLiveQuery({ query: sociosQuery(collections) });
    const { data: shell } = useLiveQuery({ query: shellQuery(collections) });
    const workspaceAdmin = isAdmin(shellRows(shell).workspace?.user);
    const openLink = useOpenLink();
    const { value } = useBoundedState(scope.roomViews.item(id));
    const me = scope.workspace.appUserId;
    const admin = useRoomAdmin(id);
    const abilities = roomAbilities(value, workspaceAdmin);
    const invite = useInviteSheet(id, admin, abilities.manage);
    const leave = useLeaveRoom(id, value, value?.title ?? '', admin);
    useCloseWhenLeft(id, leave.asking);
    const members = value === null ? null : membersView(id, value, dots, me);
    return (
        <ScrollView
            testID="room-members"
            className="bg-sheet"
            contentContainerStyle={{ padding: 20, paddingBottom: 20 + insets.bottom, gap: 16 }}
        >
            <Text accessibilityRole="header" variant="headline">
                {say(MEMBERS_TITLE)}
            </Text>
            {members === null || value === null ? (
                <Text variant="subheadline" tone="muted">
                    {say(MEMBERS_OFFLINE)}
                </Text>
            ) : (
                <>
                    <View className="gap-2">
                        <Section title={PEOPLE_TITLE}>
                            {members.people.map((row) => (
                                <PersonRow
                                    key={row.id}
                                    row={row}
                                    view={value}
                                    abilities={abilities}
                                    me={me}
                                    admin={admin}
                                />
                            ))}
                        </Section>
                        {abilities.manage ? (
                            <View className="items-start">
                                <Button
                                    variant="secondary"
                                    icon="plus"
                                    label={say(INVITE_SOMEONE)}
                                    disabled={admin.busy}
                                    onPress={invite.open}
                                    testID="room-members-invite"
                                />
                            </View>
                        ) : null}
                        <AdminLine admin={admin} place="people" />
                        {/* An invite refused as the picker closed (the role taken away) says so here. */}
                        {invite.showing ? null : <AdminLine admin={admin} place="invite" />}
                    </View>
                    <View className="gap-2">
                        <Section title={SOCIOS_TITLE}>
                            {members.socios.map((row) => (
                                <SocioRow key={row.id} row={row} view={value} abilities={abilities} admin={admin} />
                            ))}
                        </Section>
                        <AdminLine admin={admin} place="socios" />
                    </View>
                    <Button
                        variant="secondary"
                        label={say(members.manage.label)}
                        onPress={() => openLink(members.manage.href)}
                        testID="room-members-manage"
                    />
                    <Button
                        variant="destructive"
                        icon="log-out"
                        label={say(LEAVE_ROOM)}
                        disabled={admin.busy}
                        onPress={leave.open}
                        testID="room-members-leave"
                    />
                </>
            )}
        </ScrollView>
    );
}

function Section({ title, children }: { title: Words; children: ReactNode }) {
    const say = useSay();
    return (
        <View className="gap-1">
            <Text accessibilityRole="header" variant="footnote" weight="medium" tone="muted">
                {say(title)}
            </Text>
            {children}
        </View>
    );
}

/** A row's words (avatar, name, detail) as one element; its controls follow as their own. */
function RowWords({ row }: { row: MemberRow }) {
    const say = useSay();
    return (
        <View
            accessible
            accessibilityLabel={say(memberLabel(row))}
            className="min-w-0 flex-1 flex-row items-center gap-3"
        >
            {row.person !== null ? <PersonAvatar mark={row.person} size={32} /> : null}
            {row.socio !== null ? <SocioMark character={row.socio.character} size={32} /> : null}
            <Text className="min-w-0 flex-1" numberOfLines={1}>
                {say(row.name)}
            </Text>
            {row.detail === null ? null : (
                <Text variant="footnote" tone="muted">
                    {say(row.detail)}
                </Text>
            )}
        </View>
    );
}

function PersonRow(props: { row: MemberRow; view: RoomView; abilities: RoomAbilities; me: string; admin: RoomAdmin }) {
    const say = useSay();
    const scope = useWorkspaceScope();
    const { row, view, admin } = props;
    const member = view.members.find((item) => item.userId === row.id);
    const actions = member === undefined ? [] : saidMenu(memberActions(member, props.abilities, props.me), say);
    const name = say(row.name);
    const act = (action: string) => {
        if (member === undefined || admin.busy || (action !== 'remove' && action !== 'take-back')) {
            return;
        }
        void admin.run('people', { kind: 'remove', name, invited: member.status === 'invited' }, () =>
            scope.roomActions.removeMember(view.id, member.userId),
        );
    };
    return (
        <View testID={`room-member-${row.id}`} className="min-h-11 flex-row items-center gap-2 py-2">
            <RowWords row={row} />
            {actions.length === 0 ? null : (
                <ActionMenu
                    trigger="press"
                    label={say(memberOptionsLabel(name))}
                    disabled={admin.busy}
                    request={{ actions, onAction: act }}
                    testID={`room-member-menu-${row.id}`}
                >
                    <View className="min-h-11 min-w-11 items-center justify-center">
                        <AppSymbol name="ellipsis" size={20} color="muted-foreground" />
                    </View>
                </ActionMenu>
            )}
        </View>
    );
}

function SocioRow(props: { row: MemberRow; view: RoomView; abilities: RoomAbilities; admin: RoomAdmin }) {
    const say = useSay();
    const scope = useWorkspaceScope();
    const { row, view, admin } = props;
    const socio = view.socios.find((item) => item.dotId === row.id);
    const can = socio === undefined ? { letIn: false, remove: false } : socioActions(socio, props.abilities);
    const name = say(row.name);
    return (
        <View testID={`room-member-${row.id}`} className="min-h-11 flex-row flex-wrap items-center gap-2 py-2">
            <RowWords row={row} />
            {can.letIn ? (
                <Button
                    variant="tinted"
                    label={say(LET_IN)}
                    accessibilityHint={say(letInLabel(name))}
                    busy={admin.busy}
                    onPress={() =>
                        void admin.run('socios', { kind: 'let-in', name }, () =>
                            scope.roomActions.letInSocio(view.id, row.id),
                        )
                    }
                    testID={`room-socio-let-in-${row.id}`}
                />
            ) : null}
            {can.remove ? (
                <Button
                    variant="ghost"
                    label={say(SOCIO_REMOVE)}
                    accessibilityHint={say(socioRemoveLabel(name))}
                    disabled={admin.busy}
                    onPress={() =>
                        void admin.run('socios', { kind: 'remove-socio', name }, () =>
                            scope.roomActions.removeSocio(view.id, row.id),
                        )
                    }
                    testID={`room-socio-remove-${row.id}`}
                />
            ) : null}
        </View>
    );
}

import type { StaticScreenProps } from '@react-navigation/native';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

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
import { sociosQuery } from '../shell/queries';
import { Button, Text } from '../ui';

import { useOpenLink } from './open-link';
import { PersonAvatar, SocioMark } from './room-parts';

// A room's Members sheet, from the room header's
// socios: read-only, the people (the reader as "you", admins and invites
// said), then the socios (the lead said), in `app.rooms`'s words, and "Manage on the web" through
// useOpenLink, with its sign-in line: room administration is the web's.
// Its root is the ScrollView (iOS takes the first one as the sheet's).

export function RoomMembersScreen({ route }: StaticScreenProps<{ id: string }>) {
    return useHasWorkspaceScope() ? <RoomMembers id={route.params.id} /> : null;
}

function RoomMembers({ id }: { id: string }) {
    const say = useSay();
    const scope = useWorkspaceScope();
    const insets = useSafeAreaInsets();
    const collections = useCollections();
    const { data: dots } = useLiveQuery({ query: sociosQuery(collections) });
    const openLink = useOpenLink();
    const { value } = useBoundedState(scope.roomViews.item(id));
    const members = value === null ? null : membersView(id, value, dots, scope.workspace.appUserId);
    return (
        <ScrollView
            testID="room-members"
            className="bg-sheet"
            contentContainerStyle={{ padding: 20, paddingBottom: 20 + insets.bottom, gap: 16 }}
        >
            <Text accessibilityRole="header" variant="headline">
                {say(MEMBERS_TITLE)}
            </Text>
            {members === null ? (
                <Text variant="subheadline" tone="muted">
                    {say(MEMBERS_OFFLINE)}
                </Text>
            ) : (
                <>
                    <Section title={PEOPLE_TITLE} rows={members.people} />
                    <Section title={SOCIOS_TITLE} rows={members.socios} />
                    <Button
                        variant="secondary"
                        label={say(members.manage.label)}
                        onPress={() => openLink(members.manage.href)}
                        testID="room-members-manage"
                    />
                </>
            )}
        </ScrollView>
    );
}

function Section({ title, rows }: { title: Words; rows: readonly MemberRow[] }) {
    const say = useSay();
    if (rows.length === 0) {
        return null;
    }
    return (
        <View className="gap-1">
            <Text accessibilityRole="header" variant="footnote" weight="medium" tone="muted">
                {say(title)}
            </Text>
            {rows.map((row) => (
                <View
                    key={row.id}
                    testID={`room-member-${row.id}`}
                    accessible
                    accessibilityLabel={say(memberLabel(row))}
                    className="min-h-11 flex-row items-center gap-3 py-2"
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
            ))}
        </View>
    );
}

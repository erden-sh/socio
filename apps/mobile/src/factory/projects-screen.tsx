import { useIsFocused, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { View } from 'react-native';

import { useToneColor } from '../theme/native-colors';
import { useScheme } from '../theme/scheme';
import { theme, type ToneName } from '../theme/theme';
import { AppSymbol, Banner, GroupedCard, Screen, Squircle, Text, usePullToRefresh } from '../ui';

import {
    BACKLOG_UNAVAILABLE,
    NO_BACKLOG_PROJECTS,
    type ProjectRow,
    projectRowLabel,
    projectRows,
    projectTone,
    unreadableNote,
} from './backlog-view';
import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { TapRow } from './phone-ui';
import { useBacklog } from './use-backlog';

// Projects (board P1): the factory's projects, the backlog's streams (Socio, Factory, Erden), each with what
// is in progress, what is to do and what waits on you, read through the workspace's Factory plugin
// (backlog.ts). A project opens its page (P2), an item its page (P4). Read only: items are added and moved
// from the factory on a computer (`factory work`), so the board's ⊕ waits on a write the app hasn't got.
// A goal's page (P3) is still the broker's, reached from a session's goal chip, until the backlog has goals.

export type ProjectsStack = {
    ProjectsRoot: undefined;
    ProjectsProject: { project: string };
    ProjectsItem: { item: string };
    ProjectsGoal: { project: string; goal: string };
    ProjectsTask: { project: string; goal: string; task: string };
};

const EDGES = ['right', 'bottom', 'left'] as const;

export function ProjectsScreen() {
    const connection = useConnection();
    if (connection === null) {
        return (
            <Screen testID="projects-screen" edges={EDGES} grouped centered>
                <Banner tone="info">Sign in to the factory to see its projects.</Banner>
            </Screen>
        );
    }
    return <ConnectedProjects connection={connection} />;
}

function ConnectedProjects({ connection }: { readonly connection: NonNullable<ReturnType<typeof useConnection>> }) {
    const navigation = useNavigation<NativeStackNavigationProp<ProjectsStack>>();
    const backlog = useBacklog(connection, useIsFocused());
    const refreshControl = usePullToRefresh(backlog.refresh);
    const answer = backlog.state.kind === 'loading' ? null : backlog.state.list;
    const rows = projectRows(answer);
    const partial = unreadableNote(answer);
    return (
        <Screen testID="projects-screen" edges={EDGES} grouped refreshControl={refreshControl}>
            <FailureBanners states={[backlog.state]} />
            {partial === null ? null : (
                <Banner tone="warning" testID="projects-partial">
                    {partial}
                </Banner>
            )}
            {answer !== null && !answer.available ? (
                <Text tone="muted" testID="projects-unavailable">
                    {BACKLOG_UNAVAILABLE}
                </Text>
            ) : null}
            {rows !== null && rows.length === 0 && partial === null ? (
                <Text tone="muted" testID="projects-empty">
                    {NO_BACKLOG_PROJECTS}
                </Text>
            ) : null}
            {rows === null || rows.length === 0 ? null : (
                <GroupedCard testID="projects-list">
                    {rows.map((row, index) => (
                        <ProjectRowView
                            key={row.id}
                            row={row}
                            separated={index > 0}
                            onPress={() => navigation.navigate('ProjectsProject', { project: row.id })}
                        />
                    ))}
                </GroupedCard>
            )}
        </Screen>
    );
}

function ProjectRowView({
    row,
    separated,
    onPress,
}: {
    readonly row: ProjectRow;
    readonly separated: boolean;
    readonly onPress: () => void;
}) {
    return (
        <TapRow
            bare
            separated={separated}
            onPress={onPress}
            label={projectRowLabel(row)}
            hint="Opens what's in progress and to do."
            testID={`projects-${row.id}`}
        >
            <View className="flex-row items-center gap-3">
                <ProjectTile name={row.name} tone={projectTone(row.id)} />
                <View className="min-w-0 flex-1 gap-0.5">
                    <Text variant="row-title" numberOfLines={1}>
                        {row.name}
                    </Text>
                    <Text variant="meta" numberOfLines={2}>
                        {row.line}
                    </Text>
                    {row.waitingLine === null ? null : <WaitingLine words={row.waitingLine} />}
                </View>
                <AppSymbol name="chevron-right" size={14} color="muted-foreground" />
            </View>
        </TapRow>
    );
}

/** "● 1 waiting on you" in amber, as board P1 draws it: the dot and the words say it, not color alone. */
function WaitingLine({ words }: { readonly words: string }) {
    const amber = useToneColor('amber');
    return (
        <View className="flex-row items-center gap-1.5" testID="project-waiting">
            <View className="size-2 rounded-full" style={{ backgroundColor: amber }} />
            <Text variant="meta" numberOfLines={1} style={{ color: amber }}>
                {words}
            </Text>
        </View>
    );
}

/** A project's tile (board P1): its first letter in its tone, on the tone's tint over the card. */
function ProjectTile({ name, tone }: { readonly name: string; readonly tone: ToneName }) {
    const { tiles } = theme[useScheme()].tones[tone];
    const color = useToneColor(tone);
    return (
        <Squircle size={TILE_PT} color={tiles.card}>
            <Text variant="row-title" style={{ color }}>
                {name.trim().charAt(0).toUpperCase()}
            </Text>
        </Squircle>
    );
}

const TILE_PT = 36;

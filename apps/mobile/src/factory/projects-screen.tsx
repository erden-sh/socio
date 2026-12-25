import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';

import { Banner, Screen, Text, usePullToRefresh } from '../ui';

import { BACKLOG_UNAVAILABLE, NO_BACKLOG_PROJECTS, type ProjectRow, projectRows } from './backlog-view';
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
    const backlog = useBacklog(connection);
    const refreshControl = usePullToRefresh(backlog.refresh);
    const answer = backlog.state.kind === 'loading' ? null : backlog.state.list;
    const rows = projectRows(answer);
    return (
        <Screen testID="projects-screen" edges={EDGES} grouped refreshControl={refreshControl}>
            <FailureBanners states={[backlog.state]} />
            {answer !== null && !answer.available ? (
                <Text tone="muted" testID="projects-unavailable">
                    {BACKLOG_UNAVAILABLE}
                </Text>
            ) : null}
            {rows !== null && rows.length === 0 ? (
                <Text tone="muted" testID="projects-empty">
                    {NO_BACKLOG_PROJECTS}
                </Text>
            ) : null}
            {rows?.map((row) => (
                <ProjectRowView
                    key={row.id}
                    row={row}
                    onPress={() => navigation.navigate('ProjectsProject', { project: row.id })}
                />
            ))}
        </Screen>
    );
}

function ProjectRowView({ row, onPress }: { readonly row: ProjectRow; readonly onPress: () => void }) {
    return (
        <TapRow
            onPress={onPress}
            label={`${row.name}, ${row.line}`}
            hint="Opens what's in progress and to do."
            testID={`projects-${row.id}`}
        >
            <Text variant="row-title" numberOfLines={1}>
                {row.name}
            </Text>
            <Text variant="meta" numberOfLines={2}>
                {row.line}
            </Text>
        </TapRow>
    );
}

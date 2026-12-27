import { useIsFocused, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { View } from 'react-native';

import type { Project } from '../net/factory/projects';
import type { WaitingList } from '../net/factory/waiting';
import type { WorkList } from '../net/factory/work';
import { useToneColor } from '../theme/native-colors';
import { useScheme } from '../theme/scheme';
import { theme, type ToneName } from '../theme/theme';
import { AppSymbol, Banner, GroupedCard, Screen, Squircle, Text, usePullToRefresh } from '../ui';

import {
    BACKLOG_ADMINS_ONLY,
    NO_BACKLOG_PROJECTS,
    type ProjectRow,
    projectRowLabel,
    projectRows,
    PROJECTS_EXPLAINED,
    projectTone,
    unreadableNote,
} from './backlog-view';
import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { TapRow } from './phone-ui';
import { NO_PROJECTS, PROJECTS_UNAVAILABLE, projectLine, shownProjects } from './projects-view';
import { attentionNote } from './sessions-view';
import { useTabRootBar } from './tab-bar';
import { useBacklog } from './use-backlog';
import { useProjects } from './use-projects';
import { useWaiting } from './use-waiting';
import { useWork } from './use-work';

// Projects (board P1): the factory's projects, the backlog's streams (Socio, Factory, Erden), each with what
// is in progress and what is to do, read through the workspace's Factory plugin
// (backlog.ts). A project opens its page (P2), an item its page (P4). Read only: items are added and moved
// from the factory on a computer (`factory work`), so the board's ⊕ waits on a write the app hasn't got.
// A goal's page (P3) is still the broker's, reached from a session's goal chip, until the backlog has goals.
// A plugin without the backlog read (404: older than 0.26.2, or a broker reached directly) shows the broker's own
// projects, as before (GoalsProjects); a member the plugin keeps it from (403) is told so.

export type ProjectsStack = {
    ProjectsRoot: undefined;
    ProjectsProject: { project: string };
    ProjectsItem: { item: string };
    /** One section of a project page whole: the open items in `state`, or with `state` null, the done ones. */
    ProjectsSection: { project: string; state: string | null };
    /** A project of the broker's own (without the backlog read), with its goals. */
    ProjectsGoals: { project: string };
    ProjectsGoal: { project: string; goal: string };
    ProjectsTask: { project: string; goal: string; task: string };
};

const EDGES = ['right', 'bottom', 'left'] as const;

export function ProjectsScreen() {
    const connection = useConnection();
    // The bar (board P1): the avatar. The frame's ⊕ (add a project) has no write to call yet, so it isn't shown.
    useTabRootBar({});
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
    if (answer !== null && !answer.available && answer.why === 'missing') {
        return <GoalsProjects connection={connection} backlog={backlog} />;
    }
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
                <Text tone="muted" testID="projects-admins-only">
                    {BACKLOG_ADMINS_ONLY}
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
            {/* What the list is, under it (board P1's footnote), and under "No projects yet." too (socio-224). */}
            {rows === null ? null : (
                <Text variant="footnote" tone="muted" className="px-4" testID="projects-explained">
                    {PROJECTS_EXPLAINED}
                </Text>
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
                </View>
                <AppSymbol name="chevron-right" size={14} color="muted-foreground" />
            </View>
        </TapRow>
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

/** Projects as the broker keeps them (without the backlog read): each with its goals counted and what works in it. */
function GoalsProjects({
    connection,
    backlog,
}: {
    readonly connection: NonNullable<ReturnType<typeof useConnection>>;
    /** The backlog read that answered 404: a pull asks it again, and a later failure of it still shows. */
    readonly backlog: ReturnType<typeof useBacklog>;
}) {
    const navigation = useNavigation<NativeStackNavigationProp<ProjectsStack>>();
    const projects = useProjects(connection);
    const work = useWork(connection);
    const waiting = useWaiting(connection);
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([backlog.refresh(), projects.refresh(), work.refresh(), waiting.refresh()]);
    });
    const answer = projects.state.kind === 'loading' ? null : projects.state.list;
    const shown = shownProjects(answer);
    const workList = work.state.kind === 'loading' ? null : work.state.list;
    const waitingList = waiting.state.kind === 'loading' ? null : waiting.state.list;
    const attention = attentionNote(waiting.state);
    return (
        <Screen testID="projects-screen" edges={EDGES} grouped refreshControl={refreshControl}>
            <FailureBanners states={[backlog.state, projects.state, work.state, waiting.state]} />
            {attention === null ? null : <Banner tone="warning">{attention}</Banner>}
            {answer !== null && !answer.available ? (
                <Text tone="muted" testID="projects-unavailable">
                    {PROJECTS_UNAVAILABLE}
                </Text>
            ) : null}
            {shown !== null && shown.length === 0 ? (
                <Text tone="muted" testID="projects-empty">
                    {NO_PROJECTS}
                </Text>
            ) : null}
            {shown?.map((project) => (
                <GoalsProjectRow
                    key={project.id}
                    project={project}
                    work={workList}
                    waiting={waitingList}
                    onPress={() => navigation.navigate('ProjectsGoals', { project: project.id })}
                />
            ))}
        </Screen>
    );
}

function GoalsProjectRow({
    project,
    work,
    waiting,
    onPress,
}: {
    readonly project: Project;
    readonly work: WorkList | null;
    readonly waiting: WaitingList | null;
    readonly onPress: () => void;
}) {
    const line = projectLine(project, work, waiting);
    return (
        <TapRow
            onPress={onPress}
            label={`${project.name}, ${line}`}
            hint="Opens its goals and what works on it."
            testID={`projects-${project.id}`}
            chevron
        >
            <Text variant="row-title" numberOfLines={1}>
                {project.name}
            </Text>
            <Text variant="meta" numberOfLines={2}>
                {line}
            </Text>
        </TapRow>
    );
}

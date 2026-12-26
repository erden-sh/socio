import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';

import type { Project } from '../net/factory/projects';
import type { WaitingList } from '../net/factory/waiting';
import type { WorkList } from '../net/factory/work';
import { Banner, Screen, Text, usePullToRefresh } from '../ui';

import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { TapRow } from './phone-ui';
import { NO_PROJECTS, PROJECTS_UNAVAILABLE, projectLine, shownProjects } from './projects-view';
import { attentionNote } from './sessions-view';
import { useTabRootBar } from './tab-bar';
import { useProjects } from './use-projects';
import { useWaiting } from './use-waiting';
import { useWork } from './use-work';

// Projects (board P1): each project with its goals counted and what is working or waiting on you in it.
// A project opens its page in this tab (P2), a goal its page (P3), a task its page (P4). Projects are
// read only: they are added and changed from the factory on a computer (`factory project`, `factory
// goal`; BROKER.md), so the board's ⊕ and the repo and checks line wait on routes the broker hasn't got.

export type ProjectsStack = {
    ProjectsRoot: undefined;
    ProjectsProject: { project: string };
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
    const projects = useProjects(connection);
    const work = useWork(connection);
    const waiting = useWaiting(connection);
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([projects.refresh(), work.refresh(), waiting.refresh()]);
    });
    const answer = projects.state.kind === 'loading' ? null : projects.state.list;
    const shown = shownProjects(answer);
    const workList = work.state.kind === 'loading' ? null : work.state.list;
    const waitingList = waiting.state.kind === 'loading' ? null : waiting.state.list;
    const attention = attentionNote(waiting.state);
    return (
        <Screen testID="projects-screen" edges={EDGES} grouped refreshControl={refreshControl}>
            <FailureBanners states={[projects.state, work.state, waiting.state]} />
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
                <ProjectRow
                    key={project.id}
                    project={project}
                    work={workList}
                    waiting={waitingList}
                    onPress={() => navigation.navigate('ProjectsProject', { project: project.id })}
                />
            ))}
        </Screen>
    );
}

function ProjectRow({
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

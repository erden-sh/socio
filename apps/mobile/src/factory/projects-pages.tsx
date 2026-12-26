import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { Fragment } from 'react';
import { View } from 'react-native';

import { useNativeBar } from '../navigation/native-bar';
import type { Goal, Project } from '../net/factory/projects';
import type { BrokerConnection, WaitingList } from '../net/factory/waiting';
import type { WorkList, WorkTask } from '../net/factory/work';
import { Banner, GroupedCard, RowSeparator, ROW_INSET, Screen, Text, usePullToRefresh } from '../ui';

import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { Meter } from './meter';
import { FactoryCard, TapRow, SectionTitle } from './phone-ui';
import type { ProjectsStack } from './projects-screen';
import {
    findGoal,
    findProject,
    GOAL_GONE,
    goalProgress,
    goalSections,
    goalStateWord,
    goalUnseen,
    taskPlace,
    unseenLine,
} from './projects-view';
import { sessionInfo, SESSION_GONE } from './session-info-view';
import { RowBody } from './sessions-screen';
import { attentionNote, rowLabel, sessionRows, type SessionRow } from './sessions-view';
import { useAccounts } from './use-accounts';
import { useProjects } from './use-projects';
import { useWaiting } from './use-waiting';
import { useWork } from './use-work';

// A goal (board P3) and its task (P4), pushed in the Projects tab from a session's goal chip: the broker's
// own goals, until the factory's backlog has goals (a project and its items are backlog-pages.tsx). Read only: the board's
// ⊕, Add a task, Mark done, Start another session and the pull requests wait on routes the broker
// hasn't got (memos/factory-ux/SCREENS-PLAN.md). A task's session opens its chat over the tabs, as the
// Sessions tab's rows do.

const EDGES = ['right', 'bottom', 'left'] as const;

type GoalProps = Pick<NativeStackScreenProps<ProjectsStack, 'ProjectsGoal'>, 'route'>;
type TaskProps = Pick<NativeStackScreenProps<ProjectsStack, 'ProjectsTask'>, 'route'>;

function SignIn({ testID }: { readonly testID: string }) {
    return (
        <Screen testID={testID} edges={EDGES} grouped centered>
            <Banner tone="info">Sign in to the factory to see its projects.</Banner>
        </Screen>
    );
}

/** The reads every Projects page rests on, refreshed together. */
function useProjectReads(connection: BrokerConnection) {
    const projects = useProjects(connection);
    const work = useWork(connection);
    const waiting = useWaiting(connection);
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([projects.refresh(), work.refresh(), waiting.refresh()]);
    });
    return {
        projects,
        work,
        waiting,
        refreshControl,
        answer: projects.state.kind === 'loading' ? null : projects.state.list,
        workList: work.state.kind === 'loading' ? null : work.state.list,
        waitingList: waiting.state.kind === 'loading' ? null : waiting.state.list,
        attention: attentionNote(waiting.state),
    };
}

/** The task a row stands for (rows here are tasks alone: `task:<id>`). */
const taskIdOf = (row: SessionRow) => (row.key.startsWith('task:') ? row.key.slice('task:'.length) : null);

/** A task's row: as the Sessions tab words it; its target opens the chat over the tabs. */
function TaskRows({
    tasks,
    waiting,
    now,
    onPress,
    testID,
}: {
    readonly tasks: readonly WorkTask[];
    readonly waiting: WaitingList | null;
    readonly now: number;
    readonly onPress: (row: SessionRow) => (() => void) | null;
    readonly testID: string;
}) {
    return (
        <>
            {sessionRows(tasks, [], waiting).map((row) => (
                <TapRow
                    key={row.key}
                    onPress={onPress(row)}
                    label={rowLabel(row, now)}
                    hint="Opens the task."
                    testID={`${testID}-${row.key}`}
                >
                    <RowBody row={row} now={now} />
                </TapRow>
            ))}
        </>
    );
}

export function GoalPage({ route }: GoalProps) {
    const connection = useConnection();
    return connection === null ? (
        <SignIn testID="projects-goal" />
    ) : (
        <ConnectedGoal connection={connection} projectId={route.params.project} goalId={route.params.goal} />
    );
}

function ConnectedGoal({
    connection,
    projectId,
    goalId,
}: {
    readonly connection: BrokerConnection;
    readonly projectId: string;
    readonly goalId: string;
}) {
    const navigation = useNavigation<NativeStackNavigationProp<ProjectsStack>>();
    const reads = useProjectReads(connection);
    const project = findProject(reads.answer, projectId);
    const goal = findGoal(project, goalId);
    useNativeBar({ title: 'Goal' });
    const now = reads.workList?.now ?? Date.now();
    const openTask = (row: SessionRow) => {
        const task = taskIdOf(row);
        return task === null
            ? null
            : () => navigation.navigate('ProjectsTask', { project: projectId, goal: goalId, task });
    };
    return (
        <Screen testID="projects-goal" edges={EDGES} grouped refreshControl={reads.refreshControl}>
            <FailureBanners states={[reads.projects.state, reads.work.state, reads.waiting.state]} />
            {reads.attention === null ? null : <Banner tone="warning">{reads.attention}</Banner>}
            {reads.answer !== null && goal === null ? <Text tone="muted">{GOAL_GONE}</Text> : null}
            {project === null || goal === null ? null : (
                <GoalBody
                    project={project}
                    goal={goal}
                    work={reads.workList}
                    waiting={reads.waitingList}
                    now={now}
                    openTask={openTask}
                />
            )}
        </Screen>
    );
}

function GoalBody({
    project,
    goal,
    work,
    waiting,
    now,
    openTask,
}: {
    readonly project: Project;
    readonly goal: Goal;
    readonly work: WorkList | null;
    readonly waiting: WaitingList | null;
    readonly now: number;
    readonly openTask: (row: SessionRow) => (() => void) | null;
}) {
    const progress = goalProgress(goal, work);
    const { toDo, finished } = goalSections(goal, work);
    const unseen = unseenLine(goalUnseen(goal, work));
    return (
        <>
            <FactoryCard className="gap-3 rounded-3xl p-4">
                <View accessible className="gap-0.5">
                    <Text variant="title">{goal.title}</Text>
                    <Text tone="muted">{`${goalStateWord(goal.state)} · ${project.name}`}</Text>
                </View>
                {progress.pct === null ? (
                    <Text variant="meta" testID="goal-progress">
                        {progress.line}
                    </Text>
                ) : (
                    <Meter
                        label="Progress"
                        right={progress.line}
                        pct={progress.pct}
                        tone="normal"
                        words={`Progress: ${progress.line}`}
                        testID="goal-progress"
                    />
                )}
            </FactoryCard>
            {toDo.length === 0 ? null : (
                <>
                    <SectionTitle>To do</SectionTitle>
                    <TaskRows tasks={toDo} waiting={waiting} now={now} onPress={openTask} testID="goal-task" />
                </>
            )}
            {finished.length === 0 ? null : (
                <>
                    <SectionTitle>Finished</SectionTitle>
                    <TaskRows tasks={finished} waiting={waiting} now={now} onPress={openTask} testID="goal-task" />
                </>
            )}
            {unseen === null ? null : <Text tone="muted">{unseen}</Text>}
        </>
    );
}

export function TaskPage({ route }: TaskProps) {
    const connection = useConnection();
    useNativeBar({ title: 'Task' });
    return connection === null ? (
        <SignIn testID="projects-task" />
    ) : (
        <ConnectedTask connection={connection} {...route.params} />
    );
}

function ConnectedTask({
    connection,
    project: projectId,
    goal: goalId,
    task: taskId,
}: {
    readonly connection: BrokerConnection;
    readonly project: string;
    readonly goal: string;
    readonly task: string;
}) {
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    const reads = useProjectReads(connection);
    const accounts = useAccounts(connection);
    const project = findProject(reads.answer, projectId);
    const goal = findGoal(project, goalId);
    const task = reads.workList?.tasks.find((candidate) => candidate.id === taskId) ?? null;
    const now = reads.workList?.now ?? Date.now();
    const accountList = accounts.state.kind === 'ready' ? accounts.state.list : null;
    const info = task === null ? null : sessionInfo(task, accountList, reads.waitingList, now);
    const row = task === null ? null : (sessionRows([task], [], reads.waitingList)[0] ?? null);
    const target = row?.target ?? null;
    return (
        <Screen testID="projects-task" edges={EDGES} grouped refreshControl={reads.refreshControl}>
            <FailureBanners states={[reads.projects.state, reads.work.state, reads.waiting.state]} />
            {reads.attention === null ? null : <Banner tone="warning">{reads.attention}</Banner>}
            {reads.workList !== null && task === null ? <Text tone="muted">{SESSION_GONE}</Text> : null}
            {info === null ? null : (
                <>
                    <View accessible className="gap-0.5">
                        <Text variant="title">{info.title}</Text>
                        {project === null || goal === null ? null : (
                            <Text tone="muted">{taskPlace(goal, project)}</Text>
                        )}
                    </View>
                    <GroupedCard testID="task-rows">
                        {info.rows.map((entry, index) => (
                            <Fragment key={entry.label}>
                                {index === 0 ? null : <RowSeparator inset={ROW_INSET} />}
                                <View
                                    accessible
                                    accessibilityLabel={`${entry.label}: ${entry.value}`}
                                    className="min-h-12 flex-row items-center justify-between gap-3 px-4 py-3"
                                >
                                    <Text>{entry.label}</Text>
                                    <Text tone="muted" numberOfLines={1} className="min-w-0 shrink text-right">
                                        {entry.value}
                                    </Text>
                                </View>
                            </Fragment>
                        ))}
                    </GroupedCard>
                    {target?.kind === 'task' ? (
                        <TapRow
                            onPress={() => navigation.navigate('Chat', { task: target.task })}
                            label="Open its session"
                            hint="Opens the chat."
                            testID="task-open-session"
                        >
                            <Text variant="row-title">Open its session</Text>
                            <Text variant="meta">{info.subtitle}</Text>
                        </TapRow>
                    ) : null}
                </>
            )}
        </Screen>
    );
}

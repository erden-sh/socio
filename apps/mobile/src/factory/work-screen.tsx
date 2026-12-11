import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { type ReactNode, useEffect, useState } from 'react';
import { View } from 'react-native';

import type { BrokerConnection } from '../net/factory/waiting';
import { cancelTask, startTask, type WorkList, type WorkTask } from '../net/factory/work';
import { Banner, Screen, Text, usePullToRefresh } from '../ui';

import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { FactoryButton, FactoryField } from './phone-ui';
import { useWork } from './use-work';
import { NO_WORK, orderTasks, startProblem, stateLine, usageLine, workMetaLine } from './work-view';

// Work: tasks and sessions across the accounts, starting a task and stopping one. The list is the
// broker's (`GET /api/work`); a start is only in a folder the profile has used before, which the
// broker enforces and this screen offers by name.

const EDGES = ['right', 'bottom', 'left'] as const;

export function WorkScreen({ header }: { readonly header?: ReactNode }) {
    const connection = useConnection();
    return connection === null ? (
        <Screen testID="work-screen" edges={EDGES} centered>
            {header}
            <Banner tone="info">Sign in to the factory to see your tasks.</Banner>
        </Screen>
    ) : (
        <ConnectedWork connection={connection} header={header} />
    );
}

function ConnectedWork({ connection, header }: { readonly connection: BrokerConnection; readonly header?: ReactNode }) {
    const { state, refresh } = useWork(connection);
    const refreshControl = usePullToRefresh(refresh);
    const list = state.kind === 'ready' ? state.list : state.kind === 'failed' ? state.list : null;
    return (
        <Screen testID="work-screen" edges={EDGES} refreshControl={refreshControl}>
            {header}
            {state.kind === 'failed' ? <Banner tone="error">{state.message}</Banner> : null}
            {list === null ? null : <StartTask connection={connection} list={list} done={refresh} />}
            {state.kind === 'ready' && list?.tasks.length === 0 ? (
                <Text tone="muted" className="text-center">
                    {NO_WORK}
                </Text>
            ) : null}
            {list === null
                ? null
                : orderTasks(list.tasks).map((task) => (
                      <TaskCard key={task.id} task={task} now={list.now} connection={connection} done={refresh} />
                  ))}
        </Screen>
    );
}

function TaskCard({
    task,
    now,
    connection,
    done,
}: {
    readonly task: WorkTask;
    readonly now: number;
    readonly connection: BrokerConnection;
    readonly done: () => Promise<void>;
}) {
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const stop = async () => {
        setBusy(true);
        setProblem(null);
        const failure = await cancelTask(connection, task).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        setProblem(failure);
        setBusy(false);
        await done();
    };
    const usage = usageLine(task);
    return (
        <View className="gap-2 rounded-2xl border border-border bg-card p-4" testID={`work-${task.id}`}>
            <Text variant="row-title">{task.goal}</Text>
            <Text variant="meta">{workMetaLine(task, now)}</Text>
            <Text>{stateLine(task)}</Text>
            {usage === null ? null : <Text variant="meta">{usage}</Text>}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            {task.chat ? (
                <FactoryButton
                    label="Open chat"
                    variant="secondary"
                    onPress={() => navigation.navigate('Chat', { task: task.id })}
                />
            ) : null}
            {task.open ? (
                <FactoryButton label="Stop" variant="destructive" busy={busy} onPress={() => void stop()} />
            ) : null}
        </View>
    );
}

/** Starts a task: a profile, one of the folders it has used, and what to do. `started` gets the new task. */
export function StartTask({
    connection,
    list,
    done,
    started,
    onState,
}: {
    readonly connection: BrokerConnection;
    readonly list: WorkList;
    readonly done: () => Promise<void>;
    readonly started?: (task: string) => void;
    /** Hears whether the form holds a draft (what to do, typed) and whether a start is out. */
    readonly onState?: (state: { readonly draft: boolean; readonly busy: boolean }) => void;
}) {
    const [profile, setProfile] = useState<string | null>(
        list.profiles.length === 1 ? (list.profiles[0]?.label ?? null) : null,
    );
    const [cwd, setCwd] = useState<string | null>(null);
    const [goal, setGoal] = useState('');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const folders = list.profiles.find((candidate) => candidate.label === profile)?.cwds ?? [];
    const draft = goal.trim() !== '';
    useEffect(() => {
        onState?.({ draft, busy });
    }, [onState, draft, busy]);
    const missing = startProblem(profile, cwd, goal);
    const start = async () => {
        if (profile === null || cwd === null) {
            return;
        }
        setBusy(true);
        setProblem(null);
        const result = await startTask(connection, { profile, cwd, goal: goal.trim() }).then(
            (task) => ({ task, failure: null }),
            (error: unknown) => ({
                task: null,
                failure: error instanceof Error ? error.message : 'That did not go through.',
            }),
        );
        // A start that went through hands over at once, before the form clears or the list is read
        // again: a sheet holding this form stays put while busy, and must not be dismissible between
        // the answer and the hand-over.
        if (result.task !== null) {
            started?.(result.task);
        }
        if (result.failure === null) {
            setGoal('');
        } else {
            setProblem(result.failure);
        }
        setBusy(false);
        await done();
    };
    if (list.profiles.length === 0) {
        return null;
    }
    return (
        <View className="gap-2 rounded-2xl border border-border bg-card p-4" testID="work-start">
            <Text variant="row-title">Start a task</Text>
            <Text variant="section">Account profile</Text>
            <View className="flex-row flex-wrap gap-2">
                {list.profiles.map((candidate) => (
                    <FactoryButton
                        key={candidate.label}
                        label={candidate.label}
                        variant={candidate.label === profile ? 'tinted' : 'secondary'}
                        onPress={() => {
                            setProfile(candidate.label);
                            setCwd(null);
                        }}
                    />
                ))}
            </View>
            {folders.length === 0 ? null : <Text variant="section">Folder</Text>}
            <View className="gap-2">
                {folders.map((folder) => (
                    <FactoryButton
                        key={folder}
                        label={folder}
                        variant={folder === cwd ? 'tinted' : 'secondary'}
                        onPress={() => setCwd(folder)}
                    />
                ))}
            </View>
            <FactoryField label="What to do" value={goal} onChangeText={setGoal} multiline editable={!busy} />
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <FactoryButton
                label="Start"
                icon="circle-check"
                busy={busy}
                disabled={missing !== null}
                accessibilityHint={missing ?? undefined}
                onPress={() => void start()}
            />
        </View>
    );
}

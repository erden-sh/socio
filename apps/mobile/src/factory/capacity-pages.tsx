import { useIsFocused, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { View } from 'react-native';

import { useNativeBar } from '../navigation/native-bar';
import type { BrokerConnection } from '../net/factory/waiting';
import { Banner, Screen, Text, usePullToRefresh } from '../ui';

import { parkedLine } from './accounts-view';
import type { CapacityStack } from './capacity-screen';
import {
    ACCOUNT_GONE,
    accountRunning,
    ambiguousNote,
    findAccount,
    limitNote,
    loadLine,
    LOAD_WORDS,
    loadPct,
    loadWords,
    MACHINE_GONE,
    machineLine,
    machineName,
    MEMORY_WORDS,
    memoryPct,
    memoryWords,
    meterRight,
    meters,
    meterTone,
    meterWords,
    NO_ACCOUNT_SESSIONS,
    NO_MACHINES,
    statusNote,
    withTone,
} from './capacity-view';
import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { Meter } from './meter';
import { TapRow } from './phone-ui';
import { RowBody } from './sessions-screen';
import { attentionNote, rowLabel, type SessionRow } from './sessions-view';
import { useAccounts } from './use-accounts';
import { useMachines } from './use-machines';
import { useNames } from './use-resource';
import { useSessions } from './use-sessions';
import { useWaiting } from './use-waiting';
import { useWork } from './use-work';

// An account's page (board C2) and a machine's (C3), pushed in the Capacity tab. Each finds its item in
// the live list, so one that left it says so. Only what the broker records: an account's windows with
// their resets, what its park threshold means, what is parked on it and what runs on it; a machine's
// state, load, memory and gates (on the line under its name). The board's settings (Use for Auto, pinned projects, sign in again,
// sessions at once, remove machine), an account's plan and machine, each session's share of a window,
// and what runs on a machine have no record or route yet (memos/factory-ux/SCREENS-PLAN.md).

const EDGES = ['right', 'bottom', 'left'] as const;

type AccountProps = Pick<NativeStackScreenProps<CapacityStack, 'CapacityAccount'>, 'route'>;
type MachineProps = Pick<NativeStackScreenProps<CapacityStack, 'CapacityMachine'>, 'route'>;

function SignIn({ testID }: { readonly testID: string }) {
    return (
        <Screen testID={testID} edges={EDGES} centered>
            <Banner tone="info">Sign in to the factory to see its capacity.</Banner>
        </Screen>
    );
}

export function AccountPage({ route }: AccountProps) {
    const connection = useConnection();
    useNativeBar({ title: route.params.account });
    return connection === null ? (
        <SignIn testID="capacity-account" />
    ) : (
        <ConnectedAccount connection={connection} harness={route.params.harness} name={route.params.account} />
    );
}

function ConnectedAccount({
    connection,
    harness,
    name,
}: {
    readonly connection: BrokerConnection;
    readonly harness: string;
    readonly name: string;
}) {
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    const accounts = useAccounts(connection);
    const work = useWork(connection);
    const sessions = useSessions(connection);
    const waiting = useWaiting(connection);
    // Parked tasks come as ids alone; Work's answers carry their names.
    const names = useNames(connection, ['work']);
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([accounts.refresh(), work.refresh(), sessions.refresh(), waiting.refresh()]);
    });
    const list = accounts.state.kind === 'loading' ? null : accounts.state.list;
    const account = findAccount(list, harness, name);
    if (list === null || account === null) {
        return (
            <Screen testID="capacity-account" edges={EDGES} refreshControl={refreshControl}>
                {accounts.state.kind === 'failed' ? <Banner tone="error">{accounts.state.message}</Banner> : null}
                {list === null ? null : <Text tone="muted">{ACCOUNT_GONE}</Text>}
            </Screen>
        );
    }
    const now = list.now;
    const [five, week] = meters(account, list.thresholds);
    const limit = limitNote(account, list.thresholds, now);
    const status = statusNote(account);
    const waitingList = waiting.state.kind === 'loading' ? null : waiting.state.list;
    const running = accountRunning(account, list.accounts, work.state, sessions.state, waitingList);
    // Each read's failure, and what a failed read of what waits on you means (Sol r1 on #249).
    const problems = [accounts.state, work.state, sessions.state, waiting.state].flatMap((state) =>
        state.kind === 'failed' ? [state.message] : [],
    );
    const attention = attentionNote(waiting.state);
    const open = (row: SessionRow) => {
        const target = row.target;
        if (target === null) {
            return null;
        }
        return target.kind === 'task'
            ? () => navigation.navigate('Chat', { task: target.task })
            : () => navigation.navigate('LiveSession', { id: target.id });
    };
    return (
        <Screen testID="capacity-account" edges={EDGES} refreshControl={refreshControl}>
            {problems.map((message) => (
                <Banner key={message} tone="error">
                    {message}
                </Banner>
            ))}
            {attention === null ? null : <Banner tone="warning">{attention}</Banner>}
            <View className="gap-3 rounded-3xl border border-border bg-card p-4">
                <View className="gap-0.5">
                    <Text variant="title">{account.account}</Text>
                    <Text variant="meta">
                        {account.paidRisk ? `${account.harness} · could cost extra` : account.harness}
                    </Text>
                </View>
                <Meter
                    label="5-hour window"
                    right={meterRight(five, now)}
                    pct={five.pct}
                    tone={five.tone}
                    words={meterWords(five)}
                    testID="account-meter-5h"
                />
                <Meter
                    label="Weekly"
                    right={meterRight(week, now)}
                    pct={week.pct}
                    tone={week.tone}
                    words={meterWords(week)}
                    testID="account-meter-7d"
                />
            </View>
            {status === null ? null : <Banner tone="warning">{status}</Banner>}
            {limit === null ? null : <Banner tone="warning">{limit}</Banner>}
            {account.parked.length === 0 ? null : (
                <>
                    <Text variant="section">Parked</Text>
                    {account.parked.map((parked) => (
                        <Text key={parked.task} testID={`account-parked-${parked.task}`}>
                            {parkedLine(names.displayName('task', parked.task), parked.reason, parked.until, now)}
                        </Text>
                    ))}
                </>
            )}
            <Text variant="section">Running on it</Text>
            {running.ambiguous ? <Text tone="muted">{ambiguousNote(account.account)}</Text> : null}
            {running.complete && !running.ambiguous && running.rows.length === 0 ? (
                <Text tone="muted">{NO_ACCOUNT_SESSIONS}</Text>
            ) : null}
            {running.rows.map((row) => (
                <TapRow
                    key={row.key}
                    onPress={open(row)}
                    label={rowLabel(row, now)}
                    hint={row.target?.kind === 'session' ? 'Opens its last message and a reply.' : 'Opens the chat.'}
                    testID={`account-${row.key}`}
                >
                    <RowBody row={row} now={now} />
                </TapRow>
            ))}
        </Screen>
    );
}

export function MachinePage({ route }: MachineProps) {
    const connection = useConnection();
    return connection === null ? (
        <SignIn testID="capacity-machine" />
    ) : (
        <ConnectedMachine connection={connection} id={route.params.id} />
    );
}

function ConnectedMachine({ connection, id }: { readonly connection: BrokerConnection; readonly id: string }) {
    const machines = useMachines(connection, useIsFocused());
    const refreshControl = usePullToRefresh(machines.refresh);
    const answer = machines.state.kind === 'loading' ? null : machines.state.list;
    const shown = answer?.shown === true ? answer : null;
    const machine = shown?.machines.find((candidate) => candidate.id === id) ?? null;
    useNativeBar({ title: machine === null ? 'Machine' : machineName(machine) });
    if (shown === null || machine === null) {
        return (
            <Screen testID="capacity-machine" edges={EDGES} refreshControl={refreshControl}>
                {machines.state.kind === 'failed' ? <Banner tone="error">{machines.state.message}</Banner> : null}
                {answer === null ? null : <Text tone="muted">{answer.shown ? MACHINE_GONE : NO_MACHINES}</Text>}
            </Screen>
        );
    }
    const load = loadPct(machine);
    const memory = memoryPct(machine);
    const line = loadLine(machine);
    const loadTone = meterTone(load, 100);
    const memoryTone = meterTone(memory, 100);
    return (
        <Screen testID="capacity-machine" edges={EDGES} refreshControl={refreshControl}>
            {machines.state.kind === 'failed' ? <Banner tone="error">{machines.state.message}</Banner> : null}
            <View className="gap-3 rounded-3xl border border-border bg-card p-4">
                <View className="gap-0.5">
                    <Text variant="title">{machineName(machine)}</Text>
                    <Text variant="meta">{machineLine(machine, shown.at)}</Text>
                </View>
                {line === null ? null : (
                    <Meter
                        label="Load"
                        right={withTone(line.replace(/^Load /, ''), loadTone, LOAD_WORDS)}
                        pct={load}
                        tone={loadTone}
                        words={loadWords(machine) ?? line}
                        testID="machine-meter-load"
                    />
                )}
                {memory === null ? null : (
                    <Meter
                        label="Memory"
                        right={withTone(`${memory}%`, memoryTone, MEMORY_WORDS)}
                        pct={memory}
                        tone={memoryTone}
                        words={memoryWords(machine) ?? `Memory: ${memory}%`}
                        testID="machine-meter-memory"
                    />
                )}
            </View>
        </Screen>
    );
}

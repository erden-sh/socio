import { useIsFocused, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { View } from 'react-native';

import type { AccountsList, AccountUsage } from '../net/factory/accounts';
import type { Machine } from '../net/factory/machines';
import type { BrokerConnection } from '../net/factory/waiting';
import { Banner, Screen, Text, usePullToRefresh } from '../ui';
import { cx } from '../ui/cx';

import {
    machineLine,
    machineName,
    machineTone,
    meters,
    meterWords,
    NO_MACHINES,
    resetLine,
    roomCount,
    workingCount,
} from './capacity-view';
import { useConnection } from './connection';
import { Meter } from './meter';
import { TapRow } from './phone-ui';
import { sessionRows } from './sessions-view';
import { useAccounts } from './use-accounts';
import { useMachines } from './use-machines';
import { useSessions } from './use-sessions';
import { useWaiting } from './use-waiting';
import { useWork } from './use-work';

// Capacity (board C1): how much work the factory can take now. What is working (as the Sessions tab
// counts it), which accounts have room under the broker's park thresholds, each account's two windows,
// and the machines in Factory Live's snapshot. Live is read only while this tab shows. An account or a
// machine opens its page in this tab (C2, C3). The board's ⊕ (add a machine or an account) waits on
// the owner's decision (memos/factory-ux/SCREENS-PLAN.md).

export type CapacityStack = {
    CapacityRoot: undefined;
    CapacityAccount: { harness: string; account: string };
    CapacityMachine: { id: string };
};

const EDGES = ['right', 'bottom', 'left'] as const;

export function CapacityScreen() {
    const connection = useConnection();
    return connection === null ? (
        <Screen testID="capacity-screen" edges={EDGES} centered>
            <Banner tone="info">Sign in to the factory to see its capacity.</Banner>
        </Screen>
    ) : (
        <ConnectedCapacity connection={connection} />
    );
}

function ConnectedCapacity({ connection }: { readonly connection: BrokerConnection }) {
    const navigation = useNavigation<NativeStackNavigationProp<CapacityStack>>();
    const focused = useIsFocused();
    const accounts = useAccounts(connection);
    const machines = useMachines(connection, focused);
    const work = useWork(connection);
    const sessions = useSessions(connection);
    const waiting = useWaiting(connection);
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([accounts.refresh(), machines.refresh(), work.refresh(), sessions.refresh()]);
    });
    const accountList = accounts.state.kind === 'loading' ? null : accounts.state.list;
    const machineAnswer = machines.state.kind === 'loading' ? null : machines.state.list;
    const workList = work.state.kind === 'loading' ? null : work.state.list;
    const sessionList = sessions.state.kind === 'loading' ? null : sessions.state.list;
    const waitingList = waiting.state.kind === 'loading' ? null : waiting.state.list;
    const working =
        workList === null && sessionList === null
            ? null
            : workingCount(sessionRows(workList?.tasks ?? null, sessionList?.sessions ?? null, waitingList));
    const problems = [accounts.state, machines.state].flatMap((state) =>
        state.kind === 'failed' ? [state.message] : [],
    );
    const now = accountList?.now ?? Date.now();
    return (
        <Screen testID="capacity-screen" edges={EDGES} refreshControl={refreshControl}>
            {problems.map((message) => (
                <Banner key={message} tone="error">
                    {message}
                </Banner>
            ))}
            <View className="flex-row gap-3">
                <Stat
                    value={working === null ? '–' : String(working)}
                    label="sessions working"
                    testID="capacity-working"
                />
                <Stat
                    value={accountList === null ? '–' : roomCount(accountList)}
                    label="accounts with room"
                    testID="capacity-room"
                />
            </View>
            <Text variant="section">Accounts</Text>
            {accountList?.accounts.map((account) => (
                <AccountRow
                    key={`${account.harness}:${account.account}`}
                    account={account}
                    list={accountList}
                    now={now}
                    onPress={() =>
                        navigation.navigate('CapacityAccount', { harness: account.harness, account: account.account })
                    }
                />
            ))}
            {accountList !== null && accountList.accounts.length === 0 ? (
                <Text tone="muted">No accounts are shown to this phone.</Text>
            ) : null}
            <Text variant="section">Machines</Text>
            {machineAnswer !== null && !machineAnswer.shown ? <Text tone="muted">{NO_MACHINES}</Text> : null}
            {machineAnswer?.shown === true
                ? machineAnswer.machines.map((machine) => (
                      <MachineRow
                          key={machine.id}
                          machine={machine}
                          now={machineAnswer.at}
                          onPress={() => navigation.navigate('CapacityMachine', { id: machine.id })}
                      />
                  ))
                : null}
        </Screen>
    );
}

function Stat({ value, label, testID }: { readonly value: string; readonly label: string; readonly testID: string }) {
    return (
        <View
            accessible
            accessibilityLabel={`${value} ${label}`}
            testID={testID}
            className="flex-1 gap-0.5 rounded-3xl border border-border bg-card p-4"
        >
            <Text variant="title">{value}</Text>
            <Text variant="meta">{label}</Text>
        </View>
    );
}

function AccountRow({
    account,
    list,
    now,
    onPress,
}: {
    readonly account: AccountUsage;
    readonly list: AccountsList;
    readonly now: number;
    readonly onPress: () => void;
}) {
    const [five, week] = meters(account, list.thresholds);
    const reset = resetLine(account, list.thresholds, now);
    return (
        <TapRow
            onPress={onPress}
            label={[account.account, account.harness, meterWords(five), meterWords(week), reset]
                .filter((part) => part !== null)
                .join('. ')}
            hint="Opens its usage and what runs on it."
            testID={`capacity-account-${account.harness}-${account.account}`}
        >
            <View className="flex-row items-baseline gap-2">
                <Text variant="row-title" numberOfLines={1} className="min-w-0 flex-1">
                    {account.account}
                </Text>
                {reset === null ? null : <Text variant="meta">{reset}</Text>}
            </View>
            <View className="flex-row gap-4 pt-1">
                <Meter
                    label="5-hour"
                    right={meterValue(five.pct)}
                    pct={five.pct}
                    tone={five.tone}
                    words={meterWords(five)}
                />
                <Meter
                    label="Weekly"
                    right={meterValue(week.pct)}
                    pct={week.pct}
                    tone={week.tone}
                    words={meterWords(week)}
                />
            </View>
        </TapRow>
    );
}

const meterValue = (pct: number | null) => (pct === null ? 'unknown' : `${Math.round(pct)}%`);

const DOT: Readonly<Record<ReturnType<typeof machineTone>, string>> = {
    ok: 'bg-tone-emerald',
    down: 'bg-destructive',
    unknown: 'bg-muted-foreground',
};

function MachineRow({
    machine,
    now,
    onPress,
}: {
    readonly machine: Machine;
    readonly now: number;
    readonly onPress: () => void;
}) {
    const name = machineName(machine);
    const line = machineLine(machine, now);
    return (
        <TapRow
            onPress={onPress}
            label={`${name}. ${line}`}
            hint="Opens its load and gates."
            testID={`capacity-machine-${machine.id}`}
        >
            <Text variant="row-title" numberOfLines={1}>
                {name}
            </Text>
            <View className="flex-row items-center gap-2">
                <View className={cx('size-2 rounded-full', DOT[machineTone(machine)])} />
                <Text variant="meta" numberOfLines={1} className="min-w-0 flex-1">
                    {line}
                </Text>
            </View>
        </TapRow>
    );
}

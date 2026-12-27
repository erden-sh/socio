import { useIsFocused, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { View } from 'react-native';

import type { AccountsList, AccountUsage } from '../net/factory/accounts';
import type { Machine } from '../net/factory/machines';
import type { BrokerConnection } from '../net/factory/waiting';
import { Banner, Screen, Text, ToneTile, usePullToRefresh } from '../ui';
import { cx } from '../ui/cx';

import { percent } from './accounts-view';
import {
    machineIcon,
    machineRowLine,
    machineSessions,
    machineName,
    machineTone,
    meters,
    fiveHourUnreported,
    meterWords,
    noFiveHour,
    NO_MACHINES,
    LIMIT_WORDS,
    resetLine,
    harnessLook,
    roomCount,
    roomLabel,
    workingLabel,
    toneWord,
    workingTotal,
} from './capacity-view';
import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { Meter, NoMeter } from './meter';
import { FactoryCard, FactoryGroup, SectionTitle, TapCard, TapRow } from './phone-ui';
import { attentionNote } from './sessions-view';
import { useTabRootBar } from './tab-bar';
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
    // The bar (board C1): the avatar. The frame's ⊕ (add a machine or an account) isn't built, so it isn't shown.
    useTabRootBar({});
    return connection === null ? (
        <Screen testID="capacity-screen" edges={EDGES} grouped centered>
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
        await Promise.all([
            accounts.refresh(),
            machines.refresh(),
            work.refresh(),
            sessions.refresh(),
            waiting.refresh(),
        ]);
    });
    const accountList = accounts.state.kind === 'loading' ? null : accounts.state.list;
    const machineAnswer = machines.state.kind === 'loading' ? null : machines.state.list;
    // A total rests only on lists that answered this time; each failed read says so (Sol r1 on #249). It counts
    // what the machine rows count, so the tile and the rows agree (factory-393).
    const working = workingTotal(machines.state, work.state, sessions.state);
    const attention = attentionNote(waiting.state);
    const now = accountList?.now ?? Date.now();
    return (
        <Screen testID="capacity-screen" edges={EDGES} grouped refreshControl={refreshControl}>
            <FailureBanners states={[accounts.state, machines.state, work.state, sessions.state, waiting.state]} />
            {attention === null ? null : <Banner tone="warning">{attention}</Banner>}
            <View className="flex-row gap-3">
                <Stat
                    value={working === null ? '–' : String(working)}
                    label={workingLabel(working)}
                    testID="capacity-working"
                />
                <Stat
                    value={accountList === null ? '–' : roomCount(accountList)}
                    label={roomLabel(accountList)}
                    testID="capacity-room"
                />
            </View>
            <SectionTitle>Accounts</SectionTitle>
            {accountList === null || accountList.accounts.length === 0 ? null : (
                // One card for every account, rows split by hairlines (board L4, C1).
                <FactoryGroup testID="capacity-accounts">
                    {accountList.accounts.map((account, index) => (
                        <AccountRow
                            key={`${account.harness}:${account.account}`}
                            account={account}
                            list={accountList}
                            now={now}
                            separated={index > 0}
                            onPress={() =>
                                navigation.navigate('CapacityAccount', {
                                    harness: account.harness,
                                    account: account.account,
                                })
                            }
                        />
                    ))}
                </FactoryGroup>
            )}
            {accountList !== null && accountList.accounts.length === 0 ? (
                <Text tone="muted">No accounts are shown to this phone.</Text>
            ) : null}
            <SectionTitle>Machines</SectionTitle>
            {machineAnswer !== null && !machineAnswer.shown ? <Text tone="muted">{NO_MACHINES}</Text> : null}
            {machineAnswer?.shown === true && machineAnswer.machines.length > 0 ? (
                <FactoryGroup testID="capacity-machines">
                    {machineAnswer.machines.map((machine, index) => (
                        <MachineRow
                            key={machine.id}
                            machine={machine}
                            // The plugin's machines read counts sessions itself (null: no current reading, so no count);
                            // Live's snapshot doesn't, so its tasks (and on this machine its interactive sessions) are
                            // counted here, as the tile counts them.
                            sessions={
                                machine.sessions !== undefined
                                    ? machine.sessions
                                    : machineSessions(
                                          machine,
                                          work.state.kind === 'ready' ? work.state.list : null,
                                          sessions.state.kind === 'ready' ? sessions.state.list : null,
                                      )
                            }
                            now={machineAnswer.at}
                            separated={index > 0}
                            onPress={() => navigation.navigate('CapacityMachine', { id: machine.id })}
                        />
                    ))}
                </FactoryGroup>
            ) : null}
        </Screen>
    );
}

function Stat({ value, label, testID }: { readonly value: string; readonly label: string; readonly testID: string }) {
    return (
        <FactoryCard
            accessible
            accessibilityLabel={`${value} ${label}`}
            testID={testID}
            className="flex-1 gap-0.5 rounded-3xl p-4"
        >
            <Text variant="title">{value}</Text>
            <Text variant="meta">{label}</Text>
        </FactoryCard>
    );
}

function AccountRow({
    account,
    list,
    now,
    separated,
    onPress,
}: {
    readonly account: AccountUsage;
    readonly list: AccountsList;
    readonly now: number;
    readonly separated: boolean;
    readonly onPress: () => void;
}) {
    const [five, week] = meters(account, list.thresholds);
    const reset = resetLine(account, list.thresholds, now);
    const look = harnessLook(account.harness);
    const name =
        reset === null ? `${account.account}, ${account.harness}` : `${account.account}, ${account.harness}. ${reset}`;
    // Not one element for screen readers: its name opens the account, and each meter is a progress
    // bar of its own (Sol r1 on #249). The whole card stays a target for a finger.
    return (
        <TapCard
            onPress={onPress}
            bare
            separated={separated}
            testID={`capacity-account-${account.harness}-${account.account}`}
        >
            <View className="flex-row items-start gap-3">
                <ToneTile tone={look.tone} icon={look.icon} surface="card" size={ROW_TILE_PT} />
                <View className="min-w-0 flex-1 gap-1">
                    <View
                        accessible
                        accessibilityRole="button"
                        accessibilityLabel={name}
                        accessibilityHint="Opens its usage and what runs on it."
                        onAccessibilityTap={onPress}
                        className="flex-row items-baseline gap-2"
                    >
                        <Text variant="row-title" numberOfLines={1} className="min-w-0 flex-1">
                            {account.account}
                        </Text>
                        {reset === null ? null : <Text variant="meta">{reset}</Text>}
                    </View>
                    <View className="flex-row gap-4">
                        {fiveHourUnreported(account) ? (
                            <NoMeter label="5-hour" words={noFiveHour(account)} />
                        ) : (
                            <Meter
                                label="5-hour"
                                right={percent(five.pct)}
                                note={toneWord(five.tone, LIMIT_WORDS)}
                                pct={five.pct}
                                tone={five.tone}
                                words={meterWords(five)}
                            />
                        )}
                        <Meter
                            label="Weekly"
                            right={percent(week.pct)}
                            note={toneWord(week.tone, LIMIT_WORDS)}
                            pct={week.pct}
                            tone={week.tone}
                            words={meterWords(week)}
                        />
                    </View>
                </View>
            </View>
        </TapCard>
    );
}

/** C1's account tile, 36 pt (an 18 pt glyph). */
const ROW_TILE_PT = 36;

const DOT: Readonly<Record<ReturnType<typeof machineTone>, string>> = {
    ok: 'bg-tone-emerald',
    down: 'bg-destructive',
    unknown: 'bg-muted-foreground',
};

function MachineRow({
    machine,
    sessions,
    now,
    separated,
    onPress,
}: {
    readonly machine: Machine;
    readonly sessions: number | null;
    readonly now: number;
    readonly separated: boolean;
    readonly onPress: () => void;
}) {
    const name = machineName(machine);
    const line = machineRowLine(machine, sessions, now);
    // Board C1: its tile by kind (server or laptop, from the plugin's machines read; a rack when unknown), its name,
    // sessions and load, and a chevron to its page (C3).
    return (
        <TapRow
            onPress={onPress}
            label={`${name}. ${line}`}
            hint="Opens its load and gates."
            bare
            separated={separated}
            chevron
            testID={`capacity-machine-${machine.id}`}
        >
            <View className="flex-row items-center gap-3">
                <ToneTile tone="slate" icon={machineIcon(machine)} surface="card" size={ROW_TILE_PT} />
                <View className="min-w-0 flex-1 gap-0.5">
                    <Text variant="row-title" numberOfLines={1}>
                        {name}
                    </Text>
                    <View className="flex-row items-center gap-2">
                        <View className={cx('size-2 rounded-full', DOT[machineTone(machine)])} />
                        <Text variant="meta" numberOfLines={1} className="min-w-0 flex-1">
                            {line}
                        </Text>
                    </View>
                </View>
            </View>
        </TapRow>
    );
}

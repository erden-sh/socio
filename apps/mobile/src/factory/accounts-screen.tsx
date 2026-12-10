import type { ReactNode } from 'react';
import { View } from 'react-native';

import type { AccountUsage } from '../net/factory/accounts';
import type { Names } from '../net/factory/names';
import type { BrokerConnection } from '../net/factory/waiting';
import { Banner, Screen, Text, usePullToRefresh } from '../ui';

import { NO_ACCOUNTS, parkedLine, statusLine, windowLine } from './accounts-view';
import { useConnection } from './connection';
import { useAccounts } from './use-accounts';
import { useNames } from './use-resource';

// Accounts: usage per account and what is parked on it (`GET /api/accounts`). Names are the
// owner's aliases; no login or profile name reaches the phone.

const EDGES = ['right', 'bottom', 'left'] as const;

export function AccountsScreen({ header }: { readonly header?: ReactNode }) {
    const connection = useConnection();
    return connection === null ? (
        <Screen testID="accounts-screen" edges={EDGES} centered>
            {header}
            <Banner tone="info">Sign in to the factory to see your accounts.</Banner>
        </Screen>
    ) : (
        <ConnectedAccounts connection={connection} header={header} />
    );
}

function ConnectedAccounts({
    connection,
    header,
}: {
    readonly connection: BrokerConnection;
    readonly header?: ReactNode;
}) {
    const { state, refresh } = useAccounts(connection);
    // Parked tasks come as ids alone; Work's answers carry their names.
    const names = useNames(connection, ['work']);
    const refreshControl = usePullToRefresh(refresh);
    const list = state.kind === 'ready' ? state.list : state.kind === 'failed' ? state.list : null;
    return (
        <Screen testID="accounts-screen" edges={EDGES} refreshControl={refreshControl}>
            {header}
            {state.kind === 'failed' ? <Banner tone="error">{state.message}</Banner> : null}
            {state.kind === 'ready' && list?.accounts.length === 0 ? (
                <Text tone="muted" className="text-center">
                    {NO_ACCOUNTS}
                </Text>
            ) : null}
            {list?.accounts.map((account) => (
                <AccountCard
                    key={`${account.harness}:${account.account}`}
                    account={account}
                    names={names}
                    now={list.now}
                />
            ))}
        </Screen>
    );
}

function AccountCard({
    account,
    names,
    now,
}: {
    readonly account: AccountUsage;
    readonly names: Names;
    readonly now: number;
}) {
    return (
        <View className="gap-2 rounded-2xl border border-border bg-card p-4" testID={`account-${account.account}`}>
            <Text variant="row-title">{account.account}</Text>
            <Text variant="meta">
                {account.harness} · {statusLine(account)}
            </Text>
            <Text>{windowLine('5-hour', account.pct5h, account.resets5h, now)}</Text>
            <Text>{windowLine('Weekly', account.pct7d, account.resets7d, now)}</Text>
            {account.parked.map((parked) => (
                <Text key={parked.task} variant="meta">
                    {parkedLine(names.displayName('task', parked.task), parked.reason, parked.until, now)}
                </Text>
            ))}
        </View>
    );
}

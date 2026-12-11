import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { View } from 'react-native';

import { useNativeBar } from '../navigation/native-bar';
import type { BrokerConnection } from '../net/factory/waiting';
import { Banner, Screen, Text, usePullToRefresh } from '../ui';

import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { TapRow } from './phone-ui';
import {
    NO_SESSIONS,
    NO_SESSIONS_NEXT,
    type RowTone,
    rowLabel,
    rowTime,
    type SessionRow,
    sessionRows,
} from './sessions-view';
import { useSessions } from './use-sessions';
import { useWaiting } from './use-waiting';
import { useWork } from './use-work';

// Sessions (board S1): the broker's tasks and the owner's interactive sessions as one list, what
// needs you first. A task opens its chat (S2) over the tabs; an interactive session opens its last
// message and a reply. + at the top opens New session (N2's page sheet; its full form comes with that
// flow).

const EDGES = ['right', 'bottom', 'left'] as const;

const TONE: Readonly<Record<RowTone, 'primary' | 'destructive' | 'muted' | 'default'>> = {
    waiting: 'default',
    working: 'primary',
    failed: 'destructive',
    quiet: 'muted',
};

export function SessionsScreen() {
    const connection = useConnection();
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    useNativeBar({
        right: [
            {
                id: 'sessions-new',
                label: 'New session',
                symbol: 'plus',
                iconOnly: true,
                onPress: () => navigation.navigate('NewSession'),
            },
        ],
    });
    return connection === null ? (
        <Screen testID="sessions-screen" edges={EDGES} centered>
            <Banner tone="info">Sign in to the factory to see your sessions.</Banner>
        </Screen>
    ) : (
        <ConnectedSessions connection={connection} />
    );
}

function ConnectedSessions({ connection }: { readonly connection: BrokerConnection }) {
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    const work = useWork(connection);
    const sessions = useSessions(connection);
    const waiting = useWaiting(connection);
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([work.refresh(), sessions.refresh(), waiting.refresh()]);
    });
    const workList = work.state.kind === 'loading' ? null : work.state.list;
    const sessionList = sessions.state.kind === 'loading' ? null : sessions.state.list;
    const waitingList = waiting.state.kind === 'loading' ? null : waiting.state.list;
    const rows = sessionRows(workList?.tasks ?? null, sessionList?.sessions ?? null, waitingList);
    const now = workList?.now ?? sessionList?.now ?? Date.now();
    const problem = [work.state, sessions.state].find((state) => state.kind === 'failed');
    const loaded = work.state.kind !== 'loading' && sessions.state.kind !== 'loading';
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
        <Screen testID="sessions-screen" edges={EDGES} refreshControl={refreshControl}>
            {problem?.kind === 'failed' ? <Banner tone="error">{problem.message}</Banner> : null}
            {loaded && rows.length === 0 ? (
                <View className="items-center gap-1 py-10">
                    <Text weight="semibold">{NO_SESSIONS}</Text>
                    <Text tone="muted">{NO_SESSIONS_NEXT}</Text>
                </View>
            ) : null}
            {rows.map((row) => (
                <TapRow
                    key={row.key}
                    onPress={open(row)}
                    label={rowLabel(row, now)}
                    hint={row.target?.kind === 'session' ? 'Opens its last message and a reply.' : 'Opens the chat.'}
                    testID={`sessions-${row.key}`}
                >
                    <View className="flex-row items-center gap-2">
                        <Text variant="meta" numberOfLines={1} className="min-w-0 flex-1">
                            {row.who}
                        </Text>
                        <Text variant="meta">{rowTime(row, now)}</Text>
                    </View>
                    <Text variant="row-title" numberOfLines={1}>
                        {row.title}
                    </Text>
                    <Text variant="meta" weight="semibold" tone={TONE[row.tone]}>
                        {row.state}
                    </Text>
                    {row.preview === null ? null : (
                        <Text tone="muted" numberOfLines={2}>
                            {row.preview}
                        </Text>
                    )}
                </TapRow>
            ))}
        </Screen>
    );
}

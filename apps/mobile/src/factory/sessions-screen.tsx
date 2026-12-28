import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { type ReactNode, useState } from 'react';
import { View } from 'react-native';

import type { BrokerConnection } from '../net/factory/waiting';
import { cancelTask, type WorkTask } from '../net/factory/work';
import { useToneColor } from '../theme/native-colors';
import { Banner, RowSeparator, Screen, Text, usePullToRefresh } from '../ui';

import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { FilterHeading } from './filter-heading';
import { FactoryButton, TapRow } from './phone-ui';
import { SessionAvatar } from './session-avatar';
import {
    attentionNote,
    NO_SESSIONS,
    NO_SESSIONS_NEXT,
    type RowTone,
    rowLabel,
    rowTime,
    type SessionRow,
    sessionRows,
} from './sessions-view';
import { useTabRootBar } from './tab-bar';
import { NOTHING_SHOWN, SESSIONS_SHOW, type SessionsShow, showRows, type TabFilter } from './tab-bar-view';
import { useSessions } from './use-sessions';
import { useWaiting } from './use-waiting';
import { useWork } from './use-work';

// Sessions (board S1): the broker's tasks and the owner's interactive sessions as one list, what
// needs you first. A task opens its chat (S2) over the tabs; an interactive session opens its last
// message and a reply. + at the top opens New session (N2's page sheet; its full form comes with that
// flow).

const EDGES = ['right', 'bottom', 'left'] as const;

/** The dot beside each state, in its color; waiting's is the amber tone, set as a style (RowState). */
const DOT: Readonly<Record<RowTone, string>> = {
    waiting: 'size-2 shrink-0 rounded-full',
    working: 'size-2 shrink-0 rounded-full bg-primary',
    failed: 'size-2 shrink-0 rounded-full bg-destructive',
    quiet: 'size-2 shrink-0 rounded-full bg-muted-foreground',
};

const TONE: Readonly<Record<RowTone, 'primary' | 'destructive' | 'muted' | 'default'>> = {
    waiting: 'default',
    working: 'primary',
    failed: 'destructive',
    quiet: 'muted',
};

export function SessionsScreen() {
    const connection = useConnection();
    return connection === null ? <SignedOutSessions /> : <ConnectedSessions connection={connection} />;
}

/** The bar's ⊕ (board S1, N2): New session, a page sheet over the tabs. */
function useNewSession() {
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    return { id: 'sessions-new', label: 'New session', onPress: () => navigation.navigate('NewSession') };
}

function SignedOutSessions() {
    useTabRootBar({ add: useNewSession() });
    return (
        <Screen testID="sessions-screen" edges={EDGES} centered>
            <Banner tone="info">Sign in to the factory to see your sessions.</Banner>
        </Screen>
    );
}

function ConnectedSessions({ connection }: { readonly connection: BrokerConnection }) {
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    // The bar (board S1): the avatar, ⊕ and a filter by state over the rows already read.
    const [show, setShow] = useState<SessionsShow>('all');
    const filter: TabFilter<SessionsShow> = {
        id: 'sessions',
        label: 'Show',
        choices: SESSIONS_SHOW,
        value: show,
        onChange: setShow,
    };
    useTabRootBar({ add: useNewSession(), filter });
    const work = useWork(connection);
    const sessions = useSessions(connection);
    const waiting = useWaiting(connection);
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([work.refresh(), sessions.refresh(), waiting.refresh()]);
    });
    const workList = work.state.kind === 'loading' ? null : work.state.list;
    const sessionList = sessions.state.kind === 'loading' ? null : sessions.state.list;
    const waitingList = waiting.state.kind === 'loading' ? null : waiting.state.list;
    const allRows = sessionRows(workList?.tasks ?? null, sessionList?.sessions ?? null, waitingList);
    const rows = showRows(allRows, show);
    const now = workList?.now ?? sessionList?.now ?? Date.now();
    // Each list's own failure; and when what waits on you can't be read, the list says a task may wait.
    const attention = attentionNote(waiting.state);
    const loaded =
        work.state.kind !== 'loading' && sessions.state.kind !== 'loading' && waiting.state.kind !== 'loading';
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
            <FailureBanners states={[work.state, sessions.state, waiting.state]} />
            {attention === null ? null : <Banner tone="warning">{attention}</Banner>}
            {/* While a filter is on, the list says which and how many, with one tap back (socio-222). */}
            <FilterHeading filter={filter} shown={rows.length} testID="sessions-filter-on" />
            {allRows.length > 0 && rows.length === 0 ? (
                <Text tone="muted" testID="sessions-filtered-empty">
                    {NOTHING_SHOWN}
                </Text>
            ) : null}
            {loaded && allRows.length === 0 ? (
                <View className="items-center gap-1 py-10">
                    <Text weight="semibold">{NO_SESSIONS}</Text>
                    <Text tone="muted">{NO_SESSIONS_NEXT}</Text>
                </View>
            ) : null}
            {rows.length === 0 ? null : (
                // A plain list on the page, rows split by hairlines, no card each (board L2, S1).
                <View testID="sessions-list">
                    {rows.map((row, index) =>
                        row.stop === null ? (
                            <TapRow
                                key={row.key}
                                onPress={open(row)}
                                label={rowLabel(row, now)}
                                hint={
                                    row.target?.kind === 'session'
                                        ? 'Opens its last message and a reply.'
                                        : 'Opens the chat.'
                                }
                                bare
                                separated={index > 0}
                                inset={0}
                                testID={`sessions-${row.key}`}
                            >
                                <RowBody row={row} now={now} titleFirst avatar="screen" />
                            </TapRow>
                        ) : (
                            <StoppableRow
                                key={row.key}
                                row={row}
                                task={row.stop}
                                now={now}
                                separated={index > 0}
                                connection={connection}
                                done={work.refresh}
                            />
                        ),
                    )}
                </View>
            )}
        </Screen>
    );
}

/**
 * A Sessions row's inside: who and when, its title, its state and the last thing said (the Account, Machine and
 * Project pages show it too). `titleFirst` (the Sessions tab, board S1): the title leads with the time beside it and
 * no who line; the account and machine are on the session's page (S3), as the board has them.
 */
export function RowBody({
    row,
    now,
    titleFirst = false,
    avatar,
}: {
    readonly row: SessionRow;
    readonly now: number;
    readonly titleFirst?: boolean;
    /** Its avatar at the left (board S1, P4), on the page or a card; none without it (the Account and Machine pages). */
    readonly avatar?: 'screen' | 'card';
}): ReactNode {
    const body = <RowLines row={row} now={now} titleFirst={titleFirst} />;
    return avatar === undefined ? (
        body
    ) : (
        <View className="flex-row items-start gap-3">
            <SessionAvatar look={row.avatar} surface={avatar} testID={`sessions-${row.key}-avatar`} />
            <View className="min-w-0 flex-1 gap-1">{body}</View>
        </View>
    );
}

function RowLines({
    row,
    now,
    titleFirst,
}: {
    readonly row: SessionRow;
    readonly now: number;
    readonly titleFirst: boolean;
}): ReactNode {
    return (
        <>
            {titleFirst ? (
                <View className="flex-row items-center gap-2">
                    <Text variant="row-title" numberOfLines={1} className="min-w-0 flex-1">
                        {row.title}
                    </Text>
                    <Text variant="meta">{rowTime(row, now)}</Text>
                </View>
            ) : (
                <>
                    <View className="flex-row items-center gap-2">
                        <Text variant="meta" numberOfLines={1} className="min-w-0 flex-1">
                            {row.who}
                        </Text>
                        <Text variant="meta">{rowTime(row, now)}</Text>
                    </View>
                    <Text variant="row-title" numberOfLines={1}>
                        {row.title}
                    </Text>
                </>
            )}
            <RowState row={row} />
            {row.preview === null ? null : (
                <Text tone="muted" numberOfLines={2}>
                    {row.preview}
                </Text>
            )}
        </>
    );
}

/** The row's state in its color, after a dot of it (board S1): amber waiting, teal working, red failed, gray at rest. */
function RowState({ row }: { readonly row: SessionRow }) {
    const amber = useToneColor('amber');
    const waiting = row.tone === 'waiting';
    return (
        <View className="flex-row items-center gap-1.5 self-stretch" testID={`sessions-${row.key}-state`}>
            <View
                className={DOT[row.tone]}
                style={waiting ? { backgroundColor: amber } : undefined}
                accessibilityElementsHidden
                importantForAccessibility="no"
                testID={`sessions-${row.key}-dot`}
            />
            {/* The words wrap beside the fixed dot: a long reason at a large text size stays on the screen (Sol r1 on #481). */}
            <Text
                variant="meta"
                weight="semibold"
                tone={TONE[row.tone]}
                className="min-w-0 flex-1"
                style={waiting ? { color: amber } : undefined}
            >
                {row.state}
            </Text>
        </View>
    );
}

/** An open task whose chat the phone may not open: not a link, but Stop is still here (Work had it). */
function StoppableRow({
    row,
    task,
    now,
    separated,
    connection,
    done,
}: {
    readonly row: SessionRow;
    readonly task: WorkTask;
    readonly now: number;
    readonly separated: boolean;
    readonly connection: BrokerConnection;
    readonly done: () => Promise<void>;
}) {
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
    return (
        <View className="gap-1 py-3" testID={`sessions-${row.key}`}>
            {separated ? <RowSeparator inset={0} /> : null}
            <RowBody row={row} now={now} titleFirst avatar="screen" />
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <View className="flex-row justify-end">
                <FactoryButton
                    label="Stop"
                    variant="destructive"
                    busy={busy}
                    accessibilityHint={`Stops ${row.title}.`}
                    onPress={() => void stop()}
                />
            </View>
        </View>
    );
}

import { useState } from 'react';
import { View } from 'react-native';

import {
    acknowledgeResult,
    answerQuestion,
    type BrokerConnection,
    decideApproval,
    type WaitingItem,
} from '../net/factory/waiting';
import { Banner, Button, Field, Screen, Text, usePullToRefresh } from '../ui';

import { currentConnection } from './connection';
import { useWaiting } from './use-waiting';
import { ago, groupWaiting, NOTHING_WAITING, SIGN_IN_NEEDED, sourceLine, timeLeft } from './waiting-view';

// Waiting on you: questions, approvals and finished work across every session and account. Reply,
// approve or deny, or dismiss. The list is the broker's (`GET /api/waiting`); each action is one
// POST, and the list is read again after it. No model runs here.

const EDGES = ['right', 'bottom', 'left'] as const;

export function WaitingScreen() {
    const connection = currentConnection();
    return connection === null ? (
        <Screen testID="waiting-screen" edges={EDGES} centered>
            <Banner tone="info">{SIGN_IN_NEEDED}</Banner>
        </Screen>
    ) : (
        <ConnectedWaiting connection={connection} />
    );
}

function ConnectedWaiting({ connection }: { readonly connection: BrokerConnection }) {
    const { state, refresh } = useWaiting(connection);
    const refreshControl = usePullToRefresh(refresh);
    const list = state.kind === 'ready' ? state.list : state.kind === 'failed' ? state.list : null;
    const groups = list === null ? [] : groupWaiting(list);
    return (
        <Screen testID="waiting-screen" edges={EDGES} refreshControl={refreshControl}>
            {state.kind === 'failed' ? <Banner tone="error">{state.message}</Banner> : null}
            {state.kind === 'ready' && groups.length === 0 ? (
                <Text tone="muted" className="text-center">
                    {NOTHING_WAITING}
                </Text>
            ) : null}
            {groups.map((group) => (
                <View key={group.kind} className="gap-3">
                    <Text variant="section">{group.title}</Text>
                    {group.items.map((item) => (
                        <WaitingCard
                            key={`${item.type}:${item.task}:${item.type === 'approval' ? item.id : item.type === 'question' ? item.question : item.rev}`}
                            item={item}
                            now={list?.now ?? Date.now()}
                            connection={connection}
                            done={refresh}
                        />
                    ))}
                </View>
            ))}
        </Screen>
    );
}

function WaitingCard({
    item,
    now,
    connection,
    done,
}: {
    readonly item: WaitingItem;
    readonly now: number;
    readonly connection: BrokerConnection;
    readonly done: () => Promise<void>;
}) {
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [reply, setReply] = useState('');
    // One action at a time; a failure keeps the draft and says why, and the list is read again either way.
    const run = async (action: () => Promise<void>, onDone?: () => void) => {
        setBusy(true);
        setProblem(null);
        const failure = await action().then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        if (failure === null) {
            onDone?.();
        } else {
            setProblem(failure);
        }
        setBusy(false);
        await done();
    };
    const left = item.type === 'approval' ? timeLeft(item.expiresIn) : null;
    return (
        <View
            className="gap-2 rounded-2xl border border-border bg-card p-4"
            testID={`waiting-${item.type}-${item.task}`}
        >
            <Text variant="row-title">{item.goal}</Text>
            <Text variant="meta">
                {[sourceLine(item), item.task, ago(item.at, now), ...(left === null ? [] : [left])].join(' · ')}
            </Text>
            {item.type === 'result' && item.state === 'failed' ? (
                <Text tone="destructive" variant="meta">
                    Failed
                </Text>
            ) : null}
            <Text>{item.text}</Text>
            {item.more ? (
                <Text variant="meta">
                    {item.type === 'approval'
                        ? 'This request is too long to show here, so it can only be denied for now.'
                        : 'This is clipped; the rest is not shown here yet.'}
                </Text>
            ) : null}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            {item.type === 'approval' ? (
                <View className="flex-row gap-2">
                    <Button
                        label="Approve"
                        icon="circle-check"
                        busy={busy}
                        disabled={item.more}
                        onPress={() => void run(() => decideApproval(connection, item, 'allow'))}
                    />
                    <Button
                        label="Deny"
                        variant="destructive"
                        disabled={busy}
                        onPress={() => void run(() => decideApproval(connection, item, 'deny'))}
                    />
                </View>
            ) : null}
            {item.type === 'question' ? (
                <>
                    <Field label="Your reply" value={reply} onChangeText={setReply} multiline editable={!busy} />
                    <Button
                        label="Send reply"
                        busy={busy}
                        disabled={reply.trim() === ''}
                        onPress={() =>
                            void run(
                                () => answerQuestion(connection, item, reply.trim()),
                                () => setReply(''),
                            )
                        }
                    />
                </>
            ) : null}
            {item.type === 'result' ? (
                <Button
                    label="Dismiss"
                    variant="secondary"
                    busy={busy}
                    onPress={() => void run(() => acknowledgeResult(connection, item))}
                />
            ) : null}
        </View>
    );
}

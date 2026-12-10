import { type ReactNode, useEffect, useState } from 'react';
import { View } from 'react-native';

import {
    acknowledgeResult,
    answerQuestion,
    type BrokerConnection,
    type ApprovalDetail,
    decideApproval,
    loadApprovalDetail,
    type WaitingItem,
} from '../net/factory/waiting';
import { Banner, Screen, Text, usePullToRefresh } from '../ui';

import { useConnection } from './connection';
import { FactoryButton, FactoryField, WideBox } from './phone-ui';
import { useWaiting } from './use-waiting';
import { groupWaiting, metaLine, NOTHING_WAITING, SIGN_IN_NEEDED, timeLeft } from './waiting-view';

// Waiting on you: questions, approvals and finished work across every session and account. Reply,
// approve or deny, or dismiss. The list is the broker's (`GET /api/waiting`); each action is one
// POST, and the list is read again after it. No model runs here.

const EDGES = ['right', 'bottom', 'left'] as const;

export function WaitingScreen({ header }: { readonly header?: ReactNode }) {
    const connection = useConnection();
    return connection === null ? (
        <Screen testID="waiting-screen" edges={EDGES} centered>
            {header}
            <Banner tone="info">{SIGN_IN_NEEDED}</Banner>
        </Screen>
    ) : (
        <ConnectedWaiting connection={connection} header={header} />
    );
}

function ConnectedWaiting({
    connection,
    header,
}: {
    readonly connection: BrokerConnection;
    readonly header?: ReactNode;
}) {
    const { state, refresh } = useWaiting(connection);
    const refreshControl = usePullToRefresh(refresh);
    const list = state.kind === 'ready' ? state.list : state.kind === 'failed' ? state.list : null;
    const groups = list === null ? [] : groupWaiting(list);
    return (
        <Screen testID="waiting-screen" edges={EDGES} refreshControl={refreshControl}>
            {header}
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
    const detail = useApprovalDetail(connection, item);
    const left = item.type === 'approval' ? timeLeft(item.expiresIn) : null;
    return (
        <View
            className="gap-2 rounded-2xl border border-border bg-card p-4"
            testID={`waiting-${item.type}-${item.task}`}
        >
            <Text variant="row-title">{item.goal}</Text>
            <Text variant="meta">{metaLine(item, now, left)}</Text>
            {item.type === 'result' && item.state === 'failed' ? (
                <Text tone="destructive" variant="meta">
                    Failed
                </Text>
            ) : null}
            {detail.kind === 'ready' ? (
                <>
                    <Text variant="meta">Folder</Text>
                    <WideBox>
                        <Text mono>{detail.detail.cwd}</Text>
                    </WideBox>
                    <Text variant="meta">{detail.detail.tool}</Text>
                    <WideBox>
                        <Text mono>{detail.detail.input}</Text>
                    </WideBox>
                </>
            ) : (
                <Text>{item.text}</Text>
            )}
            {detail.kind === 'failed' ? (
                <Text tone="destructive" variant="meta">
                    The full request could not be loaded, so it can only be denied. {detail.message}
                </Text>
            ) : null}
            {item.more && item.type !== 'approval' ? (
                <Text variant="meta">This is clipped; the rest is not shown here yet.</Text>
            ) : null}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            {item.type === 'approval' ? (
                <View className="flex-row gap-2">
                    <FactoryButton
                        label="Approve"
                        icon="circle-check"
                        busy={busy}
                        disabled={detail.kind !== 'ready'}
                        onPress={() => void run(() => decideApproval(connection, item, 'allow'))}
                    />
                    <FactoryButton
                        label="Deny"
                        variant="destructive"
                        disabled={busy}
                        onPress={() => void run(() => decideApproval(connection, item, 'deny'))}
                    />
                </View>
            ) : null}
            {item.type === 'question' ? (
                <>
                    <FactoryField label="Your reply" value={reply} onChangeText={setReply} multiline editable={!busy} />
                    <FactoryButton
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
                <FactoryButton
                    label="Dismiss"
                    variant="secondary"
                    busy={busy}
                    onPress={() => void run(() => acknowledgeResult(connection, item))}
                />
            ) : null}
        </View>
    );
}

type DetailState =
    | { readonly kind: 'none' }
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly detail: ApprovalDetail }
    | { readonly kind: 'failed'; readonly message: string };

/** An approval's whole request and folder, read before it can be approved; other items have none. */
function useApprovalDetail(connection: BrokerConnection, item: WaitingItem): DetailState {
    const id = item.type === 'approval' ? item.id : null;
    const [state, setState] = useState<DetailState>(id === null ? { kind: 'none' } : { kind: 'loading' });
    useEffect(() => {
        if (id === null) {
            return;
        }
        const abort = new AbortController();
        loadApprovalDetail(connection, id, abort.signal).then(
            (detail) => setState({ kind: 'ready', detail }),
            (error: unknown) => {
                if (!abort.signal.aborted) {
                    setState({ kind: 'failed', message: error instanceof Error ? error.message : '' });
                }
            },
        );
        return () => abort.abort();
    }, [connection, id]);
    return state;
}

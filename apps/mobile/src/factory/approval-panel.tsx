import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { type ApprovalDetail, type BrokerConnection, decideApproval, loadApprovalDetail } from '../net/factory/waiting';
import { Banner, Text } from '../ui';

import { FactoryButton, WideBox } from './phone-ui';

// One pending approval with its whole request and folder, for the chat (the Waiting list has its own
// card). Approve stays off until the full request has loaded, so nothing is approved half seen; if it
// cannot load, the request can only be denied.

type State =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly detail: ApprovalDetail }
    | { readonly kind: 'failed'; readonly message: string };

export function ApprovalPanel({
    connection,
    id,
    done,
}: {
    readonly connection: BrokerConnection;
    readonly id: number;
    readonly done: () => Promise<void>;
}) {
    const [state, setState] = useState<State>({ kind: 'loading' });
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    useEffect(() => {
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
    const decide = async (decision: 'allow' | 'deny') => {
        setBusy(true);
        setProblem(null);
        const failure = await decideApproval(connection, { id }, decision).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        setProblem(failure);
        setBusy(false);
        await done();
    };
    return (
        <View className="gap-2 rounded-2xl border border-border bg-card p-4" testID={`approval-${id}`}>
            <Text variant="row-title">Approval needed</Text>
            {state.kind === 'ready' ? (
                <>
                    <Text variant="meta">Folder</Text>
                    <WideBox>
                        <Text mono>{state.detail.cwd}</Text>
                    </WideBox>
                    <Text variant="meta">{state.detail.tool}</Text>
                    <WideBox>
                        <Text mono>{state.detail.input}</Text>
                    </WideBox>
                </>
            ) : null}
            {state.kind === 'failed' ? (
                <Text tone="destructive" variant="meta">
                    The full request could not be loaded, so it can only be denied. {state.message}
                </Text>
            ) : null}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <View className="flex-row gap-2">
                <FactoryButton
                    label="Approve"
                    icon="circle-check"
                    busy={busy}
                    disabled={state.kind !== 'ready'}
                    onPress={() => void decide('allow')}
                />
                <FactoryButton label="Deny" variant="destructive" disabled={busy} onPress={() => void decide('deny')} />
            </View>
        </View>
    );
}

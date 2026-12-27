import { useState } from 'react';

import { type BrokerConnection, decideApproval } from '../net/factory/waiting';
import { Banner, Text } from '../ui';

import { DetailFailure, useApprovalDetail } from './approval-detail';
import { DecideButtons } from './decide-buttons';
import { FactoryCard } from './phone-ui';
import { RequestDetail } from './request-summary';
import { taskRequest } from './request-view';

// One pending approval with its whole request and folder, for the chat (the Waiting list has its own
// card). Approve stays off until the full request has loaded, so nothing is approved half seen; if it
// cannot load, the request can only be denied.

export function ApprovalPanel({
    connection,
    id,
    done,
}: {
    readonly connection: BrokerConnection;
    readonly id: number;
    readonly done: () => Promise<void>;
}) {
    const { detail: state, retry } = useApprovalDetail(connection, id);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const decide = async (decision: 'allow' | 'deny', reason: string) => {
        setBusy(true);
        setProblem(null);
        const failure = await decideApproval(connection, { id }, decision, reason).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        setProblem(failure);
        setBusy(false);
        await done();
    };
    return (
        <FactoryCard className="gap-2 rounded-2xl p-4" testID={`approval-${id}`}>
            <Text variant="row-title">Approval needed</Text>
            {state.kind === 'ready' ? (
                <RequestDetail
                    view={taskRequest('', state.detail)}
                    cwd={state.detail.cwd}
                    testID={`approval-${id}-request`}
                />
            ) : null}
            <DetailFailure detail={state} retry={retry} testID={`approval-${id}-detail-failure`} />
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <DecideButtons
                busy={busy}
                canApprove={state.kind === 'ready'}
                onDecide={(decision, reason) => void decide(decision, reason)}
                testID={`approval-${id}-decide`}
            />
        </FactoryCard>
    );
}

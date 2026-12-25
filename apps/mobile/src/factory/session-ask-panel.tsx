import { useState } from 'react';
import { View } from 'react-native';

import {
    ANSWERED_ON_PHONE,
    type ApprovalAnswers,
    type BrokerConnection,
    decideApproval,
    type SessionApproval,
} from '../net/factory/waiting';
import { Banner, Text } from '../ui';

import { sessionAskKind } from './inbox-view';
import { FactoryButton } from './phone-ui';
import { DECLINED_ON_PHONE, FormBody, PermissionBody, QuestionBody } from './session-ask-sheet';
import { ago } from './waiting-view';

// A request the session waits on, at the end of its transcript (board S2's "Needs your approval"
// card): a permission with Deny and Approve and their reason, a question with its choices, or a form
// to fill in and send (or, with a field the phone can't fill in, to fill in at the terminal), each one
// declinable. The same bodies as the Inbox's sheet; here the card stays, and the transcript and the
// waiting list are read again after the answer, which takes the card away.

export const NEEDS_APPROVAL = 'Needs your approval';
export const NEEDS_ANSWER = 'Needs your answer';
/** Under a request the broker took, until the waiting list drops it. */
export const ASK_SENT = 'Sent. The session takes it from here.';

/** The requests the waiting list holds for one session, oldest first, as the session asked them. */
export function asksFor(asks: readonly SessionApproval[] | null, session: string): readonly SessionApproval[] {
    return (asks ?? []).filter((item) => item.session === session).sort((a, b) => a.at - b.at);
}

export function SessionAskPanel({
    connection,
    item,
    now,
    done,
}: {
    readonly connection: BrokerConnection;
    readonly item: SessionApproval;
    readonly now: number;
    readonly done: () => Promise<void>;
}) {
    const [busy, setBusy] = useState(false);
    // Once the broker took an answer the card takes no other, even while (or if) the list's read fails.
    const [sent, setSent] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const kind = sessionAskKind(item);
    const decide = async (decision: 'allow' | 'deny', reason: string, answers?: ApprovalAnswers) => {
        if (busy || sent) {
            return;
        }
        setBusy(true);
        setProblem(null);
        const failure = await decideApproval(connection, item, decision, reason, answers).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        setProblem(failure);
        setSent(failure === null);
        // The controls stay off until the transcript and the list are read again.
        await done();
        setBusy(false);
    };
    const off = busy || sent;
    return (
        <View
            // Amber, as the board's request card (L3, S2): amber at 12 % over the page (#fff3e0 on white,
            // about #372b1a on Dark) with an amber ring at a quarter, the web's own tone tokens.
            className="gap-3 rounded-3xl border border-tone-amber/25 bg-tone-amber-tint p-4"
            testID={`live-session-ask-${item.id}`}
        >
            <View className="flex-row items-baseline gap-2">
                <Text weight="semibold" className="flex-1">
                    {kind === 'permission' ? NEEDS_APPROVAL : NEEDS_ANSWER}
                </Text>
                <Text variant="footnote" tone="muted">
                    {ago(item.at, now)}
                </Text>
            </View>
            {kind === 'permission' ? (
                <PermissionBody
                    connection={connection}
                    item={item}
                    busy={off}
                    decide={(decision, reason) => void decide(decision, reason)}
                />
            ) : null}
            {kind === 'question' ? (
                <QuestionBody
                    questions={item.questions ?? []}
                    busy={off}
                    answer={(answers) => void decide('allow', ANSWERED_ON_PHONE, answers)}
                />
            ) : null}
            {kind === 'form' && item.form !== null ? (
                <FormBody
                    form={item.form}
                    busy={off}
                    send={(content) => void decide('allow', ANSWERED_ON_PHONE, content)}
                />
            ) : null}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            {sent ? <Text tone="muted">{ASK_SENT}</Text> : null}
            {kind === 'permission' ? null : (
                <FactoryButton
                    label="Decline"
                    variant="ghost"
                    disabled={off}
                    onPress={() => void decide('deny', DECLINED_ON_PHONE)}
                    testID={`live-session-ask-${item.id}-decline`}
                />
            )}
        </View>
    );
}

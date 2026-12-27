import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useState } from 'react';

import {
    acknowledgeSession,
    ANSWERED_ON_PHONE,
    type ApprovalAnswers,
    type BrokerConnection,
    decideApproval,
    type SessionApproval,
    type WaitingSession,
} from '../net/factory/waiting';
import { Banner, Text } from '../ui';

import { AnswerElsewhere } from './answer-elsewhere';
import type { FactoryStack } from './chat-screen';
import { sessionAskKind, sessionAskWord, sessionStateWord } from './inbox-view';
import { FactoryButton, FactoryCard } from './phone-ui';
import { fromWords } from './profile-words';
import { DECLINED_ON_PHONE, FormBody, PermissionBody, QuestionBody } from './session-ask-sheet';
import { rowTitle, sessionAskTitle } from './sessions-view';
import { ago } from './waiting-view';

/** The Waiting page's section for interactive sessions' requests (Android's one-page home). */
export const SESSION_REQUESTS_TITLE = 'Sessions asking';

/** The Waiting page's section for interactive sessions that are waiting on you with nothing to answer here. */
export const WAITING_SESSIONS_TITLE = 'Sessions waiting';

/**
 * An interactive session's permission, question or form on Android's one-page home (factory-317):
 * the same request, choices and form as the iOS Inbox's sheet (session-ask-sheet.tsx), drawn in place
 * because the one-page home has no sheets. The answer is one POST; the list is read again after it.
 */
export function WaitingSessionCard({
    item,
    now,
    connection,
    done,
}: {
    readonly item: SessionApproval;
    readonly now: number;
    readonly connection: BrokerConnection;
    readonly done: () => Promise<void>;
}) {
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const decide = async (decision: 'allow' | 'deny', reason: string, answers?: ApprovalAnswers) => {
        setBusy(true);
        setProblem(null);
        const failure = await decideApproval(connection, item, decision, reason, answers).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        setProblem(failure);
        setBusy(false);
        await done();
    };
    const kind = sessionAskKind(item);
    return (
        <FactoryCard className="gap-3 rounded-2xl p-4" testID={`waiting-session-ask-${item.id}`}>
            <Text variant="row-title">{sessionAskTitle(item)}</Text>
            <Text variant="meta">
                {[sessionAskWord(item), fromWords(item.account, item.label), ago(item.at, now)]
                    .filter((part) => part !== null)
                    .join(' · ')}
            </Text>
            {kind === 'permission' ? (
                <PermissionBody
                    connection={connection}
                    item={item}
                    busy={busy}
                    decide={(decision, reason) => void decide(decision, reason)}
                    decideTestID={`waiting-session-ask-${item.id}-decide`}
                />
            ) : null}
            {kind === 'question' ? (
                <QuestionBody
                    questions={item.questions ?? []}
                    busy={busy}
                    answer={(answers) => void decide('allow', ANSWERED_ON_PHONE, answers)}
                />
            ) : null}
            {kind === 'form' && item.form !== null ? (
                <FormBody
                    form={item.form}
                    busy={busy}
                    send={(content) => void decide('allow', ANSWERED_ON_PHONE, content)}
                />
            ) : null}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            {kind === 'permission' ? null : (
                <FactoryButton
                    label="Decline"
                    variant="ghost"
                    disabled={busy}
                    onPress={() => void decide('deny', DECLINED_ON_PHONE)}
                    testID={`waiting-session-ask-${item.id}-decline`}
                />
            )}
            <FactoryButton
                label="Open session"
                variant="ghost"
                icon="messages-square"
                onPress={() => navigation.navigate('LiveSession', { id: item.session })}
                testID={`waiting-session-ask-${item.id}-open`}
            />
        </FactoryCard>
    );
}

/**
 * An interactive session waiting on you on Android's one-page home (factory-334): its state and last
 * message, as on the iOS Inbox's card, with Got it (`POST /api/session-ack`, which holds it off the list
 * until its state changes) and Open session, since this page has no Sessions tab to reply from.
 */
export function WaitingSessionStateCard({
    item,
    now,
    connection,
    done,
}: {
    readonly item: WaitingSession;
    readonly now: number;
    readonly connection: BrokerConnection;
    readonly done: () => Promise<void>;
}) {
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const acknowledge = async () => {
        setBusy(true);
        setProblem(null);
        const failure = await acknowledgeSession(connection, item).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        setProblem(failure);
        setBusy(false);
        await done();
    };
    const id = `waiting-session-${item.session}`;
    return (
        <FactoryCard className="gap-3 rounded-2xl p-4" testID={id}>
            <Text variant="row-title">{rowTitle(item.name, item.text === '' ? null : item.text, item.label)}</Text>
            <Text variant="meta">
                {[sessionStateWord(item), fromWords(item.account, item.label), ago(item.at, now)]
                    .filter((part) => part !== null)
                    .join(' · ')}
            </Text>
            {item.text === '' ? null : <Text numberOfLines={4}>{item.text}</Text>}
            <AnswerElsewhere session={item} testID={`${id}-elsewhere`} />
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <FactoryButton
                label="Got it"
                variant="ghost"
                busy={busy}
                accessibilityHint={`Session ${item.name}: ${item.text}`}
                onPress={() => void acknowledge()}
                testID={`${id}-ack`}
            />
            <FactoryButton
                label="Open session"
                variant="ghost"
                icon="messages-square"
                onPress={() => navigation.navigate('LiveSession', { id: item.session })}
                testID={`${id}-open`}
            />
        </FactoryCard>
    );
}

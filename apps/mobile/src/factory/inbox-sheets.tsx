import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { useState } from 'react';

import {
    answerQuestion,
    type BrokerConnection,
    decideApproval,
    type WaitingApproval,
    type WaitingQuestion,
} from '../net/factory/waiting';
import { Banner, Text } from '../ui';

import { DetailFailure, useApprovalDetail } from './approval-detail';
import { useConnection } from './connection';
import { DecideButtons } from './decide-buttons';
import type { InboxStack } from './inbox-screen';
import { ANSWERED, type Closable, findApproval, findQuestion, sheetSubtitle, submitThenClose } from './inbox-view';
import { FactoryButton, FactoryCard, FactoryField } from './phone-ui';
import { fromTitle, fromWords } from './profile-words';
import { CHOICE_PLACEHOLDER } from './question-panel';
import { RequestDetail, RequestSummary } from './request-summary';
import { taskRequest } from './request-view';
import { SheetBody, SheetHead } from './sheet-parts';
import { useWaiting } from './use-waiting';
import { SIGN_IN_NEEDED } from './waiting-view';

// The Inbox's two sheets (board I2 and I3), each a form sheet at the medium height over the list, in
// the Inbox tab's own stack. Each finds its item in the live list, so a sheet whose item was answered
// elsewhere says so instead of acting on it. Answering or deciding closes the sheet; the list reads
// again. Open session pushes the session in this tab (I4).

type AnswerProps = NativeStackScreenProps<InboxStack, 'InboxAnswer'>;
type ApprovalProps = NativeStackScreenProps<InboxStack, 'InboxApproval'>;
// A screen gets its route as a prop, never its navigation (React Navigation 8): that comes from the hook.
type SheetNavigation = NativeStackNavigationProp<InboxStack>;

/** One action at a time: a failure keeps the draft and says why; success closes the sheet if it still shows. */
export function useAction(sheet: Closable) {
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const run = async (action: () => Promise<void>, after: () => void) => {
        setBusy(true);
        setProblem(null);
        const failure = await submitThenClose(action, sheet, after);
        setBusy(false);
        setProblem(failure);
    };
    return { busy, problem, run };
}

export function AnswerSheet({ route }: Pick<AnswerProps, 'route'>) {
    const connection = useConnection();
    if (connection === null) {
        return (
            <SheetBody testID="inbox-answer">
                <Banner tone="info">{SIGN_IN_NEEDED}</Banner>
            </SheetBody>
        );
    }
    return <ConnectedAnswer connection={connection} route={route} />;
}

function ConnectedAnswer({
    connection,
    route,
}: Pick<AnswerProps, 'route'> & { readonly connection: BrokerConnection }) {
    const navigation = useNavigation<SheetNavigation>();
    const { state, refresh } = useWaiting(connection);
    const list = state.kind === 'loading' ? null : state.list;
    const item = findQuestion(list, route.params.task, route.params.question);
    const [reply, setReply] = useState('');
    const { busy, problem, run } = useAction(navigation);
    if (list !== null && item === null) {
        return (
            <SheetBody testID="inbox-answer">
                <Text tone="muted" className="text-center">
                    {ANSWERED}
                </Text>
                <FactoryButton label="Close" variant="secondary" onPress={() => navigation.goBack()} />
            </SheetBody>
        );
    }
    if (item === null) {
        return <SheetBody testID="inbox-answer">{null}</SheetBody>;
    }
    const send = (text: string) =>
        void run(
            () => answerQuestion(connection, item, text),
            () => void refresh(),
        );
    return (
        <SheetBody testID="inbox-answer">
            <SheetHead
                title={fromTitle(item.account, item.label)}
                subtitle={sheetSubtitle(item, list?.now ?? Date.now())}
            />
            <Text variant="title3" weight="semibold">
                {item.text}
            </Text>
            {item.more ? <Text variant="meta">The question is longer; open the session to read it all.</Text> : null}
            {item.choices.map((choice, index) => (
                <FactoryButton
                    key={choice.label}
                    label={choice.label}
                    variant={index === 0 ? 'primary' : 'secondary'}
                    disabled={busy}
                    accessibilityHint={`Answers: ${choice.text}`}
                    onPress={() => send(choice.text)}
                    testID={`inbox-answer-choice-${index}`}
                />
            ))}
            <FactoryField
                label="Your answer"
                placeholder={item.choices.length === 0 ? 'Write an answer…' : CHOICE_PLACEHOLDER}
                value={reply}
                onChangeText={setReply}
                multiline
                editable={!busy}
            />
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <FactoryButton
                label="Send answer"
                busy={busy}
                disabled={reply.trim() === ''}
                onPress={() => send(reply.trim())}
            />
            {item.chat ? <OpenSession item={item} /> : null}
        </SheetBody>
    );
}

function OpenSession({ item }: { readonly item: WaitingQuestion | WaitingApproval }) {
    const navigation = useNavigation<SheetNavigation>();
    return (
        <FactoryButton
            label="Open session"
            variant="ghost"
            icon="messages-square"
            onPress={() => {
                // The session replaces the sheet, pushed in this tab: Back returns to the Inbox.
                navigation.goBack();
                navigation.navigate('InboxSession', { task: item.task });
            }}
        />
    );
}

export function ApprovalSheet({ route }: Pick<ApprovalProps, 'route'>) {
    const connection = useConnection();
    if (connection === null) {
        return (
            <SheetBody testID="inbox-approval">
                <Banner tone="info">{SIGN_IN_NEEDED}</Banner>
            </SheetBody>
        );
    }
    return <ConnectedApproval connection={connection} route={route} />;
}

function ConnectedApproval({
    connection,
    route,
}: Pick<ApprovalProps, 'route'> & { readonly connection: BrokerConnection }) {
    const navigation = useNavigation<SheetNavigation>();
    const { state, refresh } = useWaiting(connection);
    const list = state.kind === 'loading' ? null : state.list;
    const item = findApproval(list, route.params.id);
    const { detail, retry } = useApprovalDetail(connection, route.params.id);
    const { busy, problem, run } = useAction(navigation);
    if (list !== null && item === null) {
        return (
            <SheetBody testID="inbox-approval">
                <Text tone="muted" className="text-center">
                    {ANSWERED}
                </Text>
                <FactoryButton label="Close" variant="secondary" onPress={() => navigation.goBack()} />
            </SheetBody>
        );
    }
    if (item === null) {
        return <SheetBody testID="inbox-approval">{null}</SheetBody>;
    }
    const decide = (decision: 'allow' | 'deny', reason: string) =>
        void run(
            () => decideApproval(connection, item, decision, reason),
            () => void refresh(),
        );
    const now = list?.now ?? Date.now();
    return (
        <SheetBody testID="inbox-approval">
            <SheetHead
                title={detail.kind === 'ready' ? `Approve ${detail.detail.tool}?` : 'Approve?'}
                subtitle={[fromWords(item.account, item.label), sheetSubtitle(item, now)]
                    .filter((part) => part !== null)
                    .join(' · ')}
            />
            {detail.kind === 'ready' ? (
                <FactoryCard className="gap-2 rounded-3xl p-4">
                    <RequestDetail
                        view={taskRequest(item.text, detail.detail)}
                        cwd={detail.detail.cwd}
                        testID="inbox-approval-request"
                    />
                </FactoryCard>
            ) : (
                <RequestSummary view={taskRequest(item.text, null)} testID="inbox-approval-request" />
            )}
            <DetailFailure detail={detail} retry={retry} />
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <DecideButtons
                busy={busy}
                canApprove={detail.kind === 'ready'}
                start={route.params.approve === true ? 'allow' : null}
                onDecide={decide}
                testID="inbox-approval-decide"
            />
            {item.chat ? <OpenSession item={item} /> : null}
        </SheetBody>
    );
}

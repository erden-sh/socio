import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
    answerQuestion,
    type ApprovalDetail,
    type BrokerConnection,
    decideApproval,
    loadApprovalDetail,
    type WaitingApproval,
    type WaitingQuestion,
} from '../net/factory/waiting';
import { Banner, Text } from '../ui';
import { keyboardScroll } from '../ui/keyboard-scroll';

import { useConnection } from './connection';
import type { InboxStack } from './inbox-screen';
import { ANSWERED, type Closable, findApproval, findQuestion, sheetSubtitle, submitThenClose } from './inbox-view';
import { FactoryButton, FactoryField, WideBox } from './phone-ui';
import { useWaiting } from './use-waiting';
import { SIGN_IN_NEEDED, timeLeft } from './waiting-view';

// The Inbox's two sheets (board I2 and I3), each a form sheet at the medium height over the list, in
// the Inbox tab's own stack. Each finds its item in the live list, so a sheet whose item was answered
// elsewhere says so instead of acting on it. Answering or deciding closes the sheet; the list reads
// again. Open session pushes the session in this tab (I4).

type AnswerProps = NativeStackScreenProps<InboxStack, 'InboxAnswer'>;
type ApprovalProps = NativeStackScreenProps<InboxStack, 'InboxApproval'>;
// A screen gets its route as a prop, never its navigation (React Navigation 8): that comes from the hook.
type SheetNavigation = NativeStackNavigationProp<InboxStack>;

/** One action at a time: a failure keeps the draft and says why; success closes the sheet if it still shows. */
function useAction(sheet: Closable) {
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

function SheetBody({ children, testID }: { readonly children: React.ReactNode; readonly testID: string }) {
    const insets = useSafeAreaInsets();
    return (
        <ScrollView
            testID={testID}
            className="bg-sheet"
            contentContainerClassName="gap-4 px-5 pt-6"
            contentContainerStyle={{ paddingBottom: 16 + insets.bottom }}
            // The answer field and the actions below it stay above the keyboard (as route-sheet.tsx).
            automaticallyAdjustKeyboardInsets
            {...keyboardScroll(Platform.OS)}
        >
            {children}
        </ScrollView>
    );
}

function SheetHead({ title, subtitle }: { readonly title: string; readonly subtitle: string }) {
    return (
        <View className="items-center gap-0.5">
            <Text variant="headline" numberOfLines={1}>
                {title}
            </Text>
            <Text variant="footnote" tone="muted">
                {subtitle}
            </Text>
        </View>
    );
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
            <SheetHead title={item.label} subtitle={sheetSubtitle(item, list?.now ?? Date.now())} />
            <Text variant="title3" weight="semibold">
                {item.text}
            </Text>
            {item.more ? <Text variant="meta">The question is longer; open the session to read it all.</Text> : null}
            <FactoryField
                label="Your answer"
                placeholder="Write an answer…"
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

type DetailState =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly detail: ApprovalDetail }
    | { readonly kind: 'failed'; readonly message: string };

function useApprovalDetail(connection: BrokerConnection, id: number): DetailState {
    const [state, setState] = useState<DetailState>({ kind: 'loading' });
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
    return state;
}

function ConnectedApproval({
    connection,
    route,
}: Pick<ApprovalProps, 'route'> & { readonly connection: BrokerConnection }) {
    const navigation = useNavigation<SheetNavigation>();
    const { state, refresh } = useWaiting(connection);
    const list = state.kind === 'loading' ? null : state.list;
    const item = findApproval(list, route.params.id);
    const detail = useApprovalDetail(connection, route.params.id);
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
    const decide = (decision: 'allow' | 'deny') =>
        void run(
            () => decideApproval(connection, item, decision),
            () => void refresh(),
        );
    const left = timeLeft(item.expiresIn);
    const now = list?.now ?? Date.now();
    return (
        <SheetBody testID="inbox-approval">
            <SheetHead
                title={detail.kind === 'ready' ? `Approve ${detail.detail.tool}?` : 'Approve?'}
                subtitle={[item.label, sheetSubtitle(item, now), ...(left === null ? [] : [left])].join(' · ')}
            />
            <Text variant="body">{item.text}</Text>
            {detail.kind === 'ready' ? (
                <View className="gap-2 rounded-3xl border border-border bg-card p-4">
                    <Text variant="meta">Folder</Text>
                    <WideBox>
                        <Text mono>{detail.detail.cwd}</Text>
                    </WideBox>
                    <Text variant="meta">{detail.detail.tool}</Text>
                    <WideBox>
                        <Text mono>{detail.detail.input}</Text>
                    </WideBox>
                </View>
            ) : null}
            {detail.kind === 'failed' ? (
                <Banner tone="error">{`The full request could not be loaded, so it can only be denied. ${detail.message}`}</Banner>
            ) : null}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <View className="flex-row gap-3">
                <View className="flex-1">
                    <FactoryButton label="Deny" variant="destructive" disabled={busy} onPress={() => decide('deny')} />
                </View>
                <View className="flex-1">
                    <FactoryButton
                        label="Approve"
                        icon="circle-check"
                        busy={busy}
                        disabled={detail.kind !== 'ready'}
                        onPress={() => decide('allow')}
                    />
                </View>
            </View>
            {item.chat ? <OpenSession item={item} /> : null}
        </SheetBody>
    );
}

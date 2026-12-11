import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { useNativeBar } from '../navigation/native-bar';
import { type ChatItem, type ChatPage, loadChat, sendMessage } from '../net/factory/chat';
import { answerQuestion, type BrokerConnection, BrokerUnreachableError } from '../net/factory/waiting';
import { cancelTask } from '../net/factory/work';
import { Banner, Screen, Text, usePullToRefresh } from '../ui';

import { parkedNote } from './accounts-view';
import { ApprovalPanel } from './approval-panel';
import { mergeItems, NOTHING_YET, toolLine, turnEndLine } from './chat-view';
import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { FactoryButton, FactoryField, TapTitle, WideBox } from './phone-ui';
import { chatSubtitle } from './sessions-view';
import { useAccounts } from './use-accounts';
import { useRefreshOnChange } from './use-changes';
import { REFRESH_MS } from './use-waiting';
import { useWork } from './use-work';

// Chat: one task's stream from the broker's own records, tool calls as cards, approvals and the
// open question inline, and a box to type into the running turn (`POST /api/send`). The stream is
// read again every few seconds while the screen shows; no model runs here.

export type FactoryStack = {
    Home: undefined;
    Chat: { task: string };
    LiveSession: { id: string };
    NewSession: undefined;
    SessionInfo: { task: string };
};

const EDGES = ['right', 'bottom', 'left'] as const;
const CHAT_REFRESH_MS = Math.min(REFRESH_MS, 5000);

/** A task's chat: the root stack's Chat, and the Inbox tab's session page (both pass the task). */
export function ChatScreen({
    route,
}:
    | Pick<NativeStackScreenProps<FactoryStack, 'Chat'>, 'route'>
    | { readonly route: { readonly params: { readonly task: string } } }) {
    const connection = useConnection();
    return connection === null ? (
        <Screen testID="chat-screen" edges={EDGES} centered>
            <Banner tone="info">Sign in to the factory to read this chat.</Banner>
        </Screen>
    ) : (
        <ConnectedChat connection={connection} task={route.params.task} />
    );
}

function ConnectedChat({ connection, task }: { readonly connection: BrokerConnection; readonly task: string }) {
    const [page, setPage] = useState<ChatPage | null>(null);
    const [items, setItems] = useState<readonly ChatItem[]>([]);
    const [problem, setProblem] = useState<{ readonly message: string; readonly unreachable: boolean } | null>(null);
    const last = useRef(0);
    /** When the chat shown was last read, on this device's clock (board X2). */
    const [readAt, setReadAt] = useState<number | null>(null);
    const refresh = useCallback(async () => {
        const next = await loadChat(connection, task, last.current).then(
            (read) => ({ read, message: null, unreachable: false }),
            (error: unknown) => ({
                read: null,
                message: error instanceof Error ? error.message : 'The factory could not be reached.',
                unreachable: error instanceof BrokerUnreachableError,
            }),
        );
        if (next.read === null) {
            setProblem({ message: next.message, unreachable: next.unreachable });
            return;
        }
        setProblem(null);
        setReadAt(Date.now());
        last.current = next.read.last;
        setPage(next.read);
        setItems((shown) => mergeItems(shown, next.read.items));
    }, [connection, task]);
    useEffect(() => {
        void refresh();
        const timer = setInterval(() => void refresh(), CHAT_REFRESH_MS);
        return () => clearInterval(timer);
    }, [refresh]);
    useRefreshOnChange(connection, refresh, task);
    const refreshControl = usePullToRefresh(refresh);
    const stopProblem = useChatBar(connection, task, page);
    return (
        <Screen testID="chat-screen" edges={EDGES} refreshControl={refreshControl}>
            {problem === null ? null : (
                <FailureBanners
                    states={[{ kind: 'failed', ...problem, list: page, readAt: page === null ? null : readAt }]}
                />
            )}
            {stopProblem === null ? null : <Banner tone="error">{stopProblem}</Banner>}
            <ParkedBanner connection={connection} task={task} />
            {page !== null && items.length === 0 ? (
                <Text tone="muted" className="text-center">
                    {NOTHING_YET}
                </Text>
            ) : null}
            {items.map((item) => (
                <ChatRow key={item.id} item={item} />
            ))}
            {page?.approvals.map((approval) => (
                <ApprovalPanel key={approval.id} connection={connection} id={approval.id} done={refresh} />
            ))}
            {page?.questions.map((question) => (
                <QuestionPanel
                    key={question.id}
                    connection={connection}
                    task={task}
                    id={question.id}
                    text={question.text}
                    done={refresh}
                />
            ))}
            {page === null ? null : <Composer connection={connection} task={task} done={refresh} />}
        </Screen>
    );
}

/** A parked task says why and when it resumes (board X4), from the work and accounts lists. */
function ParkedBanner({ connection, task }: { readonly connection: BrokerConnection; readonly task: string }) {
    const work = useWork(connection);
    const accounts = useAccounts(connection);
    const listed = work.state.kind === 'loading' ? undefined : work.state.list?.tasks.find((t) => t.id === task);
    const note = parkedNote(listed, accounts.state.kind === 'loading' ? null : accounts.state.list);
    return note === null ? null : (
        <Banner tone="warning" testID="chat-parked">
            {note}
        </Banner>
    );
}

/**
 * The chat's bar (board S2): the goal as its title, its live state under it, and ⋯ with Stop while the
 * broker says the task is open (S4 adds Move there). The title opens the task's info (S3), once the
 * work list has it. Returns why a stop failed, or null.
 */
function useChatBar(connection: BrokerConnection, task: string, page: ChatPage | null): string | null {
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    const work = useWork(connection);
    const listed = work.state.kind === 'loading' ? undefined : work.state.list?.tasks.find((t) => t.id === task);
    const [stopProblem, setStopProblem] = useState<string | null>(null);
    const stop = async () => {
        if (listed === undefined) {
            return;
        }
        setStopProblem(null);
        const failure = await cancelTask(connection, listed).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        setStopProblem(failure);
        await work.refresh();
    };
    const title = page?.goal ?? listed?.goal ?? 'Chat';
    const asking = page !== null && (page.approvals.length > 0 || page.questions.length > 0);
    const subtitle = page === null ? null : chatSubtitle(listed ?? null, page.state, asking);
    useNativeBar({
        title,
        titleView: {
            signature: `${title}|${subtitle ?? ''}|${listed === undefined ? '' : 'info'}`,
            element: () => (
                <TapTitle
                    testID="chat-title"
                    label={subtitle === null ? title : `${title}, ${subtitle}`}
                    hint="Shows this session's details"
                    onPress={listed === undefined ? null : () => navigation.navigate('SessionInfo', { task })}
                >
                    <Text weight="semibold" numberOfLines={1}>
                        {title}
                    </Text>
                    {subtitle === null ? null : (
                        <Text variant="meta" numberOfLines={1}>
                            {subtitle}
                        </Text>
                    )}
                </TapTitle>
            ),
        },
        right:
            listed?.open === true
                ? [
                      {
                          id: 'chat-more',
                          label: 'More',
                          symbol: 'ellipsis',
                          iconOnly: true,
                          onPress: () => {},
                          menu: {
                              actions: [{ name: 'stop', label: 'Stop', destructive: true, icon: 'stop.circle' }],
                              onAction: (name) => {
                                  if (name === 'stop') {
                                      void stop();
                                  }
                              },
                          },
                      },
                  ]
                : [],
    });
    return stopProblem;
}

function ChatRow({ item }: { readonly item: ChatItem }) {
    switch (item.kind) {
        case 'user':
            return (
                <View className="self-end rounded-2xl bg-user-bubble px-4 py-2">
                    <Text tone="on-bubble">{item.text}</Text>
                </View>
            );
        case 'assistant':
            return <Text>{item.text}</Text>;
        case 'tool':
            return (
                <View className="rounded-xl border border-border bg-muted/60 px-3 py-2">
                    <WideBox>
                        <Text mono variant="meta">
                            {toolLine(item)}
                        </Text>
                    </WideBox>
                </View>
            );
        case 'turn-end':
            return (
                <Text variant="meta" tone={item.ok ? 'muted' : 'destructive'}>
                    {turnEndLine(item)}
                </Text>
            );
        case 'note':
            return <Text variant="meta">{item.text}</Text>;
    }
}

function QuestionPanel({
    connection,
    task,
    id,
    text,
    done,
}: {
    readonly connection: BrokerConnection;
    readonly task: string;
    readonly id: string;
    readonly text: string;
    readonly done: () => Promise<void>;
}) {
    const [reply, setReply] = useState('');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const send = async () => {
        setBusy(true);
        setProblem(null);
        const failure = await answerQuestion(connection, { task, question: id }, reply.trim()).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        if (failure === null) {
            setReply('');
        } else {
            setProblem(failure);
        }
        setBusy(false);
        await done();
    };
    return (
        <View className="gap-2 rounded-2xl border border-border bg-card p-4" testID={`question-${id}`}>
            <Text variant="row-title">Question</Text>
            <Text>{text}</Text>
            <FactoryField label="Your reply" value={reply} onChangeText={setReply} multiline editable={!busy} />
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <FactoryButton label="Send reply" busy={busy} disabled={reply.trim() === ''} onPress={() => void send()} />
        </View>
    );
}

/** The text box: a message into the running turn, or the next one. A failure keeps the draft. */
function Composer({
    connection,
    task,
    done,
}: {
    readonly connection: BrokerConnection;
    readonly task: string;
    readonly done: () => Promise<void>;
}) {
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const send = async () => {
        setBusy(true);
        setProblem(null);
        const failure = await sendMessage(connection, task, text.trim()).then(
            () => null,
            (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
        );
        if (failure === null) {
            setText('');
        } else {
            setProblem(failure);
        }
        setBusy(false);
        await done();
    };
    return (
        <View className="gap-2" testID="chat-composer">
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <FactoryField label="Message" value={text} onChangeText={setText} multiline editable={!busy} />
            <FactoryButton
                label="Send"
                icon="circle-check"
                busy={busy}
                disabled={text.trim() === ''}
                onPress={() => void send()}
            />
        </View>
    );
}

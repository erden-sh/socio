import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, View } from 'react-native';

import { useNativeBar } from '../navigation/native-bar';
import { type ChatItem, type ChatPage, loadChat, sendMessage } from '../net/factory/chat';
import { withDeadline } from '../net/factory/deadline';
import { oneRead } from '../net/factory/one-read';
import { type BrokerConnection, BrokerUnreachableError, isTemporary } from '../net/factory/waiting';
import { cancelTask } from '../net/factory/work';
import { Banner, Screen, Text, usePullToRefresh } from '../ui';

import { ApprovalPanel } from './approval-panel';
import { ChatNotices } from './chat-notices';
import { mergeItems, NOTHING_YET, toolLine, turnEndLine } from './chat-view';
import { useConnection } from './connection';
import { goalRoute } from './goal-link';
import { FactoryButton, FactoryCard, FactoryField, TapChip, TapTitle, WideBox } from './phone-ui';
import { goalOfTask } from './projects-view';
import { askedLine, QuestionPanel } from './question-panel';
import { chatSubtitle, taskEnded } from './sessions-view';
import { hasFactoryTabs } from './tabs';
import type { TranscriptImageParams } from './transcript-image-viewer';
import { useAccounts } from './use-accounts';
import { useRefreshOnChange } from './use-changes';
import { useProjects } from './use-projects';
import { REFRESH_MS, useWaiting } from './use-waiting';
import { useWork } from './use-work';

// Chat: one task's stream from the broker's own records, tool calls as cards, approvals and the
// open question inline, and a box to type into the running turn (`POST /api/send`). The stream is
// read again every few seconds while the screen shows; no model runs here.

export type FactoryStack = {
    Home: undefined;
    Chat: { task: string };
    LiveSession: { id: string };
    NewSession: undefined;
    /** Board S3: a task's info, or an interactive session's. */
    SessionInfo: { task: string } | { session: string };
    /** Board S5: a run of an interactive session's tool calls, by its first call's item id. */
    ToolDetails: { session: string; group: string };
    /** A transcript picture whole (S2's inline image, tapped). */
    TranscriptImage: TranscriptImageParams;
    /** Board U1: the workspaces on the phone, this phone's settings and Sign out, from a tab's avatar. */
    Workspaces: undefined;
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
    const [problem, setProblem] = useState<{
        readonly message: string;
        readonly unreachable: boolean;
        readonly temporary: boolean;
    } | null>(null);
    const last = useRef(0);
    /** When the chat shown was last read, on this device's clock (board X2). */
    const [readAt, setReadAt] = useState<number | null>(null);
    const readOnce = useCallback(async () => {
        const next = await withDeadline((signal) => loadChat(connection, task, last.current, signal)).then(
            (read) => ({ read, message: null, unreachable: false, temporary: false }),
            (error: unknown) => ({
                read: null,
                message: error instanceof Error ? error.message : 'The factory could not be reached.',
                unreachable: error instanceof BrokerUnreachableError,
                temporary: isTemporary(error) || !(error instanceof Error),
            }),
        );
        if (next.read === null) {
            setProblem({ message: next.message, unreachable: next.unreachable, temporary: next.temporary });
            return;
        }
        setProblem(null);
        setReadAt(Date.now());
        last.current = next.read.last;
        setPage(next.read);
        setItems((shown) => mergeItems(shown, next.read.items));
    }, [connection, task]);
    // One read at a time (Sol r2 on #524, one-read.ts): a poll, a signal or a pull while one is out joins it, so an
    // older read's deadline can never land over a newer answer. Another chat or connection gets a gate of its own.
    const refresh = useMemo(() => {
        const gate = oneRead<void>();
        return () => gate(readOnce);
    }, [readOnce]);
    useEffect(() => {
        void refresh();
        const timer = setInterval(() => void refresh(), CHAT_REFRESH_MS);
        return () => clearInterval(timer);
    }, [refresh]);
    useRefreshOnChange(connection, refresh, task);
    const refreshControl = usePullToRefresh(refresh);
    const stopProblem = useChatBar(connection, task, page);
    // When each question was asked: the chat page doesn't say, the waiting list does.
    const waiting = useWaiting(connection);
    const waitingList = waiting.state.kind === 'loading' ? null : waiting.state.list;
    // The work and accounts lists the bar and the parked note rest on (shared reads, not read twice).
    const work = useWork(connection);
    const accounts = useAccounts(connection);
    return (
        <Screen testID="chat-screen" edges={EDGES} refreshControl={refreshControl}>
            <GoalChip connection={connection} task={task} />
            <ChatNotices
                task={task}
                chat={
                    problem === null
                        ? { kind: 'loading' }
                        : {
                              kind: 'failed',
                              ...problem,
                              list: page,
                              readAt: page === null ? null : readAt,
                              retry: refresh,
                          }
                }
                work={work.state}
                accounts={accounts.state}
            />
            {stopProblem === null ? null : <Banner tone="error">{stopProblem}</Banner>}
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
                    choices={question.choices}
                    asked={askedLine(waitingList, task, question.id)}
                    ended={taskEnded(page.state)}
                    done={refresh}
                />
            ))}
            {page === null ? null : <Composer connection={connection} task={task} done={refresh} />}
        </Screen>
    );
}

/**
 * The chat's bar (board S2): the goal as its title, its live state under it, and ⋯ with Stop while the
 * broker says the task is open (S4 adds Move there). The title and (i) open the task's info (S3), once
 * the work list has it. Returns why a stop failed, or null.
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
    // A task that has ended waits on no one, whatever it left open.
    const asking = page !== null && !taskEnded(page.state) && (page.approvals.length > 0 || page.questions.length > 0);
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
        // (i) opens the task's info, as the title does; ⋯ (at the edge) holds Stop while the task is open.
        right: [
            ...(listed?.open === true
                ? [
                      {
                          id: 'chat-more',
                          label: 'More',
                          symbol: 'ellipsis',
                          iconOnly: true,
                          onPress: () => {},
                          menu: {
                              actions: [{ name: 'stop', label: 'Stop', destructive: true, icon: 'stop.circle' }],
                              onAction: (name: string) => {
                                  if (name === 'stop') {
                                      void stop();
                                  }
                              },
                          },
                      },
                  ]
                : []),
            ...(listed === undefined
                ? []
                : [
                      {
                          id: 'chat-info',
                          label: 'Details',
                          symbol: 'info.circle',
                          icon: 'info' as const,
                          iconOnly: true,
                          hint: "Shows this session's details",
                          onPress: () => navigation.navigate('SessionInfo', { task }),
                      },
                  ]),
        ],
    });
    return stopProblem;
}

/**
 * The goal the task works toward, under the bar (board S2), once Projects has it. On iOS it opens the
 * goal's page in the Projects tab, over the list (goal-link.ts); Android's home has no goal pages, so
 * there it only shows.
 */
function GoalChip({ connection, task }: { readonly connection: BrokerConnection; readonly task: string }) {
    const navigation = useNavigation();
    const projects = useProjects(connection);
    const found = goalOfTask(projects.state.kind === 'loading' ? null : projects.state.list, task);
    if (found === null) {
        return null;
    }
    const { project, goal } = found;
    return (
        <TapChip
            icon="flag"
            label={goal.title}
            hint="Shows the goal in Projects"
            onPress={hasFactoryTabs(Platform.OS) ? () => navigation.dispatch(goalRoute(project.id, goal.id)) : null}
            testID="chat-goal"
        />
    );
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
                <FactoryCard className="rounded-xl px-3 py-2">
                    <WideBox>
                        <Text mono variant="meta">
                            {toolLine(item)}
                        </Text>
                    </WideBox>
                </FactoryCard>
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

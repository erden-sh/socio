import { useIsFocused, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { webComposer } from '../i18n/words';
import {
    acknowledgeResult,
    acknowledgeSession,
    answerQuestion,
    ANSWERED_ON_PHONE,
    type BrokerConnection,
    decideApproval,
    type SessionApproval,
    type WaitingResult,
    type WaitingSession,
} from '../net/factory/waiting';
import { SwipeGroupProvider, SwipeRow, useSwipeGroup } from '../screens/swipe-row';
import { AppSymbol, Banner, RowSeparator, Screen, Text, useCardSurface, usePullToRefresh } from '../ui';

import { AnswerElsewhere } from './answer-elsewhere';
import { sessionProject, taskHeader, withProject } from './card-project';
import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { KindHead, ResultTile } from './inbox-kind';
import {
    DISMISS_ALL,
    DISMISS_ALL_HINT,
    dismissAllProblem,
    FINISHED_EARLIER_HIDE,
    FINISHED_EARLIER_SHOW,
    finishedEarlierLine,
    finishedRowLine,
    finishedSplit,
    INBOX_EMPTY,
    INBOX_EMPTY_NEXT,
    inboxBadge,
    inboxEmpty,
    inboxSections,
    KIND_LOOK,
    KIND_WORD,
    type NeedsYou,
    needsYouCards,
    oneChoiceAnswer,
    questionKey,
    quickChoices,
    resultLook,
    sessionAskRequest,
    sessionAskText,
    sessionAskWord,
    sessionStateWord,
    shortAge,
    unreadableLine,
    endedCheckNote,
} from './inbox-view';
import { FactoryButton, FactoryCard, FactoryGroup, TapCard, TapRow, TapSurface } from './phone-ui';
import { fromTitle } from './profile-words';
import { RequestSummary } from './request-summary';
import { requestWords, taskRequest } from './request-view';
import { ENDED_NOT_ANSWERED, ENDED_NOT_DECIDED, rowTitle, sessionAskTitle, taskEnded } from './sessions-view';
import { SigninCard } from './signin-card';
import { useTabRootBar } from './tab-bar';
import { INBOX_SHOW, type InboxShow, NOTHING_SHOWN, showCards } from './tab-bar-view';
import { useBacklog } from './use-backlog';
import { useSessions } from './use-sessions';
import { useWaiting } from './use-waiting';
import { useWork } from './use-work';
import { SIGN_IN_NEEDED, ago } from './waiting-view';

// Inbox (board I1): what needs you, newest first, then what finished. A question opens the answer
// sheet, an approval the approval sheet (both in this tab's stack, over the list); a finished item opens
// its session's transcript (the chat, pushed in this tab) and is dismissed in place by a swipe. The tab's badge counts what needs you. The list is the broker's
// (`GET /api/waiting`), read again after every action and on every change signal.

export type InboxStack = {
    InboxRoot: undefined;
    InboxAnswer: { task: string; question: string };
    /** `approve`: opened from the card's Approve, at Approve's reason (board I1). */
    InboxApproval: { id: number; approve?: boolean };
    InboxSessionAsk: { id: number; approve?: boolean };
    InboxSession: { task: string };
};

type Navigation = NativeStackNavigationProp<InboxStack, 'InboxRoot'>;

const EDGES = ['right', 'bottom', 'left'] as const;

export function InboxScreen() {
    const connection = useConnection();
    return connection === null ? <SignedOutInbox /> : <ConnectedInbox connection={connection} />;
}

function SignedOutInbox() {
    useTabRootBar({});
    return (
        <Screen testID="inbox-screen" edges={EDGES} grouped centered>
            <Banner tone="info">{SIGN_IN_NEEDED}</Banner>
        </Screen>
    );
}

function ConnectedInbox({ connection }: { readonly connection: BrokerConnection }) {
    const navigation = useNavigation<Navigation>();
    const root = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    // The bar (board I1): the avatar, ⊕ for New session (as Sessions' ⊕), and a filter over Needs you.
    const [show, setShow] = useState<InboxShow>('all');
    useTabRootBar({
        add: { id: 'inbox-new', label: 'New session', onPress: () => root.navigate('NewSession') },
        filter: { id: 'inbox', label: 'Show in Needs you', choices: INBOX_SHOW, value: show, onChange: setShow },
    });
    const { state, refresh } = useWaiting(connection);
    // Which tasks have ended: their open questions and approvals can't be answered any more.
    const work = useWork(connection);
    // A session card's project (board I1, "Factory Mobile · Factory"): the backlog's for the item the session holds,
    // else the push's. Neither read fails the Inbox: a header without its project only drops " · <project>". The
    // backlog (every page, closed items too) is read only while the Inbox shows, as Projects reads it.
    const sessions = useSessions(connection);
    const backlog = useBacklog(connection, useIsFocused());
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([refresh(), work.refresh(), sessions.refresh(), backlog.refresh()]);
    });
    const sessionList = sessions.state.kind === 'loading' ? null : (sessions.state.list?.sessions ?? null);
    const backlogAnswer = backlog.state.kind === 'loading' ? null : backlog.state.list;
    // A broker task card's header: its goal and the project of the backlog item it works on, else its label.
    const headerOf = (item: NeedsYou) => taskHeader(item, workList?.tasks ?? null, backlogAnswer);
    const list = state.kind === 'loading' ? null : state.list;
    const workList = work.state.kind === 'loading' ? null : work.state.list;
    const ended = new Set((workList?.tasks ?? []).filter((task) => taskEnded(task.state)).map((task) => task.id));
    const sections = list === null ? null : inboxSections(list, ended);
    const badge = sections === null ? undefined : inboxBadge(sections);
    useEffect(() => {
        // The badge sits on the tab, which is this stack's parent.
        navigation.getParent()?.setOptions({ tabBarBadge: badge });
    }, [navigation, badge]);
    // Finished's rows swipe as one group: one open at a time, and a scroll closes it (as Chats' rows).
    const swipes = useSwipeGroup();
    const now = list?.now ?? Date.now();
    const allCards = sections === null ? [] : needsYouCards(sections);
    const cards = showCards(allCards, show);
    const unreadable = sections === null ? null : unreadableLine(sections);
    const endedNote = endedCheckNote(work.state, sections);
    return (
        <Screen
            testID="inbox-screen"
            edges={EDGES}
            grouped
            refreshControl={refreshControl}
            scrollHandlers={swipes.handlers}
        >
            <FailureBanners states={[state, work.state]} />
            {endedNote === null ? null : (
                <Banner tone="warning" testID="inbox-ended-unchecked">
                    {endedNote}
                </Banner>
            )}
            {unreadable === null ? null : <Banner tone="warning">{unreadable}</Banner>}
            {sections !== null && inboxEmpty(sections) ? (
                <View className="items-center gap-1 py-16" testID="inbox-empty">
                    <Text variant="title3" weight="semibold">
                        {INBOX_EMPTY}
                    </Text>
                    <Text tone="muted" className="text-center">
                        {INBOX_EMPTY_NEXT}
                    </Text>
                </View>
            ) : null}
            {allCards.length > 0 && cards.length === 0 ? (
                <Text tone="muted" testID="inbox-filtered-empty">
                    {NOTHING_SHOWN}
                </Text>
            ) : null}
            {cards.length > 0 ? (
                <View className="gap-3">
                    <View className="flex-row items-baseline justify-between">
                        <Text variant="title3" weight="bold">
                            Needs you
                        </Text>
                        <Text tone="muted">{String(cards.length)}</Text>
                    </View>
                    {cards.map((item) =>
                        item.type === 'signin' ? (
                            <SigninCard key={item.id} item={item} connection={connection} done={refresh} />
                        ) : item.type === 'session' ? (
                            <SessionCard
                                key={`s:${item.session}:${item.rev}`}
                                item={item}
                                project={sessionProject(item, sessionList, backlogAnswer)}
                                now={now}
                                connection={connection}
                                done={refresh}
                            />
                        ) : item.type === 'approval' && item.interactive ? (
                            <SessionAskCard
                                key={`sa:${item.id}`}
                                item={item}
                                project={sessionProject(item, sessionList, backlogAnswer)}
                                now={now}
                                navigation={navigation}
                                connection={connection}
                                done={refresh}
                            />
                        ) : (
                            <NeedsYouCard
                                key={cardKey(item)}
                                item={item}
                                header={headerOf(item)}
                                now={now}
                                navigation={navigation}
                                connection={connection}
                                done={refresh}
                            />
                        ),
                    )}
                </View>
            ) : null}
            {sections !== null && sections.unanswered.length > 0 ? (
                <View className="gap-3">
                    <Text variant="title3" weight="bold">
                        Not answered
                    </Text>
                    {sections.unanswered.map((item) => (
                        <UnansweredCard key={cardKey(item)} item={item} header={headerOf(item)} now={now} />
                    ))}
                </View>
            ) : null}
            {sections !== null && sections.finished.length > 0 ? (
                <SwipeGroupProvider value={swipes.value}>
                    <FinishedSection
                        finished={sections.finished}
                        now={now}
                        connection={connection}
                        done={refresh}
                        onOpen={(item) => navigation.navigate('InboxSession', { task: item.task })}
                    />
                </SwipeGroupProvider>
            ) : null}
        </Screen>
    );
}

const cardKey = (item: NeedsYou) => (item.type === 'approval' ? `a:${item.id}` : `q:${questionKey(item)}`);

/** A broker task card's header words (card-project.ts taskHeader); without one, its profile's label. */
interface TaskCardHeader {
    readonly who: string;
    readonly project: string | null;
}

export function NeedsYouCard({
    item,
    header,
    now,
    navigation,
    connection,
    done,
}: {
    readonly item: NeedsYou;
    readonly header?: TaskCardHeader;
    readonly now: number;
    readonly navigation: Navigation;
    readonly connection: BrokerConnection;
    readonly done: () => Promise<void>;
}) {
    const head = header ?? { who: fromTitle(item.account, item.label), project: null };
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    // A question's offered answers (board I1's chips): a tap answers with the choice's text.
    const choose = async (text: string) => {
        if (item.type !== 'question') {
            return;
        }
        setBusy(true);
        setProblem(null);
        await answerQuestion(connection, item, text).catch((error: unknown) =>
            setProblem(error instanceof Error ? error.message : 'That did not go through.'),
        );
        setBusy(false);
        await done();
    };
    const choices = item.type === 'question' ? item.choices : [];
    const open = () =>
        item.type === 'approval'
            ? navigation.navigate('InboxApproval', { id: item.id })
            : navigation.navigate('InboxAnswer', { task: item.task, question: item.question });
    const word = KIND_WORD[item.type];
    const text = needsYouText(item);
    return (
        <TapCard onPress={open} testID={`inbox-${item.type}-${item.task}`}>
            <KindHead
                look={KIND_LOOK[item.type]}
                word={word}
                who={head.who}
                project={head.project}
                corner={
                    <Text variant="footnote" tone="muted">
                        {shortAge(item.at, now)}
                    </Text>
                }
            />
            {item.type === 'approval' ? (
                <RequestSummary
                    view={taskRequest(item.text, null)}
                    preview
                    testID={`inbox-approval-${item.id}-request`}
                />
            ) : (
                <Text variant="body" numberOfLines={3}>
                    {item.text}
                </Text>
            )}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <View
                className={
                    item.type === 'approval'
                        ? 'flex-row flex-wrap items-center gap-2'
                        : 'flex-row flex-wrap items-center justify-end gap-2'
                }
            >
                {choices.map((choice, index) => (
                    <FactoryButton
                        key={choice.label}
                        label={choice.label}
                        variant="secondary"
                        disabled={busy}
                        accessibilityHint={`Answers ${head.who}: ${choice.text}`}
                        onPress={() => void choose(choice.text)}
                        testID={`inbox-question-${item.task}-choice-${index}`}
                    />
                ))}
                {choices.length === 0 ? null : <View className="flex-1" />}
                {item.type === 'approval' ? (
                    <ApproveButtons
                        hint={`${word} from ${head.who}: ${text}`}
                        details={open}
                        approve={() => navigation.navigate('InboxApproval', { id: item.id, approve: true })}
                        testID={`inbox-approval-${item.id}`}
                    />
                ) : (
                    <FactoryButton
                        label="Reply"
                        variant="ghost"
                        // Several cards have a Reply: the hint says which one this is.
                        accessibilityHint={`${word} from ${head.who}: ${text}`}
                        onPress={open}
                    />
                )}
            </View>
        </TapCard>
    );
}

/**
 * An approval card's buttons (board I1): Details opens the request's sheet; Approve opens it at Approve's
 * reason. Approving always takes a reason (kept on record with the decision), so it is never one tap
 * from the card: the sheet shows the whole request above the reason, and Approve stays off there until
 * the request's detail has loaded.
 */
function ApproveButtons({
    hint,
    details,
    approve,
    testID,
}: {
    readonly hint: string;
    readonly details: () => void;
    readonly approve: () => void;
    readonly testID: string;
}) {
    return (
        <>
            <FactoryButton
                label="Details"
                variant="secondary"
                accessibilityHint={`Shows the request. ${hint}`}
                onPress={details}
                testID={`${testID}-details`}
            />
            <FactoryButton
                label="Approve"
                variant="primary"
                accessibilityHint={`Asks why, then approves. ${hint}`}
                onPress={approve}
                testID={`${testID}-approve`}
            />
        </>
    );
}

/** A card's words for a screen reader: an approval's request in words (factory-332), a question as it is. */
const needsYouText = (item: NeedsYou) =>
    item.type === 'approval' ? requestWords(taskRequest(item.text, null)) : item.text;

/** Text as a sentence: a period unless it already ends with one, or with ? or !. */
const sentence = (text: string) => (/[.?!]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/** A question or approval its task left open when it ended: what it asked and when, never a Reply. */
export function UnansweredCard({
    item,
    header,
    now,
}: {
    readonly item: NeedsYou;
    readonly header?: TaskCardHeader;
    readonly now: number;
}) {
    const head = header ?? { who: fromTitle(item.account, item.label), project: null };
    const word = KIND_WORD[item.type];
    const line = item.type === 'approval' ? ENDED_NOT_DECIDED : ENDED_NOT_ANSWERED;
    const text = needsYouText(item);
    return (
        <FactoryCard
            accessible
            accessibilityLabel={`${word} from ${withProject(head.who, head.project)}, ${ago(item.at, now)}. ${sentence(text)} ${line}.`}
            className="gap-1 rounded-3xl p-4"
            testID={`inbox-unanswered-${item.type}-${item.task}`}
        >
            <KindHead
                look={KIND_LOOK[item.type]}
                word={word}
                who={head.who}
                project={head.project}
                quiet
                corner={
                    <Text variant="footnote" tone="muted">
                        {shortAge(item.at, now)}
                    </Text>
                }
            />
            {item.type === 'approval' ? (
                <RequestSummary view={taskRequest(item.text, null)} preview />
            ) : (
                <Text variant="body" tone="muted" numberOfLines={3}>
                    {text}
                </Text>
            )}
            <Text variant="footnote" tone="muted">
                {line}
            </Text>
        </FactoryCard>
    );
}

/**
 * Finished (I1): one card of compact rows, newest first, each its icon, its title, how it ended and
 * where, and its time, wrapping rather than clipped; a tap opens its session's transcript, as a running
 * one's does (where the phone may open that chat); a swipe toward the trailing edge dismisses it (also
 * its accessibility action), as the frame says, with no button. I1 names no aging rule, so items finished over a day ago fold into
 * one line ("12 finished earlier") that opens on a tap, with Dismiss all, which dismisses each of them
 * the way its own swipe does (the lead's rule, 2026-12-25).
 */
export function FinishedSection({
    finished,
    now,
    connection,
    done,
    onOpen,
}: {
    readonly finished: readonly WaitingResult[];
    readonly now: number;
    readonly connection: BrokerConnection;
    readonly done: () => Promise<void>;
    /** Opens a finished item's session (its chat, with the whole transcript). */
    readonly onOpen?: (item: WaitingResult) => void;
}) {
    const { recent, earlier } = finishedSplit(finished, now);
    const [open, setOpen] = useState(false);
    // Dismiss all stays busy until its own run ends, whatever single rows finish meanwhile.
    const [bulkBusy, setBulkBusy] = useState(false);
    const bulkRunning = useRef(false);
    // The results being dismissed now: a second swipe or action on one sends nothing more.
    const pending = useRef(new Set<string>());
    const [problem, setProblem] = useState<string | null>(null);
    const dismiss = async (items: readonly WaitingResult[], bulk: boolean) => {
        if (bulk && bulkRunning.current) {
            return;
        }
        const fresh = items.filter((item) => !pending.current.has(resultKey(item)));
        if (fresh.length === 0) {
            return;
        }
        for (const item of fresh) {
            pending.current.add(resultKey(item));
        }
        if (bulk) {
            bulkRunning.current = true;
            setBulkBusy(true);
        }
        setProblem(null);
        const reasons: string[] = [];
        // One at a time, each with its own rev: a result that changed since stays.
        for (const item of fresh) {
            await acknowledgeResult(connection, item).catch((error: unknown) => {
                reasons.push(error instanceof Error ? error.message : 'That did not go through.');
            });
        }
        if (reasons.length > 0) {
            setProblem(dismissAllProblem(reasons.length, fresh.length, reasons[0] ?? ''));
        }
        await done();
        for (const item of fresh) {
            pending.current.delete(resultKey(item));
        }
        if (bulk) {
            bulkRunning.current = false;
            setBulkBusy(false);
        }
    };
    const rows = (items: readonly WaitingResult[], testID: string) => (
        <FactoryGroup testID={testID}>
            {items.map((item, index) => (
                <FinishedRow
                    key={resultKey(item)}
                    item={item}
                    now={now}
                    separated={index > 0}
                    onDismiss={() => void dismiss([item], false)}
                    // Its chat opens only where the broker lets the phone open it, as a Sessions row's does.
                    onOpen={onOpen === undefined || !item.chat ? null : () => onOpen(item)}
                />
            ))}
        </FactoryGroup>
    );
    return (
        <View className="gap-3" testID="inbox-finished">
            <Text variant="title3" weight="bold">
                Finished
            </Text>
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            {recent.length === 0 ? null : rows(recent, 'inbox-finished-recent')}
            {earlier.length === 0 ? null : (
                <View className="flex-row items-center gap-2" testID="inbox-finished-earlier">
                    <View className="flex-1">
                        <TapRow
                            bare
                            inset={0}
                            label={finishedEarlierLine(earlier.length)}
                            hint={open ? FINISHED_EARLIER_HIDE : FINISHED_EARLIER_SHOW}
                            onPress={() => setOpen(!open)}
                            testID="inbox-finished-earlier-toggle"
                        >
                            <View className="flex-row items-center gap-2">
                                <AppSymbol
                                    name={open ? 'chevron-down' : 'chevron-right'}
                                    size={16}
                                    color="muted-foreground"
                                />
                                <Text tone="muted">{finishedEarlierLine(earlier.length)}</Text>
                            </View>
                        </TapRow>
                    </View>
                    <FactoryButton
                        label={DISMISS_ALL}
                        variant="ghost"
                        busy={bulkBusy}
                        accessibilityHint={DISMISS_ALL_HINT}
                        onPress={() => void dismiss(earlier, true)}
                        testID="inbox-finished-dismiss-all"
                    />
                </View>
            )}
            {open && earlier.length > 0 ? rows(earlier, 'inbox-finished-older') : null}
        </View>
    );
}

const resultKey = (item: WaitingResult) => `${item.task}:${item.rev}`;

/** The trailing swipe's one action on a finished row: "Dismiss", the app's own word for it (bundled, every language). */
const DISMISS_SWIPE = {
    name: 'dismiss',
    label: webComposer('attachments.dismiss'),
    tone: 'neutral',
    icon: 'check',
} as const;
const DISMISS_WORD = 'Dismiss';
const FINISHED_OPEN_HINT = 'Opens its transcript.';

function FinishedRow({
    item,
    now,
    separated,
    onDismiss,
    onOpen,
}: {
    readonly item: WaitingResult;
    readonly now: number;
    readonly separated: boolean;
    readonly onDismiss: () => void;
    /** Opens its session's transcript, or null where the phone may not open its chat. */
    readonly onOpen: (() => void) | null;
}) {
    const line = finishedRowLine(item);
    // The row's own fill, so the swipe's pane under it shows only as the row moves (the card's cell color).
    const fill = useCardSurface().backgroundColor;
    return (
        <SwipeRow
            trailing={[{ ...DISMISS_SWIPE, testID: `inbox-result-${item.task}-dismiss`, onPress: onDismiss }]}
            testID={`inbox-result-${item.task}-swipe`}
        >
            <TapSurface
                onPress={onOpen}
                label={`${item.goal}, ${line}, ${shortAge(item.at, now)}`}
                hint={FINISHED_OPEN_HINT}
                actions={[{ name: DISMISS_SWIPE.name, label: DISMISS_WORD }]}
                onAction={(name) => {
                    if (name === DISMISS_SWIPE.name) {
                        onDismiss();
                    }
                }}
                fill={fill}
                testID={`inbox-result-${item.task}`}
            >
                {separated ? <RowSeparator inset={60} /> : null}
                <View className="flex-row items-center gap-3 px-4 py-3">
                    <ResultTile look={resultLook(item)} />
                    {/* Whole, never clipped: the title and what it said wrap (the 6053 feedback). */}
                    <View className="min-w-0 flex-1 gap-0.5">
                        <Text variant="row-title">{item.goal}</Text>
                        <Text variant="meta" tone={item.state === 'failed' ? 'destructive' : 'muted'}>
                            {line}
                        </Text>
                    </View>
                    <Text variant="footnote" tone="muted">
                        {shortAge(item.at, now)}
                    </Text>
                </View>
            </TapSurface>
        </SwipeRow>
    );
}

/**
 * An interactive session waiting on you (not a task: it has no question to answer here). Its last
 * message, and Got it, which holds it out of the Inbox until its state changes. Replying comes with
 * the Sessions tab's session page.
 */
export function SessionCard({
    item,
    project,
    now,
    connection,
    done,
}: {
    readonly item: WaitingSession;
    /** The session's project for the header, or null (sessionProject). */
    readonly project: string | null;
    readonly now: number;
    readonly connection: BrokerConnection;
    readonly done: () => Promise<void>;
}) {
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const acknowledge = async () => {
        setBusy(true);
        setProblem(null);
        await acknowledgeSession(connection, item).catch((error: unknown) =>
            setProblem(error instanceof Error ? error.message : 'That did not go through.'),
        );
        setBusy(false);
        await done();
    };
    return (
        <FactoryCard className="gap-2 rounded-3xl p-4" testID={`inbox-session-${item.session}`}>
            <KindHead
                look={KIND_LOOK.session}
                word={KIND_WORD.session}
                who={item.name}
                project={project}
                corner={
                    <Text variant="footnote" tone="muted">
                        {shortAge(item.at, now)}
                    </Text>
                }
            />
            <Text variant="row-title" numberOfLines={1}>
                {rowTitle(item.name, item.text === '' ? null : item.text, item.label)}
            </Text>
            <Text variant="meta" weight="semibold">
                {sessionStateWord(item)}
            </Text>
            {item.text === '' ? null : <Text numberOfLines={4}>{item.text}</Text>}
            <AnswerElsewhere session={item} testID={`inbox-session-${item.session}-elsewhere`} />
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <View className="flex-row justify-end">
                <FactoryButton
                    label="Got it"
                    variant="ghost"
                    busy={busy}
                    accessibilityHint={`Session ${item.name}: ${item.text}`}
                    onPress={() => void acknowledge()}
                />
            </View>
        </FactoryCard>
    );
}

/**
 * An interactive session's request (the factory-agent ask hook): a permission, a question or a form.
 * A question with one answer and a few choices shows them as chips (board I1), each answering at once;
 * anything else opens the request's sheet. The session waits about 90 s, then asks in its terminal.
 */
export function SessionAskCard({
    item,
    project = null,
    now,
    navigation,
    connection,
    done,
}: {
    readonly item: SessionApproval;
    /** The session's project for the header, or null (sessionProject). */
    readonly project?: string | null;
    readonly now: number;
    readonly navigation: Navigation;
    readonly connection: BrokerConnection;
    readonly done: () => Promise<void>;
}) {
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const open = () => navigation.navigate('InboxSessionAsk', { id: item.id });
    const word = sessionAskWord(item);
    const text = sessionAskText(item);
    const request = sessionAskRequest(item);
    const choices = quickChoices(item);
    const question = item.questions?.[0];
    const choose = async (label: string) => {
        if (question === undefined) {
            return;
        }
        setBusy(true);
        setProblem(null);
        await decideApproval(connection, item, 'allow', ANSWERED_ON_PHONE, oneChoiceAnswer(question, label)).catch(
            (error: unknown) => setProblem(error instanceof Error ? error.message : 'That did not go through.'),
        );
        setBusy(false);
        await done();
    };
    return (
        <TapCard onPress={open} testID={`inbox-session-ask-${item.id}`}>
            <KindHead
                look={KIND_LOOK[word === KIND_WORD.approval ? 'approval' : 'question']}
                word={word}
                who={sessionAskTitle(item)}
                project={project}
                corner={
                    <Text variant="footnote" tone="muted">
                        {shortAge(item.at, now)}
                    </Text>
                }
            />
            {request === null ? (
                <Text variant="body" numberOfLines={3}>
                    {text}
                </Text>
            ) : (
                <RequestSummary view={request} preview testID={`inbox-session-ask-${item.id}-request`} />
            )}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            {choices === null ? (
                <View className={word === KIND_WORD.approval ? 'flex-row gap-2' : 'flex-row justify-end gap-2'}>
                    {word === KIND_WORD.approval ? (
                        <ApproveButtons
                            hint={`${word} from ${item.name}: ${text}`}
                            details={open}
                            approve={() => navigation.navigate('InboxSessionAsk', { id: item.id, approve: true })}
                            testID={`inbox-session-ask-${item.id}`}
                        />
                    ) : (
                        <FactoryButton
                            label="Reply"
                            variant="ghost"
                            accessibilityHint={`${word} from ${item.name}: ${text}`}
                            onPress={open}
                        />
                    )}
                </View>
            ) : (
                <View className="flex-row flex-wrap gap-2">
                    {choices.map((label, index) => (
                        <FactoryButton
                            key={label}
                            label={label}
                            variant="secondary"
                            disabled={busy}
                            accessibilityHint={`Answers ${item.name}: ${text}`}
                            onPress={() => void choose(label)}
                            testID={`inbox-session-ask-${item.id}-choice-${index}`}
                        />
                    ))}
                    {/* The card itself isn't a screen reader element: Reply opens the sheet, with the choices'
                        descriptions, an answer of the person's own, Decline and Open session. */}
                    <FactoryButton
                        label="Reply"
                        variant="ghost"
                        accessibilityHint={`${word} from ${item.name}: ${text}`}
                        onPress={open}
                        testID={`inbox-session-ask-${item.id}-reply`}
                    />
                </View>
            )}
        </TapCard>
    );
}

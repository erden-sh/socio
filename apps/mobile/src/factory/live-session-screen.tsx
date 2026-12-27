import { KeyboardAwareLegendList } from '@legendapp/list/keyboard';
import type { LegendListRef } from '@legendapp/list/react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { KeyboardStickyView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { createFollowSession, isAtEnd } from '../chat/follow-session';
import { useBarInset } from '../navigation/bar-inset';
import { useNativeBar } from '../navigation/native-bar';
import { debounced } from '../net/factory/debounce';
import { CHANGE_DELAY_MS, type ResourceState } from '../net/factory/resource';
import type { FactorySession, SessionsList } from '../net/factory/sessions';
import {
    type TranscriptProblem,
    type TranscriptReader,
    type TranscriptView,
    transcriptReaderFor,
} from '../net/factory/transcript';
import type { BrokerConnection } from '../net/factory/waiting';
import { Banner, keyboardScroll, Screen, Text, usePullToRefresh } from '../ui';

import { AnswerElsewhere } from './answer-elsewhere';
import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { FactoryButton, TapTitle, WorkingLine } from './phone-ui';
import { dismissUndelivered } from './reply-memory';
import { asksFor, SessionAskPanel } from './session-ask-panel';
import { SessionReply } from './session-reply';
import { answersOnComputer, REPLY_WAITS_FOR_PROMPT, sessionWait } from './session-wait-view';
import { sessionRows } from './sessions-view';
import { TranscriptRowView } from './transcript-parts';
import {
    EARLIER,
    EARLIER_HINT,
    liveSubtitle,
    NOTHING_YET,
    READING_TRANSCRIPT,
    transcriptRows,
    UNREADABLE,
    workingLine,
} from './transcript-view';
import { UndeliveredReplies } from './undelivered-replies';
import { useSessions } from './use-sessions';
import { useWaiting } from './use-waiting';

// An interactive session (a Sessions row that isn't a broker task), board S2: its state, its whole
// transcript (`GET /api/session/transcript`, the person's and the model's messages and the tool calls
// between them, each run of calls a row that opens its details, S5) and a reply into it
// (`POST /api/session-send`). The list is the Socio chat's: it opens at its end, follows the end while
// the person hasn't scrolled away (src/chat/follow-session.ts) and keeps their place when they have,
// and reads earlier pages in from the top. What came since is read every few seconds while the
// session works, every half minute otherwise, on the sessions' signals, when its state moves on, on
// pull to refresh and after a reply.

const EDGES = ['right', 'bottom', 'left'] as const;

export { HANDED_OVER } from './session-reply';
export const SESSION_GONE = 'This session has ended.';

/** How often what came since is read while the session works, and otherwise. */
export const WORKING_REFRESH_MS = 5000;
/** When the waiting list can't be read: whether the session waits on the person is unknown. */
export const ASKS_UNREAD = "What this session waits on couldn't be read. Pull down to read it again.";
export const IDLE_REFRESH_MS = 30_000;

export function LiveSessionScreen({ route }: Pick<NativeStackScreenProps<FactoryStack, 'LiveSession'>, 'route'>) {
    const connection = useConnection();
    return connection === null ? (
        <Screen testID="live-session-screen" edges={EDGES} centered>
            <Banner tone="info">Sign in to the factory to see this session.</Banner>
        </Screen>
    ) : (
        <ConnectedSession connection={connection} id={route.params.id} />
    );
}

/** Reads again on the broker's signals that name no task (sessions', a reconnect), a burst once. */
function useSessionSignals(connection: BrokerConnection, refresh: () => Promise<void>) {
    useEffect(() => {
        if (connection.changes === undefined) {
            return;
        }
        const later = debounced(() => void refresh(), CHANGE_DELAY_MS);
        const stop = connection.changes((change) => {
            if (change.task === null) {
                later.call();
            }
        });
        return () => {
            stop();
            later.cancel();
        };
    }, [connection, refresh]);
}

/**
 * The session as the freshest answer has it: the transcript is read every few seconds while it works,
 * the sessions list less often, so its name, state and since come from whichever the broker answered
 * last (by the broker's own clock). Null when the sessions list doesn't have it.
 */
export function freshest(
    session: FactorySession | null,
    list: Pick<SessionsList, 'now'> | null,
    head: TranscriptView['head'],
): FactorySession | null {
    if (session === null || head === null || list === null || head.now < list.now) {
        return session;
    }
    return { ...session, name: head.name === '' ? session.name : head.name, state: head.state, since: head.since };
}

/**
 * The transcript's reads as resource states, for the failure banners: one per read that failed (Sol r3 on #524), so a
 * lasting refusal of one shows beside a temporary failure of the other (offline with the copy's time; each Retry reads
 * its own read again).
 */
export function transcriptStates(
    view: TranscriptView,
    reader?: Pick<TranscriptReader, 'refresh' | 'loadEarlier'>,
): readonly ResourceState<unknown>[] {
    const state = (problem: TranscriptProblem, retry: (() => Promise<void>) | undefined): ResourceState<unknown> => ({
        kind: 'failed',
        message: problem.message,
        unreachable: problem.unreachable,
        temporary: problem.temporary,
        list: view.readAt === null ? null : view.items,
        readAt: view.readAt,
        ...(retry === undefined ? {} : { retry }),
    });
    const { since, earlier } = view.problems;
    return [
        ...(since === null ? [] : [state(since, reader?.refresh)]),
        ...(earlier === null ? [] : [state(earlier, reader?.loadEarlier)]),
    ];
}

function ConnectedSession({ connection, id }: { readonly connection: BrokerConnection; readonly id: string }) {
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    const { state, refresh } = useSessions(connection);
    const list = state.kind === 'loading' ? null : state.list;
    const listed = list?.sessions.find((candidate) => candidate.id === id) ?? null;
    const reader = transcriptReaderFor(connection, id);
    const view = useSyncExternalStore(reader.subscribe, reader.get);
    const session = freshest(listed, list, view.head);
    // The session's state as its Sessions row reads it: the waiting list says what waits on you (socio-222, socio-230).
    const waiting = useWaiting(connection);
    const waitingList = waiting.state.kind === 'loading' ? null : waiting.state.list;
    const row = session === null ? null : (sessionRows(null, [session], waitingList)[0] ?? null);
    const reason =
        session === null || row?.group !== 'attention' ? null : (sessionWait(session, waitingList)?.reason ?? null);
    const rows = transcriptRows(view.items);
    // Read again when the sessions list says the session moved on: its own since and last words, never
    // the freshest one's. That one comes from the transcript's head, so a read that answered a new since
    // would ask for another read, and a broker whose since moves with each answer (the fixture broker's,
    // counted from its clock) kept the screen reading in a loop that starved the JS thread: the
    // Sessions tab's docs-search row never opened (factory-319).
    const listedSince = listed?.since ?? null;
    const clipped = listed?.text ?? null;
    const since = session?.since ?? null;
    const working = session?.state === 'working';
    useEffect(() => {
        void reader.refresh();
    }, [reader, listedSince, clipped]);
    useEffect(() => {
        const timer = setInterval(() => void reader.refresh(), working ? WORKING_REFRESH_MS : IDLE_REFRESH_MS);
        return () => clearInterval(timer);
    }, [reader, working]);
    useSessionSignals(connection, reader.refresh);
    // The session's permission prompts and questions (the factory-agent ask hook), from the waiting list.
    const asks = asksFor(waitingList?.sessionApprovals ?? null, id);
    const refreshAll = async () => {
        await Promise.all([refresh(), reader.refresh(), waiting.refresh()]);
    };
    const refreshControl = usePullToRefresh(refreshAll);
    useSessionBar(id, session, row?.state ?? null, reason);
    // Claude Code's own prompt is open on the computer (socio-231): no ask card can answer it, so the page says where to.
    const elsewhere = session !== null && asks.length === 0 && answersOnComputer(session);

    const insets = useSafeAreaInsets();
    const barInset = useBarInset();
    const listRef = useRef<LegendListRef>(null);
    const [follow] = useState(() => createFollowSession());
    useEffect(() => () => follow.dispose(), [follow]);
    const following = useSyncExternalStore(follow.subscribe, () => follow.following);
    const replied = async () => {
        await refreshAll();
        follow.reset();
        listRef.current?.scrollToEnd({ animated: true }).catch(() => {});
    };
    const gone = list !== null && session === null;
    // Send again on an undelivered reply: its words go to the box, counted so each tap lands once, and
    // its card goes once the box took them (not before: a send still going holds them back).
    const [again, setAgain] = useState<{ readonly id: number; readonly text: string; readonly key: string } | null>(
        null,
    );
    // Each tap's own number, never reused: a box that took tap 1 must not take a later tap for it (Sol r2).
    const [taps, setTaps] = useState(0);
    const restored = (taken: number) => {
        if (again !== null && again.id === taken) {
            dismissUndelivered(again.key, Date.now());
            setAgain(null);
        }
    };
    const undelivered =
        session === null || list === null ? null : (
            <UndeliveredReplies
                session={session}
                list={list}
                canRestore={session.reply}
                onSendAgain={(text, key) => {
                    setTaps(taps + 1);
                    setAgain({ id: taps + 1, text, key });
                }}
            />
        );
    const header = (
        <View className="gap-3 pb-4">
            {/* Board S2's task and goal chips: an interactive session has neither (/api/sessions sends
                no task or goal for it), so none show. */}
            <Earlier reader={reader} view={view} />
            {view.readAt !== null && rows.length === 0 && !view.earlier ? (
                <Text tone="muted" className="text-center">
                    {NOTHING_YET}
                </Text>
            ) : null}
        </View>
    );
    return (
        <View
            testID="live-session-screen"
            className="flex-1 bg-screen"
            collapsable={false}
            style={{ paddingLeft: insets.left, paddingRight: insets.right }}
        >
            <KeyboardAwareLegendList
                ref={listRef}
                testID="live-session-transcript"
                data={rows}
                keyExtractor={(item) => item.key}
                getItemType={(item) => item.kind}
                renderItem={({ item }) => (
                    // Each row keeps its gap below it: a separator would need a fixed height of its own.
                    <View className="pb-3">
                        <TranscriptRowView
                            row={item}
                            session={id}
                            onOpenTools={(key) => navigation.navigate('ToolDetails', { session: id, group: key })}
                        />
                    </View>
                )}
                estimatedItemSize={72}
                // A long transcript opens at its end; a short one starts at the top, as a Socio chat does.
                initialScrollAtEnd
                keyboardOffset={insets.bottom}
                {...keyboardScroll(Platform.OS)}
                maintainScrollAtEnd={
                    following ? { animated: false, on: { dataChange: true, itemLayout: true, layout: true } } : false
                }
                // Scrolled away, new rows at the end and earlier ones read in at the top leave the reader's in place.
                maintainVisibleContentPosition={!following}
                onStartReached={() => void reader.loadEarlier()}
                onStartReachedThreshold={0.5}
                onScrollBeginDrag={() => follow.dragBegin()}
                onScrollEndDrag={(event) => follow.dragEnd(isAtEnd(event.nativeEvent))}
                onMomentumScrollBegin={() => follow.momentumBegin()}
                onMomentumScrollEnd={(event) => follow.momentumEnd(isAtEnd(event.nativeEvent))}
                onScroll={(event) => follow.scroll(isAtEnd(event.nativeEvent))}
                ListHeaderComponent={header}
                ListFooterComponent={
                    asks.length === 0 && !elsewhere && (session?.undelivered.length ?? 0) === 0 ? null : (
                        <View className="gap-3">
                            {undelivered}
                            {elsewhere && session !== null ? (
                                <AnswerElsewhere session={session} testID="live-session-answer-elsewhere" />
                            ) : null}
                            {asks.map((item) => (
                                <SessionAskPanel
                                    key={item.id}
                                    connection={connection}
                                    item={item}
                                    now={waitingList?.now ?? Date.now()}
                                    done={refreshAll}
                                />
                            ))}
                        </View>
                    )
                }
                refreshControl={refreshControl}
                // It scrolls under iOS's bar, padded by hand: UIKit's inset would move the end the list keeps.
                contentInsetAdjustmentBehavior="never"
                contentContainerStyle={{ padding: 16, paddingTop: 16 + barInset }}
            />
            {/* Until the transcript's first answer, a placeholder where it will be: the page never opens
                blank (the 6053 feedback). A failed read says so in the banners instead. */}
            {view.readAt === null && view.problems.since === null && !gone ? (
                <View
                    pointerEvents="none"
                    className="absolute inset-0 items-center justify-center gap-3"
                    testID="live-session-reading"
                >
                    <ActivityIndicator accessibilityLabel={READING_TRANSCRIPT} />
                    <Text tone="muted">{READING_TRANSCRIPT}</Text>
                </View>
            ) : null}
            {/* Over the transcript, under the bar, as in Socio's chat: a failure or the session ending
                shows wherever the person has scrolled, and moves nothing in the list. */}
            <View
                pointerEvents="box-none"
                className="absolute right-0 left-0 gap-3 px-4"
                style={{ top: barInset + 8 }}
                testID="live-session-status"
            >
                {/* A session that ended answers the transcript with a refusal: "ended" says it. */}
                <FailureBanners states={gone ? [state] : [state, ...transcriptStates(view, reader), waiting.state]} />
                {/* No list read yet: the session may still wait on something, which isn't "nothing". */}
                {!gone && waiting.state.kind === 'failed' && waiting.state.list === null ? (
                    <Banner tone="warning">{ASKS_UNREAD}</Banner>
                ) : null}
                {gone ? <Banner tone="info">{SESSION_GONE}</Banner> : null}
                {view.unreadable > 0 ? <Banner tone="warning">{UNREADABLE(view.unreadable)}</Banner> : null}
            </View>
            {/* Under the list and riding the keyboard, as Socio's composer: a reply growing to several
                lines pushes the list up, never its Send button out of view. */}
            <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
                {working || session?.reply === true ? (
                    <View className="gap-3 px-4 pt-2" style={{ paddingBottom: insets.bottom + 8 }}>
                        {working ? <Working since={since} /> : null}
                        {elsewhere && session?.reply === true ? (
                            <Text variant="footnote" tone="muted" testID="live-session-reply-waits">
                                {REPLY_WAITS_FOR_PROMPT}
                            </Text>
                        ) : null}
                        {session?.reply === true ? (
                            <SessionReply
                                connection={connection}
                                session={session}
                                done={replied}
                                again={again}
                                restored={restored}
                            />
                        ) : null}
                    </View>
                ) : (
                    <View style={{ height: insets.bottom }} />
                )}
            </KeyboardStickyView>
        </View>
    );
}

/**
 * The bar (board S2): the session's name, its state and account under it, the two together and (i)
 * opening its info (S3), as a task's chat does. No chips: the broker links no task or goal to an
 * interactive session. No ⋯: Stop and Move are task actions, and the broker has none for an
 * interactive session.
 */
function useSessionBar(id: string, session: FactorySession | null, state: string | null, reason: string | null) {
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    const title = session?.name ?? 'Session';
    // Waiting on you says what for, in the account's place (socio-230); any other state names the account.
    const subtitle =
        state === null ? null : reason === null ? liveSubtitle(state, session?.account ?? null) : `${state}: ${reason}`;
    useNativeBar({
        title,
        // No hard scroll edge: it landed only after the push (socio-223). The route's own blurred bar (app.tsx)
        // keeps the transcript from showing through the two-line title from the first frame.
        // (i) opens its info, as the title does (board S2); no ⋯ (see above).
        right:
            session === null
                ? []
                : [
                      {
                          id: 'live-session-info',
                          label: 'Details',
                          symbol: 'info.circle',
                          icon: 'info',
                          iconOnly: true,
                          hint: "Shows this session's details",
                          onPress: () => navigation.navigate('SessionInfo', { session: id }),
                      },
                  ],
        titleView: {
            signature: `${title}|${subtitle ?? ''}|${session === null ? '' : 'info'}`,
            element: () => (
                <TapTitle
                    testID="live-session-title"
                    label={subtitle === null ? title : `${title}, ${subtitle}`}
                    hint="Shows this session's details"
                    onPress={session === null ? null : () => navigation.navigate('SessionInfo', { session: id })}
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
    });
}

/** "Working · 12 s" while the broker says it works, counted each second on this phone; the broker names no step, so no "on …". */
function Working({ since }: { readonly since: number | null }) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);
    return <WorkingLine text={workingLine(since, now)} testID="live-session-working" />;
}

/** Earlier messages: read in by themselves as the list nears its top, and with this button too. */
function Earlier({ reader, view }: { readonly reader: TranscriptReader; readonly view: TranscriptView }) {
    if (view.loadingEarlier) {
        return (
            <View className="items-center p-2">
                <ActivityIndicator accessibilityLabel="Reading earlier messages" />
            </View>
        );
    }
    return view.earlier ? (
        <FactoryButton
            label={EARLIER}
            accessibilityHint={EARLIER_HINT}
            variant="ghost"
            onPress={() => void reader.loadEarlier()}
        />
    ) : null;
}

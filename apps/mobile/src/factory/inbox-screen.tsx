import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import {
    acknowledgeResult,
    acknowledgeSession,
    type BrokerConnection,
    type WaitingResult,
    type WaitingSession,
} from '../net/factory/waiting';
import { Banner, Screen, Text, usePullToRefresh } from '../ui';

import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import {
    finishedLine,
    INBOX_EMPTY,
    INBOX_EMPTY_NEXT,
    inboxBadge,
    inboxEmpty,
    inboxSections,
    KIND_WORD,
    type NeedsYou,
    needsYouCards,
    questionKey,
    sessionStateWord,
    shortAge,
    unreadableLine,
    sessionAsksLine,
    endedCheckNote,
} from './inbox-view';
import { FactoryButton, TapCard } from './phone-ui';
import { ENDED_NOT_ANSWERED, ENDED_NOT_DECIDED, taskEnded } from './sessions-view';
import { useWaiting } from './use-waiting';
import { useWork } from './use-work';
import { SIGN_IN_NEEDED, ago } from './waiting-view';

// Inbox (board I1): what needs you, newest first, then what finished. A question opens the answer
// sheet, an approval the approval sheet (both in this tab's stack, over the list); a finished item is
// dismissed in place. The tab's badge counts what needs you. The list is the broker's
// (`GET /api/waiting`), read again after every action and on every change signal.

export type InboxStack = {
    InboxRoot: undefined;
    InboxAnswer: { task: string; question: string };
    InboxApproval: { id: number };
    InboxSession: { task: string };
};

type Navigation = NativeStackNavigationProp<InboxStack, 'InboxRoot'>;

const EDGES = ['right', 'bottom', 'left'] as const;

export function InboxScreen() {
    const connection = useConnection();
    return connection === null ? (
        <Screen testID="inbox-screen" edges={EDGES} centered>
            <Banner tone="info">{SIGN_IN_NEEDED}</Banner>
        </Screen>
    ) : (
        <ConnectedInbox connection={connection} />
    );
}

function ConnectedInbox({ connection }: { readonly connection: BrokerConnection }) {
    const navigation = useNavigation<Navigation>();
    const { state, refresh } = useWaiting(connection);
    // Which tasks have ended: their open questions and approvals can't be answered any more.
    const work = useWork(connection);
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([refresh(), work.refresh()]);
    });
    const list = state.kind === 'loading' ? null : state.list;
    const workList = work.state.kind === 'loading' ? null : work.state.list;
    const ended = new Set((workList?.tasks ?? []).filter((task) => taskEnded(task.state)).map((task) => task.id));
    const sections = list === null ? null : inboxSections(list, ended);
    const badge = sections === null ? undefined : inboxBadge(sections);
    useEffect(() => {
        // The badge sits on the tab, which is this stack's parent.
        navigation.getParent()?.setOptions({ tabBarBadge: badge });
    }, [navigation, badge]);
    const now = list?.now ?? Date.now();
    const cards = sections === null ? [] : needsYouCards(sections);
    const unreadable = sections === null ? null : unreadableLine(sections);
    const sessionAsks = sections === null ? null : sessionAsksLine(sections);
    const endedNote = endedCheckNote(work.state, sections);
    return (
        <Screen testID="inbox-screen" edges={EDGES} refreshControl={refreshControl}>
            <FailureBanners states={[state, work.state]} />
            {endedNote === null ? null : (
                <Banner tone="warning" testID="inbox-ended-unchecked">
                    {endedNote}
                </Banner>
            )}
            {unreadable === null ? null : <Banner tone="warning">{unreadable}</Banner>}
            {sessionAsks === null ? null : (
                <Banner tone="warning" testID="inbox-session-asks">
                    {sessionAsks}
                </Banner>
            )}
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
            {cards.length > 0 ? (
                <View className="gap-3">
                    <View className="flex-row items-baseline justify-between">
                        <Text variant="title3" weight="bold">
                            Needs you
                        </Text>
                        <Text tone="muted">{String(cards.length)}</Text>
                    </View>
                    {cards.map((item) =>
                        item.type === 'session' ? (
                            <SessionCard
                                key={`s:${item.session}:${item.rev}`}
                                item={item}
                                now={now}
                                connection={connection}
                                done={refresh}
                            />
                        ) : (
                            <NeedsYouCard key={cardKey(item)} item={item} now={now} navigation={navigation} />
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
                        <UnansweredCard key={cardKey(item)} item={item} now={now} />
                    ))}
                </View>
            ) : null}
            {sections !== null && sections.finished.length > 0 ? (
                <View className="gap-3">
                    <Text variant="title3" weight="bold">
                        Finished
                    </Text>
                    {sections.finished.map((item) => (
                        <FinishedRow
                            key={`${item.task}:${item.rev}`}
                            item={item}
                            now={now}
                            connection={connection}
                            done={refresh}
                        />
                    ))}
                </View>
            ) : null}
        </Screen>
    );
}

const cardKey = (item: NeedsYou) => (item.type === 'approval' ? `a:${item.id}` : `q:${questionKey(item)}`);

function NeedsYouCard({
    item,
    now,
    navigation,
}: {
    readonly item: NeedsYou;
    readonly now: number;
    readonly navigation: Navigation;
}) {
    const open = () =>
        item.type === 'approval'
            ? navigation.navigate('InboxApproval', { id: item.id })
            : navigation.navigate('InboxAnswer', { task: item.task, question: item.question });
    const word = KIND_WORD[item.type];
    return (
        <TapCard onPress={open} testID={`inbox-${item.type}-${item.task}`}>
            <View className="flex-row items-center gap-2">
                <Text variant="footnote" weight="semibold" tone={item.type === 'approval' ? 'primary' : 'default'}>
                    {word}
                </Text>
                <Text variant="footnote" tone="muted" className="flex-1" numberOfLines={1}>
                    {item.label}
                </Text>
                <Text variant="footnote" tone="muted">
                    {shortAge(item.at, now)}
                </Text>
            </View>
            <Text variant="body" numberOfLines={3}>
                {item.text}
            </Text>
            <View className="flex-row justify-end">
                <FactoryButton
                    label={item.type === 'approval' ? 'Approve…' : 'Reply'}
                    variant={item.type === 'approval' ? 'tinted' : 'ghost'}
                    // Several cards have a Reply: the hint says which one this is.
                    accessibilityHint={`${word} from ${item.label}: ${item.text}`}
                    onPress={open}
                />
            </View>
        </TapCard>
    );
}

/** Text as a sentence: a period unless it already ends with one, or with ? or !. */
const sentence = (text: string) => (/[.?!]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/** A question or approval its task left open when it ended: what it asked and when, never a Reply. */
function UnansweredCard({ item, now }: { readonly item: NeedsYou; readonly now: number }) {
    const word = KIND_WORD[item.type];
    const line = item.type === 'approval' ? ENDED_NOT_DECIDED : ENDED_NOT_ANSWERED;
    return (
        <View
            accessible
            accessibilityLabel={`${word} from ${item.label}, ${ago(item.at, now)}. ${sentence(item.text)} ${line}.`}
            className="gap-1 rounded-3xl border border-border bg-card p-4"
            testID={`inbox-unanswered-${item.type}-${item.task}`}
        >
            <View className="flex-row items-center gap-2">
                <Text variant="footnote" weight="semibold" tone="muted">
                    {word}
                </Text>
                <Text variant="footnote" tone="muted" className="flex-1" numberOfLines={1}>
                    {item.label}
                </Text>
                <Text variant="footnote" tone="muted">
                    {shortAge(item.at, now)}
                </Text>
            </View>
            <Text variant="body" tone="muted" numberOfLines={3}>
                {item.text}
            </Text>
            <Text variant="footnote" tone="muted">
                {line}
            </Text>
        </View>
    );
}

function FinishedRow({
    item,
    now,
    connection,
    done,
}: {
    readonly item: WaitingResult;
    readonly now: number;
    readonly connection: BrokerConnection;
    readonly done: () => Promise<void>;
}) {
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const dismiss = async () => {
        setBusy(true);
        setProblem(null);
        await acknowledgeResult(connection, item).catch((error: unknown) =>
            setProblem(error instanceof Error ? error.message : 'That did not go through.'),
        );
        setBusy(false);
        await done();
    };
    return (
        <View className="gap-2 rounded-3xl border border-border bg-card p-4" testID={`inbox-result-${item.task}`}>
            <View className="flex-row items-center gap-2">
                <View className="flex-1 gap-0.5">
                    <Text variant="row-title" numberOfLines={1}>
                        {item.goal}
                    </Text>
                    <Text variant="meta" tone={item.state === 'failed' ? 'destructive' : 'muted'} numberOfLines={1}>
                        {finishedLine(item)}
                    </Text>
                </View>
                <Text variant="footnote" tone="muted">
                    {shortAge(item.at, now)}
                </Text>
            </View>
            {item.text === '' ? null : (
                <Text tone="muted" numberOfLines={2}>
                    {item.text}
                </Text>
            )}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <View className="flex-row justify-end">
                <FactoryButton label="Dismiss" variant="ghost" busy={busy} onPress={() => void dismiss()} />
            </View>
        </View>
    );
}

/**
 * An interactive session waiting on you (not a task: it has no question to answer here). Its last
 * message, and Got it, which holds it out of the Inbox until its state changes. Replying comes with
 * the Sessions tab's session page.
 */
function SessionCard({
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
        <View className="gap-2 rounded-3xl border border-border bg-card p-4" testID={`inbox-session-${item.session}`}>
            <View className="flex-row items-center gap-2">
                <Text variant="footnote" weight="semibold">
                    {KIND_WORD.session}
                </Text>
                <Text variant="footnote" tone="muted" numberOfLines={1} className="min-w-0 flex-1">
                    {item.label}
                </Text>
                <Text variant="footnote" tone="muted">
                    {shortAge(item.at, now)}
                </Text>
            </View>
            <Text variant="row-title" numberOfLines={1}>
                {item.name}
            </Text>
            <Text variant="meta" weight="semibold">
                {sessionStateWord(item)}
            </Text>
            {item.text === '' ? null : <Text numberOfLines={4}>{item.text}</Text>}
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
        </View>
    );
}

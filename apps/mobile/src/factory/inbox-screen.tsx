import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { acknowledgeResult, type BrokerConnection, type WaitingResult } from '../net/factory/waiting';
import { Banner, Screen, Text, usePullToRefresh } from '../ui';

import { useConnection } from './connection';
import {
    finishedLine,
    INBOX_EMPTY,
    INBOX_EMPTY_NEXT,
    inboxBadge,
    inboxSections,
    KIND_WORD,
    type NeedsYou,
    questionKey,
    shortAge,
} from './inbox-view';
import { FactoryButton, TapCard } from './phone-ui';
import { useWaiting } from './use-waiting';
import { SIGN_IN_NEEDED } from './waiting-view';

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
    const refreshControl = usePullToRefresh(refresh);
    const list = state.kind === 'loading' ? null : state.list;
    const sections = list === null ? null : inboxSections(list);
    const badge = sections === null ? undefined : inboxBadge(sections);
    useEffect(() => {
        // The badge sits on the tab, which is this stack's parent.
        navigation.getParent()?.setOptions({ tabBarBadge: badge });
    }, [navigation, badge]);
    const now = list?.now ?? Date.now();
    return (
        <Screen testID="inbox-screen" edges={EDGES} refreshControl={refreshControl}>
            {state.kind === 'failed' ? <Banner tone="error">{state.message}</Banner> : null}
            {sections !== null && sections.needsYou.length === 0 && sections.finished.length === 0 ? (
                <View className="items-center gap-1 py-16" testID="inbox-empty">
                    <Text variant="title3" weight="semibold">
                        {INBOX_EMPTY}
                    </Text>
                    <Text tone="muted" className="text-center">
                        {INBOX_EMPTY_NEXT}
                    </Text>
                </View>
            ) : null}
            {sections !== null && sections.needsYou.length > 0 ? (
                <View className="gap-3">
                    <View className="flex-row items-baseline justify-between">
                        <Text variant="title3" weight="bold">
                            Needs you
                        </Text>
                        <Text tone="muted">{String(sections.needsYou.length)}</Text>
                    </View>
                    {sections.needsYou.map((item) => (
                        <NeedsYouCard key={cardKey(item)} item={item} now={now} navigation={navigation} />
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
        <TapCard
            label={`${word} from ${item.label}: ${item.text}`}
            hint={item.type === 'approval' ? 'Opens the request to approve or deny' : 'Opens the question to answer'}
            onPress={open}
            testID={`inbox-${item.type}-${item.task}`}
        >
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
                    onPress={open}
                />
            </View>
        </TapCard>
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

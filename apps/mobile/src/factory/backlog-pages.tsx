import { useIsFocused, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { Fragment } from 'react';
import { Linking, View } from 'react-native';

import { useNativeBar } from '../navigation/native-bar';
import type { BacklogAnswer, BacklogItem } from '../net/factory/backlog';
import type { BrokerConnection } from '../net/factory/waiting';
import { Banner, GroupedCard, RowSeparator, ROW_INSET, Screen, Text, usePullToRefresh } from '../ui';

import {
    BACKLOG_UNAVAILABLE,
    DONE,
    findItem,
    findStream,
    IN_PROGRESS,
    ITEM_GONE,
    itemFacts,
    itemLine,
    itemPlace,
    moreDoneLine,
    NO_ITEMS,
    NOT_IN_WHAT_WAS_READ,
    PROJECT_GONE,
    projectSections,
    stateChip,
    PULL_REQUESTS,
    pullRequestName,
    TO_DO,
    unreadableNote,
    WHAT_TO_DO,
} from './backlog-view';
import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { FactoryCard, TapRow } from './phone-ui';
import type { ProjectsStack } from './projects-screen';
import { useBacklog } from './use-backlog';

// A project (board P2) and a work item (P4) of the factory's backlog, pushed in the Projects tab. The backlog
// has no goals yet, so P2 lists the project's items by state where the board lists goals: in progress, to
// do, and the latest done. P4 says what to do, who holds it, and its pull requests, which open in the browser.
// Read only, as Projects is.

const EDGES = ['right', 'bottom', 'left'] as const;

type ProjectProps = Pick<NativeStackScreenProps<ProjectsStack, 'ProjectsProject'>, 'route'>;
type ItemProps = Pick<NativeStackScreenProps<ProjectsStack, 'ProjectsItem'>, 'route'>;

function SignIn({ testID }: { readonly testID: string }) {
    return (
        <Screen testID={testID} edges={EDGES} grouped centered>
            <Banner tone="info">Sign in to the factory to see its projects.</Banner>
        </Screen>
    );
}

export function ProjectPage({ route }: ProjectProps) {
    const connection = useConnection();
    return connection === null ? (
        <SignIn testID="projects-project" />
    ) : (
        <ConnectedProject connection={connection} id={route.params.project} />
    );
}

function ConnectedProject({ connection, id }: { readonly connection: BrokerConnection; readonly id: string }) {
    const navigation = useNavigation<NativeStackNavigationProp<ProjectsStack>>();
    const backlog = useBacklog(connection, useIsFocused());
    const refreshControl = usePullToRefresh(backlog.refresh);
    const answer = backlog.state.kind === 'loading' ? null : backlog.state.list;
    const stream = findStream(answer, id);
    const sections = stream === null ? null : projectSections(answer, stream.id);
    useNativeBar({ title: stream?.name ?? 'Project' });
    const open = (item: BacklogItem) => () => navigation.navigate('ProjectsItem', { item: item.id });
    const partial = unreadableNote(answer);
    const empty = sections !== null && sections.inProgress.length + sections.toDo.length + sections.done.length === 0;
    return (
        <Screen testID="projects-project" edges={EDGES} grouped refreshControl={refreshControl}>
            <FailureBanners states={[backlog.state]} />
            <Missing answer={answer} found={stream !== null} gone={PROJECT_GONE} partial={partial} />
            {empty && partial === null ? <Text tone="muted">{NO_ITEMS}</Text> : null}
            {sections === null ? null : (
                <>
                    <ItemSection
                        title={IN_PROGRESS}
                        items={sections.inProgress}
                        count={sections.inProgress.length}
                        open={open}
                        testID="project-in-progress"
                    />
                    <ItemSection
                        title={TO_DO}
                        items={sections.toDo}
                        count={sections.toDo.length}
                        open={open}
                        testID="project-to-do"
                    />
                    <ItemSection
                        title={DONE}
                        items={sections.done}
                        count={sections.done.length + sections.moreDone}
                        open={open}
                        testID="project-done"
                    />
                    {sections.moreDone === 0 ? null : <Text tone="muted">{moreDoneLine(sections.moreDone)}</Text>}
                </>
            )}
        </Screen>
    );
}

/**
 * What a page shows when the backlog answered without its project or item: that the backlog isn't shared (an
 * unavailable answer is never "gone"), the partial read's warning (with no claim it's gone when items couldn't be
 * read), or that it's gone.
 */
function Missing({
    answer,
    found,
    gone,
    partial,
}: {
    readonly answer: BacklogAnswer | null;
    readonly found: boolean;
    readonly gone: string;
    readonly partial: string | null;
}) {
    if (answer === null) {
        return null;
    }
    if (!answer.available) {
        return <Text tone="muted">{BACKLOG_UNAVAILABLE}</Text>;
    }
    return (
        <>
            {partial === null ? null : (
                <Banner tone="warning" testID="backlog-partial">
                    {partial}
                </Banner>
            )}
            {found ? null : <Text tone="muted">{partial === null ? gone : NOT_IN_WHAT_WAS_READ}</Text>}
        </>
    );
}

/** One section of a project's items, as one grouped card of rows; nothing when it has none. */
function ItemSection({
    title,
    items,
    count,
    open,
    testID,
}: {
    readonly title: string;
    readonly items: readonly BacklogItem[];
    /** All the section holds, which may be more than its rows (Done shows the latest few). */
    readonly count: number;
    readonly open: (item: BacklogItem) => () => void;
    readonly testID: string;
}) {
    if (items.length === 0) {
        return null;
    }
    return (
        <View className="gap-2" testID={testID}>
            <View className="flex-row items-baseline justify-between">
                <Text variant="section">{title}</Text>
                <Text tone="muted">{String(count)}</Text>
            </View>
            <GroupedCard>
                {items.map((item, index) => {
                    const line = itemLine(item);
                    return (
                        <TapRow
                            key={item.id}
                            bare
                            separated={index > 0}
                            onPress={open(item)}
                            label={`${item.title}, ${line}`}
                            hint="Opens the item."
                            testID={`backlog-item-${item.id}`}
                        >
                            <Text variant="row-title" numberOfLines={2}>
                                {item.title}
                            </Text>
                            <Text variant="meta" numberOfLines={1}>
                                {line}
                            </Text>
                        </TapRow>
                    );
                })}
            </GroupedCard>
        </View>
    );
}

export function ItemPage({ route }: ItemProps) {
    const connection = useConnection();
    useNativeBar({ title: 'Task' });
    return connection === null ? (
        <SignIn testID="projects-item" />
    ) : (
        <ConnectedItem connection={connection} id={route.params.item} />
    );
}

function ConnectedItem({ connection, id }: { readonly connection: BrokerConnection; readonly id: string }) {
    const backlog = useBacklog(connection, useIsFocused());
    const refreshControl = usePullToRefresh(backlog.refresh);
    const answer = backlog.state.kind === 'loading' ? null : backlog.state.list;
    const item = findItem(answer, id);
    const stream = item === null ? null : findStream(answer, item.stream);
    return (
        <Screen testID="projects-item" edges={EDGES} grouped refreshControl={refreshControl}>
            <FailureBanners states={[backlog.state]} />
            <Missing answer={answer} found={item !== null} gone={ITEM_GONE} partial={unreadableNote(answer)} />
            {item === null ? null : <ItemBody item={item} place={itemPlace(item, stream)} />}
        </Screen>
    );
}

const CHIP_DOT = {
    working: 'size-2 rounded-full bg-tone-emerald',
    quiet: 'size-2 rounded-full bg-muted-foreground',
    done: 'size-2 rounded-full bg-muted-foreground',
} as const;

/** The item's state as a chip (board P4's "● In progress"): a dot by what the state means, and its words. */
function StateChip({ item }: { readonly item: BacklogItem }) {
    const chip = stateChip(item);
    return (
        <View
            accessible
            accessibilityLabel={`State: ${chip.words}`}
            className="flex-row items-center gap-1.5 self-start rounded-full bg-muted px-2.5 py-1"
            testID="item-state-chip"
        >
            <View className={CHIP_DOT[chip.tone]} />
            <Text variant="meta" weight="medium" numberOfLines={1}>
                {chip.words}
            </Text>
        </View>
    );
}

function ItemBody({ item, place }: { readonly item: BacklogItem; readonly place: string }) {
    const facts = itemFacts(item, Date.now());
    return (
        <>
            <View className="gap-2">
                <View accessible className="gap-0.5">
                    <Text variant="title">{item.title}</Text>
                    <Text tone="muted">{place}</Text>
                </View>
                <StateChip item={item} />
            </View>
            {item.statement.trim() === '' ? null : (
                // Board P4: what to do leads the page, under the title and its state.
                <View className="gap-2" testID="item-statement">
                    <Text variant="subheadline" weight="semibold" tone="muted" className="px-4">
                        {WHAT_TO_DO}
                    </Text>
                    <FactoryCard className="rounded-3xl p-4">
                        <Text>{item.statement}</Text>
                    </FactoryCard>
                </View>
            )}
            <GroupedCard testID="item-facts">
                {facts.map((entry, index) => (
                    <Fragment key={entry.label}>
                        {index === 0 ? null : <RowSeparator inset={ROW_INSET} />}
                        <View
                            accessible
                            accessibilityLabel={`${entry.label}: ${entry.value}`}
                            className="min-h-12 flex-row items-center justify-between gap-3 px-4 py-3"
                        >
                            <Text>{entry.label}</Text>
                            <Text tone="muted" numberOfLines={1} className="min-w-0 shrink text-right">
                                {entry.value}
                            </Text>
                        </View>
                    </Fragment>
                ))}
            </GroupedCard>
            {item.pullRequests.length === 0 ? null : (
                <View className="gap-2" testID="item-pull-requests">
                    <Text variant="section">{PULL_REQUESTS}</Text>
                    <GroupedCard>
                        {item.pullRequests.map((url, index) => (
                            <TapRow
                                key={url}
                                bare
                                separated={index > 0}
                                onPress={() => void Linking.openURL(url).catch(() => {})}
                                label={pullRequestName(url)}
                                hint="Opens the pull request in the browser."
                                testID={`item-pr-${index}`}
                            >
                                <Text variant="row-title" numberOfLines={1}>
                                    {pullRequestName(url)}
                                </Text>
                            </TapRow>
                        ))}
                    </GroupedCard>
                </View>
            )}
        </>
    );
}

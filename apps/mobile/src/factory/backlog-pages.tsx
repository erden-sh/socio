import { useIsFocused, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { Fragment, useEffect, useState } from 'react';
import { Linking, View } from 'react-native';

import { useNativeBar } from '../navigation/native-bar';
import { type BacklogAnswer, type BacklogItem, loadBacklogItem } from '../net/factory/backlog';
import { withDeadline } from '../net/factory/deadline';
import type { FactorySession } from '../net/factory/sessions';
import type { BrokerConnection } from '../net/factory/waiting';
import { AppSymbol, Banner, GroupedCard, RowSeparator, ROW_INSET, Screen, Text, usePullToRefresh } from '../ui';

import {
    BACKLOG_ADMINS_ONLY,
    STATEMENT_CUT,
    BACKLOG_UNAVAILABLE,
    DONE,
    findItem,
    findStream,
    holderLine,
    type HolderRow,
    holderSession,
    ITEM_GONE,
    itemFacts,
    itemLine,
    itemPlace,
    moreLine,
    NO_ITEMS,
    NOBODY_YET,
    NOT_IN_WHAT_WAS_READ,
    PROJECT_GONE,
    projectHolders,
    projectSection,
    projectSections,
    SECTION_EMPTY,
    SECTION_SHOWN,
    stateChip,
    PULL_REQUEST,
    PULL_REQUESTS,
    pullRequestRows,
    SESSION,
    SESSIONS,
    unreadableNote,
    WHAT_TO_DO,
} from './backlog-view';
import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { FailureBanners } from './failure-banners';
import { FactoryCard, SectionTitle, TapRow } from './phone-ui';
import type { ProjectsStack } from './projects-screen';
import { SessionAvatar } from './session-avatar';
import { agentWords, avatarLook, sessionAvatar } from './session-avatar-view';
import { RowBody } from './sessions-screen';
import { holderSessionRow, rowLabel } from './sessions-view';
import { useBacklog } from './use-backlog';
import { useFactoryResource } from './use-resource';

// A project (board P2) and a work item (P4) of the factory's backlog, pushed in the Projects tab. The backlog
// has no goals yet, so P2 lists the project's items by state where the board lists goals (the lead's decision):
// a group per state, the in-progress states first, then the latest done, each section's first five and an "N more" row
// that opens the whole section on its own page (a project's Inbox can hold over a hundred). P4 says what to do (read whole when
// the list cut it), who holds it, and its pull requests, which open in the browser. Read only, as Projects is.
// Sessions (factory-372): P2 lists who holds the project's in-progress items, and P4's Session row who holds the item;
// each opens its live session when the phone push has one by exactly that name (backlog-view.ts holderSession).

const EDGES = ['right', 'bottom', 'left'] as const;

type ProjectProps = Pick<NativeStackScreenProps<ProjectsStack, 'ProjectsProject'>, 'route'>;
type SectionProps = Pick<NativeStackScreenProps<ProjectsStack, 'ProjectsSection'>, 'route'>;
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

/**
 * The live sessions, read only while `active` (the page shows and something is held): a holder's row opens one only
 * when its name is the holder's. `sessions` is null until read, or when the read failed with nothing kept; `states`
 * holds the read for the page's failure banners while it matters (something is held), and `refresh` reads it again
 * on a pull then.
 */
function useLiveSessions(connection: BrokerConnection, active: boolean) {
    const read = useFactoryResource(connection, 'sessions', { active });
    const list = read.state.kind === 'loading' ? null : read.state.list;
    const sessions: readonly FactorySession[] | null = list?.sessions ?? null;
    return {
        sessions,
        /** The broker's clock the list came with, which its sessions' times are on (as the Sessions tab uses). */
        now: list?.now ?? null,
        states: active ? [read.state] : [],
        refresh: active ? read.refresh : () => Promise.resolve(),
    };
}

/** What opens a holder's live session, or null when the push has none by its name. */
function useOpenSession(): (session: FactorySession | null) => (() => void) | null {
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    return (session) => (session === null ? null : () => navigation.navigate('LiveSession', { id: session.id }));
}

function ConnectedProject({ connection, id }: { readonly connection: BrokerConnection; readonly id: string }) {
    const navigation = useNavigation<NativeStackNavigationProp<ProjectsStack>>();
    const focused = useIsFocused();
    const backlog = useBacklog(connection, focused);
    const answer = backlog.state.kind === 'loading' ? null : backlog.state.list;
    const stream = findStream(answer, id);
    const sections = stream === null ? null : projectSections(answer, stream.id);
    const holders = stream === null ? [] : projectHolders(answer, stream.id);
    const live = useLiveSessions(connection, focused && holders.length > 0);
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([backlog.refresh(), live.refresh()]);
    });
    const openSession = useOpenSession();
    useNativeBar({ title: stream?.name ?? 'Project' });
    const open = (item: BacklogItem) => () => navigation.navigate('ProjectsItem', { item: item.id });
    const more = (state: string | null) => () => navigation.navigate('ProjectsSection', { project: id, state });
    const partial = unreadableNote(answer);
    const empty = sections !== null && sections.groups.length + sections.done.length === 0;
    return (
        <Screen testID="projects-project" edges={EDGES} grouped refreshControl={refreshControl}>
            <FailureBanners states={[backlog.state, ...live.states]} />
            <Missing answer={answer} found={stream !== null} gone={PROJECT_GONE} partial={partial} />
            {empty && partial === null ? <Text tone="muted">{NO_ITEMS}</Text> : null}
            {sections === null ? null : (
                <>
                    {sections.groups.map((group) => (
                        <ItemSection
                            key={group.state}
                            title={group.title}
                            items={group.items}
                            open={open}
                            more={more(group.state)}
                            testID={`project-state-${group.state}`}
                        />
                    ))}
                    <HolderSection holders={holders} live={live.sessions} openSession={openSession} />
                    <ItemSection
                        title={DONE}
                        items={sections.done}
                        open={open}
                        more={more(null)}
                        testID="project-done"
                    />
                </>
            )}
        </Screen>
    );
}

export function SectionPage({ route }: SectionProps) {
    const connection = useConnection();
    return connection === null ? (
        <SignIn testID="projects-section" />
    ) : (
        <ConnectedSection connection={connection} project={route.params.project} state={route.params.state} />
    );
}

/** One section of a project page whole (P2's "N more"): every item in one state, or every done one, the latest first. */
function ConnectedSection({
    connection,
    project,
    state,
}: {
    readonly connection: BrokerConnection;
    readonly project: string;
    readonly state: string | null;
}) {
    const navigation = useNavigation<NativeStackNavigationProp<ProjectsStack>>();
    const backlog = useBacklog(connection, useIsFocused());
    const refreshControl = usePullToRefresh(backlog.refresh);
    const answer = backlog.state.kind === 'loading' ? null : backlog.state.list;
    const stream = findStream(answer, project);
    const section = stream === null ? null : projectSection(answer, stream.id, state);
    useNativeBar({ title: section === null ? 'Project' : `${section.title} · ${stream?.name ?? ''}` });
    const open = (item: BacklogItem) => () => navigation.navigate('ProjectsItem', { item: item.id });
    const partial = unreadableNote(answer);
    return (
        <Screen testID="projects-section" edges={EDGES} grouped refreshControl={refreshControl}>
            <FailureBanners states={[backlog.state]} />
            <Missing answer={answer} found={stream !== null} gone={PROJECT_GONE} partial={partial} />
            {section === null ? null : section.items.length === 0 ? (
                partial === null ? (
                    <Text tone="muted">{SECTION_EMPTY}</Text>
                ) : null
            ) : (
                <ItemSection
                    title={section.title}
                    items={section.items}
                    open={open}
                    more={null}
                    testID="section-items"
                />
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
        return <Text tone="muted">{answer.why === 'refused' ? BACKLOG_ADMINS_ONLY : BACKLOG_UNAVAILABLE}</Text>;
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

/** A project's sessions (P2, board "Sessions"): each holder of its in-progress items, opening its live session if any. */
function HolderSection({
    holders,
    live,
    openSession,
}: {
    readonly holders: readonly HolderRow[];
    readonly live: readonly FactorySession[] | null;
    readonly openSession: (session: FactorySession | null) => (() => void) | null;
}) {
    if (holders.length === 0) {
        return null;
    }
    return (
        <View className="gap-2" testID="project-sessions">
            <SectionTitle>{SESSIONS}</SectionTitle>
            <GroupedCard>
                {holders.map((row, index) => {
                    const session = holderSession(row.holder, live);
                    const line = holderLine(row, session);
                    const look = session === null ? avatarLook(null, row.holder, null) : sessionAvatar(session);
                    const agent = agentWords(look);
                    return (
                        <TapRow
                            key={row.holder}
                            bare
                            separated={index > 0}
                            chevron={session !== null}
                            onPress={openSession(session)}
                            label={agent === null ? `${row.holder}, ${line}` : `${row.holder}, ${line}, ${agent}`}
                            hint="Opens the session."
                            testID={`project-session-${row.holder}`}
                        >
                            {/* The shared session avatar: the live session's project and agent, else the holder's letter. */}
                            <View className="flex-row items-center gap-3">
                                <SessionAvatar
                                    look={look}
                                    surface="card"
                                    testID={`project-session-${row.holder}-avatar`}
                                />
                                <View className="min-w-0 flex-1 gap-1">
                                    <Text variant="row-title" numberOfLines={1}>
                                        {row.holder}
                                    </Text>
                                    <Text variant="meta" numberOfLines={1}>
                                        {line}
                                    </Text>
                                </View>
                            </View>
                        </TapRow>
                    );
                })}
            </GroupedCard>
        </View>
    );
}

/**
 * One section of a project's items, as one grouped card of rows, its heading counting all it holds; nothing when it has
 * none. With `more`, only the first `SECTION_SHOWN` rows show, then an "N more" row that opens the whole section.
 */
function ItemSection({
    title,
    items,
    open,
    more,
    testID,
}: {
    readonly title: string;
    readonly items: readonly BacklogItem[];
    readonly open: (item: BacklogItem) => () => void;
    /** Opens the whole section; null on that page, which shows every row. */
    readonly more: (() => void) | null;
    readonly testID: string;
}) {
    if (items.length === 0) {
        return null;
    }
    const shown = more === null ? items : items.slice(0, SECTION_SHOWN);
    const rest = items.length - shown.length;
    return (
        <View className="gap-2" testID={testID}>
            <View className="flex-row items-baseline justify-between">
                <SectionTitle>{title}</SectionTitle>
                <Text tone="muted">{String(items.length)}</Text>
            </View>
            <GroupedCard>
                {shown.map((item, index) => {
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
                {rest === 0 || more === null ? null : (
                    <TapRow
                        bare
                        separated
                        chevron
                        onPress={more}
                        label={`${moreLine(rest)}, ${title}`}
                        hint="Opens the whole list."
                        testID={`${testID}-more`}
                    >
                        <Text tone="muted">{moreLine(rest)}</Text>
                    </TapRow>
                )}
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
    const focused = useIsFocused();
    const backlog = useBacklog(connection, focused);
    const [attempt, setAttempt] = useState(0);
    const answer = backlog.state.kind === 'loading' ? null : backlog.state.list;
    const item = findItem(answer, id);
    const stream = item === null ? null : findStream(answer, item.stream);
    const statement = useWholeStatement(connection, item, focused, attempt);
    const live = useLiveSessions(connection, focused && item?.holder != null);
    const session = holderSession(item?.holder ?? null, live.sessions);
    const openSession = useOpenSession();
    // A pull reads the backlog, the live sessions when the item is held, and, for a cut statement, the item whole
    // again (a failed read recovers there).
    const refreshControl = usePullToRefresh(async () => {
        setAttempt((n) => n + 1);
        await Promise.all([backlog.refresh(), live.refresh()]);
    });
    return (
        <Screen testID="projects-item" edges={EDGES} grouped refreshControl={refreshControl}>
            <FailureBanners states={[backlog.state, ...live.states]} />
            <Missing answer={answer} found={item !== null} gone={ITEM_GONE} partial={unreadableNote(answer)} />
            {item === null ? null : (
                <ItemBody
                    item={item}
                    place={itemPlace(item, stream)}
                    statement={statement.text}
                    statementNote={statement.failed ? STATEMENT_CUT : null}
                    session={session}
                    sessionsNow={live.now}
                    openSession={openSession(session)}
                />
            )}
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

/**
 * The item's statement whole: the list's copy when it is whole, or when the list cut it (`statementMore`), the item
 * read alone (`task=`), only while the page shows. A whole copy is kept only for the list's copy it was read for (the
 * same cut text and change time): an edited item reads again, and a statement no longer cut shows the list's.
 * Until that answers, or if it fails, the cut copy shows, which ends with "…"; a failure says so, and a pull
 * (`attempt`) reads it again.
 */
function useWholeStatement(
    connection: BrokerConnection,
    item: BacklogItem | null,
    active: boolean,
    attempt: number,
): { readonly text: string; readonly failed: boolean } {
    const [whole, setWhole] = useState<{ readonly key: string; readonly statement: string } | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const id = item?.id ?? null;
    const cut = item?.statementMore === true;
    const listed = item?.statement ?? '';
    const key = `${id ?? ''}\n${String(item?.updatedAt ?? '')}\n${listed}`;
    useEffect(() => {
        if (id === null || !cut || !active) {
            return undefined;
        }
        const scope = new AbortController();
        withDeadline((signal) => loadBacklogItem(connection, id, signal), scope.signal).then(
            (read) => {
                if (read !== null && !scope.signal.aborted) {
                    setWhole({ key, statement: read.statement });
                    setFailed(null);
                }
            },
            () => {
                if (!scope.signal.aborted) {
                    setFailed(key);
                }
            },
        );
        return () => scope.abort();
    }, [connection, id, cut, key, active, attempt]);
    const read = cut && whole !== null && whole.key === key;
    return { text: read ? whole.statement : listed, failed: cut && !read && failed === key };
}

function ItemBody({
    item,
    place,
    statement,
    statementNote,
    session,
    sessionsNow,
    openSession,
}: {
    readonly item: BacklogItem;
    /** The live session that holds it, by the holder's name, or null. */
    readonly session: FactorySession | null;
    /** The sessions list's broker clock, for the session's time. */
    readonly sessionsNow: number | null;
    readonly openSession: (() => void) | null;
    readonly place: string;
    readonly statement: string;
    /** Under a cut statement whose whole read failed: that it is cut, and a pull tries again. */
    readonly statementNote: string | null;
}) {
    const facts = itemFacts(item, Date.now());
    const prs = pullRequestRows(item);
    return (
        <>
            <View className="gap-2">
                {/* Board P4: the title under the bar at a heading's size (26 pt there), not the bar's large title. */}
                <View accessible accessibilityRole="header" className="gap-0.5">
                    <Text variant="heading" testID="item-title">
                        {item.title}
                    </Text>
                    <Text tone="muted">{place}</Text>
                </View>
                <StateChip item={item} />
            </View>
            {statement.trim() === '' ? null : (
                // Board P4: what to do leads the page, under the title and its state.
                <View className="gap-2" testID="item-statement">
                    <SectionTitle>{WHAT_TO_DO}</SectionTitle>
                    <FactoryCard className="gap-1 rounded-3xl p-4">
                        <Text>{statement}</Text>
                        {statementNote === null ? null : (
                            <Text variant="meta" tone="muted" testID="item-statement-cut">
                                {statementNote}
                            </Text>
                        )}
                    </FactoryCard>
                </View>
            )}
            {/* Board P4's Session: who holds it (its worker seat's session), opening that session when it is live. */}
            <View className="gap-2" testID="item-session">
                <SectionTitle>{SESSION}</SectionTitle>
                <GroupedCard>
                    {session === null ? (
                        <TapRow
                            bare
                            onPress={null}
                            label={`${SESSION}: ${item.holder ?? NOBODY_YET}`}
                            testID="item-session-row"
                        >
                            <Text
                                variant="row-title"
                                tone={item.holder === null ? 'muted' : undefined}
                                numberOfLines={1}
                            >
                                {item.holder ?? NOBODY_YET}
                            </Text>
                        </TapRow>
                    ) : (
                        <LiveSessionRow session={session} open={openSession} now={sessionsNow} />
                    )}
                </GroupedCard>
            </View>
            {prs.length === 0 ? null : (
                // Board P4's "Pull request": its icon, title, then its state and checks, opening it in the browser.
                <View className="gap-2" testID="item-pull-requests">
                    <SectionTitle>{prs.length === 1 ? PULL_REQUEST : PULL_REQUESTS}</SectionTitle>
                    <GroupedCard>
                        {prs.map((pr, index) => (
                            <TapRow
                                key={pr.url}
                                bare
                                chevron
                                separated={index > 0}
                                onPress={() => void Linking.openURL(pr.url).catch(() => {})}
                                label={pr.line === null ? pr.title : `${pr.title}, ${pr.line}`}
                                hint="Opens the pull request in the browser."
                                testID={`item-pr-${index}`}
                            >
                                <View className="flex-row items-center gap-3">
                                    <AppSymbol name="git-pull-request" size={20} color="muted-foreground" />
                                    <View className="min-w-0 flex-1 gap-0.5">
                                        <Text variant="row-title" numberOfLines={1}>
                                            {pr.title}
                                        </Text>
                                        {pr.line === null ? null : (
                                            <Text variant="meta" numberOfLines={1}>
                                                {pr.line}
                                            </Text>
                                        )}
                                    </View>
                                </View>
                            </TapRow>
                        ))}
                    </GroupedCard>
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
        </>
    );
}

/**
 * A holder's live session as board P4's Session row: its avatar letter, then the Sessions tab's row inside (its name
 * and time, "state · account", and the last thing it said when the push has it), opening the session.
 */
function LiveSessionRow({
    session,
    open,
    now: brokerNow,
}: {
    readonly session: FactorySession;
    readonly open: (() => void) | null;
    /** The sessions list's broker clock: `since` is on it. This phone's clock only when there is none. */
    readonly now: number | null;
}) {
    const now = brokerNow ?? Date.now();
    const row = holderSessionRow(session);
    return (
        <TapRow
            bare
            chevron
            onPress={open}
            label={`${SESSION}: ${rowLabel(row, now)}`}
            hint="Opens the session."
            testID="item-session-row"
        >
            <RowBody row={row} now={now} titleFirst avatar="card" />
        </TapRow>
    );
}

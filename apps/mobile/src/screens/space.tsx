import { useIsFocused, useNavigation } from '@react-navigation/native';
import type { StaticScreenProps } from '@react-navigation/native';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, type TextInputInstance, View } from 'react-native';
import type { SearchBarCommands } from 'react-native-screens';

import { MODULE_IDS } from '@socio/shared/modules';
import type { Space } from '@socio/shared/types';

import { fileUrl } from '../chat/attachment-tray';
import { saidMenu } from '../chat/long-press';
import { useSay } from '../i18n/use-t';
import type { Line } from '../i18n/words';
import {
    useAllPageConflicts,
    useCollections,
    useHasWorkspaceScope,
    useLiveQuery,
    useSpaceItems,
    useSpacePages,
    useSyncStatus,
    useWorkspaceListed,
    useWorkspaceScope,
} from '../live';
import { barSearch } from '../navigation/bar-items';
import { useNativeBar } from '../navigation/native-bar';
import { datasetAction, pageAction, TABS } from '../navigation/tabs';
import { useFirstFrameWithData } from '../platform/cold-start';
import { useEmbedPicture } from '../platform/image-cache';
import { spaceScreen } from '../shell/last-screen';
import { moduleEntry } from '../shell/modules';
import { LONG_PRESS_TO_MENU } from '../shell/native-menu';
import { offersFolders } from '../shell/page-menus';
import { itemsQuery, pagesQuery, shellQuery, shellRows, spacesQuery } from '../shell/queries';
import {
    canPlaceIn,
    datasetCount,
    datasetsInSpaces,
    type ItemRow,
    libraryTree,
    OPENS_DATASET,
    spaceItemRows,
} from '../shell/space-items';
import {
    HIDE_SUBPAGES,
    IN_PAGE_TEXT,
    LIBRARY_VIEWS,
    LIBRARY_VIEWS_LABEL,
    librarySearch,
    type LibrarySearchView,
    type LibraryView,
    NEW_FOLDER_LINE,
    NEW_PAGE_LINE,
    NO_PAGES,
    NO_PAGES_LINE,
    OPENS_FOLDER,
    OPENS_PAGE,
    PAGE_SEARCH_LABEL,
    pageCount,
    recentPages,
    type RecentPageRow,
    SHOW_SUBPAGES,
    SPACE_GONE,
    spaceHeading,
    spaceIntro,
    WAITING,
    spaceUnavailable,
    toggleExpanded,
    type TreeRow,
} from '../shell/space-library';
import { type SpaceTab, tabSection } from '../shell/space-sections';
import { isFolder } from '../sync/page-manage';
import { isLocalPage } from '../sync/page-save';
import { createServerSearch } from '../sync/server-search';
import { spaceSection } from '../sync/space-sections';
import {
    AppSymbol,
    RowSeparator,
    rowMinHeight,
    Screen,
    SearchField,
    SegmentedControl,
    SquircleImage,
    Text,
    ToneTile,
    usePullToRefresh,
} from '../ui';
import {
    type EmptyFill,
    EmptyState,
    NOT_SHARED_LINE,
    SearchEmptyState,
    useEmptyFill,
    useWayBack,
} from '../ui/empty-state';
import { searchEmpty } from '../ui/search-empty';

import { ActionMenu, type MenuRequest } from './action-menu';
import { MOVE_ACTION, useDatasetMove } from './dataset-move';
import { KeepOfflineToggle } from './keep-offline-toggle';
import { MODULE_ICONS } from './module-icons';
import { usePageManage, usePageWrites } from './page-menus';
import { ListRow, PageIntro, Section, StatusBanners, useRememberScreen } from './shell-parts';
import { useSpaceAdmin } from './space-admin-flow';
import { MemoryTab, RadarTab, SpaceTabs } from './space-sections';
import { SettingsTab } from './space-settings';

// A Space's library, read-only:
// the `Space` route at `/spaces/:spaceId`, pushed from the Spaces, Search and
// links. New page and each row's long-press menu (Move, the cover, Delete)
// are the page menus' (screens/page-menus.tsx), laid over the rows at once. Its pages come from the phone's copy in the first frame (a cold start
// onto it reads them before: `preloadKeptSpace`), then the Space's pull and its
// 15 s poll while it shows (`useSpacePages`). Recent lists them by most recent
// change with the excerpt and cover, as the web's library does; All pages is the
// tree from shared's `pageHierarchy`, each parent expanded and collapsed, its
// state said to screen readers. Its header names the Space and holds Keep
// offline. A page opens in the reader. A Space the
// person lost (deleted, or access removed) says so, with no toggle, no pull and
// no poll, and isn't kept as the last screen. Under its heading are the web's
// tabs, Pages, Memory, Radar (screens/space-sections.tsx) and Settings
// (screens/space-settings.tsx): the `SpaceMemory`, `SpaceRadar` and
// `SpaceSettings` routes, at the web's paths, open it on theirs. Its editors'
// actions (a proposal's Approve and Reject, the Settings tab's) are the
// screen's `useSpaceAdmin` (space-admin-flow.tsx), online only.
// Its heading is the web's: the Space's name as the big title beside the
// Spaces-tone folder tile ("module tones stay on page headers"), so the
// header says "Spaces". On Pages, "Search pages" filters the pages the phone
// holds by title and excerpt and, from two characters online, adds the
// server's matches in the Space's page text (`/api/spaces/search?space=`,
// shared/space-library.ts's `librarySearch`); offline it says that needs a
// connection. A folder (CB-426) has the folder icon and says what it holds in
// place of an excerpt; it opens in the page route as the list of its pages. New
// folder sits beside New page once the server knows folders. Its words are
// keys of `app.spaces` (words.ts), said here with `useSay`; titles, excerpts
// and snippets are data. The page menus' words (the long-press menu, the
// sheets it opens) are `app.pages`' and the web's, said in page-menus.tsx; the
// empty search's Clear search stays English until its wave.

const SPACES = moduleEntry(MODULE_IDS.spaces);
const DATA = moduleEntry(MODULE_IDS.data);

export function SpaceScreen({ route }: StaticScreenProps<{ spaceId: string }>) {
    return useHasWorkspaceScope() ? <Space spaceId={route.params.spaceId} tab="pages" /> : null;
}

/** `/spaces/:spaceId/memory`: the Space on its Memory tab. */
export function SpaceMemoryScreen({ route }: StaticScreenProps<{ spaceId: string }>) {
    return useHasWorkspaceScope() ? <Space spaceId={route.params.spaceId} tab="memory" /> : null;
}

/** `/spaces/:spaceId/settings`: the Space on its Settings tab. */
export function SpaceSettingsScreen({ route }: StaticScreenProps<{ spaceId: string }>) {
    return useHasWorkspaceScope() ? <Space spaceId={route.params.spaceId} tab="settings" /> : null;
}

/** `/spaces/:spaceId/radar`: the Space on its Radar tab. */
export function SpaceRadarScreen({ route }: StaticScreenProps<{ spaceId: string }>) {
    return useHasWorkspaceScope() ? <Space spaceId={route.params.spaceId} tab="radar" /> : null;
}

function Space({ spaceId, tab }: { spaceId: string; tab: SpaceTab }) {
    const collections = useCollections();
    const listed = useWorkspaceListed();
    const { data: spaces } = useLiveQuery({ query: spacesQuery(collections) });
    return spaceUnavailable(spaces, spaceId, listed) ? (
        <Unavailable />
    ) : (
        <Library spaceId={spaceId} spaces={spaces} initialTab={tab} />
    );
}

/** A Space the workspace no longer lists: said plainly, nothing pulled or offered. */
function Unavailable() {
    const say = useSay();
    const back = useWayBack('Space');
    useFirstFrameWithData('Space', true);
    useNativeBar({ title: say(TABS.Spaces.label), tone: SPACES.tone });
    return (
        <View testID="space-screen" className="flex-1 bg-screen" collapsable={false}>
            <Screen edges={['right', 'bottom', 'left']}>
                <StatusBanners />
                <EmptyState
                    headline={say(SPACE_GONE)}
                    line={NOT_SHARED_LINE}
                    action={back}
                    testID="space-unavailable"
                />
            </Screen>
        </View>
    );
}

function Library(props: { spaceId: string; spaces: readonly Space[]; initialTab: SpaceTab }) {
    const { spaceId, spaces } = props;
    const [tab, setTab] = useState<SpaceTab>(props.initialTab);
    const navigation = useNavigation();
    const say = useSay();
    const { pages: store } = useWorkspaceScope();
    useRememberScreen(spaceScreen(spaceId));
    const space = useSpacePages(spaceId);
    const { data: synced } = useLiveQuery({
        query: pagesQuery(space.collection),
    });
    const { shown: pages, refused } = usePageWrites(spaceId, synced);
    const manage = usePageManage(spaceId, spaces, pages, refused, synced);
    const [view, setView] = useState<LibraryView>('recent');
    const [query, setQuery] = useState('');
    const barField = useRef<SearchBarCommands>(null);
    const fieldRef = useRef<TextInputInstance>(null);
    const search = usePageSearch(spaceId, query);
    const admin = useSpaceAdmin(spaceId);
    const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
    const heading = spaceHeading(spaces, spaceId);
    // CB-469: with the web's flag, the Space's datasets among its pages (`/items`), Move for its editors.
    const collections = useCollections();
    const { data: shell } = useLiveQuery({ query: shellQuery(collections) });
    const datasets = datasetsInSpaces(shellRows(shell).workspace);
    const itemList = useSpaceItems(spaceId, datasets);
    const { data: heldItems } = useLiveQuery({ query: itemsQuery(itemList.collection) });
    const items = datasets ? heldItems : [];
    const datasetRows = spaceItemRows(items);
    const places = canPlaceIn(spaces.find((item) => item.id === spaceId));
    const move = useDatasetMove(spaces);
    const openItem = (item: ItemRow) => {
        if (item.opens) {
            navigation.dispatch(datasetAction(item.id, spaceId));
        }
    };
    const itemMenu = (item: ItemRow) => ({
        request: item.opens ? move.menu({ id: item.id, title: say(item.title), from: spaceId }, places) : null,
        actions: item.opens && places ? saidMenu([MOVE_ACTION], say) : [],
        act: () => move.open({ id: item.id, title: say(item.title), from: spaceId }),
    });
    // A page whose save waits as a conflict gets a badge.
    const conflicts = useAllPageConflicts();
    const conflicted = new Set(conflicts.map((conflict) => conflict.pageId));
    const recent = recentPages(pages, spaceId, say, conflicted);
    const folders = new Set(pages.filter(isFolder).map((page) => page.id));
    useFirstFrameWithData('Space', recent.length > 0);
    const found = librarySearch({ query, spaceId, rows: recent, pages, server: search });
    const byId = new Map(pages.map((page) => [page.id, page]));
    const rowMenu = (id: string, title: Line) => {
        const page = byId.get(id);
        return page === undefined
            ? {}
            : {
                  request: manage.menu(page, say(title)),
                  onLongPress: LONG_PRESS_TO_MENU,
                  accessibilityActions: manage.accessibilityActions(page),
                  onAccessibilityAction: (name: string) => manage.act(page, name),
              };
    };
    // The page's body from disk first, so the reader draws it in its first frame.
    // A page made here opens once the server has it (its create resolved, the row re-keys).
    const open = (pageId: string) => {
        if (isLocalPage(pageId)) {
            return;
        }
        store.preload(spaceId, pageId).catch((error: unknown) => console.warn('[pages] not read from disk', error));
        navigation.dispatch(pageAction(spaceId, pageId));
    };
    // The system's bar (CB-420): the Space's name as the large title, New page and Keep offline at
    // its end, and on iOS the bar's search field while the pages show (Files' and Notes').
    const searches = tab === 'pages' && (recent.length > 0 || query !== '');
    // Pull to refresh: the Space's pages now, or the tab's radar or memory read again.
    const refreshControl = usePullToRefresh(() =>
        tab === 'pages'
            ? Promise.all([space.pull(), datasets ? itemList.pull() : null])
            : spaceSection(store.sections, spaceId, tabSection(tab)).refresh(),
    );
    useNativeBar({
        title: heading?.name ?? say(TABS.Spaces.label),
        tone: SPACES.tone,
        right: [
            {
                kind: 'custom',
                id: 'space-keep-offline',
                signature: spaceId,
                element: () => <KeepOfflineToggle spaceId={spaceId} />,
            },
            ...(tab === 'pages'
                ? [
                      ...(offersFolders(synced)
                          ? [
                                {
                                    id: 'space-new-folder',
                                    label: say(NEW_FOLDER_LINE),
                                    symbol: 'folder.badge.plus',
                                    icon: 'folder-plus' as const,
                                    iconOnly: true,
                                    onPress: () => manage.newFolder(),
                                },
                            ]
                          : []),
                      {
                          id: 'space-new-page',
                          label: say(NEW_PAGE_LINE),
                          symbol: 'plus',
                          icon: 'plus' as const,
                          iconOnly: true,
                          onPress: manage.newPage,
                      },
                  ]
                : []),
        ],
        ...(searches ? { search: { placeholder: say(PAGE_SEARCH_LABEL), onChange: setQuery, ref: barField } } : {}),
    });
    // The search field is the bar's on iOS: the screen pads by the keyboard itself, and "No matching
    // pages" centers in what shows below the heading (CB-552).
    const inBar = barSearch(Platform.OS);
    const fill = useEmptyFill(false);
    const clearSearch = () => {
        barField.current?.clearText();
        setQuery('');
        (inBar ? barField : fieldRef).current?.focus();
    };
    return (
        <View testID="space-screen" className="flex-1 bg-screen" collapsable={false}>
            <Screen
                edges={['right', 'bottom', 'left']}
                grouped
                refreshControl={refreshControl}
                {...(inBar && searches ? { barKeyboard: fill } : {})}
            >
                <StatusBanners />
                <PageIntro
                    subtitle={spaceIntro(heading, recent.length).map(say).join(' · ')}
                    subtitleLines={2}
                    tile={{ tone: SPACES.tone, icon: MODULE_ICONS[SPACES.icon] }}
                    testID="space-heading"
                />
                <SpaceTabs tab={tab} onTab={setTab} />
                {tab === 'memory' ? (
                    <MemoryTab spaceId={spaceId} isPrivate={heading?.private === true} admin={admin} />
                ) : tab === 'settings' ? (
                    <SettingsTab spaceId={spaceId} name={heading?.name ?? ''} admin={admin} />
                ) : tab === 'radar' ? (
                    <RadarTab spaceId={spaceId} onOpen={open} folders={folders} />
                ) : recent.length === 0 && datasetRows.length === 0 && query === '' ? (
                    <EmptyState
                        tile={{ tone: SPACES.tone, icon: 'file-text' }}
                        headline={say(NO_PAGES)}
                        line={say(NO_PAGES_LINE)}
                        action={{
                            label: say(NEW_PAGE_LINE),
                            onPress: manage.newPage,
                            variant: 'primary',
                            testID: 'space-empty-new-page',
                        }}
                        testID="space-empty"
                    />
                ) : (
                    <>
                        {inBar ? null : (
                            <SearchField
                                ref={fieldRef}
                                label={say(PAGE_SEARCH_LABEL)}
                                value={query}
                                onChangeText={setQuery}
                                testID="space-search"
                            />
                        )}
                        {found.searching ? (
                            <SearchResults
                                found={found}
                                onOpen={open}
                                rowMenu={rowMenu}
                                onClearSearch={clearSearch}
                                fill={fill}
                                query={query}
                            />
                        ) : (
                            <>
                                <ViewPicker view={view} onView={setView} />
                                <Section title={say(pageCount(recent.length))} testID={`space-${view}`}>
                                    {view === 'recent'
                                        ? recent.map((page, index) => (
                                              <RecentRow
                                                  key={page.id}
                                                  page={page}
                                                  first={index === 0}
                                                  onOpen={open}
                                                  menu={rowMenu(page.id, page.title)}
                                              />
                                          ))
                                        : libraryTree(pages, items, spaceId, expanded, say, conflicted).map(
                                              (entry, index) =>
                                                  entry.kind === 'page' ? (
                                                      <TreeRowView
                                                          key={entry.row.id}
                                                          row={entry.row}
                                                          first={index === 0}
                                                          onOpen={open}
                                                          menu={rowMenu(entry.row.id, entry.row.titleLine)}
                                                          onToggle={() =>
                                                              setExpanded(toggleExpanded(expanded, entry.row.id))
                                                          }
                                                      />
                                                  ) : (
                                                      <TreeItemView
                                                          key={entry.item.id}
                                                          item={entry.item}
                                                          depth={entry.depth}
                                                          first={index === 0}
                                                          onOpen={openItem}
                                                          menu={itemMenu(entry.item)}
                                                      />
                                                  ),
                                          )}
                                </Section>
                                {view === 'recent' && datasetRows.length > 0 ? (
                                    <Section title={say(datasetCount(datasetRows.length))} testID="space-datasets">
                                        {datasetRows.map((item, index) => (
                                            <DatasetRow
                                                key={item.id}
                                                item={item}
                                                first={index === 0}
                                                onOpen={openItem}
                                                menu={itemMenu(item)}
                                            />
                                        ))}
                                    </Section>
                                ) : null}
                            </>
                        )}
                    </>
                )}
            </Screen>
            {manage.element}
        </View>
    );
}

/** A row's long-press menu and its accessibility actions, none for a page the phone lacks. */
interface RowMenu {
    /** The system's menu on a long-press (CB-421), the row lifted as its preview. */
    readonly request?: MenuRequest;
    readonly onLongPress?: () => void;
    readonly accessibilityActions?: readonly {
        readonly name: string;
        readonly label: string;
    }[];
    readonly onAccessibilityAction?: (name: string) => void;
}

/**
 * The server's half of the library's search (server-search.ts with the Space's filter), asked while
 * the library shows and the person has typed two characters; nothing offline. Leaving drops it.
 */
function usePageSearch(spaceId: string, query: string) {
    const scope = useWorkspaceScope();
    const offline = useSyncStatus().reconnecting;
    const focused = useIsFocused();
    const [server] = useState(() => createServerSearch({ fetch: scope.fetch, space: spaceId }));
    useEffect(() => () => server.dispose(), [server]);
    useEffect(() => {
        if (focused) {
            server.search(query, offline);
        } else {
            server.forget();
        }
    }, [server, query, offline, focused]);
    return useSyncExternalStore(server.subscribe, server.state);
}

/** What a search found: the phone's matches as Recent's rows, then the server's in the pages' text. */
function SearchResults(props: {
    found: LibrarySearchView;
    onOpen: (id: string) => void;
    rowMenu: (id: string, title: Line) => RowMenu;
    onClearSearch: () => void;
    fill: EmptyFill;
    query: string;
}) {
    const { found, onOpen, rowMenu } = props;
    const say = useSay();
    return (
        <>
            {found.local.length === 0 ? null : (
                <Section title={say(pageCount(found.local.length))} testID="space-search-results">
                    {found.local.map((page, index) => (
                        <RecentRow
                            key={page.id}
                            page={page}
                            first={index === 0}
                            onOpen={onOpen}
                            menu={rowMenu(page.id, page.title)}
                        />
                    ))}
                </Section>
            )}
            {found.text.length === 0 ? null : (
                <Section title={say(IN_PAGE_TEXT)} testID="space-search-text">
                    {found.text.map((hit, index) => (
                        <ListRow
                            key={hit.id}
                            first={index === 0}
                            testID={`space-search-hit-${hit.id}`}
                            leadingSize={44}
                            leading={
                                <ToneTile
                                    tone={SPACES.tone}
                                    icon={hit.folder ? 'folder' : 'file-text'}
                                    surface="card"
                                />
                            }
                            title={say(hit.title)}
                            subtitle={hit.snippet === '' ? null : hit.snippet}
                            subtitleLines={2}
                            meta={
                                <Text variant="meta" numberOfLines={1}>
                                    {say(hit.fresh)}
                                </Text>
                            }
                            accessibilityLabel={hit.label.map(say).join(', ')}
                            accessibilityHint={say(hit.folder ? OPENS_FOLDER : OPENS_PAGE)}
                            onPress={() => onOpen(hit.id)}
                        />
                    ))}
                </Section>
            )}
            {found.line === null ? null : (
                <Text variant="subheadline" tone="muted" className="text-center" testID="space-search-line">
                    {say(found.line)}
                </Text>
            )}
            {found.empty === null ? null : (
                <SearchEmptyState
                    view={searchEmpty({
                        query: props.query,
                        title: say(found.empty.title),
                        line: say(found.empty.line),
                    })}
                    onClearSearch={props.onClearSearch}
                    fill={props.fill}
                    testID="space-search-empty"
                />
            )}
        </>
    );
}

/** Recent or All pages: the platform's segmented control. */
function ViewPicker({ view, onView }: { view: LibraryView; onView: (view: LibraryView) => void }) {
    const say = useSay();
    return (
        <SegmentedControl
            options={LIBRARY_VIEWS.map((item) => ({
                value: item.id,
                label: say(item.label),
                testID: `space-view-${item.id}`,
            }))}
            selected={view}
            onSelect={onView}
            accessibilityLabel={say(LIBRARY_VIEWS_LABEL)}
            testID="space-view"
        />
    );
}

function RecentRow(props: { page: RecentPageRow; first: boolean; onOpen: (id: string) => void; menu: RowMenu }) {
    const { page, first, onOpen, menu } = props;
    const say = useSay();
    const rest = [page.trail, page.waiting ? say(WAITING) : null].filter(Boolean).join(' · ');
    return (
        <ActionMenu request={menu.request ?? null} trigger="longPress">
            <ListRow
                first={first}
                testID={`space-page-${page.id}`}
                leadingSize={44}
                leading={<Cover coverId={page.coverId} coverUpload={page.coverUpload} folder={page.folder} />}
                title={say(page.title)}
                subtitle={say(page.excerpt)}
                subtitleLines={2}
                meta={
                    // The page's meta: the date in tabular figures, the parents' trail beside it.
                    <Text variant="footnote" tone="muted" numberOfLines={1} testID={`space-page-${page.id}-meta`}>
                        <Text variant="meta">{say(page.edited)}</Text>
                        {rest === '' ? '' : ` · ${rest}`}
                    </Text>
                }
                trailing={page.conflict ? <ConflictBadge /> : null}
                accessibilityLabel={page.label.map(say).join(', ')}
                accessibilityHint={say(isLocalPage(page.id) ? WAITING : page.folder ? OPENS_FOLDER : OPENS_PAGE)}
                onPress={() => onOpen(page.id)}
                {...(menu.onLongPress === undefined ? {} : { onLongPress: menu.onLongPress })}
                {...(menu.accessibilityActions === undefined
                    ? {}
                    : { accessibilityActions: menu.accessibilityActions })}
                {...(menu.onAccessibilityAction === undefined
                    ? {}
                    : { onAccessibilityAction: menu.onAccessibilityAction })}
            />
        </ActionMenu>
    );
}

/**
 * A page with a conflict: the conflict banner's warning, in its colors, beside the page menus'
 * "Waiting to send". The row's label says "Changed elsewhere", so the badge is hidden from screen readers.
 */
function ConflictBadge() {
    return (
        <View
            testID="space-page-conflict"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            className="rounded-full border border-paused-banner-border bg-paused-banner p-1"
        >
            <AppSymbol name="triangle-alert" size={14} color="paused-banner-foreground" />
        </View>
    );
}

/**
 * A page's cover as a 44 pt squircle, through the image cache; a new one from the phone's copy while it
 * uploads; the page tile in the Spaces tone without one.
 */
function Cover({
    coverId,
    coverUpload,
    folder,
}: {
    coverId: string | null;
    coverUpload: string | null;
    folder: boolean;
}) {
    if (coverUpload !== null) {
        return <UploadPicture uploadId={coverUpload} />;
    }
    return coverId === null ? (
        <ToneTile
            tone={SPACES.tone}
            icon={folder ? 'folder' : 'file-text'}
            surface="card"
            {...(folder ? { testID: 'space-folder-tile' } : {})}
        />
    ) : (
        <CoverPicture coverId={coverId} />
    );
}

function CoverPicture({ coverId }: { coverId: string }) {
    const picture = useEmbedPicture(coverId);
    return picture.state === 'ready' ? (
        <SquircleImage size={44} source={{ uri: picture.uri }} testID="space-page-cover" />
    ) : (
        <ToneTile tone={SPACES.tone} icon="file-text" surface="card" />
    );
}

function UploadPicture({ uploadId }: { uploadId: string }) {
    const { uploads } = useWorkspaceScope();
    const upload = useSyncExternalStore(uploads.subscribe, () => uploads.get(uploadId));
    return upload === null ? (
        <ToneTile tone={SPACES.tone} icon="file-text" surface="card" />
    ) : (
        <SquircleImage size={44} source={{ uri: fileUrl(upload.path) }} testID="space-page-cover-upload" />
    );
}

/** The step of each level of the tree, in points. */
const INDENT = 20;

function TreeRowView(props: {
    row: TreeRow;
    first: boolean;
    onOpen: (id: string) => void;
    onToggle: () => void;
    menu: RowMenu;
}) {
    const { row, first, onOpen, onToggle, menu } = props;
    const say = useSay();
    const parent = row.children > 0;
    const toggleName = row.expanded ? 'collapse' : 'expand';
    return (
        <View className="flex-row items-center" style={[rowMinHeight(44), { paddingLeft: row.depth * INDENT }]}>
            {/* At the title, past the toggle's 44 pt and the icon. */}
            {first ? null : <RowSeparator inset={row.depth * INDENT + 44 + 20 + 12} />}
            {parent ? (
                // Screen readers reach the toggle as the row's action, with its expanded state.
                <Pressable
                    testID={`space-tree-toggle-${row.id}`}
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    onPress={onToggle}
                    className="size-11 items-center justify-center active:bg-accent"
                >
                    <AppSymbol name={row.expanded ? 'chevron-down' : 'chevron-right'} color="muted-foreground" />
                </Pressable>
            ) : (
                <View className="size-11" />
            )}
            <ActionMenu request={menu.request ?? null} trigger="longPress" style={TREE_ROW_MENU}>
                <Pressable
                    testID={`space-tree-${row.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={row.label.map(say).join(', ')}
                    accessibilityHint={say(row.folder ? OPENS_FOLDER : OPENS_PAGE)}
                    accessibilityState={parent ? { expanded: row.expanded } : undefined}
                    accessibilityActions={[
                        ...(parent
                            ? [
                                  {
                                      name: toggleName,
                                      label: say(row.expanded ? HIDE_SUBPAGES : SHOW_SUBPAGES),
                                  },
                              ]
                            : []),
                        ...(menu.accessibilityActions ?? []),
                    ]}
                    onAccessibilityAction={(event) => {
                        const name = event.nativeEvent.actionName;
                        if (name === toggleName) {
                            onToggle();
                        } else {
                            menu.onAccessibilityAction?.(name);
                        }
                    }}
                    onPress={() => onOpen(row.id)}
                    onLongPress={menu.onLongPress}
                    className="min-h-11 min-w-0 flex-1 flex-row items-center gap-3 py-3 pr-3 active:bg-accent"
                >
                    <AppSymbol name={row.folder ? 'folder' : 'file-text'} color="muted-foreground" />
                    <Text numberOfLines={1} className="min-w-0 flex-1">
                        {say(row.titleLine)}
                    </Text>
                    {row.conflict ? <ConflictBadge /> : null}
                    {parent ? (
                        <Text variant="footnote" tone="muted">
                            {row.children}
                        </Text>
                    ) : null}
                </Pressable>
            </ActionMenu>
        </View>
    );
}

/** The tree row's menu takes the row's width beside its toggle. */
const TREE_ROW_MENU = { flex: 1, minWidth: 0 } as const;

/** An item's menu (CB-469): Move for the Space's editors, none for others. */
interface ItemMenu {
    readonly request: MenuRequest | null;
    readonly actions: readonly { readonly name: string; readonly label: string }[];
    readonly act: () => void;
}

/** A dataset, or an item of a kind this version doesn't know, in Recent's Datasets section. */
function DatasetRow(props: { item: ItemRow; first: boolean; onOpen: (item: ItemRow) => void; menu: ItemMenu }) {
    const { item, first, onOpen, menu } = props;
    const say = useSay();
    return (
        <ActionMenu request={menu.request} trigger="longPress">
            <ListRow
                first={first}
                testID={`space-dataset-${item.id}`}
                leadingSize={44}
                leading={
                    <ToneTile
                        tone={item.opens ? DATA.tone : SPACES.tone}
                        icon={item.opens ? 'table' : 'circle-help'}
                        surface="card"
                    />
                }
                title={say(item.title)}
                subtitle={[item.subtitle, item.badge]
                    .filter((part) => part !== null)
                    .map(say)
                    .join(' · ')}
                accessibilityLabel={item.label.map(say).join(', ')}
                {...(item.opens ? { accessibilityHint: say(OPENS_DATASET), onPress: () => onOpen(item) } : {})}
                {...(menu.request === null
                    ? {}
                    : {
                          onLongPress: LONG_PRESS_TO_MENU,
                          accessibilityActions: menu.actions,
                          onAccessibilityAction: menu.act,
                      })}
            />
        </ActionMenu>
    );
}

/** A dataset in the tree, at its depth under its page: its own icon, no toggle (nothing sits under it). */
function TreeItemView(props: {
    item: ItemRow;
    depth: number;
    first: boolean;
    onOpen: (item: ItemRow) => void;
    menu: ItemMenu;
}) {
    const { item, depth, first, onOpen, menu } = props;
    const say = useSay();
    return (
        <View className="flex-row items-center" style={[rowMinHeight(44), { paddingLeft: depth * INDENT }]}>
            {first ? null : <RowSeparator inset={depth * INDENT + 44 + 20 + 12} />}
            <View className="size-11" />
            <ActionMenu request={menu.request} trigger="longPress" style={TREE_ROW_MENU}>
                <Pressable
                    testID={`space-tree-item-${item.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={item.label.map(say).join(', ')}
                    {...(item.opens ? { accessibilityHint: say(OPENS_DATASET) } : {})}
                    accessibilityActions={menu.actions}
                    onAccessibilityAction={() => menu.act()}
                    onPress={() => onOpen(item)}
                    {...(menu.request === null ? {} : { onLongPress: LONG_PRESS_TO_MENU })}
                    className="min-h-11 min-w-0 flex-1 flex-row items-center gap-3 py-3 pr-3 active:bg-accent"
                >
                    <AppSymbol
                        name={item.opens ? 'table' : 'circle-help'}
                        color={item.opens ? 'primary' : 'muted-foreground'}
                    />
                    <Text numberOfLines={1} className="min-w-0 flex-1">
                        {say(item.title)}
                    </Text>
                    <Text variant="footnote" tone="muted" numberOfLines={1}>
                        {say(item.subtitle)}
                    </Text>
                </Pressable>
            </ActionMenu>
        </View>
    );
}

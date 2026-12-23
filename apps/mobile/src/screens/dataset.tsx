import { type StaticScreenProps, useFocusEffect, useNavigation } from '@react-navigation/native';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import type { ViewListResponse } from '@socio/shared/dataset-views/contract';
import { MODULE_IDS } from '@socio/shared/modules';
import type { SpaceDatasetItem } from '@socio/shared/spaces/space-items';

import { useSay } from '../i18n/use-t';
import type { Words } from '../i18n/words';
import { useCollections, useHasWorkspaceScope, useLiveQuery, useWorkspaceScope } from '../live';
import { useNativeBar } from '../navigation/native-bar';
import { datasetViewAction } from '../navigation/tabs';
import { useFirstFrameWithData } from '../platform/cold-start';
import { tableNote, viewRowSubtitle } from '../shell/dataset-reads';
import { layoutIcon } from '../shell/dataset-view';
import { moduleEntry, moduleTitleLine } from '../shell/modules';
import { itemsQuery, shellQuery, shellRows, spacesQuery } from '../shell/queries';
import {
    DATASET_MISSING,
    DATASET_MISSING_LINE,
    datasetScreen,
    datasetShown,
    datasetsInSpaces,
    type DatasetTableRow,
    OPENS_TABLE,
    OPENS_VIEW,
} from '../shell/space-items';
import { type DatasetPlaceFound, locateDataset } from '../sync/space-items';
import { readViewList } from '../sync/view-reader';
import { createLiveViewSource, type ViewSource } from '../sync/view-source';
import { AppSymbol, Screen, Text, ToneTile, usePullToRefresh } from '../ui';
import { EmptyState, useWayBack } from '../ui/empty-state';

import { MODULE_ICONS } from './module-icons';
import { ListRow, PageIntro, Section, StatusBanners } from './shell-parts';

// A dataset (CB-469, CB-451): the `Dataset` route at the web's
// `/data/datasets/:datasetId`, pushed in the Spaces tab from its Space's tree or
// the Private group. It draws from the item the phone holds (the Space's items,
// or Private's: their name, tables and row counts, offline too), the Data
// module's tone and icon leading its first line. Its tables are listed in their
// order, each with its views (`GET …/views`), which open in DatasetView; a dataset
// in no list the phone holds says so. A link with no Space (the web's path, from
// outside or from inside the app) opens it in the Space the server names (F8).

const DATA = moduleEntry(MODULE_IDS.data);

export function DatasetScreen({ route }: StaticScreenProps<{ datasetId: string; spaceId?: string }>) {
    return useHasWorkspaceScope() ? (
        <Dataset datasetId={route.params.datasetId} spaceId={route.params.spaceId ?? null} />
    ) : null;
}

/**
 * A link that names no Space (the web's `/data/datasets/:id`, F8): the Private group when the
 * phone holds it there, else the Space the server names (`locateDataset`, one request), so a
 * dataset the person reads in a Space opens there. A held place whose list no longer has the
 * dataset after its first answer asks the server once more (it moved), and pull to refresh
 * always asks again. A dataset that isn't there or that they may not read says "isn't here",
 * naming nothing.
 */
function Dataset({ datasetId, spaceId }: { datasetId: string; spaceId: string | null }) {
    const scope = useWorkspaceScope();
    const collections = useCollections();
    const [found, setFound] = useState<{ datasetId: string; place: DatasetPlaceFound } | null>(null);
    // Each ask of where it is: `network` skips the Private group's held copy (a refresh, or a held
    // place that no longer lists it), at most once between refreshes.
    const [ask, setAsk] = useState({ n: 0, network: false });
    useEffect(() => {
        if (spaceId !== null) {
            return;
        }
        let live = true;
        const items = scope.pages.items;
        // The Private group's copy in memory first (cache.db, no network): one held there asks nothing.
        void items
            .private()
            .loaded.then(() =>
                locateDataset({
                    fetch: scope.fetch,
                    signal: scope.signal,
                    datasetId,
                    holds: (id) => items.dataset(datasetId, id) !== null,
                    heldSpaces: collections.spaces.toArray.map((space) => space.id),
                    network: ask.network,
                }),
            )
            .then((place) => {
                if (live) {
                    setFound({ datasetId, place });
                }
            });
        return () => {
            live = false;
        };
    }, [scope, collections, datasetId, spaceId, ask]);
    if (spaceId !== null) {
        return <DatasetIn key={spaceId} datasetId={datasetId} spaceId={spaceId} place={ROUTE} />;
    }
    const place = found?.datasetId === datasetId ? found.place : null;
    const listSpace = place?.where === 'space' ? place.spaceId : null;
    return (
        <DatasetIn
            key={listSpace ?? ''}
            datasetId={datasetId}
            spaceId={listSpace}
            place={place}
            onRelocate={
                ask.network
                    ? undefined
                    : () => setAsk((last) => (last.network ? last : { n: last.n + 1, network: true }))
            }
            onRevalidate={() => setAsk((last) => ({ n: last.n + 1, network: true }))}
            onRefresh={() => setAsk((last) => ({ n: last.n + 1, network: true }))}
        />
    );
}

const ROUTE = { where: 'route' } as const;

/** Space `spaceId`'s items, or (null) the Private group's, pulled and polled while the screen shows when `on`. */
function useHeldItems(spaceId: string | null, on: boolean) {
    const { pages } = useWorkspaceScope();
    const list = spaceId === null ? pages.items.private() : pages.items.space(spaceId);
    useFocusEffect(useCallback(() => (on ? list.view() : undefined), [list, on]));
    return list;
}

function DatasetIn(props: {
    datasetId: string;
    /** The list it is drawn from: Space `spaceId`'s items, or (null) the Private group's. */
    spaceId: string | null;
    /** Where it is (`datasetShown`): null while it is being found. */
    place: DatasetPlaceFound | typeof ROUTE | null;
    /** Ask the server where it is (a held place whose list no longer has it); absent once asked. */
    onRelocate?: () => void;
    /** Ask the server again: the list dropped it, or its Space left (once per disappearance). */
    onRevalidate?: () => void;
    /** Pull to refresh asks where it is again. */
    onRefresh?: () => void;
}) {
    const { datasetId, spaceId, place, onRelocate, onRevalidate, onRefresh } = props;
    const scope = useWorkspaceScope();
    const collections = useCollections();
    const { data: shell } = useLiveQuery({ query: shellQuery(collections) });
    const on = datasetsInSpaces(shellRows(shell).workspace);
    const ready = place !== null;
    const list = useHeldItems(spaceId, on && ready);
    const { data: items } = useLiveQuery({ query: itemsQuery(list.collection) });
    const { data: spaces } = useLiveQuery({ query: spacesQuery(collections) });
    // The chosen list's first answer since it was chosen (its pull resolves, refused or not): no
    // "isn't here" before it. Without the flag nothing is asked, so there is nothing to wait for.
    const [pulled, setPulled] = useState(false);
    useEffect(() => {
        if (!ready || !on) {
            return;
        }
        let live = true;
        void list.pull().then(() => {
            if (live) {
                setPulled(true);
            }
        });
        return () => {
            live = false;
        };
    }, [list, ready, on]);
    const listed = items.find((item) => item.id === datasetId && item.kind === 'dataset') as
        | SpaceDatasetItem
        | undefined;
    const named = spaceId === null ? null : (spaces.find((space) => space.id === spaceId)?.name ?? null);
    // A disappearance: the list held the dataset and an answer dropped it, or the Space the phone
    // listed left the workspace. It marks the place it happened under (`goneAt`); the next place
    // found (the server asked again) clears it, so each disappearance asks once.
    const present = { listed: listed !== undefined, space: named !== null };
    const [last, setLast] = useState(present);
    const [goneAt, setGoneAt] = useState<typeof place>(null);
    if (last.listed !== present.listed || last.space !== present.space) {
        setLast(present);
        if ((last.listed && !present.listed) || (last.space && !present.space)) {
            setGoneAt(place);
        }
    }
    const settled = pulled || !on;
    const shown = datasetShown({ place, listed, settled, gone: goneAt !== null && goneAt === place });
    const relocating = shown.show === 'relocate' && onRelocate !== undefined;
    useEffect(() => {
        if (relocating) {
            onRelocate?.();
        }
    }, [relocating, onRelocate]);
    const revalidating = shown.show === 'revalidate' && onRevalidate !== undefined;
    const [askedFor, setAskedFor] = useState<typeof place>(null);
    useEffect(() => {
        if (revalidating && askedFor !== goneAt) {
            setAskedFor(goneAt);
            onRevalidate?.();
        }
    }, [revalidating, askedFor, goneAt, onRevalidate]);
    // A Space the phone doesn't name: one it can't open (its owner, who lost the Space, sees the
    // server's copy), said once its list has answered; until then nothing, not a wrong place.
    const hidden = shown.show === 'item' && spaceId !== null && named === null;
    const found = shown.show === 'item' && !(hidden && !settled) ? shown.item : undefined;
    const spaceName = hidden ? ({ hidden: true } as const) : named;
    const view = found === undefined ? null : datasetScreen(found, spaceName);
    const missing =
        shown.show === 'missing' ||
        (shown.show === 'relocate' && !relocating) ||
        (shown.show === 'revalidate' && !revalidating);
    useFirstFrameWithData('Dataset', view !== null);
    const [source] = useState(() => createLiveViewSource({ fetch: scope.fetch, signal: scope.signal }));
    const [reload, setReload] = useState(0);
    const refreshControl = usePullToRefresh(() => {
        setReload((n) => n + 1);
        onRefresh?.();
        return list.pull();
    });
    const back = useWayBack('Dataset');
    const say = useSay();
    useNativeBar({ title: say(view?.title ?? moduleTitleLine(DATA)), tone: DATA.tone });
    return (
        <View testID="dataset-screen" className="flex-1 bg-screen" collapsable={false}>
            <Screen edges={['right', 'bottom', 'left']} grouped refreshControl={refreshControl}>
                <StatusBanners />
                {missing ? (
                    <EmptyState
                        headline={say(DATASET_MISSING)}
                        line={say(DATASET_MISSING_LINE)}
                        action={back}
                        testID="dataset-missing"
                    />
                ) : view === null ? null : (
                    <>
                        <PageIntro
                            subtitle={say(view.intro)}
                            subtitleLines={2}
                            tile={{ tone: DATA.tone, icon: MODULE_ICONS[DATA.icon] }}
                            testID="dataset-heading"
                        />
                        {view.note === null ? null : (
                            <Text variant="footnote" tone="muted" testID="dataset-note">
                                {say(view.note)}
                            </Text>
                        )}
                        {view.tables.map((table) => (
                            <TableSection
                                key={table.name}
                                table={table}
                                datasetId={datasetId}
                                spaceId={spaceId}
                                source={source}
                                reload={reload}
                                version={found?.version ?? 0}
                            />
                        ))}
                    </>
                )}
            </Screen>
        </View>
    );
}

/**
 * A table and its views (CB-451's `GET …/views`): each view opens DatasetView; the table
 * itself opens on its last-used view. A server that doesn't serve views yet (an older one) says so
 * under the table, which still lists its rows.
 */
function TableSection(props: {
    table: DatasetTableRow;
    datasetId: string;
    spaceId: string | null;
    source: ViewSource;
    reload: number;
    /** The item's version (#663): its table views are read again when it changes, compared for equality. */
    version: number;
}) {
    const { table, datasetId, spaceId, source } = props;
    const navigation = useNavigation();
    const scope = useWorkspaceScope();
    const say = useSay();
    const [views, setViews] = useState<ViewListResponse | null>(null);
    const [note, setNote] = useState<Words | null>(null);
    useEffect(() => {
        let live = true;
        readViewList(source, scope.pages.tableViews, { datasetId, table: table.name })
            .then((read) => {
                if (live) {
                    setViews(read.list);
                    setNote(tableNote(read));
                }
            })
            .catch((error: unknown) => {
                if (live) {
                    console.warn('[datasets] a table’s views', error);
                    setNote(tableNote({ list: null, from: 'none', storedAt: null, error: null }));
                }
            });
        return () => {
            live = false;
        };
    }, [source, scope, datasetId, table.name, props.reload, props.version]);
    const open = (viewId?: string) =>
        navigation.dispatch(
            datasetViewAction({
                datasetId,
                table: table.name,
                ...(viewId === undefined ? {} : { viewId }),
                ...(spaceId === null ? {} : { spaceId }),
            }),
        );
    return (
        <Section title={table.title} testID={`dataset-table-${table.name}`}>
            <ListRow
                first
                testID={`dataset-table-${table.name}-open`}
                leadingSize={44}
                leading={<ToneTile tone={DATA.tone} icon="table" surface="card" />}
                title={table.title}
                subtitle={note !== null ? say(note) : table.line === null ? null : say(table.line)}
                subtitleLines={2}
                trailing={table.analytical ? <AppSymbol name="chart-column" color="muted-foreground" /> : null}
                accessibilityLabel={table.accessibilityLabel.map(say).join(', ')}
                {...(views === null
                    ? {}
                    : { onPress: () => open(views.lastUsedViewId), accessibilityHint: say(OPENS_TABLE) })}
            />
            {(views?.views ?? []).map((item) => (
                <ListRow
                    key={item.id}
                    testID={`dataset-view-${item.id}`}
                    leadingSize={44}
                    leading={<ToneTile tone={DATA.tone} icon={layoutIcon(item.layout)} surface="card" />}
                    title={item.name}
                    subtitle={viewRowSubtitle(item, views?.layouts).map(say).join(' · ')}
                    accessibilityLabel={item.name}
                    accessibilityHint={say(OPENS_VIEW)}
                    onPress={() => open(item.id)}
                />
            ))}
        </Section>
    );
}

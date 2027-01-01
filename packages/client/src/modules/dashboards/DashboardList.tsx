import {
    Braces,
    ChartNoAxesColumn,
    Database,
    LayoutDashboard,
    LayoutGrid,
    List,
    Plus,
    Search,
    Sparkles,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { DashboardListItem, DashboardListResponse } from '@socio/shared/dashboards/api';
import type { DataSpaceState } from '@socio/shared/data-types';
import { compareText, listFormat, lowerText } from '@socio/shared/locale';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { useLiveTopic } from '../../lib/change-channel';
import { LocalTime } from '../../lib/local-time';
import { useFlag } from '../../shell/flags';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';

import { DashboardPreview } from './DashboardPreview';
import { DashboardsNav } from './DashboardsNav';
import { onDashboardSaved } from './events';
import { ago } from './format';
import { readListView, readRecent, writeListView, type DashboardListView } from './list-prefs';
import { useNewDashboard } from './new-dashboard';
import { StartDashboard } from './StartDashboard';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

/** `where` filter values besides a Space's id. */
const EVERYWHERE = '__all';
const PERSONAL = '__personal';
type StatusFilter = 'all' | 'draft' | 'published';
type Sort = 'recent' | 'name';
/** How many dataset names a card spells out before "and N more". */
const NAMED_DATASETS = 2;
/** The fewest opened dashboards that make a "Recently viewed" row. */
const RECENT_MIN = 2;
/** The most a "Recently viewed" row shows. */
const RECENT_SHOWN = 4;
/** Dashboards saved in the chat within this many ms make one refetch (a reopened conversation's cards). */
const SAVED_COALESCE_MS = 150;

const toolbarSelect =
    "h-9 gap-2 rounded-lg border-0 bg-transparent px-3 text-sm font-medium text-muted-foreground shadow-none hover:bg-accent hover:text-foreground max-[700px]:flex-1 pointer-coarse:text-base dark:bg-transparent dark:hover:bg-accent [&_svg:not([class*='text-'])]:text-current";

/**
 * `/dashboards` (CB-404): the dashboards the person sees, as cards with a
 * schematic of each one's layout (or as rows), with search, filters by
 * where and status, a sort, and the ones they opened last on top. With
 * none at all, what a dashboard is and how to start one.
 */
export function DashboardList() {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards']);
    const { workspace } = useShell();
    const person = workspace.user.id;
    const newDashboard = useNewDashboard();
    const metrics = useFlag('metrics');
    /** What opened "Start from a metric", and for whom: it starts over when the account changes. */
    const [starting, setStarting] = useState<{ by: HTMLElement; person: string }>();
    const newButton = useRef<HTMLButtonElement>(null);
    const [list, setList] = useState<DashboardListItem[]>();
    const [error, setError] = useState<unknown>();
    const [datasetNames, setDatasetNames] = useState<ReadonlyMap<string, string>>(new Map());
    const [query, setQuery] = useState('');
    const [where, setWhere] = useState(EVERYWHERE);
    const [status, setStatus] = useState<StatusFilter>('all');
    const [sort, setSort] = useState<Sort>('recent');
    const [view, setView] = useState<DashboardListView>(() => readListView(person));
    const [recentIds, setRecentIds] = useState<string[]>(() => readRecent(person));
    // The reads of the list for the person shown. A read's answer shows unless a newer
    // read's answer already did, so a slow answer can't undo a newer one, and an older
    // success still shows when the newer reads failed. A failure shows only while no
    // list has loaded and nothing else is on the way; with cards shown, they stay.
    const reads = useRef({ person: 0, next: 0, shown: 0, pending: 0 });
    const readList = useCallback(() => {
        const state = reads.current;
        const person = state.person;
        const read = ++state.next;
        state.pending += 1;
        const names = api<DataSpaceState>('/data?files=false').then(
            (answer) => person === state.person && setDatasetNames(new Map(answer.datasets.map((d) => [d.id, d.name]))),
            () => {},
        );
        const dashboards = api<DashboardListResponse>('/dashboards').then(
            (answer) => {
                if (person !== state.person) {
                    return;
                }
                state.pending -= 1;
                if (read > state.shown) {
                    state.shown = read;
                    setList(answer.dashboards);
                    setError(undefined);
                }
            },
            (failure: unknown) => {
                if (person !== state.person) {
                    return;
                }
                state.pending -= 1;
                if (state.shown === 0 && state.pending === 0) {
                    setError(failure);
                }
            },
        );
        return Promise.all([dashboards, names]);
    }, []);
    // Everything on the page is the person's: another person in the shell (the shell can switch
    // without unmounting the page) starts from nothing, and an answer asked for the one before is dropped.
    useEffect(() => {
        const state = reads.current;
        state.person += 1;
        state.shown = 0;
        state.pending = 0;
        setView(readListView(person));
        setRecentIds(readRecent(person));
        setList(undefined);
        setError(undefined);
        setDatasetNames(new Map());
        setQuery('');
        setWhere(EVERYWHERE);
        setStatus('all');
        setStarting(undefined);
        void readList();
        return () => {
            // Unmounted: no answer asked for until now applies.
            state.person += 1;
        };
    }, [person, readList]);
    // A socio saved a dashboard in the Ask panel beside the list: read it again quietly (the cards
    // shown stay until the answer).
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stop = onDashboardSaved(() => {
            clearTimeout(timer);
            timer = setTimeout(() => void readList(), SAVED_COALESCE_MS);
        });
        return () => {
            clearTimeout(timer);
            stop();
        };
    }, [readList]);
    // The tab coming back into view reads it again too, as other pages do.
    useLiveTopic('dashboards', readList);

    const spaceName = (id: string | null) =>
        id ? (workspace.spaces.find((space) => space.id === id)?.name ?? id) : t('dashboards:list.personal');
    const socioName = (id: string) => workspace.dots.find((dot) => dot.id === id)?.name;

    // The Spaces the person's dashboards are in, by name.
    const spaces = useMemo(
        () =>
            [...new Set((list ?? []).flatMap((d) => (d.spaceId ? [d.spaceId] : [])))]
                .map((id) => ({ id, name: workspace.spaces.find((space) => space.id === id)?.name ?? id }))
                .sort((a, b) => compareText(a.name, b.name)),
        [list, workspace.spaces],
    );
    const hasPersonal = (list ?? []).some((d) => d.spaceId === null);

    const filtering = query.trim() !== '' || where !== EVERYWHERE || status !== 'all';
    const shown = useMemo(() => {
        const words = lowerText(query.trim()).split(/\s+/).filter(Boolean);
        return (list ?? [])
            .filter(
                (d) =>
                    (where === EVERYWHERE || (where === PERSONAL ? d.spaceId === null : d.spaceId === where)) &&
                    (status === 'all' || d.status === status) &&
                    words.every((word) => lowerText(`${d.title}\n${d.description ?? ''}`).includes(word)),
            )
            .sort((a, b) =>
                sort === 'name'
                    ? compareText(a.title, b.title) || compareText(a.id, b.id)
                    : b.updatedAt - a.updatedAt || compareText(a.title, b.title),
            );
    }, [list, query, where, status, sort]);
    const recent = useMemo(() => {
        const byId = new Map((list ?? []).map((d) => [d.id, d]));
        return recentIds.flatMap((id) => byId.get(id) ?? []).slice(0, RECENT_SHOWN);
    }, [list, recentIds]);
    const showRecent = !filtering && recent.length >= RECENT_MIN;

    const chooseView = (next: DashboardListView) => {
        setView(next);
        writeListView(person, next);
    };
    const clear = () => {
        setQuery('');
        setWhere(EVERYWHERE);
        setStatus('all');
    };

    const card = (dashboard: DashboardListItem, layout: DashboardListView | 'recent') => (
        <DashboardCard
            key={dashboard.id}
            dashboard={dashboard}
            layout={layout}
            where={spaceName(dashboard.spaceId)}
            datasets={(dashboard.datasets ?? []).flatMap((id) => datasetNames.get(id) ?? [])}
            via={
                dashboard.updatedVia?.kind === 'socio'
                    ? (() => {
                          const name = socioName(dashboard.updatedVia.id);
                          return name ? t('dashboards:list.by-socio', { name }) : t('dashboards:list.by-a-socio');
                      })()
                    : dashboard.updatedVia?.kind === 'agent'
                      ? t('dashboards:list.by-agent')
                      : undefined
            }
        />
    );

    return (
        <WorkspacePage
            slot="dashboards-page"
            module={MODULE_IDS.dashboards}
            title={t('dashboards:title')}
            description={t('dashboards:list.subtitle')}
            actions={
                <>
                    {metrics ? (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button ref={newButton} data-part="dashboard-new">
                                    <Plus /> {t('dashboards:list.new')}
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" collisionPadding={16}>
                                <DropdownMenuItem className="max-[700px]:min-h-11" onSelect={newDashboard}>
                                    <Sparkles /> {t('dashboards:list.empty-ask')}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    className="max-[700px]:min-h-11"
                                    onSelect={() => setStarting({ by: newButton.current!, person })}
                                >
                                    <ChartNoAxesColumn /> {t('dashboards:list.from-metric')}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem asChild className="max-[700px]:min-h-11">
                                    <Link to="/dashboards/new?advanced" data-part="dashboard-advanced">
                                        <Braces /> {t('dashboards:ask.advanced')}
                                    </Link>
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    ) : (
                        <>
                            <Button onClick={newDashboard} data-part="dashboard-new">
                                <Plus /> {t('dashboards:list.new')}
                            </Button>
                            <Button asChild variant="ghost" className="text-muted-foreground">
                                <Link to="/dashboards/new?advanced" data-part="dashboard-advanced">
                                    {t('dashboards:ask.advanced')}
                                </Link>
                            </Button>
                        </>
                    )}
                </>
            }
        >
            {metrics && <DashboardsNav />}
            {metrics && (
                <StartDashboard
                    key={person}
                    opener={starting?.person === person ? starting.by : undefined}
                    onClose={() => setStarting(undefined)}
                    onLate={readList}
                />
            )}
            {error ? (
                <p role="alert" className="text-sm text-destructive">
                    {errorText(error, t('dashboards:list.error'))}
                </p>
            ) : !list ? (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-3">
                    <Skeleton className="h-56" />
                    <Skeleton className="h-56" />
                    <Skeleton className="h-56" />
                </div>
            ) : !list.length ? (
                <NoDashboards
                    onAsk={newDashboard}
                    {...(metrics ? { onStart: (by: HTMLElement) => setStarting({ by, person }) } : {})}
                />
            ) : (
                // A size container: the toolbar follows the list's own width (a docked
                // side panel narrows it), not the window's.
                <div className="@container/dashboards grid gap-6" data-slot="dashboard-list">
                    {/* Narrow, the search takes the whole row and the filters wrap under it, so its text is never cut. */}
                    <div className="flex flex-wrap items-center gap-2" data-slot="dashboard-toolbar">
                        <label className="flex min-h-9 min-w-0 flex-1 basis-60 items-center gap-2 rounded-lg bg-muted px-3 text-muted-foreground focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring @max-[40rem]/dashboards:basis-full">
                            <Search className="size-4 shrink-0" aria-hidden />
                            <Input
                                type="search"
                                data-slot="dashboard-search"
                                aria-label={t('dashboards:list.search')}
                                placeholder={t('dashboards:list.search')}
                                className="h-auto min-w-0 rounded-none border-0 bg-transparent px-0 py-2 text-base text-foreground shadow-none placeholder:text-muted-foreground focus-visible:ring-0 md:text-sm dark:bg-transparent"
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                            />
                        </label>
                        {(spaces.length > 0 || where !== EVERYWHERE) && (
                            <Select value={where} onValueChange={setWhere}>
                                <SelectTrigger
                                    aria-label={t('dashboards:list.where-label')}
                                    data-slot="dashboard-where"
                                    className={toolbarSelect}
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent position="popper" align="end">
                                    <SelectItem value={EVERYWHERE}>{t('dashboards:list.where-all')}</SelectItem>
                                    {hasPersonal && (
                                        <SelectItem value={PERSONAL}>{t('dashboards:list.personal')}</SelectItem>
                                    )}
                                    {spaces.map((space) => (
                                        <SelectItem key={space.id} value={space.id}>
                                            {space.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        )}
                        <Select value={status} onValueChange={(value) => setStatus(value as StatusFilter)}>
                            <SelectTrigger
                                aria-label={t('dashboards:list.status-label')}
                                data-slot="dashboard-status"
                                className={toolbarSelect}
                            >
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent position="popper" align="end">
                                <SelectItem value="all">{t('dashboards:list.status-all')}</SelectItem>
                                <SelectItem value="draft">{t('dashboards:list.status-draft')}</SelectItem>
                                <SelectItem value="published">{t('dashboards:list.status-published')}</SelectItem>
                            </SelectContent>
                        </Select>
                        <Select value={sort} onValueChange={(value) => setSort(value as Sort)}>
                            <SelectTrigger
                                aria-label={t('dashboards:list.sort-label')}
                                data-slot="dashboard-sort"
                                className={toolbarSelect}
                            >
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent position="popper" align="end">
                                <SelectItem value="recent">{t('dashboards:list.sort-recent')}</SelectItem>
                                <SelectItem value="name">{t('dashboards:list.sort-name')}</SelectItem>
                            </SelectContent>
                        </Select>
                        <div
                            className="flex rounded-[9px] border p-[3px]"
                            role="group"
                            aria-label={t('dashboards:list.view-label')}
                        >
                            {(
                                [
                                    ['grid', t('dashboards:list.view-grid'), <LayoutGrid key="grid" />],
                                    ['list', t('dashboards:list.view-list'), <List key="list" className="size-4.5" />],
                                ] as const
                            ).map(([value, label, icon]) => (
                                <Button
                                    key={value}
                                    variant="ghost"
                                    aria-label={label}
                                    title={label}
                                    aria-pressed={view === value}
                                    data-part={`dashboard-view-${value}`}
                                    className="size-8.5 rounded-md p-0 text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground max-[700px]:size-10 [&_svg:not([class*='size-'])]:size-[17px]"
                                    onClick={() => chooseView(value)}
                                >
                                    {icon}
                                </Button>
                            ))}
                        </div>
                    </div>

                    {showRecent && (
                        <section
                            aria-labelledby="dashboards-recent"
                            data-slot="dashboard-recent"
                            className="grid gap-3"
                        >
                            <h2 id="dashboards-recent" className="text-sm font-medium text-muted-foreground">
                                {t('dashboards:list.recent')}
                            </h2>
                            {/* On a phone, one row that scrolls sideways, so the full list stays near the top. */}
                            <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-3 max-[700px]:-mx-4 max-[700px]:flex max-[700px]:snap-x max-[700px]:overflow-x-auto max-[700px]:px-4 max-[700px]:pb-1">
                                {recent.map((d) => card(d, 'recent'))}
                            </ul>
                        </section>
                    )}

                    {shown.length ? (
                        <section aria-labelledby="dashboards-all" className="grid gap-3">
                            <h2 id="dashboards-all" className="flex items-baseline gap-2 text-sm font-medium">
                                <span className="text-muted-foreground">{t('dashboards:list.all')}</span>
                                <span
                                    className="text-xs font-normal text-muted-foreground/80"
                                    data-slot="dashboard-count"
                                    aria-live="polite"
                                >
                                    {t('dashboards:list.count', { count: shown.length })}
                                </span>
                            </h2>
                            <ul
                                data-slot="dashboard-items"
                                data-layout={view}
                                className={
                                    view === 'grid'
                                        ? 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-3'
                                        : 'flex flex-col gap-2'
                                }
                            >
                                {shown.map((d) => card(d, view))}
                            </ul>
                        </section>
                    ) : (
                        <div
                            data-slot="dashboard-no-match"
                            className="grid justify-items-center gap-2 rounded-xl border border-dashed px-6 py-12 text-center"
                        >
                            <Search className="size-6 text-muted-foreground" aria-hidden />
                            <h2 className="text-base font-medium">{t('dashboards:list.no-match-title')}</h2>
                            <p className="max-w-sm text-sm text-muted-foreground">
                                {t('dashboards:list.no-match-line')}
                            </p>
                            <Button variant="outline" size="sm" className="mt-2" onClick={clear}>
                                {t('dashboards:list.no-match-clear')}
                            </Button>
                        </div>
                    )}
                </div>
            )}
        </WorkspacePage>
    );
}

/** A dashboard as a card (grid), a row (list) or a compact card (recently viewed); the whole of it opens it. */
function DashboardCard({
    dashboard,
    layout,
    where,
    datasets,
    via,
}: {
    dashboard: DashboardListItem;
    layout: DashboardListView | 'recent';
    where: string;
    /** The names of the datasets it reads that the person reads too. */
    datasets: string[];
    /** Who its last save came through, when a socio or an agent. */
    via: string | undefined;
}) {
    const { t } = useTranslation(['dashboards']);
    const list = layout === 'list';
    const compact = layout === 'recent';
    const named = datasets.slice(0, NAMED_DATASETS);
    const more = datasets.length - named.length;
    const names = listFormat({ type: 'conjunction' }).format(named);
    return (
        <li
            className={cn('flex min-w-0', compact && 'max-[700px]:w-56 max-[700px]:shrink-0 max-[700px]:snap-start')}
            data-slot="dashboard-card"
            data-id={dashboard.id}
        >
            <Link
                to={`/dashboards/${encodeURIComponent(dashboard.id)}`}
                className={cn(
                    'flex min-w-0 flex-1 overflow-hidden rounded-[12px] border bg-card text-left text-card-foreground outline-none transition-[border-color,box-shadow] hover:border-muted-foreground/50 hover:shadow-[0_5px_15px_rgb(0_0_0/0.03)] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none',
                    list ? 'flex-row items-center gap-4 p-3 pr-4' : 'flex-col',
                )}
            >
                <DashboardPreview
                    outline={dashboard.outline}
                    className={cn(
                        'shrink-0 bg-muted/50',
                        list
                            ? 'h-14 w-24 rounded-md border max-[480px]:hidden'
                            : compact
                              ? 'h-20 w-full border-b'
                              : 'h-28 w-full border-b',
                    )}
                />
                <div className={cn('grid min-w-0 flex-1 gap-1.5', !list && (compact ? 'p-3' : 'p-4'))}>
                    <h3
                        className={cn(
                            'm-0 text-[15px]/[22px] font-medium [overflow-wrap:anywhere]',
                            list || compact ? 'line-clamp-1' : 'line-clamp-2',
                        )}
                    >
                        {dashboard.title}
                    </h3>
                    {!compact && dashboard.description && (
                        <p
                            className={cn(
                                'm-0 text-[13px]/5 text-muted-foreground',
                                list ? 'line-clamp-1' : 'line-clamp-2',
                            )}
                            data-slot="dashboard-description"
                        >
                            {dashboard.description}
                        </p>
                    )}
                    {!compact && named.length > 0 && (
                        <p
                            className="m-0 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
                            data-slot="dashboard-datasets"
                        >
                            <Database className="size-3.5 shrink-0" aria-hidden />
                            <span className="truncate">
                                {more > 0
                                    ? t('dashboards:list.datasets-more', { names, count: more })
                                    : t('dashboards:list.datasets', { names })}
                            </span>
                        </p>
                    )}
                    <div className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-xs text-muted-foreground/90">
                        {!compact && (
                            <Badge
                                variant={dashboard.status === 'draft' ? 'outline' : 'secondary'}
                                data-part="dashboard-status-badge"
                            >
                                {dashboard.status === 'draft'
                                    ? t('dashboards:list.draft')
                                    : t('dashboards:list.published')}
                            </Badge>
                        )}
                        {compact && dashboard.status === 'draft' && (
                            <Badge variant="outline">{t('dashboards:list.draft')}</Badge>
                        )}
                        {!compact && via && (
                            <Badge variant="outline" className="gap-1" data-part="dashboard-via">
                                <Sparkles className="size-3" aria-hidden />
                                {via}
                            </Badge>
                        )}
                        <span className="min-w-0 truncate">
                            {where} ·{' '}
                            <Trans
                                t={t}
                                i18nKey="dashboards:list.updated"
                                components={{
                                    time: <LocalTime value={dashboard.updatedAt} format={(at) => ago(at)} />,
                                }}
                            />
                        </span>
                    </div>
                </div>
            </Link>
        </li>
    );
}

/** A workspace without dashboards for the person: what one is, and how to start (`onStart`: from a metric, where there are any). */
function NoDashboards({ onAsk, onStart }: { onAsk: () => void; onStart?: (by: HTMLElement) => void }) {
    const { t } = useTranslation(['dashboards']);
    return (
        <div
            data-slot="dashboard-empty"
            className="grid justify-items-center gap-3 rounded-xl border border-dashed px-6 py-14 text-center"
        >
            <span
                aria-hidden
                className="flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground"
            >
                <LayoutDashboard className="size-6" />
            </span>
            <h2 className="text-lg font-medium">{t('dashboards:list.empty-title')}</h2>
            <p className="max-w-md text-sm text-muted-foreground">{t('dashboards:list.empty-line')}</p>
            <div className="mt-2 flex flex-wrap justify-center gap-2">
                <Button onClick={onAsk} data-part="dashboard-empty-ask">
                    <Sparkles /> {t('dashboards:list.empty-ask')}
                </Button>
                {onStart && (
                    <Button variant="outline" onClick={(event) => onStart(event.currentTarget)}>
                        <ChartNoAxesColumn /> {t('dashboards:list.from-metric')}
                    </Button>
                )}
            </div>
            <a
                href="/docs/dashboards"
                className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
                data-slot="dashboard-empty-help"
            >
                {t('dashboards:list.empty-help')}
            </a>
        </div>
    );
}

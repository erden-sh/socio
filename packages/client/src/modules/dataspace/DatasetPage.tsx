import { LayoutDashboard, Play, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Trans, useTranslation } from '@socio/i18n/react';
import {
    HISTORY_DAYS,
    RETENTION_DAYS,
    type DataAuditEntry,
    type DatasetDetail,
    type CellValue,
    type QueryResult,
    type RowsPage,
} from '@socio/shared/data-types';
import { MODULE_IDS } from '@socio/shared/modules';
import type { PageTreeItem } from '@socio/shared/pages/page-library';

import { ConfirmDelete } from '../../components/confirm-delete';
import { useRevalidateOn } from '../../hooks/use-tab-refresh';
import { useErrorText } from '../../i18n/error-text';
import { onDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { LocalTime } from '../../lib/local-time';
import { useLoaderSeed } from '../../lib/page-loader';
import { useFlag } from '../../shell/flags';
import { useRouteParams, useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';
import { openAsk } from '../ask/ask-context';

import { AnalyticalRetentionControl, useRetentionLine } from './AnalyticalRetention';
import { AuditTable, DatasetKind } from './DataPage';
import { DatasetExport } from './DatasetExport';
import { LeaveSpaceDialog, LosesFigures, othersRead, useDatasetUses } from './DatasetLeaves';
import { FieldsPanel } from './FieldsPanel';
import { fieldClass, formatTime } from './format';
import { PluginSharing } from './PluginSharing';
import { TableView } from './views/TableView';

import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';

const PAGE = 50;

/** A cell as the table browser shows it: text, a number, or a BLOB's size. */
function useCell() {
    const { t } = useTranslation(['dataspace.dataset']);
    return (value: CellValue) => {
        if (value === null) {
            return '';
        }
        if (typeof value === 'object') {
            return t('dataspace.dataset:tables.blob', { count: Math.floor((value.$blob.length * 3) / 4) });
        }
        return String(value);
    };
}

function ResultTable({
    result,
    label,
    rowids,
    remove,
}: {
    result: QueryResult;
    label: string;
    rowids?: number[];
    remove?: (rowid: number) => void;
}) {
    const { t } = useTranslation(['dataspace.dataset']);
    const formatCell = useCell();
    return (
        <div className="overflow-x-auto rounded-md border">
            <Table aria-label={label}>
                <TableHeader>
                    <TableRow>
                        {remove && rowids && <TableHead>{t('dataspace.dataset:tables.actions')}</TableHead>}
                        {result.columns.map((column, index) => (
                            <TableHead key={`${column}-${index}`}>{column}</TableHead>
                        ))}
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {result.rows.map((row, index) => (
                        <TableRow key={index}>
                            {remove && rowids && (
                                <TableCell>
                                    <Button variant="outline" size="sm" onClick={() => remove(rowids[index])}>
                                        {t('dataspace.dataset:tables.delete-row')}
                                    </Button>
                                </TableCell>
                            )}
                            {row.map((value, cell) => (
                                <TableCell
                                    key={cell}
                                    className="max-w-72 truncate font-mono text-xs"
                                    title={formatCell(value)}
                                >
                                    {value === null ? (
                                        <span className="text-muted-foreground">
                                            {t('dataspace.dataset:tables.null')}
                                        </span>
                                    ) : (
                                        formatCell(value)
                                    )}
                                </TableCell>
                            ))}
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
        </div>
    );
}

/**
 * `/data/datasets/:datasetId`: one dataset. Browse its tables a page at a
 * time, run a read-only query, export (CSV per table, the SQLite file),
 * and, for the owner, retention, sharing with a Space, delete and audit.
 */
export function DatasetPage({
    initial,
}: {
    /** The dataset from the page's loader (its schema and sizes); null: none. */
    initial?: DatasetDetail | null;
} = {}) {
    const { t } = useTranslation(['dataspace', 'dataspace.dataset']);
    const message = useErrorText(['dataspace', 'common']);
    // The latest t and wording, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const latestMessage = useRef(message);
    latestMessage.current = message;
    const retentionLine = useRetentionLine();
    const { datasetId = '' } = useRouteParams();
    const shell = useShell();
    // Its place under a page of its Space (CB-451), with the flag on.
    const placeUnder = useFlag('datasets-in-spaces');
    // A table's saved views instead of its raw rows (CB-451, step 8), with the flag on.
    const tableViews = useFlag('dataset-views');
    // Sharing it with plugins' pages (CB-452, step 15b), with the flag on.
    const dashboards = useFlag('dashboards');
    // Field settings saved on this page: the table view reads its fields again.
    const [fieldsSaved, setFieldsSaved] = useState(0);
    const navigate = useNavigate();
    const seed = initial?.dataset.id === datasetId ? initial : undefined;
    const [detail, setDetail] = useState<DatasetDetail | undefined>(seed);
    const seeded = useRef(!!seed);
    const [missing, setMissing] = useState(false);
    const [table, setTable] = useState(seed?.tables[0]?.name ?? '');
    // The table a link asks for (`?table=`), at each visit: picked as soon as the dataset is known to have it,
    // unless the person picks one first.
    const linked = useSearchParams()[0].get('table');
    const visit = useLocation().key;
    const [visited, setVisited] = useState(visit);
    const [wanted, setWanted] = useState(linked);
    if (visit !== visited) {
        setVisited(visit);
        setWanted(linked);
    } else if (wanted && detail?.dataset.id === datasetId && detail.tables.some((item) => item.name === wanted)) {
        setWanted(null);
        setTable(wanted);
    }
    const [page, setPage] = useState<RowsPage>();
    const [offset, setOffset] = useState(0);
    const [sql, setSql] = useState('');
    const [result, setResult] = useState<QueryResult>();
    const [queryError, setQueryError] = useState('');
    const [running, setRunning] = useState(false);
    // CB-369: DuckDB over both kinds of table, for a plugin's dataset with analytical ones.
    const [analyticsSql, setAnalyticsSql] = useState(false);
    const [audit, setAudit] = useState<DataAuditEntry[]>();
    const [confirm, setConfirm] = useState(false);
    // The Space it is to leave, and where it goes, while the person is asked.
    const [leaving, setLeaving] = useState<{ from: string; to: string | null }>();
    // A table whose row history the owner is turning off (CB-369).
    const [historyOff, setHistoryOff] = useState<string>();
    const [removeRow, setRemoveRow] = useState<{
        table: string;
        rowid: number;
    }>();
    const base = `/data/datasets/${encodeURIComponent(datasetId)}`;
    const show = useCallback((next: DatasetDetail) => {
        setDetail(next);
        setMissing(false);
        setTable((current) =>
            next.tables.some((item) => item.name === current) ? current : (next.tables[0]?.name ?? ''),
        );
    }, []);
    const load = useCallback(
        () =>
            api<DatasetDetail>(base)
                .then(show)
                .catch(() => setMissing(true)),
        [base, show],
    );
    // Another tab changed it (retention, sharing, a delete), or this tab
    // came back: the loader runs again and its copy replaces this one. A
    // loader that finds nothing (null) means it was deleted, or is no
    // longer this user's.
    useRevalidateOn('data');
    useLoaderSeed(initial, (next) => {
        if (next.dataset.id === datasetId) {
            show(next);
        }
    });
    const revalidated = useRef(initial);
    useEffect(() => {
        if (initial === revalidated.current) {
            return;
        }
        revalidated.current = initial;
        if (initial === null) {
            setMissing(true);
        }
    }, [initial]);
    useEffect(() => {
        if (seeded.current) {
            seeded.current = false;
            return;
        }
        void load();
    }, [load]);
    const owner = detail?.dataset.access === 'owner';
    useEffect(() => {
        if (owner) {
            void api<DataAuditEntry[]>(`/data/audit?dataset=${encodeURIComponent(datasetId)}&limit=50`)
                .then(setAudit)
                .catch(() => setAudit([]));
        }
    }, [owner, datasetId, detail?.dataset.updatedAt]);
    // An analytical table has no row pages: it is read with an analytical query.
    const selectedAnalytical = detail?.tables.find((item) => item.name === table)?.kind === 'analytical';
    useEffect(() => {
        if (!table || selectedAnalytical || tableViews) {
            return setPage(undefined);
        }
        void api<RowsPage>(`${base}/tables/${encodeURIComponent(table)}/rows?offset=${offset}&limit=${PAGE}`)
            .then(setPage)
            .catch((e) => toast.error(latestMessage.current(e, latestT.current('dataspace.dataset:rows-failed'))));
        // A new copy of the dataset (a revalidation, a save): its rows too.
    }, [base, table, offset, detail, selectedAnalytical, tableViews]);
    useEffect(() => {
        setOffset(0);
        if (table) {
            setSql(`SELECT * FROM "${table}" LIMIT 20`);
        }
        if (selectedAnalytical) {
            setAnalyticsSql(true);
        }
    }, [table, selectedAnalytical]);
    const run = async () => {
        setRunning(true);
        setQueryError('');
        try {
            const analytical = analyticsSql && detail?.dataset.access === 'owner' && !!detail.dataset.plugin;
            setResult(await api<QueryResult>(`${base}/${analytical ? 'analytics/query' : 'query'}`, 'POST', { sql }));
        } catch (e) {
            setResult(undefined);
            setQueryError(message(e, latestT.current('dataspace.dataset:query-failed')));
        } finally {
            setRunning(false);
        }
    };
    const setHistory = async (name: string, history: boolean) => {
        try {
            await api(`${base}/tables/${encodeURIComponent(name)}`, 'PATCH', { history });
            setHistoryOff(undefined);
            await load();
        } catch (e) {
            toast.error(message(e, latestT.current('dataspace.dataset:history-failed')));
        }
    };
    const compact = async (cancel: boolean) => {
        try {
            await api(`${base}/compact`, 'POST', cancel ? { cancel: true } : {});
            await load();
        } catch (e) {
            toast.error(message(e, latestT.current('dataspace.dataset:compact-failed')));
        }
    };
    const patch = async (body: Record<string, unknown>) => {
        try {
            await api(base, 'PATCH', body);
            await load();
        } catch (e) {
            toast.error(message(e, latestT.current('dataspace.dataset:save-failed')));
        }
    };
    /** Puts it in a Space, or in none. Others lose it with the Space it leaves: that is asked first. */
    const place = async (to: string | null) => {
        const from = detail?.dataset.sharedSpaceId;
        const { spaces, user } = shell.workspace;
        if (
            from &&
            (await othersRead(
                spaces.find((space) => space.id === from),
                user.id,
            ))
        ) {
            setLeaving({ from, to });
        } else {
            await patch({ sharedSpaceId: to });
        }
    };
    if (missing) {
        return (
            <WorkspacePage
                module={MODULE_IDS.data}
                title={t('dataspace.dataset:missing.title')}
                description={
                    <Trans
                        t={t}
                        i18nKey="dataspace.dataset:missing.description"
                        components={{ back: <Link to="/data" /> }}
                    />
                }
            />
        );
    }
    if (!detail) {
        return (
            <main className="w-full px-4 pt-(--page-top) md:px-6">
                <Skeleton className="h-40" />
            </main>
        );
    }
    const { dataset, tables } = detail;
    // Phase 1: analytical tables are a plugin's, read by admins who manage it.
    const hasAnalytical = tables.some((item) => item.kind === 'analytical');
    const canAnalytics = hasAnalytical && owner && !!dataset.plugin;
    return (
        <WorkspacePage
            slot="dataset-page"
            module={MODULE_IDS.data}
            title={dataset.name}
            actions={
                <>
                    {dashboards && (
                        <Button
                            variant="outline"
                            data-part="dataset-new-dashboard"
                            onClick={() =>
                                openAsk({
                                    draft: t('dataspace.dataset:dashboard-prompt', { dataset: dataset.name }),
                                    context: { kind: 'dataset', id: dataset.id },
                                })
                            }
                        >
                            <LayoutDashboard /> {t('dataspace.dataset:new-dashboard')}
                        </Button>
                    )}
                    <DatasetExport key={dataset.id} datasetId={dataset.id}>
                        {t('dataspace.dataset:export-sqlite')}
                    </DatasetExport>
                    {owner && (
                        <Button variant="destructive" onClick={() => setConfirm(true)}>
                            <Trash2 /> {t('dataspace.dataset:delete')}
                        </Button>
                    )}
                </>
            }
            description={
                <>
                    {dataset.description || t('dataspace.dataset:no-description')} <DatasetKind dataset={dataset} />{' '}
                    <span className="text-muted-foreground">
                        <Trans
                            t={t}
                            i18nKey="dataspace.dataset:updated"
                            values={{ size: dataset.sizeBytes }}
                            components={{ time: <LocalTime value={dataset.updatedAt} format={formatTime} /> }}
                        />
                    </span>
                </>
            }
        >
            {/* minmax(0, 1fr), not the grid's auto track: a card as wide as its
          longest unbreakable line would push the page sideways (CB-162). */}
            <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
                {owner && (
                    <Card>
                        <CardHeader>
                            <CardTitle>{t('dataspace.dataset:settings.title')}</CardTitle>
                            <CardDescription>{t('dataspace.dataset:settings.description')}</CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-4 text-sm sm:flex sm:flex-wrap">
                            <label className="grid min-w-0 gap-1">
                                {t('dataspace.dataset:settings.retention')}
                                <select
                                    data-slot="dataset-retention"
                                    className={`${fieldClass} w-full sm:w-auto`}
                                    value={dataset.retentionDays ?? ''}
                                    onChange={(event) =>
                                        void patch({
                                            retentionDays: event.target.value ? Number(event.target.value) : null,
                                        })
                                    }
                                >
                                    <option value="">{t('dataspace.dataset:settings.retention-keep')}</option>
                                    {RETENTION_DAYS.map((days) => (
                                        <option key={days} value={days}>
                                            {t('dataspace.dataset:settings.retention-days', { count: days })}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label className="grid min-w-0 gap-1">
                                {t('dataspace.dataset:settings.shared-with')}
                                <select
                                    data-slot="dataset-share"
                                    className={`${fieldClass} w-full sm:w-auto`}
                                    value={dataset.sharedSpaceId ?? ''}
                                    onChange={(event) => void place(event.target.value || null)}
                                >
                                    <option value="">{t('dataspace.dataset:settings.nobody')}</option>
                                    {/* Only a Space's editors place datasets in it (CB-451); its own stays listed. */}
                                    {shell.workspace.spaces
                                        .filter(
                                            (space) => space.access === 'editor' || space.id === dataset.sharedSpaceId,
                                        )
                                        .map((space) => (
                                            <option key={space.id} value={space.id}>
                                                {space.name}
                                            </option>
                                        ))}
                                </select>
                            </label>
                            {placeUnder && dataset.sharedSpaceId && (
                                <DatasetParent
                                    spaceId={dataset.sharedSpaceId}
                                    value={dataset.spaceParentId ?? null}
                                    disabled={
                                        shell.workspace.spaces.find((space) => space.id === dataset.sharedSpaceId)
                                            ?.access !== 'editor'
                                    }
                                    onChange={(spaceParentId) => void patch({ spaceParentId })}
                                />
                            )}
                            <label className="grid min-w-0 gap-1">
                                {t('dataspace.dataset:settings.history')}
                                <select
                                    data-slot="dataset-history-days"
                                    className={`${fieldClass} w-full sm:w-auto`}
                                    value={dataset.historyDays ?? ''}
                                    onChange={(event) =>
                                        void patch({
                                            historyDays: event.target.value ? Number(event.target.value) : null,
                                        })
                                    }
                                >
                                    <option value="">{t('dataspace.dataset:settings.history-all')}</option>
                                    {HISTORY_DAYS.map((days) => (
                                        <option key={days} value={days}>
                                            {t('dataspace.dataset:settings.history-days', { count: days })}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <div className="grid min-w-0 gap-1" data-slot="dataset-compact">
                                <span>
                                    {t('dataspace.dataset:settings.file')}{' '}
                                    <span className="text-muted-foreground">
                                        {t('dataspace.dataset:settings.file-size', {
                                            total: dataset.sizeBytes + (dataset.historyBytes ?? 0),
                                            history: dataset.historyBytes ?? 0,
                                        })}
                                    </span>
                                </span>
                                {dataset.compactRequestedAt ? (
                                    <span className="flex flex-wrap items-center gap-2">
                                        <span className="text-muted-foreground">
                                            {t('dataspace.dataset:settings.compacts')}
                                        </span>
                                        <Button variant="outline" size="sm" onClick={() => void compact(true)}>
                                            {t('dataspace.dataset:settings.dont-compact')}
                                        </Button>
                                    </span>
                                ) : (
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="w-fit"
                                        title={t('dataspace.dataset:settings.compact-title')}
                                        onClick={() => void compact(false)}
                                    >
                                        {t('dataspace.dataset:settings.compact')}
                                    </Button>
                                )}
                            </div>
                        </CardContent>
                    </Card>
                )}
                <Card>
                    <CardHeader>
                        <CardTitle>{t('dataspace.dataset:tables.title')}</CardTitle>
                        <CardDescription>
                            {tables.length
                                ? t('dataspace.dataset:tables.count', { count: tables.length, page: PAGE })
                                : t('dataspace.dataset:tables.none')}
                        </CardDescription>
                        {table && !selectedAnalytical && (
                            <CardAction>
                                <DatasetExport
                                    key={`${dataset.id} ${table}`}
                                    datasetId={dataset.id}
                                    table={table}
                                    size="sm"
                                >
                                    {t('dataspace.dataset:tables.export-csv')}
                                </DatasetExport>
                            </CardAction>
                        )}
                    </CardHeader>
                    {!!tables.length && (
                        <CardContent className="grid gap-3">
                            <div
                                className="flex flex-wrap gap-2"
                                role="tablist"
                                aria-label={t('dataspace.dataset:tables.label')}
                            >
                                {tables.map((item) => (
                                    <Button
                                        key={item.name}
                                        role="tab"
                                        aria-selected={item.name === table}
                                        variant={item.name === table ? 'default' : 'outline'}
                                        size="sm"
                                        className="h-auto min-h-8 max-w-full whitespace-normal break-all py-1 text-left"
                                        onClick={() => {
                                            setWanted(null);
                                            setTable(item.name);
                                        }}
                                    >
                                        {item.name}{' '}
                                        <span className="opacity-70">
                                            {t('dataspace.dataset:tables.row-count', { count: item.rowCount })}
                                        </span>
                                        {item.kind === 'analytical' && (
                                            <span className="opacity-70">
                                                {' '}
                                                {t('dataspace.dataset:tables.analytical-tag')}
                                            </span>
                                        )}
                                    </Button>
                                ))}
                            </div>
                            {tables
                                .filter((item) => item.name === table)
                                .map((item) => (
                                    <div key={item.name} className="grid gap-1 text-xs text-muted-foreground">
                                        {item.analytical && (
                                            <p data-slot="table-analytical">
                                                {t('dataspace.dataset:tables.analytical', {
                                                    column: item.analytical.partitionBy.column,
                                                    grain: t(
                                                        `dataspace.dataset:tables.grain.${item.analytical.partitionBy.grain}`,
                                                    ),
                                                    partitions: item.analytical.firstPartition
                                                        ? t('dataspace.dataset:tables.partitions-range', {
                                                              count: item.analytical.partitions,
                                                              first: item.analytical.firstPartition,
                                                              last: item.analytical.lastPartition ?? '',
                                                          })
                                                        : t('dataspace.dataset:tables.partitions', {
                                                              count: item.analytical.partitions,
                                                          }),
                                                    files: t('dataspace.dataset:tables.files', {
                                                        count: item.analytical.parts,
                                                    }),
                                                    size: item.analytical.bytes,
                                                })}
                                                {item.analytical.retention
                                                    ? ` ${retentionLine(item.analytical.retention)}`
                                                    : item.analytical.retainDays
                                                      ? ` ${t('dataspace.dataset:tables.kept-days', { count: item.analytical.retainDays })}`
                                                      : ''}{' '}
                                                {t('dataspace.dataset:tables.read-analytical')}
                                            </p>
                                        )}
                                        {owner && item.analytical?.retention && (
                                            <AnalyticalRetentionControl
                                                key={item.name}
                                                base={base}
                                                table={item.name}
                                                retention={item.analytical.retention}
                                                saved={load}
                                            />
                                        )}
                                        {item.history === false && (
                                            <p data-slot="table-no-history">
                                                {t('dataspace.dataset:tables.no-history')}
                                            </p>
                                        )}
                                        {owner && item.history !== undefined && (
                                            <div>
                                                <Button
                                                    variant="outline"
                                                    size="sm"
                                                    data-part="table-history-toggle"
                                                    onClick={() =>
                                                        item.history
                                                            ? setHistoryOff(item.name)
                                                            : void setHistory(item.name, true)
                                                    }
                                                >
                                                    {item.history
                                                        ? t('dataspace.dataset:tables.history-off')
                                                        : t('dataspace.dataset:tables.history-on')}
                                                </Button>
                                            </div>
                                        )}
                                        <p className="break-words">
                                            {item.columns
                                                .map((column) =>
                                                    t('dataspace.dataset:tables.column', {
                                                        name: column.name,
                                                        type: column.type,
                                                        context: column.primaryKey ? 'key' : undefined,
                                                    }),
                                                )
                                                .join(' · ')}
                                        </p>
                                        {/* Declared indexes (CB-355), read-only: socios and apps add them. */}
                                        {!!item.indexes?.length && (
                                            <ul
                                                data-slot="table-indexes"
                                                aria-label={t('dataspace.dataset:tables.indexes', {
                                                    table: item.name,
                                                })}
                                                className="grid gap-0.5"
                                            >
                                                {item.indexes.map((index) => (
                                                    <li key={index.name} className="break-words">
                                                        <Trans
                                                            t={t}
                                                            i18nKey="dataspace.dataset:tables.index"
                                                            context={index.unique ? 'unique' : undefined}
                                                            values={{ name: index.name, columns: index.columns }}
                                                            components={{ name: <span className="font-medium" /> }}
                                                        />
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                ))}
                            {tableViews && table && !selectedAnalytical && (
                                <TableView
                                    key={`${datasetId}/${table}`}
                                    datasetId={datasetId}
                                    table={table}
                                    fieldsSaved={fieldsSaved}
                                    refreshed={detail}
                                />
                            )}
                            {page && (
                                <ResultTable
                                    result={page}
                                    label={t('dataspace.dataset:tables.rows-label', { table })}
                                    rowids={page.rowids}
                                    remove={
                                        dataset.access === 'shared'
                                            ? (rowid) => setRemoveRow({ table, rowid })
                                            : undefined
                                    }
                                />
                            )}
                            {page && (
                                <div className="flex items-center gap-2 text-sm">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        disabled={offset === 0}
                                        onClick={() => setOffset(Math.max(0, offset - PAGE))}
                                    >
                                        {t('dataspace.dataset:tables.previous')}
                                    </Button>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        disabled={offset + PAGE >= page.total}
                                        onClick={() => setOffset(offset + PAGE)}
                                    >
                                        {t('dataspace.dataset:tables.next')}
                                    </Button>
                                    <span className="text-muted-foreground" data-slot="rows-range">
                                        {page.total
                                            ? t('dataspace.dataset:tables.range', {
                                                  from: offset + 1,
                                                  to: Math.min(offset + PAGE, page.total),
                                                  total: page.total,
                                              })
                                            : t('dataspace.dataset:tables.no-rows')}
                                    </span>
                                </div>
                            )}
                        </CardContent>
                    )}
                </Card>
                {/* Sharing with plugins' pages (CB-452, step 15b): anyone who reads it, their own grants. */}
                {dashboards && <PluginSharing datasetId={datasetId} />}
                {/* The Fields panel (CB-451): the dataset's page is what its
          item in a Space opens; only people who may write it see it. */}
                {placeUnder && owner && table && (
                    <FieldsPanel datasetId={datasetId} table={table} onSaved={() => setFieldsSaved((n) => n + 1)} />
                )}
                <Card>
                    <CardHeader>
                        <CardTitle>{t('dataspace.dataset:query.title')}</CardTitle>
                        <CardDescription>
                            {analyticsSql && canAnalytics
                                ? t('dataspace.dataset:query.description-analytical')
                                : t('dataspace.dataset:query.description')}
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-3">
                        {canAnalytics && (
                            <label className="flex items-center gap-2 text-sm">
                                <input
                                    type="checkbox"
                                    data-slot="query-analytics"
                                    checked={analyticsSql}
                                    onChange={(event) => setAnalyticsSql(event.target.checked)}
                                />
                                {t('dataspace.dataset:query.analytical')}
                            </label>
                        )}
                        <Textarea
                            aria-label={t('dataspace.dataset:query.label')}
                            className="min-h-20 font-mono text-sm"
                            value={sql}
                            onChange={(event) => setSql(event.target.value)}
                            placeholder={t('dataspace.dataset:query.placeholder')}
                        />
                        <div>
                            <Button disabled={running || !sql.trim()} onClick={() => void run()}>
                                <Play />{' '}
                                {running ? t('dataspace.dataset:query.running') : t('dataspace.dataset:query.run')}
                            </Button>
                        </div>
                        {queryError && (
                            <p role="alert" className="text-sm text-destructive">
                                {queryError}
                            </p>
                        )}
                        {result && (
                            <>
                                <ResultTable result={result} label={t('dataspace.dataset:query.result-label')} />
                                <small className="text-xs text-muted-foreground">
                                    {result.truncated
                                        ? t('dataspace.dataset:query.result-truncated', {
                                              count: result.rows.length,
                                              ms: result.ms,
                                          })
                                        : t('dataspace.dataset:query.result', {
                                              count: result.rows.length,
                                              ms: result.ms,
                                          })}
                                </small>
                            </>
                        )}
                    </CardContent>
                </Card>
                {owner && (
                    <Card>
                        <CardHeader>
                            <CardTitle>{t('dataspace.dataset:audit.title')}</CardTitle>
                            <CardDescription>{t('dataspace.dataset:audit.description')}</CardDescription>
                        </CardHeader>
                        <CardContent>
                            {audit ? <AuditTable entries={audit} /> : <Skeleton className="h-16" />}
                        </CardContent>
                    </Card>
                )}
            </div>
            {removeRow && (
                <DeleteRowDialog
                    path={`/data/shared/${encodeURIComponent(dataset.scratchForDotId!)}/tables/${encodeURIComponent(removeRow.table)}/rows`}
                    rowid={removeRow.rowid}
                    onClose={() => setRemoveRow(undefined)}
                    deleted={load}
                />
            )}
            {historyOff && (
                <HistoryOffDialog
                    table={historyOff}
                    onClose={() => setHistoryOff(undefined)}
                    onConfirm={() => void setHistory(historyOff, false)}
                />
            )}
            {confirm && (
                <DeleteDatasetDialog
                    datasetId={datasetId}
                    base={base}
                    name={dataset.name}
                    plugin={dataset.plugin?.name}
                    shared={!!dataset.sharedSpaceId}
                    onClose={() => setConfirm(false)}
                    deleted={() => navigate('/data')}
                />
            )}
            {/* Moved meanwhile, it isn't what they were asked any more. */}
            {leaving && leaving.from === dataset.sharedSpaceId && (
                <LeaveSpaceDialog
                    {...leaving}
                    datasetId={datasetId}
                    name={dataset.name}
                    spaces={shell.workspace.spaces}
                    onClose={() => setLeaving(undefined)}
                    moved={load}
                />
            )}
        </WorkspacePage>
    );
}

/**
 * "Under page" (CB-451): where the dataset sits in its Space,
 * at its root or under one of its pages; never under another dataset. Only
 * the Space's editors move it there; the server checks again.
 */
function DatasetParent({
    spaceId,
    value,
    disabled,
    onChange,
}: {
    spaceId: string;
    value: string | null;
    disabled: boolean;
    onChange: (parentId: string | null) => void;
}) {
    const { t } = useTranslation(['dataspace.dataset']);
    const [pages, setPages] = useState<PageTreeItem[]>([]);
    useEffect(() => {
        let current = true;
        api<PageTreeItem[]>(`/spaces/${encodeURIComponent(spaceId)}/page-tree`).then(
            (tree) => current && setPages(tree),
            () => current && setPages([]),
        );
        return () => {
            current = false;
        };
    }, [spaceId]);
    return (
        <label className="grid min-w-0 gap-1">
            {t('dataspace.dataset:settings.under')}
            <select
                data-slot="dataset-parent"
                className={`${fieldClass} w-full sm:w-auto`}
                value={value ?? ''}
                disabled={disabled}
                onChange={(event) => onChange(event.target.value || null)}
            >
                <option value="">{t('dataspace.dataset:settings.top-level')}</option>
                {pages.map((page) => (
                    <option key={page.id} value={page.id}>
                        {page.title.trim() || t('dataspace.dataset:settings.untitled')}
                    </option>
                ))}
            </select>
        </label>
    );
}

/** Asks before a row of a company socio's shared table goes (dataspace.dialogs, on demand). */
const DeleteRowDialog = onDemand(
    ['dataspace.dialogs'],
    function DeleteRowDialog({
        path,
        rowid,
        onClose,
        deleted,
    }: {
        /** The shared table's rows: `/data/shared/<dot>/tables/<table>/rows`. */
        path: string;
        rowid: number;
        onClose: () => void;
        deleted: () => Promise<unknown>;
    }) {
        const { t } = useTranslation(['dataspace.dialogs']);
        const message = useErrorText(['dataspace', 'common']);
        return (
            <ConfirmDelete
                title={t('dataspace.dialogs:delete-row.title')}
                action={t('dataspace.dialogs:delete')}
                onClose={onClose}
                onConfirm={async () => {
                    try {
                        await api(path, 'DELETE', { rowids: [rowid] });
                        onClose();
                        await deleted();
                    } catch (error) {
                        toast.error(message(error, t('dataspace.dialogs:delete-row.failed')));
                    }
                }}
            >
                {t('dataspace.dialogs:delete-row.body')}
            </ConfirmDelete>
        );
    },
);

/** Asks before a table's row history is turned off (dataspace.dialogs, on demand). */
const HistoryOffDialog = onDemand(
    ['dataspace.dialogs'],
    function HistoryOffDialog({
        table,
        onClose,
        onConfirm,
    }: {
        table: string;
        onClose: () => void;
        onConfirm: () => void;
    }) {
        const { t } = useTranslation(['dataspace.dialogs']);
        return (
            <AlertDialog open onOpenChange={(open) => !open && onClose()}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t('dataspace.dialogs:history-off.title', { table })}</AlertDialogTitle>
                        <AlertDialogDescription>{t('dataspace.dialogs:history-off.body')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>{t('dataspace.dialogs:cancel')}</AlertDialogCancel>
                        <Button variant="destructive" onClick={onConfirm}>
                            {t('dataspace.dialogs:history-off.confirm')}
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        );
    },
);

/** Asks before the dataset goes, then says so (dataspace.dialogs, on demand). */
const DeleteDatasetDialog = onDemand(
    ['dataspace.dialogs'],
    function DeleteDatasetDialog({
        datasetId,
        base,
        name,
        plugin,
        shared,
        onClose,
        deleted,
    }: {
        datasetId: string;
        /** `/data/datasets/<id>`. */
        base: string;
        name: string;
        /** The plugin that writes it, if one does: then it is the workspace's. */
        plugin?: string;
        /** Shared with a Space. */
        shared: boolean;
        onClose: () => void;
        deleted: () => void;
    }) {
        const { t } = useTranslation(['dataspace.dialogs']);
        const message = useErrorText(['dataspace', 'common']);
        const uses = useDatasetUses(datasetId);
        const context = plugin ? (shared ? 'workspace-shared' : 'workspace') : shared ? 'shared' : undefined;
        return (
            <AlertDialog open onOpenChange={(open) => !open && onClose()}>
                <AlertDialogContent className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]">
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t('dataspace.dialogs:delete-dataset.title', { name })}</AlertDialogTitle>
                        <AlertDialogDescription>
                            {plugin && `${t('dataspace.dialogs:delete-dataset.plugin', { plugin })} `}
                            {t('dataspace.dialogs:delete-dataset.body', { context })}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <LosesFigures uses={uses} />
                    <AlertDialogFooter>
                        <AlertDialogCancel>{t('dataspace.dialogs:cancel')}</AlertDialogCancel>
                        <Button
                            variant="destructive"
                            disabled={uses.loading}
                            onClick={async () => {
                                try {
                                    await api(base, 'DELETE');
                                    onClose();
                                    toast.success(t('dataspace.dialogs:delete-dataset.deleted', { name }));
                                    deleted();
                                } catch (e) {
                                    toast.error(message(e, t('dataspace.dialogs:delete-dataset.failed')));
                                }
                            }}
                        >
                            {t('dataspace.dialogs:delete-dataset.confirm')}
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        );
    },
);

import { Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import {
    reservedUserId,
    type DataAuditEntry,
    type DataSpaceState,
    type DatasetView,
    type GrantAccess,
} from '@socio/shared/data-types';
import { formatNumber } from '@socio/shared/locale';
import { MODULE_IDS } from '@socio/shared/modules';
import type { Dot } from '@socio/shared/types';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { useLiveTopic } from '../../lib/change-channel';
import { LocalTime } from '../../lib/local-time';
import { useLoaderSeed } from '../../lib/page-loader';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';

import { fieldClass, formatTime } from './format';
import { SharedAreas } from './SharedAreas';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

/** Where a dataset comes from, in a badge. */
export function DatasetKind({ dataset }: { dataset: DatasetView }) {
    const { t } = useTranslation(['dataspace']);
    if (dataset.plugin) {
        // A workspace dataset a service plugin writes (CB-451): admins manage it.
        return <Badge variant="outline">{t('dataspace:kind.written-by', { plugin: dataset.plugin.name })}</Badge>;
    }
    if (dataset.wasWrittenBy) {
        // Its writer was uninstalled or rebound: the workspace's, bindable again.
        return (
            <Badge variant="outline">{t('dataspace:kind.was-written-by', { plugin: dataset.wasWrittenBy.name })}</Badge>
        );
    }
    if (dataset.access === 'shared') {
        return (
            <Badge variant="secondary">
                {dataset.dotName
                    ? t('dataspace:kind.shared-with', { socio: dataset.dotName })
                    : t('dataspace:kind.shared-with-unknown')}
            </Badge>
        );
    }
    if (dataset.access === 'read' && reservedUserId(dataset.ownerUserId)) {
        // A workspace dataset a promoted app's data moved into (CB-354).
        return (
            <Badge variant="outline">
                {dataset.dotName
                    ? t('dataspace:kind.workspace', { socio: dataset.dotName })
                    : t('dataspace:kind.workspace-unknown')}
            </Badge>
        );
    }
    if (dataset.access === 'read') {
        return <Badge variant="outline">{t('dataspace:kind.shared-by', { owner: dataset.ownerName ?? '' })}</Badge>;
    }
    if (dataset.kind === 'scratch') {
        return (
            <Badge variant="secondary">
                {dataset.fromDeletedDot
                    ? t('dataspace:kind.deleted-socio')
                    : dataset.dotName
                      ? t('dataspace:kind.scratch', { socio: dataset.dotName })
                      : t('dataspace:kind.scratch-unknown')}
            </Badge>
        );
    }
    return (
        <Badge variant="outline">
            {dataset.sharedSpaceId ? t('dataspace:kind.space') : t('dataspace:kind.dataset')}
        </Badge>
    );
}

function UsageBar({ used, max }: { used: number; max: number }) {
    const { t } = useTranslation(['dataspace']);
    const share = Math.min(100, Math.round((used / Math.max(max, 1)) * 100));
    return (
        <div className="grid gap-1">
            <div
                className="h-2 overflow-hidden rounded-full bg-muted"
                role="meter"
                aria-label={t('dataspace:usage.label')}
                aria-valuenow={share}
                aria-valuemin={0}
                aria-valuemax={100}
            >
                <div className="h-full rounded-full bg-primary" style={{ width: `${share}%` }} />
            </div>
            <small className="text-xs text-muted-foreground">{t('dataspace:usage.line', { used, max, share })}</small>
        </div>
    );
}

/**
 * `/data`: the signed-in user's data space. Datasets (their Dots' scratch
 * datasets, their own, and others' shared with a Space), files, grants per
 * Dot, the audit trail, and usage; admins also see everyone's usage.
 */
export function DataPage({
    initial,
}: {
    /** The page's loader data: shown at once, with no second read. */
    initial?: DataSpaceState;
} = {}) {
    const { t } = useTranslation(['dataspace', 'dataspace.page']);
    const message = useErrorText(['dataspace', 'common']);
    // The latest t and wording, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const latestMessage = useRef(message);
    latestMessage.current = message;
    const shell = useShell();
    const [params, setParams] = useSearchParams();
    const tab = params.get('tab') ?? 'datasets';
    const [state, setState] = useState<DataSpaceState | undefined>(initial);
    const seeded = useRef(!!initial);
    useLoaderSeed(initial, setState);
    const [audit, setAudit] = useState<DataAuditEntry[]>();
    const load = useCallback(
        () =>
            // Files are listed on Media; this page shows their count.
            api<DataSpaceState>('/data?files=false')
                .then(setState)
                .catch((e) => toast.error(latestMessage.current(e, latestT.current('dataspace.page:load-failed')))),
        [],
    );
    useLiveTopic('data', load);
    useEffect(() => {
        if (seeded.current) {
            seeded.current = false;
            return;
        }
        void load();
    }, [load]);
    useEffect(() => {
        if (tab === 'audit') {
            void api<DataAuditEntry[]>('/data/audit')
                .then(setAudit)
                .catch((e) => toast.error(latestMessage.current(e, latestT.current('dataspace.page:audit-failed'))));
        }
    }, [tab]);
    const dots = shell.workspace.dots;
    return (
        <WorkspacePage
            slot="data-page"
            module={MODULE_IDS.data}
            title={t('dataspace:title')}
            description={t('dataspace.page:description')}
        >
            {state && (
                <div className="mb-4 max-w-md">
                    <UsageBar used={state.usage.own.totalBytes} max={state.usage.limits.userMaxBytes} />
                </div>
            )}
            <Tabs
                value={tab}
                onValueChange={(next) => setParams(next === 'datasets' ? {} : { tab: next }, { replace: true })}
                className="gap-4"
            >
                <TabsList
                    aria-label={t('dataspace.page:tabs.label')}
                    className="max-w-full flex-wrap justify-start gap-1 group-data-[orientation=horizontal]/tabs:h-auto"
                >
                    <TabsTrigger value="datasets">{t('dataspace.page:tabs.datasets')}</TabsTrigger>
                    <TabsTrigger value="files">{t('dataspace.page:tabs.files')}</TabsTrigger>
                    <TabsTrigger value="shared">{t('dataspace.page:tabs.shared')}</TabsTrigger>
                    <TabsTrigger value="dots">{t('dataspace.page:tabs.dots')}</TabsTrigger>
                    <TabsTrigger value="audit">{t('dataspace.page:tabs.audit')}</TabsTrigger>
                    <TabsTrigger value="usage">{t('dataspace.page:tabs.usage')}</TabsTrigger>
                </TabsList>
                <TabsContent value="datasets">
                    {state ? <Datasets state={state} reload={load} /> : <Skeleton className="h-32" />}
                </TabsContent>
                <TabsContent value="files">
                    {state ? <Files count={state.usage.own.files} /> : <Skeleton className="h-32" />}
                </TabsContent>
                <TabsContent value="shared">
                    {state ? <SharedAreas areas={state.shared ?? []} reload={load} /> : <Skeleton className="h-32" />}
                </TabsContent>
                <TabsContent value="dots">
                    {state ? <DotAccess state={state} dots={dots} reload={load} /> : <Skeleton className="h-32" />}
                </TabsContent>
                <TabsContent value="audit">
                    {audit ? <AuditTable entries={audit} /> : <Skeleton className="h-32" />}
                </TabsContent>
                <TabsContent value="usage">
                    {state ? <Usage state={state} /> : <Skeleton className="h-32" />}
                </TabsContent>
            </Tabs>
        </WorkspacePage>
    );
}

function Datasets({ state, reload }: { state: DataSpaceState; reload: () => void }) {
    const { t } = useTranslation(['dataspace', 'dataspace.page']);
    const message = useErrorText(['dataspace', 'common']);
    const latestT = useRef(t);
    latestT.current = t;
    const [name, setName] = useState('');
    const [creating, setCreating] = useState(false);
    const create = async (event: FormEvent) => {
        event.preventDefault();
        if (!name.trim()) {
            return;
        }
        setCreating(true);
        try {
            await api('/data/datasets', 'POST', { name: name.trim() });
            setName('');
            reload();
        } catch (e) {
            toast.error(message(e, latestT.current('dataspace.page:datasets.create-failed')));
        } finally {
            setCreating(false);
        }
    };
    return (
        <Card>
            <CardHeader>
                <CardTitle>{t('dataspace.page:datasets.title')}</CardTitle>
                <CardDescription>{t('dataspace.page:datasets.description')}</CardDescription>
                <CardAction>
                    <form className="flex gap-2" onSubmit={create}>
                        <Input
                            aria-label={t('dataspace.page:datasets.new-label')}
                            placeholder={t('dataspace.page:datasets.new-placeholder')}
                            value={name}
                            maxLength={80}
                            onChange={(event) => setName(event.target.value)}
                        />
                        <Button type="submit" disabled={creating || !name.trim()}>
                            <Plus /> {t('dataspace.page:datasets.create')}
                        </Button>
                    </form>
                </CardAction>
            </CardHeader>
            <CardContent>
                {!state.datasets.length ? (
                    <p className="text-sm text-muted-foreground">{t('dataspace.page:datasets.empty')}</p>
                ) : (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>{t('dataspace.page:datasets.name')}</TableHead>
                                <TableHead>{t('dataspace.page:datasets.kind')}</TableHead>
                                <TableHead className="text-right">{t('dataspace.page:datasets.tables')}</TableHead>
                                <TableHead className="text-right">{t('dataspace.page:datasets.size')}</TableHead>
                                {/* On a phone the dataset's page shows these (CB-262). */}
                                <TableHead className="hidden sm:table-cell">
                                    {t('dataspace.page:datasets.retention')}
                                </TableHead>
                                <TableHead className="hidden sm:table-cell">
                                    {t('dataspace.page:datasets.updated')}
                                </TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {state.datasets.map((dataset) => (
                                <TableRow key={dataset.id} data-dataset={dataset.name}>
                                    <TableCell className="font-medium whitespace-normal wrap-anywhere">
                                        <Link
                                            className="underline-offset-4 hover:underline"
                                            to={`/data/datasets/${dataset.id}`}
                                        >
                                            {dataset.name}
                                        </Link>
                                    </TableCell>
                                    <TableCell>
                                        <DatasetKind dataset={dataset} />
                                    </TableCell>
                                    <TableCell className="text-right">{formatNumber(dataset.tableCount)}</TableCell>
                                    <TableCell className="text-right">
                                        {t('dataspace:size', { size: dataset.sizeBytes })}
                                    </TableCell>
                                    <TableCell className="hidden sm:table-cell">
                                        {dataset.retentionDays
                                            ? t('dataspace.page:datasets.retention-days', {
                                                  count: dataset.retentionDays,
                                              })
                                            : t('dataspace.page:datasets.keep')}
                                    </TableCell>
                                    <TableCell className="hidden sm:table-cell">
                                        <LocalTime value={dataset.updatedAt} format={formatTime} />
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                )}
            </CardContent>
        </Card>
    );
}

/** Files moved to the Media page (CB-54); the tab points there. */
function Files({ count }: { count: number }) {
    const { t } = useTranslation(['dataspace.page']);
    return (
        <Card data-slot="data-files-moved">
            <CardHeader>
                <CardTitle>{t('dataspace.page:files.title')}</CardTitle>
                <CardDescription>{t('dataspace.page:files.description')}</CardDescription>
                <CardAction>
                    <Button asChild>
                        <Link to="/media">{t('dataspace.page:files.open')}</Link>
                    </Button>
                </CardAction>
            </CardHeader>
            <CardContent>
                <p className="text-sm text-muted-foreground">{t('dataspace.page:files.count', { count })}</p>
            </CardContent>
        </Card>
    );
}

function DotAccess({ state, dots, reload }: { state: DataSpaceState; dots: Dot[]; reload: () => void }) {
    const { t } = useTranslation(['dataspace', 'dataspace.page']);
    const message = useErrorText(['dataspace', 'common']);
    const latestT = useRef(t);
    latestT.current = t;
    const own = state.datasets.filter((dataset) => dataset.access === 'owner');
    const save = async (body: Record<string, unknown>) => {
        try {
            await api('/data/grants', 'PUT', body);
            reload();
        } catch (e) {
            toast.error(message(e, latestT.current('dataspace.page:dots.save-failed')));
        }
    };
    const revoke = async (id: string) => {
        try {
            await api(`/data/grants/${id}`, 'DELETE');
            reload();
        } catch (e) {
            toast.error(message(e, latestT.current('dataspace.page:dots.remove-failed')));
        }
    };
    return (
        <div className="grid gap-4">
            {dots.map((dot) => {
                const grants = state.grants.filter((grant) => grant.dotId === dot.id);
                return (
                    <Card key={dot.id} data-dot={dot.name}>
                        <CardHeader>
                            <CardTitle>{dot.name}</CardTitle>
                            <CardDescription>
                                {t('dataspace.page:dots.description', { folder: `dots/${dot.id}/` })}
                            </CardDescription>
                            <CardAction>
                                <Button variant="outline" size="sm" asChild>
                                    <Link to={`/approvals?dot=${dot.id}`}>{t('dataspace.page:dots.policies')}</Link>
                                </Button>
                            </CardAction>
                        </CardHeader>
                        <CardContent className="grid gap-3">
                            {grants.map((grant) => (
                                <div
                                    key={grant.id}
                                    className="flex flex-wrap items-center gap-2 text-sm"
                                    data-grant={grant.datasetName ?? grant.folder}
                                >
                                    <span className="font-medium">
                                        {grant.datasetName
                                            ? t('dataspace.page:dots.grant-dataset', { name: grant.datasetName })
                                            : t('dataspace.page:dots.grant-folder', { folder: grant.folder ?? '' })}
                                    </span>
                                    <select
                                        data-slot="grant-access"
                                        aria-label={t('dataspace:access.label')}
                                        className={fieldClass}
                                        value={grant.access}
                                        onChange={(event) =>
                                            void save({
                                                dotId: dot.id,
                                                ...(grant.datasetId
                                                    ? { datasetId: grant.datasetId }
                                                    : { folder: grant.folder }),
                                                access: event.target.value as GrantAccess,
                                            })
                                        }
                                    >
                                        <option value="read">{t('dataspace:access.read')}</option>
                                        <option value="write">{t('dataspace:access.write')}</option>
                                    </select>
                                    <Button variant="ghost" size="sm" onClick={() => void revoke(grant.id)}>
                                        {t('dataspace.page:dots.remove')}
                                    </Button>
                                </div>
                            ))}
                            {!grants.length && (
                                <p className="text-sm text-muted-foreground">{t('dataspace.page:dots.none')}</p>
                            )}
                            <GrantForm
                                dot={dot}
                                datasets={own.filter((dataset) => dataset.scratchForDotId !== dot.id)}
                                onSave={save}
                            />
                        </CardContent>
                    </Card>
                );
            })}
        </div>
    );
}

function GrantForm({
    dot,
    datasets,
    onSave,
}: {
    dot: Dot;
    datasets: DatasetView[];
    onSave: (body: Record<string, unknown>) => Promise<void>;
}) {
    const { t } = useTranslation(['dataspace', 'dataspace.page']);
    const [target, setTarget] = useState('');
    const [folder, setFolder] = useState('');
    const [access, setAccess] = useState<GrantAccess>('read');
    return (
        <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
                event.preventDefault();
                if (!target) {
                    return;
                }
                void onSave({
                    dotId: dot.id,
                    ...(target === '__folder' ? { folder } : { datasetId: target }),
                    access,
                }).then(() => {
                    setTarget('');
                    setFolder('');
                });
            }}
        >
            <select
                data-slot="grant-target"
                aria-label={t('dataspace.page:dots.target-label', { socio: dot.name })}
                className={fieldClass}
                value={target}
                onChange={(event) => setTarget(event.target.value)}
            >
                <option value="">{t('dataspace.page:dots.target-placeholder')}</option>
                {datasets.map((dataset) => (
                    <option key={dataset.id} value={dataset.id}>
                        {dataset.name}
                    </option>
                ))}
                <option value="__folder">{t('dataspace.page:dots.target-folder')}</option>
            </select>
            {target === '__folder' && (
                <Input
                    aria-label={t('dataspace.page:dots.folder')}
                    placeholder={t('dataspace.page:dots.folder-placeholder')}
                    className="w-48"
                    value={folder}
                    onChange={(event) => setFolder(event.target.value)}
                />
            )}
            <select
                data-slot="grant-new-access"
                aria-label={t('dataspace:access.label')}
                className={fieldClass}
                value={access}
                onChange={(event) => setAccess(event.target.value as GrantAccess)}
            >
                <option value="read">{t('dataspace:access.read')}</option>
                <option value="write">{t('dataspace:access.write')}</option>
            </select>
            <Button type="submit" size="sm" disabled={!target || (target === '__folder' && !folder.trim())}>
                {t('dataspace.page:dots.grant')}
            </Button>
        </form>
    );
}

/** Who did it, as the audit trail says: a socio (or its computer) by name, else the kind. */
function useActor() {
    const { t } = useTranslation(['dataspace']);
    return (entry: DataAuditEntry) => {
        switch (entry.actorKind) {
            case 'dot':
                return entry.dotName ?? t('dataspace:audit.deleted');
            case 'token':
                return entry.dotName
                    ? t('dataspace:audit.computer', { socio: entry.dotName })
                    : t('dataspace:audit.deleted-computer');
            case 'user':
                return t('dataspace:audit.you');
            case 'plugin':
                return t('dataspace:audit.plugin');
            default:
                return t('dataspace:audit.system');
        }
    };
}

export function AuditTable({ entries }: { entries: DataAuditEntry[] }) {
    const { t } = useTranslation(['dataspace']);
    const actor = useActor();
    if (!entries.length) {
        return <p className="text-sm text-muted-foreground">{t('dataspace:audit.empty')}</p>;
    }
    return (
        <Table data-slot="data-audit">
            <TableHeader>
                <TableRow>
                    <TableHead>{t('dataspace:audit.when')}</TableHead>
                    <TableHead>{t('dataspace:audit.who')}</TableHead>
                    <TableHead>{t('dataspace:audit.action')}</TableHead>
                    <TableHead>{t('dataspace:audit.on')}</TableHead>
                    <TableHead>{t('dataspace:audit.outcome')}</TableHead>
                    <TableHead>{t('dataspace:audit.detail')}</TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {entries.map((entry) => (
                    <TableRow key={entry.id}>
                        <TableCell className="whitespace-nowrap">{formatTime(entry.createdAt)}</TableCell>
                        <TableCell>{actor(entry)}</TableCell>
                        {/* The server's name for the action (read_rows, grant): data, as stored. */}
                        <TableCell>{entry.action.replace(/_/g, ' ')}</TableCell>
                        <TableCell className="max-w-48 truncate">{entry.target}</TableCell>
                        <TableCell>
                            <Badge
                                variant={
                                    entry.outcome === 'ok'
                                        ? 'secondary'
                                        : entry.outcome === 'pending'
                                          ? 'outline'
                                          : 'destructive'
                                }
                            >
                                {t(`dataspace:audit.outcomes.${entry.outcome}`)}
                            </Badge>
                        </TableCell>
                        <TableCell className="max-w-80 truncate text-muted-foreground" title={entry.detail ?? ''}>
                            {entry.detail}
                        </TableCell>
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    );
}

function Usage({ state }: { state: DataSpaceState }) {
    const { t } = useTranslation(['dataspace', 'dataspace.page']);
    const { limits, own, all } = state.usage;
    return (
        <div className="grid gap-4">
            <Card>
                <CardHeader>
                    <CardTitle>{t('dataspace.page:usage.title')}</CardTitle>
                    <CardDescription>{t('dataspace.page:usage.description')}</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3 text-sm">
                    <UsageBar used={own.totalBytes} max={limits.userMaxBytes} />
                    <ul className="grid gap-1 text-muted-foreground" data-slot="data-limits">
                        <li>
                            {t('dataspace.page:usage.own', {
                                datasets: t('dataspace.page:usage.own-datasets', {
                                    count: own.datasets,
                                    size: own.datasetBytes,
                                }),
                                files: t('dataspace.page:usage.own-files', { count: own.files, size: own.fileBytes }),
                            })}
                        </li>
                        <li>
                            {t('dataspace.page:usage.each', {
                                dataset: limits.datasetMaxBytes,
                                file: limits.fileMaxBytes,
                            })}
                        </li>
                        <li>{t('dataspace.page:usage.max-datasets', { count: limits.maxDatasets })}</li>
                        <li>
                            {t('dataspace.page:usage.queries', {
                                timeout: limits.queryTimeoutMs,
                                rows: limits.queryMaxRows,
                                statements: limits.statementsPerMinute,
                            })}
                        </li>
                    </ul>
                </CardContent>
            </Card>
            {all && (
                <Card data-slot="data-usage-all">
                    <CardHeader>
                        <CardTitle>{t('dataspace.page:usage.all.title')}</CardTitle>
                        <CardDescription>{t('dataspace.page:usage.all.description')}</CardDescription>
                    </CardHeader>
                    <CardContent>
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>{t('dataspace.page:usage.all.person')}</TableHead>
                                    <TableHead className="text-right">
                                        {t('dataspace.page:usage.all.datasets')}
                                    </TableHead>
                                    <TableHead className="text-right">{t('dataspace.page:usage.all.files')}</TableHead>
                                    <TableHead className="text-right">{t('dataspace.page:usage.all.used')}</TableHead>
                                    <TableHead className="text-right">
                                        {t('dataspace.page:usage.all.deleted')}
                                    </TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {all.map((entry) => (
                                    <TableRow key={entry.userId}>
                                        <TableCell>{entry.userName}</TableCell>
                                        <TableCell className="text-right">{formatNumber(entry.datasets)}</TableCell>
                                        <TableCell className="text-right">{formatNumber(entry.files)}</TableCell>
                                        <TableCell className="text-right">
                                            {t('dataspace:size', { size: entry.totalBytes })}
                                        </TableCell>
                                        <TableCell
                                            className="text-right"
                                            title={t('dataspace.page:usage.all.deleted-title', {
                                                datasets: t('dataspace.page:usage.all.deleted-datasets', {
                                                    count: entry.deletedDatasets ?? 0,
                                                }),
                                                files: t('dataspace.page:usage.all.deleted-files', {
                                                    count: entry.deletedFiles ?? 0,
                                                }),
                                            })}
                                        >
                                            {t('dataspace:size', { size: entry.deletedBytes ?? 0 })}
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </CardContent>
                </Card>
            )}
        </div>
    );
}

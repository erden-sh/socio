import { ChevronRight, Search, TriangleAlert } from 'lucide-react';
/**
 * Extensions catalog layout adapted from calcom/cal.diy (MIT),
 * apps/web/modules/apps and packages/app-store: app cards, an app detail
 * page, and an Installed tab.
 * Copyright (c) Cal.com, Inc.
 *
 * Empty states borrow the spacing and type of satnaing/shadcn-admin (MIT).
 * Copyright (c) Sat Naing.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import { AppCard, AppDetail, CatalogEmpty, ScreenshotFrame } from '@socio/plugin-ui';
import { compareText } from '@socio/shared/locale';
import { MODULE_IDS } from '@socio/shared/modules';
import type { PluginBindingPlan } from '@socio/shared/plugins/bindings';
import { OPEN_ANY_HTTPS_SCOPE } from '@socio/shared/plugins/plugins';

import { api } from '../../lib/api';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';

import { CatalogsSection } from './CatalogsSection';
import { JobBadges, usePluginJobTrouble, type JobTrouble } from './plugin-jobs';
import {
    BackupBadge,
    managePath,
    HostAccessLine,
    OpenAnyHttpsScope,
    OpenPlugin,
    PluginMark,
    StorageWarnings,
    useFailed,
    usePluginWords,
    type CatalogProblemRow,
    type CatalogRow,
    type InstalledRow,
    type PluginList,
} from './plugin-rows';
import { pluginSettling, usePluginStatusPoll } from './plugin-status';
import { bindingsNeedAsking, PluginInstallDialog } from './PluginDatasetBindings';
import { useCatalogSettingProblemText } from './setting-problems';

import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

/**
 * `/plugins`: this instance's catalog and the services an admin has
 * installed. The catalog is empty until `PLUGIN_CATALOGS` names something.
 * Its words are the route's (plugins, plugins.catalog); the install
 * dialog's load on demand (plugins.bindings).
 */
export function PluginsPage() {
    const { t } = useTranslation(['plugins', 'plugins.catalog']);
    const failed = useFailed();
    // The latest t, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const shell = useShell();
    const [params, setParams] = useSearchParams();
    const navigate = useNavigate();
    const [data, setData] = useState<PluginList>();
    const [query, setQuery] = useState('');
    const asked = params.get('tab');
    // Catalogs is the admin's (socio-7); the page is behind the admin gate too.
    const tab = asked === 'installed' ? 'installed' : asked === 'catalogs' && shell.admin ? 'catalogs' : 'discover';
    const appId = params.get('app') ?? '';
    const load = useCallback(
        () =>
            api<PluginList>('/plugins')
                .then(setData)
                .catch((error) => failed(error, latestT.current('plugins:load-failed'))),
        [failed],
    );
    useEffect(() => void load(), [load]);
    // Plugins on their way up: their status chips follow them (CB-422), quietly.
    const poll = useCallback(
        () =>
            api<PluginList>('/plugins')
                .then(setData)
                .catch(() => undefined),
        [],
    );
    usePluginStatusPoll(!!data?.installed.some(pluginSettling), poll);
    // Jobs that keep failing or stopped reporting, badged on the Installed tab (socio-157).
    const jobTrouble = usePluginJobTrouble(tab === 'installed' ? data?.installed : undefined);
    const act = async (path: string, method: string, body?: unknown) => {
        try {
            await api(path, method, body);
            await shell.refresh();
            await load();
        } catch (error) {
            failed(error, t('plugins:update-failed'));
            // What it asks for may have changed since this page loaded: show it as it is now.
            await load();
        }
    };
    /** The install screen's bindings (CB-451), while it is open. */
    const [binding, setBinding] = useState<{
        id: string;
        name: string;
        plan: PluginBindingPlan;
        acknowledged: string[];
    }>();
    /** Install, asking first which workspace datasets it uses when there is anything to ask (CB-451). */
    const install = async (plugin: CatalogRow) => {
        let plan: PluginBindingPlan;
        try {
            plan = await api<PluginBindingPlan>(`/plugins/${plugin.id}/bindings`);
        } catch (error) {
            failed(error, t('plugins.catalog:datasets-failed'));
            return;
        }
        // The sensitive scope the install page showed, acknowledged; the
        // server refuses it unacknowledged (the catalog may have changed).
        const acknowledged = plugin.openAnyHttps ? [OPEN_ANY_HTTPS_SCOPE] : [];
        if (bindingsNeedAsking(plan)) {
            setBinding({ id: plugin.id, name: plugin.name, plan, acknowledged });
            return;
        }
        await act(`/plugins/${plugin.id}/install`, 'POST', acknowledged.length ? { acknowledged } : {});
    };
    const installedById = new Map(data?.installed.map((row) => [row.id, row]));
    const catalogIds = new Set(data?.catalog.map((row) => row.id));
    // socio-146: an ignored approved update is not a skipped entry; it has its own list.
    const skipped = data?.catalogProblems?.filter((problem) => problem.kind !== 'approval') ?? [];
    const ignoredApprovals = data?.catalogProblems?.filter((problem) => problem.kind === 'approval') ?? [];
    const skippedIds = new Set(skipped.flatMap((problem) => (problem.id ? [problem.id] : [])));
    const setTab = (next: string) => {
        const copy = new URLSearchParams(params);
        if (next === 'discover') {
            copy.delete('tab');
        } else {
            copy.set('tab', next);
        }
        copy.delete('app');
        setParams(copy, { replace: true });
    };
    const openApp = (id: string) => {
        const copy = new URLSearchParams(params);
        copy.set('app', id);
        setParams(copy);
    };
    const detail = data?.catalog.find((row) => row.id === appId);
    const needle = query.trim().toLowerCase();
    /**
     * The catalog as Discover lists it: what the search matches, installed
     * first, then by name in the reader's language. It is sorted at each
     * render, not memoized: compareText reads the active locale, so a
     * language change (which renders the page again) sorts it again.
     */
    const visible = (data?.catalog ?? [])
        .filter((row) => !needle || `${row.name} ${row.description} ${row.author}`.toLowerCase().includes(needle))
        .sort((a, b) => Number(b.installed) - Number(a.installed) || compareText(a.name, b.name));

    return (
        <WorkspacePage
            slot="plugins-page"
            module={MODULE_IDS.plugins}
            title={t('plugins:title')}
            description={t('plugins.catalog:description')}
            actions={
                <div className="relative w-full max-w-xs">
                    <Search
                        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                        aria-hidden
                    />
                    <Input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t('plugins.catalog:search')}
                        aria-label={t('plugins.catalog:search')}
                        className="pl-8"
                    />
                </div>
            }
            bodyClassName="grid gap-8"
        >
            <Tabs value={tab} onValueChange={setTab}>
                <TabsList aria-label={t('plugins.catalog:tabs.label')}>
                    <TabsTrigger value="discover">{t('plugins.catalog:tabs.discover')}</TabsTrigger>
                    <TabsTrigger value="installed">{t('plugins.catalog:tabs.installed')}</TabsTrigger>
                    {shell.admin && <TabsTrigger value="catalogs">{t('plugins.catalog:tabs.catalogs')}</TabsTrigger>}
                </TabsList>
            </Tabs>
            {/* The Catalogs tab shows each catalog's own problems on its row (socio-7). */}
            {skipped.length && !detail && tab !== 'catalogs' ? <CatalogProblems problems={skipped} /> : null}
            {ignoredApprovals.length && !detail && tab !== 'catalogs' ? (
                <IgnoredApprovals problems={ignoredApprovals} />
            ) : null}
            {tab === 'catalogs' && !detail ? (
                <CatalogsSection onChanged={load} />
            ) : !data ? (
                <div className="grid gap-4" aria-busy="true" aria-label={t('plugins.catalog:loading')}>
                    <Skeleton className="h-40" />
                    <Skeleton className="h-40" />
                </div>
            ) : detail ? (
                <CatalogDetail
                    plugin={detail}
                    installed={installedById.get(detail.id)}
                    onBack={() => {
                        const copy = new URLSearchParams(params);
                        copy.delete('app');
                        setParams(copy);
                    }}
                    onInstall={() => void install(detail)}
                    onManage={() => void navigate(managePath(detail.id))}
                />
            ) : tab === 'installed' ? (
                <InstalledList
                    rows={data.installed.filter((row) =>
                        needle ? `${row.name} ${row.description}`.toLowerCase().includes(needle) : true,
                    )}
                    catalogIds={catalogIds}
                    skippedIds={skippedIds}
                    jobTrouble={jobTrouble}
                />
            ) : (
                <Discover catalog={data.catalog} visible={visible} onOpen={openApp} />
            )}
            {binding && (
                <PluginInstallDialog
                    name={binding.name}
                    plan={binding.plan}
                    onClose={() => setBinding(undefined)}
                    onInstall={async (bindings) => {
                        await act(`/plugins/${binding.id}/install`, 'POST', {
                            bindings,
                            ...(binding.acknowledged.length ? { acknowledged: binding.acknowledged } : {}),
                        });
                        setBinding(undefined);
                    }}
                />
            )}
        </WorkspacePage>
    );
}

/**
 * The catalog entries the server skipped at boot, and why: one this Socio
 * is too old for, or one it can't read. Shown on both tabs, since the other
 * entries are offered and installs keep running as they are.
 */
/**
 * Approved updates a catalog lists that this Socio ignores (socio-146): one
 * in a catalog that may not approve (a URL catalog), one that isn't well
 * formed, or one for a plugin its own file doesn't offer.
 */
function IgnoredApprovals({ problems }: { problems: CatalogProblemRow[] }) {
    const { t } = useTranslation(['plugins.catalog']);
    return (
        <section
            className="grid gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 text-sm"
            data-slot="plugin-catalog-approvals"
            aria-labelledby="plugin-catalog-approvals-title"
        >
            <h2 id="plugin-catalog-approvals-title" className="flex items-center gap-2 font-medium">
                <TriangleAlert className="size-4 text-amber-600" aria-hidden="true" />
                {t('plugins.catalog:approvals.title', { count: problems.length })}
            </h2>
            <p className="text-muted-foreground">{t('plugins.catalog:approvals.body')}</p>
            <ul className="grid gap-1">
                {problems.map((problem) => (
                    <li
                        key={`${problem.catalog}:${problem.entry}:${problem.id ?? ''}:${problem.reason}`}
                        data-slot="plugin-catalog-approval"
                        data-kind={problem.kind}
                    >
                        {t('plugins.catalog:approvals.ignored', { catalog: problem.catalog, reason: problem.reason })}
                    </li>
                ))}
            </ul>
        </section>
    );
}

function CatalogProblems({ problems }: { problems: CatalogProblemRow[] }) {
    const { t } = useTranslation(['plugins.catalog']);
    const settingProblemText = useCatalogSettingProblemText();
    return (
        <section
            className="grid gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 text-sm"
            data-slot="plugin-catalog-problems"
            aria-labelledby="plugin-catalog-problems-title"
        >
            <h2 id="plugin-catalog-problems-title" className="flex items-center gap-2 font-medium">
                <TriangleAlert className="size-4 text-amber-600" aria-hidden="true" />
                {t('plugins.catalog:skipped.title', { count: problems.length })}
            </h2>
            <p className="text-muted-foreground">{t('plugins.catalog:skipped.body')}</p>
            <ul className="grid gap-1">
                {problems.map((problem) => {
                    const name =
                        problem.id ??
                        t('plugins.catalog:skipped.entry', { entry: problem.entry, catalog: problem.catalog });
                    // A setting's problem this build has words for, else the server's reason.
                    const setting = problem.setting && settingProblemText(problem.setting);
                    return (
                        <li
                            key={`${problem.catalog}:${problem.entry}`}
                            data-slot="plugin-catalog-problem"
                            data-kind={problem.kind}
                        >
                            {problem.kind === 'needs_socio' && problem.minSocio
                                ? t('plugins.catalog:skipped.needs-socio', { name, version: problem.minSocio })
                                : setting
                                  ? t('plugins.catalog:skipped.invalid-setting', {
                                        name,
                                        key: problem.setting!.key,
                                        problem: setting,
                                    })
                                  : t('plugins.catalog:skipped.invalid', { name, reason: problem.reason })}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

/**
 * The Discover tab: one grid of everything this instance's catalog offers,
 * as the search narrows it, installed first and then by name. Categories
 * and a public registry come later, from Socio Cloud.
 */
function Discover({
    catalog,
    visible,
    onOpen,
}: {
    catalog: CatalogRow[];
    /** The catalog's rows the search matches, in order. */
    visible: CatalogRow[];
    onOpen: (id: string) => void;
}) {
    const { t } = useTranslation(['plugins.catalog']);
    if (catalog.length === 0) {
        return (
            <CatalogEmpty
                title={t('plugins.catalog:empty-catalog.title')}
                body={t('plugins.catalog:empty-catalog.body')}
            />
        );
    }
    if (visible.length === 0) {
        return (
            <CatalogEmpty title={t('plugins.catalog:empty-view.title')} body={t('plugins.catalog:empty-view.body')} />
        );
    }
    // socio-7: an entry's catalog, shown only when more than one catalog offers something.
    const several = new Set(catalog.map((row) => row.source?.catalogId ?? '')).size > 1;
    const sourceText = (row: CatalogRow) =>
        !several || !row.source
            ? undefined
            : row.source.kind === 'bundled'
              ? t('plugins.catalog:source.bundled')
              : row.source.label;
    const sourceTitle = (row: CatalogRow) => {
        const source = sourceText(row);
        return source && row.source?.kind !== 'bundled' ? t('plugins.catalog:source.label', { source }) : undefined;
    };
    const labels = {
        installed: t('plugins.catalog:card.installed'),
        notInstalled: t('plugins.catalog:card.not-installed'),
        details: t('plugins.catalog:card.details'),
    };
    return (
        <ul
            className="grid gap-3 md:grid-cols-2 xl:grid-cols-3"
            aria-label={t('plugins.catalog:list-label')}
            data-slot="plugin-catalog"
        >
            {visible.map((plugin) => (
                <li key={plugin.id} className="grid">
                    <AppCard
                        name={plugin.name}
                        author={plugin.author}
                        version={plugin.version}
                        description={plugin.description}
                        installed={plugin.installed}
                        icon={<PluginMark id={plugin.id} />}
                        onOpen={() => onOpen(plugin.id)}
                        labels={labels}
                        source={sourceText(plugin)}
                        sourceLabel={sourceTitle(plugin)}
                    />
                </li>
            ))}
        </ul>
    );
}

function CatalogDetail({
    plugin,
    installed,
    onBack,
    onInstall,
    onManage,
}: {
    plugin: CatalogRow;
    installed?: InstalledRow;
    onBack: () => void;
    onInstall: () => void;
    onManage: () => void;
}) {
    const { t } = useTranslation(['plugins', 'plugins.catalog']);
    const words = usePluginWords();
    return (
        <AppDetail
            icon={<PluginMark id={plugin.id} large />}
            name={plugin.name}
            meta={t('plugins.catalog:detail.meta', {
                author: plugin.author,
                version: plugin.version,
                display: words.displayLabel(plugin.display, plugin.mode),
                mode: words.modeLabel(plugin.mode),
            })}
            description={plugin.description}
            installed={plugin.installed}
            onBack={onBack}
            onInstall={onInstall}
            onManage={onManage}
            labels={{
                back: t('plugins.catalog:detail.back'),
                manage: t('plugins.catalog:detail.manage'),
                install: t('plugins.catalog:detail.install'),
                screenshots: t('plugins.catalog:detail.screenshots'),
                permissions: t('plugins.catalog:detail.permissions'),
            }}
            screenshots={
                plugin.id === 'social-strategy' ? (
                    <div className="grid gap-3 md:grid-cols-2">
                        <ScreenshotFrame
                            title={t('plugins.catalog:screenshots.week.title')}
                            caption={t('plugins.catalog:screenshots.week.caption')}
                        >
                            <div className="grid h-36 grid-cols-7 gap-1">
                                {Array.from({ length: 7 }, (_, index) => (
                                    <div key={index} className="rounded bg-background/70 p-1">
                                        {index % 2 === 0 && <div className="mt-4 h-8 rounded bg-primary/30" />}
                                    </div>
                                ))}
                            </div>
                        </ScreenshotFrame>
                        <ScreenshotFrame
                            title={t('plugins.catalog:screenshots.composer.title')}
                            caption={t('plugins.catalog:screenshots.composer.caption')}
                        >
                            <div className="grid h-36 grid-cols-[1.2fr_0.8fr] gap-2">
                                <div className="rounded bg-background/80 p-2 text-[10px] text-muted-foreground">
                                    {t('plugins.catalog:screenshots.composer.draft')}
                                </div>
                                <div className="rounded-2xl border bg-background p-2 text-[10px] text-foreground">
                                    <div className="mb-1 flex items-center gap-1">
                                        <span className="size-4 rounded-full bg-sky-500" />
                                        <span className="font-semibold">
                                            {t('plugins.catalog:screenshots.composer.account')}
                                        </span>
                                    </div>
                                    {t('plugins.catalog:screenshots.composer.preview')}
                                </div>
                            </div>
                        </ScreenshotFrame>
                    </div>
                ) : undefined
            }
            permissions={
                <ul className="grid gap-1 text-sm text-muted-foreground">
                    {plugin.openAnyHttps && <OpenAnyHttpsScope as="li" />}
                    <HostAccessLine access={plugin.hostAccess} as="li" />
                    {plugin.storageWarnings?.length ? (
                        <li>
                            <StorageWarnings warnings={plugin.storageWarnings} />
                        </li>
                    ) : null}
                    {plugin.permissions.length === 0 && !plugin.openAnyHttps && !plugin.hostAccess?.issues ? (
                        <li>{t('plugins:no-permissions')}</li>
                    ) : (
                        plugin.permissions.map((item) => (
                            <li key={item}>
                                <span className="font-medium text-foreground">{item}</span>
                                {' · '}
                                {words.permission(item)}
                            </li>
                        ))
                    )}
                </ul>
            }
            status={
                installed ? (
                    <p className="text-sm">
                        {t('plugins.catalog:detail.status', {
                            context: `${installed.enabled ? 'enabled' : 'disabled'}-${installed.mode === 'bundled' ? 'bundled' : 'service'}`,
                        })}
                    </p>
                ) : undefined
            }
        />
    );
}

/**
 * The Installed tab (CB-393): an overview, one row per installed plugin,
 * each linking to the plugin's own page, where its settings, who can use it
 * and Uninstall are.
 */
function InstalledList({
    rows,
    catalogIds,
    skippedIds,
    jobTrouble,
}: {
    rows: InstalledRow[];
    catalogIds: Set<string>;
    /** Installed plugins whose catalog entry this Socio skipped: they keep running as installed. */
    skippedIds: Set<string>;
    /** Each service plugin's jobs that keep failing or stopped reporting (socio-157). */
    jobTrouble: ReadonlyMap<string, JobTrouble>;
}) {
    const { t } = useTranslation(['plugins', 'plugins.catalog']);
    const words = usePluginWords();
    if (rows.length === 0) {
        return (
            <CatalogEmpty
                title={t('plugins.catalog:empty-installed.title')}
                body={t('plugins.catalog:empty-installed.body')}
            />
        );
    }
    return (
        <ul className="grid divide-y rounded-xl border bg-card text-card-foreground" data-slot="plugin-installed">
            {rows.map((plugin) => (
                <li key={plugin.id} className="flex flex-wrap items-center gap-3 p-4" data-slot="plugin-row">
                    <PluginMark id={plugin.id} />
                    <div className="grid min-w-0 flex-1 basis-56 gap-0.5">
                        <Link
                            to={managePath(plugin.id)}
                            className="flex flex-wrap items-center gap-2 font-medium hover:underline"
                            data-slot="plugin-manage-link"
                        >
                            {plugin.name}
                            <Badge variant={words.runVariant(plugin)} data-part="plugin-run-state">
                                {words.runLabel(plugin)}
                            </Badge>
                            {plugin.update && (
                                <Badge variant="outline">
                                    {t('plugins:update-to', { version: plugin.update.version })}
                                </Badge>
                            )}
                            <BackupBadge backup={plugin.backup} />
                            <JobBadges trouble={jobTrouble.get(plugin.id)} />
                        </Link>
                        <p className="line-clamp-2 text-sm text-muted-foreground">{plugin.description}</p>
                        <p className="text-xs text-muted-foreground">
                            {t('plugins:meta', {
                                author: plugin.author,
                                version: plugin.version,
                                context: catalogIds.has(plugin.id)
                                    ? undefined
                                    : skippedIds.has(plugin.id)
                                      ? 'skipped'
                                      : 'removed',
                            })}
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        {plugin.enabled && <OpenPlugin plugin={plugin} variant="outline" />}
                        <Link
                            to={managePath(plugin.id)}
                            aria-label={t('plugins.catalog:manage-label', { name: plugin.name })}
                            className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-sm hover:bg-accent"
                        >
                            {t('plugins.catalog:manage')}
                            <ChevronRight className="size-4" aria-hidden="true" />
                        </Link>
                    </div>
                </li>
            ))}
        </ul>
    );
}

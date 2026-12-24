import { useEffect, useState, type ReactNode } from 'react';
import { Link, useRouteLoaderData } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import {
    PLUGIN_PAGE_PROBLEMS,
    PLUGIN_PAGE_VIEW_CODES,
    type PluginLauncherPage,
    type PluginPageViewAnswer,
} from '@socio/shared/plugins/plugin-pages';
import type { PluginLauncherEntry } from '@socio/shared/plugins/plugins';

import { useRevalidateOn } from '../../hooks/use-tab-refresh';
import { api, ApiError } from '../../lib/api';
import { useLoaderSeed } from '../../lib/page-loader';
import { WorkspacePage } from '../../views/WorkspacePage';
import { TableView } from '../dataspace/views/TableView';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/** Where a page's dataset is shared: its own page, whose settings hold "Shared with". */
const sharingPath = (datasetId: string) => `/data/datasets/${encodeURIComponent(datasetId)}`;

/** The words' context: "board" for a board, the plain "view" words for any other layout. */
const boardOr = (layout: string) => (layout === 'board' ? 'board' : undefined);

/** `resolved`: the refresh the answer came from, so the view rereads its rows only once the page resolved again. */
type Loaded = { answer: PluginPageViewAnswer; resolved: number } | { missing: true } | { failed: true };

/**
 * A plugin's page that shows one of its own dataset views (factory-292):
 * the workspace's own view of the plugin's dataset, as the person, in place
 * of the plugin's frame. The data space says which real view the page's
 * key became; when that view is gone, the table's default view opens with a
 * quiet note. Someone who can't read the dataset is told so, and an admin
 * is offered its sharing.
 */
export function PluginViewPage({
    plugin,
    page,
    missing,
}: {
    plugin: PluginLauncherEntry;
    page: PluginLauncherPage;
    /** What a page the server doesn't know shows (the plugin's "not available"). */
    missing: ReactNode;
}) {
    const { t } = useTranslation(['plugins.frame']);
    const [loaded, setLoaded] = useState<Loaded>();
    // Refreshed as the dataset's own page is: another tab's note on `data`,
    // or this tab coming back, revalidates the route's loader, and its new
    // data resolves the page again (sharing may have changed) and rereads
    // the view's rows, keeping edits waiting to be sent.
    useRevalidateOn('data');
    const [generation, setGeneration] = useState(0);
    useLoaderSeed(useRouteLoaderData('plugins:frame'), () => setGeneration((n) => n + 1));
    useEffect(() => {
        if (page.problem) {
            return;
        }
        const controller = new AbortController();
        api<PluginPageViewAnswer>(
            `/plugins/${encodeURIComponent(plugin.id)}/page-view?path=${encodeURIComponent(page.path)}`,
            'GET',
            undefined,
            controller.signal,
        )
            .then((answer) => setLoaded({ answer, resolved: generation }))
            .catch((error: unknown) => {
                if (controller.signal.aborted) {
                    return;
                }
                setLoaded(error instanceof ApiError && error.status === 404 ? { missing: true } : { failed: true });
            });
        return () => controller.abort();
    }, [plugin.id, page.path, page.problem, generation]);

    const answer: PluginPageViewAnswer | undefined = page.problem
        ? { state: 'unavailable', code: page.problem }
        : loaded && 'answer' in loaded
          ? loaded.answer
          : undefined;
    if (loaded && 'missing' in loaded) {
        return missing;
    }
    if (loaded && 'failed' in loaded) {
        return (
            <WorkspacePage slot="plugin-view-page" title={page.title}>
                <p role="alert" className="text-sm text-destructive" data-slot="plugin-view-failed">
                    {t('plugins.frame:page.failed')}
                </p>
            </WorkspacePage>
        );
    }
    if (!answer) {
        return (
            <WorkspacePage slot="plugin-view-page" title={page.title} aria-busy="true">
                <Skeleton className="h-40" aria-label={t('plugins.frame:page.loading', { page: page.title })} />
            </WorkspacePage>
        );
    }
    if (answer.state === 'not_shared') {
        return (
            <WorkspacePage
                slot="plugin-view-page"
                title={page.title}
                data-state="not-shared"
                data-code={answer.code}
                description={t('plugins.frame:page.not-shared', { context: boardOr(answer.layout) })}
                actions={
                    answer.datasetId && (
                        <Button asChild variant="outline" data-part="share-dataset">
                            <Link to={sharingPath(answer.datasetId)}>{t('plugins.frame:page.share')}</Link>
                        </Button>
                    )
                }
            />
        );
    }
    if (answer.state === 'unavailable') {
        const invalid = (Object.values(PLUGIN_PAGE_PROBLEMS) as string[]).includes(answer.code);
        return (
            <WorkspacePage
                slot="plugin-view-page"
                title={page.title}
                data-state="unavailable"
                data-code={answer.code}
                description={
                    invalid
                        ? t('plugins.frame:page.invalid', { plugin: plugin.name })
                        : answer.code === PLUGIN_PAGE_VIEW_CODES.unbound
                          ? t('plugins.frame:page.unbound', { plugin: plugin.name })
                          : t('plugins.frame:page.table-missing')
                }
            />
        );
    }
    return (
        <WorkspacePage slot="plugin-view-page" title={page.title} data-state="view">
            <div className="grid gap-3">
                {answer.unshared && (
                    <p
                        className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/50 px-3 py-2 text-sm"
                        data-slot="plugin-view-unshared"
                    >
                        <span>{t('plugins.frame:page.unshared', { context: boardOr(answer.layout) })}</span>
                        <Button asChild size="sm" variant="outline" data-part="share-dataset">
                            <Link to={sharingPath(answer.datasetId)}>{t('plugins.frame:page.share')}</Link>
                        </Button>
                    </p>
                )}
                {answer.fallback && (
                    <p className="text-sm text-muted-foreground" data-slot="plugin-view-fallback">
                        {t('plugins.frame:page.fallback', { table: answer.table })}
                    </p>
                )}
                <TableView
                    // A refresh that resolves to another view (the declared one deleted, or an
                    // update pointing the page elsewhere) opens it afresh; the same view stays.
                    key={`${answer.datasetId}/${answer.table}/${answer.viewId}`}
                    datasetId={answer.datasetId}
                    table={answer.table}
                    openViewId={answer.viewId}
                    refreshed={loaded && 'resolved' in loaded ? loaded.resolved : 0}
                    {...(answer.empty ? { emptyState: answer.empty } : {})}
                />
            </div>
        </WorkspacePage>
    );
}

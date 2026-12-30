import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import {
    DASHBOARD_EDIT_FORM,
    DASHBOARD_ROUTE_CODES,
    type DashboardMetricInfo,
    type DashboardResponse,
} from '@socio/shared/dashboards/api';
import type { CompareVersionsResponse } from '@socio/shared/dashboards/newer-version';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { postWrite } from '../../lib/change-channel';
import { useCrumbTitle } from '../../shell/crumb-title';
import { WorkspacePage } from '../../views/WorkspacePage';

import { type Compared, ComparedMetric } from './ComparedMetric';
import { send } from './send';
import './compare.css';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

type Dashboard = DashboardResponse['dashboard'];
/** As it was written, with the versions its metrics are at. */
type Written = { metrics: Record<string, { version: number }>; blocks: Record<string, { title?: string }> };
const writtenOf = (dashboard: Dashboard) => dashboard.definition as unknown as Written;
/** Its metrics that have a newer version. */
const newerIn = (dashboard: Dashboard) =>
    Object.entries(dashboard.metrics?.names ?? {}).flatMap(([name, info]) =>
        'newer' in info && info.newer
            ? [[name, { ...info, newer: info.newer } as DashboardMetricInfo & { newer: { version: number } }] as const]
            : [],
    );

/**
 * A dashboard's metrics that have a newer version: both figures for the dates
 * its blocks show, and what the definitions count differently.
 */
export function CompareVersions({ id }: { id: string }) {
    const { t } = useTranslation(['dashboards.newer', 'dashboards']);
    const errorText = useErrorText(['dashboards']);
    const path = `/dashboards/${encodeURIComponent(id)}`;
    const [dashboard, setDashboard] = useState<Dashboard>();
    const [failure, setFailure] = useState<unknown>();
    const [compared, setCompared] = useState<Record<string, Compared>>({});
    const reading = useRef<AbortController>(undefined);

    const compare = useCallback(
        async (metric: string, signal: AbortSignal) => {
            setCompared((all) => ({ ...all, [metric]: undefined }));
            const found = await api<CompareVersionsResponse>(`${path}/newer/compare`, 'POST', { metric }, signal).then(
                ({ comparison, version }) => ({ comparison, version }),
                (error: unknown) => ({ failure: error }),
            );
            if (signal.aborted) {
                return undefined;
            }
            if ('failure' in found) {
                setCompared((all) => ({ ...all, [metric]: found }));
                return undefined;
            }
            if (found.comparison) {
                const { comparison } = found;
                setCompared((all) => ({ ...all, [metric]: comparison }));
            }
            return found;
        },
        [path],
    );
    const load = useCallback(async () => {
        reading.current?.abort();
        const { signal } = (reading.current = new AbortController());
        for (let tries = 0; tries < 3 && !signal.aborted; tries++) {
            let now: Dashboard;
            try {
                now = (await api<DashboardResponse>(`${path}?${DASHBOARD_EDIT_FORM}`, 'GET', undefined, signal))
                    .dashboard;
            } catch (error) {
                if (!signal.aborted) {
                    setDashboard(undefined);
                    setFailure(error);
                }
                return;
            }
            if (signal.aborted) {
                return;
            }
            const all = newerIn(now);
            setFailure(undefined);
            setDashboard(now);
            setCompared({});
            // One after the other: each is many reads, and a person has so many a minute.
            let same = true;
            for (const [metric] of all) {
                const found = await compare(metric, signal);
                if (signal.aborted) {
                    return;
                }
                if (found && (!found.comparison || found.version !== now.version)) {
                    same = false;
                    break;
                }
            }
            if (same) {
                return;
            }
        }
        if (!signal.aborted) {
            // Saved again and again while it was read.
            setDashboard(undefined);
            setFailure(new ApiError('Saved again and again.', 409, DASHBOARD_ROUTE_CODES.conflict));
        }
    }, [path, compare]);
    useEffect(() => {
        void load();
        return () => reading.current?.abort();
    }, [load]);
    useCrumbTitle(id, dashboard?.title ?? '');

    const page = { slot: 'dashboard-compare', module: MODULE_IDS.dashboards, title: t('dashboards.newer:title') };
    const back = (
        <Button variant="ghost" className="max-[700px]:min-h-11" asChild>
            <Link to={path}>{t('dashboards:review.back')}</Link>
        </Button>
    );
    if (!dashboard) {
        return (
            <WorkspacePage {...page}>
                {failure ? (
                    <>
                        <p role="alert" className="text-sm text-destructive">
                            {errorText(failure, t('dashboards.newer:load-error'))}
                        </p>
                        <Button variant="outline" className="mt-3" onClick={() => void load()}>
                            {t('dashboards:page.retry')}
                        </Button>
                    </>
                ) : (
                    <Skeleton className="h-96 max-w-3xl" />
                )}
            </WorkspacePage>
        );
    }
    const all = newerIn(dashboard);
    if (!all.length) {
        return (
            <WorkspacePage {...page}>
                <p className="mb-3 text-sm">{t('dashboards.newer:nothing')}</p>
                {back}
            </WorkspacePage>
        );
    }
    const again = async (metric: string) => {
        const found = await compare(metric, reading.current!.signal);
        // It isn't the dashboard they look at any more, or has nothing newer.
        if (found && (!found.comparison || found.version !== dashboard.version)) {
            await load();
        }
    };
    const keep = async (metric: string, info: (typeof all)[number][1], kept: boolean) => {
        const { version } = info.newer;
        const answer = await send<DashboardResponse>(`${path}/newer?${DASHBOARD_EDIT_FORM}`, 'PUT', {
            keep: { [metric]: kept ? version : null },
        });
        if (!answer.ok) {
            toast.error(errorText(answer.error, t('dashboards.newer:keep-error')));
            return;
        }
        // Only that they keep it, in what the page shows by now: another answer or a newer save may have come first.
        setDashboard((now) => {
            const metrics = now?.metrics;
            const shown = metrics?.names[metric];
            if (!now || !metrics || !shown || !('newer' in shown) || shown.newer?.version !== version) {
                return now;
            }
            const newer = { version, ...(kept ? { kept } : {}) };
            return { ...now, metrics: { ...metrics, names: { ...metrics.names, [metric]: { ...shown, newer } } } };
        });
        postWrite(path);
    };
    return (
        <WorkspacePage {...page} description={t('dashboards.newer:description', { title: dashboard.title })}>
            <div className="grid max-w-3xl gap-4 text-sm">
                {all.map(([metric, info]) => (
                    <ComparedMetric
                        key={metric}
                        info={info}
                        compared={compared[metric]}
                        titleOf={(block) => writtenOf(dashboard).blocks[block]?.title ?? block}
                        onKeep={(kept) => void keep(metric, info, kept)}
                        onRetry={() => void again(metric)}
                    />
                ))}
                <div>{back}</div>
            </div>
        </WorkspacePage>
    );
}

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
import { canonicalJson } from '@socio/shared/metrics/definition';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { postWrite } from '../../lib/change-channel';
import { useCrumbTitle } from '../../shell/crumb-title';
import { WorkspacePage } from '../../views/WorkspacePage';

import { type Compared, ComparedMetric } from './ComparedMetric';
import { type Dashboard, newerIn, useMoveVersions, writtenOf } from './move-versions';
import { send } from './send';
import './compare.css';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/** The newest version of each of them. */
const versionsOf = (dashboard: Dashboard) =>
    Object.fromEntries(newerIn(dashboard).map(([name, { newer }]) => [name, newer.version]));
/** Whether both are one save of it, with the same newer versions. */
const isSame = (a: Dashboard, b: Dashboard) =>
    a.version === b.version && canonicalJson(versionsOf(a)) === canonicalJson(versionsOf(b));
/** Whether what was compared is what `dashboard` says of the metric. */
const isOf = (
    { comparison, version }: Pick<CompareVersionsResponse, 'comparison' | 'version'>,
    dashboard: Dashboard,
    metric: string,
) => version === dashboard.version && !!comparison && comparison.to.version === versionsOf(dashboard)[metric];

/**
 * A dashboard's metrics that have a newer version: both figures for the dates
 * its blocks show, what the definitions count differently, and one save that
 * moves it to those the person ticks. What is saved is what they compared: when
 * the dashboard or a version isn't that any more, nothing is, and they look again.
 *
 * Others change it meanwhile. So an answer, whichever one, changes only what it
 * was asked about, and only while the page shows what it was asked for: each
 * showing of the dashboard has a signal, which ends with it (`begin`).
 */
export function CompareVersions({ id }: { id: string }) {
    const { t } = useTranslation(['dashboards.newer', 'dashboards']);
    const errorText = useErrorText(['dashboards']);
    const path = `/dashboards/${encodeURIComponent(id)}`;
    const [dashboard, setDashboard] = useState<Dashboard>();
    const [failure, setFailure] = useState<unknown>();
    const [compared, setCompared] = useState<Record<string, Compared>>({});
    /** The dashboard as the page shows it by now, for an answer that comes later than a render. */
    const shown = useRef<Dashboard>(undefined);
    const show = useCallback((now: Dashboard | undefined) => {
        shown.current = now;
        setDashboard(now);
    }, []);
    /** Of the showing there is now: ended without another one only once the page is left. */
    const showing = useRef<AbortController>(undefined);
    const begin = useCallback(() => {
        showing.current?.abort();
        return (showing.current = new AbortController()).signal;
    }, []);
    /** The last time each metric's Keep or Undo was pressed: an answer to one before it says what was. */
    const pressed = useRef(new Map<string, symbol>());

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
    /** The dashboard as it is now; nothing when it can't be read, which the page then says. */
    const read = useCallback(
        async (signal: AbortSignal) => {
            try {
                const { dashboard: now } = await api<DashboardResponse>(
                    `${path}?${DASHBOARD_EDIT_FORM}`,
                    'GET',
                    undefined,
                    signal,
                );
                return signal.aborted ? undefined : now;
            } catch (error) {
                if (!signal.aborted) {
                    show(undefined);
                    setFailure(error);
                }
                return undefined;
            }
        },
        [path, show],
    );
    const load = useCallback(async () => {
        let signal = begin();
        let now = await read(signal);
        for (let tries = 0; tries < 3 && now; tries++) {
            if (tries) {
                signal = begin();
            }
            const all = newerIn(now);
            setFailure(undefined);
            show(now);
            setCompared({});
            if (!all.length) {
                return;
            }
            // One after the other: each is many reads, and a person has so many a minute.
            let same = true;
            for (const [metric] of all) {
                const found = await compare(metric, signal);
                if (signal.aborted) {
                    return;
                }
                if (found && !isOf(found, now, metric)) {
                    same = false;
                    break;
                }
            }
            // An answer says which dashboard it began with, not that it was still that one at the end.
            const after = await read(signal);
            if (same && after && isSame(now, after)) {
                return;
            }
            now = after;
        }
        if (now && !signal.aborted) {
            // Saved again and again while it was read.
            show(undefined);
            setFailure(new ApiError('Saved again and again.', 409, DASHBOARD_ROUTE_CODES.conflict));
        }
    }, [begin, read, show, compare]);
    useEffect(() => {
        void load();
        return () => showing.current?.abort();
    }, [load]);
    const move = useMoveVersions(dashboard, compared, showing, load);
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
                {/* Who may not change it isn't told of newer versions: that is not the same as none. */}
                <p className="mb-3 text-sm">
                    {dashboard.canEdit ? t('dashboards.newer:nothing') : t('dashboards.newer:cant')}
                </p>
                {back}
            </WorkspacePage>
        );
    }
    const again = async (metric: string) => {
        const { signal } = showing.current!;
        // They choose once they see it again.
        move.tick(metric, false);
        const found = await compare(metric, signal);
        if (signal.aborted) {
            return;
        }
        if (!found || isOf(found, dashboard, metric)) {
            // It may have failed because the metric isn't on the dashboard any more, or the dashboard is gone.
            const after = await read(signal);
            if (!after || isSame(dashboard, after)) {
                return;
            }
        }
        // It isn't the dashboard they look at any more, or has nothing newer, or something newer still.
        await load();
    };
    /** `version`: the newer one they were shown. */
    const keep = async (metric: string, version: number, kept: boolean) => {
        const press = Symbol(metric);
        pressed.current.set(metric, press);
        const answer = await send<DashboardResponse>(`${path}/newer?${DASHBOARD_EDIT_FORM}`, 'PUT', {
            keep: { [metric]: kept ? version : null },
            version: dashboard.version,
        });
        if (!answer.ok) {
            toast.error(errorText(answer.error, t('dashboards.newer:keep-error')));
            return;
        }
        postWrite(path);
        if (showing.current!.signal.aborted || pressed.current.get(metric) !== press) {
            return;
        }
        const now = shown.current;
        const { dashboard: after } = answer.data;
        if (!now || !isSame(now, after)) {
            // One of the two is of before a save or a newer version, and which can't be told.
            await load();
            return;
        }
        if (kept) {
            move.tick(metric, false);
        }
        const [is, told] = [now, after].map((one) => one.metrics?.names[metric]);
        if (is && told && 'newer' in told) {
            const names = { ...now.metrics!.names, [metric]: { ...is, newer: told.newer } as DashboardMetricInfo };
            show({ ...now, metrics: { ...now.metrics!, names } });
        }
    };
    return (
        <WorkspacePage {...page} description={t('dashboards.newer:description', { title: dashboard.title })}>
            <div className="grid max-w-3xl gap-4 text-sm">
                {move.stuck}
                {all.map(([metric, info]) => (
                    <ComparedMetric
                        key={metric}
                        info={info}
                        compared={compared[metric]}
                        titleOf={(block) => writtenOf(dashboard).blocks[block]?.title ?? block}
                        ticked={move.ticked.has(metric)}
                        disabled={move.disabled}
                        busy={move.busy}
                        onTick={(is) => move.tick(metric, is)}
                        onKeep={(kept, version) => void keep(metric, version, kept)}
                        onRetry={() => void again(metric)}
                    />
                ))}
                {move.save(back)}
            </div>
        </WorkspacePage>
    );
}

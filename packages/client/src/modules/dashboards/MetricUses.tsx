import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import { useAskedFigure, useEarlierFigure, useRecountWords } from '@socio/plugin-ui/blocks';
import { formatDayOf } from '@socio/shared/dashboards/blocks';
import type {
    MetricDashboardsResponse,
    MetricDashboardUse,
    MetricFigure,
    MetricResponse,
} from '@socio/shared/metrics/api';
import { canonicalJson } from '@socio/shared/metrics/definition';

import { api } from '../../lib/api';
import { useShell } from '../../shell/shell-context';

import { METRIC_RANGE } from './metric-range';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/** How many are shown before the person asks for all. */
const FIRST = 8;
/** How many the question before archiving names. */
const NAMED = 3;

export interface MetricUses {
    /** Those the person can open; absent while they are asked for, or when that failed. */
    dashboards?: MetricDashboardUse[];
    failed: boolean;
    retry: () => void;
}

/**
 * The dashboards the person can open that use a metric. They belong to one
 * `answer` about it, as its figure does: another answer asks again.
 */
export function useMetricUses(metric: string, answer: object | undefined): MetricUses {
    const [read, setRead] = useState<{ of: object; dashboards?: MetricDashboardUse[] }>();
    const [tries, setTries] = useState(0);
    useEffect(() => {
        if (!answer) {
            return;
        }
        const ended = new AbortController();
        const at = `/metrics/${encodeURIComponent(metric)}/dashboards`;
        api<MetricDashboardsResponse>(at, 'GET', undefined, ended.signal).then(
            ({ dashboards }) => !ended.signal.aborted && setRead({ of: answer, dashboards }),
            () => !ended.signal.aborted && setRead({ of: answer }),
        );
        return () => ended.abort();
    }, [metric, answer, tries]);
    const now = read?.of === answer ? read : undefined;
    return {
        ...(now?.dashboards ? { dashboards: now.dashboards } : {}),
        failed: !!now && !now.dashboards,
        retry: () => {
            setRead(undefined);
            setTries((n) => n + 1);
        },
    };
}

/** Why a dashboard shows another figure: the first by title that still counts it the earlier way, and what that is. */
export function CountedEarlier({ uses, figure }: { uses: MetricUses; figure: MetricFigure }) {
    const { t } = useTranslation(['dashboards.metrics']);
    const words = useRecountWords();
    const { metric: now, value } = figure;
    // Told of the version the figure is of: beside one published since, they are words for another difference.
    const earlier = (uses.dashboards ?? []).filter(
        ({ countedUntil, newest }) => countedUntil !== undefined && newest === now.version,
    );
    const first = earlier[0];
    const changes = first && words(first.changes, 'still');
    // Read once the page is there, for its dates: the words don't wait for it, and stand without it.
    const before = useAskedFigure(
        changes === undefined || value === null
            ? undefined
            : JSON.stringify([now.metric, now.version, first!.version, figure.at]),
        async (signal) => {
            const level = now.kind === 'balance';
            const body = { version: first!.version, ...(level ? {} : { range: METRIC_RANGE }) };
            const at = `/metrics/${encodeURIComponent(now.metric)}/query`;
            const was = await api<MetricFigure>(at, 'POST', body, signal);
            // Over other days, as past midnight or of a level in one of them, it says nothing beside this one.
            const alike =
                (was.metric.kind === 'balance') === level && canonicalJson(was.range) === canonicalJson(figure.range);
            return was.value === null || !alike ? undefined : { value: was.value, unit: was.metric.unit };
        },
    );
    const comes = useEarlierFigure();
    if (!first || changes === undefined) {
        return null;
    }
    const alike = earlier.every(({ version }) => version === first.version);
    const others = alike ? earlier.length - 1 : 0;
    return (
        <p data-slot="counted-earlier" className="mt-2">
            <Trans
                t={t}
                i18nKey={others ? 'dashboards.metrics:uses.still-others' : 'dashboards.metrics:uses.still'}
                values={{ title: first.title, changes, ...(others ? { count: others } : {}) }}
                {...(others ? { count: others } : {})}
                components={{
                    board: (
                        <Link
                            to={`/dashboards/${encodeURIComponent(first.id)}`}
                            className="font-medium underline underline-offset-2"
                        />
                    ),
                }}
            />
            {before && value !== null && (
                <>
                    {' '}
                    {comes({
                        ...{ from: before, to: { value, unit: now.unit } },
                        ...(now.kind === 'balance' ? { level: true } : {}),
                    })}
                </>
            )}
        </p>
    );
}

/** "Dashboards that use it", by title: each with where it is, and which version it shows where that isn't `version`. */
export function MetricUsesList({
    uses,
    version,
    versions = [],
}: {
    uses: MetricUses;
    version: number;
    versions?: MetricResponse['versions'];
}) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards']);
    const { spaces } = useShell().workspace;
    const [all, setAll] = useState(false);
    const { dashboards, failed, retry } = uses;
    const shown = all ? dashboards : dashboards?.slice(0, FIRST);
    return (
        <section className="grid justify-items-start gap-2 border-t pt-4" data-slot="metric-uses">
            <h2 className="font-semibold">{t('dashboards.metrics:uses.title')}</h2>
            {failed ? (
                <UsesFailed retry={retry} />
            ) : !shown ? (
                <Skeleton aria-hidden="true" className="h-11 w-72 max-w-full" />
            ) : !shown.length ? (
                <p className="text-sm text-muted-foreground">{t('dashboards.metrics:uses.none')}</p>
            ) : (
                <ul className="w-full divide-y">
                    {shown.map((one) => (
                        <li key={one.id}>
                            <Link
                                to={`/dashboards/${one.id}`}
                                className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 py-2 text-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <span className="font-medium">{one.title}</span>
                                {one.status === 'draft' && (
                                    <Badge variant="outline">{t('dashboards:list.draft')}</Badge>
                                )}
                                <span className="text-muted-foreground">
                                    {one.spaceId === undefined
                                        ? t('dashboards:list.personal')
                                        : spaces.find(({ id }) => id === one.spaceId)?.name}
                                </span>
                                {one.version !== version && (
                                    <span className="text-muted-foreground">
                                        {one.countedUntil === undefined
                                            ? t('dashboards.metrics:uses.version', { version: one.version })
                                            : // Of one that came out that same day, "before" that day there was none.
                                              outBefore(versions, one.version, one.countedUntil)
                                              ? t('dashboards.metrics:uses.version-before', {
                                                    version: one.version,
                                                    day: formatDayOf(one.countedUntil),
                                                })
                                              : t('dashboards.metrics:uses.version-other', { version: one.version })}
                                    </span>
                                )}
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
            {dashboards && shown && shown.length < dashboards.length && (
                <Button variant="outline" size="sm" className="max-[700px]:min-h-11" onClick={() => setAll(true)}>
                    {t('dashboards.metrics:uses.all', { count: dashboards.length })}
                </Button>
            )}
        </section>
    );
}

/** Whether a version was out before the day, by the reader's clock, on which another way to count came out. */
function outBefore(versions: MetricResponse['versions'], version: number, until: number): boolean {
    const at = versions.find((one) => one.version === version)?.publishedAt;
    return !!at && new Date(at).setHours(0, 0, 0, 0) < new Date(until).setHours(0, 0, 0, 0);
}

function UsesFailed({ retry }: Pick<MetricUses, 'retry'>) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards']);
    return (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
            <p>{t('dashboards.metrics:uses.error')}</p>
            <Button variant="outline" size="sm" className="max-[700px]:min-h-11" onClick={retry}>
                {t('dashboards:page.retry')}
            </Button>
        </div>
    );
}

/** The first few by name, for the question before archiving; or that they aren't known. */
export function MetricUsesNamed({ uses: { dashboards, failed, retry } }: { uses: MetricUses }) {
    const { t } = useTranslation(['dashboards.metrics']);
    const others = (dashboards?.length ?? 0) - NAMED;
    return (
        <div className="grid gap-1 text-sm [overflow-wrap:anywhere]" aria-busy={!dashboards && !failed}>
            <p className="font-medium">{t('dashboards.metrics:uses.title')}</p>
            {failed ? (
                <UsesFailed retry={retry} />
            ) : !dashboards ? (
                <Skeleton aria-hidden="true" className="h-5 w-40" />
            ) : !dashboards.length ? (
                <p>{t('dashboards.metrics:uses.none')}</p>
            ) : (
                <ul className="grid list-disc gap-1 pl-5">
                    {dashboards.slice(0, NAMED).map(({ id, title }) => (
                        <li key={id}>{title}</li>
                    ))}
                </ul>
            )}
            {others > 0 && <p>{t('dashboards.metrics:archive.more', { count: others })}</p>}
            {/* Whether or not there are any, so it doesn't tell. */}
            <p className="text-muted-foreground">{t('dashboards.metrics:uses.hidden')}</p>
        </div>
    );
}

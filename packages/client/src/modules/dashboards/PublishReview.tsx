import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import { ChecksCard, type ExplainAsked } from '@socio/plugin-ui/blocks';
import {
    DASHBOARD_ROUTE_CODES,
    type DashboardResponse,
    type DashboardReview,
    type ReviewedMetric,
    type ReviewedPart,
} from '@socio/shared/dashboards/api';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import { defaultParams } from '@socio/shared/dashboards/resolve';
import { currencyName } from '@socio/shared/locale';
import type { MetricUnit } from '@socio/shared/metrics/units';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { postWrite } from '../../lib/change-channel';
import { useCrumbTitle } from '../../shell/crumb-title';
import { WorkspacePage } from '../../views/WorkspacePage';
import { usePeopleNames } from '../dataspace/views/people';

import { ExplainPanel } from './ExplainPanel';
import { useProblemLine } from './problem-line';
import { PublishAudience } from './PublishAudience';
import { send } from './send';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

type Loaded = { review: DashboardReview; dashboard: DashboardResponse['dashboard'] };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const none = () => undefined;

/**
 * What a person looks over before a dashboard goes live: its checks, the
 * metrics that go live with it and those that are, and who will see it. Publish
 * sends what was looked at (`DashboardReview.review`): when that isn't what would
 * go live any more, nothing does, and the page shows it as it is now with the
 * changes marked.
 */
export function PublishReview({ id }: { id: string }) {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards']);
    const say = useProblemLine();
    const navigate = useNavigate();
    const path = `/dashboards/${encodeURIComponent(id)}`;
    const [loaded, setLoaded] = useState<Loaded>();
    /** What they had looked at, when it isn't what the page shows any more. */
    const [before, setBefore] = useState<DashboardReview>();
    const [error, setError] = useState<unknown>();
    const [refused, setRefused] = useState<'checks' | 'changed' | 'problems'>();
    const [busy, setBusy] = useState(false);
    const [asked, setAsked] = useState<ExplainAsked>();
    const alert = useRef<HTMLDivElement>(null);
    const latest = useRef(0);
    const load = useCallback(async () => {
        const n = ++latest.current;
        try {
            const review = await api<DashboardReview>(`${path}/review`);
            const { dashboard } = await api<DashboardResponse>(path);
            if (n !== latest.current) {
                return;
            }
            setError(undefined);
            setLoaded({ review, dashboard });
            // Published already, here or by someone else: there is nothing left to look over.
            if (dashboard.status === 'published') {
                void navigate(path, { replace: true });
            }
        } catch (failure) {
            if (n === latest.current) {
                // What was there may not be how it is any more: only the error, until it loads.
                setLoaded(undefined);
                setError(failure);
            }
        }
    }, [path, navigate]);
    /** The page is left: what is still being read is for nobody. */
    const leave = useCallback(() => void latest.current++, []);
    useEffect(() => {
        void load();
        return leave;
    }, [load, leave]);
    useEffect(() => {
        if (refused) {
            alert.current?.focus();
        }
    }, [refused, loaded]);
    const title = loaded?.dashboard.title ?? '';
    /** Its own settings, as its checks run with: not what the person last chose. */
    const params = useMemo(() => {
        const def = loaded && readDashboardDefinition(loaded.dashboard.definition);
        return def ? defaultParams(def) : {};
    }, [loaded]);
    useCrumbTitle(id, title);
    const closeExplain = useCallback(() => setAsked(undefined), []);

    if (!loaded) {
        return (
            <WorkspacePage slot="dashboard-review" module={MODULE_IDS.dashboards} title={t('dashboards:review.title')}>
                {error ? (
                    <>
                        <p role="alert" className="text-sm text-destructive">
                            {errorText(error, t('dashboards:review.error'))}
                        </p>
                        <Button variant="outline" className="mt-3" onClick={() => void load()}>
                            {t('dashboards:page.retry')}
                        </Button>
                    </>
                ) : (
                    <Skeleton className="h-96 max-w-2xl" />
                )}
            </WorkspacePage>
        );
    }
    const { review, dashboard } = loaded;
    const publish = async () => {
        setBusy(true);
        setRefused(undefined);
        const answer = await send<DashboardResponse>(`${path}/publish`, 'POST', {
            baseVersion: review.version,
            review: review.review,
        });
        if (answer.ok) {
            postWrite(`${path}/publish`);
            toast.success(t('dashboards:page.published'));
            await navigate(path, { replace: true });
            return;
        }
        const code = 'code' in answer.error ? answer.error.code : undefined;
        if (answer.checks) {
            // As they were when it was refused, not run once more: they say why.
            const now = new Map(answer.checks.map((check) => [check.name, check]));
            setLoaded({
                dashboard,
                review: { ...review, checks: review.checks.map((check) => now.get(check.name) ?? check) },
            });
            setRefused('checks');
        } else if (code === DASHBOARD_ROUTE_CODES.reviewChanged || code === DASHBOARD_ROUTE_CODES.conflict) {
            setBefore(review);
            await load();
            setRefused('changed');
        } else if (answer.problems) {
            await load();
            setRefused('problems');
        } else {
            toast.error(errorText(answer.error, t('dashboards:move.error')));
        }
        setBusy(false);
    };

    const again = async () => {
        setBusy(true);
        setRefused(undefined);
        await load();
        setBusy(false);
    };

    const stopping = review.checks.filter((check) => check.status !== 'pass' && review.mustPass.includes(check.name));
    const onlyMark = review.checks.filter((check) => check.status === 'fail' && !review.mustPass.includes(check.name));
    // What stops it comes first, and says so where it is: Publish is at the end of the page.
    const checks = [
        ...stopping.map((check) => ({ ...check, note: t('dashboards:review.has-to-pass') })),
        ...review.checks.filter((check) => !stopping.includes(check)),
    ];
    const problems = review.problems ?? [];
    const metrics = review.metrics ?? [];
    // A part goes live with its ratio, and is said there, unless the dashboard names it too.
    const fresh = metrics.filter((one) => one.draft || one.parts?.some((part) => part.draft));
    const live = metrics.filter((one) => !fresh.includes(one));
    const was = (one: ReviewedMetric) =>
        before && { metric: before.metrics?.find(({ metric }) => metric === one.metric) };
    const gone = before?.metrics?.filter(({ metric }) => !metrics.some((one) => one.metric === metric)) ?? [];
    const def = readDashboardDefinition(dashboard.definition);
    const menus = !!def?.parameters?.some(({ kind }) => kind === 'choice');
    // The panel answers for the dashboard as it was read: only while that is what is looked over.
    const info = dashboard.version === review.version ? dashboard.metrics : undefined;
    const how = (metric: string) => {
        const block = Object.keys(info?.blocks ?? {}).find((name) => info!.blocks[name]!.includes(metric));
        return block ? (from: HTMLElement) => setAsked({ block, metrics: [metric], from }) : undefined;
    };
    const list = (ones: readonly ReviewedMetric[]) => (
        <ul className="grid gap-4">
            {ones.map((one) => (
                <Metric key={one.metric} metric={one} was={was(one)} how={how(one.metric)} />
            ))}
        </ul>
    );
    return (
        <WorkspacePage
            slot="dashboard-review"
            module={MODULE_IDS.dashboards}
            title={t('dashboards:review.title')}
            description={t('dashboards:review.description', { title })}
        >
            <div className="grid max-w-2xl gap-4 text-sm">
                {refused && (
                    <div
                        ref={alert}
                        tabIndex={-1}
                        role="alert"
                        className="grid gap-1 rounded-md border px-3 py-2 outline-none"
                    >
                        <p className="font-medium">{t(`dashboards:review.refused.${refused}`)}</p>
                        {refused === 'changed' && before && (
                            <>
                                {before.version !== review.version && <p>{t('dashboards:review.edited')}</p>}
                                {gone.length > 0 && (
                                    <p>{t('dashboards:review.gone', { names: gone.map(({ label }) => label) })}</p>
                                )}
                            </>
                        )}
                    </div>
                )}
                {problems.length > 0 && (
                    <Section slot="review-problems" title={t('dashboards:review.problems')}>
                        <ul className="grid gap-1 text-destructive">
                            {problems.map((problem) => (
                                <li key={`${problem.path} ${problem.code ?? ''} ${problem.message}`}>{say(problem)}</li>
                            ))}
                        </ul>
                    </Section>
                )}
                {review.checks.length > 0 && (
                    <div data-slot="review-checks" className="grid gap-2">
                        <ChecksCard title={t('dashboards:review.checks')} checks={checks} />
                        {onlyMark.length > 0 && (
                            <p className="text-muted-foreground">
                                {t('dashboards:review.only-mark', { count: onlyMark.length })}
                            </p>
                        )}
                    </div>
                )}
                {fresh.length > 0 && (
                    <Section slot="review-new" title={t('dashboards:review.new')}>
                        {list(fresh)}
                        <p data-slot="review-stays" className="rounded-md bg-muted px-3 py-2">
                            {t('dashboards:review.stays')}
                        </p>
                    </Section>
                )}
                {live.length > 0 && (
                    <Section slot="review-live" title={t('dashboards:review.live')}>
                        {list(live)}
                    </Section>
                )}
                <Section
                    slot="review-audience"
                    title={t('dashboards:review.audience')}
                    changed={!!before && before.spaceId !== review.spaceId}
                >
                    <PublishAudience spaceId={review.spaceId} audience={review.audience} />
                    {review.spaceId !== null && (metrics.length > 0 || menus) && (
                        <p className="text-muted-foreground">
                            {!menus
                                ? t('dashboards:review.all-read')
                                : metrics.length > 0
                                  ? t('dashboards:review.all-both')
                                  : t('dashboards:review.all-choices')}
                        </p>
                    )}
                </Section>
                <div className="flex flex-wrap items-center gap-2 max-[700px]:grid">
                    <Button
                        className="max-[700px]:min-h-11"
                        onClick={() => void publish()}
                        disabled={busy || stopping.length > 0 || problems.length > 0}
                    >
                        {stopping.length
                            ? stopping.every(({ status }) => status === 'fail')
                                ? t('dashboards:review.cant-failing', { count: stopping.length })
                                : t('dashboards:review.cant-passing', { count: stopping.length })
                            : problems.length
                              ? t('dashboards:review.cant')
                              : t('dashboards:page.publish')}
                    </Button>
                    {(stopping.length > 0 || problems.length > 0) && (
                        <Button
                            variant="outline"
                            className="max-[700px]:min-h-11"
                            disabled={busy}
                            onClick={() => void again()}
                        >
                            {t('dashboards:review.again')}
                        </Button>
                    )}
                    <Button variant="ghost" className="max-[700px]:min-h-11" asChild>
                        <Link to={path}>{t('dashboards:review.back')}</Link>
                    </Button>
                </div>
            </div>
            {info && (
                <ExplainPanel
                    dashboardId={id}
                    asked={asked}
                    info={info}
                    version={review.version}
                    params={params}
                    waiting={false}
                    shown={none}
                    onChanged={none}
                    onNewer={() => void load()}
                    onRefused={none}
                    onClose={closeExplain}
                />
            )}
        </WorkspacePage>
    );
}

function Section({
    slot,
    title,
    changed = false,
    children,
}: {
    slot: string;
    title: string;
    changed?: boolean;
    children: ReactNode;
}) {
    return (
        <section data-slot={slot} className="grid gap-3 rounded-2xl border bg-card p-5">
            <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                {title}
                {changed && <Changed />}
            </h2>
            {children}
        </section>
    );
}

function Changed() {
    const { t } = useTranslation(['dashboards']);
    return <Badge variant="secondary">{t('dashboards:review.changed')}</Badge>;
}

/** What it says, its unit and whose it is; a ratio with both its parts. `how` opens how its figure is worked out. */
function Metric({
    metric,
    was,
    how,
}: {
    metric: ReviewedMetric;
    /** What they had looked at in its place, once that isn't what is there: nothing, for one that wasn't. */
    was: { metric: ReviewedMetric | undefined } | undefined;
    how: ((from: HTMLElement) => void) | undefined;
}) {
    const { t } = useTranslation(['dashboards']);
    const own = ({ parts: _, ...rest }: ReviewedMetric) => rest;
    // Marked where it is: on the part that changed, not on the ratio too.
    const changed = !!was && (!was.metric || !same(own(was.metric), own(metric)));
    return (
        <li data-metric={metric.metric} className="grid gap-2 border-t pt-4 first:border-t-0 first:pt-0">
            <div className="flex items-start justify-between gap-3 max-[700px]:flex-col max-[700px]:gap-0">
                <Words of={metric} changed={changed} />
                {how && (
                    <Button
                        variant="link"
                        className="h-auto shrink-0 p-0 text-sm max-[700px]:min-h-11"
                        aria-label={t('dashboards:review.how-of', { label: metric.label })}
                        onClick={(event) => how(event.currentTarget)}
                    >
                        {t('dashboards:explain.how')}
                    </Button>
                )}
            </div>
            {metric.newer !== undefined && (
                <p className="text-muted-foreground">
                    {t('dashboards:review.newer', { newer: metric.newer, version: metric.version })}
                </p>
            )}
            {metric.parts && (
                <ul className="grid gap-3 border-l-2 pl-3">
                    {metric.parts.map((part, i) => (
                        // oxlint-disable-next-line react/no-array-index-key -- a part is its place: both may be one metric
                        <li key={i}>
                            <Words
                                of={part}
                                dividedBy={i > 0}
                                isNew={!!part.draft}
                                changed={!!was && !same(was.metric?.parts?.[i], part)}
                            />
                        </li>
                    ))}
                </ul>
            )}
        </li>
    );
}

function Words({
    of,
    changed = false,
    dividedBy = false,
    isNew = false,
}: {
    of: ReviewedPart;
    changed?: boolean;
    dividedBy?: boolean;
    isNew?: boolean;
}) {
    const { t } = useTranslation(['dashboards']);
    const owner = usePeopleNames([of.ownerUserId], {})[of.ownerUserId]?.name;
    const unit = (is: MetricUnit) =>
        is.unit === 'money'
            ? t(`dashboards:review.money.${is.basis}`, { currency: currencyName(is.currency) })
            : t(`dashboards:review.unit.${is.unit}`);
    return (
        <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
            <p className="flex flex-wrap items-center gap-2 font-medium">
                {dividedBy ? t('dashboards:explain.divided-by', { label: of.label }) : of.label}
                {isNew && <Badge variant="outline">{t('dashboards:review.is-new')}</Badge>}
                {changed && <Changed />}
            </p>
            {of.meaning && <p className="text-muted-foreground">{of.meaning}</p>}
            <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                {of.unit && (
                    <div className="flex gap-1">
                        <dt>{t('dashboards:review.unit.label')}</dt>
                        <dd className="text-foreground">{unit(of.unit)}</dd>
                    </div>
                )}
                {owner && (
                    <div className="flex gap-1">
                        <dt>{t('dashboards:explain.owner')}</dt>
                        <dd className="text-foreground">{owner}</dd>
                    </div>
                )}
            </dl>
        </div>
    );
}

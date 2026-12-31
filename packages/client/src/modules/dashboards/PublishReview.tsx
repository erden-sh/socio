import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import { ChecksCard, type ExplainAsked } from '@socio/plugin-ui/blocks';
import {
    DASHBOARD_ROUTE_CODES,
    type DashboardResponse,
    type DashboardReview,
    type DashboardSummary,
    type ReviewedMetric,
    type ReviewedPart,
} from '@socio/shared/dashboards/api';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import { defaultParams } from '@socio/shared/dashboards/resolve';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { postWrite } from '../../lib/change-channel';
import { useCrumbTitle } from '../../shell/crumb-title';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';
import { usePeopleNames } from '../dataspace/views/people';

import { ExplainPanel } from './ExplainPanel';
import { CompareLink } from './NewerVersions';
import { useProblemLine } from './problem-line';
import { PublishAudience } from './PublishAudience';
import { ReviewFigure } from './ReviewFigure';
import { send } from './send';
import { ShareDashboard } from './ShareDashboard';
import { useUnitWords } from './unit-words';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DialogReturnFocus } from '@/components/ui/return-focus';
import { Skeleton } from '@/components/ui/skeleton';

type Loaded = { review: DashboardReview; dashboard: DashboardResponse['dashboard'] };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const none = () => undefined;
/** The metrics as they are said: archiving or restoring one is a save too. */
const withoutSaves = (metrics: readonly ReviewedMetric[] = []) => metrics.map(({ saved: _, ...said }) => said);

/** The review and the dashboard it is of: read again when someone saved it in between. */
async function readBoth(path: string): Promise<Loaded> {
    for (let tries = 0; ; tries++) {
        const review = await api<DashboardReview>(`${path}/review`);
        const { dashboard } = await api<DashboardResponse>(path);
        if (dashboard.version === review.version || dashboard.status === 'published') {
            return { review, dashboard };
        }
        if (tries === 2) {
            throw new ApiError('Saved again and again.', 409, DASHBOARD_ROUTE_CODES.conflict);
        }
    }
}

/**
 * What a person looks over before a dashboard goes live: its checks, the
 * metrics that go live with it and those that are, and who will see it. Publish
 * sends what was looked at (`DashboardReview.review`): when that isn't what would
 * go live any more, nothing does, and the page shows it as it is now with the
 * changes marked.
 */
export function PublishReview({ id }: { id: string }) {
    // Starts over when the account changes, as the dashboard's own page does.
    const person = useShell().workspace.user.id;
    return <Review key={person} id={id} />;
}

function Review({ id }: { id: string }) {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards']);
    const say = useProblemLine();
    const navigate = useNavigate();
    const path = `/dashboards/${encodeURIComponent(id)}`;
    const [loaded, setLoaded] = useState<Loaded>();
    /** What they had looked at last, when it isn't what the page shows any more. */
    const [before, setBefore] = useState<DashboardReview>();
    const [error, setError] = useState<unknown>();
    const [refused, setRefused] = useState<'checks' | 'changed' | 'newer' | 'problems'>();
    /** What publishing found that the review doesn't look for: it stands until they check again. */
    const [found, setFound] = useState<SpecProblem[]>([]);
    const [checkedAgain, setCheckedAgain] = useState(0);
    const [busy, setBusy] = useState(false);
    const [asked, setAsked] = useState<ExplainAsked>();
    const alert = useRef<HTMLDivElement>(null);
    const latest = useRef(0);
    const shown = useRef<DashboardReview>(undefined);
    const buttons = useRef<HTMLDivElement>(null);
    /** The dashboard as they shared it from here, until that is read. */
    const shared = useRef<DashboardSummary>(undefined);
    /** The review that was read again as a figure wasn't of it: once. */
    const staleFor = useRef<string>(undefined);
    const load = useCallback(async () => {
        const n = ++latest.current;
        try {
            const { review, dashboard } = await readBoth(path);
            if (n !== latest.current) {
                return;
            }
            setError(undefined);
            // Whatever made it load again: what isn't as they saw it is marked, but for the Space they just chose.
            const chose =
                shared.current?.version === review.version &&
                shared.current.spaceId === review.spaceId &&
                same(withoutSaves(shown.current?.metrics), withoutSaves(review.metrics));
            shared.current = undefined;
            if (shown.current && shown.current.review !== review.review && !chose) {
                setBefore(shown.current);
                setFound([]);
                setRefused((why) => why ?? 'newer');
            }
            shown.current = review;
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
    /** Whether the person went somewhere else: a publish that ends after that doesn't take them back. */
    const left = useRef(false);
    useEffect(() => {
        left.current = false;
        void load();
        return () => {
            left.current = true;
            leave();
        };
    }, [load, leave]);
    useEffect(() => {
        if (refused) {
            alert.current?.focus();
        }
    }, [refused, loaded]);
    // "Check again" goes once nothing stops it: the keyboard is at what comes next, Publish, or still there.
    useEffect(() => {
        if (checkedAgain && document.activeElement === document.body) {
            buttons.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
        }
    }, [checkedAgain]);
    const title = loaded?.dashboard.title ?? '';
    /** Its own settings, as its checks run with: not what the person last chose. */
    const params = useMemo(() => {
        const def = loaded && readDashboardDefinition(loaded.dashboard.definition);
        return def ? defaultParams(def) : {};
    }, [loaded]);
    useCrumbTitle(id, title);
    const closeExplain = useCallback(() => setAsked(undefined), []);
    const onStale = useCallback(() => {
        if (shown.current && staleFor.current !== shown.current.review) {
            staleFor.current = shown.current.review;
            void load();
        }
    }, [load]);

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
        }
        if (left.current) {
            return;
        }
        if (answer.ok) {
            toast.success(t('dashboards:page.published'));
            await navigate(path, { replace: true });
            return;
        }
        const code = 'code' in answer.error ? answer.error.code : undefined;
        if (
            code === DASHBOARD_ROUTE_CODES.reviewChanged ||
            code === DASHBOARD_ROUTE_CODES.conflict ||
            // The page shows a newer one by now: this says nothing of that.
            ((answer.checks || answer.problems) && shown.current?.review !== review.review)
        ) {
            setRefused('changed');
            await load();
        } else if (answer.checks) {
            // As they were when it was refused, not run once more: they say why.
            const now = new Map(answer.checks.map((check) => [check.name, check]));
            setLoaded({
                dashboard,
                review: { ...review, checks: review.checks.map((check) => now.get(check.name) ?? check) },
            });
            setRefused('checks');
        } else if (answer.problems) {
            setFound(answer.problems);
            setRefused('problems');
        } else {
            toast.error(errorText(answer.error, t('dashboards:move.error')));
        }
        setBusy(false);
    };

    const again = async () => {
        setBusy(true);
        setRefused(undefined);
        setBefore(undefined);
        setFound([]);
        await load();
        setBusy(false);
        setCheckedAgain((n) => n + 1);
    };

    const stopping = review.checks.filter((check) => check.status !== 'pass' && review.mustPass.includes(check.name));
    const onlyMark = review.checks.filter((check) => check.status === 'fail' && !review.mustPass.includes(check.name));
    // What stops it comes first, and says so where it is: Publish is at the end of the page.
    const checks = [
        ...stopping.map((check) => ({ ...check, note: t('dashboards:review.has-to-pass') })),
        ...review.checks.filter((check) => !stopping.includes(check)),
    ];
    const problems = [...found, ...(review.problems ?? [])];
    /** Why it can't be published, for the button. */
    const blocked = stopping.length
        ? stopping.every(({ status }) => status === 'fail')
            ? t('dashboards:review.cant-failing', { count: stopping.length })
            : t('dashboards:review.cant-passing', { count: stopping.length })
        : problems.length
          ? t('dashboards:review.cant')
          : undefined;
    const metrics = review.metrics ?? [];
    // A part goes live with its ratio, and is said there, unless the dashboard names it too.
    const fresh = metrics.filter((one) => one.draft || one.parts?.some((part) => part.draft));
    const live = metrics.filter((one) => !fresh.includes(one));
    const was = (one: ReviewedMetric) =>
        before && { metric: before.metrics?.find(({ metric }) => metric === one.metric) };
    const gone = before?.metrics?.filter(({ metric }) => !metrics.some((one) => one.metric === metric)) ?? [];
    const def = readDashboardDefinition(dashboard.definition);
    const menus = !!def?.parameters?.some(({ kind }) => kind === 'choice');
    const info = dashboard.metrics;
    /** From the block whose own answer has the metric's figure, or else from one that has it in the rows it opens to. */
    const how = (metric: string) => {
        const shows = Object.keys(info?.blocks ?? {}).filter((name) => info!.blocks[name]!.includes(metric));
        const own = shows.find((name) => !info!.details?.[name]?.includes(metric));
        const block = own ?? shows[0];
        return block
            ? (from: HTMLElement) =>
                  setAsked({ block, metrics: [metric], from, ...(own ? {} : { detail: true as const }) })
            : undefined;
    };
    const list = (ones: readonly ReviewedMetric[]) => (
        <ul className="grid gap-4">
            {ones.map((one) => (
                <Metric
                    key={one.metric}
                    dashboardId={id}
                    metric={one}
                    was={was(one)}
                    how={how(one.metric)}
                    onStale={onStale}
                />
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
                        {before && (refused === 'changed' || refused === 'newer') && (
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
                    {review.spaceId === null && (
                        <ChooseSpace
                            dashboard={dashboard}
                            onShared={(now) => {
                                shared.current = now;
                                void load();
                            }}
                        />
                    )}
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
                <p role="status" className="sr-only">
                    {checkedAgain > 0 && !busy && !refused && (blocked ?? t('dashboards:review.ready'))}
                </p>
                <div ref={buttons} className="flex flex-wrap items-center gap-2 max-[700px]:grid">
                    <Button
                        className="max-[700px]:min-h-11"
                        onClick={() => void publish()}
                        disabled={busy || !!blocked}
                    >
                        {blocked ?? t('dashboards:page.publish')}
                    </Button>
                    {blocked && (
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
                    on={{ dashboardId: id }}
                    asked={asked}
                    info={info}
                    version={review.version}
                    params={params}
                    waiting={false}
                    // No figure is on this page: they are worked out as of now.
                    shown={none}
                    readAt={none}
                    onChanged={none}
                    onNewer={() => void load()}
                    onRefused={none}
                    onClose={closeExplain}
                />
            )}
        </WorkspacePage>
    );
}

/** The menu's sharing dialog, for a dashboard in no Space: a draft is seen by nobody else there until it is published. */
function ChooseSpace({
    dashboard,
    onShared,
}: {
    dashboard: DashboardSummary;
    onShared: (shared?: DashboardSummary) => void;
}) {
    const { t } = useTranslation(['dashboards']);
    const spaces = useShell().workspace.spaces.filter(({ access }) => access === 'editor');
    const [asking, setAsking] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    if (!dashboard.canShare || !spaces.length) {
        return null;
    }
    return (
        <div className="flex flex-wrap items-center gap-3">
            <Button ref={trigger} variant="outline" className="max-[700px]:min-h-11" onClick={() => setAsking(true)}>
                {t('dashboards:menu.share')}
            </Button>
            <p className="min-w-0 flex-1 basis-64 text-muted-foreground">{t('dashboards:review.share')}</p>
            {asking && (
                <DialogReturnFocus value={trigger.current}>
                    <ShareDashboard
                        dashboard={dashboard}
                        spaces={spaces}
                        onClose={() => setAsking(false)}
                        onChanged={onShared}
                        onFailing={() => onShared()}
                    />
                </DialogReturnFocus>
            )}
        </div>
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

/** What it says, its unit and whose it is; a ratio with those of its parts the person may read. `how` opens how its figure is worked out. */
function Metric({
    dashboardId,
    metric,
    was,
    how,
    onStale,
}: {
    dashboardId: string;
    metric: ReviewedMetric;
    /** What they had looked at in its place, once that isn't what is there: nothing, for one that wasn't. */
    was: { metric: ReviewedMetric | undefined } | undefined;
    how: ((from: HTMLElement) => void) | undefined;
    onStale: () => void;
}) {
    const { t } = useTranslation(['dashboards']);
    // Marked where it is: on the part that changed, not on the ratio too.
    const own = ({ parts: _, saved: _saved, ...rest }: ReviewedMetric) => rest;
    const changed = was && changeOf(was.metric && own(was.metric), own(metric));
    return (
        <li data-metric={metric.metric} className="grid gap-2 border-t pt-4 first:border-t-0 first:pt-0">
            <div className="flex items-start justify-between gap-3 max-[700px]:flex-col max-[700px]:gap-0">
                <div className="grid min-w-0 gap-2">
                    <Words of={metric} changed={changed} />
                    {/* Its unit is told to who reads its data. */}
                    {metric.unit && <ReviewFigure metric={metric} onStale={onStale} />}
                </div>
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
            {metric.draft && metric.level && <p>{t('dashboards:review.nightly')}</p>}
            {metric.newer !== undefined && (
                <p className="text-muted-foreground">
                    {t('dashboards:review.newer', { newer: metric.newer, version: metric.version })}{' '}
                    <CompareLink dashboardId={dashboardId} />
                </p>
            )}
            {metric.parts && (
                <ul className="mt-1 grid gap-3 border-l-2 pl-3">
                    {metric.parts.map((part) => (
                        // A part is its place: both may be one metric.
                        <li key={part.divides ? 'by' : 'of'}>
                            <Words
                                of={part}
                                dividedBy={!!part.divides}
                                isNew={!!part.draft}
                                changed={
                                    was &&
                                    changeOf(
                                        was.metric?.parts?.find((one) => one.divides === part.divides),
                                        part,
                                    )
                                }
                            />
                            {part.draft && part.level && <p>{t('dashboards:review.nightly')}</p>}
                        </li>
                    ))}
                </ul>
            )}
        </li>
    );
}

/** What of it isn't as it was: only how it is worked out, which its words don't show, or anything else. */
function changeOf(was: ReviewedPart | undefined, now: ReviewedPart): 'how' | 'any' | undefined {
    if (was && same(was, now)) {
        return undefined;
    }
    return was && same({ ...was, revision: now.revision }, now) ? 'how' : 'any';
}

function Words({
    of,
    changed,
    dividedBy = false,
    isNew = false,
}: {
    of: ReviewedPart;
    changed?: 'how' | 'any' | undefined;
    dividedBy?: boolean;
    isNew?: boolean;
}) {
    const { t } = useTranslation(['dashboards']);
    const owner = usePeopleNames([of.ownerUserId], {})[of.ownerUserId]?.name;
    const unit = useUnitWords();
    return (
        <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
            <p className="flex flex-wrap items-center gap-2 font-medium">
                {dividedBy ? t('dashboards:explain.divided-by', { label: of.label }) : of.label}
                {isNew && <Badge variant="outline">{t('dashboards:review.is-new')}</Badge>}
                {changed && <Changed />}
            </p>
            {changed === 'how' && <p>{t('dashboards:review.changed-how')}</p>}
            {of.meaning && <p className="text-muted-foreground">{of.meaning}</p>}
            <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground empty:hidden">
                {/* That it is a count, its figure says. */}
                {of.unit && of.unit.unit !== 'count' && (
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

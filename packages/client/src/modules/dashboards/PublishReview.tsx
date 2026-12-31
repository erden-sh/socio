import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import { ChecksCard, useRangeWords } from '@socio/plugin-ui/blocks';
import {
    DASHBOARD_ROUTE_CODES,
    type DashboardResponse,
    type DashboardReview,
    type DashboardSummary,
    type ReviewedMetric,
    type ReviewedPart,
    type FiguresShown,
} from '@socio/shared/dashboards/api';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import { datesText } from '@socio/shared/dashboards/range-lines';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import { daysText } from '@socio/shared/locale';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { postWrite } from '../../lib/change-channel';
import { useCrumbTitle } from '../../shell/crumb-title';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';
import { usePeopleNames } from '../dataspace/views/people';

import { Basis } from './Basis';
import { LoadFailed } from './LoadFailed';
import { useMetricExplain } from './metric-explain';
import { METRIC_RANGE } from './metric-range';
import { CompareLink } from './NewerVersions';
import { useProblemLine } from './problem-line';
import { PublishAudience } from './PublishAudience';
import { ReviewFigure } from './ReviewFigure';
import { send } from './send';
import { ShareDashboard } from './ShareDashboard';
import { lostAccess, useAccessOrder, useStillShared } from './still-shared';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DialogReturnFocus } from '@/components/ui/return-focus';
import { Skeleton } from '@/components/ui/skeleton';

type Loaded = { review: DashboardReview; dashboard: DashboardResponse['dashboard'] };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** The metrics as they are said: archiving or restoring one is a save too, and a figure changes by itself. */
const withoutSaves = (metrics: readonly ReviewedMetric[] = []) =>
    metrics.map(({ saved: _, figure: _figure, ...said }) => said);

/** What a review shows figures of. A metric whose unit is told has one, or a panel that says it. */
const figuresOf = ({ checks, metrics = [] }: DashboardReview): FiguresShown => ({
    checks,
    metrics: metrics.filter(({ unit, figure }) => unit || figure).map(({ metric }) => metric),
});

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
    /** The same, known at once: an answer may come before the page is drawn. */
    const onPage = useRef<Loaded>(undefined);
    /** The one way anything of a review comes on the page or leaves it. What comes was held against the newest answer about access. */
    const put = useCallback((next: Loaded | undefined) => {
        onPage.current = next;
        setLoaded(next);
    }, []);
    /** What they had looked at last, when it isn't what the page shows any more. */
    const [before, setBefore] = useState<DashboardReview>();
    const [error, setError] = useState<unknown>();
    const [refused, setRefused] = useState<'checks' | 'changed' | 'newer' | 'problems'>();
    /** What publishing found that the review doesn't look for: it stands until they check again. */
    const [found, setFound] = useState<SpecProblem[]>([]);
    const [checkedAgain, setCheckedAgain] = useState(0);
    const [busy, setBusy] = useState(false);
    const alert = useRef<HTMLDivElement>(null);
    const latest = useRef(0);
    const shown = useRef<DashboardReview>(undefined);
    const buttons = useRef<HTMLDivElement>(null);
    /** The dashboard as they shared it from here, until that is read. */
    const shared = useRef<DashboardSummary>(undefined);
    /** The order of everything asked for, and what the newest answer allows. */
    const access = useAccessOrder();
    /** The page is left: what is still being read is for nobody. */
    const leave = useCallback(() => void latest.current++, []);
    /** Takes every figure off the page. Whatever is still out brings none back. */
    const clear = useCallback(() => {
        access.clear();
        leave();
        put(undefined);
        setBefore(undefined);
        setFound([]);
        setRefused(undefined);
        setBusy(false);
    }, [access, leave, put]);
    const { hear, refusal } = useStillShared(path, access, {
        state: loaded ? 'open' : error ? 'failed' : 'loading',
        shows: () => (onPage.current ? figuresOf(onPage.current.review) : {}),
        load: () => reload.current(),
        clear,
        lose: (refused) => {
            clear();
            setError(refused);
        },
    });
    /**
     * Reads the review and the dashboard it is of, once more when someone saved it in between or its data was taken
     * back. What it hears about access counts even when a later reading took its place: only its review doesn't.
     */
    const load = useCallback(async (): Promise<void> => {
        const mine = ++latest.current;
        let n = access.next();
        try {
            for (let tries = 0; ; tries++) {
                const asked = n;
                const review = await api<DashboardReview>(`${path}/review`);
                // Only who may see the dashboard is answered.
                access.allow(asked);
                n = access.next();
                const { dashboard } = await api<DashboardResponse>(path);
                if (hear(n, dashboard)) {
                    return await reload.current();
                }
                if (mine !== latest.current) {
                    return;
                }
                const isOfIt = dashboard.version === review.version || dashboard.status === 'published';
                if (isOfIt && !access.isOutdated(asked, figuresOf(review))) {
                    return arrived({ review, dashboard });
                }
                if (tries === 2) {
                    throw new ApiError('Saved again and again.', 409, DASHBOARD_ROUTE_CODES.conflict);
                }
                n = access.next();
            }
        } catch (failure) {
            const isLost = lostAccess(failure) && !access.isCleared(n);
            if (isLost && (mine !== latest.current || access.isDoubtful(n))) {
                // Something asked for later was or will be answered: that decides, and until then nothing shows.
                clear();
                return await reload.current();
            }
            if (isLost) {
                return await refusal(n, failure);
            }
            if (mine === latest.current) {
                // What was there may not be how it is any more: only the error, until it loads.
                put(undefined);
                setError(failure);
            }
        }

        function arrived({ review, dashboard }: Loaded) {
            setError(undefined);
            // Whatever made it load again: what isn't as they saw it is marked, but for the Space they just chose.
            // Sharing is one step from the version they looked over: anything else in it would be a step more.
            const chose =
                !!shared.current &&
                shared.current.spaceId === review.spaceId &&
                shown.current?.version === review.version - 1 &&
                same(withoutSaves(shown.current?.metrics), withoutSaves(review.metrics));
            shared.current = undefined;
            if (shown.current && shown.current.review !== review.review && !chose) {
                setBefore(shown.current);
                setFound([]);
                setRefused((why) => why ?? 'newer');
            }
            shown.current = review;
            put({ review, dashboard });
            // Published already, here or by someone else: there is nothing left to look over.
            if (dashboard.status === 'published') {
                void navigate(path, { replace: true });
            }
        }
    }, [access, clear, hear, navigate, path, put, refusal]);
    const reload = useRef(load);
    reload.current = load;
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
    useCrumbTitle(id, title);

    if (!loaded) {
        return (
            <WorkspacePage slot="dashboard-review" module={MODULE_IDS.dashboards} title={t('dashboards:review.title')}>
                {error ? (
                    <LoadFailed error={error} fallback={t('dashboards:review.error')} onRetry={() => void load()} />
                ) : (
                    <Skeleton className="h-96 max-w-2xl" />
                )}
            </WorkspacePage>
        );
    }
    const { review, dashboard } = loaded;
    const publish = async () => {
        const n = access.next();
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
        // Not a 403: they may see it still, and only not publish it.
        if (lostAccess(answer.error) && (answer.error as ApiError).status !== 403) {
            if (access.isCleared(n)) {
                // Of before the page was cleared: what it shows by now is newer. Only that nothing was published.
                toast.error(errorText(answer.error, t('dashboards:move.error')));
                return;
            }
            setBusy(false);
            await refusal(n, answer.error);
            return;
        }
        const now = onPage.current;
        // Cleared since, or nothing on the page because it couldn't be read again: only that nothing was published.
        if (access.isCleared(n) || !now) {
            setBusy(false);
            toast.error(
                answer.checks
                    ? t('dashboards:failing.publish-unread')
                    : errorText(answer.error, t('dashboards:move.error')),
            );
            return;
        }
        if (answer.checks && access.isOutdated(n, { checks: answer.checks })) {
            // Their figures are of data that was taken back since: only that it was stopped.
            toast.error(t('dashboards:failing.publish-unread'));
            setBusy(false);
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
            // Nothing but them: the rest of the page may have been read anew since.
            const why = new Map(answer.checks.map((check) => [check.name, check]));
            const checks = now.review.checks.map((check) => why.get(check.name) ?? check);
            put({ ...now, review: { ...now.review, checks } });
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
    const list = (ones: readonly ReviewedMetric[]) => (
        <ul className="grid gap-4">
            {ones.map((one) => (
                <Metric
                    key={one.metric}
                    dashboardId={id}
                    metric={one}
                    brief={live.includes(one)}
                    was={was(one)}
                    onStale={load}
                    onAgain={() => void again()}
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
                    {review.spaceId !== null && menus && (
                        <p className="text-muted-foreground">{t('dashboards:review.all-choices')}</p>
                    )}
                </Section>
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
                <FigureDates of={metrics} />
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

/** The days the figures below are of, once for all of them; one that is of now says so itself. */
function FigureDates({ of }: { of: readonly ReviewedMetric[] }) {
    const { t } = useTranslation(['dashboards']);
    const said = useRangeWords();
    const [days] = of.flatMap(({ figure }) => (figure && 'range' in figure && figure.range ? [figure.range] : []));
    return days ? (
        <p className="text-muted-foreground">
            {t('dashboards:review.figure.dates', {
                dates: said(datesText(METRIC_RANGE)),
                days: daysText(days.from, days.to),
            })}
        </p>
    ) : null;
}

/**
 * What goes live: what it says and its figure, a ratio with those of its parts the person may read.
 * `brief`: one that is published already, which nothing is decided of here: its name and its figure.
 */
function Metric({
    dashboardId,
    metric,
    brief,
    was,
    onStale,
    onAgain,
}: {
    dashboardId: string;
    metric: ReviewedMetric;
    brief: boolean;
    /** What they had looked at in its place, once that isn't what is there: nothing, for one that wasn't. */
    was: { metric: ReviewedMetric | undefined } | undefined;
    /** It isn't any more what the page shows. */
    onStale: () => Promise<void>;
    /** Looks at everything once more, as they ask. */
    onAgain: () => void;
}) {
    const { t } = useTranslation(['dashboards']);
    // Marked where it is: on the part that changed, not on the ratio too.
    const own = ({ parts: _, saved: _saved, figure: _figure, ...rest }: ReviewedMetric) => rest;
    const itself = was && changeOf(was.metric && own(was.metric), own(metric));
    // Of one said briefly, a part that changed is how it is worked out.
    const changed = itself ?? (brief && was && !same(was.metric?.parts, metric.parts) ? 'how' : undefined);
    const figure = metric.figure && 'value' in metric.figure ? metric.figure : undefined;
    const how = useMetricExplain({
        metric: { ...metric, revision: metric.saved },
        draft: !!metric.draft,
        ready: true,
        shown: figure?.value,
        at: figure?.at,
        onStale: () => void onStale(),
        onRefused: (failure) => {
            if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
                void onStale();
            }
        },
    });
    return (
        <li data-metric={metric.metric} className="grid gap-2 border-t pt-4 first:border-t-0 first:pt-0">
            <div className="flex items-start justify-between gap-3 max-[700px]:flex-col max-[700px]:gap-0">
                <div className="grid min-w-0 gap-2">
                    <Words of={metric} changed={changed} brief={brief && changed !== 'any'} />
                    {/* Its unit is told to who reads its data. */}
                    {metric.unit && <ReviewFigure metric={metric} onAgain={onAgain} />}
                </div>
                {metric.unit &&
                    how.link(t('dashboards:explain.how'), t('dashboards:review.how-of', { label: metric.label }))}
            </div>
            {metric.draft && metric.level && <p>{t('dashboards:review.nightly')}</p>}
            {metric.newer !== undefined && (
                <p className="text-muted-foreground">
                    {t('dashboards:review.newer', { newer: metric.newer, version: metric.version })}{' '}
                    <CompareLink dashboardId={dashboardId} />
                </p>
            )}
            {!brief && metric.parts && (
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
            {how.panel}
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
    brief = false,
}: {
    of: ReviewedPart;
    changed?: 'how' | 'any' | undefined;
    dividedBy?: boolean;
    isNew?: boolean;
    /** Its name alone. */
    brief?: boolean;
}) {
    const { t } = useTranslation(['dashboards']);
    const me = useShell().workspace.user.id;
    const others = of.ownerUserId !== me && !brief;
    const owner = usePeopleNames(others ? [of.ownerUserId] : [], {})[of.ownerUserId]?.name;
    return (
        <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
            <p className="flex flex-wrap items-center gap-2 font-medium">
                {dividedBy ? t('dashboards:explain.divided-by', { label: of.label }) : of.label}
                {of.unit && !brief && <Basis unit={of.unit} />}
                {isNew && <Badge variant="outline">{t('dashboards:review.is-new')}</Badge>}
                {changed && <Changed />}
            </p>
            {changed === 'how' && <p>{t('dashboards:review.changed-how')}</p>}
            {!brief && of.meaning && <p className="text-muted-foreground">{of.meaning}</p>}
            {others && owner && (
                <p className="text-xs text-muted-foreground">
                    {t('dashboards:explain.owner')} <span className="text-foreground">{owner}</span>
                </p>
            )}
        </div>
    );
}

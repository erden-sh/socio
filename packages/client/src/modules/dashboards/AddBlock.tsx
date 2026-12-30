import { ChevronLeft } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    DASHBOARD_EDIT_FORM,
    DASHBOARD_ROUTE_CODES,
    type DashboardResponse,
    type DashboardValidation,
    type UnsavedRunResponse,
} from '@socio/shared/dashboards/api';
import { readDashboardDefinition, type ReadDefinition } from '@socio/shared/dashboards/definition';
import type { DashboardCheckResult } from '@socio/shared/dashboards/evaluate';
import {
    addMetricBlock,
    onlyBlock,
    versionOn,
    type AddedBlock,
    type MetricBlockWords,
    type MetricChoices,
    type MetricShow,
    type WrittenDashboard,
} from '@socio/shared/dashboards/metric-block';
import { RANGE_PARAM } from '@socio/shared/dashboards/range';
import type { ParamValues } from '@socio/shared/dashboards/resolve';
import type { QueryWindow, SpecProblem } from '@socio/shared/dataset-query/spec';
import type { MetricChoicesResponse, MetricSummary } from '@socio/shared/metrics/api';

import { useErrorText } from '../../i18n/error-text';
import { onDemand } from '../../i18n/on-demand';
import { api, ApiError } from '../../lib/api';
import { postWrite } from '../../lib/change-channel';

import { DashboardBlocks } from './DashboardBlocks';
import { FailingChecks } from './FailingChecks';
import { MetricList } from './MetricList';
import { useProblemLine } from './problem-line';
import { send } from './send';
import './add-block.css';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { useIsMobile } from '@/hooks/use-mobile';

/** The most rows a split is added with: more are no answer to read, and a block can't leave the smallest out yet. */
const MOST_ROWS = 50;

type Dashboard = DashboardResponse['dashboard'];
/** A metric picked from the list, at the version a block would use. */
interface Picked {
    metric: MetricSummary;
    version: number;
}

export interface AddBlockProps {
    dashboardId: string;
    open: boolean;
    /** The dates the page shows its figures for, and the zone its days are in. */
    range: QueryWindow;
    timeZone: string;
    onClose: () => void;
    /** It was saved with the block of this name. */
    onAdded: (block: string) => void;
}

/**
 * Adds a block to a dashboard by picking a metric: which one, how to show it,
 * and what it will look like. Beside the page on a wide screen, over it on a
 * narrow one. It reads the dashboard afresh each time it opens.
 */
function WordedAddBlock({ open, onClose, ...props }: AddBlockProps) {
    const { t } = useTranslation(['dashboards.add']);
    const narrow = useIsMobile();
    return (
        <Sheet open={open} onOpenChange={(is) => !is && onClose()}>
            <SheetContent
                side={narrow ? 'bottom' : 'right'}
                data-slot="add-block"
                className={
                    narrow
                        ? 'h-[94dvh] gap-0 overflow-y-auto rounded-t-2xl p-0 outline-none'
                        : 'w-full gap-0 overflow-y-auto p-0 outline-none sm:max-w-md'
                }
                // The panel, not its close button: a screen reader starts at the title.
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    (event.currentTarget as HTMLElement).focus();
                }}
            >
                <SheetDescription className="sr-only">{t('dashboards.add:about')}</SheetDescription>
                <Steps {...props} onClose={onClose} />
            </SheetContent>
        </Sheet>
    );
}

function Steps({ dashboardId, range, timeZone, onClose, onAdded }: Omit<AddBlockProps, 'open'>) {
    const { t } = useTranslation(['dashboards.add', 'dashboards']);
    const errorText = useErrorText(['dashboards']);
    const say = useProblemLine();
    const [dashboard, setDashboard] = useState<Dashboard>();
    const [failure, setFailure] = useState<unknown>();
    /** What keeps the dashboard from being saved as it is, so with anything added too. */
    const [stuck, setStuck] = useState<SpecProblem[]>();
    const [tries, setTries] = useState(0);
    const [picked, setPicked] = useState<Picked>();
    const title = useRef<HTMLHeadingElement>(null);
    const path = `/dashboards/${encodeURIComponent(dashboardId)}`;

    useEffect(() => {
        const ended = new AbortController();
        setFailure(undefined);
        api<DashboardResponse>(`${path}?${DASHBOARD_EDIT_FORM}`, 'GET', undefined, ended.signal).then(
            (answer) => {
                if (ended.signal.aborted) {
                    return;
                }
                setDashboard(answer.dashboard);
                // Someone who can't read all its data can't save it: said before they choose anything.
                // Where this can't tell, the save does.
                void send<DashboardValidation>('/dashboards/validate', 'POST', {
                    definition: answer.dashboard.definition,
                    dashboard: dashboardId,
                }).then((checked) => {
                    if (!ended.signal.aborted && checked.ok && checked.data.problems.length) {
                        setStuck(checked.data.problems);
                    }
                });
            },
            (error: unknown) => !ended.signal.aborted && setFailure(error),
        );
        return () => ended.abort();
    }, [path, dashboardId, tries]);

    const def = dashboard?.definition as WrittenDashboard | undefined;
    const go = (to: Picked | undefined) => {
        setPicked(to);
        // The step changed under the person: they go on from its title.
        requestAnimationFrame(() => title.current?.focus());
    };
    const basis = picked?.metric.unit.unit === 'money' ? picked.metric.unit.basis : undefined;
    return (
        <div className="add-block">
            <SheetHeader className="flex-row items-center gap-1 p-0 pr-10">
                {picked && (
                    <Button
                        variant="ghost"
                        size="icon"
                        className="-ml-2 shrink-0 max-[700px]:size-11"
                        aria-label={t('dashboards.add:back')}
                        onClick={() => go(undefined)}
                    >
                        <ChevronLeft />
                    </Button>
                )}
                <SheetTitle
                    ref={title}
                    tabIndex={-1}
                    className="flex min-w-0 flex-wrap items-center gap-2 text-lg outline-none"
                >
                    {picked ? picked.metric.label : t('dashboards.add:title')}
                    {basis && <Badge variant="secondary">{t(`dashboards:explain.basis.${basis}`)}</Badge>}
                </SheetTitle>
            </SheetHeader>
            {failure ? (
                <div role="alert" className="grid justify-items-start gap-2 text-sm">
                    <p className="text-destructive">{errorText(failure, t('dashboards:page.error'))}</p>
                    <Button variant="outline" size="sm" onClick={() => setTries((n) => n + 1)}>
                        {t('dashboards:page.retry')}
                    </Button>
                </div>
            ) : stuck ? (
                <div role="alert" className="grid gap-2 text-sm" data-slot="add-block-stuck">
                    {stuck.some(({ code }) => code === 'metric_unread') ? (
                        <p>{t('dashboards.add:stuck.unread')}</p>
                    ) : (
                        <>
                            <p>{t('dashboards.add:stuck.problems')}</p>
                            <Problems problems={stuck} say={say} />
                        </>
                    )}
                </div>
            ) : !dashboard || !def ? (
                <Skeleton className="h-40" />
            ) : (
                <>
                    {/* It stays while a metric is looked at, with what was searched for and read. */}
                    <div hidden={!!picked}>
                        <MetricList
                            range={range}
                            timeZone={timeZone}
                            versionOn={(metric) => versionOn(def, metric)}
                            live={dashboard.status === 'published'}
                            onPick={(metric, version) => go({ metric, version })}
                            onAsk={onClose}
                        />
                    </div>
                    {picked && (
                        <ShowMetric
                            key={`${picked.metric.metric} ${picked.version}`}
                            path={path}
                            dashboard={dashboard}
                            picked={picked}
                            range={range}
                            timeZone={timeZone}
                            onNewer={setDashboard}
                            onAdded={onAdded}
                        />
                    )}
                </>
            )}
        </div>
    );
}

const Problems = ({ problems, say }: { problems: readonly SpecProblem[]; say: (problem: SpecProblem) => string }) => (
    <ul className="list-disc pl-5">
        {[...new Set(problems.map(say))].map((line) => (
            <li key={line}>{line}</li>
        ))}
    </ul>
);

/** The words a block is written with, in the language of who adds it. */
function useBlockWords(): MetricBlockWords {
    const { t } = useTranslation(['dashboards.add']);
    return {
        range: t('dashboards.add:block.range'),
        time: t('dashboards.add:block.time'),
        share: t('dashboards.add:block.share'),
        overTime: (metric, step) => t(`dashboards.add:block.by-${step}`, { metric }),
        splitBy: (metric, field) => t('dashboards.add:block.split', { metric, field }),
    };
}

type Preview = { run: UnsavedRunResponse; def: ReadDefinition } | { failure: unknown };

/** One metric: how to show it, how that looks, and the button that adds it. */
function ShowMetric({
    path,
    dashboard,
    picked: { metric, version },
    range,
    timeZone,
    onNewer,
    onAdded,
}: Pick<AddBlockProps, 'range' | 'timeZone' | 'onAdded'> & {
    path: string;
    dashboard: Dashboard;
    picked: Picked;
    onNewer: (dashboard: Dashboard) => void;
}) {
    const { t } = useTranslation(['dashboards.add', 'dashboards']);
    const errorText = useErrorText(['dashboards', 'metrics', 'dataspace']);
    const say = useProblemLine();
    const words = useBlockWords();
    const [choices, setChoices] = useState<MetricChoices>();
    const [failure, setFailure] = useState<unknown>();
    const [tries, setTries] = useState(0);
    const [show, setShow] = useState<MetricShow>('figure');
    const [previews, setPreviews] = useState<Record<string, Preview>>({});
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<{
        checks?: DashboardCheckResult[];
        problems?: SpecProblem[];
        text?: string;
    }>();
    const why = useId();
    const live = dashboard.status === 'published';
    const at = `/metrics/${encodeURIComponent(metric.metric)}/choices?version=${version}`;

    useEffect(() => {
        const ended = new AbortController();
        setFailure(undefined);
        api<MetricChoicesResponse>(at, 'GET', undefined, ended.signal).then(
            (answer) => !ended.signal.aborted && setChoices(answer.choices),
            (error: unknown) => !ended.signal.aborted && setFailure(error),
        );
        return () => ended.abort();
    }, [at, tries]);

    const added = useCallback(
        (to: Dashboard): AddedBlock | undefined =>
            choices && addMetricBlock(to.definition as WrittenDashboard, choices, show, words, { timeZone }),
        // The words change only with the language, which reads the page again.
        // oxlint-disable-next-line react-hooks/exhaustive-deps
        [choices, show, timeZone],
    );
    const now = added(dashboard);
    const chosen = JSON.stringify(show);
    const alone = now?.ok ? onlyBlock(now.definition, now.block, metric.metric) : undefined;
    const body =
        alone && JSON.stringify({ definition: alone, params: 'parameters' in alone ? { [RANGE_PARAM]: range } : {} });
    const has = chosen in previews;
    useEffect(() => {
        if (!body || has) {
            return;
        }
        const ended = new AbortController();
        const keep = (preview: Preview) =>
            !ended.signal.aborted && setPreviews((others) => ({ ...others, [chosen]: preview }));
        api<UnsavedRunResponse>('/dashboards/preview', 'POST', JSON.parse(body), ended.signal).then(
            (run) => {
                const def = readDashboardDefinition(run.definition);
                keep(def ? { run, def } : { failure: undefined });
            },
            (error: unknown) => keep({ failure: error }),
        );
        return () => ended.abort();
    }, [body, has, chosen]);

    if (failure) {
        return (
            <div role="alert" className="grid justify-items-start gap-2 text-sm">
                <p className="text-destructive">{errorText(failure, t('dashboards.add:error'))}</p>
                <Button variant="outline" size="sm" onClick={() => setTries((n) => n + 1)}>
                    {t('dashboards:page.retry')}
                </Button>
            </div>
        );
    }
    if (!choices || !now) {
        return <Skeleton className="h-40" />;
    }
    if (!now.ok) {
        return <p className="text-sm">{t(`dashboards.add:full.${now.full}`)}</p>;
    }

    const preview = previews[chosen];
    const ran = preview && 'run' in preview ? preview : undefined;
    const answer = ran?.run.blocks[now.block];
    const rows = answer?.status === 'ok' ? answer.result : undefined;
    const tooMany = typeof show === 'object' && !!rows && (rows.truncated || rows.rows.length > MOST_ROWS);
    /** Whether a split has too many rows is known only once it was read. */
    const wait = typeof show === 'object' && !preview;

    const add = async () => {
        setBusy(true);
        setRefused(undefined);
        let on = dashboard;
        // Someone else's save in between changes nothing here: the block goes on theirs, a few times at most.
        for (let tried = 0; tried < 3; tried++) {
            const next = added(on);
            if (!next?.ok) {
                break;
            }
            const answered = await send<DashboardResponse>(`${path}?${DASHBOARD_EDIT_FORM}`, 'PUT', {
                baseVersion: on.version,
                definition: next.definition,
            });
            if (answered.ok) {
                postWrite(path);
                setBusy(false);
                onAdded(next.block);
                return;
            }
            const { current, checks, problems, error } = answered;
            if (!(error instanceof ApiError && error.code === DASHBOARD_ROUTE_CODES.conflict && current)) {
                setBusy(false);
                setRefused(
                    checks
                        ? { checks }
                        : problems
                          ? { problems }
                          : { text: errorText(error, t('dashboards.add:not-added')) },
                );
                return;
            }
            on = current;
            // What the person read on the button and beside it isn't so any more: they look again.
            const used = versionOn(on.definition as WrittenDashboard, metric.metric);
            const again = added(on);
            if (
                on.status !== dashboard.status ||
                (used !== undefined && used !== version) ||
                (again?.ok && !!again.newRange !== !!next.newRange)
            ) {
                break;
            }
        }
        setBusy(false);
        onNewer(on);
        setPreviews({});
        setRefused({ text: t('dashboards.add:changed') });
    };

    const options: Array<{ show: MetricShow; label: string }> = [
        { show: 'figure', label: t('dashboards.add:show.figure') },
        ...(choices.overTime ? [{ show: 'time' as const, label: t('dashboards.add:show.time') }] : []),
        ...choices.splits.map(({ field, label }) => ({
            show: { split: field },
            label: t('dashboards.add:show.split', { field: label }),
        })),
    ];
    return (
        <>
            {metric.meaning && <p className="text-sm text-muted-foreground">{metric.meaning}</p>}
            <fieldset className="add-block-shows">
                <legend>{t('dashboards.add:show.label')}</legend>
                {options.map((option) => (
                    <label key={JSON.stringify(option.show)}>
                        <input
                            type="radio"
                            name={why}
                            checked={JSON.stringify(option.show) === chosen}
                            onChange={() => {
                                setShow(option.show);
                                setRefused(undefined);
                            }}
                        />
                        <span>{option.label}</span>
                    </label>
                ))}
            </fieldset>
            {choices.dates !== 'any' && (
                <p className="text-[13px] text-muted-foreground">
                    {t(choices.dates === 'none' ? 'dashboards.add:dates.none' : 'dashboards.add:dates.to-today')}
                </p>
            )}
            <section aria-label={t('dashboards.add:preview.label')} aria-busy={!preview}>
                <p className="mb-1 text-[13px] text-muted-foreground">{t('dashboards.add:preview.label')}</p>
                <p role="status" className="sr-only">
                    {preview ? t('dashboards.add:preview.ready') : t('dashboards.add:preview.loading')}
                </p>
                {preview && 'failure' in preview ? (
                    <div className="grid justify-items-start gap-2 text-sm">
                        <p className="text-destructive">
                            {errorText(preview.failure, t('dashboards.add:preview.error'))}
                        </p>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setPreviews(({ [chosen]: _, ...others }) => others)}
                        >
                            {t('dashboards:page.retry')}
                        </Button>
                    </div>
                ) : tooMany ? (
                    <p id={why} className="text-sm">
                        {t('dashboards.add:preview.too-many', { max: MOST_ROWS })}
                    </p>
                ) : ran ? (
                    <DashboardBlocks def={ran.def} run={{ ...ran.run, version: 0 }} />
                ) : (
                    <Skeleton className="h-36" />
                )}
            </section>
            {refused && (
                <div role="alert" className="text-sm">
                    {refused.checks ? (
                        <FailingChecks action="save" checks={refused.checks} />
                    ) : refused.problems ? (
                        <>
                            <p>{t('dashboards.add:not-added')}</p>
                            <Problems problems={refused.problems} say={say} />
                        </>
                    ) : (
                        <p>{refused.text}</p>
                    )}
                </div>
            )}
            {(live || now.newRange) && (
                <p className="add-block-notice">
                    {now.newRange && <>{t('dashboards.add:notice.range')} </>}
                    {live && t('dashboards.add:notice.live')}
                </p>
            )}
            <Button
                className="w-full max-[700px]:h-11"
                disabled={busy || wait}
                aria-disabled={tooMany || undefined}
                aria-describedby={tooMany ? why : undefined}
                onClick={() => !tooMany && void add()}
            >
                {live ? t('dashboards.add:add-live') : t('dashboards.add:add')}
            </Button>
        </>
    );
}

export const AddBlock = onDemand(['dashboards.add'], WordedAddBlock);

import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import { useRangeWords } from '@socio/plugin-ui/blocks';
import { formatFigure } from '@socio/shared/dashboards/blocks';
import { unitColumn } from '@socio/shared/dashboards/explain-lines';
import { datesText } from '@socio/shared/dashboards/range-lines';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import { dateTimeFormat, daysText } from '@socio/shared/locale';
import {
    METRIC_ROUTE_CODES,
    type MetricFigure,
    type MetricDiscarded,
    type MetricGone,
    type MetricOutline,
    type MetricResponse,
    type MetricWords,
} from '@socio/shared/metrics/api';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { LocalTime } from '../../lib/local-time';
import { useCrumbTitle } from '../../shell/crumb-title';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';
import { usePeopleNames } from '../dataspace/views/people';

import { METRICS_PATH } from './DashboardsNav';
import { METRIC_RANGE } from './metric-range';
import { MetricDraft, type DraftChange } from './MetricDraft';
import { MetricUsesList, MetricUsesNamed, useMetricUses, type MetricUses } from './MetricUses';
import { send } from './send';
import { Problems } from './ShowMetric';

import { ConfirmDelete } from '@/components/confirm-delete';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

type Metric = MetricResponse['metric'];
type Refusal = { error: unknown; problems?: readonly SpecProblem[] };

const day = dateTimeFormat({ month: 'short', day: 'numeric', year: 'numeric' });
const dayOf = (at: number) => day.format(at);

/**
 * `/metrics/:id`: one metric by itself. What it means and whose it is, its
 * figure now, and for who may: archive, restore or take it over. Someone who
 * only sees a dashboard that uses it gets its meaning and its owner.
 */
export function MetricPage({ name }: { name: string }) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards']);
    const errorText = useErrorText(['metrics']);
    const at = `/metrics/${encodeURIComponent(name)}`;
    const [found, setFound] = useState<MetricResponse | MetricOutline>();
    const [failure, setFailure] = useState<unknown>();
    const reading = useRef<AbortController>(undefined);
    const load = useCallback(() => {
        reading.current?.abort();
        const ended = (reading.current = new AbortController());
        api<MetricResponse | MetricOutline | MetricGone>(at, 'GET', undefined, ended.signal).then(
            (answer) => {
                if (ended.signal.aborted) {
                    return;
                }
                if ('dataGone' in answer) {
                    // Its data was deleted. What its owner and admins may do then isn't on this page yet.
                    setFound(undefined);
                    setFailure(new ApiError('', 404, METRIC_ROUTE_CODES.notFound));
                } else {
                    setFailure(undefined);
                    setFound(answer);
                }
            },
            (error: unknown) => {
                if (!ended.signal.aborted) {
                    setFound(undefined);
                    setFailure(error);
                }
            },
        );
    }, [at]);
    useEffect(() => {
        load();
        return () => reading.current?.abort();
    }, [load]);

    const words = found && ('outline' in found ? found.outline : found.metric);
    useCrumbTitle(name, words?.label ?? '');
    const uses = useMetricUses(name, found);
    return (
        <WorkspacePage
            slot="metric-page"
            module={MODULE_IDS.dashboards}
            title={words?.label ?? t('dashboards.metrics:title')}
            description={words && <Owner metric={words} />}
            measure="reading"
        >
            {failure ? (
                <div role="alert" className="grid justify-items-start gap-3 text-sm">
                    <p className="text-destructive">{errorText(failure, t('dashboards.metrics:load-error'))}</p>
                    <Button variant="outline" className="max-[700px]:min-h-11" onClick={load}>
                        {t('dashboards:page.retry')}
                    </Button>
                </div>
            ) : !found ? (
                <div aria-busy="true" className="grid gap-4">
                    <span className="sr-only">{t('dashboards.metrics:loading')}</span>
                    <Skeleton className="h-10 w-40" />
                    <Skeleton className="h-5 w-72 max-w-full" />
                </div>
            ) : 'outline' in found ? (
                <div className="grid gap-4 [overflow-wrap:anywhere]">
                    <p className="rounded-xl border bg-muted/50 px-4 py-3 text-sm">{t('dashboards.metrics:no-data')}</p>
                    <p>{found.outline.meaning}</p>
                    <MetricUsesList uses={uses} version={found.outline.version} />
                </div>
            ) : (
                <Whole
                    metric={found.metric}
                    versions={found.versions}
                    uses={uses}
                    onChanged={(answer) => {
                        // What a read before it still brings is older.
                        reading.current?.abort();
                        setFound(answer);
                    }}
                    onStale={load}
                />
            )}
        </WorkspacePage>
    );
}

/** Whose it is, by name. */
function Owner({ metric }: { metric: Pick<MetricWords, 'ownerUserId'> }) {
    const { t } = useTranslation(['dashboards.metrics']);
    const mine = useShell().workspace.user.id === metric.ownerUserId;
    const owner = usePeopleNames(mine ? [] : [metric.ownerUserId], {})[metric.ownerUserId];
    return mine
        ? t('dashboards.metrics:owner.you')
        : owner
          ? t('dashboards.metrics:owner.name', { name: owner.name })
          : '';
}

function Whole({
    metric,
    versions,
    uses,
    onChanged,
    onStale,
}: {
    metric: Metric;
    versions: MetricResponse['versions'];
    uses: MetricUses;
    onChanged: (answer: MetricResponse) => void;
    /** It isn't any more what the page shows. */
    onStale: () => void;
}) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards']);
    const errorText = useErrorText(['metrics']);
    const me = useShell().workspace.user.id;
    const ownerId = metric.ownerUserId;
    const owner = usePeopleNames(ownerId === me ? [] : [ownerId], {})[ownerId]?.name;
    const navigate = useNavigate();
    /** Never published: a draft may also be all that its owner can read of it. */
    const unpublished = metric.status === 'draft' && metric.unseenVersion === undefined;
    const [asking, setAsking] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<Refusal>();
    const basis = metric.unit.unit === 'money' ? metric.unit.basis : undefined;
    const shown = versions.find(({ version }) => version === metric.version);
    /** Whether the page is still open: who left it meanwhile is told in a message instead. */
    const here = useRef(true);
    useEffect(() => {
        here.current = true;
        return () => {
            here.current = false;
        };
    }, []);

    /** `body`: what the person decided by. */
    const change = async (
        what: 'archive' | 'restore' | 'take-over' | DraftChange,
        body: object | undefined = what === 'take-over' ? undefined : { baseRevision: metric.revision },
    ) => {
        setBusy(true);
        setRefused(undefined);
        const path = `/metrics/${encodeURIComponent(metric.metric)}/${what}`;
        const answer = await send<MetricResponse | MetricGone | MetricDiscarded>(path, 'POST', body);
        const { label } = metric;
        if (answer.ok) {
            toast.success(t(`dashboards.metrics:done.${what}`, { label }));
            if ('discarded' in answer.data && answer.data.usedBy.length) {
                toast.message(t('dashboards.metrics:discard.metrics', { names: answer.data.usedBy }));
            }
        } else if (!here.current) {
            toast.error(t(`dashboards.metrics:failed.${what}`, { label }));
        }
        if (!here.current) {
            return;
        }
        setBusy(false);
        setAsking(false);
        if (answer.ok) {
            if ('discarded' in answer.data && answer.data.freed) {
                // Nothing is left of it to show.
                void navigate(METRICS_PATH);
            } else if ('dataGone' in answer.data || 'discarded' in answer.data) {
                onStale();
            } else {
                onChanged(answer.data);
            }
            return;
        }
        const { error, problems } = answer;
        // The server names the other metric a problem is with; this one is the page's to name.
        const named = problems?.map((problem) => ({ ...problem, params: { label, ...problem.params } }));
        setRefused({ error, ...(named ? { problems: named } : {}) });
        if (error instanceof ApiError && [409, 404, 403].includes(error.status)) {
            onStale();
        }
    };

    return (
        <div className="grid gap-5 [overflow-wrap:anywhere]">
            {(basis || metric.status === 'draft') && (
                <p className="flex flex-wrap gap-2">
                    {metric.status === 'draft' && <Badge variant="outline">{t('dashboards:list.draft')}</Badge>}
                    {basis && <Badge variant="secondary">{t(`dashboards:explain.basis.${basis}`)}</Badge>}
                </p>
            )}
            {refused && (
                <div role="alert" className="grid gap-1 text-sm text-destructive">
                    <p>
                        {refused.problems?.length
                            ? t('dashboards.metrics:not-changed')
                            : errorText(refused.error, t('dashboards.metrics:error'))}
                    </p>
                    {!!refused.problems?.length && <Problems problems={refused.problems} />}
                </div>
            )}
            {metric.canTakeOver && (
                <Notice title={t('dashboards.metrics:take-over.title')}>
                    <p>
                        {owner
                            ? t('dashboards.metrics:take-over.line-name', { name: owner })
                            : t('dashboards.metrics:take-over.line')}
                    </p>
                    <Button className="max-[700px]:min-h-11" disabled={busy} onClick={() => void change('take-over')}>
                        {t('dashboards.metrics:take-over.action')}
                    </Button>
                </Notice>
            )}
            {metric.archivedAt !== undefined && (
                <Notice title={t('dashboards.metrics:archived.title')}>
                    <p>{t('dashboards.metrics:archived.line')}</p>
                    {metric.canRestore && (
                        <Button className="max-[700px]:min-h-11" disabled={busy} onClick={() => void change('restore')}>
                            {t('dashboards.metrics:archived.restore')}
                        </Button>
                    )}
                </Notice>
            )}
            {/* A draft's own figure is the one its owner decides by, below. */}
            {metric.status === 'published' && <Figure metric={metric} mine={ownerId === me} onStale={onStale} />}
            <p>{metric.meaning}</p>
            <div className="grid gap-1 text-sm text-muted-foreground empty:hidden">
                {shown?.publishedAt !== undefined && (
                    <p>
                        {t('dashboards.metrics:version', { version: shown.version })}{' '}
                        <LocalTime value={shown.publishedAt} format={dayOf} />
                    </p>
                )}
                {ownerId !== me && !metric.canTakeOver && owner && (
                    <p>{t('dashboards.metrics:owner.ask', { name: owner })}</p>
                )}
            </div>
            {metric.draftVersion !== undefined && ownerId === me && (
                <MetricDraft
                    metric={metric}
                    busy={busy}
                    onStale={onStale}
                    onChange={(what, { of, revision, draft }) =>
                        change(what, {
                            ...{ version: draft.version, baseRevision: revision },
                            ...(what === 'publish' ? { of } : {}),
                        })
                    }
                />
            )}
            <MetricUsesList uses={uses} version={metric.version} own={unpublished} />
            {/* One never published is discarded instead. */}
            {metric.canArchive && !unpublished && (
                <div className="border-t pt-4">
                    <Button variant="outline" className="max-[700px]:min-h-11" onClick={() => setAsking(true)}>
                        {t('dashboards.metrics:archive.open')}
                    </Button>
                </div>
            )}
            {asking && (
                <ConfirmDelete
                    slot="metric-archive"
                    title={t('dashboards.metrics:archive.title', { label: metric.label })}
                    action={t('dashboards.metrics:archive.action')}
                    variant="default"
                    onClose={() => setAsking(false)}
                    onConfirm={() => change('archive')}
                    disabled={!uses.dashboards && !uses.failed}
                    field={<MetricUsesNamed uses={uses} />}
                >
                    {t('dashboards.metrics:archive.line')}
                    {metric.kind === 'balance' && ` ${t('dashboards.metrics:archive.balance')}`}
                </ConfirmDelete>
            )}
        </div>
    );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="grid justify-items-start gap-2 rounded-xl border bg-muted/50 px-4 py-3 text-sm">
            <h2 className="font-semibold">{title}</h2>
            {children}
        </section>
    );
}

/**
 * What it is over the last 90 days, or now for a level; or why there is no
 * figure. A figure belongs to one answer about the metric: a draft's formula or
 * unit may change within its version, so another answer asks for its own.
 */
function Figure({ metric, mine, onStale }: { metric: Metric; mine: boolean; onStale: () => void }) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards.add', 'dashboards']);
    const said = useRangeWords();
    const [read, setRead] = useState<{ of: Metric; figure: MetricFigure | { failure: unknown } }>();
    const figure = read?.of === metric ? read.figure : undefined;
    const level = metric.kind === 'balance';
    const known = !!metric.unitChanged;
    useEffect(() => {
        if (known) {
            return;
        }
        const ended = new AbortController();
        const body = { version: metric.version, ...(level ? {} : { range: METRIC_RANGE }) };
        api<MetricFigure>(`/metrics/${encodeURIComponent(metric.metric)}/query`, 'POST', body, ended.signal).then(
            (answer) => !ended.signal.aborted && setRead({ of: metric, figure: answer }),
            (failure: unknown) => !ended.signal.aborted && setRead({ of: metric, figure: { failure } }),
        );
        return () => ended.abort();
    }, [metric, level, known]);
    // Saved again since the page was read: that is read again before a figure is shown. Only its owner has
    // a revision, and only they see a draft; what others see stays as it was published.
    const counted = figure && 'metric' in figure ? figure.metric.revision : undefined;
    const newer = counted !== undefined && metric.revision !== undefined && counted > metric.revision;
    useEffect(() => {
        if (newer) {
            onStale();
        }
    }, [newer, onStale]);
    const failure = figure && 'failure' in figure ? figure.failure : undefined;
    if (known || (failure instanceof ApiError && failure.code === METRIC_ROUTE_CODES.unitChanged)) {
        return <p>{t(mine ? 'dashboards.add:row.unit-changed-own' : 'dashboards.add:row.unit-changed')}</p>;
    }
    if (!figure || newer) {
        return <Skeleton aria-hidden="true" className="h-14 w-44" />;
    }
    if ('failure' in figure) {
        return (
            <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
                <p>{t('dashboards.metrics:figure-error')}</p>
                <Button
                    variant="outline"
                    size="sm"
                    className="max-[700px]:min-h-11"
                    // The metric too: why there is no figure may be that it changed.
                    onClick={() => {
                        setRead(undefined);
                        onStale();
                    }}
                >
                    {t('dashboards:page.retry')}
                </Button>
            </div>
        );
    }
    const { value, range } = figure;
    return (
        <div className="grid gap-1" data-slot="metric-figure">
            {value === null ? (
                <p>{t(`dashboards:explain.empty.${figure.empty ?? 'unknown'}`)}</p>
            ) : (
                <p className="text-4xl font-semibold tabular-nums">
                    {formatFigure(value, unitColumn(figure.metric.unit))}
                </p>
            )}
            <p className="text-sm text-muted-foreground">
                {level
                    ? t('dashboards.metrics:now')
                    : range
                      ? t('dashboards.metrics:dates', {
                            dates: said(datesText(METRIC_RANGE)),
                            days: daysText(range.from, range.to),
                        })
                      : said(datesText(METRIC_RANGE))}
            </p>
        </div>
    );
}

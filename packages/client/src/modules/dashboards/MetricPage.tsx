import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import { KindOfMoney, useRangeWords } from '@socio/plugin-ui/blocks';
import { formatFigure } from '@socio/shared/dashboards/blocks';
import { unitColumn } from '@socio/shared/dashboards/explain-lines';
import { datesText } from '@socio/shared/dashboards/range-lines';
import { dateTimeFormat, daysText } from '@socio/shared/locale';
import {
    METRIC_ROUTE_CODES,
    type MetricFigure,
    type MetricGone,
    type MetricOutline,
    type MetricResponse,
    type MetricWords,
} from '@socio/shared/metrics/api';
import type { DraftComparison } from '@socio/shared/metrics/compare-draft';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { LocalTime } from '../../lib/local-time';
import { useCrumbTitle } from '../../shell/crumb-title';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';
import { usePeopleNames } from '../dataspace/views/people';

import { METRICS_PATH } from './DashboardsNav';
import { Refused, useMetricChange } from './metric-change';
import { useMetricExplain } from './metric-explain';
import { METRIC_RANGE } from './metric-range';
import { goneLabel, MetricDataGone } from './MetricDataGone';
import { MetricDraft, useDraftComparison, type DraftChange, type OnRefused } from './MetricDraft';
import { CountedEarlier, MetricUsesList, MetricUsesNamed, useMetricUses, type MetricUses } from './MetricUses';
import { MetricVersions } from './MetricVersions';
import { NewerPartsLine } from './NewerPartsLine';
import { isNoMetric, PageUnavailable } from './PageUnavailable';

import { ConfirmDelete } from '@/components/confirm-delete';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

type Metric = MetricResponse['metric'];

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
    const [found, setFound] = useState<MetricResponse | MetricOutline | MetricGone>();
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
                setFailure(undefined);
                setFound(answer);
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
    /** The metric it was read again for after a refusal: once, until the person or a change asks anew. */
    const again = useRef<string>(undefined);
    const onStale = useCallback(() => {
        again.current = undefined;
        load();
    }, [load]);
    const onRefused = useCallback(
        (failure: unknown) => {
            const lost = failure instanceof ApiError && [403, 404].includes(failure.status);
            if (!lost || again.current === at) {
                return false;
            }
            again.current = at;
            load();
            return true;
        },
        [at, load],
    );

    const gone = found && 'dataGone' in found ? found.dataGone : undefined;
    const words = found && !('dataGone' in found) ? ('outline' in found ? found.outline : found.metric) : undefined;
    const title = gone ? goneLabel(gone) : words?.label;
    const owned = gone ?? words;
    /** What a change answered. */
    const changed = (answer: MetricResponse | MetricGone) => {
        // What a read before it still brings is older.
        reading.current?.abort();
        setFound(answer);
    };
    useCrumbTitle(name, title ?? '');
    const uses = useMetricUses(name, found);
    if (isNoMetric(failure)) {
        return <PageUnavailable />;
    }
    return (
        <WorkspacePage
            slot="metric-page"
            module={MODULE_IDS.dashboards}
            title={title ?? t('dashboards.metrics:title')}
            description={owned && <Owner metric={owned} />}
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
            ) : 'dataGone' in found ? (
                <MetricDataGone gone={found.dataGone} uses={uses} onChanged={changed} onStale={onStale} />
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
                    onChanged={changed}
                    onStale={onStale}
                    onRefused={onRefused}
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
    onRefused,
}: {
    metric: Metric;
    versions: MetricResponse['versions'];
    uses: MetricUses;
    onChanged: (answer: MetricResponse) => void;
    /** It isn't any more what the page shows. */
    onStale: () => void;
    onRefused: OnRefused;
}) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards']);
    const me = useShell().workspace.user.id;
    const ownerId = metric.ownerUserId;
    const owner = usePeopleNames(ownerId === me ? [] : [ownerId], {})[ownerId]?.name;
    const navigate = useNavigate();
    /** Never published: a draft may also be all that its owner can read of it. */
    const unpublished = metric.status === 'draft' && metric.unseenVersion === undefined;
    const [asking, setAsking] = useState(false);
    const { busy, refused, change: changed } = useMetricChange(metric.metric, metric.label, onStale);
    const drafted = metric.draftVersion !== undefined && ownerId === me;
    const draft = useDraftComparison(metric, drafted, onStale, onRefused);
    /** What the draft would replace, of the answer that has both: one figure on the page, never two of two moments. */
    const beside =
        drafted && metric.status === 'published' && !metric.unitChanged
            ? draft.now && !draft.newer
                ? besideDraft(metric, draft.now.comparison)
                : ('waiting' as const)
            : undefined;
    /** The list below says when each came out. */
    const listed = versions.filter(({ status }) => status === 'published').length > 1;
    const shown = versions.find(({ version }) => version === metric.version);
    /** `body`: what the person decided by. */
    const change = async (
        what: 'archive' | 'restore' | 'take-over' | DraftChange,
        body: object | undefined = what === 'take-over' ? undefined : { baseRevision: metric.revision },
    ) => {
        await changed(what, body, (answer) => {
            if ('discarded' in answer && answer.freed) {
                // Nothing is left of it to show.
                void navigate(METRICS_PATH);
            } else if ('metric' in answer && 'versions' in answer) {
                onChanged(answer);
            } else {
                onStale();
            }
        });
        setAsking(false);
    };

    return (
        <div className="grid gap-5 [overflow-wrap:anywhere]">
            <div className="grid gap-1">
                <p>{metric.meaning}</p>
                {metric.unit?.unit === 'money' && <KindOfMoney basis={metric.unit.basis} />}
            </div>
            {/* Its owner's box says so. */}
            {metric.status === 'draft' && !drafted && (
                <p>
                    <Badge variant="outline">{t('dashboards:list.draft')}</Badge>
                </p>
            )}
            <Refused refused={refused} />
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
            {metric.status === 'published' && (
                <Figure {...{ metric, beside, onStale, onRefused }} mine={ownerId === me}>
                    {(figure) => <CountedEarlier uses={uses} figure={figure} />}
                </Figure>
            )}
            <div className="grid gap-1 text-sm text-muted-foreground empty:hidden">
                {!listed && shown?.publishedAt !== undefined && (
                    <p>
                        {t('dashboards.metrics:version', { version: shown.version })}{' '}
                        <LocalTime value={shown.publishedAt} format={dayOf} />
                    </p>
                )}
                {/* Not of a version the draft below moves to already. */}
                <NewerPartsLine ratio={metric} parts={metric.newerParts?.filter(({ drafted }) => !drafted)} />
                {ownerId !== me && !metric.canTakeOver && owner && (
                    <p>{t('dashboards.metrics:owner.ask', { name: owner })}</p>
                )}
            </div>
            {drafted && (
                <MetricDraft
                    {...{ metric, draft }}
                    alone={typeof beside === 'object'}
                    busy={busy}
                    onStale={onStale}
                    onRefused={onRefused}
                    onChange={(what, { of, revision, draft }) =>
                        change(what, {
                            ...{ version: draft.version, baseRevision: revision },
                            ...(what === 'publish' ? { of } : {}),
                        })
                    }
                />
            )}
            <MetricUsesList uses={uses} version={metric.version} versions={versions} />
            <MetricVersions metric={metric.metric} versions={versions} answer={metric} onRefused={onRefused} />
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

/** What is published now, as the draft's box compares with it; nothing where that has no figure of it. */
function besideDraft(metric: Metric, comparison: DraftComparison | null | undefined): MetricFigure | undefined {
    const { published, range, at } = comparison ?? {};
    const figure = published?.figure;
    // One of now and one of the last 90 days: the box says both, with the dates.
    const apart = metric.kind === 'balance' && !!range;
    if (!published?.unit || published.version !== metric.version || !figure || !('value' in figure) || apart) {
        return undefined;
    }
    return {
        ...{ value: figure.value, range: range ?? null, timeZone: '', at: at! },
        ...(figure.empty ? { empty: figure.empty } : {}),
        metric: { ...metric, unit: published.unit },
    };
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
function Figure({
    metric,
    beside,
    mine,
    onStale,
    onRefused,
    children,
}: {
    metric: Metric;
    /** Its figure as the draft's box has it, or that this is on its way: then it isn't asked for by itself. */
    beside: MetricFigure | 'waiting' | undefined;
    mine: boolean;
    onStale: () => void;
    onRefused: OnRefused;
    /** Under its dates. */
    children: (figure: MetricFigure) => React.ReactNode;
}) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards.add', 'dashboards']);
    const said = useRangeWords();
    const [read, setRead] = useState<{ of: Metric; figure: MetricFigure | { failure: unknown } }>();
    const own = read?.of === metric ? read.figure : undefined;
    const figure = beside === 'waiting' ? undefined : (beside ?? own);
    const level = metric.kind === 'balance';
    const known = !!metric.unitChanged;
    useEffect(() => {
        if (known || beside) {
            return;
        }
        const ended = new AbortController();
        const body = { version: metric.version, ...(level ? {} : { range: METRIC_RANGE }) };
        api<MetricFigure>(`/metrics/${encodeURIComponent(metric.metric)}/query`, 'POST', body, ended.signal).then(
            (answer) => !ended.signal.aborted && setRead({ of: metric, figure: answer }),
            (failure: unknown) => {
                if (!ended.signal.aborted && !onRefused(failure)) {
                    setRead({ of: metric, figure: { failure } });
                }
            },
        );
        return () => ended.abort();
    }, [metric, level, known, beside, onRefused]);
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
    const answer = figure && 'value' in figure ? figure : undefined;
    const how = useMetricExplain({
        metric,
        ready: !!figure && !newer,
        shown: answer?.value,
        at: answer?.at,
        onStale,
        onRefused,
    });
    if (known || (failure instanceof ApiError && failure.code === METRIC_ROUTE_CODES.unitChanged)) {
        return <p>{t(mine ? 'dashboards.add:row.unit-changed-own' : 'dashboards.add:row.unit-changed')}</p>;
    }
    if (!figure || newer) {
        return (
            <>
                <Skeleton aria-hidden="true" className="h-14 w-44" />
                {how.panel}
            </>
        );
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
        <>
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
                {children(figure)}
                {how.link(t('dashboards:explain.how'))}
            </div>
            {how.panel}
        </>
    );
}

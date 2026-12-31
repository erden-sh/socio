import { useEffect, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { useRangeWords } from '@socio/plugin-ui/blocks';
import { formatFigure } from '@socio/shared/dashboards/blocks';
import { unitColumn } from '@socio/shared/dashboards/explain-lines';
import { datesText } from '@socio/shared/dashboards/range-lines';
import { daysText } from '@socio/shared/locale';
import type { MetricResponse } from '@socio/shared/metrics/api';
import type { CompareDraftResponse, DraftComparison, DraftSide } from '@socio/shared/metrics/compare-draft';

import { onDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';

import { Basis } from './Basis';
import { useDifference } from './difference';
import { useMetricExplain } from './metric-explain';
import { METRIC_RANGE } from './metric-range';
import { Problems } from './publish-parts';
import { VersionChanges } from './VersionChanges';

import { ConfirmDelete } from '@/components/confirm-delete';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

type Metric = MetricResponse['metric'];
export type DraftChange = 'publish' | 'discard';
/**
 * Told of a failed read of the metric's data. True when the metric is read again for it, as it may not be theirs to
 * see any more or its data deleted: then there is nothing to say yet.
 */
export type OnRefused = (failure: unknown) => boolean;

interface MetricDraftProps {
    metric: Metric;
    draft: ReturnType<typeof useDraftComparison>;
    /** What is published stands above with its figure, of the same answer. */
    alone: boolean;
    /** Something is being changed. */
    busy: boolean;
    /** Publishes or discards the draft of this comparison. */
    onChange: (what: DraftChange, comparison: DraftComparison) => Promise<void>;
    /** The metric isn't any more what the page shows, or its draft couldn't be read. */
    onStale: () => void;
    onRefused: OnRefused;
}

/** The draft beside what is published, for its owner: `newer` when either was saved since the page was read. */
export function useDraftComparison(metric: Metric, on: boolean, onStale: () => void, onRefused: OnRefused) {
    const [read, setRead] = useState<{ of: Metric; comparison?: DraftComparison | null }>();
    const now = read?.of === metric ? read : undefined;
    /** The metric's revision when there was no draft to compare, though it says there is one. */
    const none = useRef<number>(undefined);
    useEffect(() => {
        if (!on) {
            return;
        }
        const ended = new AbortController();
        const at = `/metrics/${encodeURIComponent(metric.metric)}/draft/compare`;
        api<CompareDraftResponse>(at, 'POST', undefined, ended.signal).then(
            ({ comparison }) => {
                if (ended.signal.aborted) {
                    return;
                }
                // Told of none twice at one revision, reading the metric again wouldn't tell more.
                const again = comparison === null && none.current === metric.revision;
                none.current = comparison === null ? metric.revision : undefined;
                setRead(again ? { of: metric } : { of: metric, comparison });
            },
            (failure: unknown) => {
                if (!ended.signal.aborted && !onRefused(failure)) {
                    setRead({ of: metric });
                }
            },
        );
        return () => ended.abort();
    }, [metric, on, onRefused]);
    const comparison = now?.comparison;
    // Saved, published or discarded since the page was read: that is read again before anything of it is shown.
    const newer = comparison === null || (!!comparison && comparison.revision > (metric.revision ?? 0));
    useEffect(() => {
        if (newer) {
            onStale();
        }
    }, [newer, onStale]);
    return { now, newer };
}

/**
 * The draft of a metric, for its owner: its figure beside that of what is
 * published, what it changes, and publishing or discarding it. All of it is of
 * one comparison, which goes back with their choice (`DraftComparison.of`), and
 * which belongs to one answer about the metric, as its figure does.
 */
function WordedMetricDraft({ metric, draft, alone, busy, onChange, onStale, onRefused }: MetricDraftProps) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards.newer', 'dashboards']);
    const { now, newer } = draft;
    const comparison = now?.comparison;
    const [asking, setAsking] = useState<{ what: DraftChange; of: string }>();
    const { label } = metric;
    const version = metric.draftVersion!;
    /** What is published now, though they may not read it; nothing for a metric never published. */
    const published = metric.unseenVersion ?? (metric.status === 'published' ? metric.version : undefined);
    const first = published === undefined;
    const archived = metric.archivedAt !== undefined;
    const how = useMetricExplain({
        draft: true,
        ready: !!now && !newer,
        at: comparison?.at,
        metric: { ...metric, version, unit: undefined, ...comparison?.draft },
        shown:
            comparison?.draft.figure && 'value' in comparison.draft.figure ? comparison.draft.figure.value : undefined,
        onStale,
        onRefused,
    });
    const asked = asking && comparison?.of === asking.of ? asking.what : undefined;
    const press = async (what: DraftChange) => {
        await onChange(what, comparison!);
        setAsking(undefined);
    };
    const losing = comparison?.losesDashboards ?? [];
    return (
        <section
            aria-labelledby="metric-draft"
            data-slot="metric-draft"
            className="grid gap-4 rounded-xl border bg-muted/50 px-4 py-4 text-sm"
        >
            <div className="grid gap-1">
                <h2 id="metric-draft" className="font-semibold">
                    {first ? t('dashboards.metrics:draft.first') : t('dashboards.metrics:draft.title', { version })}
                </h2>
                <p className="text-muted-foreground">{t('dashboards.metrics:draft.yours')}</p>
            </div>
            {!now || newer ? (
                <div aria-busy="true" className="grid gap-2">
                    <span className="sr-only">{t('dashboards.metrics:draft.loading')}</span>
                    <Skeleton className="h-10 w-40" />
                    <Skeleton className="h-5 w-72 max-w-full" />
                </div>
            ) : !comparison ? (
                <div role="alert" className="flex flex-wrap items-center gap-3">
                    <p>{t('dashboards.metrics:draft.error')}</p>
                    <Button variant="outline" size="sm" className="max-[700px]:min-h-11" onClick={onStale}>
                        {t('dashboards:page.retry')}
                    </Button>
                </div>
            ) : (
                <>
                    <div className="grid gap-1">
                        <Figures {...{ comparison, alone }} level={metric.kind === 'balance'} />
                        {comparison.draft.unit &&
                            how.link(
                                first ? t('dashboards:explain.how') : t('dashboards.metrics:draft.how', { version }),
                            )}
                    </div>
                    {!first && (
                        <div className="grid gap-1">
                            <h3 className="font-medium">{t('dashboards.newer:changes', { version })}</h3>
                            {comparison.changes ? (
                                <VersionChanges changes={comparison.changes} />
                            ) : (
                                <p>{t('dashboards.newer:changes-hidden', { version: published })}</p>
                            )}
                        </div>
                    )}
                    <Problems
                        heading={t('dashboards.metrics:draft.cant')}
                        problems={comparison.problems}
                        label={comparison.draft.label}
                    />
                    {archived && <p>{t('dashboards.metrics:draft.archived')}</p>}
                    {/* What it would change for those who use the published version can't be shown them. */}
                    {!comparison.changes && !first && !archived && (
                        <p>{t('dashboards.metrics:draft.with-dashboard')}</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                        {!archived && (first || comparison.changes) && (
                            <Button
                                className="max-[700px]:min-h-11"
                                disabled={busy || comparison.problems.length > 0}
                                onClick={() => setAsking({ what: 'publish', of: comparison.of })}
                            >
                                {t('dashboards.metrics:draft.publish')}
                            </Button>
                        )}
                        <Button
                            variant="outline"
                            className="max-[700px]:min-h-11"
                            disabled={busy}
                            onClick={() => setAsking({ what: 'discard', of: comparison.of })}
                        >
                            {t('dashboards.metrics:draft.discard')}
                        </Button>
                    </div>
                </>
            )}
            {how.panel}
            {asked === 'publish' && (
                <ConfirmDelete
                    slot="metric-publish"
                    variant="default"
                    title={
                        first
                            ? t('dashboards.metrics:publish.first', { label })
                            : t('dashboards.metrics:publish.title', { label, version })
                    }
                    action={t('dashboards.metrics:publish.action')}
                    onClose={() => setAsking(undefined)}
                    onConfirm={() => press('publish')}
                >
                    {[
                        t('dashboards.metrics:publish.line'),
                        ...(first ? [] : [t('dashboards.metrics:publish.dashboards')]),
                        t('dashboards.metrics:publish.stays'),
                    ].join(' ')}
                </ConfirmDelete>
            )}
            {asked === 'discard' && (
                <ConfirmDelete
                    slot="metric-discard"
                    title={
                        first
                            ? t('dashboards.metrics:discard.first', { label })
                            : t('dashboards.metrics:discard.title', { label, version })
                    }
                    action={t('dashboards.metrics:discard.action')}
                    onClose={() => setAsking(undefined)}
                    onConfirm={() => press('discard')}
                    field={
                        losing.length > 0 && (
                            <div className="grid gap-1 text-sm [overflow-wrap:anywhere]">
                                <p>{t('dashboards.metrics:discard.dashboards')}</p>
                                <ul className="grid list-disc gap-1 pl-5">
                                    {losing.map(({ id, title }) => (
                                        <li key={id}>{title}</li>
                                    ))}
                                </ul>
                            </div>
                        )
                    }
                >
                    {first
                        ? t('dashboards.metrics:discard.all')
                        : t('dashboards.metrics:discard.line', { version: published })}
                </ConfirmDelete>
            )}
        </section>
    );
}

export const MetricDraft = onDemand(['dashboards.newer'], WordedMetricDraft);

/** The draft's figure; and, where the owner can read what is published, that one before it and how far they are apart. */
function Figures({
    comparison,
    alone,
    level,
}: {
    comparison: DraftComparison;
    /** The published figure stands above, with its dates: only the draft's is said, and how far they are apart. */
    alone: boolean;
    level: boolean;
}) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards.newer', 'dashboards']);
    const said = useRangeWords();
    const difference = useDifference();
    const { draft, published, range, unsteady } = comparison;
    const columnOf = ({ unit }: DraftSide) => unit && unitColumn(unit);
    const valueOf = ({ figure }: DraftSide) => (figure && 'value' in figure ? figure.value : null);
    const textOf = (side: DraftSide) => {
        const { figure } = side;
        if (!figure || 'failed' in figure) {
            return t('dashboards.newer:failed');
        }
        return figure.value === null
            ? t(`dashboards:explain.empty.${figure.empty ?? 'unknown'}`)
            : formatFigure(figure.value, columnOf(side));
    };
    const sides = published && !alone ? [published, draft] : [draft];
    return (
        <div className="grid gap-1">
            <dl className="flex flex-wrap gap-x-8 gap-y-3">
                {sides.map((side) => (
                    <div key={side.version}>
                        <dt className={published ? 'text-muted-foreground' : 'sr-only'}>
                            {published ? t('dashboards.newer:version', { version: side.version }) : draft.label}
                        </dt>
                        <dd className="flex flex-wrap items-center gap-3 text-2xl font-semibold tabular-nums">
                            {textOf(side)}
                            {!published && side.unit && <Basis unit={side.unit} />}
                        </dd>
                    </div>
                ))}
                {published && !unsteady && (
                    <div>
                        <dt className="text-muted-foreground">{t('dashboards.newer:difference')}</dt>
                        <dd className="text-2xl font-semibold tabular-nums">
                            {difference([valueOf(published), columnOf(published)], [valueOf(draft), columnOf(draft)])}
                        </dd>
                    </div>
                )}
            </dl>
            {!alone && (
                <p className="text-muted-foreground">
                    {level && !range
                        ? t('dashboards.metrics:now')
                        : range &&
                          t('dashboards.metrics:dates', {
                              dates: said(datesText(METRIC_RANGE)),
                              days: daysText(range.from, range.to),
                          })}
                </p>
            )}
            {unsteady && <p>{t('dashboards.newer:unsteady')}</p>}
        </div>
    );
}

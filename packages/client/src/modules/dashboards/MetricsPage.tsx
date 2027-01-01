import { Search } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import { useRangeWords } from '@socio/plugin-ui/blocks';
import { formatFigure } from '@socio/shared/dashboards/blocks';
import { unitColumn } from '@socio/shared/dashboards/explain-lines';
import { datesText } from '@socio/shared/dashboards/range-lines';
import { METRIC_API_LIMITS, type MetricListItem } from '@socio/shared/metrics/api';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';

import { DashboardsNav, metricPath } from './DashboardsNav';
import { FigureReads, useListedFigure } from './metric-figure';
import { useMetricPages } from './metric-pages';
import { METRIC_RANGE } from './metric-range';
import { MetricsGoneList, useMetricsGone } from './MetricDataGone';
import { AskForMetric, NoMetrics } from './MetricList';
import './add-block.css';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * `/dashboards/metrics`: the metrics the person sees, in use or archived.
 * The list doesn't wait for figures: each is asked for once its row is on
 * the screen.
 */
export function MetricsPage() {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards.add', 'dashboards']);
    const errorText = useErrorText(['metrics', 'dataspace']);
    const said = useRangeWords();
    const [params, setParams] = useSearchParams();
    const archived = params.has('archived');
    const [typed, setTyped] = useState('');
    // Not as for a dashboard (`pick`): that checks each one's unit first, which takes long with many.
    const { words, found, current, failure, retry, more } = useMetricPages(typed, {
        sort: 'label',
        ...(archived ? { archived: 'true' } : {}),
    });
    const reads = useRef<FigureReads>(undefined);
    reads.current ??= new FigureReads();
    const gone = useMetricsGone(archived, typed);
    const goneCount = gone.shown?.length ?? 0;
    const none = current && found && !found.words && !found.metrics.length;
    return (
        <WorkspacePage
            slot="metrics-page"
            module={MODULE_IDS.dashboards}
            title={t('dashboards:nav.metrics')}
            description={t('dashboards.metrics:list.subtitle')}
            // Without any, the page's middle asks.
            actions={!(none && !archived && !goneCount) && <AskForMetric />}
            measure="reading"
        >
            <DashboardsNav />
            <div className="add-block-list">
                <div className="flex flex-wrap items-center gap-2">
                    <label className="relative min-w-0 flex-1 basis-60 text-muted-foreground">
                        <Search
                            aria-hidden="true"
                            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
                        />
                        <Input
                            type="search"
                            aria-label={t('dashboards.add:find')}
                            placeholder={t('dashboards.add:find')}
                            className="pl-9 text-foreground max-[700px]:h-11"
                            maxLength={METRIC_API_LIMITS.words}
                            value={typed}
                            onChange={(event) => setTyped(event.target.value)}
                        />
                    </label>
                    <div role="group" aria-label={t('dashboards.metrics:list.which')} className="flex gap-1">
                        {([false, true] as const).map((which) => (
                            <Button
                                key={String(which)}
                                variant={which === archived ? 'secondary' : 'ghost'}
                                className="max-[700px]:h-11"
                                aria-pressed={which === archived}
                                onClick={() => setParams(which ? { archived: '' } : {}, { replace: true })}
                            >
                                {t(which ? 'dashboards.metrics:list.archived' : 'dashboards.metrics:list.in-use')}
                            </Button>
                        ))}
                    </div>
                </div>
                <p role="status" className="sr-only">
                    {words && found && current
                        ? t(found.next ? 'dashboards.add:found-more' : 'dashboards.add:found', {
                              count: found.metrics.length + goneCount,
                          })
                        : ''}
                </p>
                {failure ? (
                    <div role="alert" className="grid justify-items-start gap-2 text-sm">
                        <p className="text-destructive">{errorText(failure, t('dashboards.add:error'))}</p>
                        <Button variant="outline" size="sm" onClick={retry}>
                            {t('dashboards:page.retry')}
                        </Button>
                    </div>
                ) : !found || (!found.metrics.length && (!current || (!gone.shown && !gone.failed))) ? (
                    <div aria-busy="true" className="grid gap-4">
                        <span className="sr-only">{t('dashboards.add:loading')}</span>
                        <Skeleton className="h-14" />
                        <Skeleton className="h-14" />
                        <Skeleton className="h-14" />
                    </div>
                ) : !found.metrics.length && goneCount ? null : none && !archived ? (
                    <NoMetrics />
                ) : !found.metrics.length ? (
                    <p className="text-sm text-muted-foreground">
                        {t(none ? 'dashboards.metrics:list.none-archived' : 'dashboards.add:no-match')}
                    </p>
                ) : (
                    <>
                        <p className="add-block-dates">
                            {t('dashboards.add:figures', { dates: said(datesText(METRIC_RANGE)) })}
                        </p>
                        <ul aria-busy={!current}>
                            {found.metrics.map((metric) => (
                                <MetricRow key={metric.metric} metric={metric} reads={reads.current!} />
                            ))}
                        </ul>
                        {found.next && (
                            <Button
                                variant="outline"
                                className="justify-self-start max-[700px]:min-h-11"
                                disabled={!current}
                                onClick={more}
                            >
                                {t('dashboards.add:more')}
                            </Button>
                        )}
                    </>
                )}
                <MetricsGoneList gone={gone} />
            </div>
        </WorkspacePage>
    );
}

function MetricRow({ metric: listed, reads }: { metric: MetricListItem; reads: FigureReads }) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards.add', 'dashboards']);
    const me = useShell().workspace.user.id;
    const { row, figure } = useListedFigure(reads, listed, listed.version, METRIC_RANGE, undefined);
    const answer = typeof figure === 'object' ? figure : undefined;
    // A draft may have been saved again since it was listed: its figure comes with its words.
    const metric = answer?.metric ?? listed;
    const changed = figure === 'unit-changed';
    const basis = metric.unit.unit === 'money' ? metric.unit.basis : undefined;
    const notes = [
        changed &&
            t(metric.ownerUserId === me ? 'dashboards.add:row.unit-changed-own' : 'dashboards.add:row.unit-changed'),
        answer?.value === null && t(`dashboards:explain.empty.${answer.empty ?? 'unknown'}`),
        listed.canTakeOver && t('dashboards.metrics:list.no-owner'),
        metric.status === 'published' &&
            metric.draftVersion !== undefined &&
            t('dashboards.metrics:draft-waiting', { version: metric.draftVersion }),
    ].filter((note) => typeof note === 'string');
    return (
        <li ref={row}>
            <Link to={metricPath(metric.metric)} className="add-block-metric">
                <span className="add-block-name">
                    {metric.label}
                    {basis && <Badge variant="secondary">{t(`dashboards:explain.basis.${basis}`)}</Badge>}
                    {metric.status === 'draft' && <Badge variant="outline">{t('dashboards:list.draft')}</Badge>}
                </span>
                {typeof answer?.value === 'number' && (
                    <span className="add-block-value">
                        {formatFigure(answer.value, unitColumn(metric.unit))}
                        {metric.kind === 'balance' && <small>{t('dashboards.add:row.now')}</small>}
                    </span>
                )}
                {!changed && figure === 'waiting' && <Skeleton aria-hidden="true" className="h-5 w-16" />}
                <span className="add-block-meaning">{metric.meaning}</span>
                {notes.map((note) => (
                    <span key={note} className="add-block-note">
                        {note}
                    </span>
                ))}
            </Link>
        </li>
    );
}

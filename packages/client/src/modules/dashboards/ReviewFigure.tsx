import { useEffect, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { useNoteWords, useRangeWords } from '@socio/plugin-ui/blocks';
import type { ReviewedMetric } from '@socio/shared/dashboards/api';
import { formatFigure } from '@socio/shared/dashboards/blocks';
import { unitColumn } from '@socio/shared/dashboards/explain-lines';
import { datesText } from '@socio/shared/dashboards/range-lines';
import { missingAmounts } from '@socio/shared/dashboards/recorded-notes';
import { daysText } from '@socio/shared/locale';
import type { MetricFigure } from '@socio/shared/metrics/api';

import { api, ApiError } from '../../lib/api';

import { METRIC_RANGE } from './metric-range';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * The figure of a metric about to go live, as on its own page: over the last days, or now, with the rows
 * that hold no amount. It belongs to the save looked at: of a later one, `onStale` reads the review again.
 */
export function ReviewFigure({ metric, onStale }: { metric: ReviewedMetric; onStale: () => void }) {
    const { t } = useTranslation(['dashboards']);
    const range = useRangeWords();
    const note = useNoteWords('recorded');
    const [read, setRead] = useState<{ of: ReviewedMetric; figure?: MetricFigure }>();
    const [tries, setTries] = useState(0);
    useEffect(() => {
        const ended = new AbortController();
        const body = { version: metric.version, ...(metric.level ? {} : { range: METRIC_RANGE }) };
        api<MetricFigure>(`/metrics/${encodeURIComponent(metric.metric)}/query`, 'POST', body, ended.signal).then(
            (figure) => {
                if (ended.signal.aborted) {
                    return;
                }
                if ((figure.metric.revision ?? 0) > (metric.saved ?? Infinity)) {
                    onStale();
                } else {
                    setRead({ of: metric, figure });
                }
            },
            (failure: unknown) => {
                if (ended.signal.aborted) {
                    return;
                }
                setRead({ of: metric });
                if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
                    onStale();
                }
            },
        );
        return () => ended.abort();
    }, [metric, onStale, tries]);
    if (read?.of !== metric) {
        return <Skeleton aria-hidden="true" className="h-13 w-40" />;
    }
    const { figure } = read;
    if (!figure) {
        return (
            <div className="flex flex-wrap items-center gap-3">
                <p>{t('dashboards:review.figure.error')}</p>
                <Button
                    variant="outline"
                    size="sm"
                    className="max-[700px]:min-h-11"
                    aria-label={t('dashboards:review.figure.again', { label: metric.label })}
                    onClick={() => {
                        setRead(undefined);
                        setTries((n) => n + 1);
                    }}
                >
                    {t('dashboards:page.retry')}
                </Button>
            </div>
        );
    }
    const { value, empty, missing, amountsUnchecked } = figure;
    const without = missingAmounts(
        { totalsMissing: { [metric.metric]: missing ?? [] } },
        new Map([[metric.metric, metric.label]]),
        () => true,
    );
    return (
        <div data-slot="review-figure" className="grid gap-1">
            {value === null ? (
                <p>{t(`dashboards:explain.empty.${empty ?? 'unknown'}`)}</p>
            ) : (
                <p className="text-2xl font-semibold tabular-nums">
                    {formatFigure(value, unitColumn(figure.metric.unit))}
                </p>
            )}
            <p className="text-xs text-muted-foreground">
                {metric.level
                    ? t('dashboards:review.figure.now')
                    : figure.range
                      ? t('dashboards:review.figure.dates', {
                            dates: range(datesText(METRIC_RANGE)),
                            days: daysText(figure.range.from, figure.range.to),
                        })
                      : range(datesText(METRIC_RANGE))}
            </p>
            {without.map((one) => (
                <p key={one.key}>{note(one)}</p>
            ))}
            {amountsUnchecked && <p>{t('dashboards:explain.unchecked')}</p>}
        </div>
    );
}

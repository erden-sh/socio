import { useTranslation } from '@socio/i18n/react';
import { useNoteWords, useRangeWords } from '@socio/plugin-ui/blocks';
import type { ReviewedMetric } from '@socio/shared/dashboards/api';
import { formatFigure } from '@socio/shared/dashboards/blocks';
import { unitColumn } from '@socio/shared/dashboards/explain-lines';
import { datesText } from '@socio/shared/dashboards/range-lines';
import { missingAmounts } from '@socio/shared/dashboards/recorded-notes';
import { daysText } from '@socio/shared/locale';

import { METRIC_RANGE } from './metric-range';

import { Button } from '@/components/ui/button';

/**
 * The figure of a metric about to go live, as on its own page: over the last days, or now, with the rows
 * that hold no amount. It came with the review, of the same save as its words.
 */
export function ReviewFigure({ metric, onAgain }: { metric: ReviewedMetric; onAgain: () => void }) {
    const { t } = useTranslation(['dashboards']);
    const range = useRangeWords();
    const note = useNoteWords('recorded');
    const { figure, unit } = metric;
    if (!figure || !unit) {
        return null;
    }
    if ('failed' in figure) {
        return (
            <div className="flex flex-wrap items-center gap-3">
                <p>{t('dashboards:review.figure.error')}</p>
                <Button
                    variant="outline"
                    size="sm"
                    className="max-[700px]:min-h-11"
                    aria-label={t('dashboards:review.figure.again', { label: metric.label })}
                    onClick={onAgain}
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
                <p className="text-2xl font-semibold tabular-nums">{formatFigure(value, unitColumn(unit))}</p>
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

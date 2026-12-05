import { useMemo } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { CellValue } from '@socio/shared/data-types';
import type { ViewQueryResult } from '@socio/shared/dataset-view';

import { SeriesChart } from './SeriesChart';

import { useInlinedOrOnDemand } from '@/i18n/on-demand';

/** A cell as a chart value: numbers, and text that is a number. */
export function chartNumber(value: CellValue): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value === 'boolean') {
        return value ? 1 : 0;
    }
    if (typeof value === 'string' && value.trim() !== '') {
        const n = Number(value);
        return Number.isFinite(n) ? n : null;
    }
    return null;
}

/** A cell as an axis label, as a page's dataset view shows it. */
function cellLabel(value: CellValue) {
    if (value === null) {
        return '';
    }
    if (typeof value === 'object') {
        return `BLOB (${Math.floor((value.$blob.length * 3) / 4)} bytes)`;
    }
    return String(value);
}

/**
 * A page's dataset view (D5) drawn as a chart: column `x` along the axis,
 * column `y` (or the first column of numbers) as the one series.
 */
export function DatasetViewChart({
    result,
    kind,
    x,
    y,
    label,
}: {
    result: Pick<ViewQueryResult, 'columns' | 'rows'>;
    kind: 'bar' | 'line';
    x?: string;
    y?: string;
    label: string;
}) {
    const { t } = useTranslation(['charts']);
    const worded = useInlinedOrOnDemand(['charts']);
    const { columns, rows } = result;
    const xi = x ? columns.indexOf(x) : 0;
    const yi = y
        ? columns.indexOf(y)
        : columns.findIndex((_, index) => index !== xi && rows.some((row) => chartNumber(row[index]) !== null));
    const points = useMemo(
        () =>
            xi < 0 || yi < 0
                ? []
                : rows.map((row) => ({
                      label: cellLabel(row[xi]),
                      value: chartNumber(row[yi]),
                  })),
        [rows, xi, yi],
    );
    if (xi < 0 || yi < 0 || !points.some((point) => point.value !== null)) {
        return worded ? (
            <p className="dataset-view-state" data-state="error" role="alert">
                {xi < 0
                    ? t('charts:view.no-x', { column: x ?? '', columns: columns.join(', ') })
                    : yi < 0
                      ? y
                          ? t('charts:view.no-y', { column: y, columns: columns.join(', ') })
                          : t('charts:view.no-numbers', { columns: columns.join(', ') })
                      : t('charts:view.not-numbers', { column: columns[yi] ?? '' })}
            </p>
        ) : null;
    }
    return <SeriesChart points={points} kind={kind} label={label} xName={columns[xi]!} yName={columns[yi]!} />;
}

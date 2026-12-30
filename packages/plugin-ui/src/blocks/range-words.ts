import { useTranslation } from '@socio/i18n/react';
import type { Dates } from '@socio/shared/dashboards/range';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';
import { dateTimeFormat } from '@socio/shared/locale';

const days = dateTimeFormat({ dateStyle: 'medium', timeZone: 'UTC' });

/** Two days as one stretch: "Nov 30 – Dec 29, 2026". */
export const daysText = (from: string, to: string) =>
    days.formatRange(Date.parse(`${from}T00:00:00Z`), Date.parse(`${to}T00:00:00Z`));

/** A window's name: on its own ("Last 30 days") or within a sentence ("the last 30 days"). */
export function useRangeWords() {
    const { t } = useTranslation(['dashboards']);
    const words = (within: 'range' | 'dates', window: QueryWindow): string => {
        if (typeof window === 'string') {
            return t(`dashboards:${within}.${window}` as never);
        }
        return 'between' in window
            ? daysText(...window.between)
            : t(`dashboards:${within}.last-${window.last_n.unit}` as never, { count: window.last_n.count });
    };
    return {
        name: (window: QueryWindow) => words('range', window),
        within: (dates: Exclude<Dates, 'range'>) =>
            dates === 'all' || dates === 'own' ? t(`dashboards:dates.${dates}`) : words('dates', dates),
    };
}

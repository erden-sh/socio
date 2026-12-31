import { useTranslation } from '@socio/i18n/react';
import { change, formatFigure, type FigureColumn } from '@socio/shared/dashboards/blocks';

/** A figure, and what it is in. */
type Figure = [value: number | null, column: FigureColumn | undefined];

/** How far one figure is from another, in words: a dash where that says nothing. */
export function useDifference(): (from: Figure, to: Figure) => string {
    const { t } = useTranslation(['dashboards.newer']);
    return ([was, before], [is, unit]) => {
        // Dollars from euros, cents from dollars, or a share from an amount, is no difference.
        const alike =
            before?.kind === unit?.kind &&
            before?.currency === unit?.currency &&
            !!before?.minorUnits === !!unit?.minorUnits;
        const moved = alike ? change(is, was) : null;
        if (!moved) {
            return '–';
        }
        const amount = Math.abs(moved.difference);
        const sign = moved.difference > 0 ? '+' : '−';
        return amount === 0
            ? t('dashboards.newer:same')
            : unit?.kind === 'percent'
              ? t('dashboards.newer:points', { sign, value: amount * 100 })
              : `${sign}${formatFigure(amount, unit)}`;
    };
}

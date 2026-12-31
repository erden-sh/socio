import { useTranslation } from '@socio/i18n/react';
import { sameFigure } from '@socio/shared/dashboards/explain-words';
import {
    type CountChange,
    type CountChanges,
    figureStep,
    type FigureStep,
    type NewerFigure,
} from '@socio/shared/dashboards/recount';
import type { SpecCell } from '@socio/shared/dataset-query/result';
import { currencyName, listFormat } from '@socio/shared/locale';

/**
 * What a newer version counts otherwise, as the rest of a sentence. `now`: of
 * the newer one ("also leaves out “Gift cards”"); `still`: of what shows the
 * earlier one ("still counts “Gift cards”"). Nothing when all there is to say
 * is that it counts otherwise.
 */
export function useRecountWords(): (told: CountChanges | undefined, of: 'now' | 'still') => string | undefined {
    const { t } = useTranslation(['blocks']);
    const quoted = (names: string[]) => names.map((name) => t('blocks:recount.quoted', { name }));
    const said = (change: CountChange, of: 'now' | 'still'): string => {
        switch (change.what) {
            case 'leaves_out':
                return t(`blocks:recount.${of}.leaves-out.${change.how}`, { names: quoted(change.names) });
            case 'date':
                return change.from && change.to
                    ? t(`blocks:recount.${of}.date`, { from: change.from, to: change.to })
                    : t(`blocks:recount.${of}.date-unnamed`);
            case 'verified':
                return t(`blocks:recount.${of}.verified.${change.how}`);
            case 'table':
                return t(`blocks:recount.${of}.table`);
            case 'currency':
                return t(`blocks:recount.${of}.currency`, {
                    from: currencyName(change.from),
                    to: currencyName(change.to),
                });
            case 'part':
                return t(`blocks:recount.${of}.part`, { names: quoted(change.names) });
            // One a later server knows, too.
            default:
                return t(`blocks:recount.${of}.other`);
        }
    };
    return (told, of) => {
        if (!told?.changes.length || (of === 'now' && told.changes.every(({ what }) => what === 'other'))) {
            return undefined;
        }
        const parts = told.changes.map((change) => said(change, of));
        return listFormat({ type: 'conjunction' }).format([
            ...parts,
            ...(told.more ? [t(`blocks:recount.${of}.more`, { count: told.more })] : []),
        ]);
    };
}

/**
 * What a figure comes to the newer way, as a sentence of its own beside what
 * is shown ("For these dates it comes to $900, which is $100 less."), and
 * nothing where the page shows another figure than the one it was worked out
 * beside, or its words are for another way than the one `since` then.
 * `useEarlierFigure`: what it comes to the earlier way, beside the newer one.
 */
export function useNewerFigure(): (
    figure: NewerFigure | undefined,
    since: number | undefined,
    shown?: SpecCell,
) => string | undefined {
    const { t } = useTranslation(['blocks']);
    return (figure, since, shown) => {
        if (
            !figure ||
            figure.since !== since ||
            (shown !== undefined && !sameFigure(shown, figure.from.value, figure.from.unit))
        ) {
            return undefined;
        }
        const step = figureStep(figure.from, figure.to);
        const over = figure.level ? 'now' : 'dates';
        if (step.is === 'less' || step.is === 'more') {
            return t(`blocks:recount.figure.${over}.${step.is}`, {
                value: step.value,
                difference: step.difference ?? t('blocks:recount.figure.points', { count: step.points! }),
            });
        }
        return t(`blocks:recount.figure.${over}.${step.is}`, { value: 'value' in step ? step.value : '' });
    };
}

export function useEarlierFigure(): (figure: Omit<NewerFigure, 'since'>) => string {
    const { t } = useTranslation(['blocks']);
    return (figure) => {
        // The other way around: the page shows the newer one.
        const step: FigureStep = figureStep(figure.to, figure.from);
        const said = step.is === 'same' || step.is === 'almost' ? step.is : 'other';
        return t(`blocks:recount.earlier.${figure.level ? 'now' : 'dates'}.${said}`, {
            value: 'value' in step ? step.value : '',
        });
    };
}

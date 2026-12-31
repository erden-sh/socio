import { ChevronRight, Info } from 'lucide-react';

import { useTranslation } from '@socio/i18n/react';
import type { SpecRow } from '@socio/shared/dataset-query/result';

import { Named } from './Named';

/**
 * Asks how the figures of one row are worked out: a table's row or a chart's
 * column, by its `title` ("Nov 2026"). `column`: the one figure pointed at.
 */
export type ExplainRow = (row: SpecRow, title: string, from: HTMLElement | SVGElement, column?: string) => void;

/** Whether a row stands for one place: not for several values together. */
export const explainable = (row: SpecRow | undefined): row is SpecRow => !!row && !row.other;

/**
 * Asks how a card's figure is worked out. The sign is that of `MeaningButton`, which others have in its place: two people
 * at one dashboard see the same. It is always there, small and quiet, and says its name to the pointer
 * and the keyboard; on touch it takes a tap anywhere in 44 px around it (blocks.css).
 */
export function ExplainButton({ label, onOpen }: { label: string; onOpen: (from: HTMLElement) => void }) {
    const { t } = useTranslation(['blocks']);
    return (
        <Named name={t('blocks:explain.title')}>
            <button
                type="button"
                className="block-explain"
                aria-haspopup="dialog"
                aria-label={t('blocks:explain.name', { label })}
                onClick={(event) => onOpen(event.currentTarget)}
            >
                <Info aria-hidden="true" />
            </button>
        </Named>
    );
}

/**
 * The last cell of a table's row, where its rows can be asked about: a plain arrow, as the card has the sign of what
 * it opens, or nothing for a row that can't. With a mouse it shows on the row pointed at.
 */
export function ExplainCell({ label, onOpen }: { label?: string; onOpen?: (from: HTMLElement) => void }) {
    const { t } = useTranslation(['blocks']);
    return (
        <td className="row-explain">
            {label !== undefined && onOpen && (
                <button
                    type="button"
                    className="block-explain"
                    aria-haspopup="dialog"
                    aria-label={t('blocks:explain.name', { label })}
                    title={t('blocks:explain.title')}
                    onClick={(event) => onOpen(event.currentTarget)}
                >
                    <ChevronRight aria-hidden="true" />
                </button>
            )}
        </td>
    );
}

/** The heading over those cells, which only a screen reader needs. */
export function ExplainHead() {
    const { t } = useTranslation(['blocks']);
    return (
        <th scope="col" className="row-explain">
            <span className="sr-only">{t('blocks:explain.title')}</span>
        </th>
    );
}

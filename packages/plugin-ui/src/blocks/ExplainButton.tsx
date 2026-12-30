import { Calculator } from 'lucide-react';

import { useTranslation } from '@socio/i18n/react';
import type { SpecRow } from '@socio/shared/dataset-query/result';

/**
 * Asks how the figures of one row are worked out: a table's row or a chart's
 * column, by its `title` ("Nov 2026"). `column`: the one figure pointed at.
 */
export type ExplainRow = (row: SpecRow, title: string, from: HTMLElement | SVGElement, column?: string) => void;

/** Whether a row stands for one place: not for several values together. */
export const explainable = (row: SpecRow | undefined): row is SpecRow => !!row && !row.other;

/**
 * Asks how a card's figure is worked out. With a mouse it shows while the
 * pointer is on the card, or once the keyboard reaches it; on touch it is
 * always there, small, and takes a tap anywhere in 44 px around it (blocks.css).
 */
export function ExplainButton({ label, onOpen }: { label: string; onOpen: (from: HTMLElement) => void }) {
    const { t } = useTranslation(['blocks']);
    return (
        <button
            type="button"
            className="block-explain"
            aria-haspopup="dialog"
            aria-label={t('blocks:explain.name', { label })}
            title={t('blocks:explain.title')}
            onClick={(event) => onOpen(event.currentTarget)}
        >
            <Calculator aria-hidden="true" />
        </button>
    );
}

/** The last cell of a table's row, where its rows can be asked about: the button, or nothing for a row that can't. */
export function ExplainCell({ label, onOpen }: { label?: string; onOpen?: (from: HTMLElement) => void }) {
    return <td className="row-explain">{label !== undefined && onOpen && <ExplainButton {...{ label, onOpen }} />}</td>;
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

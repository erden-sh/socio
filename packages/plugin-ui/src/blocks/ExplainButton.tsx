import { Calculator } from 'lucide-react';

import { useTranslation } from '@socio/i18n/react';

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

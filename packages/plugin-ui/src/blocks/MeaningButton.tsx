import { Info } from 'lucide-react';
import { useId } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { FigureMeaning } from '@socio/shared/dashboards/api';
import { formatDayOf } from '@socio/shared/dashboards/blocks';

import { KindOfMoney } from './KindOfMoney';
import { Named } from './Named';
import { useRecountWords } from './recount-words';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

/** A figure as its block calls it, and what it means. */
export type SaidMeaning = FigureMeaning & { label: string };

/**
 * Says what a card's figures mean and who defined them, in a small box over the card. It stands where
 * `ExplainButton` does, for people who aren't shown how a figure is worked out.
 */
export function MeaningButton({ label, meanings }: { label: string; meanings: readonly SaidMeaning[] }) {
    const { t } = useTranslation(['blocks']);
    const text = useId();
    const name = t('blocks:meaning.name', { label });
    return (
        <Popover>
            <Named name={t('blocks:meaning.title')}>
                <PopoverTrigger asChild>
                    <button type="button" className="block-explain" aria-label={name}>
                        <Info aria-hidden="true" />
                    </button>
                </PopoverTrigger>
            </Named>
            <PopoverContent
                align="end"
                collisionPadding={16}
                // Read out as the box opens: nothing in it takes the focus.
                aria-describedby={text}
                aria-label={name}
                className="w-72 max-w-[calc(100vw-2rem)] text-sm"
            >
                <div id={text} className="grid gap-3">
                    {meanings.map((said) => (
                        <div
                            key={`${said.label} ${said.meaning}`}
                            data-slot="figure-meaning"
                            className="grid gap-1 wrap-anywhere"
                        >
                            <p className="font-medium">{said.label}</p>
                            <p>{said.meaning}</p>
                            {said.basis && <KindOfMoney basis={said.basis} />}
                            {said.recounted && (
                                <p>
                                    <Recounted {...said.recounted} />
                                </p>
                            )}
                            {said.owner && (
                                <p className="text-xs text-muted-foreground">
                                    {t('blocks:meaning.owner', { name: said.owner })}
                                </p>
                            )}
                        </div>
                    ))}
                </div>
            </PopoverContent>
        </Popover>
    );
}

/** That it is counted in a new way elsewhere, what that does otherwise where there are words for it, and that this stays. */
function Recounted({ at, by, changes }: NonNullable<FigureMeaning['recounted']>) {
    const { t } = useTranslation(['blocks']);
    const what = useRecountWords()(changes, 'now');
    const day = formatDayOf(at);
    if (what === undefined) {
        return by ? t('blocks:meaning.recounted', { day, name: by }) : t('blocks:meaning.recounted-unnamed', { day });
    }
    return (
        <>
            {by
                ? t('blocks:meaning.recounted-how', { day, name: by, changes: what })
                : t('blocks:meaning.recounted-how-unnamed', { day, changes: what })}{' '}
            {t('blocks:meaning.recounted-stays')}
        </>
    );
}

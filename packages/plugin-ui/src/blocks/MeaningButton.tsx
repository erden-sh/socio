import { Info } from 'lucide-react';
import { useId } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { FigureMeaning } from '@socio/shared/dashboards/api';
import { formatDayOf } from '@socio/shared/dashboards/blocks';
import type { NewerFigure } from '@socio/shared/dashboards/recount';
import type { SpecCell } from '@socio/shared/dataset-query/result';

import { KindOfMoney } from './KindOfMoney';
import { Named } from './Named';
import { useNewerFigure, useRecountWords } from './recount-words';
import { useAskedFigure } from './use-asked-figure';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

/** A figure as its block calls it, and what it means. */
export type SaidMeaning = FigureMeaning & {
    label: string;
    metric: string;
    /** What the block shows of it over all, where it does. */
    shown?: SpecCell;
};
/** Asks what a metric's figure comes to the newer way; nothing where there is none to say. */
export interface AskNewer {
    /** What the block shows, and of when: what was answered beside another is dropped. */
    beside: string;
    ask: (metric: string, signal: AbortSignal) => Promise<NewerFigure | undefined>;
}

/**
 * Says what a card's figures mean and who defined them, in a small box over the card. It stands where
 * `ExplainButton` does, for people who aren't shown how a figure is worked out.
 */
export function MeaningButton({
    label,
    meanings,
    askNewer,
    askWho,
}: {
    label: string;
    meanings: readonly SaidMeaning[];
    askNewer?: AskNewer | undefined;
    /** Whom to ask that the dashboard be changed, by name. */
    askWho?: string | undefined;
}) {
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
                                    <Recounted
                                        {...said.recounted}
                                        of={said}
                                        askNewer={askNewer}
                                        askWho={said.recounted.stays ? undefined : askWho}
                                    />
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
function Recounted({
    at,
    by,
    changes,
    of,
    askNewer,
    askWho,
}: NonNullable<FigureMeaning['recounted']> & {
    of: SaidMeaning;
    askNewer: AskNewer | undefined;
    askWho: string | undefined;
}) {
    const { t } = useTranslation(['blocks']);
    // Drawn only while the box is open: nothing is asked for before.
    const newer = useAskedFigure(askNewer && JSON.stringify([of.metric, at, askNewer.beside]), (signal) =>
        askNewer!.ask(of.metric, signal),
    );
    const comes = useNewerFigure()(newer, at, of.shown);
    const what = useRecountWords()(changes, 'now');
    const day = formatDayOf(at);
    if (what === undefined && comes === undefined && askWho === undefined) {
        return by ? t('blocks:meaning.recounted', { day, name: by }) : t('blocks:meaning.recounted-unnamed', { day });
    }
    const start =
        what === undefined
            ? by
                ? t('blocks:meaning.recounted-new', { day, name: by })
                : t('blocks:meaning.recounted-new-unnamed', { day })
            : by
              ? t('blocks:meaning.recounted-how', { day, name: by, changes: what })
              : t('blocks:meaning.recounted-how-unnamed', { day, changes: what });
    return [
        start,
        ...(comes ? [comes] : []),
        askWho === undefined
            ? t('blocks:meaning.recounted-stays')
            : t('blocks:meaning.recounted-ask', { name: askWho }),
    ].join(' ');
}

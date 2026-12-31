import { useTranslation } from '@socio/i18n/react';
import type { ExplainedFigure, ExplainedRead } from '@socio/shared/dashboards/explain';
import {
    recordedPartText,
    recordedTexts,
    recordedZoneTexts,
    type ExplainText,
} from '@socio/shared/dashboards/explain-words';

/** Puts what the panel says beside its arithmetic (`explain-words.ts`) into words. */
export function useExplainWords(): (text: ExplainText) => string {
    const { t } = useTranslation(['dashboards', 'blocks']);
    const said = ({ key, values = {} }: ExplainText): string => {
        const word = (value: string | number | ExplainText) => (typeof value === 'object' ? said(value) : value);
        const filled = Object.entries(values).map(([name, value]) => [
            name,
            Array.isArray(value) ? value.map(word) : word(value),
        ]);
        return String(t(key as never, Object.fromEntries(filled) as never));
    };
    return said;
}

/** Under a level's past figure: when it was recorded, the days since that weren't, and whose days they are. */
export function RecordedFigure({ figure }: { figure: ExplainedFigure }) {
    const said = useExplainWords();
    const recorded = recordedTexts(figure);
    return (
        <>
            {recorded.length > 0 && (
                <div className="explain-recorded">
                    {recorded.map((text) => (
                        <p key={text.key}>{said(text)}</p>
                    ))}
                </div>
            )}
            {recordedZoneTexts(figure).map((text) => (
                <p key={text.key} className="block-note" data-slot="block-recorded-zone">
                    {said(text)}
                </p>
            ))}
        </>
    );
}

/** A ratio's part that is a recorded level, in place of its arithmetic, under its name. */
export function RecordedPart({
    figure,
    read,
    split,
}: {
    figure: ExplainedFigure;
    read: ExplainedRead;
    split?: string | undefined;
}) {
    const said = useExplainWords();
    const text = recordedPartText(figure, read, split);
    return text && <p>{said(text)}</p>;
}

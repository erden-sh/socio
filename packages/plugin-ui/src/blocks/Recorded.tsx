import { useTranslation } from '@socio/i18n/react';
import type { NoteText } from '@socio/shared/dashboards/blocks';
import { zoneName, type RecordedText } from '@socio/shared/dashboards/recorded-notes';

type Said = NoteText | RecordedText;

/** A shared note in the reader's words (`blocks:<scope>.<key>`), its parts' first. */
export function useNoteWords(scope: 'chart' | 'recorded'): (note: Said) => string {
    const { t } = useTranslation(['blocks']);
    const said = ({ key, values }: Said): string => {
        const word = (value: string | number | Said) => (typeof value === 'object' ? said(value) : value);
        const filled = Object.entries(values).map(([name, value]) => [
            name,
            Array.isArray(value) ? value.map(word) : word(value),
        ]);
        return String(t(`blocks:${scope}.${key}` as never, Object.fromEntries(filled) as never));
    };
    return said;
}

/** Under a chart or a table: from which days its levels' past figures are, and why some are missing. */
export function RecordedLines({ notes }: { notes: readonly RecordedText[] }) {
    const said = useNoteWords('recorded');
    return notes.map((note) => {
        const words = said(note);
        return (
            <p key={words} className="block-note" data-slot="block-recorded">
                {words}
            </p>
        );
    });
}

/** Under a block whose levels are recorded by another zone's days than its own. */
export function RecordedZone({ timeZone, today }: { timeZone: string; today: string }) {
    const { t } = useTranslation(['blocks']);
    return (
        <p className="block-note" data-slot="block-recorded-zone">
            {t('blocks:recorded.zone', { zone: zoneName(timeZone, today) })}
        </p>
    );
}

/** A figure with the day it is from, or of one it `uses`, small, where that isn't its period's last. */
export function DatedFigure({
    figure,
    day,
    uses,
}: {
    figure: string;
    day: string | undefined;
    uses?: boolean | undefined;
}) {
    const { t } = useTranslation(['blocks']);
    return day ? (
        <>
            {figure} <small className="recorded-day">{uses ? t('blocks:recorded.uses-day', { day }) : day}</small>
        </>
    ) : (
        figure
    );
}

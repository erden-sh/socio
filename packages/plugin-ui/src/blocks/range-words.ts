import { useTranslation } from '@socio/i18n/react';
import type { RangeText } from '@socio/shared/dashboards/range-lines';

/** Puts a date range's lines (`range-lines.ts`) into the reader's words, its parts' first. */
export function useRangeWords(): (text: RangeText) => string {
    const { t } = useTranslation(['dashboards']);
    const said = (text: RangeText): string => {
        if (typeof text === 'string') {
            return text;
        }
        const word = (value: string | number | RangeText) => (typeof value === 'number' ? value : said(value));
        const values = Object.entries(text.values ?? {}).map(([name, value]) => [
            name,
            Array.isArray(value) ? value.map(word) : word(value as string | number | RangeText),
        ]);
        return String(t(text.key as never, Object.fromEntries(values) as never));
    };
    return said;
}

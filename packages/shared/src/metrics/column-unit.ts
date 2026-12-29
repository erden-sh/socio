import { formatCell } from '../dataset-views/format.js';
import { APP_LOCALE } from '../locale.js';

/** What a socio proposes a column holds. */
export interface ColumnUnit {
    kind: 'currency' | 'percent' | 'number';
    /** ISO 4217, for money; else null. */
    currency: string | null;
    /** Money stored in the currency's smallest unit (cents). */
    minorUnits: boolean;
}

/** A made-up number as the column would store it, and as it would read: never one from the data. */
export function unitExample({ kind, currency, minorUnits }: ColumnUnit, locale: string = APP_LOCALE) {
    const stored = kind === 'percent' ? 0.12 : 1250;
    const settings = kind === 'currency' && currency ? { currency, ...(minorUnits ? { minorUnits } : {}) } : {};
    return {
        stored: String(stored),
        shown: formatCell(stored, { kind, fallback: 'number', settings }, { locale, timeZone: 'UTC' }),
    };
}

/**
 * A proposal's request in English, as the socio reads it and as a client
 * without its words shows it. In en-US the words say the same
 * (`approvals.requests:column.*`).
 */
export function columnUnitText(values: ColumnUnit & { dataset: string; table: string; column: string }) {
    const { dataset, table, column, kind, currency } = values;
    const holds = kind === 'currency' ? `money in ${currency}` : kind === 'percent' ? 'a percentage' : 'a plain number';
    const { stored, shown } = unitExample(values);
    return {
        summary: `Say that “${column}” in “${dataset}”, table “${table}”, holds ${holds}`,
        details: [
            `A made-up example: a stored ${stored} would read as ${shown}.`,
            'Figures from this column read differently at once, for everyone who sees them.',
            'You can change it back any time: on the dataset’s page, in the Fields section below the rows.',
        ],
    };
}

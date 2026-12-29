import { formatCell } from '../dataset-views/format.js';
import { APP_LOCALE } from '../locale.js';

/** What a socio proposes a column holds. */
export interface ColumnUnit {
    kind: 'currency' | 'percent' | 'number';
    /** ISO 4217, for money; else null. */
    currency: string | null;
    /** Money stored in the currency's smallest unit (cents). */
    minorUnits: boolean;
    /** The digits after the point someone chose for it, which stay. */
    decimals?: number;
}

const format = (currency: string, currencyDisplay: 'code' | 'name' = 'code') =>
    new Intl.NumberFormat(APP_LOCALE, { style: 'currency', currency, currencyDisplay });

/** The digits a currency's amounts have after the point: 0 has no cents, and 3 has thousandths. */
export const currencyDigits = (currency: string) => format(currency).resolvedOptions().maximumFractionDigits ?? 2;

/** A currency as an amount of it is said in English: "US dollars". */
const currencyName = (currency: string) =>
    format(currency, 'name')
        .formatToParts(2)
        .find((part) => part.type === 'currency')?.value ?? currency;

/** Which sentence says it: a mistake between cents and whole units is a hundred times off, so it says which. */
export function unitSentence({
    kind,
    currency,
    minorUnits,
}: ColumnUnit): 'cents' | 'not-cents' | 'smallest' | 'units' | 'percent' | 'number' {
    if (kind !== 'currency' || !currency) {
        return kind === 'percent' ? 'percent' : 'number';
    }
    const cents = currencyDigits(currency) === 2;
    return minorUnits ? (cents ? 'cents' : 'smallest') : cents ? 'not-cents' : 'units';
}

/** The field settings that say it: what an approval saves, and what its example is written with. */
export const unitSettings = ({ kind, currency, minorUnits, decimals }: ColumnUnit) =>
    kind === 'currency' && currency
        ? { currency, ...(minorUnits ? { minorUnits } : {}), ...(decimals === undefined ? {} : { decimals }) }
        : {};

/** A made-up number as the column would store it, and as it would read: never one from the data. */
export function unitExample({ kind, currency, minorUnits, decimals }: ColumnUnit, locale: string = APP_LOCALE) {
    const stored = kind === 'percent' ? 0.12 : 1250;
    const settings = unitSettings({ kind, currency, minorUnits, ...(decimals === undefined ? {} : { decimals }) });
    return {
        stored: String(stored),
        shown: formatCell(stored, { kind, fallback: 'number', settings }, { locale, timeZone: 'UTC' }),
    };
}

/** What it holds, in English, with how money is stored when that could be mistaken. */
const holds = (unit: ColumnUnit, money: string) =>
    ({
        cents: `${money}, stored in cents`,
        'not-cents': `${money}, not stored in cents`,
        smallest: `${money}, stored in its smallest unit`,
        units: money,
        percent: 'a percentage',
        number: 'a plain number',
    })[unitSentence(unit)];

/** Which of its detail lines says where to change it back. */
export const COLUMN_UNDO_LINE = 2;

/**
 * A proposal's request in English, as the socio reads it and as a client
 * without its words shows it. In en-US the words say the same
 * (`approvals.requests:column.*`).
 */
export function columnUnitText(values: ColumnUnit & { dataset: string; table: string; column: string }) {
    const { dataset, table, column } = values;
    const { stored, shown } = unitExample(values);
    return {
        summary: `Say that “${column}” in “${dataset}”, table “${table}”, holds ${columnUnitHolds(values)}`,
        details: [
            `A made-up example: a stored ${stored} would read as ${shown}.`,
            'Figures from this column read differently at once, for everyone who sees them.',
            'You can change it back any time: on the dataset’s page, in the Fields section below the rows.',
        ],
    };
}

/** What a column someone set holds, in English: "money in USD, stored in cents". */
export const columnUnitHolds = (unit: ColumnUnit) => holds(unit, `money in ${unit.currency}`);

/** What a saved one came to, in English: "“amount” now reads as US dollars, stored in cents." */
export const columnUnitOutcome = (values: ColumnUnit & { column: string }) =>
    `“${values.column}” now reads as ${holds(values, values.currency ? currencyName(values.currency) : '')}.`;

import { numberFormat } from '@socio/shared/locale';

const minutes = numberFormat({ maximumFractionDigits: 0, useGrouping: false });
const twoDigits = numberFormat({ minimumIntegerDigits: 2, maximumFractionDigits: 0, useGrouping: false });

/**
 * A running time as a clock shows it, m:ss ("1:05"), in the page's
 * digits: a call's length, or how long dictation has listened.
 */
export const clock = (seconds: number) =>
    `${minutes.format(Math.floor(seconds / 60))}:${twoDigits.format(seconds % 60)}`;

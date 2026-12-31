import { leavesOf } from './leaves.js';

/**
 * A whole number in a text, with its commas and decimals. Not the digits of an id, which may stand between its
 * dashes (`db_AB-98765-CD12345`), nor of a version.
 */
const NUMBER = /(?<![\w.]|\w-+)(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?(?!\w|-+\w|\.\d)/g;

/**
 * Whether what someone is shown (an answer, or its JSON) has a figure in it, as a number or in a text, in any
 * field: `98765`, `-98765`, "of $98,765.". Not where it is only some digits of a time, another number or an id.
 */
export const hasFigure = (shown: unknown, value: number): boolean =>
    leavesOf(shown).some((leaf) =>
        typeof leaf === 'number'
            ? Math.abs(leaf) === value
            : [...leaf.matchAll(NUMBER)].some(([number]) => Number(number.replaceAll(',', '')) === value),
    );

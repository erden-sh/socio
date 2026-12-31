import { leavesOf } from './leaves.js';

/** What has digits that are no figure: a date, and an id or a word, all of it with its dashes (`db_AB-98765-CD12345`). */
const NOT_A_FIGURE = /(?<![\w-])\d{4}-\d{2}-\d{2}(?![\w-])|[\w-]*[A-Za-z_][\w-]*/g;
/** A whole number with its commas and decimals, also at either end of a range (`260-300`); no part of a version. */
const NUMBER = /(?<![\w.])(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?(?!\w|\.\d)/g;

/**
 * Whether what someone is shown (an answer, or its JSON) has a figure in it, as a number or in a text, in any
 * field: `98765`, `-98765`, "of $98,765.". Not where it is only some digits of a time, another number or an id.
 */
export const hasFigure = (shown: unknown, value: number): boolean =>
    leavesOf(shown).some((leaf) =>
        typeof leaf === 'number'
            ? Math.abs(leaf) === value
            : [...leaf.replace(NOT_A_FIGURE, 'x').matchAll(NUMBER)].some(
                  ([number]) => Number(number.replaceAll(',', '')) === value,
              ),
    );

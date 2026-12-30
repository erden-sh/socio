/**
 * How much room a dashboard's figures need at the reader's text size, so that none is ever broken over
 * two lines ("$29 / 3,2 / 65" reads as other numbers): tiles go one below the other and a table's columns widen until they fit.
 * An estimate, a little generous; what is still too long shrinks (`FIGURE_FITS`).
 */
import { stacksAccessory } from '../ui/type-scale';

/** The space between two tiles (their row's `gap-2`), the narrowest tile (`min-w-36`), and its padding and border on both sides. */
const TILE_GAP = 8;
const TILE_MIN = 144;
const TILE_INSET = 26;

/** A character's width as a share of the font size, in SF Pro's and Roboto's semibold. */
function share(character: string): number {
    if (/[\s.,:;'’!|iljtfI()[\]·-]/.test(character)) {
        return 0.34;
    }
    if (/[%@mwMW—]/.test(character)) {
        return 0.96;
    }
    // Digits and signs, and letters by and large; an ideograph is a square.
    return character.codePointAt(0)! > 0x2e80 ? 1 : 0.64;
}
/** How wide `text` is on one line at `size` points. */
export const textWidth = (text: string, size: number): number =>
    Math.ceil([...text].reduce((sum, character) => sum + share(character), 0) * size);
/** The width under which one of its words would break. */
export const wordWidth = (text: string, size: number): number =>
    Math.max(0, ...text.split(/\s+/).map((word) => textWidth(word, size)));

/**
 * How many lines a name takes in `width`, broken between its words, and inside one only where the word alone
 * is wider. Worked out before it is drawn, so that nothing moves once it is.
 */
export function nameLines(name: string, size: number, width: number): number {
    let [lines, line] = [1, ''];
    for (const word of name.trim().split(/\s+/)) {
        const longer = line === '' ? word : `${line} ${word}`;
        if (textWidth(longer, size) <= width) {
            line = longer;
            continue;
        }
        lines += line === '' ? 0 : 1;
        line = '';
        // What of it fits a line, then the rest on the next.
        for (const character of word) {
            if (line !== '' && textWidth(line + character, size) > width) {
                lines += 1;
                line = '';
            }
            line += character;
        }
    }
    return lines;
}

/** Whether a value is a figure, which stays on one line; words may take more. */
export const isFigure = (text: string): boolean => /\d/.test(text);
/** A figure's text: one line, smaller where the whole width isn't enough, never cut. */
export const FIGURE_FITS = { numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.25 } as const;

/**
 * The narrowest a tile may be, for as many side by side as leave each its value on one line: one below
 * the other from the accessibility text sizes on. Undefined where the tiles' own minimum does already,
 * and before the space is known (0).
 */
export function tileMinWidth(
    available: number,
    values: readonly string[],
    size: number,
    fontScale: number,
): number | '100%' | undefined {
    if (stacksAccessory(fontScale)) {
        return '100%';
    }
    const own = Math.min(values.length, Math.floor((available + TILE_GAP) / (TILE_MIN + TILE_GAP)));
    if (available <= 0 || own <= 1) {
        return undefined;
    }
    const widest = Math.max(...values.map((value) => textWidth(value, size)));
    const each = (across: number) => Math.floor((available - TILE_GAP * (across - 1)) / across);
    let across = own;
    while (across > 1 && each(across) - TILE_INSET < widest) {
        across--;
    }
    return across === own ? undefined : across === 1 ? '100%' : each(across);
}

// A one-time code drawn as boxes, one symbol per box, in groups with a dash between them (the web's
// shadcn/ui InputOTP look, CB-575): the parts with no React Native, so the Node tests read them as
// the app does. `ui/code-boxes.tsx` draws them over one hidden TextInput, which holds the code and
// takes the keys, the system's one-time-code autofill and a paste; the boxes only show it.
//
// - What the field holds is the code as cleaned here: no spaces or dashes, capitals for a code of
//   letters and digits, digits only for a numeric one. So "abcd efgh", "ABCD-EFGH" and "123 456"
//   fill the boxes the same way. Symbols a code never uses are kept, so the screen's own check can
//   say why the code can't be one (sign-in codes' look-alikes).
// - The box after the last symbol is the active one; with every box full, the last.
// - A box's size follows the room it has and the system's text size: the symbols grow with the font
//   scale until the box's width stops them, and the box grows taller with them, so a font scale of
//   2.0 never clips a symbol and the row never runs off the screen.
// - The look is the web's slots (packages/client/src/components/ui/input-otp.tsx): a group's boxes
//   touch, sharing their borders, its outer corners rounded; a minus between the groups.

/** The code's symbols: letters and digits (sign-in codes) or digits only (a confirmation). */
export type CodeSymbols = 'letters' | 'digits';

/** A run of spaces, hyphens and dashes: what people and mail apps put between a code's groups. */
const SEPARATORS = /[\s-‐‑‒–—−]/g;

/** What the field holds for what was typed or pasted: the separators gone, letters in capitals. */
export function cleanCode(text: string, symbols: CodeSymbols): string {
    const bare = text.replace(SEPARATORS, '');
    return symbols === 'digits' ? bare.replace(/\D/g, '') : bare.toUpperCase();
}

/** One box: its symbol (empty when not typed yet) and whether the next key lands in it. */
export interface CodeBox {
    readonly symbol: string;
    readonly active: boolean;
}

/** The boxes for what the field holds, in their groups (e.g. [4, 4] for ABCD-EFGH). */
export function codeBoxes(code: string, groups: readonly number[], focused: boolean): CodeBox[][] {
    const length = codeLength(groups);
    const active = Math.min(code.length, length - 1);
    let at = 0;
    return groups.map((size) =>
        Array.from({ length: size }, () => {
            const index = at++;
            return { symbol: code[index] ?? '', active: focused && index === active };
        }),
    );
}

/** How many symbols the boxes hold. */
export const codeLength = (groups: readonly number[]) => groups.reduce((sum, size) => sum + size, 0);

/** The screen reader's value: the code typed so far, symbol by symbol, and how many are left. */
export function codeBoxesValue(code: string, groups: readonly number[]): string {
    const length = codeLength(groups);
    const typed = Math.min(code.length, length);
    if (typed === 0) {
        return `Empty, ${length} characters`;
    }
    const symbols = code.slice(0, length).split('').join(' ');
    return typed === length ? symbols : `${symbols}, ${length - typed} more`;
}

/** The boxes' sizes, in points, unscaled (the symbol's font size is given already scaled). */
export interface CodeBoxMetrics {
    readonly width: number;
    readonly height: number;
    readonly fontSize: number;
    /** Between a group and the separator (the web's gap-2); a group's boxes touch, as the web's slots do. */
    readonly gap: number;
    /** The separator's width (the web's 24 px minus icon). */
    readonly separator: number;
}

/**
 * A box's widest and its least height: the web's slot is a 36 px square (h-9 w-9), the height of its
 * Input; the app's Field is 44 pt tall at least, so a box is 44 too.
 */
export const BOX_MAX_WIDTH = 44;
export const BOX_MIN_HEIGHT = 44;
const GROUP_GAP = 8;
const SEPARATOR_WIDTH = 24;
/** A symbol at most this share of its box's width, so the widest capital (W, M) still fits. */
const SYMBOL_SHARE = 0.62;

/**
 * Each box's size in a row `room` points wide: every box as wide as the row allows, up to 44; the
 * symbol at `fontSize` (the text style's size times the font scale) unless the box is too narrow for
 * it; the box at least 44 tall and tall enough for the symbol and its padding.
 */
export function codeBoxMetrics(room: number, groups: readonly number[], fontSize: number): CodeBoxMetrics {
    const count = codeLength(groups);
    const separators = Math.max(0, groups.length - 1);
    const between = separators * (SEPARATOR_WIDTH + 2 * GROUP_GAP);
    const width = Math.max(24, Math.min(BOX_MAX_WIDTH, Math.floor((room - between) / count)));
    const symbol = Math.min(fontSize, Math.floor(width * SYMBOL_SHARE * 10) / 10);
    return {
        width,
        height: Math.max(BOX_MIN_HEIGHT, Math.ceil(symbol * 1.5 + 12)),
        fontSize: symbol,
        gap: GROUP_GAP,
        separator: SEPARATOR_WIDTH,
    };
}

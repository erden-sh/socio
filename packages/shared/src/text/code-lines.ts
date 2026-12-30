/** Code as the numbered lines a screen shows, each in its colored pieces. */
import type { JsonToken } from './json-tokens.js';

/** The longest text colored, in characters. A longer one shows plain, to keep a page's pieces few. */
const COLORED = 64 * 1024;

/** Every way a line may end, as the server counts them. */
const LINE_END = /\r\n?|\n/;

/** Tokens a line at a time: one that spans lines, such as a long string, is on each of them. */
export function codeLines(text: string, tokens: (text: string) => JsonToken[]): JsonToken[][] {
    const whole = text.replace(/(?:\r\n?|\n)$/, '');
    const lines: JsonToken[][] = [[]];
    for (const token of whole.length > COLORED ? [{ kind: 'plain' as const, text: whole }] : tokens(whole)) {
        for (const [i, part] of token.text.split(LINE_END).entries()) {
            if (i > 0) {
                lines.push([]);
            }
            if (part) {
                lines.at(-1)!.push({ kind: token.kind, text: part });
            }
        }
    }
    return lines;
}

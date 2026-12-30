/**
 * Turtle as the pieces a screen colors, of the same kinds as JSON's, so both
 * look alike: a name or an address is a `key`, `a`, `@prefix` and a language
 * a `word`, and a comment a `mark`. The pieces joined are the text itself.
 */
import type { JsonToken, JsonTokenKind } from './json-tokens.js';

const KINDS: readonly [kind: JsonTokenKind, piece: string][] = [
    ['space', String.raw`\s+`],
    ['mark', String.raw`#.*|\^\^|\.(?!\d)|[;,()[\]{}]`],
    [
        'string',
        String.raw`"""(?:[^"\\]|\\[^]|"(?!""))*"""|'''(?:[^'\\]|\\[^]|'(?!''))*'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'`,
    ],
    ['word', String.raw`@[A-Za-z]+(?:-[A-Za-z0-9]+)*|(?:a|true|false|PREFIX|BASE)(?![\p{L}\p{N}_:-]|\.[\p{L}\p{N}_])`],
    ['number', String.raw`[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?(?![\p{L}\p{N}_:-])`],
    [
        'key',
        String.raw`<[^<>\s]*>|(?:[\p{L}_][\p{L}\p{N}_-]*(?:\.[\p{L}\p{N}_-]+)*)?:(?:[\p{L}\p{N}_:%-]|\\.|\.(?=[\p{L}\p{N}_:%\\.-]))*`,
    ],
    ['plain', String.raw`[\p{L}\p{N}_]+|[^]`],
];
const PIECES = new RegExp(KINDS.map(([, piece]) => `(${piece})`).join('|'), 'gu');

export function turtleTokens(text: string): JsonToken[] {
    return Array.from(text.matchAll(PIECES), ([piece, ...groups]) => ({
        kind: KINDS[groups.findIndex((group) => group !== undefined)]![0],
        text: piece,
    }));
}

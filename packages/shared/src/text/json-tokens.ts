/**
 * JSON as the pieces a screen colors, web and phone alike. The pieces joined
 * are the text itself: nothing is dropped or changed, also in text that isn't
 * JSON, which comes back plain.
 */
export type JsonTokenKind = 'key' | 'string' | 'number' | 'word' | 'mark' | 'space' | 'plain';
export interface JsonToken {
    kind: JsonTokenKind;
    text: string;
}

const PIECES =
    /("(?:[^"\\]|\\.)*")(?=(\s*:)?)|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false|null)|([{}[\],:])|(\s+)/gy;

export function jsonTokens(text: string): JsonToken[] {
    const tokens: JsonToken[] = [];
    let at = 0;
    while (at < text.length) {
        PIECES.lastIndex = at;
        const found = PIECES.exec(text);
        if (!found) {
            const last = tokens.at(-1);
            if (last?.kind === 'plain') {
                last.text += text[at];
            } else {
                tokens.push({ kind: 'plain', text: text[at]! });
            }
            at += 1;
            continue;
        }
        const [piece, string, colon, number, word, mark] = found;
        const kind = string ? (colon ? 'key' : 'string') : number ? 'number' : word ? 'word' : mark ? 'mark' : 'space';
        tokens.push({ kind, text: piece });
        at += piece.length;
    }
    return tokens;
}

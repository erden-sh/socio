/**
 * A token's shape: ChatGPT's refresh tokens, and any JWT. Only a whole one at the start of a value counts. Their
 * prefix alone turns up in random ids, whose letters are the same: `codex:wAS7uCHrt_AFXEkU` was one.
 */
const REFRESH = /(?<![\w-])rt_[\w-]{20,}/;
const JWT = /(?<![\w-])eyJ[\w-]{8,}\.[\w-]{8,}\./;

/**
 * Which token `text` has in it, by what it is and never its value; undefined without one. `issued`: those a test
 * made, found wherever they stand. Another is told by its shape, in any field.
 */
export function tokenIn(text: string, issued: Iterable<string>): string | undefined {
    if ([...issued].some((token) => text.includes(token))) {
        return 'an issued token';
    }
    return REFRESH.test(text) ? 'a refresh token' : JWT.test(text) ? 'a JWT' : undefined;
}

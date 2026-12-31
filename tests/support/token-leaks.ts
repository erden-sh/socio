import { leavesOf } from './leaves.js';

/**
 * A token's shape: ChatGPT's refresh tokens, and any JWT. Only a whole one at the start of a value counts. Their
 * prefix alone turns up in random ids, whose letters are the same: `codex:wAS7uCHrt_AFXEkU` was one.
 */
const REFRESH = /(?<![\w-])rt_[\w-]{20,}/;
const JWT = /(?<![\w-])eyJ[\w-]{8,}\.[\w-]{8,}\./;

/**
 * Which token is in what someone is shown (an answer, or its JSON), by what it is and never its value; undefined
 * without one. `issued`: those a test made, found wherever they stand. Another is told by its shape, in any field.
 */
export function tokenIn(shown: unknown, issued: Iterable<string>): string | undefined {
    const texts = leavesOf(shown).map(String);
    const has = (one: (text: string) => boolean) => texts.some(one);
    if ([...issued].some((token) => has((text) => text.includes(token)))) {
        return 'an issued token';
    }
    return has((text) => REFRESH.test(text)) ? 'a refresh token' : has((text) => JWT.test(text)) ? 'a JWT' : undefined;
}

import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { fakeJwt } from './fixtures/fake-chatgpt.js';
import { tokenIn } from './support/token-leaks.js';

const refresh = () => `rt_${randomBytes(24).toString('base64url')}`;
/** An answer as the coding accounts give one. */
const answer = (more: object = {}, id = 'codex:wAS7uCHrt_AFXEkU') =>
    JSON.stringify({ accounts: [{ id, label: 'Codex work', status: 'signed-in', ...more }] });

describe('tokenIn', () => {
    it('passes ids with a token’s prefix in them', () => {
        // The id a gate failed on, one that begins with it, and one that begins as a JWT does.
        for (const id of ['codex:wAS7uCHrt_AFXEkU', 'codex:rt_AFXEkUwAS7uCH', 'codex:eyJAFXEkUwAS7uCH']) {
            expect(tokenIn(answer({}, id), [refresh(), fakeJwt({})])).toBeUndefined();
        }
    });

    it.each([
        ['a refresh token', refresh],
        ['a JWT', () => fakeJwt({ exp: 1 })],
    ])('finds %s in any field, whether or not the test made it', (kind, make) => {
        const token = make();
        const leaks = [
            answer({ token }),
            answer({ label: `Signed in with ${token}` }),
            answer({ headers: [`Bearer ${token}`] }),
            answer({ url: `https://example.com/?token=${token}` }),
            answer({}, `codex:${token}`),
            answer({ note: `Signed in:\n${token}` }),
            answer({ note: `Token\t${token}` }),
            answer({ [token]: true }),
            answer({ toJSON: 'a column', token }),
            // An answer's JSON as a text in another, and several answers.
            JSON.stringify({ detail: answer({ note: `\n${token}` }) }),
            [answer(), answer({ note: `\n${token}` })],
        ];
        for (const shown of leaks) {
            expect(tokenIn(shown, [])).toBe(kind);
            expect(tokenIn(shown, [token])).toBe('an issued token');
        }
        // Run into other letters, only its own value tells it.
        expect(tokenIn(answer({ label: `x${token}` }), [token])).toBe('an issued token');
    });
});

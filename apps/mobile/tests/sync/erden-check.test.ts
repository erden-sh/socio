import { describe, expect, it, vi } from 'vitest';

import type { AuthedFetch } from '../../src/net/authed-fetch';
import { checkLine, foundRows } from '../../src/shell/erden';
import { askErden } from '../../src/sync/erden-check';
import { en } from '../helpers/words';

// One check of an Erden project: what is sent, and what each answer says in the web's words.

const ANSWER = { revision: 3, status: 'passed', problems: [], notes: [] };
const answering = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as AuthedFetch;
const said = async (fetch: AuthedFetch) => en(checkLine(await askErden(fetch, 'p1', 3)));

describe('askErden', () => {
    it('asks once about one save, and takes its answer', async () => {
        const fetch = answering(ANSWER);
        expect(await askErden(fetch, 'a/b', 3)).toEqual({ revision: 3, answer: ANSWER });
        expect(vi.mocked(fetch).mock.calls).toEqual([
            ['/api/erden/projects/a%2Fb/check', { method: 'POST', json: { revision: 3 } }],
        ]);
    });

    it('says each result as the web does, and one that took too long never as a fault', async () => {
        expect(await said(answering(ANSWER))).toBe('Erden found nothing wrong.');
        const failed = { ...ANSWER, status: 'failed', problems: [{ message: 'x' }, { message: 'y' }] };
        expect(await said(answering(failed))).toBe('Erden found 2 problems.');
        expect(await said(answering({ ...ANSWER, status: 'unfinished' }))).toMatch(
            /doesn’t mean that anything in it is wrong/,
        );
        expect(await said(answering({ ...ANSWER, status: 'not_checked' }))).toMatch(
            /Erden doesn’t work on this server/,
        );
    });

    it('says why the server refused by the code, and never shows its English', async () => {
        const limit = { error: 'English', code: 'erden.check_limit', params: { max: 4 } };
        expect(await said(answering(limit, 429))).toMatch(/^Too many checks: at most 4 a minute/);
        expect(await said(answering({ error: 'English', code: 'erden.check_busy' }, 429))).toMatch(/^Other checks/);
        const failed = 'Couldn’t check this project. Try again in a moment.';
        for (const body of [{ error: 'English', code: 'erden.newer' }, { error: 'English' }, null]) {
            expect(await said(answering(body, 500))).toBe(failed);
        }
        expect(await said(answering({ ...limit, params: {} }, 429))).toBe(failed);
    });

    it('takes no answer about another save, in another shape, or none at all', async () => {
        const failed = 'Couldn’t check this project. Try again in a moment.';
        for (const body of [
            { ...ANSWER, revision: 2 },
            { ...ANSWER, status: 'new' },
            { ...ANSWER, notes: null },
        ]) {
            expect(await said(answering(body))).toBe(failed);
        }
        const dropped = vi.fn(async () => Promise.reject(new Error('gone'))) as unknown as AuthedFetch;
        expect(await said(dropped)).toBe(failed);
        expect(dropped).toHaveBeenCalledTimes(1);
    });
});

it('says what Erden found and where, one this build has no words for too', () => {
    const rows = foundRows([
        {
            path: '',
            message: 'x',
            code: 'rule_broken',
            params: { name: 'Ada', why: 'At most 90 days.', file: 'shop.ttl', line: 4 },
        },
        { path: '', message: 'secret English', code: 'newer' },
        { path: '', message: 'x', code: 'unknown', params: { message: 'secret English' } },
    ]);
    expect(rows.map(({ words, place }) => [en(words), place])).toEqual([
        ['“Ada” breaks a rule: At most 90 days.', { file: 'shop.ttl', line: 4 }],
        ['Erden found a problem and didn’t say more.', null],
        ['Erden found a problem and didn’t say more.', null],
    ]);
});

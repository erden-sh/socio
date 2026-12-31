/** What tells the rows one figure lacks amounts for from another's (`MissingAmounts.question`). */
import { createHash } from 'node:crypto';

import { expect, it, vi } from 'vitest';

import { canonicalJson } from '@socio/shared/metrics/definition';

import { missingQuestions } from '../src/server/dashboards/missing-questions.js';
import { withoutWorkings } from '../src/server/dashboards/told.js';

const TODAY = '2026-12-10';
const measure = (name: string, more: object = {}) => ({ name, op: 'sum', field: 'cents', ...more });
const asked = (more: object = {}, at: object = {}) =>
    missingQuestions(
        { amounts: { total: 'amounts_1' } },
        {
            source: { dataset: 'd', table: 'payments' },
            measures: [measure('total'), { name: 'rows_1', op: 'count' }],
            time: { field: 'paid_on' },
            window: { between: ['2026-12-04', '2026-12-10'] },
            timeZone: 'UTC',
            ...more,
        } as never,
        { today: TODAY, me: 'u-ada', state: 'v1', ...at },
    );

it('is the same however the same rows are asked for', () => {
    const { total } = asked();
    // Of the measures with amounts alone.
    expect(Object.keys(asked())).toEqual(['total']);
    expect(asked().total).toBe(total);
    // The days as they come out, not how they were chosen; and how the figures are split or sorted says nothing.
    expect(asked({ window: { last_n: { count: 7, unit: 'day' } } }).total).toBe(total);
    expect(asked({ time: { field: 'paid_on', bucket: 'day' }, groupBy: [{ field: 'region' }] }).total).toBe(total);
    // The measure's own name is only the metric's word for it.
    const renamed = missingQuestions(
        { amounts: { other: 'amounts_1' } },
        {
            source: { table: 'payments', dataset: 'd' },
            measures: [measure('other')],
            time: { field: 'paid_on' },
            window: { between: ['2026-12-04', '2026-12-10'] },
            timeZone: 'UTC',
        } as never,
        { today: TODAY, me: 'u-ada', state: 'v1' },
    );
    expect(renamed.other).toBe(total);
});

it('is another for anything that decides which rows they are', () => {
    const where = { field: 'kind', op: 'is', value: 'charge' };
    const all = [
        asked(),
        asked({ source: { dataset: 'd', table: 'refunds' } }),
        asked({ source: { dataset: 'd', table: 'payments', verified: where } }),
        // As another version of the metric may have them.
        asked({ measures: [measure('total', { field: 'tax' })] }),
        asked({ measures: [measure('total', { where })] }),
        asked({ measures: [measure('total', { verified: where })] }),
        asked({ filter: where }),
        asked({ time: { field: 'entered_on' } }),
        asked({ window: { between: ['2026-12-03', '2026-12-10'] } }),
        asked({ timeZone: 'America/New_York' }),
        asked({}, { state: 'v2' }),
        // A block still showing yesterday's answer.
        asked({}, { today: '2026-12-11' }),
    ].map(({ total }) => total);
    expect(new Set(all).size).toBe(all.length);
});

it('is nobody else’s where the data changed while it was read, asked the same twice too', () => {
    const [one, two] = [1, 2].map(() => asked({}, { state: undefined }).total);
    expect([one, two]).toEqual([1, 2].map(() => expect.stringMatching(/^[0-9a-f]{32}$/)));
    expect(two).not.toBe(one);
});

it('takes “me” for the person who asks, wherever a condition has it', () => {
    const mine = { field: 'owner', op: 'is', value: { $me: true } };
    const ada = { field: 'owner', op: 'is', value: 'u-ada' };
    const ways = [
        (when: object) => ({ filter: { all: [when, { field: 'kind', op: 'is', value: 'charge' }] } }),
        (when: object) => ({ measures: [measure('total', { where: when })] }),
        (when: object) => ({ source: { dataset: 'd', table: 'payments', verified: when } }),
    ];
    for (const way of ways) {
        const { total } = asked(way(mine));
        expect(asked(way(ada)).total).toBe(total);
        expect(asked(way(mine), { me: 'u-bob' }).total).not.toBe(total);
    }
    // Nothing of the person's where it says nothing of them.
    expect(asked({}, { me: 'u-bob' }).total).toBe(asked().total);
});

it('shows nothing of what it is made of, and can’t be made again by who guesses that', async () => {
    const filter = { field: 'secret_column', op: 'is', value: 'secret value' };
    const { total } = asked({ filter });
    // Of one length, whatever is in it.
    expect([total, asked().total]).toEqual([1, 2].map(() => expect.stringMatching(/^[0-9a-f]{32}$/)));
    const parts = {
        source: { dataset: 'd', table: 'payments' },
        field: 'cents',
        filter,
        days: {
            by: 'paid_on',
            range: { from: '2026-12-04', to: '2026-12-10' },
            ...{ today: TODAY, zone: 'UTC' },
        },
        state: 'v1',
    };
    // Every part guessed right, and even the code itself in another process: its key is the server's own.
    expect(createHash('sha256').update(canonicalJson(parts)).digest('hex').slice(0, 32)).not.toBe(total);
    vi.resetModules();
    const other = await import('../src/server/dashboards/missing-questions.js');
    const elsewhere = other.missingQuestions(
        { amounts: { total: 'amounts_1' } },
        {
            ...{ source: parts.source, measures: [measure('total')], filter },
            ...{ time: { field: 'paid_on' }, window: { between: ['2026-12-04', '2026-12-10'] }, timeZone: 'UTC' },
        } as never,
        { today: TODAY, me: 'u-ada', state: 'v1' },
    );
    expect(elsewhere.total).toMatch(/^[0-9a-f]{32}$/);
    expect(elsewhere.total).not.toBe(total);
});

it('goes to who doesn’t have metrics too, without which part of a ratio it is', () => {
    const lacks = { metric: 'refunds', measure: 'total', rows: 9, question: 'q', part: 1 as const };
    const column = { name: 'rate', measure: 'rate', kind: 'percent', role: 'measure' };
    const answer = { status: 'ok', result: { columns: [column], rows: [], totalsMissing: { rate: [lacks] } } };
    const told = withoutWorkings(answer as never) as unknown as typeof answer;
    expect(told.result.totalsMissing.rate).toEqual([{ metric: 'part_1', measure: 'amount_2', rows: 9, question: 'q' }]);
});

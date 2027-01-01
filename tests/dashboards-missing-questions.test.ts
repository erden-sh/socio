/** What tells the rows one figure lacks amounts for from another's (`MissingAmounts.question`). */
import { createHash } from 'node:crypto';

import { expect, it, vi } from 'vitest';

import { missingLines } from '@socio/shared/dashboards/missing-lines';
import { missingAmounts } from '@socio/shared/dashboards/recorded-notes';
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

it('says both counts of a ratio of two versions of one metric, to who doesn’t have metrics too', () => {
    const lacks = [1, 2].map((rows, part) => ({
        ...{ metric: 'net', measure: 'total', rows, question: `q${part}` },
        ...(part ? { part: 1 as const } : {}),
    }));
    const column = { name: 'rate', measure: 'rate', kind: 'percent', role: 'measure' };
    const answer = { status: 'ok', result: { columns: [column], rows: [], totalsMissing: { rate: lacks } } };
    const told = withoutWorkings(answer as never) as unknown as typeof answer;
    const says = ({ result }: typeof answer) =>
        missingAmounts(result as never, new Map([['rate', 'Rate']]), () => true);
    expect(says(answer).map(({ values }) => values)).toEqual([{ count: 1 }, { count: 2 }]);
    expect(says(told)).toEqual(says(answer));
    expect(JSON.stringify(told)).not.toMatch(/net|total"/);
});

it('says the same rows once, though one of the figures reads their amount twice', () => {
    const lack = (metric: string, measure: string) => ({ metric, measure, rows: 3, question: 'q' });
    const block = (name: string, lacks: object[]) => ({
        columns: [{ name, measure: name, kind: 'money', role: 'measure' }],
        ...{ rows: [], totals: { [name]: 5 }, totalsMissing: { [name]: lacks } },
    });
    const tile = (measure: string, label: string) => ({ type: 'tiles', tiles: [{ measure, label }] });
    const lines = missingLines(
        { blocks: { a: tile('spread', 'Spread'), b: tile('sales', 'Sales') } } as never,
        ['a', 'b'],
        {
            a: block('spread', [lack('spread', 'highest'), lack('spread', 'lowest')]),
            b: block('sales', [lack('sales', 'total')]),
        } as never,
    );
    expect(lines.own).toEqual({});
    expect(lines.shared.a).toHaveLength(1);
    // One number, since they are the same rows; and both amounts are asked for when the rows are opened.
    expect(lines.shared.a![0]!.text.values).toEqual({ count: 3, others: ['Spread', 'Sales'] });
    expect(lines.shared.a![0]!.parts).toEqual({ spread: { 0: ['highest', 'lowest'] } });
});

it('says which table the rows are in, where that is one', () => {
    const lack = (rows: number, question: string, table?: string) => ({
        ...{ metric: 'net', measure: `m${question}`, rows, question },
        ...(table === undefined ? {} : { table }),
    });
    const says = (missing: Record<string, object[]>) =>
        missingAmounts(
            { totalsMissing: missing } as never,
            new Map(Object.keys(missing).map((name) => [name, name])),
            () => true,
        ).map(({ key, values }) => [key, values.table]);
    expect(says({ net: [lack(9, 'a', 'payments')] })).toEqual([['no-amount-in', 'payments']]);
    // One row may lack both of its amounts.
    expect(says({ net: [lack(9, 'a', 'payments'), lack(2, 'b', 'payments')] })).toEqual([
        ['no-amount-some-in', 'payments'],
    ]);
    expect(says({ net: [lack(9, 'a', 'payments'), lack(2, 'b', 'refunds')] })).toEqual([['no-amount-some', undefined]]);
    // A server from before, or rows that weren't kept.
    expect(says({ net: [lack(9, 'a')] })).toEqual([['no-amount', undefined]]);
    // One line for three figures names it only when it is the same for all.
    const three = (last: string) => ({
        ...{ x: [lack(1, 'a', 'payments')], y: [lack(1, 'b', 'payments')], z: [lack(1, 'c', last)] },
    });
    expect(says(three('payments'))).toEqual([['no-amount-some-in', 'payments']]);
    expect(says(three('refunds'))).toEqual([['no-amount-some', undefined]]);
});

it('tells the table to who doesn’t have metrics too, and still not what a metric is made of', () => {
    const lacks = { metric: 'refunds', measure: 'cents', rows: 9, question: 'q', table: 'payments' };
    const column = { name: 'rate', measure: 'rate', kind: 'percent', role: 'measure' };
    const answer = { status: 'ok', result: { columns: [column], rows: [], totalsMissing: { rate: [lacks] } } };
    const told = withoutWorkings(answer as never) as unknown as typeof answer;
    expect(told.result.totalsMissing.rate[0]!.table).toBe('payments');
    expect(JSON.stringify(told)).not.toMatch(/refunds|cents/);
});

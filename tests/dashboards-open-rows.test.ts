/** Which tables of a dashboard a save gives other rows, whether they read a table or metrics. */
import { describe, expect, it } from 'vitest';

import type { DashboardDefinition } from '@socio/shared/dashboards/definition';

import { otherRows, type MetricReads } from '../src/server/dashboards/open-rows.js';

type Json = Record<string, unknown>;
const verified = { field: 'ok', op: 'is', value: true };
const table = (query: Json, more: Json = {}) => ({
    ...{ type: 'table', title: 'By region', columns: [{ column: 'net' }], detail: { query } },
    ...{ query, label: { column: 'region', label: 'Region' }, ...more },
});
const written = (blocks: Json, payments: Json = {}, more: Json = {}) =>
    ({
        ...{ schema: 1, title: 'Acme', layout: { rows: [] }, blocks, ...more },
        sources: { pay: { dataset: 'd', table: 'payments', ...payments }, twin: { dataset: 'd', table: 'payments' } },
    }) as unknown as DashboardDefinition;

/** The same table block over a table (`plain`) and over metrics: `steps`, its groups by month; `read`, what it reads. */
const plain = ({ steps, read = {}, date = 'paid_on', groups = ['region'], more, block, dash }: Case = {}) => ({
    definition: written(
        {
            regions: table(
                {
                    ...{ source: 'pay', window: 'this_month', measures: [{ name: 'net', op: 'sum', field: 'amount' }] },
                    ...{
                        groupBy: groups.map((field) => ({ field })),
                        time: { field: date, ...bucket(steps) },
                        ...more,
                    },
                },
                block,
            ),
        },
        read,
        dash,
    ),
    reads: new Map() as MetricReads,
});
const metrics = ({ steps, read = {}, date = 'paid_on', groups = ['region'], more, block, dash }: Case = {}) => ({
    definition: written(
        { regions: table({ metric: 'net', window: 'this_month', groupBy: groups, ...bucket(steps), ...more }, block) },
        {},
        dash,
    ),
    reads: new Map(
        ['net', 'refunds', 'elsewhere'].map((metric) => {
            const of = metric === 'elsewhere' ? { table: 'orders' } : read;
            return [metric, [{ source: { dataset: 'd', table: 'payments', ...of }, time: { field: date } }]];
        }),
    ) as MetricReads,
});
interface Case {
    steps?: string;
    read?: Json;
    date?: string;
    groups?: string[];
    more?: Json;
    block?: Json;
    dash?: Json;
}
const bucket = (steps?: string) => (steps ? { bucket: steps } : {});

describe.each([
    ['a table', plain],
    ['metrics', metrics],
] as const)('over %s', (_, over) => {
    const forgets = (before: Case, after: Case) => otherRows(over(before), over(after)).length > 0;

    it.each<[string, Case, Case]>([
        ['another table', {}, { read: { table: 'orders' } }],
        ['another dataset', {}, { read: { dataset: 'e' } }],
        ['another grouping', {}, { groups: ['kind'] }],
        ['one more grouping', {}, { groups: ['region', 'kind'] }],
        ['steps', {}, { steps: 'month' }],
        ['another step', { steps: 'month' }, { steps: 'week' }],
        ['another date column that steps go by', { steps: 'month' }, { steps: 'month', date: 'booked_on' }],
        ['another label column', {}, { block: { label: { column: 'kind', label: 'Kind' } } }],
        ['no rows that open', {}, { block: { detail: undefined } }],
    ])('forgets the rows with %s', (_what, before, after) => {
        expect(forgets(before, after)).toBe(true);
    });

    it.each<[string, Case, Case]>([
        ['nothing changed', {}, {}],
        ['other rows verified', {}, { read: { verified } }],
        ['another date column, without steps', {}, { date: 'booked_on' }],
        ['other dates', {}, { more: { window: 'ytd' } }],
        ['a filter', {}, { more: { filter: { field: 'kind', op: 'is', value: 'charge' } } }],
        ['an order', {}, { more: { sort: [{ field: 'net', dir: 'desc' }] } }],
        ['a limit', {}, { more: { limit: { rows: 5 } } }],
        ['another title', {}, { block: { title: 'Regions' } }],
        ['other columns', {}, { block: { columns: [{ column: 'net', label: 'Net' }] } }],
        ['another time zone', { steps: 'day' }, { steps: 'day', dash: { timeZone: 'America/New_York' } }],
    ])('keeps them with %s', (_what, before, after) => {
        expect(forgets(before, after)).toBe(false);
    });

    it('forgets those of a table that is taken out, and of one that shares its query', () => {
        const [was, is] = [over(), over({ groups: ['kind'] })];
        const shared = ({ definition, reads }: typeof was) => {
            const blocks = { ...definition.blocks, second: table({ block: 'regions' }) };
            return { definition: { ...definition, blocks } as unknown as DashboardDefinition, reads };
        };
        expect(otherRows(shared(was), shared(is))).toEqual(['regions', 'second']);
        expect(otherRows(shared(was), was)).toEqual(['second']);
    });
});

it('keeps them with other figures of the same table, and forgets them with figures of another too', () => {
    const measures = [{ name: 'net', op: 'max', field: 'amount' }];
    expect(otherRows(plain(), plain({ more: { measures } }))).toEqual([]);
    expect(otherRows(plain(), plain({ more: { source: 'twin' } }))).toEqual([]);
    const shows = (...names: string[]) => metrics({ more: { metric: undefined, metrics: names } });
    expect(otherRows(metrics(), shows('refunds'))).toEqual([]);
    expect(otherRows(metrics(), shows('net', 'refunds'))).toEqual([]);
    expect(otherRows(metrics(), shows('net', 'elsewhere'))).toEqual(['regions']);
});

it('keeps them when a table’s query becomes a metric’s of the same rows, in steps too', () => {
    expect(otherRows(plain(), metrics())).toEqual([]);
    expect(otherRows(plain({ steps: 'month' }), metrics({ steps: 'month' }))).toEqual([]);
});

it('takes a metric that is gone for itself alone', () => {
    const gone = (id: string) => ({ ...metrics(), reads: new Map([['net', id]]) as MetricReads });
    expect(otherRows(gone('a'), gone('a'))).toEqual([]);
    expect(otherRows(gone('a'), gone('b'))).toEqual(['regions']);
});

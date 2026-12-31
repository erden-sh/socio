/** Which checks a save asks dates of, once the dashboard has a date range. */
import { expect, it } from 'vitest';

import type { DashboardDefinition } from '@socio/shared/dashboards/definition';
import { undatedGuards } from '@socio/shared/dashboards/undated-guards';

const RANGE = { $param: 'range' };
const range = { name: 'range', label: 'Dates', kind: 'window', default: 'this_month', remember: 'url' };
const time = { field: 'day' };
const share = (more: object = {}) => ({ share: { source: 's', where: {}, of: { op: 'count' }, max: 0, ...more } });
const block = (query: object, unverifiedWhen: string[] = ['c']) => ({
    type: 'table',
    title: 'T',
    query,
    unverifiedWhen,
});
const follows = block({ source: 's', time, window: RANGE });
const of = (check: object, blocks: object = { b: follows }, more: object = {}) =>
    ({
        ...{ schema: 1, title: 'Acme', parameters: [range], layout: { rows: [] }, blocks },
        sources: {
            s: { dataset: 'd', table: 'sales', verified: { field: 'ok', op: 'is', value: true } },
            same: { dataset: 'd', table: 'sales' },
            twin: { dataset: 'd', table: 'sales', verified: { field: 'ok', op: 'is', value: true } },
            other: { dataset: 'd', table: 'regions' },
        },
        checks: [{ name: 'c', label: 'C', ...check }],
        ...more,
    }) as unknown as DashboardDefinition;
const asked = (def: DashboardDefinition, before?: DashboardDefinition) =>
    undatedGuards(def, before).map(({ check, block }) => `${check.name} ${block}`);

const side = (more: object = {}) => ({ source: 's', measure: { op: 'count' }, ...more });
const count = (expect: unknown, more: object = {}) => ({ count: { source: 's', where: {}, expect, ...more } });

it.each([
    ['a share', share(), ['c b']],
    ['two sums', { compare: { left: side(), right: side({ source: 'other' }) } }, ['c b']],
    ['rows there must be', count('nonzero'), ['c b']],
    ['the same table by another name', share({ source: 'same' }), ['c b']],
    // As few in any dates.
    ['rows there must not be', count('zero'), []],
    ['few rows', count({ lte: 3 }), []],
    ['a share of the range', share({ time, window: RANGE }), []],
    ['a share of its own dates', share({ time, window: 'ytd' }), []],
    // It may have no dates.
    ['a share of another table', share({ source: 'other' }), []],
    ['how new the data is', { fresh: { source: 's', field: 'day', within: { count: 1, unit: 'day' } } }, []],
] as const)('asks by what it checks: %s', (_, check, found) => {
    expect(asked(of(check))).toEqual(found);
});

it('asks only where it marks a block that follows the range', () => {
    const query = { source: 's', time };
    expect(asked(of(share(), { b: block({ ...query, window: 'ytd' }) }))).toEqual([]);
    expect(asked(of(share(), { b: block(query) }))).toEqual([]);
    expect(asked(of(share(), { b: { ...follows, unverifiedWhen: ['d'] } }))).toEqual([]);
    expect(asked(of(share(), { b: follows }, { parameters: [{ ...range, name: 'period' }] }))).toEqual([]);
    // Through the block whose query it shares.
    expect(asked(of(share(), { a: { ...follows, unverifiedWhen: undefined }, b: block({ block: 'a' }) }))).toEqual([
        'c b',
    ]);
});

it('asks again only once the check, or what it marks, changes', () => {
    const old = of(share());
    expect(asked(old, structuredClone(old))).toEqual([]);
    expect(asked({ ...old, title: 'Renamed' }, old)).toEqual([]);
    expect(asked(of(share({ max: 0.1 })), old)).toEqual(['c b']);
    expect(asked(of(share(), { b: follows, second: follows }), old)).toEqual(['c second']);
    // A block, or the whole dashboard, that didn't follow until now.
    expect(asked(old, of(share(), { b: block({ source: 's', time, window: 'ytd' }) }))).toEqual(['c b']);
    expect(asked(old, of(share(), { b: follows }, { parameters: [] }))).toEqual(['c b']);
});

it('takes another query, or table, of what it marks for a change, and no other words', () => {
    const measure = (op: string) => [{ name: 'n', op, field: 'amount' }];
    const query = { source: 's', time, window: RANGE, measures: measure('count') };
    const old = of(share(), { b: block(query) });
    expect(asked(of(share(), { b: { ...block(query), title: 'Renamed' } }), old)).toEqual([]);
    expect(asked(of(share(), { b: block({ ...query, measures: measure('sum') }) }), old)).toEqual(['c b']);
    // The same source by another name is the same query; one that verifies other rows isn't.
    expect(asked(of(share(), { b: block({ ...query, source: 'twin' }) }), old)).toEqual([]);
    expect(asked(of(share(), { b: block({ ...query, source: 'same' }) }), old)).toEqual(['c b']);
    // Shared: the query is another block's.
    const shared = (op: string) =>
        of(share(), {
            a: { ...block({ ...query, measures: measure(op) }), unverifiedWhen: undefined },
            b: block({ block: 'a' }),
        });
    expect(asked(shared('count'), shared('count'))).toEqual([]);
    expect(asked(shared('sum'), shared('count'))).toEqual(['c b']);
    // The names stay and are another table's.
    const moved = structuredClone(old);
    Object.assign(moved.sources, { s: { dataset: 'd', table: 'orders' } });
    expect(asked(moved, old)).toEqual(['c b']);
});

it('takes another filter for verified rows as a change, of the check’s source or the block’s', () => {
    const query = { source: 'twin', time, window: RANGE };
    const old = of(share(), { b: block(query) });
    const verifying = (name: 's' | 'twin') => {
        const def = structuredClone(old);
        def.sources[name]!.verified = { field: 'ok', op: 'is', value: false };
        return def;
    };
    expect(asked(verifying('s'), old)).toEqual(['c b']);
    expect(asked(verifying('twin'), old)).toEqual(['c b']);
    expect(asked(verifying('s'), verifying('s'))).toEqual([]);
});

it('lets a dashboard move to another version of its metrics', () => {
    const at = (version: number, metric = 'net') => {
        const def = of(share(), { b: block({ metric, window: RANGE }) }, { metrics: { [metric]: { version } } });
        const read = { query: { source: 's', time, window: RANGE } };
        return { def, whole: { definition: def, plans: new Map([['b', { query: { reads: [read] } }]]) as never } };
    };
    const [old, next, other] = [at(1), at(2), at(1, 'gross')];
    const found = ({ def, whole }: typeof old, before?: DashboardDefinition) =>
        undatedGuards(def, before, whole).length;
    expect([found(next), found(next, old.def), found(other, old.def)]).toEqual([1, 0, 1]);
});

it('takes no choice of dates, time zone or value for a change', () => {
    const region = { name: 'region', label: 'Region', kind: 'text', default: 'North' };
    const where = { field: 'region', op: 'is', value: { $param: 'region' } };
    const blocks = { b: block({ source: 's', time, window: RANGE, where }) };
    const old = of(share(), blocks, { parameters: [range, region], timeZone: 'America/New_York' });
    expect(asked(old)).toEqual(['c b']);
    expect(asked({ ...old, timeZone: 'America/Chicago' }, old)).toEqual([]);
    const parameters = (...list: object[]) => of(share(), blocks, { parameters: list, timeZone: old.timeZone });
    expect(asked(parameters({ ...range, default: 'last_month' }, region), old)).toEqual([]);
    expect(asked(parameters(range, { ...region, default: 'South' }), old)).toEqual([]);
    // Which parameter the filter takes is the query's.
    const other = { b: block({ source: 's', time, window: RANGE, where: { ...where, value: 'North' } }) };
    expect(asked(of(share(), other, { parameters: [range, region], timeZone: old.timeZone }), old)).toEqual(['c b']);
});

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

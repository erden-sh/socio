/** A dashboard's date range: which parameter it is, and what follows it. */
import { describe, expect, it } from 'vitest';

import { readDashboardDefinition, type DashboardCheck, type ReadDefinition } from '@socio/shared/dashboards/definition';
import type { DashboardFigures } from '@socio/shared/dashboards/evaluate';
import { expandMetricDashboard } from '@socio/shared/dashboards/metric-expand';
import { checkMetricDashboard } from '@socio/shared/dashboards/metric-refs';
import {
    blockDates,
    checkDates,
    checksOtherDates,
    guardDates,
    onlyRangeDiffers,
    quotedDates,
    rangeDays,
    rangeParam,
    sameDates,
} from '@socio/shared/dashboards/range';
import { blockDatesLine } from '@socio/shared/dashboards/range-lines';

import { netSales, passing } from './helpers/metric-fixtures.js';

const RANGE = { $param: 'range' };
const param = { name: 'range', label: 'Dates', kind: 'window', default: 'this_month', remember: 'url' };
const count = (name: string, more: object = {}) =>
    ({ name, label: name, count: { source: 's', where: {}, expect: 'zero', ...more } }) as unknown as DashboardCheck;
const table = (query: object, unverifiedWhen?: string[]) => ({
    type: 'table',
    title: 'T',
    query,
    ...(unverifiedWhen ? { unverifiedWhen } : {}),
});
const def = {
    schema: 1,
    title: 'Acme',
    sources: {},
    parameters: [param],
    layout: { rows: [] },
    blocks: {
        follows: table({ source: 's', window: RANGE }, ['range', 'month', 'all']),
        shares: table({ block: 'follows' }, ['range']),
        month: table({ source: 's', window: 'this_month' }, ['range']),
        other: table({ source: 's', window: { $param: 'period' } }),
        all: table({ source: 's' }),
        filtered: table({ source: 's', filter: { field: 'day', op: 'after', value: { relative: 'past' } } }),
        unguarded: table({ source: 's', window: RANGE }),
        newest: table({ source: 's', window: RANGE }, ['newest']),
        words: { type: 'text', title: 'W', markdown: 'Hi' },
    },
    checks: [
        count('range', { window: RANGE }),
        count('month', { window: 'this_month' }),
        count('all'),
        { name: 'newest', label: 'N', fresh: { source: 's', field: 'at', within: { count: 1, unit: 'day' } } },
    ],
} as unknown as ReadDefinition;

describe('the parameter', () => {
    const is = (more: object) => !!rangeParam({ parameters: [{ ...param, ...more }] as never });
    it('is the one named range that takes any window and is kept in the link', () => {
        expect(is({})).toBe(true);
        expect(is({ name: 'period' })).toBe(false);
        expect(is({ choices: ['ytd', 'this_month'] })).toBe(false);
        expect(is({ remember: 'person' })).toBe(false);
        expect(is({ remember: undefined })).toBe(false);
        expect(is({ kind: 'date_range', default: ['2026-01-01', '2026-01-31'] })).toBe(false);
        expect(rangeParam({})).toBeUndefined();
    });

    it('tells a change of range alone from any other change', () => {
        const at = { range: 'ytd', channel: 'online' };
        expect(onlyRangeDiffers(at, { channel: 'online', range: 'this_month' })).toBe(true);
        expect(onlyRangeDiffers(at, { ...at })).toBe(false);
        expect(onlyRangeDiffers(at, { range: 'this_month', channel: 'in_store' })).toBe(false);
    });

    it('goes by today in the dashboard’s time zone', () => {
        const now = Date.UTC(2026, 11, 30, 2);
        expect(rangeDays({ last_n: { count: 30, unit: 'day' } }, 'America/New_York', now)).toEqual({
            from: '2026-11-30',
            to: '2026-12-29',
        });
        expect(rangeDays('this_month', 'Asia/Tokyo', now)).toEqual({ from: '2026-12-01', to: '2026-12-30' });
        const last = { count: 7, unit: 'day' } as const;
        expect(sameDates({ last_n: last }, { last_n: { unit: 'day', count: 7 } })).toBe(true);
    });
});

describe('what follows it', () => {
    const dates = (name: string) => blockDates(def, name, { range: 'ytd', period: 'previous_year' });
    it('says each block’s dates, its shared query’s too', () => {
        expect(['follows', 'shares', 'month', 'other', 'all', 'filtered', 'words'].map(dates)).toEqual([
            'range',
            'range',
            'this_month',
            'previous_year',
            'all',
            'own',
            undefined,
        ]);
    });

    it('says each check’s dates, one answer for its two sides, and none for how new the data is', () => {
        const [range, month, all, newest] = def.checks!;
        expect([range, month, all, newest].map((check) => checkDates(def, check!, {}))).toEqual([
            'range',
            'this_month',
            'all',
            undefined,
        ]);
        const side = (window?: unknown) => ({ source: 's', measure: { op: 'count' }, ...(window ? { window } : {}) });
        const compare = (left: unknown, right: unknown) =>
            checkDates(
                def,
                { name: 'c', label: 'C', compare: { left: side(left), right: side(right) } } as DashboardCheck,
                {},
            );
        expect(compare('ytd', 'ytd')).toBe('ytd');
        expect(compare(RANGE, 'ytd')).toBe('own');
    });

    it('tells whether any of the checks named covers other dates', () => {
        const others = (...names: string[]) => checksOtherDates(def, names, {});
        expect([others('range'), others('range', 'newest'), others('range', 'all'), others()]).toEqual([
            false,
            false,
            true,
            false,
        ]);
        // Without a date range there is nothing to differ from.
        expect(checksOtherDates({ ...def, parameters: [] }, ['all'], {})).toBe(false);
    });

    it('lists the dates a following block is checked for', () => {
        const guards = (name: string) => guardDates(def, name, {});
        expect(guards('follows')).toEqual(['range', 'this_month', 'all']);
        expect(guards('shares')).toEqual(['range']);
        // One with dates of its own says those, not its checks'.
        expect(guards('month')).toBeUndefined();
        expect(guards('unguarded')).toBeUndefined();
        expect(guards('newest')).toBeUndefined();
    });

    it('says the dates of the figures a text quotes, when they share them', () => {
        const quoted = (...refs: string[]) => quotedDates(def, refs, {}, (block) => block === 'unguarded');
        expect(quoted('tile.month.net', 'tile.month.orders', 'check.month.rows')).toBe('this_month');
        expect(quoted('tile.all.net')).toBe('all');
        expect(quoted('tile.follows.net', 'check.range.rows')).toBeUndefined();
        expect(quoted('tile.follows.net', 'tile.month.net')).toBe('mixed');
        expect(quoted('tile.month.net', 'tile.all.net')).toBe('mixed');
        // Dates without a name are the same only within one query.
        expect(quoted('tile.filtered.net', 'tile.filtered.orders')).toBe('own');
        // Nothing to say: no figures, how new the data is.
        expect(quoted()).toBeUndefined();
        expect(quoted('check.newest.newest')).toBeUndefined();
        // A level is as it is now, which isn't the range's dates.
        expect(quoted('tile.unguarded.net', 'check.newest.newest')).toBe('now');
        expect(quoted('tile.unguarded.net', 'tile.follows.net')).toBe('mixed');
    });

    it.each([
        ['ytd', 'dates.now'],
        [{ last_n: { count: 7, unit: 'day' } }, 'dates.now'],
        [{ between: ['2026-12-01', '2026-12-31'] }, 'dates.now'],
        [{ between: ['2026-12-01', '2026-12-30'] }, 'dates.now-not-range'],
        [{ between: ['2027-01-01', '2027-01-31'] }, 'dates.now-not-range'],
        ['previous_month', 'dates.now-not-range'],
        ['previous_year', 'dates.now-not-range'],
    ])('says that a level is as it is now, and more where %j leaves today out: %s', (range, key) => {
        const level = { results: { all: { rows: [] } as never }, checks: [] };
        const said = (at = def, today: string | undefined = '2026-12-31', figures: DashboardFigures = level) =>
            blockDatesLine(at, 'all', { range } as never, figures, ['all'], false, today)?.key;
        expect(said()).toBe(`dashboards:${key}`);
        // Without a range there is nothing it could be taken for.
        expect(said({ ...def, parameters: [] })).toBe('dashboards:dates.now');
        // Nothing where there is no figure.
        expect(said(def, '2026-12-31', { results: {}, checks: [] })).toBeUndefined();
        // A client that doesn't say what day it is gets no line, as before.
        expect(blockDatesLine(def, 'all', {}, level, ['all'])).toBeUndefined();
    });

    describe('with more than a window to go by', () => {
        const DAYS = ['2026-01-01', '2026-01-31'];
        const last = { count: 30, unit: 'day' };
        const limit = (field: string, value: unknown) => ({ field, op: 'on_or_after', value });
        const more = {
            ...def,
            parameters: [
                param,
                { name: 'days', label: 'Days', kind: 'date_range', default: DAYS },
                { name: 'channel', label: 'Channel', kind: 'choice', default: 'a', choices: [] },
            ],
            blocks: {
                ...def.blocks,
                days: table({ source: 's', filter: { field: 'day', op: 'between', value: { $param: 'days' } } }),
                channel: table({ source: 's', filter: { field: 'channel', op: 'is', value: { $param: 'channel' } } }),
                cut: table({ source: 's', time: { field: 'day' }, window: RANGE, filter: limit('day', '2026-06-01') }),
                cohort: table({ source: 's', time: { field: 'day' }, window: RANGE, filter: limit('joined', 'today') }),
                either: table({
                    source: 's',
                    time: { field: { coalesce: ['paid', 'day'] } },
                    window: RANGE,
                    filter: { all: [{ any: [limit('day', { period: 'this_year' })] }] },
                }),
                lastYear: table({ source: 's', windows: ['previous_year'], measures: [{ name: 'n', op: 'count' }] }),
                several: table({ source: 's', windows: ['previous_year', { last_n: last }] }),
                versus: table({ source: 's', window: RANGE, windows: ['previous_year', { last_n: last }] }),
                measured: table({
                    source: 's',
                    time: { field: 'day' },
                    window: RANGE,
                    measures: [
                        { name: 'n', op: 'count' },
                        {
                            name: 'recent',
                            op: 'count',
                            where: limit('day', { relative: 'past', count: 7, unit: 'day' }),
                        },
                    ],
                }),
            },
            checks: [
                {
                    name: 'cut',
                    label: 'C',
                    count: {
                        source: 's',
                        window: RANGE,
                        time: { field: 'day' },
                        filter: limit('day', 'today'),
                        where: {},
                        expect: 'zero',
                    },
                },
                {
                    name: 'where',
                    label: 'W',
                    count: {
                        source: 's',
                        window: RANGE,
                        time: { field: 'day' },
                        where: limit('day', 'today'),
                        expect: 'zero',
                    },
                },
                {
                    name: 'sides',
                    label: 'S',
                    compare: {
                        left: { source: 's', measure: { op: 'count' }, window: RANGE },
                        right: { source: 's', measure: { op: 'count' }, window: 'previous_year' },
                    },
                },
                {
                    name: 'order',
                    label: 'O',
                    compare: {
                        left: { source: 's', measure: { op: 'count' }, window: { last_n: last } },
                        right: {
                            source: 's',
                            measure: { op: 'count' },
                            window: { last_n: { unit: 'day', count: 30 } },
                        },
                    },
                },
                {
                    name: 'thirty',
                    label: 'T',
                    count: { source: 's', window: { last_n: { unit: 'day', count: 30 } }, where: {}, expect: 'zero' },
                },
            ],
        } as unknown as ReadDefinition;
        const block = (name: string, params = {}) => blockDates(more, name, params);
        const check = (name: string) =>
            checkDates(
                more,
                more.checks!.find((one) => one.name === name)!,
                {},
            );
        const quoted = (...refs: string[]) => quotedDates(more, refs, {});

        it('reads a date filter with its settings filled in, and leaves other settings alone', () => {
            expect(block('days')).toBe('own');
            expect(block('days', { days: ['2026-02-01', '2026-02-28'] })).toBe('own');
            expect(block('channel')).toBe('all');
            expect(block('channel', { channel: 'b' })).toBe('all');
        });

        it('doesn’t say a block or check follows the range when a filter on its date limits it further', () => {
            expect(['cut', 'either', 'measured'].map((name) => block(name))).toEqual(['own', 'own', 'own']);
            // Another date says which rows count, not which dates.
            expect(block('cohort')).toBe('range');
            expect(check('cut')).toBe('own');
            expect(checksOtherDates(more, ['cut'], {})).toBe(true);
            // The rows a count looks for aren't the rows it covers.
            expect(check('where')).toBe('range');
        });

        it('goes by comparison windows when there is no other', () => {
            expect(block('lastYear')).toBe('previous_year');
            expect(block('several')).toBe('own');
            expect(block('versus')).toBe('range');
            expect(quoted('tile.lastYear.n:previous_year')).toBe('previous_year');
        });

        it('says the dates of the very column or side quoted', () => {
            expect(quoted('tile.versus.n')).toBeUndefined();
            expect(quoted('tile.versus.n:previous_year')).toBe('previous_year');
            expect(quoted('tile.versus.n:last_30_day')).toEqual({ last_n: last });
            expect(quoted('tile.versus.n', 'tile.versus.n:previous_year')).toBe('mixed');
            expect(quoted('tile.measured.n')).toBeUndefined();
            expect(quoted('tile.measured.recent')).toBe('own');
            expect(quoted('check.sides.left')).toBeUndefined();
            expect(quoted('check.sides.right')).toBe('previous_year');
            expect(quoted('check.sides.left', 'check.sides.right')).toBe('mixed');
            expect(quoted('check.sides.difference')).toBe('own');
        });

        it('takes the same dates for the same, however their keys are ordered', () => {
            expect(check('order')).toEqual({ last_n: last });
            expect(quoted('check.order.left', 'check.order.right', 'check.thirty.rows')).toEqual({ last_n: last });
            const guarded = { ...more, blocks: { b: table({ source: 's', window: RANGE }, ['order', 'thirty']) } };
            expect(guardDates(guarded as unknown as ReadDefinition, 'b', {})).toHaveLength(1);
        });
    });

    it('goes by the measures a figure is worked out from, and no others', () => {
        const recent = { field: 'day', op: 'on_or_after', value: '2026-06-01' };
        const measures = [
            { name: 'a', op: 'count' },
            { name: 'b', op: 'count', where: recent },
            { name: 'twice', expr: { mul: ['a', 2] } },
            { name: 'four', expr: { mul: ['twice', 2] } },
            { name: 'less', expr: { sub: ['twice', 'b'] } },
            { name: 'runs', running: { of: 'b', from: 'window' } },
            { name: 'inside', running: { of: 'a', from: 'window' } },
            { name: 'total', running: { of: 'a' } },
            { name: 'chosen', running: { of: { $switch: 'basis', cases: { plain: 'a', recent: 'b' } } } },
            { name: 'onChosen', expr: { mul: ['chosen', 2] } },
        ];
        const query = { source: 's', time: { field: 'day' }, window: RANGE, measures };
        const basis = { name: 'basis', label: 'Basis', kind: 'choice', default: 'plain', choices: [] };
        const worked = { ...def, parameters: [param, basis], blocks: { w: table(query) } } as unknown as ReadDefinition;
        const quoted = (...names: string[]) =>
            quotedDates(
                worked,
                names.map((name) => `tile.w.${name}`),
                {},
            );
        expect(quoted('a', 'twice', 'four')).toBeUndefined();
        expect([quoted('b'), quoted('less'), quoted('runs')]).toEqual(['own', 'own', 'own']);
        expect(quoted('a', 'less')).toBe('mixed');
        // A running total moves with the range, wherever it starts.
        expect(quoted('inside', 'total')).toBeUndefined();
        // One over a measure a setting chooses goes by the one chosen, and so does what is worked out from it.
        for (const [chosen, dates] of [
            [{}, undefined],
            [{ basis: 'plain' }, undefined],
            [{ basis: 'recent' }, 'own'],
        ] as const) {
            expect(quotedDates(worked, ['tile.w.chosen'], chosen)).toBe(dates);
            expect(quotedDates(worked, ['tile.w.onChosen'], chosen)).toBe(dates);
        }
    });

    it('takes all and any of the same conditions for different dates', () => {
        const since = (value: string) => ({ field: 'day', op: 'on_or_after', value });
        const both = [since('2026-01-01'), since('2026-02-01')];
        const over = (filter: object) => table({ source: 's', filter, measures: [{ name: 'n', op: 'count' }] });
        const blocks = {
            all: over({ all: both }),
            same: over({ all: [{ field: 'channel', op: 'is', value: 'web' }, ...both] }),
            any: over({ any: both }),
            past: over({ any: [{ field: 'day', op: 'within', value: { relative: 'past', count: 3, unit: 'day' } }] }),
            reordered: over({
                any: [{ value: { unit: 'day', count: 3, relative: 'past' }, op: 'within', field: 'day' }],
            }),
        };
        const grouped = { ...def, blocks } as unknown as ReadDefinition;
        const quoted = (...names: string[]) =>
            quotedDates(
                grouped,
                names.map((name) => `tile.${name}.n`),
                {},
            );
        expect(quoted('all', 'same')).toBe('own');
        expect(quoted('all', 'any')).toBe('mixed');
        expect(quoted('past', 'reordered')).toBe('own');
    });

    it('reads a metric’s blocks as the page gets them, without its date or its comparison', () => {
        const net = { definition: passing(netSales), unit: { unit: 'count' as const }, version: 1 };
        const over = (more: object) => ({
            type: 'tiles',
            title: 'Net sales',
            query: { metric: 'net_sales', window: RANGE, ...more },
            tiles: [{ measure: 'net_sales' }],
        });
        const web = { field: 'channel', op: 'is', value: 'web' };
        const written = checkMetricDashboard({
            schema: 1,
            title: 'Acme',
            sources: {},
            parameters: [param],
            metrics: { net_sales: { version: 1 } },
            layout: { rows: [{ blocks: ['plain', 'before', 'yearBefore', 'cut'] }, { blocks: ['cohort'] }] },
            blocks: {
                plain: over({ filter: web }),
                before: over({ compare: 'previous' }),
                yearBefore: over({ compare: 'previous_year' }),
                cut: over({ filter: { all: [web, { field: 'paid_on', op: 'on_or_after', value: '2026-06-01' }] } }),
                cohort: over({ filter: { field: 'joined_on', op: 'on_or_after', value: '2026-06-01' } }),
            },
        });
        expect(written.problems).toEqual([]);
        const { definition } = expandMetricDashboard(
            (written as Extract<typeof written, { ok: true }>).definition,
            new Map([['net_sales', net]]),
        );
        const page = readDashboardDefinition(JSON.parse(JSON.stringify(definition)))!;
        const quoted = (...refs: string[]) =>
            quotedDates(
                page,
                refs.map((ref) => `tile.${ref}`),
                {},
            );
        expect(['plain', 'before', 'yearBefore', 'cut'].map((name) => blockDates(page, name, {}))).toEqual([
            'range',
            'range',
            'range',
            'own',
        ]);
        // The page isn't told which date a metric goes by: a condition on any may limit it.
        expect(blockDates(page, 'cohort', {})).toBe('own');
        expect(quoted('plain.net_sales', 'before.net_sales')).toBeUndefined();
        expect(quoted('cut.net_sales')).toBe('own');
        expect(quoted('before.net_sales:previous')).toBe('own');
        expect(quoted('yearBefore.net_sales:previous_year')).toBe('own');
        expect(quoted('before.net_sales', 'before.net_sales:previous')).toBe('mixed');
        expect(quoted('before.net_sales:previous', 'yearBefore.net_sales:previous_year')).toBe('mixed');
    });

    it('fills in the settings before it reads anything of a query', () => {
        const pick = (plain: string, recent: string) => ({ $switch: 'basis', cases: { plain, recent } });
        const since = (field: unknown, value: unknown) => ({ field, op: 'on_or_after', value });
        const june = since(pick('joined', 'day'), '2026-06-01');
        const query = { source: 's', time: { field: 'day' }, window: RANGE };
        const measures = [
            { name: 'a', op: 'count' },
            { name: 'b', op: 'count', where: june },
        ];
        const setting = (name: string, kind: string, value: string) => ({ name, label: name, kind, default: value });
        const set = {
            ...def,
            parameters: [
                param,
                setting('basis', 'choice', 'plain'),
                setting('from', 'choice', 'web'),
                setting('period', 'window', 'this_month'),
            ],
            blocks: {
                field: table({ ...query, filter: june }),
                time: table({ ...query, time: { field: pick('joined', 'day') }, filter: since('day', '2026-06-01') }),
                measure: table({ ...query, measures }),
                value: table({ ...query, filter: since('day', { $param: 'from' }) }),
                list: table({ ...query, filter: { field: 'day', op: 'is_any_of', value: [{ $param: 'from' }] } }),
                window: table({ source: 's', window: { $param: 'period' } }),
                windows: table({ source: 's', windows: [{ $param: 'period' }], measures }),
            },
            checks: [
                { name: 'filter', label: 'F', count: { ...query, filter: june, where: {}, expect: 'zero' } },
                {
                    name: 'sides',
                    label: 'S',
                    compare: {
                        left: { ...query, measure: { op: 'count', where: june } },
                        right: { ...query, measure: { op: 'count', where: june } },
                    },
                },
            ],
        } as unknown as ReadDefinition;
        const recent = { basis: 'recent' };
        const day = { from: '2026-06-01' };
        const both = (name: string, params: object) => [
            blockDates(set, name, {}),
            blockDates(set, name, { ...params }),
        ];
        for (const name of ['field', 'time', 'measure']) {
            expect(both(name, recent), name).toEqual(['range', 'own']);
        }
        for (const name of ['value', 'list']) {
            expect(both(name, day), name).toEqual(['range', 'own']);
        }
        for (const name of ['window', 'windows']) {
            expect(blockDates(set, name, { period: 'ytd', ...recent }), name).toBe(name === 'window' ? 'ytd' : 'own');
        }
        for (const check of set.checks!) {
            expect([checkDates(set, check, {}), checkDates(set, check, recent)], check.name).toEqual(['range', 'own']);
        }
        expect(quotedDates(set, ['tile.windows.a:ytd'], { period: 'ytd' })).toBe('ytd');
        expect([quotedDates(set, ['tile.measure.b'], {}), quotedDates(set, ['tile.measure.b'], recent)]).toEqual([
            undefined,
            'own',
        ]);
        // The range itself stays the range, whatever dates it has now.
        expect(blockDates(set, 'field', { range: 'this_month' })).toBe('range');
    });
});

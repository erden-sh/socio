/** A dashboard's date range: which parameter it is, and what follows it. */
import { describe, expect, it } from 'vitest';

import type { DashboardCheck, ReadDefinition } from '@socio/shared/dashboards/definition';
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
        expect([range, month, all, newest].map((check) => checkDates(check!, {}))).toEqual([
            'range',
            'this_month',
            'all',
            undefined,
        ]);
        const side = (window?: unknown) => ({ source: 's', measure: { op: 'count' }, ...(window ? { window } : {}) });
        const compare = (left: unknown, right: unknown) =>
            checkDates(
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
        // Nothing to say: no figures, how new the data is, a figure without dates.
        expect(quoted()).toBeUndefined();
        expect(quoted('check.newest.newest', 'tile.unguarded.net')).toBeUndefined();
    });
});

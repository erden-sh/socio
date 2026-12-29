/** A dashboard's date range: which parameter it is, and what follows it. */
import { describe, expect, it } from 'vitest';

import { onlyRangeDiffers, rangeDays, rangeParam, sameDates } from '@socio/shared/dashboards/range';

const param = { name: 'range', label: 'Dates', kind: 'window', default: 'this_month', remember: 'url' };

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

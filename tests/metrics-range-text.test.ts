import { expect, it } from 'vitest';

import { NAMED_WINDOWS } from '@socio/shared/dataset-query/spec';
import { rangeWindow } from '@socio/shared/metrics/range-text';

it('reads every named period, and the everyday words for them', () => {
    for (const name of NAMED_WINDOWS) {
        expect(rangeWindow(name)).toBe(name);
    }
    expect(rangeWindow('last_month')).toBe('previous_month');
    expect(rangeWindow('last_quarter')).toBe('previous_quarter');
    expect(rangeWindow('last_year')).toBe('previous_year');
    expect(rangeWindow(' This_Year ')).toBe('ytd');
});

it('reads the last days, weeks or months, within the window’s limits', () => {
    expect(rangeWindow('last_6_weeks')).toEqual({ last_n: { count: 6, unit: 'week' } });
    expect(rangeWindow('last_1_month')).toEqual({ last_n: { count: 1, unit: 'month' } });
    expect(rangeWindow('last_3660_days')).toEqual({ last_n: { count: 3_660, unit: 'day' } });
    for (const text of ['last_0_days', 'last_3661_days', 'last_999999999_days', 'last_-1_days', 'last_1.5_months']) {
        expect(rangeWindow(text), text).toBeUndefined();
    }
});

it('reads two days that exist, the first one first', () => {
    expect(rangeWindow('2026-10-01..2026-12-31')).toEqual({ between: ['2026-10-01', '2026-12-31'] });
    expect(rangeWindow('2024-02-29..2024-02-29')).toEqual({ between: ['2024-02-29', '2024-02-29'] });
    for (const text of [
        '2026-12-31..2026-10-01',
        '2026-02-30..2026-03-01',
        '2025-02-01..2025-02-29',
        '2026-13-01..2026-13-02',
        '2026-10-01',
    ]) {
        expect(rangeWindow(text), text).toBeUndefined();
    }
});

it('guesses at nothing else', () => {
    for (const text of ['', 'last month', 'last_six_weeks', 'constructor', 'today', 'last_6_hours']) {
        expect(rangeWindow(text), text).toBeUndefined();
    }
});

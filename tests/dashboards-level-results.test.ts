/**
 * A level's past from its nightly samples beside a flow's figures: which day
 * stands for a period, what an empty one says, and which rows are one group.
 */
import { expect, it } from 'vitest';

import { chartModel, chartNote } from '@socio/shared/dashboards/blocks';
import {
    levelResult,
    needsLive,
    withOthersTogether,
    withoutRecorded,
    type LevelAsked,
    type LevelSample,
} from '@socio/shared/dashboards/level-results';
import type { MetricPlan, MetricRead } from '@socio/shared/dashboards/metric-expand';
import { mergeMetricResults, type ReadResult } from '@socio/shared/dashboards/metric-merge';
import { blockDays } from '@socio/shared/dashboards/recorded-notes';
import type { SpecCell, SpecColumn, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import type { SampleGroup } from '@socio/shared/metrics/samples';

const TODAY = '2026-12-10';
const UTC = { timeZone: 'UTC', today: TODAY };
const REGION: SpecColumn = { name: 'region', kind: 'select', role: 'group', field: 'region' };
const SUM = [{ name: 'open', op: 'sum' as const, field: 'amount' }];
const read = (metric: string, kind: MetricRead['kind']): MetricRead => ({
    metric,
    version: 1,
    kind,
    query: { source: 'entries', measures: [{ name: metric, op: 'sum', field: 'amount' }] },
    figure: {},
    value: metric,
    rows: {},
});
const OPEN = read('open', 'balance');
const plan = (more: Partial<MetricPlan> = {}): MetricPlan => ({
    reads: [read('open', 'balance'), read('paid', 'flow')],
    figures: [
        { metric: 'open', unit: { unit: 'number' }, read: 0 },
        { metric: 'paid', unit: { unit: 'number' }, read: 1 },
        { metric: 'share', unit: { unit: 'percent' }, numerator: 1, denominator: 0 },
    ],
    splits: [],
    sort: [],
    ...more,
});
/** A query's answer: its rows as the step and the group they are at, if any, and the amount. */
const answer = (metric: string, rows: SpecRow[], total: number | null, more: Partial<SpecResult> = {}): SpecResult => ({
    engine: 'sqlite',
    columns: [{ name: metric, kind: 'number', role: 'measure' }],
    rows,
    totals: { [metric]: total },
    truncated: false,
    ...UTC,
    sourceRange: { from: null, to: null },
    at: 1,
    cached: false,
    ...more,
});
const whole = (day: string, value: number | null): LevelSample =>
    value === null
        ? { day, state: 'failed', figure: null, groups: null }
        : { day, state: 'taken', figure: { value }, groups: null };
const split = (day: string, groups: SampleGroup[]): LevelSample => ({ day, state: 'taken', figure: null, groups });
const asked = (from: string, to: string, more: Partial<LevelAsked> = {}): LevelAsked => ({
    range: { from, to },
    splits: [],
    today: TODAY,
    recordedZone: 'UTC',
    shown: UTC,
    at: 5,
    ...more,
});
/** A level alone, merged as a block shows it. */
const alone = (result: ReadResult, more: Partial<MetricPlan> = {}) => {
    const { reads, figures } = plan();
    return mergeMetricResults({ ...plan(more), reads: [reads[0]!], figures: [figures[0]!] }, [result]);
};
const NIGHTS = {
    first: '2026-10-25',
    samples: [whole('2026-10-25', 70), whole('2026-10-31', 80), whole('2026-11-28', 100), whole('2026-11-30', null)],
};

it('draws each month at its end, says a day that isn’t its last, and today’s from the table', () => {
    const months = asked('2026-09-01', '2026-12-31', { bucket: 'month' });
    expect(needsLive(months)).toBe(true);
    const live = answer('open', [{ values: { open: 700 } }], 700);
    const result = alone(levelResult(months, { whole: NIGHTS, live }), { bucket: 'month' });
    expect(result.rows).toEqual([
        {
            values: { time: '2026-09-01', open: null },
            empty: { open: 'not_sampled' },
            recorded: { open: { notSampled: { since: '2026-10-25' } } },
        },
        { values: { time: '2026-10-01', open: 80 } },
        { values: { time: '2026-11-01', open: 100 }, recorded: { open: { sampledOn: '2026-11-28' } } },
        { values: { time: '2026-12-01', open: 700 }, now: true },
    ]);
    // Never added up: the whole is the level at the end.
    expect(result.totals).toEqual({ open: 700 });
    const past = alone(levelResult(asked('2026-10-01', '2026-11-29'), { whole: NIGHTS }));
    expect([past.rows, past.totals, past.totalsRecorded]).toEqual([
        [{ values: { open: 100 }, recorded: { open: { sampledOn: '2026-11-28' } } }],
        { open: 100 },
        { open: { sampledOn: '2026-11-28' } },
    ]);
    // A month the dates end in the middle of is of their last day, which is said; one they start in isn't.
    const mid = alone(levelResult(asked('2026-10-28', '2026-11-28', { bucket: 'month' }), { whole: NIGHTS }), {
        bucket: 'month',
    });
    expect(mid.rows).toEqual([
        { values: { time: '2026-10-01', open: 80 } },
        { values: { time: '2026-11-01', open: 100 }, recorded: { open: { sampledOn: '2026-11-28' } } },
    ]);
    expect(mid).not.toHaveProperty('totalsRecorded');
    // Days still to come aren't drawn.
    const days = levelResult(asked('2026-12-09', '2026-12-12', { bucket: 'day' }), { whole: NIGHTS, live });
    expect(alone(days, { bucket: 'day' }).rows.map(({ values }) => values.time)).toEqual(['2026-12-09', '2026-12-10']);
});

it('calls only a figure read from the table today’s, whatever the step and the answer’s own day', () => {
    const regions = [split('2026-12-05', [{ group: 'north', value: 60 }])];
    const nights = { first: '2026-10-25', samples: [...NIGHTS.samples, whole('2026-12-05', 90)] };
    const by = { bucket: 'month' as const, splits: [REGION] };
    const splits = { bucket: 'month' as const, splits: ['region'] };
    // December has today in it, but the dates end before: that night's figure, and not a part of anything.
    const early = levelResult(asked('2026-12-01', '2026-12-05', by), {
        whole: nights,
        split: { first: '2026-10-25', samples: regions },
    });
    const past = alone(early, splits);
    const recorded = { open: { sampledOn: '2026-12-05' } };
    expect(past.rows).toEqual([{ values: { time: '2026-12-01', region: 'north', open: 60 }, recorded }]);
    expect(past.subtotals!.time).toEqual([{ values: { time: '2026-12-01', open: 90 }, recorded }]);

    // December began in the workspace, and not yet where the answer is shown.
    const row = { values: { region: 'north', open: 700 } };
    const live = answer('open', [row], 700, { columns: [REGION, ...answer('open', [], null).columns] });
    const ahead = asked('2026-11-01', '2026-12-31', {
        ...by,
        today: '2026-12-01',
        shown: { timeZone: 'America/New_York', today: '2026-11-30' },
    });
    const current = alone(levelResult(ahead, { whole: NIGHTS, split: { samples: [] }, live }), splits);
    const months = (rows: readonly SpecRow[]) => rows.map(({ values, now }) => [values.time, values.open, now]);
    expect(months(current.rows)).toEqual([
        ['2026-11-01', null, undefined],
        ['2026-12-01', 700, true],
    ]);
    expect(months(current.subtotals!.time!)).toEqual([
        ['2026-11-01', 100, undefined],
        ['2026-12-01', 700, true],
    ]);
});

it('stands beside a flow, and is what a ratio divides by, with the day it is from', () => {
    const paid = (time: string, amount: number): SpecRow => ({ values: { paid_on: time, paid: amount } });
    const flow = answer('paid', [paid('2026-10-01', 40), paid('2026-11-01', 25)], 65, {
        columns: [
            { name: 'paid_on', kind: 'date', role: 'time' },
            { name: 'paid', kind: 'number', role: 'measure' },
        ],
    });
    const level = levelResult(asked('2026-09-01', '2026-11-30', { bucket: 'month' }), { whole: NIGHTS });
    const result = mergeMetricResults(plan({ bucket: 'month' }), [level, flow]);
    expect(result.rows.map(({ values: { open, paid, share } }) => [open, paid, share])).toEqual([
        [null, null, null],
        [80, 40, 0.5],
        [100, 25, 0.25],
    ]);
    const on = { sampledOn: '2026-11-28' };
    // The ratio itself is of all the dates: only a part of it is of that day.
    const recorded = { open: on, share: { ...on, ofPart: true } };
    expect(result.rows[2]!.recorded).toEqual(recorded);
    expect(result.rows[0]!.recorded!.share).toEqual({ notSampled: { since: '2026-10-25' } });
    expect(result.totalsRecorded).toEqual(recorded);
    // It holds past figures; one with only what the level is now doesn't.
    expect(result.sampled).toBe(true);
    const live = answer('open', [{ values: { open: 700 } }], 700);
    expect(alone(levelResult(asked('2026-12-01', '2026-12-31'), { whole: NIGHTS, live }))).not.toHaveProperty(
        'sampled',
    );
});

it('never counts the days of a step for a level, and does for what stands beside it', () => {
    const ask = asked('2026-10-28', '2026-12-31', { bucket: 'month' });
    const live = answer('open', [{ values: { open: 700 } }], 700);
    const level = levelResult(ask, { whole: NIGHTS, live });
    const only = alone(level, { bucket: 'month' });
    // December isn't over, but no days of it are missing from what is open today.
    expect(only.rows.map(({ partial, cut, now }) => [partial, cut, now])).toEqual([
        [undefined, undefined, undefined],
        [undefined, undefined, undefined],
        [undefined, undefined, true],
    ]);
    const chart = { x: 'time', bucket: 'month' as const, series: [{ column: 'open', label: 'Open' }] };
    expect(chartNote(only, chart, chartModel(only, chart))).toBeNull();
    expect(chartModel(only, chart).partial).toEqual([false, false, false]);
    const steps = ['2026-10-01', '2026-11-01', '2026-12-01'];
    const paid = answer(
        'paid',
        steps.map((paid_on) => ({ values: { paid_on, paid: 10 } })),
        30,
        {
            columns: [
                { name: 'paid_on', kind: 'date', role: 'time' },
                { name: 'paid', kind: 'number', role: 'measure' },
            ],
            window: { label: 'window', from: '2026-10-28', to: '2026-12-31', partial: true },
        },
    );
    const both = mergeMetricResults(plan({ bucket: 'month' }), [level, paid]).rows;
    // The flow's are of the days so far, so the row isn't of today.
    expect(both.map(({ partial, now }) => [partial, now])).toEqual([
        [undefined, undefined],
        [undefined, undefined],
        [true, undefined],
    ]);
    expect(both.map(({ cut }) => cut)).toEqual([[{ days: 4, of: 31 }], undefined, [{ days: 10, of: 31 }]]);
});

it('compares with what was recorded at the end of the earlier dates, each side with its own day', () => {
    const compared = plan({ compare: 'previous', bucket: 'month' });
    const level = { ...compared, reads: [compared.reads[0]!], figures: [compared.figures[0]!] };
    const now = levelResult(asked('2026-11-01', '2026-11-30', { bucket: 'month' }), { whole: NIGHTS });
    const earlierRange = { from: '2026-09-01', to: '2026-09-30' };
    const then = levelResult(asked(earlierRange.from, earlierRange.to, { bucket: 'month' }), { whole: NIGHTS });
    const steps = new Map([['2026-11-01', '2026-09-01']]);
    expect(mergeMetricResults(level, [now], { range: earlierRange, steps, results: [then] }).rows).toEqual([
        {
            values: { time: '2026-11-01', open: 100, 'open:previous': null },
            empty: { 'open:previous': 'not_sampled' },
            recorded: {
                open: { sampledOn: '2026-11-28' },
                'open:previous': { notSampled: { since: '2026-10-25' } },
            },
            // Which month that is: a client can't tell, and one from before all this isn't told.
            earlierStep: '2026-09-01',
        },
    ]);
});

it('keeps “other values” apart from the rows without one, last, also as it is now', () => {
    const north = { group: 'north', value: 5 };
    const other = { group: null, value: 2, other: true as const };
    const groups = { samples: [split('2026-11-30', [other, north, { group: null, value: 1 }])], first: '2026-11-30' };
    const months = asked('2026-10-01', '2026-12-31', { bucket: 'month', splits: [REGION] });
    const now = answer(
        'open',
        [
            { values: { region: 'north', open: 7 } },
            { values: { region: null, open: 3 } },
            { values: { region: 'ada@example.com', open: 10 } },
            { values: { region: 'gone', open: 4 } },
        ],
        24,
        { columns: [REGION, { name: 'open', kind: 'number', role: 'measure' }] },
    );
    const live = withOthersTogether(now, OPEN, 'region', (v) => v === null || v === 'north');
    const level = levelResult(months, { whole: { samples: [] }, split: groups, live });
    const result = alone(level, { bucket: 'month', splits: ['region'] });
    const seen = result.rows.map(({ values: { time, region, open }, other }) => [
        String(time).slice(5, 7),
        other ? 'other' : region,
        open,
    ]);
    // October wasn't recorded: empty for each group there is, with why.
    expect(seen).toEqual([
        ['10', 'north', null],
        ['10', null, null],
        ['10', 'other', null],
        ['11', 'north', 5],
        ['11', null, 1],
        ['11', 'other', 2],
        ['12', 'north', 7],
        ['12', null, 3],
        ['12', 'other', 14],
    ]);
    expect(result.rows[2]!.recorded).toEqual({ open: { notSampled: { since: '2026-11-30' } } });
    expect(JSON.stringify(result)).not.toMatch(/ada@|gone/);
    expect(result.subtotals!.region!.map(({ values }) => values.open)).toEqual([7, 3, 14]);
    expect(result.subtotals!.time!.map(({ values }) => values.open)).toEqual([null, null, 24]);
    // A figure that doesn't add up, or that lacks groups, is empty.
    const averaged = { ...OPEN, query: { source: 'entries', measures: [{ ...SUM[0]!, op: 'avg' }] } };
    const average = withOthersTogether(now, averaged as MetricRead, 'region', () => false);
    expect(average.rows).toEqual([{ values: { region: null }, figure: { value: null, cannotAdd: true }, other: true }]);
    const cut = withOthersTogether({ ...now, truncated: true }, OPEN, 'region', () => false);
    expect(cut.rows[0]!.figure).toEqual({ value: null, why: 'cut_short' });
});

it('says why a group another figure has is empty, and why there are no groups', () => {
    const gone: LevelSample = { day: '2026-11-30', state: 'too_many_groups', figure: null, groups: null };
    const ask = asked('2026-11-01', '2026-11-30', { splits: [REGION] });
    const level = levelResult(ask, { whole: NIGHTS, split: { samples: [gone] } });
    const why = { notSampled: { why: 'too_many_groups' } };
    const only = alone(level, { splits: ['region'] });
    expect([only.rows, only.ungrouped, only.totals]).toEqual([[], { open: why }, { open: 100 }]);
    const paid = answer('paid', [{ values: { region: 'north', paid: 9 } }], 9, {
        columns: [REGION, { name: 'paid', kind: 'number', role: 'measure' }],
    });
    const both = mergeMetricResults(plan({ splits: ['region'] }), [level, paid]);
    expect(both.rows).toEqual([
        {
            values: { region: 'north', open: null, paid: 9, share: null },
            empty: { open: 'not_sampled', share: 'not_sampled' },
            recorded: { open: why, share: why },
        },
    ]);
    // What no sample says: over some rows, not even the total.
    const never = (reason: 'filtered' | 'several_splits') =>
        alone(levelResult(ask, { whole: NIGHTS, never: reason }), { splits: ['region'] });
    expect(never('filtered').totalsRecorded).toEqual({ open: { notSampled: { never: 'filtered' } } });
    expect(never('several_splits')).toMatchObject({
        totals: { open: 100 },
        ungrouped: { open: { notSampled: { never: 'several_splits' } } },
    });
});

it('says why a group’s total is empty, of these dates, the earlier ones and by two splits', () => {
    const failed: LevelSample = { day: '2026-11-30', state: 'too_many_groups', figure: null, groups: null };
    const by = { first: '2026-10-25', samples: [split('2026-10-31', [{ group: 'n', value: 80 }]), failed] };
    const november = { notSampled: { why: 'too_many_groups' } };
    const note = { notSampled: { why: 'too_many_groups', last: '2026-10-31' } };
    const unknown = { values: { region: 'n', open: null }, empty: { open: 'not_sampled' }, recorded: { open: note } };
    const months = asked('2026-10-01', '2026-11-30', { bucket: 'month', splits: [REGION] });
    const level = levelResult(months, { whole: NIGHTS, split: by });
    const flags = { splits: ['region'], bucket: 'month' as const };
    expect(alone(level, flags).subtotals!.region).toEqual([unknown]);
    // Beside a flow, also for a group only the flow has.
    const DAY: SpecColumn = { name: 'day', kind: 'date', role: 'time' };
    const flow = answer('paid', [{ values: { day: '2026-11-01', region: 's', paid: 5 } }], 5, {
        columns: [DAY, REGION, { name: 'paid', kind: 'number', role: 'measure' }],
        subtotals: {
            day: [{ values: { day: '2026-11-01', paid: 5 } }],
            region: [{ values: { region: 's', paid: 5 } }],
        },
    });
    const both = mergeMetricResults(plan(flags), [level, flow]).subtotals!.region!;
    expect(both.map(({ values, empty, recorded }) => [values.region, empty?.open, recorded?.open])).toEqual([
        ['n', 'not_sampled', note],
        ['s', 'not_sampled', note],
    ]);
    const { reads, figures } = plan();
    const now = levelResult(asked('2026-10-31', '2026-10-31', { splits: [REGION] }), { whole: NIGHTS, split: by });
    const compared = mergeMetricResults(
        { ...plan({ splits: ['region'], compare: 'previous' }), reads: [reads[0]!], figures: [figures[0]!] },
        [now],
        {
            range: { from: '2026-11-01', to: '2026-11-30' },
            steps: new Map(),
            results: [
                levelResult(asked('2026-11-01', '2026-11-30', { splits: [REGION] }), { whole: NIGHTS, split: by }),
            ],
        },
    );
    expect(compared.rows).toMatchObject([
        { values: { open: 80, 'open:previous': null }, recorded: { 'open:previous': november } },
    ]);
    const KIND: SpecColumn = { ...REGION, name: 'kind', field: 'kind' };
    const two = levelResult(asked('2026-11-01', '2026-11-30', { splits: [REGION, KIND] }), {
        whole: NIGHTS,
        never: 'several_splits',
    });
    const paid = answer('paid', [{ values: { region: 's', kind: 'a', paid: 5 } }], 5, {
        columns: [REGION, KIND, { name: 'paid', kind: 'number', role: 'measure' }],
        subtotals: { region: [{ values: { region: 's', paid: 5 } }], kind: [{ values: { kind: 'a', paid: 5 } }] },
    });
    const { subtotals } = mergeMetricResults(plan({ splits: ['region', 'kind'] }), [two, paid]);
    const never = { recorded: { open: { notSampled: { never: 'several_splits' } } } };
    expect(subtotals).toMatchObject({ region: [never], kind: [never] });
});

it('has no step for dates that are all still to come, also in a month that has begun', () => {
    for (const bucket of ['day', 'month'] as const) {
        const later = levelResult(asked('2026-12-20', '2026-12-31', { bucket }), { whole: NIGHTS });
        expect(later.rows).toEqual([]);
        expect(alone(later, { bucket }).totalsEmpty).toEqual({ open: 'no_dates' });
    }
});

it('says whose days they are where the dashboard has others', () => {
    const shown = { timeZone: 'Asia/Tokyo', today: '2026-12-11' };
    const ask = asked('2026-11-01', '2026-11-30', { recordedZone: 'America/New_York', shown });
    expect(alone(levelResult(ask, { whole: NIGHTS }))).toMatchObject({ ...shown, recordedZone: 'America/New_York' });
    expect(alone(levelResult(asked('2026-11-01', '2026-11-30'), { whole: NIGHTS }))).not.toHaveProperty('recordedZone');
});

it('says in which zones its figures were recorded, once the workspace has changed its own', () => {
    const [before, now] = ['America/Los_Angeles', 'America/New_York'];
    const shown = { timeZone: now, today: TODAY };
    const nights = {
        first: '2026-10-25',
        samples: [
            { ...whole('2026-10-31', 80), takenAt: 1, timeZone: before },
            { ...whole('2026-11-30', 100), takenAt: 2, timeZone: now },
        ],
    };
    const of = (from: string, to: string, more: Partial<LevelAsked> = {}, live?: ReadResult) =>
        alone(
            levelResult(asked(from, to, { recordedZone: now, shown, ...more }), {
                whole: nights,
                ...(live ? { live } : {}),
            }),
            more.bucket ? { bucket: more.bucket as 'month' } : {},
        );
    expect(of('2026-10-01', '2026-10-31').recordedIn).toEqual([before]);
    expect(of('2026-10-01', '2026-11-30', { bucket: 'month' }).recordedIn).toEqual([before, now]);
    expect(of('2026-11-01', '2026-11-30')).not.toHaveProperty('recordedIn');
    // A dashboard of the old zone's days: the workspace's are still others.
    const old = { shown: { ...shown, timeZone: before } };
    expect(of('2026-10-01', '2026-10-31', old)).toMatchObject({ recordedZone: now, recordedIn: [before] });
    // What it is now is of the workspace's days, also beside an earlier figure from before.
    const live: ReadResult = { ...answer('open', [], 120), ...shown };
    const past = levelResult(asked('2026-10-01', '2026-10-31', { recordedZone: now, shown }), { whole: nights });
    const today = levelResult(asked('2026-12-01', '2026-12-31', { recordedZone: now, shown }), { whole: nights, live });
    const { reads, figures } = plan();
    const merged = mergeMetricResults({ ...plan(), reads: [reads[0]!], figures: [figures[0]!] }, [today], {
        range: { from: '2026-10-01', to: '2026-10-31' },
        steps: new Map(),
        results: [past],
    });
    expect(merged.recordedIn).toEqual([before, now]);
    expect(withoutRecorded(merged, 'Other')).not.toHaveProperty('recordedIn');
});

it('says when its groups were read, on the nights that had more than an hour to go', () => {
    const kept = (day: string, takenAt: string, timeZone = 'America/New_York') => ({
        ...split(day, [{ group: 'north', value: 60 }]),
        ...{ takenAt: Date.parse(takenAt), timeZone },
    });
    // Seven in the evening there, a quarter past eleven, and ten.
    const [october, november, december] = [
        kept('2026-10-31', '2026-10-31T23:00:00Z'),
        kept('2026-11-30', '2026-12-01T04:15:00Z'),
        kept('2026-12-05', '2026-12-06T03:00:00Z'),
    ];
    const nights = { first: '2026-10-25', samples: [october, november, december] };
    const of = (from: string, to: string, by: 'region' | null = 'region') =>
        alone(
            levelResult(asked(from, to, { bucket: 'month', ...(by ? { splits: [REGION] } : {}) }), {
                whole: { ...NIGHTS, samples: [{ ...whole('2026-10-31', 80), takenAt: 1, timeZone: 'UTC' }] },
                split: nights,
            }),
            { bucket: 'month', splits: by ? [by] : [] },
        );
    const when = ({ day, takenAt, timeZone }: typeof october) => ({ day, takenAt, timeZone });
    expect(of('2026-10-01', '2026-12-05').recordedEarly).toEqual([when(october), when(december)]);
    expect(of('2026-11-01', '2026-11-30')).not.toHaveProperty('recordedEarly');
    // Only what is shown: without the split, nothing of its reads.
    expect(of('2026-10-01', '2026-10-31', null)).not.toHaveProperty('recordedEarly');
    expect(withoutRecorded(of('2026-10-01', '2026-12-05'), 'Other')).not.toHaveProperty('recordedEarly');
    // A ratio only uses them, which don't add up in it anyway.
    const level = levelResult(asked('2026-10-01', '2026-10-31', { splits: [REGION] }), {
        whole: { samples: [] },
        split: nights,
    });
    const paid = answer('paid', [{ values: { region: 'north', paid: 6 } }], 6, { columns: [REGION] });
    const { figures } = plan();
    const ratio = mergeMetricResults(plan({ splits: ['region'], figures: [figures[2]!] }), [level, paid]);
    expect(ratio.recordedEarly).toEqual([{ ...when(october), ofPart: true }]);
});

it('gives a client from before no figure of another day, and a name for the other values', () => {
    const cells = (values: Record<string, SpecCell>, more: Partial<SpecRow> = {}): SpecRow => ({ values, ...more });
    const late = { recorded: { open: { sampledOn: '2026-11-28' } } };
    const result = answer(
        'open',
        [cells({ region: null, open: 5 }, { other: true, cannotAdd: ['late'] }), cells({ region: 'a', open: 6 }, late)],
        11,
        {
            columns: [REGION, { name: 'open', kind: 'number', role: 'measure' }],
            totalsRecorded: late.recorded,
            sampled: true,
            subtotals: { region: [cells({ region: null, open: 5 }, { other: true })] },
        },
    );
    const old = withoutRecorded(result, 'Other values');
    expect(old.rows).toEqual([
        { values: { region: 'Other values', open: 5 } },
        { values: { region: 'a', open: null }, empty: { open: 'not_sampled' } },
    ]);
    expect([old.totals, old.totalsEmpty]).toEqual([{ open: null }, { open: 'not_sampled' }]);
    expect(old.subtotals!.region![0]!.values.region).toBe('Other values');
    expect(JSON.stringify(old)).not.toMatch(/recorded|"sampled/i);
});

it('marks a balance whose groups add up to its total, and no average, ratio or flow', () => {
    const base = plan();
    const [open] = base.reads;
    const marked = (measures: object[], value: unknown, kind = 'balance') => {
        const read = { ...open!, kind, value, query: { ...open!.query, measures } } as MetricPlan['reads'][number];
        const alone = { ...base, reads: [read], figures: [base.figures[0]!] };
        const results = [levelResult(asked('2026-11-01', '2026-11-30'), { whole: NIGHTS })];
        return mergeMetricResults(alone, results).columns.find(({ name }) => name === 'open')!.adds;
    };
    const total = { name: 'total', op: 'sum', field: 'amount' };
    const n = { name: 'n', op: 'count' };
    expect(marked([total], 'total')).toBe(true);
    expect(marked([total, { ...total, name: 'paid' }], { sub: ['total', 'paid'] })).toBe(true);
    expect(marked([n], 'n')).toBe(true);
    expect(marked([{ ...total, op: 'avg' }], 'total')).toBeUndefined();
    expect(marked([{ ...n, op: 'count_distinct', field: 'buyer' }], 'n')).toBeUndefined();
    expect(marked([total, n], { div: ['total', 'n'] })).toBeUndefined();
    expect(marked([total], 'total', 'flow')).toBeUndefined();
});

it('says of a level, and of what divides by one, that the earlier figure is of one day, and of a level’s own', () => {
    const results = [levelResult(asked('2026-11-01', '2026-11-30'), { whole: NIGHTS }), answer('paid', [], 5)];
    const earlier = { range: { from: '2026-10-02', to: '2026-10-31' }, steps: new Map(), results };
    const { columns } = mergeMetricResults(plan({ compare: 'previous' }), results, earlier as never);
    expect(columns.map(({ name, ofDay }) => [name, ofDay])).toEqual([
        ...[
            ['open', true],
            ['open:previous', true],
        ],
        ...[
            ['paid', undefined],
            ['paid:previous', undefined],
        ],
        ...[
            ['share', undefined],
            ['share:previous', true],
        ],
    ]);
});

it('says the days of a period’s ratio to a level, now and earlier, and none of the level', () => {
    const of = (range: { from: string; to: string }) => [
        levelResult(asked(range.from, range.to), { whole: NIGHTS }),
        answer('paid', [], 5, { window: { label: 'own', ...range, partial: false } }),
    ];
    const range = { from: '2026-10-02', to: '2026-10-31' };
    const earlier = { range, steps: new Map(), results: of(range) };
    const now = of({ from: '2026-11-01', to: '2026-11-30' });
    const merged = mergeMetricResults(plan({ compare: 'previous' }), now, earlier as never);
    const days = (...columns: string[]) => blockDays(merged, columns)?.values.days;
    const [november, october] = [days('paid'), days('paid:previous')];
    expect([november, october].map((one) => String(one).replaceAll(/\s/g, ' '))).toEqual([
        'November 1 – 30',
        'October 2 – 31',
    ]);
    expect([days('share'), days('share:previous'), days('share', 'share:previous')]).toEqual([
        november,
        october,
        november,
    ]);
    expect([days('open'), days('open:previous'), days('paid', 'share:previous')]).toEqual(Array(3).fill(undefined));
});

// @vitest-environment jsdom
import axe from 'axe-core';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { BarChart, DashboardBlocks, DataTable, LineChart, StatTile } from '@socio/plugin-ui/blocks';
import type { ReadDefinition } from '@socio/shared/dashboards/definition';
import type { SpecColumn, SpecResult, SpecRow, SpecWindow } from '@socio/shared/dataset-query/result';
import type { NotSampled } from '@socio/shared/metrics/samples';

// A level's past figures on a dashboard: the day one is from when that isn't its
// period's last, or why there is none, on every kind of block that shows one.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root | undefined;
let host: HTMLDivElement;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
});
afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    host.remove();
});
function render(node: ReactNode) {
    root ??= createRoot(host);
    act(() => root!.render(<main>{node}</main>));
    return host;
}

const usd = { kind: 'currency', currency: 'USD', role: 'measure' } as const;
const OPEN: SpecColumn = { name: 'open', measure: 'open', ...usd };
const BEFORE: SpecColumn = { ...OPEN, name: 'open:previous_month', window: 'previous_month' };
const MONTH: SpecColumn = { name: 'month', kind: 'date', role: 'time' };
const REGION: SpecColumn = { name: 'region', kind: 'select', role: 'group', options: [{ id: 'west', label: 'West' }] };
const NOVEMBER = { label: 'between', from: '2026-11-01', to: '2026-11-30', partial: false };
const FALL = { ...NOVEMBER, from: '2026-08-01' };

const answer = (columns: SpecColumn[], rows: SpecRow[], more: Partial<SpecResult> = {}): SpecResult => ({
    ...{ engine: 'sqlite', columns, rows, totals: null, truncated: false, timeZone: 'UTC', today: '2026-12-10' },
    ...{ sourceRange: { from: '2026-11-01', to: '2026-11-30' }, at: 1, cached: false, window: NOVEMBER },
    ...more,
});
const on = (sampledOn: string) => ({ open: { sampledOn } });
const none = (notSampled: NotSampled = {}) => ({ open: { notSampled } });
const notes = () => [...host.querySelectorAll('[data-slot="block-recorded"]')].map((note) => note.textContent);
const cells = () =>
    [...host.querySelectorAll('tbody tr')].map((row) => [...row.querySelectorAll('th, td')].map((c) => c.textContent));

const tile = (total: number | null, more: Partial<SpecResult> = {}, comparison?: string) =>
    render(
        <StatTile
            label="Open orders"
            measure="open"
            result={answer([OPEN, BEFORE], [], { totals: { open: total, 'open:previous_month': 70_000 }, ...more })}
            {...(comparison ? { comparison, comparisonLabel: 'vs previous month' } : {})}
        />,
    ).querySelector('.data-tile')!;

it('says on a tile which day its figure is from, or why there is none', () => {
    expect(tile(81_200).textContent).toBe('Open orders$81,200');
    expect(tile(81_200, { totalsRecorded: on('2026-11-28') }).textContent).toBe(
        'Open orders$81,200Recorded on November 28.',
    );
    const why = (note: NotSampled, more: Partial<SpecResult> = {}) =>
        tile(null, { totalsRecorded: none(note), ...more }).querySelector('.block-state')!.textContent;
    expect(why({ last: '2026-11-03' })).toBe('Not recorded at the end of November. Last recorded November 3.');
    expect(why({ since: '2026-12-01' })).toBe('Kept since December 1.');
    expect(why({}, { window: { ...NOVEMBER, from: '2026-11-30' } })).toBe('Not recorded that day.');
    expect(why({}, { window: { ...NOVEMBER, from: '2026-11-20' } })).toBe('Not recorded at the end of this period.');
    expect(why({}, { window: { ...NOVEMBER, from: '2025-01-01', to: '2025-12-31' } })).toBe(
        'Not recorded at the end of 2025.',
    );
    const quarter = why({}, { window: { ...NOVEMBER, from: '2026-07-01', to: '2026-09-30' } });
    expect(quarter!.replaceAll(/\s/g, ' ')).toBe('Not recorded at the end of Jul – Sep 2026.');
    expect(why({ why: 'timed_out' })).toBe('Not recorded: reading it took too long.');
    expect(why({ why: 'unit_changed' })).toBe('Not recorded: its unit changed and its owner hasn’t confirmed it.');
    expect(why({ why: 'owner_left' })).toBe('Not recorded: its owner had left.');
    expect(why({ why: 'owner_no_access' })).toBe('Not recorded: its owner could no longer read the data.');
    expect(why({ never: 'filtered' })).toBe('Not recorded for a part of the rows: only for all of them.');
});

it('says on a tile marked partial which days it is of', () => {
    const lines = (window: Partial<SpecWindow>, more: Partial<SpecResult> = {}) => {
        const drawn = tile(81_200, { window: { ...NOVEMBER, partial: true, ...window }, ...more });
        return [
            drawn.textContent!.includes('Partial'),
            drawn.querySelector('.tile-line')?.textContent.replaceAll(/\s/g, ' '),
        ];
    };
    const DECEMBER = { label: 'this_month', from: '2026-12-01', to: '2026-12-31' };
    // Up to today, however long the period goes on.
    expect(lines(DECEMBER)).toEqual([true, 'December 1 – 10, so far.']);
    expect(lines({ ...DECEMBER, to: '2026-12-10' })).toEqual([true, 'December 1 – 10, so far.']);
    expect(lines({ label: 'today', from: '2026-12-10', to: '2026-12-10' })).toEqual([true, 'December 10, so far.']);
    expect(lines({ from: '2025-12-11', to: '2026-12-10' })).toEqual([
        true,
        'December 11, 2025 – December 10, 2026, so far.',
    ]);
    expect(lines({ partial: false })).toEqual([false, undefined]);
    expect(tile(null, { window: { ...DECEMBER, partial: true } }).querySelector('.tile-line')).toBeNull();
});

it('says on a tile when the figure it is compared with is of another day, or missing', () => {
    const windows = [{ label: 'previous_month', from: '2026-10-01', to: '2026-10-31', partial: false }];
    const before = (note: object, value: number | null) =>
        [
            ...tile(
                77_000,
                {
                    windows,
                    totals: { open: 77_000, 'open:previous_month': value },
                    totalsRecorded: { 'open:previous_month': note } as SpecResult['totalsRecorded'],
                },
                'open:previous_month',
            ).querySelectorAll('.tile-line'),
        ].map((line) => line.textContent);
    expect(before({ sampledOn: '2026-10-29' }, 70_000)).toEqual([
        'Up10.0%vs previous month',
        'Compared with the figure recorded on October 29.',
    ]);
    expect(before({ notSampled: {} }, null)).toEqual(['Nothing to compare with. Not recorded at the end of October.']);
});

const months = [
    { values: { month: '2026-08-01', open: 60_000 } },
    { values: { month: '2026-09-01', open: null }, recorded: none({ why: 'timed_out' }) },
    { values: { month: '2026-10-01', open: 70_000 } },
    { values: { month: '2026-11-01', open: 81_200 }, recorded: on('2026-11-28') },
];
const chart = { x: 'month', xLabel: 'Month', bucket: 'month' as const, series: [{ column: 'open', label: 'Open' }] };

it('leaves a gap in a line, keeps a lone day visible, and says both under the chart', async () => {
    const lone = [months[0]!, months[1]!, months[2]!, { ...months[1]!, values: { month: '2026-11-01', open: null } }];
    render(<LineChart title="Open orders" {...chart} result={answer([MONTH, OPEN], lone, { window: FALL })} />);
    const line = host.querySelector('path.line')!.getAttribute('d')!;
    expect(line.match(/M/g)).toHaveLength(2);
    expect(line).not.toContain('L');
    expect(host.querySelectorAll('circle.lone')).toHaveLength(1);
    expect(notes()).toEqual(['Not recorded in September 2026 and November 2026: reading it took too long.']);

    render(<LineChart title="Open orders" {...chart} result={answer([MONTH, OPEN], months, { window: FALL })} />);
    expect(notes()).toEqual([
        'Recorded before the period’s last day: Nov 2026 (November 28).',
        'Not recorded in September 2026: reading it took too long.',
    ]);
    // The readout has the day too, since the note names only a few.
    const svg = host.querySelector('svg[tabindex]')!;
    act(() => svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })));
    expect(host.querySelector('[aria-live="polite"]')!.textContent).toContain('Open $81,200 (Nov 28)');
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Table')!.click());
    expect(cells()).toEqual([
        ['Aug 2026', '$60,000'],
        ['Sep 2026', '—'],
        ['Oct 2026', '$70,000'],
        ['Nov 2026', '$81,200 Nov 28'],
    ]);
    const found = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
    expect(found.violations).toEqual([]);
});

const byRegion = (rows: SpecRow[], more: Partial<SpecResult> = {}) =>
    render(
        <DataTable
            title="By region"
            label={{ column: 'region', label: 'Region' }}
            columns={[{ column: 'open', label: 'Open orders' }]}
            result={answer([REGION, OPEN], rows, more)}
        />,
    );

it('says once that the other values have no figure since theirs don’t add up, and nothing where they have one', () => {
    const others = (open: number | null, more: Partial<SpecRow> = {}) => ({
        ...{ values: { region: null, open }, other: true as const },
        ...(open === null ? { cannotAdd: ['open'] } : {}),
        ...more,
    });
    const north = { values: { region: 'North', open: 50_000 } };
    const line = 'There’s no figure for Other values, because these figures can’t be added up.';
    const said = (row: SpecRow, more: Partial<SpecResult> = {}) => {
        byRegion([north, row], { sampled: true, ...more });
        return notes();
    };
    expect(said(others(null))).toEqual([line]);
    expect(cells()[1]).toEqual(['Other values', '—']);
    // A figure that adds up, or is today's; a row without a value; one with a reason of its own.
    expect(said(others(2000))).toEqual([]);
    expect(said({ values: { region: null, open: null } })).toEqual([]);
    expect(said(others(null, { empty: { open: 'no_level' } }))).toEqual([
        'No figure for Other values: no row says how much there is.',
    ]);
    expect(said(others(null, { empty: { open: 'not_sampled' }, recorded: none({ why: 'timed_out' }) }))).toEqual([
        'Not recorded for Other values: reading it took too long.',
    ]);
    // Empty for a reason the server doesn't tell, such as a sum too large, it isn't known; nor where one row of them is.
    expect(said(others(null, { cannotAdd: undefined }))).toEqual([]);
    expect(said(others(null, { cannotAdd: ['late'] }))).toEqual([]);
    // By month too: none before the figure of today, and nothing where it isn't the last one there is.
    const month = (time: string, open: number | null) => others(open, { values: { month: time, region: null, open } });
    const monthly = (...rows: SpecRow[]) => {
        byRegion(rows, { sampled: true, columns: [MONTH, REGION, OPEN] });
        return notes();
    };
    expect(monthly(month('2026-10-01', null), month('2026-11-01', null), month('2026-12-01', 3000))).toEqual([
        'There are no earlier figures for Other values, because these figures can’t be added up.',
    ]);
    expect(monthly(month('2026-10-01', null), month('2026-11-01', null))).toEqual([line]);
    expect(monthly(month('2026-10-01', 3000), month('2026-11-01', null))).toEqual([]);
    const untold = { ...month('2026-12-01', null), cannotAdd: undefined };
    expect(monthly(month('2026-11-01', null), untold)).toEqual([]);
    // Each figure from its own first month: the one with an earlier start is no reason to say nothing.
    const two = (...figures: Array<[open: number | null, late: number | null]>) => {
        const rows = figures.map(([open, late], i) => ({
            ...{ values: { month: `2026-1${i}-01`, region: null, open, late }, other: true as const },
            cannotAdd: [...(open === null ? ['open'] : []), ...(late === null ? ['late'] : [])],
        }));
        render(
            <DataTable
                title="By region"
                label={{ column: 'region', label: 'Region' }}
                columns={[
                    { column: 'open', label: 'Open orders' },
                    { column: 'late', label: 'Late orders' },
                ]}
                result={answer([MONTH, REGION, OPEN, { ...OPEN, name: 'late' }], rows, { sampled: true })}
            />,
        );
        return notes();
    };
    const earlier = 'There are no earlier figures for Other values, because these figures can’t be added up.';
    expect(two([null, null], [200, null], [120, 120])).toEqual([earlier]);
    const under = (text: string, label: string) => text.replace('Other values', `Other values under ${label}`);
    expect(two([null, null], [null, null], [120, null])).toEqual([
        under(earlier, 'Open orders'),
        under(line, 'Late orders'),
    ]);
    expect(two([null, 200], [null, null], [120, 120])).toEqual([under(earlier, 'Open orders')]);
    // A chart says it under itself.
    const props = { title: 'By region', x: 'region', xLabel: 'Region', series: chart.series };
    render(<BarChart {...props} result={answer([REGION, OPEN], [north, others(null)], { sampled: true })} />);
    expect(notes()).toEqual([line]);
});

it('tells the values that aren’t choices from the empty ones, and says the day in a table', () => {
    const recorded = on('2026-11-28');
    byRegion(
        [
            { values: { region: 'North', open: 50_000 }, recorded },
            { values: { region: null, open: 1000 }, recorded },
            { values: { region: null, open: 2000 }, recorded, other: true },
        ],
        { totals: { open: 81_200 } },
    );
    expect(cells()).toEqual([
        ['North', '$50,000 Nov 28'],
        ['No value', '$1,000 Nov 28'],
        ['Other values', '$2,000 Nov 28'],
        ['Total', '$81,200'],
    ]);
    expect(notes()).toEqual(['A small date is the day a figure was recorded, when that isn’t its period’s last day.']);
    // On a chart's axis as in a table.
    const rows = [{ values: { region: null, open: 2000 }, recorded, other: true as const }];
    render(
        <BarChart
            title="By region"
            x="region"
            xLabel="Region"
            series={chart.series}
            result={answer([REGION, OPEN], rows)}
            view="table"
        />,
    );
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Table')!.click());
    expect(cells()[0]).toEqual(['Other values', '$2,000']);
    expect(notes()).toEqual(['Recorded on November 28.']);
});

it('says the day once where all figures of a table are of it', () => {
    const recorded = on('2026-11-28');
    const rows = [
        { values: { region: 'North', open: 50_000 }, recorded },
        { values: { region: 'South', open: 31_200 }, recorded },
    ];
    byRegion(rows, { totals: { open: 81_200 }, totalsRecorded: recorded });
    expect(cells()).toEqual([
        ['North', '$50,000'],
        ['South', '$31,200'],
        ['Total', '$81,200'],
    ]);
    expect(notes()).toEqual(['Recorded on November 28.']);
    // An empty figure is of no day.
    byRegion([...rows, { values: { region: 'west', open: null }, recorded: none({ why: 'timed_out' }) }]);
    expect(cells().map(([, open]) => open)).toEqual(['$50,000', '$31,200', '—']);
    expect(notes()).toEqual(['Recorded on November 28.', 'Not recorded for West: reading it took too long.']);
    byRegion([rows[0]!, { ...rows[1]!, recorded: on('2026-11-27') }]);
    expect(cells().map(([, open]) => open)).toEqual(['$50,000 Nov 28', '$31,200 Nov 27']);
});

it('says of a ratio that it uses a figure of that day', () => {
    const uses = { open: { sampledOn: '2026-11-28', ofPart: true as const } };
    expect(tile(81_200, { totalsRecorded: uses }).querySelector('.tile-line')!.textContent).toBe(
        'Uses a figure recorded on November 28.',
    );
    byRegion([{ values: { region: 'North', open: 50_000 }, recorded: uses }]);
    expect(notes()).toEqual(['Uses a figure recorded on November 28.']);
    const before = { values: { month: '2026-10-01', open: 70_000 } };
    const rows = [before, { values: { month: '2026-11-01', open: 81_200 }, recorded: uses }];
    render(<LineChart title="Rate" {...chart} result={answer([MONTH, OPEN], rows, { window: FALL })} />);
    expect(notes()).toEqual(['Uses figures recorded before the period’s last day: Nov 2026 (November 28).']);
});

it('names the column a reason is of beside others that have figures', () => {
    const SALES: SpecColumn = { name: 'sales', measure: 'sales', ...usd };
    const rows = ['2026-10-01', '2026-11-01'].map((month) => ({
        values: { month, open: month === '2026-10-01' ? null : 81_200, sales: 5000 },
        ...(month === '2026-10-01' ? { recorded: none({ why: 'timed_out' }) } : {}),
    }));
    const table = (more: Partial<SpecResult>, of: SpecRow[] = rows) =>
        render(
            <DataTable
                title="By month"
                label={{ column: 'month', label: 'Month', bucket: 'month' }}
                columns={[
                    { column: 'open', label: 'Open orders' },
                    { column: 'sales', label: 'Sales' },
                ]}
                result={answer([MONTH, OPEN, SALES], of, { window: { ...FALL, from: '2026-10-01' }, ...more })}
            />,
        );
    table({});
    expect(notes()).toEqual(['Not recorded for Open orders in October 2026: reading it took too long.']);
    // The total is empty as its last month is, which says it.
    const late = none({ why: 'timed_out' });
    const last = [{ values: { ...rows[0]!.values, open: 7000 } }, { values: rows[1]!.values, recorded: late }];
    table({ totals: { open: null, sales: 10_000 }, totalsRecorded: late }, last);
    expect(notes()).toEqual(['Not recorded for Open orders in November 2026: reading it took too long.']);
});

it('says once why a level isn’t recorded by a field, with the field’s label', () => {
    const empty = () => host.querySelector('[data-state="empty"]')!.textContent;
    byRegion([], { ungrouped: none({ why: 'too_slow' }), totals: { open: 81_200 } });
    expect(empty()).toBe('By Region is no longer recorded: it takes too long to read.');
    byRegion([], { ungrouped: none({ why: 'too_many_groups' }) });
    expect(empty()).toBe('Not recorded: more than 50 groups.');
    byRegion([], { ungrouped: none({ why: 'other_values' }) });
    expect(empty()).toBe('Not recorded: some values aren’t on the field’s list.');
    byRegion([], { ungrouped: none({ never: 'not_a_choice' }) });
    expect(empty()).toBe('Not recorded by Region: only fields with a list of choices are.');
    byRegion([], { ungrouped: none({ never: 'too_many_splits' }) });
    expect(empty()).toBe('Not recorded by Region: at most 5 fields are.');
});

it('names the periods a reason is of, and counts the rest', () => {
    const rows = ['02', '03', '04', '05', '06', '07', '08'].map((m) => ({
        values: { month: `2026-${m}-01`, open: null },
        recorded: none(),
    }));
    const last = { values: { month: '2026-09-01', open: 5000 } };
    render(
        <DataTable
            title="By month"
            label={{ column: 'month', label: 'Month', bucket: 'month' }}
            columns={[{ column: 'open', label: 'Open orders' }]}
            result={answer([MONTH, OPEN], [...rows, last], { window: { ...FALL, from: '2026-02-01' } })}
        />,
    );
    expect(notes()).toEqual(['Not recorded at the end of February 2026, March 2026, April 2026, and 4 more.']);
});

it('says whose days they are only where the dashboard has another zone, and binds a figure with its day', () => {
    const def = {
        ...{ schema: 1, title: 'Acme', sources: {} },
        layout: { rows: [{ blocks: ['open'] }, { blocks: ['words'] }] },
        blocks: {
            open: { type: 'tiles', title: 'Now', query: {}, tiles: [{ label: 'Open orders', measure: 'open' }] },
            words: { type: 'text', title: 'Words', markdown: 'There were {{ tile.open.open }} open.' },
        },
    } as unknown as ReadDefinition;
    const draw = (more: Partial<SpecResult>) =>
        render(
            <DashboardBlocks
                def={def}
                run={
                    {
                        ...{ params: {}, timeZone: 'UTC', checks: [], at: 1 },
                        blocks: {
                            open: {
                                status: 'ok',
                                result: answer([OPEN], [], {
                                    totals: { open: 81_200 },
                                    totalsRecorded: on('2026-11-28'),
                                    ...more,
                                }),
                            },
                        },
                    } as never
                }
                loadDetail={() => Promise.reject(new Error('none'))}
                open={{}}
                onOpen={() => undefined}
            />,
        );
    draw({});
    expect(host.querySelector('.block-prose')!.textContent).toBe('There were $81,200 (Nov 28) open.');
    expect(host.querySelector('[data-slot="block-recorded-zone"]')).toBeNull();
    draw({ recordedZone: 'America/New_York' });
    expect(host.querySelector('[data-slot="block-recorded-zone"]')!.textContent).toBe(
        'Days are in the workspace’s time zone, Eastern Time.',
    );
    // Zones whose rules have changed: named by the ones they have now.
    for (const [recordedZone, name] of [
        ['Europe/Kyiv', 'Eastern European Time'],
        ['Europe/Lisbon', 'Western European Time'],
    ] as const) {
        draw({ recordedZone });
        expect(host.querySelector('[data-slot="block-recorded-zone"]')!.textContent).toBe(
            `Days are in the workspace’s time zone, ${name}.`,
        );
    }
    draw({ timeZone: 'America/New_York', recordedZone: 'UTC' });
    expect(host.querySelector('[data-slot="block-recorded-zone"]')!.textContent).toBe(
        'Days are in the workspace’s time zone, UTC.',
    );
    // Once the workspace has changed its zone: its own only where a figure is of its days.
    const lines = () =>
        [...host.querySelectorAll('[data-slot="block-recorded-zone"]')].map(({ textContent }) => textContent);
    const [before, now] = ['America/Los_Angeles', 'America/New_York'];
    const was = 'Some figures were recorded in Pacific Time, the workspace’s time zone at the time.';
    draw({ timeZone: now, recordedIn: [before] });
    expect(lines()).toEqual(['Recorded in Pacific Time.']);
    draw({ timeZone: now, recordedIn: [before, now] });
    expect(lines()).toEqual([was]);
    draw({ recordedZone: now, recordedIn: [before] });
    expect(lines()).toEqual(['Recorded in Pacific Time.']);
    draw({ recordedZone: now, recordedIn: [before, now] });
    expect(lines()).toEqual(['Days are in the workspace’s time zone, Eastern Time.', was]);
    // When its groups were read, where the day still had hours to go.
    const early = (day: string, at: string) => ({ day, takenAt: Date.parse(at), timeZone: now });
    const november = early('2026-11-30', '2026-11-30T23:42:00Z');
    draw({ timeZone: now, recordedEarly: [november] });
    expect(lines().map((line) => line!.replace(/\s/g, ' '))).toEqual([
        'The figures by group were recorded on November 30 at 6:42 PM, before the day ended and before the total, so they may not add up to it.',
    ]);
    draw({ timeZone: now, recordedEarly: [early('2026-10-31', '2026-10-31T23:05:00Z'), november] });
    expect(lines().map((line) => line!.replace(/\s/g, ' '))).toEqual([
        'The figures by group were recorded before the day ended and before the total, so they may not add up to it: October 31 at 7:05 PM and November 30 at 6:42 PM.',
    ]);
    draw({ timeZone: now, recordedEarly: [{ ...november, ofPart: true }] });
    expect(lines().map((line) => line!.replace(/\s/g, ' '))).toEqual([
        'Uses figures recorded on November 30 at 6:42 PM, before the day ended.',
    ]);
    // It may have changed more than once: all are named.
    const twice = [before, 'America/Chicago'];
    draw({ timeZone: now, recordedIn: twice });
    expect(lines()).toEqual(['Recorded in Pacific Time and Central Time.']);
    draw({ timeZone: now, recordedIn: [...twice, now] });
    expect(lines()).toEqual([
        'Some figures were recorded in Pacific Time and Central Time, the workspace’s time zones at the time.',
    ]);
    // One name for both says nothing of a change.
    draw({ timeZone: now, recordedIn: ['America/Detroit'] });
    expect(lines()).toEqual([]);
});

// What a reason or a day is of -----------------------------------------------

const OCTOBER = { label: 'previous_month', from: '2026-10-01', to: '2026-10-31', partial: false };
const SALES: SpecColumn = { ...OPEN, name: 'sales', measure: 'sales' };
const late: NotSampled = { why: 'timed_out' };
const recordedAs = (notes: Record<string, object>) => ({ recorded: notes }) as Pick<SpecRow, 'recorded'>;

it('dates a chart’s totals in its table, and says why one is missing', () => {
    const rows = [{ values: { region: 'west', open: 50_000 }, recorded: on('2026-11-28') }];
    const draw = (more: Partial<SpecResult>, series = chart.series) =>
        render(
            <BarChart
                title="By region"
                x="region"
                xLabel="Region"
                series={series}
                result={answer([REGION, OPEN, SALES], rows, more)}
                view="table"
            />,
        );
    draw({ totals: { open: 81_200 }, totalsRecorded: on('2026-11-29') });
    expect(cells()).toEqual([
        ['West', '$50,000 Nov 28'],
        ['Total', '$81,200 Nov 29'],
    ]);
    expect(notes()).toEqual(['A small date is the day a figure was recorded, when that isn’t its period’s last day.']);
    draw({ totals: { open: null, sales: 9000 }, totalsRecorded: none(late) }, [
        ...chart.series,
        { column: 'sales', label: 'Sales' },
    ]);
    expect(notes().at(-1)).toBe('Not recorded for Open and Total: reading it took too long.');
});

it('names the earlier period a missing comparison is of, whole, by group and by step', () => {
    const before = { column: 'open:previous_month', label: 'Before' };
    const table = (rows: SpecRow[], more: Partial<SpecResult> = {}, label = { column: 'region', label: 'Region' }) =>
        render(
            <DataTable
                title="Before"
                label={label}
                columns={[before]}
                result={answer([label.column === 'month' ? MONTH : REGION, OPEN, BEFORE], rows, {
                    windows: [OCTOBER],
                    ...more,
                })}
            />,
        );
    const gone = recordedAs({ 'open:previous_month': { notSampled: {} } });
    const west = { values: { region: 'west', open: 5, 'open:previous_month': null }, ...gone };
    table([west]);
    expect(notes()).toEqual(['Not recorded at the end of October 2026.']);
    table([west, { values: { region: 'East', open: 5, 'open:previous_month': 4 } }]);
    expect(notes()).toEqual(['Not recorded for West at the end of October 2026.']);
    const month = { column: 'month', label: 'Month', bucket: 'month' as const };
    const values = { open: 5, 'open:previous_month': null };
    const steps = [
        { values: { month: '2026-10-01', ...values }, earlierStep: '2026-08-01', ...gone },
        { values: { month: '2026-11-01', ...values, 'open:previous_month': 3 } },
    ];
    const windows = [{ ...OCTOBER, from: '2026-08-01', to: '2026-09-30' }];
    table(steps, { window: { ...NOVEMBER, from: '2026-10-01' }, windows }, month);
    expect(notes()).toEqual(['Not recorded at the end of August 2026.']);
    // Without the step's own dates, none is claimed.
    table([{ values: steps[0]!.values, ...gone }], { windows }, month);
    expect(notes()).toEqual(['Not recorded at the end of the earlier period.']);
});

it('keeps each reason and last day with the figures they are of', () => {
    const columns = [
        { column: 'open', label: 'Open' },
        { column: 'sales', label: 'Sales' },
    ];
    const table = (rows: SpecRow[]) =>
        render(
            <DataTable
                title="Both"
                label={{ column: 'month', label: 'Month', bucket: 'month' }}
                columns={columns}
                result={answer([MONTH, OPEN, SALES], rows, { window: { ...FALL, from: '2026-10-01' } })}
            />,
        );
    const missing = (last?: string) => ({ notSampled: last ? { last } : {} });
    const row = (month: string, recorded: Record<string, object>) => ({
        values: { month, open: 'open' in recorded ? null : 1, sales: 'sales' in recorded ? null : 1 },
        ...recordedAs(recorded),
    });
    table([row('2026-11-01', { open: missing('2026-11-01'), sales: missing('2026-11-20') })]);
    expect(notes()).toEqual(['Not recorded at the end of November.']);
    table([row('2026-11-01', { open: missing('2026-11-01'), sales: missing('2026-11-01') })]);
    expect(notes()).toEqual(['Not recorded at the end of November. Last recorded November 1.']);
    // Crossed: not “Open and Sales in October and November”.
    table([row('2026-10-01', { open: missing() }), row('2026-11-01', { sales: missing() })]);
    expect(notes()).toEqual([
        'Not recorded for Open at the end of October 2026.',
        'Not recorded for Sales at the end of November 2026.',
    ]);
});

it('says a last recorded day only when it is the total’s too', () => {
    const said = (last: string, more: Partial<SpecResult>, rows: SpecRow[]) => {
        render(
            <DataTable
                title="By region"
                label={{ column: 'region', label: 'Region' }}
                columns={[
                    { column: 'open', label: 'Open' },
                    { column: 'sales', label: 'Sales' },
                ]}
                result={answer([REGION, OPEN, SALES], rows, {
                    totals: { open: null, sales: 5 },
                    totalsRecorded: none({ last }),
                    ...more,
                })}
            />,
        );
        return notes();
    };
    const row = { values: { region: 'west', open: null, sales: 5 } };
    const empty = none({ last: '2026-11-01' });
    // Groups and wholes are recorded apart: of all groups at once, and of one.
    expect(said('2026-11-20', { ungrouped: empty }, [row])).toEqual(['Not recorded for Open.']);
    expect(said('2026-11-20', {}, [{ ...row, recorded: empty }])).toEqual(['Not recorded for Open.']);
    const both = ['Not recorded for Open. Last recorded November 1.'];
    expect(said('2026-11-01', { ungrouped: empty }, [row])).toEqual(both);
    expect(said('2026-11-01', {}, [{ ...row, recorded: empty }])).toEqual(both);
});

it('says that only the groups are missing where the whole is there', () => {
    const table = (columns: { column: string; label: string }[], notSampled: NotSampled) => {
        const names = columns.map(({ column }) => column);
        render(
            <DataTable
                title="By region"
                label={{ column: 'region', label: 'Region' }}
                columns={columns}
                result={answer(
                    [REGION, OPEN, BEFORE, SALES],
                    [
                        {
                            values: { region: 'west', open: 4, 'open:previous_month': null, sales: null },
                            ...recordedAs(
                                Object.fromEntries(names.filter((n) => n !== 'open').map((n) => [n, { notSampled }])),
                            ),
                        },
                    ],
                    { windows: [OCTOBER], totals: { open: 4, 'open:previous_month': 73_000, sales: 9 } },
                )}
            />,
        );
        return notes();
    };
    const own = { column: 'open', label: 'Open quotes' };
    const before = { column: 'open:previous_month', label: 'Month before' };
    const sales = { column: 'sales', label: 'Sales' };
    expect(table([own, before], late)).toEqual([
        'Month before wasn’t recorded by Region in October 2026: reading it took too long.',
    ]);
    expect(table([before], {})).toEqual(['Not recorded by Region at the end of October 2026.']);
    expect(table([sales], late)).toEqual(['Not recorded by Region in November: reading it took too long.']);
});

it('says apart which column lacks only its groups and which its total too', () => {
    const result = answer(
        [REGION, OPEN, SALES, { name: 'count', kind: 'number', role: 'measure' }],
        [
            {
                values: { region: 'west', open: null, sales: null, count: 3 },
                recorded: { ...none(late), sales: { notSampled: late } },
            },
        ],
        { totals: { open: 100, sales: null, count: 3 }, totalsRecorded: { sales: { notSampled: late } } },
    );
    const columns = [
        { column: 'open', label: 'Open' },
        { column: 'sales', label: 'Sales' },
        { column: 'count', label: 'Orders' },
    ];
    const both = [
        'Open wasn’t recorded by Region in November: reading it took too long.',
        'Not recorded for Sales: reading it took too long.',
    ];
    render(
        <DataTable title="By region" label={{ column: 'region', label: 'Region' }} columns={columns} result={result} />,
    );
    expect(notes()).toEqual(both);
    const series = columns.map(({ column, label }) => ({ ...chart.series[0]!, column, label }));
    render(<BarChart title="By region" x="region" xLabel="Region" series={series} result={result} view="table" />);
    expect(notes()).toEqual(both);
});

it('says that a total of another day isn’t the sum of its rows, only where it otherwise would be', () => {
    const adds = { ...OPEN, adds: true as const };
    const rows = [
        { values: { region: 'west', open: 50_000 }, recorded: on('2026-11-28') },
        { values: { region: 'East', open: 31_200 }, recorded: on('2026-11-28') },
    ];
    const apart = 'The total was recorded on a different day than the rows, so they don’t add up to it.';
    const said = (column: SpecColumn, more: Partial<SpecResult>, of: SpecRow[] = rows) => {
        render(
            <DataTable
                title="By region"
                label={{ column: 'region', label: 'Region' }}
                columns={[{ column: 'open', label: 'Open' }]}
                result={answer([REGION, column], of, more)}
            />,
        );
        return notes().includes(apart);
    };
    const later = { totals: { open: 82_000 }, totalsRecorded: on('2026-11-29') };
    expect(said(adds, later)).toBe(true);
    // The total of the period's last day is another day's too.
    expect(said(adds, { totals: { open: 82_000 } })).toBe(true);
    // An average or a ratio never adds up; one day's rows do; and some may by chance.
    expect(said(OPEN, later)).toBe(false);
    expect(said(adds, { ...later, totalsRecorded: on('2026-11-28') })).toBe(false);
    expect(said(adds, { ...later, totals: { open: 81_200 } })).toBe(false);
    // Rows left out, or one not recorded, say why themselves.
    expect(said(adds, { ...later, truncated: true })).toBe(false);
    const gone = { values: { region: 'North', open: null }, recorded: none(late) };
    expect(said(adds, later, [...rows, gone])).toBe(false);
    // Nor is the sum known where a recorded row has no figure.
    const blank = { values: { region: 'North', open: null }, recorded: on('2026-11-28') };
    expect(said(adds, later, [...rows, blank])).toBe(false);
    // Whole numbers are compared exactly; others but for what adding them rounds.
    const of = (...figures: number[]) => figures.map((open, i) => ({ ...rows[i]!, values: { region: `R${i}`, open } }));
    expect(said(adds, { ...later, totals: { open: 2_000_000 } }, of(1_999_998, 1))).toBe(true);
    expect(said(adds, { ...later, totals: { open: 0.3 } }, of(0.1, 0.2))).toBe(false);
    expect(said(adds, { ...later, totals: { open: 2_000_000.02 } }, of(1_999_999.5, 0.51))).toBe(true);
    // In a chart's table, not beside a chart, which shows no total.
    const draw = (view: 'chart' | 'table') =>
        render(
            <BarChart
                key={view}
                title="By region"
                x="region"
                xLabel="Region"
                series={chart.series}
                result={answer([REGION, adds], rows, later)}
                view={view}
            />,
        );
    draw('table');
    expect(notes()).toContain(apart);
    draw('chart');
    expect(notes()).not.toContain(apart);
});

it('says every reason where there is no row, and nothing of a total that isn’t shown', () => {
    const ungrouped = {
        ...none({ never: 'not_a_choice' }),
        sales: { notSampled: { why: 'too_many_groups' as const } },
    };
    const more = { ungrouped, totals: { open: 81_200, sales: 5 }, totalsRecorded: on('2026-11-28') };
    const all =
        'Not recorded by Region: only fields with a list of choices are. Not recorded for Sales: more than 50 groups.';
    const series = [
        { column: 'open', label: 'Open' },
        { column: 'sales', label: 'Sales' },
    ];
    const result = answer([REGION, OPEN, SALES], [], more);
    render(<DataTable title="A" label={{ column: 'region', label: 'Region' }} columns={series} result={result} />);
    expect(host.querySelector('[data-state="empty"]')!.textContent).toBe(all);
    render(<BarChart title="A" x="region" xLabel="Region" series={series} result={result} />);
    expect(host.querySelector('[data-state="empty"]')!.textContent).toBe(all);
});

it('says of a ratio among other days that it uses a figure of its day', () => {
    const uses = { open: { sampledOn: '2026-11-28', ofPart: true as const } };
    byRegion([
        { values: { region: 'west', open: 50_000 }, recorded: uses },
        { values: { region: 'East', open: 31_200 } },
    ]);
    expect(cells().map(([, open]) => open)).toEqual(['$50,000 uses Nov 28', '$31,200']);
    expect(notes()).toEqual([
        '“Uses” and a date: worked out with a figure recorded on that day, not on its period’s last day.',
    ]);
});

it('says which of a row’s figures a listed day is of', () => {
    const change = (column: string, label: string) => ({
        ...{ column, label, show: 'change' as const, comparison: 'before' },
    });
    const days = recordedAs({ open: { sampledOn: '2026-11-28' }, sales: { sampledOn: '2026-11-27' } });
    render(
        <DataTable
            title="Changes"
            label={{ column: 'region', label: 'Region' }}
            columns={[change('open', 'Open'), change('sales', 'Sales')]}
            result={answer(
                [REGION, OPEN, SALES],
                [{ values: { region: 'west', open: 4, sales: 5, before: 2 }, ...days }],
            )}
        />,
    );
    expect(notes()).toEqual([
        'Recorded before the period’s last day: Open, West (November 28) and Sales, West (November 27).',
    ]);
});

it('doesn’t call a row’s detail by the table’s own field', async () => {
    const detail = answer([REGION, OPEN], [], { ungrouped: none({ never: 'not_a_choice' }) });
    const view = render(
        <DataTable
            title="By month"
            label={{ column: 'month', label: 'Month', bucket: 'month' }}
            columns={[{ column: 'open', label: 'Open' }]}
            result={answer([MONTH, OPEN], [months[0]!])}
            loadDetail={async () => detail}
        />,
    );
    await act(async () => view.querySelector<HTMLButtonElement>('.block-fold')!.click());
    expect(view.querySelector('[data-detail] [data-state="empty"]')!.textContent).toBe(
        'Not recorded by this field: only fields with a list of choices are.',
    );
});

it('dates a row’s detail as it does the table', async () => {
    const rows = [
        { values: { region: 'west', open: 50_000 }, recorded: on('2026-11-28') },
        { values: { region: 'East', open: null }, recorded: none(late) },
    ];
    const view = render(
        <DataTable
            title="By month"
            label={{ column: 'month', label: 'Month', bucket: 'month' }}
            columns={[{ column: 'open', label: 'Open' }]}
            result={answer([MONTH, OPEN], [months[0]!])}
            detailLabel={{ column: 'region', label: 'Region' }}
            loadDetail={async () => answer([REGION, OPEN], rows)}
        />,
    );
    await act(async () => view.querySelector<HTMLButtonElement>('.block-fold')!.click());
    expect(notes()).toEqual(['Recorded on November 28.', 'Not recorded for East: reading it took too long.']);
});

it('says under a table when its figures were recorded, by whose days, and that it has its own dates', () => {
    const range = { last_n: { count: 30, unit: 'day' } };
    const query = (window: object) => ({ metric: 'open', window, groupBy: ['region'] });
    const table = (window: object) => ({
        ...{ type: 'table', title: 'By region', query: query(window), label: { column: 'region', label: 'Region' } },
        columns: [{ column: 'open', label: 'Open orders' }],
    });
    const def = {
        ...{ schema: 1, title: 'Acme', sources: {}, metrics: { open: { version: 1 } } },
        parameters: [{ name: 'range', label: 'Date range', kind: 'window', default: range, remember: 'url' }],
        layout: { rows: [{ blocks: ['own'] }, { blocks: ['ranged'] }] },
        blocks: { own: table({ between: ['2026-11-01', '2026-11-30'] }), ranged: table({ $param: 'range' }) },
    } as unknown as ReadDefinition;
    const rows = [{ values: { region: 'west', open: 50_000 }, recorded: on('2026-11-28') }];
    const block = { status: 'ok', result: answer([REGION, OPEN], rows, { recordedZone: 'America/New_York' }) };
    render(
        <DashboardBlocks
            def={def}
            run={
                {
                    params: { range },
                    timeZone: 'UTC',
                    checks: [],
                    at: 1,
                    blocks: { own: block, ranged: block },
                } as never
            }
            loadDetail={() => Promise.reject(new Error('none'))}
            open={{}}
            onOpen={() => undefined}
            dates
        />,
    );
    const under = (name: string) =>
        [...host.querySelectorAll(`[data-block="${name}"] .block-note`)].map((note) => note.textContent);
    const recorded = ['Recorded on November 28.', 'Days are in the workspace’s time zone, Eastern Time.'];
    expect(under('own').slice(0, 2)).toEqual(recorded);
    expect(under('own').slice(2)).toEqual([expect.stringMatching(/^Its own dates: /)]);
    // One that follows the range has no dates of its own to say.
    expect(under('ranged')).toEqual(recorded);
});

it('says once that a new level is recorded from now on, and of which where another is older', () => {
    const rate: SpecColumn = { ...OPEN, name: 'held', measure: 'held' };
    const starts = { notSampled: { untried: 'starts' as const } };
    const rows = (recorded: object) =>
        ['09', '10'].map((m) => ({ values: { month: `2026-${m}-01`, open: null, held: null }, recorded }) as SpecRow);
    const today = { values: { month: '2026-12-01', open: 5, held: 7 }, now: true as const };
    const draw = (columns: string[], recorded: object) =>
        render(
            <LineChart
                title="Open orders"
                {...chart}
                series={columns.map((column) => ({ column, label: column === 'open' ? 'Open' : 'Held' }))}
                result={answer([MONTH, OPEN, rate], [...rows(recorded), today], {
                    window: { ...FALL, to: '2026-12-31' },
                })}
            />,
        );
    draw(['open'], { open: starts });
    expect(notes()).toEqual([
        'Dec 2026 shows today’s figure.',
        'Recorded each night from now on, so earlier dates stay empty.',
    ]);
    // It is a figure like any other: whole, and not marked.
    expect(host.querySelector('.chart-partial-note, path.partial')).toBeNull();
    expect([...host.querySelectorAll('.x-labels text')].at(-1)!.textContent).toBe('Dec');
    draw(['open', 'held'], { open: starts, held: { notSampled: { untried: 'draft' } } });
    expect(notes().slice(1)).toEqual([
        'Open: recorded each night from now on, so earlier dates stay empty.',
        'Held: not recorded yet. A metric is recorded each night once it’s published.',
    ]);
    draw(['open'], { open: { notSampled: { untried: 'old_version' } } });
    expect(notes()[1]).toBe(
        'This version isn’t recorded. Only a metric’s newest version is, and those on published dashboards.',
    );
});

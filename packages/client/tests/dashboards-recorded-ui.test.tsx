// @vitest-environment jsdom
import axe from 'axe-core';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { BarChart, DashboardBlocks, DataTable, LineChart, StatTile } from '@socio/plugin-ui/blocks';
import type { ReadDefinition } from '@socio/shared/dashboards/definition';
import type { SpecColumn, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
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
    expect(why({ why: 'timed_out' })).toBe('Not recorded: reading it took too long.');
    expect(why({ why: 'unit_changed' })).toBe('Not recorded: its unit changed and its owner hasn’t confirmed it.');
    expect(why({ why: 'owner_left' })).toBe('Not recorded: its owner had left.');
    expect(why({ why: 'owner_no_access' })).toBe('Not recorded: its owner could no longer read the data.');
    expect(why({ never: 'filtered' })).toBe('Not recorded for a part of the rows: only for all of them.');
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
    draw({ recordedZone: 'UTC' });
    expect(host.querySelector('[data-slot="block-recorded-zone"]')!.textContent).toBe(
        'Days are in the workspace’s time zone, UTC.',
    );
});

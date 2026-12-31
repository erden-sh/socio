// @vitest-environment jsdom
import axe from 'axe-core';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    DashboardBlocks,
    BarChart,
    Callout,
    ChecksCard,
    DataTable,
    LineChart,
    Notes,
    StatTile,
    StatusPill,
    TextBlock,
    Tiles,
} from '@socio/plugin-ui/blocks';
import { tableRowKey } from '@socio/shared/dashboards/blocks';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import {
    bookingsBySpace,
    bookingsChecks,
    membersByMonth,
    occupancyTile,
    payoutsByWeek,
    payoutsTile,
    result,
    revenueByWeek,
    salesByMonth,
    salesByRegion,
    salesChecks,
    salesSpark,
    salesThisMonth,
    salesTiles,
    truncatedTable,
    westByCategory,
} from '@socio/shared/dashboards/fixtures';
import type { SpecCell, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import { activeLocale, setActiveLocale } from '@socio/shared/locale';

// Dashboard blocks (CB-452): every block in each of its states passes axe
// in light and dark; charts move a tooltip by keyboard and read it out;
// a Chart/Table switch shows the same figures; stacked bars are patterned;
// tables open their detail; text binds figures as text, never Markdown.
// jsdom computes no colors, so color contrast is theme-contrast.test.ts's.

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
    document.documentElement.classList.remove('dark');
});

function render(node: ReactNode) {
    root ??= createRoot(host);
    act(() => root!.render(<main>{node}</main>));
    return host;
}

async function axeViolations(node: Element) {
    const result = await axe.run(node, { rules: { 'color-contrast': { enabled: false } } });
    return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

const key = (target: Element, name: string) =>
    act(() => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })));

const months = {
    x: 'month',
    xLabel: 'Month',
    bucket: 'month' as const,
};
const channels = [
    { column: 'online', label: 'Online' },
    { column: 'in_store', label: 'In store' },
    { column: 'wholesale', label: 'Wholesale' },
];
const regionColumns = [
    { column: 'orders', label: 'Orders' },
    { column: 'net', label: 'Net sales' },
    { column: 'net', label: 'vs previous year', show: 'change' as const, comparison: 'net:previous_year' },
    { column: 'net', label: 'Share', show: 'share' as const },
];

const every: [string, ReactNode][] = [
    [
        'tiles',
        <Tiles
            key="t"
            label="Key figures"
            tiles={[
                {
                    label: 'Net sales',
                    result: salesTiles,
                    measure: 'net',
                    comparison: 'net:previous_year',
                    comparisonLabel: 'vs previous year',
                    highlight: true,
                    spark: { result: salesSpark, measure: 'net' },
                },
                { label: 'December', result: salesThisMonth, measure: 'net' },
                { label: 'Payouts', result: payoutsTile, measure: 'payouts', unverified: true },
                { label: 'Cash', result: payoutsTile, measure: 'payouts', warning: { mark: 'Below target' } },
                { label: 'Ledger', measure: 'x', state: { status: 'no-access', source: 'Ledger' } },
                { label: 'Refunds', measure: 'x', state: { status: 'empty' } },
                { label: 'Invoices', measure: 'x', state: { status: 'error', onRetry: () => undefined } },
                { label: 'Bookings', measure: 'x', state: { status: 'loading' } },
            ]}
        />,
    ],
    [
        'bar chart',
        <BarChart
            key="b"
            title="Net sales by month"
            result={salesByMonth}
            {...months}
            series={channels}
            comparison={{ column: 'net:previous_year', label: 'Last year' }}
        />,
    ],
    [
        'bar chart as a table',
        <BarChart key="bt" title="New members" result={membersByMonth} {...months} view="table" series={channels} />,
    ],
    [
        'line chart',
        <LineChart
            key="l"
            title="Booked revenue by week"
            result={revenueByWeek}
            x="week"
            xLabel="Week of"
            bucket="week"
            series={[{ column: 'revenue:this_quarter', label: 'This quarter' }]}
            comparison={{ column: 'revenue:previous_quarter', label: 'Previous quarter' }}
        />,
    ],
    [
        'chart loading',
        <BarChart key="cl" title="Loading" {...months} series={channels} state={{ status: 'loading' }} />,
    ],
    [
        'chart failed',
        <LineChart
            key="cf"
            title="Failed"
            {...months}
            series={channels}
            state={{ status: 'error', onRetry: () => undefined }}
        />,
    ],
    [
        'chart empty',
        <BarChart key="ce" title="Empty" result={{ ...membersByMonth, rows: [] }} {...months} series={channels} />,
    ],
    [
        'table with detail',
        <DataTable
            key="d"
            title="Sales by region"
            result={salesByRegion}
            label={{ column: 'region', label: 'Region' }}
            columns={regionColumns}
            loadDetail={() => Promise.resolve(westByCategory)}
        />,
    ],
    [
        'table with unverified figures',
        <DataTable
            key="u"
            title="Payouts by week"
            result={payoutsByWeek}
            label={{ column: 'week', label: 'Week of', bucket: 'week' }}
            columns={[{ column: 'payout', label: 'Payout' }]}
        />,
    ],
    [
        'table cut short',
        <DataTable
            key="ts"
            title="Cut short"
            result={truncatedTable}
            label={{ column: 'region', label: 'Region' }}
            columns={regionColumns.slice(0, 2)}
        />,
    ],
    [
        'table without access',
        <DataTable
            key="tn"
            title="Ledger"
            label={{ column: 'a', label: 'Account' }}
            columns={[]}
            state={{ status: 'no-access', source: 'Ledger' }}
        />,
    ],
    ['checks', <ChecksCard key="c" checks={bookingsChecks} gaps={['14 bookings had no end time.']} now={0} />],
    [
        'status pills',
        [<StatusPill key="p1" checks={salesChecks} href="#c" />, <StatusPill key="p2" checks={bookingsChecks} />],
    ],
    [
        'text, callouts and notes',
        [
            <TextBlock key="x" label="Summary" text="Net sales are {{ net }}." bindings={{ net: '$1,418,240' }}>
                <Notes text="- Net sales are charges less refunds." />
            </TextBlock>,
            <Callout key="ci" tone="info" lead="Old figures." text="Imported once." />,
            <Callout key="cw" tone="warning" lead="Payouts don’t match." text="See the check." />,
            <Callout key="cs" tone="success" lead="Reconciled." />,
        ],
    ],
];

describe.each(['light', 'dark'])('in %s', (scheme) => {
    it.each(every)('passes axe: %s', async (_, node) => {
        document.documentElement.classList.toggle('dark', scheme === 'dark');
        const view = render(node);
        await act(async () => undefined);
        expect(view.querySelector('.data-block, .status-pill')).not.toBeNull();
        expect(await axeViolations(view)).toEqual([]);
    });
});

describe('charts', () => {
    it('names the whole week a bar stands for, where it is named alone', () => {
        const result = {
            ...payoutsByWeek,
            rows: payoutsByWeek.rows
                .slice(-2)
                .map((row) => (row.partial ? { ...row, cut: [{ days: 4, of: 7 }] } : row)),
        };
        const view = render(
            <BarChart
                title="Payouts by week"
                result={result}
                x="week"
                xLabel="Week"
                bucket="week"
                series={[{ column: 'payout', label: 'Payout' }]}
            />,
        );
        key(view.querySelector<SVGElement>('svg[data-chart="bar"]')!, 'End');
        const said = (text: string | null | undefined) => text?.replaceAll(/\s/g, ' ');
        expect(said(view.querySelector('.tip-title')!.textContent)).toBe('Nov 30 – Dec 6, 2026Partial, 4 of 7 days');
        expect(said(view.querySelector('[aria-live="polite"]')!.textContent)).toMatch(
            /^Nov 30 – Dec 6, 2026, Partial, 4 of 7 days\./,
        );
        // The axis has room for its first day.
        expect(said(view.querySelector('svg[data-chart="bar"]')!.textContent)).toContain('Nov 30*');
    });

    it('moves a tooltip by keyboard that lists every figure of the column, reads it out, and closes on Escape', () => {
        const view = render(
            <BarChart
                title="Net sales by month"
                result={salesByMonth}
                {...months}
                series={channels}
                comparison={{ column: 'net:previous_year', label: 'Last year' }}
            />,
        );
        const svg = view.querySelector<SVGElement>('svg[data-chart="bar"]')!;
        expect(svg.getAttribute('tabindex')).toBe('0');
        expect(svg.getAttribute('aria-label')).toBe(
            'Net sales by month: Bar chart of Online, In store, and Wholesale by Month, 12 points, from $1,300 to $63,800. Gray marks are Last year.',
        );
        key(svg, 'End');
        key(svg, 'ArrowLeft');
        const tip = view.querySelector('.series-chart-tip')!;
        // Top of the stack first, then the comparison, the total and the change.
        expect([...tip.querySelectorAll('.tip-row')].map((row) => row.textContent)).toEqual([
            'Wholesale$29,100',
            'In store$49,700',
            'Online$63,800',
            'Last year$134,200',
            'Total$142,600',
        ]);
        expect(tip.querySelector('.tip-title')!.textContent).toBe('Nov 2026');
        expect(tip.textContent).toContain('+6.3% vs Last year');
        expect(view.querySelector('[aria-live="polite"]')!.textContent).toBe(
            'Nov 2026. Wholesale $29,100. In store $49,700. Online $63,800. Last year $134,200. Total $142,600. +6.3% vs Last year',
        );
        key(svg, 'ArrowRight');
        expect(view.querySelector('.tip-title')!.textContent).toBe('Dec 2026Partial, 2 of 31 days');
        key(svg, 'Escape');
        expect(view.querySelector('.series-chart-tip')).toBeNull();
        key(svg, 'Home');
        expect(view.querySelector('.tip-title')!.textContent).toBe('Jan 2026');
    });

    it('patterns every stacked series, hatches the partial month, and draws the comparison in gray', () => {
        const view = render(
            <BarChart
                title="Bookings"
                result={bookingsBySpace}
                {...months}
                series={[
                    { column: 'studio_a', label: 'Studio A' },
                    { column: 'studio_b', label: 'Studio B' },
                    { column: 'rooftop', label: 'Rooftop' },
                    { column: 'meeting_rooms', label: 'Meeting rooms' },
                ]}
            />,
        );
        const svg = view.querySelector('svg[data-chart="bar"]')!;
        const fills = [...svg.querySelectorAll<SVGPathElement>('path[data-series]')].map((path) => path.style.fill);
        expect(new Set(fills.map((fill) => fill.replace(/^url\("?#.*-(s\d)"?\)$/, '$1')))).toEqual(
            new Set(['s0', 's1', 's2', 's3']),
        );
        // Each series' pattern is defined, with a mark over the color for all but the first.
        for (const slot of [1, 2, 3]) {
            expect(svg.querySelector(`pattern[id$="-s${slot}"]`)!.children.length).toBeGreaterThan(1);
        }
        // The partial month (the last) is hatched over every segment, and labeled.
        expect(svg.querySelectorAll('g[data-column="5"] path.partial')).toHaveLength(4);
        expect([...svg.querySelectorAll('.x-labels text')].map((t) => t.textContent).at(-1)).toBe('Dec*');
        const note = view.querySelector('.chart-partial-note')!;
        expect(note.textContent).toBe('* Dec 2026 is partial (2 of 31 days)');
        // Seen, not said: a screen reader starts with the month.
        const star = note.querySelector('[aria-hidden="true"]')!;
        expect(star.textContent).toBe('* ');
        expect(note.lastChild!.textContent).toBe('Dec 2026 is partial (2 of 31 days)');
        // The legend shows the same patterns.
        expect(view.querySelectorAll('.chart-legend .series-swatch pattern').length).toBeGreaterThan(0);
        expect([...view.querySelectorAll('.chart-legend li')].map((li) => li.textContent)).toEqual([
            'Studio A',
            'Studio B',
            'Rooftop',
            'Meeting rooms',
        ]);

        render(
            <BarChart
                title="Net"
                result={salesByMonth}
                {...months}
                series={channels}
                comparison={{ column: 'net:previous_year', label: 'Last year' }}
            />,
        );
        expect(host.querySelectorAll('svg path.comparison')).toHaveLength(12);
    });

    it('breaks a line and its wash at missing values, dots a lone value, and dashes the comparison', () => {
        const values = [10_000, null, 30_000, null, 20_000, 25_000];
        const result = {
            ...revenueByWeek,
            rows: revenueByWeek.rows.slice(0, 6).map((row, i) => ({
                values: {
                    ...row.values,
                    'revenue:this_quarter': values[i]!,
                    'revenue:previous_quarter': i === 3 ? null : row.values['revenue:previous_quarter']!,
                },
            })),
        };
        const view = render(
            <LineChart
                title="Booked revenue"
                result={result}
                x="week"
                xLabel="Week of"
                bucket="week"
                series={[{ column: 'revenue:this_quarter', label: 'This quarter' }]}
                comparison={{ column: 'revenue:previous_quarter', label: 'Previous quarter' }}
            />,
        );
        const svg = view.querySelector('svg[data-chart="line"]')!;
        // One wash for the run of two; none across the gaps, none under a lone value.
        expect(svg.querySelector('path.wash')!.getAttribute('d')!.match(/M/g)).toHaveLength(1);
        expect(
            svg.querySelector('path.line:not(.comparison):not(.partial)')!.getAttribute('d')!.match(/M/g),
        ).toHaveLength(3);
        // 10,000 and 30,000 stand alone: each gets a dot; the last value has its end dot.
        expect(svg.querySelectorAll('circle.lone:not(.comparison)')).toHaveLength(2);
        const compared = svg.querySelector<SVGPathElement>('path.line.comparison')!;
        expect(compared.style.strokeDasharray).not.toBe('');
        expect(compared.getAttribute('d')!.match(/M/g)).toHaveLength(2);
        const swatch = view.querySelectorAll<SVGLineElement>('.chart-legend line')[1]!;
        expect(swatch.style.strokeDasharray).toBe(compared.style.strokeDasharray);
    });

    it('marks a table’s row whose comparison alone is cut', () => {
        const compared = result(
            [
                { name: 'week', kind: 'date', role: 'time' },
                { name: 'net', kind: 'number', role: 'measure' },
            ],
            [
                {
                    values: { week: '2025-11-03', net: 5 },
                    cut: [
                        { days: 7, of: 7 },
                        { window: 'previous_period', days: 2, of: 7 },
                    ],
                },
                { values: { week: '2025-11-10', net: 6 } },
            ],
        );
        const label = { column: 'week', label: 'Week', bucket: 'week' as const };
        const view = render(
            <DataTable title="Net" result={compared} label={label} columns={[{ column: 'net', label: 'Net' }]} />,
        );
        const rows = [...view.querySelectorAll('tbody tr')].map((row) => row.textContent!.includes('Partial'));
        expect(rows).toEqual([true, false]);
    });

    it('starts text columns in line and ends figures in line, their headings and totals too', () => {
        const mixed = result(
            [
                { name: 'week', kind: 'date', role: 'time' },
                { name: 'region', kind: 'text', role: 'group' },
                { name: 'size', kind: 'number', role: 'group' },
                { name: 'last', kind: 'date', role: 'measure' },
                { name: 'net', kind: 'currency', role: 'measure' },
            ],
            [{ values: { week: '2025-11-03', region: 'North', size: 2, last: '2025-11-05', net: 5 } }],
        );
        const columns = ['region', 'size', 'last', 'net'].map((column) => ({ column, label: column }));
        const label = { column: 'week', label: 'Week' };
        const view = render(
            <DataTable
                title="Net"
                result={{ ...mixed, totals: { last: '2025-11-05', net: 5 } }}
                label={label}
                columns={columns}
            />,
        );
        const rows = [...view.querySelectorAll('tr')].map((row) =>
            [...row.children].map((cell) => cell.hasAttribute('data-numeric')),
        );
        expect(rows).toEqual([1, 2, 3].map(() => [false, false, true, false, true]));
        // A total is of no region: nothing there, not a dash.
        const total = [...view.querySelector('tr[data-total]')!.children].map((cell) => cell.textContent);
        expect(total.slice(1, 3)).toEqual(['', '']);
        expect(total[3]).not.toBe('');
        expect(total[4]).toMatch(/5/);
    });

    it('names both ends of a range that cuts its weeks, and hatches each', () => {
        const cut = result(
            [
                { name: 'week', kind: 'date', role: 'time' },
                { name: 'net', kind: 'number', role: 'measure' },
            ],
            [
                { values: { week: '2026-09-28', net: 500 }, cut: [{ days: 5, of: 7 }] },
                { values: { week: '2026-10-05', net: 700 } },
                { values: { week: '2026-12-28', net: 100 }, partial: true, cut: [{ days: 1, of: 7 }] },
            ],
        );
        const view = render(
            <BarChart
                title="Net sales by week"
                x="week"
                xLabel="Week"
                bucket="week"
                series={[{ column: 'net', label: 'Net' }]}
                result={cut}
            />,
        );
        expect([...view.querySelectorAll('.chart-partial-note')].map((note) => note.textContent)).toEqual([
            '* Partial: Sep 28 (5 of 7 days) and Dec 28 (1 of 7 days)',
        ]);
        expect([...view.querySelectorAll('path.partial')]).toHaveLength(2);
    });

    it('keeps a partial bucket on the line between a gap and later values', () => {
        const values = [10_000, null, 30_000, 40_000];
        const result = {
            ...revenueByWeek,
            rows: revenueByWeek.rows.slice(0, 4).map((row, i) => ({
                values: { ...row.values, 'revenue:this_quarter': values[i]! },
                ...(i === 2 ? { partial: true as const } : {}),
            })),
        };
        const chart = (rows: typeof result.rows) =>
            render(
                <LineChart
                    title="Booked revenue"
                    result={{ ...result, rows }}
                    x="week"
                    xLabel="Week of"
                    bucket="week"
                    series={[{ column: 'revenue:this_quarter', label: 'This quarter' }]}
                />,
            ).querySelector('svg[data-chart="line"]')!;
        // 10,000 alone, then 30,000 (partial) on to 40,000: nothing dashed, since no step comes into it.
        let svg = chart(result.rows);
        const line = svg.querySelector('path.line:not(.partial)')!.getAttribute('d')!;
        expect(line.match(/M/g)).toHaveLength(2);
        expect(line).toMatch(/M[\d.]+,[\d.]+L[\d.]+,[\d.]+$/);
        expect(svg.querySelectorAll('path.line.partial')).toHaveLength(0);
        // With a value before it, the step into the partial bucket is dashed and the line goes on after it.
        svg = chart(
            result.rows.map((row, i) =>
                i === 1 ? { values: { ...row.values, 'revenue:this_quarter': 20_000 } } : row,
            ),
        );
        const solid = svg.querySelector('path.line:not(.partial)')!.getAttribute('d')!;
        expect(solid.match(/M/g)).toHaveLength(2);
        expect(solid.match(/L/g)).toHaveLength(2);
        expect(svg.querySelectorAll('path.line.partial')).toHaveLength(1);
    });

    it('keeps a small comparison bar on its own side of zero', () => {
        const result = {
            ...salesByMonth,
            rows: salesByMonth.rows.slice(0, 2).map((row, i) => ({
                values: { ...row.values, online: 10_000, in_store: -10_000, 'net:previous_year': i ? -1 : 1 },
            })),
        };
        const view = render(
            <BarChart
                title="Net"
                result={result}
                {...months}
                series={channels.slice(0, 2)}
                comparison={{ column: 'net:previous_year', label: 'Last year' }}
            />,
        );
        const bars = [...view.querySelectorAll('svg path.comparison')].map((path) =>
            /^M[^,]+,([-\d.]+)V([-\d.]+)/.exec(path.getAttribute('d')!)!.slice(1).map(Number),
        );
        expect(bars).toHaveLength(2);
        // From zero up for +1, down for −1, however thin.
        expect(bars[0]![1]).toBeLessThanOrEqual(bars[0]![0]!);
        expect(bars[1]![1]).toBeGreaterThanOrEqual(bars[1]![0]!);
    });

    it('closes the tooltip when a refreshed answer no longer has its column', () => {
        const chart = (result: typeof salesByMonth) => (
            <BarChart title="Net" result={result} {...months} series={channels} />
        );
        const view = render(chart(salesByMonth));
        key(view.querySelector('svg[data-chart="bar"]')!, 'End');
        expect(view.querySelector('.series-chart-tip')).not.toBeNull();
        render(chart({ ...salesByMonth, rows: salesByMonth.rows.slice(0, 2) }));
        expect(view.querySelector('.series-chart-tip')).toBeNull();
        expect(view.querySelector('[aria-live]')!.textContent).toBe('');
    });

    it('says a percent’s change against the comparison in points, in the tooltip and out loud', () => {
        const rates = {
            ...salesByMonth,
            columns: [
                { name: 'month', kind: 'date', role: 'time' },
                { name: 'rate', measure: 'rate', kind: 'percent', role: 'measure' },
                {
                    name: 'rate:previous_year',
                    measure: 'rate',
                    window: 'previous_year',
                    kind: 'percent',
                    role: 'measure',
                },
            ] as typeof salesByMonth.columns,
            rows: [
                { values: { month: '2026-01-01', rate: 0.6, 'rate:previous_year': 0.5 } },
                { values: { month: '2026-02-01', rate: 0.05, 'rate:previous_year': 0 } },
            ],
        };
        const view = render(
            <LineChart
                title="Refund rate"
                result={rates}
                {...months}
                series={[{ column: 'rate', label: 'Refund rate' }]}
                comparison={{ column: 'rate:previous_year', label: 'Last year' }}
            />,
        );
        const svg = view.querySelector('svg[data-chart="line"]')!;
        key(svg, 'Home');
        expect(view.querySelector('.tip-versus')!.textContent).toBe('+10 pts vs Last year');
        expect(view.querySelector('[aria-live]')!.textContent).toContain('+10 pts vs Last year');
        key(svg, 'End');
        expect(view.querySelector('.tip-versus')!.textContent).toBe('+5 pts vs Last year');
    });

    it('keeps each date under its column in a chart that scrolls, the year on the first of each', () => {
        const days = Array.from({ length: 120 }, (_, i) =>
            new Date(Date.UTC(2025, 10, 15 + i)).toISOString().slice(0, 10),
        );
        const view = render(
            <LineChart
                title="Net sales by day"
                x="day"
                xLabel="Day"
                bucket="day"
                series={[{ column: 'net', label: 'Net' }]}
                result={result(
                    [
                        { name: 'day', kind: 'date', role: 'time' },
                        { name: 'net', kind: 'number', role: 'measure' },
                    ],
                    days.map((day) => ({ values: { day, net: 5 } })),
                )}
            />,
        );
        const labels = [...view.querySelectorAll('.x-labels text')];
        const at = labels.map((label) => Number(label.getAttribute('x')));
        const gaps = at.slice(1).map((x, i) => x - at[i]!);
        expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(0.01);
        const dated = labels.map((label) => label.textContent!).filter((text) => /, \d{4}$/.test(text));
        expect(dated).toEqual(['Nov 15, 2025', expect.stringMatching(/^Jan \d+, 2026$/)]);
    });

    it('fits a year of months in a narrow card, and scrolls only when columns get too narrow', () => {
        // The box reports its width through ResizeObserver, as in a browser.
        let box = 244;
        vi.stubGlobal(
            'ResizeObserver',
            class {
                constructor(private readonly report: ResizeObserverCallback) {}
                observe() {
                    this.report([{ contentRect: { width: box } } as ResizeObserverEntry], this as never);
                }
                unobserve() {}
                disconnect() {}
            },
        );
        try {
            const drawn = (selector: string) => Number(view.querySelector(selector)!.getAttribute('width'));
            let view = render(<LineChart title="Online" result={salesByMonth} {...months} series={[channels[0]!]} />);
            // 12 points, 11 gaps of at least 12px: 136px of plotting room is enough.
            expect(drawn('svg[data-chart="line"]')).toBe(244);
            act(() => root?.unmount());
            root = undefined;
            // Stacked bars, one per month at 6px or wider, fit too.
            view = render(<BarChart title="Net" result={salesByMonth} {...months} series={channels} stacked />);
            expect(drawn('svg[data-chart="bar"]')).toBe(244);
            act(() => root?.unmount());
            root = undefined;
            // Too narrow for the line's 12px gaps: it scrolls.
            box = 200;
            view = render(<LineChart title="Online" result={salesByMonth} {...months} series={[channels[0]!]} />);
            expect(drawn('svg[data-chart="line"]')).toBe(52 + 56 + 11 * 12);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('keeps the tooltip inside a narrow chart’s visible part', () => {
        // A phone: the chart scrolls sideways in 300px; the tooltip is 180px wide.
        const width = (selector: string, value: number) =>
            vi
                .spyOn(HTMLElement.prototype, selector === 'tip' ? 'offsetWidth' : 'clientWidth', 'get')
                .mockImplementation(function (this: HTMLElement) {
                    return this.classList.contains(selector === 'tip' ? 'series-chart-tip' : 'series-chart')
                        ? value
                        : 0;
                });
        const spies = [width('box', 300), width('tip', 180)];
        try {
            const view = render(
                <BarChart
                    title="Net sales by month"
                    result={salesByMonth}
                    {...months}
                    series={channels}
                    comparison={{ column: 'net:previous_year', label: 'Last year' }}
                />,
            );
            const svg = view.querySelector<SVGElement>('svg[data-chart="bar"]')!;
            key(svg, 'Home');
            for (let i = 0; i < 4; i++) {
                key(svg, 'ArrowRight');
            }
            const left = parseFloat(view.querySelector<HTMLElement>('.series-chart-tip')!.style.left);
            expect(left).toBeGreaterThanOrEqual(4);
            expect(left + 180).toBeLessThanOrEqual(300 - 4);
        } finally {
            spies.forEach((spy) => spy.mockRestore());
        }
    });

    it('keeps every stacked segment the right way up, however thin', () => {
        const result = {
            ...salesByMonth,
            rows: salesByMonth.rows.slice(0, 1).map((row) => ({
                values: { ...row.values, online: 10_000, in_store: 1, wholesale: -10_000 },
            })),
        };
        // And a thin negative segment, -1, under -10,000.
        const negative = {
            ...result,
            rows: [{ values: { ...result.rows[0]!.values, online: -10_000, in_store: -1 } }],
        };
        for (const answer of [result, negative]) {
            const view = render(<BarChart title="Net" result={answer} {...months} series={channels} />);
            for (const path of view.querySelectorAll('path[data-series]')) {
                // Every segment's path starts at its base and runs straight toward its value: `M x,base V end…`.
                const [, base, end] = /^M[^,]+,([-\d.]+)V([-\d.]+)/.exec(path.getAttribute('d')!)!.map(Number);
                const segment = Number(path.getAttribute('data-series'));
                const value = [
                    answer.rows[0]!.values.online,
                    answer.rows[0]!.values.in_store,
                    answer.rows[0]!.values.wholesale,
                ][segment] as number;
                // Up (a smaller y) for positive values, down for negative ones.
                if (value > 0) {
                    expect(end).toBeLessThanOrEqual(base!);
                } else {
                    expect(end).toBeGreaterThanOrEqual(base!);
                }
            }
        }
    });

    it('relabels its buckets when the reader changes language', async () => {
        // The page's instance drives the active locale (drivesActiveLocale); the tests' doesn't, so this does.
        const i18n = getI18n();
        const before = [i18n.language, activeLocale()] as const;
        const view = render(<BarChart title="Net" result={salesByMonth} {...months} series={channels} />);
        const labels = () => [...view.querySelectorAll('svg[data-chart="bar"] text')].map((text) => text.textContent);
        expect(labels()).toContain('Jan');
        try {
            setActiveLocale('es-419');
            await act(async () => void (await i18n.changeLanguage('es-419')));
            render(<BarChart title="Net" result={salesByMonth} {...months} series={channels} />);
            expect(labels()).not.toContain('Jan');
            expect(labels()).toContain('ene');
        } finally {
            setActiveLocale(before[1]);
            await act(async () => void (await i18n.changeLanguage(before[0])));
        }
    });

    /** The two largest regions of four, with or without one row for the others. */
    const firstTwo = (others: boolean) =>
        result(
            [
                { name: 'region', kind: 'text', role: 'group' },
                { name: 'net', measure: 'net', kind: 'number', role: 'measure' },
            ],
            [
                { values: { region: 'North', net: 6 } },
                { values: { region: 'South', net: 3 } },
                ...(others ? [{ values: { region: null, net: 4 }, other: true as const }] : []),
            ],
            { limited: { groups: 2, of: 4 }, totals: { net: 13 } },
        );
    const chart = { title: 'Net', x: 'region', xLabel: 'Region', series: [{ column: 'net', label: 'Net' }] };
    const limitedNote = (view: HTMLElement) => view.querySelector('[data-slot="block-limited"]')?.textContent;

    it('draws the others in their own gray, names them in the legend, and leaves a line before them', () => {
        const view = render(<BarChart {...chart} result={firstTwo(true)} />);
        const fills = [...view.querySelectorAll<SVGPathElement>('.marks path')].map(
            (bar) => /-([rs]\d)/.exec(bar.style.fill)?.[1],
        );
        expect(fills).toEqual(['s0', 's0', 'r0']);
        expect([...view.querySelectorAll('.chart-legend li')].map((one) => one.textContent)).toEqual([
            'Net',
            'Other values',
        ]);
        render(<LineChart {...chart} result={firstTwo(true)} />);
        expect(view.querySelector('.marks path.line')!.getAttribute('d')!.match(/[ML]/g)).toEqual(['M', 'L']);
        expect(view.querySelectorAll('.marks circle.lone')).toHaveLength(1);
        render(<BarChart {...chart} result={firstTwo(false)} />);
        expect(view.querySelectorAll('.chart-legend li')).toHaveLength(1);
    });

    it('says how many groups it shows only where the others aren’t a row', () => {
        const table = (others: boolean) => (
            <DataTable
                title="Net"
                result={firstTwo(others)}
                label={{ column: 'region', label: 'Region' }}
                columns={[{ column: 'net', label: 'Net' }]}
                loadDetail={async () => firstTwo(false)}
            />
        );
        const withTotal = '2 of 4 shown. The total counts all 4.';
        const view = render(table(false));
        expect(limitedNote(view)).toBe(withTotal);
        // A chart has no total; its table does.
        render(<BarChart {...chart} result={firstTwo(false)} />);
        expect(limitedNote(view)).toBe('2 of 4 shown');
        act(() => view.querySelectorAll<HTMLButtonElement>('.block-switch button')[1]!.click());
        expect(limitedNote(view)).toBe(withTotal);
        render(<BarChart key="none" {...chart} view="table" result={{ ...firstTwo(false), totals: null }} />);
        expect(limitedNote(view)).toBe('2 of 4 shown');
        render(<BarChart {...chart} result={firstTwo(true)} />);
        expect(limitedNote(view)).toBeUndefined();
        render(table(true));
        expect(limitedNote(view)).toBeUndefined();
        // The others open to nothing: no button on their row.
        const rows = [...view.querySelectorAll('tbody tr:not([data-total])')];
        expect(rows.map((row) => [row.querySelector('th')!.textContent, !!row.querySelector('.block-fold')])).toEqual([
            ['North', true],
            ['South', true],
            ['Other values', false],
        ]);
    });

    it.each([
        ['days', 'day', '2026-12-08', undefined, 'Dec 8, 2026'],
        ['weeks', 'week', '2026-12-07', undefined, 'Dec 7 – 13, 2026'],
        ['weeks, one of them not whole', 'week', '2026-11-30', 5, 'Nov 30 – Dec 6, 2026Partial, 5 of 7 days'],
        ['months', 'month', '2026-12-01', undefined, 'Dec 2026'],
        // Of a query that reads the year before, as the figure beside this one does.
        ['weeks of the earlier period', 'week', '2025-12-08', undefined, 'Dec 8 – 14, 2025'],
        // From a page that doesn't say which: never as a longer period than the day it names.
        ['steps nobody said', undefined, '2026-12-08', undefined, 'Dec 8, 2026'],
    ] as const)(
        'names a week’s opened rows by their own steps, not by its: %s',
        async (_name, step, day, cut, said) => {
            const measure = { name: 'net', measure: 'net', kind: 'number', role: 'measure' } as const;
            const before = { ...measure, name: 'net:previous_year', window: 'previous_year' } as const;
            const time = { name: 'time', kind: 'date', role: 'time' } as const;
            const row = { time: '2026-12-07', net: 3, 'net:previous_year': 2 };
            const opened = result(
                [time, measure],
                [{ values: { time: day, net: 3 }, ...(cut ? { partial: true, cut: [{ days: cut, of: 7 }] } : {}) }],
            );
            const view = render(
                <DataTable
                    title="Net"
                    result={result([time, measure, before], [{ values: row }])}
                    label={{ column: 'time', label: 'Week', bucket: 'week' }}
                    columns={[
                        { column: 'net', label: 'Net' },
                        { column: 'net', label: 'Change', show: 'change', comparison: 'net:previous_year' },
                    ]}
                    {...(step ? { detailBucket: () => step } : {})}
                    loadDetail={async () => opened}
                />,
            );
            await act(async () => view.querySelector<HTMLButtonElement>('.block-fold')!.click());
            const names = [...view.querySelectorAll('tbody th')].map((cell) =>
                cell.textContent!.replaceAll(/\s/g, ' '),
            );
            expect(names).toEqual(['Dec 7 – 13, 2026', said]);
        },
    );

    it.each(['week', 'month', 'quarter', 'year'] as const)(
        'never names an opened row by the %s its table is by, whatever the rows are of',
        async (parent) => {
            const measure = { name: 'n', measure: 'n', kind: 'number', role: 'measure' } as const;
            const time = { name: 'time', kind: 'date', role: 'time' } as const;
            const shipped = { name: 'shipped', field: 'shipped', kind: 'date', role: 'group' } as const;
            const choices = ['placed', 'shipped'].map((value) => ({ value, label: value }));
            const opened = async (
                query: object,
                columns: SpecResult['columns'],
                values: SpecRow['values'],
                label?: string,
                { params = {}, step }: { params?: Record<string, string>; step?: SpecResult['step'] } = {},
            ) => {
                const definition = {
                    ...{ schema: 1, title: 'T', sources: { s: { dataset: 'd', table: 't' } } },
                    layout: { rows: [{ blocks: ['t'] }] },
                    parameters: [{ name: 'basis', label: 'Basis', kind: 'choice', default: 'placed', choices }],
                    blocks: {
                        t: {
                            ...{ type: 'table', title: 'T', columns: [{ column: 'n', label: 'N' }] },
                            query: {
                                ...{ source: 's', measures: [{ name: 'n', op: 'count' }] },
                                time: { field: 'day', bucket: parent },
                            },
                            label: { column: 'time', label: 'When', bucket: parent },
                            detail: {
                                query: { source: 's', measures: [{ name: 'n', op: 'count' }], ...query },
                                ...(label ? { label: { column: label, label: 'Day' } } : {}),
                            },
                        },
                    },
                };
                const whole = result([time, measure], [{ values: { time: '2026-10-01', n: 3 } }]);
                const run = {
                    params,
                    timeZone: 'UTC',
                    at: 1,
                    checks: [],
                    blocks: { t: { status: 'ok', result: whole } },
                };
                const view = render(
                    <DashboardBlocks
                        key={JSON.stringify([query, label, params])}
                        def={readDashboardDefinition(definition)!}
                        run={run as never}
                        open={{ t: [tableRowKey(whole, whole.rows[0]!, 'time')] }}
                        onOpen={() => undefined}
                        loadDetail={async () => ({
                            ...result([...columns, measure], [{ values }]),
                            ...(step ? { step } : {}),
                        })}
                    />,
                );
                await act(async () => undefined);
                return view.querySelector('tr[data-detail] th')!.textContent!.replaceAll(/\s/g, ' ');
            };
            const [byDay, byWeek] = ['day', 'week'].map((bucket) => ({ time: { field: 'day', bucket } }));
            const on = { time: '2026-12-07', shipped: '2026-12-08', n: 1 };
            expect(await opened(byDay!, [time], on)).toBe('Dec 7, 2026');
            expect(await opened(byWeek!, [time], on)).toBe('Dec 7 – 13, 2026');
            // By another date beside its weeks: each column by its own.
            const both = { ...byWeek, groupBy: [{ field: 'shipped' }] };
            expect(await opened(both, [shipped, time], on, 'shipped')).toBe('Dec 8, 2026');
            expect(await opened(both, [shipped, time], on, 'time')).toBe('Dec 7 – 13, 2026');
            expect(await opened(both, [shipped, time], on)).toBe('Dec 8, 2026');
            // And by that date's own step.
            const months = { groupBy: [{ field: 'shipped', bucket: 'month' }] };
            expect(await opened(months, [shipped], { shipped: '2026-12-01', n: 1 })).toBe('Dec 2026');
            // The one a choice on the page picks: the default, and another.
            const cases = { placed: 'placed_on', shipped: 'shipped_on' };
            const chosen = { groupBy: [{ field: { $switch: 'basis', cases }, bucket: 'month' }] };
            const month = { placed_on: '2026-12-01', shipped_on: '2026-12-01', n: 1 };
            for (const [name, params] of [
                ['placed_on', {}],
                ['shipped_on', { basis: 'shipped' }],
            ] as const) {
                const column = { ...shipped, name, field: name };
                expect(await opened(chosen, [column], month, undefined, { params })).toBe('Dec 2026');
            }
            // The step the server chose.
            const auto = { time: { field: 'day', bucket: 'auto' } };
            expect(await opened(auto, [time], on, undefined, { step: 'week' })).toBe('Dec 7 – 13, 2026');
            // Only a date is named as one: not a text that begins like it, nor a time.
            for (const [kind, value] of [
                ['text', '2026-12-08-001'],
                ['datetime', '2026-12-08T10:30:00Z'],
            ] as const) {
                const ref = { name: 'ref', field: 'ref', kind, role: 'group' } as const;
                expect(await opened({ groupBy: [{ field: 'ref' }] }, [ref], { ref: value, n: 1 })).toBe(value);
            }
            // A list of rows has no step.
            const field = { ...shipped, role: 'field' } as const;
            expect(await opened({ measures: undefined }, [field], on)).toBe('Dec 8, 2026');
        },
    );

    it('says a choice’s label, a person’s name and "No value", in tables, their details and charts', async () => {
        const net = { name: 'net', measure: 'net', kind: 'number', role: 'measure' } as const;
        const options = [{ id: 'north', label: 'North' }];
        const region = { name: 'region', kind: 'select', role: 'group', options } as const;
        const byRegion = result(
            [region, net],
            [
                { values: { region: 'north', net: 3 } },
                // A choice since removed, a row without one, and the values that aren't choices.
                { values: { region: 'gone', net: 2 } },
                { values: { region: null, net: 1 } },
                { values: { region: null, net: 4 }, other: true },
            ],
        );
        const byOwner = result(
            [{ name: 'owner', kind: 'person', role: 'group' }, { ...region, role: 'field' }, net],
            [{ values: { owner: 'u1', region: 'north', net: 3 } }, { values: { owner: null, region: null, net: 1 } }],
            { users: { u1: { name: 'Ada' } } },
        );
        const loadDetail = vi.fn(async () => byOwner);
        const view = render(
            <DataTable
                title="Net"
                result={byRegion}
                label={{ column: 'region', label: 'Region' }}
                columns={[
                    { column: 'region', label: 'Region' },
                    { column: 'net', label: 'Net' },
                ]}
                detailLabel={{ column: 'owner', label: 'Owner' }}
                loadDetail={loadDetail}
            />,
        );
        const rows = (inside: string) =>
            [...view.querySelectorAll(`tbody tr${inside}`)].map((row) =>
                [...row.querySelectorAll('th, td')].map((cell) => cell.textContent),
            );
        expect(rows(':not([data-detail])')).toEqual([
            ['North', 'North', '3'],
            ['gone', 'gone', '2'],
            ['No value', '—', '1'],
            ['Other values', '—', '4'],
        ]);
        await act(async () => view.querySelector<HTMLButtonElement>('.block-fold')!.click());
        // Opened by what the row holds, not by what it says.
        expect(loadDetail).toHaveBeenCalledWith(byRegion.rows[0]);
        expect(rows('[data-detail]')).toEqual([
            ['Ada', 'North', '3'],
            ['No value', '—', '1'],
        ]);
        render(
            <BarChart
                title="Net"
                result={byRegion}
                x="region"
                xLabel="Region"
                series={[{ column: 'net', label: 'Net' }]}
                view="table"
            />,
        );
        expect([...host.querySelectorAll('tbody th')].map((cell) => cell.textContent)).toEqual([
            'North',
            'gone',
            'No value',
            'Other values',
        ]);
    });

    it('says a yes or no as a dataset’s views do: a row by "Checked", a cell by "Yes"', () => {
        const net = { name: 'net', measure: 'net', kind: 'number', role: 'measure' } as const;
        const paid = { name: 'paid', kind: 'checkbox', role: 'group' } as const;
        const answer = (role: 'group' | 'field', values: SpecCell[]) =>
            result(
                [{ ...paid, role }, net],
                values.map((value) => ({ values: { paid: value, net: 1 } })),
                {
                    totals: { net: 4 },
                },
            );
        const says = (shown: ReturnType<typeof result>) => {
            const view = render(
                <DataTable
                    title="Net"
                    result={shown}
                    label={{ column: 'paid', label: 'Paid' }}
                    columns={[{ column: 'paid', label: 'Paid' }]}
                />,
            );
            return [...view.querySelectorAll('tbody tr, tfoot tr')].map((row) =>
                [...row.querySelectorAll('th, td')].map((cell) => cell.textContent),
            );
        };
        expect(says(answer('group', [true, false, null]))).toEqual([
            ['Checked', 'Yes'],
            ['Not checked', 'No'],
            ['No value', '—'],
            ['Total', ''],
        ]);
        // Listed as rows, the table's own 1 and 0, and an empty one is a no.
        const stored = [1, '1', 'true', 0, '0', 'false', null];
        const listed = says(answer('field', stored));
        expect(listed.map(([, cell]) => cell)).toEqual(['Yes', 'Yes', 'Yes', 'No', 'No', 'No', 'No', '']);
        expect(listed.slice(0, 6).map(([row]) => row)).toEqual([
            ...['Checked', 'Checked', 'Checked'],
            ...['Not checked', 'Not checked', 'Not checked'],
        ]);
    });

    it('says a chart’s values in words that arrive after its figures', async () => {
        const i18n = getI18n();
        const held = i18n.getResourceBundle('en-US', 'blocks') as Record<string, unknown>;
        // The same props before and after: only the words are new.
        const props = {
            ...{ title: 'Net', x: 'region', xLabel: 'Region', view: 'table' as const },
            series: [{ column: 'net', label: 'Net' }],
            result: result(
                [
                    { name: 'region', kind: 'select', role: 'group' },
                    { name: 'net', kind: 'number', role: 'measure' },
                ],
                [{ values: { region: null, net: 1 } }],
            ),
        };
        i18n.removeResourceBundle('en-US', 'blocks');
        try {
            expect(render(<BarChart {...props} />).textContent).toBe('');
            await act(async () => {
                i18n.addResourceBundle('en-US', 'blocks', held);
                i18n.emit('loaded', { 'en-US': ['blocks'] });
            });
            expect(host.querySelector('tbody th')!.textContent).toBe('No value');
        } finally {
            if (!i18n.hasResourceBundle('en-US', 'blocks')) {
                i18n.addResourceBundle('en-US', 'blocks', held);
            }
        }
    });

    it('names each card by its own heading, whatever its title', () => {
        const view = render(
            <>
                <BarChart title="売上" result={salesByMonth} {...months} series={channels} />
                <BarChart title="予約" result={salesByMonth} {...months} series={channels} />
                <BarChart title="Net" result={salesByMonth} {...months} series={channels} />
                <BarChart title="Net" result={salesByMonth} {...months} series={channels} />
            </>,
        );
        const cards = [...view.querySelectorAll('section.data-block')];
        const ids = cards.map((card) => card.getAttribute('aria-labelledby')!);
        expect(new Set(ids).size).toBe(4);
        expect(cards.map((card, i) => view.querySelector(`[id="${ids[i]}"]`)!.textContent)).toEqual([
            '売上',
            '予約',
            'Net',
            'Net',
        ]);
    });

    it('stacks negative values below zero instead of hiding them', () => {
        const result = {
            ...salesByMonth,
            rows: salesByMonth.rows
                .slice(0, 2)
                .map((row, i) => ({ values: { ...row.values, online: i ? -5_000 : 5_000 } })),
        };
        const view = render(<BarChart title="Net" result={result} {...months} series={channels} />);
        const ticks = [...view.querySelectorAll('.grid text')].map((t) => t.textContent);
        expect(ticks[0]).toMatch(/^-\$/);
    });

    it('switches to a table bound to the same figures, keeping focus on the pressed button', () => {
        const view = render(
            <BarChart
                title="New members"
                result={membersByMonth}
                {...months}
                series={[
                    { column: 'monthly', label: 'Monthly plan' },
                    { column: 'annual', label: 'Annual plan' },
                ]}
            />,
        );
        const group = view.querySelector('[role="group"]')!;
        expect(group.getAttribute('aria-label')).toBe('Show as');
        const [chart, table] = [...group.querySelectorAll('button')];
        expect(chart!.getAttribute('aria-pressed')).toBe('true');
        act(() => table!.focus());
        act(() => table!.click());
        expect(document.activeElement).toBe(table);
        expect(table!.getAttribute('aria-pressed')).toBe('true');
        expect(view.querySelector('svg[data-chart]')).toBeNull();
        const rows = [...view.querySelectorAll('tbody tr')].map((row) =>
            [...row.children].map((cell) => cell.textContent),
        );
        expect(rows[0]).toEqual(['Jul 2026', '42', '18', '60']);
        expect(rows[5]).toEqual(['Dec 2026Partial, 2 of 31 days', '4', '2', '6']);
        expect(rows.at(-1)).toEqual(['Total', '251', '122', '373']);
        const region = view.querySelector('.block-scroll[role="group"]')!;
        expect(region.getAttribute('aria-label')).toBe('New members');
        expect(region.getAttribute('tabindex')).toBe('0');
    });

    it('shows its state instead of the chart, and a way to try again', () => {
        const retry = vi.fn();
        const view = render(
            <LineChart
                title="Failed"
                {...months}
                series={channels}
                state={{ status: 'error', onRetry: retry, message: 'Timed out' }}
            />,
        );
        expect(view.querySelector('[role="alert"]')!.textContent).toBe('Couldn’t load this blockTry again · Timed out');
        act(() => view.querySelector<HTMLButtonElement>('.block-link')!.click());
        expect(retry).toHaveBeenCalledOnce();
        render(<BarChart title="Loading" {...months} series={channels} state={{ status: 'loading' }} />);
        expect(host.querySelector('[aria-busy="true"]')!.textContent).toContain('Loading…');
    });
});

describe('tiles', () => {
    it('breaks a sparkline at a missing bucket', () => {
        const view = render(
            <StatTile
                label="Net sales"
                result={salesTiles}
                measure="net"
                spark={{
                    result: { ...salesSpark, rows: [10, null, 40, 50].map((net) => ({ values: { net } })) },
                    measure: 'net',
                }}
            />,
        );
        // 10 alone, then 40 to 50: two pieces of line, one wash under the pair.
        expect(view.querySelector('.spark-line')!.getAttribute('d')!.match(/M/g)).toHaveLength(2);
        expect(view.querySelector('.spark-wash')!.getAttribute('d')!.match(/M/g)).toHaveLength(1);
    });

    it('says the change with an arrow, a word and the comparison, colored by whether it is good', () => {
        const view = render(
            <StatTile
                label="Net sales"
                result={salesTiles}
                measure="net"
                comparison="net:previous_year"
                comparisonLabel="vs previous year"
                showPrevious
            />,
        );
        expect(view.querySelector('.tile-value')!.textContent).toBe('$1,418,240');
        expect(view.querySelector('.tile-line')!.textContent).toBe('Up8.6%vs previous year($1,305,910)');
        expect(view.querySelector('.tile-delta')!.getAttribute('data-tone')).toBe('good');
        render(
            <StatTile label="Refunds" result={salesTiles} measure="net" comparison="net:previous_year" better="down" />,
        );
        expect(host.querySelector('.tile-delta')!.getAttribute('data-tone')).toBe('bad');
    });

    it('shows a whole number past 2^53, which comes as its digits, and how it changed', () => {
        const columns = [{ name: 'net', role: 'measure' as const, kind: 'number' as const }];
        const totals = { net: '9907199254740993', before: 9_007_199_254_740_991 };
        const view = render(
            <StatTile label="Rows" result={result(columns, [], { totals })} measure="net" comparison="before" />,
        );
        expect(view.querySelector('.tile-value')!.textContent).toBe('9910T');
        expect(view.querySelector('.tile-line')!.textContent).toBe('Up10.0%');
    });

    it('adds and compares a chart’s figures past 2^53 by their digits', async () => {
        const column = (name: string) => ({ name, role: 'measure' as const, kind: 'percent' as const });
        const columns = [
            { name: 'who', role: 'group' as const, kind: 'text' as const },
            ...['a', 'b', 'c'].map(column),
        ];
        const values = { who: 'Ada', a: '9007199254740993', b: 1, c: '9007199254740993' };
        const totals = { a: '9007199254740993', b: '-9007199254740992', c: 0 };
        const view = render(
            <BarChart
                title="Rates"
                result={result(columns, [{ values }], { totals })}
                x="who"
                xLabel="Who"
                series={[
                    { column: 'a', label: 'A' },
                    { column: 'b', label: 'B' },
                ]}
                comparison={{ column: 'c', label: 'Before' }}
            />,
        );
        key(view.querySelector('svg[data-chart="bar"]')!, 'Home');
        // 1 apart, a hundred points; as numbers they are the same.
        expect(view.querySelector('.tip-versus')!.textContent).toBe('+100 pts vs Before');
        const table = [...view.querySelectorAll('button')].find((button) => /table/i.test(button.textContent ?? ''));
        act(() => table!.click());
        // What the columns' totals add up to is 1: 100%.
        expect(view.querySelector('tr[data-total] td:last-child')!.textContent).toBe('100%');
    });

    it('shows no change in points where its digits would be rounded', () => {
        const columns = ['net', 'before'].map((name) => ({ name, role: 'measure' as const, kind: 'percent' as const }));
        const totals = { net: '9007199254740993', before: 0 };
        const view = render(
            <StatTile label="Rate" result={result(columns, [], { totals })} measure="net" comparison="before" />,
        );
        expect(view.querySelector('.tile-value')).not.toBeNull();
        expect(view.querySelector('.tile-delta')).toBeNull();
    });

    it('reads a percent’s change in points, and marks partial, unverified and checked figures with words', () => {
        const view = render(
            <StatTile
                label="Occupancy"
                result={occupancyTile}
                measure="occupancy"
                comparison="occupancy:previous_quarter"
            />,
        );
        expect(view.querySelector('.tile-line')!.textContent).toBe('Down2.1 pts');
        render(<StatTile label="December" result={salesThisMonth} measure="net" />);
        expect(host.querySelector('.tile-label')!.textContent).toBe('DecemberPartial');
        // The last 90 days always end today: they have all the days they ever have, and only say which.
        const window = { label: 'last_90_day', from: '2026-09-04', to: '2026-12-02', partial: true };
        const rolling = { ...salesThisMonth, window, today: '2026-12-02' };
        render(<StatTile label="Lately" result={rolling} measure="net" />);
        expect(host.querySelector('.tile-label')!.textContent).toBe('Lately');
        expect(host.querySelector('[data-slot="tile-recorded"]')!.textContent).toMatch(
            /^September 4\s–\sDecember 2\.$/,
        );
        render(<StatTile label="Payouts" result={payoutsTile} measure="payouts" unverified />);
        expect(host.querySelector('[data-unverified]')!.textContent).toBe(
            'PayoutsUnverified$188,950Left out of totals until checks pass',
        );
        render(<StatTile label="Ledger" measure="x" state={{ status: 'no-access', source: 'Ledger' }} />);
        expect(host.textContent).toBe('LedgerLedger is no longer available, or you don’t have access to it.');
    });
});

describe('tables', () => {
    it('totals with the database’s figures, shows shares and changes, and opens a row’s detail', async () => {
        const load = vi.fn(() => Promise.resolve(westByCategory));
        const kept = vi.fn();
        const view = render(
            <DataTable
                title="Sales by region"
                result={salesByRegion}
                label={{ column: 'region', label: 'Region' }}
                columns={regionColumns}
                loadDetail={load}
                onExpandedChange={kept}
            />,
        );
        const cells = (row: Element) => [...row.children].map((cell) => cell.textContent);
        const body = () => [...view.querySelectorAll('tbody tr')];
        expect(cells(body()[0]!)).toEqual(['Northeast', '5,412', '$431,060', '+11.2%', '30.4%']);
        expect(cells(body()[2]!)[3]).toBe('−2.4%');
        expect(cells(body().at(-1)!)).toEqual(['Total', '18,204', '$1,418,240', '+7.8%', '']);
        const west = view.querySelectorAll<HTMLButtonElement>('button.block-fold')[3]!;
        expect(west.getAttribute('aria-expanded')).toBe('false');
        await act(async () => west.click());
        expect(west.getAttribute('aria-expanded')).toBe('true');
        expect(load).toHaveBeenCalledWith(salesByRegion.rows[3]);
        expect(kept).toHaveBeenCalledWith(['West']);
        const detail = body().filter((row) => row.hasAttribute('data-detail'));
        expect(detail.map((row) => cells(row).slice(0, 3))).toEqual([
            ['Furniture', '1,302', '$171,240'],
            ['Lighting', '1,488', '$98,310'],
            ['Textiles', '1,316', '$66,330'],
        ]);
        expect(document.getElementById(west.getAttribute('aria-controls')!)).toBe(detail[0]);
    });

    it('loads the detail of rows the host kept open, and offers to try again when it fails', async () => {
        const load = vi.fn(() => Promise.reject(new Error('down')));
        const view = render(
            <DataTable
                title="Regions"
                result={salesByRegion}
                label={{ column: 'region', label: 'Region' }}
                columns={regionColumns.slice(0, 2)}
                loadDetail={load}
                expanded={['Midwest']}
            />,
        );
        await act(async () => undefined);
        expect(load).toHaveBeenCalledOnce();
        expect(view.querySelector('tr[data-detail] [role="alert"]')!.textContent).toContain(
            'Couldn’t load this figure',
        );
    });

    it('reloads an open row’s detail when the answer refreshes, and drops an older answer', async () => {
        const answers: ((result: typeof westByCategory) => void)[] = [];
        const load = vi.fn(() => new Promise<typeof westByCategory>((resolve) => answers.push(resolve)));
        const table = (result: typeof salesByRegion) => (
            <DataTable
                title="Regions"
                result={result}
                label={{ column: 'region', label: 'Region' }}
                columns={regionColumns.slice(0, 2)}
                loadDetail={load}
                expanded={['West']}
            />
        );
        const view = render(table(salesByRegion));
        await act(async () => undefined);
        expect(load).toHaveBeenCalledOnce();
        // The answer refreshes before the first detail arrives: the detail is asked for again.
        render(table({ ...salesByRegion, rows: [...salesByRegion.rows] }));
        await act(async () => undefined);
        expect(load).toHaveBeenCalledTimes(2);
        const fresh = (orders: number) => ({
            ...westByCategory,
            rows: westByCategory.rows.slice(0, 1).map((row) => ({ values: { ...row.values, orders } })),
        });
        await act(async () => answers[1]!(fresh(20)));
        await act(async () => answers[0]!(fresh(10)));
        const detail = [...view.querySelectorAll('tr[data-detail]')].map((row) => row.children[1]!.textContent);
        expect(detail).toEqual(['20']);
    });

    it('keeps rows apart whose labels are empty, missing or repeated', async () => {
        const load = vi.fn(() => Promise.resolve(westByCategory));
        const columns = [
            { name: 'region', kind: 'select', role: 'group' },
            { name: 'channel', kind: 'select', role: 'group' },
            { name: 'orders', measure: 'orders', kind: 'number', role: 'measure' },
        ] as const;
        const result = {
            ...salesByRegion,
            columns: [...columns],
            rows: [
                { values: { region: null, channel: 'Online', orders: 1 } },
                { values: { region: '', channel: 'Online', orders: 2 } },
                { values: { region: 'West', channel: 'Online', orders: 3 } },
                { values: { region: 'West', channel: 'Store', orders: 4 } },
            ],
        };
        const kept = vi.fn();
        const view = render(
            <DataTable
                title="Regions"
                result={result}
                label={{ column: 'region', label: 'Region' }}
                columns={[{ column: 'orders', label: 'Orders' }]}
                loadDetail={load}
                onExpandedChange={kept}
            />,
        );
        const folds = view.querySelectorAll<HTMLButtonElement>('button.block-fold');
        await act(async () => folds[0]!.click());
        await act(async () => folds[2]!.click());
        expect(kept).toHaveBeenLastCalledWith(['[null,"Online"]', '["West","Online"]']);
        expect([...folds].map((fold) => fold.getAttribute('aria-expanded'))).toEqual([
            'true',
            'false',
            'true',
            'false',
        ]);
    });

    it('keys rows by their segments too, and shows left-out figures in an explicit value column', async () => {
        const result = {
            ...salesByRegion,
            columns: [
                { name: 'region', kind: 'select', role: 'group' },
                { name: 'channel', kind: 'select', role: 'segment' },
                { name: 'orders', measure: 'orders', kind: 'number', role: 'measure' },
            ] as typeof salesByRegion.columns,
            rows: [
                { values: { region: 'West', channel: 'Online', orders: 3 } },
                { values: { region: 'West', channel: 'Store', orders: 4 } },
            ],
            excluded: { rows: 1, value: { orders: 5 } },
        };
        const kept = vi.fn();
        const view = render(
            <DataTable
                title="Regions"
                result={result}
                label={{ column: 'region', label: 'Region' }}
                columns={[
                    { column: 'orders', label: 'Orders' },
                    { column: 'orders', label: 'Orders shown', show: 'value' },
                ]}
                loadDetail={() => Promise.resolve(westByCategory)}
                onExpandedChange={kept}
            />,
        );
        const folds = view.querySelectorAll<HTMLButtonElement>('button.block-fold');
        await act(async () => folds[1]!.click());
        expect(kept).toHaveBeenLastCalledWith(['["West","Store"]']);
        expect([...folds].map((fold) => fold.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
        const excluded = view.querySelector('tr[data-excluded]')!;
        expect([...excluded.children].slice(1).map((cell) => cell.textContent)).toEqual(['5', '5']);
    });

    it('marks a detail’s partial and unverified rows, and says when it was cut short', async () => {
        const detail = {
            ...westByCategory,
            truncated: true,
            rows: westByCategory.rows.slice(0, 2).map((row, i) => ({
                ...row,
                ...(i === 0 ? { partial: true as const } : { unverified: true as const }),
            })),
        };
        const view = render(
            <DataTable
                title="Regions"
                result={salesByRegion}
                label={{ column: 'region', label: 'Region' }}
                columns={regionColumns.slice(0, 2)}
                loadDetail={() => Promise.resolve(detail)}
                expanded={['West']}
            />,
        );
        await act(async () => undefined);
        const rows = [...view.querySelectorAll('tr[data-detail]')];
        expect(rows.map((row) => row.querySelector('th, td')!.textContent)).toEqual([
            'FurniturePartial',
            'LightingUnverified',
            'Showing the first 2 rows. Totals count every row.',
        ]);
        expect(rows.map((row) => row.hasAttribute('data-detail-last'))).toEqual([false, false, true]);
        // A list of rows says how many there are; it has no totals.
        render(
            <DataTable
                key="listed"
                title="Regions"
                result={salesByRegion}
                label={{ column: 'region', label: 'Region' }}
                columns={regionColumns.slice(0, 2)}
                loadDetail={() => Promise.resolve({ ...detail, listedOf: 2431 })}
                expanded={['West']}
            />,
        );
        await act(async () => undefined);
        expect(host.querySelector('[data-slot="block-truncated"]')!.textContent).toBe('2 of 2,431 shown');
    });

    it('labels detail rows by the detail’s own first column, even when it repeats the parent’s', async () => {
        const detail = {
            ...westByCategory,
            columns: [
                { name: 'category', kind: 'select', role: 'group' },
                { name: 'region', kind: 'select', role: 'group' },
                ...westByCategory.columns.filter((column) => column.role === 'measure'),
            ] as typeof westByCategory.columns,
            rows: westByCategory.rows.slice(0, 1).map((row) => ({ values: { ...row.values, region: 'West' } })),
        };
        const view = render(
            <DataTable
                title="Regions"
                result={salesByRegion}
                label={{ column: 'region', label: 'Region' }}
                columns={regionColumns.slice(0, 2)}
                loadDetail={() => Promise.resolve(detail)}
                expanded={['West']}
            />,
        );
        await act(async () => undefined);
        expect(view.querySelector('tr[data-detail] th')!.textContent).toBe('Furniture');
    });

    it('says a percent’s change in points, up, down or from zero', () => {
        const rates = [
            ['Up', 0.6, 0.5],
            ['Down', 0.5, 0.6],
            ['From zero', 0.05, 0],
        ] as const;
        const view = render(
            <DataTable
                title="Rates"
                result={{
                    ...salesByRegion,
                    columns: [
                        { name: 'name', kind: 'text', role: 'group' },
                        { name: 'rate', measure: 'rate', kind: 'percent', role: 'measure' },
                        { name: 'rate:before', measure: 'rate', window: 'before', kind: 'percent', role: 'measure' },
                    ],
                    rows: rates.map(([name, rate, before]) => ({ values: { name, rate, 'rate:before': before } })),
                    totals: null,
                }}
                label={{ column: 'name', label: 'Name' }}
                columns={[{ column: 'rate', label: 'Change', show: 'change', comparison: 'rate:before' }]}
            />,
        );
        const changes = [...view.querySelectorAll('tbody tr')].map((row) => row.children[1]!.textContent);
        expect(changes).toEqual(['+10 pts', '−10 pts', '+5 pts']);
    });

    it('asks again for a row the host closed and opened', async () => {
        const load = vi.fn(() => Promise.resolve(westByCategory));
        const table = (expanded: string[]) => (
            <DataTable
                title="Regions"
                result={salesByRegion}
                label={{ column: 'region', label: 'Region' }}
                columns={regionColumns.slice(0, 2)}
                loadDetail={load}
                expanded={expanded}
            />
        );
        render(table(['West']));
        await act(async () => undefined);
        render(table([]));
        await act(async () => undefined);
        render(table(['West']));
        await act(async () => undefined);
        expect(load).toHaveBeenCalledTimes(2);
    });

    it('marks the partial row and shows unverified figures on their own row under the total', () => {
        const view = render(
            <DataTable
                title="Payouts"
                result={payoutsByWeek}
                label={{ column: 'week', label: 'Week of', bucket: 'week' }}
                columns={[{ column: 'payout', label: 'Payout' }]}
            />,
        );
        const rows = [...view.querySelectorAll('tbody tr')].map((row) => row.textContent);
        expect(rows[4]!.replaceAll(/\s/g, ' ')).toBe('Nov 30 – Dec 6, 2026Partial$3,026');
        expect(rows.slice(-2)).toEqual(['Total$71,414', 'Unverified, not in total$2,310']);
        render(
            <DataTable
                title="Cut"
                result={truncatedTable}
                label={{ column: 'region', label: 'Region' }}
                columns={[]}
            />,
        );
        expect(host.querySelector('[data-slot="block-truncated"]')!.textContent).toBe(
            'Showing the first 3 rows. Totals count every row.',
        );
    });
});

describe('checks', () => {
    it('gives every check a word for its icon, its figures, or why it can’t run', () => {
        const view = render(
            <ChecksCard
                checks={bookingsChecks}
                gaps={['14 bookings had no end time.']}
                now={bookingsChecks[0]!.at + 4 * 60_000}
                format={{ kind: 'currency', currency: 'USD' }}
            />,
        );
        expect(view.querySelector('.block-description')!.textContent).toBe('Checked 4 minutes ago');
        expect([...view.querySelectorAll('.block-checks li')].map((li) => li.textContent)).toEqual([
            'Failed:Payouts match charges$71,420 and $69,110. Difference $2,310, over the $100 allowed.',
            'Passed:Every booking has a space1,126 rows checked, 0 unmatched.',
            'Can’t run:Invoices match the ledgerLedger is no longer available, or you don’t have access to it, so this check can’t run for you.',
        ]);
        expect(view.querySelector('.block-gaps')!.textContent).toBe('Known gaps14 bookings had no end time.');
    });

    it('shows a share or a newest date with its limit, or why it has none', () => {
        const base = { name: 'a', label: 'Payments have a region', at: 0 };
        const failing = { ...base, status: 'fail' as const, share: 14 / 124, max: 0.02, rows: 124, unmatched: 14 };
        const whole = { value: 12_430_000, column: { kind: 'currency' as const, currency: 'USD', minorUnits: true } };
        const view = render(
            <ChecksCard
                now={0}
                checks={[
                    failing,
                    { ...failing, name: 'b', whole },
                    { ...base, name: 'c', status: 'unknown', reasonCode: 'nothing_to_check', reason: 'English' },
                    { ...base, name: 'd', status: 'unknown', reasonCode: 'mixed_signs', reason: 'English' },
                    { ...base, name: 'e', status: 'fail', newest: '2026-12-26', limit: '2026-12-27', rows: 1 },
                    { ...base, name: 'f', status: 'unknown', reasonCode: 'no_dates', reason: 'English' },
                ]}
            />,
        );
        expect([...view.querySelectorAll('.check-figures')].map((p) => p.textContent)).toEqual([
            '11.3% of 124 rows don’t meet this. The limit is 2%.',
            '11.3% of $124,300 doesn’t meet this. The limit is 2%.',
            'There are no rows or amounts to check.',
            'Some amounts are negative and some positive, so their share can’t be worked out.',
            'The newest row is from Dec 26, 2026. It must be from Dec 27, 2026 or later.',
            'No row it checks has a date up to today.',
        ]);
    });

    it('sums up the worst state in the status pill', () => {
        const pill = (checks: { status: 'pass' | 'fail' | 'unknown' }[]) => {
            render(<StatusPill checks={checks} href="#checks" />);
            return host.querySelector('.status-pill')!.textContent;
        };
        expect(pill([{ status: 'pass' }, { status: 'pass' }])).toBe('All checks pass');
        expect(pill([{ status: 'fail' }, { status: 'unknown' }, { status: 'fail' }])).toBe('2 checks failing');
        expect(pill([{ status: 'unknown' }, { status: 'pass' }])).toBe('1 check can’t run');
        expect(host.querySelector('a.status-pill')!.getAttribute('href')).toBe('#checks');
        // No checks yet is neither a pass nor a failure.
        expect(pill([])).toBe('No checks yet');
        expect(host.querySelector('.status-pill')!.getAttribute('data-status')).toBe('none');
    });
});

describe('text', () => {
    it('binds figures as bold text, never as Markdown or HTML, and keeps only safe links', () => {
        const view = render(
            <TextBlock
                text={
                    'Net is {{ net }}. <b>raw</b> [safe](https://example.com/a) [bad](javascript:alert(1)) [plain](http://example.com) ![x](https://example.com/x.png) [in](/spaces/1)'
                }
                bindings={{ net: '**$5** <i>x</i>' }}
            />,
        );
        const bound = view.querySelector('strong.bound')!;
        expect(bound.textContent).toBe('**$5** <i>x</i>');
        expect(bound.children).toHaveLength(0);
        expect(view.querySelector('b, img, i')).toBeNull();
        expect([...view.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
            'https://example.com/a',
            '/spaces/1',
        ]);
        render(<TextBlock text="A {{ missing }} value." />);
        expect(host.querySelector('strong.bound')!.textContent).toBe('—');
        // Names an object has from its prototype are no bindings.
        render(<TextBlock text="{{ constructor }} and {{ toString }}" bindings={{ net: '$5' }} />);
        expect([...host.querySelectorAll('strong.bound')].map((b) => b.textContent)).toEqual(['—', '—']);
    });

    it('starts a callout with a word for its icon and a bold first sentence, and folds the notes', () => {
        const view = render(
            <Callout tone="warning" lead="Payouts don’t match." text="Unverified until **they** match." />,
        );
        expect(view.querySelector('.block-callout[role="note"]')!.textContent).toBe(
            'Warning: Payouts don’t match. Unverified until they match.',
        );
        render(<Notes text="Built from charges." />);
        expect(host.querySelector('details summary')!.textContent).toBe('How these numbers are built');
        expect(host.querySelector('details')!.open).toBe(false);
    });
});

// @vitest-environment jsdom
import axe from 'axe-core';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BarChart, LineChart } from '@socio/plugin-ui/blocks';
import { bookingsBySpace, membersByMonth, revenueByWeek, salesByMonth } from '@socio/shared/dashboards/fixtures';
import { activeLocale, setActiveLocale } from '@socio/shared/locale';

// Dashboard blocks (CB-452): every chart in each of its states passes axe
// in light and dark; charts move a tooltip by keyboard and read it out;
// a Chart/Table switch shows the same figures; stacked bars are patterned.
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
const every: [string, ReactNode][] = [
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
];

describe.each(['light', 'dark'])('in %s', (scheme) => {
    it.each(every)('passes axe: %s', async (_, node) => {
        document.documentElement.classList.toggle('dark', scheme === 'dark');
        const view = render(node);
        await act(async () => undefined);
        expect(view.querySelector('.data-block')).not.toBeNull();
        expect(await axeViolations(view)).toEqual([]);
    });
});

describe('charts', () => {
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
        expect(view.querySelector('.tip-title')!.textContent).toBe('Dec 2026Partial');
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
        expect(view.querySelector('.chart-partial-note')!.textContent).toBe('* Dec 2026 is partial (2 of 31 days)');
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
        expect(rows[5]).toEqual(['Dec 2026Partial', '4', '2', '6']);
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

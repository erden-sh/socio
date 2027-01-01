// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ExplainAsked } from '@socio/plugin-ui/blocks';
import type { DashboardRunResponse } from '@socio/shared/dashboards/api';
import { checkDashboardDefinition, readDashboardDefinition, readerForm } from '@socio/shared/dashboards/definition';
import { futureBlockDashboard, salesDashboard, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import { salesByMonth, salesByRegion, westByCategory } from '@socio/shared/dashboards/fixtures';

import { DashboardBlocks, useVersusWords, xOf, type BlocksProps } from '../src/modules/dashboards/DashboardBlocks';

// The Dashboards page's blocks (CB-452): a stored definition and its run
// mapped onto the block components, row by row, with the shared rules
// deciding marks, warnings and which callouts show.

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

function render(props: Partial<BlocksProps> & Pick<BlocksProps, 'def'>) {
    root ??= createRoot(host);
    const all: BlocksProps = {
        loadDetail: () => Promise.resolve(westByCategory),
        open: {},
        onOpen: () => undefined,
        ...props,
    };
    act(() => root!.render(<main>{<DashboardBlocks {...all} />}</main>));
    return host;
}

const sales = readDashboardDefinition(salesDashboard)!;

async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${host.textContent}`);
}
const block = (view: Element, name: string) => view.querySelector(`[data-block="${name}"]`);

it('lays out every block of a run, row by row at the layout’s widths, and passes axe', async () => {
    const view = render({ def: sales, run: salesRun });
    const rows = [...view.querySelectorAll<HTMLElement>('.dashboard-row')];
    expect(rows.map((row) => [...row.children].map((child) => child.getAttribute('data-block')))).toEqual([
        ['kpis', 'health'],
        ['by_month'],
        ['by_region', 'trend'],
        // The payouts check is unknown, not failed: its callout takes no place.
        ['checks', 'summary'],
        ['notes'],
    ]);
    expect(rows[0]!.style.gridTemplateColumns).toBe('minmax(0px, 3fr) minmax(0px, 1fr)');
    expect(rows[3]!.style.gridTemplateColumns).toBe('minmax(0px, 1fr) minmax(0px, 1fr)');
    expect(block(view, 'kpis')!.textContent).toContain('Net sales');
    // The tiles wait on the payouts check (`unverifiedWhen`), which couldn't run for this viewer.
    expect(block(view, 'kpis')!.textContent).toContain('Unverified');
    // The status block's pill links to the checks block listing the same checks.
    expect(block(view, 'health')!.querySelector('a')!.getAttribute('href')).toBe('#block-checks');
    expect(block(view, 'checks')!.textContent).toContain('Orders without a paid date: 12 rows');
    const passed = salesRun.checks.map((check) =>
        check.name === 'payouts_match' ? { ...check, status: 'pass' as const, reason: undefined } : check,
    );
    render({ def: sales, run: { ...salesRun, checks: passed } });
    expect(block(view, 'kpis')!.textContent).not.toContain('Unverified');
    expect(block(view, 'kpis')!.textContent).toContain('vs previous year');
    const result = await axe.run(view, { rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
});

it('shows a callout once its condition holds, and a block of an unknown type as such', () => {
    const failed: DashboardRunResponse = {
        ...salesRun,
        checks: salesRun.checks.map((check) =>
            check.name === 'payouts_match' ? { ...check, status: 'fail', reason: undefined } : check,
        ),
    };
    const view = render({ def: readDashboardDefinition(futureBlockDashboard)!, run: failed });
    expect(block(view, 'gap_note')!.textContent).toContain("Payouts don't match orders yet.");
    expect(block(view, 'map')!.textContent).toContain('This block needs a newer version of Socio.');
});

it('marks every block loading before the first run, and failed with a retry when the run fails', () => {
    let view = render({ def: sales });
    expect(view.querySelectorAll('[aria-busy="true"]').length).toBeGreaterThan(0);
    // A callout waits for the run: nothing to show yet.
    expect(block(view, 'gap_note')).toBeNull();
    const retry = vi.fn();
    view = render({ def: sales, failed: { message: 'The figures didn’t load.', retry } });
    const button = [...view.querySelectorAll('button')].find((b) => /try again/i.test(b.textContent ?? ''));
    expect(button).toBeDefined();
    act(() => button!.click());
    expect(retry).toHaveBeenCalled();
});

it('answers a block the viewer can’t read as no access, and the rest still draw', () => {
    const run: DashboardRunResponse = {
        ...salesRun,
        blocks: { ...salesRun.blocks, by_region: { status: 'no_access', source: 'orders' } },
    };
    const view = render({ def: sales, run });
    expect(block(view, 'by_region')!.querySelector('tbody')).toBeNull();
    expect(block(view, 'by_month')!.querySelector('svg')).not.toBeNull();
});

it('opens a table row’s detail through the page, and keeps the open rows', async () => {
    const loadDetail = vi.fn(() => Promise.resolve(westByCategory));
    const onOpen = vi.fn();
    const view = render({ def: sales, run: salesRun, loadDetail, onOpen });
    const fold = block(view, 'by_region')!.querySelectorAll<HTMLButtonElement>('button.block-fold')[0]!;
    await act(async () => fold.click());
    expect(loadDetail).toHaveBeenCalledWith(
        'by_region',
        expect.objectContaining({ values: expect.any(Object) }),
        'region',
    );
    expect(onOpen).toHaveBeenCalledWith('by_region', [expect.any(String)]);
});

it('marks a chart’s and a table’s figures, details included, while their unverifiedWhen check isn’t passing', async () => {
    const def = readDashboardDefinition({
        ...salesDashboard,
        blocks: {
            ...salesDashboard.blocks,
            by_month: { ...salesDashboard.blocks.by_month, unverifiedWhen: ['payouts_match'] },
            by_region: { ...salesDashboard.blocks.by_region, unverifiedWhen: ['payouts_match'] },
        },
    })!;
    const marks = (element: Element | null) => element!.textContent!.split('Unverified').length - 1;
    // A chart shows a point's marks in its tooltip: point at the first month from the keyboard.
    const pointed = (view: Element) => {
        const svg = block(view, 'by_month')!.querySelector('svg[data-chart]')!;
        act(() => svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
        return block(view, 'by_month')!;
    };
    // payouts_match is unknown in the sample run.
    const view = render({ def, run: salesRun, open: { by_region: [salesByRegion.rows[0]!.key!] } });
    expect(marks(pointed(view))).toBeGreaterThan(0);
    await until(() => !!block(view, 'by_region')!.querySelector('tr[data-detail] .row-label'), 'the detail');
    const rows = [...block(view, 'by_region')!.querySelectorAll('tbody tr')].filter(
        (row) => !row.hasAttribute('data-excluded') && row.querySelector('.row-label'),
    );
    // Every row is marked: the block's own and the opened row's detail.
    expect(rows.some((row) => row.hasAttribute('data-detail'))).toBe(true);
    expect(rows.filter((row) => !row.textContent!.includes('Unverified'))).toEqual([]);
    // Once the check passes, nothing is marked.
    const passed = salesRun.checks.map((check) =>
        check.name === 'payouts_match' ? { ...check, status: 'pass' as const, reason: undefined } : check,
    );
    render({ def, run: { ...salesRun, checks: passed } });
    expect(marks(pointed(view))).toBe(0);
    expect(marks(block(view, 'by_region'))).toBe(0);
});

it('shows the figures left out of a table’s total only when the definition asks', () => {
    const excluded = { rows: 2, value: { net: 410 } };
    const run: DashboardRunResponse = {
        ...salesRun,
        blocks: { ...salesRun.blocks, by_region: { status: 'ok', result: { ...salesByRegion, excluded } } },
    };
    const table = (showExcluded: boolean | undefined) => {
        const def = readDashboardDefinition({
            ...salesDashboard,
            blocks: { ...salesDashboard.blocks, by_region: { ...salesDashboard.blocks.by_region, showExcluded } },
        })!;
        const found = !!block(render({ def, run }), 'by_region')!.querySelector('tr[data-excluded]');
        act(() => root?.unmount());
        root = undefined;
        return found;
    };
    expect(table(true)).toBe(true);
    expect(table(false)).toBe(false);
    expect(table(undefined)).toBe(false);
});

it('draws bars side by side when the definition says stacked: false, stacked otherwise', () => {
    const bars = (stacked: boolean | undefined) => {
        const def = readDashboardDefinition({
            ...salesDashboard,
            blocks: { ...salesDashboard.blocks, by_month: { ...salesDashboard.blocks.by_month, stacked } },
        })!;
        const view = render({ def, run: salesRun });
        const xs = [...block(view, 'by_month')!.querySelectorAll('svg[data-chart="bar"] path[data-series]')].map((r) =>
            // A bar's left edge: the path's first x.
            Number(/^M\s*(-?[\d.]+)/.exec(r.getAttribute('d') ?? '')?.[1]),
        );
        act(() => root?.unmount());
        root = undefined;
        return xs;
    };
    // Two series: stacked, each month's two bars share an x; side by side, they don't.
    const stacked = bars(undefined);
    expect(stacked.length).toBeGreaterThan(0);
    expect(new Set(stacked).size).toBe(stacked.length / 2);
    const apart = bars(false);
    expect(new Set(apart).size).toBe(apart.length);
});

it('reads a time axis from the result’s time column when the named one isn’t there', () => {
    const renamed = {
        ...salesByMonth,
        columns: salesByMonth.columns.map((c) => (c.name === 'month' ? { ...c, name: 'paid_on' } : c)),
    };
    expect(xOf(salesByMonth, 'month')).toBe('month');
    // No x: the time column (the shared chartX rule).
    expect(xOf(renamed, undefined)).toBe('paid_on');
    // An x stored before validation checked it, which the answer lacks: the time column too.
    expect(xOf(renamed, 'month')).toBe('paid_on');
    // A group axis without a time column keeps the name it gives.
    expect(xOf(westByCategory, 'region')).toBe('region');
});

it('words every comparison window after "vs", custom ones included', () => {
    let words: (label: string) => string = () => '';
    function Probe() {
        words = useVersusWords();
        return null;
    }
    root ??= createRoot(host);
    act(() => root!.render(<Probe />));
    expect(words('previous_year')).toBe('previous year');
    expect(words('last_3_month')).toBe('the last 3 months');
    expect(words('last_1_week')).toBe('the last week');
    expect(words('between_2026-01-01_2026-03-31')).toBe('Jan 1, 2026 to Mar 31, 2026');
    // A label this client doesn't know reads as words, never as a key.
    expect(words('next_fortnight')).toBe('next fortnight');
});

it('shows a share a text binds, on the definition a reader gets', () => {
    // Both read the dashboard without `?form=edit`, where the check is a stand-in count.
    const stored = {
        ...salesDashboard,
        blocks: {
            ...salesDashboard.blocks,
            summary: { type: 'text', title: 'Summary', markdown: 'Without a region: {{ check.has_region.share }}.' },
        },
        checks: [
            ...salesDashboard.checks!,
            {
                name: 'has_region',
                label: 'Orders have a region',
                share: { source: 'orders', where: { field: 'region', op: 'is_empty' }, of: { op: 'count' }, max: 0.02 },
            },
        ],
    };
    expect(checkDashboardDefinition(stored).ok).toBe(true);
    const def = readDashboardDefinition(readerForm(stored))!;
    expect(def.checks!.at(-1)).toHaveProperty('count');
    const figures = { status: 'fail' as const, share: 14 / 124, max: 0.02, rows: 124, unmatched: 14 };
    const share = { name: 'has_region', label: 'Orders have a region', at: 0, ...figures };
    const run = { ...salesRun, checks: [...salesRun.checks, share] };
    expect(block(render({ def, run }), 'summary')!.textContent).toContain('Without a region: 11.3%.');
});

it('puts a button that asks how a figure is worked out on each card over a metric', async () => {
    const info = {
        version: 1,
        label: 'Net',
        meaning: '',
        unit: { unit: 'number' as const },
        ownerUserId: 'u',
        reads: true,
    };
    const asked: ExplainAsked[] = [];
    const metrics = {
        names: { net: info, orders: info, online: { version: 1, gone: true as const } },
        // `online` isn't there any more, and `average` is worked out on the dashboard.
        blocks: { kpis: ['net'], by_month: ['online'], by_region: ['orders', 'net'] },
    };
    const explain = { metrics, open: (one: ExplainAsked) => asked.push(one) };
    const view = render({ def: sales, run: salesRun, explain });
    const buttons = () => [...view.querySelectorAll<HTMLButtonElement>('.block-explain:not(.row-explain *)')];
    const names = () => buttons().map((button) => button.getAttribute('aria-label'));
    expect(names()).toEqual(['How it’s worked out: Net sales', 'How it’s worked out: By region']);
    // Its name shows to the pointer and the keyboard, not the browser's own late one.
    expect(buttons()[0]!.title).toBe('');
    buttons().forEach((button) => button.click());
    // A comparison's column is its metric's.
    expect(asked.map(({ block, metrics }) => [block, metrics])).toEqual([
        ['kpis', ['net']],
        ['by_region', ['orders', 'net']],
    ]);
    expect(asked.map(({ from }) => from)).toEqual(buttons());
    const { violations } = await axe.run(view, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);

    // On each kind of chart; and a column that shows an earlier period asks about its metric.
    const { by_month, trend, by_region } = sales.blocks as Record<string, Record<string, unknown>>;
    const charts = readDashboardDefinition({
        ...salesDashboard,
        layout: { rows: [{ blocks: ['by_month', 'trend'] }, { blocks: ['by_region'] }] },
        blocks: {
            by_month,
            trend: { ...trend, series: [{ column: 'net', label: 'Net' }] },
            by_region: { ...by_region, columns: [{ column: 'net:previous_year', label: 'Before' }] },
        },
    })!;
    const live = {
        names: { net: info, online: info, in_store: info },
        blocks: { by_month: ['online', 'in_store'], trend: ['net'], by_region: ['net'] },
    };
    asked.length = 0;
    const drawn = { def: charts, explain: { ...explain, metrics: live } };
    render({ ...drawn, run: salesRun });
    buttons().forEach((button) => button.click());
    expect(asked.map(({ block, metrics }) => [block, metrics])).toEqual([
        ['by_month', ['online', 'in_store']],
        ['trend', ['net']],
        ['by_region', ['net']],
    ]);

    // Who can't read the data may still ask what the figure means; while it loads there is nothing to ask about.
    const refused = Object.fromEntries(
        Object.keys(salesRun.blocks).map((name) => [name, { status: 'no_access' as const, source: 'orders' }]),
    );
    for (const [shown, count] of [
        [{ def: sales, explain }, 2],
        [drawn, 3],
    ] as const) {
        render({ ...shown, run: { ...salesRun, blocks: refused } });
        expect(names()).toHaveLength(count);
        render(shown);
        expect(names()).toEqual([]);
    }
    render({ def: sales, run: salesRun });
    expect(names()).toEqual([]);
});

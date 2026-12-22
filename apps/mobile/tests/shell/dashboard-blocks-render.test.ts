import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DashboardRunResponse } from '@socio/shared/dashboards/api';
import { readDashboardDefinition, type ReadDefinition } from '@socio/shared/dashboards/definition';
import { salesDashboard, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import type { result } from '@socio/shared/dashboards/fixtures';

import { DashboardBlock } from '../../src/screens/dashboard-blocks';
import { type BlockView, dashboardBlocks } from '../../src/shell/dashboards';

// A dashboard's table and chart, rendered (CB-452): a table row and a detail
// row holding unverified figures say "Unverified", and a chart marks each
// bucket holding them under its axis with a note naming them, whether or not
// a check names them (`blockUnverified`). React Native's views and
// react-native-svg's shapes are stood in for by host elements of the same
// names, with their props as given.

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        View: host('View'),
        Pressable: host('Pressable'),
        ActivityIndicator: host('ActivityIndicator'),
        ScrollView: host('ScrollView'),
    };
});

vi.mock('react-native-svg', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        default: host('Svg'),
        Circle: host('Circle'),
        Defs: host('Defs'),
        G: host('G'),
        Line: host('SvgLine'),
        Path: host('Path'),
        Pattern: host('Pattern'),
        Rect: host('Rect'),
        Text: host('SvgText'),
    };
});

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { AppSymbol: host('AppSymbol'), Button: host('Button'), Text: host('Text') };
});

vi.mock('../../src/theme/scheme', () => ({
    useScheme: () => 'light',
    useColors: () => new Proxy({}, { get: () => '#000' }),
}));

vi.mock('../../src/i18n/use-t', () => ({
    useSay: () => (line: unknown) => (typeof line === 'string' ? line : JSON.stringify(line)),
}));

vi.mock('../../src/screens/chat-markdown', () => ({
    MarkdownBlock: (props: Record<string, unknown>): ReactNode => h('MarkdownBlock', props),
}));

type Ok = { result: ReturnType<typeof result> };

const definition = readDashboardDefinition(salesDashboard) as ReadDefinition;
const months = (salesRun.blocks.by_month as Ok).result;
const regions = (salesRun.blocks.by_region as Ok).result;

/** The sales run with March and April, and the first region, holding unverified figures. */
const run: DashboardRunResponse = {
    ...salesRun,
    blocks: {
        ...salesRun.blocks,
        by_month: {
            status: 'ok',
            result: {
                ...months,
                rows: months.rows.map((row, i) => (i === 2 || i === 3 ? { ...row, unverified: true } : row)),
            },
        },
        by_region: {
            status: 'ok',
            result: { ...regions, rows: regions.rows.map((row, i) => (i === 0 ? { ...row, unverified: true } : row)) },
        },
    },
};

const actions = { toggleRow: () => {}, retryRow: () => {}, openWeb: () => {} };

const rendered: ReactTestRenderer[] = [];
afterEach(() => {
    for (const renderer of rendered.splice(0)) {
        act(() => renderer.unmount());
    }
});

function render(view: BlockView) {
    let renderer: ReactTestRenderer | undefined;
    act(() => {
        renderer = create(h(DashboardBlock, { view, actions }));
    });
    rendered.push(renderer!);
    return renderer!;
}

const ids = (renderer: ReactTestRenderer) =>
    renderer.root
        .findAll((node) => typeof node.type === 'string' && typeof node.props.testID === 'string')
        .map((node) => String(node.props.testID));

describe('unverified figures, rendered', () => {
    it('says "Unverified" on a table row holding them, and only there', () => {
        const views = dashboardBlocks({ definition, run, failed: null, open: {}, details: {}, now: Date.now() });
        const table = views.find((view) => view.name === 'by_region')!;
        expect(table.kind).toBe('table');
        const tableRows = table.kind === 'table' ? table.table!.rows : [];
        const marks = ids(render(table)).filter((id) => id.endsWith('-unverified'));
        expect(marks).toEqual([`dashboard-row-by_region-${tableRows[0]!.key}-unverified`]);
    });

    it('says "Unverified" on a detail row holding them', () => {
        const base = dashboardBlocks({ definition, run, failed: null, open: {}, details: {}, now: Date.now() });
        const table = base.find((view) => view.name === 'by_region');
        const key = table?.kind === 'table' ? table.table!.rows[1]!.key : '';
        const detailResult = regions;
        const views = dashboardBlocks({
            definition,
            run,
            failed: null,
            open: { by_region: [key] },
            details: {
                [`by_region\u0000${key}`]: {
                    status: 'ready',
                    answer: {
                        status: 'ok',
                        result: {
                            ...detailResult,
                            rows: detailResult.rows.map((row, i) => (i === 1 ? { ...row, unverified: true } : row)),
                        },
                    },
                },
            },
            now: Date.now(),
        });
        const opened = views.find((view) => view.name === 'by_region')!;
        const detailMarks = ids(render(opened)).filter((id) => id.startsWith('dashboard-detail-by_region-'));
        expect(detailMarks).toHaveLength(1);
        expect(detailMarks[0]).toMatch(/-unverified$/);
    });

    it('marks a chart’s unverified buckets under its axis, with a note naming them', () => {
        const views = dashboardBlocks({ definition, run, failed: null, open: {}, details: {}, now: Date.now() });
        const chart = views.find((view) => view.name === 'by_month')!;
        const renderer = render(chart);
        // The chart draws once it knows its width.
        const box = renderer.root.find((node) => node.props.testID === 'dashboard-chart-by_month');
        act(() => box.props.onLayout({ nativeEvent: { layout: { width: 360 } } }));
        const found = ids(renderer);
        expect(found.filter((id) => id === 'dashboard-chart-by_month-unverified-mark')).toHaveLength(2);
        expect(found).toContain('dashboard-chart-by_month-unverified');
    });

    it('says it can’t draw values past the largest number, to sight and to screen readers', () => {
        const views = dashboardBlocks({ definition, run, failed: null, open: {}, details: {}, now: Date.now() });
        const view = views.find((view) => view.name === 'by_month')!;
        if (view.kind !== 'chart' || view.chart === null) {
            throw new Error('by_month is a chart');
        }
        const { model } = view.chart;
        expect(model.series.length).toBeGreaterThan(1);
        // Stacked, Number.MAX_VALUE on top of Number.MAX_VALUE adds up to Infinity.
        const huge: BlockView = {
            ...view,
            chart: {
                ...view.chart,
                stacked: true,
                model: {
                    ...model,
                    series: model.series.map((series) => ({
                        ...series,
                        values: series.values.map(() => Number.MAX_VALUE),
                    })),
                },
            },
        };
        const renderer = render(huge);
        const box = renderer.root.find((node) => node.props.testID === 'dashboard-chart-by_month');
        expect(box.props.accessibilityLabel).not.toContain('chart.undrawable');
        act(() => box.props.onLayout({ nativeEvent: { layout: { width: 360 } } }));
        expect(ids(renderer)).toContain('dashboard-chart-by_month-undrawable');
        // No chart drawing (the legend's swatches stay), and no path with a non-finite number.
        expect(renderer.root.findAll((node) => (node.type as unknown) === 'Svg' && node.props.width === 360)).toEqual(
            [],
        );
        for (const path of renderer.root.findAll((node) => (node.type as unknown) === 'Path')) {
            expect(String(path.props.d)).not.toMatch(/NaN|Infinity/);
        }
        const label = String(
            renderer.root.find((node) => node.props.testID === 'dashboard-chart-by_month').props.accessibilityLabel,
        );
        expect(label).toContain(JSON.stringify(view.chart.summary));
        expect(label).toContain('app.dashboards:chart.undrawable');
    });

    it('draws no mark where nothing is unverified', () => {
        const views = dashboardBlocks({
            definition,
            run: salesRun,
            failed: null,
            open: {},
            details: {},
            now: Date.now(),
        });
        const chart = views.find((view) => view.name === 'by_month')!;
        const renderer = render(chart);
        const box = renderer.root.find((node) => node.props.testID === 'dashboard-chart-by_month');
        act(() => box.props.onLayout({ nativeEvent: { layout: { width: 360 } } }));
        expect(ids(renderer).filter((id) => id.includes('unverified'))).toEqual([]);
    });

    it('scrolls a table sideways past the card’s width, every figure whole', () => {
        const views = dashboardBlocks({ definition, run, failed: null, open: {}, details: {}, now: Date.now() });
        const table = views.find((view) => view.name === 'by_region')!;
        const renderer = render(table);
        const box = renderer.root.find((node) => node.props.testID === 'dashboard-table-by_region');
        // Wide enough: no scroll.
        act(() => box.props.onLayout({ nativeEvent: { layout: { width: 2000 } } }));
        expect(ids(renderer)).not.toContain('dashboard-table-by_region-scroll');
        // Narrower than its columns: a sideways scroll.
        act(() => box.props.onLayout({ nativeEvent: { layout: { width: 120 } } }));
        expect(ids(renderer)).toContain('dashboard-table-by_region-scroll');
        const cut = renderer.root.findAll(
            (node) =>
                String(node.type) === 'Text' &&
                typeof node.props.numberOfLines === 'number' &&
                node.props.className === 'text-right',
        );
        expect(cut).toEqual([]);
    });
});

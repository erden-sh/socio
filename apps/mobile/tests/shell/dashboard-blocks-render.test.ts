import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DashboardRunResponse } from '@socio/shared/dashboards/api';
import { readDashboardDefinition, type ReadDefinition } from '@socio/shared/dashboards/definition';
import { salesDashboard, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import type { result } from '@socio/shared/dashboards/fixtures';
import type { ShownRun } from '@socio/shared/dashboards/kept';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { dashboards, say, type Words } from '../../src/i18n/words';
import { DashboardBlock } from '../../src/screens/dashboard-blocks';
import { chartGeometry } from '../../src/shell/dashboard-chart';
import {
    type BlockView,
    dashboardBlocks,
    TABLE_FIGURE_MIN,
    TABLE_GAP,
    TABLE_LABEL_MIN,
} from '../../src/shell/dashboards';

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

const wordsOf = (line: unknown) => (typeof line === 'string' ? line : JSON.stringify(line));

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

const { i18n } = createAppI18n('en-US', BUNDLED);
const en = (line: Words) => say((key, options) => i18n.t(key, options as never) as unknown as string, line);

/** How wide a phone's proportional letters are, near enough: digits of one width only where the style says so. */
const widthOf = (text: string, tabular: boolean) =>
    [...text].reduce((sum, letter) => {
        if (/\d/.test(letter)) {
            return sum + (tabular || letter !== '1' ? 8 : 5);
        }
        return sum + (/[ijl.,() ]/.test(letter) ? 3 : /[MwmN—]/.test(letter) ? 12 : 7);
    }, 0);

/** The lines a wrapping row of the legend takes at a width: its entries side by side, a long one's words wrapped. */
function linesOf(row: ReactTestInstance, width: number) {
    const words = (node: ReactTestInstance | string, tabular = false): number[] =>
        typeof node === 'string'
            ? (node.startsWith('{') ? en(JSON.parse(node) as Words) : node)
                  .split(/(?<= )/)
                  .map((word) => widthOf(word, tabular))
            : node.children.flatMap((child) => words(child, tabular || node.props.style?.fontVariant !== undefined));
    const wrap = (widths: readonly number[], gap: number, room: number) => {
        let [lines, at] = [1, 0];
        for (const one of widths) {
            const next = at === 0 ? one : at + gap + one;
            [lines, at] = next > room && at > 0 ? [lines + 1, one] : [lines, next];
        }
        return lines;
    };
    const entries = row.children.filter((child) => typeof child !== 'string').map((child) => words(child));
    const long = entries.map((entry) => entry.reduce((sum, one) => sum + one, 0));
    const own = entries.reduce((sum, entry, i) => sum + (long[i]! > width ? wrap(entry, 0, width) - 1 : 0), 0);
    return (
        own +
        wrap(
            long.map((one) => Math.min(one, width)),
            16,
            width,
        )
    );
}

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
        const detailMarks = ids(render(opened)).filter(
            (id) => id.startsWith('dashboard-detail-by_region-') && !id.endsWith('-label'),
        );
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
        // Nothing to tap, and nothing that says to.
        expect(box.props.onPress).toBeUndefined();
        expect(ids(renderer)).not.toContain('dashboard-chart-by_month-figures');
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

    describe('a tap on a chart', () => {
        const chartOf = (name: string) =>
            dashboardBlocks({ definition, run: salesRun, failed: null, open: {}, details: {}, now: Date.now() }).find(
                (view) => view.name === name,
            )! as Extract<BlockView, { kind: 'chart' }>;
        const boxOf = (renderer: ReactTestRenderer) =>
            renderer.root.find((node) => node.props.testID === 'dashboard-chart-by_month').props;
        const layOut = (renderer: ReactTestRenderer) =>
            act(() => boxOf(renderer).onLayout({ nativeEvent: { layout: { width: 360 } } }));
        /** Taps the middle of a column. */
        const tap = (renderer: ReactTestRenderer, view: Extract<BlockView, { kind: 'chart' }>, column: number) => {
            const { left, band } = chartGeometry(view.chart!.model, view.type, view.chart!.stacked, 360);
            act(() => boxOf(renderer).onPress({ nativeEvent: { locationX: left + band * (column + 0.5) } }));
        };
        /** The strings under the chart, in order. */
        const said = (renderer: ReactTestRenderer) => {
            const texts = (node: ReactTestInstance | string): string =>
                typeof node === 'string' ? node : node.children.map(texts).join('');
            return texts(renderer.root.find((node) => node.props.testID === 'dashboard-chart-by_month-figures'));
        };

        it('says the figures of the column nearest to it, and the same one again takes them away', () => {
            const view = chartOf('by_month');
            const renderer = render(view);
            layOut(renderer);
            const { columns } = view.chart!;
            expect(said(renderer)).toContain('chart.tap');
            expect(ids(renderer)).not.toContain('dashboard-chart-by_month-picked');
            for (const column of [3, 4]) {
                tap(renderer, view, column);
                expect(said(renderer)).toContain(columns[column]!.title);
                for (const { value } of columns[column]!.figures) {
                    expect(said(renderer)).toContain(value);
                }
                expect(said(renderer)).not.toContain('chart.tap');
                expect(ids(renderer)).toContain('dashboard-chart-by_month-picked');
            }
            tap(renderer, view, 4);
            expect(said(renderer)).toContain('chart.tap');
            expect(ids(renderer)).not.toContain('dashboard-chart-by_month-picked');
        });

        it('says of a month that isn’t over that it is partial, to sight and to screen readers', () => {
            const view = chartOf('by_month');
            const renderer = render(view);
            layOut(renderer);
            const last = view.chart!.columns.length - 1;
            const partial = JSON.stringify(dashboards('table.partial-row', { label: 'Dec 2026' }));
            tap(renderer, view, last - 1);
            expect(said(renderer)).not.toContain('table.partial-row');
            tap(renderer, view, last);
            expect(said(renderer)).toContain(partial);
            expect(boxOf(renderer).accessibilityValue.text).toContain(partial);
        });

        it('keeps the place with new figures, and lets it go when the columns are other ones', () => {
            const view = chartOf('by_month');
            const renderer = render(view);
            layOut(renderer);
            tap(renderer, view, 3);
            const columns = view.chart!.columns.map((column) => ({
                ...column,
                figures: column.figures.map((entry) => ({ ...entry, value: '$7' })),
            }));
            const show = (next: typeof columns) =>
                act(() =>
                    renderer.update(
                        h(DashboardBlock, { view: { ...view, chart: { ...view.chart!, columns: next } }, actions }),
                    ),
                );
            show(columns);
            expect(said(renderer)).toContain('$7');
            // Other columns, the one in its place another or the same: what was tapped is gone for good.
            const others = [columns.map((column) => ({ ...column, title: `${column.title}, other` })), []];
            for (const other of [...others, columns.slice(0, 6)]) {
                tap(renderer, view, 4);
                expect(said(renderer)).toContain('$7');
                show(other);
                expect(said(renderer)).toContain('chart.tap');
                show(columns);
                expect(said(renderer)).toContain('chart.tap');
            }
        });

        it('leaves the figures to the chart’s own words for a screen reader, on both phones', () => {
            const renderer = render(chartOf('by_month'));
            layOut(renderer);
            for (const part of ['figures', 'room']) {
                const { props } = renderer.root.find(
                    (node) =>
                        (node.type as unknown) === 'View' && node.props.testID === `dashboard-chart-by_month-${part}`,
                );
                expect(props.accessibilityElementsHidden).toBe(true);
                expect(props.importantForAccessibility).toBe('no-hide-descendants');
            }
        });

        it('keeps the room any column’s figures take, at every width', () => {
            const view = chartOf('by_month');
            // Names of one length and several widths, figures likewise, and both marks.
            const values = ['$11,111', '—', '$1.11', '$888 (Nov 3)', '$888 (May 4)', '$88,888,888'];
            const columns = view.chart!.columns.map((column, i) => ({
                ...column,
                title: ['Little Hill Jul 2026', 'Main Market May 2026', 'Hill 11'][i % 3]!,
                partial: i % 4 === 1,
                unverified: i % 5 === 1,
                figures: column.figures.map((entry, slot) => ({ ...entry, value: values[(i + slot) % 6]! })),
            }));
            const renderer = render({ ...view, chart: { ...view.chart!, columns } });
            layOut(renderer);
            const rows = (part: string) =>
                renderer.root
                    .find(
                        (node) =>
                            (node.type as unknown) === 'View' &&
                            node.props.testID === `dashboard-chart-by_month-${part}`,
                    )
                    .findAll(
                        (node) =>
                            (node.type as unknown) === 'View' &&
                            String(node.props.className).startsWith('w-full shrink-0 flex-row flex-wrap'),
                    );
            const isTitle = (row: ReactTestInstance) => row.props.className.includes('items-baseline');
            const highest = (part: string, title: boolean, width: number) =>
                Math.max(
                    ...rows(part)
                        .filter((row) => isTitle(row) === title)
                        .map((row) => linesOf(row, width)),
                );
            const widths = Array.from({ length: 60 }, (_, i) => 60 + i * 5);
            const room = widths.map((width) => [highest('room', true, width), highest('room', false, width)]);
            for (const column of [null, ...columns.keys()]) {
                if (column !== null) {
                    tap(renderer, view, column);
                }
                for (const [i, width] of widths.entries()) {
                    expect(highest('figures', true, width)).toBeLessThanOrEqual(room[i]![0]!);
                    expect(highest('figures', false, width)).toBeLessThanOrEqual(room[i]![1]!);
                }
            }
        });

        it('moves along the columns by a screen reader’s swipes, each said with its figures', () => {
            const view = chartOf('by_month');
            const renderer = render(view);
            layOut(renderer);
            const { columns } = view.chart!;
            const swipe = (actionName: string) =>
                act(() => boxOf(renderer).onAccessibilityAction({ nativeEvent: { actionName } }));
            expect(boxOf(renderer).accessibilityRole).toBe('adjustable');
            expect(boxOf(renderer).accessibilityValue).toBeUndefined();
            swipe('increment');
            expect(boxOf(renderer).accessibilityValue.text).toBe(
                [
                    columns[0]!.title,
                    ...columns[0]!.figures.map(({ label, value }) => `${wordsOf(label)} ${value}`),
                ].join('. '),
            );
            swipe('increment');
            expect(boxOf(renderer).accessibilityValue.text).toContain(columns[1]!.title);
            swipe('decrement');
            swipe('decrement');
            // No further than the first.
            expect(boxOf(renderer).accessibilityValue.text).toContain(columns[0]!.title);
            // A double tap has no place on the chart, so it changes nothing.
            act(() => boxOf(renderer).onPress({ nativeEvent: {} }));
            expect(boxOf(renderer).accessibilityValue.text).toContain(columns[0]!.title);
        });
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

describe('a table at a phone’s width (#349)', () => {
    const views = () => dashboardBlocks({ definition, run, failed: null, open: {}, details: {}, now: Date.now() });

    /** The by_region table, laid out in `width` points. */
    function laidOut(view: BlockView, width: number) {
        const renderer = render(view);
        const box = renderer.root.find((node) => node.props.testID === 'dashboard-table-by_region');
        act(() => box.props.onLayout({ nativeEvent: { layout: { width } } }));
        return renderer;
    }

    /** The nearest host element holding `node` (the mocked components render host elements). */
    const hostParent = (node: ReactTestInstance): ReactTestInstance => {
        let up = node.parent;
        while (up !== null && typeof up.type !== 'string') {
            up = up.parent;
        }
        return up!;
    };

    const labels = (renderer: ReactTestRenderer, prefix: string) =>
        renderer.root.findAll(
            (node) =>
                String(node.type) === 'Text' &&
                typeof node.props.testID === 'string' &&
                node.props.testID.startsWith(prefix) &&
                node.props.testID.endsWith('-label'),
        );

    it('keeps each row’s name on one line, cut with an ellipsis, never broken mid-word', () => {
        const table = views().find((view) => view.name === 'by_region')!;
        const rows = table.kind === 'table' ? table.table!.rows : [];
        const found = labels(laidOut(table, 323), 'dashboard-row-by_region-');
        expect(found).toHaveLength(rows.length);
        for (const label of found) {
            expect(label.props.numberOfLines).toBe(1);
            expect(label.props.ellipsizeMode).toBe('tail');
        }
    });

    it('puts the Unverified tag under the name, not beside it, so it never squeezes the name', () => {
        const table = views().find((view) => view.name === 'by_region')!;
        const key = table.kind === 'table' ? table.table!.rows[0]!.key : '';
        const renderer = laidOut(table, 323);
        const label = renderer.root.find((node) => node.props.testID === `dashboard-row-by_region-${key}-label`);
        const tag = renderer.root.find(
            (node) => String(node.type) === 'Text' && node.props.testID === `dashboard-row-by_region-${key}-unverified`,
        );
        expect(tag.props.numberOfLines).toBe(1);
        // Name and tag share a column (no flex-row), the name across its whole width.
        const box = hostParent(label);
        expect(String(box.type)).toBe('View');
        expect(box.props.className).not.toMatch(/flex-row/);
        expect(box.findAll((node) => node === tag)).toHaveLength(1);
        expect(label.props.className).toMatch(/self-stretch/);
    });

    it('scrolls a three-figure table sideways in a 390-point phone’s card, every column reachable', () => {
        const table = views().find((view) => view.name === 'by_region')!;
        const columns = table.kind === 'table' ? table.table!.columns.length : 0;
        expect(columns).toBe(3);
        // 390 points less the screen's and the card's padding.
        const renderer = laidOut(table, 323);
        const scroll = renderer.root.find(
            (node) => String(node.type) === 'ScrollView' && node.props.testID === 'dashboard-table-by_region-scroll',
        );
        const grid = scroll.findAll((node) => String(node.type) === 'View')[0]!;
        expect(grid.props.style.width).toBe(TABLE_LABEL_MIN + columns * (TABLE_FIGURE_MIN + TABLE_GAP));
    });

    it('scrolls sideways, with a scroll bar that stays, when the columns don’t fit', () => {
        const table = views().find((view) => view.name === 'by_region')!;
        const renderer = laidOut(table, 280);
        const scroll = renderer.root.find(
            (node) => String(node.type) === 'ScrollView' && node.props.testID === 'dashboard-table-by_region-scroll',
        );
        expect(scroll.props.horizontal).toBe(true);
        expect(scroll.props.persistentScrollbar).toBe(true);
        // The grid inside is wider than the card: every column is reachable by scrolling.
        const grid = scroll.findAll((node) => String(node.type) === 'View')[0]!;
        expect(grid.props.style.width).toBeGreaterThan(280);
    });

    it('marks a period that isn’t whole with an asterisk, which a screen reader says as a word', () => {
        const table = views().find((view) => view.name === 'by_region')!;
        const marked =
            table.kind === 'table'
                ? {
                      ...table,
                      table: {
                          ...table.table!,
                          rows: table.table!.rows.map((row, i) =>
                              i === 0 ? { ...row, label: 'Dec 2026', partial: true } : row,
                          ),
                      },
                  }
                : table;
        const [first, second] = labels(laidOut(marked, 323), 'dashboard-row-by_region-');
        expect(first!.props.children).toBe('Dec 2026*');
        expect(first!.props.accessibilityLabel).toBe(
            JSON.stringify({ key: 'app.dashboards:table.partial-row', values: { label: 'Dec 2026' } }),
        );
        expect(second!.props.accessibilityLabel).toBeUndefined();
    });

    it('keeps a detail row’s name on one line too, its tag under it', () => {
        const base = views().find((view) => view.name === 'by_region');
        const key = base?.kind === 'table' ? base.table!.rows[1]!.key : '';
        const opened = dashboardBlocks({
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
                            ...regions,
                            rows: regions.rows.map((row, i) =>
                                i === 1
                                    ? { ...row, unverified: true }
                                    : i === 2
                                      ? { ...row, partial: true as const }
                                      : row,
                            ),
                        },
                    },
                },
            },
            now: Date.now(),
        }).find((view) => view.name === 'by_region')!;
        const renderer = laidOut(opened, 323);
        const found = labels(renderer, 'dashboard-detail-by_region-');
        expect(found).toHaveLength(regions.rows.length);
        // A period that isn't whole is marked and said as in the row above it.
        const names = found.map((label) => String(label.props.children));
        expect(names.map((name) => name.endsWith('*'))).toEqual(names.map((_, i) => i === 2));
        expect(found.map((label) => label.props.accessibilityLabel)).toEqual(
            names.map((name, i) =>
                i === 2
                    ? JSON.stringify({ key: 'app.dashboards:table.partial-row', values: { label: name.slice(0, -1) } })
                    : undefined,
            ),
        );
        for (const label of found) {
            expect(label.props.numberOfLines).toBe(1);
            expect(label.props.ellipsizeMode).toBe('tail');
            expect(hostParent(label).props.className).not.toMatch(/flex-row/);
        }
    });
});

it('shows the asterisk before a chart’s note, and leaves it out of what a screen reader says', () => {
    const views = dashboardBlocks({ definition, run, failed: null, open: {}, details: {}, now: Date.now() });
    const chart = views.find((view) => view.name === 'by_month')!;
    // The note in words, as the app says it (this file's `useSay` leaves a line as it is).
    const noted =
        chart.kind === 'chart' && chart.chart?.partialNote
            ? { ...chart, chart: { ...chart.chart, partialNote: en(chart.chart.partialNote) as unknown as Words } }
            : chart;
    const words = 'Dec 2026 is partial (2 of 31 days)';
    const [note] = render(noted).root.findAll(
        (node) => (node.type as unknown) === 'Text' && node.props.children === `* ${words}`,
    );
    expect(note!.props.accessibilityLabel).toBe(words);
});

it('lets a screen reader read a callout’s sentences one by one, and since when its figures are', () => {
    const at = salesRun.at;
    const failing: ShownRun = {
        ...salesRun,
        checks: salesRun.checks.map((check) =>
            check.name === 'payouts_match'
                ? { ...check, status: 'fail', left: 10, right: 400, difference: 390 }
                : check,
        ),
        kept: { blocks: {}, checks: { payouts_match: at } },
    };
    const views = dashboardBlocks({ definition, run: failing, failed: null, open: {}, details: {}, now: at });
    const { root } = render(views.find((view) => view.kind === 'callout')!);
    // Grouped, iOS joins what is inside into one label: "… yet., From 12:37 PM".
    expect(root.findAll((node) => node.props.accessible === true)).toEqual([]);
    const texts = root.findAll((node) => String(node.type) === 'Text');
    expect(texts).toHaveLength(2);
    expect(texts[1]!.props.testID).toBe('dashboard-block-gap_note-kept');
});

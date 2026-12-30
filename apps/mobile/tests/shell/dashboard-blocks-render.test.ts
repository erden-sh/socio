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
import { say, type Words } from '../../src/i18n/words';
import { DashboardBlock } from '../../src/screens/dashboard-blocks';
import { type BlockView, dashboardBlocks } from '../../src/shell/dashboards';

// A dashboard's table and chart, rendered (CB-452): a table row and a detail
// row holding unverified figures say "Unverified", and a chart marks each
// bucket holding them under its axis with a note naming them, whether or not
// a check names them (`blockUnverified`). React Native's views and
// react-native-svg's shapes are stood in for by host elements of the same
// names, with their props as given.

const phone = vi.hoisted(() => ({ fontScale: 1, scrolledTo: [] as number[] }));
vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    /** As the native driver does: the listener hears of each scroll. */
    const Animated = {
        View: host('View'),
        ScrollView: ({ ref, ...props }: Record<string, unknown>) => {
            if (ref) {
                (ref as { current: object }).current = { scrollTo: ({ x }: { x: number }) => phone.scrolledTo.push(x) };
            }
            return h('ScrollView', props);
        },
        Value: class {
            setValue() {}
        },
        event: (_: unknown, options: { listener: (event: object) => void }) => options.listener,
    };
    return {
        Animated,
        View: host('View'),
        Pressable: host('Pressable'),
        ActivityIndicator: host('ActivityIndicator'),
        ScrollView: host('ScrollView'),
        Platform: { OS: 'ios' },
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: phone.fontScale }),
    };
});

vi.mock('react-native-svg', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        default: host('Svg'),
        LinearGradient: host('LinearGradient'),
        Stop: host('Stop'),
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
    phone.fontScale = 1;
    phone.scrolledTo = [];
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
                // On its one line a figure shrinks before it would be cut.
                node.props.adjustsFontSizeToFit !== true &&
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
        // Its end, with every column whole, is where the last stop shows it.
        expect(scroll.props.snapToOffsets.at(-1) + 323).toBeCloseTo(grid.props.style.width);
        expect(grid.props.style.width).toBeGreaterThan(323);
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

describe('figures at the reader’s text size', () => {
    /** The points a phone 390 points wide leaves within a card. */
    const ROOM = 326;
    const layOut = (renderer: ReactTestRenderer, testID: string, width = ROOM) =>
        act(() => {
            const box = renderer.root.find((node) => node.type === ('View' as never) && node.props.testID === testID);
            (box.props.onLayout as (event: object) => void)({ nativeEvent: { layout: { width } } });
        });
    const flat = (style: unknown): Record<string, unknown> =>
        Object.assign({}, ...([style].flat(9).filter(Boolean) as object[])) as Record<string, unknown>;
    const tile = (value: string) => ({
        ...{ label: 'Net sales', value, empty: false, change: null, previous: null, versus: null },
        ...{ spark: null, partial: false, unverified: false, warning: false, highlight: false },
    });
    const tiles = (values: string[]) => {
        const base = { name: 'kpis', title: 'T', description: null, kept: null, dates: null };
        const renderer = render({ ...base, kind: 'tiles', state: null, tiles: values.map(tile) } as never);
        layOut(renderer, 'dashboard-tiles-kpis');
        const views = renderer.root.findAll(
            (node) => node.type === ('View' as never) && /^dashboard-tile-kpis-\d+$/.test(String(node.props.testID)),
        );
        const texts = renderer.root.findAll(
            (node) => node.type === ('Text' as never) && String(node.props.testID).endsWith('-value'),
        );
        return { widths: views.map(({ props }) => flat(props.style).minWidth), texts };
    };

    it('keeps tiles side by side while their figures fit, and one below the other once they don’t', () => {
        expect(tiles(['$293,265', '412']).widths).toEqual([undefined, undefined]);
        expect(tiles(['$1,234,567,890', '412']).widths).toEqual(['100%', '100%']);
        phone.fontScale = 3.1;
        expect(tiles(['9', '412']).widths).toEqual(['100%', '100%']);
    });

    it('never breaks or cuts a tile’s figure: one line, and smaller where that isn’t enough', () => {
        phone.fontScale = 3.1;
        for (const { props } of tiles(['$1,234,567,890']).texts) {
            expect(props).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true });
        }
    });

    /** A table of `columns` figures with an opened row, laid out. */
    const tableOf = (columns: string[], opened?: object) => {
        const row = (key: string, text: string, more = {}) => ({
            ...{ key, label: key, partial: false, unverified: false, cells: columns.map(() => ({ text })) },
            ...more,
        });
        const detail = opened ?? { kind: 'rows', rows: [row('Front', '$82,000')], truncated: null };
        const table = {
            ...{ label: 'Region', columns, total: columns.map(() => ({ text: '$1,293,265' })), excluded: null },
            ...{ truncated: null, opens: true, rows: [row('October 2026', '$123,500', { open: true, detail })] },
        };
        const base = { name: 't', title: 'T', description: null, kept: null, dates: null, unverified: false };
        const renderer = render({ ...base, kind: 'table', state: null, table } as never);
        layOut(renderer, 'dashboard-table-t');
        return renderer;
    };
    const hosts = (renderer: ReactTestRenderer, testID: string) =>
        renderer.root.findAll((node) => typeof node.type === 'string' && node.props.testID === testID);
    const COLUMNS = ['Net sales', 'Orders', 'Open orders', 'Refund rate'];

    it('stands a name over its figures at large text, whole, and cuts it on one line below that', () => {
        for (const [scale, lines] of [
            [1, 1],
            [3.1, undefined],
        ] as const) {
            phone.fontScale = scale;
            const renderer = tableOf(COLUMNS);
            for (const id of ['dashboard-row-t-October 2026-label', 'dashboard-detail-t-Front-label']) {
                expect(hosts(renderer, id)[0]!.props.numberOfLines).toBe(lines);
            }
        }
    });

    it.each([1, 3.1])('keeps what an opened row says besides its figures within the card, at %s times', (scale) => {
        phone.fontScale = scale;
        const line = { key: 'app.dashboards:table.detail-empty' };
        for (const detail of [
            { kind: 'loading' },
            { kind: 'empty' },
            { kind: 'failed', line },
            { kind: 'rows', rows: [], truncated: line },
        ]) {
            const [note, ...more] = hosts(tableOf(COLUMNS, detail), 'dashboard-detail-note');
            expect(more).toEqual([]);
            const { width, transform } = flat(note!.props.style);
            expect(width).toBe(ROOM);
            // It moves with the scroll, as the names do.
            expect(transform).toEqual([{ translateX: expect.anything() }]);
        }
    });

    it('shades nothing on a table that shows whole, and lights a pressed row up whole or not at all', () => {
        const pressed = (renderer: ReactTestRenderer) =>
            String(hosts(renderer, 'dashboard-row-t-October 2026')[0]!.props.className).includes('active:bg-accent');
        const whole = tableOf(['Net sales']);
        expect(hosts(whole, 'dashboard-table-t-shade')).toEqual([]);
        expect(pressed(whole)).toBe(true);
        expect(pressed(tableOf(COLUMNS))).toBe(false);
    });

    it('stays at its column when the columns get wider', () => {
        phone.fontScale = 3.1;
        const renderer = tableOf(COLUMNS, { kind: 'loading' });
        const scroll = () => hosts(renderer, 'dashboard-table-t-scroll')[0]!.props;
        const stops = () => scroll().snapToOffsets as number[];
        const x = stops()[2]!;
        act(() => (scroll().onScroll as (event: object) => void)({ nativeEvent: { contentOffset: { x } } }));
        expect(phone.scrolledTo).toEqual([]);
        // The card gets wider: every column with it.
        layOut(renderer, 'dashboard-table-t', ROOM + 60);
        expect(stops()[2]).toBeGreaterThan(x);
        expect(phone.scrolledTo).toEqual([stops()[2]]);
    });

    it.each([1, 3.1])('shades the edge while the table goes on behind it, at %s times', (scale) => {
        phone.fontScale = scale;
        const renderer = tableOf(COLUMNS);
        const scroll = hosts(renderer, 'dashboard-table-t-scroll')[0]!;
        const stops = scroll.props.snapToOffsets as number[];
        const shades = [0, stops[1]!, stops.at(-1)!].map((x) => {
            act(() => (scroll.props.onScroll as (event: object) => void)({ nativeEvent: { contentOffset: { x } } }));
            return hosts(renderer, 'dashboard-table-t-shade').length;
        });
        expect(shades).toEqual([1, 1, 0]);
    });
});

it('shows the asterisk before a chart’s note, and leaves it out of what a screen reader says', () => {
    const { i18n } = createAppI18n('en-US', BUNDLED);
    const en = (line: Words) => say((key, options) => i18n.t(key, options as never) as unknown as string, line);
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

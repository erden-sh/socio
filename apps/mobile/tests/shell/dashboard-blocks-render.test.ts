import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DashboardRunResponse } from '@socio/shared/dashboards/api';
import { tableRowKey } from '@socio/shared/dashboards/blocks';
import { readDashboardDefinition, type ReadDefinition } from '@socio/shared/dashboards/definition';
import { salesDashboard, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import type { result } from '@socio/shared/dashboards/fixtures';
import type { ShownRun } from '@socio/shared/dashboards/kept';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { dashboards, say, webBlocks, type Words } from '../../src/i18n/words';
import { DashboardBlock } from '../../src/screens/dashboard-blocks';
import { chartGeometry } from '../../src/shell/dashboard-chart';
import { type BlockView, type TileView, dashboardBlocks } from '../../src/shell/dashboards';
import { detailKey, type RowDetail } from '../../src/sync/dashboard-reader';
import { DashboardSourceError } from '../../src/sync/dashboard-source';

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

const wordsOf = (line: unknown) => (typeof line === 'string' ? line : JSON.stringify(line));

const actions = { toggleRow: () => {}, retryRow: () => {}, openWeb: () => {}, explain: () => {} };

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

/** What a screen reader says for each of a table's rows, its heading's and its total's too, from the top. */
const spokenRows = ({ root }: ReactTestRenderer) =>
    root
        .findAll(({ type, props }) => typeof type === 'string' && typeof props.accessibilityLabel === 'string')
        .map(({ props }) => String(props.accessibilityLabel));
/** A period that isn't whole, as `useSay` leaves it here. */
const partial = (label: string) => JSON.stringify({ key: 'app.dashboards:table.partial-row', values: { label } });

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

/** What each class of the legend does to its layout; one that isn't here fails the test, so none goes unmeasured. */
const LAID: Readonly<Record<string, Readonly<Record<string, number | true>>>> = {
    ...{ 'flex-row': { row: true }, 'flex-wrap': { wrap: true }, 'w-full': { full: true } },
    ...{ 'gap-1': { x: 4, y: 4 }, 'gap-1.5': { x: 6, y: 6 }, 'gap-x-2': { x: 8 }, 'gap-x-4': { x: 16 } },
    ...{ 'gap-y-1': { y: 4 }, 'shrink-0': {}, 'max-w-full': {}, 'items-baseline': {}, 'items-center': {} },
    'opacity-0': {},
};

/** The size a part of the legend takes in a room so wide, at a text size, as the phone's flexbox lays it out. */
function sizeOf(node: ReactTestInstance, room: number, scale: number): { width: number; height: number } {
    const drawnIn = (parent: ReactTestInstance): ReactTestInstance[] =>
        parent.children.flatMap((child) =>
            typeof child === 'string' ? [] : typeof child.type === 'string' ? [child] : drawnIn(child),
        );
    /** Puts boxes beside each other, on a new line when one doesn't fit. */
    const lines = (boxes: readonly { width: number; height: number }[], x: number, y: number) => {
        let [width, height, line] = [0, 0, 0];
        for (const box of boxes) {
            const fits = line === 0 || width + x + box.width <= room;
            height += fits ? Math.max(0, box.height - line) : y + box.height;
            width = line > 0 && fits ? width + x + box.width : box.width;
            line = fits ? Math.max(line, box.height) : box.height;
        }
        return height;
    };
    const { className = '', style = {} } = node.props;
    if ((node.type as unknown) === 'Text') {
        const words = (part: ReactTestInstance | string, tabular: boolean): number[] =>
            typeof part === 'string'
                ? (part.startsWith('{') ? en(JSON.parse(part) as Words) : part)
                      .split(/(?<= )/)
                      .map((word) => widthOf(word, tabular) * scale)
                : part.children.flatMap((child) =>
                      words(child, tabular || part.props.style?.fontVariant !== undefined),
                  );
        const said = words(node, false).map((width) => ({ width, height: 18 * scale }));
        return {
            width: Math.min(
                room,
                said.reduce((sum, { width }) => sum + width, 0),
            ),
            height: lines(said, 0, 0),
        };
    }
    if ((node.type as unknown) === 'Svg' || 'height' in style) {
        const { width, height } = 'height' in style ? style : node.props;
        return { width, height };
    }
    const laid = Object.assign({}, ...className.split(' ').map((name: string) => LAID[name] ?? { unknown: name }));
    expect([laid.unknown, Object.keys(style).filter((key) => key !== 'marginLeft')]).toEqual([undefined, []]);
    const { row, wrap, full, x = 0, y = 0 } = laid;
    const children = drawnIn(node);
    if (row && !wrap && children.every((child) => String(child.props.className).includes('w-full'))) {
        // One over the other: each but the first drawn back by the row's own width.
        expect(children.map((child) => child.props.style?.marginLeft)).toEqual(
            children.map((_, i) => (i === 0 ? undefined : '-100%')),
        );
        return { width: room, height: Math.max(...children.map((child) => sizeOf(child, room, scale).height)) };
    }
    if (row && !wrap) {
        // A mark, then the text in what is left.
        const [first, ...rest] = children;
        const mark = rest.length ? sizeOf(first!, room, scale) : { width: -x, height: 0 };
        const text = sizeOf(rest[0] ?? first!, room - mark.width - x, scale);
        return { width: mark.width + x + text.width, height: Math.max(mark.height, text.height) };
    }
    const boxes = children.map((child) => sizeOf(child, room, scale));
    const stacked = boxes.reduce((sum, { height }) => sum + height, 0) + y * Math.max(0, boxes.length - 1);
    const widest = Math.max(0, ...boxes.map(({ width }) => width));
    return { width: full ? room : widest, height: wrap ? lines(boxes, x, y) : stacked };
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

    it('says how many rows there are under a row’s list of them that is cut short, from a server that tells', () => {
        const base = dashboardBlocks({ definition, run, failed: null, open: {}, details: {}, now: Date.now() });
        const table = base.find((view) => view.name === 'by_region');
        const key = table?.kind === 'table' ? table.table!.rows[1]!.key : '';
        const said = (more: object) => {
            const views = dashboardBlocks({
                ...{ definition, run, failed: null, open: { by_region: [key] }, now: Date.now() },
                details: {
                    [detailKey('by_region', key)]: {
                        status: 'ready',
                        answer: { status: 'ok', result: { ...regions, ...more } },
                    },
                },
            });
            const opened = views.find((view) => view.name === 'by_region')!;
            const detail = opened.kind === 'table' ? opened.table!.rows[1]!.detail : null;
            return detail?.kind === 'rows' && detail.truncated ? en(detail.truncated) : null;
        };
        const shown = regions.rows.length;
        expect(said({ truncated: true, listedOf: 2431 })).toBe(`${shown} of 2,431 shown`);
        expect(said({ truncated: true })).toBe(`Showing the first ${shown} rows. Totals count every row.`);
        expect(said({ truncated: false })).toBeNull();
    });

    it('says of a row that its detail waits, once that takes long, and that the server can’t be reached', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const row = tableRowKey(regions, regions.rows[0]!, 'region');
            const rowWords = (detail: RowDetail) => {
                const details = { [detailKey('by_region', row)]: detail };
                const input = { definition, run, failed: null, open: { by_region: [row] }, details, now: Date.now() };
                const view = dashboardBlocks(input).find(({ name }) => name === 'by_region')!;
                const renderer = render(view);
                return () => JSON.stringify(renderer.toJSON());
            };
            const waits = rowWords({ status: 'loading' });
            expect(waits()).toContain('ActivityIndicator');
            expect(waits()).not.toContain('table.waiting');
            act(() => void vi.advanceTimersByTime(3_000));
            expect(waits()).toContain('table.waiting');
            const failed = rowWords({ status: 'failed', error: new DashboardSourceError('offline', 'No answer.') });
            expect(failed()).toContain('table.unreachable');
            expect(failed()).toContain('table.retry');
            // The page's words, which say to pull, aren't the row's.
            expect(failed()).not.toContain('page.unreachable');
        } finally {
            vi.useRealTimers();
        }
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
            const days = JSON.stringify(webBlocks('mark.partial-days', { done: 2, count: 31 }));
            tap(renderer, view, last - 1);
            expect(said(renderer)).not.toContain('partial');
            tap(renderer, view, last);
            expect(said(renderer)).toContain(`Dec 2026${days}`);
            expect(boxOf(renderer).accessibilityValue.text).toContain(`Dec 2026, ${days}. `);
            // From a server that doesn't say the days.
            const column = { ...view.chart!.columns[last]!, cut: undefined };
            const columns = [...view.chart!.columns.slice(0, -1), column] as NonNullable<typeof view.chart>['columns'];
            const older = { ...view, chart: { ...view.chart!, columns } };
            const without = render(older);
            layOut(without);
            tap(without, older, last);
            expect(said(without)).toContain(JSON.stringify(dashboards('table.partial-row', { label: 'Dec 2026' })));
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

        it('stays as high on every tap, at every width and text size', () => {
            const view = chartOf('by_month');
            // Names of one length and several widths, figures likewise, and both marks.
            const values = ['$11,111', '—', '$1.11', '$888', '$777', '$88,888,888'];
            const days = [undefined, undefined, undefined, 'Nov 3', webBlocks('recorded.uses-day', { day: 'May 4' })];
            const columns = view.chart!.columns.map((column, i) => ({
                ...column,
                title: ['Little Hill Jul 2026', 'Main Market May 2026', 'Hill 11'][i % 3]!,
                partial: i % 4 === 1,
                unverified: i % 5 === 1,
                figures: column.figures.map((entry, slot) => {
                    const day = days[(i + slot) % 6];
                    return { ...entry, value: values[(i + slot) % 6]!, ...(day ? { day } : {}) };
                }),
                reasons: i % 6 === 1 ? [webBlocks('recorded.end', { period: 'September' })] : [],
            }));
            const renderer = render({ ...view, chart: { ...view.chart!, columns } });
            layOut(renderer);
            const heights = () => {
                const legend = renderer.root.find(
                    (node) =>
                        (node.type as unknown) === 'View' && node.props.testID === 'dashboard-chart-by_month-legend',
                );
                return [1, 1.35, 2, 3.1].map((scale) =>
                    Array.from({ length: 20 }, (_, i) => sizeOf(legend, 230 + i * 10, scale).height),
                );
            };
            const before = heights();
            for (const column of columns.keys()) {
                tap(renderer, view, column);
                expect(ids(renderer)).toContain('dashboard-chart-by_month-picked');
                expect(heights()).toEqual(before);
            }
        });

        it('says a figure’s day and why one is missing, to sight and to screen readers', () => {
            const view = chartOf('by_month');
            const reason = webBlocks('recorded.end-period');
            const columns = view.chart!.columns.map((column) => ({
                ...column,
                figures: [
                    { slot: 0, label: 'Open', value: '412', day: 'Nov 28' },
                    { slot: 1, label: 'Sold', value: '—' },
                ],
                reasons: [reason],
            }));
            const renderer = render({ ...view, chart: { ...view.chart!, columns } });
            layOut(renderer);
            tap(renderer, view, 2);
            expect(said(renderer)).toBe(`Mar 2026Open 412 (Nov 28)Sold —${JSON.stringify(reason)}`);
            expect(boxOf(renderer).accessibilityValue.text).toBe(
                `Mar 2026. Open 412 (Nov 28). Sold —. ${JSON.stringify(reason)}`,
            );
        });

        it('opens how the tapped column is worked out, never several values together, nor without metrics', () => {
            const plain = chartOf('by_month');
            const { chart } = plain;
            const [first, ...rest] = chart!.columns;
            const columns = [{ ...first!, asks: null }, ...rest];
            const view = { ...plain, explains: ['net'], chart: { ...chart!, columns } };
            const asked = vi.spyOn(actions, 'explain');
            const renderer = render(view);
            layOut(renderer);
            const button = () =>
                renderer.root.find((node) => node.props.testID === 'dashboard-chart-by_month-explain').props;
            expect(button().disabled).toBe(true);
            tap(renderer, view, 0);
            expect(button().disabled).toBe(true);
            tap(renderer, view, 2);
            expect(button().disabled).toBe(false);
            act(() => button().onPress());
            expect(asked.mock.calls).toEqual([
                ['by_month', 'net', { ...columns[2]!.asks, title: 'Mar 2026', key: '["2026-03-01"]' }],
            ]);
            asked.mockRestore();
            const without = render(plain);
            layOut(without);
            tap(without, plain, 2);
            expect(ids(without)).not.toContain('dashboard-chart-by_month-explain');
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

    it('shows each row’s name whole where it fits', () => {
        const table = views().find((view) => view.name === 'by_region')!;
        const rows = table.kind === 'table' ? table.table!.rows : [];
        const found = labels(laidOut(table, 323), 'dashboard-row-by_region-');
        expect(found).toHaveLength(rows.length);
        for (const label of found) {
            expect(label.props.numberOfLines).toBeUndefined();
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

    it('says under a period that isn’t whole that it is partial, with its days where they are known', () => {
        const table = views().find((view) => view.name === 'by_region')!;
        const cut = webBlocks('mark.partial-days', { done: 4, count: 7 });
        const marked =
            table.kind === 'table'
                ? {
                      ...table,
                      table: {
                          ...table.table!,
                          rows: table.table!.rows.map((row, i) =>
                              i === 0
                                  ? { ...row, label: 'Dec 2026', partial: true }
                                  : i === 1
                                    ? { ...row, label: 'Dec 7 – Dec 13, 2026', partial: true, cut }
                                    : row,
                          ),
                      },
                  }
                : table;
        const renderer = laidOut(marked, 323);
        const names = labels(renderer, 'dashboard-row-by_region-').map((label) => label.props.children);
        expect(names.slice(0, 2)).toEqual(['Dec 2026', 'Dec 7 – Dec 13, 2026']);
        const under = renderer.root.findAll(
            (node) => String(node.type) === 'Text' && String(node.props.testID).endsWith('-partial'),
        );
        expect(under.map((tag) => tag.props.children)).toEqual([dashboards('block.partial'), cut].map(wordsOf));
        // On as many lines as it takes: its days are never cut.
        expect(under.map((tag) => tag.props.numberOfLines)).toEqual([undefined, undefined]);
        const said = spokenRows(renderer).slice(1, 3);
        expect(said[0]!.startsWith(partial('Dec 2026'))).toBe(true);
        expect(said[1]!.startsWith(`Dec 7 – Dec 13, 2026, ${wordsOf(cut)}, `)).toBe(true);
    });

    it('shows a detail row’s name whole too, its tag under it', () => {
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
        const partialTag = wordsOf(dashboards('block.partial'));
        const marked = found.map((label) => hostParent(label).findAllByProps({ children: partialTag }).length > 0);
        expect(marked).toEqual(names.map((_, i) => i === 2));
        // The heading's row and the table's own up to the opened one, then the detail's.
        const said = spokenRows(renderer).slice(3, 3 + names.length);
        expect(said.map((row, i) => row.startsWith(`${i === 2 ? partial(names[i]!) : names[i]!}, `))).toEqual(
            names.map(() => true),
        );
        for (const label of found) {
            expect(label.props.numberOfLines).toBeUndefined();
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
    const tile = (value: string, explain: string | null): TileView => ({
        ...{ label: 'Net sales', value, empty: false, change: null, previous: null, versus: null, explain },
        ...{
            none: null,
            recorded: [],
            spark: null,
            partial: false,
            unverified: false,
            warning: false,
            highlight: false,
        },
    });
    const tiles = (values: string[], explain: string | null = null) => {
        const base = { name: 'kpis', title: 'T', description: null, kept: null, dates: null, explains: [] };
        const shown = values.map((value) => tile(value, explain));
        const renderer = render({ ...base, kind: 'tiles', state: null, tiles: shown, recorded: [] } as never);
        layOut(renderer, 'dashboard-tiles-kpis');
        const element = explain === null ? 'View' : 'Pressable';
        const views = renderer.root.findAll(
            (node) => node.type === (element as never) && /^dashboard-tile-kpis-\d+$/.test(String(node.props.testID)),
        );
        const texts = renderer.root.findAll(
            (node) => node.type === ('Text' as never) && String(node.props.testID).endsWith('-value'),
        );
        const marks = renderer.root.findAll((node) => node.type === ('AppSymbol' as never));
        return { widths: views.map(({ props }) => flat(props.style).minWidth), texts, marks };
    };

    it('stacks tiles that open how they’re worked out like the others, their mark as large as the text', () => {
        const side = tiles(['$293,265', '412'], 'net_sales');
        expect(side.widths).toEqual([undefined, undefined]);
        expect(side.marks.map(({ props }) => [props.name, props.size])).toEqual([
            ['info', 14],
            ['info', 14],
        ]);
        phone.fontScale = 3;
        const stacked = tiles(['9', '412'], 'net_sales');
        expect(stacked.widths).toEqual(['100%', '100%']);
        expect(stacked.marks.map(({ props }) => props.size)).toEqual([42, 42]);
        expect(stacked.texts.map(({ props }) => props.numberOfLines)).toEqual([1, 1]);
    });

    it('says of a level in its tile that it is as of now, to screen readers too', () => {
        const base = { name: 'kpis', title: 'T', description: null, kept: null, dates: null, explains: [] };
        const now = webBlocks('explain.title');
        const one = { ...tile('105', 'open'), asOf: now };
        const renderer = render({ ...base, kind: 'tiles', state: null, tiles: [one], recorded: [] } as never);
        expect(hosts(renderer, 'dashboard-tile-kpis-0-as-of')[0]!.props.children).toBe(JSON.stringify(now));
        const [button] = hosts(renderer, 'dashboard-tile-kpis-0').filter((node) => node.props.accessibilityLabel);
        expect(button!.props.accessibilityLabel).toContain(`105, ${JSON.stringify(now)}`);
    });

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
        const detail = opened ?? { kind: 'rows', rows: [row('Front', '$82,000')], truncated: null, recorded: [] };
        const table = {
            ...{ label: 'Region', columns, total: columns.map(() => ({ text: '$1,293,265' })), excluded: null },
            ...{
                truncated: null,
                recorded: [],
                opens: true,
                rows: [row('October 2026', '$123,500', { open: true, detail })],
            },
        };
        const base = {
            name: 't',
            title: 'T',
            description: null,
            kept: null,
            dates: null,
            unverified: false,
            explains: [],
        };
        const renderer = render({ ...base, kind: 'table', state: null, table } as never);
        layOut(renderer, 'dashboard-table-t');
        return renderer;
    };
    const hosts = (renderer: ReactTestRenderer, testID: string) =>
        renderer.root.findAll((node) => typeof node.type === 'string' && node.props.testID === testID);
    const COLUMNS = ['Net sales', 'Orders', 'Open orders', 'Refund rate'];

    it.each([
        ['that fits', ['Orders'], 1],
        ['that scrolls', COLUMNS, 1],
        ['at large text', COLUMNS, 3.1],
    ] as const)('says each row name first in a table %s, whether its rows open or not', (_, columns, scale) => {
        phone.fontScale = scale;
        const cells = columns.map((_name, i) => ({ text: String(90 + i) }));
        const figures = cells.map(({ text }) => text).join(', ');
        const row = (label: string, more = {}) => ({
            ...{ key: label, label, partial: false, unverified: false, cells, open: false, detail: null },
            ...more,
        });
        const word = (key: string) => JSON.stringify({ key: `app.dashboards:${key}` });
        const detail = { kind: 'rows', rows: [row('Ohio', { unverified: true })], truncated: null, recorded: [] };
        for (const opens of [true, false]) {
            const rows = [row('Midwest', { unverified: true, ...(opens ? { open: true, detail } : {}) }), row('West')];
            const table = { label: 'Region', columns, rows, total: cells, excluded: cells, truncated: null, opens };
            const base = { name: 't', title: 'T', description: null, kept: null, dates: null, unverified: false };
            const view = { ...base, kind: 'table', state: null, explains: [], table: { ...table, recorded: [] } };
            const renderer = render(view as never);
            layOut(renderer, 'dashboard-table-t');
            // The name that stays in place is drawn over the figures in the one that scrolls alone.
            expect(hosts(renderer, 'dashboard-table-name').length > 0).toBe(columns.length > 1 && scale === 1);
            expect(spokenRows(renderer)).toEqual([
                `Region, ${columns.join(', ')}`,
                `Midwest, ${word('block.unverified')}, ${figures}`,
                ...(opens ? [`Ohio, ${word('block.unverified')}, ${figures}`] : []),
                `West, ${figures}`,
                `${word('table.excluded')}, ${figures}`,
                `${word('table.total')}, ${figures}`,
            ]);
        }
    });

    it('stands a name over its figures at large text, whole', () => {
        for (const scale of [1, 3.1]) {
            phone.fontScale = scale;
            const renderer = tableOf(COLUMNS);
            for (const id of ['dashboard-row-t-October 2026-label', 'dashboard-detail-t-Front-label']) {
                expect(hosts(renderer, id)[0]!.props.numberOfLines).toBeUndefined();
            }
            // Its arrow is as tall as the name.
            const arrow = renderer.root.find((node) => node.props.name === 'chevron-down');
            expect(arrow.props.size).toBe(Math.round(14 * scale));
        }
    });

    it.each([1, 3.1])('keeps what an opened row says besides its figures within the card, at %s times', (scale) => {
        phone.fontScale = scale;
        const line = { key: 'app.dashboards:table.detail-empty' };
        for (const detail of [
            { kind: 'loading' },
            { kind: 'empty', lines: [line] },
            { kind: 'failed', line },
            { kind: 'rows', rows: [], truncated: line, recorded: [] },
            { kind: 'rows', rows: [], truncated: null, recorded: [line] },
        ]) {
            const [note, ...more] = hosts(tableOf(COLUMNS, detail), 'dashboard-detail-note');
            expect(more).toEqual([]);
            const { width, transform } = flat(note!.props.style);
            expect(width).toBe(ROOM);
            // It moves with the scroll, as the names do.
            expect(transform).toEqual([{ translateX: expect.anything() }]);
        }
    });

    /** The sales table with the first row open, its last row several values together. */
    const explained = (opens: boolean, explains = ['net']) => {
        const data = { ...regions, rows: regions.rows.map((row, i, all) => (i < all.length - 1 ? row : other(row))) };
        const blocks = { ...run.blocks, by_region: { status: 'ok' as const, result: data } };
        const key = tableRowKey(data, data.rows[0]!, 'region');
        const open = { by_region: [key] };
        const input = { definition, run: { ...run, blocks }, failed: null, open, details: {}, now: Date.now() };
        const view = dashboardBlocks(input).find((one) => one.name === 'by_region')!;
        if (view.kind !== 'table') {
            throw new Error('Not a table.');
        }
        const rows = view.table!.rows.map((row) => (opens ? row : { ...row, open: false, detail: null }));
        const renderer = render({ ...view, explains, table: { ...view.table!, opens, rows } });
        layOut(renderer, 'dashboard-table-by_region');
        return { renderer, rows, id: (i: number) => `dashboard-row-by_region-${rows[i]!.key}` };
    };
    const other = (row: (typeof regions.rows)[number]) => ({
        ...{ ...row, values: { ...row.values, region: null } },
        other: true as const,
    });
    const marks = (renderer: ReactTestRenderer, name = 'info') =>
        renderer.root.findAll((node) => (node.type as unknown) === 'AppSymbol' && node.props.name === name);

    it('opens every row but several values together, which stand last in line with the others', () => {
        const { renderer, rows, id } = explained(true);
        const pressable = (i: number) =>
            hosts(renderer, id(i)).filter((node) => (node.type as unknown) === 'Pressable')[0];
        expect(rows.map((_, i) => pressable(i) !== undefined)).toEqual(rows.map((_, i) => i < rows.length - 1));
        const label = (i: number) => hosts(renderer, `${id(i)}-label`)[0]!.props.tone;
        expect([label(0), label(rows.length - 1)]).toEqual([undefined, 'muted']);
    });

    it.each(['by_region', 'by_month'])('says how many of its groups %s shows, where the others aren’t one', (name) => {
        const block = (salesRun.blocks[name] as Ok).result;
        const line = (rows: typeof block.rows) => {
            const data = { ...block, rows, limited: { groups: 20, of: 137 } };
            const blocks = { ...run.blocks, [name]: { status: 'ok' as const, result: data } };
            const input = { definition, run: { ...run, blocks }, failed: null, open: {}, details: {}, now: Date.now() };
            const renderer = render(dashboardBlocks(input).find((one) => one.name === name)!);
            const kind = name === 'by_region' ? 'table' : 'chart';
            return hosts(renderer, `dashboard-${kind}-${name}-limited`).map((node) => node.props.children);
        };
        expect(line(block.rows)).toEqual([
            JSON.stringify(
                webBlocks(name === 'by_region' ? 'state.limited-total' : 'state.limited', { shown: 20, of: 137 }),
            ),
        ]);
        expect(line(block.rows.map((row, i) => (i ? row : { ...row, other: true as const })))).toEqual([]);
    });

    it('links an opened row to how it is worked out, within the card, whatever is in it yet', () => {
        const asked = vi.spyOn(actions, 'explain');
        const { renderer, rows, id } = explained(true);
        // Its detail still loads.
        const link = hosts(renderer, `${id(0)}-explain`)[0]!;
        act(() => link.props.onPress());
        expect(asked.mock.calls).toEqual([['by_region', 'net', rows[0]!.asks]]);
        expect(rows[0]!.asks).toMatchObject({ key: rows[0]!.key, title: rows[0]!.label });
        expect(hosts(renderer, 'dashboard-detail-note')).toHaveLength(2);
        expect(hosts(renderer, `${id(1)}-explain`)).toEqual([]);
        expect(marks(renderer)).toHaveLength(1);
        expect(link.props.accessibilityLabel).toContain(rows[0]!.asks!.title);
        asked.mockRestore();
        expect(hosts(explained(true, []).renderer, `${id(0)}-explain`)).toEqual([]);
    });

    it.each([1, 3.1])('opens it by a tap on a row that doesn’t open, never several values, at %s times', (scale) => {
        phone.fontScale = scale;
        const asked = vi.spyOn(actions, 'explain');
        const { renderer, rows, id } = explained(false);
        const pressable = (i: number) =>
            hosts(renderer, id(i)).filter((node) => (node.type as unknown) === 'Pressable')[0];
        act(() => pressable(1)!.props.onPress());
        expect(asked.mock.calls).toEqual([['by_region', 'net', rows[1]!.asks]]);
        expect(pressable(rows.length - 1)).toBeUndefined();
        // Each is said once, its name first, whether a tap opens it or not.
        const said = spokenRows(renderer).slice(1, 1 + rows.length);
        expect(said.map((row, i) => row.startsWith(`${rows[i]!.label}, `))).toEqual(rows.map(() => true));
        expect(pressable(1)!.props.accessibilityLabel).toBe(said[1]);
        const arrows = marks(renderer, 'chevron-right');
        expect(arrows.map(({ props }) => props.size)).toEqual(rows.slice(1).map(() => Math.round(14 * scale)));
        expect(marks(renderer)).toEqual([]);
        asked.mockRestore();
        // Without metrics nothing reacts to a tap.
        const plain = explained(false, []).renderer;
        expect(marks(plain, 'chevron-right')).toEqual([]);
        expect(plain.root.findAll((node) => (node.type as unknown) === 'Pressable')).toEqual([]);
    });

    it('ends a row that opens how it is worked out with its arrow, or its name where the figures scroll', () => {
        /** What stands in a row, in order, and how wide its names are. */
        const drawn = (width: number, explains?: string[]) => {
            const { renderer, rows, id } = explained(false, explains);
            layOut(renderer, 'dashboard-table-by_region', width);
            const row = hosts(renderer, id(0)).find((node) => (node.type as unknown) === 'Pressable') ?? renderer.root;
            const order = row
                .findAll((node) => ['Text', 'AppSymbol'].includes(node.type as unknown as string))
                .map((node) => (node.props.name as string | undefined) ?? (node.props.children as string));
            const scrolls = hosts(renderer, 'dashboard-table-by_region-scroll').length > 0;
            return { scrolls, order, name: rows[0]!.label };
        };
        const wide = drawn(600);
        expect(wide.scrolls).toBe(false);
        expect(wide.order[0]).toBe(wide.name);
        expect(wide.order.at(-1)).toBe('chevron-right');
        const narrow = drawn(ROOM);
        expect(narrow.scrolls).toBe(true);
        expect(narrow.order.indexOf('chevron-right')).toBeLessThan(narrow.order.length - 1);
        expect(narrow.order[0]).toBe(narrow.name);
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

    describe('a long name', () => {
        const [EAST, WEST] = ['Acme Distribution of Garden Goods, East', 'Acme Distribution of Garden Goods, West'];
        const cells = COLUMNS.map(() => ({ text: '$1,000' }));
        const asks = { key: 'x', column: 'c', title: 'x' };
        const row = (label: string, more = {}) => ({
            ...{ key: label, label, partial: false, unverified: false, cells, asks: null, open: false, detail: null },
            ...more,
        });
        const draw = (rows: object[], more = {}, explains: string[] = []) => {
            const table = {
                label: 'Customer',
                columns: COLUMNS,
                rows,
                total: null,
                excluded: null,
                limited: null,
                truncated: null,
            };
            const base = { name: 't', title: 'T', description: null, kept: null, dates: null, zones: [] };
            const renderer = render({
                ...{ ...base, kind: 'table', state: null, unverified: false, explains },
                table: { ...table, recorded: [], opens: false, ...more },
            } as unknown as BlockView);
            layOut(renderer, 'dashboard-table-t');
            return renderer;
        };
        const lines = (renderer: ReactTestRenderer, id: string) =>
            hosts(renderer, `${id}-label`)[0]!.props.numberOfLines as number | undefined;
        const tap = (renderer: ReactTestRenderer, id: string) =>
            act(() =>
                (hosts(renderer, id).find(({ type }) => String(type) === 'Pressable')!.props.onPress as () => void)(),
            );

        it('is whole after a tap where rows don’t open, and cut again after the next', () => {
            const renderer = draw([row(EAST), row(WEST), row('Bob')]);
            const id = (label: string) => `dashboard-row-t-${label}`;
            expect(lines(renderer, id(EAST))).toBe(2);
            tap(renderer, id(EAST));
            expect(lines(renderer, id(EAST))).toBeUndefined();
            expect(lines(renderer, id(WEST))).toBe(2);
            tap(renderer, id(EAST));
            expect(lines(renderer, id(EAST))).toBe(2);
            // A screen reader hears it whole, and no button: a tap changes nothing for it.
            const [button] = hosts(renderer, id(EAST)).filter(({ type }) => String(type) === 'Pressable');
            expect(button!.props.accessibilityLabel).toMatch(new RegExp(`^${EAST}, `));
            expect(button!.props.accessibilityRole).toBeUndefined();
            // One that fits has nothing to show.
            expect(hosts(renderer, id('Bob')).some(({ type }) => String(type) === 'Pressable')).toBe(false);
        });

        it('is cut only with an ellipsis and a tap that shows it, however its width was estimated', () => {
            // From one line to well past two: some of them the phone breaks where the estimate doesn't.
            const names = ['i', 'n', 'W', 'Ö', '語'].flatMap((letter) =>
                [4, 8, 10, 12, 16, 20, 24, 30, 40].map((long) => letter.repeat(long)),
            );
            const label = (renderer: ReactTestRenderer, id: string) => hosts(renderer, `${id}-label`)[0]!.props;
            const pressable = (renderer: ReactTestRenderer, id: string) =>
                hosts(renderer, id).some(({ type }) => String(type) === 'Pressable');
            const detail = { kind: 'rows', rows: names.map((n) => row(n)), truncated: null, recorded: [] };
            const plain = draw(names.map((n) => row(n)));
            const opened = draw(
                names.map((n) => row(n, { open: true, detail: n === names[0] ? detail : { kind: 'loading' } })),
                { opens: true },
            );
            const cuts = names.map((name) => {
                const id = `dashboard-row-t-${name}`;
                const cut = label(plain, id).numberOfLines !== undefined;
                expect(label(plain, id).ellipsizeMode).toBe(cut ? 'tail' : undefined);
                expect(pressable(plain, id)).toBe(cut);
                expect(hosts(opened, `${id}-whole`)).toHaveLength(
                    label(opened, id).numberOfLines === undefined ? 0 : 1,
                );
                const inside = `dashboard-detail-t-${name}`;
                expect(pressable(opened, `${inside}-name`)).toBe(label(opened, inside).numberOfLines !== undefined);
                return cut;
            });
            expect(new Set(cuts)).toEqual(new Set([true, false]));
        });

        it('is over what its row opens to, where it is cut', () => {
            const detail = { kind: 'rows', rows: [row(WEST), row('Front')], truncated: null, recorded: [] };
            const renderer = draw([row(EAST, { open: true, detail }), row('Bob', { open: true, detail })], {
                opens: true,
            });
            expect(hosts(renderer, `dashboard-row-t-${EAST}-whole`)[0]!.props.children).toBe(EAST);
            expect(hosts(renderer, 'dashboard-row-t-Bob-whole')).toEqual([]);
            // One of a detail's is whole after a tap.
            const id = `dashboard-detail-t-${WEST}`;
            tap(renderer, `${id}-name`);
            expect(lines(renderer, id)).toBeUndefined();
            expect(hosts(renderer, 'dashboard-detail-t-Front-name')).toEqual([]);
        });

        it('leaves the tap to how the figures are worked out, asked with the whole name', () => {
            const asked = vi.spyOn(actions, 'explain');
            const about = { ...asks, title: EAST };
            const renderer = draw([row(EAST, { asks: about })], {}, ['net']);
            const [button] = hosts(renderer, `dashboard-row-t-${EAST}`).filter(
                ({ type }) => String(type) === 'Pressable',
            );
            expect(button!.props.accessibilityRole).toBe('button');
            tap(renderer, `dashboard-row-t-${EAST}`);
            expect(lines(renderer, `dashboard-row-t-${EAST}`)).toBe(2);
            // The sheet it opens says that name whole (dashboard-explain-sheet.test.ts).
            expect(asked.mock.calls).toEqual([['t', 'net', about]]);
            asked.mockRestore();
        });

        it('has its figures beside its first line, and a short one stays as it was', () => {
            const renderer = draw([row(EAST), row('Bob')]);
            const lineOf = (label: string) => {
                let node = hosts(renderer, `dashboard-row-t-${label}-label`)[0]!.parent;
                while (!/gap-2/.test(String(node?.props.className ?? ''))) {
                    node = node!.parent;
                }
                return String(node!.props.className);
            };
            expect(lineOf(EAST)).toContain('items-start');
            expect(lineOf('Bob')).toContain('items-center');
        });

        it('is whole at the largest text sizes, with nothing to tap', () => {
            phone.fontScale = 3.1;
            const renderer = draw([row(EAST)]);
            expect(lines(renderer, `dashboard-row-t-${EAST}`)).toBeUndefined();
            expect(hosts(renderer, `dashboard-row-t-${EAST}`).some(({ type }) => String(type) === 'Pressable')).toBe(
                false,
            );
        });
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

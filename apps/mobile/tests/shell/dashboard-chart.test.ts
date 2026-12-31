import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { chartModel } from '@socio/shared/dashboards/blocks';
import { salesByMonth } from '@socio/shared/dashboards/fixtures';

import {
    CHART_COLORS,
    chartGeometry,
    columnAt,
    COMPARISON_DASH,
    DASHBOARD_CHART_HEIGHT,
    labelWidth,
    PARTIAL_DASH,
    scaleFraction,
    REST_COLORS,
    seriesLook,
    sparkGeometry,
    STATUS_COLORS,
    tickLabels,
} from '../../src/shell/dashboard-chart';

// A dashboard chart's geometry (CB-452) and its colors: the web's new chart
// and status colors, held to the web's stylesheet, each series with the
// web's pattern and dash, the bars stacked or side by side, the comparison.

const css = readFileSync(join(import.meta.dirname, '../../../../packages/client/src/globals.css'), 'utf8');

/** A variable's value in the first block of `selector` that sets it. */
function cssVar(name: string, dark: boolean): string {
    const blocks = [...css.matchAll(/(:root[^{]*)\{([^}]*)\}/g)];
    for (const [, selector, body] of blocks) {
        if (selector!.includes('.dark') !== dark) {
            continue;
        }
        const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(body!);
        if (match) {
            return match[1]!.trim();
        }
    }
    throw new Error(`no --${name}`);
}

const model = chartModel(salesByMonth, {
    x: 'month',
    bucket: 'month',
    series: [
        { column: 'online', label: 'Online' },
        { column: 'in_store', label: 'In store' },
    ],
    comparison: { column: 'net:previous_year', label: 'Last year' },
});

describe('the chart’s colors', () => {
    it('are the web’s chart colors, light and dark', () => {
        for (const scheme of ['light', 'dark'] as const) {
            expect(CHART_COLORS[scheme]).toEqual([1, 2, 3, 4, 5].map((n) => cssVar(`chart-${n}`, scheme === 'dark')));
            expect(REST_COLORS[scheme]).toBe(cssVar('chart-rest', scheme === 'dark'));
        }
    });

    it('are the web’s status colors, each with its tint', () => {
        for (const scheme of ['light', 'dark'] as const) {
            for (const status of ['passed', 'warning', 'failed', 'info'] as const) {
                expect(STATUS_COLORS[scheme][status]).toEqual([
                    cssVar(`status-${status}`, scheme === 'dark'),
                    cssVar(`status-${status}-tint`, scheme === 'dark'),
                ]);
            }
        }
    });

    it('gives six series the web’s slots: colors 1 to 4 then 1 and 2, each its own pattern and dash', () => {
        const looks = [0, 1, 2, 3, 4, 5].map(seriesLook);
        expect(looks.map((look) => look.color)).toEqual([1, 2, 3, 4, 1, 2]);
        expect(new Set(looks.map((look) => look.mark)).size).toBe(6);
        expect(looks.map((look) => look.dash)).toEqual([undefined, '6 3', '1.5 3', '8 3 2 3', '3 3', '10 4']);
        expect(COMPARISON_DASH).toBe('4 4');
    });
});

/** How wide a browser draws each at 10px, in Roboto or Arial, whichever is wider. */
const MEASURED: Record<string, number> = {
    ...{ 'WORLDWIDE WHO…': 100.6, 'QUOGUE HOUSING': 93.9, MMMMMMMMMMMMMM: 124.5, 'www.example.co': 75.1 },
    ...{ 'Other values': 56.7, 'Cedar Supply': 60.6, '@home #1 100%': 77.5, 'illicit filling': 48.1 },
    ...{ 'Jan 2026': 41.2, 'Nov 28*': 35.6, '12/31–1/6': 44.5, 東京支店: 40, 'Ωmega Жук': 53.8 },
};

it('keeps a chart’s names whole at its edges and apart, however wide their letters are', () => {
    for (const [text, width] of Object.entries(MEASURED)) {
        expect(labelWidth(text), text).toBeGreaterThanOrEqual(width);
    }
    const drawn = (names: string[], width: number, partial = names.map(() => false)) => {
        const values = names.map(() => 1);
        const model = { labels: names, partial, series: [{ label: 'Net', values }], column: undefined };
        return chartGeometry(model as unknown as Parameters<typeof chartGeometry>[0], 'bar', false, width).labels;
    };
    const wide = ['WORLDWIDE WHOLESALE', 'Cedar Supply', 'QUOGUE HOUSING', 'Other values'];
    for (const width of [200, 280, 360, 700]) {
        for (const names of [wide, [...wide].reverse(), ['MMMMMMMMMMMMMM', '東京支店', 'WORLDWIDE WHOLESALE']]) {
            const labels = drawn(names, width);
            expect(labels.length).toBeGreaterThan(0);
            let end = 0;
            for (const { x, text } of labels) {
                expect(x - MEASURED[text]! / 2, `${text} at ${width}`).toBeGreaterThanOrEqual(end);
                end = x + MEASURED[text]! / 2;
            }
            expect(end).toBeLessThanOrEqual(width);
        }
    }
    // A name wider than the whole chart says as much as fits, and is still marked as not whole.
    const [only] = drawn(['MMMMMMMMMMMMMM'], 100, [true]);
    expect(only!.text).toMatch(/^M+…\*$/);
    expect(labelWidth(only!.text)).toBeLessThanOrEqual(100);
    // Short ones stand under their columns.
    const [first, second] = drawn(['N', 'S'], 200);
    expect(second!.x - first!.x).toBeCloseTo((200 - 8 - 48) / 2);
});

it('draws several values together apart: a bar that says so, and a dot that no line reaches', () => {
    const values = [5, 3, 4];
    const model = {
        ...{ labels: ['North', 'South', 'Other values'], partial: [false, false, false], others: [false, false, true] },
        ...{ series: [{ label: 'Net', values }], comparison: { label: 'Before', values }, column: undefined },
    } as unknown as Parameters<typeof chartGeometry>[0];
    expect(chartGeometry(model, 'bar', false, 360).bars.map(({ other }) => other)).toEqual([false, false, true]);
    const { lines, comparison } = chartGeometry(model, 'line', false, 360);
    expect(lines[0]!.path.match(/[ML]/g)).toEqual(['M', 'L']);
    expect([lines[0]!.dots.length, lines[0]!.rest.length]).toEqual([0, 1]);
    expect(comparison).toMatchObject({ kind: 'line', dots: lines[0]!.rest });
});

describe('the chart’s geometry', () => {
    it('stacks bars in one column a month, the comparison a mark over each', () => {
        const geometry = chartGeometry(model, 'bar', true, 360);
        expect(geometry.height).toBe(DASHBOARD_CHART_HEIGHT);
        expect(geometry.bars).toHaveLength(24);
        expect(geometry.comparison?.kind).toBe('marks');
        expect(geometry.comparison?.kind === 'marks' && geometry.comparison.marks).toHaveLength(12);
        // December is partial.
        expect(geometry.bars.filter((bar) => bar.partial).map((bar) => bar.column)).toEqual([11, 11]);
        expect(
            geometry.labels.at(-1)?.text.endsWith('*') || geometry.labels.every((label) => !label.text.endsWith('*')),
        ).toBe(true);
        // The ticks run from 0 past the tallest stack or comparison.
        const values = geometry.ticks.map((tick) => tick.y);
        expect(Math.max(...values)).toBeCloseTo(geometry.zero);
        expect(Math.min(...values)).toBeGreaterThanOrEqual(geometry.top - 0.01);
    });

    it('puts side-by-side bars next to each other, and draws a line chart’s series and comparison as paths', () => {
        const side = chartGeometry(model, 'bar', false, 360);
        const january = side.bars.filter((bar) => bar.column === 0);
        expect(january).toHaveLength(2);
        expect(january[0]!.path).not.toBe(january[1]!.path);
        const line = chartGeometry(model, 'line', false, 360);
        expect(line.bars).toEqual([]);
        expect(line.lines).toHaveLength(2);
        expect(line.lines[0]!.path.startsWith('M')).toBe(true);
        expect(line.comparison?.kind).toBe('line');
    });

    it('says the year on the first label of each year, whole, inside the chart and apart from the next', () => {
        const names = ['Jan – Mar', 'Apr – Jun', 'Jul – Sep', 'Oct – Dec'];
        const quarters = [...names, ...names, ...names];
        const years = quarters.map((_, i) => String(2024 + Math.floor(i / 4)));
        const dated = {
            labels: quarters,
            titles: quarters.map((name, i) => `${name} ${years[i]}`),
            years,
            partial: quarters.map((_, i) => i === 11),
            series: [{ label: 'Net', values: quarters.map(() => 1) }],
            column: undefined,
        };
        for (const width of [240, 330, 700, 1200]) {
            const { labels } = chartGeometry(dated, 'bar', false, width);
            const texts = labels.map(({ text }) => text.replace('*', ''));
            expect(new Set(texts.filter((text) => / \d{4}$/.test(text))).size, texts.join(', ')).toBeGreaterThan(0);
            // Read from the left, each label is of one column only.
            let year = '';
            const said = texts.map((text) => {
                year = / (\d{4})$/.exec(text)?.[1] ?? year;
                return `${text.replace(/ \d{4}$/, '')} ${year}`;
            });
            expect(new Set(said).size, said.join(', ')).toBe(said.length);
            expect(dated.titles).toEqual(expect.arrayContaining(said));
            let end = 0;
            for (const { x, text } of labels) {
                expect(x - labelWidth(text) / 2).toBeGreaterThanOrEqual(end - 0.01);
                end = x + labelWidth(text) / 2;
            }
            expect(end).toBeLessThanOrEqual(width + 0.01);
        }
    });

    it('skips x labels that would crowd a narrow chart', () => {
        expect(chartGeometry(model, 'bar', true, 600).labels.length).toBeGreaterThan(
            chartGeometry(model, 'bar', true, 200).labels.length,
        );
    });

    it('breaks a line at a missing value, and needs two points for a sparkline', () => {
        const geometry = chartGeometry(
            {
                ...model,
                comparison: undefined,
                series: [{ ...model.series[0]!, values: [1, null, 3] }],
                labels: ['a', 'b', 'c'],
                partial: [false, false, false],
            },
            'line',
            false,
            300,
        );
        expect(geometry.lines[0]!.path.match(/M/g)).toHaveLength(2);
        expect(sparkGeometry([1], 96, 28)).toBeNull();
        const spark = sparkGeometry([1, 2, null, 4], 96, 28)!;
        expect(spark.path.match(/M/g)).toHaveLength(2);
        expect(spark.last.x).toBeCloseTo(94);
    });

    it('draws the step into a month that isn’t over apart, for each series, and never its comparison’s', () => {
        const lines = (partial: boolean[], values: (number | null)[], more: object = {}) =>
            chartGeometry(
                {
                    ...model,
                    series: model.series.map((s) => ({ ...s, values })),
                    labels: ['a', 'b', 'c'],
                    partial,
                    ...more,
                },
                'line',
                false,
                300,
            );
        const whole = [false, false, false];
        const last = [false, false, true];
        const solid = lines(whole, [1, 2, 3], { comparison: undefined }).lines[0]!;
        expect(solid.partial).toBe('');
        const comparison = { ...model.comparison!, values: [1, 2, 3] };
        const open = lines(last, [1, 2, 3], { comparison });
        const points = solid.path.split(/[ML]/).slice(1);
        expect(open.lines).toHaveLength(2);
        for (const line of open.lines) {
            // The whole line ends at the last whole month, where the dashed step starts.
            expect(line.path).toBe(`M${points[0]}L${points[1]}M${points[2]}`);
            expect(line.partial).toBe(`M${points[1]}L${points[2]}`);
            expect(line.dots).toEqual([]);
        }
        expect(open.comparison).toMatchObject({ kind: 'line', path: solid.path });
        // No step without a value before it, nor into the first month, which the range may cut short.
        expect(lines(last, [1, null, 3], { comparison: undefined }).lines[0]!.partial).toBe('');
        const first = lines([true, false, false], [1, 2, 3], { comparison: undefined }).lines[0]!;
        expect([first.path, first.partial]).toEqual([solid.path, '']);
        const sheet = join(import.meta.dirname, '../../../../packages/plugin-ui/src/blocks/series-chart.css');
        const web = readFileSync(sheet, 'utf8').match(/\.line\.partial \{\s*stroke-dasharray: ([^;]+);/)?.[1];
        expect(PARTIAL_DASH).toBe(web);
    });

    it('draws a balance’s last step solid: with today in it, it is what there is now, and no part', () => {
        const month = (time: string, open: number, more: object = {}) => ({ values: { time, open }, ...more });
        const result = (more: object) => ({
            columns: [
                { name: 'time', kind: 'date' as const, role: 'time' as const },
                { name: 'open', kind: 'number' as const, role: 'measure' as const },
            ],
            rows: [month('2026-10-01', 4), month('2026-11-01', 5), month('2026-12-01', 6, more)],
            totals: null,
            today: '2026-12-10',
        });
        const block = { x: 'time', series: [{ column: 'open', label: 'Open' }], bucket: 'month' as const };
        const last = (more: object) =>
            chartGeometry(chartModel(result(more) as never, block as never), 'line', false, 300).lines[0]!.partial;
        expect(last({ now: true })).toBe('');
        expect(last({ partial: true })).toMatch(/^M.+L/);
    });

    it('marks a value with no neighbor with a dot: one bucket, or a gap on both sides, the comparison too', () => {
        const sparse = chartGeometry(
            {
                ...model,
                series: [{ ...model.series[0]!, values: [1, null, 3, 4] }],
                comparison: { ...model.comparison!, values: [null, 2, null, null] },
                labels: ['a', 'b', 'c', 'd'],
                partial: [false, false, false, false],
            },
            'line',
            false,
            300,
        );
        // 1 stands alone; 3 and 4 make a line.
        expect(sparse.lines[0]!.dots).toHaveLength(1);
        expect(sparse.comparison?.kind === 'line' && sparse.comparison.dots).toHaveLength(1);
        const single = chartGeometry(
            {
                ...model,
                series: model.series.map((series) => ({ ...series, values: [5] })),
                comparison: { ...model.comparison!, values: [4] },
                labels: ['Jan'],
                partial: [false],
            },
            'line',
            false,
            300,
        );
        expect(single.lines.map((line) => line.dots.length)).toEqual([1, 1]);
        expect(single.comparison?.kind === 'line' && single.comparison.dots).toHaveLength(1);
        // A full line needs none.
        expect(chartGeometry(model, 'line', false, 360).lines.every((line) => line.dots.length === 0)).toBe(true);
    });

    it('marks each column holding unverified figures under the axis', () => {
        const geometry = chartGeometry(
            { ...model, unverified: model.labels.map((_, i) => i === 1 || i === 5) },
            'bar',
            true,
            360,
        );
        expect(geometry.unverified).toHaveLength(2);
        expect(geometry.unverified[0]).toBeLessThan(geometry.unverified[1]!);
        expect(chartGeometry({ ...model, unverified: [] }, 'bar', true, 360).unverified).toEqual([]);
    });
});

describe('the column under a tap', () => {
    it('is the nearest one, at the edges and beside the plot too', () => {
        const geometry = chartGeometry(model, 'bar', true, 360);
        const count = model.labels.length;
        const { left, right, band } = geometry;
        expect(band * count).toBeCloseTo(right - left);
        for (let i = 0; i < count; i++) {
            expect(columnAt(geometry, count, left + band * i + 0.01)).toBe(i);
            expect(columnAt(geometry, count, left + band * (i + 1) - 0.01)).toBe(i);
        }
        expect(columnAt(geometry, count, 0)).toBe(0);
        expect(columnAt(geometry, count, 360)).toBe(count - 1);
    });

    it('is none without a place, a column or a chart', () => {
        const geometry = chartGeometry(model, 'line', false, 360);
        expect(columnAt(geometry, model.labels.length, undefined as never)).toBeNull();
        expect(columnAt(geometry, 0, 100)).toBeNull();
        expect(columnAt({ ...geometry, drawable: false }, model.labels.length, 100)).toBeNull();
    });
});

describe('the y axis’ labels', () => {
    const line = (values: number[]) => {
        const { comparison: _, ...rest } = model;
        return {
            ...rest,
            series: [{ ...model.series[0]!, values }],
            labels: values.map((_, i) => `m${i}`),
            partial: values.map(() => false),
        };
    };

    it('are the web’s compact labels where they read apart', () => {
        expect(tickLabels([0, 50_000, 100_000], undefined)).toEqual(['0', '50K', '100K']);
        expect(tickLabels([0, 0.5, 1], undefined)).toEqual(['0', '0.5', '1']);
    });

    it('take the digits it takes to tell ticks apart in a narrow range', () => {
        expect(tickLabels([1_000_000, 1_000_010], undefined)).toEqual(['1M', '1.00001M']);
        const narrow = tickLabels([-8.9e22, -8.899999999999999e22], undefined);
        expect(new Set(narrow).size).toBe(2);
        expect(narrow.every((label) => label.endsWith('E22'))).toBe(true);
    });

    it('go scientific past compact’s units, never hundreds of digits', () => {
        expect(tickLabels([-1.7e308, 1.7e308], undefined)).toEqual(['-1.7E308', '1.7E308']);
        expect(tickLabels([0, 5e15, 1e16], undefined)).toEqual(['0', '5E15', '1E16']);
        for (const label of tickLabels([-Number.MAX_VALUE, Number.MAX_VALUE], undefined)) {
            expect(label.length).toBeLessThan(12);
        }
    });

    it('keep a currency column’s symbol and minor units', () => {
        const cents = { kind: 'currency', currency: 'USD', minorUnits: true } as const;
        expect(tickLabels([0, 5_000_000], cents)).toEqual(['$0', '$50K']);
        expect(tickLabels([0, 1e20], cents)).toEqual(['$0', '$1E18']);
    });

    const USD = { kind: 'currency', currency: 'USD', minorUnits: true } as const;
    const PERCENT = { kind: 'percent' } as const;

    it('write tiny values in scientific notation, short, for number, currency and percent columns', () => {
        expect(tickLabels([0, 1e-100, 2e-100], undefined)).toEqual(['0', '1E-100', '2E-100']);
        expect(tickLabels([0, 1e-100, 2e-100], USD)).toEqual(['$0', '$1E-102', '$2E-102']);
        expect(tickLabels([0, 1e-100, 2e-100], PERCENT)).toEqual(['0%', '1E-98%', '2E-98%']);
        // Small but readable stays compact.
        expect(tickLabels([0, 0.0025, 0.005], undefined)).toEqual(['0', '0.0025', '0.005']);
    });

    it('never collapse distinct ticks in a currency’s minor units: rounding or underflow', () => {
        expect(tickLabels([-1000000000000000300, -1000000000000000100], USD)).toEqual([
            '-$1.0000000000000003E16',
            '-$1.0000000000000001E16',
        ]);
        const subnormal = tickLabels([0, 5e-324, 1e-323], USD);
        expect(subnormal).toEqual(['$0', '$4.9E-326', '$9.9E-326']);
        expect(tickLabels([-Number.MAX_VALUE, Number.MAX_VALUE], PERCENT)).toEqual(['-1.8E310%', '1.8E310%']);
    });

    for (const [name, column] of [
        ['number', undefined],
        ['currency', USD],
        ['percent', PERCENT],
    ] as const) {
        it(`fit a ${name} column's tiny, subnormal and huge ticks in the chart, each its own`, () => {
            for (const values of [
                [1e-100, 2e-100],
                [5e-324, 1e-323, 1.5e-323],
                [-1000000000000000300, -1000000000000000100],
                [-1.7e308, 1.7e308],
            ]) {
                const geometry = chartGeometry({ ...line(values), column: column as never }, 'line', false, 360);
                const labels = geometry.ticks.map((tick) => tick.label);
                expect(new Set(labels).size, labels.join(' ')).toBe(labels.length);
                const longest = Math.max(...labels.map((label) => label.length));
                expect(longest, labels.join(' ')).toBeLessThanOrEqual(24);
                expect(geometry.left).toBeGreaterThanOrEqual(longest * 6 + 8);
                expect(geometry.left).toBeLessThan(180);
            }
        });
    }

    it('gets each tick label a distinct text and the room it needs, in the chart', () => {
        for (const values of [
            [-8.9e22, -8.899999999999999e22, -8.9e22, -8.899999999999999e22],
            [-1.7e308, -1.7e308],
            [1_000_000, 1_000_001, 1_000_002],
            [10, 20, 30],
        ]) {
            const geometry = chartGeometry(line(values), 'line', false, 360);
            const labels = geometry.ticks.map((tick) => tick.label);
            expect(new Set(labels).size, labels.join(' ')).toBe(labels.length);
            const longest = Math.max(...labels.map((label) => label.length));
            expect(geometry.left).toBeGreaterThanOrEqual(longest * 6 + 8);
            expect(geometry.left).toBeLessThanOrEqual(180);
        }
        expect(chartGeometry(line([10, 20, 30]), 'line', false, 360).left).toBe(48);
    });
});

describe('a chart over extreme values', () => {
    /** The model with these series (and comparison, if given) over as many columns as values. */
    const over = (values: (number | null)[][], comparison?: (number | null)[]) => {
        const { comparison: _, ...rest } = model;
        return {
            ...rest,
            series: values.map((v, i) => ({ ...model.series[i % model.series.length]!, values: v })),
            ...(comparison ? { comparison: { ...model.comparison!, values: comparison } } : {}),
            labels: values[0]!.map((_, i) => `m${i}`),
            partial: values[0]!.map((_, i, all) => i === all.length - 1),
            unverified: values[0]!.map((_, i) => i === 0),
        };
    };

    /** Every number and path string the SVG would get. */
    function emitted(geometry: ReturnType<typeof chartGeometry>) {
        const numbers = [
            geometry.zero,
            ...geometry.ticks.map((tick) => tick.y),
            ...geometry.labels.map((label) => label.x),
            ...geometry.unverified,
            ...geometry.lines.flatMap((line) => line.dots.flatMap((dot) => [dot.x, dot.y])),
        ];
        const paths = [
            ...geometry.bars.map((bar) => bar.path),
            ...geometry.lines.flatMap((line) => [line.path, line.partial]),
        ];
        if (geometry.comparison?.kind === 'line') {
            paths.push(geometry.comparison.path);
            numbers.push(...geometry.comparison.dots.flatMap((dot) => [dot.x, dot.y]));
        } else if (geometry.comparison?.kind === 'marks') {
            numbers.push(...geometry.comparison.marks.flatMap((mark) => [mark.x1, mark.x2, mark.y]));
        }
        return { numbers, paths };
    }

    const cases: [string, (number | null)[][], (number | null)[] | undefined][] = [
        ['±1.7e308', [[-1.7e308, 1.7e308, -1.7e308, 1.7e308]], undefined],
        ['±Number.MAX_VALUE', [[-Number.MAX_VALUE, Number.MAX_VALUE, null, Number.MAX_VALUE]], undefined],
        [
            '±Number.MAX_VALUE with ±1e308 on the same chart',
            [
                [-Number.MAX_VALUE, Number.MAX_VALUE, -1e308, 1e308],
                [1e308, -1e308, Number.MAX_VALUE, -Number.MAX_VALUE],
            ],
            [1e308, -Number.MAX_VALUE, null, 1e308],
        ],
        ['huge and small mixed', [[1.7e308, 1, -2, 0.001, -1.7e308]], [3, 1e308, -1e-300, null, 5]],
        ['all equal', [[7, 7, 7, 7]], [7, 7, 7, 7]],
        ['all equal and huge', [[1.7e308, 1.7e308, 1.7e308]], undefined],
        ['all zero', [[0, 0, 0]], undefined],
        ['tiny', [[5e-324, -5e-324, 1e-320]], undefined],
        ['a narrow range near -8.9e22', [[-8.9e22, -8.899999999999999e22, -8.9e22]], undefined],
    ];

    for (const [name, values, comparison] of cases) {
        it(`draws ${name} with no NaN or Infinity in any coordinate or path, in every kind`, () => {
            for (const [kind, stacked] of [
                ['bar', false],
                ['bar', true],
                ['line', false],
            ] as const) {
                const geometry = chartGeometry(over(values, comparison), kind, stacked, 360);
                const { numbers, paths } = emitted(geometry);
                expect(numbers.every(Number.isFinite), `${kind} ${stacked}`).toBe(true);
                for (const path of paths) {
                    expect(path, `${kind} ${stacked}`).not.toMatch(/NaN|Infinity/);
                }
                // Stacking ±MAX_VALUE and ±1e308 adds up past the largest number: that one may refuse to draw.
                if (!(stacked && name.includes('same chart'))) {
                    expect(geometry.drawable, `${kind} ${stacked}`).toBe(true);
                    for (const tick of geometry.ticks) {
                        expect(tick.y).toBeGreaterThanOrEqual(geometry.top);
                        expect(tick.y).toBeLessThanOrEqual(geometry.bottom);
                    }
                }
            }
        });
    }

    it('puts ±1.7e308 bars at the axis’ ends, zero in the middle', () => {
        const geometry = chartGeometry(over([[-1.7e308, 1.7e308]]), 'bar', false, 360);
        expect(geometry.drawable).toBe(true);
        expect(geometry.zero).toBeCloseTo((geometry.top + geometry.bottom) / 2, 5);
        expect(geometry.bars).toHaveLength(2);
        expect(geometry.ticks.map((tick) => tick.y)).toEqual([geometry.bottom, geometry.top]);
    });

    it('says it can’t draw stacked values that add up past the largest number', () => {
        const geometry = chartGeometry(
            over([
                [Number.MAX_VALUE, 1],
                [Number.MAX_VALUE, 2],
            ]),
            'bar',
            true,
            360,
        );
        expect(geometry.drawable).toBe(false);
        expect(geometry.bars).toEqual([]);
        expect(geometry.ticks).toEqual([]);
        expect(geometry.comparison).toBeNull();
    });

    it('scales by halves when the axis span overflows', () => {
        expect(scaleFraction(Number.MAX_VALUE, -Number.MAX_VALUE, Number.MAX_VALUE)).toBe(1);
        expect(scaleFraction(-Number.MAX_VALUE, -Number.MAX_VALUE, Number.MAX_VALUE)).toBe(0);
        expect(scaleFraction(0, -1.7e308, 1.7e308)).toBe(0.5);
        expect(scaleFraction(5, 0, 10)).toBe(0.5);
        expect(scaleFraction(3, 3, 3)).toBe(0);
    });

    it('draws a sparkline over ±Number.MAX_VALUE, finite', () => {
        const spark = sparkGeometry([-Number.MAX_VALUE, Number.MAX_VALUE, 1e308, null, -1e308], 96, 28)!;
        expect(spark.path).not.toMatch(/NaN|Infinity/);
        expect(Number.isFinite(spark.last.x) && Number.isFinite(spark.last.y)).toBe(true);
        expect(sparkGeometry([7, 7, 7], 96, 28)!.path).not.toMatch(/NaN|Infinity/);
    });
});

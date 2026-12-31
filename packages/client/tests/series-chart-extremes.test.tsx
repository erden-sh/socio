// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createReactI18n, I18nextProvider } from '@socio/i18n/react';
import { SeriesChart } from '@socio/plugin-ui/blocks';
import type { ChartModel } from '@socio/shared/dashboards/blocks';

// Charts over extreme ranges (CB-452): `hi - lo` overflows for data near
// ±Number.MAX_VALUE, which used to turn every position into NaN and drop the
// bars and lines without a word.

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
    vi.unstubAllGlobals();
    act(() => root?.unmount());
    host?.remove();
    root = undefined;
    host = undefined;
});

function render(node: React.ReactNode) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(node));
    return host;
}

function model(...series: (number | null)[][]): ChartModel {
    const count = series[0]!.length;
    const labels = Array.from({ length: count }, (_, i) => `C${i + 1}`);
    return {
        labels,
        titles: labels,
        periods: labels,
        series: series.map((values, i) => ({ label: `S${i + 1}`, values })),
        partial: labels.map(() => false),
        unverified: labels.map(() => false),
    };
}

function chart(data: ChartModel, kind: 'bar' | 'line', stacked?: boolean) {
    return render(
        <SeriesChart
            model={data}
            kind={kind}
            label="Extremes"
            summary="Extreme values."
            stacked={stacked}
            formatValue={(value) => String(value)}
            formatTick={(value) => String(value)}
            words={{ total: 'Total', partial: 'Partial', unverified: 'Unverified', versus: () => null }}
        />,
    );
}

/** Every number the SVG draws with: path data and the x, y, cx, cy, x1… attributes. */
function coordinates(view: HTMLElement) {
    const numbers: string[] = [];
    for (const element of view.querySelectorAll('svg *')) {
        for (const name of ['d', 'x', 'y', 'cx', 'cy', 'x1', 'x2', 'y1', 'y2', 'width', 'height']) {
            numbers.push(...(element.getAttribute(name)?.match(/NaN|-?Infinity|-?\d[\d.]*(?:e[-+]?\d+)?/gi) ?? []));
        }
    }
    return numbers;
}

const MAX = Number.MAX_VALUE;
const EXTREMES: [string, (number | null)[]][] = [
    ['±Number.MAX_VALUE', [-MAX, MAX, 0, MAX / 2]],
    ['1e308 and -1e308', [1e308, -1e308, 1e308, -1e308]],
    ['near -8.9e22', [-8.9e22, -8.9e22 - 1e7, -8.9e22 + 1e7, -8.9e22]],
];

describe('SeriesChart over extreme values', () => {
    for (const [name, values] of EXTREMES) {
        it(`draws every unstacked bar and line for ${name} with finite coordinates`, () => {
            for (const kind of ['bar', 'line'] as const) {
                const view = chart(
                    model(
                        values,
                        values.map((v) => (v === null ? null : v / 2)),
                    ),
                    kind,
                    false,
                );
                expect(view.querySelector('.series-chart-note')).toBeNull();
                expect(coordinates(view).filter((n) => !Number.isFinite(Number(n)))).toEqual([]);
                expect(view.innerHTML).not.toMatch(/NaN|Infinity/);
                if (kind === 'bar') {
                    // A bar for each value that isn't zero, none dropped.
                    const bars = view.querySelectorAll('.marks path[data-series]');
                    expect(bars).toHaveLength(2 * values.filter((v) => v !== 0).length);
                } else {
                    expect(view.querySelectorAll('path.line')).toHaveLength(2);
                    for (const line of view.querySelectorAll('path.line')) {
                        expect(line.getAttribute('d')?.match(/[ML]/g)).toHaveLength(values.length);
                    }
                }
                act(() => root!.unmount());
                host!.remove();
            }
        });
    }

    it('keeps bars at ±Number.MAX_VALUE apart: the tall one reaches the top, the short one half way', () => {
        const view = chart(model([MAX, -MAX]), 'bar', false);
        const [up, down] = [...view.querySelectorAll('.marks path[data-series]')].map((p) => p.getAttribute('d')!);
        expect(up).not.toBe(down);
        expect(view.innerHTML).not.toMatch(/NaN|Infinity/);
    });

    it('draws stacked bars whose totals fit, with finite coordinates', () => {
        const view = chart(model([1e308, -1e308, 5e307], [5e307, -5e307, 1e307]), 'bar', true);
        expect(view.querySelector('.series-chart-note')).toBeNull();
        expect(view.innerHTML).not.toMatch(/NaN|Infinity/);
        expect(view.querySelectorAll('.marks path[data-series]')).toHaveLength(6);
    });

    it('says the values are too large when a stack’s total overflows, instead of drawing nothing', () => {
        const view = chart(model([MAX, 1], [MAX, -MAX]), 'bar', true);
        expect(view.querySelector('svg')).toBeNull();
        expect(view.querySelector('.series-chart-note')?.textContent).toBe(
            'These values are too large to draw as a chart.',
        );
    });

    describe('geometry', () => {
        /** The y of the top and bottom gridlines: where the axis' extremes are drawn. */
        const axis = (view: HTMLElement) => {
            const ys = [...view.querySelectorAll('.grid line')].map((line) => Number(line.getAttribute('y1')));
            return { top: Math.min(...ys), bottom: Math.max(...ys) };
        };
        /** The y of each point of a line's path. */
        const lineYs = (view: HTMLElement, index = 0) =>
            [
                ...(view
                    .querySelectorAll('path.line')
                    [index]?.getAttribute('d')
                    ?.matchAll(/[ML][-\d.e]+,([-\d.e]+)/g) ?? []),
            ].map((m) => Number(m[1]));
        /** A bar's baseline and data end: its first y and its first curve's y. */
        const barEnds = (path: Element) => {
            const d = path.getAttribute('d')!;
            return {
                base: Number(d.match(/^M[-\d.e]+,([-\d.e]+)/)![1]),
                end: Number((d.match(/Q[-\d.e]+,([-\d.e]+)/) ?? d.match(/V([-\d.e]+)/))![1]),
            };
        };

        it('puts ±Number.MAX_VALUE at the axis ends and zero and halves in proportion', () => {
            const view = chart(model([MAX, -MAX, 0, MAX / 2]), 'line', false);
            const { top, bottom } = axis(view);
            expect(bottom - top).toBeGreaterThan(100);
            const [a, b, c, d] = lineYs(view);
            expect(a).toBeCloseTo(top, 0);
            expect(b).toBeCloseTo(bottom, 0);
            expect(c).toBeCloseTo((top + bottom) / 2, 0);
            expect(d).toBeCloseTo(top + (bottom - top) / 4, 0);
        });

        it('draws bars of ±Number.MAX_VALUE from the baseline to opposite ends of the axis', () => {
            const view = chart(model([MAX, -MAX, MAX / 2]), 'bar', false);
            const { top, bottom } = axis(view);
            const [up, down, half] = [...view.querySelectorAll('.marks path[data-series]')].map(barEnds);
            const zero = (top + bottom) / 2;
            expect(up!.base).toBeCloseTo(zero, 0);
            expect(up!.end).toBeLessThan(top + 3);
            expect(down!.end).toBeGreaterThan(bottom - 3);
            expect(Math.abs(half!.base - half!.end)).toBeGreaterThan(Math.abs(up!.base - up!.end) / 2 - 3);
            expect(Math.abs(half!.base - half!.end)).toBeLessThan(Math.abs(up!.base - up!.end) / 2 + 3);
        });

        it('stacks segments of 1e308 and 5e307 at two to one', () => {
            const view = chart(model([1e308, 0], [5e307, 0]), 'bar', true);
            const [first, second] = [...view.querySelectorAll('.marks path[data-series]')].map(barEnds);
            const h1 = Math.abs(first!.base - first!.end);
            const h2 = Math.abs(second!.base - second!.end);
            expect(h2).toBeGreaterThan(10);
            // The 2px gap between segments takes from the upper one.
            expect(h1 / (h2 + 2)).toBeGreaterThan(1.8);
            expect(h1 / (h2 + 2)).toBeLessThan(2.2);
        });

        for (const [name, value] of [
            ['positive', Number.MIN_VALUE],
            ['negative', -Number.MIN_VALUE],
        ] as const) {
            it(`draws a ${name} subnormal at the end of the axis, not on the baseline`, () => {
                for (const kind of ['line', 'bar'] as const) {
                    const view = chart(model([value, 0]), kind, false);
                    const { top, bottom } = axis(view);
                    expect(bottom - top).toBeGreaterThan(100);
                    if (kind === 'line') {
                        expect(lineYs(view)[0]).toBeCloseTo(value > 0 ? top : bottom, 0);
                    } else {
                        const { base, end } = barEnds(view.querySelector('.marks path[data-series]')!);
                        expect(Math.abs(base - end)).toBeGreaterThan(100);
                    }
                    act(() => root!.unmount());
                    host!.remove();
                }
            });
        }
    });

    it('keeps watching its width when it starts too large and is then drawn', () => {
        const props = {
            kind: 'bar',
            label: 'Extremes',
            summary: 'Extreme values.',
            formatValue: String,
            formatTick: String,
            words: { total: 'T', partial: 'P', unverified: 'U', versus: () => null },
        } as const;
        const watched: Element[] = [];
        vi.stubGlobal(
            'ResizeObserver',
            class {
                observe(element: Element) {
                    watched.push(element);
                }
                disconnect() {}
            },
        );
        const view = render(<SeriesChart {...props} model={model([MAX], [MAX])} />);
        const wrapper = view.querySelector('.series-chart');
        // The observer set up on mount watches the note's box, not nothing.
        expect(watched).toEqual([wrapper]);
        expect(view.querySelector('svg')).toBeNull();
        act(() => root!.render(<SeriesChart {...props} stacked={false} model={model([MAX], [MAX])} />));
        // The same element, so the resize observer set up on mount still watches it.
        expect(view.querySelector('.series-chart')).toBe(wrapper);
        expect(view.querySelector('svg')).not.toBeNull();
    });

    it('prints no raw key while its words are not loaded', () => {
        const i18n = createReactI18n({
            locale: 'en-US',
            resources: { 'en-US': { common: { product: 'Socio' } } } as never,
            namespaces: ['common'],
        });
        const html = renderToString(
            <I18nextProvider i18n={i18n}>
                <SeriesChart
                    model={model([MAX], [MAX])}
                    kind="bar"
                    label="Extremes"
                    summary="Extreme values."
                    formatValue={String}
                    formatTick={String}
                    words={{ total: 'T', partial: 'P', unverified: 'U', versus: () => null }}
                />
            </I18nextProvider>,
        );
        expect(html).not.toContain('too-large');
        expect(html).not.toContain('<svg');
    });
});

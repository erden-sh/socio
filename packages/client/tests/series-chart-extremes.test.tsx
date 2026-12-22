// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { SeriesChart } from '@socio/plugin-ui/blocks';
import type { ChartModel } from '@socio/shared/dashboards/blocks';

// Charts over extreme ranges (CB-452): `hi - lo` overflows for data near
// ±Number.MAX_VALUE, which used to turn every position into NaN and drop the
// bars and lines without a word.

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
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
});

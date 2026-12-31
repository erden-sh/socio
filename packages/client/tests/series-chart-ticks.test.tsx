// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { SeriesChart } from '@socio/plugin-ui/blocks';
import { formatFigure, type ChartModel } from '@socio/shared/dashboards/blocks';

// An axis never shows two ticks with the same label (CB-452): neighbors that
// format alike get more fraction digits, and what still repeats is left out.

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = undefined;
    host = undefined;
});

function chart(values: number[], kind: 'bar' | 'line') {
    const labels = values.map((_, i) => `C${i + 1}`);
    const model: ChartModel = {
        labels,
        titles: labels,
        periods: labels,
        series: [{ label: 'S1', values }],
        partial: labels.map(() => false),
        unverified: labels.map(() => false),
    };
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() =>
        root!.render(
            <SeriesChart
                model={model}
                kind={kind}
                label="Ticks"
                summary="Ticks."
                formatValue={String}
                formatTick={(value, digits) => formatFigure(value, undefined, 'short', digits)}
                words={{ total: 'Total', partial: 'Partial', unverified: 'Unverified', versus: () => null }}
            />,
        ),
    );
    return host;
}

const ticks = (view: HTMLElement) => [...view.querySelectorAll('.grid text')].map((text) => text.textContent!);

describe('SeriesChart tick labels', () => {
    const cases: [string, number[]][] = [
        ['a range of tiny figures', [0.0001, 0.0004, 0.0003]],
        ['a range of tiny negative figures', [-0.0004, -0.0001, -0.0003]],
        ['a narrow range near -8.9e22', [-8.9e22, -8.9e22 - 3e7, -8.9e22 + 3e7]],
        ['a narrow range near 1e308', [1e308, 1e308 - 1e292, 1e308 - 2e292]],
    ];
    for (const [name, values] of cases) {
        for (const kind of ['bar', 'line'] as const) {
            it(`never shows two ticks with the same label over ${name} (${kind})`, () => {
                const labels = ticks(chart(values, kind)).filter((label) => label !== '');
                expect(labels.length).toBeGreaterThanOrEqual(2);
                expect(new Set(labels).size).toBe(labels.length);
            });
        }
    }

    it('keeps the short labels where they already differ', () => {
        expect(ticks(chart([0, 50_000, 100_000], 'bar'))).toEqual(['0', '25K', '50K', '75K', '100K']);
    });

    it('formats with more fraction digits only on request', () => {
        expect(formatFigure(0.0004, undefined, 'short')).toBe('0');
        expect(formatFigure(0.0004, undefined, 'short', 4)).toBe('0.0004');
    });

    describe('room for the labels', () => {
        const fits = (view: HTMLElement) => {
            const texts = [...view.querySelectorAll<SVGTextElement>('.grid text')].filter((text) => text.textContent);
            expect(texts.length).toBeGreaterThanOrEqual(2);
            for (const text of texts) {
                // Right-aligned at x: the label's estimated width (6.5px a character) stays inside the chart.
                expect(Number(text.getAttribute('x'))).toBeGreaterThanOrEqual(text.textContent!.length * 6.5);
            }
            return texts;
        };

        for (const [name, values] of [
            ['negative', [-0.00000004, -0.00000001, -0.00000003]],
            ['positive', [0.00000001, 0.00000004, 0.00000003]],
            ['ordinary', [10, 40, 30]],
        ] as const) {
            for (const kind of ['bar', 'line'] as const) {
                it(`reserves the width of the longest ${name} label (${kind})`, () => {
                    const texts = fits(chart([...values], kind));
                    expect(texts.some((text) => text.textContent!.length > 6) || name === 'ordinary').toBe(true);
                });
            }
        }
    });
});

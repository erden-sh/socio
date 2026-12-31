// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { DashboardBlocks, type ExplainAsked } from '@socio/plugin-ui/blocks';

// Asking about one column of a chart or one row of a table: by a click, a tap
// and its button, or the keys. Reading a value, or opening a row, asks nothing.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const money = (name: string) => ({
    ...{ name, label: name, role: 'measure', kind: 'currency', currency: 'USD', minorUnits: true },
});
const months = ['2026-10-01', '2026-11-01', '2026-12-01'];
const byMonth = {
    ...{ engine: 'sqlite', truncated: false, timeZone: 'UTC', today: '2026-12-29', at: 1, cached: false },
    columns: [{ name: 'time', role: 'time', kind: 'date' }, money('net'), money('fees')],
    rows: months.map((time, i) => ({ values: { time, net: (i + 1) * 1_000, fees: 500 } })),
    totals: { net: 6_000, fees: 1_500 },
};
const byRegion = {
    ...byMonth,
    columns: [
        { name: 'region', role: 'group', kind: 'text', field: 'region' },
        { name: 'kind', role: 'group', kind: 'text', field: 'kind' },
        money('net'),
    ],
    rows: [
        { values: { region: 'North', kind: 'Card', net: 1_000 } },
        { values: { region: 'Other values', kind: null, net: 2_000 }, other: true },
    ],
    totals: { net: 3_000 },
};
const query = { source: 's', measures: [{ name: 'net', op: 'count' }] };
const def = {
    ...{ schema: 1, title: 'Acme', sources: {}, layout: { rows: [{ blocks: ['months'] }, { blocks: ['regions'] }] } },
    blocks: {
        months: {
            ...{ type: 'bar', title: 'By month', query, xLabel: 'Month', bucket: 'month' },
            series: ['net', 'fees'].map((column) => ({ column, label: column === 'net' ? 'Net sales' : 'Fees' })),
        },
        regions: {
            ...{ type: 'table', title: 'By region', query, label: { column: 'region', label: 'Region' } },
            columns: [{ column: 'net', label: 'Net sales' }],
            detail: { query },
        },
    },
};
const name = (label: string) => ({ version: 1, label, meaning: '', ownerUserId: 'u-bob', reads: true });
const metrics = {
    names: { net: name('Net sales'), fees: name('Fees') },
    blocks: { months: ['net', 'fees'], regions: ['net'] },
};

let host: HTMLDivElement;
let root: Root;
const asked = vi.fn<(asked: ExplainAsked) => void>();
const opened = vi.fn();
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    asked.mockReset();
    opened.mockReset();
    // The drawing as wide as it is drawn: 640 px.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 640 } as DOMRect);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});
const show = (explained = true, regions: object = byRegion) => {
    const run = {
        ...{ schema: 1, params: {}, timeZone: 'UTC', checks: [], at: 1 },
        blocks: { months: { status: 'ok', result: byMonth }, regions: { status: 'ok', result: regions } },
    };
    act(() =>
        root.render(
            <DashboardBlocks
                {...({ def, run } as unknown as Pick<Parameters<typeof DashboardBlocks>[0], 'def' | 'run'>)}
                loadDetail={() => new Promise(() => {})}
                open={{}}
                onOpen={opened}
                {...(explained ? { explain: { metrics: metrics as never, open: asked } } : {})}
            />,
        ),
    );
};
const chart = () => host.querySelector<SVGSVGElement>('[data-block="months"] svg[data-chart]')!;
const tip = () => host.querySelector<HTMLElement>('.series-chart-tip');
const pointer = (type: string, clientX: number, pointerType: string, on: Element = chart()) =>
    act(() => {
        const event = new MouseEvent(type, { bubbles: true, clientX });
        Object.defineProperty(event, 'pointerType', { value: pointerType });
        on.dispatchEvent(event);
    });
const key = (pressed: string) =>
    act(() => chart().dispatchEvent(new KeyboardEvent('keydown', { key: pressed, bubbles: true, cancelable: true })));
const NOVEMBER = { key: '["2026-11-01"]', title: 'Nov 2026' };
/** Over the middle column of three. */
const MIDDLE = 340;

it('opens the column a mouse clicks, says so before, and changes nothing without metrics', () => {
    show();
    pointer('pointermove', MIDDLE, 'mouse');
    expect(tip()!.textContent).toContain('Nov 2026');
    expect(tip()!.querySelector('.tip-hint')!.textContent).toBe('Click for how it’s worked out');
    expect(chart().style.cursor).toBe('pointer');
    pointer('click', MIDDLE, 'mouse');
    expect(asked.mock.calls).toEqual([[{ block: 'months', metrics: ['net', 'fees'], row: NOVEMBER, from: chart() }]]);
    // One metric's part of the column.
    pointer('click', MIDDLE, 'mouse', chart().querySelector('[data-column="1"] [data-series="1"]')!);
    expect(asked.mock.lastCall![0]).toMatchObject({ metric: 'fees', row: NOVEMBER });
    // Beside the plot, over the axis, is no column.
    pointer('pointermove', 5, 'mouse');
    expect([tip()!.querySelector('.tip-hint'), chart().style.cursor]).toEqual([null, '']);
    pointer('click', 5, 'mouse');
    expect(asked).toHaveBeenCalledTimes(2);

    show(false);
    pointer('pointermove', MIDDLE, 'mouse');
    expect([tip()!.querySelector('.tip-hint'), chart().style.cursor]).toEqual([null, '']);
    pointer('click', MIDDLE, 'mouse');
    expect(asked).toHaveBeenCalledTimes(2);
    expect(host.querySelector('.row-explain, .block-explain')).toBeNull();
});

it('only reads on a tap, whose box stays with a button until a tap elsewhere', async () => {
    show();
    pointer('pointermove', MIDDLE, 'touch');
    pointer('pointerout', MIDDLE, 'touch');
    pointer('click', MIDDLE, 'touch');
    expect(tip()!.textContent).toContain('Nov 2026');
    expect(asked).not.toHaveBeenCalled();
    const button = tip()!.querySelector('button')!;
    expect([button.textContent, tip()!.getAttribute('aria-hidden')]).toEqual(['How it’s worked out', 'false']);
    const { violations } = await axe.run(host, {
        rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(violations.map((one) => one.id)).toEqual([]);
    // Touching the button isn't a tap elsewhere.
    pointer('pointerdown', MIDDLE, 'touch', button);
    act(() => button.click());
    expect(asked.mock.calls).toEqual([[{ block: 'months', metrics: ['net', 'fees'], row: NOVEMBER, from: chart() }]]);
    pointer('pointerdown', 0, 'touch', document.body);
    expect(tip()).toBeNull();
});

/** What a browser sends for one tap. */
const tap = (x: number) =>
    ['pointerdown', 'pointermove', 'pointerout', 'click'].forEach((type) => pointer(type, x, 'touch'));

it('says a tapped column’s figures without metrics too, until a tap elsewhere, a scroll or another column', () => {
    show(false);
    tap(MIDDLE);
    expect(tip()!.textContent).toContain('Nov 2026');
    expect(tip()!.querySelector('button, .tip-hint')).toBeNull();
    expect(chart().getAttribute('data-tapped')).toBe('true');
    pointer('pointerdown', 0, 'touch', document.body);
    expect(tip()).toBeNull();
    // The finger went on to scroll the page.
    pointer('pointermove', MIDDLE, 'touch');
    pointer('pointercancel', MIDDLE, 'touch');
    expect(tip()).toBeNull();
    // A mouse still only points.
    pointer('pointermove', MIDDLE, 'mouse');
    expect(tip()).not.toBeNull();
    pointer('pointerout', MIDDLE, 'mouse');
    expect(tip()).toBeNull();
    pointer('click', MIDDLE, 'mouse');
    expect(tip()).toBeNull();
    expect(asked).not.toHaveBeenCalled();
});

/** What some phones send for one: a click alone. */
const clickAlone = (x: number, on?: Element) => pointer('click', x, 'touch', on);

it.each([
    ['with metrics', true, tap],
    ['without', false, tap],
    ['with metrics, a click alone', true, clickAlone],
    ['without, a click alone', false, clickAlone],
])('lets a column go when it is tapped again, or something else is (%s)', (_, metrics, touch) => {
    show(metrics);
    touch(MIDDLE);
    expect(tip()!.textContent).toContain('Nov 2026');
    touch(MIDDLE);
    expect(tip()).toBeNull();
    touch(MIDDLE);
    touch(5000);
    expect(tip()!.textContent).toContain('Dec 2026');
    touch(5000);
    expect(tip()).toBeNull();
    touch(MIDDLE);
    expect(tip()!.textContent).toContain('Nov 2026');
    clickAlone(0, document.body);
    expect(tip()).toBeNull();
    expect(asked).not.toHaveBeenCalled();
});

it('says a tapped column’s figures under a narrow chart, not over it, and beside the column in a wide one', () => {
    let width = 0;
    vi.stubGlobal(
        'ResizeObserver',
        class {
            constructor(private readonly told: (entries: unknown[]) => void) {}
            observe() {
                this.told([{ contentRect: { width } }]);
            }
            unobserve() {}
            disconnect() {}
        },
    );
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    try {
        for (const [wide, below] of [
            [300, true],
            [559, true],
            [560, false],
        ] as const) {
            width = wide;
            act(() => root.render(null));
            show(false);
            tap(MIDDLE);
            expect([wide, tip()!.hasAttribute('data-below'), tip()!.style.top === '']).toEqual([wide, below, below]);
        }
        // Brought into view where it is under the fold.
        expect(into).toHaveBeenCalledWith({ block: 'nearest' });
        // A mouse has it beside the column at any width.
        width = 300;
        act(() => root.render(null));
        show(false);
        pointer('pointermove', MIDDLE, 'mouse');
        expect(tip()!.hasAttribute('data-below')).toBe(false);
    } finally {
        vi.unstubAllGlobals();
        Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
});

it('opens the column the arrow keys chose with Enter, and says that it can', () => {
    show();
    key('Enter');
    expect(asked).not.toHaveBeenCalled();
    key('Home');
    key('ArrowRight');
    expect(tip()!.querySelector('.tip-hint')!.textContent).toBe('Press Enter for how it’s worked out');
    key('Enter');
    expect(asked.mock.lastCall![0].row).toEqual(NOVEMBER);
    expect(asked.mock.lastCall![0].from).toBe(chart());
    const described = document.getElementById(chart().getAttribute('aria-describedby')!);
    expect(described!.textContent).toBe('The arrow keys choose a column. Enter says how it’s worked out.');
});

it('has a button on each row that stands for one place, apart from the one that opens the row', () => {
    show();
    const table = host.querySelector('[data-block="regions"]')!;
    const buttons = [...table.querySelectorAll<HTMLButtonElement>('.row-explain button')];
    // Not on the values taken together, nor on the total.
    expect(buttons.map((one) => one.getAttribute('aria-label'))).toEqual(['How it’s worked out: North, Card']);
    act(() => buttons[0]!.click());
    expect(asked.mock.calls).toEqual([
        [
            {
                block: 'regions',
                metrics: ['net'],
                row: { key: '["North","Card"]', title: 'North, Card' },
                from: buttons[0],
            },
        ],
    ]);
    expect(opened).not.toHaveBeenCalled();
    act(() => table.querySelector<HTMLButtonElement>('.block-fold')!.click());
    expect(opened).toHaveBeenCalledTimes(1);
    expect(asked).toHaveBeenCalledTimes(1);
    // Every row has as many cells as the heading.
    const widths = [...table.querySelectorAll('tr')].map((tr) =>
        [...tr.cells].reduce((n, cell) => n + cell.colSpan, 0),
    );
    expect(new Set(widths)).toEqual(new Set([3]));
});

it('has the same buttons where a chart shows as a table', () => {
    show();
    const block = host.querySelector('[data-block="months"]')!;
    act(() => block.querySelectorAll<HTMLButtonElement>('.block-switch button')[1]!.click());
    const buttons = [...block.querySelectorAll<HTMLButtonElement>('.row-explain button')];
    expect(buttons.map((one) => one.getAttribute('aria-label'))).toEqual(
        ['Oct 2026', 'Nov 2026', 'Dec 2026'].map((month) => `How it’s worked out: ${month}`),
    );
    act(() => buttons[1]!.click());
    expect(asked.mock.lastCall![0]).toEqual({
        ...{ block: 'months', metrics: ['net', 'fees'], row: NOVEMBER },
        from: buttons[1],
    });
});

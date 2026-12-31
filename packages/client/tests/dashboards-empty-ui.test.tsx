// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { DashboardBlocks } from '@socio/plugin-ui/blocks';
import type { DashboardRunResponse } from '@socio/shared/dashboards/api';
import type { ReadDefinition } from '@socio/shared/dashboards/definition';
import type { EmptyReason, SpecColumn, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';

// Figures that aren't there say why, on every kind of block that shows one, and
// what those shown leave out is said once under them.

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
function render(node: ReactNode) {
    root ??= createRoot(host);
    act(() => root!.render(<main>{node}</main>));
}

const measure = (name: string, more: Partial<SpecColumn> = {}): SpecColumn => ({
    ...{ name, measure: name, kind: 'number', role: 'measure' },
    ...more,
});
const COLUMNS: SpecColumn[] = [
    { name: 'month', kind: 'date', role: 'time' },
    measure('net'),
    measure('rate'),
    measure('net:previous', { window: 'previous' }),
];
const answer = (rows: SpecRow[], more: Partial<SpecResult> = {}): SpecResult => ({
    ...{ engine: 'sqlite', columns: COLUMNS, rows, totals: null, truncated: false, timeZone: 'UTC' },
    ...{ today: '2026-12-10', sourceRange: { from: null, to: null }, at: 1, cached: false },
    window: { label: 'between', from: '2026-12-01', to: '2026-12-10', partial: true },
    ...more,
});
const query = { source: 's', measures: [{ name: 'net', op: 'count' }] };
const series = [{ column: 'net', label: 'Net sales' }];
const columns = [...series, { column: 'rate', label: 'Refund rate' }];
const BLOCKS = {
    tiles: {
        type: 'tiles',
        title: 'Totals',
        query,
        tiles: columns.map(({ column, label }) => ({ measure: column, label })),
    },
    line: { type: 'line', title: 'Chart', query, x: 'month', xLabel: 'Month', bucket: 'month', series },
    table: {
        type: 'table',
        title: 'Table',
        query,
        label: { column: 'month', label: 'Month', bucket: 'month' },
        columns,
    },
};
const show = (name: keyof typeof BLOCKS, result: SpecResult, blocks: object = BLOCKS) => {
    const def = {
        ...{ schema: 1, title: 'Acme', sources: {} },
        layout: { rows: [{ blocks: [name] }] },
        blocks,
    };
    const run = { blocks: { [name]: { status: 'ok', result } }, checks: [], params: {} };
    render(
        <DashboardBlocks
            def={def as unknown as ReadDefinition}
            run={run as unknown as DashboardRunResponse}
            loadDetail={() => Promise.reject(new Error('none'))}
            open={{}}
            onOpen={() => {}}
        />,
    );
};
const states = () => [...host.querySelectorAll('.block-state')].map((one) => one.textContent);
const notes = () => [...host.querySelectorAll('[data-slot="block-recorded"]')].map((note) => note.textContent);
const month = (n: string, net: number | null, rate: number | null, empty?: Record<string, EmptyReason>): SpecRow => ({
    values: { month: `2026-${n}-01`, net, rate },
    ...(empty ? { empty } : {}),
});
const none = { totals: { net: null, rate: null }, totalsEmpty: { net: 'no_rows', rate: 'no_rows' } } as const;

it('says on a tile why it has no figure, with the newest row before', () => {
    const tiles = (more: Partial<SpecResult>) => {
        show('tiles', answer([], more));
        return states();
    };
    expect(tiles({ ...none, newest: { net: '2026-11-28', rate: null } })).toEqual([
        'No rows in these dates. The newest row is from Nov 28.',
        'No rows in these dates. There are no rows before these dates either.',
    ]);
    // Another year is said, and what isn't known isn't.
    expect(tiles({ ...none, newest: { net: '2025-11-28' } })).toEqual([
        'No rows in these dates. The newest row is from Nov 28, 2025.',
        'No rows in these dates.',
    ]);
    expect(tiles({ ...none, window: undefined as never })).toEqual([
        'There are no rows yet.',
        'There are no rows yet.',
    ]);
    const why = (net: EmptyReason, rate: EmptyReason) => tiles({ ...none, totalsEmpty: { net, rate } });
    expect(why('no_amounts', 'no_divisor')).toEqual(['Its rows have no amounts.', 'Nothing to divide by.']);
    expect(why('cut_short', 'no_level')).toEqual(['Too much to read.', 'No row says how much there is.']);
    // A zero is a figure, and one whose reason isn't known has none.
    expect(tiles({ totals: { net: 0, rate: null } })).toEqual(['No figures in this period']);
    expect(host.querySelector('.tile-value')!.textContent).toBe('0');
});

it('says on a chart and a table without any row why there is nothing', () => {
    const newest = { net: '2026-11-03', rate: '2026-11-28' };
    show('line', answer([], { ...none, newest }));
    expect(states()).toEqual(['No rows in these dates. The newest row is from Nov 3.']);
    // Nor does it draw a chart of days that are all empty.
    show('line', answer([month('11', null, null, { net: 'no_rows' })], { ...none, newest }));
    expect(states()).toEqual(['No rows in these dates. The newest row is from Nov 3.']);
    expect(notes()).toEqual([]);
    expect(host.querySelector('svg.series-chart, .chart-legend')).toBeNull();
    // Why what it is compared with is missing says nothing of its own figures: the chart stays.
    const before = { ...month('11', null, null), recorded: { 'net:previous': { notSampled: {} } } };
    const compared = { ...BLOCKS.line, comparison: { column: 'net:previous', label: 'Before' } };
    show('line', answer([before]), { ...BLOCKS, line: compared });
    expect(states()).toEqual([]);
    expect(notes()).toHaveLength(1);
    // Nor does it go with a total that is known: its table has that.
    const apart = { ...month('11', null, null), recorded: { net: { notSampled: { why: 'timed_out' as const } } } };
    for (const type of ['line', 'bar']) {
        show('line', answer([apart], { totals: { net: 100 } }), { ...BLOCKS, line: { ...BLOCKS.line, type } });
        expect(states()).toEqual([]);
        act(() => [...host.querySelectorAll('button')].find((one) => one.textContent === 'Table')!.click());
        expect(host.querySelector('table')!.textContent).toContain('100');
        act(() => [...host.querySelectorAll('button')].find((one) => one.textContent === 'Chart')!.click());
    }
    // Of all it shows, the newest.
    show('table', answer([], { ...none, newest }));
    expect(states()).toEqual(['No rows in these dates. The newest row is from Nov 28.']);
});

it('says under a table which of its figures are missing, and why, each reason once', () => {
    const rows = [
        month('09', 5, null, { rate: 'no_divisor' }),
        month('10', null, null, { net: 'no_amounts', rate: 'no_amounts' }),
        month('11', 0, 0.5),
        month('12', null, 0.5, { net: 'no_rows' }),
    ];
    show('table', answer(rows, { totals: { net: 5, rate: 0.5 } }));
    expect(notes()).toEqual([
        'No figure for Refund rate, Sep 2026: nothing to divide by.',
        'No figure for Oct 2026: the rows have no amounts.',
        'No rows for Net sales, Dec 2026.',
    ]);
    // A whole column by its name; and all of them, as of a block without rows.
    show('table', answer([month('11', 5, null, { rate: 'no_divisor' }), month('12', 5, null, { rate: 'no_divisor' })]));
    expect(notes()).toEqual(['No figure for Refund rate: nothing to divide by.']);
    const empty = { net: 'no_rows', rate: 'no_rows' } as const;
    show('table', answer([month('11', null, null, empty)], { ...none, newest: { net: null, rate: null } }));
    expect(notes()).toEqual(['No rows in these dates. There are no rows before these dates either.']);
    // Of what isn't a month, a day say, it isn't “in”.
    const days = { ...BLOCKS.table, label: { column: 'month', label: 'Day', bucket: 'day' }, columns: series };
    show('table', answer([month('11', 5, null), month('12', null, null, { net: 'no_rows' })]), {
        ...BLOCKS,
        table: days,
    });
    expect(notes()).toEqual([expect.stringMatching(/^No rows for Dec 1/)]);
    show('line', answer([month('10', 3, null), ...['11', '12'].map((n) => month(n, null, null, { net: 'no_rows' }))]));
    expect(notes()).toEqual(['No rows in Nov 2026 and Dec 2026.']);
});

it('says why a total is missing beside other figures missing for the same reason', () => {
    const rows = [month('10', 5, null, { rate: 'no_divisor' }), month('11', 5, 2)];
    show(
        'table',
        answer(rows, { totals: { net: null, rate: null }, totalsEmpty: { net: 'no_divisor', rate: 'no_divisor' } }),
    );
    expect(notes()).toEqual(['No figure for Refund rate, Oct 2026 and Total: nothing to divide by.']);
    // A column is all empty only with its total.
    const none = [month('10', 5, null, { rate: 'cut_short' }), month('11', 5, null, { rate: 'cut_short' })];
    show('table', answer(none, { totals: { net: 10, rate: 0.5 } }));
    expect(notes()).toEqual(['No figure for Refund rate, Oct 2026 and Refund rate, Nov 2026: too much to read.']);
});

it('says once under a block that rows without an amount aren’t counted', () => {
    const lacks = (metric: string, rows: number, measure = 'charges') => [{ metric, measure, rows }];
    const totals = { net: 5, rate: 0.5 };
    const said = (
        name: keyof typeof BLOCKS,
        totalsMissing: SpecResult['totalsMissing'],
        more: Partial<SpecResult> = {},
    ) => {
        show(name, answer([month('11', 5, 0.5)], { totals, totalsMissing, ...more } as Partial<SpecResult>));
        return notes();
    };
    const line = (rest: string) => [`${rest}, so they aren’t counted.`];
    // Alone it needs no name.
    expect(said('line', { net: lacks('net', 3) })).toEqual(line('3 rows have no amount'));
    expect(said('line', { net: lacks('net', 1) })).toEqual(['1 row has no amount, so it isn’t counted.']);
    // One row may lack two amounts: no number then.
    const both = [...lacks('net', 3), ...lacks('net', 2, 'refunded')];
    expect(said('line', { net: both })).toEqual(line('Some rows have no amount'));
    // Beside another it says of which. The rate's part is the other figure itself: the same rows, once.
    for (const name of ['tiles', 'table'] as const) {
        expect(said(name, { net: lacks('net', 3), rate: lacks('net', 3) })).toEqual(
            line('3 rows have no amount for Net sales'),
        );
    }
    expect(said('table', { net: both, rate: lacks('refunds', 2) })).toEqual([
        ...line('Some rows have no amount for Net sales'),
        ...line('2 rows have no amount for Refund rate'),
    ]);
    // Three and more, in one line.
    expect(said('tiles', { net: lacks('net', 3), rate: [...lacks('refunds', 2), ...lacks('gross', 1)] })).toEqual(
        line('Some rows have no amount'),
    );
    // Not of a figure that isn't there, nor of the dates it is compared with.
    expect(said('tiles', { net: lacks('net', 3) }, { totals: { net: null, rate: 1 } })).toEqual([]);
    expect(said('table', { 'net:previous': lacks('net', 3) })).toEqual([]);
    // Of rows that are there though their total isn't, and of a figure too long for a number.
    const alone = { totals: { net: null, rate: null } };
    expect(said('line', { net: lacks('net', 3) }, alone)).toEqual(line('3 rows have no amount'));
    const long = { values: { month: '2026-11-01', net: '9007199254740993', rate: null } };
    expect(said('table', { net: lacks('net', 3) }, { ...alone, rows: [long] })).toEqual(
        line('3 rows have no amount for Net sales'),
    );
});

it('names the dates of an answer whose step the server chose by that step, in a chart, its table view and a table', () => {
    const { bucket: _, ...line } = BLOCKS.line;
    const blocks = {
        ...BLOCKS,
        line,
        table: { ...BLOCKS.table, label: { column: 'month', label: 'Date' }, columns: series },
    };
    const rows = [month('10', 5, null), month('11', null, null, { net: 'no_rows' }), month('12', 4, null)];
    const labels = () => [...host.querySelectorAll('.x-labels text')].map((label) => label.textContent);
    const names = () => [...host.querySelectorAll('tbody th')].map((name) => name.textContent);
    show('line', answer(rows, { step: 'month' }), blocks);
    expect(labels()).toEqual(['Oct', 'Nov', 'Dec']);
    expect(notes()).toEqual(['No rows in Nov 2026.']);
    show('table', answer(rows, { step: 'month' }), blocks);
    expect(names()).toEqual(['Oct 2026', 'Nov 2026', 'Dec 2026']);
    // The next answer may be by another.
    show('table', answer(rows, { step: 'day' }), blocks);
    expect(names()).toEqual(['Oct 1, 2026', 'Nov 1, 2026', 'Dec 1, 2026']);
    // A block that names its own step keeps it.
    show('table', answer(rows, { step: 'day' }));
    expect(names()).toEqual(['Oct 2026', 'Nov 2026', 'Dec 2026']);
});

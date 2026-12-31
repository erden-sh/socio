// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { DashboardBlocks, type ExplainAsked } from '@socio/plugin-ui/blocks';

// Rows without an amount: said once for all the blocks that leave out the same ones,
// by each block for its own otherwise, and opened from there by who may see them.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root;
let host: HTMLDivElement;
const asked = vi.fn<(asked: ExplainAsked) => void>();
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    asked.mockReset();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

const measure = (name: string) => ({ name, measure: name, kind: 'number', role: 'measure' });
/** `question`: which rows, as the server says it. */
const lacks = (metric: string, rows: number, question?: string, more: object = {}) => ({
    ...{ metric, measure: 'charges', rows, ...(question ? { question } : {}), ...more },
});
/** An answer with one row and a total, whose figures lack these amounts. */
const answer = (totalsMissing: Record<string, unknown>) => ({
    status: 'ok',
    result: {
        ...{ engine: 'sqlite', truncated: false, timeZone: 'UTC', today: '2026-12-10', at: 1, cached: false },
        columns: [{ name: 'region', kind: 'text', role: 'group' }, measure('net'), measure('rate')],
        rows: [{ values: { region: 'North', net: 5, rate: 0.5 } }],
        totals: { net: 5, rate: 0.5 },
        sourceRange: { from: null, to: null },
        totalsMissing,
    },
});
const NET = { net: [lacks('net', 9, 'q')] };
const RANGE = { $param: 'range' };
const LABELS: Record<string, string> = { net: 'Net sales', rate: 'Refund rate' };
const query = (more: object = {}) => ({ source: 's', measures: [], window: RANGE, ...more });
const tiles = (names: string[], more: object = {}) => ({
    ...{ type: 'tiles', title: 'Totals', query: query(more) },
    tiles: names.map((name) => ({ measure: name, label: LABELS[name] })),
});
const bar = (more: object = {}, name = 'net') => ({
    ...{ type: 'bar', title: 'Chart', query: query({ groupBy: ['region'], ...more }), x: 'region', xLabel: 'Region' },
    series: [{ column: name, label: LABELS[name] }],
});
const table = (more: object = {}) => ({
    ...{ type: 'table', title: 'Table', query: query({ groupBy: ['region'], totals: true, ...more }) },
    ...{ label: { column: 'region', label: 'Region' }, columns: [{ column: 'net', label: 'Net sales' }] },
});
const word = (name: string) => ({
    ...{ version: 1, label: LABELS[name], meaning: '', ownerUserId: 'u-ada', reads: true },
});

/** Each block in a row of its own, unless `rows` says otherwise. */
function show(
    blocks: Record<string, object>,
    answers: Record<string, object>,
    { explained = false, params = {}, rows = Object.keys(blocks).map((name) => [name]) } = {},
) {
    const def = {
        ...{ schema: 1, title: 'Acme', sources: {}, blocks, layout: { rows: rows.map((row) => ({ blocks: row })) } },
        parameters: [{ name: 'where', label: 'Where', kind: 'choice', default: 'North', choices: [] }],
    };
    const run = { blocks: answers, checks: [], params, timeZone: 'UTC', at: 1 };
    const metrics = {
        names: { net: word('net'), rate: word('rate') },
        blocks: Object.fromEntries(Object.keys(blocks).map((name) => [name, ['net', 'rate']])),
    };
    act(() =>
        root.render(
            <main>
                <DashboardBlocks
                    {...({ def, run } as unknown as Pick<Parameters<typeof DashboardBlocks>[0], 'def' | 'run'>)}
                    loadDetail={() => new Promise(() => {})}
                    open={{}}
                    onOpen={() => {}}
                    {...(explained ? { explain: { metrics: metrics as never, open: asked } } : {})}
                />
            </main>,
        ),
    );
}
/** Every line about it: the block it is under, or `page` for one said for several, with its words. */
const said = () =>
    [...host.querySelectorAll('[data-slot="block-recorded"]')].map((line) => [
        line.closest('[data-block]')?.getAttribute('data-block') ?? 'page',
        line.textContent,
    ]);
const ALL = '9 rows have no amount for Net sales, so they aren’t counted.';
const ALONE = '9 rows have no amount, so they aren’t counted.';

it('says it once for the blocks that leave out the same rows, after the first of them', () => {
    const blocks = { about: { type: 'text', title: 'A', markdown: 'Hi.' }, a: tiles(['net']), b: bar(), c: table() };
    show(blocks, { a: answer(NET), b: answer(NET), c: answer(NET) });
    // With the figure's name, as it isn't of one block alone.
    expect(said()).toEqual([['page', ALL]]);
    const line = host.querySelector('[data-slot="dashboard-missing"]')!;
    expect(line.previousElementSibling!.querySelector('[data-block="a"]')).not.toBeNull();
    // Two of them side by side: under both.
    show(blocks, { a: answer(NET), b: answer(NET), c: answer(NET) }, { rows: [['a', 'b'], ['c']] });
    expect(said()).toEqual([['page', ALL]]);
    // A block alone says it itself, and needs no name.
    show({ a: tiles(['net']) }, { a: answer(NET) });
    expect(said()).toEqual([['a', ALONE]]);
});

it('says what the rows are, by their table, where the server says it', () => {
    const net = (rows: number) => ({ net: [lacks('net', rows, 'q', { table: 'payments' })] });
    show({ a: tiles(['net']) }, { a: answer(net(9)) });
    expect(said()).toEqual([['a', '9 rows in payments have no amount, so they aren’t counted.']]);
    show({ a: tiles(['net']) }, { a: answer(net(1)) });
    expect(said()).toEqual([['a', '1 row in payments has no amount, so it isn’t counted.']]);
    show({ a: tiles(['net']), b: bar() }, { a: answer(net(9)), b: answer(net(9)) });
    expect(said()).toEqual([['page', '9 rows in payments have no amount for Net sales, so they aren’t counted.']]);
});

it('has each block say its own where the server doesn’t say that the rows are the same, however many there are', () => {
    const own = (answered: object) => {
        show({ a: tiles(['net']), b: bar() }, { a: answer(NET), b: answered });
        return said().map(([where]) => where);
    };
    expect(own(answer(NET))).toEqual(['page']);
    // As many, of another version, other dates, or read before the data changed.
    expect(own(answer({ net: [lacks('net', 9, 'other')] }))).toEqual(['a', 'b']);
    // It isn't said, as of a past night.
    expect(own(answer({ net: [lacks('net', 9)] }))).toEqual(['a', 'b']);
    show(
        { a: tiles(['net']), b: bar() },
        { a: answer({ net: [lacks('net', 9)] }), b: answer({ net: [lacks('net', 9)] }) },
    );
    expect(said().map(([where]) => where)).toEqual(['a', 'b']);
    // Two that are the same, and one that isn't.
    const few = answer({ net: [lacks('net', 2, 'few')] });
    show({ a: tiles(['net']), b: bar(), c: table() }, { a: answer(NET), b: few, c: answer(NET) });
    expect(said()).toEqual([
        ['page', ALL],
        ['b', '2 rows have no amount, so they aren’t counted.'],
    ]);
    // Whatever is asked for: another metric's, over other sources and dates as they are written.
    const other = bar({ source: 'z', window: { last: 7, unit: 'day' } }, 'rate');
    show({ a: tiles(['net']), b: other }, { a: answer(NET), b: answer({ rate: [lacks('rate', 9, 'q')] }) });
    expect(said()).toEqual([['page', '9 rows have no amount for Net sales and Refund rate, so they aren’t counted.']]);
});

it('names every figure that leaves them out, and none that isn’t shown', () => {
    // A rate's part is the other figure itself: that one names it.
    show({ a: bar({}, 'rate'), b: tiles(['net']) }, { a: answer({ rate: NET.net }), b: answer(NET) });
    expect(said()).toEqual([['page', ALL]]);
    // A part nobody shows by itself: the figures it is in.
    const part = [lacks('refunds', 9, 'q')];
    show({ a: bar({}, 'rate'), b: tiles(['net']) }, { a: answer({ rate: part }), b: answer({ net: part }) });
    expect(said()).toEqual([['page', '9 rows have no amount for Refund rate and Net sales, so they aren’t counted.']]);
    // Without a figure nothing is left out of it.
    const empty = answer(NET);
    empty.result.totals = { net: null as never, rate: 0.5 };
    show({ a: tiles(['net']), b: bar() }, { a: empty, b: answer(NET) });
    expect(said()).toEqual([['b', ALONE]]);
    // Nor of a block that couldn't be read.
    show({ a: tiles(['net']), b: bar() }, { a: { status: 'no_access', source: 's' }, b: answer(NET) });
    expect(said()).toEqual([['b', ALONE]]);
});

it('opens those rows for who may see how a figure is worked out, and has no button for others', async () => {
    const button = () => host.querySelector<HTMLButtonElement>('[data-slot="block-recorded"] button');
    const blocks = { a: tiles(['net', 'rate']), b: bar() };
    show(blocks, { a: answer(NET), b: answer(NET) });
    expect(button()).toBeNull();
    show(blocks, { a: answer(NET), b: answer(NET) }, { explained: true });
    expect(said()).toEqual([['page', `${ALL} Show these rows`]]);
    act(() => button()!.click());
    expect(asked.mock.calls).toEqual([
        [{ block: 'a', metrics: ['net'], lacking: { net: { 0: ['charges'] } }, from: button() }],
    ]);
    // One block's own too, for the figure that is a part of another.
    show({ a: bar({}, 'rate') }, { a: answer({ rate: NET.net }) }, { explained: true });
    act(() => button()!.click());
    expect(asked.mock.lastCall![0]).toMatchObject({
        block: 'a',
        metrics: ['rate'],
        lacking: { rate: { 0: ['charges'] } },
    });
    // A ratio's two parts lack other rows: each line opens its own.
    const [top, bottom] = [lacks('refunds', 1, 'top', { part: 0 }), lacks('sales', 2, 'bottom', { part: 1 })];
    show({ a: bar({}, 'rate') }, { a: answer({ rate: [top, bottom] }) }, { explained: true });
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('[data-slot="block-recorded"] button')];
    act(() => buttons.forEach((one) => one.click()));
    expect(asked.mock.calls.slice(-2).map(([one]) => one.lacking)).toEqual([
        { rate: { 0: ['charges'] } },
        { rate: { 1: ['charges'] } },
    ]);
    // Two amounts of one figure: the line is of both, and so are its rows.
    const fees = lacks('net', 2, 'fees', { measure: 'fees' });
    show({ a: tiles(['net']) }, { a: answer({ net: [...NET.net, fees] }) }, { explained: true });
    act(() => button()!.click());
    expect(asked.mock.lastCall![0].lacking).toEqual({ net: { 0: ['charges', 'fees'] } });
    // Rows nobody can list have no button.
    show({ a: tiles(['net']) }, { a: answer({ net: [lacks('net', 9)] }) }, { explained: true });
    expect([said(), button()]).toEqual([[['a', ALONE]], null]);
    show(blocks, { a: answer(NET), b: answer(NET) }, { explained: true });
    const { violations } = await axe.run(host, {
        rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(violations.map((one) => one.id)).toEqual([]);
});

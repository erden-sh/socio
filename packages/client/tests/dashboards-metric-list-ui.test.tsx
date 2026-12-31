// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { QueryWindow } from '@socio/shared/dataset-query/spec';
import type { MetricFigure, MetricSummary } from '@socio/shared/metrics/api';
import type { WorkspaceState } from '@socio/shared/types';

import { OPEN_ASK } from '../src/modules/ask/ask-context';
import { FIGURE_WAIT_MS } from '../src/modules/dashboards/metric-figure';
import { MetricList } from '../src/modules/dashboards/MetricList';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// The metrics to pick from: the list comes at once, each figure when it is
// there, and a slow one holds up nothing.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const summary = (metric: string, label: string, more: Partial<MetricSummary> = {}): MetricSummary => ({
    ...{ metric, label, meaning: `What ${label} means.`, kind: 'flow', version: 1, status: 'published' },
    unit: { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true },
    ...{ ownerUserId: 'u-bob', canEdit: false },
    ...more,
});
const figure = (metric: MetricSummary, value: number | null, more: Partial<MetricFigure> = {}): MetricFigure => ({
    ...{ metric, value, range: null, timeZone: 'UTC', at: 1 },
    ...more,
});
const net = summary('net_sales', 'Net sales');
const open = summary('open_orders', 'Open orders', {
    kind: 'balance',
    unit: { unit: 'money', basis: 'booked', currency: 'USD', minorUnits: true },
});
const last90: QueryWindow = { last_n: { count: 90, unit: 'day' } };

let host: HTMLDivElement;
let root: Root;
let asked: Array<{ path: string; query: URLSearchParams; body: Record<string, unknown>; signal: AbortSignal }>;
let listed: (query: URLSearchParams) => unknown;
let figures: Record<string, () => unknown>;
let picked: Array<[string, number]>;
/** The kind each version of a metric is. */
let kinds: Record<string, string>;

/** An answer that never comes, unless its request ends. */
const never = (signal: AbortSignal) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)));

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    asked = [];
    picked = [];
    kinds = { 1: 'flow', 2: 'flow' };
    listed = () => ({ schema: 1, metrics: [net, open] });
    figures = { net_sales: () => figure(net, 20_806_181), open_orders: () => figure(open, 4_230_200) };
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
        const [path = '', query = ''] = url.split('?');
        const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        asked.push({ path, query: new URLSearchParams(query), body, signal: init.signal! });
        const metric = /^\/api\/metrics\/(\w+)\/query$/.exec(path)?.[1];
        const answer =
            path === '/api/metrics'
                ? listed(new URLSearchParams(query))
                : path.endsWith('/people/lookup')
                  ? { schema: 1, users: { 'u-bob': { name: 'Bob', avatar: null, active: true } } }
                  : path.endsWith('/choices')
                    ? { schema: 1, choices: { kind: kinds[new URLSearchParams(query).get('version')!] } }
                    : metric
                      ? figures[metric]?.()
                      : {};
        const given = await (answer === 'never' ? never(init.signal!) : answer);
        return given instanceof Response ? given : Response.json(given);
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    const shown = document.body.textContent;
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.unstubAllGlobals();
    // No text is left with a value nobody filled in.
    expect(shown).not.toContain('{{');
});

const text = () => document.body.textContent ?? '';
async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${text()}`);
}
const show = (
    props: { range?: QueryWindow; versionOn?: (metric: string) => number | undefined; live?: boolean } = {},
    dots: object[] = [{ id: 'd1', spaceIds: [] }],
) =>
    act(() =>
        root.render(
            <ShellContext.Provider
                value={
                    {
                        workspace: { user: { id: 'u-ada' }, spaces: [], dots } as unknown as WorkspaceState,
                    } as unknown as Shell
                }
            >
                <MemoryRouter>
                    <MetricList
                        range={last90}
                        timeZone="UTC"
                        versionOn={() => undefined}
                        live={false}
                        onPick={({ metric }, version) => picked.push([metric, version])}
                        onAsk={() => undefined}
                        {...props}
                    />
                </MemoryRouter>
            </ShellContext.Provider>,
        ),
    );
const row = (label: string) => [...document.querySelectorAll('li')].find((one) => one.textContent?.startsWith(label))!;
const button = (label: string) =>
    [...document.querySelectorAll('button')].find((one) => one.textContent?.includes(label))!;
const type = (value: string) => {
    const input = document.querySelector('input')!;
    act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
};
const queries = () => asked.filter(({ path }) => path.endsWith('/query'));

it('lists each metric with its meaning, its basis and its figure over the dashboard’s dates', async () => {
    show();
    await until(() => text().includes('$42,302'), 'the figures');
    expect(row('Net sales').textContent).toBe('Net salesCollected$208,062What Net sales means.');
    expect(row('Open orders').textContent).toContain('Booked$42,302now');
    expect(text()).toContain('Figures for the last 90 days, ');
    // A level is asked for as it is now.
    expect(queries().map(({ body }) => body)).toEqual([
        { version: 1, range: last90, timeZone: 'UTC' },
        { version: 1, timeZone: 'UTC' },
    ]);
    const { violations } = await axe.run(host, { rules: { region: { enabled: false } } });
    expect(violations.map(({ id }) => id)).toEqual([]);
    act(() => button('Net sales').click());
    expect(picked).toEqual([['net_sales', 1]]);
});

it('tells a ratio’s owner under it that a part has a newer version, with a way to compare', async () => {
    const newerParts = [{ metric: 'orders', version: 1, newer: 2, label: 'Orders' }];
    const rate = summary('refund_rate', 'Refund rate', { kind: 'ratio', unit: { unit: 'percent' } });
    listed = () => ({ schema: 1, metrics: [{ ...rate, newerParts }, open] });
    figures.refund_rate = () => figure(rate, 0.05);
    show();
    await until(() => text().includes('$42,302'), 'the figures');
    const line = row('Refund rate').querySelector('[data-slot="newer-parts-line"]')!;
    expect(line.textContent).toBe('Refund rate uses Orders, which has a newer definition. Compare');
    // A link of its own, and not a part of the button that picks the metric.
    expect(line.closest('button')).toBeNull();
    expect(line.querySelector('a')!.getAttribute('href')).toBe('/metrics/refund_rate/newer-parts');
    expect(document.querySelectorAll('[data-slot="newer-parts-line"]')).toHaveLength(1);
    const { violations } = await axe.run(host, { rules: { region: { enabled: false } } });
    expect(violations.map(({ id }) => id)).toEqual([]);
});

it('goes on without a figure that takes too long, or fails', async () => {
    figures.net_sales = () => 'never';
    figures.open_orders = () => Response.json({ error: 'Busy.', code: 'dataspace.analytics_busy' }, { status: 503 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    show();
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    await pass(50);
    expect(row('Open orders').textContent).toBe('Open ordersBookedWhat Open orders means.');
    expect(row('Net sales').querySelector('[data-slot="skeleton"]')).not.toBeNull();
    await pass(FIGURE_WAIT_MS);
    expect(row('Net sales').querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(row('Net sales').textContent).toBe('Net salesCollectedWhat Net sales means.');
    // What read it stops too, and it can still be picked.
    expect(queries()[0]!.signal.aborted).toBe(true);
    act(() => button('Net sales').click());
    expect(picked).toEqual([['net_sales', 1]]);
});

it('asks for a few figures at a time, and only for rows on the screen', async () => {
    const seen: Array<(on: boolean) => void> = [];
    vi.stubGlobal(
        'IntersectionObserver',
        class {
            constructor(say: (entries: object[]) => void) {
                seen.push((isIntersecting) => say([{ isIntersecting }]));
            }
            observe() {}
            disconnect() {}
        },
    );
    const many = Array.from({ length: 12 }, (_, i) => summary(`m${i}`, `Metric ${i}`));
    listed = () => ({ schema: 1, metrics: many });
    figures = Object.fromEntries(many.map(({ metric }) => [metric, () => 'never']));
    show();
    await until(() => seen.length === 12, 'the rows');
    expect(queries()).toEqual([]);
    act(() => seen.slice(0, 10).forEach((say) => say(true)));
    expect(queries()).toHaveLength(8);
    // One scrolled away makes room for the next.
    await act(async () => seen[0]!(false));
    await until(() => queries().length === 9, 'the ninth');
    expect(queries()[0]!.signal.aborted).toBe(true);
});

it('shows and gives the version the dashboard uses already', async () => {
    const earlier = { ...net, label: 'Net sales, before fees' };
    figures.net_sales = () => figure(earlier, 100);
    listed = () => ({ schema: 1, metrics: [{ ...net, version: 3 }] });
    show({ versionOn: () => 2 });
    await until(() => text().includes('before fees'), 'its own words');
    expect(queries()[0]!.body).toMatchObject({ version: 2 });
    act(() => button('Net sales').click());
    expect(picked).toEqual([['net_sales', 2]]);
});

it.each([
    ['flow', 'balance', { version: 2, range: last90, timeZone: 'UTC' }],
    ['balance', 'flow', { version: 2, timeZone: 'UTC' }],
] as const)(
    'asks for the %s a dashboard uses, though the metric is a %s now, by its own dates',
    async (was, is, body) => {
        kinds = { 2: was };
        figures.net_sales = () => figure({ ...net, kind: was, version: 2 }, 12_300);
        listed = () => ({ schema: 1, metrics: [{ ...net, kind: is, version: 3 }] });
        show({ versionOn: () => 2 });
        await until(() => text().includes('$123'), 'the figure');
        expect(queries().map((one) => one.body)).toEqual([body]);
        expect(row('Net sales').textContent!.includes('$123now')).toBe(was === 'balance');
    },
);

it('goes on only in the list on the screen', async () => {
    const pages: Record<string, () => object> = {
        ':draft': () => ({ metrics: [net], next: 'a' }),
        'o:draft': () => ({ metrics: [open], next: 'b' }),
        'o:published': () => ({ metrics: [open, net], next: 'c' }),
    };
    listed = (query) =>
        query.get('after')
            ? { schema: 1, metrics: [summary('refunds', 'Refunds')] }
            : { schema: 1, ...pages[`${query.get('q') ?? ''}:${query.get('pick')}`]!() };
    show();
    await until(() => !!button('Show more'), 'the first page');
    type('o');
    // The search isn't answered yet, and the button still means the list before.
    expect(button('Show more').disabled).toBe(true);
    act(() => button('Show more').click());
    await until(() => !!row('Open orders') && !button('Show more').disabled, 'the search');
    expect(row('Net sales')).toBeUndefined();
    act(() => button('Show more').click());
    await until(() => !!row('Refunds'), 'the rest');
    // Published meanwhile: another order, from its start.
    show({ live: true });
    await until(() => !!row('Net sales'), 'the other order');
    expect([...document.querySelectorAll('li')]).toHaveLength(2);
    const lists = asked.filter(({ path }) => path === '/api/metrics').map(({ query }) => query);
    expect(lists.map((query) => [query.get('q'), query.get('pick'), query.get('after')])).toEqual([
        [null, 'draft', null],
        ['o', 'draft', null],
        ['o', 'draft', 'b'],
        ['o', 'published', null],
    ]);
});

it('starts a list again when it is asked for again', async () => {
    const refunds = summary('refunds', 'Refunds');
    listed = (query) =>
        query.get('q') === 'open'
            ? { schema: 1, metrics: [open] }
            : query.get('after')
              ? { schema: 1, metrics: [refunds] }
              : { schema: 1, metrics: [net], next: 'a' };
    const names = () => [...document.querySelectorAll('.add-block-name')].map((one) => one.firstChild!.textContent);
    const settled = () => document.querySelector('ul')?.getAttribute('aria-busy') === 'false';
    show();
    await until(() => !!button('Show more'), 'the first page');
    act(() => button('Show more').click());
    await until(() => names().length === 2, 'both pages');
    // Searched and cleared, and published and unpublished: each time from the first page, once.
    type('open');
    await until(() => names().join() === 'Open orders', 'the search');
    type('');
    await until(() => names().join() === 'Net sales', 'the first page again');
    act(() => button('Show more').click());
    await until(() => names().length === 2, 'both pages again');
    show({ live: true });
    show({ live: false });
    await until(() => settled() && names().length === 1, 'the first page once more');
    expect(names()).toEqual(['Net sales']);
    expect(
        asked
            .filter(({ path }) => path === '/api/metrics')
            .at(-1)!
            .query.get('after'),
    ).toBeNull();
});

it('says why there is no figure, and why a metric can’t be added', async () => {
    const gifts = summary('gifts', 'Gift cards');
    const draft = summary('fresh', 'New customers', { status: 'draft', ownerUserId: 'u-ada' });
    const moved = summary('moved', 'Spend');
    const known = { ...summary('known', 'Fees', { ownerUserId: 'u-ada' }), cannotAdd: 'unit_changed' };
    listed = () => ({ schema: 1, metrics: [gifts, draft, moved, known] });
    figures = {
        gifts: () => figure(gifts, null, { empty: 'no_rows' }),
        fresh: () => figure(draft, 100),
        moved: () => Response.json({ error: 'Changed.', code: 'metrics.unit_changed' }, { status: 409 }),
    };
    show({ live: true });
    await until(() => text().includes('Bob, who owns it'), 'the owner');
    expect(row('Gift cards').textContent).toContain('No figure: no rows count in this period.');
    expect(row('New customers').textContent).toContain('Still a draft. Publish the metric first.');
    // What the list says of one isn't asked for again.
    expect(row('Fees').textContent).toContain('Confirm it by publishing a new version.');
    expect(queries().some(({ path }) => path.includes('known'))).toBe(false);
    for (const label of ['New customers', 'Spend', 'Fees']) {
        const one = button(label);
        expect(one.getAttribute('aria-disabled')).toBe('true');
        expect(document.getElementById(one.getAttribute('aria-describedby')!)).not.toBeNull();
        act(() => one.click());
    }
    act(() => button('Gift cards').click());
    expect(picked).toEqual([['gifts', 1]]);
    // On a draft dashboard, the person's own draft is as good as any.
    show({ live: false });
    act(() => button('New customers').click());
    expect(picked).toHaveLength(2);
    const lists = () => asked.filter(({ path }) => path === '/api/metrics').map(({ query }) => query.get('pick'));
    await until(() => lists().length === 2, 'the list for a draft');
    expect(lists()).toEqual(['published', 'draft']);
});

it('finds by words, and goes on where the list ends', async () => {
    listed = (query) =>
        query.get('q') === 'nothing'
            ? { schema: 1, metrics: [] }
            : query.get('after')
              ? { schema: 1, metrics: [open] }
              : { schema: 1, metrics: [net], next: 'net_sales' };
    show();
    await until(() => !!button('Show more'), 'the first page');
    act(() => button('Show more').click());
    await until(() => !!row('Open orders'), 'the rest');
    expect(row('Net sales')).toBeDefined();
    expect(button('Show more')).toBeUndefined();
    type('net');
    await until(() => document.querySelector('[role="status"]')!.textContent === 'The first 1 metric', 'the search');
    type('nothing');
    await until(() => text().includes('No metrics match.'), 'no match');
    expect(document.querySelector('input')).not.toBeNull();
});

it('says nothing of a search before its answer, and shows a metric by the name it has now', async () => {
    let now = net;
    figures.net_sales = () => figure(now, 100_00);
    listed = (query) => ({ schema: 1, metrics: query.get('q') === 'nothing' ? [] : [now] });
    show();
    await until(() => text().includes('$100'), 'its figure');
    type('nothing');
    await until(() => text().includes('No metrics match.'), 'that there is none');
    now = { ...net, label: 'Sales after refunds' };
    type('after refunds');
    expect(text()).not.toContain('No metrics match.');
    await until(() => text().includes('Sales after refunds') && text().includes('$100'), 'its name and figure');
    expect(row('Net sales')).toBeUndefined();
});

it('says when there is nothing to pick, and offers a socio only to who has one', async () => {
    listed = () => ({ schema: 1, metrics: [] });
    const opened = vi.fn();
    window.addEventListener(OPEN_ASK, opened);
    show();
    await until(() => text().includes('No metrics you can use yet'), 'the empty list');
    act(() => button('Ask a socio').click());
    await until(() => opened.mock.calls.length > 0, 'the panel');
    window.removeEventListener(OPEN_ASK, opened);
    show({}, [{ id: 'd1', spaceIds: [], archivedAt: 1 }]);
    expect(text()).toContain('No metrics you can use yet');
    expect(button('Ask a socio')).toBeUndefined();
    expect(text()).not.toContain('socio');
});

it('says when the list can’t load, and tries again', async () => {
    listed = () => Response.json({ error: 'Down.' }, { status: 500 });
    show();
    await until(() => !!document.querySelector('[role="alert"]'), 'the failure');
    listed = () => ({ schema: 1, metrics: [net] });
    act(() => button('Try again').click());
    await until(() => !!row('Net sales'), 'the list');
});

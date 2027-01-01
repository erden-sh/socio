// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ExplainedRead, ExplainedRow } from '@socio/shared/dashboards/explain';

import { ExplainRows } from '../src/modules/dashboards/ExplainRows';

// The rows a figure is made of, under it: read once, shown a page at a time.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const usd = { unit: 'money', currency: 'USD', minorUnits: true } as const;
const field = (name: string, kind: string) => ({ field: name, label: name, kind, fallback: 'text', settings: {} });
const net = {
    ...{ metric: 'net', label: 'Net sales', kind: 'flow', unit: usd, value: 125_050 },
    arithmetic: { sub: ['charges', 'refunds'] },
    measures: ['charges', 'refunds'].map((name) => ({ name, op: 'sum', value: 0, unit: usd, rows: 1 })),
} as unknown as ExplainedRead;
const row = (values: ExplainedRow['values'], brings: ExplainedRow['brings']): ExplainedRow => ({
    ...{ values, brings },
    counted: Object.values(brings).some((one) => one !== null),
});
const listed = (rows: ExplainedRow[], more: object = {}) => ({
    ...{ status: 'ok', title: field('customer', 'text'), key: [field('id', 'text')], rows },
    ...{ dates: [field('paid_on', 'datetime')], truncated: false, timeZone: 'America/New_York', at: 1 },
    ...{ total: { rows: rows.length, counted: rows.length }, ...more },
});
const TWO = [
    row({ customer: 'Ada', paid_on: '2025-11-03T02:00:00Z' }, { refunds: '25000' }),
    row({ id: 'p2', paid_on: '2025-11-02T12:00:00Z' }, { charges: '150050' }),
];

let host: HTMLDivElement;
let root: Root;
let asked: Array<{ path: string; body: unknown; signal: AbortSignal }>;
let answer: () => unknown;
const stale = vi.fn();
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    asked = [];
    stale.mockReset();
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
        asked.push({ path, body: JSON.parse(init.body as string), signal: init.signal! });
        return Response.json({ schema: 1, version: 3, answer: await answer() });
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});
async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${host.textContent}`);
}
/** The list anew, as when its tab is opened. */
const start = (read = net, ofTwo = false, open = true, lacking?: string[]) => {
    const body = { block: 'total', metric: 'net', params: { region: 'north' } };
    if (open) {
        act(() => root.render(null));
    }
    act(() =>
        root.render(
            <ExplainRows
                asked={{
                    path: '/dashboards/db1/explain',
                    open,
                    body,
                    version: 3,
                    onStale: stale,
                    onTooLongAgo: () => {},
                    onRefused: () => {},
                }}
                read={read}
                at={0}
                ofTwo={ofTwo}
                lacking={lacking}
            />,
        ),
    );
};
const show = async (read = net, ofTwo = false) => {
    start(read, ofTwo);
    await until(() => !host.querySelector('[aria-busy]'), 'the rows');
};
const cells = () =>
    [...host.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((cell) => cell.textContent));
const says = () => host.querySelector('.explain-rows > p')?.textContent;

it('names each row, says its day and amount, and that together they are the figure', async () => {
    answer = () => listed(TWO);
    await show();
    expect(asked).toMatchObject([
        {
            path: '/api/dashboards/db1/explain/rows',
            body: { block: 'total', metric: 'net', params: { region: 'north' }, read: 0 },
        },
    ]);
    // The day in the dashboard's time zone, where the figure counts it. A row without a title has its key.
    expect(cells()).toEqual([
        ['AdaNov 2, 2025', '-$250.00'],
        ['p2Nov 2, 2025', '$1,500.50'],
    ]);
    expect(host.querySelectorAll('tbody .explain-key')).toHaveLength(1);
    expect(says()).toBe('All 2 rows add up to $1,250.50.');
    expect(stale).not.toHaveBeenCalled();
    const { violations } = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((one) => one.id)).toEqual([]);
});

it('stops reading them when they are left', async () => {
    let finish: (value: unknown) => void = () => {};
    answer = () => new Promise((resolve) => (finish = resolve));
    start();
    await until(() => asked.length === 1, 'the request');
    expect(asked[0]!.signal.aborted).toBe(false);
    act(() => root.render(null));
    expect(asked[0]!.signal.aborted).toBe(true);
    await act(async () => finish(listed(TWO)));
    expect(host.textContent).toBe('');
});

it('stops reading them as soon as the panel closes, while it still slides away', async () => {
    answer = () => new Promise(() => {});
    start();
    await until(() => asked.length === 1, 'the request');
    start(net, false, false);
    expect(asked[0]!.signal.aborted).toBe(true);
    // Rows that are there stay until it is gone.
    answer = () => listed(TWO);
    await show();
    start(net, false, false);
    expect(cells()).toHaveLength(2);
    expect(asked).toHaveLength(2);
});

it('shows which rows have no amount, and claims a sum only of the others', async () => {
    answer = () => listed([...TWO, row({ customer: 'Bob' }, { charges: null })]);
    await show();
    expect(cells()[2]).toEqual(['Bob', 'No amount']);
    expect(says()).toBe('The 2 rows with an amount add up to $1,250.50. 1 more has no amount.');
    // Over the list, where it is seen without scrolling.
    expect(host.querySelector('.explain-rows')!.firstElementChild!.textContent).toBe(says());
    await show({ ...net, value: 125_051 });
    expect(says()).toBe('All 3 rows. 1 row has no amount.');
    answer = () => listed(TWO, { truncated: true, total: { rows: 1_240, counted: 1_237 } });
    await show();
    expect(says()).toBe('The first 2 of 1,240 rows. 3 rows have no amount.');
});

it('asks for only the rows without an amount, and says how many there are', async () => {
    const without = [row({ customer: 'Bob' }, { charges: null }), row({ customer: 'Cy' }, { refunds: null })];
    answer = () => listed(without, { total: { rows: 2, counted: 0 } });
    start(net, false, true, ['charges', 'refunds']);
    await until(() => !host.querySelector('[aria-busy]'), 'the rows');
    expect(asked[0]!.body).toMatchObject({ block: 'total', lacking: ['charges', 'refunds'], read: 0 });
    expect(says()).toBe('2 rows have no amount.');
    expect(cells().map(([, amount]) => amount)).toEqual(['Charges: no amount', 'Refunds: no amount']);
    // One that holds one of its amounts and not the other is one of them: it says which.
    answer = () =>
        listed([row({ customer: 'Dee' }, { charges: '500', refunds: null })], { total: { rows: 1, counted: 1 } });
    start(net, false, true, ['charges', 'refunds']);
    await until(() => asked.length === 2 && !host.querySelector('[aria-busy]'), 'the row with one of two');
    expect(says()).toBe('1 row has no amount.');
    expect(cells()[0]![1]).toMatch(/^Charges .*Refunds: no amount$/);
    answer = () => listed(without, { truncated: true, total: { rows: 1_240, counted: 0 } });
    start(net, false, true, ['charges', 'refunds']);
    await until(() => asked.length === 3 && !host.querySelector('[aria-busy]'), 'the first of many');
    expect(says()).toBe('The first 2 of 1,240 rows.');
});

it('claims no sum when the rows don’t give the figure, or aren’t all of them', async () => {
    answer = () => listed(TWO);
    await show({ ...net, value: 125_051 });
    expect(says()).toBe('All 2 rows.');
    answer = () => listed(TWO, { truncated: true, total: { rows: 12_400, counted: 12_400 } });
    await show();
    expect(says()).toBe('The first 2 of 12,400 rows.');
    answer = () => listed(TWO, { truncated: true, total: undefined });
    await show();
    expect(says()).toBe('The first 2 rows.');
});

it('says how many of the rows are on the page, not how many were read', async () => {
    const many = Array.from({ length: 120 }, (_, i) => row({ customer: `Customer ${i}` }, {}));
    answer = () => listed(many, { truncated: true, total: { rows: 12_400, counted: 12_400 } });
    await show();
    expect([cells().length, says()]).toEqual([50, 'The first 50 of 12,400 rows.']);
    const more = () => act(async () => host.querySelector<HTMLButtonElement>('.explain-more')!.click());
    await more();
    expect([cells().length, says()]).toEqual([100, 'The first 100 of 12,400 rows.']);
    await more();
    expect([cells().length, says()]).toEqual([120, 'The first 120 of 12,400 rows.']);
    // Sorted by a date, the same; and of those with an amount while no other is on the page.
    const level = { truncated: true, oldestFirst: true, dates: [{ ...field('ordered_on', 'date'), label: 'Ordered' }] };
    const some = many.map((one, i) => ({ ...one, counted: i < 70, brings: { charges: i < 70 ? '1' : null } }));
    answer = () => listed(some, { ...level, total: { rows: 600, counted: 600 } });
    await show();
    expect(says()).toBe('The 50 oldest of 600 rows, by Ordered.');
    answer = () => listed(some, { ...level, total: { rows: 600, counted: 70 } });
    await show();
    expect(says()).toBe('The 50 oldest of 70 rows with an amount, by Ordered.');
    await more();
    expect(says()).toBe('The first 100 of 600 rows. 530 rows have no amount.');
});

it('names a row by its person or its file, as the table does', async () => {
    const rows = [row({ customer: 'f1' }, { charges: '1' })];
    answer = () => listed(rows, { title: field('customer', 'file'), files: { f1: { name: 'invoice.pdf' } } });
    await show();
    expect(cells()[0]![0]).toBe('invoice.pdf');
    answer = () => listed(rows, { title: field('customer', 'person'), users: { f1: { name: 'Ada' } } });
    await show();
    expect(cells()[0]![0]).toBe('Ada');
});

it('only names the rows of a count', async () => {
    const orders = { name: 'orders', op: 'count', unit: { unit: 'number' } };
    const rows = [row({ customer: 'Ada' }, { orders: '1' }), row({}, { orders: '1' })];
    answer = () => listed(rows, { key: [], dates: [] });
    await show({ ...net, arithmetic: 'orders', measures: [orders] } as unknown as ExplainedRead);
    expect(cells()).toEqual([['Ada'], ['No name']]);
    expect(says()).toBe('All 2 rows.');
});

it('shows 50 at a time without asking again, and goes on at the first new one', async () => {
    answer = () => listed(Array.from({ length: 120 }, (_, i) => row({ customer: `c${i}` }, { charges: '1' })));
    await show();
    const more = () => host.querySelector<HTMLButtonElement>('button');
    expect([cells().length, more()!.textContent]).toEqual([50, 'Show 50 more']);
    await act(async () => more()!.click());
    expect([cells().length, more()!.textContent]).toEqual([100, 'Show 20 more']);
    expect(document.activeElement!.textContent).toContain('c50');
    await act(async () => more()!.click());
    expect([cells().length, more()]).toEqual([120, null]);
    expect(document.activeElement!.textContent).toContain('c100');
    expect(asked).toHaveLength(1);
    // Each of a ratio's lists starts short.
    await show(net, true);
    expect([cells().length, more()!.textContent]).toEqual([10, 'Show 50 more']);
    await act(async () => more()!.click());
    expect(cells()).toHaveLength(60);
});

it('says there are too many rows, which asking again won’t change, and lets anything else be tried again', async () => {
    for (const code of ['dataspace.query_timeout', 'dataspace.analytics_query_timeout']) {
        answer = () => ({ status: 'error', code });
        await show();
        expect(host.textContent).toBe('There are too many rows to list for these dates. Choose a shorter period.');
    }
    answer = () => ({ status: 'error', code: 'dataspace.analytics_busy' });
    await show();
    expect(host.querySelector('[role="alert"]')!.textContent).not.toContain('too many rows to list');
    answer = () => listed(TWO);
    await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    await until(() => says() === 'All 2 rows add up to $1,250.50.', 'the rows');
});

it('names the date a level’s rows go by, how many there are, and who each is about, under headings', async () => {
    const open = {
        ...net,
        arithmetic: 'open',
        measures: [{ name: 'open', op: 'count', value: 2, unit: { unit: 'count' }, rows: 2 }],
    };
    const level = { ...open, unit: { unit: 'count' }, value: 2 } as unknown as ExplainedRead;
    const one = (id: string, client: string | null, ordered_on: string) =>
        row({ id, client, ordered_on }, { open: '1' });
    const rows = [one('o1', 'Ada', '2025-11-05'), one('o2', null, '2025-11-12')];
    const dates = [{ ...field('ordered_on', 'date'), label: 'Ordered' }];
    const of = (more: object = {}) =>
        listed(rows, { title: undefined, about: field('client', 'text'), dates, oldestFirst: true, ...more });
    const said = async (more?: object) => {
        answer = () => of(more);
        start(level);
        await until(() => !!host.querySelector('tbody tr'), 'the rows');
        return host.querySelector('.explain-rows > p')!.textContent;
    };
    expect(await said()).toBe('All 2 rows, oldest first by Ordered.');
    // A column without a name of its own is written as words.
    expect(host.querySelector('thead')!.textContent).toBe('IdClient · Ordered');
    expect([...host.querySelectorAll('tbody th')].map((cell) => cell.textContent)).toEqual([
        'o1Ada · Nov 5, 2025',
        'o2Nov 12, 2025',
    ]);
    const { violations } = await axe.run(host, { rules: { region: { enabled: false } } });
    expect(violations.map(({ id }) => id)).toEqual([]);
    expect(await said({ truncated: true, total: { rows: 1_240, counted: 1_240 } })).toBe(
        'The 2 oldest of 1,240 rows, by Ordered.',
    );
    // Without who or when, neither is said, nor a heading for them.
    expect(await said({ about: undefined, dates: [], oldestFirst: undefined })).toBe('All 2 rows.');
    expect(host.querySelector('thead')!.textContent).toBe('Id');
});

it('names a row by its number as it is stored, whether or not a status stands beside it', async () => {
    const number = { ...field('order_number', 'number'), label: 'Order number', settings: { decimals: 0 } };
    const rows = [1042.1, 1042.2].map((order_number) => row({ order_number, status: 'open' }, { charges: '1' }));
    for (const also of [undefined, field('status', 'text')]) {
        answer = () => listed(rows, { title: number, numbered: true, also, dates: [] });
        await show();
        const beside = also ? 'open' : '';
        expect([...host.querySelectorAll('tbody th')].map((cell) => cell.textContent)).toEqual([
            `Order number 1042.1${beside}`,
            `Order number 1042.2${beside}`,
        ]);
    }
});

it('never calls rows the oldest where one without an amount, however old, comes after them', async () => {
    const one = (id: string, ordered_on: string, amount: string | null) => row({ id, ordered_on }, { charges: amount });
    // The first of November has no amount, so it comes last.
    const rows = [one('o2', '2025-11-02', '100'), one('o3', '2025-11-03', '200'), one('o1', '2025-11-01', null)];
    const level = {
        title: undefined,
        dates: [{ ...field('ordered_on', 'date'), label: 'Ordered' }],
        oldestFirst: true,
    };
    const says = () => host.querySelector('.explain-rows > p')!.textContent;
    const said = async (some: typeof rows, more: object) => {
        answer = () => listed(some, { ...level, ...more });
        await show();
        return says();
    };
    const total = { rows: 3, counted: 2 };
    expect(await said(rows, { total })).toBe(
        'All 3 rows, oldest first by Ordered. The one without an amount is at the end.',
    );
    // Of those with an amount, the ones given are the oldest.
    const truncated = true;
    expect(await said(rows.slice(0, 2), { truncated, total: { rows: 9, counted: 7 } })).toBe(
        'The 2 oldest of 7 rows with an amount, by Ordered.',
    );
    // Given some without one as well, they are the oldest of nothing.
    expect(await said(rows, { truncated, total: { rows: 9, counted: 2 } })).toBe(
        'The first 3 of 9 rows. 7 rows have no amount.',
    );
    // The figure they add up to.
    const more = one('o4', '2025-11-04', '124750');
    expect(await said([rows[0]!, rows[1]!, more, rows[2]!], { total: { rows: 4, counted: 3 } })).toBe(
        'The 3 rows with an amount add up to $1,250.50, oldest first by Ordered. The one without an amount is at the end.',
    );
});

it('says of a list of only the rows without an amount what they go by, and nothing of any others', async () => {
    const dates = [{ ...field('ordered_on', 'date'), label: 'Ordered' }];
    const one = (day: string) => row({ customer: 'Ada', ordered_on: `2025-11-0${day}` }, { charges: null });
    const level = { dates, oldestFirst: true };
    const said = async (more: object) => {
        answer = () => listed([one('1'), one('2')], { ...level, ...more });
        start(net, false, true, ['charges']);
        await until(() => !!host.querySelector('tbody tr'), 'the rows');
        return host.querySelector('.explain-rows > p')!.textContent;
    };
    expect(await said({ total: { rows: 2, counted: 0 } })).toBe('2 rows have no amount. Oldest first by Ordered.');
    expect(await said({ truncated: true, total: { rows: 9, counted: 0 } })).toBe('The 2 oldest of 9 rows, by Ordered.');
    expect(await said({ total: { rows: 2, counted: 0 }, oldestFirst: undefined })).toBe('2 rows have no amount.');
});

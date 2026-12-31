// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import type { DashboardResponse } from '@socio/shared/dashboards/api';
import type { AddedBlock, WrittenDashboard } from '@socio/shared/dashboards/metric-block';

import { ShowMetric } from '../src/modules/dashboards/ShowMetric';

import { choices, drawn, net, range, run, written } from './helpers/add-block';

// How to show a metric that was picked: the choices that make sense for it, and
// what each will look like, before anything is saved.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

let host: HTMLDivElement;
let root: Root;
let previews: Array<{ definition: WrittenDashboard; params: object }>;
let offered: object;
let rows: number;
/** What the next preview answers instead. */
let failing: Response | undefined;
/** What the blocks of a preview answer instead. */
let answering: (blocks: ReturnType<typeof run>['blocks']) => object;
let added: AddedBlock[];
/** How another metric may be shown, once its answer comes. */
let others: Promise<object>;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    [previews, added, offered, rows, failing] = [[], [], choices, 2, undefined];
    answering = (blocks) => blocks;
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
        if (url.startsWith('/api/metrics/orders/choices')) {
            return Response.json({ schema: 1, choices: await others });
        }
        if (url.startsWith('/api/metrics/net/choices')) {
            expect(url).toContain('version=3');
            return Response.json({ schema: 1, choices: offered });
        }
        const body = JSON.parse(init.body as string);
        previews.push(body);
        const failed = failing;
        failing = undefined;
        const answer = run(body.definition, rows);
        const blocks = answering(answer.blocks);
        return failed ?? Response.json({ ...answer, blocks, definition: drawn(body.definition) });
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

const text = () => host.textContent ?? '';
async function until(check: () => unknown, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${text()}`);
}
const button = (label: string) => [...host.querySelectorAll('button')].find((one) => one.textContent === label);
const labels = () => [...host.querySelectorAll('fieldset label')].map((one) => one.textContent);
const choose = (label: string) =>
    act(() =>
        [...host.querySelectorAll('label')]
            .find((one) => one.textContent === label)!
            .querySelector('input')!
            .click(),
    );
async function show(definition = written(range), status: 'draft' | 'published' = 'draft') {
    draw(net, definition, status);
    await until(() => text().includes('Preview ready.'), 'the preview');
}
const draw = (metric = net, definition = written(range), status = 'draft') =>
    act(() =>
        root.render(
            <MemoryRouter>
                <ShowMetric
                    dashboard={{ status, definition } as unknown as DashboardResponse['dashboard']}
                    metric={metric}
                    version={3}
                    range="previous_month"
                    timeZone="UTC"
                    busy={false}
                    onChoose={() => undefined}
                    onAdd={(block) => added.push(block(definition))}
                />
            </MemoryRouter>,
        ),
    );

it('previews each choice alone over the page’s dates, once, and gives the one chosen', async () => {
    // The dashboard opens on the year to date, and a chart's step goes by its length so far: by month in December.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 15, 15) });
    onTestFinished(() => void vi.useRealTimers());
    await show();
    expect(labels()).toEqual(['One figure', 'Over time', 'Split by Region']);
    expect(Object.keys(previews[0]!.definition.blocks)).toEqual(['net']);
    expect(previews[0]!.params).toEqual({ range: 'previous_month' });
    choose('Over time');
    await until(() => text().includes('Net sales by month') && text().includes('Preview ready.'), 'the chart');
    choose('Split by Region');
    await until(() => text().includes('Region 1'), 'the table');
    choose('One figure');
    choose('Split by Region');
    expect(previews).toHaveLength(3);
    const { violations } = await axe.run(host, { rules: { region: { enabled: false } } });
    expect(violations.map(({ id }) => id)).toEqual([]);
    act(() => button('Add to dashboard')!.click());
    expect(added).toHaveLength(1);
    // What was looked at is what is added.
    expect(added[0]!.ok && added[0]!.definition.blocks.net).toEqual(previews[2]!.definition.blocks.net);
});

it('leads to the metric’s own page beside the one where something is chosen', async () => {
    await show();
    const link = host.querySelector('a[href="/metrics/net"]')!;
    expect(link.textContent).toBe('About Net sales (opens in a new tab)');
    expect(link.getAttribute('target')).toBe('_blank');
});

it('offers a level neither time nor the dashboard’s dates, and says so', async () => {
    offered = { ...choices, kind: 'balance', dates: 'none', overTime: false };
    await show();
    expect(labels()).toEqual(['One figure', 'Split by Region']);
    expect(text()).toContain('Always shows how much there is now');
    expect(previews[0]!.definition.blocks.net).toMatchObject({ query: { metric: 'net' } });
    expect(JSON.stringify(previews[0]!.definition.blocks)).not.toContain('window');
});

it('says before the button what else the block changes', async () => {
    await show();
    expect(host.querySelector('.add-block-notice')).toBeNull();
    const notice = async (definition: WrittenDashboard, status: 'draft' | 'published') => {
        await show(definition, status);
        return host.querySelector('.add-block-notice')!.textContent;
    };
    const gets = 'This gives the dashboard a date range, the last 90 days. Blocks already on it keep their own dates. ';
    const seen = 'Everyone who can open it sees the new block right away.';
    expect(await notice(written(), 'draft')).toBe(gets);
    expect(await notice(written(), 'published')).toBe(gets + seen);
    expect(await notice(written(range), 'published')).toBe(seen);
    expect(button('Add and publish')).toBeDefined();
});

it.each(['51 rows', 'more than are read', 'too many to sort'])('adds no table nobody reads: %s', async (how) => {
    await show();
    rows = how === '51 rows' ? 51 : 2;
    answering = (blocks) =>
        how === 'too many to sort'
            ? { net: { status: 'error', code: 'dashboards.too_many_to_sort', message: 'Too many.' } }
            : { net: { ...blocks.net!, result: { ...blocks.net!.result, truncated: how === 'more than are read' } } };
    choose('Split by Region');
    await until(() => text().includes('more than 50 rows'), 'the refusal');
    const blocked = button('Add to dashboard')!;
    expect(blocked.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(blocked.getAttribute('aria-describedby')!)?.textContent).toContain('50 rows');
    act(() => blocked.click());
    expect(added).toEqual([]);
});

it('says when a preview fails, tries again, and lets the block be added all the same', async () => {
    failing = Response.json({ error: 'Down.' }, { status: 500 });
    await show();
    act(() => button('Add to dashboard')!.click());
    expect(added).toHaveLength(1);
    act(() => button('Try again')!.click());
    await until(() => text().includes('$123'), 'the figure');
});

it('starts anew for another metric: nothing chosen for one is added of another', async () => {
    let answer!: (choices: object) => void;
    others = new Promise((resolve) => (answer = resolve));
    await show();
    choose('Split by Region');
    await until(() => text().includes('Region 1'), 'the table');
    draw({ ...net, metric: 'orders', label: 'Orders' });
    // How this one may be shown isn't known yet, so there is nothing to choose or to add.
    expect(labels()).toEqual([]);
    expect(button('Add to dashboard')).toBeUndefined();
    await act(async () => answer({ ...choices, metric: 'orders', label: 'Orders', splits: [] }));
    await until(() => text().includes('Preview ready.'), 'its preview');
    expect(labels()).toEqual(['One figure', 'Over time']);
    expect(host.querySelector<HTMLInputElement>('input:checked')!.closest('label')!.textContent).toBe('One figure');
    act(() => button('Add to dashboard')!.click());
    expect(added.map((one) => one.ok && one.block)).toEqual(['orders']);
});

it('tries a block again whose data couldn’t be read just now', async () => {
    const busy = { status: 'error', code: 'dataspace.analytics_busy', message: 'Busy.' };
    const blocks = { net: { type: 'tiles', title: 'Net sales', query: {}, tiles: [{ measure: 'net' }] } };
    failing = Response.json({
        ...run(written(range)),
        definition: drawn(written({ ...range, layout: { rows: [{ blocks: ['net'] }] }, blocks })),
        blocks: { net: busy },
    });
    await show();
    expect(text()).not.toContain('$123');
    act(() => button('Try again')!.click());
    await until(() => text().includes('$123'), 'the figure');
    expect(previews).toHaveLength(2);
});

it('says when the dashboard has no room', async () => {
    const blocks = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`b${i}`, { type: 'text' }]));
    act(() =>
        root.render(
            <MemoryRouter>
                <ShowMetric
                    dashboard={
                        {
                            status: 'draft',
                            definition: written({ blocks }),
                        } as unknown as DashboardResponse['dashboard']
                    }
                    metric={net}
                    version={3}
                    range="ytd"
                    timeZone="UTC"
                    busy={false}
                    onChoose={() => undefined}
                    onAdd={() => undefined}
                />
            </MemoryRouter>,
        ),
    );
    await until(() => text().includes('This dashboard is full.'), 'the reason');
    expect(previews).toEqual([]);
});

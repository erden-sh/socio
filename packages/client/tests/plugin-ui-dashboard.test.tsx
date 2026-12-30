// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { Dashboard, type DashboardRunner } from '@socio/plugin-ui/blocks';
import { salesDashboard, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import { westByCategory } from '@socio/shared/dashboards/fixtures';

// `Dashboard` (CB-452, step 15d): the workspace's dashboard blocks, run
// by a plugin page through `queryHost` by default, or by any `run`.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

/**
 * An example plugin page: a dashboard over the datasets its manifest
 * binds, read as the person viewing it (`bridge.query: true`). This is
 * all a plugin writes; the host runs the query on the person's session.
 */
function SalesPage({ channel }: { channel: string }) {
    return <Dashboard definition={salesDashboard} params={{ channel }} />;
}

const PARENT = 'https://workspace.example';
let posted: Array<{ id: string; body: Record<string, unknown> }>;
let parent: { postMessage: (message: unknown, target: string) => void };
let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    posted = [];
    parent = {
        postMessage: (message, target) => {
            expect(target).toBe(PARENT);
            const { id, body } = message as { id: string; body: Record<string, unknown> };
            posted.push({ id, body });
        },
    };
    Object.defineProperty(window, 'parent', { value: parent, configurable: true });
    const meta = document.createElement('meta');
    meta.name = 'socio-parent';
    meta.content = PARENT;
    document.head.append(meta);
    host = document.createElement('div');
    document.body.append(host);
});

afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    host.remove();
    document.head.innerHTML = '';
    Reflect.deleteProperty(window, 'parent');
});

const render = (node: React.ReactNode) => {
    root ??= createRoot(host);
    act(() => root!.render(<main>{node}</main>));
};
async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${host.textContent}`);
}
/** The host's answer to a query, as the workspace page posts it. */
const answer = (id: string, data: { result: unknown } | { status: number; code: string; error: string }) =>
    act(() => {
        window.dispatchEvent(
            new MessageEvent('message', {
                data: { v: 1, source: 'socio-host', type: 'result' in data ? 'result' : 'error', id, ...data },
                origin: PARENT,
                source: parent as unknown as Window,
            }),
        );
    });
const block = (name: string) => host.querySelector(`[data-block="${name}"]`);
const slot = (name: string) => host.querySelector(`[data-slot="${name}"]`);

it('runs an example plugin page’s dashboard through queryHost, and a row’s detail too', async () => {
    render(<SalesPage channel="online" />);
    await until(() => posted.length === 1, 'the run');
    expect(posted[0]!.body).toEqual({ kind: 'dashboard', definition: salesDashboard, params: { channel: 'online' } });
    // Loading until the host answers.
    expect(block('kpis')!.querySelector('[aria-busy="true"]')).not.toBeNull();
    const { version: _version, ...inline } = salesRun;
    answer(posted[0]!.id, { result: inline });
    await until(() => block('by_region')!.textContent!.includes('West'), 'the table');
    expect(block('kpis')!.querySelector('[aria-busy="true"]')).toBeNull();

    // A row's detail: the same definition, the row's key and the settings the totals ran with.
    const toggle = block('by_region')!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    act(() => toggle.click());
    await until(() => posted.length === 2, 'the detail');
    expect(posted[1]!.body).toMatchObject({
        kind: 'detail',
        definition: salesDashboard,
        block: 'by_region',
        params: salesRun.params,
    });
    expect(typeof posted[1]!.body.row).toBe('string');
    // This workspace didn't say that it takes the moment: an older one refuses what it doesn't know.
    expect(posted[1]!.body).not.toHaveProperty('at');
    answer(posted[1]!.id, { result: { schema: 1, answer: { status: 'ok', result: westByCategory } } });
    await until(() => block('by_region')!.querySelectorAll('tr').length > 6, 'the detail rows');

    // New settings run again; only the latest run is drawn, once it answers for them.
    render(<SalesPage channel="in_store" />);
    await until(() => posted.length === 3, 'the second run');
    expect(posted[2]!.body).toMatchObject({ kind: 'dashboard', params: { channel: 'in_store' } });
    expect(block('kpis')!.querySelector('[aria-busy="true"]')).not.toBeNull();
    answer(posted[2]!.id, { result: { ...inline, params: { ...inline.params, channel: 'in_store' } } });
    await until(() => !block('kpis')!.querySelector('[aria-busy="true"]'), 'the second run drawn');
    expect(slot('dashboard-failed')).toBeNull();
});

it('opens a row as of when its table was read, and reads one from too long ago again first', async () => {
    const { version: _version, ...inline } = salesRun;
    const table = () => host.querySelectorAll('[data-block="by_region"] tr').length;
    const asked = () => posted.map(({ body }) => [body.kind, body.at]);
    const later = inline.at + 8 * 86_400_000;
    render(<SalesPage channel="online" />);
    await until(() => posted.length === 1, 'the run');
    answer(posted[0]!.id, { result: { ...inline, rowsAsRead: true } });
    await until(() => block('by_region')!.textContent!.includes('West'), 'the table');
    act(() => block('by_region')!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click());
    await until(() => posted.length === 2, 'the detail');
    answer(posted[1]!.id, { status: 409, code: 'dashboards.drawn_too_long_ago', error: 'Too long ago.' });
    await until(() => posted.length === 3, 'the table read again');
    // A message is always a copy of what was sent.
    answer(posted[2]!.id, { result: structuredClone({ ...inline, at: later, rowsAsRead: true }) });
    await until(() => posted.length === 4, 'the row asked for again');
    expect(asked()).toEqual([
        ['dashboard', undefined],
        ['detail', inline.at],
        ['dashboard', undefined],
        ['detail', later],
    ]);
    const before = table();
    answer(posted[3]!.id, { result: { schema: 1, answer: { status: 'ok', result: westByCategory } } });
    await until(() => table() > before, 'the detail rows');

    // Any other refusal reads nothing again.
    act(() => block('by_region')!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click());
    await until(() => posted.length === 5, 'another row');
    answer(posted[4]!.id, { status: 404, code: 'dashboards.row_not_found', error: 'Gone.' });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(posted).toHaveLength(5);
});

it('leaves settings chosen since alone when an older row turns out to be too old', async () => {
    const { version: _version, ...inline } = salesRun;
    render(<SalesPage channel="online" />);
    await until(() => posted.length === 1, 'the run');
    answer(posted[0]!.id, { result: { ...inline, rowsAsRead: true } });
    await until(() => block('by_region')!.textContent!.includes('West'), 'the table');
    act(() => block('by_region')!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click());
    await until(() => posted.length === 2, 'the detail');
    render(<SalesPage channel="in_store" />);
    await until(() => posted.length === 3, 'the run of the other setting');
    answer(posted[1]!.id, { status: 409, code: 'dashboards.drawn_too_long_ago', error: 'Too long ago.' });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(posted).toHaveLength(3);
});

it('draws a dashboard over metrics as the server filled it in', async () => {
    const written = {
        ...salesDashboard,
        metrics: { gross_sales: { version: 1 } },
        blocks: {
            ...salesDashboard.blocks,
            kpis: {
                type: 'tiles',
                title: 'Totals',
                query: { metric: 'gross_sales', window: 'this_month' },
                tiles: [{ measure: 'gross_sales' }],
            },
        },
    };
    render(<Dashboard definition={written} params={{ channel: 'online' }} />);
    await until(() => posted.length === 1, 'the run');
    expect(posted[0]!.body).toMatchObject({ kind: 'dashboard', definition: written });
    // There is nothing to draw yet: it waits, and doesn't say it can't be read.
    expect(host.textContent).not.toContain('can’t be read');
    answer(posted[0]!.id, { status: 0, code: 'bridge.query_failed', error: 'The query didn’t reach the workspace.' });
    await until(() => host.textContent!.includes('didn’t reach the workspace'), 'the failure');
    act(() => host.querySelector('button')!.click());
    await until(() => posted.length === 2, 'the retry');
    const { version: _version, ...inline } = salesRun;
    const params = { ...inline.params, channel: 'online' };
    answer(posted[1]!.id, { result: { ...inline, params, definition: salesDashboard } });
    await until(() => !!block('by_region')?.textContent!.includes('West'), 'the table');
    // Other settings: the blocks stay in place while they load, and it asks once.
    render(<Dashboard definition={written} params={{ channel: 'in_store' }} />);
    await until(() => posted.length === 3, 'the second run');
    expect(block('kpis')!.querySelector('[aria-busy="true"]')).not.toBeNull();
});

it('draws a dashboard that lists no metrics as one without any', async () => {
    render(<Dashboard definition={{ ...salesDashboard, metrics: {} }} params={{ channel: 'online' }} />);
    await until(() => posted.length === 1, 'the run');
    expect(block('kpis')!.querySelector('[aria-busy="true"]')).not.toBeNull();
    const { version: _version, ...inline } = salesRun;
    answer(posted[0]!.id, { result: inline });
    await until(() => block('by_region')!.textContent!.includes('West'), 'the table');
});

it('never draws figures for other settings than the page asked for', async () => {
    // The server puts a choice the definition doesn't offer back to its default.
    render(<SalesPage channel="retail" />);
    await until(() => posted.length === 1, 'the run');
    const { version: _version, ...inline } = salesRun;
    answer(posted[0]!.id, { result: inline });
    await until(() => !!slot('dashboard-failed'), 'the refusal');
    expect(slot('dashboard-failed')!.textContent).toContain('This dashboard doesn’t take these settings: channel.');
    expect(block('by_region')!.textContent).not.toContain('West');
});

it('takes a window the server writes in its own key order as the one asked for', async () => {
    const period = { last_n: { unit: 'month' as const, count: 3 } };
    render(<Dashboard definition={salesDashboard} params={{ period }} />);
    await until(() => posted.length === 1, 'the run');
    const { version: _version, ...inline } = salesRun;
    answer(posted[0]!.id, {
        result: { ...inline, params: { ...inline.params, period: { last_n: { count: 3, unit: 'month' } } } },
    });
    await until(() => block('by_region')!.textContent!.includes('West'), 'the table');
    expect(slot('dashboard-failed')).toBeNull();
});

it('says a failed run once above a layout of text alone, with a retry', async () => {
    const textOnly = {
        schema: 1,
        title: 'Summary',
        sources: {},
        layout: { rows: [{ blocks: ['summary'] }] },
        blocks: { summary: { type: 'text', title: 'Summary', markdown: 'All quiet.' } },
    };
    render(<Dashboard definition={textOnly} />);
    await until(() => posted.length === 1, 'the run');
    answer(posted[0]!.id, { status: 0, code: 'bridge.query_failed', error: 'The query didn’t reach the workspace.' });
    await until(() => !!slot('dashboard-failed'), 'the failure');
    expect(slot('dashboard-failed')!.textContent).toContain('The query didn’t reach the workspace.');
    const retry = slot('dashboard-failed')!.querySelector('button')!;
    act(() => retry.click());
    await until(() => posted.length === 2, 'the retry');
});

it('shows the host’s refusal on every block, with a retry that asks again', async () => {
    render(<SalesPage channel="online" />);
    await until(() => posted.length === 1, 'the run');
    answer(posted[0]!.id, { status: 404, code: 'dataspace.dataset_not_found', error: 'Dataset not found.' });
    await until(() => host.textContent!.includes('Dataset not found.'), 'the refusal');
    const retry = [...host.querySelectorAll('button')].find((button) => /try again/i.test(button.textContent ?? ''))!;
    act(() => retry.click());
    await until(() => posted.length === 2, 'the retry');
});

it('runs through any runner, the workspace’s REST one included, and says when a definition can’t be read', async () => {
    const asked: unknown[] = [];
    const run: DashboardRunner = {
        run: async (request) => {
            asked.push(request);
            return salesRun;
        },
        detail: async () => ({ schema: 1, answer: { status: 'ok', result: westByCategory } }),
    };
    render(<Dashboard definition={salesDashboard} run={run} />);
    await until(() => block('by_region')!.textContent!.includes('West'), 'the table');
    expect(asked).toEqual([{}]);
    expect(posted).toEqual([]);

    render(<Dashboard definition={{ schema: 99 }} run={run} />);
    await until(() => /newer version/.test(host.textContent!), 'the refusal');
    expect(host.textContent).toContain('newer version of Socio');
});

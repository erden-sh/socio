// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, afterEach, beforeEach, expect, it, vi } from 'vitest';

import { DASHBOARD_ROUTE_CODES, type DashboardResponse, type DashboardRunResponse } from '@socio/shared/dashboards/api';
import { formatDays } from '@socio/shared/dashboards/blocks';
import type { DashboardExplainResponse, ExplainedFigure, ExplainedRecorded } from '@socio/shared/dashboards/explain';
import type { WorkspaceState } from '@socio/shared/types';

import { refreshShown } from '../src/lib/change-channel';
import { DashboardPage } from '../src/modules/dashboards/DashboardPage';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// "How it's worked out": the button in a card's corner and its panel. Nothing
// is asked before it opens, and nothing goes on once it closes.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const usd = { unit: 'money', currency: 'USD', minorUnits: true } as const;
const info = (label: string) => ({
    ...{ version: 1, label, meaning: `What ${label} means.`, ownerUserId: 'u-bob', reads: true },
    unit: { ...usd, basis: 'collected' as const },
});
const tiles = (metric: string) => ({
    ...{ type: 'tiles', title: `Tile ${metric}`, query: { source: 's', measures: [{ name: metric, op: 'count' }] } },
    tiles: [{ measure: metric, label: metric === 'net' ? 'Net sales' : 'Rows' }],
});
const table = {
    ...{ type: 'table', title: 'By region', label: { column: 'region', label: 'Region' } },
    query: { source: 's', groupBy: ['region'], measures: ['net', 'fees'].map((name) => ({ name, op: 'count' })) },
    columns: ['net', 'fees'].map((column) => ({ column, label: column })),
};
const dashboard = (metrics: boolean, version = 3): DashboardResponse => ({
    schema: 1,
    dashboard: {
        ...{
            id: 'db1',
            title: 'Acme',
            spaceId: null,
            ownerUserId: 'u-ada',
            status: 'published',
            version,
            updatedAt: 1,
        },
        ...{ canEdit: false, canPublish: false },
        definition: {
            ...{ schema: 1, title: 'Acme', sources: { s: { dataset: 'd1', table: 'payments' } } },
            layout: { rows: [{ blocks: ['total', 'plain'] }, { blocks: ['regions'] }] },
            blocks: { total: tiles('net'), plain: tiles('rows'), regions: table },
        },
        ...(metrics
            ? {
                  metrics: {
                      names: { net: info('Net sales'), fees: info('Fees') },
                      blocks: { total: ['net'], regions: ['net', 'fees'] },
                  },
              }
            : {}),
    },
    state: null,
});
const money = (name: string) => ({
    ...{ name, label: name, role: 'measure', kind: 'currency', currency: 'USD', minorUnits: true },
});
const result = (net: number) => ({
    ...{ engine: 'sqlite', columns: [money('net'), money('fees')], rows: [{ values: { net, fees: 5 } }] },
    ...{ totals: { net, fees: 5 }, truncated: false, timeZone: 'UTC', today: '2025-12-01' },
    ...{ sourceRange: { from: null, to: null }, at: 1, cached: false },
});
const run = (net: number, blocks = ['total', 'plain', 'regions']) =>
    ({
        ...{ schema: 1, version: 3, params: { region: 'north' }, timeZone: 'UTC', checks: [], at: 1 },
        blocks: Object.fromEntries(blocks.map((name) => [name, { status: 'ok', result: result(net) }])),
    }) as unknown as DashboardRunResponse;

const definition = {
    schema: 1,
    metric: 'net',
    label: 'Net sales',
    kind: 'flow',
    value: { sub: ['charges', 'refunds'] },
};
const figure = (more: Partial<ExplainedFigure> = {}) =>
    ({
        ...{ status: 'ok', value: 125_050, timeZone: 'UTC', at: 1 },
        range: { from: '2025-11-01', to: '2025-11-30' },
        reads: [
            {
                ...{ metric: 'net', version: 1, label: 'Net sales', meaning: '', ownerUserId: 'u-bob', kind: 'flow' },
                ...{
                    unit: { ...usd, basis: 'collected' },
                    value: 125_050,
                    arithmetic: { sub: ['charges', 'refunds'] },
                },
                measures: [
                    { name: 'charges', op: 'sum', value: 150_050, unit: usd, rows: 2 },
                    { name: 'refunds', op: 'sum', value: 25_000, unit: usd, rows: 1 },
                ],
                data: { dataset: 'd1', name: 'Acme sales', table: 'payments' },
                datedBy: ['paid_on'],
                leftOut: [
                    { label: 'Test orders', rows: 3, value: 300 },
                    { label: 'Old ones', rows: null, value: null },
                ],
                definition,
            },
        ],
        ...more,
    }) as ExplainedFigure;
const explained = (answer: DashboardExplainResponse['answer'], version = 3): DashboardExplainResponse => ({
    schema: 1,
    version,
    metric: { metric: 'net', ...info('Net sales') },
    answer,
});

let host: HTMLDivElement;
let root: Root;
let asked: Array<{ path: string; body: Record<string, unknown>; signal?: AbortSignal | null }>;
/** With what follows their path. */
let addresses: string[];
let server: {
    dashboard: DashboardResponse;
    run: DashboardRunResponse;
    explain: (metric: string) => unknown;
    refresh?: () => unknown;
    newer?: () => unknown;
    /** Its rows; none by default. */
    rows?: () => unknown;
    query?: (read: number) => unknown;
};
const noRows = { status: 'ok', key: [], dates: [], rows: [], total: { rows: 0, counted: 0 }, truncated: false };
const rowsOf = (answer: unknown, version = 3) => ({ schema: 1, version, answer });
/** The version last explained, which its rows are of too. */
let explainedAt = 3;
const lists = () => asked.filter(({ path }) => path.endsWith('/explain/rows'));

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    asked = [];
    addresses = [];
    explainedAt = 3;
    server = { dashboard: dashboard(true), run: run(125_050), explain: () => explained(figure()) };
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        const [path = ''] = url.split('?');
        addresses.push(url);
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        asked.push({ path, body, signal: init?.signal });
        const answer = path.endsWith('/explain')
            ? await Promise.resolve(server.explain(body.metric)).then((given) => {
                  explainedAt = (given as Partial<DashboardExplainResponse>).version ?? explainedAt;
                  return given;
              })
            : path.endsWith('/explain/rows')
              ? (server.rows?.() ?? rowsOf(noRows, explainedAt))
              : path.endsWith('/newer/figure')
                ? await (server.newer?.() ?? { schema: 1 })
                : path.endsWith('/explain/query') && server.query
                  ? ((given) => (given instanceof Response ? given : rowsOf(given, explainedAt)))(
                        server.query(body.read),
                    )
                  : path.endsWith('/run')
                    ? body.blocks
                        ? ((await server.refresh?.()) ?? run(130_000, body.blocks))
                        : await server.run
                    : path.endsWith('/people/lookup')
                      ? {
                            schema: 1,
                            users: Object.fromEntries(
                                Object.entries({ 'u-bob': 'Bob', 'u-ada': 'Ada', 'u-left': 'Eve' }).map(
                                    ([id, name]) => [id, { name, avatar: null, active: id !== 'u-left' }],
                                ),
                            ),
                        }
                      : path === '/api/dashboards/db1'
                        ? server.dashboard
                        : {};
        return answer instanceof Response ? answer : Response.json(answer);
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}
/** `again`: the page as it is, in the shell of another person. */
async function page(another?: string, again?: ReturnType<typeof createMemoryRouter>) {
    const shell = {
        workspace: {
            user: { id: another ?? 'u-ada', name: 'Ada', role: 'member' },
            flags: { on: ['dashboards', 'metrics'] },
            spaces: [],
            dots: [],
        } as unknown as WorkspaceState,
    } as unknown as Shell;
    const router =
        again ??
        createMemoryRouter([{ path: '/dashboards/:id', element: <DashboardPage id="db1" /> }], {
            initialEntries: ['/dashboards/db1'],
        });
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
    await until(() => !!host.querySelector('[data-block="regions"] tbody tr'), 'the figures');
    return router;
}
const buttons = () => [...host.querySelectorAll<HTMLButtonElement>('.block-explain:not(.row-explain *)')];
const panel = () => document.querySelector<HTMLElement>('[data-slot="explain-panel"]');
const explains = () => asked.filter(({ path }) => path.endsWith('/explain'));
const open = async (at = 0) => {
    buttons()[at]!.focus();
    await act(async () => buttons()[at]!.click());
    await until(() => !!panel(), 'the panel');
};
const escape = () =>
    act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

it('has a button on each card over a metric, and none without metrics', async () => {
    await page();
    // Not on the tile that counts rows itself.
    expect(buttons().map((button) => button.getAttribute('aria-label'))).toEqual([
        'How it’s worked out: Net sales',
        'How it’s worked out: By region',
    ]);
    expect(explains()).toEqual([]);
    act(() => root.unmount());
    root = createRoot(host);
    server.dashboard = dashboard(false);
    await page();
    expect(buttons()).toEqual([]);
});

it('opens to the figure and what it means, and gives the focus back', async () => {
    await page();
    await open();
    await until(() => panel()!.textContent!.includes('Owned byBob'), 'the owner');
    expect(explains()[0]!.body).toEqual({ block: 'total', metric: 'net', at: 1, params: { region: 'north' } });
    // Dates are written with thin spaces.
    const text = panel()!.textContent!.replaceAll(/\s/g, ' ');
    expect(panel()!.querySelector('.explain-figure')!.textContent).toBe('$1,251');
    expect(text).toContain('What Net sales means.Collected: what was actually paid, not just ordered or invoiced.');
    expect(text.split('Collected')).toHaveLength(2);
    expect(text).toContain('Nov 1 – 30, 2025');
    expect(text).toContain('What Net sales means.');
    expect(text).not.toContain('This is now');
    expect(panel()!.querySelector('a[href="/metrics/net"]')!.textContent).toBe('About Net sales');
    const { violations } = await axe.run(panel()!, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((one) => one.id)).toEqual([]);
    await escape();
    await until(() => !panel(), 'the panel closed');
    await until(() => document.activeElement === buttons()[0], 'the focus back on its button');
    expect(explains()).toHaveLength(1);
});

it('says since when the dashboard uses this version, only where it used another before', async () => {
    await page();
    await open();
    await until(() => panel()!.textContent!.includes('Owned byBob'), 'the owner');
    expect(panel()!.textContent).not.toContain('has used version');
    await escape();
    await until(() => !panel(), 'the panel closed');
    const { explain } = server;
    server.explain = (metric) => {
        const answer = explain(metric) as DashboardExplainResponse;
        return { ...answer, metric: { ...answer.metric!, version: 3, since: '2026-12-30' } };
    };
    await open();
    const said = 'This dashboard has used version 3 since Dec 30, 2026.';
    await until(() => panel()!.textContent!.includes(said), 'since when');
});

it('tells who may move the dashboard of newer versions in one line, and in the panel of its own', async () => {
    const line = () => document.querySelector('[data-slot="dashboard-newer"]');
    const LINK = '/dashboards/db1/compare';
    const shows = async (newer: Array<object | undefined>) => {
        act(() => root.render(null));
        const { names } = server.dashboard.dashboard.metrics!;
        ['net', 'orders', 'rate'].forEach((name, i) => {
            names[name] = { ...info('Net sales'), ...(newer[i] ? { newer: newer[i] } : {}) } as never;
        });
        await page();
        return line()?.textContent;
    };
    expect(await shows([])).toBeUndefined();
    expect(await shows([{ version: 3 }])).toBe('Net sales has a newer definition. Compare');
    expect(line()!.querySelector('a')!.getAttribute('href')).toBe(LINK);
    expect(await shows([{ version: 3 }, { version: 2 }, { version: 4, kept: true }])).toBe(
        '2 metrics have newer definitions. Compare',
    );
    // Kept: no line any more, and the panel still leads there.
    expect(await shows([{ version: 3, kept: true }])).toBeUndefined();
    await open();
    expect(panel()!.textContent).toContain('Version 3 has been published since. Compare');
    expect(panel()!.querySelector(`a[href="${LINK}"]`)).not.toBeNull();
});

it('says which version the dashboard shows and that it stays, once a newer one counts otherwise', async () => {
    const { explain } = server;
    const publishedAt = new Date(new Date().getFullYear(), 11, 31, 12).getTime();
    let may = {};
    server.explain = (metric) => {
        const answer = explain(metric) as DashboardExplainResponse;
        return { ...answer, metric: { ...answer.metric!, recounted: { version: 2, publishedAt, ...may } } };
    };
    const said =
        'This dashboard shows version 1. It stays that way until one of its editors switches to version 2, ' +
        'which came out on December 31 and counts differently.';
    await page();
    await open();
    await until(() => panel()!.textContent!.includes(said), 'what it shows');
    // Whoever can't change the dashboard has nothing to compare.
    expect(panel()!.querySelector('a[href="/dashboards/db1/compare"]')).toBeNull();
    act(() => root.render(null));
    may = { canSwitch: true };
    server.dashboard.dashboard.metrics!.names.net = { ...info('Net sales'), newer: { version: 2 } } as never;
    await page();
    await open();
    const yours =
        'This dashboard shows version 1. You can switch it to version 2, which came out on December 31. ' +
        'Version 2 counts differently. Compare';
    await until(() => panel()!.textContent!.includes(yours), 'that they can, and the way there');
    expect(panel()!.textContent).not.toContain('has been published since');
});

describe('whom to ask to switch a dashboard to a newer version', () => {
    const publishedAt = new Date(new Date().getFullYear(), 11, 31, 12).getTime();
    const changes = { changes: [{ what: 'leaves_out', how: 'added', names: ['Gift cards'] }] };
    const meanings = { total: { net: { meaning: 'Payments.', recounted: { at: publishedAt, by: 'Ada', changes } } } };
    const before = 'This dashboard shows version 1. It stays that way until ';
    const editors = 'one of its editors switches to version 2, which came out on December 31.';
    /** What the server says of switching when it is asked. */
    let may: { canSwitch?: true; stays?: true };
    beforeEach(() => {
        may = {};
        const { explain } = server;
        server.dashboard.dashboard.notes = { meanings } as never;
        server.explain = (metric) => {
            const answer = explain(metric) as DashboardExplainResponse;
            return {
                ...answer,
                metric: { ...answer.metric!, recounted: { version: 2, publishedAt, changes, ...may } },
            } as never;
        };
    });

    it('is its owner, by name, for who can’t do it', async () => {
        await page('u-bob');
        await open();
        const said =
            `${before}it’s switched to version 2, which came out on December 31. Version 2 also leaves out ` +
            '“Gift cards”. If that should change, ask Ada, who owns the dashboard.';
        await until(() => panel()!.textContent!.includes(said), 'whom to ask');
        expect(panel()!.textContent).not.toMatch(/editors|Compare/);
    });

    it('is nobody for its owner, where the owner has left, or where nobody can switch to it', async () => {
        const { dashboard: shown } = server.dashboard;
        const cases: Array<[string, () => void]> = [
            ['u-ada', () => undefined],
            ['u-bob', () => (shown.ownerUserId = 'u-left')],
            ['u-bob', () => (shown.ownerUserId = 'u-unknown')],
            [
                'u-bob',
                () => {
                    shown.ownerUserId = 'u-ada';
                    may = { stays: true };
                },
            ],
        ];
        for (const [who, given] of cases) {
            given();
            await page(who);
            await open();
            await until(() => panel()!.textContent!.includes(`${before}${editors}`), 'the sentence as it was');
            await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
            expect(panel()!.textContent).not.toContain('ask');
            act(() => root.render(null));
        }
    });

    it('is said of a version that came out since the page was opened', async () => {
        delete server.dashboard.dashboard.notes;
        await page('u-bob');
        await open();
        await until(() => panel()!.textContent!.includes('ask Ada, who owns the dashboard.'), 'whom to ask');
        expect(panel()!.textContent).not.toContain('You can switch it');
    });

    describe('while the dashboard stays open', () => {
        const yours = 'You can switch it to version 2';
        /** Someone who may switch it opens the panel, closes it, and opens it again once something has changed. */
        const openedAgain = async (then: () => void) => {
            server.dashboard.dashboard.canEdit = true;
            server.dashboard.dashboard.metrics!.names.net = { ...info('Net sales'), newer: { version: 2 } } as never;
            may = { canSwitch: true };
            await page('u-bob');
            await open();
            await until(() => panel()!.textContent!.includes(yours), 'that they can');
            await escape();
            await until(() => !panel(), 'the panel to close');
            then();
            await open();
        };

        it('tells nobody to switch once the metric is archived', async () => {
            await openedAgain(() => (may = { stays: true }));
            await until(() => panel()!.textContent!.includes(`${before}${editors}`), 'the sentence as it was');
            expect(panel()!.textContent).not.toMatch(/You can switch|ask Ada|Compare/);
        });

        it('names whom to ask once the right to edit is gone', async () => {
            await openedAgain(() => (may = {}));
            await until(() => panel()!.textContent!.includes('ask Ada, who owns the dashboard.'), 'whom to ask');
            expect(panel()!.textContent).not.toMatch(/You can switch|Compare/);
        });

        it('says that they can of a version the page was not told of', async () => {
            delete server.dashboard.dashboard.notes;
            may = { canSwitch: true };
            await page('u-bob');
            await open();
            await until(() => panel()!.textContent!.includes(yours), 'that they can');
            expect(panel()!.querySelector('a[href="/dashboards/db1/compare"]')).not.toBeNull();
        });
    });

    it('is no question to who may switch it', async () => {
        may = { canSwitch: true };
        await page('u-bob');
        await open();
        const said =
            'This dashboard shows version 1. You can switch it to version 2, which came out on December 31. ' +
            'Version 2 also leaves out “Gift cards”. Compare';
        await until(() => panel()!.textContent!.includes(said), 'that they can');
        expect(panel()!.querySelector('a[href="/dashboards/db1/compare"]')).not.toBeNull();
        expect(panel()!.textContent).not.toContain('ask Ada');
    });

    it('is said behind the “i” too, to who isn’t shown how it is worked out', async () => {
        server.dashboard = dashboard(false);
        server.dashboard.dashboard.notes = { meanings } as never;
        await page('u-bob');
        const button = () => host.querySelector<HTMLButtonElement>('.block-explain[aria-label^="What it means"]');
        await until(() => !!button(), 'the button');
        await act(async () => button()!.click());
        const said =
            'This dashboard keeps counting it the way it did before. ' +
            'If that should change, ask Ada, who owns the dashboard.';
        await until(() => document.body.textContent!.includes(said), 'whom to ask');
    });
});

describe('what the newer version comes to', () => {
    const publishedAt = new Date(new Date().getFullYear(), 11, 31, 12).getTime();
    const changes = { changes: [{ what: 'leaves_out', how: 'added', names: ['Gift cards'] }] };
    const unit = { unit: 'money', currency: 'USD', minorUnits: true };
    const comes = (from: number, to: number, since = publishedAt) => ({
        schema: 1,
        figure: { since, from: { value: from, unit }, to: { value: to, unit } },
    });
    const words = 'Version 2 also leaves out “Gift cards”.';
    const calls = () => asked.filter(({ path }) => path.endsWith('/newer/figure'));
    beforeEach(() => {
        const { explain } = server;
        server.explain = (metric) => {
            const answer = explain(metric) as DashboardExplainResponse;
            return {
                ...answer,
                metric: { ...answer.metric!, recounted: { version: 2, publishedAt, changedAt: publishedAt, changes } },
            } as never;
        };
    });

    it('is asked for once the panel is open, and joins the words when it is there', async () => {
        let answer!: (given: unknown) => void;
        server.newer = () => new Promise((resolve) => (answer = resolve));
        await page();
        expect(calls()).toEqual([]);
        await open();
        await until(() => panel()!.textContent!.includes(words) && calls().length > 0, 'the words, and what is asked');
        expect(panel()!.textContent).not.toContain('For these dates');
        expect(calls()).toHaveLength(1);
        expect(calls()[0]!.body).toMatchObject({ metric: 'net', params: {} });
        await act(async () => answer(comes(125_050, 105_050)));
        await until(
            () => panel()!.textContent!.includes(`${words} For these dates it comes to $1,051, which is $200 less.`),
            'the figure',
        );
    });

    it('leaves the words alone where it fails, or belongs to another figure than the one shown, or to another way to count', async () => {
        for (const given of [refusal(500), comes(900_000, 105_050), comes(125_050, 105_050, 1)]) {
            asked = [];
            server.newer = () => given;
            await page();
            await open();
            await until(() => panel()!.textContent!.includes(words) && calls().length > 0, 'the words');
            await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
            expect(panel()!.textContent).not.toContain('For these dates');
            act(() => root.render(null));
        }
    });
});

it('says what the newer version counts otherwise, where there are words for it', async () => {
    const { explain } = server;
    const publishedAt = new Date(new Date().getFullYear(), 11, 31, 12).getTime();
    const changes = { changes: [{ what: 'leaves_out', how: 'added', names: ['Gift cards'] }] };
    server.explain = (metric) => {
        const answer = explain(metric) as DashboardExplainResponse;
        return { ...answer, metric: { ...answer.metric!, recounted: { version: 2, publishedAt, changes } } } as never;
    };
    await page();
    await open();
    const said =
        'This dashboard shows version 1. It stays that way until one of its editors switches to version 2, ' +
        'which came out on December 31. Version 2 also leaves out “Gift cards”.';
    await until(() => panel()!.textContent!.includes(said), 'what it changes');
    expect(panel()!.textContent).not.toContain('counts differently');
});

it('tells a ratio’s owner that its parts have a newer version, on the page and in the panel, unless they keep theirs', async () => {
    const lines = () => [...document.querySelectorAll('[data-slot="newer-parts-line"]')].map((one) => one.textContent);
    const part = (label: string, more = {}) => ({ metric: label.toLowerCase(), version: 1, newer: 2, label, ...more });
    const { names } = server.dashboard.dashboard.metrics!;
    const newerParts = [part('Refunds', { kept: true }), part('Orders')];
    names.net = { ...info('Refund rate'), newerParts } as never;
    // One they may see and not change: it is about their metric.
    server.dashboard.dashboard.canEdit = false;
    await page();
    const said = 'Refund rate uses Orders, which has a newer definition. Compare';
    expect(lines()).toEqual([said]);
    await open();
    expect(lines()).toEqual([said, said]);
    expect(panel()!.querySelector('a[href="/metrics/net/newer-parts"]')).not.toBeNull();
    act(() => root.render(null));
    names.net = { ...info('Refund rate'), newerParts: [part('Refunds'), part('Orders')] } as never;
    await page();
    expect(lines()).toEqual(['Refund rate uses Refunds and Orders, which have newer definitions. Compare']);
    act(() => root.render(null));
    names.net = { ...info('Refund rate'), newerParts: [part('Orders', { kept: true })] } as never;
    await page();
    expect(lines()).toEqual([]);
});

it('ends the request when the panel closes, and when the page is left', async () => {
    server.explain = () => new Promise(() => {});
    await page();
    await open();
    expect(explains()[0]!.signal!.aborted).toBe(false);
    await escape();
    expect(explains()[0]!.signal!.aborted).toBe(true);
    await until(() => !panel(), 'the panel closed');
    await open();
    expect(explains()).toHaveLength(2);
    act(() => root.unmount());
    expect(explains()[1]!.signal!.aborted).toBe(true);
    root = createRoot(host);
});

it('says what a figure is now when it changed, and refreshes only its block', async () => {
    server.explain = () => explained(figure({ value: 130_000 }));
    await page();
    await open();
    await until(() => panel()!.textContent!.includes('This is now $1,300.'), 'the note');
    const again = asked.filter(({ path, body }) => path.endsWith('/run') && body.blocks);
    expect(again.map(({ body }) => body)).toEqual([{ params: { region: 'north' }, blocks: ['total'], fresh: true }]);
    await until(() => host.querySelector('.tile-value')!.textContent === '$1,300', 'the tile');
    // The table kept its own, and the note stays.
    expect(host.querySelector('[data-block="regions"]')!.textContent).toContain('$1,251');
    expect(panel()!.textContent).toContain('This is now $1,300. The dashboard shows it too.');
    expect(explains()).toHaveLength(1);
});

it('never puts a block refreshed for one date range among another’s figures', async () => {
    const LAST_30 = { last_n: { count: 30, unit: 'day' } };
    const definition = server.dashboard.dashboard.definition as Record<string, unknown>;
    definition.parameters = [{ name: 'range', label: 'Date range', kind: 'window', default: LAST_30, remember: 'url' }];
    const over = (net: number, range: unknown, blocks?: string[]) => ({ ...run(net, blocks), params: { range } });
    server.run = over(125_050, LAST_30) as unknown as DashboardRunResponse;
    server.explain = () => explained(figure({ value: 130_000 }));
    await page();
    const later = <T,>() => {
        let give!: (value: T) => void;
        return { value: new Promise<T>((resolve) => (give = resolve)), give: (value: T) => give(value) };
    };
    const [whole, block] = [later<unknown>(), later<unknown>()];
    server.run = whole.value as never;
    server.refresh = () => block.value;
    const runs = () => asked.filter(({ path }) => path.endsWith('/run'));
    act(() => host.querySelector<HTMLButtonElement>('[data-slot="dashboard-range"] button')!.click());
    const choice = () => [...document.querySelectorAll('button')].find((one) => one.textContent === 'Last 90 days');
    await until(() => !!choice(), 'the menu');
    act(() => choice()!.click());
    await until(() => runs().length === 2, 'the run of the other range');
    // The figures of the last 30 days still show: explaining one reads its block again, for those.
    await open();
    await until(() => runs().length === 3, 'the refresh');
    expect(runs()[2]!.body).toMatchObject({ params: { range: LAST_30 }, blocks: ['total'] });
    const LAST_90 = { last_n: { count: 90, unit: 'day' } };
    // Explained again for the new range, the figure is the one shown: nothing newer is read for the block.
    server.explain = () => explained(figure({ value: 900_000 }));
    await act(async () => whole.give(over(900_000, LAST_90)));
    await until(() => host.querySelector('.tile-value')!.textContent === '$9,000', 'the new figures');
    await act(async () => block.give(over(130_000, LAST_30, ['total'])));
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(runs()).toHaveLength(3);
    expect(host.querySelector('.tile-value')!.textContent).toBe('$9,000');
});

const refusal = (status: number) => Response.json({ error: 'No.' }, { status });
const cleared = () => !panel() && !document.querySelector('[data-block]');

it.each([401, 403, 404])('clears the page and the panel when a block is refused (%i)', async (status) => {
    server.explain = () => explained(figure({ value: 130_000 }));
    server.refresh = () => refusal(status);
    await page();
    act(() => buttons()[0]!.click());
    await until(cleared, 'the page cleared');
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/1,251|1,300/);
});

it('clears the page and the panel when a figure is refused with the dashboard, kept figures too', async () => {
    await page();
    // A refresh that found the data busy keeps the figures there were.
    server.run = refusal(429) as never;
    act(() => [...document.querySelectorAll('button')].find((one) => one.textContent!.includes('Refresh'))!.click());
    await until(() => host.querySelector('[data-slot="dashboard-kept"]')!.textContent !== '', 'the kept figures');
    server.explain = () => refusal(404);
    server.dashboard = refusal(404) as never;
    act(() => buttons()[0]!.click());
    await until(cleared, 'the page cleared');
    expect(document.body.textContent).not.toMatch(/1,251|Figures from/);
});

it('stays when a block asked for before access came back is refused', async () => {
    let release!: (response: Response) => void;
    const answer = new Promise<Response>((resolve) => (release = resolve));
    server.explain = () => explained(figure({ value: 130_000 }));
    server.refresh = () => answer;
    await page();
    act(() => buttons()[0]!.click());
    const runs = () => asked.filter(({ path }) => path.endsWith('/run')).length;
    await until(() => runs() === 2, 'the block’s run');
    const whole = server.run;
    server.run = refusal(403) as never;
    const clickOn = (text: string) =>
        act(() => [...document.querySelectorAll('button')].find((one) => one.textContent!.includes(text))!.click());
    clickOn('Refresh');
    await until(cleared, 'the page cleared');
    server.run = whole;
    clickOn('Try again');
    await until(() => !!host.querySelector('.tile-value'), 'the page back');
    const late = refusal(403);
    const json = late.json.bind(late);
    await act(async () => {
        await new Promise<void>((read) => {
            late.json = () => json().finally(read);
            release(late);
        });
    });
    expect(host.querySelector('.tile-value')!.textContent).toBe('$1,251');
});

it('closes the panel when the data of a figure is taken back, and not when nothing changed', async () => {
    await page();
    await open();
    await act(() => refreshShown());
    expect(panel()).not.toBeNull();
    const { dashboard } = server.dashboard as DashboardResponse;
    server.dashboard = { ...server.dashboard, dashboard: { ...dashboard, unread: ['total'] } } as never;
    server.run = new Promise(() => undefined) as never;
    await act(() => refreshShown());
    expect(panel()).toBeNull();
    expect(document.body.textContent).not.toMatch(/1,251/);
});

it('closes the panel then too when its block shows no figure of its own just now', async () => {
    const { blocks } = server.run;
    server.run = { ...server.run, blocks: { ...blocks, total: { status: 'error', code: 'dataspace.analytics_busy' } } };
    await page();
    await open();
    await until(() => lines().length > 0, 'the figure in the panel');
    const { dashboard } = server.dashboard as DashboardResponse;
    server.dashboard = { ...server.dashboard, dashboard: { ...dashboard, unread: ['total'] } } as never;
    await act(() => refreshShown());
    await until(() => !panel(), 'the panel closed');
});

it('keeps the page when only the figure is refused', async () => {
    server.explain = () => refusal(404);
    await page();
    const loads = () => asked.filter(({ path }) => path === '/api/dashboards/db1').length;
    const before = loads();
    await open();
    await until(() => loads() === before + 1, 'the question');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(host.querySelector('.tile-value')!.textContent).toBe('$1,251');
    expect(panel()).not.toBeNull();
    expect(asked.filter(({ path }) => path.endsWith('/run'))).toHaveLength(1);
});

it('clears the page and the panel when a figure’s rows are refused with the dashboard, and only those otherwise', async () => {
    server.rows = () => refusal(404);
    await page();
    await open();
    await until(() => !!panel()!.querySelector('[role="alert"]'), 'why there are no rows');
    const loads = () => asked.filter(({ path }) => path === '/api/dashboards/db1').length;
    await until(() => loads() === 2, 'the question');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    // The dashboard may still be read: its figures stay, and this one's explanation.
    expect(host.querySelector('.tile-value')!.textContent).toBe('$1,251');
    expect(lines().length).toBeGreaterThan(0);
    server.dashboard = refusal(404) as never;
    act(() => panel()!.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    await until(cleared, 'the page cleared');
    expect(document.body.textContent).not.toMatch(/1,251|1,250/);
});

it('doesn’t say the dashboard shows it when refreshing its block fails', async () => {
    server.explain = () => explained(figure({ value: 130_000 }));
    const refused = (code: string) => ({ ...run(0), blocks: { total: { status: 'error', code } } });
    const refreshed = () => asked.filter(({ path, body }) => path.endsWith('/run') && body.blocks).length;
    server.refresh = () => refused('dataspace.analytics_busy');
    await page();
    await open();
    await until(() => refreshed() === 1, 'the refresh');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    // The block keeps the figure it had.
    expect(host.querySelector('.tile-value')!.textContent).toBe('$1,251');
    expect(panel()!.textContent).toContain('This is now $1,300.');
    expect(panel()!.textContent).not.toContain('The dashboard shows it too');
    await escape();
    await until(() => !panel(), 'the panel closed');
    // Not when its unit has changed: then it means something else.
    server.refresh = () => refused('dashboards.figure_changed');
    await open();
    await until(() => !host.querySelector('[data-block="total"] .tile-value'), 'the block without its figure');
    expect(panel()!.textContent).not.toContain('The dashboard shows it too');
});

it('loads the dashboard again when someone saved it since', async () => {
    // Version 4 has another region as its default.
    server.explain = () => {
        const second = explains().length > 1;
        server.dashboard = dashboard(true, 4);
        server.run = { ...run(77_700), version: 4, params: { region: 'south' } };
        return explained(figure({ value: second ? 77_700 : 1 }), 4);
    };
    await page();
    await open();
    await until(() => panel()!.querySelector('.explain-figure')?.textContent === '$777', 'the newer figure');
    // Asked again with the settings the page has now, and only once.
    expect(explains().map(({ body }) => body.params)).toEqual([{ region: 'north' }, { region: 'south' }]);
    expect(asked.filter(({ path }) => path === '/api/dashboards/db1')).toHaveLength(2);
    expect(panel()!.textContent).not.toContain('This is now');
});

it('asks for a newer version once, also when the page doesn’t get it', async () => {
    server.explain = () => explained(figure({ value: 1 }), 4);
    await page();
    await open();
    await until(() => asked.filter(({ path }) => path === '/api/dashboards/db1').length === 2, 'the load');
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(asked.filter(({ path }) => path === '/api/dashboards/db1')).toHaveLength(2);
});

it('closes when the newer version no longer shows the figure', async () => {
    // The answer closes the panel, so it waits until the panel was seen open.
    let seen: () => void = () => {};
    const wasOpen = new Promise<void>((resolve) => (seen = resolve));
    server.explain = async () => {
        await wasOpen;
        const newer = dashboard(true, 4);
        newer.dashboard.metrics!.blocks = { regions: ['net'] };
        server.dashboard = newer;
        server.run = { ...run(1), version: 4 };
        return explained(figure({ value: 1 }), 4);
    };
    await page();
    await open();
    seen();
    await until(() => !panel(), 'the panel closed');
});

it('never puts an older refresh over a newer one, and takes the checks that ran with it', async () => {
    const check = (status: string) => ({ name: 'c', label: 'C', severity: 'error', kind: 'compare', status });
    server.run = { ...server.run, checks: [check('pass')] } as never;
    const waiting: Array<(answer: unknown) => void> = [];
    server.refresh = () => new Promise((resolve) => waiting.push(resolve));
    const answer = (net: number, status: string) => ({ ...run(net, ['total']), checks: [check(status)] });
    const tile = () => host.querySelector('.tile-value')!.textContent;
    await page();
    for (const value of [130_000, 140_000]) {
        server.explain = () => explained(figure({ value }));
        await open();
        await until(() => panel()!.textContent!.includes('This is now'), 'the note');
        await escape();
        await until(() => !panel(), 'the panel closed');
    }
    expect(waiting).toHaveLength(2);
    expect(host.textContent).toContain('All checks pass');
    await act(async () => waiting[1]!(answer(140_000, 'fail')));
    await until(() => tile() === '$1,400', 'the newer figure');
    expect(host.textContent).toContain('1 check failing');
    await act(async () => waiting[0]!(answer(130_000, 'pass')));
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(tile()).toBe('$1,400');
    expect(host.textContent).toContain('1 check failing');
});

it('takes a newer check that has no result over an older one that passed', async () => {
    const check = (more: object) => ({ name: 'c', label: 'C', severity: 'error', kind: 'compare', ...more });
    server.run = { ...server.run, checks: [check({ status: 'pass' })] } as never;
    const waiting: Array<(answer: unknown) => void> = [];
    server.refresh = () => new Promise((resolve) => waiting.push(resolve));
    const answer = (more: object) => ({ ...run(140_000, ['total']), checks: [check(more)] });
    await page();
    for (const value of [130_000, 140_000]) {
        server.explain = () => explained(figure({ value }));
        await open();
        await until(() => panel()!.textContent!.includes('This is now'), 'the note');
        await escape();
        await until(() => !panel(), 'the panel closed');
    }
    await act(async () => waiting[1]!(answer({ status: 'unknown', reasonCode: 'no_access' })));
    await until(() => host.textContent!.includes('1 check can’t run'), 'the check without a result');
    await act(async () => waiting[0]!(answer({ status: 'pass' })));
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(host.textContent).toContain('1 check can’t run');
    expect(host.textContent).not.toContain('All checks pass');
});

it('tells whole amounts apart however large, and not sums that differ in their last digit', async () => {
    const large = 1_000_000_000_000;
    // The second pair is half a cent off each, and shown a dollar apart.
    for (const [before, now] of [
        [large, large + 100],
        [large + 49.5, large + 50.5],
    ] as const) {
        server.run = run(before);
        server.explain = () => explained(figure({ value: now }));
        // The refresh brings another figure than the panel's.
        server.refresh = () => run(before, ['total']);
        asked = [];
        await page();
        await open();
        await until(() => panel()!.textContent!.includes('This is now $10,000,000,001.'), 'the note');
        await until(() => asked.some(({ path, body }) => path.endsWith('/run') && body.blocks), 'the refresh');
        await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
        expect(panel()!.textContent).not.toContain('The dashboard shows it too');
        act(() => root.unmount());
        root = createRoot(host);
    }
    server.run = run(0.3);
    server.explain = () => explained(figure({ value: 0.1 + 0.2 }));
    await page();
    await open();
    await until(() => !!panel()!.querySelector('.explain-figure'), 'the figure');
    expect(panel()!.textContent).not.toContain('This is now');
});

it('offers each of a card’s metrics', async () => {
    await page();
    await open(1);
    const choices = () => [...panel()!.querySelectorAll<HTMLButtonElement>('.explain-choice button')];
    expect(choices().map((choice) => [choice.textContent, choice.ariaPressed])).toEqual([
        ['Net sales', 'true'],
        ['Fees', 'false'],
    ]);
    server.explain = (metric) => ({
        ...explained(figure({ value: 500 })),
        metric: { metric, ...info(metric === 'fees' ? 'Fees' : 'Net sales') },
    });
    await act(async () => choices()[1]!.click());
    await until(() => panel()!.querySelector('.explain-figure')?.textContent === '$5', 'the other figure');
    expect(panel()!.querySelector('h2')!.textContent).toContain('Fees');
    expect(panel()!.textContent).toContain('What Fees means.');
    expect(panel()!.textContent).not.toContain('What Net sales means.');
    expect(explains().map(({ body }) => body.metric)).toEqual(['net', 'fees']);
    expect(explains()[0]!.signal!.aborted).toBe(true);
});

it('tells who can’t read the data what it means and whom to ask', async () => {
    const { unit: _, ...words } = info('Net sales');
    const part = (label: string, version: number, ownerUserId: string) => ({
        ...{ metric: label.toLowerCase(), label, version, ownerUserId, meaning: `What ${label} means.` },
    });
    server.dashboard.dashboard.metrics!.names.net = {
        ...words,
        reads: false,
        parts: [part('Refunds', 4, 'u-bob'), part('Sales', 7, 'u-ada')],
    };
    server.explain = () => ({
        ...explained({ status: 'no_access', source: 'Net sales' }),
        metric: { metric: 'net', ...words },
    });
    await page();
    await open();
    await until(() => panel()!.textContent!.includes('Bob defined it'), 'whom to ask');
    const text = panel()!.textContent!;
    const refused =
        'The data behind this figure is no longer available, or you don’t have access to it, so the figure and its formula aren’t shown.';
    expect(text).toContain(`${refused} Bob defined it.What Net sales means.`);
    // Neither the tabs nor what is in them: no rows are asked for, and no definition is there.
    expect(panel()!.querySelectorAll('[role="tablist"], [role="tab"], table, pre')).toHaveLength(0);
    expect(asked.filter(({ path }) => path.endsWith('/explain/rows'))).toEqual([]);
    // Nor what a ratio divides, though the page may know it from before the access went.
    expect(text).not.toMatch(/Refunds|What Sales means/);
    expect(panel()!.querySelector('.explain-figure')).toBeNull();
    // Nor whether it was ever recorded, nor a tab that would say so.
    expect(panel()!.querySelector('.explain-recorded, [role="tab"]')).toBeNull();
    expect(text).not.toMatch(/recorded|kept/i);
    expect(lists()).toEqual([]);
    expect((await axe.run(panel()!)).violations).toEqual([]);
});

it('says why a figure is empty, and what the server refuses, with a way to try again', async () => {
    server.run = run(null as never);
    const [read] = figure().reads;
    const empty = { value: null, empty: 'no_rows' as const };
    server.explain = () => explained(figure({ ...empty, reads: [{ ...read!, ...empty }] }));
    await page();
    await open();
    await until(() => panel()!.textContent!.includes('No figure: no rows count in this period.'), 'the reason');
    expect(panel()!.querySelector('.explain-figure')).toBeNull();
    expect(panel()!.textContent).not.toContain('This has changed');
    await escape();
    await until(() => !panel(), 'the panel closed');
    server.explain = () =>
        explained({ status: 'error', code: 'dashboards.figure_changed', message: 'Its amounts changed.' });
    await open();
    await until(() => !!panel()!.querySelector('[role="alert"]'), 'the refusal');
    expect(panel()!.textContent).toContain('Its amounts changed.');
    server.explain = () => explained(figure());
    await act(async () => panel()!.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    await until(() => !!panel()!.querySelector('.explain-figure'), 'the figure');
});

it('says which day a level is from, that a period isn’t over, and which rows lack an amount', async () => {
    server.explain = () => explained(figure({ range: null, asOf: '2025-12-01' }));
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2025-11-30T12:00:00Z'));
    await page();
    await open();
    await until(() => panel()!.textContent!.includes('As of Dec 1, 2025'), 'the day');
    await escape();
    await until(() => !panel(), 'the panel closed');
    const missing = [
        { metric: 'net', measure: 'charges', rows: 2 },
        { metric: 'net', measure: 'refunds', rows: 1 },
    ];
    const range = { from: '2025-11-01', to: '2025-11-30', partial: true as const };
    // A period and a day at once: sales in November over what is in stock now.
    server.explain = () => explained(figure({ range, missing, asOf: '2025-12-01' }));
    await open();
    await until(() => panel()!.textContent!.includes(', so far'), 'the period');
    expect(panel()!.textContent).toContain('As of Dec 1, 2025');
    expect(panel()!.textContent).toContain('Charges: 2 rows have no amount, so they aren’t counted there.');
    expect(panel()!.textContent).toContain('Refunds: 1 row has no amount, so it isn’t counted there.');
    // In this order: what it means, the kind of money, its arithmetic, and right under it the rows its counts leave out.
    const parts = () => [...panel()!.querySelectorAll('.explain-figure, .explain-empty, .explain p, table, dl')];
    const at = (words: string) => parts().findIndex((part) => part.textContent!.includes(words));
    await until(() => parts().some((part) => part.tagName === 'DL'), 'the details');
    const table = parts().findIndex((part) => part.tagName === 'TABLE');
    const order = ['What Net sales means.', 'Collected: what was', 'Charges: 2 rows', 'Refunds: 1 row'];
    expect(order.map(at)).toEqual([table - 2, table - 1, table + 1, table + 2]);
    // Once the day is over they aren't still going on, though they were when the page was loaded.
    await escape();
    await until(() => !panel(), 'the panel closed');
    vi.mocked(Date.now).mockReturnValue(Date.parse('2025-12-01T12:00:00Z'));
    await open();
    await until(() => panel()!.textContent!.includes('As of Dec 1, 2025'), 'the figure once more');
    expect(panel()!.textContent).toContain(formatDays('2025-11-01', '2025-11-30'));
    expect(panel()!.textContent).not.toContain('so far');
    // Dates that end today on any day don't go on either.
    await escape();
    await until(() => !panel(), 'the panel closed');
    vi.mocked(Date.now).mockReturnValue(Date.parse('2025-11-30T12:00:00Z'));
    server.explain = () => explained(figure({ range: { ...range, rolling: true }, missing, asOf: '2025-12-01' }));
    await open();
    await until(() => panel()!.textContent!.includes('As of Dec 1, 2025'), 'the last 30 days');
    expect(panel()!.textContent).toContain(formatDays('2025-11-01', '2025-11-30'));
    expect(panel()!.textContent).not.toContain('so far');
    // Without arithmetic, under the reason there is none.
    await escape();
    await until(() => !panel(), 'the panel closed');
    const none = { value: null, empty: 'no_amounts' as const, missing };
    server.explain = () => explained(figure({ ...none, reads: [{ ...figure().reads[0]!, ...none }] }));
    await open();
    await until(() => at('Charges: 2 rows') > 0, 'the rows');
    expect(at('its rows have no amounts')).toBeLessThan(at('Charges: 2 rows'));
    expect(at('Refunds: 1 row')).toBeLessThan(at('What Net sales means.'));
});

it('says when a level’s past figure was recorded, and that it can’t be worked out again', async () => {
    const base = figure().reads[0]!;
    const zone = 'America/New_York';
    const past = (recorded: ExplainedRecorded, value: number | null, more: Partial<ExplainedFigure> = {}) => {
        const read = { ...base, version: 2, kind: 'balance' as const, measures: [], leftOut: [], value, recorded };
        const none = value === null ? { empty: 'not_sampled' as const } : {};
        const at = Date.parse('2025-12-10T12:00:00Z');
        server.explain = () =>
            explained(figure({ value, at, timeZone: zone, recordedZone: zone, reads: [read], ...none, ...more }));
        return read;
    };
    const top = async () => {
        await open();
        await until(() => !!panel()?.querySelector('.explain-figure, .explain-empty'), 'the figure');
        const said = [...panel()!.querySelectorAll('.explain [aria-live] p')].map((p) => p.textContent);
        const tables = panel()!.querySelectorAll('table').length;
        // Said once, where the rows would be, and they aren't asked for.
        const why = panel()!.querySelector('.explain-empty') ? NO_FIGURE : NO_ROWS;
        expect(panel()!.textContent!.split(why)).toHaveLength(2);
        expect(panel()!.querySelector('.explain-listed p')!.textContent).toBe(why);
        expect(lists()).toEqual([]);
        await escape();
        await until(() => !panel(), 'the panel closed');
        return [...said.filter((words) => !/^This (?:is now|has changed)/.test(words)), tables];
    };
    const evening = (day: string) => ({
        day,
        takenAt: Date.parse(`${day}T23:12:00-05:00`),
        timeZone: zone,
    });
    const NO_ROWS = 'The rows behind this figure weren’t kept, so it can’t be worked out again.';
    const NO_FIGURE = 'There are no rows to show, since no figure was recorded.';
    const DAYS = formatDays('2025-11-01', '2025-11-30');
    await page();

    past(evening('2025-11-30'), 125_050);
    expect(await top()).toEqual([
        '$1,251',
        DAYS,
        'Recorded on November 30 at 11:12 PM, with version 2 of this metric.',
        0,
    ]);
    // Asked so that the server knows the day is shown.
    expect(addresses.findLast((url) => url.includes('/explain'))).toMatch(/\/explain\?levels=dated$/);
    const RECORDED = 'Recorded on November 28 at 11:12 PM, with version 2 of this metric.';
    past(evening('2025-11-28'), 125_050, { timeZone: 'UTC' });
    expect(await top()).toEqual([
        '$1,251',
        DAYS,
        RECORDED,
        'November 29 and 30 weren’t recorded, so this is the last figure before them.',
        'Days are in the workspace’s time zone, Eastern Time.',
        0,
    ]);
    past(evening('2025-11-29'), 125_050);
    expect(await top()).toContain('November 30 wasn’t recorded, so this is the last figure before it.');
    past(evening('2025-11-26'), 125_050);
    expect((await top())[3]).toMatch(/^November 27\s–\s30 weren’t recorded/);
    // The day and the time are of one zone, also after the workspace has moved to another.
    const utc = { day: '2025-11-30', takenAt: Date.parse('2025-11-30T23:12:00Z'), timeZone: 'UTC' };
    past(utc, 125_050, { timeZone: 'Pacific/Kiritimati', recordedZone: 'Pacific/Kiritimati' });
    const moved = await top();
    expect(moved).toContain('Recorded on November 30 at 11:12 PM, with version 2 of this metric.');
    expect(moved).toContain('Recorded in UTC.');
    past({ notSampled: { last: '2025-11-03' } }, null);
    expect(await top()).toEqual(['No figure: not recorded at the end of November. Last recorded November 3.', DAYS, 0]);
    past({ notSampled: { why: 'timed_out' } }, null);
    expect(await top()).toEqual(['Not recorded: reading it took too long.', DAYS, 0]);

    // One of the two a ratio divides: the other is worked out as always.
    const level = { ...past(evening('2025-11-28'), 8_120_000), label: 'Open orders' };
    server.explain = () =>
        explained(
            figure({
                value: 0.02,
                at: Date.parse('2025-12-10T12:00:00Z'),
                recordedZone: zone,
                timeZone: zone,
                reads: [base, level],
                definition: base.definition,
            }),
        );
    await open();
    await until(() => panel()!.textContent!.includes('Divided by Open orders'), 'the ratio');
    const part = panel()!.querySelector('section[aria-label="Open orders"]')!;
    expect(part.querySelector('p')!.textContent).toBe('$81,200, recorded on November 28 at 11:12 PM.');
    expect(part.querySelector('table')).toBeNull();
    expect(panel()!.querySelector('section[aria-label="Net sales"] table')).not.toBeNull();
    // Of the two, only the rows of the one worked out are asked for.
    await until(() => panel()!.querySelector('.explain-listed')!.textContent!.includes('No rows.'), 'its rows');
    expect(lists().map(({ body }) => body.read)).toEqual([0]);
    expect([...panel()!.querySelectorAll('.explain-listed section')].map((one) => one.textContent)).toEqual([
        'Rows of Net salesNo rows.',
        `Rows of Open orders${NO_ROWS}`,
    ]);
    await escape();
    await until(() => !panel(), 'the panel closed');

    // And when there is none of it that day.
    const gone = { ...past({ notSampled: { why: 'timed_out' } }, null), label: 'Open orders' };
    server.explain = () =>
        explained(
            figure({ value: null, empty: 'not_sampled', recordedZone: zone, timeZone: zone, reads: [base, gone] }),
        );
    await open();
    await until(() => !!panel()?.querySelector('section[aria-label="Open orders"]'), 'its parts');
    expect(panel()!.querySelector('section[aria-label="Open orders"] p')!.textContent).toBe(
        'Not recorded: reading it took too long.',
    );
    expect([...panel()!.querySelectorAll('.explain-listed section')].at(-1)!.textContent).toBe(
        `Rows of Open orders${NO_FIGURE}`,
    );
    await escape();
    await until(() => !panel(), 'the panel closed');

    // Nor a dash for one that was recorded empty.
    const blank = { ...past(evening('2025-11-28'), null), label: 'Open orders', empty: 'no_level' as const };
    server.explain = () =>
        explained(figure({ value: null, empty: 'no_level', recordedZone: zone, timeZone: zone, reads: [base, blank] }));
    await open();
    await until(() => !!panel()?.querySelector('section[aria-label="Open orders"]'), 'its parts again');
    expect(panel()!.querySelector('section[aria-label="Open orders"] p')!.textContent).toBe(
        'No figure: nothing says how much there was.',
    );
});

it('says that the rows weren’t kept when only their own answer says it was recorded', async () => {
    server.rows = () => rowsOf({ status: 'recorded' });
    await page();
    await open();
    const rows = () => panel()?.querySelector('.explain-listed p')?.textContent;
    const said = 'The rows behind this figure weren’t kept, so it can’t be worked out again.';
    await until(() => rows() === said, 'why there are none');
});

it('takes "from before" off a block it refreshed, and leaves it on one that is still busy', async () => {
    const busy = { status: 'error', code: 'dataspace.analytics_busy' };
    const card = () => host.querySelector('[data-block="total"]')!.textContent!;
    const old = 'From ';
    /** The line at the top, which counts the blocks with older figures. */
    const line = () => host.querySelector('[data-slot="dashboard-kept"]')!.textContent;
    await page();
    expect(card()).not.toContain(old);
    // Refresh finds the server busy: the tile keeps its figure and says since when.
    server.run = {
        ...{ ...server.run, at: 600_001 },
        blocks: { ...server.run.blocks, total: busy, regions: busy },
    } as never;
    const refresh = [...host.querySelectorAll('button')].find((button) => button.textContent!.includes('Refresh'))!;
    await act(async () => refresh.click());
    await until(() => card().includes(old), 'the time of the kept figure');
    expect(card()).toContain('$1,251');
    expect(line()).toMatch(/^Updated .*, 2 blocks from /);
    /** A refused refresh puts these words there anew, to be said again (`dashboards-page-ui.test.tsx`). */
    const words = host.querySelector('[data-slot="dashboard-kept"]')!.firstChild;

    server.explain = () => explained(figure({ value: 130_000 }));
    server.refresh = () => ({ ...run(0), blocks: { total: busy } });
    await open();
    await until(() => panel()!.textContent!.includes('This is now $1,300.'), 'the note');
    await until(() => asked.some(({ path, body }) => path.endsWith('/run') && body.blocks), 'the refresh');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(card()).toContain('$1,251');
    expect(card()).toContain(old);
    expect(line()).toMatch(/, 2 blocks from /);
    // Nobody asked to refresh the page, so nothing is said of it: behind the open panel it isn't read out either.
    const status = host.querySelector('[data-slot="dashboard-kept"]')!;
    expect(status.firstChild).toBe(words);
    expect(status.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(panel()!.textContent).not.toContain('The dashboard shows it too');
    await escape();
    await until(() => !panel(), 'the panel closed');

    server.refresh = undefined;
    await open();
    await until(() => panel()!.textContent!.includes('The dashboard shows it too.'), 'the page with it');
    expect(card()).toContain('$1,300');
    expect(card()).not.toContain(old);
    expect(line()).toMatch(/^Updated .*, 1 block from /);
    expect(status.firstChild).toBe(words);
    expect(status.closest('[aria-hidden="true"]')).not.toBeNull();
});

it('stops the refresh of a block when the page is left', async () => {
    server.explain = () => explained(figure({ value: 130_000 }));
    server.refresh = () => new Promise(() => {});
    await page();
    await open();
    const refresh = () => asked.find(({ path, body }) => path.endsWith('/run') && body.blocks);
    await until(() => !!refresh(), 'the refresh');
    expect(refresh()!.signal!.aborted).toBe(false);
    act(() => root.unmount());
    expect(refresh()!.signal!.aborted).toBe(true);
    root = createRoot(host);
});

/** What only an expert reads: folded until its line is pressed. */
const experts = () => panel()!.querySelector<HTMLDetailsElement>('details.explain-experts')!;
const unfold = async () => {
    expect(experts().open).toBe(false);
    await act(async () => experts().querySelector('summary')!.click());
    expect(experts().open).toBe(true);
};
const tab = (name: string) =>
    act(async () => {
        // Nobody can press what is folded.
        expect(experts().open).toBe(true);
        const at = [...panel()!.querySelectorAll('[role="tab"]')].find((one) => one.textContent === name)!;
        at.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
const lines = () =>
    [...panel()!.querySelectorAll('.explain-lines tr')].map((tr) => [...tr.children].map((cell) => cell.textContent));

it('shows what the figure is made of, where it is from and what it leaves out', async () => {
    const filter = {
        all: [
            { field: 'region', op: 'is_any_of', value: ['north', 'south'] },
            {
                any: [
                    { field: 'kind', op: 'is', value: 'card' },
                    { field: 'note', op: 'is_empty' },
                ],
            },
        ],
    } as ExplainedFigure['filter'];
    server.explain = () => explained(figure({ filter }));
    await page();
    await open();
    await until(() => panel()!.textContent!.includes('Narrowed to'), 'the conditions');
    expect(lines()).toEqual([
        ['Charges (2 rows)', '$1,500.50'],
        ['Refunds (1 row)', '-$250.00'],
        ['Net sales', '$1,250.50'],
    ]);
    const facts = Object.fromEntries(
        [...panel()!.querySelectorAll('dl > div')].map((one) => [...one.children].map((cell) => cell.textContent)),
    ) as Record<string, string>;
    expect(facts).toMatchObject({
        Data: 'Acme sales, table payments',
        'Dated by': 'paid_on',
        'Left out': 'Test orders (3 rows, $3.00)Old ones (not counted)',
        'Narrowed to': 'region is any of north, south and (kind is card or note is empty)',
    });
    const { violations } = await axe.run(panel()!, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((one) => one.id)).toEqual([]);
});

it.each([
    ['its label', { dateLabels: { paid_on: 'Paid' } }, 'Paid', []],
    [
        'the labels of several',
        { datedBy: ['paid_on', 'made_on'], dateLabels: { paid_on: 'Paid', made_on: 'Ordered' } },
        'Paid, Ordered, the first that has a date',
        [],
    ],
    [
        'its own name where it has no label',
        { datedBy: ['paid_on', 'made_on'], dateLabels: { made_on: 'Ordered' } },
        'paid_on, Ordered, the first that has a date',
        ['paid_on'],
    ],
    [
        'its own name where it has no label, last',
        { datedBy: ['paid_on', 'made_on'], dateLabels: { paid_on: 'Paid' } },
        'Paid, made_on, the first that has a date',
        ['made_on'],
    ],
])('names the date a figure goes by with %s', async (_, more, words, names) => {
    const whole = figure();
    server.explain = () => explained({ ...whole, reads: [{ ...whole.reads[0]!, ...more }] });
    await page();
    await open();
    await until(() => panel()!.textContent!.includes('Dated by'), 'the date');
    const row = [...panel()!.querySelectorAll('dl > div')].find((one) => one.firstChild!.textContent === 'Dated by')!;
    expect(row.lastChild!.textContent).toBe(words);
    expect([...row.querySelectorAll('code')].map((one) => one.textContent)).toEqual(names);
});

it('starts a definition with its first lines, and shows all of it when asked', async () => {
    await page();
    await open();
    await until(() => !!panel()!.querySelector('[role="tab"]'), 'the tabs');
    // The rows are for everyone. What only an expert reads is folded, under them.
    expect(experts().querySelector('summary')!.textContent).toBe('For experts');
    expect([...experts().querySelectorAll('[role="tab"]')].map((one) => one.textContent)).toEqual([
        'Definition',
        'Query',
    ]);
    const listed = panel()!.querySelector('.explain-listed')!;
    expect(listed.nextElementSibling).toBe(experts());
    expect(listed.querySelector('h3')!.textContent).toBe('Rows');
    await unfold();
    const more = () => panel()!.querySelector<HTMLButtonElement>('.explain-more')!;
    const code = () => panel()!.querySelector('.explain-code')!.textContent!;
    expect([more().textContent, more().ariaExpanded]).toEqual(['Show all', 'false']);
    expect(code()).toContain('"kind": "flow"');
    expect(code()).not.toContain('sub');
    await act(async () => more().click());
    expect([more().textContent, more().ariaExpanded]).toEqual(['Show less', 'true']);
    expect(JSON.parse(code())).toEqual(definition);
    expect(panel()!.querySelector('[data-token="key"]')!.textContent).toBe('"schema"');
    await act(async () => more().click());
    expect(code()).not.toContain('sub');
});

it('shows a ratio as what it divides, each part once, and an empty figure without arithmetic', async () => {
    const [read] = figure().reads;
    const one = (label: string, value: number, rows: number) => ({
        ...{ ...read!, metric: label, label, value, arithmetic: label },
        measures: [{ name: label, op: 'sum' as const, value, unit: usd, rows }],
    });
    const reads = [one('Refunds', 25_000, 1), one('Sales', 150_050, 2)];
    server.run = run(1 / 6);
    const missing = [{ metric: 'Sales', measure: 'Sales', rows: 1 }];
    server.explain = () => ({
        ...explained(figure({ value: 1 / 6, reads, missing, definition: { ...definition, kind: 'ratio' } as never })),
        metric: { metric: 'net', ...info('Refund rate'), unit: { unit: 'percent' } },
    });
    await page();
    await open();
    await until(() => lines().length > 0, 'the answer');
    expect(lines()).toEqual([
        ['Refunds (1 row)', '$250.00'],
        ['Divided by Sales (2 rows)', '$1,500.50'],
        ['Refund rate', '16.67%'],
    ]);
    const notes = [...panel()!.querySelectorAll('.explain-lacking p')].map((note) => note.textContent);
    expect(notes).toEqual(['Sales: 1 row has no amount, so it isn’t counted there.']);
    const heads = [...panel()!.querySelectorAll('h3')].map((head) => head.textContent);
    expect(lists().map(({ body }) => body.read)).toEqual([0, 1]);
    expect(heads).toEqual([
        ...['Refunds', 'Sales', 'Rows of Refunds', 'Rows of Sales'],
        ...['Refund rate', 'Refunds', 'Sales'].map((label) => `Definition of ${label}`),
    ]);
    await escape();
    await until(() => !panel(), 'the panel closed');
    const empty = { value: null, empty: 'no_rows' as const };
    server.explain = () => explained(figure({ ...empty, reads: [{ ...read!, ...empty }] }));
    await open();
    await until(() => panel()!.textContent!.includes('Acme sales, table payments'), 'the data');
    expect(lines()).toEqual([]);
});

it('gets a ratio’s two queries once their tab opens, and takes them away with the access to its data', async () => {
    const [read] = figure().reads;
    const reads = ['Refunds', 'Sales'].map((label) => ({ ...read!, metric: label, label }));
    server.explain = () => explained(figure({ reads, definition: read!.definition }));
    const sql = (at: number) => `SELECT total FROM ${at ? 'sales' : 'refunds'}`;
    server.query = (at) => ({ status: 'ok', engine: 'sqlite', steps: [{ step: 'add_up', sql: sql(at) }] });
    const queries = () => asked.filter(({ path }) => path.endsWith('/explain/query')).map(({ body }) => body.read);
    await page();
    await open();
    await until(() => lists().length === 2, 'the rows');
    expect(queries()).toEqual([]);
    await unfold();
    await tab('Query');
    await until(() => panel()!.querySelectorAll('pre').length === 2, 'both queries');
    expect(queries()).toEqual([0, 1]);
    const sections = [...panel()!.querySelectorAll('[role="tabpanel"] section')];
    expect(sections.map((one) => one.querySelector('h3')!.textContent)).toEqual(['Query of Refunds', 'Query of Sales']);
    expect(sections.map((one) => one.querySelector('pre')!.textContent)).toEqual([`${sql(0)}\n`, `${sql(1)}\n`]);
    await tab('Definition');

    const refused = { status: 'no_access' as const, source: 'payments' };
    server.query = () => refused;
    server.explain = () => explained(refused);
    await tab('Query');
    await until(() => !!panel()!.querySelector('.explain-no-access'), 'that it can’t be read');
    expect(panel()!.querySelector('[role="tab"], pre')).toBeNull();
    expect(panel()!.textContent).not.toMatch(/payments|SELECT/);
});

it('puts what a ratio’s part lacks under that part’s own arithmetic, with who defined it when that is someone else', async () => {
    const [net] = figure().reads;
    const fees = {
        ...{ ...net!, metric: 'fees', label: 'Fees', value: 500, arithmetic: 'fees', ownerUserId: 'u-ada' },
        measures: [{ name: 'fees', op: 'sum' as const, value: 500, unit: usd, rows: 3 }],
    };
    const missing = [
        { metric: 'net', measure: 'charges', rows: 1 },
        { metric: 'fees', measure: 'fees', rows: 2 },
    ];
    server.explain = () =>
        explained(figure({ reads: [net!, fees], missing, definition: { ...definition, kind: 'ratio' } as never }));
    await page();
    await open();
    await until(() => panel()!.textContent!.includes('Owned byAda'), 'the part’s owner');
    const notes = (within: Element) =>
        [...within.querySelectorAll('.explain-lacking p')].map((note) => note.textContent);
    const [netPart, feesPart] = panel()!.querySelectorAll('section');
    expect(notes(netPart!)).toEqual(['Charges: 1 row has no amount, so it isn’t counted there.']);
    expect(notes(feesPart!)).toEqual([]);
    expect(notes(panel()!)).toEqual(['Fees: 2 rows have no amount, so they aren’t counted there.', ...notes(netPart!)]);
    // The first part is by whoever defined the ratio, who is named once.
    expect(netPart!.textContent).not.toContain('Owned by');
    expect(panel()!.textContent!.split('Owned byBob')).toHaveLength(2);
});

it('keeps the note and the row count of a ratio’s part that is one sum and a formula with that formula', async () => {
    const [net] = figure().reads;
    const twice = (metric: string) => ({
        ...{ ...net!, metric, label: `Twice ${metric}`, value: 1_000, arithmetic: { mul: ['charges', 2] } },
        measures: [{ name: 'charges', op: 'sum' as const, value: 500, unit: usd, rows: 3 }],
        // Said of the part and of the whole figure, as the server does.
        missing: [{ metric, measure: 'charges', rows: 1 }],
    });
    const missing = ['a', 'b'].map((metric) => ({ metric, measure: 'charges', rows: 1 }));
    const reads = [twice('a'), twice('b')] as ExplainedFigure['reads'];
    server.explain = () =>
        explained(figure({ value: 1, reads, missing, definition: { ...definition, kind: 'ratio' } as never }));
    await page();
    await open();
    await until(() => lines().length > 0, 'the arithmetic');
    expect(lines().slice(0, 2)).toEqual([
        ['Twice a', '$10.00'],
        ['Divided by Twice b', '$10.00'],
    ]);
    const parts = [...panel()!.querySelectorAll('section')].slice(0, 2);
    for (const part of parts) {
        expect(part.querySelector('.explain-lines tr')!.textContent).toBe('Charges (2 rows)$5.00');
        expect(part.querySelector('.explain-lacking')!.textContent).toBe(
            'Charges: 1 row has no amount, so it isn’t counted there.',
        );
    }
    expect(panel()!.querySelectorAll('.explain-lacking')).toHaveLength(2);
});

it('shows the arithmetic of a figure that is 0 beside another metric, and no counts it can’t be sure of', async () => {
    const [read] = figure().reads;
    const measures = read!.measures.map((one) => ({ ...one, value: null, rows: 0 }));
    const none = { ...read!, value: null, empty: 'no_rows' as const, measures };
    server.explain = () => explained(figure({ value: 0, reads: [none] }));
    await page();
    await open();
    await until(() => lines().length > 0, 'the arithmetic');
    expect(lines()).toEqual([
        ['Charges (0 rows)', '$0.00'],
        ['Refunds (0 rows)', '$0.00'],
        ['Net sales', '$0.00'],
    ]);
    await escape();
    await until(() => !panel(), 'the panel closed');
    server.explain = () => explained(figure({ amountsUnchecked: true }));
    await open();
    await until(() => lines().length > 0, 'the arithmetic');
    expect(lines().map(([label]) => label)).toEqual(['Charges', 'Refunds', 'Net sales']);
    expect(panel()!.querySelector('.explain-lacking')!.textContent).toBe(
        'Some rows may have no amount. They weren’t counted.',
    );
});

it('opens the rows without an amount from the page’s line, goes to them, and shows all of them when asked', async () => {
    const missing = [{ metric: 'net', measure: 'charges', rows: 1 }];
    const { total, regions } = server.run.blocks as Record<string, { result: object }>;
    for (const block of [total!, regions!]) {
        Object.assign(block.result, { totalsMissing: { net: [{ ...missing[0], question: 'q' }] } });
    }
    const [read] = figure().reads;
    server.explain = () => explained(figure({ missing, reads: [{ ...read!, missing }] }));
    const row = { values: { id: 'p9' }, brings: { charges: null }, counted: false };
    server.rows = () => rowsOf({ ...noRows, rows: [row], total: { rows: 1, counted: 0 } }, explainedAt);
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    try {
        await page();
        const line = host.querySelector<HTMLElement>('[data-slot="block-recorded"]')!;
        const button = line.querySelector('button')!;
        button.focus();
        await act(async () => button.click());
        await until(() => !!panel()?.querySelector('.explain-rows'), 'the rows');
        expect(lists().map(({ body }) => body.lacking)).toEqual([['charges']]);
        expect(panel()!.querySelector('.explain-rows > p')!.textContent).toBe('1 row has no amount.');
        // Only once they are there: before, there is nothing to go to.
        expect(into.mock.calls).toEqual([[{ block: 'start' }]]);
        const other = (words: string) => [...panel()!.querySelectorAll('button')].find((b) => b.textContent === words);
        await act(async () => other('Show all rows')!.click());
        await until(() => lists().length === 2, 'all of them');
        expect(lists()[1]!.body).not.toHaveProperty('lacking');
        await until(() => !!other('Show only rows without an amount'), 'the way back');
        expect(into).toHaveBeenCalledTimes(1);
        await escape();
        await until(() => !panel(), 'the panel closed');
        await until(() => document.activeElement === button, 'the focus back on the line’s button');
        // Asked how it is worked out, the panel starts at the top, with all rows.
        await open();
        await until(() => lists().length === 3, 'its rows');
        expect(lists()[2]!.body).not.toHaveProperty('lacking');
        expect(into).toHaveBeenCalledTimes(1);
    } finally {
        Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
});

it('opens the rows of the one part of a ratio its line is of, and of both parts when asked for all', async () => {
    const lacks = [
        { metric: 'refunds', measure: 'charges', rows: 1, question: 'top', part: 0 },
        { metric: 'sales', measure: 'charges', rows: 2, question: 'bottom', part: 1 },
    ];
    const { total } = server.run.blocks as Record<string, { result: object }>;
    Object.assign(total!.result, { totalsMissing: { net: lacks } });
    const [read] = figure().reads;
    const missing = lacks.map(({ metric, measure, rows }) => ({ metric, measure, rows }));
    const reads = missing.map((one, i) => ({ ...read!, label: ['Refunds', 'Sales'][i]!, missing: [one] }));
    server.explain = () =>
        explained(figure({ value: 1, reads, missing, definition: { ...definition, kind: 'ratio' } as never }));
    const row = { values: { id: 'p9' }, brings: { charges: null }, counted: false };
    server.rows = () => rowsOf({ ...noRows, rows: [row], total: { rows: 1, counted: 0 } }, explainedAt);
    await page();
    const buttons = host.querySelectorAll<HTMLButtonElement>(
        '[data-block="total"] [data-slot="block-recorded"] button',
    );
    expect(buttons).toHaveLength(2);
    await act(async () => buttons[1]!.click());
    await until(() => !!panel()?.querySelector('.explain-rows'), 'the rows');
    expect(lists().map(({ body }) => [body.read, body.lacking])).toEqual([[1, ['charges']]]);
    const all = [...panel()!.querySelectorAll('button')].find((one) => one.textContent === 'Show all rows')!;
    await act(async () => all.click());
    await until(() => lists().length === 3, 'both lists');
    expect(
        lists()
            .slice(1)
            .map(({ body }) => [body.read, body.lacking]),
    ).toEqual([
        [0, undefined],
        [1, undefined],
    ]);
});

it('names a row by the number that tells it apart, with the title several have beside it', async () => {
    const field = (name: string, label: string, kind: string) => ({
        ...{ field: name, label, kind, fallback: kind, settings: {} },
    });
    const rows = [1042, 1043].map((no) => ({
        ...{ values: { order_no: no, status: 'placed' }, brings: { net: '5' }, counted: true },
    }));
    const named = {
        numbered: true,
        title: field('order_no', 'Order', 'number'),
        also: field('status', 'Status', 'text'),
    };
    server.rows = () => rowsOf({ ...noRows, ...named, rows, total: { rows: 2, counted: 2 } }, explainedAt);
    await page();
    await openRow(0);
    await until(() => !!panel()?.querySelector('.explain-rows tbody th'), 'its rows');
    const names = [...panel()!.querySelectorAll('.explain-rows tbody th')].map((one) => one.textContent);
    expect(names).toEqual(['Order 1042placed', 'Order 1043placed']);
});

it('works the figure out again, once, when its rows can’t be read any more', async () => {
    server.rows = () => rowsOf({ status: 'no_access', source: 'payments' });
    await page();
    await open();
    await until(() => explains().length === 2 && lists().length === 2, 'the second answer');
    await until(() => !!panel()!.querySelector('[role="alert"]'), 'why there are no rows');
    expect(panel()!.textContent).toContain('Couldn’t read the rows.');
    expect([explains().length, lists().length]).toEqual([2, 2]);
});

/** The table with a region per row, the figures of which aren't the block's total. */
const byRegion = (north: number | null, regions = ['North', 'South']) => {
    const whole = run(125_050);
    const { result: of } = whole.blocks.regions as unknown as { result: ReturnType<typeof result> };
    const regionColumn = { name: 'region', role: 'group', kind: 'text', field: 'region' };
    const rows = regions.map((region) => ({ values: { region, net: region === 'North' ? north : 5, fees: 5 } }));
    const answer = { status: 'ok', result: { ...of, columns: [regionColumn, ...of.columns], rows } };
    return { ...whole, blocks: { ...whole.blocks, regions: answer } } as unknown as DashboardRunResponse;
};
const openRow = async (at: number) => {
    const button = host.querySelectorAll<HTMLButtonElement>('[data-block="regions"] tbody .row-explain button')[at]!;
    await act(async () => button.click());
    await until(() => !!panel(), 'the panel');
    return button;
};

it('explains one row: named in the title, asked for by its key, and compared with that row’s own figure', async () => {
    server.run = byRegion(700);
    server.explain = (metric) => explained(figure({ value: metric === 'net' ? 700 : 5 }));
    await page();
    const button = await openRow(0);
    await until(() => lists().length > 0, 'its rows');
    expect(panel()!.querySelector('h2')!.textContent).toMatch(/^Net sales, North/);
    const row = '["North"]';
    expect(explains().map(({ body }) => body)).toEqual([
        { block: 'regions', metric: 'net', row, at: 1, params: { region: 'north' } },
    ]);
    expect(lists()[0]!.body).toMatchObject({ block: 'regions', metric: 'net', row, read: 0 });
    // The row's figure is the one shown, though the block's total isn't.
    expect(panel()!.textContent).not.toContain('This is now');
    // Another of its figures is of the same row.
    const fees = [...panel()!.querySelectorAll<HTMLButtonElement>('.explain-choice button')][1]!;
    await act(async () => fees.click());
    await until(() => explains().length === 2, 'the other figure');
    expect(explains()[1]!.body).toMatchObject({ metric: 'fees', row });
    await escape();
    await until(() => !panel(), 'the panel to close');
    await until(() => document.activeElement === button, 'the focus back on the row’s button');
});

it('says of one row what the newer version counts otherwise, and asks for no figure', async () => {
    server.run = byRegion(700);
    const recounted = { version: 2, publishedAt: 1, changes: { changes: [{ what: 'table' }] } };
    server.explain = () => {
        const answer = explained(figure({ value: 700 })) as DashboardExplainResponse;
        return { ...answer, metric: { ...answer.metric!, recounted } } as never;
    };
    await page();
    await openRow(0);
    await until(() => panel()!.textContent!.includes('Version 2 reads other data.'), 'the words');
    await until(() => lists().length > 0, 'its rows');
    expect(asked.filter(({ path }) => path.endsWith('/newer/figure'))).toEqual([]);
});

it('says when the row’s figure has changed, or the row is gone, and has the block read again', async () => {
    server.run = byRegion(600);
    server.explain = () => explained(figure({ value: 700 }));
    server.refresh = () => byRegion(700);
    await page();
    const refreshed = () => asked.filter(({ path, body }) => path.endsWith('/run') && body?.blocks).length;
    await openRow(0);
    await until(() => !!panel()!.textContent?.includes('The dashboard shows it too.'), 'the change');
    expect(refreshed()).toBe(1);
    await escape();
    await until(() => !panel(), 'the panel to close');

    server.explain = () => Response.json({ error: 'Gone.', code: 'dashboards.row_not_found' }, { status: 404 });
    server.refresh = () => byRegion(700, ['North']);
    await openRow(1);
    await until(() => !!panel()!.textContent?.includes('South isn’t shown here any more.'), 'that it is gone');
    expect(panel()!.textContent).not.toContain('Try again');
    expect(refreshed()).toBe(2);
    expect(lists()).toHaveLength(1);
});

it('says that a row is gone when it goes between its figure and its rows', async () => {
    server.run = byRegion(700);
    const gone = () => Response.json({ error: 'Gone.', code: 'dashboards.row_not_found' }, { status: 404 });
    server.explain = () => (explains().length > 1 ? gone() : explained(figure({ value: 700 })));
    server.rows = gone;
    await page();
    await openRow(0);
    await until(() => !!panel()!.textContent?.includes('North isn’t shown here any more.'), 'that it is gone');
    expect(panel()!.querySelector('.explain-figure')).toBeNull();
    expect([explains().length, lists().length]).toEqual([2, 1]);
    // The dashboard itself isn't asked about: only the row is gone.
    expect(asked.filter(({ path }) => path === '/api/dashboards/db1')).toHaveLength(1);
});

it('asks as of when the block’s figures were read, for its rows and its query too', async () => {
    server.explain = () => explained(figure({ value: 130_000 }));
    server.refresh = () => ({ ...run(130_000, ['total']), at: 7 });
    await page();
    await open();
    await until(() => lists().length > 0, 'the rows');
    expect([explains()[0]!, lists()[0]!].map(({ body }) => body.at)).toEqual([1, 1]);
    // Read again on its own: that block's moment is another one now, the others' isn't.
    await until(() => panel()!.textContent!.includes('The dashboard shows it too.'), 'the block read again');
    expect(explains()).toHaveLength(1);
    await escape();
    await until(() => !panel(), 'the panel closed');
    await open();
    await until(() => explains().length === 2, 'the figure asked for again');
    await escape();
    await until(() => !panel(), 'the panel closed again');
    await openRow(0);
    await until(() => explains().length === 3, 'a row of the table');
    expect(explains().map(({ body }) => body.at)).toEqual([1, 7, 1]);
});

it('says that a balance on the screen is another than the one recorded that night, and leaves the page as it is', async () => {
    const zone = 'UTC';
    const base = figure().reads[0]!;
    const level = { ...base, kind: 'balance' as const, measures: [], leftOut: [] };
    const night = { day: '2025-11-30', takenAt: Date.parse('2025-11-30T23:12:00Z'), timeZone: zone };
    const note = async (answer: Partial<ExplainedFigure>) => {
        // Dates that still went on when the page was loaded.
        const range = { from: '2025-11-01', to: '2025-11-30', partial: true as const };
        server.explain = () => explained(figure({ recordedZone: zone, range, ...answer }));
        await open();
        await until(() => !!panel()?.querySelector('.explain-figure, .explain-empty'), 'the figure');
        const said = panel()!.querySelector('.explain-note, .explain-empty')?.textContent;
        expect(panel()!.textContent).not.toMatch(/This (?:is now|has changed)/);
        await escape();
        await until(() => !panel(), 'the panel closed');
        return said;
    };
    await page();
    const recorded = { ...level, recorded: night };
    const SHOWED = 'The dashboard showed the figure from when it last loaded.';
    expect(await note({ value: 119_000, reads: [{ ...recorded, value: 119_000 }] })).toBe(
        `${SHOWED} This is the one recorded that night.`,
    );
    expect(await note({ value: 0.02, reads: [base, { ...recorded, value: 119_000 }] })).toBe(
        `${SHOWED} This one uses what was recorded that night.`,
    );
    // The same figure: nothing to add.
    expect(await note({ value: 125_050, reads: [{ ...recorded, value: 125_050 }] })).toBeUndefined();
    const none = { value: null, empty: 'not_sampled' as const };
    const unrecorded = { ...none, reads: [{ ...level, ...none, recorded: { notSampled: {} } }] };
    const NOTHING = `${SHOWED} Nothing was recorded that night, so it can’t be worked out any more.`;
    expect(await note(unrecorded)).toBe(NOTHING);
    // Sales beside a balance that wasn't recorded: whether they were 0 or nothing isn't known.
    expect(await note({ ...none, reads: [{ ...base, value: null, empty: 'no_rows' }] })).toBe(NOTHING);
    // A night that was recorded without it says so itself.
    const without = { value: null, empty: 'no_level' as const };
    expect(await note({ ...without, reads: [{ ...recorded, ...without }] })).toBe(
        'No figure: nothing says how much there was.',
    );
    expect(asked.filter(({ path, body }) => path.endsWith('/run') && body.blocks)).toEqual([]);
    // Where the page has a dash too, there is only the reason.
    act(() => root.render(null));
    server.run = run(null as never);
    await page();
    expect(await note(unrecorded)).toBe('No figure: not recorded at the end of November 2025.');
    // Dates that were over when the page was loaded: its figure was a record's too, and is another now.
    act(() => root.render(null));
    server.run = run(125_050);
    server.explain = () => explained(figure({ value: 119_000, reads: [{ ...recorded, value: 119_000 }] }));
    await page();
    await open();
    await until(() => panel()!.textContent!.includes('This is now $1,190.'), 'the note');
});

it('says to reload a page that was loaded too long ago, until its figures are read again', async () => {
    const code = DASHBOARD_ROUTE_CODES.drawnTooLongAgo;
    const refused = () => Response.json({ error: 'Too long ago.', code }, { status: 409 });
    const reload = () => panel()!.querySelector('.explain-empty')?.textContent;
    const RELOAD = 'Reload the dashboard to see how it’s worked out.';
    const answered = server.explain;
    server.explain = refused;
    await page();
    await open();
    await until(() => !!reload(), 'the refusal');
    expect(panel()!.querySelector('[aria-live]')!.textContent).toBe(RELOAD);
    expect(panel()!.querySelector('[aria-live] button')).toBeNull();
    server.explain = answered;
    server.run = { ...run(125_050), at: 9 };
    await act(async () =>
        [...host.querySelectorAll('button')].find((one) => one.textContent!.includes('Refresh'))!.click(),
    );
    await until(() => !!panel()!.querySelector('.explain-figure'), 'the figure asked for again');
    expect(explains().map(({ body }) => body.at)).toEqual([1, 9]);
    await escape();
    await until(() => !panel(), 'the panel closed');

    // The time runs out between the figure and what it is made of.
    server.rows = refused;
    await open();
    await until(() => reload() === RELOAD, 'the refusal of its rows');
    expect(panel()!.querySelector('.explain-listed, [role="tabpanel"]')).toBeNull();
    await escape();
    await until(() => !panel(), 'the panel closed again');
    server.rows = () => rowsOf(noRows);
    server.query = refused;
    await open();
    await until(() => !!panel()!.querySelector('[role="tab"]'), 'its tabs');
    expect(reload()).toBeUndefined();
    await unfold();
    await tab('Query');
    await until(() => reload() === RELOAD, 'the refusal of its query');
});

it('explains one row of a level’s past by its own record, or says why it has none', async () => {
    const zone = 'America/New_York';
    const base = figure().reads[0]!;
    /** What the panel says of North, and in place of its rows. */
    const said = async (
        value: number | null,
        recorded: ExplainedRecorded,
        empty?: 'not_sampled' | 'no_level',
        ratio = false,
    ) => {
        const none = empty ? { empty } : {};
        const level = { ...base, version: 2, kind: 'balance' as const, measures: [], leftOut: [] };
        const read = { ...level, label: 'Open orders', value, recorded, ...none };
        const more = { at: Date.parse('2025-12-10T12:00:00Z'), timeZone: zone, recordedZone: zone };
        const reads = ratio ? [base, read] : [read];
        server.run = byRegion(value);
        server.explain = () => explained(figure({ value, ...none, ...more, reads }));
        await page();
        await openRow(0);
        await until(() => !!panel()!.querySelector('.explain-listed'), 'the figure');
        const words = [...panel()!.querySelectorAll('.explain [aria-live] p')].map((p) => p.textContent);
        const rows = panel()!.querySelector('.explain-listed section:last-child > :last-child')!.textContent;
        const part = panel()!.querySelector('section[aria-label="Open orders"] p')?.textContent;
        expect(words.join()).not.toMatch(/This (?:is now|has changed)/);
        await escape();
        await until(() => !panel(), 'the panel closed');
        // The next page starts with its own figures.
        act(() => root.render(null));
        return { words, rows, part };
    };
    const DAYS = formatDays('2025-11-01', '2025-11-30');
    const NO_FIGURE = 'There are no rows to show, since no figure was recorded.';
    const night = { day: '2025-11-28', takenAt: Date.parse('2025-11-28T23:12:00-05:00'), timeZone: zone };
    const RECORDED = 'Recorded on November 28 at 11:12 PM, with version 2 of this metric.';

    expect(await said(70_000, night)).toMatchObject({
        words: ['$700', DAYS, RECORDED, 'November 29 and 30 weren’t recorded, so this is the last figure before them.'],
        rows: 'The rows behind this figure weren’t kept, so it can’t be worked out again.',
    });
    expect(explains()[0]!.body).toMatchObject({ block: 'regions', metric: 'net', row: '["North"]' });
    expect(addresses.findLast((url) => url.includes('/explain'))).toMatch(/\/explain\?levels=dated$/);

    // Never recorded by the table's field, which is named as the table names it.
    const never = { notSampled: { never: 'not_a_choice' as const } };
    const BY_REGION = 'Not recorded by Region: only fields with a list of choices are.';
    expect(await said(null, never, 'not_sampled')).toMatchObject({ words: [BY_REGION, DAYS], rows: NO_FIGURE });
    expect(await said(null, never, 'not_sampled', true)).toMatchObject({ words: [BY_REGION, DAYS], part: BY_REGION });

    // That night was recorded, and North wasn't in it: there is no last figure, and none whose rows weren't kept.
    const NOTHING = 'No figure: nothing says how much there was.';
    expect(await said(null, night, 'no_level')).toMatchObject({ words: [NOTHING, DAYS, RECORDED], rows: NO_FIGURE });
    const inRatio = await said(null, night, 'no_level', true);
    expect([inRatio.part, inRatio.rows]).toEqual([NOTHING, NO_FIGURE]);
    // Only a ratio's other part, worked out as always, has rows to ask for.
    expect(lists().every(({ body }) => body.read === 0)).toBe(true);
});

it('closes when the account changes', async () => {
    const router = await page();
    await open();
    await until(() => !!panel(), 'the panel');
    await page('u-bob', router);
    expect(panel()).toBeNull();
});

it('says which days the figure is compared with, and their figure', async () => {
    const compared = (before: number | null) => {
        const { blocks } = server.dashboard.dashboard.definition as unknown as {
            blocks: Record<string, { tiles: Array<Record<string, unknown>> }>;
        };
        blocks.total!.tiles[0]!.comparison = 'net:previous';
        const shown = run(125_050);
        const total = shown.blocks.total as unknown as { result: Record<string, unknown> };
        const of = result(125_050);
        total.result = {
            ...of,
            columns: [...of.columns, { ...money('net:previous'), window: 'previous_period' }],
            totals: { ...of.totals, 'net:previous': before },
            window: { label: 'previous_month', from: '2025-11-01', to: '2025-11-30', partial: false },
            windows: [{ label: 'previous_period', from: '2025-10-01', to: '2025-10-31', partial: false }],
        };
        server.run = shown;
    };
    const says = async () => {
        await page();
        await open();
        await until(() => !!panel()!.querySelector('.explain-figure'), 'the figure');
        return panel()!.textContent!;
    };
    compared(100_000);
    expect(await says()).toContain(`Compared with ${formatDays('2025-10-01', '2025-10-31')}: $1,000`);
    act(() => root.unmount());
    root = createRoot(host);
    compared(null);
    expect(await says()).toContain(`Nothing to compare with in ${formatDays('2025-10-01', '2025-10-31')}.`);
});

it.each([
    ['first', 0],
    ['second', 1],
])('says it of the tile that was clicked, where only the %s of two of one metric is compared', async (_, at) => {
    const { blocks } = server.dashboard.dashboard.definition as unknown as {
        blocks: Record<string, { tiles: object[] }>;
    };
    const [tile] = blocks.total!.tiles;
    const two = [0, 1].map((i) => ({
        ...tile,
        label: `Net ${i}`,
        ...(i === at ? { comparison: 'net:previous' } : {}),
    }));
    blocks.total!.tiles = two;
    const total = server.run.blocks.total as unknown as { result: Record<string, unknown> };
    const of = result(125_050);
    total.result = {
        ...of,
        columns: [...of.columns, { ...money('net:previous'), window: 'previous_period' }],
        totals: { ...of.totals, 'net:previous': 100_000 },
        window: { label: 'previous_month', from: '2025-11-01', to: '2025-11-30', partial: false },
        windows: [{ label: 'previous_period', from: '2025-10-01', to: '2025-10-31', partial: false }],
    };
    await page();
    for (const [i] of two.entries()) {
        await open(i);
        await until(() => !!panel()?.querySelector('.explain-figure'), 'the figure');
        expect(panel()!.textContent!.includes('Compared with')).toBe(i === at);
        await escape();
        await until(() => !panel(), 'it to close');
    }
});

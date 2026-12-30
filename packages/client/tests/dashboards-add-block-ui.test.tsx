// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DashboardResponse } from '@socio/shared/dashboards/api';
import type { WrittenDashboard } from '@socio/shared/dashboards/metric-block';
import type { MetricSummary } from '@socio/shared/metrics/api';
import type { WorkspaceState } from '@socio/shared/types';

import { DashboardPage } from '../src/modules/dashboards/DashboardPage';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// Adding a block to a dashboard by picking a metric: how to show it, what it
// will look like, and the save, as any other change of the dashboard.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const usd = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true } as const;
const net: MetricSummary = {
    ...{ metric: 'net', label: 'Net sales', meaning: 'Payments minus refunds.', kind: 'flow', version: 3 },
    ...{ status: 'published', unit: usd, ownerUserId: 'u-bob', canEdit: false },
};
const choices = {
    ...{ metric: 'net', version: 3, kind: 'flow', label: 'Net sales', dates: 'any', overTime: true },
    splits: [{ field: 'region', label: 'Region' }],
};
const written = (extra: object = {}): WrittenDashboard => ({
    ...{ schema: 1, title: 'Acme', sources: {} },
    layout: { rows: [{ blocks: ['intro'] }] },
    blocks: { intro: { type: 'text', title: 'About', markdown: 'Sales.' } },
    ...extra,
});
const range = {
    parameters: [
        {
            name: 'range',
            label: 'Date range',
            kind: 'window' as const,
            default: 'ytd' as const,
            remember: 'url' as const,
        },
    ],
};

let host: HTMLDivElement;
let root: Root;
let stored: { definition: WrittenDashboard; version: number; status: 'draft' | 'published' };
let problems: object[];
let rows: number;
let puts: Array<{ baseVersion: number; definition: WrittenDashboard }>;
let previews: Array<{ definition: WrittenDashboard; params: object }>;
/** What answers the next saves, before one works. */
let refusals: Array<() => Response>;

const answered = (whole: boolean): DashboardResponse => ({
    schema: 1,
    dashboard: {
        ...{
            id: 'db1',
            title: 'Acme',
            spaceId: null,
            ownerUserId: 'u-ada',
            updatedAt: 1,
            canEdit: true,
            canPublish: false,
        },
        ...{ version: stored.version, status: stored.status },
        definition: whole ? stored.definition : drawn(stored.definition),
    },
    state: null,
});
/** As the server fills its metrics in. */
const drawn = ({ metrics: _, ...def }: WrittenDashboard) => ({
    ...def,
    sources: { payments: { dataset: 'd1', table: 'payments' } },
    blocks: Object.fromEntries(
        Object.entries(def.blocks as Record<string, Record<string, unknown>>).map(([name, block]) => [
            name,
            {
                ...block,
                ...(block.query ? { query: { source: 'payments', measures: [{ name: 'net', op: 'count' }] } } : {}),
                ...(block.tiles ? { tiles: [{ measure: 'net', label: 'Net sales' }] } : {}),
                ...(block.series ? { series: [{ column: 'net', label: 'Net sales' }] } : {}),
                ...(block.type === 'table' ? { columns: [{ column: 'net', label: 'Net sales' }] } : {}),
            },
        ]),
    ),
});
const run = (def: WrittenDashboard) => ({
    ...{ schema: 1, version: stored.version, params: {}, timeZone: 'UTC', checks: [], at: 1 },
    blocks: Object.fromEntries(
        Object.entries(def.blocks as Record<string, { type: string }>).flatMap(([name, { type }]) =>
            type === 'text'
                ? []
                : [
                      [
                          name,
                          {
                              status: 'ok',
                              result: {
                                  engine: 'sqlite',
                                  columns: [
                                      ...(type === 'table' ? [{ name: 'region', role: 'group', kind: 'text' }] : []),
                                      ...(type === 'bar' ? [{ name: 'time', role: 'time', kind: 'date' }] : []),
                                      {
                                          name: 'net',
                                          role: 'measure',
                                          kind: 'currency',
                                          currency: 'USD',
                                          minorUnits: true,
                                      },
                                  ],
                                  rows: Array.from({ length: type === 'tiles' ? 1 : rows }, (_, i) => ({
                                      values: { region: `Region ${i}`, time: `2026-11-0${(i % 9) + 1}`, net: 12_300 },
                                  })),
                                  ...{
                                      totals: { net: 12_300 },
                                      truncated: false,
                                      timeZone: 'UTC',
                                      today: '2026-12-30',
                                  },
                                  ...{ sourceRange: { from: null, to: null }, at: 1, cached: false },
                              },
                          },
                      ],
                  ],
        ),
    ),
});
const conflict = () =>
    Response.json(
        { error: 'Saved since.', code: 'dashboards.conflict', current: answered(true).dashboard },
        { status: 409 },
    );

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    stored = { definition: written(range), version: 1, status: 'draft' };
    [problems, puts, previews, refusals, rows] = [[], [], [], [], 2];
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Element.prototype.scrollIntoView = () => undefined;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
        const [path = '', query = ''] = url.split('?');
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
        if (path === '/api/dashboards/db1' && init.method === 'PUT') {
            puts.push(body);
            const refused = refusals.shift();
            if (refused) {
                return refused();
            }
            stored = { ...stored, definition: body.definition, version: stored.version + 1 };
            return Response.json(answered(true));
        }
        if (path === '/api/dashboards/preview') {
            previews.push(body);
            return Response.json({ ...run(body.definition), definition: drawn(body.definition) });
        }
        const answers: Record<string, () => object> = {
            '/api/dashboards/db1': () => answered(query.includes('form=edit')),
            '/api/dashboards/db1/run': () => run(stored.definition),
            '/api/dashboards/validate': () => ({ ok: !problems.length, problems }),
            '/api/metrics': () => ({ schema: 1, metrics: [net] }),
            '/api/metrics/net/query': () => ({ metric: net, value: 12_300, range: null, timeZone: 'UTC', at: 1 }),
            '/api/metrics/net/choices': () => ({ schema: 1, choices }),
        };
        return Response.json(answers[path]?.() ?? {});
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

const sheet = () => document.querySelector('[data-slot="add-block"]');
const text = () => sheet()?.textContent ?? '';
async function until(check: () => unknown, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}
const button = (label: string, within: ParentNode = document) =>
    [...within.querySelectorAll('button')].find(
        (one) => one.textContent?.includes(label) || one.getAttribute('aria-label') === label,
    );
const choose = (label: string) =>
    act(() =>
        [...document.querySelectorAll('label')]
            .find((one) => one.textContent === label)!
            .querySelector('input')!
            .click(),
    );
function page(on: string[] = ['dashboards', 'metrics']) {
    const shell = {
        workspace: {
            user: { id: 'u-ada', name: 'Ada', role: 'member' },
            flags: { on },
            spaces: [],
            dots: [],
        } as unknown as WorkspaceState,
    } as unknown as Shell;
    const router = createMemoryRouter([{ path: '/dashboards/:id', element: <DashboardPage id="db1" /> }], {
        initialEntries: ['/dashboards/db1'],
    });
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
}
/** Opens the sheet and picks Net sales, with its first preview in. */
async function pick() {
    await until(() => button('Add a block'), 'the page');
    act(() => button('Add a block')!.click());
    await until(() => text().includes('$123'), 'the list');
    act(() => button('Net sales', sheet()!)!.click());
    await until(() => previews.length === 1 && text().includes('Preview ready.'), 'the preview');
}
const add = (label: string) => act(() => button(label, sheet()!)!.click());

it('is there only with metrics on', async () => {
    page(['dashboards']);
    await until(() => button('Edit') ?? document.querySelector('a[href$="/edit"]'), 'the page');
    expect(button('Add a block')).toBeUndefined();
});

it('previews each choice alone, and adds the one chosen', async () => {
    page();
    await pick();
    expect(Object.keys(previews[0]!.definition.blocks)).toEqual(['net']);
    expect(previews[0]!.params).toEqual({ range: 'ytd' });
    choose('Over time');
    await until(() => previews.length === 2 && text().includes('Preview ready.'), 'the chart');
    expect(text()).toContain('Net sales by month');
    choose('Split by Region');
    await until(() => text().includes('Region 1'), 'the table');
    // What was shown before is there again without asking.
    choose('One figure');
    choose('Split by Region');
    expect(previews).toHaveLength(3);
    const { violations } = await axe.run(sheet()!, { rules: { region: { enabled: false } } });
    expect(violations.map(({ id }) => id)).toEqual([]);
    expect(text()).not.toContain('Everyone who can open it');
    add('Add to dashboard');
    await until(() => !sheet(), 'the save');
    expect(puts).toHaveLength(1);
    const [{ baseVersion, definition }] = puts as [(typeof puts)[0]];
    expect(baseVersion).toBe(1);
    expect(definition.blocks.net).toEqual(previews[2]!.definition.blocks.net);
    expect(definition.layout.rows).toEqual([{ blocks: ['intro'] }, { blocks: ['net'] }]);
    // The person is taken to it.
    await until(() => document.activeElement?.id === 'block-net', 'the new block');
});

it('says before the button that others see it at once, and that the dashboard gets a date range', async () => {
    stored = { ...stored, status: 'published', definition: written() };
    page();
    await pick();
    expect(document.querySelector('.add-block-notice')!.textContent).toBe(
        'This gives the dashboard a date range, the last 90 days. Blocks already on it keep their own dates. Everyone who can open it sees the new block right away.',
    );
    expect(button('Add and publish', sheet()!)).toBeDefined();
});

it('adds no table with more rows than anyone reads', async () => {
    rows = 51;
    page();
    await pick();
    choose('Split by Region');
    await until(() => text().includes('more than 50 rows'), 'the refusal');
    const blocked = button('Add to dashboard', sheet()!)!;
    expect(blocked.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(blocked.getAttribute('aria-describedby')!)).not.toBeNull();
    add('Add to dashboard');
    expect(puts).toEqual([]);
});

it('puts the block on what someone else saved meanwhile', async () => {
    page();
    await pick();
    stored = { ...stored, version: 5, definition: written({ ...range, title: 'Acme, renamed' }) };
    refusals = [conflict];
    add('Add to dashboard');
    await until(() => !sheet(), 'the save');
    expect(puts.map(({ baseVersion }) => baseVersion)).toEqual([1, 5]);
    expect(puts[1]!.definition.title).toBe('Acme, renamed');
});

it('has the person look again when that changes who sees it', async () => {
    page();
    await pick();
    stored = { ...stored, version: 5, status: 'published' };
    refusals = [conflict];
    add('Add to dashboard');
    await until(() => text().includes('Someone changed this dashboard'), 'the notice');
    expect(puts).toHaveLength(1);
    expect(text()).toContain('Everyone who can open it sees the new block right away.');
    await until(() => text().includes('Preview ready.'), 'the preview');
    add('Add and publish');
    await until(() => !sheet(), 'the save');
    expect(puts[1]!.baseVersion).toBe(5);
});

it('says why a save was refused, and keeps what was chosen', async () => {
    page();
    await pick();
    refusals = [
        () =>
            Response.json(
                {
                    ...{ error: 'Checks.', code: 'dashboards.checks_failing' },
                    checks: [{ name: 'c', label: 'Payments have a region', status: 'fail' }],
                },
                { status: 409 },
            ),
        () =>
            Response.json(
                {
                    ...{ error: 'Problems.', code: 'dashboards.invalid' },
                    problems: [{ path: '$.metrics.net', code: 'metric_draft', message: '"net" is still a draft.' }],
                },
                { status: 400 },
            ),
    ];
    add('Add to dashboard');
    await until(() => text().includes('Payments have a region'), 'the check');
    add('Add to dashboard');
    await until(() => text().includes('The block wasn’t added.'), 'the problem');
    expect(sheet()!.querySelector('[role="alert"] li')).not.toBeNull();
    add('Add to dashboard');
    await until(() => !sheet(), 'the save');
});

it('says first when nothing can be added, since the person can’t read it all', async () => {
    problems = [{ path: '$.metrics.other', code: 'metric_unread', message: 'You can’t read it.' }];
    page();
    await until(() => button('Add a block'), 'the page');
    act(() => button('Add a block')!.click());
    await until(() => text().includes('You can’t read all the data on this dashboard'), 'the reason');
    expect(sheet()!.querySelector('li')).toBeNull();
});

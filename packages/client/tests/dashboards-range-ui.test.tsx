// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DashboardRunResponse } from '@socio/shared/dashboards/api';
import { salesDashboard, salesRun } from '@socio/shared/dashboards/definition-fixtures';

import { DashboardPage } from '../src/modules/dashboards/DashboardPage';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// One date range for the whole dashboard: chosen over the blocks, kept in the
// link, the figures before it shown under their own range until the new ones
// are there, and back to it when those can't be read.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const LAST_30 = { last_n: { count: 30, unit: 'day' } };
const follow = <T extends { query: object }>(block: T) => ({
    ...block,
    query: { ...block.query, window: { $param: 'range' } },
});
const { by_month, by_region, kpis } = salesDashboard.blocks;
const definition = {
    ...salesDashboard,
    parameters: [
        ...salesDashboard.parameters,
        { name: 'range', label: 'Date range', kind: 'window', default: LAST_30, remember: 'url' },
    ],
    blocks: {
        ...salesDashboard.blocks,
        by_month: { ...follow(by_month), unverifiedWhen: ['every_region'] },
        by_region: follow(by_region),
        kpis: { ...kpis, query: { ...kpis.query, window: 'this_month' } },
    },
};
const shell = {
    workspace: {
        user: { id: 'u-ada', name: 'Ada', role: 'admin' },
        flags: { on: ['dashboards'] },
        spaces: [],
        dots: [],
    },
} as unknown as Shell;

let host: HTMLDivElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;
let runs: Array<{ range: unknown; signal: AbortSignal }>;
let answer: (params: Record<string, unknown>) => Promise<Response> | Response;
/** A run's answer: over another range than the default, what follows the range and its check count differently. */
const ran = (params: Record<string, unknown>): DashboardRunResponse => {
    const run = { ...salesRun, params: { ...salesRun.params, ...params } };
    const { kpis: fixed, ...following } = run.blocks;
    const other = JSON.stringify(params.range ?? LAST_30) !== JSON.stringify(LAST_30);
    return (
        other
            ? {
                  ...run,
                  blocks: { kpis: fixed, ...JSON.parse(JSON.stringify(following).replaceAll('431060', '777770')) },
                  checks: JSON.parse(JSON.stringify(run.checks).replaceAll('18204', '20001')),
              }
            : run
    ) as DashboardRunResponse;
};

beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    runs = [];
    answer = (params) => Response.json(ran(params));
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const { pathname } = new URL(input, 'http://app.test');
        if (pathname.endsWith('/run')) {
            const { params } = JSON.parse(String(init!.body)) as { params: Record<string, unknown> };
            runs.push({ range: params.range, signal: init!.signal! });
            return answer(params);
        }
        const dashboard = { id: 'db1', title: 'Acme sales', spaceId: null, ownerUserId: 'u-ada', definition };
        return Response.json(
            pathname === '/api/dashboards/db1'
                ? { schema: 1, dashboard: { ...dashboard, status: 'published', version: 3, updatedAt: 1 }, state: null }
                : {},
        );
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    router = createMemoryRouter([{ path: '/dashboards/:id', element: <DashboardPage id="db1" /> }], {
        initialEntries: ['/dashboards/db1'],
    });
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
    await until(() => !!rows(), 'the figures');
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await wait(10);
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}
const rows = () => document.querySelector('[data-block="by_region"] tbody tr');
const blockText = (name: string) => document.querySelector(`[data-block="${name}"]`)!.textContent!;
/** What the page shows of one range: a figure that follows it, its check's, and one with dates of its own. */
const figures = () => [
    blockText('by_region').match(/\$(431,060|777,770)/)?.[0],
    blockText('checks').match(/18,204|20,001/)?.[0],
    blockText('kpis').includes('$1,418,240'),
];
const OLD = ['$431,060', '18,204', true];
const NEW = ['$777,770', '20,001', true];
const control = () => document.querySelector<HTMLButtonElement>('[data-slot="dashboard-range"] button')!;
const still = () => document.querySelector('[data-slot="dashboard-range-shown"]')?.textContent;
const line = () => document.querySelector('[data-slot="dashboard-kept"]')!.textContent!;
const note = (name: string) =>
    document.querySelector(`[data-block="${name}"] [data-slot="block-dates"]`)?.textContent ?? null;
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)!;
const choose = async (text: string) => {
    act(() => control().click());
    await until(() => !!button(text), text);
    act(() => button(text).click());
};

it('opens on its default, changes for every block at once, and goes in the link', async () => {
    expect(control().textContent).toContain('Last 30 days');
    expect(runs.map(({ range }) => range)).toEqual([LAST_30]);
    // Not among the other settings.
    expect(document.querySelector('[data-param="range"]')).toBeNull();
    expect(document.querySelector('[data-param="channel"]')).not.toBeNull();
    let release = () => {};
    answer = (params) => new Promise((resolve) => (release = () => resolve(Response.json(ran(params)))));
    await choose('Last 90 days');
    expect(router.state.location.search).toBe('?param.range=last_90_day');
    // The figures stay, under the range they are for.
    expect(figures()).toEqual(OLD);
    expect(control().textContent).toContain('Last 90 days');
    expect(still()).toBe('Loading. The figures are still for the last 30 days.');
    await until(() => runs.length === 2, 'the run');
    await act(async () => release());
    await until(() => still() === undefined, 'the new figures');
    expect(figures()).toEqual(NEW);
    expect(control().textContent).toContain('Last 90 days');
    // Back at its default, the link is plain again.
    answer = (params) => Response.json(ran(params));
    await choose('Last 30 days');
    await until(() => runs.length === 3 && still() === undefined, 'the default');
    expect(router.state.location.search).toBe('');
});

it('offers the quarters, in the link too', async () => {
    await choose('This quarter');
    await until(() => runs.length === 2 && still() === undefined, 'the run');
    expect(control().textContent).toContain('This quarter');
    expect(router.state.location.search).toBe('?param.range=this_quarter');
    await choose('Last quarter');
    await until(() => runs.length === 3 && still() === undefined, 'the run');
    expect(runs.map(({ range }) => range).slice(1)).toEqual(['this_quarter', 'previous_quarter']);
});

it('names what the figures are for when a server that doesn’t know the range answers with the default', async () => {
    answer = (params) => Response.json(ran({ ...params, range: LAST_30 }));
    await choose('Last quarter');
    await until(() => runs.length === 2 && still() === undefined, 'the run');
    expect(runs[1]!.range).toBe('previous_quarter');
    expect(control().textContent).toContain('Last 30 days');
    expect(control().textContent).not.toContain('quarter');
    expect(figures()).toEqual(OLD);
    act(() => control().click());
    await until(() => !!button('Last quarter'), 'the menu');
    expect(button('Last 30 days').getAttribute('aria-current')).toBe('true');
});

it('stops only the chart a range is too long for, says what to do, and leaves the range as chosen', async () => {
    answer = (params) => {
        const run = ran(params);
        const code = 'dataspace.spec_too_many_buckets' as const;
        const by_month = {
            status: 'error',
            code,
            message: 'Too many days for one block: at most 400.',
            step: 'day',
        } as const;
        return Response.json({ ...run, blocks: { ...run.blocks, by_month } });
    };
    await choose('Last 12 months');
    await until(() => runs.length === 2 && still() === undefined, 'the run');
    expect(blockText('by_month')).toContain('Too many days for this chart. Choose a shorter range.');
    // They may edit it: how many it takes is said too.
    expect(document.querySelector('[data-block="by_month"] [data-slot="block-error-hint"]')?.textContent).toBe(
        'Too many days for one block: at most 400.',
    );
    expect(document.querySelector('[data-block="by_month"] .chart-legend')).toBeNull();
    expect(document.querySelectorAll('.block-state[data-state="error"]')).toHaveLength(1);
    // Everything else has the new range's figures.
    expect(figures()).toEqual(NEW);
    expect(control().textContent).toContain('Last 12 months');
    expect(router.state.location.search).toBe('?param.range=trailing_12_months');
    expect(document.body.textContent).not.toContain('The figures are for');
});

it('asks only once for quick choices, and cancels the run before', async () => {
    answer = () => new Promise(() => {});
    await choose('This month');
    await until(() => runs.length === 2, 'the first');
    await choose('Last 7 days');
    expect(runs[1]!.signal.aborted).toBe(true);
    await choose('Last 90 days');
    await until(() => runs.length === 3, 'the last');
    await wait(350);
    expect(runs.map(({ range }) => range).slice(1)).toEqual(['this_month', { last_n: { count: 90, unit: 'day' } }]);
});

it('asks for nothing when quick choices come back to the range it shows, and once for one after it', async () => {
    await choose('Last 90 days');
    await choose('Last 30 days');
    expect(still()).toBeUndefined();
    expect(figures()).toEqual(OLD);
    await wait(350);
    expect(runs).toHaveLength(1);
    await choose('Last 90 days');
    await choose('Last 30 days');
    await choose('Last 7 days');
    await until(() => runs.length === 2, 'the run');
    await wait(350);
    expect(runs.map(({ range }) => range).slice(1)).toEqual([{ last_n: { count: 7, unit: 'day' } }]);
    // One already asked for is canceled, and its late answer isn't drawn.
    let release = () => {};
    answer = (params) => new Promise((resolve) => (release = () => resolve(Response.json(ran(params)))));
    await choose('Last 30 days');
    await until(() => runs.length === 3, 'the run of the default');
    await choose('Last 7 days');
    expect(runs[2]!.signal.aborted).toBe(true);
    await act(async () => release());
    await wait(350);
    expect(runs).toHaveLength(3);
    expect(figures()).toEqual(NEW);
});

it.each([
    [401, 'auth.required'],
    [403, 'http.forbidden'],
    [404, 'dashboards.not_found'],
])('keeps no figure, check or offer once the person can’t read the dashboard (%i)', async (status, code) => {
    answer = () => Response.json({ error: 'No.', code }, { status });
    await choose('Last 90 days');
    await until(() => !rows(), 'the figures gone');
    // As when it is opened without access: why, and nothing of the dashboard.
    expect(document.querySelectorAll('[data-block], [data-slot="dashboard-range"], .status-pill')).toHaveLength(0);
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/431,060|1,418,240|18,204|Couldn’t load the last/);
    await wait(350);
    expect(runs).toHaveLength(2);
});

it('names a rolling month and the calendar month before this one differently', async () => {
    const warned = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(() => router.navigate('/dashboards/db1?param.range=last_1_month'));
    await until(() => runs.length === 2 && still() === undefined, 'the run');
    expect(control().textContent).toContain('Past month');
    act(() => control().click());
    await until(() => !!button('Last month'), 'the menu');
    expect(button('Past month').getAttribute('aria-current')).toBe('true');
    expect(button('Last month').getAttribute('aria-current')).toBeNull();
    expect(warned.mock.calls.filter(([text]) => String(text).includes('same key'))).toEqual([]);
    warned.mockRestore();
});

it('goes back to the range it shows when another can’t be read, says so, and tries that one again', async () => {
    answer = () => Response.json({ error: 'Too many.', code: 'http.rate_limited' }, { status: 429 });
    await choose('Last 90 days');
    await until(() => line() !== '', 'the line');
    expect(line().replace(/from .*/, 'from T')).toBe(
        'Couldn’t load the last 90 days: too much was asked for at once. The figures are for the last 30 days, from T',
    );
    expect(control().textContent).toContain('Last 30 days');
    expect(still()).toBeUndefined();
    expect(router.state.location.search).toBe('');
    expect(figures()).toEqual(OLD);
    // Going back asks for nothing.
    await wait(350);
    expect(runs).toHaveLength(2);
    answer = () => new Response('no', { status: 500 });
    act(() => button('Try again').click());
    await until(() => runs.length === 3 && line().startsWith('Couldn’t load the last 90 days. '), 'the other failure');
    answer = (params) => Response.json(ran(params));
    act(() => button('Try again').click());
    await until(() => runs.length === 4 && line() === '', 'the figures');
    expect(control().textContent).toContain('Last 90 days');
    expect(router.state.location.search).toBe('?param.range=last_90_day');
});

it('takes two dates only once applied, and never backwards', async () => {
    act(() => control().click());
    await until(() => !!button('Apply'), 'the menu');
    const [from, to] = [...document.querySelectorAll<HTMLInputElement>('form input[type="date"]')];
    const type = (input: HTMLInputElement, value: string) =>
        act(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
    type(from!, '2026-03-10');
    type(to!, '2026-03-01');
    expect(button('Apply').disabled).toBe(true);
    expect(document.querySelector('form [role="alert"]')!.textContent).toBe('The first date is after the last.');
    type(to!, '2026-03-31');
    await wait(350);
    expect(runs).toHaveLength(1);
    act(() => button('Apply').click());
    await until(() => runs.length === 2, 'the run');
    expect(runs[1]!.range).toEqual({ between: ['2026-03-10', '2026-03-31'] });
    expect(router.state.location.search).toContain('param.range=2026-03-10..2026-03-31');
    expect(control().textContent).toMatch(/Mar 10\s–\s31, 2026/);
});

it('says which blocks and checks have dates of their own', () => {
    expect(note('kpis')).toBe('Its own dates: this month');
    // It follows the range; its check covers every date.
    expect(note('by_month')).toBe('Checked for all dates');
    expect(note('by_region')).toBeNull();
    // It quotes this month's sales; the payouts' difference has no figure in this run.
    expect(note('summary')).toBe('Its own dates: this month');
    expect(note('notes')).toBeNull();
    expect(document.querySelector('[data-block="checks"]')!.textContent).toContain('Covers all dates');
});

it('proposes a shorter range where a block took too long, and only where it follows the range', async () => {
    const refused = { status: 'error' as const, code: 'dataspace.analytics_query_timeout' as const, message: 'Slow.' };
    answer = (params) => {
        const run = ran(params);
        const blocks = Object.fromEntries(Object.keys(run.blocks).map((name) => [name, refused]));
        return Response.json({ ...run, blocks });
    };
    const said = (name: string) => document.querySelector(`[data-block="${name}"] [data-state="error"]`)?.textContent;
    await choose('Last 90 days');
    await until(() => !!said('by_region'), 'the refusals');
    expect(said('by_region')).toContain('It took too long to read. Choose a shorter date range.');
    expect(said('kpis')).toContain('It took too long to read.');
    expect(said('kpis')).not.toContain('shorter');
    // Which dates it is that weren't read; nothing of what they are checked for.
    expect(note('kpis')).toBe('Its own dates: this month');
    expect([note('by_region'), note('by_month')]).toEqual([null, null]);
});

it('says nothing of the dates of a check over data the person can’t read', async () => {
    const list = () => document.querySelector('[data-block="checks"]')!.textContent!;
    answer = (params) =>
        Response.json({
            ...ran(params),
            checks: salesRun.checks.map((check) => ({ ...check, status: 'unknown', reasonCode: 'no_access' })),
        });
    await choose('Last 90 days');
    await until(() => list().includes('You don’t have access to the data this check reads.'), 'the reason');
    expect(list()).not.toContain('Covers');
});

it('doesn’t let the pill say more than its checks cover', async () => {
    const pill = () => document.querySelector('[data-slot="page-header"] .status-pill, .status-pill')!.textContent;
    const passing = (params: Record<string, unknown>) => ({
        ...ran(params),
        checks: salesRun.checks.map((check) => ({ ...check, status: 'pass' as const })),
    });
    answer = (params) => Response.json(passing(params));
    await choose('This month');
    await until(() => pill() === 'All checks pass for their own dates', 'the pill');
});

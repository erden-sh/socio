// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { BlockAnswer } from '@socio/shared/dashboards/api';
import { formatDays } from '@socio/shared/dashboards/blocks';
import type { VersionComparison } from '@socio/shared/dashboards/newer-version';
import type { WorkspaceState } from '@socio/shared/types';

import CompareRoute from '../src/modules/dashboards/Compare.route';
import { CompareVersions } from '../src/modules/dashboards/CompareVersions';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// A dashboard's metrics beside their newer versions, and the one save that moves it.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const shell = {
    workspace: {
        user: { id: 'u-ada', name: 'Ada', role: 'admin' },
        ...{ flags: { on: ['dashboards'] }, spaces: [], dots: [] },
    } as unknown as WorkspaceState,
} as unknown as Shell;

const USD = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true } as const;
const NOVEMBER = { from: '2025-11-01', to: '2025-11-30' };
const tile = (metric: string, value: number | null, more: object = {}, column: object = {}): BlockAnswer =>
    ({
        status: 'ok',
        result: {
            columns: [{ name: metric, kind: 'currency', currency: 'USD', minorUnits: true, ...column }],
            ...{ rows: [], totals: { [metric]: value }, window: NOVEMBER, today: '2025-12-30', ...more },
        },
    }) as unknown as BlockAnswer;
const comparisonOf = (metric: string, label: string, more: Partial<VersionComparison> = {}): VersionComparison => ({
    metric,
    from: { version: 2, label, meaning: 'Before.', unit: USD },
    to: { version: 3, label, meaning: 'After.', unit: USD },
    changes: [{ what: 'leaves_out', added: ['Test orders', 'Refunds'], removed: [], changed: [] }],
    figures: [{ blocks: [{ block: 'total' }], from: tile(metric, 142_600_00), to: tile(metric, 140_100_00) }],
    ...{ more: 0, ratios: [], at: 1, ...more },
});
const info = (label: string, newer: object | null = { version: 3 }) => ({
    ...{ version: 2, label, meaning: 'M.', ownerUserId: 'u-bob', reads: true, unit: USD },
    ...(newer ? { newer } : {}),
});
const NORTH = { field: 'region', op: 'is' as const, value: 'North' };
const definition = {
    ...{ schema: 1, title: 'Acme', sources: {}, layout: { rows: [{ blocks: ['total', 'regions'] }] } },
    metrics: { net: { version: 2 }, orders: { version: 2 } },
    blocks: { total: { type: 'tiles', title: 'Totals' }, regions: { type: 'table', title: 'By region' } },
};

let host: HTMLDivElement;
let root: Root;
let sent: Array<{ at: string; body: Record<string, unknown> }>;
let server: {
    version: number;
    canEdit: boolean;
    status: string;
    names: Record<string, unknown>;
    blocks: Record<string, unknown>;
    compare: (metric: string) => unknown;
    problems: (metrics: Record<string, { version: number }>) => unknown[];
    save: () => Response | Promise<Response>;
    /** Holds back the next answer to a request, worked out when it came, until it is let go. */
    held: Map<string, { nth: number; until: Promise<void> }>;
};
const dashboard = () => ({
    schema: 1,
    dashboard: {
        ...{ id: 'db1', title: 'Acme', spaceId: 's1', ownerUserId: 'u-ada', updatedAt: 1, canEdit: server.canEdit },
        ...{
            status: server.status,
            version: server.version,
            definition: { ...definition, blocks: server.blocks },
            metrics: { names: server.names, blocks: {} },
        },
    },
    state: null,
});

function answerTo(at: string, body: Record<string, unknown>): Response | Promise<Response> {
    switch (at) {
        case 'GET /db1':
            return Response.json(dashboard());
        case 'POST /db1/newer/compare': {
            const { version } = server;
            const found = server.compare(body.metric as string);
            return found instanceof Response ? found : Response.json({ schema: 1, version, comparison: found });
        }
        case 'POST /validate': {
            const problems = server.problems((body.definition as typeof definition).metrics);
            return Response.json({ ok: !problems.length, problems });
        }
        case 'PUT /db1':
            return server.save();
        case 'PUT /db1/newer': {
            for (const [metric, version] of Object.entries(body.keep as Record<string, number | null>)) {
                const { newer, ...rest } = server.names[metric] as { newer?: { version: number; kept?: true } };
                // As the server: a late one never undoes one for a newer version.
                const kept = newer && version !== null && (newer.kept || version >= newer.version);
                server.names[metric] = {
                    ...rest,
                    ...(newer ? { newer: { version: newer.version, ...(kept ? { kept } : {}) } } : {}),
                };
            }
            return Response.json(dashboard());
        }
        default:
            return Response.json(dashboard());
    }
}
/** The next answer to `at`, or the `nth` one, comes once this is called. */
function hold(at: string, nth = 1) {
    let go = () => {};
    server.held.set(at, { nth, until: new Promise<void>((resolve) => (go = resolve)) });
    return () => act(async () => go());
}

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    sent = [];
    server = {
        ...{
            version: 7,
            canEdit: true,
            status: 'published',
            names: { net: info('Net sales'), orders: info('Orders', null) },
        },
        held: new Map(),
        blocks: definition.blocks,
        compare: (metric) => comparisonOf(metric, metric === 'net' ? 'Net sales' : 'Orders'),
        problems: () => [],
        save: () => Response.json(dashboard()),
    };
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const { pathname } = new URL(input, 'http://app.test');
        const body = init?.body ? (JSON.parse(init.body as string) as Record<string, never>) : {};
        const at = `${init?.method ?? 'GET'} ${pathname.replace('/api/dashboards', '')}`;
        if (init?.method && init.method !== 'GET') {
            sent.push({ at, body });
        }
        const answer = answerTo(at, body);
        const held = server.held.get(at);
        if (held && --held.nth === 0) {
            server.held.delete(at);
            await held.until;
        }
        return answer;
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

const text = () => host.textContent;
async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 300; i++) {
        if (check()) {
            return;
        }
        await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    }
    throw new Error(`Never came: ${what}\n${text()}`);
}
const open = async (shows = 'What changed') => {
    const router = createMemoryRouter(
        [
            { path: '/dashboards/:id/compare', element: <CompareVersions id="db1" /> },
            { path: '/dashboards/:id', element: <p>The dashboard</p> },
            { path: '/elsewhere', element: <p>Elsewhere</p> },
        ],
        { initialEntries: ['/dashboards/db1/compare'] },
    );
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
    await until(() => text().includes(shows), shows);
    return router;
};
const button = (name: string) =>
    [...host.querySelectorAll('button')].find((one) => one.textContent === name || one.ariaLabel === name)!;
const click = async (name: string) => act(async () => button(name).click());
const cells = () =>
    [...host.querySelectorAll('tbody tr')].map((row) =>
        [...row.querySelectorAll('td')].map((cell) => cell.textContent),
    );
const heads = () =>
    [...host.querySelectorAll('tbody th')].map((head) => [...head.children].map((one) => one.textContent));
const posted = (at: string) => sent.filter((one) => one.at === at).map(({ body }) => body);

it('puts both figures and their difference side by side, with what changed', async () => {
    const orders = [{ block: 'total' }, { block: 'regions', detail: true as const }];
    server.compare = () =>
        comparisonOf('net', 'Net sales', {
            figures: [
                { blocks: orders, from: tile('net', 142_600_00), to: tile('net', 140_100_00) },
                {
                    blocks: [{ block: 'regions' }],
                    filter: NORTH,
                    from: tile('net', 500),
                    to: tile('net', 500, { window: undefined }),
                },
            ],
            more: 2,
            ratios: [{ metric: 'rate', label: 'Refund rate', uses: 2 }],
        });
    await open();
    expect(cells()).toEqual([
        ['$142,600', '$140,100', '−$2,500'],
        ['$5', '$5', 'The same'],
    ]);
    await until(() => text().includes('Only where'), 'the condition');
    expect(heads()).toEqual([
        [formatDays(NOVEMBER.from, NOVEMBER.to), 'Shown in Totals and rows of By region'],
        ['Now', 'Only where region is North', 'Shown in By region'],
    ]);
    expect(text()).toContain('It now also leaves out “Test orders” and “Refunds”.');
    expect(text()).toContain('2 more figures on this dashboard aren’t compared here.');
    expect(text()).toContain('Refund rate still uses version 2 of Net sales.');
    // Only what has a newer version is worked out.
    expect(posted('POST /db1/newer/compare')).toEqual([{ metric: 'net' }]);
});

it('shows no difference where there is none to tell', async () => {
    const percent = { kind: 'percent', currency: undefined };
    const pair = (from: BlockAnswer, to: BlockAnswer, block = 'total') => ({ blocks: [{ block }], from, to });
    server.compare = () =>
        comparisonOf('net', 'Net sales', {
            figures: [
                pair(tile('net', 0.171, {}, percent), tile('net', 0.18, {}, percent)),
                // Euros now.
                pair(tile('net', 500), tile('net', 400, {}, { currency: 'EUR' }), 'regions'),
                pair(tile('net', 500), tile('net', null, { totalsEmpty: { net: 'no_rows' } }), 'a'),
                pair({ status: 'no_access', source: 'net' }, tile('net', 500), 'b'),
            ],
        });
    await open();
    expect(cells()).toEqual([
        ['17.1%', '18%', '+0.9 pts'],
        ['$5', '€4', '–'],
        ['$5', '–', '–'],
        ['No access', '$5', '–'],
    ]);
    expect(heads()[2]!.at(-1)).toMatch(/^Version 3: .*no rows/i);

    server.compare = () => comparisonOf('net', 'Net sales', { unsteady: true });
    act(() => root.unmount());
    root = createRoot(host);
    await open('The data changed while');
    expect(cells()).toEqual([['$142,600', '$140,100', '–']]);
    server.compare = () => comparisonOf('net', 'Net sales');
    await click('Compare again');
    await until(() => text().includes('−$2,500'), 'the difference');
});

it('keeps a version for the person, and tries a failed comparison again', async () => {
    server.names.orders = info('Orders');
    server.compare = (metric) =>
        metric === 'net' ? comparisonOf('net', 'Net sales') : Response.json({ error: 'No.' }, { status: 500 });
    await open('Try again');
    server.compare = (metric) => comparisonOf(metric, 'Orders');
    await click('Try again');
    await until(() => host.querySelectorAll('table').length === 2, 'both');
    await click('Move Net sales to version 3');
    await click('Keep version 2 of Net sales');
    const kept = 'You’re keeping version 2. You’ll hear again when there’s a version 4.';
    await until(() => text().includes(kept), 'what that means');
    expect(button('Move Net sales to version 3').ariaChecked).toBe('false');
    expect(button('Keep version 2 of Net sales')).toBeUndefined();
    await click('Tell me about Net sales again');
    await until(() => !text().includes(kept), 'the way back');
    expect(button('Keep version 2 of Net sales')).toBeDefined();
    expect(posted('PUT /db1/newer')).toEqual([
        { keep: { net: 3 }, version: server.version },
        { keep: { net: null }, version: server.version },
    ]);
});

it('keeps two versions pressed at once', async () => {
    server.names.orders = info('Orders');
    await open();
    await until(() => host.querySelectorAll('table').length === 2, 'both');
    await click('Move Net sales to version 3');
    await click('Move Orders to version 3');
    expect(host.querySelectorAll('[aria-checked="true"]')).toHaveLength(2);
    act(() => {
        button('Keep version 2 of Net sales').click();
        button('Keep version 2 of Orders').click();
    });
    await until(() => text().split('You’re keeping version 2.').length === 3, 'both kept');
    // Neither moves with a save any more.
    expect(host.querySelectorAll('[aria-checked="true"]')).toHaveLength(0);
    expect(posted('PUT /db1/newer')).toEqual([
        { keep: { net: 3 }, version: server.version },
        { keep: { orders: 3 }, version: server.version },
    ]);
});

it('starts over when the dashboard is saved, or a metric published, while the last figures are read', async () => {
    let reads = 0;
    server.compare = () => {
        const { version } = (server.names.net as { newer: { version: number } }).newer;
        if (!reads++) {
            // Someone saves it once this comparison has begun: its answer still names the version it began with.
            queueMicrotask(() => {
                server.version = 8;
                server.names.net = info('Net sales, saved');
            });
        } else if (reads === 2) {
            queueMicrotask(() => (server.names.net = info('Net sales, saved', { version: 4 })));
        }
        const { to, ...rest } = comparisonOf('net', 'Net sales');
        return { ...rest, to: { ...to, version } };
    };
    await open('What changed in version 4');
    expect(text()).toContain('Net sales, saved');
    expect(posted('POST /db1/newer/compare')).toHaveLength(3);
    await click('Keep version 2 of Net sales, saved');
    expect(posted('PUT /db1/newer')).toEqual([{ keep: { net: 4 }, version: server.version }]);
});

it('says what is there now when a newer version came before they kept theirs', async () => {
    server.compare = () => {
        const { version } = (server.names.net as { newer: { version: number } }).newer;
        const { to, ...rest } = comparisonOf('net', 'Net sales');
        return { ...rest, to: { ...to, version } };
    };
    await open('What changed in version 3');
    server.names.net = info('Net sales', { version: 4 });
    await click('Keep version 2 of Net sales');
    await until(() => text().includes('What changed in version 4'), 'the newer one');
    // They keep it over the one they saw, not over this one.
    expect(posted('PUT /db1/newer')).toEqual([{ keep: { net: 3 }, version: server.version }]);
    expect(text()).not.toContain('You’re keeping');
    expect(button('Keep version 2 of Net sales')).toBeDefined();
});

it('compares again when the dashboard was saved, or another metric published, by the time they kept theirs', async () => {
    server.names.orders = info('Orders');
    server.compare = (metric) => {
        const { label, version, newer } = server.names[metric] as ReturnType<typeof info> & {
            newer: { version: number };
        };
        const { from, to, ...rest } = comparisonOf(metric, label);
        return { ...rest, from: { ...from, version }, to: { ...to, version: newer.version } };
    };
    await open();
    await until(() => host.querySelectorAll('table').length === 2, 'both');
    // Someone moves it to version 3 of Net sales, which has a version 4.
    server.version = 8;
    server.names.net = { ...info('Net sales', { version: 4, kept: true }), version: 3 };
    await click('Keep version 2 of Net sales');
    await until(() => text().includes('You’re keeping version 3.'), 'the dashboard as it is now');
    await until(() => host.querySelectorAll('table').length === 2, 'both again');
    expect(text()).not.toContain('You’re keeping version 2.');
    // Another metric than the one they keep.
    server.names.orders = info('Orders', { version: 5 });
    await click('Tell me about Net sales again');
    await until(() => text().includes('What changed in version 5'), 'the newer orders');
});

it('shows the dashboard as it is when a metric that can’t be compared has left it', async () => {
    server.names.orders = info('Orders');
    server.compare = (metric) =>
        metric === 'net' ? comparisonOf('net', 'Net sales') : Response.json({ error: 'No.' }, { status: 404 });
    await open('Try again');
    server.version = 8;
    delete server.names.orders;
    await click('Try again');
    await until(() => !text().includes('Orders') && host.querySelectorAll('table').length === 1, 'without it');
});

it('asks for nothing more once the page is left', async () => {
    await open();
    const asked = () => posted('POST /db1/newer/compare').length;
    expect(asked()).toBe(1);
    server.names.net = info('Net sales', { version: 4 });
    act(() => {
        button('Keep version 2 of Net sales').click();
        root.render(null);
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(posted('PUT /db1/newer')).toHaveLength(1);
    expect(asked()).toBe(1);
});

/** Compared as the server has them now. */
const compareNow = (metric: string) => {
    const { label, version, newer } = server.names[metric] as ReturnType<typeof info> & { newer?: { version: number } };
    if (!newer) {
        return null;
    }
    const { from, to, ...rest } = comparisonOf(metric, label);
    return { ...rest, unsteady: true, from: { ...from, version }, to: { ...to, version: newer.version } };
};

it.each(['Keep', 'Undo'])('lets a late answer to %s change nothing of a dashboard shown since', async (what) => {
    server.compare = compareNow;
    const kept = what === 'Undo';
    server.names.net = info('Net sales', { version: 4, ...(kept ? { kept } : {}) });
    await open();
    const late = hold('PUT /db1/newer');
    await click(kept ? 'Tell me about Net sales again' : 'Keep version 2 of Net sales');
    // Someone moves it to version 3, and the page is refreshed before the answer comes.
    server.version = 8;
    server.names.net = { ...info('Net sales', { version: 4, ...(kept ? { kept } : {}) }), version: 3 };
    await click('Compare again');
    const now = kept ? 'You’re keeping version 3.' : 'Version 3';
    await until(() => text().includes(now) && host.querySelectorAll('table').length === 1, 'the dashboard as it is');
    await late();
    await until(() => host.querySelectorAll('table').length === 1, 'the figures');
    expect(text()).toContain(now);
    expect(text()).not.toContain('version 2');
    expect(text().includes('You’re keeping')).toBe(kept);
});

it('goes by the last press where the answer to one before it comes later', async () => {
    server.compare = compareNow;
    await open();
    const late = hold('PUT /db1/newer');
    await click('Keep version 2 of Net sales');
    // Refreshed meanwhile, it says so already, and they take it back.
    server.version = 8;
    await click('Compare again');
    await until(() => text().includes('You’re keeping version 2.'), 'kept');
    await click('Tell me about Net sales again');
    await until(() => !text().includes('You’re keeping'), 'taken back');
    await late();
    expect(text()).not.toContain('You’re keeping');
    expect(posted('PUT /db1/newer')).toEqual([
        { keep: { net: 3 }, version: 7 },
        { keep: { net: null }, version: server.version },
    ]);
});

it('drops a late second try once the page started over by itself', async () => {
    server.names.orders = info('Orders');
    server.compare = compareNow;
    // Net sales is there and tried again while Orders is still being compared.
    const orders = hold('POST /db1/newer/compare', 2);
    await open('Compare again');
    const late = hold('POST /db1/newer/compare');
    await click('Compare again');
    server.version = 8;
    server.names.net = { ...info('Net sales', { version: 4 }), version: 3 };
    await orders();
    await until(() => host.querySelectorAll('table').length === 2, 'both, as they are now');
    const asked = posted('POST /db1/newer/compare').length;
    await late();
    expect(host.querySelectorAll('table')).toHaveLength(2);
    expect(text()).toContain('What changed in version 4');
    expect(posted('POST /db1/newer/compare')).toHaveLength(asked);
});

it('says no difference between cents and whole amounts, whichever comes first', async () => {
    const [cents, dollars] = [tile('net', 100_00), tile('net', 100, {}, { minorUnits: false })];
    server.compare = () =>
        comparisonOf('net', 'Net sales', {
            figures: [
                { blocks: [{ block: 'total' }], from: cents, to: dollars },
                { blocks: [{ block: 'regions' }], from: dollars, to: cents },
            ],
        });
    await open();
    expect(cells()).toEqual([
        ['$100', '$100', '–'],
        ['$100', '$100', '–'],
    ]);
});

it('isn’t there without metrics, and says who may compare to someone who may not', async () => {
    const at = (on: string[]) => {
        const flags = { on };
        const workspace = { ...shell.workspace, flags } as unknown as WorkspaceState;
        const router = createMemoryRouter(
            [
                { path: '/dashboards/:id/compare', element: <CompareRoute /> },
                { path: '/dashboards/:id', element: <p>The dashboard</p> },
            ],
            { initialEntries: ['/dashboards/db1/compare'] },
        );
        act(() =>
            root.render(
                <ShellContext.Provider value={{ ...shell, workspace }}>
                    <RouterProvider key={on.join()} router={router} />
                </ShellContext.Provider>,
            ),
        );
    };
    at(['dashboards']);
    await until(() => text() === 'The dashboard', 'the dashboard');
    server.canEdit = false;
    server.names.net = info('Net sales', null);
    at(['dashboards', 'metrics']);
    await until(() => text().includes('Only people who can edit this dashboard'), 'who may');
    expect(text()).not.toContain('newest version you can read');
});

it('shows the dashboard as it is when a second try finds another one, and gives up when it never holds still', async () => {
    server.compare = () => comparisonOf('net', 'Net sales', { unsteady: true });
    await open('The data changed while');
    server.names.net = info('Net sales', null);
    server.compare = () => null;
    await click('Compare again');
    await until(() => text().includes('Every metric on this dashboard uses the newest version'), 'nothing newer');

    server.names.net = info('Net sales');
    act(() => root.unmount());
    root = createRoot(host);
    await open('Try again');
    expect(posted('POST /db1/newer/compare')).toHaveLength(5);
});

it('moves what is ticked in one save, for everyone where it is published', async () => {
    server.names.orders = info('Orders');
    await open();
    await until(() => host.querySelectorAll('table').length === 2, 'both');
    // Nothing is ticked at first.
    expect(host.querySelectorAll('[aria-checked="true"]')).toHaveLength(0);
    expect(button('Update for everyone').disabled).toBe(true);
    await click('Move Net sales to version 3');
    await click('Move Orders to version 3');
    expect(text()).toContain('everyone who sees it gets the new figures at once');
    await click('Update for everyone');
    await until(() => text() === 'The dashboard', 'the dashboard');
    expect(posted('PUT /db1')).toEqual([
        { baseVersion: 7, definition: { ...definition, metrics: { net: { version: 3 }, orders: { version: 3 } } } },
    ]);
});

it('unticks a metric that is compared again, so that no save leaves it out unsaid', async () => {
    server.compare = () => comparisonOf('net', 'Net sales', { unsteady: true });
    await open('The data changed while');
    await click('Move Net sales to version 3');
    expect(button('Update for everyone').disabled).toBe(false);
    await click('Compare again');
    await until(() => host.querySelectorAll('table').length === 1, 'the figures again');
    expect(host.querySelectorAll('[aria-checked="true"]')).toHaveLength(0);
    expect(button('Update for everyone').disabled).toBe(true);
});

it('takes nobody back to the dashboard who left while it was saved', async () => {
    let answer = (_: Response) => {};
    server.save = () => new Promise<Response>((resolve) => (answer = resolve));
    const router = await open();
    await click('Move Net sales to version 3');
    await click('Update for everyone');
    await act(() => router.navigate('/elsewhere'));
    expect(text()).toBe('Elsewhere');
    await act(async () => answer(Response.json(dashboard())));
    expect(posted('PUT /db1')).toHaveLength(1);
    expect(text()).toBe('Elsewhere');
});

it('doesn’t hold what a late save was refused for against a dashboard shown since', async () => {
    server.names.orders = info('Orders');
    server.compare = compareNow;
    await open();
    await until(() => host.querySelectorAll('table').length === 2, 'both');
    // Someone published another version of Orders by the time this one is kept.
    server.names.orders = info('Orders', { version: 4 });
    const kept = hold('PUT /db1/newer');
    await click('Keep version 2 of Orders');
    await click('Move Net sales to version 3');
    const saved = hold('PUT /db1');
    server.save = () =>
        Response.json(
            {
                ...{ error: 'Not valid.', code: 'dashboards.invalid' },
                problems: [{ path: '$.metrics.net', message: 'Not so.', code: 'x_y' }],
            },
            { status: 400 },
        );
    await click('Update for everyone');
    await kept();
    await until(() => text().includes('What changed in version 4'), 'the newer orders');
    await saved();
    await until(() => host.querySelectorAll('table').length === 2, 'both again');
    expect(text()).not.toContain('Not so.');
    expect(button('Move Net sales to version 3')).toBeDefined();
});

it('says before anything is ticked that the dashboard can’t be saved, unless moving mends it', async () => {
    const problem = { path: '$.blocks.regions.query.metric', message: 'You can’t read Orders.' };
    server.problems = () => [problem];
    await open('This dashboard can’t be changed as it is');
    expect(text()).toContain('You can’t read Orders.');
    expect(button('Move Net sales to version 3').hasAttribute('disabled')).toBe(true);
    expect(button('Update for everyone').disabled).toBe(true);

    server.problems = (metrics) => (metrics.net!.version === 2 ? [problem] : []);
    act(() => root.unmount());
    root = createRoot(host);
    await open();
    await click('Move Net sales to version 3');
    expect(text()).not.toContain('can’t be changed as it is');
    expect(button('Update for everyone').disabled).toBe(false);
});

it.each([
    ['a block', '$.blocks.total.query.metrics'],
    ['one that shows its query', '$.blocks.regions'],
    ['something else', '$.checks[0]'],
])('leaves the choice open where moving one of two metrics alone may be what mends %s', async (_, path) => {
    server.names.orders = info('Orders');
    server.compare = compareNow;
    const { blocks } = definition;
    const query = { metrics: ['net', 'orders'], window: 'last_month' };
    server.blocks = {
        ...blocks,
        total: { ...blocks.total, query },
        regions: { ...blocks.regions, query: { block: 'total' } },
    };
    // Version 2 of Net sales needs a column that is gone, and so does version 3 of Orders.
    server.problems = ({ net, orders }) =>
        net!.version === 2 || orders!.version === 3 ? [{ path, message: 'There is no column “is_test”.' }] : [];
    await open();
    await until(() => host.querySelectorAll('table').length === 2, 'both');
    await until(() => posted('POST /validate').length === 2, 'both checks');
    expect(text()).not.toContain('can’t be changed as it is');
    await click('Move Orders to version 3');
    await until(() => text().includes('This can’t be saved as chosen:'), 'the reason');
    await click('Move Orders to version 3');
    await click('Move Net sales to version 3');
    await until(() => posted('POST /validate').length === 4, 'the check of the other');
    expect(text()).not.toContain('This can’t be saved as chosen:');
    expect(button('Update for everyone').disabled).toBe(false);
});

it('says that nothing can be chosen where a block uses only one of two metrics, by its own query or another’s', async () => {
    server.names.orders = info('Orders');
    server.compare = compareNow;
    const { blocks } = definition;
    const total = { ...blocks.total, query: { metric: 'net', window: 'last_month' } };
    server.blocks = { ...blocks, total, regions: { ...blocks.regions, query: { block: 'total' } } };
    for (const path of ['$.blocks.total.query.metric', '$.blocks.regions', '$.metrics.orders']) {
        server.problems = () => [{ path, message: 'Not so.' }];
        await open('This dashboard can’t be changed as it is');
        expect(button('Move Orders to version 3').hasAttribute('disabled')).toBe(true);
        act(() => root.unmount());
        root = createRoot(host);
    }
});

it('keeps saying why a choice can’t be saved while another metric is kept or compared again', async () => {
    server.names.orders = info('Orders');
    server.compare = compareNow;
    server.problems = (metrics) =>
        metrics.net!.version === 3 ? [{ path: '$.blocks.regions', message: 'It can’t be split by region.' }] : [];
    await open();
    await until(() => host.querySelectorAll('table').length === 2, 'both');
    await click('Move Net sales to version 3');
    await until(() => text().includes('It can’t be split by region.'), 'the reason');
    await click('Keep version 2 of Orders');
    await until(() => text().includes('You’re keeping version 2.'), 'kept');
    expect(text()).toContain('It can’t be split by region.');
    const orders = host.querySelector('section[aria-label="Orders"]')!;
    await act(async () =>
        [...orders.querySelectorAll('button')].find((b) => b.textContent === 'Compare again')!.click(),
    );
    await until(() => host.querySelectorAll('table').length === 2, 'both again');
    expect(text()).toContain('It can’t be split by region.');
    expect(button('Update for everyone').disabled).toBe(true);
});

it('tells the reasons of a refused save only of the choice it was asked for', async () => {
    server.names.orders = info('Orders');
    server.compare = compareNow;
    const problems = [{ path: '$.blocks.regions', message: 'It can’t be split by region.' }];
    server.save = () => Response.json({ error: 'No.', code: 'dashboards.invalid', problems }, { status: 400 });
    await open();
    await until(() => host.querySelectorAll('table').length === 2, 'both');
    await click('Move Net sales to version 3');
    await click('Move Orders to version 3');
    const late = hold('PUT /db1');
    await click('Update for everyone');
    const orders = host.querySelector('section[aria-label="Orders"]')!;
    await act(async () =>
        [...orders.querySelectorAll('button')].find((b) => b.textContent === 'Compare again')!.click(),
    );
    await until(() => host.querySelectorAll('table').length === 2, 'both again');
    await late();
    expect(text()).not.toContain('It can’t be split by region.');
    expect(button('Update for everyone').disabled).toBe(false);
});

it('puts no earlier check in place of what a save was refused for', async () => {
    await open();
    server.problems = () => [{ path: '$.blocks.regions', message: 'It can’t be split by region.' }];
    const check = { name: 'a', label: 'Totals match', status: 'fail', rows: 3, unmatched: 1, at: 1 };
    server.save = () =>
        Response.json({ error: 'No.', code: 'dashboards.checks_failing', checks: [check] }, { status: 409 });
    await until(() => posted('POST /validate').length === 1, 'the check of the dashboard');
    const late = hold('POST /validate');
    await click('Move Net sales to version 3');
    await until(() => posted('POST /validate').length === 2, 'the check of the choice');
    await click('Update for everyone');
    await until(() => text().includes('Totals match'), 'why it was refused');
    await late();
    expect(text()).toContain('Totals match');
    expect(text()).not.toContain('It can’t be split by region.');
});

it('says what the choice can’t do before it is saved, and why a save was refused', async () => {
    server.status = 'draft';
    server.problems = (metrics) =>
        metrics.net!.version === 3 ? [{ path: '$.blocks.regions', message: 'It can’t be split by region.' }] : [];
    await open();
    await click('Move Net sales to version 3');
    await until(() => text().includes('This can’t be saved as chosen:'), 'the problem');
    expect(text()).toContain('It can’t be split by region.');
    expect(button('Update dashboard').disabled).toBe(true);
    await click('Move Net sales to version 3');
    expect(text()).not.toContain('can’t be saved');

    server.problems = () => [];
    const check = { name: 'a', label: 'Totals match', status: 'fail', rows: 3, unmatched: 1, at: 1 };
    server.save = () =>
        Response.json({ error: 'No.', code: 'dashboards.checks_failing', checks: [check] }, { status: 409 });
    await click('Move Net sales to version 3');
    await click('Update dashboard');
    await until(() => text().includes('Totals match'), 'the check');
    expect(text()).not.toContain('The dashboard now uses');
});

it('changes nothing once the dashboard isn’t what they looked at, and shows it as it is', async () => {
    await open();
    server.save = () => {
        server.version = 8;
        return Response.json(
            { error: 'No.', code: 'dashboards.conflict', current: dashboard().dashboard },
            { status: 409 },
        );
    };
    await click('Move Net sales to version 3');
    await click('Update for everyone');
    await until(() => text().includes('Nothing was changed. Someone else'), 'the message');
    await until(() => text().includes('What changed'), 'the comparison again');
    expect(button('Move Net sales to version 3').ariaChecked).toBe('false');
    expect(posted('POST /db1/newer/compare')).toHaveLength(2);
    // Said until they choose again, and not once more when they change their mind.
    expect(text()).toContain('Nothing was changed. Someone else');
    await click('Move Net sales to version 3');
    await click('Move Net sales to version 3');
    expect(text()).not.toContain('Nothing was changed.');
    server.names.net = info('Net sales', null);
    act(() => root.unmount());
    root = createRoot(host);
    await open('Every metric on this dashboard uses the newest version');
});

it('says which days are lost with a level’s newer version', async () => {
    const level = (from: string | null, to: string | null) => () => {
        const one = comparisonOf('net', 'Open orders');
        return { ...one, from: { ...one.from, recordedFrom: from }, to: { ...one.to, recordedFrom: to } };
    };
    const lossOf = async (from: string | null, to: string | null) => {
        server.compare = level(from, to);
        act(() => root.unmount());
        root = createRoot(host);
        await open();
        expect(host.querySelector('[data-slot="compare-loss"]')).toBeNull();
        await click('Move Net sales to version 3');
        return host.querySelector('[data-slot="compare-loss"]')?.textContent;
    };
    expect(await lossOf('2025-10-01', '2025-12-30')).toBe(
        'Version 3 of Open orders has figures from Dec 30, 2025 on. Earlier days will be missing on this dashboard.',
    );
    expect(await lossOf('2025-10-01', null)).toBe(
        'Version 3 of Open orders has no recorded figures yet. Past days will be missing on this dashboard.',
    );
    expect(await lossOf('2025-10-01', '2025-10-01')).toBeUndefined();
    expect(await lossOf(null, null)).toBeUndefined();
});

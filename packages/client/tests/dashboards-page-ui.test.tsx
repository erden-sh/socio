// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    DASHBOARD_RUN_CODES,
    type DashboardResponse,
    type DashboardRunCode,
    type DashboardRunResponse,
} from '@socio/shared/dashboards/api';
import { salesDashboard, salesDetail, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import type { WorkspaceState } from '@socio/shared/types';

import { DashboardPage } from '../src/modules/dashboards/DashboardPage';
import { forgetListPrefs, readRecent } from '../src/modules/dashboards/list-prefs';
import { forgetSessionMemory } from '../src/shell/auth-channel';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// The Dashboards page (CB-452): a run of another version of the
// definition is never shown under this one; a table row's detail uses the
// settings its totals were run with; settings kept in the link use the
// shared link format (`param.<name>`).

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const shell = {
    workspace: {
        user: { id: 'u-ada', name: 'Ada', role: 'admin' },
        flags: { on: ['dashboards'] },
        spaces: [],
        dots: [],
    } as unknown as WorkspaceState,
} as unknown as Shell;

const stored = (version: number, title = 'Acme sales'): DashboardResponse => ({
    schema: 1,
    dashboard: {
        id: 'db1',
        title,
        spaceId: null,
        ownerUserId: 'u-ada',
        status: 'published',
        version,
        updatedAt: 1,
        canEdit: true,
        canPublish: false,
        definition: { ...salesDashboard, title },
    },
    state: null,
});

/** A draft with nothing on it to look over: publishing it asks in a dialog. */
const plainDraft = (version: number, title?: string) => {
    const answer = stored(version, title);
    const { checks: _, ...definition } = answer.dashboard.definition as typeof salesDashboard;
    Object.assign(answer.dashboard, { status: 'draft', canPublish: true, definition });
    return answer;
};
const reviewOf = (version: number, spaceId: string | null = null) => ({
    ...{ schema: 1, version, spaceId, review: `seen-${version}`, checks: [], mustPass: [] },
    audience: { schema: 1, people: 12, withoutData: 2 },
});
const button = (label: string, within: ParentNode = document) =>
    [...within.querySelectorAll('button')].find((b) => b.textContent === label);
const publishDialog = () => document.querySelector('[data-slot="dashboard-publish"]');
/** Presses Publish, then Publish again once the dialog says who will see it. */
const publishIt = async () => {
    await act(async () => button('Publish')!.click());
    await until(() => publishDialog()?.textContent?.includes('will see') === true, 'who will see it');
    await act(async () => button('Publish', publishDialog()!)!.click());
    await until(() => !publishDialog(), 'the dialog closed');
};

let host: HTMLDivElement;
let root: Root;
let requests: Array<{ method: string; path: string; search: string; body: unknown; signal?: AbortSignal | null }>;
/** What the server answers next, by request. */
let server: {
    dashboard: () => DashboardResponse | Response | Promise<DashboardResponse | Response>;
    state: () => Promise<unknown> | unknown;
    run: (body: { params: Record<string, unknown> }) => DashboardRunResponse | Promise<DashboardRunResponse>;
    detail: () => typeof salesDetail | Response | Promise<Response>;
    publish: () => Response;
    move: () => Response;
    audience: () => Response;
    review: () => Response;
};

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    requests = [];
    server = {
        dashboard: () => stored(3),
        run: () => salesRun,
        detail: () => salesDetail,
        state: () => ({}),
        publish: () => Response.json(stored(4)),
        move: () => Response.json(stored(4)),
        audience: () => Response.json({ schema: 1, people: 12, withoutData: 0 }),
        review: () => Response.json(reviewOf(3)),
    };
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
        requests.push({ method, path: url.pathname, search: url.search, body, signal: init?.signal });
        if (url.pathname === '/api/dashboards/db1') {
            const stored = await server.dashboard();
            return stored instanceof Response ? stored : Response.json(stored);
        }
        if (url.pathname.endsWith('/publish')) {
            return server.publish();
        }
        if (/\/(draft|unshare|share)$/.test(url.pathname)) {
            return server.move();
        }
        if (url.pathname.endsWith('/review')) {
            return server.review();
        }
        if (url.pathname.endsWith('/audience')) {
            return server.audience();
        }
        const answer = url.pathname.endsWith('/state')
            ? await server.state()
            : url.pathname.endsWith('/run')
              ? await server.run(body as { params: Record<string, unknown> })
              : url.pathname.endsWith('/detail')
                ? await server.detail()
                : {};
        return answer instanceof Response ? answer : Response.json(answer);
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    forgetListPrefs();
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

function render(path: string, as: Shell = shell) {
    const router = createMemoryRouter([{ path: '/dashboards/:id', element: <DashboardPage id="db1" /> }], {
        initialEntries: [path],
    });
    act(() =>
        root.render(
            <ShellContext.Provider value={as}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
    return router;
}

const runs = () => requests.filter((r) => r.path.endsWith('/run'));
const loads = () => requests.filter((r) => r.method === 'GET' && r.path === '/api/dashboards/db1');
const title = () => document.querySelector('[data-slot="page-header-title"]')?.textContent ?? '';

it('loads the definition again when a run answers another version, and shows only a matching pair', async () => {
    // Someone saved version 4 (a new title) after this page loaded version 3.
    server.run = () => ({ ...salesRun, version: 4 });
    server.dashboard = () => (loads().length > 1 ? stored(4, 'Acme sales (new)') : stored(3));
    render('/dashboards/db1');
    await until(() => loads().length === 2, 'the definition loaded again');
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'the figures');
    expect(title()).toBe('Acme sales (new)');
    expect(runs()).toHaveLength(2);
});

it('never shows a run of another version, and stops after loading the definition again once', async () => {
    server.run = () => ({ ...salesRun, version: 4 });
    // The definition stays at 3: every run answers a version the page doesn't have.
    render('/dashboards/db1');
    await until(
        () => !!document.querySelector('[data-block="by_region"] [role="alert"], [data-block="by_region"] button'),
        'the failed state',
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(loads()).toHaveLength(2);
    expect(runs()).toHaveLength(2);
    expect(document.querySelector('[data-block="by_region"] tbody tr')).toBeNull();
    expect(document.querySelector('[data-block="by_region"]')!.textContent).toContain('Couldn’t run this dashboard.');
});

it('cancels a run’s request when a setting changes meanwhile, and when the page is left', async () => {
    // As the browser does: a canceled request fails, and that is no failure to show.
    server.run = () =>
        new Promise((_, reject) => {
            const { signal } = runs().at(-1)!;
            signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
    render('/dashboards/db1');
    await until(() => runs().length === 1, 'the first run');
    const canceled = () => runs().map((run) => run.signal?.aborted);
    const refresh = () => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Refresh'))!;
    // A second Refresh would read again what the first has read already.
    expect(refresh().disabled).toBe(true);
    await act(async () => press('basis', 'Accrual'));
    await until(() => runs().length === 2, 'the run with the new setting');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(canceled()).toEqual([true, false]);
    // Still running: the canceled one neither ended it nor shows as a failure.
    expect(refresh().disabled).toBe(true);
    expect(document.body.textContent).not.toContain('Couldn’t run this dashboard.');
    act(() => root.render(null));
    expect(canceled()).toEqual([true, true]);
});

it('says why a block has no figures in a reader’s words, and what the server said to who can edit it', async () => {
    const sql = 'The query ran longer than 30 s and was stopped. Narrow it (WHERE on the partition column, LIMIT).';
    const block = () => document.querySelector('[data-block="by_region"]')!;
    const hint = () => block().querySelector('[data-slot="block-error-hint"]')?.textContent;
    const saved = (await server.dashboard()) as DashboardResponse;
    const shows = async (code: DashboardRunCode, canEdit: boolean, message = sql, step?: 'day') => {
        server.dashboard = () => ({ ...saved, dashboard: { ...saved.dashboard, canEdit } });
        server.run = () => ({
            ...salesRun,
            blocks: { ...salesRun.blocks, by_region: { status: 'error', code, message, ...(step ? { step } : {}) } },
        });
        act(() => root.render(null));
        render('/dashboards/db1');
        await until(() => !!block()?.querySelector('[data-state="error"]'), 'the refusal');
        return block().querySelector('[data-state="error"]')!.textContent!;
    };
    for (const code of ['dataspace.query_timeout', 'dataspace.analytics_query_timeout'] as const) {
        expect(await shows(code, false)).toMatch(/It took too long to read\.$/);
        expect(hint()).toBeUndefined();
        expect(await shows(code, true)).toContain('It took too long to read.');
        expect(hint()).toBe(sql);
    }
    // One that names the step that is too short for the dates has words of its own.
    const days = 'Too many days for one block: at most 400.';
    for (const canEdit of [false, true]) {
        const said = await shows('dataspace.spec_too_many_buckets', canEdit, days, 'day');
        expect(said).toContain('Too many rows for this table. Choose a shorter range.');
        expect(hint()).toBe(canEdit ? days : undefined);
    }
    const off = 'Analytical tables are off on this server (DATA_ANALYTICS_MODE=off).';
    expect(await shows('dataspace.analytics_off', false, off)).toMatch(/The data it reads is turned off right now\.$/);
    for (const code of [
        'dataspace.spec_problems',
        'dataspace.dataset_table_missing',
        'dataspace.query_rate_limited',
    ] as const) {
        expect(await shows(code, false), code).not.toContain(sql);
    }
});

it('keeps the figures through a refresh that finds the data busy, and says so once, over the blocks', async () => {
    render('/dashboards/db1');
    const block = () => document.querySelector('[data-block="by_region"]')!;
    await until(() => !!block()?.querySelector('tbody tr'), 'the figures');
    const figures = block().querySelector('tbody')!.textContent;
    const answered = (answer: DashboardRunResponse['blocks'][string]) => ({
        ...salesRun,
        at: salesRun.at + 60_000,
        checks: salesRun.checks.map((check) => ({ ...check, at: salesRun.at + 60_000 })),
        blocks: { ...salesRun.blocks, by_region: answer },
    });
    const button = (words: RegExp, within: ParentNode = document) =>
        [...within.querySelectorAll('button')].find((b) => words.test(b.textContent ?? ''))!;
    server.run = () => answered({ status: 'error', code: 'dataspace.analytics_busy' });
    act(() => button(/Refresh/).click());
    await until(() => !!block().querySelector('[data-slot="block-kept"]'), 'the note');
    expect(block().querySelector('tbody')!.textContent).toBe(figures);
    const line = () => document.querySelector('[data-slot="dashboard-kept"]')!;
    const said = () => line().textContent!.replace(/\u202f/g, ' ');
    const time = String.raw`(\w+ \d+, )?\d+:\d\d [AP]M`;
    // Under the block only since when; how many, why and the one way to ask again are in the header.
    expect(block().querySelector('[data-slot="block-kept"]')!.textContent).toMatch(/^From /);
    expect(block().querySelector('[data-slot="block-kept"][role], [data-slot="block-kept"] button')).toBeNull();
    expect(said()).toMatch(new RegExp(`^Updated ${time}, 1 block from ${time}\\. Too much was asked for at once\\.$`));
    expect(line().getAttribute('role')).toBe('status');
    const again = () => [...document.querySelectorAll('button')].filter((b) => b.textContent === 'Try again');
    expect(again()).toHaveLength(1);
    // A block with nothing to show has its error, and no second button for the same thing.
    server.run = () => ({
        ...answered({ status: 'error', code: 'dataspace.analytics_busy' }),
        blocks: {
            ...answered({ status: 'error', code: 'dataspace.analytics_busy' }).blocks,
            trend: { status: 'no_access', source: 'orders' },
        },
    });
    act(() => again()[0]!.click());
    await until(() => !!document.querySelector('[data-block="trend"] [data-state="no-access"]'), 'the refusal');
    // Past the server's cache, which may still have the older figures.
    expect(runs().at(-1)!.body).toMatchObject({ fresh: true });
    server.run = () => ({
        ...answered({ status: 'error', code: 'dataspace.analytics_busy' }),
        blocks: {
            ...salesRun.blocks,
            by_region: { status: 'error', code: 'dataspace.analytics_busy' },
            trend: { status: 'error', code: 'dataspace.analytics_busy' },
        },
    });
    act(() => again()[0]!.click());
    await until(() => !!document.querySelector('[data-block="trend"] [data-state="error"]'), 'the busy block');
    expect(again()).toHaveLength(1);
    expect(line().parentElement!.contains(again()[0]!)).toBe(true);
    const checked = () => document.querySelector('[data-block="checks"]')!.textContent;
    // The whole refresh refused for now: every block with figures says so.
    vi.stubGlobal(
        'fetch',
        (
            (answer) => (input: string, init?: RequestInit) =>
                input.split('?')[0]!.endsWith('/run')
                    ? Promise.resolve(Response.json({ error: 'Too many.', code: 'http.rate_limited' }, { status: 429 }))
                    : answer(input, init)
        )(globalThis.fetch as (input: string, init?: RequestInit) => Promise<Response>),
    );
    act(() => button(/Refresh/).click());
    const noted = (name: string) => !!document.querySelector(`[data-block="${name}"] [data-slot="block-kept"]`);
    await until(() => noted('kpis'), 'a note on every block');
    expect(block().querySelector('tbody')!.textContent).toBe(figures);
    // The text quotes the tiles and a check. The checks ran long ago, and no longer say "just now".
    expect(['summary', 'checks', 'health', 'notes'].map(noted)).toEqual([true, true, true, false]);
    expect(checked()).not.toMatch(/checked just now/i);
    // Nothing on the page is of a newer time than the figures': no "Updated".
    expect(said()).toMatch(new RegExp(`^Figures from ${time}( or later)?\\. Too much was asked for at once\\.$`));
    expect(line().parentElement!.textContent).not.toContain('Updated');
    // Refused again with the same words: they are put there anew, so a screen reader says them again.
    const words = line().firstChild!;
    const text = said();
    const asked = () => button(/Refresh/).disabled;
    act(() => button(/Refresh/).click());
    await until(() => !asked() && line().firstChild !== words, 'the line said again');
    expect(said()).toBe(text);
    expect(line().childNodes).toHaveLength(1);
    // Another change of the page doesn't.
    const now = line().firstChild!;
    act(() => block().querySelector<HTMLButtonElement>('tbody button')!.click());
    expect(line().firstChild).toBe(now);
});

it('says which small line under new tiles is older, and leaves their figures alone', async () => {
    const withLine = structuredClone(salesRun);
    const months = withLine.blocks.by_month!;
    if (months.status === 'ok') {
        months.result.rows.forEach((row, i) => (row.values.net = i));
    }
    server.run = () => withLine;
    render('/dashboards/db1');
    const note = (name: string) =>
        document.querySelector(`[data-block="${name}"] [data-slot="block-kept"]`)?.textContent ?? null;
    await until(() => !!document.querySelector('[data-block="kpis"] .tile-spark'), 'the small line');
    server.run = () => ({
        ...withLine,
        at: withLine.at + 60_000,
        blocks: { ...withLine.blocks, by_month: { status: 'error', code: 'dataspace.analytics_busy' } },
    });
    act(() => [...document.querySelectorAll('button')].find((b) => /Refresh/.test(b.textContent ?? ''))!.click());
    await until(() => note('by_month') !== null, 'the note');
    expect(note('by_month')).toMatch(/^From /);
    expect(note('kpis')).toMatch(/^Small line from /);
    expect(note('summary')).toBeNull();
    expect(document.querySelector('[data-slot="dashboard-kept"]')!.textContent).toContain(', 1 block from ');
});

const bob = {
    ...shell,
    workspace: { ...shell.workspace, user: { id: 'u-bob', name: 'Bob', role: 'member' } },
} as Shell;

it('never shows a person the figures of the one before them', async () => {
    const router = createMemoryRouter([{ path: '/dashboards/:id', element: <DashboardPage id="db1" /> }], {
        initialEntries: ['/dashboards/db1'],
    });
    const show = (as: Shell) =>
        act(() =>
            root.render(
                <ShellContext.Provider value={as}>
                    <RouterProvider router={router} />
                </ShellContext.Provider>,
            ),
        );
    const block = () => document.querySelector('[data-block="by_region"]');
    show(shell);
    await until(() => !!block()?.querySelector('tbody tr'), 'Ada’s figures');
    server.run = () => ({
        ...salesRun,
        blocks: { ...salesRun.blocks, by_region: { status: 'error', code: 'dataspace.analytics_busy' } },
    });
    show(bob);
    expect(document.querySelector('tbody tr')).toBeNull();
    await until(() => !!block()?.querySelector('[data-state="error"]'), 'the busy block');
    expect(block()!.querySelector('tbody')).toBeNull();
    expect(block()!.querySelector('[data-slot="block-kept"]')).toBeNull();
});

it('never leaves a figure under another setting, nor under another version, when the answer is busy', async () => {
    const busyRun = (params: Record<string, unknown>, version = 3) =>
        ({
            ...salesRun,
            version,
            params: { ...salesRun.params, ...params },
            blocks: { ...salesRun.blocks, by_region: { status: 'error', code: 'dataspace.analytics_busy' } },
        }) as DashboardRunResponse;
    const router = render('/dashboards/db1');
    const block = () => document.querySelector('[data-block="by_region"]')!;
    const gone = async (what: string) => {
        await until(() => !!block()?.querySelector('[data-state="error"]'), what);
        expect(block().querySelector('tbody')).toBeNull();
        expect(block().querySelector('[data-slot="block-kept"]')).toBeNull();
    };
    await until(() => !!block()?.querySelector('tbody tr'), 'the figures');
    // The period, by its link.
    server.run = (body) => busyRun(body.params);
    await act(() => router.navigate('/dashboards/db1?param.period=ytd'));
    await gone('the busy block under the new period');
    // Back: figures again, then a busy one of a newer definition.
    server.run = (body) => ({ ...salesRun, params: { ...salesRun.params, ...body.params } }) as DashboardRunResponse;
    await act(() => router.navigate('/dashboards/db1'));
    await until(() => !!block().querySelector('tbody tr'), 'the figures again');
    server.dashboard = () => stored(4);
    server.run = (body) => busyRun(body.params, 4);
    act(() => [...document.querySelectorAll('button')].find((b) => /Refresh/.test(b.textContent ?? ''))!.click());
    await gone('the busy block of the newer definition');
});

it('takes the figures away once the person can’t read them, and offers a busy block without any again', async () => {
    const without = (answer: DashboardRunResponse['blocks'][string]) => ({
        ...salesRun,
        blocks: { ...salesRun.blocks, by_region: answer },
    });
    server.run = () => without({ status: 'error', code: 'dataspace.analytics_busy' });
    render('/dashboards/db1');
    const block = () => document.querySelector('[data-block="by_region"]')!;
    await until(() => !!block()?.querySelector('[data-state="error"]'), 'the busy block');
    expect(block().textContent).toContain('This took too long because too much is being asked for at once.');
    server.run = () => salesRun;
    act(() => block().querySelector<HTMLButtonElement>('[data-state="error"] button')!.click());
    await until(() => !!block().querySelector('tbody tr'), 'the figures');
    server.run = () => without({ status: 'no_access', source: 'orders' });
    act(() => [...document.querySelectorAll('button')].find((b) => /Refresh/.test(b.textContent ?? ''))!.click());
    await until(() => !!block().querySelector('[data-state="no-access"]'), 'the refusal');
    expect(block().querySelector('tbody')).toBeNull();
    expect(block().querySelector('[data-slot="block-kept"]')).toBeNull();
});

it('loads the dashboard again, once, when someone may read a block’s data by now', async () => {
    // What it loaded says nothing of how to draw the block: a query that stands in for its own.
    const locked = () => {
        const answer = stored(3);
        const { blocks, ...rest } = answer.dashboard.definition as { blocks: Record<string, Record<string, unknown>> };
        const label = { column: 'c1', label: 'Region' };
        const hidden = { ...blocks.by_region, query: { source: 'hidden', measures: [] }, label, columns: [label] };
        return {
            ...answer,
            dashboard: {
                ...answer.dashboard,
                definition: { ...rest, blocks: { ...blocks, by_region: hidden } },
                locked: ['by_region'],
            },
        };
    };
    const refused = { ...salesRun.blocks, by_region: { status: 'no_access' as const, source: 'By region' } };
    server.dashboard = locked;
    server.run = () => ({ ...salesRun, blocks: refused });
    render('/dashboards/db1');
    const block = () => document.querySelector('[data-block="by_region"]')!;
    await until(() => !!block()?.querySelector('[data-state="no-access"]'), 'the lock');
    // Its title is right above.
    expect(block().textContent).toContain('This data is no longer available, or you don’t have access to it.');
    expect(block().textContent).not.toContain('access to By region');
    expect(loads()).toHaveLength(1);
    // Shared since: the run has figures, and the page asks how to draw them.
    server.run = () => salesRun;
    server.dashboard = () => stored(3);
    const refresh = () =>
        act(() => [...document.querySelectorAll('button')].find((b) => /Refresh/.test(b.textContent ?? ''))!.click());
    refresh();
    await until(() => !!block().querySelector('tbody tr'), 'its rows');
    expect(loads()).toHaveLength(2);
    // One that stays locked, whatever the run says, is never asked for in a loop.
    server.dashboard = locked;
    server.run = () => ({ ...salesRun, version: 3 });
    act(() => root.unmount());
    root = createRoot(host);
    requests.length = 0;
    render('/dashboards/db1');
    await until(
        () => /Couldn’t|couldn’t|didn’t/.test(document.body.textContent ?? '') && loads().length === 2,
        'the failure',
    );
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
    expect(loads()).toHaveLength(2);
});

it('takes an older run off the page as soon as a newer definition loads', async () => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'version 3’s figures');
    // Someone saves version 4; Refresh runs it, and the page loads version 4 again.
    let release: (run: DashboardRunResponse) => void = () => {};
    const pending = new Promise<DashboardRunResponse>((resolve) => (release = resolve));
    server.run = () => (runs().length === 2 ? { ...salesRun, version: 4 } : pending);
    server.dashboard = () => stored(4, 'Acme sales (new)');
    const refresh = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Refresh'))!;
    await act(async () => refresh.click());
    await until(() => loads().length === 2 && runs().length === 3, 'version 4 loaded and run');
    await until(() => title() === 'Acme sales (new)', 'the new title');
    // Version 3's figures aren't drawn under version 4's blocks while its run is out.
    expect(document.querySelector('[data-block="by_region"] tbody tr')).toBeNull();
    await act(async () => release({ ...salesRun, version: 4 }));
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'version 4’s figures');
});

it('shows no detail of another version under a row, and loads the dashboard again', async () => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] button.block-fold'), 'the table');
    server.detail = () => ({ ...salesDetail, version: 4 });
    server.dashboard = () => stored(4);
    server.run = () => ({ ...salesRun, version: 4 });
    await act(async () =>
        document.querySelector<HTMLButtonElement>('[data-block="by_region"] button.block-fold')!.click(),
    );
    await until(() => loads().length === 2 && runs().length === 2, 'the dashboard loaded and run again');
    // The first detail answered version 4 under version 3's totals: it wasn't shown.
    const details = requests.filter((r) => r.path.endsWith('/detail'));
    expect(details.length).toBeGreaterThanOrEqual(1);
    expect(requests.indexOf(details[0]!)).toBeLessThan(requests.indexOf(loads()[1]!));
});

it('loads the dashboard again once when a row opens by now, and says it failed when that didn’t help', async () => {
    const still = (locked: boolean) => () => {
        const answer = stored(3);
        const { dashboard } = answer;
        return {
            ...answer,
            // Kept open from before, so each new run asks for the row again.
            state: { params: {}, open: { by_region: ['["West"]', 'West'] } },
            dashboard: { ...dashboard, ...(locked ? { locked: ['by_region.detail'] } : {}) },
        };
    };
    server.dashboard = still(true);
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] button.block-fold'), 'the table');
    if (!requests.some((r) => r.path.endsWith('/detail'))) {
        await act(async () =>
            document.querySelector<HTMLButtonElement>('[data-block="by_region"] button.block-fold')!.click(),
        );
    }
    await until(() => loads().length === 2, 'the dashboard loaded again');
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 300))));
    expect(loads()).toHaveLength(2);
    expect(requests.filter((r) => r.path.endsWith('/detail')).length).toBeLessThan(5);
    // A refresh may ask once more, and then it opens.
    server.dashboard = still(false);
    act(() => [...document.querySelectorAll('button')].find((b) => /Refresh/.test(b.textContent ?? ''))!.click());
    await until(() => loads().length === 3, 'the dashboard loaded once more');
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 300))));
    expect(loads()).toHaveLength(3);
});

const refusal = (status: number) => Response.json({ error: 'No.' }, { status });
const openRow = () =>
    act(async () => document.querySelector<HTMLButtonElement>('[data-block="by_region"] button.block-fold')!.click());
const gone = () => !document.querySelector('[data-block], .status-pill, [data-slot="dashboard-kept"]');

it('leaves a row kept open alone while it isn’t among those shown', async () => {
    const kept = '["Nowhere"]';
    server.dashboard = () => ({ ...stored(3), state: { params: {}, open: { by_region: [kept] } } });
    render('/dashboards/db1');
    const block = () => document.querySelector('[data-block="by_region"]')!;
    await until(() => !!block()?.querySelector('button.block-fold'), 'the table');
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(requests.filter(({ path }) => /\/(detail|state)$/.test(path))).toEqual([]);
    expect(runs()).toHaveLength(1);
    expect(block().querySelector('[role="alert"], [data-detail], [aria-expanded="true"]')).toBeNull();
    // Opening another keeps it, for when its row is back.
    await openRow();
    const saves = () => requests.filter((r) => r.path.endsWith('/state'));
    await until(() => saves().length === 1, 'the save');
    expect(saves()[0]!.body).toEqual({ open: { by_region: [kept, expect.any(String)] } });
});

it('says which version of the dashboard the rows it keeps open are of', async () => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] button.block-fold'), 'the table');
    await openRow();
    const saves = () => requests.filter((r) => r.path.endsWith('/state'));
    await until(() => saves().length === 1, 'the save');
    expect(saves()[0]).toMatchObject({
        search: `?version=${salesRun.version}`,
        body: { open: { by_region: [expect.any(String)] } },
    });
});

it.each([401, 403, 404])('clears the page when a row is refused with the dashboard (%i)', async (status) => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] button.block-fold'), 'the table');
    server.detail = () => refusal(status);
    server.dashboard = () => refusal(status);
    await openRow();
    await until(gone, 'the page cleared');
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/431,060|1,418,240/);
    expect(runs()).toHaveLength(1);
});

it.each([200, 429, 500, 0])('keeps the page when only the row is gone, or nobody can tell (%i)', async (status) => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] button.block-fold'), 'the table');
    server.detail = () => refusal(404);
    server.dashboard = () => {
        if (!status) {
            throw new TypeError('Failed to fetch');
        }
        return status === 200 ? stored(3) : refusal(status);
    };
    await openRow();
    await until(() => loads().length === 2, 'the question');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(gone()).toBe(false);
    expect(document.body.textContent).toContain('$431,060');
    expect(runs()).toHaveLength(1);
});

it('clears the figures when the dashboard, loaded again, may not be read any more', async () => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] button.block-fold'), 'the table');
    // Another version's detail loads the dashboard again.
    server.detail = () => ({ ...salesDetail, version: 4 });
    server.dashboard = () => refusal(404);
    await openRow();
    await until(gone, 'the page cleared');
    expect(document.body.textContent).not.toMatch(/431,060|1,418,240/);
    // With access again, its button brings the dashboard back.
    server.dashboard = () => stored(3);
    act(() => [...document.querySelectorAll('button')].find((one) => one.textContent!.includes('Try again'))!.click());
    await until(() => !!document.querySelector('[data-block="by_region"] button.block-fold'), 'the table again');
});

const table = () => document.querySelector('[data-block="by_region"] button.block-fold');
const clickOn = (text: string) =>
    act(() => [...document.querySelectorAll('button')].find((one) => one.textContent!.includes(text))!.click());
/** An answer held back until the test gives it; `give` ends once the page has read it. */
function hold() {
    let release!: (response: Response) => void;
    const answer = new Promise<Response>((resolve) => (release = resolve));
    const give = (response: Response) =>
        act(async () => {
            const json = response.json.bind(response);
            await new Promise<void>((read) => {
                response.json = () => json().finally(read);
                release(response);
            });
        });
    return { answer, give };
}
/** Asks for something and holds its answer: what the page then waits for, and how that answers when it may be read. */
const held: Record<string, () => Promise<{ give: (response: Response) => Promise<void>; well: () => Response }>> = {
    async load() {
        const { answer, give } = hold();
        // Another version's detail loads the dashboard again.
        server.detail = () => ({ ...salesDetail, version: 4 });
        server.dashboard = () => answer;
        const before = loads().length;
        await openRow();
        await until(() => loads().length === before + 1, 'the load');
        return { give, well: () => Response.json(stored(3)) };
    },
    async question() {
        const { answer, give } = hold();
        server.detail = () => refusal(404);
        server.dashboard = () => answer;
        const before = loads().length;
        await openRow();
        await until(() => loads().length === before + 1, 'the question');
        return { give, well: () => Response.json(stored(3)) };
    },
    async run() {
        const { answer, give } = hold();
        server.run = () => answer as never;
        const before = runs().length;
        clickOn('Refresh');
        await until(() => runs().length === before + 1, 'the run');
        return { give, well: () => Response.json(salesRun) };
    },
};
/** The page finds out that access is lost, by a request made after those held. */
async function loseAccess(by: string) {
    if (by === 'run') {
        server.detail = () => refusal(404);
        server.dashboard = () => refusal(403);
        await openRow();
    } else {
        server.run = () => refusal(403) as never;
        clickOn('Refresh');
    }
    await until(gone, 'the page cleared');
}

it.each(['load', 'question', 'run'])('stays cleared when an older %s answers after access was lost', async (kind) => {
    render('/dashboards/db1');
    await until(() => !!table(), 'the table');
    const { give, well } = await held[kind]!();
    await loseAccess(kind);
    const asked = requests.length;
    await give(well());
    expect(gone()).toBe(true);
    expect(document.body.textContent).not.toMatch(/Acme sales|431,060|1,418,240/);
    expect(requests).toHaveLength(asked);
});

it.each(['load', 'question', 'run'])('stays when an older %s is refused after access came back', async (kind) => {
    render('/dashboards/db1');
    await until(() => !!table(), 'the table');
    const { give } = await held[kind]!();
    await loseAccess(kind);
    server.dashboard = () => stored(3);
    server.run = () => salesRun;
    clickOn('Try again');
    await until(() => !!table(), 'the page back');
    await give(refusal(403));
    expect(gone()).toBe(false);
    expect(document.body.textContent).toContain('$431,060');
});

it.each(['load first', 'question first'])('goes by the newer of a load and a question (%s)', async (order) => {
    render('/dashboards/db1');
    await until(() => !!table(), 'the table');
    // The load is asked first and may be read; the question after it is refused.
    const load = await held.load!();
    server.run = () => salesRun;
    const { answer, give } = hold();
    server.detail = () => refusal(404);
    server.dashboard = () => answer;
    await act(async () =>
        document.querySelectorAll<HTMLButtonElement>('[data-block="by_region"] button.block-fold')[1]!.click(),
    );
    await until(() => loads().length === 3, 'the question');
    if (order === 'load first') {
        await load.give(load.well());
        expect(gone()).toBe(false);
        await give(refusal(403));
    } else {
        await give(refusal(403));
        expect(gone()).toBe(true);
        await load.give(load.well());
    }
    expect(gone()).toBe(true);
    expect(document.body.textContent).not.toContain('Acme sales');
});

it('asks a row’s detail with the settings its totals were run with', async () => {
    // The server filled in a remembered period this page didn't send.
    server.run = () => ({ ...salesRun, params: { basis: 'accrual', period: 'ytd', channel: 'online' } });
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] button.block-fold'), 'the table');
    expect(runs()[0]!.body).toEqual({ params: { period: 'trailing_12_months' } });
    await act(async () =>
        document.querySelector<HTMLButtonElement>('[data-block="by_region"] button.block-fold')!.click(),
    );
    await until(() => requests.some((r) => r.path.endsWith('/detail')), 'the detail');
    const detail = requests.find((r) => r.path.endsWith('/detail'))!;
    expect(detail.body).toMatchObject({
        block: 'by_region',
        params: { basis: 'accrual', period: 'ytd', channel: 'online' },
        // As of when they were read: the day may have changed since.
        at: salesRun.at,
    });
    // Both say that this page shows which day a level's past figure is from.
    expect([runs()[0]!.search, detail.search]).toEqual(['?levels=dated', '?levels=dated']);
});

it('reads its figures again when a row of ones from too long ago is opened, and then opens it', async () => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] button.block-fold'), 'the table');
    const later = salesRun.at + 8 * 86_400_000;
    server.run = () => ({ ...salesRun, at: later });
    const code = 'dashboards.drawn_too_long_ago';
    const opened = () => requests.flatMap((r) => (r.path.endsWith('/detail') ? [(r.body as { at?: number }).at] : []));
    const answered = server.detail;
    server.detail = () =>
        opened().at(-1) === later ? answered() : Response.json({ error: 'Too long ago.', code }, { status: 409 });
    await act(async () =>
        document.querySelector<HTMLButtonElement>('[data-block="by_region"] button.block-fold')!.click(),
    );
    await until(() => opened().length === 2, 'the row asked for again');
    expect(opened()).toEqual([salesRun.at, later]);
    expect(runs()).toHaveLength(2);
});

it('leaves the figures of a setting chosen since alone when an older row turns out to be too old', async () => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] button.block-fold'), 'the table');
    let refuse = (_: Response) => {};
    server.detail = () => new Promise<Response>((resolve) => (refuse = resolve));
    await act(async () =>
        document.querySelector<HTMLButtonElement>('[data-block="by_region"] button.block-fold')!.click(),
    );
    await until(() => requests.some((r) => r.path.endsWith('/detail')), 'the detail');
    server.run = () => new Promise(() => {});
    await press('basis', 'Accrual');
    await until(() => runs().length === 2, 'the run of the other setting');
    const code = 'dashboards.drawn_too_long_ago';
    await act(async () => refuse(Response.json({ error: 'Too long ago.', code }, { status: 409 })));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(runs()).toHaveLength(2);
    expect(runs()[1]!.signal!.aborted).toBe(false);
});

it('reads settings kept in the link in the shared format', async () => {
    render('/dashboards/db1?param.period=ytd&period=previous_year');
    await until(() => runs().length === 1, 'the run');
    // `param.period` is the link's; a bare `period` isn't a setting.
    expect(runs()[0]!.body).toEqual({ params: { period: 'ytd' } });
});

const pressed = (param: string) =>
    document.querySelector(`[data-param="${param}"] button[aria-pressed="true"]`)?.textContent ?? '';
const press = (param: string, label: string) =>
    act(async () =>
        [...document.querySelectorAll<HTMLButtonElement>(`[data-param="${param}"] button`)]
            .find((b) => b.textContent === label)!
            .click(),
    );

it('takes the figures off while a changed setting runs, and shows them with the settings they ran with', async () => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'the cash figures');
    let release: (run: DashboardRunResponse) => void = () => {};
    server.run = () => new Promise<DashboardRunResponse>((resolve) => (release = resolve));
    await press('basis', 'Accrual');
    await until(() => runs().length === 2, 'the accrual run');
    // The cash figures don't sit under "Accrual" while its run is out.
    expect(pressed('basis')).toBe('Accrual');
    expect(document.querySelector('[data-block="by_region"] tbody tr')).toBeNull();
    await act(async () => release({ ...salesRun, params: { ...salesRun.params, basis: 'accrual' } }));
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'the accrual figures');
    expect(pressed('basis')).toBe('Accrual');
});

it('drops a choice the run didn’t take, shows the setting it ran with, and doesn’t run again', async () => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'the first figures');
    // A newer definition no longer offers "in_store": the server ran its default.
    server.run = () => salesRun;
    await press('channel', 'In store');
    await until(() => runs().length === 2, 'the run');
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'the figures');
    expect(runs()[1]!.body).toEqual({ params: { period: 'trailing_12_months', channel: 'in_store' } });
    expect(pressed('channel')).toBe('Online');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(runs()).toHaveLength(2);
    // The next choice doesn't send the refused one again.
    await press('basis', 'Accrual');
    await until(() => runs().length === 3, 'the next run');
    expect(runs()[2]!.body).toEqual({ params: { period: 'trailing_12_months', basis: 'accrual' } });
});

it('saves remembered settings one at a time, so the last choice is the one kept', async () => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'the figures');
    let release: () => void = () => {};
    server.state = () => new Promise<unknown>((resolve) => (release = () => resolve({})));
    const saves = () => requests.filter((r) => r.path.endsWith('/state'));
    await press('basis', 'Accrual');
    await press('basis', 'Cash');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    // The second waits for the first, so a slow first can't land after it.
    expect(saves().map((r) => r.body)).toEqual([{ params: { basis: 'accrual' } }]);
    server.state = () => ({});
    await act(async () => release());
    await until(() => saves().length === 2, 'the second save');
    expect(saves()[1]!.body).toEqual({ params: { basis: 'cash' } });
});

it('lets the link decide a setting a newer definition keeps there, over an earlier choice', async () => {
    const router = render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'the figures');
    // The server runs what it's asked.
    const echo = (version: number) => (body: { params: Record<string, unknown> }) => ({
        ...salesRun,
        version,
        params: { ...salesRun.params, ...body.params } as DashboardRunResponse['params'],
    });
    server.run = echo(3);
    await press('basis', 'Accrual');
    await until(() => runs().length === 2, 'the accrual run');
    // Version 4 keeps basis in the link.
    const linked = stored(4);
    const parameters = (linked.dashboard.definition as typeof salesDashboard).parameters.map((p) =>
        p.name === 'basis' ? { ...p, remember: 'url' as const } : p,
    );
    linked.dashboard.definition = { ...(linked.dashboard.definition as typeof salesDashboard), parameters };
    server.dashboard = () => linked;
    server.run = echo(4);
    const refresh = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Refresh'))!;
    await act(async () => refresh.click());
    await until(() => loads().length === 2, 'version 4');
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'version 4’s figures');
    const before = runs().length;
    // The link has no basis: the earlier local choice doesn't count, and Cash (its default) is asked for.
    expect((runs()[before - 1]!.body as { params: Record<string, unknown> }).params.basis).toBe('cash');
    expect(pressed('basis')).toBe('Cash');
    await press('basis', 'Accrual');
    await until(() => runs().length > before, 'the linked run');
    expect((runs().at(-1)!.body as { params: Record<string, unknown> }).params.basis).toBe('accrual');
    // Back to Cash, the default: the link drops it, and the run still asks for Cash, so a
    // value the server remembered from before can't bring Accrual back.
    await press('basis', 'Cash');
    await until(() => runs().length > before + 1, 'the cash run');
    expect((runs().at(-1)!.body as { params: Record<string, unknown> }).params.basis).toBe('cash');
    expect(router.state.location.search).not.toContain('param.basis');
    await until(() => pressed('basis') === 'Cash', 'Cash shown');
});

it('tells a failed reload from an unreadable definition, and tries again from Refresh', async () => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'the figures');
    // Someone saved version 4; loading it fails once.
    server.run = () => ({ ...salesRun, version: 4 });
    server.dashboard = () => Response.json({ error: 'Unavailable' }, { status: 503 });
    const refresh = () => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Refresh'))!;
    await act(async () => refresh().click());
    await until(() => loads().length === 2, 'the failed reload');
    await until(() => !refresh().disabled, 'Refresh again');
    expect(document.body.textContent).not.toContain('newer version of Socio');
    expect(document.querySelector('[data-block="by_region"] tbody tr')).toBeNull();
    server.dashboard = () => stored(4, 'Acme sales (new)');
    await act(async () => refresh().click());
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'version 4’s figures');
    expect(title()).toBe('Acme sales (new)');
    expect(document.querySelector('[role="alert"]')).toBeNull();
});

it('keeps saves in order across leaving the page and coming back', async () => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'the figures');
    const releases: Array<() => void> = [];
    server.state = () => new Promise<unknown>((resolve) => releases.push(() => resolve({})));
    const saves = () => requests.filter((r) => r.path.endsWith('/state')).map((r) => r.body);
    await press('basis', 'Accrual');
    await press('basis', 'Cash');
    // Leave and come back while the first save is out.
    act(() => root.unmount());
    root = createRoot(host);
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'the figures again');
    await press('basis', 'Accrual');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(saves()).toEqual([{ params: { basis: 'accrual' } }]);
    // Each save goes out after the one before it: the newest choice is the last one saved.
    for (let n = 1; n <= 3; n++) {
        await until(() => releases.length === n, `save ${n}`);
        await act(async () => releases[n - 1]!());
    }
    expect(saves()).toEqual([
        { params: { basis: 'accrual' } },
        { params: { basis: 'cash' } },
        { params: { basis: 'accrual' } },
    ]);
});

it('never sends a save queued before a sign-out, or for the person signed in before', async () => {
    render('/dashboards/db1');
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'the figures');
    const releases: Array<() => void> = [];
    server.state = () => new Promise<unknown>((resolve) => releases.push(() => resolve({})));
    const saves = () => requests.filter((r) => r.path.endsWith('/state')).map((r) => r.body);
    // Two saves, the second waiting behind the first; then a sign-out.
    await press('basis', 'Accrual');
    await press('basis', 'Cash');
    await until(() => releases.length === 1, 'the first save');
    act(() => forgetSessionMemory());
    await act(async () => releases[0]!());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(saves()).toEqual([{ params: { basis: 'accrual' } }]);

    // The same while the shell comes to show another person (signed in in another tab).
    await press('basis', 'Accrual');
    await press('basis', 'Cash');
    await until(() => releases.length === 2, 'the next save');
    const other = { workspace: { ...shell.workspace, user: { id: 'u-bea', name: 'Bea', role: 'member' } } };
    render('/dashboards/db1', other as unknown as Shell);
    await act(async () => releases[1]!());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(saves()).toEqual([{ params: { basis: 'accrual' } }, { params: { basis: 'accrual' } }]);
    // Bea's own choices are saved.
    await until(() => !!document.querySelector('[data-block="by_region"] tbody tr'), 'the figures for Bea');
    await press('basis', 'Cash');
    await until(() => releases.length === 3, 'Bea’s save');
    expect(saves().at(-1)).toEqual({ params: { basis: 'cash' } });
});

describe('the list’s "Recently viewed"', () => {
    /** The dashboard's load, answered when the test says. */
    function held() {
        let answer!: () => void;
        const answered = new Promise<void>((resolve) => (answer = resolve));
        server.dashboard = async () => {
            await answered;
            return stored(3);
        };
        return () => act(async () => answer());
    }
    function mount(as: Shell) {
        const router = createMemoryRouter([{ path: '/dashboards/:id', element: <DashboardPage id="db1" /> }], {
            initialEntries: ['/dashboards/db1'],
        });
        const show = (value: Shell) =>
            act(() =>
                root.render(
                    <ShellContext.Provider value={value}>
                        <RouterProvider router={router} />
                    </ShellContext.Provider>,
                ),
            );
        show(as);
        return show;
    }

    it('records the dashboard for the person who opened it', async () => {
        render('/dashboards/db1');
        await until(() => title() === 'Acme sales', 'the dashboard');
        expect(readRecent('u-ada')).toEqual(['db1']);
    });

    it('records nothing when the person signs out while it loads', async () => {
        const answer = held();
        render('/dashboards/db1');
        await until(() => loads().length === 1, 'the load');
        act(() => forgetSessionMemory());
        await answer();
        await until(() => title() === 'Acme sales', 'the dashboard');
        expect(readRecent('u-ada')).toEqual([]);
    });

    it('records the dashboard for the person it is open for, when the shell switches accounts while it loads', async () => {
        const answer = held();
        const show = mount(shell);
        await until(() => loads().length === 1, 'the load');
        show(bob);
        await answer();
        await until(() => title() === 'Acme sales', 'the dashboard');
        expect(readRecent('u-ada')).toEqual([]);
        // Bob's page read it for Bob.
        expect(loads()).toHaveLength(2);
        expect(readRecent('u-bob')).toEqual(['db1']);
    });

    it('records nothing when the page closed before the load answered', async () => {
        const answer = held();
        render('/dashboards/db1');
        await until(() => loads().length === 1, 'the load');
        act(() => root.unmount());
        root = createRoot(host);
        await answer();
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(readRecent('u-ada')).toEqual([]);
    });
});

it('lists the checks that stopped a publish with their figures, until one goes through', async () => {
    server.dashboard = () => plainDraft(3);
    server.publish = () =>
        Response.json(
            {
                error: 'These checks must pass first: Payouts match.',
                code: 'dashboards.checks_failing',
                checks: [
                    {
                        name: 'payouts',
                        label: 'Payouts match',
                        status: 'fail',
                        left: 125000,
                        right: 100000,
                        difference: 25000,
                        tolerance: 0,
                        format: { name: 'value', kind: 'currency', currency: 'USD', minorUnits: true },
                        at: 1,
                    },
                    { name: 'region', label: 'Has a region', status: 'unknown', reasonCode: 'query_failed', at: 1 },
                ],
            },
            { status: 409 },
        );
    render('/dashboards/db1');
    const failing = () => document.querySelector('[data-slot="dashboard-failing-checks"]');
    await until(() => !!button('Publish'), 'the page');
    await publishIt();
    await until(() => !!failing(), 'the failing checks');
    expect(failing()!.textContent).toContain('Not published.');
    expect(failing()!.textContent).toContain('Payouts match');
    // Each check's figures read by its own column: cents as dollars.
    expect(failing()!.textContent).toContain('$1,250');
    expect(failing()!.textContent).toContain('Has a region');
    server.publish = () => Response.json(stored(4));
    await publishIt();
    await until(() => loads().length === 2, 'the dashboard loaded again');
    expect(failing()).toBeNull();
});

describe('the ⋯ menu', () => {
    const inSales = { ...shell, workspace: { ...shell.workspace, spaces: [{ id: 's1', name: 'Sales' }] } } as Shell;
    const more = () => document.querySelector<HTMLButtonElement>('button[aria-label="More actions"]');
    const dialog = () => document.querySelector('[data-slot="dashboard-move"]');
    const button = (label: string) =>
        [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement;
    const moves = () => requests.filter((r) => /\/(draft|unshare)$/.test(r.path));
    const show = (change: Partial<DashboardResponse['dashboard']>) => {
        const answer = stored(3);
        Object.assign(answer.dashboard, { spaceId: 's1', ...change });
        server.dashboard = () => answer;
        render('/dashboards/db1', inSales);
    };
    const choose = async (item: string) => {
        await until(() => !!more(), 'the menu');
        await act(async () => {
            more()!.focus();
            more()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        const found = () =>
            [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === item);
        await until(() => !!found(), item);
        await act(async () => found()!.click());
        await until(() => !!dialog(), 'the confirmation');
    };

    it('says how many people lose access, then returns the dashboard to draft', async () => {
        show({ canReturnToDraft: true, canUnshare: true });
        await choose('Return to draft');
        await until(() => !button('Return to draft').disabled, 'the count');
        expect(dialog()!.textContent).toContain('11 other people in Sales will no longer see it.');
        expect(moves()).toEqual([]);
        await act(async () => button('Return to draft').click());
        await until(() => loads().length === 2, 'the dashboard loaded again');
        expect(moves()).toMatchObject([{ path: '/api/dashboards/db1/draft', body: { baseVersion: 3 } }]);
        expect(dialog()).toBeNull();
    });

    it('says that someone without metrics can’t undo it themselves when it uses some', async () => {
        const undone = 'until an admin turns on metrics for you';
        show({ canReturnToDraft: true, canUnshare: true, needsMetrics: true });
        await choose('Return to draft');
        expect(dialog()!.textContent).toContain(`can’t publish it again ${undone}`);
        await until(() => !button('Cancel').disabled, 'Cancel');
        await act(async () => button('Cancel').click());
        await until(() => document.activeElement === more(), 'the focus back on ⋯');
        await choose('Unshare from Sales');
        expect(dialog()!.textContent).toContain(`can’t share it to a Space again ${undone}`);
        act(() => root.unmount());
        root = createRoot(host);
        show({ status: 'draft', needsMetrics: true });
        await until(() => document.body.textContent!.includes(`can’t publish it ${undone}`), 'the banner');
    });

    it('tells an owner without metrics why there is no Edit, and nobody else', async () => {
        const why = 'This dashboard uses metrics, so you can’t edit it until an admin turns on metrics for you.';
        show({ needsMetrics: true, canEdit: false });
        await until(() => document.body.textContent!.includes(why), 'why');
        act(() => root.unmount());
        root = createRoot(host);
        show({ needsMetrics: true, canEdit: false, ownerUserId: 'u-someone' });
        await until(() => loads().length === 2, 'the other one');
        await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(document.body.textContent).not.toContain(why);
    });

    it('says nobody loses access to a draft, and loads the newest version after a conflict', async () => {
        show({ status: 'draft', canUnshare: true });
        await choose('Unshare from Sales');
        expect(dialog()!.textContent).toContain('Nobody loses access. It’s a draft, which only you can see.');
        expect(requests.some((r) => r.path.endsWith('/audience'))).toBe(false);
        server.move = () => Response.json({ error: 'x', code: 'dashboards.conflict' }, { status: 409 });
        await act(async () => button('Unshare').click());
        await until(() => loads().length === 2, 'the dashboard loaded again');
        expect(moves()).toMatchObject([{ path: '/api/dashboards/db1/unshare', body: { baseVersion: 3 } }]);
    });

    it('still says who loses access when the count can’t be read, and shows no menu without an action', async () => {
        server.audience = () => Response.json({}, { status: 500 });
        show({ canUnshare: true });
        await choose('Unshare from Sales');
        await until(() => !button('Unshare').disabled, 'the answer');
        expect(dialog()!.textContent).toContain('People in Sales will no longer see it.');
        await act(async () => button('Cancel').click());
        expect(moves()).toEqual([]);
        await until(() => document.activeElement === more(), 'the focus back on ⋯');
        act(() => root.unmount());
        root = createRoot(host);
        show({});
        await until(() => title() === 'Acme sales', 'the page');
        expect(more()).toBeNull();
    });
});

describe('sharing to a Space', () => {
    const inSpaces = (...spaces: object[]) => ({ ...shell, workspace: { ...shell.workspace, spaces } }) as Shell;
    const sales = { id: 's1', name: 'Sales', access: 'editor' };
    const support = { id: 's2', name: 'Support', access: 'editor' };
    const reads = { id: 's3', name: 'Finance', access: 'reader' };
    const more = () => document.querySelector<HTMLButtonElement>('button[aria-label="More actions"]');
    const dialog = () => document.querySelector('[data-slot="dashboard-share"]');
    const share = () => [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === 'Share')!;
    const counts = () => requests.filter((r) => r.path.endsWith('/audience')).map((r) => r.search);
    const press = (at: HTMLElement, key: string) =>
        act(async () => {
            at.focus();
            at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        });
    const show = (as: Shell, change: Partial<DashboardResponse['dashboard']> = {}) => {
        Element.prototype.hasPointerCapture ??= () => false;
        Element.prototype.scrollIntoView ??= () => {};
        const answer = stored(3);
        Object.assign(answer.dashboard, { canShare: true, ...change });
        server.dashboard = () => answer;
        render('/dashboards/db1', as);
    };
    const open = async () => {
        await until(() => !!more(), 'the menu');
        await press(more()!, 'Enter');
        const item = () =>
            [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
                (i) => i.textContent === 'Share to a Space…',
            );
        await until(() => !!item(), 'the item');
        await act(async () => item()!.click());
        await until(() => !!dialog(), 'the dialog');
    };

    it('asks for a Space the person edits, says who gains access, and lists the checks that stop it', async () => {
        server.audience = () => Response.json({ schema: 1, people: 12, withoutData: 3 });
        show(inSpaces(sales, support, reads));
        await open();
        expect(share().disabled).toBe(true);
        expect(counts()).toEqual([]);
        await press(dialog()!.querySelector<HTMLElement>('[role="combobox"]')!, 'Enter');
        const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
        await until(() => options().length > 0, 'the Spaces');
        expect(options().map((o) => o.textContent)).toEqual(['Sales', 'Support']);
        await press(options()[1]!, 'Enter');
        await until(() => !share().disabled, 'the count');
        expect(counts()).toEqual(['?space=s2']);
        expect(dialog()!.textContent).toContain('11 other people in Support will see it.');
        expect(dialog()!.textContent).toContain('3 of them can’t read all of its data.');
        server.move = () =>
            Response.json(
                {
                    error: 'x',
                    code: 'dashboards.checks_failing',
                    checks: [{ name: 'region', label: 'Has a region', status: 'unknown', at: 1 }],
                },
                { status: 409 },
            );
        await act(async () => share().click());
        const failing = () => document.querySelector('[data-slot="dashboard-failing-checks"]');
        await until(() => !!failing(), 'the failing checks');
        expect(failing()!.textContent).toContain('Not shared.');
        expect(failing()!.textContent).toContain('Has a region');
        expect(requests.filter((r) => r.path.endsWith('/share'))).toMatchObject([
            { path: '/api/dashboards/db1/share', body: { baseVersion: 3, spaceId: 's2' } },
        ]);
    });

    it.each([
        ['no_access', 'You can’t see all its data yourself, so we can’t say who else can.'],
        ['shared_area', 'Some of its data is in a socio’s shared area, so we can’t say who else can read it.'],
    ])('says why it can’t tell who reads the data (%s)', async (unknown, line) => {
        server.audience = () => Response.json({ schema: 1, people: 12, unknown });
        show(inSpaces(sales, reads));
        await open();
        await until(() => dialog()!.textContent.includes('11 other people'), 'the count');
        expect(dialog()!.textContent).toContain(line);
        expect(dialog()!.textContent).not.toContain('of them');
    });

    it('speaks of one person as one', async () => {
        server.audience = () => Response.json({ schema: 1, people: 2, withoutData: 1 });
        show(inSpaces(sales));
        await open();
        await until(() => !share().disabled, 'the count');
        expect(dialog()!.textContent).toContain('1 other person in Sales will see it.They can’t read all of its data');
    });

    it('picks the only Space there is, and says nobody gains access to a draft yet', async () => {
        show(inSpaces(sales, reads), { status: 'draft' });
        await open();
        expect(dialog()!.textContent).toContain(
            'Nobody else sees it yet. It’s a draft, so people in Sales see it only once',
        );
        expect(counts()).toEqual([]);
        await act(async () => share().click());
        await until(() => loads().length === 2, 'the dashboard loaded again');
    });

    it('offers nothing to someone who edits no Space', async () => {
        show(inSpaces(reads));
        await until(() => title() === 'Acme sales', 'the page');
        expect(more()).toBeNull();
    });
});

it('publishes the version on screen, and shows the newest one instead when it changed', async () => {
    server.dashboard = () => plainDraft(3);
    render('/dashboards/db1');
    await until(() => !!button('Publish'), 'the page');
    server.publish = () => Response.json({ error: 'x', code: 'dashboards.conflict' }, { status: 409 });
    server.dashboard = () => plainDraft(4, 'Acme sales (new)');
    // Asked about once it was saved: the review is of what isn't on screen yet, and that isn't what goes live.
    server.review = () => Response.json(reviewOf(4));
    server.run = () => ({ ...salesRun, version: 4 });
    const said = vi.spyOn(toast, 'error');
    await publishIt();
    await until(() => title() === 'Acme sales (new)', 'the newest version');
    expect(said).toHaveBeenCalledWith(expect.stringContaining('Someone changed this dashboard since you opened it.'));
    said.mockRestore();
    server.publish = () => Response.json(stored(5));
    await publishIt();
    await until(() => loads().length === 3, 'the dashboard loaded again');
    expect(requests.filter((r) => r.path.endsWith('/publish')).map((r) => r.body)).toEqual([
        { baseVersion: 3, review: 'seen-4' },
        { baseVersion: 4, review: 'seen-4' },
    ]);
});

it('asks before it publishes: who will see it, in the Space or alone, and what if that can’t be read', async () => {
    const inSales = { ...shell, workspace: { ...shell.workspace, spaces: [{ id: 's1', name: 'Sales' }] } } as Shell;
    server.dashboard = () => plainDraft(3);
    server.review = () => Response.json(reviewOf(3, 's1'));
    render('/dashboards/db1', inSales);
    await until(() => !!button('Publish'), 'the page');
    const ask = async (text: string) => {
        await act(async () => button('Publish')!.click());
        await until(() => publishDialog()?.textContent?.includes(text) === true, text);
    };
    const cancel = async () => {
        await act(async () => button('Cancel', publishDialog()!)!.click());
        await until(() => !publishDialog(), 'the dialog closed');
    };
    await ask('11 other people in Sales will see it.');
    expect(publishDialog()!.textContent).toContain('2 of them can’t read all of its data.');
    await cancel();
    server.review = () => Response.json(reviewOf(3));
    await ask('Only you will see it.');
    expect(publishDialog()!.textContent).not.toContain('of them');
    await cancel();
    server.review = () => Response.json({ error: 'Down for now.' }, { status: 500 });
    await ask('Down for now.');
    expect(button('Publish', publishDialog()!)!.disabled).toBe(true);
    expect(requests.some((r) => r.path.endsWith('/publish'))).toBe(false);
});

it('has a page to look it over instead, when it has checks', async () => {
    const draft = stored(3);
    Object.assign(draft.dashboard, { status: 'draft', canPublish: true });
    server.dashboard = () => draft;
    render('/dashboards/db1');
    const link = () => document.querySelector('a[href="/dashboards/db1/review"]');
    await until(() => !!link(), 'the page');
    expect(link()!.textContent).toBe('Publish');
});

// Who doesn't have metrics is told the same of the figures they see.
// `from an older server`: one that says it in `metrics` alone.
describe.each(['with', 'without', 'from an older server'])(
    'metrics whose nightly history stopped, with the flag or not: %s',
    (from) => {
        const part = (metric: string) => ({ metric, version: 1, label: metric, meaning: '', ownerUserId: 'u-ada' });
        const metric = {
            version: 1,
            label: '',
            meaning: '',
            unit: { unit: 'number' as const },
            ownerUserId: 'u-ada',
            reads: true,
        };
        const ORDERS = { metric: 'open_orders', label: 'Open orders', since: '2020-11-30', why: 'owner_left' as const };
        const QUOTES = { ...ORDERS, metric: 'open_quotes', label: 'Open quotes' };
        const STOCK = { metric: 'stock', label: 'Stock', since: '2020-12-02' };
        const CREDIT = { metric: 'credit', label: 'Credit', since: '2020-12-05', why: 'failed' as const };
        /** Opens a dashboard on which these stopped; `kpis` and `trend` show them, `trend` through a ratio. */
        const opened = (
            unrecorded: Array<typeof ORDERS | typeof STOCK | typeof CREDIT>,
            kpis = ['open_orders'],
            details?: Record<string, string[]>,
        ) => {
            const answer = stored(3);
            const names = { open_orders: metric, turnover: { ...metric, parts: [part('sales'), part('stock')] } };
            const metrics = {
                names,
                blocks: { kpis, trend: ['turnover'] },
                unrecorded,
                ...(details ? { details } : {}),
            };
            const notes = {
                dateless: [],
                unrecorded: unrecorded.map(({ metric, ...told }) => {
                    const [block, shown] = metric === 'stock' ? ['trend', 'turnover'] : ['kpis', metric];
                    return { ...told, blocks: details?.[block]?.includes(shown) ? [] : [block] };
                }),
            };
            server.dashboard = () => ({
                ...answer,
                dashboard: {
                    ...answer.dashboard,
                    ...(from === 'from an older server' ? {} : { notes }),
                    ...(from === 'without' ? {} : { metrics }),
                },
            });
            render('/dashboards/db1');
            return until(() => !!notice(), 'the notice');
        };
        const notice = () => document.querySelector('[data-slot="dashboard-unrecorded"]');
        const list = () => notice()!.querySelector('ul')!;
        beforeEach(() => {
            // "How is this worked out" beside a metric asks for the page's width.
            vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
        });
        const without = (block: string, answer: DashboardRunResponse['blocks'][string]) => () => ({
            ...salesRun,
            blocks: { ...salesRun.blocks, [block]: answer },
        });

        it('says first that a figure is up to date', async () => {
            await opened([ORDERS]);
            expect(notice()!.textContent).toBe(
                'Open orders is up to date, but its nightly history stopped on November 30, 2020, because the owner left.',
            );
        });

        it('doesn’t say it of one the person can’t read, or that failed, also through a ratio', async () => {
            server.run = without('kpis', { status: 'no_access', source: 'orders' });
            await opened([ORDERS]);
            expect(notice()!.textContent).toBe(
                'The nightly history of Open orders stopped on November 30, 2020, because the owner left.',
            );
            act(() => root.render(null));
            server.run = without('trend', { status: 'error', code: DASHBOARD_RUN_CODES.queryFailed });
            await opened([STOCK]);
            expect(notice()!.textContent).toBe('The nightly history of Stock stopped on December 2, 2020.');
            act(() => root.render(null));
            await opened([ORDERS, STOCK]);
            expect(notice()!.textContent).toContain('The nightly history of 2 metrics has stopped.');
        });

        it('doesn’t say it beside a figure from that history', async () => {
            const { kpis } = salesRun.blocks;
            const past =
                kpis!.status === 'ok' ? { ...kpis!, result: { ...kpis!.result, sampled: true as const } } : kpis!;
            server.run = without('kpis', past);
            await opened([ORDERS, STOCK]);
            expect(notice()!.querySelector('p')!.textContent!.trim()).toBe(
                'The nightly history of 2 metrics has stopped.',
            );
        });

        it('doesn’t say it while the header says that something on the page is older', async () => {
            const older = () => document.querySelector('[data-slot="dashboard-kept"]')!.textContent;
            await opened([ORDERS]);
            expect(notice()!.textContent).toContain('Open orders is up to date');
            const press = async () => {
                const before = runs().length;
                const refresh = [...document.querySelectorAll('button')].find(
                    (b) => b.textContent?.trim() === 'Refresh',
                )!;
                act(() => refresh.click());
                await until(() => runs().length > before && !refresh.disabled, 'the refresh');
            };
            expect(older()).toBe('');
            // Its own figure, or another block's: the two lines never say different things.
            for (const block of ['kpis', 'trend']) {
                server.run = without(block, { status: 'error', code: DASHBOARD_RUN_CODES.analyticsBusy });
                await press();
                expect(notice()!.textContent).toMatch(/^The nightly history of Open orders stopped on/);
                expect(older()).toContain('Too much was asked for at once.');
            }
            // Read again, it is.
            server.run = () => salesRun;
            await press();
            expect(older()).toBe('');
            expect(notice()!.textContent).toContain('Open orders is up to date');
        });

        it('doesn’t say it of one that is only in the rows a table opens to', async () => {
            await opened([CREDIT], ['open_orders', 'credit'], { kpis: ['credit'] });
            expect(notice()!.textContent).toMatch(/^The nightly history of Credit stopped on/);
            act(() => root.render(null));
            await opened([ORDERS], ['open_orders'], { trend: ['turnover'] });
            expect(notice()!.textContent).toContain('Open orders is up to date');
            // Through a ratio in those rows alone.
            act(() => root.render(null));
            await opened([STOCK], ['open_orders'], { trend: ['turnover'] });
            expect(notice()!.textContent).toMatch(/^The nightly history of Stock stopped on/);
        });

        it('doesn’t say it of figures that were taken away for other settings', async () => {
            await opened([ORDERS]);
            const { promise, resolve } = Promise.withResolvers<DashboardRunResponse>();
            server.run = () => promise;
            await press('basis', 'Accrual');
            await until(() => runs().length === 2, 'the run with the new setting');
            expect(notice()!.textContent).toMatch(/^The nightly history of Open orders stopped on/);
            await act(async () => resolve({ ...salesRun, params: { ...salesRun.params, basis: 'accrual' } }));
            await until(() => notice()!.textContent!.includes('is up to date'), 'the new figures');
        });

        it('lists several, those that stopped together on one line', async () => {
            await opened([ORDERS, STOCK, QUOTES], ['open_orders', 'open_quotes']);
            expect(notice()!.querySelector('p')!.textContent!.trim()).toBe(
                'The figures below are up to date, but the nightly history of 3 metrics has stopped.',
            );
            expect([...list().children].map((line) => line.textContent)).toEqual([
                'Open orders and Open quotes: since November 30, 2020, the owner left',
                'Stock: since December 2, 2020',
            ]);
            expect(list().hidden).toBe(false);
            expect(notice()!.querySelector('button')).toBeNull();
        });

        it('folds more than two lines', async () => {
            await opened([ORDERS, STOCK, CREDIT]);
            const button = notice()!.querySelector('button')!;
            expect([list().hidden, button.textContent, button.getAttribute('aria-expanded')]).toEqual([
                true,
                'Show details',
                'false',
            ]);
            act(() => button.click());
            expect([list().hidden, button.textContent, button.getAttribute('aria-expanded')]).toEqual([
                false,
                'Hide details',
                'true',
            ]);
            expect(list().children).toHaveLength(3);
        });
    },
);

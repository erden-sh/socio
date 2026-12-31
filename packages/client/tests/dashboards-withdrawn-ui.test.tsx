// @vitest-environment jsdom
/** A dashboard taken back while it is open: its page notices, drops the figures and says what may have happened. */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { salesDashboard, salesDetail, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import type { WorkspaceState } from '@socio/shared/types';

import { refreshShown } from '../src/lib/change-channel';
import { CompareVersions } from '../src/modules/dashboards/CompareVersions';
import { DashboardEditor } from '../src/modules/dashboards/DashboardEditor';
import { DashboardPage } from '../src/modules/dashboards/DashboardPage';
import { forgetListPrefs } from '../src/modules/dashboards/list-prefs';
import { PublishReview } from '../src/modules/dashboards/PublishReview';
import { STILL_SHARED_MS } from '../src/modules/dashboards/still-shared';
import { ShellContext, type Shell } from '../src/shell/shell-context';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const shellReads = vi.fn();
const shell = {
    workspace: {
        user: { id: 'u-bob', name: 'Bob', role: 'member' },
        flags: { on: ['dashboards'] },
        spaces: [],
        dots: [],
    } as unknown as WorkspaceState,
    refresh: () => shellReads(),
} as unknown as Shell;

const stored = (more: object = {}) =>
    Response.json({
        schema: 1,
        dashboard: {
            id: 'db1',
            title: 'Acme sales',
            spaceId: 'team',
            ownerUserId: 'u-ada',
            status: 'published',
            version: 3,
            updatedAt: 1,
            canEdit: false,
            canPublish: false,
            definition: salesDashboard,
            ...more,
        },
        state: null,
    });
/** English readers see the server's own words. */
const WORDS = 'This dashboard isn’t available. It may have been deleted, or it isn’t shared with you.';
const withdrawn = () => Response.json({ error: WORDS, code: 'dashboards.not_found' }, { status: 404 });

let root: Root;
let dashboard: () => Response | Promise<Response>;
let run: () => unknown;
let runs: number;
let detail: () => unknown;
/** What publishing or sharing answers. */
let send: () => Response | Promise<Response>;
/** What there is to look at before publishing; else as the dashboard answers. */
let review: (() => Response | Promise<Response>) | undefined;
let asked: number;
/** The page's own question, as its timer asks it. */
let tick: (() => void) | undefined;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    dashboard = () => stored();
    review = undefined;
    run = () => salesRun;
    asked = 0;
    runs = 0;
    detail = () => salesDetail;
    tick = undefined;
    const real = globalThis.setInterval;
    vi.stubGlobal('setInterval', ((run: () => void, ms: number) => {
        if (ms === STILL_SHARED_MS) {
            tick = run;
        }
        return real(run, ms);
    }) as typeof setInterval);
    vi.stubGlobal('fetch', async (input: string) => {
        const { pathname } = new URL(input, 'http://app.test');
        if (/\/dashboards\/db1(\/review)?$/.test(pathname)) {
            asked += 1;
            return pathname.endsWith('/review') && review ? review() : dashboard();
        }
        if (pathname.endsWith('/run')) {
            runs += 1;
            const answer = await run();
            return answer instanceof Response ? answer : Response.json(answer);
        }
        if (/\/(publish|share)$/.test(pathname)) {
            return send();
        }
        if (pathname.endsWith('/audience')) {
            return Response.json({ schema: 1, people: 12, withoutData: 0 });
        }
        return Response.json(pathname.endsWith('/detail') ? await detail() : {});
    });
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    forgetListPrefs();
});

async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 300; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}
function render(page: ReactNode) {
    const router = createMemoryRouter([{ path: '*', element: page }], { initialEntries: ['/dashboards/db1'] });
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
}
const figures = () => !!document.querySelector('[data-block="by_region"] tbody tr');
const open = async () => {
    render(<DashboardPage id="db1" />);
    await until(figures, 'the figures');
};
/** Nothing of the dashboard, what may have happened, and the one way on. */
const saysGone = async () => {
    await until(() => !!document.querySelector('[role="alert"]'), 'the words');
    expect(document.querySelector('[role="alert"]')!.textContent).toBe(WORDS);
    expect(document.querySelectorAll('[data-block]')).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/Acme|431,060|1,418,240/);
    const link = [...document.querySelectorAll('a')].find((one) => one.textContent!.includes('Back to Dashboards'));
    expect(link!.getAttribute('href')).toBe('/dashboards');
    expect(document.body.textContent).not.toContain('Try again');
};

it('asks at least twice a minute while it is in view, and drops everything once it is taken back', async () => {
    expect(STILL_SHARED_MS).toBeLessThan(30_000);
    await open();
    const before = asked;
    await act(async () => tick!());
    expect(asked).toBe(before + 1);
    expect(figures()).toBe(true);
    dashboard = withdrawn;
    await act(async () => tick!());
    await saysGone();
});

it('asks at once when its tab comes back, and not while nobody sees it', async () => {
    await open();
    const before = asked;
    const view = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => tick!());
    expect(asked).toBe(before);
    view.mockReturnValue('visible');
    dashboard = withdrawn;
    // What the shell does then (use-tab-refresh.ts).
    await act(() => refreshShown());
    await saysGone();
    // Shared again: the next time the tab comes back, it is there.
    dashboard = () => stored();
    await act(() => refreshShown());
    await until(figures, 'the figures again');
});

it('takes a session that ended for no dashboard taken back: the shell goes to the sign-in page', async () => {
    await open();
    shellReads.mockClear();
    dashboard = () => Response.json({ error: 'Sign in first.', code: 'auth.required' }, { status: 401 });
    await act(async () => tick!());
    await until(() => !figures(), 'the figures gone');
    expect(shellReads).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toMatch(/isn’t available|Back to Dashboards|Acme/);
    // One that was taken back is no reason to look at the session.
    dashboard = withdrawn;
    await act(() => refreshShown());
    expect(shellReads).toHaveBeenCalledOnce();
});

it.each([
    ['the server fails', () => new Response('no', { status: 500 })],
    ['too much is asked for', () => Response.json({ error: 'Later.', code: 'http.rate_limited' }, { status: 429 })],
    ['there is no network', () => Promise.reject(new TypeError('Failed to fetch'))],
])('keeps its figures when %s', async (_why, answer) => {
    await open();
    dashboard = answer;
    await act(async () => tick!());
    await act(() => refreshShown());
    expect(figures()).toBe(true);
    expect(document.querySelector('[role="alert"]')).toBeNull();
});

const clickOn = (text: string) =>
    act(() => [...document.querySelectorAll('button')].find((one) => one.textContent!.includes(text))!.click());

it('never shows the figures of a run that was out when it was taken back', async () => {
    await open();
    let answer!: (value: unknown) => void;
    run = () => new Promise((resolve) => (answer = resolve));
    clickOn('Refresh');
    await until(() => runs === 2, 'the run');
    dashboard = withdrawn;
    await act(async () => tick!());
    await saysGone();
    await act(async () => answer(salesRun));
    await saysGone();
    expect(runs).toBe(2);
});

it('asks once more when a late “no” is older than a “yes”, and goes by that', async () => {
    await open();
    const late: Array<(value: Response) => void> = [];
    const held = () => new Promise<Response>((resolve) => late.push(resolve));
    // Asked while it was taken back, and answered only after it was shared again and asked anew.
    dashboard = held;
    await act(async () => tick!());
    dashboard = () => stored();
    await act(async () => tick!());
    const before = asked;
    await act(async () => late[0]!(withdrawn()));
    expect(asked).toBe(before + 1);
    expect(figures()).toBe(true);
    // A run the same: it is run again.
    run = held;
    clickOn('Refresh');
    await until(() => runs === 2, 'the run');
    await act(async () => tick!());
    run = () => salesRun;
    await act(async () => late[1]!(withdrawn()));
    await until(() => runs === 3, 'the run again');
    expect(figures()).toBe(true);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    // The older question can have reached the server last: then the "no" is the newer one.
    dashboard = held;
    await act(async () => tick!());
    dashboard = () => stored();
    await act(async () => tick!());
    dashboard = withdrawn;
    await act(async () => late[2]!(withdrawn()));
    await saysGone();
});

it('loads a newer version again when that was refused before a newer “yes”', async () => {
    await open();
    let late!: (value: Response) => void;
    // A save in between makes the page load it again; taken back and shared again meanwhile.
    run = () => ({ ...salesRun, version: 4 });
    dashboard = () => new Promise((resolve) => (late = resolve));
    const before = asked;
    clickOn('Refresh');
    await until(() => asked === before + 1, 'the load');
    dashboard = () => stored({ version: 4 });
    await act(async () => tick!());
    await act(async () => late(withdrawn()));
    await until(() => asked === before + 3 && figures(), 'the load again');
    expect(document.querySelector('[role="alert"]')).toBeNull();
});

it('takes no late answer from before it was shared again', async () => {
    await open();
    const late: Array<(value: Response) => void> = [];
    dashboard = () => new Promise((resolve) => late.push(resolve));
    await act(async () => tick!());
    dashboard = withdrawn;
    await act(async () => tick!());
    await saysGone();
    dashboard = () => stored();
    await act(() => refreshShown());
    await until(figures, 'the figures again');
    await act(async () => late[0]!(withdrawn()));
    expect(figures()).toBe(true);
});

it('keeps what it shows when someone saved it in between, until the next refresh', async () => {
    await open();
    dashboard = () => stored({ version: 4, definition: { ...salesDashboard, title: 'Acme sales (new)' } });
    await act(async () => tick!());
    expect(figures()).toBe(true);
    expect(document.body.textContent).not.toContain('(new)');
    expect(runs).toBe(1);
    run = () => ({ ...salesRun, version: 4 });
    clickOn('Refresh');
    await until(() => document.body.textContent!.includes('Acme sales (new)') && figures(), 'the new version');
});

it.each([
    ['page', DashboardPage],
    ['editor', DashboardEditor],
    ['review', PublishReview],
    ['newer versions', CompareVersions],
])('says the same of one that was never there: its %s', async (_name, Page) => {
    dashboard = withdrawn;
    render(<Page id="db1" />);
    await saysGone();
});

it('offers to try again when loading it failed', async () => {
    dashboard = () => new Response('no', { status: 500 });
    render(<DashboardPage id="db1" />);
    await until(() => !!document.querySelector('[role="alert"]'), 'the words');
    dashboard = () => stored();
    expect(document.body.textContent).not.toContain('Back to Dashboards');
    act(() => [...document.querySelectorAll('button')].find((one) => one.textContent!.includes('Try again'))!.click());
    await until(figures, 'the figures');
});

/** As the server answers once some of its data is taken back: the page's own questions, then its runs. */
const taken = (unread = ['by_region', 'check.payouts_match']) => stored({ unread, locked: ['by_region'] });
const without = () => ({
    ...salesRun,
    blocks: { ...salesRun.blocks, by_region: { status: 'no_access', source: 'Acme' } },
    checks: [],
});
const figureOf = (name: string) => document.querySelector(`[data-block="${name}"]`)?.textContent ?? '';

it('drops figures of data that was taken back at once, and has what is left worked out one time', async () => {
    await open();
    const kpis = figureOf('kpis');
    dashboard = () => taken();
    let answer!: (value: unknown) => void;
    run = () => new Promise((resolve) => (answer = resolve));
    await act(async () => tick!());
    // Before anything new is worked out.
    await until(() => runs === 2, 'the run');
    expect(figures()).toBe(false);
    expect(document.body.textContent).not.toMatch(/431,060|1,418,240/);
    await act(async () => answer(without()));
    await until(() => figureOf('kpis') === kpis, 'the others');
    expect(figureOf('by_region')).toContain('This data is no longer available, or you don’t have access to it.');
    // Known by now: asked again, nothing more is run.
    await act(async () => tick!());
    await act(() => refreshShown());
    expect(runs).toBe(2);
    expect(figureOf('kpis')).toBe(kpis);
});

it('drops them too when the page can’t have the rest just now, and when a run from before answers late', async () => {
    await open();
    let late!: (value: unknown) => void;
    run = () => new Promise((resolve) => (late = resolve));
    clickOn('Refresh');
    await until(() => runs === 2, 'the run from before');
    dashboard = () => taken();
    run = () => Response.json({ error: 'Too much is asked for.', code: 'http.rate_limited' }, { status: 429 });
    await act(async () => tick!());
    await until(() => runs === 3, 'the run after');
    await act(async () => late(salesRun));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(document.body.textContent).not.toMatch(/431,060|1,418,240/);
    // Its Refresh has the rest.
    run = without;
    clickOn('Refresh');
    await until(() => /\d/.test(figureOf('kpis')), 'the others');
    expect(figureOf('by_region')).not.toMatch(/431,060/);
});

it('has the figures again once the data is shared again', async () => {
    dashboard = () => taken();
    run = without;
    render(<DashboardPage id="db1" />);
    await until(() => figureOf('by_region').includes('no longer available'), 'the page without them');
    dashboard = () => stored();
    run = () => salesRun;
    clickOn('Refresh');
    await until(figures, 'the figures');
});

it('goes by the names of the locked blocks with a server from before', async () => {
    await open();
    dashboard = () => stored({ locked: ['by_region'] });
    run = without;
    await act(async () => tick!());
    await until(() => figureOf('by_region').includes('no longer available'), 'the figures gone');
    expect(runs).toBe(2);
});

it('drops what a row had opened to when only that was taken back, and asks for it anew', async () => {
    await open();
    const rows = () => document.querySelectorAll('[data-block="by_region"] tr[data-detail]');
    act(() => document.querySelector<HTMLButtonElement>('[data-block="by_region"] button.block-fold')!.click());
    await until(() => rows().length > 1, 'the opened rows');
    dashboard = () =>
        stored({
            unread: ['by_region.detail'],
            locked: ['by_region.detail'],
        });
    detail = () => ({ ...salesDetail, answer: { status: 'no_access', source: 'Acme' } });
    await act(async () => tick!());
    await until(() => runs === 2 && figures(), 'the table again');
    expect([...rows()].map((row) => row.querySelectorAll('td[data-numeric]').length).filter(Boolean)).toEqual([]);
});

/** The page's figures, with one that a check alone shows. */
const whole = () => ({
    ...salesRun,
    checks: salesRun.checks.map((one) => (one.name === 'every_region' ? { ...one, rows: 33_333 } : one)),
});
/** Only a check reads the data: its block is there, and says nothing of it any more. */
const checkless = () => ({
    ...salesRun,
    checks: salesRun.checks.map((one) =>
        one.name === 'every_region'
            ? { name: one.name, label: one.label, status: 'unknown', reasonCode: 'no_access', at: 1 }
            : one,
    ),
});
it.each([
    ['a reader', { unread: ['by_region'], locked: ['by_region'] }, without, () => figures()],
    // Someone who may change it has the whole definition: nothing is named as locked.
    ['an editor', { unread: ['by_region'], canEdit: true }, without, () => figures()],
    [
        'a reader, of a check’s data alone',
        { unread: ['check.every_region'] },
        checkless,
        () => figureOf('checks').includes('33,333'),
    ],
])(
    'drops them each time they are taken back, however often they were shared again in between: %s',
    async (_who, gone, left, shows) => {
        const back = () => stored('canEdit' in gone ? { canEdit: true } : {});
        dashboard = back;
        run = whole;
        render(<DashboardPage id="db1" />);
        await until(shows, 'the figures');
        // Seen by the page's own question each time, or only by a refresh in between.
        for (const asksBetween of [false, true, false]) {
            dashboard = () => stored(gone);
            run = left;
            await act(async () => tick!());
            await until(() => !shows() && /\d/.test(figureOf('kpis')), 'only the others');
            dashboard = back;
            run = whole;
            if (asksBetween) {
                await act(async () => tick!());
            }
            clickOn('Refresh');
            await until(shows, 'the figures again');
        }
        const before = runs;
        await act(async () => tick!());
        expect([runs, shows()]).toEqual([before, true]);
    },
);

it('takes nothing asked for before it was told they are gone, though nothing of them showed by then', async () => {
    const late: Array<(value: unknown) => void> = [];
    run = () => new Promise((resolve) => late.push(resolve));
    render(<DashboardPage id="db1" />);
    await until(() => runs === 1 && !!tick, 'the first run');
    dashboard = () => taken();
    await act(async () => tick!());
    run = without;
    await act(async () => late[0]!(salesRun));
    await until(() => runs === 2 && /\d/.test(figureOf('kpis')), 'a run of its own');
    expect(figures()).toBe(false);
    expect(figureOf('by_region')).toContain('no longer available');
});

it('takes no late rows of a table whose rows were taken back since', async () => {
    await open();
    let late!: (value: unknown) => void;
    detail = () => new Promise((resolve) => (late = resolve));
    act(() => document.querySelector<HTMLButtonElement>('[data-block="by_region"] button.block-fold')!.click());
    await until(() => !!late, 'the rows asked for');
    dashboard = () => stored({ unread: ['by_region.detail'], locked: ['by_region.detail'] });
    await act(async () => tick!());
    await act(async () => late(salesDetail));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    const opened = [...document.querySelectorAll('[data-block="by_region"] tr[data-detail] td[data-numeric]')];
    expect(opened).toEqual([]);
    expect(figures()).toBe(true);
});

const failed = { name: 'payouts_match', label: 'Payouts match orders', status: 'fail', left: 77_123, right: 5, at: 1 };
const stops = () =>
    Response.json({ error: 'Checks.', code: 'dashboards.checks_failing', checks: [failed] }, { status: 409 });
const draft = (more: object = {}) => {
    const { checks: _, ...definition } = salesDashboard;
    return stored({ ...{ status: 'draft', canEdit: true, canPublish: true, definition }, ...more });
};
const listed = () => !!document.querySelector('[data-slot="dashboard-failing-checks"]');
const publishIt = async () => {
    const dialog = () => document.querySelector('[data-slot="dashboard-publish"]');
    const press = (within: ParentNode) =>
        act(async () => [...within.querySelectorAll('button')].find((one) => one.textContent === 'Publish')!.click());
    await press(document);
    await until(() => dialog()?.textContent?.includes('will see') === true, 'who will see it');
    await press(dialog()!);
};

it('drops the checks that stopped a publish with the rest, and lists none that come after', async () => {
    dashboard = () => draft();
    const audience = { schema: 1, people: 12, withoutData: 0 };
    const seen = { ...{ schema: 1, version: 3, spaceId: 'team', review: 'seen' }, checks: [], mustPass: [], audience };
    review = () => Response.json(seen);
    send = stops;
    await open();
    await publishIt();
    await until(listed, 'the checks');
    expect(document.body.textContent).toContain('77,123');
    // Only their data is taken back: nothing else on the page shows any of it.
    dashboard = () => draft({ unread: ['check.payouts_match'] });
    run = () => ({ ...salesRun, checks: [] });
    await act(async () => tick!());
    await until(() => !listed() && figures(), 'the page without them');
    expect(document.body.textContent).not.toContain('77,123');
    // Shared again, and taken back while another publish is out.
    dashboard = () => draft();
    await act(async () => tick!());
    let answer!: (value: Response) => void;
    send = () => new Promise((resolve) => (answer = resolve));
    await publishIt();
    await until(() => !!answer, 'the publish');
    dashboard = () => draft({ unread: ['check.payouts_match'] });
    await act(async () => tick!());
    await act(async () => answer(stops()));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(listed()).toBe(false);
    expect(document.body.textContent).not.toContain('77,123');
    expect(figures()).toBe(true);
});

const net = { metric: 'net', version: 1, label: 'Net sales', meaning: 'After refunds.', ownerUserId: 'u-bob' };
const usd = { unit: 'money', currency: 'USD', basis: 'collected' };
const RANGE = { from: '2026-10-01', to: '2026-10-31' };
/** A review with a metric's figure and a check's. */
const REVIEW = {
    ...{ schema: 1, version: 3, spaceId: 'team', review: 'seen', mustPass: [] },
    audience: { schema: 1, people: 12, withoutData: 0 },
    checks: [failed],
    metrics: [{ ...net, revision: 'r1', unit: usd, figure: { value: 88_321, range: RANGE, at: 1 } }],
};
/** The same as far as its data may be read. */
const looked = ({ figure = true, check = true } = {}) =>
    Response.json({
        ...REVIEW,
        ...(check
            ? {}
            : {
                  checks: [
                      { name: failed.name, label: failed.label, status: 'unknown', reasonCode: 'no_access', at: 1 },
                  ],
              }),
        ...(figure ? {} : { metrics: [{ ...net, revision: 'r1' }] }),
    });
const readable = (reads = true, unread: string[] = []) =>
    draft({
        metrics: { names: { net: { ...net, reads } }, blocks: { kpis: ['net'] } },
        ...(unread.length ? { unread } : {}),
    });
const reviewed = () => document.body.textContent ?? '';
const openReview = async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    dashboard = () => readable();
    review = () => looked();
    render(<PublishReview id="db1" />);
    await until(() => /88,321/.test(reviewed()) && /77,123/.test(reviewed()), 'the review');
};

it('takes the review off the page too once the dashboard is taken back, and has it again when it is there', async () => {
    await openReview();
    dashboard = withdrawn;
    await act(async () => tick!());
    await saysGone();
    expect(reviewed()).not.toMatch(/88,321|77,123/);
    dashboard = () => readable();
    await act(() => refreshShown());
    await until(() => /88,321/.test(reviewed()), 'the review again');
    // A session that ended: the shell goes to the sign-in page.
    shellReads.mockClear();
    dashboard = () => Response.json({ error: 'Sign in first.', code: 'auth.required' }, { status: 401 });
    await act(() => refreshShown());
    await until(() => !/88,321/.test(reviewed()), 'the figures gone');
    expect(shellReads).toHaveBeenCalledOnce();
});

it.each([
    ['a metric', { figure: false }, () => readable(false), /88,321/, /77,123/],
    ['a check', { check: false }, () => readable(true, ['check.payouts_match']), /77,123/, /88,321/],
])(
    'takes a review’s figures off once the data of %s is taken back, and reads it anew',
    async (_what, left, now, gone, stays) => {
        await openReview();
        let answer!: () => void;
        const waits = new Promise<void>((resolve) => (answer = resolve));
        review = () => looked(left);
        // The question alone is answered at first: nothing of the new review is there yet.
        const before = asked;
        dashboard = () => (asked === before + 1 ? now() : waits.then(now));
        await act(async () => tick!());
        expect(reviewed()).not.toMatch(/88,321|77,123/);
        await act(async () => answer());
        await until(() => stays.test(reviewed()), 'what is left');
        expect(reviewed()).not.toMatch(gone);
        // Known by now: nothing is read but the question itself.
        const since = asked;
        await act(async () => tick!());
        expect([asked, stays.test(reviewed())]).toEqual([since + 1, true]);
    },
);

it('takes the review off when publishing finds no dashboard, and shows no checks that come after the data went', async () => {
    await openReview();
    let answer!: (value: Response) => void;
    send = () => new Promise((resolve) => (answer = resolve));
    clickOn('Publish');
    await until(() => !!answer, 'the publish');
    dashboard = () => readable(true, ['check.payouts_match']);
    review = () => looked({ check: false });
    await act(async () => tick!());
    await until(() => /88,321/.test(reviewed()), 'the review anew');
    await act(async () => answer(stops()));
    expect(reviewed()).not.toMatch(/77,123/);
    send = withdrawn;
    clickOn('Publish');
    await saysGone();
    expect(reviewed()).not.toMatch(/88,321|77,123/);
});

it('keeps the review when its question fails, and when publishing alone isn’t allowed any more', async () => {
    await openReview();
    for (const fails of [
        () => new Response('no', { status: 500 }),
        () => Promise.reject(new TypeError('Failed to fetch')),
        () => Response.json({ error: 'Later.', code: 'http.rate_limited' }, { status: 429 }),
    ]) {
        dashboard = fails;
        await act(async () => tick!());
        await act(() => refreshShown());
    }
    expect(reviewed()).toMatch(/88,321/);
    dashboard = () => readable();
    const words = vi.spyOn(toast, 'error');
    send = () => Response.json({ error: 'You can’t publish this.', code: 'dashboards.not_allowed' }, { status: 403 });
    clickOn('Publish');
    await until(() => words.mock.calls.length === 1, 'why not');
    expect(reviewed()).toMatch(/88,321/);
    expect([...document.querySelectorAll('button')].find((one) => one.textContent === 'Publish')!.disabled).toBe(false);
});

/** Every answer about access is held until it is let go: the questions, in the order they were asked. */
const slowly = () => {
    const out: Array<(value: Response) => void> = [];
    dashboard = () => new Promise((resolve) => out.push(resolve));
    return out;
};

it.each([
    ['the dashboard’s page', () => open(), () => figures(), () => taken()],
    ['the review', () => openReview(), () => /88,321/.test(reviewed()), () => readable(false)],
])('goes by an answer that took longer than the next question to come: %s', async (_page, opens, shows, unread) => {
    await opens();
    // On a slow connection one is always out: were each made old by the next, none would ever count.
    let out = slowly();
    await act(async () => tick!());
    await act(async () => tick!());
    await act(async () => tick!());
    review = () => looked({ figure: false });
    run = without;
    await act(async () => out[0]!(unread()));
    expect(shows()).toBe(false);
    // The dashboard itself taken back, the same.
    dashboard = () => (_page === 'the review' ? readable() : stored());
    review = () => looked();
    run = () => salesRun;
    act(() => root.render(null));
    await opens();
    out = slowly();
    await act(async () => tick!());
    await act(async () => tick!());
    await act(async () => out[0]!(withdrawn()));
    await saysGone();
});

it('takes the figure of a metric off the review when its draft was discarded', async () => {
    await openReview();
    dashboard = () => draft({ metrics: { names: { net: { version: 1, gone: true } }, blocks: { kpis: ['net'] } } });
    review = () => {
        const { metrics: _, ...rest } = JSON.parse(JSON.stringify(REVIEW)) as Record<string, unknown>;
        return Response.json(rest);
    };
    await act(async () => tick!());
    await until(() => /77,123/.test(reviewed()), 'the review anew');
    expect(reviewed()).not.toMatch(/88,321/);
    const since = asked;
    await act(async () => tick!());
    expect(asked).toBe(since + 1);
});

it('puts no figure in a review that its own dashboard, read after it, says can’t be read any more', async () => {
    dashboard = () => readable(false);
    let reviews = 0;
    // The first review was made just before the data went.
    review = () => (reviews++ ? looked({ figure: false }) : looked());
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(reviewed()));
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    render(<PublishReview id="db1" />);
    await until(() => /77,123/.test(reviewed()), 'the review');
    watch.disconnect();
    expect(reviews).toBe(2);
    expect(seen.join()).not.toMatch(/88,321/);
});

it('lists no figures of a check from an earlier publish, though the page knew already that they are gone', async () => {
    await openReview();
    // The figure of a metric couldn't be worked out: that alone is asked for again.
    const [one] = REVIEW.metrics;
    const failing = (more: object = {}) =>
        Response.json({ ...REVIEW, metrics: [{ ...one!, figure: { failed: true } }], ...more });
    act(() => root.render(null));
    review = () => failing();
    render(<PublishReview id="db1" />);
    await until(() => /77,123/.test(reviewed()), 'the review');
    let answer!: (value: Response) => void;
    send = () => new Promise((resolve) => (answer = resolve));
    clickOn('Publish');
    await until(() => !!answer, 'the publish');
    const gone = { name: failed.name, label: failed.label, status: 'unknown', reasonCode: 'no_access', at: 1 };
    review = () => failing({ checks: [gone] });
    dashboard = () => readable(true, ['check.payouts_match']);
    clickOn('Try again');
    await until(() => !/77,123/.test(reviewed()) && /Net sales/.test(reviewed()), 'the review anew');
    // Told once more, with nothing of it on the page: there is nothing to clear.
    await act(async () => tick!());
    await act(async () => answer(stops()));
    expect(reviewed()).not.toMatch(/77,123/);
    expect(reviewed()).toMatch(/Net sales/);
});

it('keeps a review that is there again when an older publish says there is no dashboard', async () => {
    await openReview();
    let answer!: (value: Response) => void;
    send = () => new Promise((resolve) => (answer = resolve));
    clickOn('Publish');
    await until(() => !!answer, 'the publish');
    dashboard = withdrawn;
    await act(async () => tick!());
    await saysGone();
    dashboard = () => readable();
    await act(() => refreshShown());
    await until(() => /88,321/.test(reviewed()), 'the review again');
    const words = vi.spyOn(toast, 'error');
    await act(async () => answer(withdrawn()));
    expect(reviewed()).toMatch(/88,321/);
    expect(words).toHaveBeenCalledOnce();
    // Without having been cleared, a refusal older than a "yes" is asked about once more.
    send = () => new Promise((resolve) => (answer = resolve));
    clickOn('Publish');
    await act(async () => tick!());
    const since = asked;
    await act(async () => answer(withdrawn()));
    expect([asked, /88,321/.test(reviewed())]).toEqual([since + 1, true]);
});

/** Its review with a second metric whose figure couldn't be worked out, which "Try again" reads anew. */
const retried = (more: Parameters<typeof looked>[0] = {}) =>
    looked(more)
        .json()
        .then((one: typeof REVIEW) =>
            Response.json({
                ...one,
                metrics: [
                    ...one.metrics,
                    { ...net, metric: 'fees', label: 'Fees', revision: 'r1', unit: usd, figure: { failed: true } },
                ],
            }),
        );
const publishing = async () => {
    let answer!: (value: Response) => void;
    send = () => new Promise((resolve) => (answer = resolve));
    clickOn('Publish');
    await until(() => !!answer, 'the publish');
    return (value: Response) => act(async () => answer(value));
};
const openRetried = async () => {
    await openReview();
    review = () => retried();
    act(() => root.render(null));
    render(<PublishReview id="db1" />);
    await until(() => /Try again/.test(reviewed()), 'the review with one that failed');
};

it('doesn’t bring back the review a publish was asked from when that is stopped', async () => {
    await openRetried();
    const answer = await publishing();
    review = () => retried({ figure: false });
    dashboard = () => readable(false);
    clickOn('Try again');
    await until(() => !/88,321/.test(reviewed()) && /77,123/.test(reviewed()), 'the review without the figure');
    await act(async () => tick!());
    const words = vi.spyOn(toast, 'error');
    await answer(stops());
    expect(reviewed()).not.toMatch(/88,321/);
    // The rest stays, and that nothing was published is said.
    expect(reviewed()).toMatch(/77,123/);
    expect(words).toHaveBeenCalledOnce();
});

it('takes figures off as soon as reading the review again hears that they are gone, not when it is done', async () => {
    await openRetried();
    dashboard = () => readable(false);
    let reviews = 0;
    // The first is from just before; the next takes its time.
    review = () => (reviews++ ? new Promise<Response>(() => undefined) : retried());
    clickOn('Try again');
    await until(() => reviews === 2, 'the next one');
    expect(reviewed()).not.toMatch(/88,321/);
});

it('brings nothing back after reading the review again found the dashboard gone', async () => {
    await openRetried();
    const answer = await publishing();
    review = withdrawn;
    dashboard = withdrawn;
    clickOn('Try again');
    await saysGone();
    await answer(stops());
    await saysGone();
    expect(reviewed()).not.toMatch(/88,321|77,123/);
});

/** Lets both in before the page is drawn. */
const together = (first: () => void, second: () => void) =>
    act(async () => {
        first();
        await new Promise((resolve) => setTimeout(resolve, 0));
        second();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
it.each([
    [
        'a run',
        async () => {
            // It couldn't be read when the page was opened.
            run = without;
            render(<DashboardPage id="db1" />);
            await until(() => figureOf('by_region').includes('no longer available'), 'the page without them');
            let answer!: (value: unknown) => void;
            run = () => new Promise((resolve) => (answer = resolve));
            clickOn('Refresh');
            await until(() => runs === 2, 'the run');
            run = without;
            return () => answer(salesRun);
        },
        () => taken(['by_region']),
        () => figures(),
    ],
    [
        'a publish that was stopped',
        async () => {
            dashboard = () => draft();
            review = () => looked();
            run = () => ({ ...salesRun, checks: [] });
            await open();
            let answer!: (value: Response) => void;
            send = () => new Promise((resolve) => (answer = resolve));
            await publishIt();
            await until(() => !!answer, 'the publish');
            return () => answer(stops());
        },
        () => draft({ unread: ['check.payouts_match'] }),
        () => listed() || document.body.textContent!.includes('77,123'),
    ],
])(
    'holds what it shows at once, also when another answer comes before it is drawn: %s',
    async (_what, opens, says, shows) => {
        const answer = await opens();
        let ask!: (value: Response) => void;
        dashboard = () => new Promise((resolve) => (ask = resolve));
        await act(async () => tick!());
        dashboard = says;
        await together(answer, () => ask(says()));
        expect(shows()).toBe(false);
        await until(() => /\d/.test(figureOf('kpis')), 'the others');
        expect(shows()).toBe(false);
    },
);

it('counts what a question says about data, though a run asked for after it came first', async () => {
    await open();
    const late: Array<(value: Response) => void> = [];
    dashboard = () => new Promise((resolve) => late.push(resolve));
    await act(async () => tick!());
    // Someone saved it in between: the run brings no figures, and the page loads the new version.
    run = () => ({ ...without(), version: 4 });
    clickOn('Refresh');
    await until(() => late.length === 2, 'the load');
    expect(figures()).toBe(true);
    dashboard = () => taken();
    await act(async () => late[0]!(taken()));
    expect(figures()).toBe(false);
});

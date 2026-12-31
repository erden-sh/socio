// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DashboardResponse, DashboardReview, ReviewedMetric } from '@socio/shared/dashboards/api';
import type { MetricFigure } from '@socio/shared/metrics/api';
import type { MetricUnit } from '@socio/shared/metrics/units';
import type { WorkspaceState } from '@socio/shared/types';

import { PublishReview } from '../src/modules/dashboards/PublishReview';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// What a person looks over before a dashboard goes live, and that only that is published.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const shell = {
    workspace: {
        user: { id: 'u-ada', name: 'Ada', role: 'admin' },
        flags: { on: ['dashboards'] },
        spaces: [{ id: 's1', name: 'Sales', access: 'editor' }],
        dots: [],
    } as unknown as WorkspaceState,
} as unknown as Shell;

const said = (metric: string, label: string, more: Partial<ReviewedMetric> = {}): ReviewedMetric => ({
    ...{ metric, version: 1, label, meaning: `What ${label} means.`, ownerUserId: 'u-bob', revision: 'r1' },
    ...more,
});
const rate = said('refund_rate', 'Refund rate', {
    draft: true,
    unit: { unit: 'percent' },
    parts: [said('refunds', 'Refunds', { draft: true }), { ...said('gross_sales', 'Gross sales'), divides: true }],
});
const net = said('net', 'Net sales', {
    ...{ version: 2, newer: 3 },
    unit: { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true },
});
const check = (name: string, label: string, status: 'pass' | 'fail' | 'unknown') => ({
    ...{ name, label, status, rows: 3, unmatched: 0, at: 1 },
    ...(status === 'unknown' ? { reasonCode: 'query_failed' } : {}),
});
const reviewed = (more: Partial<DashboardReview> = {}): DashboardReview =>
    ({
        ...{ schema: 1, version: 3, spaceId: 's1', review: 'seen', mustPass: ['a', 'b'] },
        checks: [check('a', 'Totals match', 'pass')],
        metrics: [rate, net],
        audience: { schema: 1, people: 12, withoutData: 2 },
        ...more,
    }) as DashboardReview;
const dashboard = (more: object = {}): DashboardResponse =>
    ({
        schema: 1,
        dashboard: {
            ...{ id: 'db1', title: 'Acme', spaceId: 's1', ownerUserId: 'u-ada', status: 'draft', version: 3 },
            ...{ updatedAt: 1, canEdit: true, canPublish: true },
            definition: {
                ...{ schema: 1, title: 'Acme', sources: {}, layout: { rows: [{ blocks: ['about'] }] } },
                parameters: [
                    {
                        name: 'who',
                        label: 'Who',
                        kind: 'choice',
                        default: 'a',
                        choices: ['a', 'b'].map((value) => ({ value, label: value })),
                    },
                ],
                blocks: { about: { type: 'text', title: 'About', markdown: 'Hello.' } },
            },
            metrics: { names: { net }, blocks: { total: ['net'] } },
            ...more,
        },
        state: null,
    }) as unknown as DashboardResponse;

const figure = (value: number | null, unit: MetricUnit, more: Partial<MetricFigure> = {}, revision?: number) => ({
    ...{ schema: 1, value, timeZone: 'UTC', at: 1, range: { from: '2026-10-03', to: '2026-12-31' } },
    ...{ metric: { unit, revision }, ...more },
});

let host: HTMLDivElement;
let root: Root;
let sent: unknown[];
let explained: unknown[];
let figured: unknown[];
let server: {
    review: () => unknown;
    dashboard: () => unknown;
    publish: () => Response | Promise<Response>;
    explains?: number;
    figures: (metric: string) => unknown;
    share?: () => Response;
};

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    sent = [];
    explained = [];
    figured = [];
    server = {
        review: () => reviewed(),
        dashboard: () => dashboard(),
        publish: () => Response.json(dashboard({ status: 'published', version: 4 })),
        figures: () => figure(0.05, { unit: 'percent' }),
    };
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const { pathname } = new URL(input, 'http://app.test');
        if (pathname.endsWith('/publish')) {
            sent.push(JSON.parse(init!.body as string));
            return server.publish();
        }
        if (pathname.endsWith('/explain')) {
            explained.push(JSON.parse(init!.body as string));
            return Response.json({ schema: 1, version: server.explains ?? 3, answer: { status: 'no_access' } });
        }
        const [, asked] = /^\/api\/metrics\/(\w+)\/query$/.exec(pathname) ?? [];
        if (asked) {
            const body = JSON.parse(init!.body as string) as object;
            figured.push({ metric: asked, ...body });
            const answer = server.figures(asked);
            return answer instanceof Response ? answer : Response.json(answer);
        }
        if (pathname.endsWith('/share')) {
            sent.push(JSON.parse(init!.body as string));
            return server.share?.() ?? Response.json(server.dashboard());
        }
        const answer = pathname.endsWith('/review')
            ? await server.review()
            : pathname === '/api/dashboards/db1'
              ? server.dashboard()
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
    vi.unstubAllGlobals();
});

async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    }
    throw new Error(`Never came: ${what}\n${document.body.textContent}`);
}
const open = async () => {
    const router = createMemoryRouter(
        [
            { path: '/dashboards/:id/review', element: <PublishReview id="db1" /> },
            { path: '/dashboards/:id', element: <p>The dashboard</p> },
            { path: '/dashboards', element: <p>The list</p> },
        ],
        { initialEntries: ['/dashboards/db1/review'] },
    );
    draw(router);
    return router;
};
const draw = (router: ReturnType<typeof createMemoryRouter>, as: Shell = shell) =>
    act(() =>
        root.render(
            <ShellContext.Provider value={as}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
const part = (slot: string) => document.querySelector(`[data-slot="${slot}"]`);
const text = (slot: string) => part(slot)?.textContent ?? '';
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label);
const publish = async () => {
    await until(() => button('Publish')?.disabled === false, 'Publish');
    await act(async () => button('Publish')!.click());
};
const refusal = (code: string, more: object = {}) => Response.json({ error: 'x', code, ...more }, { status: 409 });

it('shows the checks, what goes live and that it stays, what is live, and who will see it', async () => {
    await open();
    await until(() => !!part('review-audience'), 'the page');
    expect(text('review-checks')).toContain('Totals match');
    for (const words of ['Refund rate', 'What Refund rate means.', 'percent', 'Refunds', 'Goes live too']) {
        expect(text('review-new')).toContain(words);
    }
    expect(text('review-new')).toContain('Divided by Gross sales');
    // What stays is said right where the new metrics are.
    expect(part('review-new')!.contains(part('review-stays'))).toBe(true);
    expect(text('review-stays')).toContain('on other dashboards too');
    expect(text('review-live')).toContain('US dollars, collected');
    expect(text('review-live')).toContain('Version 3 has been published since. This dashboard stays on version 2.');
    expect(part('review-live')!.querySelector('a[href="/dashboards/db1/compare"]')!.textContent).toBe('Compare');
    expect(text('review-audience')).toContain('11 other people in Sales will see it.');
    expect(text('review-audience')).toContain('2 of them can’t read all of its data.');
    expect(text('review-audience')).toContain('Whoever can read a figure can also read what it means.');
    expect(text('review-audience')).toContain('may also see the choices in its menus');
    // Only what some block shows has a figure to explain.
    expect(document.querySelectorAll('[aria-label^="How "]')).toHaveLength(1);
});

it('shows each metric’s figure, its dates or that it is now, and what matters of it', async () => {
    const level = said('waiting', 'Orders waiting', { draft: true, level: true, saved: 4, unit: { unit: 'count' } });
    const value = said('order_value', 'Order value', { draft: true, saved: 2, unit: net.unit! });
    server.review = () => reviewed({ metrics: [value, level] });
    server.figures = (metric) =>
        metric === 'waiting'
            ? figure(21, { unit: 'count' }, { range: null }, 4)
            : figure(850_000, net.unit!, { missing: [{ metric: 'order_value', measure: 'ordered', rows: 9 }] }, 2);
    await open();
    await until(() => document.querySelectorAll('[data-slot="review-figure"]').length === 2, 'the figures');
    const of = (metric: string) => document.querySelector(`[data-metric="${metric}"]`)!.textContent!;
    expect(of('order_value')).toContain('$8,500');
    expect(of('order_value')).toMatch(/For the last 90 days, Oct 3\s–\sDec 31, 2026/);
    expect(of('order_value')).toContain('9 rows have no amount, so they aren’t counted.');
    expect(of('order_value')).toContain('US dollars, collected');
    expect(of('order_value')).not.toContain('every night');
    expect(of('waiting')).toMatch(/21Now/);
    expect(of('waiting')).toContain('recorded every night from the day you publish');
    // Its figure says that it is a count.
    expect(of('waiting')).not.toContain('Unit');
    expect(figured).toEqual([
        { metric: 'order_value', version: 1, range: { last_n: { count: 90, unit: 'day' } } },
        { metric: 'waiting', version: 1 },
    ]);
});

it('reads the review again when a metric was saved since, before it shows a figure of that', async () => {
    let now = said('order_value', 'Order value', { draft: true, saved: 2, unit: net.unit! });
    server.review = () => reviewed({ review: `of ${now.saved}`, metrics: [now] });
    server.figures = () => {
        now = { ...now, saved: 3, meaning: 'Without samples.', revision: 'r2' };
        return figure(700_000, net.unit!, {}, 3);
    };
    await open();
    await until(() => text('review-new').includes('$7,000'), 'the figure');
    expect(text('review-new')).toContain('Without samples.');
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('Something changed since you opened');
    expect(figured).toHaveLength(2);
});

it('says when a figure couldn’t load, and asks for that one again', async () => {
    server.review = () => reviewed({ metrics: [rate] });
    server.figures = () => new Response('{}', { status: 500 });
    await open();
    await until(() => text('review-new').includes('Couldn’t load the figure.'), 'the error');
    server.figures = () => figure(0.05, { unit: 'percent' });
    await act(async () =>
        document.querySelector<HTMLButtonElement>('[aria-label="Load the figure of Refund rate again"]')!.click(),
    );
    await until(() => text('review-new').includes('5%'), 'the figure');
    expect(button('Publish')?.disabled).toBe(false);
});

it('lets them share a dashboard in no Space right there, and then says who will see it, marking nothing', async () => {
    const alone = { spaceId: null, audience: { schema: 1, people: 1, withoutData: 0 } } as const;
    server.review = () => reviewed(alone);
    server.dashboard = () => dashboard({ spaceId: null, canShare: true });
    await open();
    await until(() => text('review-audience').includes('Only you will see it.'), 'nobody');
    expect(text('review-audience')).toContain('see it only once you publish it');
    await act(async () => button('Share to a Space…')!.click());
    await until(() => !!part('dashboard-share'), 'the dialog');
    expect(part('dashboard-share')!.textContent).toContain('It’s a draft, so people in Sales see it only once');
    // From here on it is in the Space.
    server.dashboard = () => dashboard({ version: 4 });
    const audience = { schema: 1, people: 3, admins: 1, withoutData: 0 } as const;
    server.review = () => reviewed({ version: 4, review: 'in Sales', audience });
    await act(async () => [...part('dashboard-share')!.querySelectorAll('button')].at(-1)!.click());
    await until(() => text('review-audience').includes('2 other people in Sales will see it.'), 'who');
    expect(text('review-audience')).toContain('1 of them is an admin who isn’t in the Space. Admins see every Space.');
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.textContent).not.toContain('Changed');
    expect(button('Share to a Space…')).toBeUndefined();
    await publish();
    expect(sent).toEqual([
        { baseVersion: 3, spaceId: 's1' },
        { baseVersion: 4, review: 'in Sales' },
    ]);
});

it('shares nothing when someone saved it meanwhile, and marks what changed', async () => {
    const alone = { spaceId: null, audience: { schema: 1, people: 1, withoutData: 0 } } as const;
    server.review = () => reviewed(alone);
    server.dashboard = () => dashboard({ spaceId: null, canShare: true });
    server.share = () => refusal('dashboards.conflict', { current: dashboard({ version: 4 }).dashboard });
    await open();
    await until(() => !!button('Share to a Space…'), 'the button');
    await act(async () => button('Share to a Space…')!.click());
    server.dashboard = () => dashboard({ spaceId: null, canShare: true, version: 4 });
    server.review = () =>
        reviewed({ ...alone, version: 4, review: 'newer', metrics: [rate, { ...net, meaning: 'Other.' }] });
    await until(() => !!part('dashboard-share'), 'the dialog');
    await act(async () => [...part('dashboard-share')!.querySelectorAll('button')].at(-1)!.click());
    await until(() => text('review-live').includes('Other.'), 'the newer one');
    expect(text('review-live')).toContain('Changed');
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('Something changed since you opened');
    expect(text('review-audience')).toContain('Only you will see it.');
});

it('says nothing of metrics on a dashboard without any', async () => {
    const { metrics: _, ...plain } = reviewed();
    server.review = () => plain;
    server.dashboard = () => dashboard({ metrics: undefined });
    await open();
    await until(() => !!part('review-audience'), 'the page');
    expect(document.body.textContent).not.toMatch(/metric/i);
});

it('speaks of one person as one', async () => {
    server.review = () => reviewed({ audience: { schema: 1, people: 2, withoutData: 1 } as never });
    await open();
    await until(() => !!part('review-audience'), 'the page');
    expect(text('review-audience')).toContain(
        '1 other person in Sales will see it.They can’t read all of its data, so they see no figures in those parts.',
    );
});

it('publishes what was looked at, then opens the dashboard', async () => {
    const router = await open();
    await publish();
    await until(() => router.state.location.pathname === '/dashboards/db1', 'the dashboard');
    expect(sent).toEqual([{ baseVersion: 3, review: 'seen' }]);
});

it('can’t publish while a check that has to pass doesn’t, and says so on the button', async () => {
    server.review = () =>
        reviewed({ checks: [check('c', 'Only warns', 'fail'), check('a', 'Totals match', 'fail')] as never });
    await open();
    await until(() => button('Can’t publish: 1 check is failing')?.disabled === true, 'the button');
    expect(text('review-checks')).toContain('doesn’t stop publishing');
    // The one that stops it comes first and says so, whatever order they were written in.
    const listed = () => [...part('review-checks')!.querySelectorAll('li')].map((li) => li.textContent!);
    expect(listed()[0]).toMatch(/^Failed: ?Totals match.*This has to pass before you can publish\.$/);
    expect(listed()[1]).toContain('Only warns');
    expect(listed()[1]).not.toContain('has to pass');
    server.review = () => reviewed({ checks: [check('a', 'Totals match', 'unknown')] as never });
    await act(async () => button('Check again')!.click());
    await until(() => button('Can’t publish: 1 check has to pass first')?.disabled === true, 'the button');
    server.review = () => reviewed();
    await act(async () => button('Check again')!.click());
    await until(() => button('Publish')?.disabled === false, 'Publish');
    expect(sent).toEqual([]);
});

it('shows a check that failed only when it was published', async () => {
    server.publish = () => refusal('dashboards.checks_failing', { checks: [check('a', 'Totals match', 'fail')] });
    await open();
    await publish();
    await until(() => !!document.querySelector('[role="alert"]'), 'why');
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('Nothing was published.');
    expect(button('Can’t publish: 1 check is failing')?.disabled).toBe(true);
    // It passes by now: nothing says otherwise any more.
    await act(async () => button('Check again')!.click());
    await until(() => button('Publish')?.disabled === false, 'Publish');
    expect(document.querySelector('[role="alert"]')).toBeNull();
});

it('never shows what was there as how it is now, when that can’t be read', async () => {
    await open();
    server.publish = () => refusal('dashboards.review_changed');
    await until(() => button('Publish')?.disabled === false, 'Publish');
    server.review = () => Response.json({ error: 'Down for now.' }, { status: 500 });
    await act(async () => button('Publish')!.click());
    await until(() => !!button('Try again'), 'the error');
    expect(part('review-new')).toBeNull();
    server.review = () => reviewed({ review: 'seen again', metrics: [rate, { ...net, meaning: 'Something else.' }] });
    await act(async () => button('Try again')!.click());
    await until(() => !!part('review-live'), 'the page');
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('Something changed');
    expect(text('review-live')).toContain('Changed');
});

it.each(['dashboards.review_changed', 'dashboards.conflict'])('marks what changed since (%s)', async (code) => {
    await open();
    await until(() => !!part('review-audience'), 'the page');
    server.publish = () => refusal(code);
    server.review = () =>
        reviewed({
            review: 'seen again',
            version: 4,
            metrics: [
                {
                    ...rate,
                    parts: [said('refunds', 'Refunds', { draft: true, meaning: 'Something else.' }), rate.parts![1]!],
                },
            ],
        });
    server.dashboard = () => dashboard({ version: 4 });
    await publish();
    await until(() => !!document.querySelector('[role="alert"]'), 'why');
    const why = document.querySelector('[role="alert"]')!;
    expect(why.textContent).toContain('Nothing was published. Something changed');
    expect(why.textContent).toContain('The dashboard itself was edited.');
    expect(why.textContent).toContain('No longer on it: Net sales.');
    expect(document.activeElement).toBe(why);
    // On the part that changed, not on its ratio.
    const marked = [...document.querySelectorAll('[data-metric="refund_rate"] p')].filter((p) =>
        p.textContent!.includes('Changed'),
    );
    expect(marked.map((p) => p.textContent)).toEqual(['RefundsGoes live tooChanged']);
    expect(text('review-audience')).not.toContain('Changed');
    // Looked at again, it is that one that is published.
    server.publish = () => Response.json(dashboard({ status: 'published', version: 5 }));
    await publish();
    expect(sent).toEqual([
        { baseVersion: 3, review: 'seen' },
        { baseVersion: 4, review: 'seen again' },
    ]);
});

it('lists what has to be fixed, and tries again when the server was busy', async () => {
    server.publish = () => refusal('dashboards.check_again');
    await open();
    await publish();
    await until(() => button('Publish')?.disabled === false, 'Publish works again');
    expect(document.querySelector('[role="alert"]')).toBeNull();
    // What only publishing finds isn't in the review: it stands until they check again.
    server.publish = () =>
        refusal('dashboards.invalid', { problems: [{ path: '$.metrics.net', message: 'It counts a refund twice.' }] });
    await publish();
    await until(() => !!part('review-problems'), 'the problems');
    expect(text('review-problems')).toContain('It counts a refund twice.');
    expect(button('Can’t publish yet')?.disabled).toBe(true);
    server.review = () => reviewed({ problems: [{ path: '$.metrics.net', message: 'Its unit changed.' }] });
    await act(async () => button('Check again')!.click());
    await until(() => text('review-problems').includes('Its unit changed.'), 'what the review finds');
    expect(text('review-problems')).not.toContain('twice');
    // Once nothing stops it, that is said, and the keyboard is at Publish.
    server.review = () => reviewed();
    await act(async () => {
        button('Check again')!.focus();
        button('Check again')!.click();
    });
    await until(() => button('Publish')?.disabled === false, 'Publish');
    expect(document.activeElement).toBe(button('Publish'));
    expect(document.querySelector('[role="status"]')!.textContent).toContain('You can publish.');
});

it('opens the dashboard when it is published already, and says when it couldn’t load', async () => {
    server.review = () => Response.json({ error: 'x' }, { status: 500 });
    const router = await open();
    await until(() => !!button('Try again'), 'the error');
    server.review = () => reviewed();
    server.dashboard = () => dashboard({ status: 'published' });
    await act(async () => button('Try again')!.click());
    await until(() => router.state.location.pathname === '/dashboards/db1', 'the dashboard');
});

it('says that only how a metric is worked out changed, which its words don’t show', async () => {
    await open();
    server.publish = () => refusal('dashboards.review_changed');
    await until(() => button('Publish')?.disabled === false, 'Publish');
    const parts = [rate.parts![0]!, { ...rate.parts![1]!, revision: 'r2' }];
    server.review = () =>
        reviewed({
            review: 'seen again',
            metrics: [
                { ...rate, parts },
                { ...net, revision: 'r2' },
            ],
        });
    await publish();
    await until(() => !!document.querySelector('[role="alert"]'), 'why');
    expect(text('review-live')).toContain('ChangedHow it’s worked out changed.');
    const marked = [...part('review-new')!.querySelectorAll('li li')].map((li) => li.textContent!.includes('Changed'));
    expect(marked).toEqual([false, true]);
});

it('shows the review and the dashboard of one version, and marks what a later reading changes', async () => {
    // Saved between the two reads: both are read again.
    let reads = 0;
    server.review = () => reviewed(reads++ ? { version: 4, review: 'seen again' } : {});
    server.dashboard = () => dashboard({ version: 4, title: 'Acme (new)' });
    await open();
    await until(() => !!part('review-audience'), 'the page');
    expect(reads).toBe(2);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    // Read again for another reason than Publish: what they hadn't seen is marked, and nothing is said of publishing.
    server.publish = () => refusal('dashboards.checks_failing', { checks: [check('a', 'Totals match', 'fail')] });
    await publish();
    server.review = () => reviewed({ version: 4, review: 'newer', metrics: [rate, { ...net, meaning: 'Other.' }] });
    await act(async () => button('Check again')!.click());
    await until(() => text('review-live').includes('Changed'), 'the mark');
    const why = document.querySelector('[role="alert"]')!.textContent!;
    expect(why).toContain('Something changed since you opened this page.');
    expect(why).not.toContain('published');
    // One that never comes to rest isn't shown at all.
    server.dashboard = () => dashboard({ version: 5 });
    server.publish = () => refusal('dashboards.conflict');
    await publish();
    await until(() => !!button('Try again'), 'the error');
    expect(part('review-audience')).toBeNull();
});

it.each([
    ['checks_failing', { checks: [check('a', 'Totals match', 'fail')] }],
    ['invalid', { problems: [{ path: '$', message: 'It counts a refund twice.' }] }],
])('never puts a refusal (%s) of what was there on what came in while publishing', async (code, more) => {
    const later = <T,>() => {
        let done!: (value: T) => void;
        const value = new Promise<T>((resolve) => (done = resolve));
        return { value, done };
    };
    await open();
    await until(() => button('Publish')?.disabled === false, 'Publish');
    // The panel finds a newer version, and the page is still reading it when they press Publish.
    const [read, refused] = [later<unknown>(), later<Response>()];
    server.explains = 4;
    server.dashboard = () => dashboard({ version: 4 });
    server.review = () => read.value;
    server.publish = () => refused.value;
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label^="How "]')!.click());
    await until(() => explained.length > 0, 'the question');
    await act(async () => button('Publish')!.click());
    const newer = reviewed({ version: 4, review: 'newer', metrics: [rate, { ...net, meaning: 'Other.' }] });
    await act(async () => read.done(newer));
    await until(() => text('review-live').includes('Other.'), 'the newer one');
    server.review = () => newer;
    await act(async () => refused.done(refusal(`dashboards.${code}`, more)));
    await until(() => document.body.textContent!.includes('Nothing was published. Something changed'), 'why');
    expect(text('review-live')).toContain('Other.');
    expect(text('review-live')).toContain('Changed');
    expect(document.body.textContent).not.toContain('counts a refund twice');
    await until(() => button('Publish')?.disabled === false, 'Publish');
});

it('opens how a metric is worked out at a block that has its figure, not one that has it in its rows only', async () => {
    const info = {
        names: { net: { ...net, reads: true } },
        blocks: { orders: ['net'], total: ['net'] },
        details: { orders: ['net'] },
    };
    server.dashboard = () => dashboard({ metrics: info });
    await open();
    await until(() => !!document.querySelector('[aria-label="How Net sales is worked out"]'), 'the button');
    await act(async () =>
        document.querySelector<HTMLButtonElement>('[aria-label="How Net sales is worked out"]')!.click(),
    );
    await until(() => explained.length > 0, 'the question');
    expect(explained[0]).toEqual({ block: 'total', metric: 'net', params: { who: 'a' } });
});

it('opens how a metric is worked out that only a table’s rows open to', async () => {
    server.dashboard = () =>
        dashboard({
            metrics: {
                names: { net: { ...net, reads: true } },
                blocks: { orders: ['net'] },
                details: { orders: ['net'] },
            },
        });
    await open();
    await until(() => !!document.querySelector('[aria-label="How Net sales is worked out"]'), 'the button');
    await act(async () =>
        document.querySelector<HTMLButtonElement>('[aria-label="How Net sales is worked out"]')!.click(),
    );
    await until(() => explained.length > 0, 'the question');
    expect(explained[0]).toEqual({ block: 'orders', metric: 'net', detail: true, params: { who: 'a' } });
});

it('says of the one part someone may read that the ratio divides by it', async () => {
    server.review = () => reviewed({ metrics: [{ ...rate, parts: [rate.parts![1]!] }] });
    await open();
    await until(() => text('review-new').includes('Refund rate'), 'the ratio');
    expect(text('review-new')).toContain('Divided by Gross sales');
    expect(text('review-new')).not.toContain('Refunds');
});

it('starts over when the account changes', async () => {
    const router = await open();
    await until(() => document.body.textContent!.includes('Net sales'), 'the review');
    // The next account's review is still loading.
    server.review = () => new Promise(() => undefined) as never;
    draw(router, {
        ...shell,
        workspace: { ...shell.workspace, user: { ...shell.workspace!.user, id: 'u-bob' } },
    } as Shell);
    expect(document.body.textContent).not.toContain('Net sales');
    expect(part('explain-panel')).toBeNull();
});

it('stays where the person went when the publish ends after they left', async () => {
    let answer!: () => void;
    const published = new Promise<void>((resolve) => (answer = resolve));
    server.publish = async () => {
        await published;
        return Response.json(dashboard({ status: 'published', version: 4 }));
    };
    const router = await open();
    await publish();
    await act(() => router.navigate('/dashboards'));
    await act(async () => answer());
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(sent).toHaveLength(1);
    expect(router.state.location.pathname).toBe('/dashboards');
});

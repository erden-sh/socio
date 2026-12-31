// @vitest-environment jsdom
/**
 * A dashboard's page and its review while access comes and goes, and answers come in any order. Every figure carries
 * the number of the request it came with, so one that shows can be held against what the page was told by then.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { salesDashboard, salesDetail, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import type { WorkspaceState } from '@socio/shared/types';

import { refreshShown } from '../src/lib/change-channel';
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

const shell = {
    workspace: {
        user: { id: 'u-ada', name: 'Ada', role: 'member' },
        flags: { on: ['dashboards'] },
        spaces: [],
        dots: [],
    } as unknown as WorkspaceState,
    refresh: () => undefined,
} as unknown as Shell;

/** What may be taken back, each with the millions its figures are in. */
const PARTS = { block: 5, detail: 6, check: 7, metric: 8 } as const;
type Part = keyof typeof PARTS;
const parts = Object.keys(PARTS) as Part[];
const stamp = (part: Part, n: number) => PARTS[part] * 1_000_000 + n;
const shows = () =>
    [...(document.body.textContent ?? '').matchAll(/([5-8]),(\d{3}),(\d{3})/g)].map(([, million, a, b]) => ({
        part: parts.find((one) => PARTS[one] === Number(million))!,
        n: Number(a! + b!),
    }));

/** What the server would say now. */
let may: Record<Part | 'shared', boolean>;
/** Someone saves the dashboard now and then. */
let version: number;
interface Asked {
    n: number;
    kind: 'dashboard' | 'review' | 'run' | 'detail' | 'publish';
    answer: () => Response;
    resolve: (value: Response) => void;
}
let waiting: Asked[];
let last: number;
/** The page an order is of. */
let on: string;
/** What happened, for an order that fails. */
let story: string[];
/** What was answered: may they see the dashboard, and which data not. */
let told: Array<{ n: number; may: boolean; not?: Part[] }>;
let tick: (() => void) | undefined;

const { checks: _checks, ...definition } = salesDashboard;
const NAMES = { block: 'by_region', detail: 'by_region.detail', check: 'check.payouts_match' };
const net = { metric: 'net', version: 1, label: 'Net sales', meaning: 'After refunds.', ownerUserId: 'u-ada' };
const usd = { unit: 'count' };
const stamped = <T,>(value: T, part: Part, n: number): T =>
    JSON.parse(JSON.stringify(value), (key, one: unknown) =>
        key === 'orders' && typeof one === 'number' ? stamp(part, n) : one,
    ) as T;
const checkOf = (n: number) => ({
    ...{ name: 'payouts_match', label: 'Payouts match orders', at: 1 },
    ...(may.check
        ? { status: 'fail', left: stamp('check', n), right: 5 }
        : { status: 'unknown', reasonCode: 'no_access' }),
});
const gone = () => Response.json({ error: 'Not there.', code: 'dashboards.not_found' }, { status: 404 });
const answers: Record<Asked['kind'], (n: number) => Response> = {
    dashboard: () =>
        Response.json({
            schema: 1,
            dashboard: {
                ...{ id: 'db1', title: 'Acme sales', spaceId: 'team', ownerUserId: 'u-ada', status: 'draft' },
                ...{ version, updatedAt: 1, canEdit: true, canPublish: true, definition },
                unread: (['block', 'detail', 'check'] as const).flatMap((one) => (may[one] ? [] : [NAMES[one]])),
                // Without any, its own page publishes from a dialog.
                ...(on === 'review'
                    ? { metrics: { names: { net: { ...net, reads: may.metric } }, blocks: { kpis: ['net'] } } }
                    : {}),
            },
            state: null,
        }),
    review: (n) =>
        Response.json({
            ...{ schema: 1, version, spaceId: 'team', review: `seen ${version}`, mustPass: [], checks: [checkOf(n)] },
            audience: { schema: 1, people: 12, withoutData: 0 },
            metrics: [
                {
                    ...{ ...net, revision: 'r1' },
                    ...(may.metric ? { unit: usd, figure: { value: stamp('metric', n), at: 1 } } : {}),
                },
                // "Try again" is always there.
                { ...net, metric: 'fees', label: 'Fees', revision: 'r1', unit: usd, figure: { failed: true } },
            ],
        }),
    run: (n) => {
        const { by_region, kpis } = salesRun.blocks;
        const region = may.block ? stamped(by_region, 'block', n) : { status: 'no_access', source: 'Acme' };
        return Response.json({ ...salesRun, version, checks: [], blocks: { kpis, by_region: region } });
    },
    detail: (n) =>
        Response.json({
            ...salesDetail,
            version,
            answer: may.detail ? stamped(salesDetail.answer, 'detail', n) : { status: 'no_access', source: 'Acme' },
        }),
    publish: (n) =>
        Response.json({ error: 'Checks.', code: 'dashboards.checks_failing', checks: [checkOf(n)] }, { status: 409 }),
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const real = globalThis.setInterval;
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('setInterval', ((run: () => void, ms: number) => {
        if (ms === STILL_SHARED_MS) {
            tick = run;
        }
        return real(run, ms);
    }) as typeof setInterval);
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
        const { pathname } = new URL(input, 'http://app.test');
        const [, what] = /\/dashboards\/db1(?:\/(review|run|detail|publish))?$/.exec(pathname) ?? [undefined, 'other'];
        if (what === 'other') {
            const people = { schema: 1, people: 12, withoutData: 0 };
            return Promise.resolve(Response.json(pathname.endsWith('/audience') ? people : {}));
        }
        const kind = (what ?? 'dashboard') as Asked['kind'];
        const n = ++last;
        return new Promise<Response>((resolve, reject) => {
            story.push(`asks ${kind} ${n}`);
            const one = { n, kind, resolve, answer: () => (may.shared ? answers[kind](n) : gone()) };
            waiting.push(one);
            init?.signal?.addEventListener('abort', () => {
                waiting = waiting.filter((other) => other !== one);
                reject(new DOMException('Aborted', 'AbortError'));
            });
        });
    });
});
afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    forgetListPrefs();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
/** The tab comes into view again. What reads then takes a turn or two to start. */
const comesBack = async () => {
    await act(async () => void refreshShown());
    await settle();
    await settle();
};
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
const press = (which: (one: HTMLButtonElement) => boolean) => act(async () => buttons().find(which)?.click());
const says =
    (...words: string[]) =>
    (one: HTMLButtonElement) =>
        words.some((word) => one.textContent!.trim() === word || one.getAttribute('aria-label')?.startsWith(word));

/** Lets answers in, all of them before the page is drawn, and holds what shows then against all that was told. */
async function deliver(ones: Asked[], at: string, fails: () => boolean = () => false) {
    const names: string[] = [];
    await act(async () => {
        for (const one of ones) {
            // An earlier one of them may have canceled it.
            if (waiting.includes(one)) {
                names.push(`${one.kind} ${one.n}`);
                one.resolve(toldBy(one, fails()));
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        }
    });
    await settle();
    hold(`${at}, after ${names.join(' and ')}${names.length > 1 ? ' at once' : ''}`);
}
/** What the server says to one request, and what the page knows by it. */
function toldBy(one: Asked, fails: boolean) {
    waiting = waiting.filter((other) => other !== one);
    if (fails) {
        story.push(`${one.kind} ${one.n} fails`);
        return new Response('no', { status: 500 });
    }
    const response = one.answer();
    const isMay = response.status !== 404;
    // What a row or a publish is refused for on the dashboard's own page may be that alone.
    if (isMay || on === 'review' || one.kind === 'dashboard' || one.kind === 'run') {
        const not = one.kind === 'dashboard' && isMay ? parts.filter((part) => !may[part]) : undefined;
        told.push({ n: one.n, may: isMay, ...(not ? { not } : {}) });
    }
    const not = isMay ? parts.filter((part) => !may[part]) : ['all'];
    story.push(`${one.kind} ${one.n} says ${not.length ? `not ${not.join(', ')}` : 'yes'}`);
    return response;
}
function hold(at: string) {
    const newest = told.reduce((a, b) => (b.n > a.n ? b : a), { n: 0, may: true });
    const named = told.filter(({ not }) => not).reduce((a, b) => (b.n > a.n ? b : a), { n: 0, may: true, not: [] });
    const wrong = shows().filter(
        ({ part, n }) => (!newest.may && n < newest.n) || (named.not!.includes(part) && n < named.n),
    );
    expect(wrong, `${at}\n${story.join('\n')}`).toEqual([]);
}

/** Repeatable: the same seed is the same order. */
const dice = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};

const PAGES: Record<string, { page: ReactNode; of: Part[]; does: Array<() => Promise<unknown>> }> = {
    dashboard: {
        page: <DashboardPage id="db1" />,
        of: ['block', 'detail', 'check'],
        does: [
            () => press(says('Refresh')),
            () => press((one) => one.matches('[data-block="by_region"] .block-fold')),
            async () => {
                await press(says('Publish'));
                await settle();
                // Who will see it is said first.
                const looks = waiting.find(({ kind }) => kind === 'review');
                if (looks) {
                    await deliver([looks], 'who will see it');
                }
                await press((one) => !!one.closest('[data-slot="dashboard-publish"]') && says('Publish')(one));
            },
        ],
    },
    review: {
        page: <PublishReview id="db1" />,
        of: ['check', 'metric'],
        does: [() => press(says('Publish')), () => press(says('Try again'))],
    },
};
const FROM = Number(process.env.ORDERS_FROM ?? 1);
const COUNT = Number(process.env.ORDERS ?? 40);

it.each(Object.keys(PAGES))(
    'shows no figure the newest answer denies, in whatever order answers come, and has them again after: %s',
    async (name) => {
        const { page, of, does } = PAGES[name]!;
        const seen = new Set<Part>();
        for (let seed = FROM; seed < FROM + COUNT; seed++) {
            const roll = dice(seed);
            const pick = <T,>(all: readonly T[]) => all[Math.floor(roll() * all.length)]!;
            may = { shared: true, block: true, detail: true, check: true, metric: true };
            version = 3;
            [waiting, told, last, tick, story, on] = [[], [], 0, undefined, [], name];
            host = document.createElement('div');
            document.body.append(host);
            root = createRoot(host);
            const router = createMemoryRouter([{ path: '*', element: page }], { initialEntries: ['/dashboards/db1'] });
            act(() =>
                root.render(
                    <ShellContext.Provider value={shell}>
                        <RouterProvider router={router} />
                    </ShellContext.Provider>,
                ),
            );
            const all = async (at: string) => {
                for (let i = 0; waiting.length; i++) {
                    expect(i, `${at}: asks without end\n${story.join('\n')}`).toBeLessThan(60);
                    await deliver([waiting[0]!], at);
                }
            };
            await all(`${seed} opens`);
            for (let step = 0; step < 24; step++) {
                const at = `seed ${seed}, step ${step}`;
                const what = roll();
                if (what < 0.25) {
                    const part = pick([...of, 'shared'] as const);
                    may[part] = !may[part];
                    story.push(`${part}: ${may[part] ? 'may' : 'may not'}`);
                } else if (what < 0.29) {
                    version += 1;
                    story.push(`saved: ${version}`);
                } else if (what < 0.42) {
                    await act(async () => tick?.());
                } else if (what < 0.47) {
                    await comesBack();
                } else if (what < 0.65) {
                    await pick(does)();
                } else if (waiting.length) {
                    // Several at once, now and then, one of them after what it is about was taken back.
                    const ones = [pick(waiting)];
                    while (ones.length < waiting.length && roll() < 0.4) {
                        ones.push(pick(waiting.filter((one) => !ones.includes(one))));
                    }
                    await deliver(ones, at, () => roll() < 0.08);
                }
                await settle();
                hold(at);
                shows().forEach(({ part }) => seen.add(part));
            }
            // Every answer in, and asked once more: only what they may see.
            await all(`${seed} ends`);
            await comesBack();
            await all(`${seed} asks once more`);
            const denied = shows().filter(({ part }) => !may.shared || !may[part]);
            expect(denied, `seed ${seed}, at the end\n${story.join('\n')}`).toEqual([]);
            // And all of it once it is there again.
            may = { shared: true, block: true, detail: true, check: true, metric: true };
            await comesBack();
            await all(`${seed} is back`);
            await press(says('Refresh', 'Try again'));
            await all(`${seed} is read again`);
            const back = new Set(shows().map(({ part }) => part));
            expect(
                (name === 'review' ? of : (['block'] as const)).filter((part) => !back.has(part)),
                `seed ${seed}, there again\n${story.join('\n')}\n${document.body.textContent}`,
            ).toEqual([]);
            act(() => root.unmount());
            host.remove();
        }
        // The orders came by every kind of figure.
        expect([...seen].sort()).toEqual([...of].sort());
    },
    Math.max(60_000, COUNT * 1_000),
);

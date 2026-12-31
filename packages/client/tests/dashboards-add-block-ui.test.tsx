// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import type { DashboardResponse } from '@socio/shared/dashboards/api';
import type { WrittenDashboard } from '@socio/shared/dashboards/metric-block';
import type { WorkspaceState } from '@socio/shared/types';

import { DashboardPage } from '../src/modules/dashboards/DashboardPage';
import { ShellContext, type Shell } from '../src/shell/shell-context';

import { choices, drawn, net, range, run, written } from './helpers/add-block';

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

let host: HTMLDivElement;
let root: Root;
let stored: { definition: WrittenDashboard; version: number; status: 'draft' | 'published'; spaceId?: string };
let problems: object[];
/** What is wrong with a dashboard once it has the new block. */
let problemsThen: object[];
/** What a check waits for. */
let slowly: Promise<void> | undefined;
/** What was scrolled to, and whether its figures were still on their way. */
let scrolled: Array<[string, boolean]>;
let checks: Array<{ definition: WrittenDashboard; dashboard: string }>;
let puts: Array<{ baseVersion: number; definition: WrittenDashboard }>;
let previews: Array<{ definition: WrittenDashboard; params: object }>;
/** What answers the next saves, before one works. */
let refusals: Array<() => Response>;

const rangeOf = (value: string) => ({ parameters: [{ ...range.parameters![0]!, default: value }] }) as typeof range;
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
        ...{ version: stored.version, status: stored.status, spaceId: stored.spaceId ?? null },
        definition: whole ? stored.definition : drawn(stored.definition),
    },
    state: null,
});
const conflict = () =>
    Response.json(
        { error: 'Saved since.', code: 'dashboards.conflict', current: answered(true).dashboard },
        { status: 409 },
    );

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    stored = { definition: written(range), version: 1, status: 'draft' };
    slowly = undefined;
    [problems, problemsThen, checks, puts, previews, refusals] = [[], [], [], [], [], []];
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    scrolled = [];
    Element.prototype.scrollIntoView = function (this: Element) {
        scrolled.push([this.id, !!this.querySelector('[data-slot="skeleton"], .block-loading')]);
    };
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
        if (path === '/api/dashboards/validate') {
            checks.push(body);
            const found = 'net' in body.definition.blocks ? problemsThen : problems;
            await slowly;
            return found === undefined
                ? new Response('', { status: 503 })
                : Response.json({ ok: !found.length, problems: found });
        }
        const answers: Record<string, () => object> = {
            '/api/dashboards/db1': () => answered(query.includes('form=edit')),
            '/api/dashboards/db1/run': () => run(stored.definition, 2, stored.version),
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
function page(on: string[] = ['dashboards', 'metrics'], link = '') {
    const router = createMemoryRouter([{ path: '/dashboards/:id', element: <DashboardPage id="db1" /> }], {
        initialEntries: [`/dashboards/db1${link}`],
    });
    draw(router, on);
    return (person: string) => draw(router, on, person);
}
/** The page in the shell of the person signed in. */
function draw(router: ReturnType<typeof createMemoryRouter>, on: string[], person = 'u-ada') {
    const shell = {
        workspace: {
            user: { id: person, name: 'Ada', role: 'member' },
            flags: { on },
            spaces: [],
            dots: [],
        } as unknown as WorkspaceState,
    } as unknown as Shell;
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
    // The dashboard opens on the year to date, and a chart's step goes by its length so far: by month in December.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 15, 15) });
    onTestFinished(() => void vi.useRealTimers());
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
    // Again with its figures, when the page has its height.
    await until(() => scrolled.some(([id, loading]) => id === 'block-net' && !loading), 'the figures');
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

it.each([
    ['published', { status: 'published' }, 'Add and publish', 'ytd'],
    ['shared with others', { status: 'published', spaceId: 's2' }, 'Add and publish', 'ytd'],
    ['over other dates', { definition: written(rangeOf('previous_month')) }, 'Add to dashboard', 'previous_month'],
    ['over other dates, with some chosen', { definition: written(rangeOf('ytd')) }, 'Add to dashboard', 'this_month'],
    ['without a range', { definition: written() }, 'Add to dashboard', { last_n: { count: 90, unit: 'day' } }],
] as const)('has the person look again when it is meanwhile %s', async (how, change, label, dates) => {
    if (how === 'shared with others') {
        stored = { ...stored, status: 'published', spaceId: 's1' };
    }
    const chosen = dates === 'this_month';
    if (chosen) {
        stored = { ...stored, definition: written(rangeOf('previous_month')) };
    }
    page(undefined, chosen ? '?param.range=this_month' : '');
    await pick();
    choose('Over time');
    await until(() => text().includes('Net sales by') && text().includes('Preview ready.'), 'the chart');
    const first = button(stored.status === 'published' ? 'Add and publish' : 'Add to dashboard', sheet()!)!;
    await until(() => !(first as HTMLButtonElement).disabled, 'the button');
    stored = { ...stored, version: 5, ...change } as typeof stored;
    refusals = [conflict];
    act(() => first.click());
    await until(() => text().includes('Someone changed this dashboard'), 'the notice');
    expect(puts).toHaveLength(1);
    expect(text().includes('Everyone who can open it')).toBe(stored.status === 'published');
    const next = () => button(label, sheet()!) as HTMLButtonElement | undefined;
    await until(() => text().includes('Preview ready.') && next() && !next()!.disabled, 'what it is now');
    // What is looked at now is what the page shows once it is saved: its own dates, unless others were chosen.
    expect(previews.at(-1)!.params).toEqual({ range: dates });
    add(label);
    await until(() => !sheet(), 'the save');
    expect(puts[1]!.baseVersion).toBe(5);
    expect(puts[1]!.definition.blocks.net).toEqual(previews.at(-1)!.definition.blocks.net);
    expect(puts[1]!.definition.parameters![0]!.default).toEqual(chosen ? 'ytd' : dates);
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
    // Nothing can be chosen while that isn't known.
    let answer!: () => void;
    slowly = new Promise((resolve) => (answer = resolve));
    act(() => button('Add a block')!.click());
    await until(() => checks.length, 'the check');
    expect(sheet()!.querySelector('li, input')).toBeNull();
    await act(async () => answer());
    await until(() => text().includes('You can’t read all the data on this dashboard'), 'the reason');
    expect(sheet()!.querySelector('li')).toBeNull();
});

it.each([
    ['sources_max', 'This dashboard reads as many tables as it can. Take a block out before you add this one.'],
    ['dashboard_too_large', 'This dashboard’s definition is as long as it can be.'],
    ['metric_draft', 'This block can’t be added until this is fixed:'],
])('says under the preview, before the button, what a save would refuse: %s', async (code, said) => {
    problemsThen = [{ path: '$', code, message: 'No.', params: { max: 10, kb: 256, name: 'net' } }];
    page();
    await pick();
    await until(() => text().includes(said), 'the reason');
    const blocked = button('Add to dashboard', sheet()!)!;
    expect(blocked.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(blocked.getAttribute('aria-describedby')!)!.textContent).toContain(said);
    const { violations } = await axe.run(sheet()!, { rules: { region: { enabled: false } } });
    expect(violations.map(({ id }) => id)).toEqual([]);
    act(() => blocked.click());
    expect(puts).toEqual([]);
    // Asked of the whole dashboard with the block, as this dashboard; another choice is asked of too.
    expect(checks.at(-1)).toMatchObject({ dashboard: 'db1', definition: { blocks: { intro: {}, net: {} } } });
    problemsThen = [];
    choose('Over time');
    await until(() => !blocked.hasAttribute('aria-disabled') && !(blocked as HTMLButtonElement).disabled, 'the button');
    expect(text()).not.toContain(said);
});

it('leaves it to the save when the check can’t be made', async () => {
    problemsThen = undefined as never;
    page();
    await pick();
    await until(() => !(button('Add to dashboard', sheet()!) as HTMLButtonElement).disabled, 'the button');
    add('Add to dashboard');
    await until(() => !sheet(), 'the save');
    expect(puts).toHaveLength(1);
});

it('doesn’t wait long for the check, and still minds what it says later', async () => {
    let answer!: () => void;
    problemsThen = [{ path: '$.sources', code: 'sources_max', message: 'No.', params: { max: 10 } }];
    page();
    await until(() => button('Add a block'), 'the page');
    act(() => button('Add a block')!.click());
    await until(() => text().includes('$123'), 'the list');
    slowly = new Promise((resolve) => (answer = resolve));
    act(() => button('Net sales', sheet()!)!.click());
    await until(() => text().includes('Preview ready.'), 'the preview');
    const adding = button('Add to dashboard', sheet()!) as HTMLButtonElement;
    expect(adding.disabled).toBe(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Another choice, so that its wait is counted by this clock.
    choose('Over time');
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    vi.useRealTimers();
    await until(() => !adding.disabled, 'the button');
    await act(async () => answer());
    await until(() => text().includes('reads as many tables as it can'), 'the reason');
    expect(adding.getAttribute('aria-disabled')).toBe('true');
});

it('keeps the newer dashboard when the first check answers after it', async () => {
    let answer!: () => void;
    page();
    await until(() => button('Add a block'), 'the page');
    slowly = new Promise((resolve) => (answer = resolve));
    problems = [{ path: '$', code: 'metric_unread', message: 'No.' }];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => button('Add a block')!.click());
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    // The list has timers of its own.
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    vi.useRealTimers();
    await until(() => text().includes('$123'), 'the list');
    const first = slowly;
    slowly = undefined;
    act(() => button('Net sales', sheet()!)!.click());
    await until(
        () => (button('Add to dashboard', sheet()!) as HTMLButtonElement | undefined)?.disabled === false,
        'the button',
    );
    stored = { ...stored, version: 5, status: 'published' };
    refusals = [conflict];
    add('Add to dashboard');
    await until(() => button('Add and publish', sheet()!), 'what it is now');
    await act(async () => {
        answer();
        await first;
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(button('Add and publish', sheet()!)).toBeDefined();
    expect(text()).not.toContain('You can’t read all the data');
});

it('gives the focus back to its button when it is closed', async () => {
    page();
    await pick();
    act(() => button('Close', sheet()!)!.click());
    await until(() => document.activeElement === button('Add a block'), 'the focus');
});

it('starts over when the account changes', async () => {
    const signIn = page();
    await pick();
    signIn('u-bob');
    expect(sheet()).toBeNull();
    await until(() => button('Add a block'), 'the page');
    act(() => button('Add a block')!.click());
    await until(() => text().includes('Find a metric'), 'the list');
    expect(text()).not.toContain('Preview');
});

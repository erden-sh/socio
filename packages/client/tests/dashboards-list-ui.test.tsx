// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DashboardListItem } from '@socio/shared/dashboards/api';

import { DashboardList } from '../src/modules/dashboards/DashboardList';
import { DashboardPreview, PREVIEW_MIN_HEIGHT } from '../src/modules/dashboards/DashboardPreview';
import { forgetListPrefs, noteOpened, readListView, readRecent } from '../src/modules/dashboards/list-prefs';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// The dashboards list (CB-404): cards with a layout preview, search, filters, sort,
// recently viewed, the grid or list choice, and the empty state.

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
        spaces: [{ id: 'sp-sales', name: 'Sales' }],
        dots: [{ id: 'd-bob', name: 'Bob' }],
    },
} as unknown as Shell;

const item = (over: Partial<DashboardListItem> & { id: string; title: string }): DashboardListItem => ({
    spaceId: null,
    ownerUserId: 'u-ada',
    status: 'published',
    version: 1,
    updatedAt: Date.now() - 60_000,
    canEdit: true,
    canPublish: false,
    ...over,
});

let dashboards: DashboardListItem[];
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollIntoView ??= () => {};
    Element.prototype.hasPointerCapture ??= () => false;
    const now = Date.now();
    dashboards = [
        item({
            id: 'db-rev',
            title: 'Revenue',
            description: 'Monthly revenue by region',
            spaceId: 'sp-sales',
            updatedAt: now - 3_600_000,
            outline: [{ blocks: ['tiles'] }, { blocks: ['bar', 'table'], widths: [8, 4] }],
            datasets: ['ds-orders', 'ds-secret'],
        }),
        item({
            id: 'db-ideas',
            title: 'Ideas',
            status: 'draft',
            updatedAt: now - 60_000,
            updatedVia: { kind: 'socio', id: 'd-bob' },
            outline: [{ blocks: ['line'] }],
        }),
        item({ id: 'db-churn', title: 'Churn', updatedAt: now - 86_400_000 }),
    ];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/data')) {
            // ds-secret isn't one the person reads: no card names it.
            return Response.json({ datasets: [{ id: 'ds-orders', name: 'Orders' }], grants: [], usage: {} });
        }
        return Response.json({ schema: 1, dashboards });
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

function open(as: Shell = shell) {
    const router = createMemoryRouter(
        [
            { path: '/dashboards', element: <DashboardList /> },
            { path: '/dashboards/:id', element: <p>a dashboard</p> },
        ],
        { initialEntries: ['/dashboards'] },
    );
    const show = (value: Shell) =>
        act(() =>
            root.render(
                <ShellContext.Provider value={value}>
                    <RouterProvider router={router} />
                </ShellContext.Provider>,
            ),
        );
    show(as);
    return Object.assign(router, { show });
}

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const titles = (scope = '[data-slot="dashboard-items"]') =>
    [...document.querySelectorAll(`${scope} [data-slot="dashboard-card"] h3`)].map((h) => h.textContent);
const cardOf = (id: string) => $(`[data-slot="dashboard-items"] [data-id="${id}"]`)!;

async function type(text: string) {
    const input = $('[data-slot="dashboard-search"]') as HTMLInputElement;
    await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

async function pick(slot: string, label: string) {
    const trigger = $(`[data-slot="${slot}"]`)!;
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });
    const find = () =>
        [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === label);
    await until(() => !!find(), label);
    const option = find()!;
    await act(async () => {
        option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
        option.click();
    });
}

it('shows each dashboard as a card with its layout preview, datasets, where, status and maker', async () => {
    open();
    await until(() => titles().length === 3, 'the cards');
    // Recently updated first.
    expect(titles()).toEqual(['Ideas', 'Revenue', 'Churn']);
    const revenue = cardOf('db-rev');
    expect(revenue.querySelector('a')!.getAttribute('href')).toBe('/dashboards/db-rev');
    expect(revenue.querySelector('[data-slot="dashboard-description"]')!.textContent).toBe('Monthly revenue by region');
    // The preview draws the outline's blocks, in order, and nothing else.
    const blocks = [...revenue.querySelectorAll('[data-slot="dashboard-preview"] [data-block]')].map((b) =>
        b.getAttribute('data-block'),
    );
    expect(blocks).toEqual(['tiles', 'bar', 'table']);
    const [bar, table] = [...revenue.querySelectorAll('[data-block="bar"] > rect, [data-block="table"] > rect')]
        .filter((r) => r.parentElement!.firstElementChild === r)
        .map((r) => Number(r.getAttribute('width')));
    expect(bar! / table!).toBeCloseTo(2, 1);
    await until(() => !!revenue.querySelector('[data-slot="dashboard-datasets"]'), 'the dataset names');
    expect(revenue.querySelector('[data-slot="dashboard-datasets"]')!.textContent).toBe('Reads Orders');
    expect(revenue.textContent).toContain('Sales ·');
    expect(revenue.querySelector('[data-part="dashboard-status-badge"]')!.textContent).toBe('Published');
    const ideas = cardOf('db-ideas');
    expect(ideas.querySelector('[data-part="dashboard-status-badge"]')!.textContent).toBe('Draft');
    expect(ideas.querySelector('[data-part="dashboard-via"]')!.textContent).toBe('Made by Bob');
    expect(ideas.textContent).toContain('Personal ·');
    // Without an outline, a plain placeholder.
    expect(cardOf('db-churn').querySelector('[data-slot="dashboard-preview"]')!.hasAttribute('data-empty')).toBe(true);
});

it('searches titles and descriptions, filters by where and status, and sorts by name', async () => {
    open();
    await until(() => titles().length === 3, 'the cards');
    await type('REGION');
    expect(titles()).toEqual(['Revenue']);
    await type('');
    await pick('dashboard-where', 'Personal');
    expect(titles()).toEqual(['Ideas', 'Churn']);
    await pick('dashboard-status', 'Drafts');
    expect(titles()).toEqual(['Ideas']);
    await pick('dashboard-where', 'Sales');
    expect(titles()).toEqual([]);
    expect($('[data-slot="dashboard-no-match"]')!.textContent).toContain('No dashboards match');
    await act(async () => $('[data-slot="dashboard-no-match"] button')!.click());
    expect(titles()).toEqual(['Ideas', 'Revenue', 'Churn']);
    await pick('dashboard-sort', 'Name A–Z');
    expect(titles()).toEqual(['Churn', 'Ideas', 'Revenue']);
    expect($('[data-slot="dashboard-count"]')!.textContent).toBe('3 dashboards');
});

it('remembers the grid or list choice for the person', async () => {
    open();
    await until(() => titles().length === 3, 'the cards');
    expect($('[data-slot="dashboard-items"]')!.dataset.layout).toBe('grid');
    await act(async () => $('[data-part="dashboard-view-list"]')!.click());
    expect($('[data-slot="dashboard-items"]')!.dataset.layout).toBe('list');
    expect($('[data-part="dashboard-view-list"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(readListView('u-ada')).toBe('list');
    expect(readListView('u-bob')).toBe('grid');
    act(() => root.unmount());
    root = createRoot(host);
    open();
    await until(() => titles().length === 3, 'the cards again');
    expect($('[data-slot="dashboard-items"]')!.dataset.layout).toBe('list');
});

it('shows the recently viewed row once the person opened two dashboards that are still there', async () => {
    noteOpened('u-ada', 'db-churn');
    open();
    await until(() => titles().length === 3, 'the cards');
    expect($('[data-slot="dashboard-recent"]')).toBeNull();
    act(() => root.unmount());

    noteOpened('u-ada', 'db-gone');
    noteOpened('u-ada', 'db-rev');
    // Another person's opens are theirs.
    noteOpened('u-bob', 'db-ideas');
    expect(readRecent('u-ada')).toEqual(['db-rev', 'db-gone', 'db-churn']);
    root = createRoot(host);
    open();
    await until(() => !!$('[data-slot="dashboard-recent"]'), 'the recent row');
    expect(titles('[data-slot="dashboard-recent"]')).toEqual(['Revenue', 'Churn']);
    // Searching hides it: the results are what matter then.
    await type('rev');
    expect($('[data-slot="dashboard-recent"]')).toBeNull();
});

it('explains dashboards and offers ways to start when there are none', async () => {
    dashboards = [];
    const router = open();
    await until(() => !!$('[data-slot="dashboard-empty"]'), 'the empty state');
    const empty = $('[data-slot="dashboard-empty"]')!;
    expect(empty.textContent).toContain('No dashboards yet');
    expect(empty.textContent).toContain('A dashboard puts tiles, charts and tables over your datasets on one page');
    expect($('[data-part="dashboard-advanced"]')!.getAttribute('href')).toBe('/dashboards/new?advanced');
    expect($('[data-slot="dashboard-empty-help"]')!.getAttribute('href')).toBe('/docs/dashboards');
    expect($('[data-slot="dashboard-toolbar"]')).toBeNull();
    // Ask a socio opens the Ask panel here (dashboards-new-ui.test.tsx): the list stays.
    const asked = vi.fn();
    window.addEventListener('socio:open-ask', asked);
    await act(async () => $('[data-part="dashboard-empty-ask"]')!.click());
    await until(() => asked.mock.calls.length > 0, 'the Ask panel');
    window.removeEventListener('socio:open-ask', asked);
    expect((asked.mock.calls[0]![0] as CustomEvent).detail).toEqual({
        draft: 'I’d like a new dashboard. Ask me what it should show. ',
    });
    expect(router.state.location.pathname).toBe('/dashboards');
});

it('starts over for another person in the shell, dropping what was asked for the one before', async () => {
    // Every request waits until the test answers it, with what the person who asked may see.
    const waiting: Array<{ url: string; answer: (body: unknown) => void }> = [];
    vi.stubGlobal(
        'fetch',
        (input: RequestInfo | URL) =>
            new Promise<Response>((resolve) =>
                waiting.push({ url: String(input), answer: (body) => resolve(Response.json(body)) }),
            ),
    );
    const answerAll = (list: DashboardListItem[], datasets: Array<{ id: string; name: string }>) =>
        act(async () => {
            for (const { url, answer } of waiting.splice(0)) {
                answer(url.includes('/data') ? { datasets, grants: [], usage: {} } : { schema: 1, dashboards: list });
            }
        });
    const router = open();
    await until(() => waiting.length === 2, "Ada's requests");
    const adas = waiting.splice(0);
    const bob = {
        ...shell,
        workspace: { ...shell.workspace, user: { id: 'u-bob', name: 'Bob', role: 'member' } },
    } as unknown as Shell;
    router.show(bob);
    await until(() => waiting.length === 2, "Bob's requests");
    // Bob's answers first, then Ada's late ones: only Bob's count.
    await answerAll([item({ id: 'db-bob', title: 'Bob board', ownerUserId: 'u-bob', datasets: ['ds-orders'] })], []);
    await act(async () => {
        for (const { url, answer } of adas) {
            answer(
                url.includes('/data')
                    ? { datasets: [{ id: 'ds-orders', name: 'Orders' }], grants: [], usage: {} }
                    : { schema: 1, dashboards },
            );
        }
    });
    await until(() => titles().length === 1, "Bob's card");
    expect(titles()).toEqual(['Bob board']);
    // Ada reads Orders; Bob doesn't, so his card names no dataset.
    expect($('[data-slot="dashboard-datasets"]')).toBeNull();
});

it('switches after showing one person’s names: the next person sees none of them', async () => {
    const router = open();
    await until(() => !!cardOf('db-rev')?.querySelector('[data-slot="dashboard-datasets"]'), "Ada's names");
    dashboards = [item({ id: 'db-rev', title: 'Revenue', datasets: ['ds-orders'] })];
    let bobsData!: (body: unknown) => void;
    vi.stubGlobal('fetch', (input: RequestInfo | URL) =>
        String(input).includes('/data')
            ? new Promise<Response>((resolve) => (bobsData = (body) => resolve(Response.json(body))))
            : Promise.resolve(Response.json({ schema: 1, dashboards })),
    );
    router.show({
        ...shell,
        workspace: { ...shell.workspace, user: { id: 'u-bob', name: 'Bob', role: 'member' } },
    } as unknown as Shell);
    await until(() => titles().length === 1, "Bob's list");
    // Bob's dataset names haven't come yet: Ada's are gone, not shown under his card.
    expect($('[data-slot="dashboard-datasets"]')).toBeNull();
    await act(async () => bobsData({ datasets: [], grants: [], usage: {} }));
    expect($('[data-slot="dashboard-datasets"]')).toBeNull();
});

it('draws every block of a row at any valid widths, never a negative shape', () => {
    for (const widths of [
        [1, 12, 12, 12],
        [12, 12, 12, 1],
        [12, 1],
        [1, 1, 1, 1],
    ]) {
        const types = ['line', 'checks', 'tiles', 'callout'].slice(0, widths.length);
        act(() =>
            root.render(
                <DashboardPreview
                    outline={[
                        { blocks: types, widths },
                        { blocks: ['bar', 'table', 'status', 'text'].slice(0, widths.length), widths },
                    ]}
                />,
            ),
        );
        for (const rect of document.querySelectorAll('rect')) {
            expect(Number(rect.getAttribute('width')), `${widths} rect width`).toBeGreaterThanOrEqual(0);
            expect(Number(rect.getAttribute('height')), `${widths} rect height`).toBeGreaterThanOrEqual(0);
        }
        for (const circle of document.querySelectorAll('circle')) {
            expect(Number(circle.getAttribute('r')), `${widths} circle`).toBeGreaterThanOrEqual(0);
        }
        for (const line of document.querySelectorAll('polyline')) {
            const xs = line
                .getAttribute('points')!
                .split(' ')
                .map((point) => Number(point.split(',')[0]));
            expect(
                xs.every((x, i) => i === 0 || x >= xs[i - 1]!),
                `${widths} line runs left to right`,
            ).toBe(true);
        }
        // Each shape stays inside its block's box.
        for (const block of document.querySelectorAll('[data-block]')) {
            const box = block.firstElementChild!;
            const left = Number(box.getAttribute('x'));
            const right = left + Number(box.getAttribute('width'));
            for (const rect of block.querySelectorAll('rect')) {
                const x = Number(rect.getAttribute('x'));
                expect(x, `${widths} shape inside`).toBeGreaterThanOrEqual(left - 0.01);
                expect(x + Number(rect.getAttribute('width')), `${widths} shape inside`).toBeLessThanOrEqual(
                    right + 0.01,
                );
            }
        }
    }
});

it('fills a card’s preview even for a one-block dashboard, and shows a clean placeholder without blocks: no thin row over an empty box', () => {
    // One text block (a dashboard a socio just started): its row is stretched to the box.
    act(() => root.render(<DashboardPreview outline={[{ blocks: ['text'] }]} />));
    const svg = document.querySelector('svg[data-slot="dashboard-preview"]')!;
    const [, , , height] = svg.getAttribute('viewBox')!.split(' ').map(Number);
    expect(height).toBe(PREVIEW_MIN_HEIGHT);
    const box = document.querySelector('[data-block="text"]')!.firstElementChild!;
    // The block takes the drawing's height but its two gaps.
    expect(Number(box.getAttribute('height'))).toBeCloseTo(PREVIEW_MIN_HEIGHT - 6);
    // More than one line of text in it, not a lone bar.
    expect(document.querySelectorAll('[data-block="text"] rect').length).toBeGreaterThan(3);
    // A block of a type this client doesn't know is drawn as text lines, not an empty dashed box.
    act(() => root.render(<DashboardPreview outline={[{ blocks: ['unsupported'] }]} />));
    expect(document.querySelectorAll('[data-block="unsupported"] rect').length).toBeGreaterThan(3);
    // A tall dashboard keeps its own heights.
    act(() =>
        root.render(<DashboardPreview outline={[{ blocks: ['bar'] }, { blocks: ['table'] }, { blocks: ['line'] }]} />),
    );
    const tall = document.querySelector('svg[data-slot="dashboard-preview"]')!.getAttribute('viewBox')!;
    expect(Number(tall.split(' ')[3])).toBe(3 + 3 * (26 + 3));
    // No blocks (or rows without any): the dashboard icon on a small card, and nothing else drawn.
    for (const outline of [undefined, [], [{ blocks: [] }]]) {
        act(() => root.render(<DashboardPreview outline={outline} />));
        const empty = document.querySelector('[data-slot="dashboard-preview"]')!;
        expect(empty.hasAttribute('data-empty')).toBe(true);
        expect(empty.querySelector('svg.lucide-layout-dashboard')).not.toBeNull();
        expect(empty.querySelectorAll('[data-block]')).toHaveLength(0);
    }
});

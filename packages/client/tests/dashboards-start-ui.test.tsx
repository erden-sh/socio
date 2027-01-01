// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { WrittenDashboard } from '@socio/shared/dashboards/metric-block';
import type { WorkspaceState } from '@socio/shared/types';

import { DashboardList } from '../src/modules/dashboards/DashboardList';
import { ShellContext, type Shell } from '../src/shell/shell-context';

import { choices, drawn, net, run } from './helpers/add-block';

// A new dashboard that starts from a metric: which one, how to show it, its
// name, and the page of the draft it makes.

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
let router: ReturnType<typeof createMemoryRouter>;
let made: WrittenDashboard[];
/** How many previews were asked for. */
let previews: number;
/** What the next save answers instead. */
let refusal: Response | undefined;
/** What a save waits for. */
let slowly: Promise<void> | undefined;
let lists: number;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    [made, previews, refusal, slowly, lists] = [[], 0, undefined, undefined, 0];
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
        const [path = ''] = url.split('?');
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
        if (path === '/api/dashboards' && init.method === 'POST') {
            const refused = refusal;
            refusal = undefined;
            if (refused) {
                return refused;
            }
            await slowly;
            made.push(body.definition);
            return Response.json({ schema: 1, dashboard: { id: 'db9' }, state: null }, { status: 201 });
        }
        if (path === '/api/dashboards/preview') {
            previews++;
            return Response.json({ ...run(body.definition), definition: drawn(body.definition) });
        }
        const answers: Record<string, () => object> = {
            '/api/dashboards': () => {
                lists++;
                return { schema: 1, dashboards: [] };
            },
            '/api/data': () => ({ datasets: [], grants: [], usage: {} }),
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
const button = (label: string) =>
    [...document.querySelectorAll('button')].find((one) => one.textContent?.includes(label));
async function list(on: string[]) {
    router = createMemoryRouter(
        [
            { path: '/dashboards', element: <DashboardList /> },
            { path: '/dashboards/:id', element: <p>The dashboard</p> },
        ],
        { initialEntries: ['/dashboards'] },
    );
    draw(on);
    await until(() => host.querySelector('[data-slot="dashboard-empty"]'), 'the list');
}
/** The page in the shell of the person signed in. */
const draw = (on: string[], person = 'u-ada') => {
    const shell = {
        workspace: { user: { id: person, name: 'Ada', role: 'member' }, flags: { on }, spaces: [], dots: [] },
        refresh: async () => undefined,
    } as unknown as Shell & { workspace: WorkspaceState };
    act(() =>
        root.render(
            <ShellContext value={shell}>
                <RouterProvider router={router} />
            </ShellContext>,
        ),
    );
};
/** To the preview of the metric picked. */
async function pick() {
    act(() => button('Start from a metric')!.click());
    await until(() => text().includes('Net sales'), 'the metrics');
    act(() => sheet()!.querySelector<HTMLButtonElement>('li button')!.click());
    await until(() => text().includes('Preview ready.'), 'the preview');
}
const name = () =>
    [...sheet()!.querySelectorAll('label')]
        .find((one) => one.textContent === 'Name of the dashboard')!
        .querySelector('input')!;
const type = (value: string) =>
    act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name(), value);
        name().dispatchEvent(new Event('input', { bubbles: true }));
    });

it('makes a draft with the metric’s block and a date range, and opens it', async () => {
    await list(['dashboards', 'metrics']);
    await pick();
    expect(name().value).toBe('Net sales');
    // A dashboard being made has no blocks to keep their dates, and no one who sees it.
    expect(document.querySelector('.add-block-notice')).toBeNull();
    const { violations } = await axe.run(sheet()!, { rules: { region: { enabled: false } } });
    expect(violations.map(({ id }) => id)).toEqual([]);
    type(' Sho');
    type(' Shop ');
    // The name changes nothing about what it shows.
    expect(text()).toContain('Preview ready.');
    expect(previews).toBe(1);
    act(() => button('Make dashboard')!.click());
    await until(() => host.textContent === 'The dashboard', 'the dashboard');
    expect(router.state.location.pathname).toBe('/dashboards/db9');
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
        title: 'Shop',
        metrics: { net: { version: 3 } },
        parameters: [{ name: 'range', default: { last_n: { count: 90, unit: 'day' } } }],
        layout: { rows: [{ blocks: ['net'] }] },
        blocks: { net: { type: 'tiles' } },
    });
});

it('names it as the metric when the name is empty, and says why one wasn’t made', async () => {
    await list(['dashboards', 'metrics']);
    await pick();
    type('  ');
    refusal = Response.json({ error: 'Down.' }, { status: 500 });
    act(() => button('Make dashboard')!.click());
    await until(() => sheet()!.querySelector('[role="alert"]'), 'the reason');
    expect(router.state.location.pathname).toBe('/dashboards');
    act(() => button('Make dashboard')!.click());
    await until(() => made.length, 'the save');
    expect(made[0]!.title).toBe('Net sales');
});

it('offers it only where metrics are on', async () => {
    await list(['dashboards']);
    expect(button('Start from a metric')).toBeUndefined();
    expect(button('New dashboard')!.getAttribute('aria-haspopup')).toBeNull();
});

it('starts over when the account changes', async () => {
    await list(['dashboards', 'metrics']);
    await pick();
    expect(text()).toContain('$123');
    draw(['dashboards', 'metrics'], 'u-bob');
    await until(() => !sheet(), 'it gone');
    // Nor does it open by itself for the first one, should they come back.
    draw(['dashboards', 'metrics']);
    await until(() => button('Start from a metric'), 'the list');
    expect(sheet()).toBeNull();
});

it('leaves a person where they are when the save ends after they closed it', async () => {
    let answer!: () => void;
    slowly = new Promise((resolve) => (answer = resolve));
    await list(['dashboards', 'metrics']);
    await pick();
    act(() => button('Make dashboard')!.click());
    act(() => button('Close')!.click());
    await until(() => !sheet(), 'it closed');
    const before = lists;
    await act(async () => answer());
    await until(() => made.length === 1 && lists > before, 'the list read again');
    expect(router.state.location.pathname).toBe('/dashboards');
});

it('gives the focus back to what opened it', async () => {
    await list(['dashboards', 'metrics']);
    const opener = button('Start from a metric')!;
    act(() => opener.click());
    await until(() => text().includes('Net sales'), 'the metrics');
    expect(sheet()!.contains(document.activeElement)).toBe(true);
    act(() => button('Close')!.click());
    await until(() => document.activeElement === opener, 'the focus');
    // From the menu it is the button the menu is of: its own item is gone by then.
    const menu = button('New dashboard')!;
    act(() => {
        menu.focus();
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const item = () =>
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            (one) => one.textContent!.trim() === 'Start from a metric',
        );
    await until(item, 'the menu');
    // For people who write one themselves: last in here, and no button of its own beside it.
    const advanced = [...document.querySelectorAll('[data-part="dashboard-advanced"]')];
    expect(advanced.map((one) => one.getAttribute('href'))).toEqual(['/dashboards/new?advanced']);
    expect([...document.querySelectorAll('[role="menuitem"]')].at(-1)).toBe(advanced[0]);
    act(() => item()!.click());
    await until(() => sheet()?.contains(document.activeElement), 'the panel');
    act(() => button('Close')!.click());
    await until(() => document.activeElement === menu, 'the focus again');
});

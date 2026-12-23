// @vitest-environment jsdom
import { act, useState, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Outlet, RouterProvider, type RouteObject } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AskLookup } from '@socio/shared/ask';
import type { Dot } from '@socio/shared/types';

import type { Shell } from '../src/shell/shell-context';

// New dashboard opens the Ask panel beside the list, and the list stays
// mounted while a socio makes the draft. A dashboard a socio saves there
// (`create_dashboard`, `update_dashboard`) shows in the list right away,
// read again quietly; a refused or withheld result reads nothing.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

type Render = (props: Record<string, unknown>) => ReactElement | null;
const renderers = vi.hoisted(() => new Map<string, Render>());
// The chat's named renderers, as CopilotKit holds them; the transcript below draws their calls.
vi.mock('@copilotkit/react-core/v2', () => ({
    useRenderTool: (tool: { name: string; render: Render }) => {
        renderers.set(tool.name, tool.render);
    },
}));
// The live chat is CopilotKit's; the panel only hands it the conversation.
vi.mock('../src/modules/chat/ClientChat', () => ({ ClientChat: () => <div data-testid="chat" /> }));

const { AskButton } = await import('../src/modules/ask/AskPanel');
const { DashboardList } = await import('../src/modules/dashboards/DashboardList');
const { DashboardToolRenderer } = await import('../src/modules/dashboards/DashboardToolCard');
const { dashboardSaved } = await import('../src/modules/dashboards/events');
const { ShellContext } = await import('../src/shell/shell-context');

const dot: Dot = {
    id: 'd1',
    spaceId: 's1',
    spaceIds: ['s1'],
    name: 'Fulano',
    instructions: '',
    researchAllowed: false,
    memoryAllowed: false,
    createdAt: 1,
};
const shell = {
    state: { settings: { paused: false } },
    workspace: {
        user: { id: 'ada', name: 'Ada', role: 'member' },
        flags: { on: ['dashboards'] },
        spaces: [],
        dots: [dot],
        calls: [],
        setup: { missing: [], voice: false },
    },
    admin: false,
    refresh: async () => {},
    openDialog: () => {},
    setPane: () => {},
} as unknown as Shell;

let requests: string[] = [];
let dashboards: unknown[] = [];
// While set, each read of the list waits here for the test to answer it.
let held: ((response: Response) => void)[] | undefined;
beforeEach(() => {
    requests = [];
    dashboards = [];
    held = undefined;
    window.innerWidth = 1280;
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        const url = String(input);
        requests.push(url);
        if (url.startsWith('/api/ask/conversation')) {
            return Response.json({
                context: { kind: 'general', id: '', title: null, path: null },
                dotId: 'd1',
                conversation: null,
            } satisfies AskLookup);
        }
        if (url.startsWith('/api/dashboards')) {
            if (held) {
                const waiting = held;
                return new Promise<Response>((resolve) => waiting.push(resolve));
            }
            return Response.json({ schema: 1, dashboards });
        }
        return Response.json({ datasets: [], grants: [], usage: {} });
    });
});
let root: Root | undefined;
afterEach(() => {
    act(() => root?.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    renderers.clear();
});

interface Call {
    name: string;
    toolCallId: string;
    result: string;
}
let showCalls: (calls: Call[]) => void = () => {};
/** The tool calls of a conversation, drawn by the renderers registered for them. */
function Transcript() {
    const [calls, setCalls] = useState<Call[]>([]);
    showCalls = setCalls;
    return (
        <div data-testid="transcript">
            <DashboardToolRenderer threadId="t1" dot={dot} onSaved={() => {}} />
            {calls.map((call) => {
                const render = renderers.get(call.name);
                return render ? (
                    <div key={call.toolCallId}>{render({ ...call, parameters: {}, status: 'complete' })}</div>
                ) : null;
            })}
        </div>
    );
}

async function render() {
    const routes: RouteObject[] = [
        {
            element: (
                <ShellContext.Provider value={shell}>
                    <AskButton />
                    <Transcript />
                    <Outlet />
                </ShellContext.Provider>
            ),
            children: [
                { path: '/dashboards', element: <DashboardList /> },
                { path: '/dashboards/:id', element: <p>a dashboard</p> },
            ],
        },
    ];
    const router = createMemoryRouter(routes, { initialEntries: ['/dashboards'] });
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<RouterProvider router={router} />));
}
const settle = (ms = 20) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 100; i++) {
        if (check()) {
            return;
        }
        await settle();
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const listReads = () => requests.filter((url) => url.startsWith('/api/dashboards')).length;
const cards = () => [...document.querySelectorAll('[data-slot="dashboard-card"]')];
const saved = (title: string, version: number) =>
    JSON.stringify({
        dashboard: { id: 'db9', title, spaceId: null, status: 'draft', version },
        note: 'This is a draft only the person you act for sees.',
    });
const listed = (title: string, updatedAt: number) => ({
    id: 'db9',
    title,
    spaceId: null,
    status: 'draft',
    version: 1,
    updatedAt,
});

it('shows a dashboard a socio makes and then changes in the Ask panel, without remounting the list', async () => {
    await render();
    await until(() => !!$('[data-slot="dashboard-empty"]'), 'the empty state');
    const page = $('[data-slot="dashboards-page"]')!;
    // Any skeleton the page shows from here on: a quiet read shows none.
    let skeletons = 0;
    const watch = new MutationObserver(() => {
        skeletons += page.querySelectorAll('[data-slot="skeleton"]').length;
    });
    watch.observe(page, { childList: true, subtree: true });
    await act(async () => $('[data-part="dashboard-empty-ask"]')!.click());
    await until(() => !!$('[data-slot="ask-panel"]'), 'the Ask panel');
    expect(listReads()).toBe(1);

    // The socio's create_dashboard succeeds.
    dashboards = [listed('Sales by month', 2)];
    await act(async () =>
        showCalls([{ name: 'create_dashboard', toolCallId: 'call-1', result: saved('Sales by month', 1) }]),
    );
    await until(() => cards().length === 1, 'the new card');
    expect(cards()[0]!.textContent).toContain('Sales by month');
    expect(listReads()).toBe(2);
    // The same page, never the skeleton again.
    expect($('[data-slot="dashboards-page"]')).toBe(page);
    expect($('[data-slot="dashboard-tool-card"]')!.textContent).toContain('Sales by month');

    // Then update_dashboard gives it a new title.
    dashboards = [listed('Monthly sales', 3)];
    await act(async () =>
        showCalls([
            { name: 'create_dashboard', toolCallId: 'call-1', result: saved('Sales by month', 1) },
            { name: 'update_dashboard', toolCallId: 'call-2', result: saved('Monthly sales', 2) },
        ]),
    );
    await until(() => cards()[0]?.textContent?.includes('Monthly sales') ?? false, 'the new title');
    expect(listReads()).toBe(3);
    expect($('[data-slot="dashboards-page"]')).toBe(page);
    watch.disconnect();
    expect(skeletons).toBe(0);

    // The cards drawn again (the conversation reopened) read nothing more.
    await act(async () => showCalls([]));
    await act(async () =>
        showCalls([
            { name: 'create_dashboard', toolCallId: 'call-1', result: saved('Sales by month', 1) },
            { name: 'update_dashboard', toolCallId: 'call-2', result: saved('Monthly sales', 2) },
        ]),
    );
    await settle(300);
    expect(listReads()).toBe(3);
});

it('reads nothing for a refused or withheld result', async () => {
    await render();
    await until(() => !!$('[data-slot="dashboard-empty"]'), 'the empty state');
    expect(listReads()).toBe(1);
    await act(async () =>
        showCalls([
            {
                name: 'create_dashboard',
                toolCallId: 'call-refused',
                result: JSON.stringify({ outcome: 'error', code: 'dashboards.invalid', message: 'No.' }),
            },
            { name: 'update_dashboard', toolCallId: 'call-withheld', result: JSON.stringify({ withheld: true }) },
        ]),
    );
    await until(() => !!$('[data-slot="dashboard-tool-line"]'), 'the refusal line');
    await settle(300);
    expect(listReads()).toBe(1);
    expect($('[data-slot="dashboard-empty"]')).not.toBeNull();
});

for (const first of ['succeeds', 'fails'] as const) {
    it(`ends in a list or an error when a refresh fails during the first load, and the first load ${first}`, async () => {
        held = [];
        await render();
        await until(() => held!.length === 1, 'the first read');
        expect($('[data-slot="skeleton"]')).not.toBeNull();
        // A socio saves a dashboard while the list is still loading; that read fails first.
        act(() => dashboardSaved(`call-overlap-${first}`, 'db9'));
        await until(() => held!.length === 2, 'the refresh');
        await act(async () => held![1]!(Response.json({ error: 'Down for a moment.' }, { status: 503 })));
        await settle();
        await act(async () =>
            held![0]!(
                first === 'succeeds'
                    ? Response.json({ schema: 1, dashboards: [listed('Sales by month', 2)] })
                    : Response.json({ error: 'Down for a moment.' }, { status: 503 }),
            ),
        );
        await settle();
        expect($('[data-slot="skeleton"]')).toBeNull();
        if (first === 'succeeds') {
            expect(cards().map((card) => card.textContent)).toEqual([expect.stringContaining('Sales by month')]);
            expect($('[role="alert"]')).toBeNull();
        } else {
            expect($('[role="alert"]')).not.toBeNull();
            expect(cards()).toEqual([]);
        }
    });
}

it('keeps the cards shown when a refresh fails', async () => {
    dashboards = [listed('Sales by month', 2)];
    await render();
    await until(() => cards().length === 1, 'the card');
    held = [];
    act(() => dashboardSaved('call-keep', 'db9'));
    await until(() => held!.length === 1, 'the refresh');
    await act(async () => held![0]!(Response.json({ error: 'Down for a moment.' }, { status: 503 })));
    await settle();
    expect(cards()[0]!.textContent).toContain('Sales by month');
    expect($('[role="alert"]')).toBeNull();
});

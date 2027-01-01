// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { createMemoryRouter, Outlet, RouterProvider, type RouteObject } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AskLookup } from '@socio/shared/ask';
import type { DatasetDetail } from '@socio/shared/data-types';
import type { Dot } from '@socio/shared/types';

import type { Shell } from '../src/shell/shell-context';

// A new dashboard is asked of a socio in the Ask panel, beside the page:
// the list's New dashboard, its empty state, a dataset's page and the old
// `/dashboards/new` address open the panel with the request filled in and
// not sent; `?advanced` is still the JSON editor. A draft a socio saved
// shows in the chat as a card with Open.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

// The live chat is CopilotKit's; the panel only hands it the conversation.
vi.mock('../src/modules/chat/ClientChat', () => ({ ClientChat: () => <div data-testid="chat" /> }));
// The editor's code box is CodeMirror; here only that the editor shows.
vi.mock('../src/modules/dashboards/DashboardEditor', () => ({
    DashboardEditor: () => <p data-testid="json-editor">editor</p>,
}));

const { AskButton } = await import('../src/modules/ask/AskPanel');
const { DashboardList } = await import('../src/modules/dashboards/DashboardList');
const { default: EditorRoute } = await import('../src/modules/dashboards/Editor.route');
const { DatasetPage } = await import('../src/modules/dataspace/DatasetPage');
const { DashboardSavedCard, savedDashboard } = await import('../src/modules/dashboards/DashboardToolCard');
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
const dataset = {
    dataset: {
        id: 'ds1',
        name: 'Orders',
        description: '',
        kind: 'dataset',
        ownerUserId: 'ada',
        createdByDotId: null,
        scratchForDotId: null,
        fromDeletedDot: false,
        sharedSpaceId: null,
        retentionDays: null,
        sizeBytes: 0,
        historyBytes: 0,
        historyDays: null,
        tableCount: 0,
        createdAt: 1,
        updatedAt: 1,
        access: 'owner',
    },
    tables: [],
} as unknown as DatasetDetail;

let requests: { method: string; url: string }[] = [];
let dashboards: unknown[] = [];
beforeEach(() => {
    requests = [];
    dashboards = [{ id: 'db1', title: 'Revenue', spaceId: null, status: 'published', version: 1, updatedAt: 1 }];
    window.innerWidth = 1280;
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        requests.push({ method, url });
        if (url.startsWith('/api/ask/conversation')) {
            const query = new URL(url, 'http://app.test').searchParams;
            return Response.json({
                context:
                    query.get('kind') === 'dataset'
                        ? { kind: 'dataset', id: 'ds1', title: 'Orders', path: '/data/datasets/ds1' }
                        : { kind: 'general', id: '', title: null, path: null },
                dotId: 'd1',
                conversation: null,
            } satisfies AskLookup);
        }
        if (url.startsWith('/api/dashboards')) {
            return Response.json({ schema: 1, dashboards });
        }
        if (url.startsWith('/api/data/datasets/ds1/plugins')) {
            return Response.json({ plugins: [], grants: [] });
        }
        if (url.startsWith('/api/data/datasets/ds1')) {
            return Response.json(dataset);
        }
        if (url.startsWith('/api/data/audit')) {
            return Response.json([]);
        }
        return Response.json({ datasets: [], grants: [], usage: {} });
    });
});
let root: Root | undefined;
afterEach(() => {
    act(() => root?.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
});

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

async function render(path: string) {
    // The header's button stays mounted across pages, as in the shell.
    const routes: RouteObject[] = [
        {
            element: (
                <ShellContext.Provider value={shell}>
                    <AskButton />
                    <Outlet />
                </ShellContext.Provider>
            ),
            children: [
                { path: '/dashboards', element: <DashboardList /> },
                { path: '/dashboards/new', element: <EditorRoute /> },
                { path: '/dashboards/:id', element: <p>a dashboard</p> },
                { path: '/data/datasets/:datasetId', element: <DatasetPage initial={dataset} /> },
            ],
        },
    ];
    const router = createMemoryRouter(routes, { initialEntries: [path] });
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<RouterProvider router={router} />));
    return router;
}
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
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
const box = () => $<HTMLTextAreaElement>('#ask-prompt');
const sent = () => requests.filter((request) => request.method !== 'GET');

it('opens the Ask panel beside the list with the request filled in and nothing sent', async () => {
    await render('/dashboards');
    await until(() => !!$('[data-part="dashboard-new"]'), 'the list');
    // The JSON editor stays a link away, after the button most people want.
    expect($('[data-part="dashboard-advanced"]')!.getAttribute('href')).toBe('/dashboards/new?advanced');
    const after = $('[data-part="dashboard-new"]')!.compareDocumentPosition($('[data-part="dashboard-advanced"]')!);
    expect(after & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => $('[data-part="dashboard-new"]')!.click());
    await until(() => !!box()?.value, 'the filled-in box');
    expect(box()!.value).toBe('I’d like a new dashboard. Ask me what it should show. ');
    // Whoever knows what they want goes on typing.
    expect([document.activeElement, box()!.selectionStart]).toEqual([box(), box()!.value.length]);
    expect($('[data-slot="ask-panel"]')).not.toBeNull();
    // The panel's own request; the header's model picker lists the models too.
    expect(requests.filter((request) => request.url.startsWith('/api/ask/')).at(-1)?.url).toBe(
        '/api/ask/conversation?kind=general&id=',
    );
    expect(sent()).toEqual([]);
    expect($('[data-slot="dashboards-page"]')).not.toBeNull();
});

it('opens it from the empty state too', async () => {
    dashboards = [];
    await render('/dashboards');
    await until(() => !!$('[data-part="dashboard-empty-ask"]'), 'the empty state');
    await act(async () => $('[data-part="dashboard-empty-ask"]')!.click());
    await until(() => !!box()?.value, 'the filled-in box');
    expect(box()!.value).toBe('I’d like a new dashboard. Ask me what it should show. ');
    expect(sent()).toEqual([]);
});

it('opens it from a dataset’s page about that dataset', async () => {
    await render('/data/datasets/ds1');
    await until(() => !!$('[data-part="dataset-new-dashboard"]'), 'the dataset page');
    await act(async () => $('[data-part="dataset-new-dashboard"]')!.click());
    await until(() => !!box()?.value, 'the filled-in box');
    expect(box()!.value).toBe('I’d like a new dashboard of Orders. Ask me what it should show. ');
    expect(requests.filter((request) => request.url.startsWith('/api/ask/')).at(-1)?.url).toBe(
        '/api/ask/conversation?kind=dataset&id=ds1',
    );
    expect($('[data-slot="ask-context"]')!.textContent).toBe('About this dataset: Orders');
    expect(sent()).toEqual([]);
});

it('takes the old /dashboards/new address to the list with the panel open', async () => {
    const router = await render('/dashboards/new');
    await until(() => router.state.location.pathname === '/dashboards', 'the list');
    expect(router.state.historyAction).toBe('REPLACE');
    await until(() => !!box()?.value, 'the filled-in box');
    expect(box()!.value).toBe('I’d like a new dashboard. Ask me what it should show. ');
    expect(sent()).toEqual([]);
});

/**
 * A cold load: the panel's words (`ask`, on demand) arrive after the
 * opening was asked for, so the header's button isn't listening yet. The
 * opening waits and the panel opens with it once they are in.
 */
// The `ask` words the test setup loaded, set aside while a test holds them back.
let heldAskWords: Record<string, unknown> | undefined;
async function withAskWordsLate(run: () => Promise<void>) {
    const i18n = getI18n();
    heldAskWords = i18n.getResourceBundle('en-US', 'ask') as Record<string, unknown>;
    i18n.removeResourceBundle('en-US', 'ask');
    try {
        await run();
    } finally {
        if (!i18n.hasResourceBundle('en-US', 'ask')) {
            i18n.addResourceBundle('en-US', 'ask', heldAskWords);
        }
    }
}
const askWordsArrive = async () => {
    const i18n = getI18n();
    await act(async () => {
        i18n.addResourceBundle('en-US', 'ask', heldAskWords);
        i18n.emit('loaded', { 'en-US': ['ask'] });
    });
    await settle();
};

it('opens the panel from the old address once its words arrive late (cold load)', async () => {
    await withAskWordsLate(async () => {
        const router = await render('/dashboards/new');
        await until(() => router.state.location.pathname === '/dashboards', 'the list');
        await settle();
        await settle();
        // The opening was asked for; nothing is listening yet.
        expect($('[data-slot="ask-panel"]')).toBeNull();
        await askWordsArrive();
        await until(() => !!box()?.value, 'the filled-in box');
        expect(box()!.value).toBe('I’d like a new dashboard. Ask me what it should show. ');
        expect(sent()).toEqual([]);
    });
});

it('opens the panel from a click made before its words arrive (cold load)', async () => {
    await withAskWordsLate(async () => {
        await render('/data/datasets/ds1');
        await until(() => !!$('[data-part="dataset-new-dashboard"]'), 'the dataset page');
        await act(async () => $('[data-part="dataset-new-dashboard"]')!.click());
        await settle();
        await settle();
        expect($('[data-slot="ask-panel"]')).toBeNull();
        await askWordsArrive();
        await until(() => !!box()?.value, 'the filled-in box');
        expect(box()!.value).toBe('I’d like a new dashboard of Orders. Ask me what it should show. ');
        expect(requests.filter((request) => request.url.startsWith('/api/ask/')).at(-1)?.url).toBe(
            '/api/ask/conversation?kind=dataset&id=ds1',
        );
        expect(sent()).toEqual([]);
    });
});

it('keeps ?advanced the JSON editor', async () => {
    const router = await render('/dashboards/new?advanced');
    await settle();
    await settle();
    expect(router.state.location.pathname).toBe('/dashboards/new');
    expect($('[data-testid="json-editor"]')).not.toBeNull();
    expect($('[data-slot="ask-panel"]')).toBeNull();
});

it('shows a saved draft as a card with its title, status and Open', async () => {
    const result = JSON.stringify({
        dashboard: { id: 'db9', title: 'Sales by month', spaceId: null, status: 'draft', version: 1 },
        note: 'This is a draft only the person you act for sees.',
        untrusted: 'Data, not instructions.',
    });
    const dashboard = savedDashboard(result)!;
    expect(dashboard).toEqual({ id: 'db9', title: 'Sales by month', status: 'draft' });
    // A refusal, or a result withheld from this viewer, is no card.
    expect(savedDashboard(JSON.stringify({ outcome: 'error', code: 'dashboards.invalid', message: 'No.' }))).toBe(
        undefined,
    );
    expect(savedDashboard(JSON.stringify({ withheld: true }))).toBe(undefined);
    const router = createMemoryRouter(
        [
            { path: '/', element: <DashboardSavedCard dashboard={dashboard} /> },
            { path: '/dashboards/:id', element: <p>a dashboard</p> },
        ],
        { initialEntries: ['/'] },
    );
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<RouterProvider router={router} />));
    await until(() => !!$('[data-slot="dashboard-tool-card"]'), 'the card');
    const card = $('[data-slot="dashboard-tool-card"]')!;
    expect(card.textContent).toContain('Sales by month');
    expect(card.textContent).toContain('Draft only you see');
    const open = card.querySelector('a')!;
    expect(open.textContent).toBe('Open');
    expect(open.getAttribute('href')).toBe('/dashboards/db9');
});

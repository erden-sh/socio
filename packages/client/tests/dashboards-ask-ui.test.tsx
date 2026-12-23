// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { readDraft, forgetDrafts, writeDraft } from '../src/modules/chat/chat-drafts';
import EditorRoute from '../src/modules/dashboards/Editor.route';
import { CurrentUser } from '../src/shell/current-user';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// New dashboard's first screen (CB-452): ask a socio, with the JSON editor behind Advanced.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const dots = [
    { id: 'd-ada', name: 'Ada' },
    { id: 'd-bob', name: 'Bob' },
];
const shell = {
    workspace: { user: { id: 'u-ada', name: 'Ada', role: 'admin' }, flags: { on: ['dashboards'] }, spaces: [], dots },
    homeDot: dots[0],
} as unknown as Shell;

let host: HTMLDivElement;
let root: Root;
let datasets: Array<{ id: string; name: string; access?: string; scratchForDotId?: string | null }>;
// What the server says each socio reaches (`GET /api/dashboards/socio-datasets/:dotId`).
let reach: Record<string, string[]>;
let puts: unknown[];

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollIntoView ??= () => {};
    Element.prototype.hasPointerCapture ??= () => false;
    datasets = [{ id: 'ds1', name: 'Acme sales', access: 'owner' }];
    reach = { 'd-ada': ['ds1'], 'd-bob': [] };
    puts = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (String(url).endsWith('/data/grants') && init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as { dotId: string; datasetId: string; access: string };
            puts.push(body);
            reach = { ...reach, [body.dotId]: [...(reach[body.dotId] ?? []), body.datasetId] };
            return Response.json({ ok: true });
        }
        const socio = /\/dashboards\/socio-datasets\/([^/?]+)/.exec(String(url));
        if (socio) {
            return Response.json({ datasets: reach[decodeURIComponent(socio[1]!)] ?? [] });
        }
        return Response.json({ datasets, grants: [], usage: {} });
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
    forgetDrafts();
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

function open(entry = '/dashboards/new', value: Shell = shell) {
    const router = createMemoryRouter(
        [
            { path: '/dashboards/new', element: <EditorRoute /> },
            { path: '/dots/:id/new', element: <p>new chat</p> },
        ],
        { initialEntries: [entry] },
    );
    act(() =>
        root.render(
            <ShellContext.Provider value={value}>
                <CurrentUser.Provider value={{ id: 'u-ada' } as never}>
                    <RouterProvider router={router} />
                </CurrentUser.Provider>
            </ShellContext.Provider>,
        ),
    );
    const rerender = (next: Shell) =>
        act(() =>
            root.render(
                <ShellContext.Provider value={next}>
                    <CurrentUser.Provider value={{ id: 'u-ada' } as never}>
                        <RouterProvider router={router} />
                    </CurrentUser.Provider>
                </ShellContext.Provider>,
            ),
        );
    return Object.assign(router, { rerender });
}
const text = () => document.querySelector<HTMLTextAreaElement>('[data-slot="dashboard-ask-text"]')!;
const main = () => document.querySelector<HTMLButtonElement>('[data-slot="dashboard-ask-actions"] button')!;

it('shows the pickers and the text prefilled', async () => {
    open();
    await until(() => !!document.querySelector('[data-slot="dashboard-ask-dataset"]'), 'the dataset picker');
    expect(text().value).toBe('Build me a dashboard: ');
    expect(document.querySelector('[data-slot="dashboard-ask-socio"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="dashboard-json"]')).toBeNull();
});

it('opens a chat with the chosen socio and the unsent text', async () => {
    const router = open();
    await until(() => !!main(), 'the screen');
    await act(async () => main().click());
    await until(() => router.state.location.pathname === '/dots/d-ada/new', 'the new chat');
    expect(readDraft('u-ada', 'new:d-ada').text).toBe('Build me a dashboard: ');
});

it('has no dataset name when there are no datasets', async () => {
    datasets = [];
    open();
    await until(() => !!main(), 'the screen');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(document.querySelector('[data-slot="dashboard-ask-dataset"]')).toBeNull();
    expect(text().value).toBe('Build me a dashboard: ');
});

it('opens the JSON editor behind Advanced', async () => {
    const router = open();
    await until(() => !!document.querySelector('[data-slot="dashboard-advanced"]'), 'the link');
    await act(async () => document.querySelector<HTMLAnchorElement>('[data-slot="dashboard-advanced"]')!.click());
    await until(() => !!document.querySelector('[data-slot="dashboard-json"]'), 'the editor');
    expect(router.state.location.search).toBe('?advanced');
});

async function pick(slot: string, label: string) {
    const trigger = document.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });
    await until(() => !![...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === label), label);
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === label)!;
    await act(async () => {
        option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
        option.click();
    });
}

it('names the chosen dataset in the text and opens the chosen socio', async () => {
    const router = open();
    await until(() => !!document.querySelector('[data-slot="dashboard-ask-dataset"]'), 'the dataset picker');
    await pick('dashboard-ask-dataset', 'Acme sales');
    await until(() => text().value === 'Build me a dashboard of Acme sales: ', 'the prefilled text');
    await pick('dashboard-ask-socio', 'Bob');
    await act(async () => main().click());
    await until(() => router.state.location.pathname === '/dots/d-bob/new', 'the new chat');
    expect(readDraft('u-ada', 'new:d-bob').text).toBe('Build me a dashboard of Acme sales: ');
    expect(readDraft('u-ada', 'new:d-ada').text).toBe('');
});

it("keeps a request already waiting unsent in that socio's new chat", async () => {
    writeDraft('u-ada', 'new:d-ada', 'Remind me about the invoices');
    const router = open();
    await until(() => !!main(), 'the screen');
    await act(async () => main().click());
    await until(() => router.state.location.pathname === '/dots/d-ada/new', 'the new chat');
    expect(readDraft('u-ada', 'new:d-ada').text).toBe('Remind me about the invoices\n\nBuild me a dashboard: ');
});

it('falls back to the home socio when the chosen one is archived', async () => {
    const router = open();
    await until(() => !!document.querySelector('[data-slot="dashboard-ask-socio"]'), 'the socio picker');
    await pick('dashboard-ask-socio', 'Bob');
    router.rerender({
        ...shell,
        workspace: { ...shell.workspace, dots: [dots[0], { ...dots[1], archivedAt: 1 }] },
    } as unknown as Shell);
    await until(() => !document.querySelector('[data-slot="dashboard-ask-socio"]'), 'the picker to go');
    expect(main().disabled).toBe(false);
    await act(async () => main().click());
    await until(() => router.state.location.pathname === '/dots/d-ada/new', 'the new chat');
});

const note = () => document.querySelector('[data-slot="dashboard-ask-reach"]');

it("says when the chosen socio can't read the dataset, and gives it read access", async () => {
    open();
    await until(() => !!document.querySelector('[data-slot="dashboard-ask-dataset"]'), 'the dataset picker');
    await pick('dashboard-ask-dataset', 'Acme sales');
    await until(() => text().value === 'Build me a dashboard of Acme sales: ', 'the prefilled text');
    expect(note()).toBeNull();
    await pick('dashboard-ask-socio', 'Bob');
    await until(() => !!note(), 'the access note');
    expect(note()!.textContent).toContain('Bob can’t read Acme sales yet.');
    const give = [...note()!.querySelectorAll('button')].find((b) => b.textContent === 'Give Bob read access')!;
    await act(async () => give.click());
    await until(() => !note(), 'the note to go');
    expect(puts).toEqual([{ dotId: 'd-bob', datasetId: 'ds1', access: 'read' }]);
    expect(document.querySelector('[data-slot="dashboard-ask-given"]')!.textContent).toBe(
        'Bob can now read Acme sales.',
    );
    await pick('dashboard-ask-socio', 'Ada');
    await until(() => !document.querySelector('[data-slot="dashboard-ask-given"]'), 'the confirmation to go');
});

it("tells a person who can't give access that the socio will ask", async () => {
    datasets = [{ id: 'ds1', name: 'Acme sales', access: 'read' }];
    reach = { 'd-ada': [], 'd-bob': [] };
    open();
    await until(() => !!document.querySelector('[data-slot="dashboard-ask-dataset"]'), 'the dataset picker');
    await pick('dashboard-ask-dataset', 'Acme sales');
    await until(() => !!note(), 'the access note');
    expect(note()!.querySelector('button')).toBeNull();
    expect(note()!.textContent).toContain('Only datasets you own can be given to Ada from here.');
    expect(main().disabled).toBe(false);
});

it("trusts the server on what a socio reaches, even with no grant of the person's", async () => {
    // A Space-shared dataset a company socio reaches through its area: the person made no grant.
    datasets = [{ id: 'ds1', name: 'Acme sales', access: 'read' }];
    reach = { 'd-ada': ['ds1'], 'd-bob': [] };
    open();
    await until(() => !!document.querySelector('[data-slot="dashboard-ask-dataset"]'), 'the dataset picker');
    await pick('dashboard-ask-dataset', 'Acme sales');
    await until(() => text().value === 'Build me a dashboard of Acme sales: ', 'the prefilled text');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(note()).toBeNull();
});

it('offers no grant for an older private scratch dataset of the socio', async () => {
    datasets = [{ id: 'ds-old', name: 'Ada scratch (old)', access: 'owner', scratchForDotId: 'd-ada' }];
    reach = { 'd-ada': [], 'd-bob': [] };
    open();
    await until(() => !!document.querySelector('[data-slot="dashboard-ask-dataset"]'), 'the dataset picker');
    await pick('dashboard-ask-dataset', 'Ada scratch (old)');
    await until(() => !!note(), 'the access note');
    expect(note()!.querySelector('button')).toBeNull();
    expect(note()!.textContent).toContain('older private scratch dataset of Ada’s');
});

it("says nothing when the server can't answer what the socio reaches", async () => {
    reach = { 'd-bob': [] };
    const fetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
        String(url).includes('/dashboards/socio-datasets/')
            ? Response.json({ error: 'Too many data operations.', code: 'dataspace.rate_limited' }, { status: 429 })
            : fetch(url, init),
    );
    open();
    await until(() => !!document.querySelector('[data-slot="dashboard-ask-dataset"]'), 'the dataset picker');
    await pick('dashboard-ask-dataset', 'Acme sales');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(note()).toBeNull();
});

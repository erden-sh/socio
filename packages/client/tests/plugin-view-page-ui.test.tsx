// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n, setI18n } from 'react-i18next';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { createReactI18n, I18nextProvider } from '@socio/i18n/react';
import type {
    FieldDisplay,
    ViewDefinitionResponse,
    ViewListResponse,
    ViewRow,
    ViewRowsPage,
} from '@socio/shared/dataset-views/contract';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';
import type { PluginLauncherPage, PluginPageViewAnswer } from '@socio/shared/plugins/plugin-pages';
import type { PluginLauncherEntry } from '@socio/shared/plugins/plugins';
import type { State, WorkspaceState } from '@socio/shared/types';

import { PluginFrame } from '../src/modules/plugins/PluginFrame';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// A plugin's page that shows one of its own dataset views (factory-292):
// at the page's address the workspace draws its own view of the plugin's
// dataset in place of the frame, opening the view the page's key became,
// with the plugin's empty state, a quiet note when that view is gone, and
// the "isn't shared with you yet" state, which offers an admin its sharing.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

const BOARD_PAGE: PluginLauncherPage = { path: '/board', title: 'Board' };
const entry = (pages: PluginLauncherPage[] = [BOARD_PAGE]): PluginLauncherEntry => ({
    id: 'example',
    name: 'Example plugin',
    description: 'An example.',
    display: 'embed',
    mode: 'service',
    origin: 'https://example.apps.example',
    entryPath: '/',
    openAllow: [],
    openAnyHttps: false,
    routes: true,
    pages,
});

const field = (name: string, patch: Partial<FieldDisplay> = {}): FieldDisplay => ({
    field: name,
    label: name[0]!.toUpperCase() + name.slice(1),
    kind: 'text',
    fallback: 'text',
    editable: false,
    required: false,
    isKey: false,
    settings: {},
    ...patch,
});
const FIELDS: FieldDisplay[] = [
    field('id', { kind: 'id', isKey: true }),
    field('title'),
    field('status', {
        kind: 'select',
        settings: {
            options: [
                { id: 'open', label: 'Open', color: 'blue' },
                { id: 'done', label: 'Done', color: 'green' },
            ],
        },
    }),
];
const view = (id: string, patch: Partial<ViewDefinition> = {}): ViewDefinition => ({
    schema: 1,
    id,
    dataset: 'd1',
    table: 'items',
    name: id === 'default' ? 'All rows' : 'Board',
    layout: id === 'default' ? 'table' : 'board',
    query: {},
    fields: FIELDS.map((f) => ({ field: f.field })),
    options: id === 'default' ? {} : { groupField: 'status', titleField: 'title' },
    visibility: 'dataset',
    version: 1,
    ...patch,
});
const row = (n: number, status: string): ViewRow => ({
    key: JSON.stringify(`i${n}`),
    stamp: `g1.${n}`,
    group: status,
    values: { id: `i${n}`, title: `Item ${n}`, status },
});
const page = (viewId: string, rows: ViewRow[], board: boolean): ViewRowsPage => ({
    schema: 1,
    viewId,
    viewVersion: 1,
    draftUsed: false,
    datasetToken: 'g1.5',
    fields: FIELDS,
    compact: ['title'],
    rows,
    users: {},
    files: {},
    next: null,
    truncated: false,
    at: 1,
    ...(board
        ? {
              groups: ['open', 'done'].map((key) => ({
                  key,
                  label: key === 'open' ? 'Open' : 'Done',
                  count: rows.filter((r) => r.group === key).length,
                  next: null,
                  folded: false,
              })),
          }
        : {}),
});

const BASE = '/api/data/datasets/d1/tables/items';
let host: HTMLDivElement;
let root: Root;
let asked: string[];

/** The server: the page's answer, the table's views (the last one used is the default), each view and its rows. */
function serve(
    answer: PluginPageViewAnswer | { status: number },
    views: Record<string, ViewDefinition>,
    rows: ViewRow[],
    rowsPatch: Partial<ViewRowsPage> = {},
) {
    asked = [];
    const list: ViewListResponse = {
        schema: 1,
        dataset: { id: 'd1', name: 'Example items', spaceId: null, version: 1 },
        table: { name: 'items', title: 'items', hasKey: true, analytical: false },
        rights: { read: true, write: false, saveShared: false },
        fields: FIELDS,
        views: Object.values(views).map((v) => ({
            id: v.id,
            name: v.name,
            layout: v.layout,
            visibility: 'dataset',
            version: 1,
            hasDraft: false,
        })),
        lastUsedViewId: 'default',
        layouts: ['table', 'list', 'board', 'calendar', 'gallery'],
    };
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        asked.push(`${method} ${url.pathname}${url.pathname.endsWith('/page-view') ? url.search : ''}`);
        const json = (body: unknown, status = 200) =>
            new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
        if (url.pathname === '/api/plugins/example/page-view') {
            return 'status' in answer
                ? json({ error: 'That page isn’t here.', code: 'plugins.page_not_found' }, answer.status)
                : json(answer);
        }
        if (url.pathname === '/api/plugins/example/launch') {
            return json({ url: 'https://example.apps.example/launch?code=x' });
        }
        if (method === 'GET' && url.pathname === `${BASE}/views`) {
            return json(list);
        }
        const id = /\/views\/([^/]+)(\/rows)?$/.exec(url.pathname);
        if (id && views[id[1]!]) {
            const def = views[id[1]!]!;
            if (id[2]) {
                return json({ ...page(def.id, rows, def.layout === 'board'), ...rowsPatch });
            }
            const answerDef: ViewDefinitionResponse = { schema: 1, view: def, skipped: [], fields: FIELDS };
            return json(answerDef);
        }
        return json({ ok: true });
    });
}

function mount(
    role: 'admin' | 'member',
    at = '/plugins/example/board',
    flags = ['dataset-views'],
    wrap?: (node: ReactNode) => ReactNode,
) {
    const workspace = {
        plugins: [entry()],
        dots: [],
        spaces: [],
        user: { id: role === 'admin' ? 'alice' : 'bob', name: 'Alice', role },
        flags: { on: flags },
        setup: { telegram: 'not_configured' },
    } as unknown as WorkspaceState;
    const shell = { state: { settings: {} } as unknown as State, workspace } as unknown as Shell;
    const router = createMemoryRouter(
        [
            {
                id: 'shell',
                path: '/',
                element: <Outlet />,
                children: [
                    {
                        id: 'plugins:frame',
                        path: 'plugins/:pluginId/*',
                        element: <PluginFrame />,
                        // A new object each time, as the route's loader answers.
                        loader: () => ({ loaded: true }),
                    },
                    { id: 'dataset', path: 'data/datasets/:datasetId', element: <div data-slot="dataset-page" /> },
                ],
            },
        ],
        { initialEntries: [at] },
    );
    const app = (
        <ShellContext.Provider value={shell}>
            <RouterProvider router={router} />
        </ShellContext.Provider>
    );
    act(() => root.render(wrap ? wrap(app) : app));
    return router;
}

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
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
const slot = (name: string) => host.querySelector(`[data-slot="${name}"]`);
const VIEWS = { default: view('default'), v_board: view('v_board') };
const shown = (patch: Partial<Extract<PluginPageViewAnswer, { state: 'view' }>> = {}): PluginPageViewAnswer => ({
    state: 'view',
    datasetId: 'd1',
    datasetName: 'Example items',
    table: 'items',
    viewId: 'v_board',
    fallback: false,
    layout: 'board',
    ...patch,
});

it('draws the page’s declared view in place of the frame, not the view the person used last', async () => {
    serve(shown(), VIEWS, [row(1, 'open'), row(2, 'done')]);
    mount('member');
    await until(() => !!slot('view-board'), 'the board');
    expect(host.querySelector('h1')!.textContent).toBe('Board');
    expect(host.querySelector('[role="tab"][aria-selected="true"]')!.getAttribute('data-view-id')).toBe('v_board');
    expect(host.querySelectorAll('[data-slot="board-card"]')).toHaveLength(2);
    // No frame, no launch: the workspace draws this page itself.
    expect(slot('plugin-iframe')).toBeNull();
    expect(asked).toContain('GET /api/plugins/example/page-view?path=%2Fboard');
    expect(asked.some((call) => call.includes('/launch'))).toBe(false);
    expect(asked).not.toContain(`GET ${BASE}/views/default`);
    expect(slot('plugin-view-fallback')).toBeNull();
    expect(slot('plugin-view-unshared')).toBeNull();
    expect(slot('view-empty')).toBeNull();
});

it('shows the plugin’s empty state when the view has no rows and no filter, and the usual board with a filter on', async () => {
    const empty = { title: 'No items yet', body: 'Add one with the example CLI.' };
    serve(shown({ empty }), VIEWS, []);
    mount('member');
    await until(() => !!slot('view-empty'), 'the empty state');
    expect(slot('view-empty')!.textContent).toBe('No items yetAdd one with the example CLI.');
    expect(slot('view-board')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);

    const filtered = {
        default: VIEWS.default,
        v_board: view('v_board', { query: { filter: { field: 'status', op: 'is', value: 'done' } } }),
    };
    serve(shown({ empty }), filtered, []);
    mount('member');
    await until(() => !!slot('view-board'), 'the board');
    expect(slot('view-empty')).toBeNull();
});

it('keeps the usual note, not the plugin’s empty state, when the answer was cut short', async () => {
    const empty = { title: 'No items yet', body: 'Add one with the example CLI.' };
    serve(shown({ empty }), VIEWS, [], { truncated: true });
    mount('member');
    await until(() => !!slot('view-board'), 'the board');
    expect(slot('view-empty')).toBeNull();
});

it('resolves the page again on a revalidation (the tab came back): a board shared meanwhile shows', async () => {
    serve({ state: 'not_shared', code: 'plugins.page_view_not_shared', dataset: 'items', layout: 'board' }, VIEWS, []);
    const router = mount('member');
    await until(() => !!host.querySelector('[data-state="not-shared"]'), 'the not-shared state');
    serve(shown(), VIEWS, [row(1, 'open')]);
    await act(() => router.revalidate());
    await until(() => !!slot('view-board'), 'the board');
    expect(asked).toContain('GET /api/plugins/example/page-view?path=%2Fboard');
    expect(host.querySelector('[data-state="not-shared"]')).toBeNull();
});

it('rereads the view’s rows on a revalidation, keeping the view it shows', async () => {
    serve(shown(), VIEWS, [row(1, 'open')]);
    const router = mount('member');
    await until(() => host.querySelectorAll('[data-slot="board-card"]').length === 1, 'one card');
    serve(shown(), VIEWS, [row(1, 'open'), row(2, 'done')]);
    await act(() => router.revalidate());
    await until(() => host.querySelectorAll('[data-slot="board-card"]').length === 2, 'two cards');
    expect(asked.some((call) => call.endsWith(`${BASE}/views/v_board/rows`))).toBe(true);
    expect(host.querySelector('[role="tab"][aria-selected="true"]')!.getAttribute('data-view-id')).toBe('v_board');
});

it('opens the default view when a refresh finds the declared one deleted, and stays there', async () => {
    serve(shown(), VIEWS, [row(1, 'open')]);
    const router = mount('member');
    await until(() => !!slot('view-board'), 'the board');
    const gone = { default: VIEWS.default };
    serve(shown({ viewId: 'default', fallback: true }), gone, [row(1, 'open'), row(2, 'done')]);
    await act(() => router.revalidate());
    await until(() => !!host.querySelector('table'), 'the default table');
    const selected = () => host.querySelector('[role="tab"][aria-selected="true"]')!.getAttribute('data-view-id');
    expect(selected()).toBe('default');
    expect(slot('plugin-view-fallback')).not.toBeNull();
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(asked.some((call) => call.endsWith(`${BASE}/views/default/rows`))).toBe(true);
    expect(asked.some((call) => call.includes('/views/v_board'))).toBe(false);
    serve(shown({ viewId: 'default', fallback: true }), gone, [row(1, 'open'), row(2, 'done'), row(3, 'open')]);
    await act(() => router.revalidate());
    await until(() => host.querySelectorAll('tbody tr').length === 3, 'three rows');
    expect(selected()).toBe('default');
    expect(asked.some((call) => call.includes('/views/v_board'))).toBe(false);
});

it('shows the view a refresh points the page at, and keeps the same view mounted when it doesn’t change', async () => {
    const both = { ...VIEWS, v_list: view('v_list', { layout: 'list', options: { titleField: 'title' } }) };
    serve(shown(), both, [row(1, 'open')]);
    const router = mount('member');
    await until(() => !!slot('view-board'), 'the board');
    // The same view: no remount (the very same element), only its rows read again.
    const board = slot('table-view');
    serve(shown(), both, [row(1, 'open'), row(2, 'done')]);
    await act(() => router.revalidate());
    await until(() => host.querySelectorAll('[data-slot="board-card"]').length === 2, 'two cards');
    expect(slot('table-view')).toBe(board);
    expect(asked).not.toContain(`GET ${BASE}/views`);
    // Another view of the same table.
    serve(shown({ viewId: 'v_list', layout: 'list' }), both, [row(1, 'open')]);
    await act(() => router.revalidate());
    await until(
        () => host.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-view-id') === 'v_list',
        'the list view',
    );
    expect(slot('view-board')).toBeNull();
});

it('opens the table’s default view with a quiet note when the declared view is gone', async () => {
    serve(shown({ viewId: 'default', fallback: true }), { default: VIEWS.default }, [row(1, 'open')]);
    mount('member');
    await until(() => !!host.querySelector('table'), 'the table');
    expect(slot('plugin-view-fallback')!.textContent).toBe(
        'The view this page was made for is gone, so it shows the items table’s default view.',
    );
    expect(host.querySelector('[role="tab"][aria-selected="true"]')!.getAttribute('data-view-id')).toBe('default');
});

it('tells a member the board isn’t shared with them, with nothing to press', async () => {
    serve({ state: 'not_shared', code: 'plugins.page_view_not_shared', dataset: 'items', layout: 'board' }, VIEWS, []);
    mount('member');
    await until(() => !!host.querySelector('[data-state="not-shared"]'), 'the not-shared state');
    const page = host.querySelector('[data-state="not-shared"]')!;
    expect(page.getAttribute('data-code')).toBe('plugins.page_view_not_shared');
    expect(page.textContent).toContain(
        'This board isn’t shared with you yet. Ask an admin to share it with a Space you’re in.',
    );
    expect(host.querySelector('[data-part="share-dataset"]')).toBeNull();
    expect(asked.some((call) => call.includes('/tables/'))).toBe(false);
});

it('says “view”, not “board”, for any other layout', async () => {
    serve({ state: 'not_shared', code: 'plugins.page_view_not_shared', dataset: 'items', layout: 'list' }, VIEWS, []);
    mount('member');
    await until(() => !!host.querySelector('[data-state="not-shared"]'), 'the not-shared state');
    expect(host.querySelector('[data-state="not-shared"]')!.textContent).toContain(
        'This view isn’t shared with you yet. Ask an admin to share it with a Space you’re in.',
    );
    act(() => root.unmount());
    root = createRoot(host);

    serve(shown({ viewId: 'default', fallback: true, layout: 'table', unshared: true }), { default: VIEWS.default }, [
        row(1, 'open'),
    ]);
    mount('admin');
    await until(() => !!host.querySelector('table'), 'the table');
    expect(slot('plugin-view-unshared')!.textContent).toBe(
        'Members can’t see this view yet. Share its data with a Space so they can.Share with a Space',
    );
});

it('offers an admin the dataset’s sharing, when they can’t read it and when members can’t yet', async () => {
    serve(
        {
            state: 'not_shared',
            code: 'plugins.page_view_not_shared',
            dataset: 'items',
            layout: 'board',
            datasetId: 'd1',
        },
        VIEWS,
        [],
    );
    const router = mount('admin');
    await until(() => !!host.querySelector('[data-part="share-dataset"]'), 'the share button');
    expect(host.querySelector('[data-part="share-dataset"]')!.getAttribute('href')).toBe('/data/datasets/d1');
    expect(host.querySelector('[data-part="share-dataset"]')!.textContent).toBe('Share with a Space');
    act(() => root.unmount());
    root = createRoot(host);

    serve(shown({ unshared: true }), VIEWS, [row(1, 'open')]);
    const next = mount('admin');
    await until(() => !!slot('view-board'), 'the board');
    expect(slot('plugin-view-unshared')!.textContent).toContain(
        'Members can’t see this board yet. Share its data with a Space so they can.',
    );
    act(() => (slot('plugin-view-unshared')!.querySelector('a') as HTMLElement).click());
    await until(() => next.state.location.pathname === '/data/datasets/d1', 'the dataset page');
    expect(router).toBeDefined();
});

it('shows a page whose reference is bad as invalid, without asking the server', async () => {
    serve(shown(), VIEWS, []);
    const workspace = entry([{ path: '/board', title: 'Board', problem: 'plugins.page_view_undeclared' }]);
    const shell = {
        state: { settings: {} },
        workspace: {
            plugins: [workspace],
            dots: [],
            spaces: [],
            user: { id: 'bob', role: 'member' },
            flags: { on: ['dataset-views'] },
        },
    } as unknown as Shell;
    const router = createMemoryRouter([{ path: 'plugins/:pluginId/*', element: <PluginFrame /> }], {
        initialEntries: ['/plugins/example/board'],
    });
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
    await until(() => !!host.querySelector('[data-state="unavailable"]'), 'the invalid page');
    expect(host.querySelector('[data-state="unavailable"]')!.getAttribute('data-code')).toBe(
        'plugins.page_view_undeclared',
    );
    expect(host.textContent).toContain('Example plugin describes this page in a way this workspace can’t show.');
    expect(asked).toEqual([]);
});

it('keeps the plugin’s frame at the page’s address while dataset views are off, and on any other path', async () => {
    serve(shown(), VIEWS, []);
    mount('member', '/plugins/example/board', []);
    await until(() => asked.some((call) => call.includes('/launch')), 'the launch');
    expect(asked.some((call) => call.includes('/page-view'))).toBe(false);
    act(() => root.unmount());
    root = createRoot(host);
    serve(shown(), VIEWS, []);
    mount('member', '/plugins/example/settings');
    await until(() => asked.some((call) => call.includes('/launch')), 'the launch');
    expect(asked.some((call) => call.includes('/page-view'))).toBe(false);
});

it('says it all in the pseudo-locale', async () => {
    const appI18n = getI18n();
    onTestFinished(() => setI18n(appI18n));
    const locales = join(import.meta.dirname, '../../i18n/locales/en-US');
    const pseudo = (ns: string) =>
        pseudoDictionary(JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Dictionary);
    const i18n = createReactI18n({
        locale: 'en-XA',
        resources: {
            'en-XA': { 'plugins.frame': pseudo('plugins.frame'), 'dataspace.views': pseudo('dataspace.views') },
        },
        namespaces: ['plugins.frame', 'dataspace.views'],
    });
    const wrap = (node: ReactNode) => <I18nextProvider i18n={i18n}>{node}</I18nextProvider>;
    serve(
        {
            state: 'not_shared',
            code: 'plugins.page_view_not_shared',
            dataset: 'items',
            layout: 'board',
            datasetId: 'd1',
        },
        VIEWS,
        [],
    );
    mount('admin', undefined, undefined, wrap);
    await until(() => !!host.querySelector('[data-part="share-dataset"]'), 'the share button');
    const english = JSON.parse(readFileSync(join(locales, 'plugins.frame.json'), 'utf8')) as {
        page: Record<string, string>;
    };
    const said = host.querySelector('[data-state="not-shared"]')!.textContent!;
    expect(said).not.toContain('isn’t shared with you yet');
    expect(said).not.toContain(english.page['not-shared_board']);
    expect(said).toContain('Board');
    expect(host.querySelector('[data-part="share-dataset"]')!.textContent).not.toBe(english.page.share);
    act(() => root.unmount());
    root = createRoot(host);

    serve(shown({ viewId: 'default', fallback: true, layout: 'table', unshared: true }), { default: VIEWS.default }, [
        row(1, 'open'),
    ]);
    mount('admin', undefined, undefined, wrap);
    await until(() => !!host.querySelector('table'), 'the table');
    expect(slot('plugin-view-fallback')!.textContent).not.toContain('The view this page was made for');
    expect(slot('plugin-view-fallback')!.textContent).toContain('items');
    expect(slot('plugin-view-unshared')!.textContent).not.toContain('Members can’t see');
});

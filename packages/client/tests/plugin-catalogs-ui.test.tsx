// @vitest-environment jsdom
// The Plugins page's catalogs (socio-7): Discover's source labels and the
// admin's Catalogs tab (state, refresh, add with a token, remove, reorder,
// the closed state).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { activeLocale, setActiveLocale } from '@socio/shared/locale';
import type { State, User, WorkspaceState } from '@socio/shared/types';

import { catalogSecretName } from '../src/modules/plugins/CatalogsSection';
import type { CatalogRow, CatalogsList, CatalogStateRow, PluginList } from '../src/modules/plugins/plugin-rows';
import { PluginsPage } from '../src/modules/plugins/PluginsPage';
import { ShellContext, type Shell } from '../src/shell/shell-context';

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const admin: User = { id: 'u-ada', name: 'Ada Admin', role: 'admin' };
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 20, 12);

const entry = (id: string, source?: CatalogRow['source']): CatalogRow => ({
    id,
    name: id[0]!.toUpperCase() + id.slice(1),
    version: '1.0.0',
    author: 'Example Co',
    description: `${id} for the team.`,
    display: 'embed',
    mode: 'service',
    audience: 'admins',
    permissions: [],
    icon: '',
    installed: false,
    ...(source ? { source } : {}),
});

const pinned = (patch: Partial<CatalogStateRow> = {}): CatalogStateRow => ({
    id: 'env-1',
    kind: 'url',
    pinned: true,
    position: 1,
    label: 'catalog.example.com',
    state: 'ok',
    fetchedAt: NOW,
    lastGoodAt: NOW,
    authenticated: false,
    entries: 4,
    problems: [],
    ...patch,
});

const added = (id: string, label: string, patch: Partial<CatalogStateRow> = {}): CatalogStateRow => ({
    id,
    kind: 'url',
    pinned: false,
    position: 2,
    label,
    state: 'ok',
    fetchedAt: NOW,
    authenticated: false,
    entries: 1,
    problems: [],
    addedBy: 'u-ada',
    addedAt: NOW - HOUR,
    ...patch,
});

let host: HTMLDivElement;
let root: Root;
let list: PluginList;
let catalogs: CatalogsList;
let requests: { path: string; method: string; body?: unknown }[];
/** Set: what the next POST /api/plugins/catalogs answers instead of adding. */
let refuseAdd: { status: number; body: unknown } | undefined;
/** The workspace's Socio Secrets by name: an add with a token refuses a taken name, as the server does. */
let secretNames: Set<string>;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    requests = [];
    refuseAdd = undefined;
    secretNames = new Set(['CATALOG_SHARED_EXAMPLE_COM_TOKEN']);
    list = { catalog: [], installed: [] };
    catalogs = {
        catalogs: [
            pinned(),
            added('cat_a', 'a.example.com', { position: 2 }),
            added('cat_b', 'b.example.com', { position: 3 }),
        ],
        adding: { allowed: true },
    };
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        requests.push({ path: url.pathname, method, ...(body ? { body } : {}) });
        const reply = (value: unknown, status = 200) =>
            new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
        if (url.pathname === '/api/plugins' && method === 'GET') {
            return reply(list);
        }
        if (url.pathname === '/api/plugins/catalogs' && method === 'GET') {
            return reply(catalogs);
        }
        if (url.pathname === '/api/plugins/catalogs/refresh' && method === 'POST') {
            catalogs = {
                ...catalogs,
                catalogs: catalogs.catalogs.map((item) => ({ ...item, fetchedAt: NOW + HOUR })),
            };
            return reply(catalogs);
        }
        if (url.pathname === '/api/plugins/catalogs/order' && method === 'PUT') {
            const ids = (body as { ids: string[] }).ids;
            const head = catalogs.catalogs.filter((item) => item.pinned);
            const rest = ids.map((id) => catalogs.catalogs.find((item) => item.id === id)!);
            catalogs = {
                ...catalogs,
                catalogs: [...head, ...rest].map((item, index) => ({ ...item, position: index + 1 })),
            };
            return reply(catalogs);
        }
        if (url.pathname === '/api/plugins/catalogs' && method === 'POST') {
            if (refuseAdd) {
                return reply(refuseAdd.body, refuseAdd.status);
            }
            const { url: address, secretName, token } = body as { url: string; secretName?: string; token?: string };
            if (token && secretName && secretNames.has(secretName)) {
                return reply(
                    {
                        error: `A Socio Secret named ${secretName} already exists; choose another name, or leave the token out to use that secret.`,
                        code: 'plugins.catalog_secret_exists',
                        params: { name: secretName },
                    },
                    409,
                );
            }
            if (token && secretName) {
                secretNames.add(secretName);
            }
            const made = added(`cat_new_${catalogs.catalogs.length}`, new URL(address).host, {
                position: catalogs.catalogs.length + 1,
                ...(secretName ? { authenticated: true, secretName } : {}),
            });
            catalogs = { ...catalogs, catalogs: [...catalogs.catalogs, made] };
            return reply({ catalog: made, ...catalogs });
        }
        const removing = url.pathname.match(/^\/api\/plugins\/catalogs\/([^/]+)$/);
        if (removing && method === 'DELETE') {
            catalogs = { ...catalogs, catalogs: catalogs.catalogs.filter((item) => item.id !== removing[1]) };
            return reply(catalogs);
        }
        return reply({ error: 'Not here.' }, 404);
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
});

async function until(check: () => boolean, what: string) {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline;) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}

function open(entryPath: string) {
    const shell = {
        state: { settings: { name: 'Socio' } } as unknown as State,
        workspace: { user: admin, spaces: [], dots: [], conversations: [], calls: [] } as unknown as WorkspaceState,
        admin: true,
        configured: true,
        refresh: async () => undefined,
    } as unknown as Shell;
    const router = createMemoryRouter([{ path: '/plugins', Component: PluginsPage }], {
        initialEntries: [entryPath],
    });
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
}

const all = (name: string) => [...document.querySelectorAll<HTMLElement>(`[data-slot="${name}"]`)];
const slot = (name: string, scope: ParentNode = document) => scope.querySelector<HTMLElement>(`[data-slot="${name}"]`);
const part = (name: string, scope: ParentNode = document) => scope.querySelector<HTMLElement>(`[data-part="${name}"]`);
const button = (label: string, scope: ParentNode = document) =>
    [...scope.querySelectorAll('button')].find((b) => b.textContent === label || b.ariaLabel === label);
const type = (input: HTMLInputElement, value: string) =>
    act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
const items = () => all('plugin-catalog-item');
const labels = () => items().map((item) => part('plugin-catalog-label', item)?.textContent);

it('shows each entry’s source on Discover only when several catalogs offer entries', async () => {
    list = {
        catalog: [
            entry('notes', { catalogId: 'env-1', kind: 'bundled', label: 'notes' }),
            entry('forms', { catalogId: 'env-2', kind: 'file', label: 'team.json' }),
            entry('maps', { catalogId: 'cat_a', kind: 'url', label: 'catalog.example.com' }),
        ],
        installed: [],
    };
    open('/plugins');
    await until(() => all('plugin-catalog-card').length === 3, 'the catalog');
    const sources = () =>
        Object.fromEntries(
            all('plugin-catalog-card').map((card) => [
                card.querySelector('h3')?.textContent,
                slot('plugin-catalog-source', card)?.textContent ?? null,
            ]),
        );
    expect(sources()).toEqual({ Notes: 'Built in', Forms: 'team.json', Maps: 'catalog.example.com' });
    expect(slot('plugin-catalog-source')?.title).toBe('Listed in team.json');

    // One catalog: no labels.
    act(() => root.unmount());
    root = createRoot(host);
    list = {
        catalog: [
            entry('forms', { catalogId: 'env-1', kind: 'file', label: 'team.json' }),
            entry('maps', { catalogId: 'env-1', kind: 'file', label: 'team.json' }),
        ],
        installed: [],
    };
    open('/plugins');
    await until(() => all('plugin-catalog-card').length === 2, 'the single catalog');
    expect(all('plugin-catalog-source')).toEqual([]);
});

it('lists the catalogs in order with their states, and no Remove or moves on a pinned one', async () => {
    catalogs.catalogs = [
        pinned({
            problems: [
                {
                    catalog: 'catalog.example.com',
                    entry: 3,
                    id: 'old',
                    kind: 'needs_socio',
                    minSocio: '9.0.0',
                    reason: 'needs 9.0.0',
                },
                {
                    catalog: 'catalog.example.com',
                    entry: 1,
                    id: 'maps',
                    kind: 'approval',
                    reason: 'Approved update 1 (maps) is ignored.',
                },
            ],
        }),
        added('cat_a', 'a.example.com', {
            position: 2,
            state: 'stale',
            lastGoodAt: NOW - 5 * HOUR,
            code: 'http_status',
            reason: 'a.example.com answered HTTP 503.',
            problems: [
                {
                    catalog: 'a.example.com',
                    entry: 1,
                    id: 'maps',
                    kind: 'duplicate',
                    offeredFrom: 'catalog.example.com',
                    reason: 'also listed',
                },
            ],
        }),
        added('cat_b', 'b.example.com', {
            position: 3,
            state: 'failed',
            code: 'unreachable',
            reason: 'fetch failed',
            entries: 0,
        }),
        added('cat_c', 'c.example.com', {
            position: 4,
            state: 'refused',
            code: 'source_refused',
            reason: 'not listed',
            entries: 0,
        }),
        added('cat_d', 'd.example.com', { position: 5, state: 'pending', entries: 0, fetchedAt: undefined }),
    ];
    open('/plugins?tab=catalogs');
    await until(() => items().length === 5, 'the catalogs');
    expect(labels()).toEqual([
        'catalog.example.com',
        'a.example.com',
        'b.example.com',
        'c.example.com',
        'd.example.com',
    ]);
    expect(items().map((item) => part('plugin-catalog-state', item)?.textContent)).toEqual([
        'OK',
        'Last good copy',
        'Failed',
        'Not offered',
        'Not fetched yet',
    ]);
    const [first, stale, failed, refused] = items();
    expect(part('plugin-catalog-pinned', first!)?.textContent).toBe('Can’t be removed here');
    expect(part('plugin-catalog-remove-button', first!)).toBeNull();
    expect(button('Move catalog.example.com up', first!)).toBeUndefined();
    expect(part('plugin-catalog-entries', first!)?.textContent).toBe('4 extensions');
    expect(part('plugin-catalog-problems', first!)?.textContent).toMatch(/old needs Socio 9\.0\.0/);
    // An ignored approval (socio-146) reads as one, not as an unreadable entry.
    expect(part('plugin-catalog-problems', first!)?.textContent).toMatch(
        /catalog\.example\.com: Approved update 1 \(maps\) is ignored\./,
    );
    expect(part('plugin-catalog-reason', stale!)?.textContent).toMatch(/last good copy from .*2026/);
    expect(part('plugin-catalog-reason', stale!)?.textContent).toMatch(/answered with an error.*HTTP 503/);
    expect(part('plugin-catalog-problems', stale!)?.textContent).toMatch(
        /maps is also listed in catalog\.example\.com, which comes first/,
    );
    expect(part('plugin-catalog-reason', failed!)?.textContent).toMatch(/couldn’t be reached/);
    expect(part('plugin-catalog-reason', refused!)?.textContent).toMatch(
        /This address isn’t allowed for catalogs on this instance/,
    );
    expect(part('plugin-catalog-reason', refused!)?.textContent).not.toMatch(/PLUGIN_CATALOG/);
    expect(part('plugin-catalog-remove-button', stale!)).not.toBeNull();
    // The skipped-entries box of Discover isn't repeated here.
    expect(slot('plugin-catalog-problems')).toBeNull();
});

it('refreshes every catalog', async () => {
    open('/plugins?tab=catalogs');
    await until(() => items().length === 3, 'the catalogs');
    act(() => part('plugin-catalogs-refresh')!.click());
    await until(() => requests.some((r) => r.path === '/api/plugins/catalogs/refresh'), 'the refresh');
    expect(requests.find((r) => r.path === '/api/plugins/catalogs/refresh')?.method).toBe('POST');
    // The offers are read again after it.
    await until(() => requests.filter((r) => r.path === '/api/plugins').length >= 2, 'the offers again');
});

it('moves an admin catalog with the arrows, sending the new order', async () => {
    open('/plugins?tab=catalogs');
    await until(() => items().length === 3, 'the catalogs');
    expect(button('Move a.example.com up')?.disabled).toBe(true);
    expect(button('Move b.example.com down')?.disabled).toBe(true);
    act(() => button('Move b.example.com up')!.click());
    await until(() => labels()[1] === 'b.example.com', 'the new order');
    expect(requests.find((r) => r.path === '/api/plugins/catalogs/order')).toEqual({
        path: '/api/plugins/catalogs/order',
        method: 'PUT',
        body: { ids: ['cat_b', 'cat_a'] },
    });
    expect(labels()).toEqual(['catalog.example.com', 'b.example.com', 'a.example.com']);
});

it('removes an admin catalog only after confirming', async () => {
    open('/plugins?tab=catalogs');
    await until(() => items().length === 3, 'the catalogs');
    act(() => button('Remove a.example.com')!.click());
    await until(() => !!slot('plugin-catalog-remove'), 'the confirmation');
    expect(requests.some((r) => r.method === 'DELETE')).toBe(false);
    act(() => slot('plugin-catalog-remove-confirm')!.click());
    await until(() => items().length === 2, 'the catalog removed');
    expect(requests.find((r) => r.method === 'DELETE')?.path).toBe('/api/plugins/catalogs/cat_a');
});

it('adds a catalog and its token in one request, the token saved as a Socio Secret', async () => {
    open('/plugins?tab=catalogs');
    await until(() => !!slot('plugin-catalog-add'), 'the add form');
    type(part('plugin-catalog-add-url') as HTMLInputElement, 'https://private.example.com/catalog.json');
    act(() => part('plugin-catalog-add-needs-token')!.click());
    await until(() => !!part('plugin-catalog-add-token'), 'the token field');
    expect((part('plugin-catalog-add-secret-name') as HTMLInputElement).value).toBe(
        'CATALOG_PRIVATE_EXAMPLE_COM_TOKEN',
    );
    type(part('plugin-catalog-add-token') as HTMLInputElement, 'fake-token-value');
    act(() => part('plugin-catalog-add-submit')!.click());
    await until(() => labels().includes('private.example.com'), 'the new catalog listed');
    // One write: the page never creates the secret or refreshes on its own.
    expect(requests.filter((r) => r.method !== 'GET').map((r) => r.path)).toEqual(['/api/plugins/catalogs']);
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({
        url: 'https://private.example.com/catalog.json',
        secretName: 'CATALOG_PRIVATE_EXAMPLE_COM_TOKEN',
        token: 'fake-token-value',
        secretDescription: 'Token for the extension catalog private.example.com',
    });
    // Never shown again: the form is cleared.
    expect((part('plugin-catalog-add-url') as HTMLInputElement).value).toBe('');
    expect(part('plugin-catalog-add-token')).toBeNull();
    expect(document.body.innerHTML).not.toContain('fake-token-value');
    expect(slot('plugin-catalog-add-problem')).toBeNull();
});

it('suggests another secret name for a second catalog on the same host', async () => {
    catalogs.catalogs = [
        pinned(),
        added('cat_a', 'private.example.com', { authenticated: true, secretName: 'CATALOG_PRIVATE_EXAMPLE_COM_TOKEN' }),
    ];
    open('/plugins?tab=catalogs');
    await until(() => !!slot('plugin-catalog-add'), 'the add form');
    type(part('plugin-catalog-add-url') as HTMLInputElement, 'https://private.example.com/other.json');
    act(() => part('plugin-catalog-add-needs-token')!.click());
    await until(() => !!part('plugin-catalog-add-token'), 'the token field');
    expect((part('plugin-catalog-add-secret-name') as HTMLInputElement).value).toBe(
        'CATALOG_PRIVATE_EXAMPLE_COM_2_TOKEN',
    );
});

it('says a taken secret name is taken, keeps the token, and adds once the name is changed', async () => {
    open('/plugins?tab=catalogs');
    await until(() => !!slot('plugin-catalog-add'), 'the add form');
    type(part('plugin-catalog-add-url') as HTMLInputElement, 'https://shared.example.com/catalog.json');
    act(() => part('plugin-catalog-add-needs-token')!.click());
    await until(() => !!part('plugin-catalog-add-token'), 'the token field');
    // A secret of that name exists for something else: the page can't know, the server says so.
    type(part('plugin-catalog-add-token') as HTMLInputElement, 'fake-token-value');
    act(() => part('plugin-catalog-add-submit')!.click());
    await until(() => !!slot('plugin-catalog-add-problem'), 'the refusal');
    expect(slot('plugin-catalog-add-problem')?.textContent).toBe(
        'A Socio Secret named CATALOG_SHARED_EXAMPLE_COM_TOKEN already exists. Choose another name for this token.',
    );
    expect(part('plugin-catalog-add-secret-name')?.getAttribute('aria-invalid')).toBe('true');
    expect(labels()).not.toContain('shared.example.com');
    // The token stays in its masked field: a new name is enough.
    expect((part('plugin-catalog-add-token') as HTMLInputElement).value).toBe('fake-token-value');
    type(part('plugin-catalog-add-secret-name') as HTMLInputElement, 'CATALOG_SHARED_TEAM_TOKEN');
    act(() => part('plugin-catalog-add-submit')!.click());
    await until(() => labels().includes('shared.example.com'), 'the catalog added');
    expect(
        requests.filter((r) => r.method === 'POST').map((r) => (r.body as { secretName: string }).secretName),
    ).toEqual(['CATALOG_SHARED_EXAMPLE_COM_TOKEN', 'CATALOG_SHARED_TEAM_TOKEN']);
});

it('shows an add refused by the allowed sources in plain words with the docs, and stores no token', async () => {
    refuseAdd = {
        status: 403,
        body: {
            error: 'PLUGIN_CATALOG_SOURCES doesn’t list other.example.com, so it can’t be added.',
            code: 'plugins.catalog_source_refused',
            params: { host: 'other.example.com', setting: 'PLUGIN_CATALOG_SOURCES' },
        },
    };
    open('/plugins?tab=catalogs');
    await until(() => !!slot('plugin-catalog-add'), 'the add form');
    type(part('plugin-catalog-add-url') as HTMLInputElement, 'https://other.example.com/c.json');
    act(() => part('plugin-catalog-add-needs-token')!.click());
    await until(() => !!part('plugin-catalog-add-token'), 'the token field');
    type(part('plugin-catalog-add-token') as HTMLInputElement, 'fake-token-value');
    act(() => part('plugin-catalog-add-submit')!.click());
    await until(() => !!slot('plugin-catalog-add-problem'), 'the refusal');
    expect(slot('plugin-catalog-add-problem')?.textContent).toBe(
        'This address isn’t allowed for catalogs on this instance. About catalogs',
    );
    expect(part('plugin-catalogs-docs')?.getAttribute('href')).toBe('/docs/admin/plugins#catalogs');
    expect(requests.filter((r) => r.method === 'POST')).toHaveLength(1);
});

it('says in one line why admins can’t add catalogs, instead of the form', async () => {
    catalogs = {
        catalogs: [pinned()],
        adding: {
            allowed: false,
            code: 'plugins.catalog_sources_unset',
            params: { setting: 'PLUGIN_CATALOG_SOURCES' },
        },
    };
    open('/plugins?tab=catalogs');
    await until(() => !!slot('plugin-catalogs-closed'), 'the closed state');
    expect(slot('plugin-catalogs-closed')?.textContent).toBe(
        'Adding catalogs isn’t enabled on this instance. About catalogs',
    );
    expect(part('plugin-catalogs-docs', slot('plugin-catalogs-closed')!)?.getAttribute('href')).toBe(
        '/docs/admin/plugins#catalogs',
    );
    expect(slot('plugin-catalog-add')).toBeNull();
});

it('names a catalog’s secret from its host', () => {
    expect(catalogSecretName('https://catalog.example.com/c.json')).toBe('CATALOG_CATALOG_EXAMPLE_COM_TOKEN');
    expect(catalogSecretName('not a url')).toBe('CATALOG_TOKEN');
    expect(catalogSecretName(`https://${'a'.repeat(80)}.example.com/`).length).toBeLessThanOrEqual(64);
    const taken = new Set(['CATALOG_CATALOG_EXAMPLE_COM_TOKEN', 'CATALOG_CATALOG_EXAMPLE_COM_2_TOKEN']);
    expect(catalogSecretName('https://catalog.example.com/b.json', taken)).toBe('CATALOG_CATALOG_EXAMPLE_COM_3_TOKEN');
});

it('shows a Socio Secrets refusal of the token in the reader’s language, by its code', async () => {
    const locales = join(import.meta.dirname, '../../i18n/locales/en-US');
    const read = (ns: string) => JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Dictionary;
    const i18n = getI18n();
    const before = i18n.language;
    const previousLocale = activeLocale();
    for (const ns of ['plugins', 'plugins.catalog', 'errors.plugins', 'errors.workspace-secrets', 'errors.common']) {
        i18n.addResourceBundle('en-XA', ns, pseudoDictionary(read(ns)), true, true);
    }
    const words = pseudoDictionary(read('errors.workspace-secrets')) as Record<string, string>;
    refuseAdd = {
        status: 409,
        body: { error: 'At most 500 secrets.', code: 'workspace-secrets.limit', params: { max: 500 } },
    };
    try {
        setActiveLocale('en-XA');
        await act(async () => void (await i18n.changeLanguage('en-XA')));
        open('/plugins?tab=catalogs');
        await until(() => !!slot('plugin-catalog-add'), 'the add form');
        type(part('plugin-catalog-add-url') as HTMLInputElement, 'https://private.example.com/catalog.json');
        act(() => part('plugin-catalog-add-needs-token')!.click());
        await until(() => !!part('plugin-catalog-add-token'), 'the token field');
        type(part('plugin-catalog-add-token') as HTMLInputElement, 'fake-token-value');
        act(() => part('plugin-catalog-add-submit')!.click());
        await until(() => !!slot('plugin-catalog-add-problem'), 'the refusal');
        const expected = i18n.t('errors.workspace-secrets:limit', { max: 500 });
        expect(expected).not.toBe('At most 500 secrets.');
        expect(words.limit).toBeTruthy();
        expect(slot('plugin-catalog-add-problem')?.textContent).toBe(expected);
    } finally {
        setActiveLocale(previousLocale);
        await act(async () => void (await i18n.changeLanguage(before)));
    }
});

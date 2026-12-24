// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { activeLocale, setActiveLocale } from '@socio/shared/locale';
import type { PluginJobView } from '@socio/shared/plugins/plugin-jobs';
import type { PluginRollbackReview, PluginUpdateReview } from '@socio/shared/plugins/plugin-update';
import type { State, User, WorkspaceState } from '@socio/shared/types';

import type { PluginJobs } from '../src/modules/plugins/plugin-jobs';
import type { InstalledRow, PluginBackups, PluginList } from '../src/modules/plugins/plugin-rows';
import { PLUGIN_STATUS_POLL_MS } from '../src/modules/plugins/plugin-status';
import PluginManageRoute from '../src/modules/plugins/PluginManage.route';
import { PluginsPage } from '../src/modules/plugins/PluginsPage';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// Radix selects measure themselves.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const admin: User = { id: 'u-ada', name: 'Ada Admin', role: 'admin' };

const planner = (patch: Partial<InstalledRow> = {}): InstalledRow => ({
    id: 'events',
    name: 'Events',
    description: 'Event docs and invoices.',
    author: 'Example Co',
    version: '1.2.0',
    permissions: [],
    icon: '',
    enabled: true,
    display: 'embed',
    replicas: 2,
    running: 2,
    state: 'running',
    origin: 'https://events.apps.example',
    mode: 'service',
    audience: 'admins',
    config: { EDGE_URL: 'https://edge.example' },
    configFields: {
        EDGE_URL: { description: 'Where the edge listens.' },
        EDGE_ENABLED: { description: 'Turns the edge link on.', default: 'false' },
    },
    ...patch,
});

const TYPED: InstalledRow['configFields'] = {
    SYNC: { description: 'Sync on.', type: 'boolean', default: 'false' },
    LIMIT: { description: 'Rows.', type: 'integer', min: 1, max: 100, required: true },
    MODE: { description: 'How.', type: 'enum', options: ['pit', 'oauth'] },
    WHEN: { description: 'When.', type: 'cron' },
    EDGE: { description: 'Edge.', type: 'url' },
    NOTE: { description: 'Free text.' },
};

let host: HTMLDivElement;
let root: Root;
let list: PluginList;
let requests: { path: string; method: string; body?: unknown }[];
let refreshes: number;
/** Set: the next settings save fails with this message. */
let refuseSave: string | undefined;
/** Set: settings saves wait for it before they answer. */
let holdSaves: Promise<void> | undefined;
/** What a service plugin's save answers as the server's wait before it applies (CB-398 follow-up). */
let applyInMs: number;
/** Set: what a settings save answers as the hosts its settings allow (CB-441). */
let saveEgress: InstalledRow['egress'];
/** Set: applies wait for it before they answer. */
let holdApplies: Promise<void> | undefined;
/** Set: the next apply fails with this message. */
let refuseApply: string | undefined;
/** What `/api/plugins/events/backups` answers (CB-458 step 5). */
let backups: PluginBackups | undefined;
/** What `/api/plugins/:id/jobs` answers, by plugin id (socio-157): its jobs, or a status to fail with. */
let jobsBy: Record<string, PluginJobs | number>;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    requests = [];
    refreshes = 0;
    refuseSave = undefined;
    holdSaves = undefined;
    holdApplies = undefined;
    refuseApply = undefined;
    applyInMs = 60_000;
    saveEgress = undefined;
    backups = undefined;
    jobsBy = {};
    list = {
        catalog: [],
        installed: [
            planner(),
            planner({ id: 'calendar', name: 'Calendar', mode: 'bundled', configFields: {} }),
            planner({ id: 'typed', name: 'Typed', config: { NOTE: 'hello' }, configFields: TYPED }),
        ],
    };
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        requests.push({
            path: url.pathname,
            method,
            ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        const reply = (body: unknown, status = 200) =>
            new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
        if (url.pathname === '/api/plugins' && method === 'GET') {
            return reply(list);
        }
        const jobsOf = /^\/api\/plugins\/([^/]+)\/jobs$/.exec(url.pathname);
        if (jobsOf && method === 'GET') {
            const answer = jobsBy[decodeURIComponent(jobsOf[1]!)];
            return typeof answer === 'number'
                ? reply({ error: 'No.', code: 'plugins.not_installed' }, answer)
                : reply(answer ?? { jobs: [] });
        }
        if (url.pathname === '/api/plugins/events/backups' && method === 'GET' && backups) {
            return reply(backups);
        }
        if (url.pathname === '/api/plugins/events/backup' && method === 'POST' && backups) {
            backups = { ...backups, backup: { ...backups.backup, running: true } };
            return reply({ coalesced: false, backup: backups.backup }, 202);
        }
        if (url.pathname === '/api/plugins/events' && method === 'DELETE') {
            list = { ...list, installed: list.installed.filter((row) => row.id !== 'events') };
            return reply({ ok: true, dataKept: true });
        }
        if (url.pathname.endsWith('/config') && method === 'PUT' && holdSaves) {
            await holdSaves;
        }
        if (url.pathname.endsWith('/config') && method === 'PUT' && refuseSave) {
            const error = refuseSave;
            refuseSave = undefined;
            return reply({ error }, 400);
        }
        if (url.pathname.endsWith('/config') && method === 'PUT' && !url.pathname.includes('/calendar/')) {
            return reply({ ok: true, applyInMs, ...(saveEgress ? { egress: saveEgress } : {}) });
        }
        if (url.pathname.endsWith('/apply') && method === 'POST') {
            await holdApplies;
            if (refuseApply) {
                const error = refuseApply;
                refuseApply = undefined;
                return reply({ error }, 503);
            }
            return reply({ ok: true, applied: true });
        }
        return reply({ ok: true });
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

function shell(): Shell {
    return {
        state: { settings: { name: 'Socio' } } as unknown as State,
        workspace: { user: admin, spaces: [], dots: [], conversations: [], calls: [] } as unknown as WorkspaceState,
        admin: true,
        configured: true,
        refresh: async () => {
            refreshes += 1;
        },
    } as unknown as Shell;
}

function open(entry: string) {
    const router = createMemoryRouter(
        [
            { path: '/plugins', Component: PluginsPage },
            { path: '/settings/plugins/:pluginId', Component: PluginManageRoute },
        ],
        { initialEntries: [entry] },
    );
    act(() =>
        root.render(
            <ShellContext.Provider value={shell()}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
    return router;
}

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

it('lists installed plugins as an overview that links to each plugin’s own page (CB-393)', async () => {
    const router = open('/plugins?tab=installed');
    await until(() => !!slot('plugin-installed'), 'the overview');
    const rows = [...document.querySelectorAll('[data-slot="plugin-row"]')];
    expect(rows.map((row) => row.querySelector('[data-slot="plugin-manage-link"]')?.getAttribute('href'))).toEqual([
        '/settings/plugins/events',
        '/settings/plugins/calendar',
        '/settings/plugins/typed',
    ]);
    // No settings, Scale or Uninstall on the overview.
    expect(slot('plugin-settings')).toBeNull();
    expect(button('Uninstall')).toBeUndefined();
    expect(document.body.textContent).not.toMatch(/Scale|replicas for/i);

    act(() => (rows[0]!.querySelector('[data-slot="plugin-manage-link"]') as HTMLAnchorElement).click());
    await until(() => !!slot('plugin-overview'), 'the plugin page');
    expect(router.state.location.pathname).toBe('/settings/plugins/events');
    expect(slot('plugin-page')?.querySelector('h1')?.textContent).toBe('Events');
});

it('lists the catalog once on Discover, installed first and then by name, and narrows it by search', async () => {
    const entry = (id: string, name: string, installed: boolean) => ({
        id,
        name,
        version: '1.0.0',
        author: 'Example Co',
        description: `${name} for the team.`,
        display: 'embed' as const,
        mode: 'service' as const,
        audience: 'admins' as const,
        permissions: [],
        icon: '',
        installed,
    });
    list = {
        catalog: [
            entry('zeta', 'Zeta', false),
            entry('notes', 'notes', false),
            entry('maps', 'Maps', true),
            entry('alpha', 'Alpha', false),
            entry('forms', 'Forms', true),
        ],
        installed: [],
    };
    open('/plugins');
    await until(() => !!slot('plugin-catalog'), 'the catalog');
    const names = () =>
        [...document.querySelectorAll('[data-slot="plugin-catalog-card"] h3')].map((name) => name.textContent);
    // Each entry once: installed ones first, then the rest by name.
    expect(names()).toEqual(['Forms', 'Maps', 'Alpha', 'notes', 'Zeta']);
    expect(slot('plugin-catalog')!.getAttribute('aria-label')).toBe('Extensions this instance offers');
    expect(document.body.textContent).not.toMatch(/Featured categories|Popular|Recently added|Scheduling/);
    const cards = [...document.querySelectorAll('[data-slot="plugin-catalog-card"]')];
    expect(cards.map((card) => card.querySelector('[data-slot="badge"]')?.textContent)).toEqual([
        'Installed',
        'Installed',
        'Not installed',
        'Not installed',
        'Not installed',
    ]);

    const search = document.querySelector<HTMLInputElement>('input[aria-label="Search extensions"]')!;
    type(search, 'ma');
    await until(() => names().length === 1, 'the search');
    expect(names()).toEqual(['Maps']);
    type(search, 'nothing like it');
    await until(() => document.body.textContent!.includes('No extensions match'), 'the empty search');
    expect(slot('plugin-catalog')).toBeNull();
    type(search, '');
    await until(() => names().length === 5, 'the whole catalog');

    const alpha = [...document.querySelectorAll('[data-slot="plugin-catalog-card"]')][2]!;
    act(() => button('Details', alpha)!.click());
    await until(() => document.body.textContent!.includes('Alpha for the team.') && !slot('plugin-catalog'), 'details');
});

it('lists the catalog entries the server skipped, on both tabs, and marks an installed one as kept', async () => {
    list = {
        catalog: [],
        installed: [planner()],
        catalogProblems: [
            {
                catalog: '/run/catalog.json',
                entry: 1,
                id: 'events',
                kind: 'needs_socio',
                minSocio: '0.70.0',
                reason: 'Entry 1 (events) of /run/catalog.json needs Socio 0.70.0 or later; this build is 0.69.0.',
            },
            {
                catalog: '/run/catalog.json',
                entry: 2,
                kind: 'invalid',
                reason: 'Entry 2: /run/catalog.json field futureField is not allowed.',
            },
        ],
    };
    open('/plugins');
    await until(() => !!slot('plugin-catalog-problems'), 'the skipped entries');
    const box = slot('plugin-catalog-problems')!;
    expect(box.querySelector('h2')?.textContent).toBe('2 catalog entries were skipped');
    expect([...box.querySelectorAll('[data-slot="plugin-catalog-problem"]')].map((row) => row.textContent)).toEqual([
        'events needs Socio 0.70.0 or later. Update Socio to offer it.',
        'Entry 2 of /run/catalog.json can’t be read by this version of Socio: Entry 2: /run/catalog.json field futureField is not allowed.',
    ]);
    // The rest of the page still works: the empty catalog says so.
    expect(document.body.textContent).toContain('No extensions in the catalog');

    act(() => root.unmount());
    root = createRoot(host);
    open('/plugins?tab=installed');
    await until(() => !!slot('plugin-installed'), 'the overview');
    expect(slot('plugin-catalog-problems')).not.toBeNull();
    // The installed plugin whose entry was skipped keeps running as installed.
    expect(slot('plugin-row')!.textContent).toContain(
        'its catalog entry was skipped, so it keeps running as installed',
    );
    expect(slot('plugin-row')!.textContent).not.toContain('no longer in the catalog');
});

it('sorts Discover again in the new language when the language changes', async () => {
    const entry = (id: string, name: string) => ({
        id,
        name,
        version: '1.0.0',
        author: 'Example Co',
        description: `${name} for the team.`,
        display: 'embed' as const,
        mode: 'service' as const,
        audience: 'admins' as const,
        permissions: [],
        icon: '',
        installed: false,
    });
    list = { catalog: [entry('nano', 'nano'), entry('name', 'ñame')], installed: [] };
    const i18n = getI18n();
    const before = i18n.language;
    const previousLocale = activeLocale();
    open('/plugins');
    await until(() => !!slot('plugin-catalog'), 'the catalog');
    const names = () =>
        [...document.querySelectorAll('[data-slot="plugin-catalog-card"] h3')].map((name) => name.textContent);
    // English sorts ñ with n; Spanish after it.
    expect(names()).toEqual(['ñame', 'nano']);
    try {
        // The browser's instance drives the active locale (drivesActiveLocale); this test's doesn't.
        setActiveLocale('es-419');
        await act(async () => void (await i18n.changeLanguage('es-419')));
        await until(() => names()[0] === 'nano', 'the Spanish order');
        expect(names()).toEqual(['nano', 'ñame']);
    } finally {
        setActiveLocale(previousLocale);
        await act(async () => void (await i18n.changeLanguage(before)));
    }
});

it('opens a plugin’s page from its path, with settings and no replica control (CB-393, CB-394, CB-396)', async () => {
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-settings'), 'the settings');
    const settings = slot('plugin-settings')!;
    const labels = [...settings.querySelectorAll('label')].map((label) => label.textContent);
    expect(labels).toEqual(['EDGE_URL', 'EDGE_ENABLED']);
    // Each field is labelled and described.
    const edge = settings.querySelector<HTMLInputElement>('input')!;
    expect(edge.value).toBe('https://edge.example');
    expect(document.getElementById(edge.getAttribute('aria-describedby')!)?.textContent).toContain(
        'Where the edge listens.',
    );
    expect(document.body.textContent).toContain('Default: false');
    expect(document.body.textContent).not.toMatch(/Scale|Fewer replicas|More replicas/);
    expect(document.querySelector('input[name="replicas"]')).toBeNull();
    // Settings, its datasets (CB-451), then the danger zone, and Uninstall only there.
    const regions = [...document.querySelectorAll('[role="region"]')].map((region) => region.getAttribute('data-slot'));
    expect(regions).toEqual([
        'plugin-overview',
        'plugin-access',
        'plugin-settings-card',
        'plugin-datasets-card',
        'plugin-jobs',
        'plugin-danger-zone',
    ]);
    expect(button('Uninstall…', slot('plugin-settings-card')!)).toBeUndefined();
    expect(button('Uninstall…', slot('plugin-danger-zone')!)).toBeDefined();

    // Saved as it changes: leaving the field saves it at once.
    type(edge, '  https://edge.lab  ');
    act(() => edge.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    await until(() => requests.some((r) => r.method === 'PUT'), 'the save');
    expect(requests.find((r) => r.method === 'PUT')).toEqual({
        path: '/api/plugins/events/config',
        method: 'PUT',
        body: { config: { EDGE_URL: 'https://edge.lab' } },
    });
});

it('says so for a plugin that is not installed', async () => {
    open('/settings/plugins/nope');
    await until(() => !!slot('plugin-missing'), 'the missing note');
    expect(slot('plugin-page')?.querySelector('h1')?.textContent).toBe('Extension not installed');
    expect(slot('plugin-back')?.getAttribute('href')).toBe('/plugins?tab=installed');
});

it('uninstalls only after the plugin’s name is typed exactly, then goes back to the overview (CB-397)', async () => {
    const router = open('/settings/plugins/events');
    await until(() => !!slot('plugin-danger-zone'), 'the danger zone');
    const zone = slot('plugin-danger-zone')!;
    expect(button('Uninstall…', zone)!.className).toContain('destructive');
    act(() => button('Uninstall…', zone)!.click());
    await until(() => !!slot('plugin-uninstall'), 'the dialog');
    const dialog = slot('plugin-uninstall')!;
    const confirm = button('Uninstall', dialog)!;
    expect(confirm.disabled).toBe(true);
    const field = dialog.querySelector<HTMLInputElement>('input[aria-label="Extension name"]')!;
    type(field, 'lab events');
    expect(confirm.disabled).toBe(true);
    expect(slot('uninstall-name-mismatch', dialog)).not.toBeNull();
    // Enter with the wrong name does nothing.
    act(() => field.form!.requestSubmit());
    expect(requests.some((r) => r.method === 'DELETE')).toBe(false);

    type(field, 'Events');
    expect(confirm.disabled).toBe(false);
    await act(async () => confirm.click());
    await until(() => router.state.location.pathname === '/plugins', 'the overview');
    expect(router.state.location.search).toBe('?tab=installed');
    expect(requests.filter((r) => r.method === 'DELETE')).toEqual([{ path: '/api/plugins/events', method: 'DELETE' }]);
    expect(refreshes).toBe(1);
});

it('keeps the plugin when the dialog is closed without confirming', async () => {
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-danger-zone'), 'the danger zone');
    act(() => button('Uninstall…')!.click());
    await until(() => !!slot('plugin-uninstall'), 'the dialog');
    act(() => button('Keep it', slot('plugin-uninstall')!)!.click());
    await until(() => !slot('plugin-uninstall'), 'the dialog to close');
    expect(requests.some((r) => r.method === 'DELETE')).toBe(false);
});

const puts = () => requests.filter((r) => r.method === 'PUT').map((r) => (r.body as { config: unknown }).config);
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const status = () => slot('save-status')?.dataset.status;
const key = (init: KeyboardEventInit, target: EventTarget = document.body) =>
    act(() => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })));
const setting = (key: string) =>
    document.querySelector<HTMLElement>(`[data-slot="plugin-setting"][data-key="${key}"]`)!;
const blur = (element: HTMLElement) => act(() => element.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
const choose = (select: HTMLSelectElement, value: string) =>
    act(() => {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });

it('renders each setting by its type and checks it before saving (CB-395)', async () => {
    open('/settings/plugins/typed');
    await until(() => !!slot('plugin-settings'), 'the settings');
    expect(
        [...document.querySelectorAll<HTMLElement>('[data-slot="plugin-setting"]')].map((el) => el.dataset.type),
    ).toEqual(['boolean', 'integer', 'enum', 'cron', 'url', 'string']);
    const sync = setting('SYNC').querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(sync.getAttribute('aria-checked')).toBe('false');
    const limit = setting('LIMIT').querySelector('input')!;
    // Text with a numeric keyboard: half-typed input stays as typed, for the check.
    expect(limit.type).toBe('text');
    expect(limit.inputMode).toBe('numeric');
    expect(limit.getAttribute('aria-required')).toBe('true');
    expect(setting('LIMIT').textContent).toContain('Required.');
    const mode = setting('MODE').querySelector('select')!;
    expect([...mode.options].map((option) => option.value)).toEqual(['', 'pit', 'oauth']);
    const when = setting('WHEN').querySelector('input')!;
    const edge = setting('EDGE').querySelector('input')!;

    // An unset required setting says so as the page opens.
    expect(setting('LIMIT').textContent).toContain('This setting is required.');
    // Errors show once a field is left.
    type(limit, '1e');
    blur(limit);
    expect(setting('LIMIT').textContent).toContain('Enter a whole number.');
    type(limit, '0');
    blur(limit);
    expect(setting('LIMIT').querySelector('[data-slot="plugin-setting-error"]')?.textContent).toBe(
        'Use a number from 1 to 100.',
    );
    expect(limit.getAttribute('aria-invalid')).toBe('true');
    type(when, 'nightly');
    blur(when);
    expect(setting('WHEN').textContent).toMatch(/Enter a cron expression/);
    type(edge, 'edge.example');
    blur(edge);
    expect(setting('EDGE').textContent).toMatch(/http or https/);

    // Nothing invalid was sent; an empty required one shows its error too.
    type(limit, '');
    blur(limit);
    expect(setting('LIMIT').textContent).toContain('This setting is required.');
    await settled();
    expect(requests.some((r) => r.method === 'PUT')).toBe(false);

    // Each valid change saves; the invalid ones keep their saved value.
    act(() => sync.click());
    expect(sync.getAttribute('aria-checked')).toBe('true');
    await until(() => puts().length === 1, 'the switch’s save');
    expect(puts()[0]).toEqual({ NOTE: 'hello', SYNC: 'true' });
    type(limit, '25');
    type(when, '0 9 * * 1-5');
    type(edge, 'https://edge.example');
    blur(edge);
    await until(() => puts().length === 2, 'the typed save');
    choose(mode, 'oauth');
    await until(() => puts().length === 3, 'the list’s save');
    expect(document.querySelectorAll('[data-slot="plugin-setting-error"]')).toHaveLength(0);
    expect(puts()[2]).toEqual({
        NOTE: 'hello',
        SYNC: 'true',
        LIMIT: '25',
        WHEN: '0 9 * * 1-5',
        EDGE: 'https://edge.example',
        MODE: 'oauth',
    });
});

it('shows a saved value that no longer fits its type, with its error, at once (CB-395 review)', async () => {
    list = {
        catalog: [],
        installed: [
            planner({
                id: 'typed',
                name: 'Typed',
                config: { MODE: 'basic', LIMIT: '5' },
                configFields: TYPED,
            }),
        ],
    };
    open('/settings/plugins/typed');
    await until(() => !!slot('plugin-settings'), 'the settings');
    const mode = setting('MODE').querySelector('select')!;
    expect(mode.value).toBe('basic');
    expect(mode.selectedOptions[0]?.textContent).toBe('basic (not a choice)');
    expect(setting('MODE').querySelector('[data-slot="plugin-setting-error"]')?.textContent).toBe(
        'Choose one of: pit, oauth.',
    );
    expect(setting('LIMIT').querySelector('[data-slot="plugin-setting-error"]')).toBeNull();
    choose(mode, 'pit');
    await until(() => puts().length === 1, 'the save');
    expect(puts()[0]).toEqual({ MODE: 'pit', LIMIT: '5' });
});

it('saves typing once it rests, says Saved, and shows a refused save’s reason (CB-398)', async () => {
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-settings'), 'the settings');
    expect(button('Save settings')).toBeUndefined();
    const edge = setting('EDGE_URL').querySelector('input')!;
    type(edge, 'https://edge.one');
    type(edge, 'https://edge.two');
    await settled();
    expect(puts()).toEqual([]);
    // One save for the burst, after the pause.
    await until(() => puts().length === 1, 'the debounced save');
    expect(puts()).toEqual([{ EDGE_URL: 'https://edge.two' }]);
    await until(() => status() === 'saved', 'Saved');
    expect(slot('save-status')!.textContent).toBe('Saved');

    refuseSave = 'EDGE_URL: Enter a full http or https address.';
    type(edge, 'https://edge.three');
    blur(edge);
    await until(() => !!host.querySelector('[role="alert"]'), 'the error');
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('EDGE_URL: Enter a full http or https address.');
    expect(status()).toBe('idle');
});

it('undoes and redoes this page’s saves with buttons and the keyboard (CB-398)', async () => {
    open('/settings/plugins/typed');
    await until(() => !!slot('plugin-settings'), 'the settings');
    const undo = button('Undo')!;
    const redo = button('Redo')!;
    expect(undo.disabled).toBe(true);
    expect(redo.disabled).toBe(true);
    const sync = setting('SYNC').querySelector<HTMLButtonElement>('[role="switch"]')!;
    const note = setting('NOTE').querySelector('input')!;
    act(() => sync.click());
    await until(() => puts().length === 1, 'the first save');
    type(note, 'second');
    blur(note);
    await until(() => puts().length === 2, 'the second save');
    expect(undo.disabled).toBe(false);

    // Undo saves the step before, and shows it.
    act(() => undo.click());
    await until(() => puts().length === 3, 'the undo');
    expect(puts()[2]).toEqual({ NOTE: 'hello', SYNC: 'true' });
    expect(note.value).toBe('hello');
    expect(redo.disabled).toBe(false);
    // Ctrl+Z, then Ctrl+Shift+Z and Ctrl+Y (⌘ works as Ctrl).
    key({ key: 'z', ctrlKey: true });
    await until(() => puts().length === 4, 'Ctrl+Z');
    expect(puts()[3]).toEqual({ NOTE: 'hello' });
    expect(sync.getAttribute('aria-checked')).toBe('false');
    expect(undo.disabled).toBe(true);
    key({ key: 'Z', metaKey: true, shiftKey: true });
    await until(() => puts().length === 5, '⌘⇧Z');
    expect(puts()[4]).toEqual({ NOTE: 'hello', SYNC: 'true' });
    key({ key: 'y', ctrlKey: true }, note);
    await until(() => puts().length === 6, 'Ctrl+Y in a field');
    expect(puts()[5]).toEqual({ NOTE: 'second', SYNC: 'true' });
    expect(note.value).toBe('second');
    expect(redo.disabled).toBe(true);

    // A new change after an undo drops the steps ahead of it.
    act(() => undo.click());
    await until(() => puts().length === 7, 'the undo');
    act(() => sync.click());
    await until(() => puts().length === 8, 'the new change');
    expect(puts()[7]).toEqual({ NOTE: 'hello', SYNC: 'false' });
    expect(redo.disabled).toBe(true);

    // Typing that hasn't saved yet is saved, then undone.
    type(note, 'pending');
    key({ key: 'z', ctrlKey: true }, note);
    await until(() => puts().length === 10, 'the flush and the undo');
    expect(puts()[8]).toEqual({ NOTE: 'pending', SYNC: 'false' });
    expect(puts()[9]).toEqual({ NOTE: 'hello', SYNC: 'false' });
    expect(note.value).toBe('hello');
});

it('keeps the page and its undo history when the language changes', async () => {
    open('/settings/plugins/typed');
    await until(() => !!slot('plugin-settings'), 'the settings');
    const sync = setting('SYNC').querySelector<HTMLButtonElement>('[role="switch"]')!;
    act(() => sync.click());
    await until(() => puts().length === 1, 'the save');
    const undo = () => document.querySelector<HTMLButtonElement>('[aria-keyshortcuts="Control+Z Meta+Z"]');
    expect(undo()!.disabled).toBe(false);
    const form = slot('plugin-settings');
    const i18n = getI18n();
    const before = i18n.language;
    try {
        await act(async () => void (await i18n.changeLanguage('en-XA')));
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
        // The same form, not one loaded again: Undo still has this page's save.
        expect(slot('plugin-settings')).toBe(form);
        expect(undo()!.disabled).toBe(false);
    } finally {
        await act(async () => void (await i18n.changeLanguage(before)));
    }
});

it('leaves undo alone with nothing to undo, and puts a failed undo back (CB-398)', async () => {
    open('/settings/plugins/typed');
    await until(() => !!slot('plugin-settings'), 'the settings');
    const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    act(() => document.body.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    const sync = setting('SYNC').querySelector<HTMLButtonElement>('[role="switch"]')!;
    act(() => sync.click());
    await until(() => puts().length === 1, 'the save');
    refuseSave = 'Could not reach the runtime.';
    act(() => button('Undo')!.click());
    await until(() => !!host.querySelector('[role="alert"]'), 'the error');
    // Still where it was: the switch on, Undo still offered.
    expect(sync.getAttribute('aria-checked')).toBe('true');
    expect(button('Undo')!.disabled).toBe(false);
    act(() => button('Undo')!.click());
    await until(() => puts().length === 3, 'the retry');
    expect(sync.getAttribute('aria-checked')).toBe('false');
});

/** Releases for held saves, so a failed test leaves no plugin's queue stuck. */
const holds: (() => void)[] = [];
afterEach(() => holds.splice(0).forEach((release) => release()));

function held() {
    let release = () => {};
    holdSaves = new Promise<void>((resolve) => {
        release = () => {
            holdSaves = undefined;
            resolve();
        };
    });
    holds.push(release);
    return release;
}

it('holds the fields while an undo is on its way, so nothing typed is lost (CB-398 review)', async () => {
    open('/settings/plugins/typed');
    await until(() => !!slot('plugin-settings'), 'the settings');
    const note = setting('NOTE').querySelector('input')!;
    type(note, 'first');
    blur(note);
    await until(() => puts().length === 1, 'the save');
    const release = held();
    act(() => button('Undo')!.click());
    await until(() => puts().length === 2, 'the undo request');
    expect(note.disabled).toBe(true);
    release();
    await until(() => !note.disabled, 'the fields back');
    expect(note.value).toBe('hello');
    type(note, 'after');
    blur(note);
    await until(() => puts().length === 3, 'the next save');
    expect(puts()[2]).toEqual({ NOTE: 'after' });
});

it('keeps a plugin’s saves in order across leaving and reopening its page (CB-398 review)', async () => {
    const router = open('/settings/plugins/typed');
    await until(() => !!slot('plugin-settings'), 'the settings');
    const release = held();
    let note = setting('NOTE').querySelector('input')!;
    type(note, 'a');
    blur(note);
    await until(() => puts().length === 1, 'the first save on its way');
    type(note, 'b');
    // Leaving with "b" still being typed saves it, behind "a".
    await act(async () => {
        await router.navigate('/plugins');
    });
    await act(async () => {
        await router.navigate('/settings/plugins/typed');
    });
    await settled();
    // Only "a" has reached the server; "b" waits behind it, and the page
    // waits for both before it opens.
    expect(puts()).toEqual([{ NOTE: 'a' }]);
    expect(slot('plugin-settings')).toBeNull();
    release();
    await until(() => !!slot('plugin-settings'), 'the settings again');
    expect(puts()).toEqual([{ NOTE: 'a' }, { NOTE: 'b' }]);
    note = setting('NOTE').querySelector('input')!;
    type(note, 'c');
    blur(note);
    await until(() => puts().length === 3, 'the last save');
    expect(puts()[2]).toEqual({ NOTE: 'c' });
});

it('opens a plugin’s page again only after its saves on their way land (CB-398 review)', async () => {
    // The server keeps what it is sent, as the real one does.
    const typed = list.installed.find((row) => row.id === 'typed')!;
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const answer = await original(input, init);
        if (String(input).endsWith('/typed/config') && init?.method === 'PUT' && answer.ok) {
            typed.config = (JSON.parse(String(init.body)) as { config: Record<string, string> }).config;
        }
        return answer;
    });
    const router = open('/settings/plugins/typed');
    await until(() => !!slot('plugin-settings'), 'the settings');
    const release = held();
    const note = setting('NOTE').querySelector('input')!;
    type(note, 'first page');
    blur(note);
    await until(() => puts().length === 1, 'the save on its way');
    await act(async () => {
        await router.navigate('/plugins');
    });
    await act(async () => {
        await router.navigate('/settings/plugins/typed');
    });
    await settled();
    // Still loading: it waits for the save.
    expect(slot('plugin-settings')).toBeNull();
    release();
    await until(() => !!slot('plugin-settings'), 'the settings again');
    expect(setting('NOTE').querySelector('input')!.value).toBe('first page');
    act(() => setting('SYNC').querySelector<HTMLButtonElement>('[role="switch"]')!.click());
    await until(() => puts().length === 2, 'the toggle');
    expect(puts()[1]).toEqual({ NOTE: 'first page', SYNC: 'true' });
});

const applies = () => requests.filter((r) => r.method === 'POST' && r.path.endsWith('/apply')).map((r) => r.path);
const applyStatus = () => slot('apply-status')?.dataset.status;

it('says saved settings reach the plugin in a few seconds, and applies them once after the saves settle (CB-398 follow-up)', async () => {
    applyInMs = 150;
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-settings'), 'the settings');
    const edge = setting('EDGE_URL').querySelector('input')!;
    for (const value of ['https://a.example', 'https://b.example', 'https://c.example']) {
        type(edge, value);
        blur(edge);
        await until(
            () => (puts().at(-1) as { EDGE_URL?: string } | undefined)?.EDGE_URL === value,
            `the save of ${value}`,
        );
    }
    await until(() => applyStatus() === 'pending', 'the wait');
    expect(slot('apply-status')!.textContent).toContain('in a few seconds');
    expect(applies()).toEqual([]);
    await until(() => applyStatus() === 'applied', 'Applied');
    expect(applies()).toEqual(['/api/plugins/events/apply']);
    expect(slot('apply-status')!.textContent).toBe('Applied.');
});

it('applies saved settings at once with Apply now, or as the page is left (CB-398 follow-up)', async () => {
    const router = open('/settings/plugins/events');
    await until(() => !!slot('plugin-settings'), 'the settings');
    const edge = setting('EDGE_URL').querySelector('input')!;
    type(edge, 'https://now.example');
    blur(edge);
    await until(() => applyStatus() === 'pending', 'the wait');
    let release = () => {};
    holdApplies = new Promise<void>((resolve) => (release = resolve));
    act(() => button('Apply now')!.click());
    await until(() => applyStatus() === 'applying', 'Applying');
    release();
    await until(() => applyStatus() === 'applied', 'Applied');
    expect(applies()).toEqual(['/api/plugins/events/apply']);

    // Typing, then leaving at once: the save lands, then the apply.
    holdApplies = undefined;
    type(edge, 'https://left.example');
    await act(async () => {
        await router.navigate('/plugins');
    });
    await until(() => applies().length === 2, 'the apply on leaving');
    const order = requests.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`);
    expect(order.slice(-2)).toEqual(['PUT /api/plugins/events/config', 'POST /api/plugins/events/apply']);
    expect(puts().at(-1)).toEqual({ EDGE_URL: 'https://left.example' });
});

it('applies nothing for a plugin that runs inside Socio (CB-398 follow-up)', async () => {
    list.installed[1] = {
        ...list.installed[1]!,
        configFields: { WEEK: { description: 'Week start.' } },
    };
    const router = open('/settings/plugins/calendar');
    await until(() => !!slot('plugin-settings'), 'the settings');
    const week = setting('WEEK').querySelector('input')!;
    type(week, 'monday');
    blur(week);
    await until(() => status() === 'saved', 'Saved');
    expect(slot('apply-status')).toBeNull();
    await act(async () => {
        await router.navigate('/plugins');
    });
    await settled();
    expect(applies()).toEqual([]);
});

it('shows why an apply failed until a retry applies them (CB-398 follow-up review)', async () => {
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-settings'), 'the settings');
    const edge = setting('EDGE_URL').querySelector('input')!;
    type(edge, 'https://retry.example');
    blur(edge);
    await until(() => applyStatus() === 'pending', 'the wait');
    refuseApply = 'The workspace app runtime is not answering.';
    act(() => button('Apply now')!.click());
    await until(() => applyStatus() === 'failed', 'the failure');
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('The workspace app runtime is not answering.');
    act(() => button('Apply now')!.click());
    await until(() => applyStatus() === 'applied', 'Applied');
    expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('shows the hosts a service plugin may reach, a url setting’s included, and follows a save (CB-441)', async () => {
    list.installed.push(
        planner({
            id: 'forms',
            name: 'Forms',
            config: {},
            configFields: { WORKER_URL: { description: 'The Worker.', type: 'url' } },
            egress: {
                hosts: ['api.example.com'],
                settings: [{ field: 'WORKER_URL', problem: 'it is empty' }],
            },
        }),
    );
    open('/settings/plugins/forms');
    await until(() => !!slot('plugin-egress'), 'the outbound network section');
    const regions = [...document.querySelectorAll('[role="region"]')].map((region) => region.getAttribute('data-slot'));
    expect(regions).toEqual([
        'plugin-overview',
        'plugin-access',
        'plugin-settings-card',
        'plugin-egress',
        'plugin-datasets-card',
        'plugin-jobs',
        'plugin-danger-zone',
    ]);
    const hosts = () => [...slot('plugin-egress-hosts')!.querySelectorAll('li')].map((li) => li.textContent);
    expect(hosts()).toEqual(['api.example.com']);
    expect(slot('plugin-egress-problem')?.textContent).toBe(
        'No host added from WORKER_URL: it is empty. Set it to an https address to allow its host.',
    );

    saveEgress = {
        hosts: ['api.example.com', 'forms.acme.workers.dev'],
        settings: [{ field: 'WORKER_URL', host: 'forms.acme.workers.dev' }],
    };
    const input = setting('WORKER_URL').querySelector('input')!;
    type(input, 'https://forms.acme.workers.dev');
    blur(input);
    await until(() => hosts().length === 2, 'the resolved host');
    expect(hosts()).toEqual(['api.example.com', 'forms.acme.workers.devfrom the setting WORKER_URL']);
    expect(slot('plugin-egress-problem')).toBeNull();
    // Saved, not applied yet: the page says the running service keeps what it had.
    expect(slot('plugin-egress-pending')?.textContent).toMatch(/Until they apply, the running service keeps/);
    // Applied: the note goes.
    act(() => button('Apply now')!.click());
    await until(() => !slot('plugin-egress-pending'), 'the applied settings');
});

it('says clearing the last host takes effect only once the settings apply, and keeps saying so when the apply fails (CB-441 review)', async () => {
    list.installed.push(
        planner({
            id: 'forms',
            name: 'Forms',
            config: { WORKER_URL: 'https://forms.acme.workers.dev' },
            configFields: { WORKER_URL: { description: 'The Worker.', type: 'url' } },
            egress: {
                hosts: ['forms.acme.workers.dev'],
                settings: [{ field: 'WORKER_URL', host: 'forms.acme.workers.dev' }],
            },
        }),
    );
    open('/settings/plugins/forms');
    await until(() => !!slot('plugin-egress'), 'the outbound network section');
    expect(slot('plugin-egress-pending')).toBeNull();

    saveEgress = { hosts: [], settings: [{ field: 'WORKER_URL', problem: 'it is empty' }] };
    const input = setting('WORKER_URL').querySelector('input')!;
    type(input, '');
    blur(input);
    await until(() => !slot('plugin-egress-hosts'), 'the cleared host');
    const section = slot('plugin-egress')!;
    expect(section.textContent).toContain('Its settings allow its service nothing outside Socio, once they apply.');
    expect(section.textContent).not.toMatch(/can’t reach anything/);
    expect(slot('plugin-egress-pending')).not.toBeNull();

    // A failed apply leaves the running service as it was, and the note stays.
    refuseApply = 'The workspace app runtime is unavailable right now.';
    act(() => button('Apply now')!.click());
    await until(() => !!host.querySelector('[role="alert"]'), 'the apply error');
    expect(slot('plugin-egress-pending')).not.toBeNull();
});

it('shows no outbound network section for a plugin that runs inside Socio (CB-441)', async () => {
    open('/settings/plugins/calendar');
    await until(() => !!slot('plugin-overview'), 'the plugin page');
    expect(slot('plugin-egress')).toBeNull();
});

it('shows bridge.openAnyHttps as a sensitive scope at install and on the plugin’s page', async () => {
    list = {
        catalog: [
            {
                id: 'events',
                name: 'Events',
                version: '1.2.0',
                author: 'Example Co',
                description: 'Event docs and invoices.',
                display: 'embed',
                mode: 'service',
                audience: 'admins',
                permissions: [],
                openAnyHttps: true,
                icon: '',
                installed: false,
            },
            {
                id: 'quiet',
                name: 'Quiet',
                version: '1.0.0',
                author: 'Example Co',
                description: 'Opens nothing.',
                display: 'embed',
                mode: 'service',
                audience: 'admins',
                permissions: [],
                icon: '',
                installed: false,
            },
        ],
        installed: [planner({ openAnyHttps: true })],
    };
    open('/plugins?app=events');
    await until(() => !!slot('plugin-sensitive-scope'), 'the sensitive scope');
    const scope = slot('plugin-sensitive-scope')!;
    expect(scope.textContent).toContain('Sensitive scope');
    expect(scope.textContent).toContain('bridge.openAnyHttps');
    expect(scope.textContent).toContain('Open any https link in a new tab, after you confirm each one.');
    expect(document.body.textContent).not.toContain('Asks for no extra permissions.');
    act(() => root.unmount());
    root = createRoot(host);

    // A plugin without it shows no warning.
    open('/plugins?app=quiet');
    await until(() => document.body.textContent!.includes('Asks for no extra permissions.'), 'the permissions');
    expect(slot('plugin-sensitive-scope')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);

    open('/settings/plugins/events');
    await until(() => !!slot('plugin-overview'), 'the plugin page');
    expect(slot('plugin-sensitive-scope', slot('plugin-overview')!)?.textContent).toContain('Sensitive scope');
});

it('warns before install about a plugin’s own storage, and flags an installed one that isn’t backed up (CB-458)', async () => {
    const entry = (id: string, storageWarnings?: NonNullable<PluginList['catalog'][number]['storageWarnings']>) => ({
        id,
        name: id,
        version: '1.0.0',
        author: 'Example Co',
        description: 'Keeps notes.',
        display: 'embed' as const,
        mode: 'service' as const,
        audience: 'admins' as const,
        permissions: [],
        icon: '',
        installed: false,
        ...(storageWarnings ? { storageWarnings } : {}),
    });
    list = {
        catalog: [
            entry('notes', [
                { kind: 'not_backed_up', message: 'Not backed up: this release is the last that installs it' },
                {
                    kind: 'private_storage',
                    message: 'Keeps data in private storage; plugins should use workspace datasets and files',
                },
            ]),
            entry('plain'),
        ],
        installed: [
            planner({ backup: { state: 'not_backed_up', declared: false, volumes: ['data'] } }),
            planner({ id: 'kept', name: 'Kept', backup: { state: 'not_backed_up', declared: true, volumes: ['db'] } }),
            planner({ id: 'typed', name: 'Typed' }),
        ],
    };
    open('/plugins?app=notes');
    await until(() => !!slot('plugin-storage-warnings'), 'the storage warnings');
    const warnings = [...slot('plugin-storage-warnings')!.querySelectorAll('[data-warning]')];
    expect(warnings.map((item) => item.getAttribute('data-warning'))).toEqual(['not_backed_up', 'private_storage']);
    expect(warnings[0]!.textContent).toContain('Not backed up: this release is the last that installs it.');
    expect(warnings[1]!.textContent).toContain('plugins should use workspace datasets and files.');
    act(() => root.unmount());
    root = createRoot(host);

    open('/plugins?app=plain');
    await until(() => document.body.textContent!.includes('Asks for no extra permissions.'), 'the permissions');
    expect(slot('plugin-storage-warnings')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);

    open('/plugins?tab=installed');
    await until(() => !!slot('plugin-installed'), 'the overview');
    const rows = [...document.querySelectorAll('[data-slot="plugin-row"]')];
    expect(rows.map((row) => row.querySelector('[data-part="plugin-not-backed-up"]')?.textContent ?? null)).toEqual([
        'Not backed up',
        'Not backed up',
        null,
    ]);
    act(() => root.unmount());
    root = createRoot(host);

    open('/settings/plugins/events');
    await until(() => !!slot('plugin-overview'), 'the plugin page');
    const overview = slot('plugin-overview')!;
    expect(part('plugin-not-backed-up', overview)?.textContent).toBe('Not backed up');
    expect(slot('plugin-backup', overview)?.textContent).toContain('the installed version doesn’t declare backups');
    expect(slot('plugin-backup', overview)?.className).toContain('text-destructive');
    act(() => root.unmount());
    root = createRoot(host);

    open('/settings/plugins/typed');
    await until(() => !!slot('plugin-overview'), 'the plugin page');
    expect(slot('plugin-backup')).toBeNull();
    expect(part('plugin-not-backed-up')).toBeNull();
});

it('shows a plugin’s backups, starts Back up now, and lists what the workspace keeps (CB-458 step 5)', async () => {
    const at = Date.UTC(2026, 10, 22, 9);
    const backup = {
        state: 'ok' as const,
        declared: true,
        volumes: ['data'],
        lastSuccessAt: at,
        sizeBytes: 3 * 1024 * 1024,
    };
    list = { catalog: [], installed: [planner({ backup })] };
    backups = {
        backup,
        history: [
            {
                snapshotId: '01JREQUEST00000000000000000',
                takenAt: at,
                reason: 'request',
                note: 'Imported 1,200 notes',
                version: '1.2.0',
                bytes: 3 * 1024 * 1024,
            },
            {
                snapshotId: '01JSCHEDULED000000000000000',
                takenAt: at - 86_400_000,
                reason: 'scheduled',
                run: '20261121-090000',
                version: '1.2.0',
                bytes: 2048,
            },
        ],
    };
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-backup-history'), 'the backups');
    const section = slot('plugin-backups')!;
    expect(section.querySelector('h2')!.textContent).toBe('Backups');
    const status = slot('plugin-backup-status', section)!;
    expect(status.getAttribute('data-state')).toBe('ok');
    expect(status.textContent).toContain('is backed up with every scheduled backup');
    expect(status.textContent).toContain('(3.1 MB)');
    expect(status.className).not.toContain('text-destructive');
    const rows = [...slot('plugin-backup-history', section)!.querySelectorAll('li')];
    expect(rows.map((row) => row.getAttribute('data-snapshot'))).toEqual([
        '01JREQUEST00000000000000000',
        '01JSCHEDULED000000000000000',
    ]);
    expect(rows[0]!.textContent).toContain('Asked for by the extension: Imported 1,200 notes · 3.1 MB · version 1.2.0');
    expect(rows[1]!.textContent).toContain('Scheduled · 2 kB');
    // Healthy: no badge in the overview.
    expect(part('plugin-not-backed-up')).toBeNull();
    expect(part('plugin-backup-failing')).toBeNull();

    const button = part('plugin-backup-now', section) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    await until(
        () => requests.some((r) => r.path === '/api/plugins/events/backup' && r.method === 'POST'),
        'the start',
    );
    await until(() => slot('plugin-backup-status')!.textContent!.startsWith('Backing up now…'), 'running');
    expect((part('plugin-backup-now') as HTMLButtonElement).disabled).toBe(true);
});

it('shows a failing plugin backup in red, with a badge, and no Back up now while disabled', async () => {
    const backup = {
        state: 'failing' as const,
        declared: true,
        volumes: ['data'],
        lastError: 'The snapshot ran out of time.',
        lastErrorAt: Date.UTC(2026, 10, 22, 9),
    };
    list = { catalog: [], installed: [planner({ backup, enabled: false })] };
    backups = { backup, history: [] };
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-backup-history-empty'), 'the backups');
    expect(part('plugin-backup-failing', slot('plugin-overview')!)?.textContent).toBe('Backup failing');
    const status = slot('plugin-backup-status')!;
    expect(status.textContent).toContain('Its last backup failed');
    expect(status.textContent).toContain('The snapshot ran out of time.');
    expect(status.textContent).toContain('It has no good backup yet.');
    expect(status.className).toContain('text-destructive');
    expect((part('plugin-backup-now') as HTMLButtonElement).disabled).toBe(true);
});

it('has no Backups section for a plugin that declares no backup', async () => {
    list = {
        catalog: [],
        installed: [planner({ backup: { state: 'not_backed_up', declared: false, volumes: ['data'] } })],
    };
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-overview'), 'the plugin page');
    expect(slot('plugin-backups')).toBeNull();
    expect(requests.some((r) => r.path.endsWith('/backups'))).toBe(false);
});

const REVIEW = {
    version: '2.0.0',
    from: 'a'.repeat(64),
    to: 'b'.repeat(64),
    additions: [
        { key: 'egress:api.example.com', kind: 'egress', host: 'api.example.com' },
        { key: 'secret:RESEND_API_KEY', kind: 'secret', name: 'RESEND_API_KEY', required: false },
        { key: 'bridge.openAnyHttps', kind: 'bridge-open-any-https' },
    ],
    removedSettings: ['OLD_REGION'],
    openAnyHttps: true,
    addsOpenAnyHttps: true,
} satisfies PluginUpdateReview;

it('reviews what an update adds, in plain words, before adopting it with an acknowledgment of exactly that', async () => {
    list = { catalog: [], installed: [planner({ update: REVIEW })] };
    open('/settings/plugins/events');
    await until(() => !!part('plugin-update'), 'the update button');
    act(() => part('plugin-update')!.click());
    await until(() => !!slot('plugin-update-review'), 'the review');
    const review = slot('plugin-update-review')!;
    expect(review.textContent).toContain('Update Events to 2.0.0?');
    const additions = slot('plugin-update-additions', review)!.textContent;
    expect(additions).toContain('Can now reach api.example.com');
    expect(additions).toContain('Asks for a new optional secret RESEND_API_KEY');
    expect(slot('plugin-sensitive-scope', review)?.textContent).toContain('Sensitive scope');
    expect(slot('plugin-update-removed-settings', review)?.textContent).toContain('OLD_REGION');
    expect(requests.some((r) => r.path.endsWith('/update'))).toBe(false);
    // Cancel keeps the installed version.
    act(() => button('Cancel', review)!.click());
    await until(() => !slot('plugin-update-review'), 'the review to close');
    expect(requests.some((r) => r.path.endsWith('/update'))).toBe(false);
    // Update adopts it.
    act(() => part('plugin-update')!.click());
    await until(() => !!slot('plugin-update-review'), 'the review');
    await act(async () => part('plugin-update-confirm')!.click());
    await until(() => !slot('plugin-update-review'), 'the review to close');
    // The acknowledgment names the review's revisions and every addition it listed.
    expect(requests.filter((r) => r.path.endsWith('/update'))).toEqual([
        {
            path: '/api/plugins/events/update',
            method: 'POST',
            body: {
                acknowledged: {
                    from: REVIEW.from,
                    to: REVIEW.to,
                    additions: ['egress:api.example.com', 'secret:RESEND_API_KEY', 'bridge.openAnyHttps'],
                },
            },
        },
    ]);
});

it('confirms an update that adds nothing without an acknowledgment', async () => {
    list = {
        catalog: [],
        installed: [
            planner({
                update: {
                    ...REVIEW,
                    version: '1.3.0',
                    additions: [],
                    removedSettings: [],
                    openAnyHttps: false,
                    addsOpenAnyHttps: false,
                },
            }),
        ],
    };
    open('/settings/plugins/events');
    await until(() => !!part('plugin-update'), 'the update button');
    act(() => part('plugin-update')!.click());
    await until(() => !!slot('plugin-update-review'), 'the review');
    expect(slot('plugin-update-review')!.textContent).toContain('adds no access');
    expect(slot('plugin-update-additions')).toBeNull();
    await act(async () => part('plugin-update-confirm')!.click());
    await until(() => requests.some((r) => r.path.endsWith('/update')), 'the update');
    expect(requests.find((r) => r.path.endsWith('/update'))).toEqual({
        path: '/api/plugins/events/update',
        method: 'POST',
    });
});

it('shows a defaultFrom setting’s derived origin as its default, so the field never looks empty', async () => {
    list.installed.push(
        planner({
            id: 'factory',
            name: 'Factory',
            config: {},
            configFields: {
                PUBLIC_URL: {
                    description: 'Its public address.',
                    type: 'url',
                    defaultFrom: 'pluginOrigin',
                },
                ING_SITE_URL: {
                    description: 'The site.',
                    type: 'url',
                    defaultFrom: 'siteOrigin',
                    required: true,
                },
            },
            configDerived: {
                PUBLIC_URL: 'https://factory.apps.example',
                ING_SITE_URL: 'https://brain.example',
            },
        }),
    );
    open('/settings/plugins/factory');
    await until(() => !!document.querySelector('[data-slot="plugin-setting"][data-key="PUBLIC_URL"]'), 'the settings');
    const input = setting('PUBLIC_URL').querySelector('input')!;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('https://factory.apps.example');
    expect(setting('PUBLIC_URL').textContent).toContain('Default: https://factory.apps.example.');
    // A required one its origin fills isn't shown as missing.
    const site = setting('ING_SITE_URL');
    expect(site.querySelector('input')!.placeholder).toBe('https://brain.example');
    expect(site.textContent).not.toContain('Required.');
    expect(site.querySelector('[data-slot="plugin-setting-error"]')).toBeNull();
});

describe('the run chip follows a service on its way up, without a reload (CB-422)', () => {
    const chip = (scope = slot('plugin-overview')) =>
        scope ? part('plugin-run-state', scope)?.textContent : undefined;
    const listReads = () => requests.filter((r) => r.path === '/api/plugins' && r.method === 'GET').length;
    const tick = () => act(() => vi.advanceTimersByTimeAsync(PLUGIN_STATUS_POLL_MS));
    const events = (patch: Partial<InstalledRow>) => {
        list = { ...list, installed: list.installed.map((row) => (row.id === 'events' ? { ...row, ...patch } : row)) };
    };
    let visibility: DocumentVisibilityState;

    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        visibility = 'visible';
        vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
        events({ replicas: 3, running: 0, state: 'starting' });
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('goes from Starting to 2 of 3 running in place, then stops asking once all run', async () => {
        open('/settings/plugins/events');
        await until(() => chip() === 'Starting', 'Starting');
        const overview = slot('plugin-overview');
        const field = slot('plugin-settings');

        events({ running: 2 });
        await tick();
        await until(() => chip() === '2 of 3 running', 'two of three');
        // The same page, not a remount: what was on screen is still there.
        expect(slot('plugin-overview')).toBe(overview);
        expect(slot('plugin-settings')).toBe(field);

        events({ running: 3, state: 'running' });
        await tick();
        await until(() => chip() === '3 of 3 running', 'all three');
        const reads = listReads();
        await tick();
        await tick();
        expect(listReads()).toBe(reads);
    });

    it('shows a service the server got no answer about as not responding, and stops asking', async () => {
        open('/settings/plugins/events');
        await until(() => chip() === 'Starting', 'Starting');
        events({ state: 'failed' });
        await tick();
        await until(() => chip() === 'Not responding', 'the failure');
        const reads = listReads();
        await tick();
        expect(listReads()).toBe(reads);
    });

    it('pauses while the tab is hidden and asks again when it is shown', async () => {
        open('/settings/plugins/events');
        await until(() => chip() === 'Starting', 'Starting');
        visibility = 'hidden';
        const reads = listReads();
        await tick();
        await tick();
        expect(listReads()).toBe(reads);
        events({ running: 2 });
        visibility = 'visible';
        act(() => document.dispatchEvent(new Event('visibilitychange')));
        await until(() => chip() === '2 of 3 running', 'two of three after the return');
    });

    it('is solid only when every copy runs; a partial count and Starting read as not done yet (socio-170)', async () => {
        const tone = (scope = slot('plugin-overview')) =>
            scope ? part('plugin-run-state', scope)?.getAttribute('data-variant') : undefined;
        open('/settings/plugins/events');
        await until(() => chip() === 'Starting', 'Starting');
        expect(tone()).toBe('outline');

        events({ running: 2 });
        await tick();
        await until(() => chip() === '2 of 3 running', 'two of three');
        expect(tone()).toBe('outline');

        events({ running: 3, state: 'running' });
        await tick();
        await until(() => chip() === '3 of 3 running', 'all three');
        expect(tone()).toBe('default');
    });

    const rowTone = () => part('plugin-run-state', slot('plugin-row')!)?.getAttribute('data-variant');

    it('keeps a failed service destructive', async () => {
        events({ state: 'failed' });
        open('/plugins?tab=installed');
        await until(() => chip(slot('plugin-row')) === 'Not responding', 'the failure');
        expect(rowTone()).toBe('destructive');
    });

    it('keeps a disabled plugin secondary', async () => {
        events({ enabled: false });
        open('/plugins?tab=installed');
        await until(() => chip(slot('plugin-row')) === 'Disabled', 'disabled');
        expect(rowTone()).toBe('secondary');
    });

    it('follows it on the Installed overview too', async () => {
        open('/plugins?tab=installed');
        const row = () => slot('plugin-row');
        await until(() => chip(row()) === 'Starting', 'Starting');
        events({ running: 2 });
        await tick();
        await until(() => chip(row()) === '2 of 3 running', 'two of three');
        expect(rowTone()).toBe('outline');
    });
});

it('lists approved updates the server ignores apart from skipped entries, and keeps the plugin offered (socio-146)', async () => {
    list = {
        catalog: [],
        installed: [planner()],
        catalogProblems: [
            {
                catalog: 'catalog.example.com',
                entry: 0,
                kind: 'approval',
                reason: 'catalog.example.com lists approved updates, which only a catalog file on the server may; they are ignored.',
            },
            {
                catalog: '/run/catalog.json',
                entry: 1,
                id: 'events',
                kind: 'approval',
                reason: 'Approved update 1 (events) needs approvedBy: who approved it.',
            },
        ],
    };
    open('/plugins?tab=installed');
    await until(() => !!slot('plugin-catalog-approvals'), 'the ignored approvals');
    const box = slot('plugin-catalog-approvals')!;
    expect(box.querySelector('h2')?.textContent).toBe('2 approved updates are ignored');
    expect([...box.querySelectorAll('[data-slot="plugin-catalog-approval"]')].map((row) => row.textContent)).toEqual([
        'catalog.example.com: catalog.example.com lists approved updates, which only a catalog file on the server may; they are ignored.',
        '/run/catalog.json: Approved update 1 (events) needs approvedBy: who approved it.',
    ]);
    // Not a skipped entry: no skipped box, and the plugin isn't marked as skipped.
    expect(slot('plugin-catalog-problems')).toBeNull();
    expect(slot('plugin-row')!.textContent).not.toContain('its catalog entry was skipped');
});

it('says on a plugin’s page when its update is approved in the site file, pending or held and why (socio-146)', async () => {
    const review: PluginUpdateReview = {
        version: '1.3.0',
        from: 'a'.repeat(64),
        to: 'b'.repeat(64),
        additions: [],
        removedSettings: [],
        openAnyHttps: false,
        addsOpenAnyHttps: false,
        approval: { approvedBy: 'owner in chat 2026-12-24', state: 'pending' },
    };
    list = { catalog: [], installed: [planner({ update: review })] };
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-update-approval'), 'the approval line');
    expect(slot('plugin-update-approval')!.dataset.state).toBe('pending');
    expect(slot('plugin-update-approval')!.textContent).toBe(
        'Update to 1.3.0 is approved in the site file (owner in chat 2026-12-24). It installs on its own at the next check.',
    );
    // Update stays on the page for an admin who wants it now.
    expect(part('plugin-update')?.textContent).toBe('Update to 1.3.0');

    act(() => root.unmount());
    root = createRoot(host);
    list = {
        catalog: [],
        installed: [
            planner({
                update: {
                    ...review,
                    approval: {
                        approvedBy: 'owner in chat 2026-12-24',
                        state: 'held',
                        reason: 'not_acknowledged',
                        missing: ['permission:person:read'],
                    },
                },
            }),
        ],
    };
    open('/settings/plugins/events');
    await until(() => slot('plugin-update-approval')?.dataset.state === 'held', 'the held line');
    expect(slot('plugin-update-approval')!.textContent).toBe(
        'Update to 1.3.0 is approved in the site file (owner in chat 2026-12-24), but it waits for Update: it adds what the approval doesn’t list: permission:person:read.',
    );
});

/** A job as `GET /api/plugins/:id/jobs` gives it (socio-157). */
const jobView = (patch: Partial<PluginJobView> = {}): PluginJobView => ({
    job: 'notion-sync',
    everySeconds: 900,
    lastReportAt: Date.UTC(2026, 10, 22, 9),
    lastSuccessAt: Date.UTC(2026, 10, 22, 9),
    lastFailureAt: null,
    streak: 0,
    failingSince: null,
    code: null,
    reason: null,
    state: 'ok',
    failing: false,
    stale: false,
    ...patch,
});
const FAILING = jobView({
    lastSuccessAt: Date.UTC(2026, 10, 18, 12),
    lastFailureAt: Date.UTC(2026, 10, 22, 9),
    streak: 384,
    failingSince: Date.UTC(2026, 10, 18, 12, 15),
    code: 'unauthorized',
    reason: 'Notion refused the token for api.notion.com',
    state: 'failing',
    failing: true,
});
const STALE = jobView({
    job: 'digest',
    lastReportAt: Date.UTC(2026, 10, 20, 12),
    lastSuccessAt: Date.UTC(2026, 10, 20, 12),
    state: 'stale',
    stale: true,
});

it('badges service plugins whose jobs keep failing or stopped reporting on the Installed tab (socio-157)', async () => {
    jobsBy = { events: { jobs: [FAILING, STALE, jobView({ job: 'mail' })] }, typed: { jobs: [jobView()] } };
    open('/plugins?tab=installed');
    await until(() => !!part('plugin-job-failing'), 'the job badges');
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="plugin-row"]')];
    const badges = (row: HTMLElement) =>
        [...row.querySelectorAll('[data-part^="plugin-job-"]')].map((badge) => badge.textContent);
    expect(rows.map(badges)).toEqual([['Job failing', 'Job not running'], [], []]);
    // Only service plugins report jobs: none is asked of the bundled Calendar.
    const asked = requests.filter((r) => r.path.endsWith('/jobs')).map((r) => r.path);
    expect(asked.sort()).toEqual(['/api/plugins/events/jobs', '/api/plugins/typed/jobs']);
});

it('counts several failing jobs in one badge, and leaves a plugin whose jobs don’t load unbadged', async () => {
    jobsBy = { events: { jobs: [FAILING, { ...FAILING, job: 'mail' }] }, typed: 500 };
    open('/plugins?tab=installed');
    await until(() => !!part('plugin-job-failing'), 'the job badges');
    expect(part('plugin-job-failing')!.textContent).toBe('2 jobs failing');
    expect(document.querySelectorAll('[data-part="plugin-job-failing"]').length).toBe(1);
    expect(part('plugin-job-stale')).toBeNull();
});

it('counts a failing job that also went silent as failing, on the list and the plugin’s page', async () => {
    // Failing, then no report for over two intervals: state stale, still failing.
    const silent = { ...FAILING, lastReportAt: Date.UTC(2026, 10, 22, 8), state: 'stale' as const, stale: true };
    jobsBy = { events: { jobs: [silent, STALE] } };
    open('/plugins?tab=installed');
    await until(() => !!part('plugin-job-failing'), 'the job badges');
    expect(part('plugin-job-failing')!.textContent).toBe('Job failing');
    expect(part('plugin-job-stale')!.textContent).toBe('Job not running');
    act(() => root.unmount());
    root = createRoot(host);
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-job-list'), 'the jobs');
    const overview = slot('plugin-overview')!;
    expect(part('plugin-job-failing', overview)!.textContent).toBe('Job failing');
    expect(part('plugin-job-stale', overview)!.textContent).toBe('Job not running');
    const row = slot('plugin-job-list')!.querySelector<HTMLElement>('[data-job="notion-sync"]')!;
    expect(part('plugin-job-state', row)!.textContent).toBe('Not running');
    expect(part('plugin-job-since', row)!.textContent).toMatch(/^Failing since /);
    expect(part('plugin-job-reason', row)!.className).toContain('text-destructive');
});

it('asks for no jobs on the Discover tab', async () => {
    open('/plugins');
    await until(() => requests.some((r) => r.path === '/api/plugins'), 'the list');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(requests.filter((r) => r.path.endsWith('/jobs'))).toEqual([]);
});

it('shows a plugin’s jobs: state, last success, failures in a row and the masked reason (socio-157)', async () => {
    jobsBy = {
        events: { jobs: [FAILING, STALE, jobView({ job: 'mail', streak: 1, code: 'timeout', state: 'pending' })] },
    };
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-job-list'), 'the jobs');
    const overview = slot('plugin-overview')!;
    expect(part('plugin-job-failing', overview)?.textContent).toBe('Job failing');
    expect(part('plugin-job-stale', overview)?.textContent).toBe('Job not running');
    const rows = [...slot('plugin-job-list')!.querySelectorAll<HTMLElement>('[data-job]')];
    expect(rows.map((row) => [row.dataset.job, row.dataset.state, part('plugin-job-state', row)?.textContent])).toEqual(
        [
            ['notion-sync', 'failing', 'Failing'],
            ['digest', 'stale', 'Not running'],
            ['mail', 'pending', 'Failed, retrying'],
        ],
    );
    const [failing, stale, pending] = rows as [HTMLElement, HTMLElement, HTMLElement];
    expect(part('plugin-job-success', failing)!.textContent).toMatch(/^Last success Nov 18, 2026/);
    expect(part('plugin-job-streak', failing)!.textContent).toBe('384 failures in a row');
    expect(part('plugin-job-since', failing)!.textContent).toMatch(/^Failing since Nov 18, 2026/);
    const reason = part('plugin-job-reason', failing)!;
    expect(reason.querySelector('code')!.textContent).toBe('unauthorized');
    expect(reason.textContent).toContain('Notion refused the token for api.notion.com');
    expect(reason.className).toContain('text-destructive');
    // Not running: when it last reported, and no failure to show.
    expect(part('plugin-job-report', stale)!.textContent).toMatch(/^Last report Nov 20, 2026/);
    expect(part('plugin-job-reason', stale)).toBeNull();
    // One failure: the count and code, not in red, and no reason given.
    expect(part('plugin-job-streak', pending)!.textContent).toBe('1 failure in a row');
    expect(part('plugin-job-since', pending)).toBeNull();
    expect(part('plugin-job-reason', pending)!.textContent).toBe('timeoutNo reason given.');
    expect(part('plugin-job-reason', pending)!.className).not.toContain('text-destructive');
});

it('says a plugin reports no jobs yet, or that its jobs didn’t load, with no badge', async () => {
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-jobs-empty'), 'no jobs');
    expect(part('plugin-job-failing')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    jobsBy = { typed: 503 };
    open('/settings/plugins/typed');
    await until(() => !!slot('plugin-jobs-load-failed'), 'the failed load');
    expect(slot('plugin-jobs-load-failed')!.textContent).toBe(
        'The jobs couldn’t be loaded. Open this page again to retry.',
    );
});

it('shows no Jobs section, and asks for no jobs, for a plugin that runs inside Socio (socio-157)', async () => {
    open('/settings/plugins/calendar');
    await until(() => !!slot('plugin-overview'), 'the page');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(slot('plugin-jobs')).toBeNull();
    expect(requests.filter((r) => r.path.endsWith('/jobs'))).toEqual([]);
});

it('turns Install updates automatically on and off from a service plugin’s page, and says who set it (socio-62)', async () => {
    list = {
        catalog: [],
        installed: [
            planner({ autoUpdate: { enabled: true, setBy: 'Ada Admin', setAt: Date.UTC(2026, 11, 24, 9, 30) } }),
            planner({ id: 'calendar', name: 'Calendar', mode: 'bundled', configFields: {} }),
        ],
    };
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-auto-update'), 'the setting');
    const setting = slot('plugin-auto-update')!;
    expect(setting.textContent).toContain('Install updates automatically');
    expect(setting.textContent).toContain(
        'Updates that add nothing (no new access, no deleted settings) install on their own. Others wait for Update, unless the site file approves them.',
    );
    expect(part('plugin-auto-update-set-by', setting)!.textContent).toMatch(/^Turned on by Ada Admin on .+\.$/);
    const toggle = setting.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute('aria-label')).toBe('Turn off Install updates automatically for Events');
    act(() => toggle.click());
    await until(() => requests.some((r) => r.path.endsWith('/auto-update')), 'the change');
    expect(requests.find((r) => r.path.endsWith('/auto-update'))).toEqual({
        path: '/api/plugins/events/auto-update',
        method: 'PUT',
        body: { enabled: false },
    });

    // A plugin that runs inside Socio has no such setting.
    act(() => root.unmount());
    root = createRoot(host);
    open('/settings/plugins/calendar');
    await until(() => !!slot('plugin-overview'), 'the bundled page');
    expect(slot('plugin-auto-update')).toBeNull();
});

it('says when the setting installs an update at the next check, or why it waits (socio-62)', async () => {
    const review: PluginUpdateReview = {
        version: '1.3.0',
        from: 'a'.repeat(64),
        to: 'b'.repeat(64),
        additions: [],
        removedSettings: [],
        openAnyHttps: false,
        addsOpenAnyHttps: false,
        approval: { source: 'setting', approvedBy: 'Ada Admin', state: 'pending' },
    };
    list = { catalog: [], installed: [planner({ update: review, autoUpdate: { enabled: true } })] };
    open('/settings/plugins/events');
    await until(() => !!slot('plugin-update-approval'), 'the line');
    expect(slot('plugin-update-approval')!.textContent).toBe(
        'Update to 1.3.0 installs on its own at the next check: Install updates automatically is on.',
    );
    act(() => root.unmount());
    root = createRoot(host);
    list = {
        catalog: [],
        installed: [
            planner({
                update: {
                    ...review,
                    approval: { source: 'setting', approvedBy: 'Ada Admin', state: 'held', reason: 'adds_access' },
                },
                autoUpdate: { enabled: true },
            }),
        ],
    };
    open('/settings/plugins/events');
    await until(() => slot('plugin-update-approval')?.dataset.state === 'held', 'the held line');
    expect(slot('plugin-update-approval')!.textContent).toBe(
        'Update to 1.3.0 waits for Update: it adds access, which only an admin may confirm.',
    );
});

// socio-173: Roll back, its review, the recent versions, and the lines the guard and a rollback leave.
const ROLLBACK = {
    version: '1.1.0',
    from: 'c'.repeat(64),
    to: 'd'.repeat(64),
    additions: [{ key: 'permission:person:read', kind: 'permission', permission: 'person:read' }],
    removals: [{ key: 'egress:api.example.com', kind: 'egress', host: 'api.example.com' }],
    removedSettings: ['NEW_REGION'],
    invalidSettings: ['MODE'],
    lostSettings: ['OLD_TOKEN'],
    privateData: true,
    keys: ['permission:person:read', 'setting-removed:NEW_REGION', 'setting-invalid:MODE', 'private-data'],
} satisfies PluginRollbackReview;

it('reviews a rollback like an update, and rolls back with an acknowledgment of everything it listed', async () => {
    const at = Date.UTC(2026, 11, 24, 9, 30);
    list = {
        catalog: [],
        installed: [
            planner({
                rollback: { version: '1.1.0', review: ROLLBACK },
                history: [
                    { version: '1.2.0', how: 'auto', by: '', at },
                    { version: '1.1.0', how: 'install', by: 'Ada Admin', at },
                ],
            }),
        ],
    };
    open('/settings/plugins/events');
    await until(() => !!part('plugin-rollback'), 'the rollback button');
    expect(part('plugin-rollback')!.textContent).toBe('Roll back to 1.1.0');
    const history = slot('plugin-history')!;
    expect([...history.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
        expect.stringMatching(/^1\.2\.0: updated automatically, /),
        expect.stringMatching(/^1\.1\.0: installed by Ada Admin, /),
    ]);
    act(() => part('plugin-rollback')!.click());
    await until(() => !!slot('plugin-rollback-review'), 'the review');
    const review = slot('plugin-rollback-review')!;
    expect(review.textContent).toContain('Roll Events back to 1.1.0?');
    expect(slot('plugin-rollback-additions', review)?.querySelector('li')?.dataset.key).toBe('permission:person:read');
    expect(slot('plugin-rollback-removals', review)?.textContent).toContain('api.example.com');
    expect(slot('plugin-rollback-removed-settings', review)?.textContent).toContain('NEW_REGION');
    expect(slot('plugin-rollback-invalid-settings', review)?.textContent).toContain('MODE');
    expect(slot('plugin-rollback-lost-settings', review)?.textContent).toContain('OLD_TOKEN');
    expect(slot('plugin-rollback-private-data', review)).not.toBeNull();
    await act(async () => part('plugin-rollback-confirm')!.click());
    await until(() => !slot('plugin-rollback-review'), 'the review to close');
    expect(requests.filter((r) => r.path.endsWith('/rollback'))).toEqual([
        {
            path: '/api/plugins/events/rollback',
            method: 'POST',
            body: { acknowledged: { from: ROLLBACK.from, to: ROLLBACK.to, keys: ROLLBACK.keys } },
        },
    ]);
});

it('says why it can’t roll back, that an update waits because it was rolled back from, and that the guard turned automatic updates off', async () => {
    list = {
        catalog: [],
        installed: [
            planner({
                rollback: { unavailable: 'data_schema' },
                history: [],
                update: {
                    ...REVIEW,
                    version: '1.2.0',
                    additions: [],
                    removedSettings: [],
                    openAnyHttps: false,
                    addsOpenAnyHttps: false,
                    approval: { source: 'setting', approvedBy: 'Ada Admin', state: 'held', reason: 'rolled_back' },
                },
                autoUpdate: { enabled: false, stoppedAt: Date.UTC(2026, 11, 24, 9, 30) },
            }),
        ],
    };
    open('/settings/plugins/events');
    await until(() => !!part('plugin-rollback-unavailable'), 'the reason');
    expect(part('plugin-rollback')).toBeNull();
    expect(part('plugin-rollback-unavailable')!.textContent).toContain('converted the extension’s own data');
    expect(slot('plugin-history')).toBeNull();
    await until(() => !!part('plugin-auto-update-stopped'), 'the stop line');
    expect(part('plugin-auto-update-stopped')!.textContent).toMatch(/rolled back automatically twice within 7 days/);
    expect(slot('plugin-update-approval')!.textContent).toBe(
        'Update to 1.2.0 waits for Update: this extension was rolled back from it, so it installs only when an admin presses Update.',
    );
});

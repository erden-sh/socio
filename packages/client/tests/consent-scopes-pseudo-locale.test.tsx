// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import ROUTES from '@socio/i18n/route-namespaces.json';
import type { AgentConsentView } from '@socio/shared/agent-grants';
import { AGENT_SCOPES } from '@socio/shared/agents/scopes';
import type { PageI18n } from '@socio/shared/web/web';

import { I18nRoot } from '../src/i18n/I18nRoot';
import { METRIC_SCOPE_KEYS, SCOPE_KEYS } from '../src/lib/agent-scopes';
import { ShellContext, type Shell } from '../src/shell/shell-context';
import { ConnectAgent } from '../src/views/ConnectAgent';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

// The connected-agent consent screen's scope list in en-XA, the
// pseudo-locale: every built-in scope's words come from `settings.shared`,
// which no route inlines for /connect and so loads on demand.

const locales = join(import.meta.dirname, '../../i18n/locales/en-US');
const routes = ROUTES as unknown as Record<string, string[]>;
const read = (ns: string) => JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Dictionary;
const pseudo = (ns: string) => pseudoDictionary(read(ns));

const SERVED = ['settings.shared'];
const pageWith = (inlined: readonly string[]): PageI18n => ({
    locale: 'en-XA',
    dir: 'ltr',
    manifest: {
        release: '1.0.0',
        locales: {
            'en-XA': {
                coverage: 1,
                ns: Object.fromEntries(SERVED.map((ns) => [ns, { hash: 'test', sourceHash: 'test' }])),
            },
        },
    },
    resources: { 'en-XA': Object.fromEntries([...routes.root!, ...inlined].map((ns) => [ns, pseudo(ns)])) },
    offered: ['en-US'],
});

const SCOPES = [...AGENT_SCOPES, 'offline_access'];
const VIEW: AgentConsentView = {
    clientId: 'https://client.example/m.json',
    clientName: 'Acme Agent',
    logoUri: null,
    clientUri: null,
    metadataHost: 'client.example',
    clientDomain: 'client.example',
    localApp: false,
    redirectUri: 'https://client.example/callback',
    scopes: [...SCOPES, 'plugins:acme:write'],
    scopeLabels: { 'plugins:acme:write': 'Change data in the Acme extension' },
    personName: 'Ada',
    refusal: null,
};

type Served = 'served' | 'late' | 'missing';
let dictionary: Served = 'served';
let release: (() => void) | undefined;
let host: HTMLDivElement;
let root: Root | undefined;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => {
            const file = /^\/i18n\/en-XA\/(.+)\.test\.json$/.exec(String(url));
            if (file && SERVED.includes(file[1]!)) {
                if (dictionary === 'missing') {
                    return Promise.resolve(new Response('not found', { status: 404 }));
                }
                if (dictionary === 'late') {
                    return new Promise<Response>((resolve) => {
                        release = () => resolve(Response.json(pseudo(file[1]!)));
                    });
                }
                return Promise.resolve(Response.json(pseudo(file[1]!)));
            }
            return new URL(String(url), 'http://app.test').pathname === '/api/agent-consent'
                ? Promise.resolve(Response.json(VIEW))
                : new Promise<Response>(() => {});
        }),
    );
});
afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    host.remove();
    vi.unstubAllGlobals();
    dictionary = 'served';
    release = undefined;
});

it('has a translated string and a note for every scope a grant may hold', () => {
    expect(Object.keys(SCOPE_KEYS).sort()).toEqual([...SCOPES].sort());
    const strings = read('settings.shared') as unknown as { agents: { scopes: Record<string, string> } };
    const notes = JSON.parse(readFileSync(join(locales, '../../notes/settings.shared.json'), 'utf8')) as Record<
        string,
        string
    >;
    for (const key of [...Object.values(SCOPE_KEYS), ...Object.values(METRIC_SCOPE_KEYS)]) {
        const name = key.slice('settings.shared:agents.scopes.'.length);
        expect(strings.agents.scopes[name], key).toBeTruthy();
        expect(notes[`agents.scopes.${name}`], key).toBeTruthy();
    }
});

async function show(page: PageI18n, flags: string[] = []) {
    const shell = { workspace: { flags: { on: flags } } } as unknown as Shell;
    const router = createMemoryRouter(
        [
            {
                id: 'root',
                path: '/connect',
                loader: () => ({ i18n: page }),
                Component: () => (
                    <I18nRoot>
                        <ShellContext.Provider value={shell}>
                            <ConnectAgent />
                        </ShellContext.Provider>
                    </I18nRoot>
                ),
            },
        ],
        { initialEntries: ['/connect?client_id=x'], hydrationData: { loaderData: { root: { i18n: page } } } },
    );
    root = createRoot(host);
    await act(async () => root!.render(<RouterProvider router={router} />));
    for (let tick = 0; tick < 10; tick++) {
        await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
}

const approve = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Approve')!;
const items = () => [...host.querySelectorAll('[aria-label="What it may do"] li')].map((item) => item.textContent!);

it('lists every built-in scope in en-XA, not English, and keeps a plugin scope’s server label', async () => {
    await show(pageWith(['settings.shared']));
    const english = read('settings.shared') as unknown as { agents: { scopes: Record<string, string> } };
    const listed = items();
    expect(listed).toHaveLength(SCOPES.length + 1);
    expect(listed.slice(0, -1)).toEqual(
        Object.keys(SCOPE_KEYS).map((scope) => {
            const name = SCOPE_KEYS[scope as keyof typeof SCOPE_KEYS].slice('settings.shared:agents.scopes.'.length);
            return pseudoDictionary({ v: english.agents.scopes[name]! } as Dictionary).v;
        }),
    );
    for (const item of listed.slice(0, -1)) {
        expect(item, item).toMatch(/^\[/);
    }
    expect(listed.at(-1)).toBe('Change data in the Acme extension');
    expect(approve().disabled).toBe(false);
});

it('says that its data scopes reach metrics too, to who has metrics', async () => {
    const { scopes } = (read('settings.shared') as unknown as { agents: { scopes: Record<string, string> } }).agents;
    const words = (key: string) => pseudoDictionary({ v: scopes[key]! } as Dictionary).v;
    await show(pageWith(['settings.shared']), ['dashboards', 'metrics']);
    expect(items()).toHaveLength(SCOPES.length + 1);
    expect(items()).toEqual(expect.arrayContaining([words('data-read-metrics'), words('dashboards-write-metrics')]));
    expect(items()).not.toContain(words('data-read'));
    expect(items()).not.toContain(words('dashboards-write'));
});

it('keeps Approve off, with a loading line, while the scopes’ words are still loading, then lists them', async () => {
    dictionary = 'late';
    await show(pageWith([]));
    expect(items()).toEqual([]);
    expect(host.querySelector('[data-part="scopes-loading"]')).not.toBeNull();
    expect(approve().disabled).toBe(true);
    await act(async () => release?.());
    for (let tick = 0; tick < 5; tick++) {
        await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    expect(items()).toHaveLength(SCOPES.length + 1);
    expect(host.querySelector('[data-part="scopes-loading"]')).toBeNull();
    expect(approve().disabled).toBe(false);
});

it('keeps Approve off, never listing keys, when the scopes’ words fail to load', async () => {
    dictionary = 'missing';
    await show(pageWith([]));
    expect(items()).toEqual([]);
    expect(host.textContent).not.toContain('agents.scopes');
    expect(host.querySelector('[data-part="scopes-loading"]')).not.toBeNull();
    expect(approve().disabled).toBe(true);
});

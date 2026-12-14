// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { getI18n } from 'react-i18next';
import { RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { createReactI18n, I18nextProvider } from '@socio/i18n/react';
import ROUTES from '@socio/i18n/route-namespaces.json';
import { SOUL_HINTS, SOUL_LABELS, type SoulVersion, type SoulView } from '@socio/shared/soul';
import type { State, WorkspaceState } from '@socio/shared/types';
import type { PageI18n } from '@socio/shared/web/web';

import { fetchServices, createTestRouter } from './helpers/app-router';

// The shell and the chat pages in en-XA, the pseudo-locale, through the
// app's real routes: each loader asks for its route's namespaces
// (route-namespaces.json) and gets them in en-XA, nothing more, and what
// loads on demand comes from this server's files (the fetch below). Text
// that stays plain English was never translated, and a raw key means a
// route doesn't inline what its page shows. Only the shell's and chat's
// own parts of each page are read: other modules aren't translated yet.

// The live chat's agent: a conversation of two messages that connects at once.
const kit = vi.hoisted(() => {
    const agent = {
        agentId: 'chat-c1',
        messages: [
            { id: 'm1', role: 'user', content: 'Delta' },
            { id: 'm2', role: 'assistant', content: 'Epsilon' },
        ] as unknown[],
        setMessages(next: unknown[]) {
            agent.messages = next;
        },
        addMessage(message: unknown) {
            agent.messages = [...agent.messages, message];
        },
        subscribe: () => ({ unsubscribe() {} }),
        requestInit: (): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' } }),
    };
    return {
        agent,
        copilotkit: {
            subscribe: () => ({ unsubscribe() {} }),
            connectAgent: async () => ({ newMessages: [] }),
            runAgent: async () => undefined,
            stopAgent: () => {},
        },
    };
});
vi.mock('@copilotkit/react-core/v2', () => ({
    CopilotKitProvider: ({ children }: { children: unknown }) => children,
    useAgent: () => ({ agent: kit.agent, isReady: true }),
    useCopilotKit: () => ({ copilotkit: kit.copilotkit }),
    useRenderTool: () => {},
    useHumanInTheLoop: () => {},
    CopilotChatToolCallsView: () => null,
}));

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

vi.setConfig({ testTimeout: 30_000 });

const locales = join(import.meta.dirname, '../../i18n/locales/en-US');
const routes = ROUTES as unknown as Record<string, string[]>;
const pseudo = (ns: string) =>
    pseudoDictionary(JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Dictionary);
const inlined = new Set(
    Object.entries(routes)
        .filter(([id]) => !id.startsWith('$'))
        .flatMap(([, namespaces]) => namespaces),
);
const shellOrChat = (ns: string) =>
    ns === 'shell' || ns.startsWith('shell.') || ns === 'chat' || ns.startsWith('chat.');

// What loads on demand: this server's files, which the manifest names and
// the fetch below serves. Only these, named here rather than worked out from
// route-namespaces.json, so a namespace a route should inline but doesn't
// stays missing, and its keys show.
const ON_DEMAND = [
    'chat.drafts',
    'chat.report',
    'chat.result',
    'shell.add-device',
    'shell.help',
    'shell.palette',
    'shell.status',
];
// The header's and Home's own on-demand words (the request notices, Ask a
// socio, the getting-started offer, the Learning card): served too, so a
// failed load and its retry don't land in the middle of a test.
const HEADER_ON_DEMAND = ['issues.slots', 'ask', 'onboarding', 'learning.widget'];
// The live chat's (client-only, ClientChat), its call's and dictation's
// (voice) with them: some chat pages inline them, the others load them on
// demand, as does the Ask panel.
const LIVE_CHAT = ['chat', 'chat.composer', 'chat.model', 'chat.trace', 'voice'];
// Shared words the shell loads on demand: the role under the sidebar's name,
// and a failed request's (the sign-in screen's refusals, errors.auth and
// errors.common; every errors.<feature> loads on demand).
const SHARED = ['roles'];
const loadsOnDemand = (ns: string) => SHARED.includes(ns) || ns.startsWith('errors.');
// Another module's words a chat loads on demand: the approval cards', their
// capabilities' and a socio access request's (the Approvals pages inline them).
const CHAT_ELSEWHERE = ['approvals.card', 'approvals.capabilities', 'settings.shared'];
// The modules' descriptions and palette commands: Home inlines them, the
// palette loads them on demand elsewhere.
const MODULES_ELSEWHERE = ['modules.details'];
const manifest = {
    release: '1.0.0',
    locales: {
        'en-XA': {
            coverage: 1,
            ns: Object.fromEntries(
                readdirSync(locales)
                    .map((name) => name.slice(0, -'.json'.length))
                    .filter(
                        (ns) =>
                            !inlined.has(ns) ||
                            LIVE_CHAT.includes(ns) ||
                            CHAT_ELSEWHERE.includes(ns) ||
                            MODULES_ELSEWHERE.includes(ns) ||
                            loadsOnDemand(ns),
                    )
                    .map((ns) => [ns, { hash: 'test', sourceHash: 'test' }]),
            ),
        },
    },
};
const pseudoPage = (namespaces: readonly string[]): PageI18n => ({
    locale: 'en-XA',
    dir: 'ltr',
    manifest,
    resources: { 'en-XA': Object.fromEntries(namespaces.map((ns) => [ns, pseudo(ns)])) },
    offered: ['en-US'],
});

const user = { id: 'u-ada', name: 'Ada', role: 'admin' as const };
const state = {
    settings: { name: 'Alpha', paused: false, researchAllowed: false, memoryAllowed: true },
    tasks: [],
    memories: [],
    mode: 'live',
    configured: true,
} as unknown as State;
const workspace = {
    user,
    spaces: [],
    dots: [{ id: 'd1', name: 'Bob', instructions: '', spaceIds: [], createdAt: 1 }],
    conversations: [{ id: 'c1', dotId: 'd1', ownerId: 'u-ada', title: 'Gamma', createdAt: 2 }],
    // Telegram online: its sidebar item and status badge show.
    setup: { model: true, voice: false, telegram: 'online', missing: [] },
    calls: [],
    preferences: {},
} as unknown as WorkspaceState;

/** The data words: names in the fixtures, and the workspace's name (its branding, Socio by default). */
const FIXTURE_TEXT = [
    'Socio',
    'Alpha',
    'Gamma',
    'Delta',
    'Epsilon',
    'Zeta',
    'Theta',
    'Iota',
    'Kappa',
    'Eta',
    'Bob',
    'Ada',
];
/**
 * Shared components' words, not translated yet: the sidebar's toggle, the
 * breadcrumb's landmark, a dialog's close button and the palette's list
 * (components/, cmdk), the mascot's label (locals/), and the Ctrl key.
 */
const SHARED_TEXT = ['Toggle Sidebar', 'breadcrumb', 'Close', 'Suggestions', 'Socio is idle', 'is idle', 'Ctrl'];

/** Bob's Soul: two versions, Ada may edit it. */
const version = (n: number, source: SoulVersion['source'], createdBy: string): SoulVersion => ({
    version: n,
    createdAt: Date.UTC(2026, 10, n),
    createdBy,
    source,
    restoredFrom: null,
    instructions: `Zeta ${n}`,
    voice: 'Eta',
    values: 'Theta',
    style: n === 2 ? 'Iota' : 'Kappa',
});
const soul: SoulView = {
    dot: { id: 'd1', name: 'Bob', ownerId: null, archived: false },
    versions: [version(2, 'edited', 'u-ada'), version(1, 'created', 'system')],
    canEdit: true,
    users: { 'u-ada': 'Ada' },
};

let signedIn = true;
const respond = (path: string): [number, unknown] => {
    if (path === '/api/workspace' || path === '/api/state') {
        return signedIn ? [200, path === '/api/state' ? state : workspace] : [401, { error: 'Sign in.' }];
    }
    if (path === '/api/dots/d1/soul') {
        return [200, soul];
    }
    // Better Auth's refusals, as the server passes them on.
    if (path === '/api/auth/sign-in/email') {
        return [401, { error: 'Invalid email or password', code: 'INVALID_EMAIL_OR_PASSWORD' }];
    }
    if (path === '/api/auth/reset-password') {
        return [400, { error: 'Invalid token', code: 'INVALID_TOKEN' }];
    }
    if (path === '/api/auth/session') {
        return [
            200,
            {
                provider: 'better-auth',
                methods: {
                    passkey: true,
                    password: true,
                    providers: [],
                    signUp: true,
                    emailReset: true,
                    signInLink: true,
                },
            },
        ];
    }
    return [404, { error: 'Not found.' }];
};

let host: HTMLElement;
let root: Root | undefined;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    signedIn = true;
    Element.prototype.scrollIntoView ??= () => {};
    window.matchMedia = (query: string) =>
        ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as never;
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    );
    vi.stubGlobal('fetch', async (input: string) => {
        const file = /^\/i18n\/en-XA\/(.+)\.test\.json$/.exec(String(input));
        if (file) {
            return ON_DEMAND.includes(file[1]!) ||
                HEADER_ON_DEMAND.includes(file[1]!) ||
                LIVE_CHAT.includes(file[1]!) ||
                loadsOnDemand(file[1]!) ||
                MODULES_ELSEWHERE.includes(file[1]!)
                ? Response.json(pseudo(file[1]!))
                : new Response('', { status: 404 });
        }
        const [status, body] = respond(new URL(input, 'http://app.test').pathname);
        return Response.json(body, { status });
    });
    host = document.createElement('div');
    document.body.append(host);
});
afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    host.remove();
    vi.unstubAllGlobals();
});

/** What a person reads in `node`, without the parts `skip` names (other modules'). */
function readable(node: Element, skip: readonly string[] = []) {
    const copy = node.cloneNode(true) as Element;
    for (const selector of skip) {
        for (const element of copy.querySelectorAll(selector)) {
            element.remove();
        }
    }
    const attributes = [...copy.querySelectorAll('[aria-label], [title], [placeholder], [alt]')].flatMap((element) =>
        ['aria-label', 'title', 'placeholder', 'alt']
            .map((name) => element.getAttribute(name))
            .filter((value): value is string => !!value),
    );
    return [copy.textContent ?? '', ...attributes];
}

/** The English left once every pseudo-locale string (in brackets) and the fixtures' words are taken out. */
function untranslated(texts: readonly string[]) {
    return texts.flatMap((text) => {
        let rest = text;
        for (let before = ''; before !== rest;) {
            before = rest;
            rest = rest.replace(/\[[^[\]]*\]/g, ' ');
        }
        for (const fixture of [...SHARED_TEXT, ...FIXTURE_TEXT]) {
            rest = rest.replaceAll(fixture, ' ');
        }
        return [...rest.matchAll(/\p{L}{2,}/gu)].map((match) => match[0]);
    });
}

async function settle(ticks = 8) {
    for (let tick = 0; tick < ticks; tick++) {
        await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
}

async function open(path: string) {
    const router = createTestRouter(path, {
        services: () => ({ ...fetchServices(), i18n: async (namespaces) => pseudoPage(namespaces) }),
    });
    root = createRoot(host);
    await act(async () => root!.render(<RouterProvider router={router} />));
    await settle();
}

const $ = (selector: string) => {
    const found = document.querySelector(selector);
    expect(found, selector).not.toBeNull();
    return found!;
};

// The Soul's part names and hints are packages/shared's (SOUL_LABELS, SOUL_HINTS).
const SOUL_SKIP: string[] = [];
SHARED_TEXT.push(...Object.values(SOUL_LABELS), ...Object.values(SOUL_HINTS));

// The header's slots hold other modules' buttons (Ask a socio, Report issue).
const HEADER_SKIP = ['[data-slot="header-actions"]'];

it('loads on demand only what no route inlines, and every shell and chat namespace has a home', () => {
    const own = readdirSync(locales)
        .map((name) => name.slice(0, -'.json'.length))
        .filter(shellOrChat);
    expect(own.filter((ns) => !inlined.has(ns)).sort()).toEqual(ON_DEMAND);
    for (const id of ['home', 'shell:signed-out', 'chat:thread', 'chat:dot', 'chat:dot-home', 'chat:dot-soul']) {
        expect(routes[id], id).toBeDefined();
    }
});

it('renders the sign-in screen in en-XA with only its namespaces', async () => {
    signedIn = false;
    await open('/');
    const main = $('main');
    expect(main.querySelector('form')).not.toBeNull();
    expect(untranslated(readable(main))).toEqual([]);
});

/** Types into `input` as a person would. */
const fill = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
};

it.each([
    ['/', ['input[type="email"]', 'input[type="password"]']],
    ['/reset-password?token=t1', ['input[type="password"]', 'input[type="password"] ~ input[type="password"]']],
])(
    'words Better Auth’s refusal on the sign-in screen at %s in en-XA, from the errors it loads on demand',
    async (path, inputs) => {
        signedIn = false;
        await open(path);
        const form = $('main form') as HTMLFormElement;
        for (const selector of inputs) {
            const input = form.querySelector<HTMLInputElement>(selector)!;
            act(() => fill(input, input.type === 'email' ? 'ada@example.test' : 'correct-horse-battery'));
        }
        await act(async () => form.requestSubmit());
        await settle();
        const alert = $('main [role="alert"]');
        expect(alert.textContent).toMatch(/^\[/);
        expect(untranslated(readable(alert))).toEqual([]);
    },
);

it('renders Home, the header and the chat sidebar in en-XA with only their namespaces', async () => {
    await open('/');
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    // What's new and the widgets are other modules'. The launcher's cards
    // are the modules' titles and descriptions (modules, modules.details):
    // a card shows its description up to the first comma, which cuts a
    // pseudo-locale string's closing bracket, so they're read on their own.
    expect(
        untranslated(
            readable($('[data-slot="home"]'), [
                '[data-slot="module-card"]',
                '[data-slot="home-whats-new"]',
                '[data-slot="home-glance"]',
            ]),
        ),
    ).toEqual([]);
    const cards = [...document.querySelectorAll('[data-slot="module-card"]')];
    expect(cards.length).toBeGreaterThan(5);
    for (const card of cards) {
        const id = card.getAttribute('data-module')!;
        expect(untranslated([card.querySelector('[data-slot="module-card-title"]')!.textContent!]), id).toEqual([]);
        expect(card.querySelector('[data-slot="module-card-description"]')!.textContent, id).toMatch(/^\[/);
        expect(untranslated([card.getAttribute('title')!]), id).toEqual([]);
    }
    expect(untranslated(readable($('[data-nav="chat-socios"]')))).toEqual([]);
    expect(untranslated(readable($('[data-nav="chat-recent"]')))).toEqual([]);
});

it.each(['/', '/dots/d1', '/chats/c1'])(
    'renders the sidebar’s module items, their labels and badges, in en-XA from the root’s namespaces on %s',
    async (path) => {
        await open(path);
        const items = [...document.querySelectorAll('[data-sidebar="sidebar"] [data-nav-module]')];
        expect(items.map((item) => item.getAttribute('data-nav-module'))).toEqual(
            expect.arrayContaining(['memories', 'issues', 'telegram', 'settings', 'help']),
        );
        for (const item of items) {
            expect(item.textContent, item.getAttribute('data-nav-module')!).toMatch(/^\[/);
            expect(untranslated(readable(item)), item.getAttribute('data-nav-module')!).toEqual([]);
        }
        // Telegram's status badge is the modules' words too.
        expect($('[data-nav-module="telegram"] [data-sidebar="menu-badge"]').textContent).toMatch(/^\[/);
        // And all the sidebar's own words (shell.sidebar): its sections, New
        // chat, Search, the brand's link and the rail along its edge.
        expect(document.querySelectorAll('[data-sidebar="sidebar"] [data-section]').length).toBeGreaterThan(2);
        expect(untranslated(readable($('[data-slot="sidebar"]')))).toEqual([]);
        expect($('[data-slot="sidebar-rail"]').getAttribute('title')).toMatch(/^\[/);
        // The header's sidebar button: its name and its tooltip.
        const toggle = $('[data-slot="app-header"] [data-slot="sidebar-trigger"]');
        expect(toggle.getAttribute('aria-label')).toMatch(/^\[/);
        expect(toggle.getAttribute('title')).toMatch(/^\[.*\] \(⌘B \/ Ctrl\+B\)\]$/);
    },
);

it('says the server still needs setting up in en-XA, under the workspace’s name', async () => {
    const before = { configured: state.configured, missing: workspace.setup.missing };
    Object.assign(state, { configured: false });
    workspace.setup.missing = ['model'];
    try {
        await open('/');
        const brand = $('[data-sidebar="sidebar"] a[href="/"]');
        expect(brand.textContent).toMatch(/\[/);
        expect(untranslated(readable(brand))).toEqual([]);
        expect(brand.getAttribute('aria-label')).toMatch(/^\[/);
    } finally {
        Object.assign(state, { configured: before.configured });
        workspace.setup.missing = before.missing;
    }
});

it('renders a socio’s home page in en-XA with only its namespaces', async () => {
    await open('/dots/d1');
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    // Other modules' panels (approvals, issues, goals, schedules) and apps fill its slots.
    const others = [
        '[data-slot="dot-panel"]:not([data-panel="active-chats"], [data-panel="running"], [data-panel="archived-chats"], [data-panel="recent-runs"])',
        '[data-slot="dot-apps"]',
    ];
    expect(untranslated(readable($('[data-slot="app-body"]'), others))).toEqual([]);
});

it('renders a socio’s Soul in en-XA with only its namespaces: the version in use, its history and the editor', async () => {
    await open('/dots/d1/soul');
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    $('[data-slot="soul-current"]');
    $('[data-slot="soul-history"]');
    // A past version's changes, then the editor.
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-slot="soul-version"] button')) {
        await act(async () => button.click());
    }
    await settle();
    expect(untranslated(readable($('[data-slot="app-body"]'), SOUL_SKIP))).toEqual([]);
    const edit = document.querySelector<HTMLButtonElement>('[data-slot="soul-current"] button');
    await act(async () => edit!.click());
    await settle();
    $('[data-slot="soul-editor"]');
    expect(untranslated(readable($('[data-slot="app-body"]'), SOUL_SKIP))).toEqual([]);
});

it.each(['/chats/c1', '/dots/d1/new'])('renders the chat page %s in en-XA with only its namespaces', async (path) => {
    await open(path);
    await settle(20);
    // The live chat (or a new chat's composer), not its loading state.
    expect(document.querySelector('[data-slot="app-body"] textarea'), path).not.toBeNull();
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    const body = $('[data-slot="app-body"]');
    expect(untranslated(readable(body))).toEqual([]);
});

it('loads a chat’s namespaces together with its data when navigating to it, never after', async () => {
    // Every loader's dictionaries arrive a moment after it asks, so what
    // starts after one has answered is a step behind it.
    const events: string[] = [];
    let route = 0;
    const router = createTestRouter('/', {
        services: () => ({
            ...fetchServices(),
            i18n: async (namespaces) => {
                const id = `data${++route}`;
                events.push(`${id} asked`);
                await new Promise((resolve) => setTimeout(resolve, 30));
                events.push(`${id} answered`);
                return pseudoPage(namespaces);
            },
        }),
    });
    const fetching = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
        const file = /^\/i18n\/en-XA\/(.+)\.test\.json$/.exec(String(input));
        if (file) {
            events.push(`namespace ${file[1]}`);
        }
        return fetching(input, init);
    });
    root = createRoot(host);
    await act(async () => root!.render(<RouterProvider router={router} />));
    await settle();
    // The first load: the root's and Home's loaders both ask before either
    // answers (the shell's asks only signed out).
    const first = events.indexOf(events.find((event) => event.endsWith('answered'))!);
    expect(events.slice(0, first).filter((event) => event.endsWith('asked'))).toHaveLength(2);
    events.length = 0;
    await act(async () => router.navigate('/chats/c1'));
    await settle(20);
    expect($('[data-slot="app-body"] textarea')).not.toBeNull();
    // Only the chat's loader runs (the root's and the shell's hold), and what
    // the page loads on demand (the live chat's, its call's and dictation's,
    // the reactions', the approval cards', a room's, the chat's error messages but errors.workspace, which Home's socio menu loaded) starts with it: no namespace is asked for after its data.
    expect(events.filter((event) => event.startsWith('data'))).toEqual(['data3 asked', 'data3 answered']);
    const answered = events.indexOf('data3 answered');
    const namespaces = events.filter((event) => event.startsWith('namespace'));
    expect(namespaces.sort()).toEqual([
        'namespace approvals.capabilities',
        'namespace approvals.card',
        'namespace chat.composer',
        'namespace chat.model',
        'namespace chat.report',
        'namespace errors.common',
        'namespace errors.context',
        'namespace errors.skills',
        'namespace errors.turns',
        'namespace rooms',
        'namespace settings.shared',
        'namespace voice',
    ]);
    for (const event of namespaces) {
        expect(events.indexOf(event), event).toBeLessThan(answered);
    }
});

it('opens the palette, the Help menu and the connection details with their on-demand words', async () => {
    await open('/');
    await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    });
    await settle();
    const palette = $('[role="dialog"]');
    // Its rows too: Go to a module, the modules' commands (modules.details, Home inlines them).
    expect(palette.querySelectorAll('[cmdk-item]').length).toBeGreaterThan(5);
    expect(untranslated(readable(palette))).toEqual([]);
    await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    });
    await settle();
    await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    });
    await settle();
    expect(untranslated(readable($('[data-slot="shortcuts-dialog"]')))).toEqual([]);
});

it('opens the palette away from Home with the modules’ words loaded on demand', async () => {
    await open('/dots/d1');
    await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    });
    await settle();
    const palette = $('[role="dialog"]');
    expect([...palette.querySelectorAll('[cmdk-item]')].map((row) => row.textContent)).toEqual(
        expect.arrayContaining([expect.stringMatching(/^\[.*Ṁéɱöŕîéš/)]),
    );
    expect(untranslated(readable(palette))).toEqual([]);
});

it('switches the modules’ titles with the language, keeping the palette’s typing, and loads nothing again', async () => {
    await open('/');
    const i18n = getI18n();
    // en-US's words at hand, as a page that loaded them has them.
    for (const ns of [...routes.root!, ...routes.home!, ...ON_DEMAND, ...SHARED, ...MODULES_ELSEWHERE]) {
        i18n.addResourceBundle('en-US', ns, JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')), true, true);
    }
    await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    });
    await settle();
    const input = $('[role="dialog"] input') as HTMLInputElement;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'mem');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
    const item = $('[data-sidebar="sidebar"] [data-nav-module="memories"]');
    expect(item.textContent).toMatch(/^\[/);
    const asked: string[] = [];
    const fetching = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
        asked.push(String(input));
        return fetching(input, init);
    });
    await act(async () => void (await i18n.changeLanguage('en-US')));
    await settle();
    // The same sidebar item and palette, now in English, with what was typed.
    expect($('[data-sidebar="sidebar"] [data-nav-module="memories"]')).toBe(item);
    expect(item.querySelector('[data-slot="sidebar-menu-button"] span')!.textContent).toBe('Memories');
    expect($('[data-nav-module="telegram"] [data-sidebar="menu-badge"]').textContent).toBe('online');
    expect($('[role="dialog"] input')).toBe(input);
    expect(input.value).toBe('mem');
    expect([...document.querySelectorAll('[role="dialog"] [cmdk-item]')].map((row) => row.textContent)).toContain(
        'Go to Memories',
    );
    expect(asked.filter((url) => url.startsWith('/i18n/'))).toEqual([]);
});

/** A server render with the root's namespaces only (its instance has no backend). */
function serverRender(node: ReactNode) {
    const server = createReactI18n({
        locale: 'en-XA',
        resources: { 'en-XA': Object.fromEntries(routes.root!.map((ns) => [ns, pseudo(ns)])) },
        namespaces: routes.root!,
    });
    return renderToString(<I18nextProvider i18n={server}>{node}</I18nextProvider>);
}

it('renders nothing on the server for what loads on demand, never its keys', async () => {
    const { AddDeviceDialog } = await import('../src/shell/AddDeviceDialog');
    const { GetTheAppDialog } = await import('../src/shell/GetTheApp');
    const { ThemeSubmenu } = await import('../src/components/theme-toggle');
    expect(serverRender(<AddDeviceDialog onClose={() => {}} />)).toBe('');
    expect(serverRender(<GetTheAppDialog link="https://example.com/w/app" onClose={() => {}} />)).toBe('');
    expect(serverRender(<ThemeSubmenu />)).toBe('');
});

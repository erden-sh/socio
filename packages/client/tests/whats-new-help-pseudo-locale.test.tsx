// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { createReactI18n, I18nextProvider } from '@socio/i18n/react';
import ROUTES from '@socio/i18n/route-namespaces.json';
import type { AgentGrantAdminView } from '@socio/shared/agent-grants';
import type { DocsScreen, DocsTree } from '@socio/shared/docs';
import type { DotAdminDetail, DotAdminRow } from '@socio/shared/dot-admin-types';
import type { LearningContainerDetail, LearningContainerSummary, LearningSocioSettings } from '@socio/shared/learning';
import type { EpisodesState, MemoriesState } from '@socio/shared/memory';
import type { State, WorkspaceState } from '@socio/shared/types';
import type { PersonReleases as Seen } from '@socio/shared/updates/release-seen';
import type { PageI18n } from '@socio/shared/web/web';

import { DocsNotFound, DocsView } from '../src/modules/docs/Docs.route';
import { openGuides } from '../src/modules/onboarding/events';
import { PersonReleases } from '../src/modules/whats-new/PersonReleases';
import { forgetWhatsNew } from '../src/modules/whats-new/use-whats-new';
import { WhatsNewPanel } from '../src/modules/whats-new/WhatsNewMenu';
import { CurrentUser } from '../src/shell/current-user';
import { ShellContext, type Shell } from '../src/shell/shell-context';

import { fetchServices, createTestRouter } from './helpers/app-router';

// What's new, Socios, Connected agents, Learning, Memories, the guides and
// Help (modules/whats-new, dots, agents, learning, memories, onboarding,
// help) in en-XA, the pseudo-locale, through the app's real routes: each
// route asks for its namespaces (route-namespaces.json) and gets them in
// en-XA, nothing more, and what loads on demand comes from this server's
// files (the fetch below). Text that stays plain English was never
// translated, and a raw key means a route doesn't inline what its page
// shows. Names, ids, a model's words and the server's own lines are data:
// FIXTURE_TEXT names them.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

vi.setConfig({ testTimeout: 30_000 });

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const locales = join(import.meta.dirname, '../../i18n/locales/en-US');
const routes = ROUTES as unknown as Record<string, string[]>;
const pseudo = (ns: string) =>
    pseudoDictionary(JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Dictionary);
const inlined = new Set(
    Object.entries(routes)
        .filter(([id]) => !id.startsWith('$'))
        .flatMap(([, namespaces]) => namespaces),
);
const OWN = /^(whats-new|dots|agents|learning|memories|onboarding|docs|help)(\.|$)/;

// What loads on demand: this server's files, which the manifest names and
// the fetch below serves. Named here rather than worked out from
// route-namespaces.json, so a namespace a route should inline but doesn't
// stays missing, and its keys show.
const ON_DEMAND = [
    'dots.parts',
    'help',
    'learning.review',
    'learning.widget',
    'memories.dialogs',
    'onboarding',
    'onboarding.tour',
    'whats-new',
];
// Also served: what other modules load on demand on these pages (the
// header's status and Help menu, the Report issue item), so they never show
// keys whenever they come.
const SERVED = [...ON_DEMAND, 'shell.status', 'shell.help', 'issues.slots', 'issues.report', 'issues.form'];
const manifest = {
    release: '1.0.0',
    locales: {
        'en-XA': {
            coverage: 1,
            ns: Object.fromEntries(
                readdirSync(locales)
                    .map((name) => name.slice(0, -'.json'.length))
                    .filter((ns) => !inlined.has(ns) || SERVED.includes(ns))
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

const now = Date.UTC(2026, 10, 20, 12);
const TIME_ZONE = 'UTC';
const DAY = 86_400_000;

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
    spaces: [{ id: 's1', name: 'Gamma', description: '', createdAt: 1 }],
    dots: [{ id: 'd1', name: 'Bob', instructions: 'Kappa', spaceId: 's1', spaceIds: ['s1'], createdAt: 1 }],
    conversations: [{ id: 'c1', dotId: 'd1', ownerId: 'u-ada', title: 'Delta', createdAt: 2 }],
    setup: { model: true, voice: false, telegram: 'not_configured', missing: [] },
    calls: [],
    // Guides seen: the offer stays away until a test asks for the list.
    preferences: { onboarding: { 'getting-started': { version: 1, status: 'dismissed', stepId: 'welcome' } } },
    permissions: { createSpaces: true },
} as unknown as WorkspaceState;

// ── Learning ─────────────────────────────────────────────────────────────

const run = {
    id: 'r1',
    trigger: 'intent',
    status: 'succeeded',
    startedAt: now - DAY,
    threads: 5,
    proposals: 2,
    dropped: 3,
    dropReasons: { rejected: 1, 'model-private': 1, 'no-evidence': 1 },
    skipped: 1,
    inputTokens: 1_000,
    outputTokens: 234,
    costUsd: 0.0123,
    error: null,
};
const SUMMARY: LearningContainerSummary = {
    id: 'epsilon',
    dots: [{ id: 'd1', name: 'Bob', delivery: true }],
    newEvidence: 2,
    pendingProposals: 1,
    published: 1,
    running: true,
    lastRun: run,
};
const CONTAINER: LearningContainerDetail = {
    id: 'epsilon',
    newEvidence: 2,
    running: false,
    configured: true,
    runs: [run],
    proposals: [
        {
            id: 'p1',
            name: 'zeta',
            description: 'Theta',
            evidenceThreadIds: ['t1'],
            status: 'pending',
            createdAt: now - DAY,
        },
        {
            id: 'p2',
            name: 'iota',
            description: 'Theta',
            evidenceThreadIds: ['t1', 't2'],
            status: 'rejected',
            createdAt: now - 2 * DAY,
        },
    ],
    proposalsCursor: 'more',
    published: [{ name: 'kappa', description: 'Theta', revision: 2 }],
    revision: 2,
    pinned: 1,
    delivered: 1,
    triage: {
        enabled: true,
        available: true,
        version: 'lambda',
        passed: false,
        threshold: 0.9,
        perDay: 200,
        callsToday: 3,
        tokensToday: 1_200,
        costToday: 0.5,
        golden: 4,
        intentRecurrence: 5,
        threads: [
            {
                threadId: 't1',
                title: 'Delta',
                finishedAt: 10,
                pending: true,
                label: null,
                score: 0.82,
                applied: false,
                intent: null,
            },
            {
                threadId: 't2',
                title: '',
                finishedAt: 9,
                pending: false,
                label: { value: 'one-off', source: 'admin', at: 5 },
                score: null,
                applied: false,
                intent: null,
            },
        ],
    },
} as unknown as LearningContainerDetail;
const PROPOSAL = {
    proposal: {
        id: 'p1',
        name: 'zeta',
        description: 'Theta',
        skillMd: '# Theta',
        rationale: 'Theta',
        evidenceThreadIds: ['t1'],
        status: 'pending',
        createdAt: now - DAY,
    },
    evidence: [
        {
            threadId: 't1',
            title: 'Delta',
            ownerId: null,
            triage: { label: 'repeatable', source: 'model', score: 0.9, intent: null },
            messages: [{ role: 'user', content: 'Theta' }],
        },
    ],
    current: { revision: 2, description: 'Theta', skillMd: '# Iota' },
};
const SCOPES: LearningSocioSettings[] = [
    { id: 'd1', name: 'Bob', learningContainerId: 'epsilon', skillDeliveryEnabled: true },
];

// ── Memories ─────────────────────────────────────────────────────────────

const MEMORIES: MemoriesState = {
    profile: {
        fields: { name: 'Ada', timezone: 'Europe/Madrid', style: 'Theta' },
        shareable: true,
        timezoneDetected: true,
        updatedAt: now - DAY,
    },
    proposals: [
        {
            id: 'm1',
            text: 'Theta',
            status: 'proposed',
            source: 'notes',
            shareable: false,
            dotId: 'd1',
            threadId: 'c1',
            createdAt: now - DAY,
            updatedAt: now - DAY,
            confirmedAt: null,
        },
    ],
    memories: [
        {
            id: 'm2',
            text: 'Iota',
            status: 'active',
            source: 'person',
            shareable: true,
            dotId: 'd1',
            threadId: null,
            createdAt: now - DAY,
            updatedAt: now - DAY,
            confirmedAt: now - DAY,
        },
        {
            id: 'm3',
            text: 'Kappa',
            status: 'active',
            source: 'dot',
            shareable: false,
            dotId: 'gone',
            threadId: null,
            createdAt: now - DAY,
            updatedAt: now - DAY,
            confirmedAt: now - DAY,
        },
    ],
    timeZoneMoved: 'Europe/Madrid',
} as unknown as MemoriesState;
const EPISODES: EpisodesState = {
    episodes: [
        {
            id: 'e1',
            kind: 'fact',
            label: null,
            text: 'Theta',
            dotId: 'd1',
            threadId: 'c1',
            occurredAt: now - DAY,
            createdAt: now - DAY,
        },
        {
            id: 'e2',
            kind: 'summary',
            label: null,
            text: 'Iota',
            dotId: 'd1',
            threadId: 'gone',
            occurredAt: now - DAY,
            createdAt: now - DAY,
        },
    ],
    total: 2,
    retentionDays: 90,
} as unknown as EpisodesState;

// ── Socios and connected agents ──────────────────────────────────────────

const dot = { ...workspace.dots[0]!, soul: { version: 3 } } as never;
const ROW: DotAdminRow = { dot, ownerName: null, conversations: 2, people: 1, lastActivityAt: now - DAY };
const DOT_DETAIL: DotAdminDetail = {
    row: { ...ROW, ownerName: 'Ada' },
    spaces: [{ id: 's1', name: 'Gamma' }],
    conversations: [{ id: 'c1', ownerId: 'u-ada', createdAt: now - DAY }],
    goals: { active: 1, total: 2 },
    filings: 1,
    activity: [
        { at: now - DAY, kind: 'turn', actor: 'd1', onBehalfOf: 'u-ada', summary: 'Theta' },
        { at: now - DAY, kind: 'settings', actor: 'u-ada', onBehalfOf: null, summary: 'Iota' },
    ],
    next: { before: 1, skip: 1 },
    users: { 'u-ada': 'Ada', d1: 'Bob' },
};
const GRANTS: AgentGrantAdminView[] = [
    {
        grantId: 'g1',
        userId: 'u-ada',
        personName: 'Ada',
        clientId: 'x',
        clientName: 'Mu',
        clientDomain: 'example.test',
        localApp: false,
        label: 'Nu',
        scopes: [],
        createdAt: now - DAY,
        lastUsedAt: null,
        expiresAt: null,
        revokedAt: null,
        revokedBy: null,
    } as AgentGrantAdminView,
];

// Names, ids and what the server or a model wrote: data, never translated.
const FIXTURE_TEXT = [
    'Alpha',
    'Gamma',
    'Delta',
    'Epsilon',
    'epsilon',
    'Zeta',
    'zeta',
    'Theta',
    'Iota',
    'iota',
    'Kappa',
    'kappa',
    'Lambda',
    'lambda',
    'Mu',
    'Nu',
    'Bob',
    'Ada',
    'Europe/Madrid',
    'example.test',
];
// Other modules' words around these pages (the shell's own controls).
const SHARED_TEXT = ['Toggle Sidebar', 'Collapse sidebar', 'breadcrumb', 'Close', 'Ctrl'];

/** The words Intl itself writes for en-XA: month names and day periods. */
const INTL_WORDS = (() => {
    const words = new Set<string>();
    for (let day = 0; day < 366; day += 1) {
        const at = Date.UTC(2026, 0, 1 + day);
        for (const month of ['long', 'short'] as const) {
            for (const part of new Intl.DateTimeFormat('en-XA', { timeZone: TIME_ZONE, month }).formatToParts(at)) {
                if (part.type === 'month') {
                    words.add(part.value);
                }
            }
        }
    }
    for (let hour = 0; hour < 24; hour += 1) {
        for (const part of new Intl.DateTimeFormat('en-XA', {
            timeZone: TIME_ZONE,
            hour: 'numeric',
            hour12: true,
        }).formatToParts(Date.UTC(2026, 0, 1, hour))) {
            if (part.type === 'dayPeriod') {
                words.add(part.value);
            }
        }
    }
    return words;
})();

const respond = (path: string, method: string): [number, unknown] => {
    const answers: Record<string, unknown> = {
        '/api/workspace': workspace,
        '/api/state': state,
        '/api/learning/containers': [SUMMARY],
        '/api/learning/containers/epsilon': CONTAINER,
        '/api/learning/proposals/p1': PROPOSAL,
        '/api/learning/settings': SCOPES,
        '/api/memories': MEMORIES,
        '/api/memories/episodes': EPISODES,
        '/api/admin/dots': { dots: [ROW] },
        '/api/admin/dots/d1': DOT_DETAIL,
        '/api/admin/agent-grants': { grants: GRANTS, settings: { allowedDomains: ['example.test'] } },
        '/api/admin/people/u-ada/releases': {
            userId: 'u-ada',
            lastSeen: '1.2.0',
            views: [{ version: '1.2.0', firstSeenAt: now - DAY }],
        } satisfies Seen,
        '/api/releases': { releases: [], nextCursor: null, current: '1.2.0' },
        '/api/releases/seen': { lastSeen: '1.2.0' },
        '/api/whats-new/plugins': { apiVersion: 1, plugins: [] },
    };
    if (method === 'GET' && path in answers) {
        return [200, answers[path]];
    }
    if (method !== 'GET') {
        return [200, {}];
    }
    return [404, { error: '—' }];
};

let hostElement: HTMLElement;
let root: Root | undefined;
let fetched: string[] = [];
const zone = process.env.TZ;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    process.env.TZ = TIME_ZONE;
    fetched = [];
    forgetWhatsNew();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    Element.prototype.scrollIntoView ??= () => {};
    Element.prototype.hasPointerCapture ??= () => false;
    window.matchMedia = (query: string) =>
        ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as never;
    vi.stubGlobal('EventSource', undefined);
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const file = /^\/i18n\/en-XA\/(.+)\.test\.json$/.exec(String(input));
        if (file) {
            fetched.push(file[1]!);
            return SERVED.includes(file[1]!) ? Response.json(pseudo(file[1]!)) : new Response('', { status: 404 });
        }
        const url = new URL(input, 'http://app.test');
        const [status, body] = respond(url.pathname, init?.method ?? 'GET');
        return Response.json(body, { status });
    });
    hostElement = document.createElement('div');
    document.body.append(hostElement);
});
afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    hostElement.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.useRealTimers();
    if (zone === undefined) {
        delete process.env.TZ;
    } else {
        process.env.TZ = zone;
    }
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
        for (const fixture of [...SHARED_TEXT, ...FIXTURE_TEXT].sort((a, b) => b.length - a.length)) {
            rest = rest.replaceAll(fixture, ' ');
        }
        return [...rest.matchAll(/\p{L}{2,}/gu)].map((match) => match[0]).filter((word) => !INTL_WORDS.has(word));
    });
}

async function settle(ticks = 12) {
    for (let tick = 0; tick < ticks; tick++) {
        await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
}

async function until(check: () => boolean, what: string) {
    for (let tick = 0; tick < 300; tick++) {
        if (check()) {
            return;
        }
        await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}

/** A help article whose words are data (an article stays in English). */
const DOCS_TREE: DocsTree = {
    name: 'Alpha',
    children: [{ type: 'folder', name: 'Gamma', children: [{ type: 'page', name: 'Delta', url: '/docs/delta' }] }],
};
const DOCS_PAGE: DocsScreen = {
    page: {
        url: '/docs/delta',
        title: 'Delta',
        description: 'Theta',
        body: {
            type: 'root',
            children: [
                {
                    type: 'element',
                    tagName: 'h2',
                    properties: { id: 'iota' },
                    children: [{ type: 'text', value: 'Iota' }],
                },
                { type: 'element', tagName: 'p', properties: {}, children: [{ type: 'text', value: 'Kappa' }] },
            ],
        },
        toc: [{ title: 'Iota', url: '#iota', depth: 2 }],
    },
    tree: DOCS_TREE,
};

async function open(path: string, routeAsks: string[][] = []) {
    const router = createTestRouter(path, {
        services: () => ({
            ...fetchServices(),
            i18n: async (namespaces) => {
                routeAsks.push([...namespaces]);
                return pseudoPage(namespaces);
            },
        }),
    });
    root = createRoot(hostElement);
    await act(async () => root!.render(<RouterProvider router={router} />));
    await settle();
    return router;
}

const $ = (selector: string) => {
    const found = document.querySelector(selector);
    expect(found, selector).not.toBeNull();
    return found!;
};

const click = async (element: Element) => {
    await act(async () => (element as HTMLElement).click());
    await settle(4);
};

// The header's slots hold other modules' buttons (Ask a socio, Report issue).
const HEADER_SKIP = ['[data-slot="header-actions"]'];

/** Every dialog open now reads in en-XA. */
function dialogsRead() {
    const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
    expect(dialogs.length).toBeGreaterThan(0);
    for (const dialog of dialogs) {
        expect(untranslated(readable(dialog))).toEqual([]);
    }
}

it('inlines each page’s words, and loads the rest on demand', () => {
    const own = readdirSync(locales)
        .map((name) => name.slice(0, -'.json'.length))
        .filter((ns) => OWN.test(ns));
    expect(own.filter((ns) => !inlined.has(ns)).sort()).toEqual(ON_DEMAND);
    expect(routes['learning']).toEqual(['learning']);
    expect(routes['memories']).toEqual(['memories', 'memories.episodes']);
    expect(routes['admin-dots']).toEqual(['dots']);
    expect(routes['admin-dot']).toEqual(['dots']);
    expect(routes['admin-agents']).toEqual(['agents']);
    expect(routes['docs']).toEqual(['docs']);
    expect(routes.root!.filter((ns) => OWN.test(ns))).toEqual([]);
});

it('renders Learning in en-XA, a proposal’s review and the scopes form loaded on demand', async () => {
    const routeAsks: string[][] = [];
    await open('/learning', routeAsks);
    expect(routeAsks).toContainEqual(routes['learning']);
    await until(() => !!document.querySelector('[data-slot="learning-triage"]'), 'the container');
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    expect(untranslated(readable($('[data-slot="learning-page"]')))).toEqual([]);
    // A proposal's review.
    const name = [...document.querySelectorAll('[data-slot="learning-proposal"] button')].find(
        (button) => button.textContent === 'zeta',
    )!;
    await click(name);
    await until(() => !!document.querySelector('[data-slot="learning-review"]'), 'the review');
    expect(fetched).toContain('learning.review');
    expect(untranslated(readable($('[data-slot="learning-page"]')))).toEqual([]);
    // Manage scopes.
    await click($('[data-slot="learning-page"] section button'));
    await until(() => !!document.querySelector('#learning-scope-id'), 'the scopes form');
    expect(untranslated(readable($('[data-slot="learning-page"]')))).toEqual([]);
});

it('renders Memories in en-XA, with its episodes, and its dialogs loaded on demand', async () => {
    const routeAsks: string[][] = [];
    await open('/memories', routeAsks);
    expect(routeAsks).toContainEqual(routes['memories']);
    await until(() => !!document.querySelector('[data-slot="episode-list"]'), 'the episodes');
    await until(() => !!document.querySelector('[data-slot="time-zone-moved"]'), 'the time zone note');
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    expect(untranslated(readable($('[data-slot="memories-page"]')))).toEqual([]);
    // Edit profile: the profile's dialog.
    const edit = [...$('[data-slot="memory-profile"]').querySelectorAll('button')].at(-1)!;
    await click(edit);
    await until(() => !!document.querySelector('[data-slot="profile-editor"]'), 'the profile dialog');
    expect(fetched).toContain('memories.dialogs');
    dialogsRead();
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await settle(4);
    // Delete all episodes: its confirmation.
    const all = [...$('[data-slot="memory-episodes"]').querySelectorAll('button')].find(
        (button) => !button.getAttribute('aria-label'),
    )!;
    await click(all);
    await until(() => !!document.querySelector('[data-slot="delete-all-episodes"]'), 'the confirmation');
    // Its Cancel is the shared confirmation's.
    for (const dialog of document.querySelectorAll('[role="alertdialog"]')) {
        expect(untranslated(readable(dialog)).filter((word) => word !== 'Cancel')).toEqual([]);
    }
});

it('renders the admins’ Socios pages in en-XA', async () => {
    const routeAsks: string[][] = [];
    await open('/admin/dots', routeAsks);
    expect(routeAsks).toContainEqual(routes['admin-dots']);
    await until(() => !!document.querySelector('[data-slot="admin-dot-list"]'), 'the list');
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    expect(untranslated(readable($('[data-slot="admin-dots"]')))).toEqual([]);
    root!.unmount();
    root = undefined;
    await open('/admin/dots/d1', routeAsks);
    expect(routeAsks).toContainEqual(routes['admin-dot']);
    await until(() => !!document.querySelector('[data-slot="admin-dot-audit"]'), 'the audit');
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    expect(untranslated(readable($('[data-slot="admin-dot"]')))).toEqual([]);
});

it('renders Connected agents in en-XA, with its disconnect confirmation', async () => {
    const routeAsks: string[][] = [];
    await open('/admin/agents', routeAsks);
    expect(routeAsks).toContainEqual(routes['admin-agents']);
    await until(() => !!document.querySelector('[data-slot="agent-allowlist"]'), 'the grants');
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    expect(untranslated(readable($('[data-slot="admin-agents"]')))).toEqual([]);
    await click($('[data-grant="g1"] button'));
    await until(() => !!document.querySelector('[data-slot="confirm-disconnect-agent"]'), 'the confirmation');
    for (const dialog of document.querySelectorAll('[role="alertdialog"]')) {
        expect(untranslated(readable(dialog)).filter((word) => word !== 'Cancel')).toEqual([]);
    }
});

it('opens the guides’ list in en-XA, its words loaded on demand', async () => {
    await open('/learning');
    await act(async () => openGuides());
    await until(() => !!document.querySelector('[role="dialog"]'), 'the guides');
    expect(fetched).toContain('onboarding');
    dialogsRead();
});

/** An instance with the root's namespaces and `namespaces`, in en-XA, as a page that loaded them has. */
function pseudoInstance(namespaces: readonly string[]) {
    const all = [...routes.root!, ...namespaces];
    return createReactI18n({
        locale: 'en-XA',
        resources: { 'en-XA': Object.fromEntries(all.map((ns) => [ns, pseudo(ns)])) },
        namespaces: all,
    });
}

async function renderWith(namespaces: readonly string[], node: ReactNode) {
    const shell = { workspace, state, admin: true } as unknown as Shell;
    root = createRoot(hostElement);
    await act(async () =>
        root!.render(
            <I18nextProvider i18n={pseudoInstance(namespaces)}>
                <MemoryRouter>
                    <ShellContext.Provider value={shell}>
                        <CurrentUser.Provider value={user}>{node}</CurrentUser.Provider>
                    </ShellContext.Provider>
                </MemoryRouter>
            </I18nextProvider>,
        ),
    );
    await settle(4);
}

it('renders What’s new and a person’s releases in en-XA', async () => {
    await renderWith(['whats-new'], <WhatsNewPanel titleId="t" onClose={() => {}} />);
    expect(untranslated(readable(hostElement))).toEqual([]);
    act(() => root!.unmount());
    root = undefined;
    await renderWith(['whats-new'], <PersonReleases userId="u-ada" name="Ada" />);
    await until(() => !!document.querySelector('[data-slot="person-releases"] li'), 'the releases');
    expect(untranslated(readable(hostElement))).toEqual([]);
});

it.each([
    ['an article', <DocsView key="view" {...DOCS_PAGE} nonce="" />],
    ['the not-found page', <DocsNotFound key="gone" tree={DOCS_TREE} nonce="" />],
])('renders the help center’s frame around %s in en-XA, Fumadocs’ own words included', (_, view) => {
    // As the server renders it: the help center is outside the shell, its
    // words the route's (docs).
    const html = renderToString(
        <I18nextProvider i18n={pseudoInstance(['docs'])}>
            <RouterProvider
                router={createMemoryRouter([{ path: '*', element: view }], { initialEntries: ['/docs'] })}
            />
        </I18nextProvider>,
    );
    const page = document.createElement('div');
    page.innerHTML = html;
    expect(page.querySelector('.socio-docs')).not.toBeNull();
    // Fumadocs' inline styles and scripts aren't read.
    expect(untranslated(readable(page, ['style', 'script']))).toEqual([]);
    expect(page.querySelector('title')?.textContent).toMatch(/^\[/);
});

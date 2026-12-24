// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { createReactI18n, I18nextProvider } from '@socio/i18n/react';
import ROUTES from '@socio/i18n/route-namespaces.json';
import type { ReplyReportsAdminView } from '@socio/shared/chat/reply-reports';
import type { CloudStatus } from '@socio/shared/cloud';
import { CODING_LIMIT_KEYS, CODING_LIMITS, type CodingSettingsState } from '@socio/shared/coding/coding-gateway';
import type { CodingRepositoriesView } from '@socio/shared/coding/coding-repos';
import type {
    CodingHarnessView,
    CodingRuntimeCard,
    CodingSandboxList,
    CodingSandboxSettingsView,
    CodingSessionCard,
    CodingSessionView,
    CodingThreadEventsPage,
    GatewayExchangesPage,
} from '@socio/shared/coding/coding-sessions';
import type { DomainsStatus } from '@socio/shared/domains';
import type { OperatorInferenceState } from '@socio/shared/inference';
import type { OperatorWork } from '@socio/shared/operator';
import type { SearchStatsView } from '@socio/shared/pages/page-search';
import type { ContinuousCopyStatus, State, WorkspaceState } from '@socio/shared/types';
import type { UpdatesView } from '@socio/shared/updates/updates';
import type { PageI18n } from '@socio/shared/web/web';

import { fetchServices, createTestRouter } from './helpers/app-router';

// Coding and Platform (modules/coding, modules/operator) in en-XA, the
// pseudo-locale, through the app's real routes: each route asks for its
// namespaces (route-namespaces.json) and gets them in en-XA, nothing
// more, and what loads on demand (the Platform page's cards, Settings ›
// Coding's lower cards, a coding session's words) comes from this
// server's files (the fetch below). Text that stays plain English was
// never translated, and a raw key means a route doesn't inline what its
// page shows. Code, branches, commands, model ids, settings' names and
// what the server or an agent wrote are data: FIXTURE_TEXT names them.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

vi.setConfig({ testTimeout: 30_000 });

// Radix switches and selects measure themselves.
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

// What loads on demand: this server's files, which the manifest names and
// the fetch below serves. Only these, named here rather than worked out
// from route-namespaces.json, so a namespace a route should inline but
// doesn't stays missing, and its keys show.
const ON_DEMAND = [
    'coding',
    'coding.card',
    'coding.computer',
    'coding.repositories',
    'coding.sandbox',
    'coding.session',
    'operator.cloud',
    'operator.data',
    'operator.domains',
    'operator.updates',
    'operator.work',
];
// Also served: what other modules load on demand on these pages (the
// header's connection badge, the Report issue dialog, Settings' cards, the
// Continuous copy card's line), so they never show keys whenever they come.
const SERVED = [
    ...ON_DEMAND,
    'shell.status',
    'issues.report',
    'issues.form',
    'issues.terms',
    'approvals.card',
    // The approval card's socio-access words and its capabilities' words, which it loads with approvals.card.
    'settings.shared',
    'approvals.capabilities',
    'settings.backups',
];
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

// The page's clock and time zone, fixed: what the fixtures' times read as
// doesn't depend on when or where the test runs (set in beforeEach).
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
    spaces: [],
    dots: [{ id: 'd1', name: 'Bob', instructions: '', spaceId: 's1', spaceIds: [], createdAt: 1 }],
    conversations: [],
    setup: { model: true, voice: false, telegram: 'not_configured', missing: [] },
    calls: [],
    preferences: {},
    permissions: { createSpaces: true },
    flags: { on: ['coding-sessions'], internal: true },
    replyReports: { consent: 'c1' },
} as unknown as WorkspaceState;

// ── Platform ─────────────────────────────────────────────────────────────

const INFERENCE: OperatorInferenceState = {
    backends: [
        {
            id: 'b1',
            kind: 'openai-compatible',
            label: 'Delta',
            enabled: true,
            config: { baseUrl: 'http://model.example.test/v1', model: 'kappa-7' },
            hasApiKey: true,
            capabilities: { acceptsImages: true, maxImages: 4, maxCompletionTokens: 8192, contextWindow: 32_768 },
            // A smaller saved window wins over MODEL_CONTEXT_WINDOW: the page says so (socio-182).
            contextWindow: { tokens: 32_768, source: 'stored', environmentTokens: 262_144 },
            status: 'ready',
            isDefault: true,
            lastTest: { ok: true, detail: 'Upsilon', at: now - DAY },
            createdAt: 1,
            updatedAt: 1,
        },
        {
            id: 'b2',
            kind: 'openai-compatible',
            label: 'Epsilon',
            enabled: false,
            config: { baseUrl: 'http://model.example.test/v1', model: 'kappa-7' },
            hasApiKey: false,
            capabilities: { acceptsImages: false, maxCompletionTokens: 1 },
            status: 'key_unreadable',
            isDefault: false,
            lastTest: { ok: false, detail: 'Upsilon', at: now - DAY },
            createdAt: 1,
            updatedAt: 1,
        },
    ],
    defaultBackendId: 'b1',
    byoKinds: [
        {
            id: 'zeta',
            label: 'Zeta',
            description: 'Sigma',
            allowed: true,
            models: {
                selected: 'm1',
                default: 'm1',
                choices: [
                    { id: 'm1', label: 'Eta', description: 'Sigma' },
                    { id: 'm2', label: 'Theta' },
                ],
                help: 'Sigma',
            },
        },
    ],
} as OperatorInferenceState;
const WORK: OperatorWork = {
    environment: 'development',
    forceStop: true,
    draining: true,
    work: { turns: 2, scheduledTasks: 1, computerActions: 0, jobRuns: 3 },
} as OperatorWork;
const release = (version: string, patch: Partial<UpdatesView['available'][number]> = {}) => ({
    version,
    tag: `v${version}`,
    date: '2026-11-02',
    notesMarkdown: 'Omicron',
    upgrading: ['Omicron'],
    url: 'https://github.com/acme/socio/releases/tag/v1',
    ...patch,
});
const updates = (patch: Partial<UpdatesView> = {}): UpdatesView => ({
    current: { version: '1.0.0', commit: 'abc1234' },
    settings: {
        feed: { kind: 'github', repository: 'acme/socio' },
        checkHours: 24,
        autoApply: false,
        staleDays: 90,
        source: 'settings',
    },
    defaults: { feed: { kind: 'github', repository: 'acme/socio' }, checkHours: 24, autoApply: false, staleDays: 90 },
    token: 'settings',
    check: { running: false, at: now - DAY, ok: true },
    available: [
        release('1.3.0', { security: true, title: 'Omicron' }),
        release('1.2.0', { upgrading: [] }),
        release('1.1.0', { upgrading: null, notesMarkdown: '' }),
    ],
    stale: { reason: 'security', newest: 'v1.3.0', behindDays: 1, staleDays: 90, security: ['v1.3.0'] },
    autoTarget: 'v1.2.0',
    updater: {
        configured: true,
        reachable: true,
        status: {
            stack: 'omega',
            tagKeys: ['IMAGE_TAG', 'WEB_TAG'],
            job: {
                id: 'j1',
                target: 'v0.9.0',
                from: '0.8.0',
                requestedBy: 'auto',
                phase: 'rolled_back',
                startedAt: now - 2 * DAY,
                updatedAt: now - 2 * DAY,
                error: 'Upsilon',
                backup: {} as never,
                steps: [{ at: 1, line: 'Omicron' }],
            },
            history: [],
        },
    },
    preparing: { target: 'v1.3.0', requestedBy: 'u-ada', phase: 'failed', startedAt: now, error: 'Upsilon' },
    backups: { running: false, offsite: true },
    ...patch,
});
const CLOUD: CloudStatus = {
    connection: 'connected',
    issuer: 'https://cloud.example.test',
    deploymentId: 'dep_01',
    deploymentMode: 'hosted',
    scopes: ['reports:write', 'updates:read'],
    enrolledAt: now - 3 * DAY,
    lastSyncAt: null,
} as unknown as CloudStatus;
const REPORTS: ReplyReportsAdminView = {
    available: true,
    sharing: true,
    since: now - DAY,
    by: 'u-eta',
    queued: 2,
    failed: 1,
};
const expires = new Date(now + 80 * DAY).toISOString();
const host = (hostname: string, patch = {}) => ({
    hostname,
    kind: 'custom' as const,
    dnsContent: '10.0.0.10',
    proxyHostId: 4,
    proxyHostOk: true,
    certificate: { id: 3, domains: [hostname], expiresOn: expires },
    createdBy: 'u-ada',
    createdAt: 0,
    updatedAt: 0,
    ...patch,
});
const DOMAINS: DomainsStatus = {
    enabled: true,
    missing: [],
    settings: {
        zone: 'example.test',
        base: 'app.example.test',
        targetIp: '10.0.0.10',
        upstream: 'http://app.example.test:4310',
        npmApiUrl: 'http://npm.example.test/api',
        acmeEmail: false,
    },
    base: {
        ok: false,
        certificate: { id: 1, domains: [], expiresOn: new Date(now - DAY).toISOString() },
        hostnames: [],
    },
    hosts: [
        host('shop.example.test'),
        host('mail.example.test', { proxyHostOk: false, dnsContent: undefined, certificate: undefined }),
        host('blog.example.test', { proxyHostOk: false, proxyHostId: undefined, certificate: { id: 5, domains: [] } }),
    ],
    running: {
        id: 'op-2',
        kind: 'provision',
        hostname: 'shop.example.test',
        actor: 'u-ada',
        status: 'running',
        steps: [{ item: 'dns', name: 'shop.example.test', action: 'created' }],
        startedAt: now,
    },
    ops: [
        {
            id: 'op-1',
            kind: 'ensure_base',
            hostname: 'app.example.test',
            actor: 'u-ada',
            status: 'ok',
            steps: [
                { item: 'dns', name: 'app.example.test', action: 'updated' },
                { item: 'certificate', name: 'app.example.test', action: 'renewed' },
                { item: 'proxy_host', name: 'app.example.test', action: 'created' },
            ],
            startedAt: now - DAY,
        },
        {
            id: 'op-0',
            kind: 'remove',
            hostname: 'old.example.test',
            actor: 'u-ada',
            status: 'failed',
            steps: [{ item: 'dns', name: 'old.example.test', action: 'kept' }],
            error: 'Upsilon',
            startedAt: now - DAY,
        },
    ],
} as unknown as DomainsStatus;
const sizes = { pages: 12, textBytes: 1_500_000, wordBytes: 700_000, trigramBytes: 2_100_000 };
const SEARCH: SearchStatsView = {
    now: sizes,
    revisions: { revisions: 1204, pages: 310, bytes: 8_200_000 },
    days: [
        {
            day: '2026-11-19',
            queries: 1240,
            empty: 31,
            corrected: 12,
            trigram: 80,
            p50: 4.2,
            p95: 9.81,
            p99: null,
            maxMs: 30,
            sizes,
        },
    ],
} as unknown as SearchStatsView;
const COPY: ContinuousCopyStatus = { lastCopiedAt: now - 60_000, lastWriteAt: now - 30_000, behind: false };

// ── Coding ───────────────────────────────────────────────────────────────

const limits = Object.fromEntries(CODING_LIMIT_KEYS.map((key) => [key, CODING_LIMITS[key].default])) as never;
const CODING: CodingSettingsState = {
    models: [
        {
            id: 'lambda',
            label: 'Lambda',
            backendId: 'b2',
            backendLabel: 'Mu',
            backendReady: false,
            backendHost: 'api.example.test',
            upstreamModel: 'lambda-5',
            maxOutputTokens: 8000,
            contextWindow: null,
            acceptsImages: false,
            outsideProviderSetting: null,
            outsideProvider: true,
            enabled: false,
            repositories: ['acme/app'],
            updatedAt: 1,
        },
        {
            id: 'orion',
            label: 'Nu',
            backendId: 'b1',
            backendLabel: null,
            backendReady: true,
            backendHost: null,
            upstreamModel: 'kappa-7',
            maxOutputTokens: 4000,
            contextWindow: 65_536,
            acceptsImages: true,
            outsideProviderSetting: false,
            outsideProvider: false,
            enabled: true,
            repositories: [],
            updatedAt: 1,
        },
    ],
    backends: [
        { id: 'b1', label: 'Mu', model: 'kappa-7', host: '10.0.0.5', outsideByDefault: false, ready: true },
        { id: 'b2', label: 'Xi', model: 'lambda-5', host: null, outsideByDefault: true, ready: false },
    ],
    limits,
    limitDefaults: limits,
    usage: {
        persons: [{ id: 'u-ada', label: 'Ada', requests: 3, promptTokens: 1200, completionTokens: 40 }],
        socios: [],
        models: [{ id: 'lambda', label: 'Lambda', requests: 3, promptTokens: 1200, completionTokens: 40 }],
    },
} as unknown as CodingSettingsState;
const HARNESSES: CodingHarnessView[] = [
    {
        id: 'opencode',
        label: 'Pi',
        route: 'gateway',
        default: true,
        personalPlans: true,
        disabled: false,
        terms: { plans: 'Sigma', checkedAt: null, url: 'https://example.test/terms' },
    },
    {
        id: 'rho-code',
        label: 'Rho',
        route: 'subscription',
        default: false,
        personalPlans: false,
        disabled: true,
        terms: { plans: 'Sigma', checkedAt: '2026-11-01', url: 'https://example.test/terms' },
    },
] as unknown as CodingHarnessView[];
const gitLimits = {
    gitRequestsPerMinute: 30,
    tokensPerHour: 1000,
    tokensPerSessionHour: 200,
    extractMaxMb: 50,
    extractMaxFiles: 20000,
    extractRetentionHours: 24,
};
const REPOSITORIES: CodingRepositoriesView = {
    repositories: [
        {
            repository: 'acme/app',
            baseBranches: ['main'],
            branchPrefix: 'socio',
            push: true,
            pushChecklist: null,
            users: null,
            extraction: true,
            standingExtraction: true,
            updatedAt: 1,
            updatedBy: 'u-ada',
        },
        {
            repository: 'acme/web',
            baseBranches: [],
            branchPrefix: 'socio',
            push: false,
            pushChecklist: null,
            users: ['u-eta'],
            extraction: false,
            standingExtraction: false,
            updatedAt: 1,
            updatedBy: 'u-ada',
        },
    ],
    limits: gitLimits,
    limitDefaults: gitLimits,
    checklist: ['Omicron'],
} as unknown as CodingRepositoriesView;
const SANDBOX: CodingSandboxSettingsView = {
    registries: 'npm=registry.npmjs.org',
    registriesDefault: 'npm=registry.npmjs.org pypi=pypi.org',
    registriesSaved: true,
    retentionDays: 14,
    retentionDaysDefault: 30,
    retentionDaysSaved: false,
} as CodingSandboxSettingsView;

/** The data words: names in the fixtures, and the technical names the pages show as they are. */
const FIXTURE_TEXT = [
    'Alpha',
    'Bob',
    'Ada',
    'Delta',
    'Epsilon',
    'Zeta',
    'Eta',
    'Theta',
    'Kappa',
    'Lambda',
    'Mu',
    'Nu',
    'Xi',
    'Pi',
    'Rho',
    'Sigma',
    'Upsilon',
    'Omicron',
    'u-eta',
    'u-ada',
    'kappa-7',
    'lambda-5',
    'lambda',
    'orion',
    'opencode',
    'rho-code',
    'http://model.example.test/v1',
    'http://localhost:8000/v1',
    'qwen38-flash',
    '{"chat_template_kwargs":{"enable_thinking":false}}',
    'shop.example.test',
    'mail.example.test',
    'blog.example.test',
    'https://cloud.example.test',
    'https://example.test/terms',
    'example.test',
    'api.example.test',
    'dep_01',
    'reports:write',
    'updates:read',
    'IMAGE_TAG',
    'WEB_TAG',
    'omega',
    'abc1234',
    'acme/socio',
    'acme/app',
    'acme/web',
    'api.github.com',
    'socio',
    'main',
    'npm=registry.npmjs.org',
    'pypi=pypi.org',
    'Socio',
    // The Platform page's notes and settings' names, quoted as data.
    'APP_ENV=development',
    'SOCIO_CLOUD',
    'DOMAINS_ACME_EMAIL',
    'CODING_HARNESSES_DISABLED',
    'UPDATES_FEED_TOKEN_FILE',
    'CODING_SESSION_TOKENS',
    'CODING_PERSON_DAILY_TOKENS',
    'CODING_SOCIO_DAILY_TOKENS',
    'CODING_SESSIONS_PER_PERSON',
    'CODING_SESSIONS_PER_SOCIO',
    'CODING_SESSIONS_PER_INSTANCE',
    'CODING_GATEWAY_REQUESTS_PER_MINUTE',
    'CODING_GATEWAY_IN_FLIGHT_PER_SESSION',
    'CODING_GATEWAY_IN_FLIGHT_PER_PERSON',
    'CODING_GATEWAY_IN_FLIGHT_PER_INSTANCE',
    'https://',
    'http://',
];
/**
 * Shared components' and other modules' words, not these modules': the
 * sidebar's toggle, the breadcrumb's landmark, a dialog's close button
 * (components/), the Ctrl key, and the autosave status the Settings pages
 * share (settings, inlined on every page; its words are its own).
 */
const SHARED_TEXT = ['Toggle Sidebar', 'Collapse sidebar', 'breadcrumb', 'Close', 'Ctrl'];

/**
 * The words Intl itself writes for en-XA: month and weekday names, day
 * periods (AM, PM), units (kB, MB, ms, hr, min) and how long ago ("days
 * ago"). They are the locale's data, as the formatters write them, not
 * copy to translate. Taken from Intl, not listed, so they follow the
 * engine's CLDR.
 */
const INTL_WORDS = (() => {
    const words = new Set<string>();
    const addText = (text: string) => {
        for (const match of text.matchAll(/\p{L}{2,}/gu)) {
            words.add(match[0]);
        }
    };
    const add = (options: Intl.DateTimeFormatOptions, at: number) => {
        for (const part of new Intl.DateTimeFormat('en-XA', { timeZone: TIME_ZONE, ...options }).formatToParts(at)) {
            if (part.type === 'month' || part.type === 'weekday' || part.type === 'dayPeriod') {
                words.add(part.value);
            }
        }
    };
    for (let day = 0; day < 366; day += 1) {
        const at = Date.UTC(2026, 0, 1 + day);
        add({ month: 'long', weekday: 'long' }, at);
        add({ month: 'short', weekday: 'short' }, at);
    }
    for (let hour = 0; hour < 24; hour += 1) {
        add({ hour: 'numeric', hour12: true }, Date.UTC(2026, 0, 1, hour));
    }
    const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'millisecond', 'second', 'minute', 'hour'] as const;
    for (const unit of units) {
        const format = new Intl.NumberFormat('en-XA', { style: 'unit', unit, unitDisplay: 'short' });
        for (const amount of [0, 1, 1.5, 2, 42]) {
            addText(format.format(amount));
        }
    }
    const relative = new Intl.RelativeTimeFormat('en-XA', { numeric: 'always' });
    for (const amount of [-1, -3]) {
        addText(relative.format(amount, 'day'));
    }
    return words;
})();

const respond = (path: string, method: string): [number, unknown] => {
    const answers: Record<string, unknown> = {
        '/api/workspace': workspace,
        '/api/state': state,
        '/api/inference': INFERENCE,
        '/api/operator/work': WORK,
        '/api/updates': updates(),
        '/api/cloud': CLOUD,
        '/api/cloud/reply-reports': REPORTS,
        '/api/domains': DOMAINS,
        '/api/operator/page-search': SEARCH,
        '/api/operator/replication': { continuous: COPY },
        '/api/accounts': { accounts: [{ userId: 'u-eta', name: 'Eta' }], unlinked: [] },
        '/api/gateway/coding': CODING,
        '/api/gateway/coding/options': { personalPlans: true, personalPlansDefault: true, personalPlansSaved: true },
        '/api/gateway/harnesses': { harnesses: HARNESSES },
        '/api/gateway/repositories': REPOSITORIES,
        '/api/gateway/sandbox': SANDBOX,
    };
    if (method === 'GET' && path in answers) {
        return [200, answers[path]];
    }
    // Whatever else a page asks: nothing to show, in no words.
    return [404, { error: '—' }];
};

let hostElement: HTMLElement;
let root: Root | undefined;
let fetched: string[] = [];
let asked: string[] = [];
const zone = process.env.TZ;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    process.env.TZ = TIME_ZONE;
    fetched = [];
    asked = [];
    // Only Date: the router and the settle loop keep their real timers.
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
        asked.push(url.pathname);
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

const buttonIn = (scope: Element, pattern: RegExp) => {
    const found = [...scope.querySelectorAll('button')].find((button) => pattern.test(button.textContent ?? ''));
    expect(found, String(pattern)).toBeDefined();
    return found!;
};

// The header's slots hold other modules' buttons (Ask a socio, Report issue).
const HEADER_SKIP = ['[data-slot="header-actions"]'];
// Settings' own parts around a page (its nav), translated by Settings.
const PAGE_SKIP = ['[data-slot="settings-nav"]'];

/** Every dialog open now reads in en-XA. */
function dialogsRead() {
    const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
    expect(dialogs.length).toBeGreaterThan(0);
    for (const dialog of dialogs) {
        expect(untranslated(readable(dialog))).toEqual([]);
    }
}

const PLATFORM_CARDS = [
    'updates',
    'cloud-connection',
    'reply-reports',
    'domains',
    'page-search-stats',
    'continuous-copy',
    'running-work',
];

it('inlines each Coding and Platform route’s words, and loads the rest on demand', () => {
    const own = readdirSync(locales)
        .map((name) => name.slice(0, -'.json'.length))
        .filter((ns) => /^(coding|operator)(\.|$)/.test(ns));
    expect(own.filter((ns) => !inlined.has(ns)).sort()).toEqual(ON_DEMAND);
    expect(routes['operator']).toEqual(['operator']);
    expect(routes['operator-backend']).toEqual(['operator.backend']);
    expect(routes['settings:section:coding']).toEqual(['coding.settings']);
    expect(routes.root).not.toEqual(expect.arrayContaining(['operator']));
});

it('renders the Platform page in en-XA, its cards’ words loaded on demand', async () => {
    const routeAsks: string[][] = [];
    await open('/settings/operator', routeAsks);
    expect(routeAsks).toContainEqual(routes['operator']);
    for (const card of PLATFORM_CARDS) {
        await until(() => !!document.querySelector(`[data-slot="${card}"]`), card);
    }
    await until(() => !!document.querySelector('[data-slot="page-search-day"]'), 'the search days');
    await until(() => !!document.querySelector('[data-slot="cloud-explain"]'), 'the cloud connection');
    await until(() => $('[data-slot="reply-reports-since"]').textContent!.includes('Eta'), 'who turned sharing on');
    for (const ns of [
        'operator.updates',
        'operator.cloud',
        'operator.domains',
        'operator.data',
        'operator.work',
        'settings.backups',
    ]) {
        expect(fetched).toContain(ns);
    }
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    expect(untranslated(readable($('[data-slot="settings-page"]'), PAGE_SKIP))).toEqual([]);
    // The saved-window hint (socio-182) is there, in en-XA.
    const windowHint = $('[data-slot="backend-window-hint"]').textContent!;
    expect(windowHint).toMatch(/^\[.*\]$/);
    expect(windowHint).not.toContain('saved');
    expect(windowHint).toContain('262,144');
    expect(untranslated([windowHint])).toEqual([]);
    // A release's notes, opened: its first button is Update to, its second Read the notes.
    await click($('[data-slot="update-release"]').querySelectorAll('button')[1]!);
    expect(untranslated(readable($('[data-slot="updates"]')))).toEqual([]);
});

it('opens the update and force stop confirmations in en-XA', async () => {
    await open('/settings/operator');
    await until(() => !!document.querySelector('[data-slot="update-release"] button'), 'the releases');
    // A release's first button is Update to, its second Read the notes.
    await click($('[data-slot="update-release"] button'));
    await until(() => !!document.querySelector('[data-slot="apply-steps"]'), 'the update confirmation');
    dialogsRead();
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await settle(4);
    await until(() => !!document.querySelector('[data-slot="running-work"] button'), 'the running work');
    await click($('[data-slot="running-work"] button'));
    await until(() => !!document.querySelector('[data-slot="force-stop-counts"]'), 'the force stop');
    dialogsRead();
});

it.each(['new', 'b1', 'gone'])('renders the backend editor for %s in en-XA', async (id) => {
    const routeAsks: string[][] = [];
    await open(`/settings/operator/backends/${id}`, routeAsks);
    expect(routeAsks).toContainEqual(routes['operator-backend']);
    await until(() => !document.querySelector('[data-slot="skeleton"]'), 'the editor');
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    expect(untranslated(readable($('[data-slot="settings-page"]'), PAGE_SKIP))).toEqual([]);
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
    root = createRoot(hostElement);
    await act(async () => root!.render(<I18nextProvider i18n={pseudoInstance(namespaces)}>{node}</I18nextProvider>));
    await settle(4);
}

/** Answers `path` with `body` from now on (GET), over the fixtures. */
function answer(path: string, body: unknown) {
    const fetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) =>
        new URL(input, 'http://app.test').pathname === path ? Response.json(body) : fetch(input, init),
    );
}

it.each<[string, UpdatesView]>([
    [
        'no updater, behind by age',
        updates({
            updater: { configured: false, error: 'Upsilon' },
            stale: { reason: 'age', newest: 'v1.3.0', behindDays: 120, staleDays: 90, security: [] },
            preparing: { target: 'v1.3.0', requestedBy: 'u-ada', phase: 'backing_up', startedAt: now },
            check: { running: false, at: now - DAY, ok: false, error: 'Upsilon' },
            token: 'unreadable',
            settings: {
                ...updates().settings,
                checkHours: 0,
                source: 'environment',
                feed: { kind: 'ghcr', repository: 'acme/socio' },
            },
        }),
    ],
    [
        'an unreachable updater, older than the newest',
        updates({
            updater: { configured: true, reachable: false, error: 'Upsilon' },
            stale: { reason: 'age', newest: 'v1.3.0', staleDays: 90, security: [] },
            preparing: undefined,
            check: { running: false },
            token: 'none',
        }),
    ],
    [
        'an update going on, two security releases, no feed',
        updates({
            stale: { reason: 'security', newest: 'v1.3.0', staleDays: 90, security: ['v1.3.0', 'v1.2.0'] },
            preparing: undefined,
            check: { running: false, at: now, ok: true },
            available: [],
            token: 'environment',
            settings: { ...updates().settings, feed: null },
            backups: { running: false, offsite: false },
        }),
    ],
])('renders the Updates card with %s in en-XA', async (_, view) => {
    answer('/api/updates', view);
    const { UpdatesCard } = await import('../src/modules/operator/UpdatesCard');
    await renderWith(['operator.updates'], <UpdatesCard />);
    await until(() => !!document.querySelector('[data-slot="updates-settings"]'), 'the card');
    expect(untranslated(readable($('[data-slot="updates"]')))).toEqual([]);
});

it.each(['off', 'not-connected', 'paused', 'revoked', 'lost'] as const)(
    'renders the cloud connection %s in en-XA',
    async (connection) => {
        answer('/api/cloud', { connection, issuer: 'https://cloud.example.test', scopes: [] });
        const { CloudConnectionCard } = await import('../src/modules/operator/CloudConnectionCard');
        await renderWith(['operator.cloud'], <CloudConnectionCard />);
        await until(() => !!document.querySelector('[data-slot="cloud-explain"]'), 'the card');
        expect(untranslated(readable($('[data-slot="cloud-connection"]')))).toEqual([]);
    },
);

it('says what Domains need, and an empty search, in en-XA', async () => {
    answer('/api/domains', { enabled: false, missing: ['NPM_URL', 'NPM_CREDENTIALS_FILE'], hosts: [], ops: [] });
    const { DomainsCard } = await import('../src/modules/operator/DomainsCard');
    const { PageSearchCard } = await import('../src/modules/operator/PageSearchCard');
    const fetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) =>
        String(input).endsWith('/api/operator/page-search')
            ? Response.json({ now: { ...sizes, pages: 1 }, days: [] })
            : fetch(input, init),
    );
    FIXTURE_TEXT.push('NPM_URL', 'NPM_CREDENTIALS_FILE');
    await renderWith(
        ['operator.domains', 'operator.data'],
        <>
            <DomainsCard />
            <PageSearchCard />
        </>,
    );
    await until(() => !!document.querySelector('[data-slot="domains-off"]'), 'the card');
    await until(() => !!document.querySelector('[data-slot="page-search-index"]'), 'the search');
    expect(untranslated(readable(hostElement))).toEqual([]);
});

it('renders Settings › Coding in en-XA, its lower cards’ words loaded on demand', async () => {
    const routeAsks: string[][] = [];
    await open('/settings/coding', routeAsks);
    expect(routeAsks).toContainEqual(routes['settings:section:coding']);
    for (const slot of [
        'coding-models',
        'coding-limits',
        'coding-plans',
        'coding-harnesses',
        'coding-usage',
        'coding-repositories',
        'coding-sandbox',
    ]) {
        await until(() => !!document.querySelector(`[data-slot="${slot}"]`), slot);
    }
    expect(fetched).toContain('coding.repositories');
    expect(fetched).toContain('coding.sandbox');
    expect(fetched).not.toContain('coding.settings');
    expect(untranslated(readable($('[data-slot="settings-page"]'), PAGE_SKIP))).toEqual([]);
    // The push checklist, the model form for a new model and an existing one.
    const second = document.querySelectorAll('[data-slot="coding-repository"]')[1]!;
    await click(second.querySelector('[role="checkbox"]')!);
    await until(() => !!document.querySelector('[data-slot="push-checklist"]'), 'the checklist');
    const models = $('[data-slot="coding-models"]');
    await click(models.querySelector(':scope > div:last-child button')!);
    await until(() => !!document.querySelector('[data-slot="coding-model-form"]'), 'the new model’s form');
    expect(untranslated(readable($('[data-slot="settings-page"]'), PAGE_SKIP))).toEqual([]);
    // Editing a model takes the new one's place.
    await click(document.querySelector('[data-slot="coding-model"] button')!);
    await until(() => !!document.querySelector('[data-slot="coding-model-form"] input:disabled'), 'a model’s form');
    expect(untranslated(readable($('[data-slot="settings-page"]'), PAGE_SKIP))).toEqual([]);
});

const START: CodingSessionCard = {
    kind: 'coding_session',
    socioName: 'Bob',
    repository: 'acme/app',
    base: 'main',
    branchPattern: 'socio/bob/…',
    push: true,
    minutes: 90,
    model: { label: 'Lambda', outsideProvider: true, host: null },
    budgetTokens: 2_000_000,
    allows: ['Omicron'],
    never: 'Omicron',
    visibleTo: 'Delta',
    task: 'Omicron',
    harness: { id: 'rho-code', label: 'Rho', route: 'subscription' },
} as CodingSessionCard;
const RUNTIME: CodingRuntimeCard = {
    kind: 'coding_runtime',
    socioName: 'Bob',
    repository: 'acme/app',
    kindLabel: 'Omicron',
    action: 'pnpm test',
} as unknown as CodingRuntimeCard;

it.each<[string, CodingSessionCard]>([
    ['an outside provider and a room', START],
    [
        'a whole number of hours on the operator’s servers',
        {
            ...START,
            minutes: 120,
            model: { label: 'Lambda', outsideProvider: false, host: null },
            visibleTo: null,
            harness: undefined,
        },
    ],
    [
        'a known outside host',
        { ...START, minutes: 1, model: { label: 'Lambda', outsideProvider: true, host: 'api.example.test' } },
    ],
    ['the person’s own plan', { ...START, plan: { label: 'Kappa' } } as CodingSessionCard],
])('renders a coding approval card with %s in en-XA', async (_, card) => {
    const { CodingStartBody } = await import('../src/modules/coding/CodingSessionCard');
    const { CodingRuntimeBody } = await import('../src/modules/coding/CodingRuntimeCard');
    FIXTURE_TEXT.push('socio/bob/…', 'pnpm test');
    await renderWith(
        ['coding.card'],
        <>
            <CodingStartBody card={card} />
            <CodingRuntimeBody card={RUNTIME} />
        </>,
    );
    expect($('[data-slot="coding-session-card"]')).not.toBeNull();
    expect(untranslated(readable(hostElement))).toEqual([]);
});

const SESSION: CodingSessionView = {
    id: 'sess-1',
    socioName: 'Bob',
    repository: 'acme/app',
    base: 'main',
    branch: 'socio/bob/1a2b',
    model: 'lambda',
    modelLabel: 'Lambda',
    harnessLabel: 'Rho',
    push: true,
    state: 'ready',
    endReason: null,
    createdAt: 1,
    endsAt: 2,
    endedAt: null,
    tokens: { used: 1_250_000, left: 750_000, budget: 2_000_000 },
    run: {
        id: 'run-1',
        kind: 'prompt',
        state: 'done',
        startedAt: 1,
        endedAt: 2,
        progress: [],
        summary: 'Omicron',
        changedFiles: ['src/a.ts', 'src/b.ts'],
    },
    pullRequest: { number: 42, url: 'https://github.com/acme/app/pull/42' },
    denials: [{ target: 'api.example.test:443', count: 2 }],
    resultsWithheld: true,
} as unknown as CodingSessionView;
const EVENT_KINDS = [
    ['provider_session.updated', '{}'],
    ['provider_thread.updated', '{}'],
    ['provider_turn.updated', '{"providerTurn":{"status":"completed"}}'],
    ['node.updated', '{}'],
    ['subagent.updated', '{}'],
    ['message.updated', '{"message":{"role":"assistant","content":"Omicron"}}'],
    ['turn_item.updated', '{}'],
    ['background_work.updated', '{}'],
    ['command_output.delta', 'Omicron'],
    ['runtime_request.updated', '{"runtimeRequest":{"payload":{"command":"pnpm test"}}}'],
    ['plan.updated', '{}'],
    ['turn.terminal', '{"status":"completed"}'],
    ['thread.snapshot', '{}'],
    ['thread.rolledback', '{}'],
    ['thread.forked', '{}'],
];
const EVENTS: CodingThreadEventsPage = {
    events: EVENT_KINDS.map(([kind, payload], index) => ({
        id: `e${index}`,
        ordinal: index + 1,
        kind,
        payload,
        nativeTurnId: 'turn-7',
        at: now,
    })),
    next: null,
} as unknown as CodingThreadEventsPage;
const EXCHANGES: GatewayExchangesPage = {
    exchanges: [
        {
            id: 'x1',
            requestAt: now - 60_000,
            api: 'chat',
            model: 'lambda',
            upstreamKind: 'openai',
            status: '200',
            route: '/v1/chat/completions',
            requestBytes: 1200,
            responseBytes: 3400,
            requestHash: 'ab12',
            responseHash: 'cd34',
        },
    ],
    next: null,
} as unknown as GatewayExchangesPage;

it('renders a coding session’s card, transcript and exchanges in en-XA, their words loaded on demand', async () => {
    const fetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const path = new URL(input, 'http://app.test').pathname;
        if (path === '/api/gateway/sessions/sess-1') {
            return Response.json(SESSION);
        }
        if (path === '/api/gateway/sessions/sess-1/events') {
            return Response.json(EVENTS);
        }
        if (path === '/api/gateway/sessions/sess-1/exchanges') {
            return Response.json(EXCHANGES);
        }
        return fetch(input, init);
    });
    FIXTURE_TEXT.push(
        'socio/bob/1a2b',
        'api.example.test:443',
        'completed',
        'pnpm test',
        'assistant',
        'chat',
        'openai',
        '/v1/chat/completions',
        'ab12',
        'cd34',
    );
    const { CodingSessionPanel } = await import('../src/modules/coding/CodingSessionCard');
    // The panel in a page that inlines none of its words: they load from this server.
    await renderOnDemand(<CodingSessionPanel id="sess-1" />);
    await until(() => !!document.querySelector('[data-slot="coding-session"]'), 'the session');
    expect(fetched).toEqual(expect.arrayContaining(['coding', 'coding.session']));
    const panel = $('[data-slot="coding-session"]');
    await until(() => panel.textContent!.includes('Omicron'), 'the events');
    // Its last button shows the gateway exchanges.
    await click([...panel.querySelectorAll('button')].at(-1)!);
    await until(() => panel.textContent!.includes('ab12'), 'the exchanges');
    expect(untranslated(readable(panel))).toEqual([]);
});

/**
 * Renders `node` with the root's namespaces only, in an instance that
 * loads the rest from this server's files (the fetch above), as a page
 * that doesn't inline them does.
 */
async function renderOnDemand(node: ReactNode) {
    const { pageInstance } = await import('../src/i18n/page-instance');
    const instance = pageInstance(pseudoPage(routes.root!));
    root = createRoot(hostElement);
    await act(async () => root!.render(<I18nextProvider i18n={instance}>{node}</I18nextProvider>));
    await settle(8);
    return instance;
}

it('words a session’s failure once its words are in, when the failure comes first', async () => {
    // The session answers 404 (someone else's) at once; its words come later.
    let release!: () => void;
    const words = new Promise<void>((resolve) => (release = resolve));
    const fetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const path = String(input);
        if (path.startsWith('/api/gateway/sessions/')) {
            return Response.json({ error: 'Not found.' }, { status: 404 });
        }
        if (path.startsWith('/i18n/')) {
            await words;
        }
        return fetch(input, init);
    });
    const { CodingSessionPanel } = await import('../src/modules/coding/CodingSessionCard');
    await renderOnDemand(<CodingSessionPanel id="sess-9" />);
    release();
    // At once, not at the next poll (3 s): the failure is kept as what it is, and worded at render.
    await settle(4);
    expect(hostElement.textContent).toBe(pseudo('coding.session').private);
});

it('renders a socio’s Coding tab in en-XA, its words loaded on demand', async () => {
    const list: CodingSandboxList = {
        sandboxes: [
            {
                id: 's1',
                mine: true,
                personName: 'Ada',
                repository: 'acme/app',
                branch: 'socio/bob/1a2b',
                base: 'main',
                state: 'ready',
                working: true,
                endReason: null,
                createdAt: now - 125 * 60_000,
                endsAt: now + DAY,
                endedAt: null,
                sandbox: true,
                diskBytes: 3_100_000,
                canStop: true,
            },
            {
                id: 's2',
                mine: false,
                personName: 'Eta',
                repository: 'acme/web',
                branch: 'socio/bob/3c4d',
                base: 'main',
                state: 'ended',
                working: false,
                endReason: 'admin_stopped',
                createdAt: now - 3 * DAY,
                endsAt: now,
                endedAt: now,
                sandbox: false,
                diskBytes: null,
                canStop: true,
            },
            {
                id: 's3',
                mine: true,
                personName: 'Ada',
                repository: 'acme/web',
                branch: 'socio/bob/5e6f',
                base: 'main',
                state: 'starting',
                working: false,
                endReason: null,
                createdAt: now - 10_000,
                endsAt: now + DAY,
                endedAt: null,
                sandbox: true,
                diskBytes: 0,
                canStop: false,
            },
        ],
        diskMeasuredAt: now - 5 * 60_000,
    } as unknown as CodingSandboxList;
    answer('/api/gateway/sandboxes', list);
    FIXTURE_TEXT.push('socio/bob/1a2b', 'socio/bob/3c4d', 'socio/bob/5e6f');
    const { CodingSandboxList: List } = await import('../src/modules/coding/CodingSandboxList');
    await renderOnDemand(<List dotId="d1" active />);
    await until(() => !!document.querySelector('[data-slot="coding-sandboxes"]'), 'the list');
    expect(fetched).toEqual(expect.arrayContaining(['coding', 'coding.computer']));
    expect(untranslated(readable(hostElement))).toEqual([]);
});

const APPROVAL = {
    id: 'ap1',
    dotId: 'd1',
    dotName: 'Bob',
    capability: 'coding_runtime',
    capabilityLabel: 'Omicron',
    summary: 'Omicron',
    details: [],
    status: 'pending',
    createdAt: 1,
    expiresAt: now + DAY,
    card: RUNTIME,
};

/** Serves the approval, and coding.card's file through `file` (held back, or refused). */
function serveApproval(file: () => Promise<Response | undefined>) {
    const fetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const path = String(input);
        if (path.startsWith('/api/approvals/')) {
            return Response.json(APPROVAL);
        }
        if (path.includes('/coding.card.')) {
            const answer = await file();
            if (answer) {
                return answer;
            }
        }
        return fetch(input, init);
    });
}

const allowOf = () => hostElement.querySelector<HTMLButtonElement>('[data-slot="approval-card"] footer button')!;

it('holds Allow on a coding approval until its body shows, and leaves the bar’s Deny alone', async () => {
    // The request is pending; the card's own words come at once, the coding body's later.
    let release!: () => void;
    const words = new Promise<void>((resolve) => (release = resolve));
    serveApproval(async () => {
        await words;
        return undefined;
    });
    const { ApprovalCard } = await import('../src/modules/approvals/ApprovalCard');
    const { ApprovalRegistry } = await import('../src/modules/approvals/ApprovalBar');
    const registry = new ApprovalRegistry();
    await renderOnDemand(<ApprovalCard id="ap1" initial={APPROVAL as never} registry={registry} />);
    await until(() => !!hostElement.querySelector('[data-slot="approval-card"] footer button'), 'the card');
    // No command shown yet, so nothing to allow; the bar may still deny (it never allows a coding request).
    expect(hostElement.textContent).not.toContain('pnpm test');
    expect(allowOf().disabled).toBe(true);
    expect(registry.pending()[0]?.busy).toBe(false);
    release();
    await until(() => hostElement.textContent!.includes('pnpm test'), 'the command');
    expect(allowOf().disabled).toBe(false);
});

it('keeps a coding approval’s body and Allow back when its words fail to download', async () => {
    let refused = 0;
    serveApproval(async () => {
        refused += 1;
        return new Response('', { status: 404 });
    });
    const { ApprovalCard } = await import('../src/modules/approvals/ApprovalCard');
    await renderOnDemand(<ApprovalCard id="ap1" initial={APPROVAL as never} />);
    await until(() => !!hostElement.querySelector('[data-slot="approval-card"] footer button'), 'the card');
    await settle(8);
    expect(refused).toBeGreaterThan(0);
    // Neither keys nor the command: nothing to approve.
    expect(hostElement.textContent).not.toContain('runtime');
    expect(hostElement.textContent).not.toContain('pnpm test');
    expect(allowOf().disabled).toBe(true);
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
    const { UpdatesCard } = await import('../src/modules/operator/UpdatesCard');
    const { CloudConnectionCard } = await import('../src/modules/operator/CloudConnectionCard');
    const { DomainsCard } = await import('../src/modules/operator/DomainsCard');
    const { PageSearchCard } = await import('../src/modules/operator/PageSearchCard');
    const { CodingRepositoriesSection } = await import('../src/modules/coding/CodingRepositoriesSection');
    const { CodingSandboxSection } = await import('../src/modules/coding/CodingSandboxSection');
    const { CodingStartBody, CodingSessionPanel } = await import('../src/modules/coding/CodingSessionCard');
    const { CodingRuntimeBody } = await import('../src/modules/coding/CodingRuntimeCard');
    const { CodingSandboxList: List } = await import('../src/modules/coding/CodingSandboxList');
    const shown: [string, ReactNode][] = [
        ['UpdatesCard', <UpdatesCard key="u" />],
        ['CloudConnectionCard', <CloudConnectionCard key="c" />],
        ['DomainsCard', <DomainsCard key="d" />],
        ['PageSearchCard', <PageSearchCard key="p" />],
        ['CodingRepositoriesSection', <CodingRepositoriesSection key="r" />],
        ['CodingSandboxSection', <CodingSandboxSection key="s" />],
        ['CodingStartBody', <CodingStartBody key="b" card={START} />],
        ['CodingRuntimeBody', <CodingRuntimeBody key="rt" card={RUNTIME} />],
        ['CodingSessionPanel', <CodingSessionPanel key="sp" id="sess-1" />],
        ['CodingSandboxList', <List key="l" dotId="d1" active />],
    ];
    for (const [name, node] of shown) {
        expect(serverRender(node), name).toBe('');
    }
});

// ── A language change keeps what the person is doing ────────────────────

const ALL = readdirSync(locales).map((name) => name.slice(0, -'.json'.length));
const english = (ns: string) => JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Dictionary;

/** Renders `node` in en-US, with every namespace in en-US and en-XA, as a page whose words are all in. */
async function renderInEnglish(node: ReactNode) {
    const instance = createReactI18n({
        locale: 'en-US',
        resources: {
            'en-US': Object.fromEntries(ALL.map((ns) => [ns, english(ns)])),
            'en-XA': Object.fromEntries(ALL.map((ns) => [ns, pseudo(ns)])),
        },
        namespaces: ALL,
    });
    root = createRoot(hostElement);
    await act(async () => root!.render(<I18nextProvider i18n={instance}>{node}</I18nextProvider>));
    await settle(4);
    return instance;
}

it('keeps the update settings being typed, and asks for nothing again, when the language changes', async () => {
    const { UpdatesCard } = await import('../src/modules/operator/UpdatesCard');
    const i18n = await renderInEnglish(<UpdatesCard />);
    await until(() => !!document.querySelector('[data-slot="updates-settings"]'), 'the card');
    const field = $('[data-slot="updates-settings"] input:not([type])') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
        setValue.call(field, 'acme/fork');
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const reads = asked.length;
    await act(async () => void (await i18n.changeLanguage('en-XA')));
    await settle(4);
    // The same form, in en-XA, with what was typed; nothing loaded again.
    expect($('[data-slot="updates-settings"] input:not([type])')).toBe(field);
    expect(field.value).toBe('acme/fork');
    expect($('[data-slot="updates"]').textContent).toMatch(/\[/);
    expect(asked.slice(reads)).toEqual([]);
});

it('keeps a model’s form open with its typing, and loads nothing again, when the language changes', async () => {
    const { CodingSettingsSection } = await import('../src/modules/coding/CodingSettingsSection');
    const i18n = await renderInEnglish(<CodingSettingsSection />);
    await until(() => !!document.querySelector('[data-slot="coding-model"] button'), 'the models');
    await click(buttonIn($('[data-slot="coding-models"]'), /^Add a model$/));
    const form = $('[data-slot="coding-model-form"]');
    const name = form.querySelector('input')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
        setValue.call(name, 'sigma');
        name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const reads = asked.length;
    await act(async () => void (await i18n.changeLanguage('en-XA')));
    await settle(4);
    // The same form, still open, in en-XA, with what was typed; nothing loaded again.
    expect($('[data-slot="coding-model-form"]')).toBe(form);
    expect(name.value).toBe('sigma');
    expect($('[data-slot="coding-models"]').textContent).toMatch(/\[/);
    expect(asked.slice(reads)).toEqual([]);
});

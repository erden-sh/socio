// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, type ComponentType, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { createReactI18n, I18nextProvider } from '@socio/i18n/react';
import ROUTES from '@socio/i18n/route-namespaces.json';
import type {
    DataAuditEntry,
    DataSpaceState,
    DatasetDetail,
    DatasetView,
    GrantView,
    QueryResult,
    RowsPage,
} from '@socio/shared/data-types';
import type { FieldSettingEntry, FieldSettingsResponse } from '@socio/shared/dataset-views/contract';
import type { AnalyticalRetentionPreview } from '@socio/shared/dataspace/analytics';
import type { MediaItem, MediaListing } from '@socio/shared/media-types';
import type { State, WorkspaceState } from '@socio/shared/types';
import type { PageI18n } from '@socio/shared/web/web';

import { createTestRouter, fetchServices } from './helpers/app-router';

// The Data and Media pages in en-XA, the pseudo-locale, through the app's
// real routes: each route asks for its namespaces (route-namespaces.json)
// and gets them in en-XA, nothing more, and what loads on demand (the
// dialogs', the Fields panel's, a plugin table's retention control's, the
// preview's) comes from this server's files (the fetch below). Text that
// stays plain English was never translated, and a raw key means a route
// doesn't inline what its page shows. The people's data (datasets,
// tables, columns, files, socios) is data, named here with Greek letters.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

vi.setConfig({ testTimeout: 30_000 });

// Radix menus measure themselves.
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
const ON_DEMAND = ['dataspace.dialogs', 'dataspace.fields', 'dataspace.retention', 'media.dialogs', 'media.preview'];
// Also served: what other modules load on demand on these pages (the
// header's connection badge, the Report issue dialog), so they never show
// keys whenever they come.
const SERVED = [...ON_DEMAND, 'shell.status', 'issues.report', 'issues.form', 'issues.terms'];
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
    spaces: [{ id: 's1', name: 'Delta', description: '', createdAt: 1, access: 'editor' }],
    dots: [
        { id: 'd1', name: 'Bob', instructions: '', spaceId: 's1', spaceIds: ['s1'], createdAt: 1 },
        { id: 'd2', name: 'Eta', instructions: '', spaceId: 's1', spaceIds: ['s1'], createdAt: 2 },
    ],
    conversations: [],
    setup: { model: true, voice: false, telegram: 'not_configured', missing: [] },
    calls: [],
    preferences: {},
    permissions: { createSpaces: true },
    plugins: [],
    flags: { on: ['datasets-in-spaces'] },
} as unknown as WorkspaceState;

const dataset = (patch: Partial<DatasetView>): DatasetView => ({
    id: 'ds0',
    name: 'Lambda',
    description: '',
    kind: 'dataset',
    ownerUserId: 'u-ada',
    createdByDotId: null,
    scratchForDotId: null,
    fromDeletedDot: false,
    sharedSpaceId: null,
    retentionDays: null,
    sizeBytes: 12_000,
    tableCount: 2,
    createdAt: now - 3 * DAY,
    updatedAt: now - DAY,
    access: 'owner',
    ...patch,
});
const plugin = dataset({
    id: 'ds1',
    name: 'Nu',
    description: 'Sigma',
    plugin: { id: 'omega', name: 'Omega' },
    sharedSpaceId: 's1',
    spaceParentId: 'p1',
    retentionDays: 30,
    historyDays: 30,
    historyBytes: 4_000,
});
const shared = dataset({ id: 'ds3', name: 'Pi', access: 'shared', dotName: 'Bob', scratchForDotId: 'd1' });
const DATASETS: DatasetView[] = [
    plugin,
    dataset({ id: 'ds2', name: 'Xi', wasWrittenBy: { id: 'omega', name: 'Omega' } }),
    shared,
    dataset({ id: 'ds4', name: 'Rho', access: 'shared', dotName: null }),
    dataset({ id: 'ds5', name: 'Tau', access: 'read', ownerUserId: 'socio:apps', dotName: 'Bob' }),
    dataset({ id: 'ds6', name: 'Chi', access: 'read', ownerUserId: 'socio:apps', dotName: null }),
    dataset({ id: 'ds7', name: 'Psi', access: 'read', ownerName: 'Eta', ownerUserId: 'u-eta' }),
    dataset({ id: 'ds8', name: 'Phi', kind: 'scratch', dotName: 'Bob', scratchForDotId: 'd1' }),
    dataset({ id: 'ds9', name: 'Mu', kind: 'scratch', dotName: null, scratchForDotId: 'd9' }),
    dataset({ id: 'ds10', name: 'Iota', kind: 'scratch', fromDeletedDot: true }),
    dataset({ id: 'ds11', name: 'Kappa', sharedSpaceId: 's1' }),
    dataset({ id: 'ds12', name: 'Lambda' }),
];
const GRANTS: GrantView[] = [
    {
        id: 'g1',
        dotId: 'd1',
        dotName: 'Bob',
        datasetId: 'ds12',
        datasetName: 'Lambda',
        folder: null,
        access: 'read',
        createdBy: 'u-ada',
        createdAt: 1,
    },
    {
        id: 'g2',
        dotId: 'd1',
        dotName: 'Bob',
        datasetId: null,
        datasetName: null,
        folder: 'zeta/',
        access: 'write',
        createdBy: 'u-ada',
        createdAt: 1,
    },
];
const limits = {
    datasetMaxBytes: 100_000_000,
    userMaxBytes: 1_000_000_000,
    fileMaxBytes: 25_000_000,
    maxDatasets: 20,
    queryTimeoutMs: 5_000,
    queryMaxRows: 1_000,
    queryMaxBytes: 1_000_000,
    statementsPerMinute: 120,
    insertMaxRows: 1_000,
} as never;
const DATA: DataSpaceState = {
    datasets: DATASETS,
    grants: GRANTS,
    usage: {
        limits,
        own: {
            userId: 'u-ada',
            datasets: 1,
            datasetBytes: 12_000,
            files: 3,
            fileBytes: 300_000,
            totalBytes: 312_000,
        },
        all: [
            {
                userId: 'u-ada',
                userName: 'Ada',
                datasets: 2,
                datasetBytes: 1,
                files: 1,
                fileBytes: 1,
                totalBytes: 2_000,
                deletedDatasets: 1,
                deletedFiles: 2,
                deletedBytes: 900,
            },
        ],
    },
    shared: [
        {
            dotId: 'd1',
            dotName: 'Bob',
            archived: true,
            totalBytes: 5_000,
            retentionDays: 30,
            dataset: {
                id: 'ds3',
                name: 'Pi',
                sizeBytes: 1,
                updatedAt: now,
                tables: [
                    {
                        name: 'posts',
                        rowCount: 1,
                        sizeBytes: 100,
                        created: { by: 'Ada', via: 'chat', at: now - DAY },
                        changed: { by: null, via: 'computer', at: now },
                    },
                ],
            },
            files: [
                { path: 'omicron.md', size: 10, mediaType: 'text/markdown', updatedAt: now, added: null },
                {
                    path: 'upsilon.md',
                    size: 2_000,
                    mediaType: 'text/markdown',
                    updatedAt: now,
                    added: { by: 'Eta', via: 'app', at: now },
                },
            ],
        },
        { dotId: 'd9', dotName: null, archived: false, totalBytes: 0, retentionDays: 0, dataset: null, files: [] },
    ],
};
const audit = (patch: Partial<DataAuditEntry>): DataAuditEntry => ({
    id: 'a0',
    actorKind: 'user',
    actorId: 'u-ada',
    dotId: null,
    dotName: null,
    datasetId: 'ds1',
    target: 'posts',
    action: 'omicron_pi',
    outcome: 'ok',
    detail: 'Upsilon',
    createdAt: now - DAY,
    ...patch,
});
const AUDIT: DataAuditEntry[] = [
    audit({ id: 'a1' }),
    audit({ id: 'a2', actorKind: 'dot', dotName: 'Bob', outcome: 'denied' }),
    audit({ id: 'a3', actorKind: 'dot', outcome: 'error' }),
    audit({ id: 'a4', actorKind: 'token', dotName: 'Bob', outcome: 'pending' }),
    audit({ id: 'a5', actorKind: 'token' }),
    audit({ id: 'a6', actorKind: 'system' }),
    audit({ id: 'a7', actorKind: 'plugin' }),
];
const DETAIL: DatasetDetail = {
    dataset: plugin,
    tables: [
        {
            name: 'posts',
            rowCount: 3,
            history: true,
            columns: [
                { name: 'id', type: 'INTEGER', primaryKey: true },
                { name: 'body', type: 'TEXT', primaryKey: false },
            ] as never,
            indexes: [
                { name: 'posts_body', columns: ['body', 'id'], unique: true },
                { name: 'posts_id', columns: ['id'], unique: false },
            ] as never,
        },
        {
            name: 'events',
            rowCount: 40,
            kind: 'analytical',
            columns: [{ name: 'at', type: 'DATE', primaryKey: false }] as never,
            analytical: {
                partitionBy: { column: 'at', grain: 'day' },
                parts: 3,
                bytes: 5_000,
                partitions: 2,
                firstPartition: '2026-11-01',
                lastPartition: '2026-11-02',
                retention: { days: 30, source: 'override', override: 30, declared: 60, workspaceDefault: null },
            },
        },
        {
            name: 'months',
            rowCount: 1,
            kind: 'analytical',
            columns: [] as never,
            analytical: {
                partitionBy: { column: 'at', grain: 'month' },
                parts: 1,
                bytes: 10,
                partitions: 0,
                firstPartition: null,
                lastPartition: null,
                retainDays: 90,
            },
        },
        { name: 'logs', rowCount: 0, history: false, columns: [] as never },
    ],
};
const ROWS: RowsPage = {
    table: 'posts',
    columns: ['id', 'body'],
    rows: [
        [1, 'Omicron'],
        [2, null],
        [3, { $blob: 'AAAA' }],
    ],
    rowids: [1, 2, 3],
    truncated: false,
    ms: 1,
    offset: 0,
    limit: 50,
    total: 3,
};
const QUERY: QueryResult = { columns: ['n'], rows: [[1]], truncated: true, ms: 12 };
const PREVIEW: AnalyticalRetentionPreview = {
    table: 'events',
    days: 10,
    partitions: 2,
    parts: 2,
    rows: 1_200,
    bytes: 4_000,
    firstPartition: '2026-11-01',
    lastPartition: '2026-11-02',
};
const field = (name: string, patch: Partial<FieldSettingEntry> = {}): FieldSettingEntry => ({
    field: name,
    label: name,
    kind: 'text',
    fallback: 'text',
    editable: true,
    required: false,
    isKey: false,
    settings: {},
    type: 'TEXT',
    kinds: ['text', 'long_text', 'select'],
    version: 0,
    ...patch,
});
const FIELDS: FieldSettingsResponse = {
    schema: 1,
    canEdit: true,
    fields: [
        field('id', { kind: 'id', isKey: true, declaredBy: 'Omega', kinds: ['text', 'id'] }),
        field('body', {
            kind: 'select',
            settings: {
                options: [
                    { id: 'o1', label: 'Omicron', color: 'green' },
                    { id: 'o2', label: '', color: 'teal' },
                ],
            },
        }),
        field('price', { kind: 'currency', kinds: ['currency', 'number'], settings: { currency: 'EUR' } }),
        field('weight', { kind: 'number', kinds: ['number', 'percent'] }),
        field('due', { kind: 'date', kinds: ['date', 'datetime'] }),
        field('owner', { kind: 'person', kinds: ['person', 'people'] }),
        field('gone', { missing: true, kind: 'long_text', label: 'Upsilon', type: '', kinds: [] }),
    ],
};

const media = (patch: Partial<MediaItem>): MediaItem => ({
    id: 'f1',
    path: 'shot.png',
    name: 'shot.png',
    folder: '',
    size: 2_048,
    mediaType: 'image/png',
    kind: 'image',
    createdAt: now - DAY,
    updatedAt: now - DAY,
    createdByDotId: null,
    dotName: null,
    attachments: [],
    ...patch,
});
const attachment = (patch: Record<string, unknown>) =>
    ({
        id: 'cbatt_a',
        threadId: 'c1',
        threadTitle: 'Omicron',
        dotId: 'd1',
        dotName: 'Bob',
        source: 'web',
        boundAt: 2,
        ...patch,
    }) as MediaItem['attachments'][number];
const ITEMS: MediaItem[] = [
    media({ attachments: [attachment({})] }),
    media({
        id: 'f2',
        path: 'notes.md',
        name: 'notes.md',
        mediaType: 'text/markdown',
        kind: 'text',
        attachments: [attachment({ threadTitle: null })],
    }),
    media({
        id: 'f3',
        path: 'q3.pdf',
        name: 'q3.pdf',
        mediaType: 'application/pdf',
        kind: 'pdf',
        createdByDotId: 'd1',
        dotName: 'Bob',
        attachments: [attachment({ threadId: null })],
    }),
    media({
        id: 'f4',
        path: 'plain.txt',
        name: 'plain.txt',
        mediaType: 'text/plain',
        kind: 'text',
        createdByDotId: 'd9',
        attachments: [attachment({ source: 'telegram', threadTitle: null })],
    }),
    media({
        id: 'f5',
        path: 'blob.bin',
        name: 'blob.bin',
        mediaType: 'application/octet-stream',
        kind: 'file',
        attachments: [attachment({ source: 'telegram' })],
    }),
    media({
        id: 'f6',
        path: 'data.csv',
        name: 'data.csv',
        mediaType: 'text/csv',
        kind: 'text',
        attachments: [attachment({ source: 'telegram', dotName: null })],
    }),
    media({
        id: 'f7',
        path: 'other.json',
        name: 'other.json',
        mediaType: 'application/json',
        kind: 'file',
        attachments: [attachment({ dotName: null })],
    }),
];
const TREE = [
    'attachments/',
    'dots/',
    'dots/d1/',
    'dots/d9/',
    'zeta/',
    'zeta/eta/',
    'zeta/eta/theta/',
    'zeta/eta/theta/iota/',
];
const listing = (folder: string, items: MediaItem[] = ITEMS): MediaListing => ({
    folder,
    folders: folder ? [] : ['attachments/', 'dots/', 'zeta/'],
    tree: TREE,
    items: folder ? [] : items,
    nextCursor: folder ? undefined : 'more',
    usage: DATA.usage.all![0]!,
    limits,
});
const FOLDER_GRANTS: GrantView[] = [
    { ...GRANTS[1]!, folder: 'zeta/eta/', access: 'read' },
    { ...GRANTS[1]!, id: 'g3', dotId: 'd2', dotName: 'Eta', folder: 'zeta/', access: 'write' },
    { ...GRANTS[1]!, id: 'g4', dotId: 'd2', dotName: 'Eta', folder: 'zeta/', access: 'read' },
];

/** The data words: names in the fixtures, and the technical names the pages show as they are. */
const FIXTURE_TEXT = [
    'Alpha',
    'Delta',
    'Bob',
    'Ada',
    'Eta',
    'Omega',
    'Sigma',
    'Upsilon',
    'Omicron',
    'Lambda',
    'Kappa',
    'Iota',
    'Theta',
    'Zeta',
    'Nu',
    'Xi',
    'Pi',
    'Rho',
    'Tau',
    'Chi',
    'Psi',
    'Phi',
    'Mu',
    // Paths, as the folder menus show them.
    'attachments/',
    'omicron.md',
    'upsilon.md',
    'iota',
    // The audit's action, as the server names it.
    'omicron pi',
    'omicron',
    'upsilon',
    'zeta',
    'eta',
    'theta',
    'dots',
    'd1',
    'd9',
    'posts_body',
    'posts_id',
    'posts',
    'events',
    'months',
    'logs',
    'body',
    'id',
    'at',
    'price',
    'weight',
    'due',
    'owner',
    'gone',
    'INTEGER',
    'TEXT',
    'DATE',
    'EUR',
    'teal',
    // The query box's SQL, the person's own.
    'SELECT',
    'FROM',
    'LIMIT',
    // Files' names and their types' names.
    'shot.png',
    'notes.md',
    'q3.pdf',
    'plain.txt',
    'blob.bin',
    'data.csv',
    'other.json',
    'image/png',
    'text/markdown',
    'application/pdf',
    'application/octet-stream',
    'PNG',
    'Markdown',
    'PDF',
    'CSV',
    'JSON',
];
/**
 * Shared components' and other modules' words, not these modules': the
 * sidebar's toggle, the breadcrumb's landmark, a dialog's close button
 * (components/), and the Ctrl key.
 */
const SHARED_TEXT = ['Toggle Sidebar', 'Collapse sidebar', 'breadcrumb', 'Close', 'Ctrl'];

/**
 * The words Intl itself writes for en-XA: month and weekday names, day
 * periods (AM, PM), and the units the bytes, duration and millisecond
 * formatters write (kB, MB, sec, ms). They are the locale's data, as
 * `{{when, datetime}}` and `{{size, bytes}}` format them, not copy to
 * translate. Taken from Intl, not listed, so they follow the engine's CLDR.
 */
const INTL_WORDS = (() => {
    const words = new Set<string>();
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
        add({ hour: 'numeric', hour12: true, dayPeriod: 'short' }, Date.UTC(2026, 0, 1, hour));
    }
    const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte', 'hour', 'minute', 'second', 'millisecond'];
    for (const unit of units) {
        const format = new Intl.NumberFormat('en-XA', { style: 'unit', unit, unitDisplay: 'short' });
        for (const amount of [0, 1, 1.5, 2, 42]) {
            for (const match of format.format(amount).matchAll(/\p{L}{2,}/gu)) {
                words.add(match[0]);
            }
        }
    }
    return words;
})();

/** What `/api/…` answers, by path and method; null: the default below. */
let respond: (path: string, method: string, search: string) => [number, unknown] | null;
const answer = (path: string, method: string, search: string): [number, unknown] => {
    const custom = respond(path, method, search);
    if (custom) {
        return custom;
    }
    if (path === '/api/workspace') {
        return [200, workspace];
    }
    if (path === '/api/state') {
        return [200, state];
    }
    if (path === '/api/data' && method === 'GET') {
        return [200, DATA];
    }
    if (path === '/api/data/audit') {
        return [200, AUDIT];
    }
    if (path === '/api/data/datasets/ds1' && method === 'GET') {
        return [200, DETAIL];
    }
    if (path === '/api/data/datasets/ds3' && method === 'GET') {
        return [200, { dataset: shared, tables: [DETAIL.tables[0]] }];
    }
    if (/^\/api\/data\/datasets\/ds[13]\/tables\/posts\/rows$/.test(path)) {
        return [200, ROWS];
    }
    if (path.endsWith('/fields')) {
        return [200, FIELDS];
    }
    if (/\/fields\/[^/]+$/.test(path) && method === 'PUT') {
        return [409, { code: 'options_in_use', error: 'Upsilon', inUse: [{ id: 'o1', label: 'Omicron', rows: 3 }] }];
    }
    if (/^\/api\/data\/datasets\/ds1\/(analytics\/)?query$/.test(path) && method === 'POST') {
        return [200, QUERY];
    }
    if (path.endsWith('/retention/preview')) {
        return [200, PREVIEW];
    }
    if (path === '/api/spaces/s1/page-tree') {
        return [
            200,
            [
                { id: 'p1', title: 'Upsilon' },
                { id: 'p2', title: ' ' },
            ],
        ];
    }
    if (path === '/api/media' && method === 'GET') {
        const folder = new URLSearchParams(search).get('folder') ?? '';
        return [200, listing(folder)];
    }
    if (path === '/api/data/grants' && method === 'GET') {
        return [200, FOLDER_GRANTS];
    }
    // Whatever else a page asks: nothing to show, in no words.
    return [404, { error: '—' }];
};

let host: HTMLElement;
let root: Root | undefined;
let fetched: string[] = [];
let requests: string[] = [];
const zone = process.env.TZ;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    process.env.TZ = TIME_ZONE;
    fetched = [];
    requests = [];
    respond = () => null;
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
        const method = init?.method ?? 'GET';
        requests.push(`${method} ${url.pathname}`);
        if (/^\/api\/media\/items\/[^/]+\/content$/.test(url.pathname)) {
            return new Response('Omicron');
        }
        const [status, body] = answer(url.pathname, method, url.search);
        return Response.json(body, { status });
    });
    host = document.createElement('div');
    document.body.append(host);
});
afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    host.remove();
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

async function open(path: string, asked: string[][] = []) {
    const router = createTestRouter(path, {
        services: () => ({
            ...fetchServices(),
            i18n: async (namespaces) => {
                asked.push([...namespaces]);
                return pseudoPage(namespaces);
            },
        }),
    });
    root = createRoot(host);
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

const escape = async () => {
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await settle(4);
};

/** A Radix menu's trigger opens on a pointer press, not a click. */
const openMenu = async (trigger: Element) => {
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });
    await settle(4);
};

const change = async (element: Element, value: string) => {
    const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
    await act(async () => {
        Object.getOwnPropertyDescriptor(prototype.prototype, 'value')!.set!.call(element, value);
        element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    });
    await settle(4);
};

// The header's slots hold other modules' buttons (Ask a socio, Report issue).
const HEADER_SKIP = ['[data-slot="header-actions"]'];

/**
 * Every dialog open now reads in en-XA. The shared confirmation's Cancel
 * (components/confirm-delete) is its own, still English.
 */
function dialogsRead() {
    const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
    expect(dialogs.length).toBeGreaterThan(0);
    for (const dialog of dialogs) {
        const copy = dialog.cloneNode(true) as Element;
        if (/confirm-delete/.test(dialog.getAttribute('data-slot') ?? '')) {
            [...copy.querySelectorAll('button')].find((button) => button.textContent === 'Cancel')?.remove();
        }
        expect(untranslated(readable(copy))).toEqual([]);
    }
}

/** Every menu open now reads in en-XA. */
function menusRead() {
    const menus = [...document.querySelectorAll('[role="menu"]')];
    expect(menus.length).toBeGreaterThan(0);
    for (const menu of menus) {
        expect(untranslated(readable(menu))).toEqual([]);
    }
}

/** A string of `ns` in en-XA, by its dotted key. */
const word = (ns: string, key: string) =>
    key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown>)[part], pseudo(ns)) as string;

const buttonWith = (scope: Element, text: string) =>
    [...scope.querySelectorAll('button')].find((button) => button.textContent?.includes(text));

it('inlines each Data and Media route’s words, and loads the rest on demand', () => {
    const own = readdirSync(locales)
        .map((name) => name.slice(0, -'.json'.length))
        .filter((ns) => /^(dataspace|media)(\.|$)/.test(ns));
    expect(own.filter((ns) => !inlined.has(ns)).sort()).toEqual(ON_DEMAND);
    expect(routes['data']).toEqual(['dataspace', 'dataspace.page']);
    expect(routes['data:dataset']).toEqual(['dataspace', 'dataspace.dataset']);
    expect(routes['media']).toEqual(['media']);
    expect(routes.root).not.toEqual(expect.arrayContaining(['dataspace']));
    expect(routes.root).not.toEqual(expect.arrayContaining(['media']));
});

it('renders every tab of the Data page in en-XA', async () => {
    const asked: string[][] = [];
    const router = await open('/data', asked);
    expect(asked).toContainEqual(routes['data']);
    await until(() => !!document.querySelector('[data-dataset="Nu"]'), 'the datasets');
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    expect(untranslated(readable($('[data-slot="data-page"]')))).toEqual([]);
    for (const tab of ['files', 'shared', 'dots', 'audit', 'usage']) {
        await act(async () => router.navigate(`/data?tab=${tab}`));
        await settle();
        if (tab === 'audit') {
            await until(() => !!document.querySelector('[data-slot="data-audit"]'), 'the audit trail');
        }
        expect(untranslated(readable($('[data-slot="data-page"]'))), tab).toEqual([]);
    }
    // A folder grant's target shows its path box.
    await act(async () => router.navigate('/data?tab=dots'));
    await settle();
    const target = document.querySelector<HTMLSelectElement>('[data-slot="grant-target"]')!;
    await change(target, '__folder');
    expect(untranslated(readable($('[data-slot="data-page"]')))).toEqual([]);
});

it('says the audit trail is empty, and a Data page with nothing yet, in en-XA', async () => {
    respond = (path) =>
        path === '/api/data'
            ? [200, { ...DATA, datasets: [], grants: [], shared: [] }]
            : path === '/api/data/audit'
              ? [200, []]
              : null;
    const router = await open('/data');
    await until(() => !!document.querySelector('[data-slot="data-page"] table') === false, 'the page');
    expect(untranslated(readable($('[data-slot="data-page"]')))).toEqual([]);
    for (const tab of ['shared', 'audit']) {
        await act(async () => router.navigate(`/data?tab=${tab}`));
        await settle();
        expect(untranslated(readable($('[data-slot="data-page"]'))), tab).toEqual([]);
    }
});

it('asks before deleting a shared table in en-XA, its words loaded on demand', async () => {
    await open('/data?tab=shared');
    await until(() => !!document.querySelector('[data-slot="shared-areas"] button'), 'the shared areas');
    await click(document.querySelector('[data-slot="shared-areas"] button')!);
    await until(() => !!document.querySelector('[data-slot="confirm-delete"]'), 'the confirmation');
    expect(fetched).toContain('dataspace.dialogs');
    dialogsRead();
});

it('renders a dataset’s page in en-XA: settings, tables, Fields, query, audit', async () => {
    const asked: string[][] = [];
    await open('/data/datasets/ds1', asked);
    expect(asked).toContainEqual(routes['data:dataset']);
    await until(() => !!document.querySelector('[data-slot="dataset-fields"]'), 'the Fields panel');
    await until(() => !!document.querySelector('[data-slot="rows-range"]'), 'the rows');
    expect(fetched).toContain('dataspace.fields');
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    expect(untranslated(readable($('[data-slot="dataset-page"]')))).toEqual([]);
    // Each table: the analytical one with its retention control, by month, and one without history.
    for (const name of ['events', 'months', 'logs']) {
        const tab = [...document.querySelectorAll('[role="tab"]')].find((item) => item.textContent?.startsWith(name));
        await click(tab!);
        if (name === 'events') {
            await until(() => !!document.querySelector('[data-slot="table-retention-control"]'), 'the retention');
            expect(fetched).toContain('dataspace.retention');
        }
        expect(untranslated(readable($('[data-slot="dataset-page"]'))), name).toEqual([]);
    }
    // A query's result, cut short.
    await click(buttonWith($('[data-slot="dataset-page"]'), word('dataspace.dataset', 'query.run'))!);
    // The last table read is analytical: the query is DuckDB's.
    await until(() => requests.includes('POST /api/data/datasets/ds1/analytics/query'), 'the query');
    await settle();
    expect(untranslated(readable($('[data-slot="dataset-page"]')))).toEqual([]);
});

it('says a table has no rows, and a dataset no tables, in en-XA', async () => {
    respond = (path) =>
        path.endsWith('/tables/posts/rows') ? [200, { ...ROWS, rows: [], rowids: [], total: 0 }] : null;
    const router = await open('/data/datasets/ds1');
    await until(() => !!document.querySelector('[data-slot="rows-range"]'), 'the rows');
    expect(untranslated(readable($('[data-slot="dataset-page"]')))).toEqual([]);
    respond = (path) =>
        path === '/api/data/datasets/ds2'
            ? [200, { dataset: dataset({ id: 'ds2', name: 'Xi', access: 'read', ownerName: 'Eta' }), tables: [] }]
            : null;
    await act(async () => router.navigate('/data/datasets/ds2'));
    await until(() => document.querySelector('[data-slot="page-header-title"]')?.textContent === 'Xi', 'Xi');
    expect(untranslated(readable($('[data-slot="dataset-page"]')))).toEqual([]);
});

it('opens a dataset’s dialogs in en-XA, their words loaded on demand', async () => {
    await open('/data/datasets/ds1');
    await until(() => !!document.querySelector('[data-slot="table-history-toggle"]'), 'the page');
    // Turn row history off.
    await click($('[data-slot="table-history-toggle"]'));
    await until(() => !!document.querySelector('[role="alertdialog"]'), 'the row history dialog');
    expect(fetched).toContain('dataspace.dialogs');
    dialogsRead();
    await escape();
    // Delete the dataset (the header's last button).
    const actions = [...document.querySelectorAll('[data-page-heading] button')];
    await click(actions.at(-1)!);
    await until(() => !!document.querySelector('[role="alertdialog"]'), 'the delete dialog');
    dialogsRead();
    await escape();
    // A lower retention, previewed.
    const tab = [...document.querySelectorAll('[role="tab"]')].find((item) => item.textContent?.startsWith('events'));
    await click(tab!);
    await until(() => !!document.querySelector('[data-slot="table-retention-control"]'), 'the retention');
    const control = $('[data-slot="table-retention-control"]');
    await change(control.querySelector('input')!, '10');
    await click(control.querySelector('button')!);
    await until(() => !!document.querySelector('[data-slot="table-retention-preview"]'), 'the preview');
    dialogsRead();
    await escape();
    // Removing options rows still use.
    const fields = [...document.querySelectorAll('[data-slot="dataset-field"]')];
    const save = buttonWith(fields[1]!, word('dataspace.fields', 'save'))!;
    await click(save);
    await until(() => !!document.querySelector('[role="alertdialog"]'), 'the options in use');
    // Its description is the server's message.
    dialogsRead();
});

it('asks before deleting a row of a company socio’s shared table in en-XA', async () => {
    await open('/data/datasets/ds3');
    await until(() => !!document.querySelector('[data-slot="rows-range"]'), 'the rows');
    expect(untranslated(readable($('[data-slot="dataset-page"]')))).toEqual([]);
    const row = document.querySelector('[data-slot="dataset-page"] tbody button')!;
    await click(row);
    await until(() => !!document.querySelector('[data-slot="confirm-delete"]'), 'the confirmation');
    dialogsRead();
});

it('says a dataset isn’t there in en-XA', async () => {
    await open('/data/datasets/gone');
    await until(() => !!document.querySelector('[data-slot="page-header-title"]'), 'the page');
    expect(untranslated(readable($('main')))).toEqual([]);
});

it('renders the Media page in en-XA: grid, list, crumbs and menus', async () => {
    const asked: string[][] = [];
    const router = await open('/media', asked);
    expect(asked).toContainEqual(routes['media']);
    await until(() => !!document.querySelector('[data-slot="media-grid"]'), 'the grid');
    expect(untranslated(readable($('[data-slot="app-header"]'), HEADER_SKIP))).toEqual([]);
    expect(untranslated(readable($('[data-slot="media-page"]')))).toEqual([]);
    await openMenu($('[data-slot="media-item-menu"]'));
    menusRead();
    await escape();
    await act(async () => router.navigate('/media?view=list'));
    await settle();
    await until(() => !!document.querySelector('[data-slot="media-list"]'), 'the list');
    expect(untranslated(readable($('[data-slot="media-page"]')))).toEqual([]);
    // Deep in a folder: the crumbs collapse, the folder has its menu.
    await act(async () => router.navigate('/media?folder=zeta/eta/theta/iota/'));
    await settle();
    await until(() => !!document.querySelector('[data-slot="media-crumbs-more"]'), 'the crumbs');
    expect(untranslated(readable($('[data-slot="media-page"]')))).toEqual([]);
    await openMenu($('[data-slot="media-crumbs-more"]'));
    menusRead();
    await escape();
    const crumbs = $('[data-slot="media-crumbs"]');
    await openMenu([...crumbs.querySelectorAll('button')].at(-1)!);
    menusRead();
    await escape();
    // A search that finds nothing, and a socio's folder.
    await act(async () => router.navigate('/media?folder=dots/d9/&q=nothing'));
    await settle();
    expect(
        untranslated(readable($('[data-slot="media-page"]')).map((text) => text.replaceAll('nothing', ' '))),
    ).toEqual([]);
});

it('says a folder is empty in en-XA', async () => {
    respond = (path, method) => (path === '/api/media' && method === 'GET' ? [200, listing('zeta/')] : null);
    await open('/media?folder=zeta/');
    await until(() => !!document.querySelector('[data-slot="media-empty"]'), 'the empty folder');
    expect(untranslated(readable($('[data-slot="media-page"]')))).toEqual([]);
});

it('previews a file in en-XA, its words loaded on demand', async () => {
    await open('/media');
    await until(() => !!document.querySelector('[data-slot="media-card"]'), 'the grid');
    for (const index of [0, 1, 4]) {
        await click(document.querySelectorAll('[data-slot="media-card"]')[index]!);
        await until(() => !!document.querySelector('[data-slot="media-preview"]'), 'the preview');
        expect(fetched).toContain('media.preview');
        if (index === 1) {
            await until(() => !!document.querySelector('[data-slot="media-text-preview"]'), 'the text');
        }
        dialogsRead();
        await escape();
    }
});

it('opens Media’s dialogs in en-XA, their words loaded on demand', async () => {
    await open('/media?folder=zeta/eta/');
    await until(() => !!document.querySelector('[data-slot="media-crumbs"]'), 'the page');
    const heading = () => [...document.querySelectorAll('[data-page-heading] button')];
    // New folder, with a name it can't take.
    await click(heading()[0]!);
    await until(() => !!document.querySelector('[data-slot="media-move-dialog"]'), 'the new folder dialog');
    expect(fetched).toContain('media.dialogs');
    await change($('[data-slot="media-move-dialog"] input'), '-bad');
    dialogsRead();
    await escape();
    // The open folder's menu: socio access, rename, delete.
    const folderMenu = () => [...$('[data-slot="media-crumbs"]').querySelectorAll('button')].at(-1)!;
    const items = () => [...document.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
    for (const [index, slot] of [
        [0, 'media-folder-access'],
        [1, 'media-move-dialog'],
        [2, 'media-confirm-delete'],
    ] as const) {
        await openMenu(folderMenu());
        await act(async () => items()[index]!.click());
        await settle();
        await until(() => !!document.querySelector(`[data-slot="${slot}"]`), slot);
        if (slot === 'media-folder-access') {
            await until(
                () => !document.querySelector('[data-slot="media-folder-access"] [data-slot="skeleton"]'),
                'the grants',
            );
        }
        dialogsRead();
        await escape();
    }
});

it('asks before moving and deleting a file in en-XA', async () => {
    await open('/media');
    await until(() => !!document.querySelector('[data-slot="media-item-menu"]'), 'the grid');
    const menus = () => [...document.querySelectorAll('[data-slot="media-item-menu"]')];
    const items = () => [...document.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
    // A folder card's menu (Move to…), then a file's: Move to… and Delete.
    for (const [menu, item, slot] of [
        [0, 0, 'media-move-dialog'],
        [3, 0, 'media-move-dialog'],
        [3, 1, 'media-confirm-delete'],
        [4, 1, 'media-confirm-delete'],
    ] as const) {
        await openMenu(menus()[menu]!);
        await act(async () => items()[item]!.click());
        await settle();
        await until(() => !!document.querySelector(`[data-slot="${slot}"]`), slot);
        dialogsRead();
        await escape();
    }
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
    const { FieldsPanel } = await import('../src/modules/dataspace/FieldsPanel');
    const { AnalyticalRetentionControl } = await import('../src/modules/dataspace/AnalyticalRetention');
    const { MoveDialog } = await import('../src/modules/media/MoveDialog');
    const { FolderAccess } = await import('../src/modules/media/FolderAccess');
    const { MediaPreview, TextPreview } = await import('../src/modules/media/MediaPreview');
    for (const Component of [FieldsPanel, AnalyticalRetentionControl, MoveDialog, FolderAccess, MediaPreview]) {
        const Shown = Component as unknown as ComponentType<Record<string, unknown>>;
        expect(serverRender(<Shown />), Component.displayName).toBe('');
    }
    // A text preview shows its text when it's read, and no words until they're in.
    expect(serverRender(<TextPreview url="/x" />)).not.toMatch(/preview:|Loading/);
});

// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import type { DataSpaceState, DatasetDetail, DatasetView } from '@socio/shared/data-types';
import type { FieldSettingsResponse } from '@socio/shared/dataset-views/contract';
import type { MediaItem, MediaListing } from '@socio/shared/media-types';
import type { WorkspaceState } from '@socio/shared/types';

import { DataPage } from '../src/modules/dataspace/DataPage';
import { DatasetPage } from '../src/modules/dataspace/DatasetPage';
import { MediaPage } from '../src/modules/media/MediaPage';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// A language change on the Data pages and Media (#82's rule): the words
// change, and nothing else does. No list or dataset is read again, and
// what the person typed, the query's result and an open dialog stay. The
// callbacks and effects read the latest t through a ref, so a new t
// doesn't make them run again.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

// Radix menus measure themselves.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const locales = join(import.meta.dirname, '../../i18n/locales/en-US');
const NAMESPACES = readdirSync(locales).map((name) => name.slice(0, -'.json'.length));
const pseudo = (ns: string) =>
    pseudoDictionary(JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Dictionary);

const view = (patch: Partial<DatasetView>): DatasetView => ({
    id: 'ds1',
    name: 'Nu',
    description: '',
    kind: 'dataset',
    ownerUserId: 'u-ada',
    createdByDotId: null,
    scratchForDotId: null,
    fromDeletedDot: false,
    sharedSpaceId: 's1',
    retentionDays: null,
    sizeBytes: 1_000,
    tableCount: 1,
    createdAt: 1,
    updatedAt: 2,
    access: 'owner',
    ...patch,
});
const DATA = {
    datasets: [view({})],
    grants: [],
    usage: {
        limits: { userMaxBytes: 1_000_000, datasetMaxBytes: 1, fileMaxBytes: 1, queryTimeoutMs: 5_000 },
        own: { datasets: 1, datasetBytes: 1, files: 0, fileBytes: 0, totalBytes: 1_000 },
    },
    shared: [],
} as unknown as DataSpaceState;
const DETAIL: DatasetDetail = {
    dataset: view({}),
    tables: [
        {
            name: 'posts',
            rowCount: 1,
            columns: [{ name: 'id', type: 'INTEGER', primaryKey: true }] as never,
        },
    ],
};
const FIELDS: FieldSettingsResponse = {
    schema: 1,
    canEdit: true,
    fields: [
        {
            field: 'id',
            label: 'id',
            kind: 'text',
            fallback: 'text',
            editable: true,
            required: false,
            isKey: true,
            settings: {},
            type: 'INTEGER',
            kinds: ['text'],
            version: 0,
        },
    ],
};
const item: MediaItem = {
    id: 'f1',
    path: 'notes.md',
    name: 'notes.md',
    folder: '',
    size: 10,
    mediaType: 'text/markdown',
    kind: 'text',
    createdAt: 1,
    updatedAt: 2,
    createdByDotId: null,
    dotName: null,
    attachments: [],
};
const LISTING: MediaListing = {
    folder: '',
    folders: ['zeta/'],
    tree: ['zeta/'],
    items: [item],
    usage: { userId: 'u-ada', datasets: 0, datasetBytes: 0, files: 1, fileBytes: 10, totalBytes: 10 },
    limits: { userMaxBytes: 1_000, fileMaxBytes: 1_000 } as never,
};

const shell = {
    workspace: {
        user: { id: 'u-ada', name: 'Ada', role: 'admin' },
        flags: { on: ['datasets-in-spaces'] },
        spaces: [{ id: 's1', name: 'Delta', access: 'editor' }],
        dots: [{ id: 'd1', name: 'Bob' }],
    } as unknown as WorkspaceState,
} as unknown as Shell;

let host: HTMLDivElement;
let root: Root;
let requests: string[];

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    requests = [];
    Element.prototype.scrollIntoView ??= () => {};
    Element.prototype.hasPointerCapture ??= () => false;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        requests.push(`${method} ${url.pathname}`);
        const body =
            url.pathname === '/api/data/datasets/ds1/query'
                ? { columns: ['n'], rows: [[42]], truncated: false, ms: 3 }
                : url.pathname.endsWith('/rows')
                  ? {
                        table: 'posts',
                        columns: ['id'],
                        rows: [[1]],
                        offset: 0,
                        limit: 50,
                        total: 1,
                        truncated: false,
                        ms: 1,
                    }
                  : url.pathname.endsWith('/fields')
                    ? FIELDS
                    : url.pathname === '/api/data/datasets/ds1'
                      ? DETAIL
                      : url.pathname === '/api/media'
                        ? LISTING
                        : url.pathname === '/api/data'
                          ? DATA
                          : [];
        return Response.json(body);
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
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

function render(path: string, pattern: string, page: ReactNode) {
    const router = createMemoryRouter([{ path: pattern, element: page }], { initialEntries: [path] });
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
}

const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) =>
    act(() => {
        const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
        Object.getOwnPropertyDescriptor(prototype.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });

/** Switches the instance the components read to en-XA (every namespace in), then back. */
async function inPseudoLocale(check: () => void | Promise<void>) {
    const i18n = getI18n();
    const before = i18n.language;
    for (const ns of NAMESPACES) {
        i18n.addResourceBundle('en-XA', ns, pseudo(ns), true, true);
    }
    try {
        await act(async () => void (await i18n.changeLanguage('en-XA')));
        await settle();
        await check();
    } finally {
        await act(async () => void (await i18n.changeLanguage(before)));
    }
}

const title = () => document.querySelector('[data-slot="page-header-title"]')?.textContent ?? '';

it('keeps the Data page’s typing and reads nothing again when the language changes', async () => {
    render('/data', '/data', <DataPage initial={DATA} />);
    await until(() => !!host.querySelector('[data-dataset="Nu"]'), 'the datasets');
    const name = host.querySelector<HTMLInputElement>('input[maxlength="80"]')!;
    type(name, 'Omicron');
    const asked = requests.length;
    await inPseudoLocale(() => {
        expect(title()).toMatch(/^\[.+\]$/);
        expect(host.querySelector<HTMLInputElement>('input[maxlength="80"]')).toBe(name);
        expect(name.value).toBe('Omicron');
        expect(requests.slice(asked)).toEqual([]);
    });
});

it('keeps a dataset’s query, its result and the Fields panel’s typing when the language changes', async () => {
    render('/data/datasets/ds1', '/data/datasets/:datasetId', <DatasetPage initial={DETAIL} />);
    await until(() => !!host.querySelector('[data-slot="dataset-fields"]'), 'the Fields panel');
    await until(() => !!host.querySelector('[data-slot="rows-range"]'), 'the rows');
    const sql = host.querySelector<HTMLTextAreaElement>('textarea')!;
    type(sql, 'SELECT 42 AS n');
    const run = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Run query'))!;
    await act(async () => run.click());
    await until(() => !!host.querySelector('table[aria-label="Query result"]'), 'the result');
    const label = host.querySelector<HTMLInputElement>('[data-slot="dataset-field"] input[maxlength="100"]')!;
    type(label, 'Omicron');
    const asked = requests.length;
    await inPseudoLocale(() => {
        expect(title()).toBe('Nu');
        expect(host.querySelector('[data-slot="dataset-page"]')!.textContent).toMatch(/\[/);
        expect(host.querySelector('textarea')!.value).toBe('SELECT 42 AS n');
        expect(host.querySelector('table[aria-label="Query result"]')).toBeNull();
        expect(host.querySelector('[data-slot="dataset-page"]')!.textContent).toContain('42');
        expect(host.querySelector<HTMLInputElement>('[data-slot="dataset-field"] input[maxlength="100"]')).toBe(label);
        expect(label.value).toBe('Omicron');
        expect(requests.slice(asked)).toEqual([]);
    });
});

it('keeps Media’s search and an open dialog when the language changes, and lists nothing again', async () => {
    render('/media', '/media', <MediaPage initial={{ query: { folder: '', q: '', kind: '' }, listing: LISTING }} />);
    await until(() => !!host.querySelector('[data-slot="media-grid"]'), 'the grid');
    const search = host.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')!;
    // The search follows typing, a moment after it stops.
    type(search, 'om');
    await until(() => requests.includes('GET /api/media'), 'the search');
    const newFolder = document.querySelector<HTMLButtonElement>('[data-page-heading] button')!;
    await act(async () => newFolder.click());
    await until(() => !!document.querySelector('[data-slot="media-move-dialog"]'), 'the new folder dialog');
    const name = document.querySelector<HTMLInputElement>('[data-slot="media-move-dialog"] input')!;
    type(name, 'omicron');
    await settle();
    const asked = requests.length;
    await inPseudoLocale(() => {
        expect(title()).toMatch(/^\[.+\]$/);
        expect(document.querySelector('[data-slot="media-move-dialog"]')!.textContent).toMatch(/\[/);
        expect(document.querySelector('[data-slot="media-move-dialog"] input')).toBe(name);
        expect(name.value).toBe('omicron');
        expect(search.value).toBe('om');
        expect(requests.slice(asked)).toEqual([]);
    });
});

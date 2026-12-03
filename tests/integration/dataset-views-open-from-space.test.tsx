// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DataSpaceState, DatasetView, RowsPage } from '@socio/shared/data-types';
import type { FieldDisplay, ViewListResponse, ViewRowsPage } from '@socio/shared/dataset-views/contract';
import type { SpaceItemsResponse } from '@socio/shared/spaces/space-items';
import type { State, WorkspaceState } from '@socio/shared/types';

import { createTestRouter } from '../../packages/client/tests/helpers/app-router';
import { DEFAULT_DATA_LIMITS } from '../../src/server/dataspace/contract';

vi.mock('@copilotkit/react-core/v2', () => ({
    CopilotKitProvider: ({ children }: { children: unknown }) => children,
}));

// A dataset's table view opens from its item in its Space (CB-451,
// step 8): with `dataset-views` on, the dataset's page shows the
// table's views instead of its raw rows; off, the rows as before.
declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const state: State = {
    settings: { name: 'Brain', paused: false, researchAllowed: false, memoryAllowed: true },
    tasks: [],
    memories: [],
    mode: 'live',
    configured: false,
};
let flags: string[] = [];
const workspace = (): WorkspaceState =>
    ({
        user: { id: 'bob', name: 'Bob', role: 'member' },
        spaces: [{ id: 's1', name: 'Everyday', description: '', createdAt: 1, access: 'editor' }],
        dots: [
            {
                id: 'd1',
                spaceId: 's1',
                spaceIds: ['s1'],
                name: 'Dot',
                instructions: 'Dot helps.',
                researchAllowed: false,
                memoryAllowed: false,
                createdAt: 1,
            },
        ],
        conversations: [],
        setup: { model: false, voice: false, telegram: 'not_configured', missing: ['model'] },
        calls: [],
        flags: { on: flags },
    }) as unknown as WorkspaceState;
const dataset: DatasetView = {
    id: 'ds1',
    name: 'Sales',
    description: 'Deals.',
    kind: 'dataset',
    ownerUserId: 'bob',
    createdByDotId: null,
    scratchForDotId: null,
    fromDeletedDot: false,
    sharedSpaceId: 's1',
    retentionDays: null,
    sizeBytes: 8192,
    tableCount: 1,
    createdAt: 1,
    updatedAt: 1,
    access: 'owner',
};
const ITEMS: SpaceItemsResponse = {
    schema: 1,
    spaceId: 's1',
    items: [
        {
            kind: 'dataset',
            id: 'ds1',
            parentId: null,
            title: 'Sales',
            position: '1',
            version: 1,
            owner: 'person',
            tables: [{ name: 'deals', title: 'deals', rows: 2, analytical: false }],
        },
    ],
};
const FIELDS: FieldDisplay[] = [
    {
        field: 'title',
        label: 'Title',
        kind: 'text',
        fallback: 'text',
        editable: true,
        required: false,
        isKey: true,
        settings: {},
    },
    {
        field: 'amount',
        label: 'Amount',
        kind: 'currency',
        fallback: 'number',
        editable: true,
        required: false,
        isKey: false,
        settings: { currency: 'USD' },
    },
];
let calls: string[] = [];

const respond = (url: URL, init?: RequestInit): [number, unknown] => {
    const path = url.pathname;
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${path}`);
    const base = '/api/data/datasets/ds1/tables/deals';
    switch (path) {
        case '/api/state':
            return [200, state];
        case '/api/workspace':
            return [200, workspace()];
        case '/api/issues':
            return [200, { issues: [], users: {} }];
        case '/api/spaces/s1/items':
            return [200, ITEMS];
        case '/api/spaces/s1/page-tree':
            return [200, []];
        case '/api/data':
            return [
                200,
                {
                    datasets: [dataset],
                    shared: [],
                    grants: [],
                    files: [],
                    usage: {
                        limits: DEFAULT_DATA_LIMITS,
                        own: {
                            userId: 'bob',
                            datasets: 1,
                            datasetBytes: 8192,
                            files: 0,
                            fileBytes: 0,
                            totalBytes: 8192,
                        },
                    },
                } satisfies DataSpaceState,
            ];
        case '/api/data/datasets/ds1':
            return [
                200,
                {
                    dataset,
                    tables: [
                        {
                            name: 'deals',
                            rowCount: 2,
                            columns: [
                                { name: 'title', type: 'TEXT', notNull: false, primaryKey: true, defaultValue: null },
                                { name: 'amount', type: 'REAL', notNull: false, primaryKey: false, defaultValue: null },
                            ],
                        },
                    ],
                },
            ];
        case `${base}/rows`:
            return [
                200,
                {
                    table: 'deals',
                    offset: 0,
                    limit: 50,
                    total: 1,
                    columns: ['title'],
                    rows: [['raw-row']],
                    truncated: false,
                    ms: 1,
                } satisfies RowsPage,
            ];
        case `${base}/views`:
            return [
                200,
                {
                    schema: 1,
                    dataset: { id: 'ds1', name: 'Sales', spaceId: 's1', version: 1 },
                    table: { name: 'deals', title: 'deals', hasKey: true, analytical: false },
                    rights: { read: true, write: true, saveShared: true },
                    fields: FIELDS,
                    views: [
                        {
                            id: 'default',
                            name: 'All rows',
                            layout: 'table',
                            visibility: 'dataset',
                            version: 0,
                            hasDraft: false,
                        },
                    ],
                    lastUsedViewId: 'default',
                } satisfies ViewListResponse,
            ];
        case `${base}/views/default`:
            return [
                200,
                {
                    schema: 1,
                    view: {
                        schema: 1,
                        id: 'default',
                        dataset: 'ds1',
                        table: 'deals',
                        name: 'All rows',
                        layout: 'table',
                        query: {},
                        fields: [{ field: 'title' }, { field: 'amount' }],
                        options: {},
                        visibility: 'dataset',
                        version: 0,
                    },
                    skipped: [],
                    fields: FIELDS,
                },
            ];
        case `${base}/views/default/rows`:
            return [
                200,
                {
                    schema: 1,
                    viewId: 'default',
                    viewVersion: 0,
                    draftUsed: false,
                    datasetToken: 'g1.2',
                    fields: FIELDS,
                    compact: ['title'],
                    rows: [
                        { key: '"Acme renewal"', stamp: 'g1.1', values: { title: 'Acme renewal', amount: 1200 } },
                        { key: '"Globex pilot"', stamp: 'g1.2', values: { title: 'Globex pilot', amount: 300.5 } },
                    ],
                    users: {},
                    files: {},
                    next: null,
                    truncated: false,
                    at: 1,
                } satisfies ViewRowsPage,
            ];
        case `${base}/fields`:
            return [200, { schema: 1, canEdit: false, fields: [] }];
        case '/api/data/audit':
            return [200, []];
    }
    if (path.startsWith('/api/learning/')) {
        return [200, []];
    }
    return [404, { error: 'Not found.' }];
};

let root: Root;
let host: HTMLElement;
vi.setConfig({ testTimeout: 20_000 });
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    window.matchMedia = (query: string) =>
        ({
            matches: false,
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
        }) as unknown as MediaQueryList;
    calls = [];
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const [status, body] = respond(new URL(input, 'http://app.test'), init);
        return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

async function until(check: () => boolean, what: string) {
    for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}
async function openFromSpace() {
    const router = createTestRouter('/data');
    act(() => root.render(<RouterProvider router={router} />));
    await until(() => !!host.querySelector('[aria-label="Expand Everyday"]'), 'the Space in the sidebar');
    act(() => host.querySelector<HTMLElement>('[aria-label="Expand Everyday"]')!.click());
    const item = () =>
        [...host.querySelectorAll<HTMLAnchorElement>('a')].find(
            (a) => a.getAttribute('href') === '/data/datasets/ds1' && a.textContent?.includes('Sales'),
        );
    await until(() => !!item(), 'the dataset item');
    act(() => {
        item()!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
    await until(() => router.state.location.pathname === '/data/datasets/ds1', 'the dataset page');
    return router;
}

it('opens a dataset’s table view from its item in its Space', async () => {
    flags = ['datasets-in-spaces', 'dataset-views'];
    await openFromSpace();
    await until(() => !!host.querySelector('[data-slot="table-view"] tbody tr[data-key]'), 'the view’s rows');
    const view = host.querySelector('[data-slot="table-view"]')!;
    expect(view.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toBe('All rows');
    const table = view.querySelector('table[aria-label="All rows: rows of deals"]')!;
    expect([...table.querySelectorAll('tbody td')].map((td) => td.textContent)).toEqual([
        'Acme renewal',
        '$1,200.00',
        'Globex pilot',
        '$300.50',
    ]);
    // The view replaces the raw rows.
    expect(calls).toContain('POST /api/data/datasets/ds1/tables/deals/views/default/rows');
    expect(calls).not.toContain('GET /api/data/datasets/ds1/tables/deals/rows');
    expect(host.textContent).not.toContain('raw-row');
});

it('opens on the raw rows as before without the flag', async () => {
    flags = ['datasets-in-spaces'];
    await openFromSpace();
    await until(() => (host.textContent ?? '').includes('raw-row'), 'the raw rows');
    expect(host.querySelector('[data-slot="table-view"]')).toBeNull();
    expect(calls.some((call) => call.includes('/views'))).toBe(false);
});

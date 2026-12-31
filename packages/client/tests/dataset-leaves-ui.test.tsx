// @vitest-environment jsdom
// Before a dataset is deleted or leaves a Space, the person is told which
// dashboards and metrics lose its figures: those they see, never that there are others.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DatasetUsesResponse } from '@socio/shared/dashboards/api';
import type { DatasetDetail } from '@socio/shared/data-types';
import type { WorkspaceState } from '@socio/shared/types';

import { DatasetPage } from '../src/modules/dataspace/DatasetPage';
import { ShellContext, type Shell } from '../src/shell/shell-context';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const detail = (sharedSpaceId: string | null) =>
    ({
        dataset: {
            id: 'd1',
            name: 'Acme sales',
            description: '',
            kind: 'dataset',
            ownerUserId: 'alice',
            sharedSpaceId,
            retentionDays: null,
            sizeBytes: 0,
            historyBytes: 0,
            historyDays: null,
            tableCount: 0,
            createdAt: 1,
            updatedAt: 1,
            access: 'owner',
        },
        tables: [],
    }) as unknown as DatasetDetail;
const board = (title: string, spaceId: string | null = 's-shop', status: 'draft' | 'published' = 'published') => ({
    id: title,
    title,
    status,
    spaceId,
});
type Uses = Omit<DatasetUsesResponse, 'schema'>;

let current: DatasetDetail;
let uses: Uses | 'fails' | 'never';
let people: string[] | 'fails';
let writes: Array<{ method: string; body?: unknown }>;
let asked: string[];
let root: Root;
let host: HTMLElement;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    writes = [];
    asked = [];
    people = ['alice', 'bob'];
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const path = new URL(input, 'http://app.test').pathname;
        const method = init?.method ?? 'GET';
        asked.push(path);
        if (method !== 'GET') {
            const body = init?.body ? (JSON.parse(String(init.body)) as { fromSpaceId?: string }) : undefined;
            writes.push({ method, ...(body ? { body } : {}) });
            // As the server refuses it (tests/data-routes.test.ts).
            if (body?.fromSpaceId && body.fromSpaceId !== current.dataset.sharedSpaceId) {
                return Response.json({ error: 'Moved.', code: 'dataspace.dataset_moved' }, { status: 409 });
            }
            return Response.json({});
        }
        if (path === '/api/dashboards/over/d1') {
            if (uses === 'never') {
                return new Promise<Response>(() => {});
            }
            return uses === 'fails' ? Response.json({}, { status: 500 }) : Response.json({ schema: 1, ...uses });
        }
        if (path.endsWith('/people')) {
            return people === 'fails'
                ? Response.json({}, { status: 500 })
                : Response.json({ membersOnly: true, people: people.map((userId) => ({ userId })) });
        }
        if (path.endsWith('/plugins')) {
            return Response.json({ plugins: [], grants: [] });
        }
        return Response.json(path === '/api/data/datasets/d1' ? current : []);
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 100; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}

const dialog = () => document.querySelector('[role="alertdialog"]');
const told = () => [...(dialog()?.querySelectorAll('[data-slot="dataset-uses"] p') ?? [])].map((p) => p.textContent);
const button = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === text)!;

/** The dataset's page; `spaceId`: the Space it is in. */
async function open(spaceId: string | null, answer: typeof uses, flags = ['dashboards', 'metrics']) {
    uses = answer;
    current = detail(spaceId);
    const shell = {
        workspace: {
            user: { id: 'alice', name: 'Alice', role: 'member' },
            flags: { on: flags },
            spaces: [
                { id: 's-shop', name: 'Corner shop', access: 'editor' },
                { id: 's-finance', name: 'Finance', access: 'editor' },
                { id: 's-private', name: 'Back office', access: 'editor', private: true },
            ],
        } as unknown as WorkspaceState,
    } as unknown as Shell;
    const router = createMemoryRouter(
        [{ path: '/data/datasets/:datasetId', element: <DatasetPage initial={current} /> }],
        { initialEntries: ['/data/datasets/d1'] },
    );
    act(() =>
        root.render(
            <ShellContext.Provider value={shell}>
                <RouterProvider router={router} />
            </ShellContext.Provider>,
        ),
    );
    await until(() => !!host.querySelector('[data-slot="dataset-share"]'), 'the settings');
}
async function askDelete() {
    act(() => button('Delete').click());
    await until(() => !!dialog(), 'the question');
}
async function choose(to: string) {
    const select = host.querySelector<HTMLSelectElement>('[data-slot="dataset-share"]')!;
    await act(async () => {
        select.value = to;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });
}
const settled = () => until(() => !dialog()!.querySelector('[aria-busy="true"]'), 'the names');
/** The dialog's own button, as the page may have one of the same words. */
const confirm = () => [...dialog()!.querySelectorAll('button')].at(-1)!;

it('names what loses its figures before a dataset is deleted, five at most and how many more', async () => {
    await open(null, {
        dashboards: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((title) => board(title, null, 'draft')),
        metrics: [{ metric: 'net', label: 'Net sales' }],
    });
    await askDelete();
    await settled();
    expect(told()).toEqual([
        'These lose their figures',
        'Dashboards: A, B, C, D, E. And 3 more',
        'Metrics: Net sales',
        'Dashboards and metrics you can’t see may use it too.',
    ]);
});

it('says the same of what the person can’t see, whether or not there is any', async () => {
    await open(null, { dashboards: [], metrics: [] });
    await askDelete();
    await settled();
    expect(told()).toEqual(['Dashboards and metrics you can’t see may use it too.']);
});

it('says nothing of metrics without them, and nothing at all without dashboards', async () => {
    await open(null, { dashboards: [board('A')] }, ['dashboards']);
    await askDelete();
    await settled();
    expect(told()).toEqual(['These lose their figures', 'Dashboards: A', 'Dashboards you can’t see may use it too.']);
    expect(document.body.textContent).not.toMatch(/metric/i);
    act(() => root.render(null));
    await open(null, 'fails', ['dashboards']);
    await askDelete();
    await settled();
    expect(told()).toEqual(['Couldn’t check which dashboards use it.', 'Dashboards you can’t see may use it too.']);
    expect(document.body.textContent).not.toMatch(/metric/i);
    act(() => root.render(null));
    asked = [];
    await open(null, 'fails', []);
    await askDelete();
    expect(dialog()!.querySelector('[data-slot="dataset-uses"]')).toBeNull();
    expect(asked).not.toContain('/api/dashboards/over/d1');
});

it('still deletes when what uses it can’t be read', async () => {
    await open(null, 'fails');
    await askDelete();
    await settled();
    expect(told()).toEqual([
        'Couldn’t check which dashboards use it.',
        'Dashboards and metrics you can’t see may use it too.',
    ]);
    await act(async () => confirm().click());
    expect(writes).toEqual([{ method: 'DELETE' }]);
});

it('lets the person go on without the names when they take too long', async () => {
    await open(null, 'never');
    vi.useFakeTimers();
    await act(async () => button('Delete').click());
    expect(confirm().disabled).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(confirm().disabled).toBe(false);
    expect(told()[0]).toBe('Couldn’t check which dashboards use it.');
});

it('asks before it leaves a Space, naming only dashboards that others there may have open', async () => {
    await open('s-shop', {
        dashboards: [
            board('Weekly'),
            board('My draft', 's-shop', 'draft'),
            board('My own', null),
            board('Elsewhere', 's-private'),
        ],
        metrics: [{ metric: 'net', label: 'Net sales' }],
    });
    await choose('');
    await until(() => !!dialog(), 'the question');
    await settled();
    expect(writes).toEqual([]);
    expect(dialog()!.textContent).toContain('Take “Acme sales” out of Corner shop?');
    expect(dialog()!.textContent).toContain(
        'People in Corner shop can no longer read it, unless they have access another way.',
    );
    expect(told()).toEqual([
        'These dashboards stop showing them its figures: Weekly, Elsewhere.',
        'Dashboards you can’t see may use it too.',
    ]);
    act(() => button('Cancel').click());
    await until(() => !dialog(), 'the end');
    expect(writes).toEqual([]);
    expect(host.querySelector<HTMLSelectElement>('[data-slot="dataset-share"]')!.value).toBe('s-shop');
});

it('asks before it moves to another Space, whose own dashboards keep their figures', async () => {
    await open('s-shop', { dashboards: [board('Theirs', 's-finance')] });
    await choose('s-finance');
    await until(() => !!dialog(), 'the question');
    await settled();
    expect(dialog()!.textContent).toContain('Move “Acme sales” from Corner shop to Finance?');
    // Asked all the same, with none to name.
    expect(told()).toEqual(['Dashboards you can’t see may use it too.']);
    expect(confirm().textContent).toBe('Move it');
    await act(async () => confirm().click());
    await until(() => !dialog(), 'the move');
    expect(writes).toEqual([{ method: 'PATCH', body: { sharedSpaceId: 's-finance', fromSpaceId: 's-shop' } }]);
});

it('can be moved when what uses it can’t be read, and asks without dashboards too', async () => {
    await open('s-shop', 'fails');
    await choose('');
    await until(() => !!dialog(), 'the question');
    await settled();
    expect(told()[0]).toBe('Couldn’t check which dashboards use it.');
    expect(confirm().disabled).toBe(false);
    act(() => root.render(null));
    await open('s-shop', 'fails', []);
    await choose('');
    await until(() => !!dialog(), 'the question');
    expect(told()).toEqual([]);
});

it('doesn’t ask for a private Space with nobody else in it, or when it only joins one', async () => {
    people = ['alice'];
    await open('s-private', { dashboards: [] });
    await choose('');
    await until(() => writes.length === 1, 'the change');
    expect(dialog()).toBeNull();
    act(() => root.render(null));
    await open(null, { dashboards: [] });
    await choose('s-shop');
    await until(() => writes.length === 2, 'the change');
    expect(dialog()).toBeNull();
});

it('asks for a private Space with others in it, and when who is in it can’t be read', async () => {
    for (const who of [['alice', 'bob'], 'fails'] as const) {
        people = who as typeof people;
        await open('s-private', { dashboards: [] });
        await choose('');
        await until(() => !!dialog(), 'the question');
        expect(writes).toEqual([]);
        act(() => root.render(null));
    }
});

it('names no Space the person can’t see', async () => {
    await open('s-hidden', { dashboards: [] });
    await choose('s-finance');
    await until(() => !!dialog(), 'the question');
    expect(dialog()!.textContent).toContain('Move “Acme sales” from its Space to Finance?');
    expect(document.body.textContent).not.toContain('s-hidden');
});

it('changes nothing when someone else moved it while the question was open', async () => {
    await open('s-shop', { dashboards: [] });
    await choose('');
    await until(() => !!dialog(), 'the question');
    await settled();
    current = detail('s-finance');
    await act(async () => confirm().click());
    await until(() => !dialog(), 'the end');
    expect(writes).toEqual([{ method: 'PATCH', body: { sharedSpaceId: null, fromSpaceId: 's-shop' } }]);
    expect(host.querySelector<HTMLSelectElement>('[data-slot="dataset-share"]')!.value).toBe('s-finance');
});

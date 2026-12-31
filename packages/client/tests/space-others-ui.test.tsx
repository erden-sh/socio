// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { PageSummary } from '@socio/shared/pages/page-library';
import type { Space, WorkspaceState } from '@socio/shared/types';

import { SpaceLibrary } from '../src/modules/spaces/SpaceLibrary';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// What a Space's page shows besides its pages: the published dashboards and
// the datasets the server lists for this person, and nothing about others.

Element.prototype.scrollIntoView ??= () => {};

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const board = (id: string, title: string, more: object = {}) => ({
    id,
    title,
    spaceId: 's1',
    status: 'published',
    ...more,
});
const dataset = (id: string, title: string, parentId: string | null = null) => ({
    ...{ kind: 'dataset', id, title, parentId, position: id, version: 1, owner: 'person', tables: [] },
});
const page = (id: string, title: string, more: object = {}) =>
    ({
        id,
        title,
        spaceId: 's1',
        parentId: null,
        excerpt: '',
        updatedAt: 1,
        createdAt: 1,
        cover: null,
        ...more,
    }) as PageSummary;

let host: HTMLDivElement;
let root: Root;
let asked: string[];
let dashboards: unknown[];
let items: unknown[];
/** Lists that answer with an error, by their path. */
let refused: Record<string, number>;
/** Holds back the next answer of a path until it is let go. */
let held: Record<string, Promise<void>>;
let tagged: boolean;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    [asked, dashboards, items, refused, held, tagged] = [[], [], [], {}, {}, false];
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
        const url = new URL(input, 'http://app.test');
        asked.push(url.pathname + url.search);
        const status = refused[url.pathname];
        const body = JSON.stringify(
            url.pathname === '/api/dashboards' ? { schema: 1, dashboards } : { schema: 1, spaceId: 's1', items },
        );
        const wait = held[url.pathname];
        delete held[url.pathname];
        await wait;
        if (status) {
            return Response.json({ error: 'No.' }, { status });
        }
        const headers = tagged ? { ETag: body } : undefined;
        return headers && new Headers(init.headers).get('If-None-Match') === body
            ? new Response(null, { status: 304 })
            : new Response(body, { headers });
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

const settle = () =>
    act(async () => {
        for (let i = 0; i < 5; i++) {
            await new Promise((resolve) => setTimeout(resolve, 2));
        }
    });
/** Time passes on an open page. */
const wait = async (ms: number) => {
    act(() => void vi.advanceTimersByTime(ms));
    await settle();
};
const show = async (pages: PageSummary[] = [], on: string[] = ['dashboards']) => {
    const workspace = { user: { id: 'bob', name: 'Bob', role: 'member' }, flags: { on } } as unknown as WorkspaceState;
    act(() =>
        root.render(
            <ShellContext.Provider value={{ workspace } as unknown as Shell}>
                <MemoryRouter>
                    <SpaceLibrary
                        space={{ id: 's1', name: 'Shop' } as Space}
                        pages={pages}
                        onPage={() => {}}
                        onNew={() => {}}
                        onDeleted={() => {}}
                    />
                </MemoryRouter>
            </ShellContext.Provider>,
        ),
    );
    await settle();
};
const others = () =>
    [...host.querySelectorAll('[data-slot="space-others"]')]
        .filter((section) => !section.closest('[hidden]'))
        .map((section) => [
            section.querySelector('h2')!.textContent,
            ...[...section.querySelectorAll('a')].map((a) => `${a.textContent} ${a.getAttribute('href')}`),
        ]);

it('shows a Space’s dashboards and datasets, each a link, with or without pages', async () => {
    dashboards = [board('b1', 'Sales'), board('b2', 'Stock', { description: 'What is left.' })];
    items = [page('p1', 'Notes'), dataset('d1', 'Orders'), dataset('d2', 'Payments', 'p1')];
    const both = [
        ['Dashboards', 'Sales /dashboards/b1', 'StockWhat is left. /dashboards/b2'],
        ['Datasets', 'Orders /data/datasets/d1', 'Payments /data/datasets/d2'],
    ];
    await show();
    expect(others()).toEqual(both);
    expect(new Set(asked)).toEqual(new Set(['/api/dashboards?space=s1', '/api/spaces/s1/items']));
    // In the same place however many pages there are: above them.
    expect(host.textContent).toMatch(/Dashboards.*Datasets.*No pages yet/);
    await show([page('p1', 'Notes')]);
    expect(others()).toEqual(both);
    expect(host.textContent).toMatch(/Dashboards.*Datasets.*Notes/);
});

it('says nothing where there is nothing the person may open', async () => {
    await show();
    expect(others()).toEqual([]);
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.textContent).toContain('No pages yet');
});

it('leaves drafts out, and dashboards as a whole where they are switched off', async () => {
    dashboards = [board('b1', 'Not yet', { status: 'draft' })];
    await show();
    expect(others()).toEqual([]);
    dashboards = [board('b1', 'Sales')];
    await wait(30_000);
    expect(others()).toEqual([['Dashboards', 'Sales /dashboards/b1']]);
    await show([], []);
    expect(others()).toEqual([]);
    asked = [];
    await wait(30_000);
    expect(asked.filter((at) => at.startsWith('/api/dashboards'))).toEqual([]);
});

it('drops what was taken back, from an open page', async () => {
    dashboards = [board('b1', 'Sales')];
    items = [dataset('d1', 'Orders')];
    await show();
    expect(others()).toHaveLength(2);
    [dashboards, items] = [[], []];
    await wait(3_000);
    expect(others()).toEqual([['Dashboards', 'Sales /dashboards/b1']]);
    await wait(27_000);
    expect(others()).toEqual([]);
});

it('says that a list couldn’t be read, keeps what it has through a hiccup, and not once it is refused', async () => {
    items = [dataset('d1', 'Orders')];
    refused = { '/api/dashboards': 500 };
    await show();
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Couldn’t load this Space’s dashboards.');
    refused = { '/api/spaces/s1/items': 500 };
    await wait(3_000);
    expect(others()).toEqual([['Datasets', 'Orders /data/datasets/d1']]);
    refused = { '/api/spaces/s1/items': 404 };
    await wait(3_000);
    expect(others()).toEqual([]);
});

it('shows three of each by name, and all of them when asked', async () => {
    dashboards = ['Echo', 'Alfa', 'Delta', 'Bravo'].map((title) => board(title, title));
    items = ['Three', 'One', 'Two'].map((title) => dataset(title, title));
    await show([page('p1', 'Notes')]);
    const names = () => others().map(([heading, ...links]) => [heading, ...links.map((link) => link!.split(' ')[0])]);
    const datasets = ['Datasets', 'One', 'Three', 'Two'];
    expect(names()).toEqual([['Dashboards', 'Alfa', 'Bravo', 'Delta'], datasets]);
    const button = (words: string) => [...host.querySelectorAll('button')].filter((b) => b.textContent === words);
    expect(button('Show all 4')).toHaveLength(1);
    act(() => button('Show all 4')[0]!.click());
    expect(names()).toEqual([['Dashboards', 'Alfa', 'Bravo', 'Delta', 'Echo'], datasets]);
    act(() => button('Show fewer')[0]!.click());
    expect(names()[0]).toHaveLength(4);
});

it('steps aside while someone searches the pages, and is back as it was', async () => {
    dashboards = ['Echo', 'Alfa', 'Delta', 'Bravo'].map((title) => board(title, title));
    await show([page('p1', 'Notes')]);
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show all 4')!.click());
    const search = host.querySelector<HTMLInputElement>('[aria-label="Search pages"]')!;
    const type = async (words: string) => {
        act(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, words);
            search.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await settle();
    };
    await type('n');
    expect(others()).toEqual([]);
    await type('');
    expect(others()[0]).toHaveLength(5);
});

it.each([
    ['taken back', 0],
    ['refused', 404],
])('never brings back what was %s when an older answer comes late', async (_, status) => {
    dashboards = [board('b1', 'Sales')];
    items = [dataset('d1', 'Orders')];
    await show();
    expect(others()).toHaveLength(2);
    // Both lists are asked for with everything still in them; the answers stay on the way.
    let go!: () => void;
    const late = new Promise<void>((resolve) => (go = resolve));
    held = { '/api/dashboards': late, '/api/spaces/s1/items': late };
    await wait(30_000);
    [dashboards, items] = [[], []];
    refused = status ? { '/api/dashboards': status, '/api/spaces/s1/items': status } : {};
    await wait(30_000);
    expect(others()).toEqual([]);
    go();
    await settle();
    expect(others()).toEqual([]);
});

it('doesn’t take an older refusal for the state of things', async () => {
    items = [dataset('d1', 'Orders')];
    await show();
    let go!: () => void;
    held = { '/api/spaces/s1/items': new Promise((resolve) => (go = resolve)) };
    refused = { '/api/spaces/s1/items': 404 };
    await wait(3_000);
    refused = {};
    await wait(3_000);
    go();
    await settle();
    expect(others()).toEqual([['Datasets', 'Orders /data/datasets/d1']]);
});

it('shows a list again once it may be read again, though it is the same as before', async () => {
    tagged = true;
    items = [dataset('d1', 'Orders')];
    await show();
    refused = { '/api/spaces/s1/items': 404 };
    await wait(3_000);
    expect(others()).toEqual([]);
    refused = {};
    await wait(3_000);
    expect(others()).toEqual([['Datasets', 'Orders /data/datasets/d1']]);
});

it('stays out of a folder', async () => {
    dashboards = [board('b1', 'Sales')];
    await show([page('f1', 'Plans', { folder: true })]);
    expect(others()).toHaveLength(1);
    act(() => host.querySelector<HTMLElement>('[data-slot="library-page-card"]')!.click());
    expect(host.textContent).toContain('This folder is empty');
    expect(others()).toEqual([]);
    // "All pages" is the whole Space again.
    const browse = host.querySelector('[role="combobox"][aria-label="Browse pages"]')!;
    act(() => void browse.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    const all = [...document.querySelectorAll('[role="option"]')].find((one) => one.textContent === 'All pages')!;
    act(() => void all.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(others()).toHaveLength(1);
});

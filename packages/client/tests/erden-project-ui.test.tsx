// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { closeChangeChannel, refreshShown } from '../src/lib/change-channel';
import { tokenLines } from '../src/lib/code-lines';
import { ProjectPage } from '../src/modules/erden/ProjectPage';

// A project's page: its files, one at a time, and what an earlier save held.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const NOW = {
    'words.shapes.ttl': ':Rule a :Shape .\n',
    'words.ttl': ':Pen a :Thing .\n:Pen :says """one\ntwo""" .\n',
};
let refusal: Response | undefined;
let archivedAt: number | null;
let now: Record<string, string>;
let latest: number;
let unlisted: boolean;
let host: HTMLDivElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    refusal = undefined;
    archivedAt = null;
    now = NOW;
    latest = 3;
    unlisted = false;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'https://socio.example.com');
        if (url.pathname.endsWith('/saves')) {
            if (unlisted) {
                return Response.json({ error: 'Down.' }, { status: 503 });
            }
            return Response.json({
                saves: [
                    { revision: 3, savedByName: 'Ada', savedAt: Date.UTC(2026, 10, 9, 12) },
                    { revision: 1, savedByName: null, savedAt: Date.UTC(2026, 10, 5, 12) },
                ],
            });
        }
        const revision = Number(url.searchParams.get('revision') ?? 3);
        return (
            refusal ??
            Response.json({
                id: 'p1',
                name: 'Acme words',
                namespace: 'https://example.com/words#',
                revision,
                latestRevision: latest,
                createdAt: 1,
                updatedAt: 1,
                archivedAt,
                canEdit: false,
                files: revision === 3 ? now : { 'words.ttl': ':Pencil a :Thing .\n' },
            })
        );
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    closeChangeChannel();
    vi.unstubAllGlobals();
});

const show = async (at = '/erden/p1') => {
    router = createMemoryRouter([{ path: '/erden/:id', element: <ProjectPage id="p1" /> }], { initialEntries: [at] });
    await act(async () => root.render(<RouterProvider router={router} />));
};
const press = (name: string | RegExp) =>
    act(async () => {
        const found = [...host.querySelectorAll<HTMLElement>('a, button')].find((item) =>
            typeof name === 'string' ? item.textContent.trim() === name : name.test(item.textContent),
        );
        found!.click();
    });
const lines = () => [...host.querySelectorAll('[data-slot="code-lines"] code')].map((line) => line.textContent);

it('opens on the words, a line at a time, and goes to the rules', async () => {
    await show();
    expect([...host.querySelectorAll('nav a')].map((a) => a.textContent)).toEqual(['words.ttl', 'words.shapes.ttl']);
    expect(lines()).toEqual([':Pen a :Thing .\n', ':Pen :says """one\n', 'two""" .\n']);
    await press('words.shapes.ttl');
    expect(router.state.location.search).toBe('?file=words.shapes.ttl');
    expect(lines()).toEqual([':Rule a :Shape .\n']);
});

it('shows what an earlier save held, says so, and leads back', async () => {
    await show('/erden/p1?file=words.shapes.ttl');
    expect(host.querySelector('[data-slot="erden-earlier"]')).toBeNull();
    expect(host.querySelector('[data-slot="erden-saves"]')!.textContent).toContain('Ada');
    await press(/Someone no longer here/);
    expect(lines()).toEqual([':Pencil a :Thing .\n']);
    expect(host.querySelector('[data-slot="erden-earlier"]')!.textContent).toContain('Nov 5, 2026');
    await press('Read the newest');
    expect(router.state.location.search).toBe('?file=words.shapes.ttl');
    expect(host.querySelector('[data-slot="erden-earlier"]')).toBeNull();
    expect(lines()).toEqual([':Rule a :Shape .\n']);
});

it('copies and downloads the file as it is', async () => {
    const written: string[] = [];
    vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => void written.push(text) } });
    let blob: Blob | undefined;
    URL.createObjectURL = (made) => {
        blob = made as Blob;
        return 'blob:made';
    };
    URL.revokeObjectURL = () => {};
    let downloaded = '';
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        downloaded = this.download;
    });
    await show();
    await press('Copy');
    expect(written).toEqual([NOW['words.ttl']]);
    expect(host.textContent).toContain('Copied');
    await press('Download');
    click.mockRestore();
    expect(downloaded).toBe('words.ttl');
    expect(blob!.size).toBe(NOW['words.ttl'].length);
});

it('offers a member no change, and says an archived project is one', async () => {
    archivedAt = 5;
    await show();
    expect(host.querySelector('h1')!.textContent).toBe('Acme wordsArchived');
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toEqual(['Copy', 'Download']);
});

it('says what a project that isn’t there is, with a way to the list', async () => {
    refusal = Response.json({ error: 'There is no such project.', code: 'erden.not_found' }, { status: 404 });
    await show();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('There is no such project.');
    expect(host.querySelector('a[href="/erden"]')).not.toBeNull();
});

it('shows a newer save when the tab comes back, and keeps what it shows when that can’t be read', async () => {
    await show('/erden/p1');
    now = { 'words.ttl': ':Ink a :Thing .\n' };
    await act(() => refreshShown());
    expect(lines()).toEqual([':Ink a :Thing .\n']);
    refusal = Response.json({ error: 'Down.' }, { status: 503 });
    await act(() => refreshShown());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(lines()).toEqual([':Ink a :Thing .\n']);
});

it('tries again when the project couldn’t be read', async () => {
    refusal = Response.json({ error: 'Down.' }, { status: 503 });
    await show('/erden/p1');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    refusal = undefined;
    await press('Try again');
    expect(lines()).toHaveLength(3);
});

it('says that a save is no longer the newest, also when the list of saves can’t be read again', async () => {
    await show('/erden/p1?save=3');
    expect(host.querySelector('[data-slot="erden-earlier"]')).toBeNull();
    latest = 4;
    unlisted = true;
    await act(() => refreshShown());
    expect(host.querySelector('[data-slot="erden-saves"]')!.textContent).toContain('Ada');
    expect(host.querySelector('[data-slot="erden-earlier"]')).not.toBeNull();
});

it('splits tokens at every line, however it ends', () => {
    const ends = tokenLines([{ kind: 'plain', text: 'a\r\nb\rc\nd' }]);
    expect(ends.map((line) => line[0]!.text)).toEqual(['a', 'b', 'c', 'd']);
    expect(
        tokenLines([
            { kind: 'string', text: 'a\n\nb' },
            { kind: 'mark', text: '.' },
        ]),
    ).toEqual([
        [{ kind: 'string', text: 'a' }],
        [],
        [
            { kind: 'string', text: 'b' },
            { kind: 'mark', text: '.' },
        ],
    ]);
});

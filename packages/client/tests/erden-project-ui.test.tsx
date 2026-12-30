// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ErdenProjectWords } from '@socio/shared/erden/api';

import { closeChangeChannel, refreshShown } from '../src/lib/change-channel';
import { tokenLines } from '../src/lib/code-lines';
import { ProjectPage } from '../src/modules/erden/ProjectPage';

// A project's page: what it says in words, its files, one at a time, and what an earlier save held.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const NOW = {
    'words.shapes.ttl': ':Rule a :Shape .\n',
    'words.ttl': ':Pen a :Thing .\n:Pen :says """one\ntwo""" .\n',
};
const WORDS: ErdenProjectWords['words'] = {
    words: [
        {
            kind: 'class',
            name: 'Customer',
            label: { text: 'cliente', lang: 'es' },
            meaning: { text: 'Someone who bought something.' },
            also: [{ file: 'shops.ttl', labels: [], meanings: [{ text: 'Someone with an account.' }] }],
            kindOf: [{ text: 'Party' }],
            rules: [{ rule: 0 }],
            moreRules: 0,
        },
        {
            kind: 'class',
            name: 'ActiveCustomer',
            also: [],
            kindOf: [{ text: 'cliente', lang: 'es', word: 0 }],
            rules: [{ rule: 1 }, { rule: 0, from: { text: 'cliente', lang: 'es', word: 0 } }],
            moreRules: 2,
        },
        { kind: 'property', name: 'price', also: [], kindOf: [], rules: [], moreRules: 0 },
    ],
    rules: [{ text: 'Has a name.' }, { text: 'Bought lately.' }],
    moreWords: 1,
    rest: true,
};
let words: (revision: string | null) => Response;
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
    words = () => Response.json({ revision: 3, words: WORDS });
    archivedAt = null;
    now = NOW;
    latest = 3;
    unlisted = false;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'https://socio.example.com');
        if (url.pathname.endsWith('/words')) {
            return words(url.searchParams.get('revision'));
        }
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
        const revision = Number(url.searchParams.get('revision') ?? latest);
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
                files: revision === latest ? now : { 'words.ttl': ':Pencil a :Thing .\n' },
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

const show = async (at = '/erden/p1?file=words.ttl') => {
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

it('says first what the words mean, all of it in view', async () => {
    await show('/erden/p1');
    const said = [...host.querySelectorAll<HTMLElement>('[data-slot="erden-word"]')];
    expect(said.map((word) => [...word.children].map((line) => line.textContent))).toEqual([
        [
            'cliente',
            'A kind of Party',
            'Someone who bought something.',
            'Also defined in shops.ttlSomeone with an account.',
            'Has a name.',
        ],
        [
            'ActiveCustomer',
            'A kind of cliente',
            'Bought lately.Has a name. from cliente',
            '2 more rules are in the files.',
        ],
        ['price'],
    ]);
    expect(said[0]!.querySelector('h3 [lang]')!.getAttribute('lang')).toBe('es');
    expect(said[1]!.querySelector('h3')!.className).toContain('text-muted-foreground');
    const text = host.querySelector('[data-slot="erden-words"]')!.textContent;
    expect(text).toContain('Details about themprice');
    expect(text).toContain('1 more word is in the files.');
    expect(host.textContent).not.toContain('https://example.com/words#');
    expect(host.querySelector('[data-slot="erden-words"] details, [data-slot="erden-words"] [hidden]')).toBeNull();
});

it('leads from a word to the others that are called the same, and back', async () => {
    HTMLElement.prototype.scrollIntoView = () => {};
    const word = (name: string, label?: string, kind: 'class' | 'property' = 'class') => ({
        ...WORDS!.words[2]!,
        kind,
        name,
        ...(label && { label: { text: label } }),
    });
    const all = [
        word('Customer', 'customer'),
        word('ShopCustomer', 'Customer '),
        word('Pen', 'pen'),
        ...Array.from({ length: 7 }, (_, i) => word(`Order${i}`, 'order')),
        word('customer', undefined, 'property'),
    ];
    words = () => Response.json({ revision: 3, words: { ...WORDS, words: all } });
    await show('/erden/p1');
    const line = (i: number) =>
        host.querySelectorAll('[data-slot="erden-word"]')[i]!.querySelector('[data-slot="erden-called"]')?.textContent;
    expect(line(0)).toBe('Also called customer: ShopCustomer, customer');
    expect(line(1)).toBe('Also called Customer : Customer, customer');
    expect(line(2)).toBeUndefined();
    expect(line(3)).toBe('Also called order: Order1, Order2, Order3, Order4, Order5 and 1 more');
    expect(line(10)).toBe('Also called customer: Customer, ShopCustomer');
    await press('ShopCustomer');
    expect(document.activeElement!.querySelector('h3')!.textContent).toBe('Customer ');
    await press('Customer');
    expect(document.activeElement!.querySelector('h3')!.textContent).toBe('customer');
});

it('folds a long meaning until someone asks for it or the browser’s search finds it', async () => {
    const meaningOf = async (text: string) => {
        words = () => Response.json({ words: { ...WORDS, words: [{ ...WORDS!.words[2]!, meaning: { text } }] } });
        act(() => root.render(null));
        await show('/erden/p1');
        return host.querySelector('[data-slot="erden-word"] p')!;
    };
    const long = `${'word '.repeat(80)}end`;
    for (const short of ['word '.repeat(70).trim(), 'one\n'.repeat(6).trim()]) {
        expect((await meaningOf(short)).querySelector('[hidden]')).toBeNull();
    }
    expect((await meaningOf('one\n'.repeat(9))).children[0]!.textContent).toBe('one\n'.repeat(6).trim());
    const meaning = await meaningOf(long);
    const rest = () => meaning.querySelector('[hidden="until-found"]')?.textContent;
    expect(meaning.textContent).toBe(long);
    expect(meaning.children[0]!.textContent).toBe('word '.repeat(56).trim());
    expect(rest()).toBe(` ${'word '.repeat(24)}end`);
    await press('Show all');
    expect(rest()).toBeUndefined();
    await press('Show less');
    expect(rest()).toContain('end');
    act(() => void meaning.children[1]!.dispatchEvent(new Event('beforematch')));
    expect(rest()).toBeUndefined();
    expect(host.textContent).toContain('Show less');
    // A browser that couldn't open it shows it all.
    const { prototype } = HTMLElement;
    const known = Object.getOwnPropertyDescriptor(prototype, 'onbeforematch')!;
    Reflect.deleteProperty(prototype, 'onbeforematch');
    try {
        expect((await meaningOf(long)).querySelector('[hidden]')).toBeNull();
    } finally {
        Object.defineProperty(prototype, 'onbeforematch', known);
    }
});

it('leads from a word to the broader one, to where else it is defined and to the files', async () => {
    HTMLElement.prototype.scrollIntoView = () => {};
    await show('/erden/p1');
    await press('cliente');
    expect(document.activeElement).toBe(host.querySelector('[data-slot="erden-word"]'));
    const link = [...host.querySelectorAll('a')].find((a) => a.textContent === 'shops.ttl');
    expect(link!.getAttribute('href')).toBe('/erden/p1?file=shops.ttl');
    await press('the files');
    expect(router.state.location.search).toBe('?file=words.ttl');
    expect(lines()).toHaveLength(3);
    await press('Words');
    expect(router.state.location.search).toBe('');
    expect(host.querySelectorAll('[data-slot="erden-word"]')).toHaveLength(3);
});

it('opens the files when the words take too long, and tries again when they fail', async () => {
    words = () => Response.json({ revision: 3, words: null });
    await show('/erden/p1');
    expect(host.querySelector('[role="status"]')!.textContent).toContain('takes too long');
    expect(lines()).toHaveLength(3);
    act(() => root.unmount());
    root = createRoot(host);
    words = () => Response.json({ error: 'Busy.', code: 'erden.words_busy' }, { status: 429 });
    await show('/erden/p1');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    words = () => Response.json({ revision: 3, words: WORDS });
    await press('Try again');
    expect(host.querySelectorAll('[data-slot="erden-word"]')).toHaveLength(3);
});

it('shows a file a line at a time, and goes to another', async () => {
    await show();
    expect([...host.querySelectorAll('[data-slot="erden-files"] a')].map((a) => a.textContent)).toEqual([
        'words.ttl',
        'words.shapes.ttl',
    ]);
    expect(lines()).toEqual([':Pen a :Thing .\n', ':Pen :says """one\n', 'two""" .\n']);
    expect(host.textContent).toContain('Its words are under https://example.com/words#');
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
    await show();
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
    await show();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    refusal = undefined;
    await press('Try again');
    expect(lines()).toHaveLength(3);
});

it('puts a newer save in words when the tab comes back', async () => {
    let many = 1;
    words = () => Response.json({ revision: latest, words: { ...WORDS, words: WORDS!.words.slice(0, many) } });
    await show('/erden/p1');
    expect(host.querySelectorAll('[data-slot="erden-word"]')).toHaveLength(1);
    many = 3;
    await act(() => refreshShown());
    // The same save: its words never change, and aren't asked for again.
    expect(host.querySelectorAll('[data-slot="erden-word"]')).toHaveLength(1);
    latest = 4;
    await act(() => refreshShown());
    expect(host.querySelectorAll('[data-slot="erden-word"]')).toHaveLength(3);
});

it('asks for the words of the save whose files it has, though a newer one was made since', async () => {
    const asked: (string | null)[] = [];
    words = (revision) => {
        asked.push(revision);
        return Response.json({ revision: 3, words: WORDS });
    };
    await show('/erden/p1');
    await act(() => router.navigate('/erden/p1?save=1'));
    expect(asked).toEqual(['3', '1']);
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

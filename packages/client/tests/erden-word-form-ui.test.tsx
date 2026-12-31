// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
    addErdenWordBody,
    writeErdenWordBody,
    type AddErdenWordBody,
    type ErdenText,
    type ErdenWord,
    type ErdenWords,
    type WriteErdenWordBody,
} from '@socio/shared/erden/api';

import { closeChangeChannel, refreshShown } from '../src/lib/change-channel';
import { useDraftGuard } from '../src/modules/chat/use-draft-guard';
import { ProjectPage } from '../src/modules/erden/ProjectPage';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// Changing what a word means where it stands, and adding one: each is one save, and nothing typed is lost.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const en = (text: string): ErdenText => ({ text, lang: 'en' });
const word = (name: string, over: Partial<ErdenWord> = {}): ErdenWord => ({
    kind: 'class',
    iri: `https://example.com/words#${name}`,
    name,
    file: 'words.ttl',
    also: [],
    kindOf: [],
    rules: [],
    moreRules: 0,
    ...over,
});
/** The project as the server keeps it: its words, and who made each save. */
let words: ErdenWord[];
let saves: string[];
let sent: WriteErdenWordBody[];
let added: AddErdenWordBody[];
/** The next answer to a change, instead of taking it. */
let refuse: { status: number; body: object } | undefined;
let canEdit: boolean;
/** What isn't as usual in the words as they are read. */
let odd: Partial<ErdenWords> | null;
/** What was asked for waits for it, with what there was to say at that moment. */
let held: Promise<void> | undefined;
/** As a change comes in. */
let arrives: () => void;
let host: HTMLDivElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;

/** Someone else's save. */
const meanwhile = (by: string, name: string, over: Partial<ErdenWord> | undefined) => {
    saves.push(by);
    words = words.flatMap((one) => (one.name !== name ? one : over ? { ...one, ...over } : []));
};

function Frame() {
    const { setDirty } = useDraftGuard();
    return (
        <ShellContext value={{ setDirty } as unknown as Shell}>
            <Outlet />
        </ShellContext>
    );
}

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    );
    words = [
        word('Customer', {
            label: en('customer'),
            meaning: en('Someone who bought something.'),
            rules: [{ rule: 0 }],
            also: [{ file: 'shops.ttl', labels: [], meanings: [] }],
        }),
        word('Member'),
    ];
    [saves, sent, added, refuse, canEdit, odd, held] = [['Ada'], [], [], undefined, true, {}, undefined];
    arrives = () => {};
    const answer = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'https://socio.example.com');
        const revision = Number(url.searchParams.get('revision') ?? saves.length);
        const project = (of: number) => ({
            id: 'p1',
            name: 'Acme words',
            namespace: 'https://example.com/words#',
            revision: of,
            latestRevision: saves.length,
            createdAt: 1,
            updatedAt: 1,
            archivedAt: null,
            canEdit,
            files: words.length ? { 'words.ttl': '', 'shops.ttl': '' } : {},
        });
        if (init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as AddErdenWordBody;
            added.push(body);
            arrives();
            if (refuse) {
                const { status, body: why } = refuse;
                refuse = undefined;
                return Response.json(why, { status });
            }
            if (!addErdenWordBody.safeParse(body).success) {
                return Response.json({ error: 'Wrong.', code: 'erden.bad_request' }, { status: 400 });
            }
            const one = word(body.label.replaceAll(' ', ''), { label: en(body.label), meaning: en(body.meaning) });
            words = [...words, one];
            saves.push('Alice');
            return Response.json({ iri: one.iri, project: project(saves.length) }, { status: 201 });
        }
        if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as WriteErdenWordBody;
            sent.push(body);
            arrives();
            if (!writeErdenWordBody.safeParse(body).success) {
                return Response.json({ error: 'Wrong.', code: 'erden.bad_request' }, { status: 400 });
            }
            if (refuse) {
                const { status, body: why } = refuse;
                refuse = undefined;
                return Response.json(why, { status });
            }
            const one = words.find(({ iri }) => iri === body.iri);
            const parts = (['label', 'meaning'] as const).filter((part) => body[part]);
            const as = (text: { text: string; lang?: string | undefined } | null | undefined) =>
                text ? `${text.lang ?? ''} ${text.text}` : '';
            if (!one || parts.some((part) => as(one[part]) !== as(body[part]!.was))) {
                return Response.json({ error: 'Changed.', code: 'erden.word_changed' }, { status: 409 });
            }
            // As the server has it: a new text is in the language of the other one, or in the reader's.
            const lang = (one.label ?? one.meaning ?? en('')).lang;
            const texts = parts.map((part) => [part, { ...(lang && { lang }), ...one[part], text: body[part]!.now }]);
            meanwhile('Alice', one.name, Object.fromEntries(texts) as Partial<ErdenWord>);
        } else if (url.pathname.endsWith('/words')) {
            const read = odd && { words, rules: [{ text: 'Has a name.' }], moreWords: 0, rest: false, ...odd };
            return Response.json({ revision, words: read });
        } else if (url.pathname.endsWith('/saves')) {
            const all = saves.map((savedByName, i) => ({
                revision: i + 1,
                savedByName,
                savedAt: 1,
                files: [],
                moreFiles: 0,
            }));
            return Response.json({ saves: all.reverse() });
        }
        return Response.json(project(init?.method === 'PUT' ? saves.length : revision));
    };
    vi.stubGlobal('fetch', async (...asked: Parameters<typeof answer>) => {
        const wait = held;
        const said = answer(...asked);
        await wait;
        return said;
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    closeChangeChannel();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const show = async (at = '/erden/p1') => {
    const children = [
        { path: 'erden/:id', element: <ProjectPage id="p1" /> },
        { path: 'erden', element: <p>all projects</p> },
    ];
    router = createMemoryRouter([{ path: '/', element: <Frame />, children }], { initialEntries: [at] });
    await act(async () => root.render(<RouterProvider router={router} />));
};
const button = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('a, button')].find(
        (item) => (item.ariaLabel ?? item.textContent).trim() === name,
    ) as HTMLButtonElement | undefined;
const press = (name: string) => act(async () => button(name)!.click());
const field = (of: 'input' | 'textarea') => host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`form ${of}`);
const type = (of: 'input' | 'textarea', text: string) =>
    act(async () => {
        const kind = of === 'input' ? HTMLInputElement : HTMLTextAreaElement;
        Object.getOwnPropertyDescriptor(kind.prototype, 'value')!.set!.call(field(of), text);
        field(of)!.dispatchEvent(new Event('input', { bubbles: true }));
    });
const alert = () => host.querySelector('[data-slot="erden-write"] [role="alert"]')?.textContent;
const said = () => [...host.querySelectorAll('[data-slot="erden-word"]')].map((one) => one.textContent);
const CHANGE = 'Change “customer”';

it('changes a meaning where it stands, as one save, and gives the focus back', async () => {
    await show();
    await press(CHANGE);
    expect(field('textarea')!.value).toBe('Someone who bought something.');
    expect(document.activeElement).toBe(field('textarea'));
    expect(host.textContent).toContain('Its rule stays as it is.');
    expect(host.textContent).toContain('shops.ttl has this word too.');
    // One word at a time, and nothing to save yet.
    expect(button('Change “Member”')!.disabled).toBe(true);
    expect(button('Save')!.disabled).toBe(true);
    await type('textarea', '  Someone with an account. ');
    await press('Save');
    expect(sent).toEqual([
        {
            revision: 1,
            iri: 'https://example.com/words#Customer',
            meaning: { was: en('Someone who bought something.'), now: '  Someone with an account. ' },
        },
    ]);
    expect(said()[0]).toContain('Someone with an account.');
    expect(said()[0]).toContain('Saved.');
    expect(document.activeElement).toBe(button(CHANGE));
    expect(host.querySelectorAll('[data-slot="erden-saves"] li')).toHaveLength(2);

    // A word without a name or a meaning gets them.
    await press('Change “Member”');
    expect(said()[0]).not.toContain('Saved.');
    await type('input', 'member');
    await type('textarea', 'Someone who joined.');
    await press('Save');
    expect(sent[1]).toMatchObject({ label: { was: null, now: 'member' }, meaning: { was: null } });
    expect(said()[1]).toContain('member');
});

it('shows what someone else made of the same text, and lets the person decide', async () => {
    await show();
    await press(CHANGE);
    await type('textarea', 'Mine.');
    // Another word, or the name of this one, is in nobody's way.
    meanwhile('Bob', 'Customer', { label: en('buyer'), meaning: en('Bob’s.') });
    await press('Save');
    expect(alert()).toBe('Bob changed this in the meantime. It says now:“Bob’s.”');
    expect([field('input')!.value, field('textarea')!.value]).toEqual(['buyer', 'Mine.']);
    await press('Save mine');
    expect(sent[1]).toEqual({
        // The save that has what they were shown.
        revision: 2,
        iri: 'https://example.com/words#Customer',
        meaning: { was: en('Bob’s.'), now: 'Mine.' },
    });
    expect(said()[0]).toContain('buyer');
    expect(said()[0]).toContain('Mine.');

    await press('Change “buyer”');
    await type('textarea', 'Mine again.');
    meanwhile('Bob', 'Customer', { meaning: en('Bob’s again.') });
    await press('Save');
    await press('Keep Bob’s');
    expect(field('textarea')).toBeNull();
    expect(said()[0]).toContain('Bob’s again.');

    // The same as theirs is no question, and a word that is gone keeps what was typed.
    await press('Change “buyer”');
    await type('textarea', 'Same.');
    meanwhile('Bob', 'Customer', { meaning: en('Same.') });
    await press('Save');
    expect(said()[0]).toContain('Same.');
    await press('Change “buyer”');
    await type('textarea', 'Typed.');
    meanwhile('Bob', 'Customer', undefined);
    await press('Save');
    expect(alert()).toContain('Someone took this word out of the project');
    expect(field('textarea')!.value).toBe('Typed.');
    expect(button('Save')!.disabled).toBe(true);
});

it('says when saving goes on after too many saves, and keeps what was typed', async () => {
    await show();
    await press(CHANGE);
    await type('textarea', 'Mine.');
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    refuse = { status: 429, body: { error: 'Many.', code: 'erden.save_limit', params: { max: 6, seconds: 12 } } };
    await press('Save');
    expect(alert()).toContain('What you typed is still here');
    expect(button('Save in 12 seconds')!.disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(11_000));
    expect(button('Save in 1 second')!.disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(alert()).toBeUndefined();
    expect(field('textarea')!.value).toBe('Mine.');
    await press('Save');
    expect(said()[0]).toContain('Mine.');
});

it('leads to the file for what can’t be changed here', async () => {
    words[1] = word('Member', { meaning: { text: 'Long…', cut: true } });
    await show();
    await press('Change “Member”');
    expect(field('textarea')).toBeNull();
    expect(button('words.ttl')!.getAttribute('href')).toBe('/erden/p1?file=words.ttl');
    await press('Cancel');
    await press(CHANGE);
    await type('textarea', '');
    expect(host.textContent).toContain('A text can’t be empty here.');
    expect(button('Save')!.disabled).toBe(true);
    await type('textarea', 'Mine.');
    const params = { file: 'words.ttl', line: 5 };
    refuse = { status: 409, body: { error: 'Files.', code: 'erden.word_in_files', params } };
    await press('Save');
    expect(alert()).toBe('This can only be changed in words.ttl. What you typed is still here.');
    expect(button('words.ttl')!.getAttribute('href')).toBe('/erden/p1?file=words.ttl&line=5');
    refuse = { status: 503, body: { error: 'Down.' } };
    await press('Save');
    expect(alert()).toBe('Down.');
    expect(field('textarea')!.value).toBe('Mine.');
});

it('keeps the fields while the page is read again, and asks before they are left', async () => {
    await show();
    await press(CHANGE);
    await type('textarea', 'Mine.');
    meanwhile('Bob', 'Member', undefined);
    await act(() => refreshShown());
    expect(field('textarea')!.value).toBe('Mine.');
    await press('Files');
    expect(document.body.textContent).toContain('What you typed will be lost.');
    await press('Keep editing');
    expect(field('textarea')!.value).toBe('Mine.');
    await press('Cancel');
    // What waited shows now.
    expect(said()).toHaveLength(1);
    await press('Files');
    expect(router.state.location.search).toContain('file=');
});

it('is for whoever may change the project, as it is now', async () => {
    saves.push('Ada');
    await show('/erden/p1?save=1');
    expect(button(CHANGE)).toBeUndefined();
    canEdit = false;
    act(() => root.render(null));
    await show();
    expect(said()).toHaveLength(2);
    expect(button(CHANGE)).toBeUndefined();
    expect(button('Add a word')).toBeUndefined();
});

it('adds a word with two fields, and leads to one that is there already', async () => {
    Element.prototype.scrollIntoView = () => {};
    await show();
    await press('Add a word');
    expect(document.activeElement).toBe(field('input'));
    expect(button(CHANGE)!.disabled).toBe(true);
    await type('input', ' CUSTOMER ');
    await type('textarea', 'Anyone.');
    expect(host.querySelector('form')!.textContent).toContain('“customer” is in this project already.');
    expect(button('Add')!.disabled).toBe(true);
    await press('Go to it');
    expect(document.activeElement).toBe(host.querySelector('[data-slot="erden-word"]'));
    await type('input', 'loyal member ');
    refuse = { status: 429, body: { error: 'Many.', code: 'erden.save_limit', params: { max: 6, seconds: 30 } } };
    await press('Add');
    expect(button('Add in 30 seconds')!.disabled).toBe(true);
    expect([field('input')!.value, field('textarea')!.value]).toEqual(['loyal member ', 'Anyone.']);
    await press('Files');
    await press('Leave without saving');
    await press('Words');

    await press('Add a word');
    await type('input', 'loyal member');
    await type('textarea', 'Joined.');
    // Somebody else was first: nothing is lost.
    refuse = { status: 409, body: { error: 'This word is in the project already.', code: 'erden.word_taken' } };
    await press('Add');
    expect(host.querySelector('form [role="alert"]')!.textContent).toBe('This word is in the project already.');
    await press('Add');
    expect(added.at(-1)).toEqual({ label: 'loyal member', meaning: 'Joined.' });
    expect(said()).toHaveLength(3);
    expect(said()[2]).toContain('Joined.');
    expect(host.textContent).toContain('Added loyal member.');
    expect(document.activeElement).toBe(button('Add a word'));
    expect(host.querySelectorAll('[data-slot="erden-saves"] li')).toHaveLength(2);
});

it('starts an empty project with its first word, for whoever may write it', async () => {
    words = [];
    await show();
    expect(host.textContent).toContain('What does your workspace talk about?');
    expect(host.textContent).not.toContain('no files yet');
    expect(button('Edit files')).toBeDefined();
    await press('Add the first word');
    await press('Cancel');
    expect(document.activeElement).toBe(button('Add the first word'));
    await press('Add the first word');
    await type('input', 'customer');
    await type('textarea', 'Anyone with an account.');
    await press('Add');
    expect(said()).toEqual(['customerAnyone with an account.']);
    expect(host.textContent).toContain('Added customer.');
    expect(document.activeElement).toBe(button('Add a word'));
    // Later, the page doesn't take the focus there again.
    await press('Files');
    await press('Words');
    expect(document.activeElement).not.toBe(button('Add a word'));
    expect(host.textContent).not.toContain('Added customer.');

    [words, canEdit] = [[], false];
    act(() => root.render(null));
    await show();
    expect(host.textContent).toContain('This project has no files yet.');
    expect(button('Add the first word')).toBeUndefined();
});

/** Holds every answer until the function it returns is called. */
const hold = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    held = promise;
    return () => {
        held = undefined;
        return act(async () => resolve());
    };
};

it('keeps the fields when what was asked for before is answered late, whatever it says', async () => {
    await show();
    for (const change of [
        () => meanwhile('Bob', 'Customer', undefined),
        () => (canEdit = false),
        () => vi.stubGlobal('fetch', () => Promise.reject(new Error('Down.'))),
    ]) {
        const [before, may, real] = [words, canEdit, fetch];
        const release = hold();
        change();
        await act(() => refreshShown());
        await press(CHANGE);
        await type('textarea', 'Mine.');
        await release();
        expect(field('textarea')?.value).toBe('Mine.');
        await press('Cancel');
        [words, canEdit] = [before, may];
        vi.stubGlobal('fetch', real);
        saves.push('Bob');
        await act(() => refreshShown());
        expect(button(CHANGE)).toBeDefined();
    }
    // And shows what came once they are done.
    const release = hold();
    meanwhile('Bob', 'Member', undefined);
    await act(() => refreshShown());
    await press(CHANGE);
    await release();
    expect(said()).toHaveLength(2);
    await press('Cancel');
    expect(said()).toHaveLength(1);
});

it('goes on showing what others save after someone left the fields for another part of the page', async () => {
    await show();
    await press(CHANGE);
    await press('Files');
    expect(host.querySelectorAll('[data-slot="erden-saves"] li')).toHaveLength(1);
    meanwhile('Bob', 'Member', undefined);
    await act(() => refreshShown());
    expect(host.querySelectorAll('[data-slot="erden-saves"] li')).toHaveLength(2);
});

it('says of each word the save it was read in, also before the others are read again', async () => {
    await show();
    await press(CHANGE);
    await type('textarea', 'Mine.');
    let release = async () => {};
    arrives = () => {
        arrives = () => {};
        release = hold();
    };
    await press('Save');
    await press('Change “Member”');
    await type('textarea', 'Someone who joined.');
    await press('Save');
    expect(sent[1]).toMatchObject({ revision: 1, meaning: { was: null } });
    await release();
    await press(CHANGE);
    await type('textarea', 'Mine again.');
    await press('Save');
    expect(sent[2]).toMatchObject({ revision: 3, meaning: { was: en('Mine.') } });
});

it('leads to the file when it can’t show all of what someone else wrote, or of the project', async () => {
    await show();
    await press(CHANGE);
    await type('textarea', 'Mine.');
    const long = { ...en('Bob’s, which goes on…'), cut: true as const };
    const inFile = 'This can only be changed in words.ttl. What you typed is still here.';
    meanwhile('Bob', 'Customer', { meaning: long });
    await press('Save');
    expect(alert()).toBe(inFile);
    // Still from what they read, not from the part that would show.
    await press('Save');
    expect(sent[1]).toEqual(sent[0]);
    expect(alert()).toBe(inFile);
    words = words.filter(({ name }) => name !== 'Customer');
    for (const partly of [null, { moreWords: 3 }]) {
        odd = partly;
        await press('Save');
        expect(alert()).toBe(inFile);
        expect(button('Save')!.disabled).toBe(false);
    }
    odd = {};
    await press('Save');
    expect(alert()).toContain('Someone took this word out of the project');
    expect(field('textarea')!.value).toBe('Mine.');
});

it('leaves a word that is longer than it can be written here, and says how long that is', async () => {
    words[1] = word('Member', { label: en('m'.repeat(150)) });
    await show();
    await press(`Change “${'m'.repeat(150)}”`);
    await type('textarea', 'Someone who joined.');
    expect(button('Save')!.disabled).toBe(false);
    await type('input', 'm'.repeat(149));
    expect(host.textContent).toContain('A word can have up to 100 characters here. Write a longer one in Files.');
    expect(button('Save')!.disabled).toBe(true);
    await type('input', 'member');
    await press('Save');
    expect(sent[0]).toMatchObject({ label: { now: 'member' }, meaning: { now: 'Someone who joined.' } });
    expect(said()[1]).toContain('member');
});

it('keeps the fields when the words are read again meanwhile and can’t be shown', async () => {
    await show();
    await press(CHANGE);
    await type('textarea', 'Mine.');
    let release = async () => {};
    arrives = () => {
        arrives = () => {};
        release = hold();
        odd = null;
    };
    await press('Save');
    await press('Change “Member”');
    await type('textarea', 'Someone who joined.');
    await release();
    expect(field('textarea')?.value).toBe('Someone who joined.');
    await press('Cancel');
    expect(said()).toHaveLength(0);
});

it('keeps a project’s first word while it is written, though somebody else was first', async () => {
    words = [];
    await show();
    const release = hold();
    words = [word('Order')];
    saves.push('Bob');
    await act(() => refreshShown());
    await press('Add the first word');
    await type('input', 'customer');
    await release();
    expect(field('input')?.value).toBe('customer');
    await press('Cancel');
    expect(said()).toHaveLength(1);
});

it('lets a word with a new text be changed once it was read again, and keeps the focus on it till then', async () => {
    await show();
    let release = async () => {};
    const holdNext = () => {
        arrives = () => {
            arrives = () => {};
            release = hold();
        };
    };
    for (const [open, form, saveAs, name] of [
        ['Add a word', 'input', 'Add', 'loyal member'],
        ['Change “Member”', 'input', 'Save', 'member'],
    ] as const) {
        await press(open);
        await type(form, name);
        await type('textarea', 'Joined.');
        holdNext();
        await press(saveAs);
        const pencil = button(`Change “${name}”`)!;
        // What language it is in now, only the server knows.
        expect(pencil.getAttribute('aria-disabled')).toBe('true');
        expect(pencil.disabled).toBe(false);
        await press(`Change “${name}”`);
        expect(field('textarea')).toBeNull();
        await release();
        expect(button(`Change “${name}”`)!.getAttribute('aria-disabled')).toBeNull();
        await press(`Change “${name}”`);
        await type('textarea', `Joined, as ${name}.`);
        await press('Save');
        expect(sent.at(-1)).toMatchObject({ meaning: { was: en('Joined.') } });
        expect(host.textContent).toContain(`Joined, as ${name}.`);
        expect(field('textarea')).toBeNull();
    }
});

it('knows a word by each of its names, and the server’s word for one that doesn’t show', async () => {
    Element.prototype.scrollIntoView = () => {};
    words[0] = { ...words[0]!, also: [{ file: 'shops.ttl', labels: [en('Buyer')], meanings: [] }] };
    await show();
    await press('Add a word');
    await type('textarea', 'Anyone.');
    await type('input', 'buyer');
    expect(host.querySelector('form')!.textContent).toContain('“Buyer” is in this project already.');
    expect(button('Add')!.disabled).toBe(true);
    await press('Go to it');
    expect(document.activeElement).toBe(host.querySelector('[data-slot="erden-word"]'));

    await type('input', 'cliente');
    expect(button('Add')!.disabled).toBe(false);
    const taken = { error: 'This word is in the project already.', code: 'erden.word_taken' };
    refuse = { status: 409, body: { ...taken, params: { iri: words[0].iri } } };
    await press('Add');
    expect(host.querySelector('form')!.textContent).toContain('“customer” is in this project already.');
    expect(button('Go to it')).toBeDefined();
    expect(button('Add')!.disabled).toBe(true);
    await type('input', 'clientes');
    expect(host.querySelector('form')!.textContent).not.toContain('already');
    // One that isn't among those that show: said, without a way to it.
    refuse = { status: 409, body: { ...taken, params: { iri: 'https://example.com/words#Far' } } };
    await press('Add');
    expect(host.querySelector('form [role="alert"]')!.textContent).toBe('This word is in the project already.');
});

it('shows a first word as one, also where the address still names a file that was there', async () => {
    words = [];
    await show('/erden/p1?file=words.ttl');
    await press('Add the first word');
    await type('input', 'customer');
    await type('textarea', 'Anyone with an account.');
    await press('Add');
    expect(said()).toEqual(['customerAnyone with an account.']);
    expect(host.textContent).toContain('Added customer.');
    expect(document.activeElement).toBe(button('Add a word'));
    await press('Files');
    expect(host.querySelector('[data-slot="erden-files"]')).not.toBeNull();
    await press('Words');
    expect(said()).toHaveLength(1);
});

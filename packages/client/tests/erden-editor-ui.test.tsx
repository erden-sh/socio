// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ErdenKeptCheck, ErdenProjectCheck, SaveErdenProjectBody } from '@socio/shared/erden/api';

import { closeChangeChannel, refreshShown } from '../src/lib/change-channel';
import { useDraftGuard } from '../src/modules/chat/use-draft-guard';
import { ProjectPage } from '../src/modules/erden/ProjectPage';
import type { TurtleEditorProps } from '../src/modules/erden/turtle-editor';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// Changing a project's files: one save of them all, on top of what others saved,
// and nothing typed is lost before someone leaves. jsdom has no room for Monaco:
// the editor is the plain text box, or a stand-in on a wide screen.
const code = vi.hoisted(() => ({ problems: [] as unknown[] }));
vi.mock('../src/modules/erden/TurtleEditor.client', () => ({
    default: function CodeStandIn({ value, onChange, problems }: TurtleEditorProps) {
        code.problems.push(problems);
        return <textarea defaultValue={value} onChange={(event) => onChange(event.target.value)} />;
    },
}));

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

/** The project as the server keeps it: each save on top of the newest one only. */
let saves: { by: string | null; files: Record<string, string> }[];
let sent: SaveErdenProjectBody[];
let refuse: Response | undefined;
/** Saves Erden was asked about, and what it says; undefined where it isn't installed. */
let checked: number[];
let finds: Partial<ErdenProjectCheck> | undefined;
let canEdit: boolean;
let archivedAt: number | null;
/** The last check, as the server keeps it. */
let kept: ErdenKeptCheck | undefined;
/** Runs as each save arrives, before it is looked at. */
let arrives: () => void;
/** Answers wait for it. */
let held: Promise<void> | undefined;
const scrolled = vi.fn<() => void>();
let host: HTMLDivElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;

const store = (by: string | null, changes: Record<string, string | null>) => {
    const files = Object.entries({ ...saves.at(-1)?.files, ...changes }).filter((file) => file[1] !== null);
    saves.push({ by, files: Object.fromEntries(files) as Record<string, string> });
};
const project = (revision = saves.length) => ({
    id: 'p1',
    name: 'Acme words',
    namespace: 'https://example.com/words#',
    revision,
    latestRevision: saves.length,
    createdAt: 1,
    updatedAt: 1,
    archivedAt,
    canEdit,
    ...(canEdit && { canCheck: finds !== undefined }),
    files: saves[revision - 1]!.files,
    ...(kept && { lastCheck: { ...kept, problems: kept.problems.length } }),
    ...(kept?.revision === revision && { check: kept }),
});

function Frame() {
    const { setDirty } = useDraftGuard();
    return (
        <ShellContext value={{ setDirty } as unknown as Shell}>
            <Outlet />
        </ShellContext>
    );
}

beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    saves = [];
    store('Ada', { 'a.ttl': 'a', 'b.ttl': 'b', 'c.ttl': 'c' });
    [sent, refuse, canEdit, archivedAt, arrives, held] = [[], undefined, true, null, () => {}, undefined];
    [checked, finds, kept] = [[], { status: 'passed' }, undefined];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'https://socio.example.com');
        if (url.pathname.endsWith('/saves')) {
            const all = saves.map(({ by }, i) => ({ revision: i + 1, savedByName: by, savedAt: Date.now() }));
            return Response.json({ saves: all.reverse() });
        }
        if (url.pathname.endsWith('/words')) {
            return Response.json({ revision: 1, words: null });
        }
        if (url.pathname.endsWith('/check')) {
            const { revision } = JSON.parse(String(init?.body)) as { revision: number };
            checked.push(revision);
            if (refuse?.status === 429) {
                return refuse;
            }
            const answer = Response.json({ revision, problems: [], notes: [], ...finds });
            await held;
            return answer;
        }
        if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as SaveErdenProjectBody;
            sent.push(body);
            arrives();
            if (refuse) {
                return refuse;
            }
            if (body.baseRevision !== saves.length) {
                return Response.json({ error: 'Changed.', code: 'erden.conflict' }, { status: 409 });
            }
            store('Alice', body.files ?? {});
        }
        const answer = Response.json(project(Number(url.searchParams.get('revision') ?? saves.length)));
        await held;
        return answer;
    });
    Element.prototype.scrollIntoView = scrolled;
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

const show = async (at = '/erden/p1?edit=1&file=a.ttl') => {
    const children = [
        { path: 'erden/:id', element: <ProjectPage id="p1" /> },
        { path: 'erden', element: <p>all projects</p> },
    ];
    router = createMemoryRouter([{ path: '/', element: <Frame />, children }], { initialEntries: [at] });
    await act(async () => root.render(<RouterProvider router={router} />));
};
/** What is on the screen, the question over it too. */
const all = (what: string) => [...document.querySelectorAll<HTMLElement>(what)];
const button = (name: string) =>
    all('a, button').find((item) => (item.getAttribute('aria-label') ?? item.textContent.trim()) === name) as
        | HTMLButtonElement
        | undefined;
const press = (name: string) => act(async () => button(name)!.click());
const write = (box: 'textarea' | 'input', text: string) =>
    act(async () => {
        const field = host.querySelector<HTMLTextAreaElement>(box)!;
        const type = box === 'input' ? HTMLInputElement : HTMLTextAreaElement;
        Object.getOwnPropertyDescriptor(type.prototype, 'value')!.set!.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
const text = () => host.querySelector('textarea')?.value;
const part = (slot: string) => host.querySelector(`[data-slot="${slot}"]`)?.textContent;
const changes = () => [...host.querySelectorAll('[data-slot="erden-changes"] li')].map((line) => line.textContent);

it('saves changed, new and removed files together', async () => {
    await show('/erden/p1');
    await press('Edit files');
    expect(text()).toBe('a');
    expect(button('Save')!.disabled).toBe(true);
    await write('textarea', 'A');
    await press('b.ttl');
    await press('Remove file');
    await press('Add file');
    await write('input', 'New things!');
    await press('Add');
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('a to z');
    await write('input', 'c');
    await press('Add');
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('There is a c.ttl already.');
    await write('input', 'New things');
    await press('Add');
    expect(text()).toContain('@prefix : <https://example.com/words#> .');
    expect(changes()).toEqual(['a.ttlChangedUndo', 'b.ttlRemovedUndo', 'new-things.ttlNewUndo']);
    await press('Save');
    expect(sent).toEqual([
        { baseRevision: 1, files: { 'a.ttl': 'A', 'b.ttl': null, 'new-things.ttl': expect.any(String) } },
    ]);
    expect(part('erden-saved')?.trim()).toBe('Saved.');
    expect(changes()).toEqual([]);
    await press('Done');
    expect(router.state.location.search).not.toContain('edit');
    expect(part('erden-saves')).toContain('Alice');
});

it('saves on top of somebody who changed other files, and says so', async () => {
    await show();
    await write('textarea', 'A');
    store('Bob', { 'b.ttl': 'Bob’s', 'd.ttl': 'd' });
    // Again, while the first try is under way.
    arrives = () => {
        arrives = () => {};
        store('Bob', { 'c.ttl': null });
    };
    await press('Save');
    expect(saves.at(-1)).toEqual({ by: 'Alice', files: { 'a.ttl': 'A', 'b.ttl': 'Bob’s', 'd.ttl': 'd' } });
    expect(part('erden-saved')).toBe('Saved. Bob had changed b.ttl, c.ttl, and d.ttl in the meantime.');
    expect(button('Bob')!.getAttribute('href')).toBe('/erden/p1?file=b.ttl&save=3');
    expect(text()).toBe('A');
});

it('lets someone choose for a file that both changed, and loses neither text', async () => {
    await show();
    await write('textarea', 'mine');
    store('Bob', { 'a.ttl': 'Bob’s', 'b.ttl': 'b2' });
    await press('Save');
    expect(saves).toHaveLength(2);
    expect(part('erden-both')).toMatch(
        /^Bob saved this project at .*, while you were editing\.You both changed a\.ttl/,
    );
    expect(part('erden-both')).toContain('The change to b.ttl is kept either way.');
    expect(text()).toBe('mine');
    expect(button('Save')!.disabled).toBe(true);

    await press('Take Bob’s');
    expect(part('erden-both')).toBeUndefined();
    expect(text()).toBe('Bob’s');
    expect(changes()).toEqual(['a.ttlYour text, set asidePut back']);
    await press('Put your text of a.ttl back');
    expect(text()).toBe('mine');
    // Taking a change back loses nothing either.
    await press('Undo the change of a.ttl');
    expect(text()).toBe('Bob’s');
    await press('Put your text of a.ttl back');
    await press('Save');
    expect(saves.at(-1)).toEqual({ by: 'Alice', files: { 'a.ttl': 'mine', 'b.ttl': 'b2', 'c.ttl': 'c' } });
});

it('keeps mine, also when one of us took the file out', async () => {
    await show();
    await write('textarea', 'mine');
    await press('b.ttl');
    await press('Remove file');
    store('Bob', { 'a.ttl': null });
    store(null, { 'b.ttl': 'theirs' });
    await press('Save');
    // Two people: no one name.
    expect(part('erden-both')).toContain('Someone removed a.ttl, which you changed.');
    expect(part('erden-both')).toContain('Someone changed b.ttl, which you removed.');
    await press('Keep mine');
    expect(part('erden-both')).not.toContain('a.ttl');
    await press('Take theirs');
    expect(changes()).toEqual(['a.ttlNewUndo']);
    await press('Save');
    expect(saves.at(-1)!.files).toEqual({ 'a.ttl': 'mine', 'b.ttl': 'theirs', 'c.ttl': 'c' });
});

/** Holds every answer about the project until the function it returns is called. */
const hold = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    held = promise;
    return () => {
        held = undefined;
        return act(async () => resolve());
    };
};

it('shows somebody’s new text in a file that was opened while the save ran', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    await show();
    await write('textarea', 'A');
    store('Bob', { 'b.ttl': 'Bob’s' });
    const release = hold();
    await press('Save');
    await press('b.ttl');
    expect(text()).toBe('b');
    await release();
    // The code editor starts anew only with a new key: its text is what it was made with.
    expect(text()).toBe('Bob’s');
});

it('adds no file while a save runs, so that none is lost', async () => {
    await show();
    await write('textarea', 'A');
    await press('Add file');
    await write('input', 'New things');
    const release = hold();
    await press('Save');
    expect(button('Add')!.disabled).toBe(true);
    await release();
    await press('Add');
    expect(changes()).toEqual(['new-things.ttlNewUndo']);
});

it('keeps the editor and its text when an earlier look at the page is answered late', async () => {
    await show('/erden/p1');
    archivedAt = 5;
    const release = hold();
    await act(() => refreshShown());
    await press('Edit files');
    await write('textarea', 'A');
    await release();
    expect(text()).toBe('A');
});

it('shows the newest once someone is done, whatever changed while they edited', async () => {
    await show();
    store('Bob', { 'a.ttl': 'Bob’s' });
    await act(() => refreshShown());
    expect(text()).toBe('a');
    await press('Done');
    expect(part('erden-file')).toContain('Bob’s');
    // Theirs, taken: the same.
    await press('Edit');
    await write('textarea', 'mine');
    store('Alice', { 'a.ttl': 'Alice’s' });
    await press('Save');
    store('Bob', { 'a.ttl': 'later' });
    expect(button('See Alice’s')!.getAttribute('href')).toBe('/erden/p1?file=a.ttl&save=3');
    await press('Take Alice’s');
    const release = hold();
    await press('Done');
    expect(part('erden-file')).toContain('Alice’s');
    await release();
    expect(part('erden-file')).toContain('later');
});

it('keeps what was typed when a save is refused, and says where it can’t be read', async () => {
    await show();
    await write('textarea', 'A');
    await press('b.ttl');
    const problem = { path: '$', message: 'x', code: 'turtle_syntax', params: { file: 'a.ttl', line: 7 } };
    refuse = Response.json({ error: 'Problems.', code: 'erden.invalid', problems: [problem] }, { status: 400 });
    await press('Save');
    expect(part('erden-refused')).toBe(
        'Line 7 of a.ttl isn’t Turtle that can be read.Nothing was saved. What you typed is still here.',
    );
    await press('Line 7 of a.ttl isn’t Turtle that can be read.');
    expect(text()).toBe('A');
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    await press('Save');
    expect(part('erden-refused')).toContain('Nothing was saved.');
    expect(changes()).toEqual(['a.ttlChangedUndo']);
});

it('gives the code editor one list of problems, however much is typed, so that its marks move along', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    await show();
    await write('textarea', 'A');
    const problem = { path: '$', message: 'x', code: 'turtle_syntax', params: { file: 'a.ttl', line: 7 } };
    refuse = Response.json({ error: 'Problems.', code: 'erden.invalid', problems: [problem] }, { status: 400 });
    await press('Save');
    const placed = code.problems.at(-1);
    expect(placed).toEqual([problem]);
    await write('textarea', 'A, and more');
    expect(code.problems.at(-1)).toBe(placed);
});

const WRONG = { path: '$', message: 'x', code: 'turtle_syntax', params: { file: 'b.ttl', line: 2 } };

it('saves what is typed before Erden checks it, and leads to the line of a problem', async () => {
    finds = { status: 'failed', problems: [WRONG] };
    store('Ada', { 'b.ttl': 'one\ntwo\nthree' });
    await show();
    await write('textarea', 'A');
    expect(button('Check')).toBeUndefined();
    await press('Save and check');
    expect(saves.at(-1)!.files['a.ttl']).toBe('A');
    expect(checked).toEqual([3]);
    expect(part('erden-check')).toContain('Erden found 1 problem.');
    await press('b.ttl');
    await write('textarea', 'new\none\ntwo\nthree');
    // Still there to work through, though the text has moved on.
    await press('b.ttl, line 2');
    const box = host.querySelector('textarea')!;
    expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe('two');
    expect(document.activeElement).toBe(box);
    // Nor does it lead into another file once that one is out.
    await press('Remove file');
    await press('b.ttl, line 2');
    expect(text()).toBe('A');
    expect(host.querySelector('textarea')!.selectionStart).toBe(host.querySelector('textarea')!.selectionEnd);
});

it('checks nothing when the save is refused, and never calls what is typed since right', async () => {
    await show();
    await press('Check');
    expect(checked).toEqual([1]);
    expect(part('erden-check')).toBe('Erden found nothing wrong.');
    await write('textarea', 'A');
    expect(part('erden-check')).toBeUndefined();
    refuse = Response.json({ error: 'Problems.', code: 'erden.invalid', problems: [WRONG] }, { status: 400 });
    await press('Save and check');
    expect(part('erden-refused')).toContain('Nothing was saved.');
    expect(checked).toEqual([1]);
});

it('leads to the line where it is by now, also when the text changed before the answer came', async () => {
    finds = { status: 'failed', problems: [{ ...WRONG, params: { file: 'a.ttl', line: 2 } }] };
    store('Ada', { 'a.ttl': 'one\ntwo\nthree' });
    await show();
    const release = hold();
    await press('Check');
    await write('textarea', 'new\none\ntwo\nthree');
    await release();
    await press('a.ttl, line 2');
    const box = host.querySelector('textarea')!;
    expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe('two');
});

it('shows a check after a refused save was undone', async () => {
    await show();
    await write('textarea', 'A');
    refuse = Response.json({ error: 'Problems.', code: 'erden.invalid', problems: [WRONG] }, { status: 400 });
    await press('Save');
    await write('textarea', 'a');
    expect(part('erden-refused')).toBeDefined();
    await press('Check');
    expect(part('erden-refused')).toBeUndefined();
    expect(part('erden-check')).toBe('Erden found nothing wrong.');
});

it('checks the save that is shown, and says each outcome for what it is', async () => {
    store('Bob', { 'a.ttl': 'a2' });
    finds = { status: 'passed', notes: [{ ...WRONG, params: { file: 'b.ttl', line: 1 } }] };
    await show('/erden/p1?save=1');
    await press('Check');
    expect(checked).toEqual([1]);
    expect(part('erden-check')).toMatch(/^Erden found nothing wrong\.Worth a look.*b\.ttl, line 1$/);
    scrolled.mockClear();
    await press('b.ttl, line 1');
    expect(scrolled).toHaveBeenCalledOnce();
    expect(host.querySelector('[data-sought]')!.textContent).toBe('b\n');
    await press('Read the newest');
    expect(part('erden-check')).toBeUndefined();
    finds = { status: 'unfinished' };
    await press('Check');
    expect(part('erden-check')).toContain('That doesn’t mean that anything in it is wrong.');
    finds = { status: 'not_checked' };
    await press('Check');
    expect(part('erden-check')).toBe('Couldn’t check this project: Erden doesn’t work on this server.');
});

it('shows the last check again after a reload, and never as one of a later save', async () => {
    const at = Date.UTC(2026, 10, 6, 12);
    kept = { revision: 1, status: 'failed', problems: [WRONG], notes: [], savedAt: at, checkedAt: at };
    canEdit = false;
    await show('/erden/p1');
    expect(part('erden-check')).toMatch(
        /^Erden found 1 problem\.Checked Nov 6, 2026, .*, as it was saved Nov 6, 2026, /,
    );
    expect(part('erden-earlier-check')).toBeUndefined();

    store('Bob', { 'b.ttl': 'b2' });
    await act(async () => refreshShown());
    expect(part('erden-check')).toBeUndefined();
    expect(part('erden-earlier-check')).toMatch(
        /^The newest save hasn’t been checked\. The last check, Nov 6, 2026, .*, found 1 problem in the save of Nov 6, 2026, /,
    );
    // Its save has all of it.
    await act(async () => host.querySelector<HTMLElement>('[data-slot="erden-earlier-check"] a')!.click());
    expect(part('erden-earlier')).toBeDefined();
    expect(part('erden-check')).toContain('Erden found 1 problem.');
    expect(part('erden-earlier-check')).toBeUndefined();
});

it('shows one answer once a check is done, and the last one in the editor until something is typed', async () => {
    kept = { revision: 1, status: 'passed', problems: [], notes: [], savedAt: 1, checkedAt: 2 };
    await show();
    expect(part('erden-check')).toContain('Erden found nothing wrong.Checked');
    await write('textarea', 'typed');
    expect(part('erden-check')).toBeUndefined();
    act(() => root.unmount());
    root = createRoot(host);
    store('Bob', { 'b.ttl': 'b2' });
    await show('/erden/p1');
    expect(part('erden-earlier-check')).toBeDefined();
    await press('Check');
    expect(part('erden-check')).toBe('Erden found nothing wrong.');
    expect(part('erden-earlier-check')).toBeUndefined();
});

it('goes by a check that was kept since over its own answer, and by its own until then', async () => {
    finds = { status: 'unfinished' };
    await show('/erden/p1');
    await press('Check');
    expect(part('erden-check')).toContain('That doesn’t mean that anything in it is wrong.');
    // Somebody else's check of the same save came to an end.
    kept = { revision: 1, status: 'failed', problems: [WRONG], notes: [], savedAt: 1, checkedAt: 2 };
    await act(async () => refreshShown());
    expect(part('erden-check')).toContain('Erden found 1 problem.Checked');
    // Asked again: nothing was kept after that one, so the newer answer stays.
    await press('Check');
    await act(async () => refreshShown());
    expect(part('erden-check')).toContain('That doesn’t mean that anything in it is wrong.');
});

it('says that a check couldn’t be asked for beside the one that was kept', async () => {
    kept = { revision: 1, status: 'failed', problems: [WRONG], notes: [], savedAt: 1, checkedAt: 2 };
    await show('/erden/p1');
    refuse = Response.json({ error: 'Other checks are running.' }, { status: 429 });
    await press('Check');
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Other checks are running.');
    expect(part('erden-check')).toContain('Erden found 1 problem.Checked');
    expect(part('erden-earlier-check')).toBeUndefined();
});

it('brings an earlier save back as a new one, and says so', async () => {
    store('Ada', { 'a.ttl': 'A', 'b.ttl': null, 'd.ttl': 'd' });
    await show('/erden/p1?save=1');
    await press('Bring this save back');
    // Only what differs, on top of the newest: every save stays.
    expect(sent).toEqual([{ baseRevision: 2, files: { 'a.ttl': 'a', 'b.ttl': 'b', 'd.ttl': null } }]);
    expect(saves).toHaveLength(3);
    expect(saves[2]!.files).toEqual(saves[0]!.files);
    expect(router.state.location.search).toBe('');
    expect(part('erden-back')).toMatch(/^The save of .+ is back, as a new save\.$/);
    expect(button('Bring this save back')).toBeUndefined();
    await act(() => router.navigate('/erden/p1?save=1'));
    expect(part('erden-back')).toBeFalsy();
    await press('Bring this save back');
    expect(part('erden-earlier')).toContain('The newest save has the same files.');
    expect(sent).toHaveLength(1);
});

it('writes over nobody’s save when it brings one back, and is for whoever may change the project', async () => {
    store('Ada', { 'a.ttl': 'A' });
    await show('/erden/p1?save=1');
    arrives = () => {
        arrives = () => {};
        store('Alice', { 'c.ttl': 'theirs' });
    };
    await press('Bring this save back');
    expect(part('erden-earlier')).toContain('Someone saved this project in the meantime.');
    expect(saves).toHaveLength(3);
    // They have been told: once more, it goes on top of that save too.
    await press('Bring this save back');
    expect(sent.at(-1)).toEqual({ baseRevision: 3, files: { 'a.ttl': 'a', 'c.ttl': 'c' } });
    expect(saves[3]!.files).toEqual(saves[0]!.files);

    for (const [may, archived] of [
        [false, null],
        [true, 5],
    ] as const) {
        [canEdit, archivedAt] = [may, archived];
        act(() => root.render(null));
        await show('/erden/p1?save=1');
        expect(button('Read the newest')).toBeDefined();
        expect(button('Bring this save back')).toBeUndefined();
    }
});

it('says that someone saved, also when the newest save it knew has the files to bring back', async () => {
    store('Ada', {});
    await show('/erden/p1?save=1');
    store('Bob', { 'a.ttl': 'theirs' });
    await press('Bring this save back');
    expect(part('erden-earlier')).toContain('Someone saved this project in the meantime.');
    expect(sent).toEqual([]);
    await press('Bring this save back');
    expect(sent).toEqual([{ baseRevision: 3, files: { 'a.ttl': 'a' } }]);
});

it('leaves someone where they went while a save was brought back', async () => {
    store('Ada', { 'a.ttl': 'A' });
    await show('/erden/p1?save=1');
    let release = hold();
    await press('Bring this save back');
    await act(() => router.navigate('/erden?save=1&file=b.ttl'));
    await release();
    expect(saves).toHaveLength(3);
    expect(router.state.location).toMatchObject({ pathname: '/erden', search: '?save=1&file=b.ttl' });

    // Another file of the same save is still that save: the newest opens at that file.
    store('Ada', { 'a.ttl': 'A' });
    await act(() => router.navigate('/erden/p1?save=1&file=a.ttl'));
    release = hold();
    await press('Bring this save back');
    await press('b.ttl');
    await release();
    expect(router.state.location.search).toBe('?file=b.ttl');
});

it('shows the value that breaks a rule, with the property where there is one', async () => {
    const broken = (params: object) => ({
        ...{ path: '$', message: 'x', code: 'rule_broken' },
        params: { name: 'pen', why: 'At most 100.', file: 'b.ttl', line: 1, ...params },
    });
    const problems = [broken({ value: '120', propertyName: 'price' }), broken({ value: 'corner' }), broken({})];
    finds = { status: 'failed', problems };
    await show('/erden/p1');
    await press('Check');
    const rows = [...host.querySelectorAll('[data-slot="erden-check"] li')];
    // What was found is on a line of its own.
    expect(rows.map((row) => row.querySelector('div')?.textContent)).toEqual([
        'Its “price” is “120”. b.ttl, line 1',
        'Found: “corner”. b.ttl, line 1',
        undefined,
    ]);
    expect(rows.map((row) => row.textContent)).toEqual([
        '“pen” breaks a rule: At most 100. Its “price” is “120”. b.ttl, line 1',
        '“pen” breaks a rule: At most 100. Found: “corner”. b.ttl, line 1',
        '“pen” breaks a rule: At most 100. b.ttl, line 1',
    ]);
});

it('offers no check of a project without a file', async () => {
    store('Ada', { 'a.ttl': null, 'b.ttl': null, 'c.ttl': null });
    await show('/erden/p1');
    expect(host.textContent).toContain('What does your workspace talk about?');
    expect(button('Check')).toBeUndefined();
    await press('Edit files');
    expect(button('Check')).toBeUndefined();
    await press('Add file');
    await write('input', 'words');
    await press('Add');
    expect(button('Save and check')).toBeDefined();
});

it('says once where nothing can be checked, and only to those who could', async () => {
    finds = undefined;
    await show('/erden/p1');
    expect(button('Check')).toBeUndefined();
    expect(host.textContent).toContain('Erden isn’t installed on this server.');
    await press('Edit files');
    expect(button('Check')).toBeUndefined();
    expect(host.textContent).toContain('Erden isn’t installed on this server.');
    canEdit = false;
    act(() => root.render(null));
    await show('/erden/p1');
    expect(button('Check')).toBeUndefined();
    expect(host.textContent).not.toContain('installed');
});

it('asks before someone leaves with changes, and not without', async () => {
    await show();
    await write('textarea', 'A');
    const dialog = () => all('[role="alertdialog"]')[0]?.textContent;
    for (const leave of [() => press('Cancel'), () => act(() => router.navigate('/erden'))]) {
        await leave();
        expect(dialog()).toContain('Your changes to a.ttl will be lost.');
        await press('Keep editing');
        expect(dialog()).toBeUndefined();
        expect(text()).toBe('A');
    }
    // Another file is the same page.
    await press('b.ttl');
    expect(dialog()).toBeUndefined();
    await act(() => router.navigate('/erden'));
    await press('Leave without saving');
    expect(host.textContent).toBe('all projects');
    await show();
    await press('Done');
    expect(dialog()).toBeUndefined();
    expect(part('erden-file')).toContain('a');
});

it('keeps the text while the page is looked at again, and offers only admins an editor', async () => {
    await show();
    await write('textarea', 'A');
    archivedAt = 5;
    await act(() => refreshShown());
    expect(text()).toBe('A');
    act(() => root.render(null));
    await show();
    expect(text()).toBeUndefined();
    expect(button('Edit')).toBeUndefined();
    archivedAt = null;
    canEdit = false;
    act(() => root.render(null));
    await show();
    expect(text()).toBeUndefined();
    expect(button('Edit')).toBeUndefined();
});

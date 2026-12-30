// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { CreateErdenProjectBody, ErdenProjectSummary } from '@socio/shared/erden/api';

import { closeChangeChannel, refreshShown } from '../src/lib/change-channel';
import { ProjectList } from '../src/modules/erden/ProjectList';
import { ShellContext, type Shell } from '../src/shell/shell-context';

// The page of Erden projects: the list with the archived ones, what a member doesn't
// get, an empty workspace, and a new project.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const project = (id: string, name: string, over: Partial<ErdenProjectSummary> = {}): ErdenProjectSummary => ({
    id,
    name,
    namespace: `https://example.com/${id}#`,
    revision: 3,
    createdAt: 1,
    updatedAt: Date.UTC(2026, 10, 5, 12),
    archivedAt: null,
    ...over,
});

let projects: ErdenProjectSummary[];
let sent: { path: string; body: unknown }[];
let unread: boolean;
let refusal: { status: number; body: object } | undefined;
let host: HTMLDivElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollIntoView ??= () => {};
    Element.prototype.hasPointerCapture ??= () => false;
    projects = [
        project('p-words', 'Sales words'),
        project('p-acme', 'Acme customers'),
        project('p-old', 'Old words', { archivedAt: Date.UTC(2026, 10, 9, 12) }),
    ];
    sent = [];
    refusal = undefined;
    unread = false;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as CreateErdenProjectBody;
            sent.push({ path: url, body });
            if (refusal) {
                return Response.json(refusal.body, { status: refusal.status });
            }
            const [, id, action] = /projects\/([^/]+)\/(archive|restore)$/.exec(url) ?? [];
            projects = action
                ? projects.map((p) =>
                      p.id === id ? { ...p, archivedAt: action === 'archive' ? Date.now() : null } : p,
                  )
                : [...projects, project('p-new', body.name, { namespace: body.namespace })];
            return Response.json({ id: 'p-new' });
        }
        const [, one] = /projects\/([^/?]+)$/.exec(url) ?? [];
        const its = projects.find(({ id }) => id === one);
        if (its && init?.method === 'PUT') {
            // All of it: files sent along would replace or remove someone's.
            const body = JSON.parse(String(init.body)) as { baseRevision: number; name: string };
            const { baseRevision, name } = body;
            sent.push({ path: url, body });
            if (refusal) {
                return Response.json(refusal.body, { status: refusal.status });
            }
            if (baseRevision !== its.revision) {
                return Response.json({ error: 'Someone changed it.', code: 'erden.conflict' }, { status: 409 });
            }
            projects = projects.map((p) => (p === its ? { ...p, name, revision: p.revision + 1 } : p));
            return Response.json({});
        }
        if (its) {
            return Response.json(its);
        }
        if (unread) {
            return Response.json({ error: 'Down.' }, { status: 503 });
        }
        const archived = url.endsWith('?archived=true');
        return Response.json({ projects: projects.filter((p) => (p.archivedAt !== null) === archived) });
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

const show = async (role: 'admin' | 'member') => {
    const shell = {
        workspace: { user: { id: 'u-ada', name: 'Ada', role }, flags: { on: ['erden-projects'] } },
    } as unknown as Shell;
    router = createMemoryRouter([
        {
            path: '/',
            element: (
                <ShellContext.Provider value={shell}>
                    <ProjectList />
                </ShellContext.Provider>
            ),
        },
        { path: '/erden/:id', element: null },
    ]);
    await act(async () => root.render(<RouterProvider router={router} />));
};
const names = (slot: string) =>
    [...host.querySelectorAll(`[data-slot="${slot}"] [data-slot="erden-project"] a`)].map((a) => a.textContent);
const button = (name: string) =>
    [...document.querySelectorAll('button')].find((b) => (b.ariaLabel ?? b.textContent)?.trim() === name);
const click = (name: string) => act(async () => button(name)!.click());
const type = (field: HTMLInputElement, value: string) =>
    act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
const fields = () =>
    [...document.querySelectorAll<HTMLInputElement>('[data-slot="erden-new-dialog"] input')].filter(
        (input) => input.type !== 'checkbox',
    );
const choose = async (menu: string, item: string) => {
    await act(async () => {
        button(menu)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === item);
    await act(async () => found!.click());
};

it('says of which save the last check was, and what it found only of the newest', async () => {
    const at = Date.UTC(2026, 10, 6, 12);
    const lastCheck = { revision: 3, savedAt: at, checkedAt: at, status: 'passed', problems: 0 } as const;
    projects = [
        project('p1', 'A', { lastCheck }),
        project('p2', 'B', { lastCheck: { ...lastCheck, status: 'failed', problems: 2 } }),
        project('p3', 'C', { lastCheck: { ...lastCheck, status: 'unfinished' } }),
        project('p4', 'D', { lastCheck: { ...lastCheck, revision: 2 } }),
        project('p5', 'E'),
        project('p6', 'F', { lastCheck, archivedAt: at }),
    ];
    await show('member');
    const lines = [...host.querySelectorAll('[data-slot="erden-last-check"]')].map((line) =>
        line.textContent.replaceAll(/Nov 6, 2026, \d+:00\s[AP]M/g, 'THEN'),
    );
    expect(lines).toEqual([
        'Newest save checked THEN: nothing wrong',
        'Newest save checked THEN: 2 problems',
        'Newest save checked THEN, but the check couldn’t finish',
        'Newest save not checked yet. Last check THEN, of an earlier save',
    ]);
});

it('lists the projects by name, the archived ones apart, and says when each changed', async () => {
    await show('member');
    expect(names('erden-projects')).toEqual(['Acme customers', 'Sales words']);
    expect(names('erden-archived')).toEqual(['Old words']);
    expect(host.querySelector('a')!.getAttribute('href')).toBe('/erden/p-acme');
    expect(host.textContent).toContain('Changed Nov 5, 2026');
    expect(host.textContent).toContain('Archived Nov 9, 2026');
});

it('gives a member nothing to press and says nothing of it', async () => {
    await show('member');
    expect(host.querySelectorAll('button')).toHaveLength(0);
    expect(host.textContent).not.toMatch(/admin/i);
    projects = [];
    act(() => root.unmount());
    root = createRoot(host);
    await show('member');
    expect(host.textContent).toContain('active customer');
    expect(host.querySelectorAll('button')).toHaveLength(0);
});

it('starts a project with the example, under an address of its own', async () => {
    projects = [project('p-1', 'Café words', { namespace: `https://${window.location.host}/erden/cafe-words#` })];
    await show('admin');
    await click('New project');
    expect(fields()).toHaveLength(1);
    await type(fields()[0]!, 'Café words');
    await click('More options');
    const [, address] = fields();
    expect(address!.value).toBe(`https://${window.location.host}/erden/cafe-words-2#`);
    await type(address!, 'https://example.com/words#');
    await click('Create project');
    expect(sent).toHaveLength(1);
    const { files, ...rest } = sent[0]!.body as CreateErdenProjectBody;
    expect(rest).toEqual({ name: 'Café words', namespace: 'https://example.com/words#' });
    expect(Object.keys(files!)).toEqual(['customers.ttl', 'customers.shapes.ttl']);
    expect(files!['customers.ttl']).toContain('@prefix : <https://example.com/words#> .');
    expect(document.querySelector('[data-slot="erden-new-dialog"]')).toBeNull();
    expect(router.state.location.pathname).toBe('/erden/p-new');
});

it('keeps what was written when an address can’t be used or the server refuses', async () => {
    projects = [];
    await show('admin');
    await click('New project');
    expect(document.querySelector('[role="checkbox"]')!.ariaChecked).toBe('true');
    await type(fields()[0]!, 'Words');
    await click('More options');
    const address = fields()[1];
    await type(address!, 'http://example.com/words');
    await click('Create project');
    expect(sent).toHaveLength(0);
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('has to start with https://');
    await type(address!, 'https://example.com/words#');
    refusal = { status: 409, body: { error: 'The workspace already has 100 projects.', code: 'erden.project_limit' } };
    await click('Create project');
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('100 projects');
    expect(fields()[0]!.value).toBe('Words');
    // What is wrong with the address shows it again.
    await click('More options');
    expect(fields()).toHaveLength(1);
    refusal = { status: 409, body: { error: 'Another project has this address.', code: 'erden.namespace_taken' } };
    await click('Create project');
    expect(fields()[1]!.value).toBe('https://example.com/words#');
    await type(fields()[1]!, 'nowhere');
    await click('More options');
    await click('Create project');
    expect(fields()[1]!.value).toBe('nowhere');
});

const renameField = () => document.querySelector<HTMLInputElement>('[data-slot="erden-rename-dialog"] input');
/** Someone else's save of the project, while a window is open here. */
const meanwhile = (over: Partial<ErdenProjectSummary>) => {
    projects = projects.map((p) => (p.id === 'p-acme' ? { ...p, revision: p.revision + 1, ...over } : p));
};

it('renames a project, also on top of a change to its files', async () => {
    await show('admin');
    await choose('Actions for Acme customers', 'Rename');
    expect(renameField()!.value).toBe('Acme customers');
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
        'Links to it and the address of its words stay the same.',
    );
    meanwhile({});
    await type(renameField()!, '  Who our customers are ');
    await click('Rename');
    expect(sent.map(({ body }) => body)).toEqual([
        { baseRevision: 3, name: 'Who our customers are' },
        { baseRevision: 4, name: 'Who our customers are' },
    ]);
    expect(renameField()).toBeNull();
    expect(names('erden-projects')).toEqual(['Sales words', 'Who our customers are']);
    await act(() => new Promise((done) => setTimeout(done)));
    expect(document.activeElement).toBe(button('Actions for Who our customers are'));
});

it('writes nothing over someone else’s new name until the person has seen it', async () => {
    await show('admin');
    await choose('Actions for Acme customers', 'Rename');
    meanwhile({ name: 'Buyers' });
    await type(renameField()!, 'Customers');
    await click('Rename');
    expect(sent).toHaveLength(1);
    expect(document.querySelector('[role="alert"]')!.textContent).toMatch(/^Someone renamed this project to “Buyers”/);
    expect(renameField()!.value).toBe('Customers');
    expect(names('erden-projects')).toEqual(['Buyers', 'Sales words']);
    await click('Rename');
    expect(sent.at(-1)!.body).toEqual({ baseRevision: 4, name: 'Customers' });
    expect(names('erden-projects')).toEqual(['Customers', 'Sales words']);
});

it('says what a name needs, that another project has it, and why a rename failed', async () => {
    await show('admin');
    await choose('Actions for Acme customers', 'Rename');
    const hint = () => document.querySelector('[data-slot="erden-rename-dialog"] [role="status"]')!.textContent;
    expect(hint()).toBe('');
    await type(renameField()!, '  ');
    expect(hint()).toBe('A project needs a name.');
    expect(button('Rename')!.disabled).toBe(true);
    await type(renameField()!, 'old WORDS');
    expect(hint()).toBe('Another project is called “old WORDS” too. You can still use the name.');
    refusal = { status: 409, body: { error: 'This project is archived. Restore it first.', code: 'erden.archived' } };
    await click('Rename');
    expect(document.querySelector('[role="alert"]')!.textContent).toBe('This project is archived. Restore it first.');
    expect(renameField()!.value).toBe('old WORDS');
    refusal = undefined;
    await click('Rename');
    expect(names('erden-projects')).toEqual(['old WORDS', 'Sales words']);
    // The same name again asks for nothing. An archived project is restored first.
    await choose('Actions for old WORDS', 'Rename');
    const before = sent.length;
    await click('Rename');
    expect(sent).toHaveLength(before);
    expect(renameField()).toBeNull();
    await act(async () => {
        button('Actions for Old words')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    expect([...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent)).toEqual(['Restore']);
});

it('archives and restores a project, and says why it couldn’t', async () => {
    await show('admin');
    await choose('Actions for Acme customers', 'Archive');
    expect(sent.at(-1)).toEqual({ path: '/api/erden/projects/p-acme/archive', body: { baseRevision: 3 } });
    expect(names('erden-archived')).toEqual(['Acme customers', 'Old words']);
    refusal = { status: 409, body: { error: 'Someone changed this project.', code: 'erden.conflict' } };
    await choose('Actions for Old words', 'Restore');
    expect(host.querySelector('[role="alert"]')!.textContent).toMatch(/Someone changed this project/);
    expect(names('erden-archived')).toEqual(['Acme customers', 'Old words']);
});

it('shows what changed elsewhere when the tab comes back, and keeps the list when that can’t be read', async () => {
    await show('member');
    projects = [...projects.filter(({ id }) => id !== 'p-acme'), project('p-new', 'New words')];
    await act(() => refreshShown());
    expect(names('erden-projects')).toEqual(['New words', 'Sales words']);
    unread = true;
    await act(() => refreshShown());
    expect(names('erden-projects')).toEqual(['New words', 'Sales words']);
    expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('lets anyone try again when the list couldn’t be read', async () => {
    unread = true;
    await show('member');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    unread = false;
    await click('Try again');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(names('erden-projects')).toEqual(['Acme customers', 'Sales words']);
});

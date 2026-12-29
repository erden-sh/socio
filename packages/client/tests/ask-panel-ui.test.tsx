// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AskLookup } from '@socio/shared/ask';
import { modelChoiceKey, type ModelChoice } from '@socio/shared/inference';
import type { Conversation, Dot } from '@socio/shared/types';

import type { Shell } from '../src/shell/shell-context';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Radix Select's list, which jsdom lacks.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};
// The model picker's menu measures its trigger.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

// The live chat is CopilotKit's; here, what the panel hands it.
vi.mock('../src/modules/chat/ClientChat', () => ({
    ClientChat: ({
        thread,
        dot,
        initialPrompt,
        header,
    }: {
        thread: Conversation;
        dot: Dot;
        initialPrompt?: string;
        header?: { lead?: ReactNode; end?: ReactNode; detail?: ReactNode };
    }) => (
        // The chat shows the panel's parts in its own header.
        <div data-testid="chat" data-thread={thread.id} data-dot={dot.id} data-prompt={initialPrompt ?? ''}>
            <header data-slot="chat-header">
                {header?.lead}
                {header?.end}
                {header?.detail}
            </header>
        </div>
    ),
}));

const { AskButton } = await import('../src/modules/ask/AskPanel');
const { askContextOf, isAskShortcut, openAsk } = await import('../src/modules/ask/ask-context');
const { chatDraft, readDraft, forgetDrafts } = await import('../src/modules/chat/chat-drafts');
const { CurrentUser } = await import('../src/shell/current-user');
const { ShellContext } = await import('../src/shell/shell-context');
const { SideDock } = await import('../src/shell/side-dock');
const { SkipToContent, WORKSPACE_CONTENT_ID } = await import('../src/shell/SkipToContent');
const { ASK_MIN_WIDTH, askWidthKey } = await import('../src/modules/ask/ask-context');
const { reportPageFolder } = await import('../src/modules/pages/page-events');

const dot = (id: string, name: string, extra: Partial<Dot> = {}): Dot => ({
    id,
    spaceId: 's1',
    spaceIds: ['s1'],
    name,
    instructions: '',
    researchAllowed: false,
    memoryAllowed: false,
    createdAt: 1,
    ...extra,
});
const dots = [
    dot('d1', 'Fulano'),
    dot('d2', 'Mingo', { ownerId: 'alice' }),
    dot('d3', 'Elsewhere', { spaceId: 's2', spaceIds: ['s2'] }),
    dot('d4', 'Retired', { archivedAt: 1 }),
];
const thread: Conversation = {
    id: 't1',
    dotId: 'd1',
    ownerId: 'alice',
    title: 'About Launch plan',
    createdAt: 1,
};

const choice: ModelChoice = { source: 'shared', backendId: 'b1' };
const models = {
    options: [{ key: modelChoiceKey(choice), group: 'Provider', label: 'Model', available: true, choice }],
    automatic: 'Model',
};
let requests: { method: string; url: string; body?: unknown }[] = [];
let existing: Conversation | null = null;
// The pages the server says are folders (CB-426).
let folders = new Set<string>();
beforeEach(() => {
    requests = [];
    existing = null;
    folders = new Set(['f1', 'f2', 'f3']);
    window.innerWidth = 1280;
    media.clear();
    vi.stubGlobal('matchMedia', () => ({
        matches: false,
        addEventListener: (_type: string, listener: () => void) => media.add(listener),
        removeEventListener: (_type: string, listener: () => void) => media.delete(listener),
    }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        // The header's model picker lists the models; the tests follow the panel's own requests.
        if (url === '/api/me/inference/options') {
            return Response.json(models);
        }
        requests.push({ method, url, body });
        if (url.startsWith('/api/ask/conversation') && method === 'GET') {
            const query = new URL(url, 'http://x').searchParams;
            const kind = query.get('kind');
            return Response.json({
                context:
                    kind === 'page' && folders.has(query.get('id') ?? '')
                        ? {
                              kind,
                              id: query.get('id') ?? '',
                              title: 'Clients',
                              path: `/spaces/s1/pages/${query.get('id')}`,
                              folder: true,
                          }
                        : kind === 'dataset'
                          ? {
                                kind,
                                id: query.get('id') ?? '',
                                title: 'Orders',
                                path: `/data/datasets/${query.get('id')}`,
                            }
                          : kind === 'page'
                            ? {
                                  kind,
                                  id: query.get('id') ?? '',
                                  title: 'Launch plan',
                                  path: '/spaces/s1/pages/p1',
                              }
                            : { kind: 'general', id: '', title: null, path: null },
                dotId: query.get('dotId') ?? 'd1',
                conversation: (query.get('dotId') ?? 'd1') === 'd1' ? existing : null,
            } satisfies AskLookup);
        }
        if (url === '/api/ask/conversation') {
            return Response.json({
                context: { kind: 'page', id: 'p1', title: 'Launch plan', path: '' },
                conversation: { ...thread, dotId: body.dotId },
            });
        }
        return Response.json({ ok: true });
    });
});
let root: Root | undefined;
afterEach(() => {
    act(() => root?.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    forgetDrafts();
});

const refresh = vi.fn(async () => {});
/** Signs another person in under the open shell, as another tab can. */
let switchUser: (id: string) => void = () => {};
function Person({ children }: { children: ReactNode }) {
    const [id, setId] = useState('alice');
    switchUser = setId;
    return <CurrentUser.Provider value={{ id, name: id, role: 'member' } as never}>{children}</CurrentUser.Provider>;
}
/** The window's width, and the media query the app's phone check follows. */
const media = new Set<() => void>();
function widthTo(width: number) {
    window.innerWidth = width;
    for (const listener of media) {
        listener();
    }
}
/** The app's body as the shell lays it out: the view, then the side dock (AppShell). */
function Body({ children }: { children: ReactNode }) {
    const [dock, setDock] = useState<HTMLElement | null>(null);
    return (
        <SideDock.Provider value={dock}>
            <SkipToContent />
            <div data-slot="app-body" className="flex">
                <div id={WORKSPACE_CONTENT_ID} tabIndex={-1} data-view-canvas className="min-w-0 flex-1">
                    {children}
                </div>
                <div ref={setDock} data-slot="side-dock" className="flex shrink-0 empty:hidden" />
            </div>
        </SideDock.Provider>
    );
}
async function render(path: string) {
    const shell = {
        state: { settings: { paused: false } },
        workspace: {
            dots,
            calls: [],
            setup: { missing: [], voice: false },
        },
        admin: false,
        refresh,
        openDialog: () => {},
        setPane: () => {},
    } as unknown as Shell;
    const element = (
        <Person>
            <ShellContext.Provider value={shell}>
                <Body>
                    <button type="button">Elsewhere in the view</button>
                    <AskButton />
                </Body>
            </ShellContext.Provider>
        </Person>
    );
    const router = createMemoryRouter(
        [
            { path: '/', element },
            { path: '/spaces/:spaceId/pages/:pageId', element },
            { path: '/chats/:threadId', element },
        ],
        { initialEntries: [path] },
    );
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<RouterProvider router={router} />));
    return router;
}
const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
const button = () => document.querySelector<HTMLButtonElement>('[aria-label="Ask a socio"]')!;
/** The open panel: docked beside the view, or the phone's sheet. */
const dialog = () => document.querySelector<HTMLElement>('[data-slot="ask-dock"], [data-slot="sheet-content"]');
/** Picks `label` in the header's socio picker (Socio's Select). */
async function pickSocio(label: string) {
    const trigger = document.querySelector<HTMLElement>('[aria-label="Socio to ask"]')!;
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (item) => item.textContent === label,
    )!;
    await act(async () => {
        option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
        option.click();
    });
}
/** The socios the header's picker offers, opened and closed again. */
async function socioOptions() {
    const trigger = document.querySelector<HTMLElement>('[aria-label="Socio to ask"]')!;
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });
    const names = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((item) => item.textContent);
    await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    return names;
}
const key = (init: KeyboardEventInit) =>
    act(async () => {
        window.dispatchEvent(
            new KeyboardEvent('keydown', {
                bubbles: true,
                cancelable: true,
                ...init,
            }),
        );
    });

it('reads the screen’s item from the route, and ⌘J / Ctrl+J only', () => {
    expect(askContextOf({ spaceId: 's1', pageId: 'p1' })).toEqual({
        kind: 'page',
        id: 'p1',
        spaceId: 's1',
    });
    expect(askContextOf({ issueKey: 'CB-12' })).toEqual({
        kind: 'issue',
        id: 'CB-12',
    });
    expect(askContextOf({ datasetId: 'ds' })).toEqual({
        kind: 'dataset',
        id: 'ds',
    });
    expect(askContextOf({ scheduleId: 'sc' })).toEqual({
        kind: 'schedule',
        id: 'sc',
    });
    // A chat or a socio's page has no item of its own.
    expect(askContextOf({ threadId: 't1', dotId: 'd1' })).toEqual({
        kind: 'general',
        id: '',
    });
    const press = (init: KeyboardEventInit) => isAskShortcut(new KeyboardEvent('keydown', init));
    expect(press({ key: 'j', ctrlKey: true })).toBe(true);
    expect(press({ key: 'J', metaKey: true })).toBe(true);
    expect(press({ key: 'j' })).toBe(false);
    expect(press({ key: 'j', ctrlKey: true, shiftKey: true })).toBe(false);
    expect(press({ key: 'k', ctrlKey: true })).toBe(false);
});

it('opens beside a page with its context, the socios that may answer, and a focused box; the first message opens the conversation', async () => {
    await render('/spaces/s1/pages/p1');
    expect(dialog()).toBeNull();
    await act(async () => button().click());
    await settle();
    expect(dialog()).not.toBeNull();
    expect(dialog()!.textContent).toContain('Ask a socio');
    expect(document.querySelector('[data-slot="ask-context"]')!.textContent).toBe('About this page: Launch plan');
    expect(requests.find((request) => request.url.startsWith('/api/ask/'))).toMatchObject({
        method: 'GET',
        url: '/api/ask/conversation?kind=page&id=p1',
    });
    // Only socios that may use the page's Space, never archived ones, in the header's Select.
    const picker = document.querySelector<HTMLElement>('[aria-label="Socio to ask"]')!;
    expect(picker.closest('[data-slot="chat-header"]')).not.toBeNull();
    expect(picker.querySelector('[data-slot="select-value"]')!.textContent).toBe('Fulano');
    // Beside the view, not over it: no overlay, and the box has focus.
    expect(document.querySelector('[data-slot="sheet-overlay"]')).toBeNull();
    const box = document.querySelector<HTMLTextAreaElement>('#ask-prompt')!;
    expect(document.activeElement).toBe(box);

    await act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
        set.call(box, 'What is missing?');
        box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await settle();
    expect(requests.at(-1)).toEqual({
        method: 'POST',
        url: '/api/ask/conversation',
        body: { kind: 'page', id: 'p1', dotId: 'd1' },
    });
    const chat = document.querySelector<HTMLElement>('[data-testid="chat"]')!;
    expect(chat.dataset).toMatchObject({
        thread: 't1',
        dot: 'd1',
        prompt: 'What is missing?',
    });
    expect(refresh).toHaveBeenCalled();
});

it('shows the chat’s header controls before the first message, and starts the chat on the model picked there (CB-584 review)', async () => {
    await render('/spaces/s1/pages/p1');
    await act(async () => button().click());
    await settle();
    const actions = document.querySelector<HTMLElement>('[data-slot="chat-header-actions"]')!;
    expect(
        [...actions.querySelectorAll('button')].map((control) => [
            control.getAttribute('aria-label'),
            control.disabled,
        ]),
    ).toEqual([
        ['Model for this chat', false],
        ['Save conversation as page', true],
        ['Schedule a task in this conversation', true],
        ['Start voice call', true],
    ]);
    const trigger = actions.querySelector<HTMLElement>('[aria-label="Model for this chat"]')!;
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
        item.textContent?.startsWith('Model'),
    )!;
    await act(async () => {
        option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
        option.click();
    });
    const box = document.querySelector<HTMLTextAreaElement>('#ask-prompt')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'What is missing?');
        box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await settle();
    expect(requests.slice(-2)).toEqual([
        { method: 'POST', url: '/api/ask/conversation', body: { kind: 'page', id: 'p1', dotId: 'd1' } },
        { method: 'PATCH', url: '/api/conversations/t1', body: { inference: choice } },
    ]);
    expect(document.querySelector('[data-testid="chat"]')).not.toBeNull();
});

it('shows the conversation there is, remembers a picked socio, and toggles on the shortcut with focus back where it was', async () => {
    existing = thread;
    await render('/');
    const elsewhere = document.querySelector<HTMLButtonElement>('button')!;
    elsewhere.focus();
    await key({ key: 'j', ctrlKey: true });
    await settle();
    expect(dialog()).not.toBeNull();
    expect(document.querySelector('[data-slot="ask-context"]')!.textContent).toContain(
        'Nothing on this screen is shared',
    );
    expect(document.querySelector<HTMLElement>('[data-testid="chat"]')!.dataset.thread).toBe('t1');
    // Every socio the person may use, on a screen without a Space.
    expect(await socioOptions()).toEqual(['Fulano', 'Mingo (yours)', 'Elsewhere']);
    await pickSocio('Mingo (yours)');
    await settle();
    expect(requests).toContainEqual({
        method: 'PUT',
        url: '/api/ask/socio',
        body: { dotId: 'd2' },
    });
    expect(requests.at(-1)?.url).toBe('/api/ask/conversation?kind=general&id=&dotId=d2');
    // No conversation with that socio yet: the box to start one.
    expect(document.querySelector('[data-testid="chat"]')).toBeNull();
    expect(document.querySelector('#ask-prompt')).not.toBeNull();

    await key({ key: 'j', metaKey: true });
    await settle();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
});

it('leaves a conversation the main view shows to the view', async () => {
    existing = thread;
    await render('/chats/t1');
    await act(async () => button().click());
    await settle();
    expect(document.querySelector('[data-testid="chat"]')).toBeNull();
    expect(dialog()!.textContent).toContain('open in the main view');
});

it('is a modal bottom sheet on a phone', async () => {
    window.innerWidth = 390;
    await render('/spaces/s1/pages/p1');
    await act(async () => button().click());
    await settle();
    // Below the app's mobile width: the sheet, never the dock.
    expect(dialog()!.dataset.slot).toBe('sheet-content');
    expect(document.querySelector('[data-slot="ask-dock"]')).toBeNull();
    expect(document.querySelector('[data-slot="side-dock"]')!.children).toHaveLength(0);
    expect(dialog()!.className).toContain('rounded-t-2xl');
    expect(dialog()!.className).toContain('motion-reduce:animate-none!');
    expect(dialog()!.className).toContain('inset-x-0 bottom-0');
    expect(document.querySelector('[data-slot="sheet-overlay"]')).not.toBeNull();
    // Escape closes it.
    await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(dialog()).toBeNull();
});

it('offers no "Ask about this page" on a folder: it asks as on a screen with no item (CB-426)', async () => {
    await render('/spaces/s1/pages/f1');
    await act(async () => button().click());
    await settle();
    await settle();
    // The page's lookup says it is a folder; the panel then asks with no item.
    expect(requests.map((request) => request.url)).toEqual([
        '/api/ask/conversation?kind=page&id=f1',
        '/api/ask/conversation?kind=general&id=',
    ]);
    const box = document.querySelector<HTMLTextAreaElement>('#ask-prompt')!;
    expect(box.placeholder).toBe('Ask anything…');
    expect(document.querySelector('[data-slot="ask-context"]')!.textContent).toBe(
        'Nothing on this screen is shared. Ask anything.',
    );
    expect(dialog()!.textContent).not.toContain('this page');
});

/** What the open panel offers: the page it asks about, or none. */
const offered = () => ({
    placeholder: document.querySelector<HTMLTextAreaElement>('#ask-prompt')?.placeholder,
    context: document.querySelector('[data-slot="ask-context"]')?.textContent,
});
const PAGE_MODE = { placeholder: 'Ask about this page…', context: 'About this page: Launch plan' };
const FOLDER_MODE = { placeholder: 'Ask anything…', context: 'Nothing on this screen is shared. Ask anything.' };
const go = async (router: Awaited<ReturnType<typeof render>>, path: string) => {
    await act(async () => router.navigate(path));
    await settle();
    await settle();
};

it('follows a folder turned into a page and back, on coming back to it with the panel open (CB-426)', async () => {
    const router = await render('/spaces/s1/pages/f2');
    await act(async () => button().click());
    await settle();
    await settle();
    expect(offered()).toEqual(FOLDER_MODE);
    // Turned into a page elsewhere: away and back, the panel asks the server again.
    folders.delete('f2');
    await go(router, '/');
    await go(router, '/spaces/s1/pages/f2');
    expect(requests.at(-1)?.url).toBe('/api/ask/conversation?kind=page&id=f2');
    expect(offered()).toMatchObject({ placeholder: PAGE_MODE.placeholder });
    expect(offered().context).toContain('About this page');
    // And into a folder again.
    folders.add('f2');
    await go(router, '/');
    await go(router, '/spaces/s1/pages/f2');
    expect(offered()).toEqual(FOLDER_MODE);
    expect(requests.at(-1)?.url).toBe('/api/ask/conversation?kind=general&id=');
});

it('follows the shown page turning into a folder and back in place, with the panel open (CB-426)', async () => {
    folders.delete('p3');
    await render('/spaces/s1/pages/p3');
    await act(async () => button().click());
    await settle();
    act(() => reportPageFolder({ id: 'p3', revision: 1, folder: false }));
    await settle();
    expect(offered()).toEqual(PAGE_MODE);
    // The view shows it turned into a folder: folder mode, with no page lookup since.
    folders.add('p3');
    const before = requests.length;
    act(() => reportPageFolder({ id: 'p3', revision: 2, folder: true }));
    await settle();
    expect(offered()).toEqual(FOLDER_MODE);
    expect(requests.slice(before).map((request) => request.url)).toEqual(['/api/ask/conversation?kind=general&id=']);
    // An older report changes nothing.
    act(() => reportPageFolder({ id: 'p3', revision: 1, folder: false }));
    await settle();
    expect(offered()).toEqual(FOLDER_MODE);
    // Back into a page: the page lookup again, and page mode.
    folders.delete('p3');
    act(() => reportPageFolder({ id: 'p3', revision: 3, folder: false }));
    await settle();
    expect(requests.at(-1)?.url).toBe('/api/ask/conversation?kind=page&id=p3');
    expect(offered()).toEqual(PAGE_MODE);
});

const ask = async (opening?: Parameters<typeof openAsk>[0]) => {
    await act(async () => openAsk(opening));
    await settle();
    await settle();
};

it('opens with a draft filled in and not sent, and with no arguments as before', async () => {
    await render('/');
    await ask({ draft: 'Build me a dashboard: ' });
    expect(dialog()).not.toBeNull();
    const box = document.querySelector<HTMLTextAreaElement>('#ask-prompt')!;
    expect(box.value).toBe('Build me a dashboard: ');
    expect(document.activeElement).toBe(box);
    // Nothing went: no conversation was opened, no message sent.
    expect(requests.filter((request) => request.method !== 'GET')).toEqual([]);
    expect(document.querySelector('[data-testid="chat"]')).toBeNull();
    // Asked again, the box keeps what it holds and doesn't repeat the request.
    await ask({ draft: 'Build me a dashboard: ' });
    expect(box.value).toBe('Build me a dashboard: ');
    // Closed and opened with no arguments: the screen's own context, the box as it was.
    await key({ key: 'j', ctrlKey: true });
    await settle();
    expect(dialog()).toBeNull();
    await ask();
    expect(requests.at(-1)?.url).toBe('/api/ask/conversation?kind=general&id=');
});

it('asks about the dataset an opening names instead of the screen’s item, for that opening only', async () => {
    await render('/spaces/s1/pages/p1');
    await ask({ draft: 'Build me a dashboard of Orders: ', context: { kind: 'dataset', id: 'ds1' } });
    expect(requests.at(-1)).toMatchObject({ method: 'GET', url: '/api/ask/conversation?kind=dataset&id=ds1' });
    expect(document.querySelector('[data-slot="ask-context"]')!.textContent).toBe('About this dataset: Orders');
    const box = document.querySelector<HTMLTextAreaElement>('#ask-prompt')!;
    expect(box.value).toBe('Build me a dashboard of Orders: ');
    // Sending starts the conversation about that dataset.
    await act(async () => {
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await settle();
    expect(requests.at(-1)).toEqual({
        method: 'POST',
        url: '/api/ask/conversation',
        body: { kind: 'dataset', id: 'ds1', dotId: 'd1' },
    });
    // Closed, the next opening is about the page on screen again.
    await key({ key: 'j', ctrlKey: true });
    await settle();
    await act(async () => button().click());
    await settle();
    expect(requests.at(-1)?.url).toBe('/api/ask/conversation?kind=page&id=p1');
});

it('puts the draft in the conversation’s own box when there is one, unsent', async () => {
    existing = thread;
    await render('/');
    await ask({ draft: 'Build me a dashboard: ' });
    expect(document.querySelector<HTMLElement>('[data-testid="chat"]')!.dataset).toMatchObject({
        thread: 't1',
        prompt: '',
    });
    expect(readDraft('alice', chatDraft('t1')).text).toBe('Build me a dashboard: ');
    expect(requests.filter((request) => request.method !== 'GET')).toEqual([]);
});

it('uses an opening’s draft once: sent, it leaves no draft behind, after a rerender or closing and reopening', async () => {
    await render('/');
    await ask({ draft: 'Build me a dashboard: ' });
    const box = document.querySelector<HTMLTextAreaElement>('#ask-prompt')!;
    expect(box.value).toBe('Build me a dashboard: ');
    await act(async () => {
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await settle();
    expect(requests.filter((request) => request.method === 'POST')).toHaveLength(1);
    // The message went to the conversation once; no box or saved draft holds it.
    const chat = () => document.querySelector<HTMLElement>('[data-testid="chat"]');
    expect(chat()!.dataset.prompt).toBe('Build me a dashboard:');
    expect(document.querySelector('#ask-prompt')).toBeNull();
    expect(readDraft('alice', chatDraft('t1')).text).toBe('');
    // The server has the conversation now.
    existing = thread;
    await settle();
    await settle();
    expect(readDraft('alice', chatDraft('t1')).text).toBe('');
    // Closed and opened again with the shortcut (no new opening): no draft comes back.
    await key({ key: 'j', ctrlKey: true });
    await settle();
    expect(dialog()).toBeNull();
    await key({ key: 'j', ctrlKey: true });
    await settle();
    await settle();
    expect(chat()!.dataset).toMatchObject({ thread: 't1', prompt: '' });
    expect(readDraft('alice', chatDraft('t1')).text).toBe('');
    expect(requests.filter((request) => request.method === 'POST')).toHaveLength(1);
});

it('docks beside the view at desktop width: the view narrows for it, with no overlay or backdrop, and a click in the view keeps it open (CB-584)', async () => {
    await render('/spaces/s1/pages/p1');
    expect(document.querySelector('[data-slot="side-dock"]')!.children).toHaveLength(0);
    await act(async () => button().click());
    await settle();
    const panel = dialog()!;
    expect(panel.dataset.slot).toBe('ask-dock');
    // In the side dock, after the view: a flex sibling with its own width, so the view (min-w-0, flex-1) narrows.
    const dock = document.querySelector<HTMLElement>('[data-slot="side-dock"]')!;
    expect(panel.parentElement).toBe(dock);
    const view = document.querySelector<HTMLElement>('[data-view-canvas]')!;
    expect(view.nextElementSibling).toBe(dock);
    expect(view.contains(panel)).toBe(false);
    expect(panel.style.width).toBe(`${ASK_MIN_WIDTH}px`);
    expect(panel.className).toContain('shrink-0');
    expect(panel.getAttribute('role')).toBeNull();
    expect(panel.getAttribute('aria-modal')).toBeNull();
    expect(document.querySelector('[data-slot="sheet-overlay"], [data-slot="sheet-content"]')).toBeNull();
    // Working in the view leaves it open.
    const elsewhere = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Elsewhere in the view')!;
    await act(async () => {
        elsewhere.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        elsewhere.click();
    });
    await settle();
    expect(dialog()).toBe(panel);
    // Escape inside it closes it.
    await act(async () => {
        document
            .querySelector('#ask-prompt')!
            .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(dialog()).toBeNull();
});

it('resizes from its inner edge between its first width and half the window, and remembers it per person (CB-584)', async () => {
    window.innerWidth = 1440;
    await render('/');
    await act(async () => button().click());
    await settle();
    const handle = () => document.querySelector<HTMLElement>('[role="separator"][aria-label="Resize Ask a socio"]')!;
    const width = () => dialog()!.style.width;
    expect(handle().getAttribute('aria-orientation')).toBe('vertical');
    expect(handle().getAttribute('aria-valuemin')).toBe('440');
    expect(handle().getAttribute('aria-valuemax')).toBe('720');
    expect(handle().getAttribute('aria-valuenow')).toBe('440');
    expect(handle().tabIndex).toBe(0);
    const press = (key: string, shiftKey = false) =>
        act(async () => handle().dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true })));
    // The handle is on the left edge: ← widens, → narrows, never past either end.
    await press('ArrowLeft');
    expect(width()).toBe('456px');
    await press('ArrowLeft', true);
    expect(width()).toBe('520px');
    await press('ArrowRight', true);
    await press('ArrowRight', true);
    expect(width()).toBe('440px');
    expect(handle().getAttribute('aria-valuenow')).toBe('440');
    await press('End');
    expect(width()).toBe('720px');
    await press('ArrowLeft');
    expect(width()).toBe('720px');
    // Dragged by pointer, clamped too.
    await act(async () => {
        handle().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 700 }));
        handle().dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 900 }));
        handle().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 900 }));
    });
    expect(width()).toBe('520px');
    expect(localStorage.getItem(askWidthKey('alice'))).toBe('520');
    await act(async () => {
        handle().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 900 }));
        handle().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 0 }));
    });
    expect(width()).toBe('720px');
    // Closed and opened again: the width the person gave it.
    await press('Home');
    await press('ArrowLeft', true);
    await key({ key: 'j', ctrlKey: true });
    await settle();
    await key({ key: 'j', ctrlKey: true });
    await settle();
    expect(width()).toBe('504px');
    // A narrower window: never more than half of it, never less than the first width.
    act(() => {
        window.innerWidth = 900;
        window.dispatchEvent(new Event('resize'));
    });
    expect(width()).toBe('450px');
    act(() => {
        window.innerWidth = 800;
        window.dispatchEvent(new Event('resize'));
    });
    expect(width()).toBe('440px');
    localStorage.removeItem(askWidthKey('alice'));
});

it('has one compact header with the socio picker, the context and Close, no “Here with you” block, and the full composer before the first message (CB-584)', async () => {
    await render('/spaces/s1/pages/p1');
    await act(async () => button().click());
    await settle();
    const headers = dialog()!.querySelectorAll('[data-slot="chat-header"]');
    expect(headers).toHaveLength(1);
    const header = headers[0]!;
    expect(header.querySelector('[aria-label="Socio to ask"]')!.getAttribute('role')).toBe('combobox');
    expect(header.querySelector('select')).toBeNull();
    expect(header.querySelector('[data-slot="ask-context"]')!.textContent).toBe('About this page: Launch plan');
    expect(header.querySelector('[aria-label="Close Ask a socio"]')).not.toBeNull();
    expect(dialog()!.textContent).not.toContain('Here with you');
    // The chat's composer, with its tools, before any conversation exists.
    const composer = dialog()!.querySelector<HTMLElement>('[data-slot="chat-composer"]')!;
    expect(composer.contains(document.querySelector('#ask-prompt'))).toBe(true);
    const tools = [...composer.querySelectorAll('[data-slot="composer-tools"] button')].map((b) =>
        b.getAttribute('aria-label'),
    );
    expect(tools).toEqual(expect.arrayContaining(['Add source page link', 'Attach files']));
    expect(composer.querySelector('[data-slot="composer-send"] button')!.getAttribute('aria-label')).toBe(
        'Send to Fulano',
    );
    // Its focus ring is the rounded box's; the text box draws none (CB-595).
    expect(composer.className).toContain('rounded-2xl');
    expect(composer.className).toContain('has-[textarea:focus-visible]:ring-[3px]');
    expect(document.querySelector('#ask-prompt')!.className).toContain('focus-visible:outline-none');
});

it('keeps the draft, the model, the source link and a first message on its way when the window crosses the phone width, both ways (review of #410)', async () => {
    await render('/spaces/s1/pages/p1');
    await act(async () => button().click());
    await settle();
    expect(dialog()!.dataset.slot).toBe('ask-dock');
    const box = document.querySelector<HTMLTextAreaElement>('#ask-prompt')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'What is missing?');
        box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // A source link, and a model picked before the first message.
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Add source page link"]')!.click());
    const link = document.querySelector<HTMLInputElement>('[data-slot="source-input"] input')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(link, 'https://example.com/a');
        link.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const trigger = document.querySelector<HTMLElement>('[aria-label="Model for this chat"]')!;
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
        item.textContent?.startsWith('Model'),
    )!;
    await act(async () => {
        option.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
        option.click();
    });
    const model = () => document.querySelector('[data-slot="model-picker-label"]')!.textContent;
    const picked = model();

    // To a phone: the sheet holds the same panel, nothing lost.
    await act(async () => widthTo(390));
    await settle();
    expect(dialog()!.dataset.slot).toBe('sheet-content');
    expect(document.querySelector('#ask-prompt')).toBe(box);
    expect(box.value).toBe('What is missing?');
    expect(document.querySelector<HTMLInputElement>('[data-slot="source-input"] input')!.value).toBe(
        'https://example.com/a',
    );
    expect(model()).toBe(picked);

    // And back: docked again, still the same.
    await act(async () => widthTo(1280));
    await settle();
    expect(dialog()!.dataset.slot).toBe('ask-dock');
    expect(document.querySelector('#ask-prompt')).toBe(box);
    expect(box.value).toBe('What is missing?');
    expect(model()).toBe(picked);

    // Sent docked, the first message waits for the chat; a rotation keeps it on its way.
    await act(async () => {
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await settle();
    const chat = document.querySelector<HTMLElement>('[data-testid="chat"]')!;
    expect(chat.dataset.prompt).toBe('From https://example.com/a:\n\nWhat is missing?');
    await act(async () => widthTo(390));
    await settle();
    expect(document.querySelector('[data-testid="chat"]')).toBe(chat);
    expect(chat.dataset.prompt).toBe('From https://example.com/a:\n\nWhat is missing?');
    await act(async () => widthTo(1280));
    await settle();
    expect(document.querySelector('[data-testid="chat"]')).toBe(chat);
    expect(requests.filter((request) => request.method === 'POST')).toHaveLength(1);
});

it('closes the dock on Escape from the view beside it, focus back where it was, but not an Escape a list over the page takes (review of #410)', async () => {
    await render('/spaces/s1/pages/p1');
    const before = button();
    before.focus();
    await act(async () => before.click());
    await settle();
    expect(dialog()).not.toBeNull();
    // An open list takes its Escape: the panel stays.
    await pickerOpen();
    await act(async () => {
        document.activeElement!.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
    });
    await settle();
    expect(dialog()).not.toBeNull();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    // The person works in the page, then presses Escape there.
    const elsewhere = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
        (item) => item.textContent === 'Elsewhere in the view',
    )!;
    elsewhere.focus();
    await act(async () => {
        elsewhere.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(button());
});
/** Opens the header's socio picker. */
async function pickerOpen() {
    const trigger = document.querySelector<HTMLElement>('[aria-label="Socio to ask"]')!;
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
}

it('takes the width the person signed in gave it when the account changes under the open panel (review of #410)', async () => {
    localStorage.setItem(askWidthKey('alice'), '500');
    localStorage.setItem(askWidthKey('bob'), '600');
    try {
        await render('/spaces/s1/pages/p1');
        await act(async () => button().click());
        await settle();
        const width = () => document.querySelector<HTMLElement>('[data-slot="ask-dock"]')!.style.width;
        expect(width()).toBe('500px');
        await act(async () => switchUser('bob'));
        await settle();
        expect(width()).toBe('600px');
        await act(async () => switchUser('alice'));
        await settle();
        expect(width()).toBe('500px');
    } finally {
        localStorage.removeItem(askWidthKey('alice'));
        localStorage.removeItem(askWidthKey('bob'));
    }
});

/** Holds back a namespace's en-US words for a test, as a cold load does. */
async function withoutWords(namespace: string, run: (arrive: () => Promise<void>) => Promise<void>) {
    const i18n = getI18n();
    const words = i18n.getResourceBundle('en-US', namespace) as Record<string, unknown>;
    i18n.removeResourceBundle('en-US', namespace);
    try {
        await run(async () => {
            await act(async () => {
                i18n.addResourceBundle('en-US', namespace, words);
                i18n.emit('loaded', { 'en-US': [namespace] });
            });
            await settle();
        });
    } finally {
        if (!i18n.hasResourceBundle('en-US', namespace)) {
            i18n.addResourceBundle('en-US', namespace, words);
        }
    }
}
/** Every name and text in the panel that reads like a dictionary key. */
const rawKeys = () =>
    [...dialog()!.querySelectorAll<HTMLElement>('*')]
        .flatMap((element) => [element.getAttribute('aria-label'), element.getAttribute('title'), element.textContent])
        .filter((text): text is string => !!text && /\b(source|attachments|dictation|send|tools)\.[a-z-]+/.test(text));

it('shows the starter box with no raw keys while the composer’s words are on their way, then its tools (review of #410)', async () => {
    await withoutWords('chat.composer', async (arrive) => {
        await render('/spaces/s1/pages/p1');
        await act(async () => button().click());
        await settle();
        const box = document.querySelector<HTMLTextAreaElement>('#ask-prompt')!;
        expect(box).not.toBeNull();
        expect(document.activeElement).toBe(box);
        expect(document.querySelector('[data-slot="composer-tools"]')).toBeNull();
        expect(rawKeys()).toEqual([]);
        await arrive();
        expect(document.querySelector('[aria-label="Add source page link"]')).not.toBeNull();
        expect(document.querySelector('#ask-prompt')).toBe(box);
        expect(rawKeys()).toEqual([]);
    });
});

it('keeps the starter box usable with no raw keys when the composer’s words fail to load (review of #410)', async () => {
    await withoutWords('chat.composer', async () => {
        await render('/spaces/s1/pages/p1');
        await act(async () => button().click());
        await settle();
        await act(async () => {
            getI18n().emit('failedLoading', 'en-US', 'chat.composer', 'offline');
        });
        await settle();
        expect(document.querySelector('[data-slot="composer-tools"]')).toBeNull();
        expect(rawKeys()).toEqual([]);
        const box = document.querySelector<HTMLTextAreaElement>('#ask-prompt')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Still asks');
            box.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => {
            box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        await settle();
        expect(document.querySelector<HTMLElement>('[data-testid="chat"]')!.dataset.prompt).toBe('Still asks');
    });
});

it('keeps the focus in the box across the phone width, both ways, and gives it back to the opener on closing (review of #410, round 2)', async () => {
    const box = () => document.querySelector<HTMLTextAreaElement>('#ask-prompt');
    const close = async () => {
        await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close Ask a socio"]')!.click());
        await settle();
        await settle();
    };
    for (const [start, other] of [
        [1280, 390],
        [390, 1280],
    ] as const) {
        window.innerWidth = start;
        await render('/spaces/s1/pages/p1');
        button().focus();
        await act(async () => button().click());
        await settle();
        expect(document.activeElement).toBe(box());
        // Across and back: the box keeps the focus each time; the sheet's going takes nothing.
        await act(async () => widthTo(other));
        await settle();
        await settle();
        expect(document.activeElement).toBe(box());
        await act(async () => widthTo(start));
        await settle();
        await settle();
        expect(document.activeElement).toBe(box());
        await close();
        expect(dialog()).toBeNull();
        expect(document.activeElement).toBe(button());
        act(() => root?.unmount());
        document.body.replaceChildren();
    }
});

it('keeps the skip link’s target on the page’s area, not the docked panel, while the panel is open (CB-483 with CB-584)', async () => {
    // The shell gives the target to the view's canvas; the dock is its sibling.
    const shell = readFileSync(join(import.meta.dirname, '../src/shell/AppShell.tsx'), 'utf8');
    expect(shell).toMatch(/id=\{WORKSPACE_CONTENT_ID\}\s+tabIndex=\{-1\}\s+className="[^"]*"\s+data-view-canvas/);
    expect(shell.indexOf('data-slot="side-dock"')).toBeGreaterThan(shell.indexOf('id={WORKSPACE_CONTENT_ID}'));
    await render('/spaces/s1/pages/p1');
    await act(async () => button().click());
    await settle();
    expect(dialog()!.dataset.slot).toBe('ask-dock');
    const target = document.getElementById(WORKSPACE_CONTENT_ID)!;
    expect(target.contains(dialog())).toBe(false);
    // Followed with the panel open: the focus goes to the page, the panel stays.
    const link = document.querySelector<HTMLAnchorElement>('[data-slot="skip-to-content"]')!;
    await act(async () => void link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(target);
    expect(dialog()).not.toBeNull();
});

it('asks again on each opening: its socio, and the conversation there is now (socio-196)', async () => {
    const home = { context: { kind: 'home' as const, id: '' }, dotId: 'd1' };
    const chat = () => document.querySelector<HTMLElement>('[data-testid="chat"]')?.dataset;
    existing = thread;
    await render('/');
    await ask(home);
    expect(chat()?.thread).toBe('t1');
    // A socio picked here gives way to the one the next opening names.
    await pickSocio('Mingo (yours)');
    await settle();
    expect(chat()).toBeUndefined();
    await ask(home);
    expect(chat()).toMatchObject({ dot: 'd1', thread: 't1' });
    // One started here is kept only until an opening reads what there is now.
    existing = null;
    await ask(home);
    const box = document.querySelector<HTMLTextAreaElement>('#ask-prompt')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'hello');
        box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await settle();
    expect(chat()?.thread).toBe('t1');
    existing = { ...thread, id: 't2' };
    await ask(home);
    expect(chat()?.thread).toBe('t2');
});

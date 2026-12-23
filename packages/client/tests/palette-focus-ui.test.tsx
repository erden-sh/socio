// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Conversation, State, WorkspaceState } from '@socio/shared/types';

import { createTestRouter } from './helpers/app-router';

// CB-484: closing Search Socio gives the keyboard focus back to what
// opened it (⌘K's element, the sidebar's Search, the header's ⋯), and a
// result that goes to another page gives it to that page's <main>.
vi.mock('@copilotkit/react-core/v2', () => ({
    CopilotKitProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../src/modules/chat/ClientChat', () => ({
    ClientChat: () => <div data-slot="live-chat-stand-in" />,
}));

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let conversations: Conversation[] = [];
const workspace = (): WorkspaceState => ({
    user: { id: 'alice', name: 'Alice', role: 'admin' },
    spaces: [{ id: 's1', name: 'Everyday', description: '', createdAt: 1 }],
    dots: [
        {
            id: 'd1',
            spaceId: 's1',
            spaceIds: ['s1'],
            name: 'Socio',
            instructions: 'Socio helps.',
            researchAllowed: false,
            memoryAllowed: false,
            createdAt: 1,
        },
    ],
    conversations,
    setup: { model: true, voice: false, telegram: 'not_configured', missing: [] },
    calls: [],
});
const state: State = {
    settings: { name: 'Brain', paused: false, researchAllowed: false, memoryAllowed: true },
    tasks: [],
    memories: [],
    mode: 'live',
    configured: true,
};

// New chat's request waits for the test to let it answer.
let created: Promise<void> = Promise.resolve();
const respond = async (url: URL, init?: RequestInit): Promise<[number, unknown]> => {
    const path = url.pathname;
    if (path === '/api/conversations' && init?.method === 'POST') {
        await created;
        const next: Conversation = { id: 'c2', dotId: 'd1', ownerId: 'alice', title: 'New chat', createdAt: 2 };
        conversations = [...conversations, next];
        return [200, next];
    }
    if (path === '/api/state') {
        return [200, state];
    }
    if (path === '/api/workspace') {
        return [200, workspace()];
    }
    if (path === '/api/issues') {
        return [200, { issues: [], users: {} }];
    }
    if (path === '/api/issues/titles' || path === '/api/pages/titles') {
        return [200, []];
    }
    if (path.startsWith('/api/learning/')) {
        return [200, []];
    }
    const transcript = path.match(/^\/api\/conversations\/([^/]+)\/transcript$/);
    if (transcript) {
        return [200, { conversation: conversations.find((c) => c.id === transcript[1]), messages: [] }];
    }
    return [404, { error: 'Not found.' }];
};

let root: Root;
let host: HTMLElement;
let router: ReturnType<typeof createTestRouter>;
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    conversations = [{ id: 'c1', dotId: 'd1', ownerId: 'alice', title: 'Garden plan', createdAt: 1 }];
    created = Promise.resolve();
    // jsdom has none; the palette's list scrolls its active row into view.
    Element.prototype.scrollIntoView ??= () => {};
    window.matchMedia = (query: string) =>
        ({
            matches: false,
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
        }) as unknown as MediaQueryList;
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    );
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const [status, body] = await respond(new URL(input, 'http://app.test'), init);
        return Response.json(body, { status });
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function until(check: () => boolean, what: string) {
    for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.activeElement?.outerHTML.slice(0, 200)}`);
}
async function open(path: string) {
    router = createTestRouter(path);
    act(() => root.render(<RouterProvider router={router} />));
    await until(() => !!host.querySelector('[data-slot="app-header"]'), 'shell');
}
const input = () => document.querySelector<HTMLInputElement>('input[aria-label="Search Socio"]');
const opened = () => until(() => !!input() && document.activeElement === input(), 'the palette, focused');
const closed = () => until(() => !input(), 'the palette closed');
const key = (target: EventTarget, init: KeyboardEventInit) =>
    act(() => {
        target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    });
const header = () => host.querySelector<HTMLElement>('[data-slot="app-header"]')!;
const search = () => host.querySelector<HTMLButtonElement>('[data-sidebar="menu-button"][aria-label="Search"]')!;
const computer = () => header().querySelector<HTMLButtonElement>('[aria-label="Show computer"]')!;
const more = () => header().querySelector<HTMLButtonElement>('[data-part="header-overflow-button"]')!;
async function type(value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
        setter.call(input(), value);
        input()!.dispatchEvent(new Event('input', { bubbles: true }));
    });
}
async function pick(label: string) {
    await type(label);
    const option = () =>
        [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find((element) =>
            element.textContent?.includes(label),
        );
    await until(() => !!option(), label);
    key(input()!, { key: 'Enter' });
}
/** A click outside: Radix closes a modal dialog on the pointer going down outside it. */
async function clickOutside() {
    // Radix listens for it from a moment after the dialog opened.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const overlay = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]')!;
    act(() => {
        overlay.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        overlay.click();
    });
}

it('gives the focus back to what had it when ⌘K opened the palette, on Escape', async () => {
    await open('/chats/c1');
    await until(() => !!computer(), 'the computer button');
    act(() => computer().focus());
    key(computer(), { key: 'k', ctrlKey: true });
    await opened();
    key(input()!, { key: 'Escape' });
    await closed();
    await until(() => document.activeElement === computer(), 'the focus on the computer button');
});

it('gives the focus back to the sidebar’s Search on a click outside', async () => {
    await open('/chats/c1');
    await until(() => !!search(), 'Search');
    act(() => search().focus());
    act(() => search().click());
    await opened();
    await clickOutside();
    await closed();
    await until(() => document.activeElement === search(), 'the focus on Search');
});

it('gives the focus back to ⋯ when a result stays on the page', async () => {
    await open('/chats/c1');
    await until(() => !!more(), 'the ⋯ button');
    act(() => more().focus());
    key(more(), { key: 'Enter' });
    await until(() => !!document.querySelector('[data-slot="header-overflow-menu"]'), 'the ⋯ menu');
    const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent?.trim() === 'Search',
    )!;
    act(() => entry.focus());
    key(entry, { key: 'Enter' });
    await opened();
    await pick('Theme: Dark');
    await closed();
    await until(() => document.activeElement === more(), 'the focus on ⋯');
    expect(router.state.location.pathname).toBe('/chats/c1');
});

it('gives the focus to the new page’s main region when a result goes elsewhere', async () => {
    await open('/chats/c1');
    await until(() => !!search(), 'Search');
    act(() => search().focus());
    act(() => search().click());
    await opened();
    await pick('Go to Issues');
    await until(() => router.state.location.pathname === '/issues', 'Issues');
    await closed();
    const main = () => host.querySelector('[data-view-canvas] main');
    await until(() => !!main() && document.activeElement === main(), 'the focus on Issues’ main');
    // Focusable from the palette only, never a Tab stop.
    expect(main()!.getAttribute('tabindex')).toBe('-1');
});

it('gives the focus to the new page’s landmark when a result goes there after a server call', async () => {
    let answer = () => {};
    created = new Promise((resolve) => (answer = resolve));
    await open('/chats/c1');
    await until(() => !!search(), 'Search');
    act(() => search().focus());
    act(() => search().click());
    await opened();
    // New chat creates the chat first and goes to it once the server answers.
    await pick('New chat');
    await closed();
    await until(() => document.activeElement === search(), 'the focus back on Search meanwhile');
    expect(router.state.location.pathname).toBe('/chats/c1');
    await act(async () => answer());
    await until(() => router.state.location.pathname === '/chats/c2', 'the new chat');
    // A chat has no <main> of its own: the view region takes it.
    const view = () => host.querySelector('[data-view-canvas]');
    await until(() => !!view() && document.activeElement === view(), 'the focus on the new chat’s view');
});

it('gives the focus to the page’s main region when what opened it has gone', async () => {
    await open('/chats/c1');
    await until(() => !!search(), 'Search');
    // A stand-in for Search in the phone's sidebar sheet, which closes as the palette opens.
    const gone = document.createElement('button');
    host.append(gone);
    act(() => gone.focus());
    key(gone, { key: 'k', ctrlKey: true });
    await opened();
    gone.remove();
    key(input()!, { key: 'Escape' });
    await closed();
    const main = () => host.querySelector('[data-view-canvas] main') ?? host.querySelector('[data-view-canvas]');
    await until(() => document.activeElement === main(), 'the focus on the view');
});

it('gives the focus to the page’s main region when Search was in the phone’s sidebar, still closing', async () => {
    window.innerWidth = 390;
    // The sheet's exit animation, held until the test ends it: jsdom runs none, so Radix would unmount it at once.
    const sheet = () => document.querySelector<HTMLElement>('[data-slot="sidebar"][data-mobile="true"]');
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
        const styles = computed(element, pseudo);
        if (element !== sheet()) {
            return styles;
        }
        return new Proxy(styles, {
            get: (target, name) =>
                name === 'animationName'
                    ? element.getAttribute('data-state') === 'closed'
                        ? 'exit'
                        : 'none'
                    : Reflect.get(target, name),
        });
    });
    vi.stubGlobal('CSS', { ...globalThis.CSS, escape: (value: string) => value });
    try {
        await open('/chats/c1');
        const trigger = () => header().querySelector<HTMLButtonElement>('[data-sidebar="trigger"]')!;
        await until(() => !!trigger(), 'the sidebar button');
        act(() => trigger().click());
        await until(() => !!sheet()?.querySelector('[aria-label="Search"]'), 'the sidebar sheet');
        const button = sheet()!.querySelector<HTMLButtonElement>('[aria-label="Search"]')!;
        act(() => button.focus());
        act(() => button.click());
        await opened();
        // Dismissed while the sheet is still on its way out: Search is there, but going.
        expect(sheet()?.getAttribute('data-state')).toBe('closed');
        key(input()!, { key: 'Escape' });
        await closed();
        const main = () => host.querySelector('[data-view-canvas] main') ?? host.querySelector('[data-view-canvas]');
        await until(() => document.activeElement === main(), 'the focus on the view');
        act(() => {
            const end = new Event('animationend');
            Object.assign(end, { animationName: 'exit' });
            sheet()!.dispatchEvent(end);
        });
        await until(() => !sheet(), 'the sheet gone');
        expect(document.activeElement).toBe(main());
    } finally {
        window.innerWidth = 1024;
    }
});

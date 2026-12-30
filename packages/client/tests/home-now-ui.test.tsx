// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    defaultHomeLayout,
    homeLayoutSaveSchema,
    type HomeLayout,
    type StoredHomeLayout,
} from '@socio/shared/home/layout';
import type { State, WorkspaceState } from '@socio/shared/types';

import { isAskShortcut, OPEN_ASK } from '../src/modules/ask/ask-context';

import { createTestRouter } from './helpers/app-router';

// The new Home (socio-196) as the shell mounts it with `home-now` on.
vi.mock('@copilotkit/react-core/v2', () => ({
    CopilotKitProvider: ({ children }: { children: unknown }) => children,
    useRenderTool: () => {},
}));

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const settings = {
    name: 'Brain',
    paused: false,
    researchAllowed: false,
    memoryAllowed: true,
    rooms: { enabled: true },
};
const state = { settings, tasks: [], memories: [], mode: 'live', configured: true } as unknown as State;
const workspace: WorkspaceState = {
    user: { id: 'cam', name: 'Cam', role: 'member' },
    spaces: [],
    dots: [
        {
            id: 'd1',
            spaceId: 's1',
            spaceIds: ['s1'],
            name: 'Sebas',
            instructions: '',
            researchAllowed: false,
            memoryAllowed: false,
            createdAt: 1,
        },
    ],
    conversations: [],
    archived: [],
    setup: { model: true, voice: false, telegram: 'not_configured', missing: [] },
    calls: [],
    flags: { on: ['home-now'] } as unknown as WorkspaceState['flags'],
};

let invites: unknown[] = [];
/** What the server has saved. */
let stored: StoredHomeLayout | undefined;
let saves: { expectedRevision: number; layout: HomeLayout | null }[] = [];
/** How the next saves are refused, in turn. */
let refusals: { status: number; code?: string }[] = [];
/** A run's events, as the server streams them. */
let events: unknown[] = [];
/** Home's conversation, once there is one, and what was said in it. */
let homeChat: { id: string } | null = null;
let said: { id: string; role: string; content: string }[] = [];
let runs: { threadId: string; messages: unknown[] }[] = [];

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
async function server(input: string, init?: RequestInit) {
    const path = new URL(input, 'http://app.test').pathname;
    const sent = init?.body ? JSON.parse(init.body as string) : undefined;
    if (path === '/api/home/layout') {
        saves.push(sent);
        const refusal = refusals.shift();
        if (refusal) {
            return json({ error: 'Refused.', code: refusal.code }, refusal.status);
        }
        if (!homeLayoutSaveSchema.safeParse(sent).success) {
            return json({ error: 'Invalid.', code: 'workspace.home_layout_invalid' }, 400);
        }
        if (sent.expectedRevision !== (stored?.revision ?? 0)) {
            return json({ error: 'Stale.', code: 'workspace.home_layout_conflict' }, 409);
        }
        stored = { revision: sent.expectedRevision + 1, layout: sent.layout };
        workspace.preferences = { dictation: null, home: stored };
        return json(stored);
    }
    if (path === '/api/preferences') {
        return json({ dictation: null, home: stored });
    }
    if (path === '/api/ask/conversation') {
        if (sent && (sent.fresh || !homeChat)) {
            homeChat = { id: sent.fresh ? 'fresh' : 'say' };
            said = sent.fresh ? [] : said;
        }
        return json({
            context: { kind: 'home', id: '' },
            dotId: 'd1',
            conversation: homeChat && { ...homeChat, dotId: 'd1', ownerId: 'cam', title: 'Home', createdAt: 1 },
        });
    }
    if (path === `/api/conversations/${homeChat?.id}/transcript`) {
        return json({ messages: said });
    }
    if (path === '/api/copilotkit/agent/d1/run') {
        runs.push(sent);
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
    }
    const answers: Record<string, unknown> = {
        '/api/state': state,
        '/api/workspace': workspace,
        '/api/approvals': { pending: [] },
        '/api/issues': { issues: [], users: {} },
        '/api/runs/latest': {},
        '/api/pages/recent': [],
        '/api/rooms/invites': invites,
        '/api/releases': { current: '0.7.0', releases: [] },
        '/api/releases/seen': { lastSeen: '0.7.0' },
    };
    return path in answers ? json(answers[path]) : json({ error: 'Not found.' }, 404);
}

let root: Root;
let host: HTMLElement;
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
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
            constructor(private readonly callback: (entries: unknown[]) => void) {}
            observe() {
                this.callback([]);
            }
            unobserve() {}
            disconnect() {}
        },
    );
    // jsdom lays nothing out; the blocks are drawn once the page has a width.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    vi.stubGlobal('fetch', server);
    Element.prototype.scrollIntoView = () => {};
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    invites = [];
    stored = undefined;
    saves = [];
    refusals = [];
    events = [];
    homeChat = null;
    said = [];
    runs = [];
    workspace.conversations = [];
    delete workspace.preferences;
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function until(check: () => boolean, what: string) {
    for (const deadline = Date.now() + 15_000; Date.now() < deadline;) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}
const find = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T & HTMLElement>(selector);
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
async function press(selector: string) {
    await until(() => !!find(selector), selector);
    await act(async () => find(selector)!.click());
}
async function openHome() {
    act(() => root.render(<RouterProvider router={createTestRouter('/')} />));
    await until(() => !!find('[data-variant="now"] [data-block]'), 'Home');
}
/** Home, with Edit pressed. */
async function editHome() {
    await openHome();
    await press('[data-action="edit"]');
}
const blocks = () => all('[data-block]').map((element) => element.dataset.type);
const chatted = () => {
    workspace.conversations = [{ id: 'c', dotId: 'd1', ownerId: 'cam', title: 'Old', createdAt: 1 }];
};
function saved(layout: HomeLayout) {
    stored = { revision: 1, layout };
    workspace.preferences = { dictation: null, home: stored };
}
const only = (widgets: HomeLayout['widgets']): HomeLayout => ({
    version: 1,
    mode: 'boxed',
    widgets,
    boxed: widgets.map(({ id }) => ({ id, span: 12 })),
    canvas: null,
});

it('is the launcher it was where the flag is off', async () => {
    const { flags } = workspace;
    workspace.flags = { on: [] } as unknown as WorkspaceState['flags'];
    act(() => root.render(<RouterProvider router={createTestRouter('/')} />));
    await until(() => !!find('[data-slot="home-glance"]'), 'the launcher');
    workspace.flags = flags;
    expect(find('[data-variant="now"]')).toBeNull();
    expect(find('[data-slot="home-say"]')).toBeNull();
});

describe('a new person', () => {
    it('gets the ask box first, ideas that fill it, and shortcuts', async () => {
        await openHome();
        expect(find('[data-hero]')).not.toBeNull();
        expect(blocks()).toEqual(['ask', 'shortcuts']);
        expect(all('[data-slot="home-shortcut"]').length).toBeGreaterThan(1);
        expect(find('[data-slot="home-say"]')).toBeNull();
        const idea = find<HTMLButtonElement>('[data-block="ask"] [data-slot="home-suggestion"]')!;
        act(() => idea.click());
        expect(find<HTMLTextAreaElement>('#home-ask')!.value).toBe(idea.textContent);
        expect(saves).toEqual([]);
    });

    it('still sees a Room invitation waiting on them', async () => {
        invites = [{ roomId: 'r1', title: 'Launch', invitedByName: 'Bob', disclosureVersion: 1 }];
        await openHome();
        await until(() => blocks().includes('waiting'), 'the invitation');
        expect(find('[data-block="waiting"]')!.textContent).toContain('Launch');
    });
});

it('changes nothing until Edit is pressed', async () => {
    chatted();
    await openHome();
    const block = () => find('[data-block="waiting"]')!;
    // Nothing to grab, open or type a layout wish into.
    expect(find('[data-slot="home-say"]')).toBeNull();
    expect(find('[aria-label^="Remove"]')).toBeNull();
    expect(find('[data-action="add"]')).toBeNull();
    for (const pointerType of ['mouse', 'touch']) {
        await act(async () => {
            for (const [type, at] of [
                ['pointerdown', 10],
                ['pointermove', 200],
                ['pointerup', 200],
            ] as const) {
                const event = new MouseEvent(type, { bubbles: true, clientX: at, clientY: at });
                (type === 'pointerdown' ? block() : window).dispatchEvent(
                    Object.assign(event, { pointerId: 1, pointerType }),
                );
                await new Promise((done) => setTimeout(done, 450));
            }
        });
    }
    expect(saves).toEqual([]);
    await press('[data-action="edit"]');
    expect(find('[aria-label="Remove Coming up"]')).not.toBeNull();
    expect(find('[data-slot="home-say"]')).not.toBeNull();
    await press('[data-action="done"]');
    expect(find('[aria-label^="Remove"]')).toBeNull();
    expect(find('[data-slot="home-say"]')).toBeNull();
    expect(saves).toEqual([]);
});

describe('saving', () => {
    it('saves a removal at once, and Undo goes back to the live default', async () => {
        chatted();
        await editHome();
        await press('[data-block="upcoming"] [aria-label="Remove Coming up"]');
        await until(() => stored?.revision === 1, 'the save');
        expect(stored!.layout!.widgets.map((widget) => widget.id)).not.toContain('upcoming');
        await press('[data-action="take-back"]');
        await until(() => stored?.revision === 2, 'the undo');
        expect(stored!.layout).toBeNull();
        expect(blocks()).toContain('upcoming');
    });

    it('keeps another tab’s change when this one was behind', async () => {
        chatted();
        await editHome();
        // Another tab removed a block after this page was read.
        const base = defaultHomeLayout();
        stored = {
            revision: 3,
            layout: {
                ...base,
                widgets: base.widgets.filter((widget) => widget.id !== 'resume'),
                boxed: base.boxed.filter((item) => item.id !== 'resume'),
            },
        };
        await press('[data-block="upcoming"] [aria-label="Remove Coming up"]');
        await until(() => stored!.revision === 4, 'the merged save');
        expect(stored!.layout!.widgets.map((widget) => widget.id)).toEqual([
            'ask',
            'shortcuts',
            'waiting',
            'assigned-issues',
        ]);
        await until(() => !blocks().includes('resume'), 'the other tab’s change on screen');
        expect(find('[role="alert"]')).toBeNull();
    });

    it('keeps a change that didn’t reach the server, and saves it on retry', async () => {
        chatted();
        await editHome();
        refusals = [{ status: 500 }];
        await press('[data-block="upcoming"] [aria-label="Remove Coming up"]');
        await until(() => !!find('[data-action="retry-save"]'), 'the failure');
        // Still off the page: the change is kept (a leaving block fades out first).
        await until(() => !blocks().includes('upcoming'), 'the block gone');
        await press('[data-action="retry-save"]');
        await until(() => stored?.revision === 1, 'the retry');
        await until(() => !find('[data-action="retry-save"]'), 'the alert gone');
    });

    it('doesn’t write over a Home from a later version', async () => {
        chatted();
        saved({ ...defaultHomeLayout(), version: 2 } as unknown as HomeLayout);
        await openHome();
        expect(find<HTMLButtonElement>('[data-action="edit"]')!.disabled).toBe(true);
        expect(document.body.textContent).toContain('saved by a newer version');
        expect(find('[aria-label="Remove Coming up"]')).toBeNull();
        expect(saves).toEqual([]);
    });
});

describe('blocks for things', () => {
    it('says a page that can’t be read is gone, and takes it off', async () => {
        chatted();
        saved(
            only([
                { id: 'page-a', type: 'page', config: { spaceId: 's9', pageId: 'p9' } },
                { id: 'chat-a', type: 'chat', config: { threadId: 'nobody' } },
                { id: 'space-a', type: 'space', config: { spaceId: 's9' } },
            ]),
        );
        await openHome();
        await until(() => all('[data-why="gone"]').length === 3, 'three clear states');
        expect(document.body.textContent).toContain('It was removed, or you no longer have access.');
        // Taking it off is editing.
        expect(find('[data-block="page-a"] [data-why="gone"] button')).toBeNull();
        await press('[data-action="edit"]');
        await press('[data-block="page-a"] [data-why="gone"] button');
        await until(() => stored!.revision === 2, 'the save');
        expect(stored!.layout!.widgets.map((widget) => widget.id)).toEqual(['chat-a', 'space-a']);
    });

    it('draws a link only for http and https, and fetches nothing for it', async () => {
        chatted();
        saved(
            only([
                { id: 'link-a', type: 'link', config: { url: 'https://docs.example.com/a', title: '' } },
                { id: 'link-b', type: 'link', config: { url: 'javascript:alert(1)', title: 'No' } },
            ]),
        );
        const asked: string[] = [];
        vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
            asked.push(input);
            return server(input, init);
        });
        await openHome();
        expect(all('[data-block] a[target="_blank"]').map((a) => a.getAttribute('href'))).toEqual([
            'https://docs.example.com/a',
        ]);
        expect(asked.every((url) => url.startsWith('/'))).toBe(true);
    });
});

it('lets the person choose which shortcuts show and how many', async () => {
    chatted();
    await editHome();
    const menu = find('[data-block="shortcuts"] [aria-label="Shortcuts: options"]')!;
    act(() => void menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await until(() => all('[role="menuitem"]').length > 0, 'the menu');
    await act(async () =>
        all('[role="menuitem"]')
            .find((item) => item.textContent === 'Choose shortcuts')!
            .click(),
    );
    await until(() => !!find('[data-slot="home-chosen"] li'), 'the chooser');
    const select = find<HTMLSelectElement>('[data-slot="home-shortcut-count"]')!;
    await act(async () => {
        select.value = '2';
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const chosen = all('[data-slot="home-chosen"] li').map((item) => item.dataset.module!);
    expect(chosen.length).toBeGreaterThan(2);
    await press(`[data-slot="home-chosen"] li[data-module="${chosen[0]}"] button[aria-label^="Remove"]`);
    await until(() => stored?.revision === 2, 'two saves');
    expect(stored!.layout!.widgets.find((widget) => widget.id === 'shortcuts')!.config).toEqual({
        count: 2,
        items: chosen.slice(1).map((id) => ({ id })),
    });
    expect(all('[data-block="shortcuts"] [data-slot="home-shortcut"]')).toHaveLength(2);
});

describe('asking a socio', () => {
    const proposed = [
        { type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'arrange_home' },
        {
            type: 'TOOL_CALL_RESULT',
            toolCallId: 'c1',
            content: JSON.stringify({ operations: [{ op: 'move', place: 'upcoming', to: 'top' }], saved: false }),
        },
        { type: 'TEXT_MESSAGE_CONTENT', delta: 'Coming up is first now.' },
    ];
    async function say(words: string) {
        const box = find<HTMLInputElement>('[data-slot="home-say"] input')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, words);
            box.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => {
            box.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        });
    }

    it('shows the proposal and saves it only when kept', async () => {
        chatted();
        events = proposed;
        await editHome();
        await say('what is coming up goes first');
        await until(() => !!find('[data-action="keep"]'), 'the proposal');
        expect(saves).toEqual([]);
        expect(runs.map((run) => run.threadId)).toEqual(['say']);
        await press('[data-action="keep"]');
        await until(() => stored?.revision === 1, 'the save');
        expect(stored!.layout!.boxed[0]!.id).toBe('upcoming');
    });

    it('drops it on Undo', async () => {
        chatted();
        events = proposed;
        await editHome();
        await say('what is coming up goes first');
        await press('[data-slot="home-say"] [data-action="undo"]');
        expect(saves).toEqual([]);
    });

    it('says what the socio said when it proposed nothing, and when the run failed', async () => {
        chatted();
        events = [{ type: 'TEXT_MESSAGE_CONTENT', delta: 'I can’t change colors.' }];
        await editHome();
        await say('make it pink');
        await until(() => document.body.textContent!.includes('I can’t change colors.'), 'the answer');
        expect(find('[data-action="keep"]')).toBeNull();
        events = [{ type: 'RUN_ERROR', message: 'x' }];
        await say('again');
        await until(() => document.body.textContent!.includes('That didn’t work.'), 'the failure');
    });
});

it('takes nothing from an answer that was still coming at Done, even once Edit is open again', async () => {
    chatted();
    let answer = () => {};
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
        input.includes('/api/copilotkit/')
            ? new Promise<Response>((resolve) => {
                  answer = () =>
                      resolve(
                          new Response(
                              [
                                  { type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'arrange_home' },
                                  {
                                      type: 'TOOL_CALL_RESULT',
                                      toolCallId: 'c1',
                                      content: JSON.stringify({ operations: [{ op: 'remove', place: 'upcoming' }] }),
                                  },
                              ]
                                  .map((event) => `data: ${JSON.stringify(event)}\n\n`)
                                  .join(''),
                          ),
                      );
              })
            : server(input, init),
    );
    await editHome();
    const box = find<HTMLInputElement>('[data-slot="home-say"] input')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, 'hide it');
        box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('[data-slot="home-say"] button[type="submit"]');
    await press('[data-action="done"]');
    await press('[data-action="edit"]');
    await act(async () => {
        answer();
        await new Promise((done) => setTimeout(done, 50));
    });
    // Another change saves what Home holds, with whatever proposal is up.
    await press('[data-block="waiting"] [aria-label="Remove Waiting on you"]');
    await until(() => saves.length === 1, 'the removal saved');
    expect(
        (saves[0] as { layout: { widgets: { type: string }[] } }).layout.widgets.map((widget) => widget.type),
    ).toContain('upcoming');
});

it('leaves the browser’s full screen without dropping the canvas from under a menu', async () => {
    chatted();
    let native: Element | null = null;
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => native });
    document.documentElement.requestFullscreen = async () => {
        native = document.documentElement;
    };
    document.exitFullscreen = async () => {
        native = null;
    };
    /** As the browser does it: the page hears no key, only that it left. */
    const leaveNative = async () => {
        await act(async () => {
            native = null;
            document.dispatchEvent(new Event('fullscreenchange'));
        });
    };
    // jsdom scrolls nothing: the canvas goes back to the top of its view.
    document.documentElement.scrollTo = () => {};
    Object.defineProperty(document, 'scrollingElement', { configurable: true, get: () => document.documentElement });
    await openHome();
    await press('[role="group"] button[aria-pressed="false"]');
    await until(() => !!find('[data-action="full-screen"]'), 'the canvas');
    // What floats is placed against the same box as the canvas, the one with the least height.
    const frame = find('[data-slot="home-frame"]')!;
    expect(frame.className).toContain('min-h-[26rem]');
    for (const part of ['[data-slot="home-bar"]', '[data-slot="home-surface"]']) {
        expect(find(part)!.parentElement).toBe(frame);
    }
    await press('[data-action="full-screen"]');
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    let escaped = 0;
    menu.addEventListener('keydown', (event) => {
        escaped += (event as KeyboardEvent).key === 'Escape' ? 1 : 0;
        menu.remove();
    });
    menu.tabIndex = -1;
    document.body.append(menu);
    menu.focus();
    await leaveNative();
    expect(escaped).toBe(1);
    expect(find('[data-full]')).not.toBeNull();
    await act(async () => {
        native = document.documentElement;
    });
    await leaveNative();
    expect(find('[data-full]')).toBeNull();
    // The panel's own listener, mounted before the canvas's and taking the key.
    const panel = (event: KeyboardEvent) => isAskShortcut(event) && event.preventDefault();
    window.addEventListener('keydown', panel);
    // The Ask panel is beside the view: asking for it, from the box over the canvas or by
    // its shortcut, leaves full screen rather than opening underneath.
    for (const ask of [
        () => window.dispatchEvent(new CustomEvent(OPEN_ASK, { detail: {} })),
        () => {
            // As the browser sends it, to a panel that takes it: already listening.
            const key = new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true, cancelable: true });
            document.body.dispatchEvent(key);
        },
    ]) {
        await press('[data-action="full-screen"]');
        expect(find('[data-full]')).not.toBeNull();
        await act(async () => {
            ask();
        });
        expect(find('[data-full]')).toBeNull();
    }
    window.removeEventListener('keydown', panel);
});

/** Types into the box that changes Home and sends it. */
async function tell(text: string) {
    const box = find<HTMLInputElement>('[data-slot="home-say"] input')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, text);
        box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('[data-slot="home-say"] button[type="submit"]');
}
const answer = () => find('[data-slot="home-say"] [role="status"]')?.textContent ?? '';
const answered = (text: string) => [{ type: 'TEXT_MESSAGE_CONTENT', delta: text }];

it('keeps one conversation going: its last answer is there, and a follow-up continues it', async () => {
    chatted();
    homeChat = { id: 'say' };
    said = [{ id: 'm1', role: 'assistant', content: 'Which one: approvals or invitations?' }];
    events = answered('Approvals it is.');
    await editHome();
    await until(() => answer().includes('Which one'), 'the last answer');
    // Nothing of an earlier proposal can be kept.
    expect(find('[data-action="keep"]')).toBeNull();
    await tell('the first one');
    await until(() => answer().includes('Approvals it is.'), 'the answer');
    await tell('and put it on top');
    expect(runs.map((run) => [run.threadId, run.messages.length])).toEqual([
        ['say', 1],
        ['say', 1],
    ]);
    await press('[data-action="fresh-chat"]');
    await until(() => !find('[data-slot="home-say"] [role="status"]'), 'the old answer gone');
    await tell('start over');
    expect(runs.at(-1)!.threadId).toBe('fresh');
});

it('keeps what was typed while the socio is still answering', async () => {
    chatted();
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
        input.includes('/api/copilotkit/')
            ? Promise.resolve(json({ error: 'Thread already running', code: 'thread_running' }, 409))
            : server(input, init),
    );
    await editHome();
    await tell('tidy up');
    await until(() => answer().includes('still answering'), 'why');
    expect(find<HTMLInputElement>('[data-slot="home-say"] input')!.value).toBe('tidy up');
});

it('never brings an old answer back once a new chat is started', async () => {
    chatted();
    homeChat = { id: 'say' };
    said = [{ id: 'm1', role: 'assistant', content: 'From long ago.' }];
    events = answered('Done.');
    let read = () => {};
    const before = said;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
        input.includes('/transcript')
            ? new Promise<Response>((resolve) => {
                  read = () => resolve(json({ messages: before }));
              })
            : server(input, init),
    );
    await editHome();
    await tell('tidy up');
    await until(() => answer().includes('Done.'), 'the answer');
    await press('[data-action="fresh-chat"]');
    await act(async () => {
        read();
        await new Promise((done) => setTimeout(done, 50));
    });
    await until(() => !find('[data-slot="home-say"] [role="status"]'), 'no answer');
    expect(document.body.textContent).not.toContain('From long ago.');
});

/** A canvas stored with these blocks, open for editing. */
async function canvasWith(blocks: { x: number; y: number; w: number; h: number }[]) {
    chatted();
    const widgets = blocks.map((_, index) => ({
        id: `link-${index}`,
        type: 'link',
        config: { url: 'https://example.com/', title: 'Example' },
    }));
    saved({
        ...only(widgets),
        mode: 'canvas',
        canvas: blocks.map((at, index) => ({ id: widgets[index]!.id, ...at })),
    });
    document.documentElement.scrollTo = () => {};
    Object.defineProperty(document, 'scrollingElement', { configurable: true, get: () => document.documentElement });
    await editHome();
}
const overlapping = () => {
    const places = stored!.layout!.canvas!;
    return places.some((a, i) =>
        places.slice(i + 1).some((b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h),
    );
};

it('saves a block added at the edge of what can be stored beside, not on, what is there', async () => {
    await canvasWith([{ x: 10_000, y: 0, w: 200, h: 200 }]);
    await press('[data-action="add"]');
    await press('[aria-label="Add Waiting on you"]');
    await until(() => stored!.revision === 2, 'the save');
    expect(stored!.layout!.canvas!.length).toBeGreaterThan(1);
    expect(overlapping()).toBe(false);
});

it('draws blocks stored too large for the canvas smaller and apart, and saves them so', async () => {
    await canvasWith(Array.from({ length: 12 }, () => ({ x: 0, y: 0, w: 10_000, h: 10_000 })));
    await press('[data-block="link-0"] [aria-label^="Remove"]');
    await until(() => stored!.revision === 2, 'the save');
    expect(stored!.layout!.canvas!.every((at) => at.w <= 2000 && at.h <= 2000)).toBe(true);
    expect(overlapping()).toBe(false);
});

it.each(['the run fails', 'the stream breaks'])('leaves nothing "thinking" in the box when %s', async (how) => {
    chatted();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
        input.includes('/api/copilotkit/')
            ? Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start: (it) => void (stream = it) })))
            : server(input, init),
    );
    const send = (event: object) => stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
    const trace = () => find('[data-slot="home-say"] [data-slot="turn-trace"]');
    await editHome();
    await tell('tidy up');
    await until(() => !!stream, 'the run');
    await act(async () => send({ type: 'REASONING_MESSAGE_CONTENT', messageId: 'r', delta: 'Hm.' }));
    await until(() => !!trace()?.hasAttribute('data-streaming'), 'the thinking');
    // Held at its end while it works, however late the trace itself is drawn.
    const held = () => find('[data-slot="home-say-trace"]')!.classList.contains('flex-col-reverse');
    expect(held()).toBe(true);
    await act(async () =>
        how === 'the run fails' ? send({ type: 'RUN_ERROR' }) : stream.error(new Error('connection lost')),
    );
    await until(() => answer().includes('That didn’t work.'), 'the failure');
    expect(trace()).not.toBeNull();
    expect(trace()!.hasAttribute('data-streaming')).toBe(false);
    expect(held()).toBe(false);
});

it('keeps Keep and Undo outside what scrolls in the box over the canvas', async () => {
    events = [
        { type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'arrange_home' },
        {
            type: 'TOOL_CALL_RESULT',
            toolCallId: 'c1',
            content: JSON.stringify({ operations: [{ op: 'remove', place: 'link-0' }] }),
        },
    ];
    await canvasWith([{ x: 0, y: 0, w: 200, h: 200 }]);
    await tell('hide what is coming up');
    await until(() => !!find('[data-slot="home-say"] [data-action="keep"]'), 'the proposal');
    await until(() => !!find('[data-slot="home-say-trace"]'), 'its steps');
    for (const action of ['keep', 'undo']) {
        let node = find(`[data-slot="home-say"] [data-action="${action}"]`)!.parentElement;
        for (; node && node.dataset.slot !== 'home-say'; node = node.parentElement) {
            expect(node.className).not.toContain('overflow-y-auto');
        }
    }
});

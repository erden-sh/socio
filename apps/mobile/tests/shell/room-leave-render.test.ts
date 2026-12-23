import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createElement as h, type ReactElement, type ReactNode, useSyncExternalStore } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RoomMemberView, RoomView } from '@socio/shared/rooms/rooms';

import { openCacheDb } from '../../src/data';
import type { AuthedFetch } from '../../src/net/authed-fetch';
import type { RouteSheetContent } from '../../src/screens/route-sheet';
import { createRoomActions, type RoomActions } from '../../src/sync/room-actions';
import { createRoomLeaves, followMembership, type RoomLeaves } from '../../src/sync/room-leaves';
import { forgetRoom } from '../../src/sync/rooms';
import { CONVERSATIONS, SHELL_SNAPSHOTS, WORKSPACE_SNAPSHOT } from '../../src/sync/shell';
import { openSnapshotCache, type SnapshotCache } from '../../src/sync/snapshot-cache';
import { createNodeSqliteDriver } from '../helpers/node-sqlite-driver';
import { fakeNetwork, type FakeNetwork, OFFLINE, WIFI } from '../sync/fakes';
import { CACHE_KEY } from '../sync/helpers';

// Leaving a room, rendered: from the room's menu and from its Members sheet,
// each through its question sheet and the real leave (room actions, room
// leaves and the snapshot cache on a real cache.db, the conversation row taken
// out by `forgetRoom`), the chat page under the sheets pops itself exactly
// once though the delete unmounts its Room at once (the Chat screen holds the
// hook, src/screens/room-left.ts), and the sheet closes itself; joined again
// on another client, a page opened afterwards stays. Then the invite picker:
// a failed refresh shows over the people held with Try again, the person just
// invited leaves the list at once, the picker closes once the role is gone,
// and one opened offline reads as the connection comes back. React Native's
// views and the app's primitives are host elements; the server is a fake
// authedFetch.

const ROOM = 'room-1';
const ME = 'u-ana';

const nav = vi.hoisted(() => ({ Context: null as unknown as import('react').Context<FakeNav | null> }));
interface FakeNav {
    readonly goBack: ReturnType<typeof vi.fn>;
    readonly canGoBack: () => boolean;
    readonly navigate: ReturnType<typeof vi.fn>;
    readonly dispatch: ReturnType<typeof vi.fn>;
    readonly isFocused: () => boolean;
    readonly getState: () => { key: string; index: number; routes: { key: string }[] };
    readonly focused: boolean;
}
// A fake screen's navigation by default; the real React Navigation core's while `realNavigation.on`.
const realNavigation = vi.hoisted(() => ({ on: false }));
vi.mock('@react-navigation/native', async () => {
    const react = await import('react');
    const { navigationCore } = await import('../helpers/navigation-core');
    const core = navigationCore as unknown as {
        useNavigation: () => unknown;
        useIsFocused: () => boolean;
        useRoute: () => unknown;
    };
    nav.Context = react.createContext<FakeNav | null>(null);
    const current = () => react.useContext(nav.Context)!;
    return {
        useNavigation: () => (realNavigation.on ? core.useNavigation() : current()),
        useIsFocused: () => (realNavigation.on ? core.useIsFocused() : current().focused),
        useRoute: () => (realNavigation.on ? core.useRoute() : { key: 'page', name: 'Chat' }),
    };
});

vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props, props.children as ReactNode);
    return {
        View: host('View'),
        ScrollView: host('ScrollView'),
        Pressable: host('Pressable'),
        AccessibilityInfo: { announceForAccessibility: vi.fn() },
    };
});

vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props, props.children as ReactNode);
    return {
        AppSymbol: host('AppSymbol'),
        Button: host('Button'),
        GroupedCard: host('GroupedCard'),
        SearchField: host('SearchField'),
        SegmentedControl: host('SegmentedControl'),
        Text: host('Text'),
    };
});

vi.mock('../../src/ui/use-announcement', () => ({ useAnnouncement: () => undefined }));
vi.mock('../../src/screens/open-link', () => ({ useOpenLink: () => () => undefined }));
vi.mock('../../src/screens/action-menu', () => ({
    ActionMenu: (props: { children: ReactNode }) => h('ActionMenu', props, props.children),
}));
vi.mock('../../src/screens/room-parts', () => ({
    PersonAvatar: () => h('PersonAvatar'),
    SocioMark: () => h('SocioMark'),
}));

vi.mock('../../src/i18n/use-t', async () => {
    const { en } = await import('../helpers/words');
    return { useSay: () => en };
});

// The screens' sheets, by testID: the latest content each asked for (null once closed).
const sheets = new Map<string, RouteSheetContent | null>();
const sheetOwners = new Map<string, string>();
vi.mock('../../src/screens/route-sheet', async () => {
    const react = await import('react');
    return {
        useRouteSheet: (content: RouteSheetContent | null) => {
            const [id] = react.useState(() => `sheet-${sheetOwners.size + Math.random()}`);
            if (content !== null) {
                sheetOwners.set(id, content.testID);
                sheets.set(content.testID, content);
            } else if (sheetOwners.has(id)) {
                sheets.set(sheetOwners.get(id)!, null);
            }
        },
    };
});

const member = (userId: string, over: Partial<RoomMemberView> = {}): RoomMemberView => ({
    userId,
    name: userId === ME ? 'Ana' : 'Bo',
    role: 'member',
    status: 'active',
    invitedBy: null,
    invitedAt: 1,
    inviteExpiresAt: null,
    acceptedAt: 1,
    ...over,
});

const roomView = (over: Partial<RoomView> = {}): RoomView =>
    ({
        id: ROOM,
        title: 'Launch',
        dotId: 'sebas',
        createdAt: 1,
        createdBy: ME,
        convertedAt: null,
        archivedAt: null,
        role: 'member',
        roomsEnabled: true,
        members: [member(ME), member('u-bo', { role: 'admin' })],
        socios: [{ dotId: 'sebas', name: 'Sebas', status: 'active', lead: true }],
        ...over,
    }) as RoomView;

// The room's held view, as useBoundedState hands it to the screens.
const held = {
    view: null as RoomView | null,
    listeners: new Set<() => void>(),
    set(next: RoomView | null) {
        held.view = next;
        for (const listener of [...held.listeners]) {
            listener();
        }
    },
};

interface Scope {
    readonly workspace: { readonly appUserId: string };
    readonly roomActions: RoomActions;
    readonly roomLeaves: RoomLeaves;
    readonly roomViews: { item: () => object };
}
const live = { scope: null as Scope | null };
vi.mock('../../src/live', () => ({
    useWorkspaceScope: () => live.scope,
    useHasWorkspaceScope: () => true,
    useBoundedState: () => ({
        value: useSyncExternalStore(
            (listener) => {
                held.listeners.add(listener);
                return () => held.listeners.delete(listener);
            },
            () => held.view,
        ),
    }),
    useCollections: () => ({}),
    useLiveQuery: () => ({ data: [] }),
}));
// The room's actions as room-invite.tsx hands them out (that file brings the notification ask).
vi.mock('../../src/screens/room-invite', () => ({
    useRoomActions: (roomId: string) => {
        const actions = live.scope!.roomActions;
        const blocked = useSyncExternalStore(actions.subscribe, () => actions.blocked());
        const busy = useSyncExternalStore(actions.subscribe, () => actions.busy(roomId));
        return { actions, blocked, busy };
    },
}));
vi.mock('../../src/shell/queries', () => ({
    shellQuery: () => null,
    sociosQuery: () => null,
    shellRows: () => ({ workspace: null, state: null }),
}));

const { RoomMenuScreen } = await import('../../src/screens/room-menu');
const { RoomMembersScreen } = await import('../../src/screens/room-members');
const { useLeaveClosesChat } = await import('../../src/screens/room-left');

type Answer = () => Response | Promise<Response>;
const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const path = (what: string) => `/api/rooms/${ROOM}/${what}`;
const workspace = (conversations: unknown[]) =>
    WORKSPACE_SNAPSHOT.split({ user: { id: ME }, conversations, spaces: [], dots: [] });
const ROOM_ROW = { id: ROOM, kind: 'room', title: 'Launch', dotId: 'sebas' };

interface World {
    readonly cache: SnapshotCache;
    readonly leaves: RoomLeaves;
    readonly network: FakeNetwork;
    readonly answers: Map<string, Answer>;
    readonly calls: string[];
    readonly viewStale: ReturnType<typeof vi.fn>;
    close(): Promise<void>;
}

let world: World | null = null;
let renderer: ReactTestRenderer | null = null;

async function open(): Promise<World> {
    const directory = mkdtempSync(join(tmpdir(), 'socio-room-leave-render-'));
    const { db } = await openCacheDb(createNodeSqliteDriver(), directory, CACHE_KEY);
    const leaves = createRoomLeaves();
    const cache = await openSnapshotCache({
        db,
        definitions: SHELL_SNAPSHOTS,
        now: () => 1_000,
        admits: leaves.admits,
    });
    const stop = followMembership(leaves, cache);
    cache.applySnapshot(WORKSPACE_SNAPSHOT, '', cache.beginPull(), workspace([ROOM_ROW]), null);
    const network = fakeNetwork(WIFI);
    const answers = new Map<string, Answer>();
    const calls: string[] = [];
    const fetch: AuthedFetch = async (url, init) => {
        const key = `${init?.method ?? 'GET'} ${url}`;
        calls.push(key);
        const answer = answers.get(key);
        if (answer === undefined) {
            throw new Error(`unexpected ${key}`);
        }
        return answer();
    };
    const viewStale = vi.fn();
    const roomActions = createRoomActions({
        leaves,
        fetch,
        network,
        away: () => false,
        hold: () => null,
        invitesChanged: () => {},
        joined: async () => {},
        viewChanged: async (_roomId, next) => held.set(next),
        viewStale,
        listChanged: () => {},
        left: (roomId) => forgetRoom({ views: { dropPrefix: async () => {} }, cache }, roomId),
    });
    live.scope = { workspace: { appUserId: ME }, roomActions, roomLeaves: leaves, roomViews: { item: () => ({}) } };
    return {
        cache,
        leaves,
        network,
        answers,
        calls,
        viewStale,
        async close() {
            stop();
            roomActions.dispose();
            await cache.close();
            await db.close();
            rmSync(directory, { recursive: true, force: true });
        },
    };
}

/** A page pushed in a stack, [root, this page]. */
const fakeNav = (focused: boolean): FakeNav => ({
    goBack: vi.fn(),
    canGoBack: () => true,
    navigate: vi.fn(),
    dispatch: vi.fn(),
    isFocused: () => focused,
    getState: () => ({ key: 'stack', index: 1, routes: [{ key: 'root' }, { key: 'page' }] }),
    focused,
});

/** How many times the page took itself out of its stack: a POP of exactly its route. */
const closes = (page: FakeNav) =>
    page.dispatch.mock.calls.filter(
        ([action]) => action.type === 'POP' && action.source === 'page' && action.target === 'stack',
    ).length + page.goBack.mock.calls.length;

/** The chat page as the Chat screen draws a room: its Room only while the chat list holds the room. */
function ChatPage({ id, cache }: { id: string; cache: SnapshotCache }): ReactElement {
    useLeaveClosesChat(id);
    const listed = useSyncExternalStore(cache.subscribe, () => cache.rows(CONVERSATIONS).has(id));
    return listed ? h('Room', { testID: 'room' }) : h('MissingChat', { testID: 'chat-missing' });
}

function Provide({ value, children }: { value: FakeNav; children?: ReactNode }) {
    return h(nav.Context.Provider, { value }, children);
}

const byTestId = (root: ReactTestInstance | null | undefined, testID: string) =>
    root?.findAll((node) => node.props.testID === testID && typeof node.type === 'string')[0];

async function press(node: ReactTestInstance | undefined) {
    expect(node).toBeDefined();
    await act(async () => {
        (node!.props.onPress as () => void)();
    });
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

/** Renders a sheet's body on its own, to reach its buttons (their handlers are the screen's). */
function sheetBody(testID: string): ReactTestInstance {
    const content = sheets.get(testID);
    expect(content).toBeTruthy();
    let body: ReactTestRenderer | null = null;
    act(() => {
        body = create(h('Body', null, content!.body));
    });
    return body!.root;
}

beforeEach(async () => {
    sheets.clear();
    sheetOwners.clear();
    held.view = roomView();
    world = await open();
});

afterEach(async () => {
    realNavigation.on = false;
    act(() => renderer?.unmount());
    renderer = null;
    await world?.close();
    world = null;
});

describe('leaving a room, rendered', () => {
    const entries = [
        { name: 'the room menu', Screen: RoomMenuScreen, leave: 'room-menu-leave' },
        { name: 'the Members sheet', Screen: RoomMembersScreen, leave: 'room-members-leave' },
    ] as const;

    for (const entry of entries) {
        it(`from ${entry.name}: the chat page pops once, the sheet closes, the room is gone`, async () => {
            const w = world!;
            w.answers.set('GET ' + path('notifications'), () => json(200, { level: 'all' }));
            w.answers.set('POST ' + path('leave'), () => json(200, { ok: true }));
            const chatNav = fakeNav(false);
            const sheetNav = fakeNav(true);
            await act(async () => {
                renderer = create(
                    h(
                        'Root',
                        null,
                        h(Provide, { value: chatNav }, h(ChatPage, { id: ROOM, cache: w.cache })),
                        h(Provide, { value: sheetNav }, h(entry.Screen, { route: { params: { id: ROOM } } } as never)),
                    ),
                );
            });
            expect(byTestId(renderer!.root, 'room')).toBeDefined();
            await press(byTestId(renderer!.root, entry.leave));
            await press(byTestId(sheetBody('room-leave-sheet'), 'room-leave-confirm'));
            expect(w.calls).toContain('POST ' + path('leave'));
            // The delete took the room out of the list and unmounted its Room: the page still went, once.
            expect(w.cache.rows(CONVERSATIONS).has(ROOM)).toBe(false);
            expect(byTestId(renderer!.root, 'room')).toBeUndefined();
            expect(closes(chatNav)).toBe(1);
            expect(sheetNav.goBack).toHaveBeenCalledTimes(1);
            expect(sheets.get('room-leave-sheet')).toBeNull();
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 0));
            });
            expect(closes(chatNav)).toBe(1);
        });
    }

    it('the Chat screen holds the hook, not its Room (which the delete unmounts)', () => {
        const source = readFileSync(new URL('../../src/screens/chat.tsx', import.meta.url), 'utf8');
        const chat = source.slice(
            source.indexOf('function Chat('),
            source.indexOf('\n}\n', source.indexOf('function Chat(')),
        );
        const room = source.slice(source.indexOf('function Room('));
        expect(chat).toContain('useLeaveClosesChat(id)');
        expect(room.slice(0, room.indexOf('\n}\n'))).not.toContain('useLeaveClosesChat');
    });

    it('joined again on another client: the list brings the room back and a page opened now stays', async () => {
        const w = world!;
        w.answers.set('POST ' + path('leave'), () => json(200, { ok: true }));
        expect(await live.scope!.roomActions.leave(ROOM, { kind: 'leave' })).toEqual({ kind: 'done', value: null });
        expect(w.leaves.standing(ROOM)).toBe(true);
        // Accepted on the web; the phone's next pull, begun after the leave, lists the room.
        w.cache.applySnapshot(WORKSPACE_SNAPSHOT, '', w.cache.beginPull(), workspace([ROOM_ROW]), null);
        expect(w.leaves.standing(ROOM)).toBe(false);
        const chatNav = fakeNav(true);
        await act(async () => {
            renderer = create(h(Provide, { value: chatNav }, h(ChatPage, { id: ROOM, cache: w.cache })));
        });
        expect(byTestId(renderer!.root, 'room')).toBeDefined();
        expect(closes(chatNav)).toBe(0);
    });
});

// A leave that lands after the person opened another chat over the room's (socio-155), in the real
// React Navigation core's stack (tests/helpers/navigation-core.ts): only the room's page goes.
describe('leaving a room, in a real stack', () => {
    type Route = { key: string; name: string; params?: { id?: string } };
    type Container = { getRootState(): { routes: Route[] }; dispatch(action: object): void };
    type Built = {
        state: { routes: Route[] };
        descriptors: Record<string, { render(): ReactNode }>;
        NavigationContent: (props: { children: ReactNode }) => ReactNode;
    };

    async function mountChats(cache: SnapshotCache) {
        const { navigationCore } = await import('../helpers/navigation-core');
        const { BaseNavigationContainer, createNavigatorFactory, useNavigationBuilder, StackRouter } = navigationCore;
        const build = useNavigationBuilder as unknown as (router: unknown, options: object) => Built;
        // As the native stack keeps them: every route mounted, the top last.
        const Stack = (props: { children: ReactNode; initialRouteName?: string }) => {
            const { state, descriptors, NavigationContent } = build(StackRouter, props);
            return h(
                NavigationContent,
                null,
                state.routes.map((route) => h('Page', { key: route.key }, descriptors[route.key]!.render())),
            );
        };
        const stack = createNavigatorFactory(Stack as never)() as unknown as {
            Navigator: (props: Record<string, unknown>) => ReactNode;
            Screen: (props: Record<string, unknown>) => ReactNode;
        };
        const Chat = ({ route }: { route: Route }) => h(ChatPage, { id: route.params!.id!, cache });
        const ref: { current: Container | null } = { current: null };
        realNavigation.on = true;
        await act(async () => {
            renderer = create(
                h(
                    BaseNavigationContainer as never,
                    { ref },
                    h(
                        stack.Navigator,
                        { initialRouteName: 'ChatsRoot' },
                        h(stack.Screen, { name: 'ChatsRoot', component: () => null }),
                        h(stack.Screen, { name: 'Chat', component: Chat }),
                    ),
                ),
            );
        });
        const go = (action: object) => act(async () => ref.current!.dispatch(action));
        const shown = () => ref.current!.getRootState().routes.map((route) => route.params?.id ?? route.name);
        return { go, shown };
    }

    it('a chat opened while the leave was out stays; the room’s page goes, once', async () => {
        const w = world!;
        w.cache.applySnapshot(
            WORKSPACE_SNAPSHOT,
            '',
            w.cache.beginPull(),
            workspace([ROOM_ROW, { id: 'chat-2', kind: 'private', title: 'Notes', dotId: 'sebas' }]),
            null,
        );
        let release: (response: Response) => void = () => {};
        w.answers.set(
            'POST ' + path('leave'),
            () =>
                new Promise<Response>((resolve) => {
                    release = resolve;
                }),
        );
        const s = await mountChats(w.cache);
        await s.go({ type: 'PUSH', payload: { name: 'Chat', params: { id: ROOM } } });
        let left!: Promise<unknown>;
        await act(async () => {
            left = live.scope!.roomActions.leave(ROOM, { kind: 'leave' });
        });
        // A notification's tap, say, opens another chat while the leave is out.
        await s.go({ type: 'PUSH', payload: { name: 'Chat', params: { id: 'chat-2' } } });
        expect(s.shown()).toEqual(['ChatsRoot', ROOM, 'chat-2']);
        await act(async () => {
            release(json(200, { ok: true }));
            await left;
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(w.cache.rows(CONVERSATIONS).has(ROOM)).toBe(false);
        expect(s.shown()).toEqual(['ChatsRoot', 'chat-2']);
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(s.shown()).toEqual(['ChatsRoot', 'chat-2']);
    });
});

describe('the invite picker, rendered', () => {
    const admin = () => roomView({ role: 'admin', members: [member(ME, { role: 'admin' }), member('u-bo')] });
    const people = [
        { userId: 'u-cy', name: 'Cy' },
        { userId: 'u-di', name: 'Di' },
    ];

    async function openPicker() {
        held.view = admin();
        const sheetNav = fakeNav(true);
        await act(async () => {
            renderer = create(
                h(Provide, { value: sheetNav }, h(RoomMembersScreen, { route: { params: { id: ROOM } } } as never)),
            );
        });
        await press(byTestId(renderer!.root, 'room-members-invite'));
    }

    it('drops the person invited at once, and a failed refresh shows over the people held, with Try again', async () => {
        const w = world!;
        w.answers.set('GET ' + path('invitable'), () => json(200, people));
        await openPicker();
        expect(byTestId(sheetBody('room-invite-sheet'), 'room-invite-pick-u-cy')).toBeDefined();
        let release: (response: Response) => void = () => {};
        w.answers.set('POST ' + path('invites'), () => json(201, { userId: 'u-cy' }));
        w.answers.set(
            'GET ' + path('invitable'),
            () =>
                new Promise<Response>((resolve) => {
                    release = resolve;
                }),
        );
        await press(byTestId(sheetBody('room-invite-sheet'), 'room-invite-pick-u-cy'));
        // The refresh is still out: Cy is off the list already.
        let body = sheetBody('room-invite-sheet');
        expect(byTestId(body, 'room-invite-pick-u-cy')).toBeUndefined();
        expect(byTestId(body, 'room-invite-pick-u-di')).toBeDefined();
        await act(async () => {
            release(json(500, {}));
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        body = sheetBody('room-invite-sheet');
        expect(byTestId(body, 'room-invite-problem')).toBeDefined();
        expect(byTestId(body, 'room-invite-pick-u-di')).toBeDefined();
        w.answers.set('GET ' + path('invitable'), () => json(200, [people[1]]));
        await press(byTestId(body, 'room-invite-retry'));
        body = sheetBody('room-invite-sheet');
        expect(byTestId(body, 'room-invite-problem')).toBeUndefined();
        expect(byTestId(body, 'room-invite-retry')).toBeUndefined();
    });

    it('closes once a refusal shows the role is gone', async () => {
        const w = world!;
        w.answers.set('GET ' + path('invitable'), () => json(200, people));
        await openPicker();
        w.answers.set('POST ' + path('invites'), () => json(403, { code: 'not_admin' }));
        // The view read again after the refusal says the person is a member now.
        w.viewStale.mockImplementation(() => held.set(roomView()));
        await press(byTestId(sheetBody('room-invite-sheet'), 'room-invite-pick-u-cy'));
        expect(sheets.get('room-invite-sheet')).toBeNull();
        expect(byTestId(renderer!.root, 'room-members-invite')).toBeUndefined();
        expect(byTestId(renderer!.root, 'room-admin-notice-invite')).toBeDefined();
    });

    it('opened offline, it reads the people as the connection comes back', async () => {
        const w = world!;
        w.answers.set('GET ' + path('invitable'), () => json(200, people));
        act(() => w.network.set(OFFLINE));
        await openPicker();
        expect(w.calls.filter((call) => call.endsWith('invitable'))).toEqual([]);
        expect(byTestId(sheetBody('room-invite-sheet'), 'room-invite-loading')).toBeDefined();
        await act(async () => {
            w.network.set(WIFI);
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(w.calls.filter((call) => call.endsWith('invitable'))).toHaveLength(1);
        expect(byTestId(sheetBody('room-invite-sheet'), 'room-invite-pick-u-cy')).toBeDefined();
    });
});

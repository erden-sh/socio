import { beforeEach, describe, expect, it, vi } from 'vitest';

// The production adapter (src/platform/push-taps.ts with approval-notifications.ts):
// startPushTaps against fake expo-notifications, socio-push and active scope,
// for the approval cleanup's triggers on both platforms. The cleanup's rules
// are tests/push/approval-cleanup.test.ts's.

const ACME = 'ws-acme';
const BETA = 'ws-beta';

type Status = 'pending' | 'approved' | 'denied' | 'expired';

const m = vi.hoisted(() => {
    const listeners = {
        scope: new Set<() => void>(),
        appState: new Set<(state: string) => void>(),
        received: new Set<(notification?: unknown) => void>(),
        response: new Set<(response: unknown) => void>(),
        tap: new Set<(tap: unknown) => void>(),
        delivered: new Set<(delivered: { workspaceId: string; tag: string }) => void>(),
    };
    const state = {
        os: 'ios' as 'ios' | 'android',
        appState: 'active',
        active: null as unknown,
        /** iOS's presented notifications. */
        presented: [] as { request: { identifier: string; trigger: unknown; content: unknown } }[],
        /** Android's notifications kept under a tag. */
        tagged: [] as { workspaceId: string; tag: string }[],
        dismissFails: false,
        handler: null as null | {
            handleNotification: (notification: unknown) => Promise<{ shouldShowBanner: boolean }>;
        },
        opened: [] as string[],
    };
    return { listeners, state };
});

vi.mock('expo', () => ({ requireOptionalNativeModule: () => ({}) }));
vi.mock('react-native', () => ({
    Platform: {
        get OS() {
            return m.state.os;
        },
    },
}));
vi.mock('expo-notifications', () => ({
    DEFAULT_ACTION_IDENTIFIER: 'expo.modules.notifications.actions.DEFAULT',
    setNotificationHandler: (handler: typeof m.state.handler) => {
        m.state.handler = handler;
    },
    addNotificationReceivedListener: (listener: (notification?: unknown) => void) => {
        m.listeners.received.add(listener);
        return { remove: () => m.listeners.received.delete(listener) };
    },
    addNotificationResponseReceivedListener: (listener: (response: unknown) => void) => {
        m.listeners.response.add(listener);
        return { remove: () => m.listeners.response.delete(listener) };
    },
    getLastNotificationResponse: () => null,
    clearLastNotificationResponse: () => {},
    getPresentedNotificationsAsync: vi.fn(async () => [...m.state.presented]),
    dismissNotificationAsync: vi.fn(async (identifier: string) => {
        if (m.state.dismissFails) {
            throw new Error('dismiss failed');
        }
        m.state.presented = m.state.presented.filter((each) => each.request.identifier !== identifier);
    }),
}));
vi.mock('../../modules/socio-push', () => ({
    readInbox: async () => ({ entries: [], unreadable: [] }),
    deleteInbox: async () => {},
    setScreen: () => {},
    takeLaunchTap: async () => null,
    addTapListener: (listener: (tap: unknown) => void) => {
        m.listeners.tap.add(listener);
        return { remove: () => m.listeners.tap.delete(listener) };
    },
    addDeliveredListener: (listener: (delivered: { workspaceId: string; tag: string }) => void) => {
        m.listeners.delivered.add(listener);
        return { remove: () => m.listeners.delivered.delete(listener) };
    },
    deliveredTags: vi.fn(async () => [...m.state.tagged]),
    cancelTag: vi.fn(async (workspaceId: string, tag: string) => {
        if (m.state.dismissFails) {
            throw new Error('cancel failed');
        }
        m.state.tagged = m.state.tagged.filter((each) => each.workspaceId !== workspaceId || each.tag !== tag);
    }),
}));
vi.mock('../../src/platform/active-scope', () => ({
    activeScope: {
        get: () => m.state.active,
        subscribe: (listener: () => void) => {
            m.listeners.scope.add(listener);
            return () => m.listeners.scope.delete(listener);
        },
    },
    switchTo: async (id: string) => {
        m.state.active = scopes.get(id);
        for (const listener of [...m.listeners.scope]) {
            listener();
        }
    },
}));
vi.mock('../../src/platform/app-state', () => ({
    appState: {
        current: () => m.state.appState,
        subscribe: (listener: (state: string) => void) => {
            m.listeners.appState.add(listener);
            return () => m.listeners.appState.delete(listener);
        },
    },
}));
vi.mock('../../src/navigation/root-gate', () => ({
    rootState: {
        get: () => {
            const active = m.state.active as { scope?: { workspace: { id: string } } } | null;
            return { active: active?.scope ? { id: active.scope.workspace.id } : null };
        },
    },
}));
vi.mock('../../src/navigation/presence-path', () => ({ screenPath: { get: () => '/', subscribe: () => () => {} } }));
vi.mock('../../src/shell/cover-state', () => ({ appCover: { covered: () => false, subscribe: () => () => {} } }));
vi.mock('../../src/shell/account', () => ({ workspaceName: () => 'Beta' }));
vi.mock('../../src/sync/room-invites', () => ({ ROOM_INVITES_SNAPSHOT: { id: 'room-invites' } }));

/** One workspace's open scope over a fake server: each request's status, absent for gone (404). */
function workspaceScope(id: string, statuses: Record<string, Status>) {
    const views = new Map<string, { status: string }>();
    const gone = new Set<string>();
    const reads: string[] = [];
    const listeners = new Set<() => void>();
    const tell = () => {
        for (const listener of [...listeners]) {
            listener();
        }
    };
    const approvals = {
        view: (approvalId: string) => views.get(approvalId),
        gone: (approvalId: string) => gone.has(approvalId),
        refresh: async (approvalId: string) => {
            reads.push(approvalId);
            const status = statuses[approvalId];
            if (status === undefined) {
                gone.add(approvalId);
                tell();
                return null;
            }
            views.set(approvalId, { status });
            tell();
            return { status };
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    return {
        kind: 'open' as const,
        scope: { workspace: { id }, approvals, scheduler: { poke: () => {} } },
        statuses,
        reads,
        /**
         * A decision made in the app, or a shell pull that settled it: the view changes and the
         * listeners hear it (approval-actions.ts's keep, and its forwarding of the cache's changes).
         */
        decide(approvalId: string, status: Status) {
            statuses[approvalId] = status;
            views.set(approvalId, { status });
            tell();
        },
    };
}

const scopes = new Map<string, ReturnType<typeof workspaceScope>>();

/** An iOS notification as the extension delivers it: the target under `userInfo.socio`. */
function presented(identifier: string, workspaceId: string, tag: string, link = `/approvals/${tag.split(':')[1]}`) {
    return {
        request: {
            identifier,
            content: { data: {} },
            trigger: { type: 'push', payload: { socio: { workspaceId, link, tag } } },
        },
    };
}

const store = {
    registry: { get: async (id: string) => (scopes.has(id) ? { state: 'ready', id } : null) },
};

async function start() {
    const taps = await import('../../src/platform/push-taps');
    taps.setTapOpener((path) => m.state.opened.push(path));
    taps.startPushTaps(store as never);
    await taps.pushTapsIdle();
    return taps;
}

const ids = () => m.state.presented.map((each) => each.request.identifier);

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    for (const set of Object.values(m.listeners)) {
        set.clear();
    }
    scopes.clear();
    scopes.set(ACME, workspaceScope(ACME, { a: 'approved', b: 'pending' }));
    scopes.set(BETA, workspaceScope(BETA, { x: 'denied' }));
    Object.assign(m.state, {
        os: 'ios',
        appState: 'active',
        active: scopes.get(ACME),
        presented: [],
        tagged: [],
        dismissFails: false,
        handler: null,
        opened: [],
    });
});

describe('on iOS', () => {
    it("clears the open workspace's settled approvals at start, both pushes of one, and keeps the rest", async () => {
        m.state.presented = [
            presented('a-waiting', ACME, 'approval:a'),
            presented('a-settled', ACME, 'approval:a'),
            presented('b-waiting', ACME, 'approval:b'),
            presented('x-waiting', BETA, 'approval:x'),
            presented('room', ACME, 'room-1', '/chats/room-1'),
        ];
        await start();
        expect(ids()).toEqual(['b-waiting', 'x-waiting', 'room']);
        // Beta's id was never read through Acme's scope.
        expect(scopes.get(ACME)!.reads.sort()).toEqual(['a', 'b']);
        expect(scopes.get(BETA)!.reads).toEqual([]);
    });

    it("reads another workspace's through its own scope once it opens", async () => {
        m.state.presented = [presented('x-waiting', BETA, 'approval:x')];
        await start();
        expect(ids()).toEqual(['x-waiting']);
        m.state.active = scopes.get(BETA);
        for (const listener of [...m.listeners.scope]) {
            listener();
        }
        const taps = await import('../../src/platform/push-taps');
        await taps.pushTapsIdle();
        expect(scopes.get(BETA)!.reads).toEqual(['x']);
        expect(ids()).toEqual([]);
    });

    it('clears at once when the approval is decided in the app, with no read', async () => {
        m.state.presented = [presented('b-waiting', ACME, 'approval:b')];
        const taps = await start();
        const acme = scopes.get(ACME)!;
        const before = acme.reads.length;
        acme.decide('b', 'approved');
        await taps.pushTapsIdle();
        expect(ids()).toEqual([]);
        expect(acme.reads.length).toBe(before);
    });

    it('runs a pass as a push comes in front, and hides a settled push the scope already knows', async () => {
        const taps = await start();
        const acme = scopes.get(ACME)!;
        acme.decide('b', 'denied');
        await taps.pushTapsIdle();
        const settled = presented('b-settled', ACME, 'approval:b');
        expect(await m.state.handler!.handleNotification(settled)).toMatchObject({ shouldShowBanner: false });
        const waiting = presented('c-waiting', ACME, 'approval:c');
        expect(await m.state.handler!.handleNotification(waiting)).toMatchObject({ shouldShowBanner: true });
        // Presented anyway (it came before the decision was known): the received listener's pass clears it.
        m.state.presented = [settled];
        for (const listener of [...m.listeners.received]) {
            listener({ date: Date.now() / 1000, ...settled });
        }
        await taps.pushTapsIdle();
        expect(ids()).toEqual([]);
    });

    it('leaves a notification whose clearing failed, and clears it on the next return', async () => {
        m.state.presented = [presented('a-waiting', ACME, 'approval:a')];
        m.state.dismissFails = true;
        const taps = await start();
        expect(ids()).toEqual(['a-waiting']);
        m.state.dismissFails = false;
        for (const next of ['background', 'active']) {
            m.state.appState = next;
            for (const listener of [...m.listeners.appState]) {
                listener(next);
            }
        }
        await taps.pushTapsIdle();
        expect(ids()).toEqual([]);
    });

    it("opens a tapped settled approval as it is, then clears the request's other notifications", async () => {
        m.state.presented = [presented('a-settled', ACME, 'approval:a')];
        m.state.dismissFails = true;
        const taps = await start();
        m.state.dismissFails = false;
        const tapped = presented('a-waiting', ACME, 'approval:a');
        for (const listener of [...m.listeners.response]) {
            listener({ actionIdentifier: 'expo.modules.notifications.actions.DEFAULT', notification: tapped });
        }
        await taps.pushTapsIdle();
        expect(m.state.opened).toEqual(['/approvals/a']);
        expect(ids()).toEqual([]);
    });
});

describe('the snapshot and the tracker', () => {
    it('clears a request a shell pull settles after the last pass, with no read', async () => {
        m.state.presented = [presented('b-waiting', ACME, 'approval:b')];
        const taps = await start();
        expect(ids()).toEqual(['b-waiting']);
        const acme = scopes.get(ACME)!;
        const before = acme.reads.length;
        // The shell's pull brings b as expired: the scope's approvals tell (approval-actions.ts).
        acme.decide('b', 'expired');
        await taps.pushTapsIdle();
        expect(ids()).toEqual([]);
        expect(acme.reads.length).toBe(before);
    });

    it('keeps no result of the work it tracks, however much there was', async () => {
        const taps = await start();
        const acme = scopes.get(ACME)!;
        for (let index = 0; index < 200; index += 1) {
            acme.decide('b', 'pending');
        }
        await taps.pushTapsIdle();
        await expect(taps.pushTapsWork()).resolves.toBeUndefined();
    });
});

describe('on Android', () => {
    beforeEach(() => {
        m.state.os = 'android';
    });

    it('lists and cancels through socio-push by workspace and tag', async () => {
        m.state.tagged = [
            { workspaceId: ACME, tag: 'approval:a' },
            { workspaceId: ACME, tag: 'approval:b' },
            { workspaceId: BETA, tag: 'approval:x' },
        ];
        const push = await import('../../modules/socio-push');
        await start();
        expect(push.cancelTag).toHaveBeenCalledExactlyOnceWith(ACME, 'approval:a');
        expect(m.state.tagged).toEqual([
            { workspaceId: ACME, tag: 'approval:b' },
            { workspaceId: BETA, tag: 'approval:x' },
        ]);
    });

    it("switches to a tapped settled approval's workspace, opens it, then clears it", async () => {
        m.state.tagged = [{ workspaceId: BETA, tag: 'approval:x' }];
        const taps = await start();
        expect(m.state.tagged).toHaveLength(1);
        for (const listener of [...m.listeners.tap]) {
            listener({ workspaceId: BETA, link: '/approvals/x', tag: 'approval:x' });
        }
        await taps.pushTapsIdle();
        expect(m.state.opened).toEqual(['/approvals/x']);
        expect(scopes.get(BETA)!.reads).toContain('x');
        expect(m.state.tagged).toEqual([]);
    });

    it("clears a settled push the service posts after the decision's cleanup ended", async () => {
        m.state.tagged = [{ workspaceId: ACME, tag: 'approval:b' }];
        const taps = await start();
        const acme = scopes.get(ACME)!;
        acme.decide('b', 'approved');
        await taps.pushTapsIdle();
        expect(m.state.tagged).toEqual([]);
        // The server's settled push lands afterward and is posted under the same key.
        m.state.tagged = [{ workspaceId: ACME, tag: 'approval:b' }];
        for (const listener of [...m.listeners.delivered]) {
            listener({ workspaceId: ACME, tag: 'approval:b' });
        }
        await taps.pushTapsIdle();
        expect(m.state.tagged).toEqual([]);
        // Another tag's delivery runs no pass.
        const push = await import('../../modules/socio-push');
        const listed = vi.mocked(push.deliveredTags).mock.calls.length;
        for (const listener of [...m.listeners.delivered]) {
            listener({ workspaceId: ACME, tag: 'room-1' });
        }
        await taps.pushTapsIdle();
        expect(vi.mocked(push.deliveredTags).mock.calls.length).toBe(listed);
    });

    it('keeps one whose cancel failed for the next pass', async () => {
        m.state.tagged = [{ workspaceId: ACME, tag: 'approval:a' }];
        m.state.dismissFails = true;
        const taps = await start();
        expect(m.state.tagged).toHaveLength(1);
        m.state.dismissFails = false;
        scopes.get(ACME)!.decide('b', 'approved');
        await taps.pushTapsIdle();
        expect(m.state.tagged).toEqual([]);
    });
});

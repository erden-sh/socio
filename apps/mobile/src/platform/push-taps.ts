import { requireOptionalNativeModule } from 'expo';
import {
    addNotificationReceivedListener,
    addNotificationResponseReceivedListener,
    clearLastNotificationResponse,
    DEFAULT_ACTION_IDENTIFIER,
    getLastNotificationResponse,
    getPresentedNotificationsAsync,
    type NotificationResponse,
    setNotificationHandler,
} from 'expo-notifications';
import { Platform } from 'react-native';

import {
    addDeliveredListener,
    addTapListener,
    deleteInbox,
    readInbox,
    setScreen,
    takeLaunchTap,
} from '../../modules/socio-push';
import type { Store } from '../data';
import { screenPath } from '../navigation/presence-path';
import { rootState } from '../navigation/root-gate';
import {
    applyInboxPulls,
    approvalIdOf,
    chatOnScreen,
    type CleanupScope,
    createApprovalCleanup,
    createInboxDrain,
    createPushTaps,
    followLaunchTaps,
    isOnScreen,
    knownSettled,
    notificationTarget,
    type PushTarget,
} from '../push';
import { workspaceName } from '../shell/account';
import { appCover } from '../shell/cover-state';
import { ROOM_INVITES_SNAPSHOT } from '../sync/room-invites';

import { activeScope, switchTo } from './active-scope';
import { appState } from './app-state';
import {
    androidApprovalNotifications,
    iosApprovalNotifications,
    noApprovalNotifications,
} from './approval-notifications';
import { createPresentedInbox } from './presented-inbox';

// Notification taps, the foreground and the inbox files on the phone
// (src/push/taps.ts and inbox.ts):
// - iOS: expo-notifications' response (the tap that launched the app once,
//   through `getLastNotificationResponse`, then the listener), its target in
//   `userInfo.socio`, which the extension writes; its foreground handler
//   hides a notification for the chat on screen and shows the rest.
// - Android: socio-push's tap (`takeLaunchTap` at start and on each return to
//   'active', then `onTap`), the messaging service's target under its token;
//   the service hides the chat on screen itself, told which it is through
//   `setScreen`.
// - Both: the inbox is read once launch has opened the first scope, on
//   each return, as another workspace's scope opens, and (iOS) as a
//   notification comes while the app is in front. On iOS it is the delivered
//   notifications' targets (presented-inbox.ts: the build has no app group for
//   files, socio-225); on Android socio-push's files (Android: as socio-push's
//   service posts an approval's push, `onDelivered`). After each read, a pass
//   clears the delivered notifications of approvals no longer pending
//   (src/push/approval-cleanup.ts, through approval-notifications.ts); a
//   change the open scope's approvals tell (a decision made here) runs one by
//   what the scope holds, and so does a tap on an approval's notification
//   once its request has opened. iOS's foreground handler doesn't show an
//   approval's push the open scope already holds as settled.
// Launch starts it after push (device-store.ts); src/app.tsx hands in how a
// path opens (links.ts) at import, before any tap can come.

const warn = (error: unknown) => console.warn('[push taps]', error);

/** How long the tap's notice shows. */
export const TAP_NOTICE_MS = 4_000;

let notice: { readonly id: number; readonly text: string } | null = null;
let noticeIds = 0;
const noticeListeners = new Set<() => void>();
let noticeTimer: ReturnType<typeof setTimeout> | undefined;

function setNotice(next: typeof notice) {
    notice = next;
    for (const listener of [...noticeListeners]) {
        listener();
    }
}

/** "Switched to Acme", or why a tap opened nothing: over every screen for a few seconds (screens/tap-notice.tsx). */
export const tapNotice = {
    get: () => notice,
    subscribe(listener: () => void) {
        noticeListeners.add(listener);
        return () => {
            noticeListeners.delete(listener);
        };
    },
    say(text: string) {
        clearTimeout(noticeTimer);
        noticeIds += 1;
        setNotice({ id: noticeIds, text });
        noticeTimer = setTimeout(() => setNotice(null), TAP_NOTICE_MS);
    },
    dismiss() {
        clearTimeout(noticeTimer);
        setNotice(null);
    },
};

let opener: ((path: string) => void) | null = null;
const waitingPaths: string[] = [];

/** How an app path opens (links.ts' `open`), handed in by src/app.tsx. */
export function setTapOpener(open: (path: string) => void): void {
    opener = open;
    for (const path of waitingPaths.splice(0)) {
        open(path);
    }
}

const openPath = (path: string) => {
    if (opener === null) {
        waitingPaths.splice(0, waitingPaths.length, path);
    } else {
        opener(path);
    }
};

/** The open workspace's id, or null. */
function openWorkspace(): string | null {
    const state = activeScope.get();
    return state.kind === 'open' ? state.scope.workspace.id : null;
}

/** The open workspace's scope as the approval cleanup reads it, or null. */
function cleanupScope(): CleanupScope | null {
    const state = activeScope.get();
    return state.kind === 'open' ? { workspaceId: state.scope.workspace.id, approvals: state.scope.approvals } : null;
}

/** Whether a notification is about an approval the open scope already holds as settled. */
function settledHere(target: PushTarget | null): boolean {
    const approvalId = approvalIdOf(target?.tag);
    const scope = cleanupScope();
    return (
        approvalId !== null &&
        target !== null &&
        scope !== null &&
        scope.workspaceId === target.workspaceId &&
        knownSettled(scope.approvals, approvalId)
    );
}

/** The chat on screen in the open workspace, or null: none while the app lock covers it. */
const shownChat = () => (appCover.covered() ? null : chatOnScreen(openWorkspace(), screenPath.get()));

const hasSocioPush = () => requireOptionalNativeModule('SocioPush') !== null;

// iOS's foreground: the chat on screen's notification is hidden (none is while the app lock
// covers: the banner is then the only way the person hears of it); the rest show, their text as
// the extension wrote it by Show message text, as when Socio isn't in front,
// with no badge from the push (the app sets its own, src/push/badge.ts). Set at
// import, before any notification can come.
if (Platform.OS === 'ios') {
    setNotificationHandler({
        handleNotification: async (notification) => {
            const target = notificationTarget(notification.request);
            const show = !isOnScreen(target, shownChat()) && !settledHere(target);
            return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
        },
    });
}

let started = false;
/**
 * What the taps, the inbox and the cleanup have started and not finished, for the tests, which
 * await it. Only that it settles is kept, never a result, so the chain holds nothing as it grows.
 */
let work: Promise<undefined> = Promise.resolve(undefined);
const track = (next: Promise<unknown>) => {
    const settled = next.then(
        () => undefined,
        () => undefined,
    );
    work = work.then(() => settled);
};

/** The tracked chain itself (tests/platform/push-taps.test.ts: it resolves to undefined). */
export const pushTapsWork = (): Promise<undefined> => work;

/** Resolves once everything started so far has finished (tests/platform/push-taps.test.ts). */
export async function pushTapsIdle(): Promise<void> {
    let seen: Promise<undefined>;
    do {
        seen = work;
        await seen;
    } while (seen !== work);
}

/** Starts taps and the inbox on the store launch opened. Never throws. */
export function startPushTaps(store: Store): void {
    if (started) {
        return;
    }
    started = true;

    const taps = createPushTaps({
        active: () => rootState.get().active?.id ?? null,
        workspace: async (id) => {
            const row = await store.registry.get(id);
            return row === null || row.state !== 'ready' ? null : { name: workspaceName(null, row) };
        },
        switchTo,
        open: openPath,
        say: tapNotice.say,
        generic: () => {
            const state = activeScope.get();
            if (state.kind === 'open') {
                state.scope.scheduler.poke();
            }
        },
        onError: warn,
    });

    const presented =
        Platform.OS === 'ios' ? createPresentedInbox({ presented: getPresentedNotificationsAsync }) : null;
    const inbox = createInboxDrain({
        read: async () =>
            presented !== null ? presented.read() : hasSocioPush() ? readInbox() : { entries: [], unreadable: [] },
        remove: (ids) => (presented !== null ? presented.remove(ids) : deleteInbox(ids)),
        open: openWorkspace,
        known: async (id) => (await store.registry.get(id)) !== null,
        pull: (workspaceId, pulls) => {
            const state = activeScope.get();
            if (state.kind === 'open' && state.scope.workspace.id === workspaceId) {
                applyInboxPulls(state.scope, pulls, ROOM_INVITES_SNAPSHOT.id, warn);
            }
        },
        onError: warn,
    });

    const notifications =
        Platform.OS === 'ios'
            ? iosApprovalNotifications
            : hasSocioPush()
              ? androidApprovalNotifications
              : noApprovalNotifications;
    const cleanup = createApprovalCleanup({
        list: notifications.list,
        dismiss: notifications.dismiss,
        open: cleanupScope,
        onError: warn,
    });
    /** Reads the inbox files, then clears what is settled. */
    const drain = () => {
        track(inbox.drain().then(() => cleanup.run()));
    };
    /** Handles a tap; an approval's then runs a pass, its workspace's scope open by then. */
    const tap = (target: PushTarget | null, key?: string) => {
        track(taps.tap(target, key).then(() => (approvalIdOf(target?.tag) === null ? undefined : cleanup.run())));
    };

    // A change the open scope's approvals tell (a decision here, an answer read): a pass by what it holds.
    let followed: { subscribe(listener: () => void): () => void } | null = null;
    let unfollow = () => {};
    const followApprovals = () => {
        const state = activeScope.get();
        const approvals = state.kind === 'open' ? state.scope.approvals : null;
        if (approvals === followed) {
            return;
        }
        unfollow();
        followed = approvals;
        unfollow =
            approvals === null
                ? () => {}
                : approvals.subscribe(() => {
                      track(cleanup.run({ read: false }));
                  });
    };
    activeScope.subscribe(followApprovals);
    followApprovals();

    if (Platform.OS === 'ios') {
        const respond = (response: NotificationResponse | null) => {
            if (response === null || response.actionIdentifier !== DEFAULT_ACTION_IDENTIFIER) {
                return;
            }
            // Tapped, it leaves the delivered list: its pulls wait in the inbox for its workspace.
            presented?.receive(response.notification);
            const { request } = response.notification;
            tap(notificationTarget(request), request.identifier);
        };
        // The tap that launched the app, once: cleared, so a remount or a reload doesn't take it again.
        const launch = getLastNotificationResponse();
        if (launch !== null) {
            clearLastNotificationResponse();
            respond(launch);
        }
        addNotificationResponseReceivedListener(respond);
        addNotificationReceivedListener((notification) => {
            presented?.receive(notification);
            drain();
        });
    } else if (hasSocioPush()) {
        const tapped = (target: PushTarget) => tap(target);
        addTapListener(tapped);
        // The service posted an approval's push (a settled one after a decision here, say): a pass that reads.
        addDeliveredListener(({ tag }) => {
            if (approvalIdOf(tag) !== null) {
                track(cleanup.run());
            }
        });
        // The launch's tap, then one on the intent at each return (a recreated activity, a tap before the listener).
        followLaunchTaps({ take: takeLaunchTap, tapped, appState, onError: warn });
        // The service holds back a push for the chat on screen while the app is resumed.
        let told: string | null = null;
        const tell = () => {
            const screen = shownChat();
            const key = screen === null ? null : `${screen.workspaceId}\n${screen.path}`;
            if (key !== told) {
                told = key;
                setScreen(screen?.workspaceId ?? null, screen?.path ?? null);
            }
        };
        screenPath.subscribe(tell);
        activeScope.subscribe(tell);
        appCover.subscribe(tell);
        tell();
    }

    let last = appState.current();
    appState.subscribe((next) => {
        if (next === 'active' && last !== 'active') {
            drain();
        }
        last = next;
    });
    let lastScope: string | null = openWorkspace();
    activeScope.subscribe(() => {
        const id = openWorkspace();
        if (id !== null && id !== lastScope) {
            drain();
        }
        lastScope = id;
    });
    drain();
}

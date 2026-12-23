import type { RoomNotifyLevel } from '@socio/shared/rooms/room-notices';
import { ROOM_NOTIFY_LEVELS } from '@socio/shared/rooms/room-notices';
import type { RoomPerson, RoomRole, RoomView } from '@socio/shared/rooms/rooms';

import type { AuthedFetch } from '../net/authed-fetch';

import { readAnswer } from './outbox-answers';
import type { WriteHold } from './session';
import type { NetworkSource } from './triggers';

// A room's online-only requests, the scope's `roomActions`:
// accepting and declining an invite (`POST
// /api/rooms/:id/{accept,decline}`), the reader's notification level
// in a room (`GET`/`PUT /api/rooms/:id/notifications`), and a room's
// administration as the web's Members panel and Leave dialog send it
// (src/server/rooms/routes.ts): the people a room admin may invite (`GET
// …/invitable`), inviting one with a role (`POST …/invites {userId, role}`),
// removing a member or taking back an invite (`DELETE …/members/:userId`),
// letting in a socio someone asked for (`POST …/socios/:dotId/authorize`, a
// workspace admin's), removing a socio or declining one asked for (`DELETE
// …/socios/:dotId`), and leaving (`POST …/leave`), the last admin handing the
// role on first (`PATCH …/members/:userId {role: 'admin'}`) or, alone in the
// room, archiving it instead (`POST …/archive`). None goes through the outbox:
// - **Refused before any request** (`blocked()`) while NetInfo says offline,
//   the server is away (the scheduler's "Reconnecting…") or writes wait
//   (`writeHold`). The screens say "Needs a connection".
// - **One request at a time per room** (`busy`), accept's `joined` wait and a
//   hand-over's two requests included.
// - **Accept posts `{disclosureVersion}`**, the version of the disclosure the
//   person was shown (the invite's own), and answers the room's view.
// - **A "not found" answer** (404 or 410: revoked, accepted elsewhere, or
//   declined) reads the invites again (`invitesChanged`), as does every accept
//   and decline the server took. Accepting also pulls the shell, so the chat
//   list holds the room before it opens (`joined`, awaited).
// - **An admin change's answer** goes to the room's view: a view answer is
//   `put` in it, any other answer (and every refusal, a role that changed
//   meanwhile among them) reads it again, so the buttons follow the server.
// - **Leaving** tells `left` once the server took it: the scope drops the
//   room from the chat list and the room views (a confirmed delete, so a pull
//   that started before it can't bring it back). From then on no answer of an
//   earlier request is put in the room's view.
// - Refusals are told by status and `code`, never the server's text.
// No React Native: tests/sync runs it under Node against a fake fetch.

/** Why nothing can be sent now. */
export type RoomActionBlock = 'offline' | 'away' | 'sign-in' | 'update';

/** What a room request came to. */
export type RoomActionOutcome<T> =
    /** The server took it. */
    | { readonly kind: 'done'; readonly value: T }
    /** Nothing was sent (offline, away, a sign-in or an update). */
    | { readonly kind: 'blocked'; readonly reason: RoomActionBlock }
    /** Nothing was sent: a request for the room is in flight. */
    | { readonly kind: 'busy' }
    /** 404 or 410: the invite (or the room) isn't there for the person any more. */
    | { readonly kind: 'gone' }
    /** Another refusal: its `code`, else `http-<status>`. */
    | { readonly kind: 'refused'; readonly reason: string }
    /** It went and no answer came. */
    | { readonly kind: 'no-answer' };

export interface RoomActionsOptions {
    readonly fetch: AuthedFetch;
    readonly network: NetworkSource;
    /** Whether the server is away (the scheduler's status). */
    readonly away: () => boolean;
    /** Why writes wait (session.ts's `writeHold`). */
    readonly hold: () => WriteHold;
    /** The invites may have changed: read them again. */
    readonly invitesChanged: () => void;
    /** An invite was accepted: the shell is pulled, resolving once the chat list holds the room (or a while passed). */
    readonly joined: (roomId: string) => Promise<void>;
    /** The room's view as an admin change answered it: put it in the held copy. */
    readonly viewChanged: (roomId: string, view: RoomView) => Promise<void>;
    /** The room's view may have changed (an answer that isn't the view, or a refusal): read it again. */
    readonly viewStale: (roomId: string) => void;
    /** The room's row in the chat list changed (archived): pull the shell. */
    readonly listChanged: () => void;
    /** The reader left the room: drop it from the chat list and the room views. Resolves once done. */
    readonly left: (roomId: string) => Promise<void>;
}

/** How leaving goes, by what the room's view said as the person asked (`leaveKind`, src/shell/room-admin.ts). */
export type LeavePlan =
    /** Leave at once. */
    | { readonly kind: 'leave' }
    /** The only admin, with others in the room: `successor` becomes an admin, then the person leaves. */
    | { readonly kind: 'handover'; readonly successor: string }
    /** The only person in the room: it is archived instead, and the person stays in it. */
    | { readonly kind: 'archive' };

export interface RoomActions {
    /** Why nothing can be sent now, or null. */
    blocked(): RoomActionBlock | null;
    /** Whether a request for the room is in flight. */
    busy(roomId: string): boolean;
    /** Calls `listener` after each change of `blocked()` or `busy()`. Returns the unsubscribe. */
    subscribe(listener: () => void): () => void;
    /** Joins the room, having shown the invite's disclosure (`version`). Answers the room's view. */
    accept(roomId: string, disclosureVersion: number): Promise<RoomActionOutcome<RoomView | null>>;
    /** Declines the invite. */
    decline(roomId: string): Promise<RoomActionOutcome<null>>;
    /** The reader's notification level in the room. */
    notifyLevel(roomId: string): Promise<RoomActionOutcome<RoomNotifyLevel>>;
    /** Sets it. */
    setNotifyLevel(roomId: string, level: RoomNotifyLevel): Promise<RoomActionOutcome<RoomNotifyLevel>>;
    /** Whom a room admin may invite, by name (in memory only). */
    invitable(roomId: string): Promise<RoomActionOutcome<RoomPerson[]>>;
    /** Invites person `userId` as `role`; the view is read again. */
    invite(roomId: string, userId: string, role: RoomRole): Promise<RoomActionOutcome<null>>;
    /** Removes a member, or takes back an invite; the answer's view is put. */
    removeMember(roomId: string, userId: string): Promise<RoomActionOutcome<null>>;
    /** Lets in a socio someone asked for (a workspace admin's); the view is read again. */
    letInSocio(roomId: string, dotId: string): Promise<RoomActionOutcome<null>>;
    /** Removes a socio that doesn't lead, or declines one asked for; the answer's view is put. */
    removeSocio(roomId: string, dotId: string): Promise<RoomActionOutcome<null>>;
    /**
     * Leaves the room as `plan` says. `left` (the room dropped from the phone) is told
     * once the server took it; an archive puts the view and pulls the shell.
     */
    leave(roomId: string, plan: LeavePlan): Promise<RoomActionOutcome<null>>;
    /** Whether the person left the room from this phone (until they join it again): its screen goes. */
    hasLeft(roomId: string): boolean;
    /** Stops listening to the network. */
    dispose(): void;
}

const roomPath = (roomId: string, what: string) => `/api/rooms/${encodeURIComponent(roomId)}/${what}`;

const isLevel = (value: unknown): value is RoomNotifyLevel =>
    typeof value === 'string' && (ROOM_NOTIFY_LEVELS as readonly string[]).includes(value);

/** A room's view in an answer, or null for another body. */
const viewOf = (body: unknown): RoomView | null =>
    body !== null &&
    typeof body === 'object' &&
    typeof (body as Partial<RoomView>).id === 'string' &&
    Array.isArray((body as Partial<RoomView>).members) &&
    Array.isArray((body as Partial<RoomView>).socios)
        ? (body as RoomView)
        : null;

/** The people a room admin may invite, or null for a body that isn't that list. */
const peopleOf = (body: unknown): RoomPerson[] | null =>
    Array.isArray(body) &&
    body.every(
        (person) =>
            person !== null &&
            typeof person === 'object' &&
            typeof (person as Partial<RoomPerson>).userId === 'string' &&
            typeof (person as Partial<RoomPerson>).name === 'string',
    )
        ? (body as RoomPerson[]).map(({ userId, name }) => ({ userId, name }))
        : null;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export function createRoomActions(options: RoomActionsOptions): RoomActions {
    const { fetch, network, away, hold, invitesChanged, joined, viewChanged, viewStale, listChanged, left } = options;
    const listeners = new Set<() => void>();
    const inFlight = new Set<string>();
    /** Bumped as the person leaves a room: an answer to a request from before stores nothing. */
    const leaves = new Map<string, number>();
    /** Rooms left from here, until joined again: the subscribers hear it as `busy` ends. */
    const gone = new Set<string>();
    let connected: boolean | null = null;
    const tell = () => {
        for (const listener of [...listeners]) {
            listener();
        }
    };
    const unsubscribe = network.subscribe((next) => {
        if (next.connected !== null && next.connected !== connected) {
            connected = next.connected;
            tell();
        }
    });
    network
        .current()
        .then((next) => {
            if (connected === null && next.connected !== null) {
                connected = next.connected;
                tell();
            }
        })
        .catch(() => {});

    const blocked = (): RoomActionBlock | null => {
        if (connected === false) {
            return 'offline';
        }
        if (away()) {
            return 'away';
        }
        return hold();
    };

    /** One request, ungated: its 2xx body through `read`, else what refused it. */
    const request = async <T>(
        path: string,
        init: { method: Method; json?: unknown },
        read: (body: unknown) => T,
    ): Promise<RoomActionOutcome<T>> => {
        let answer;
        try {
            answer = await readAnswer(await fetch(path, init.json === undefined ? { method: init.method } : init));
        } catch {
            return { kind: 'no-answer' };
        }
        return answer.status >= 200 && answer.status < 300
            ? { kind: 'done', value: read(answer.body) }
            : answer.status === 404 || answer.status === 410
              ? { kind: 'gone' }
              : { kind: 'refused', reason: answer.code ?? `http-${answer.status}` };
    };

    /**
     * `work`, refused before sending while blocked or busy. The room stays busy
     * through all of it (accept's `joined` wait, a hand-over's two requests), so no
     * other request for it goes until it is done.
     */
    const gated = async <T>(
        roomId: string,
        writes: boolean,
        work: () => Promise<RoomActionOutcome<T>>,
    ): Promise<RoomActionOutcome<T>> => {
        const reason = blocked();
        if (reason !== null && (writes || reason === 'offline' || reason === 'away')) {
            return { kind: 'blocked', reason };
        }
        if (inFlight.has(roomId)) {
            return { kind: 'busy' };
        }
        inFlight.add(roomId);
        tell();
        try {
            return await work();
        } finally {
            inFlight.delete(roomId);
            tell();
        }
    };

    /**
     * One request, refused before sending while blocked or busy; `read` takes
     * the 2xx body, and `after` runs while the room is still busy.
     */
    const once = <T>(
        roomId: string,
        path: string,
        init: { method: Method; json?: unknown },
        read: (body: unknown) => T,
        { writes, after }: { writes: boolean; after?: (outcome: RoomActionOutcome<T>) => Promise<void> },
    ): Promise<RoomActionOutcome<T>> =>
        gated(roomId, writes, async () => {
            const outcome = await request(path, init, read);
            await after?.(outcome).catch(() => {});
            return outcome;
        });

    /**
     * What an admin change's answer does to the room's view: a view answer is put,
     * anything else (a refusal too: a role that changed meanwhile) reads it again;
     * nothing at all once the person left the room since the request went.
     */
    const settle = async (roomId: string, since: number, outcome: RoomActionOutcome<RoomView | null>) => {
        if ((leaves.get(roomId) ?? 0) !== since || outcome.kind === 'blocked' || outcome.kind === 'busy') {
            return;
        }
        if (outcome.kind === 'done' && outcome.value !== null) {
            await viewChanged(roomId, outcome.value).catch(() => {});
            return;
        }
        viewStale(roomId);
    };

    /** An admin change: one request whose answer goes to the room's view (`settle`). */
    const change = async (
        roomId: string,
        path: string,
        init: { method: Method; json?: unknown },
    ): Promise<RoomActionOutcome<null>> => {
        const since = leaves.get(roomId) ?? 0;
        const outcome = await gated(roomId, true, async () => {
            const taken = await request(path, init, viewOf);
            await settle(roomId, since, taken);
            return taken;
        });
        return outcome.kind === 'done' ? { kind: 'done', value: null } : outcome;
    };

    return {
        blocked,
        busy: (roomId) => inFlight.has(roomId),
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        async accept(roomId, disclosureVersion) {
            const outcome = await once(
                roomId,
                roomPath(roomId, 'accept'),
                { method: 'POST', json: { disclosureVersion } },
                (body) => (body !== null && typeof body === 'object' ? (body as RoomView) : null),
                // Busy until the chat list holds the room: Decline can't follow a Join the server took.
                // Joined again: the room's screen no longer goes as it opens.
                {
                    writes: true,
                    after: (taken) => {
                        if (taken.kind !== 'done') {
                            return Promise.resolve();
                        }
                        gone.delete(roomId);
                        return joined(roomId);
                    },
                },
            );
            if (outcome.kind === 'done' || outcome.kind === 'gone') {
                invitesChanged();
            }
            return outcome;
        },
        async decline(roomId) {
            const outcome = await once(roomId, roomPath(roomId, 'decline'), { method: 'POST', json: {} }, () => null, {
                writes: true,
            });
            if (outcome.kind === 'done' || outcome.kind === 'gone') {
                invitesChanged();
            }
            return outcome;
        },
        async notifyLevel(roomId) {
            const outcome = await once(
                roomId,
                roomPath(roomId, 'notifications'),
                { method: 'GET' },
                (body) => (body as { level?: unknown } | null)?.level,
                { writes: false },
            );
            if (outcome.kind === 'done' && !isLevel(outcome.value)) {
                return { kind: 'refused', reason: 'unreadable' };
            }
            return outcome as RoomActionOutcome<RoomNotifyLevel>;
        },
        async setNotifyLevel(roomId, level) {
            return once(
                roomId,
                roomPath(roomId, 'notifications'),
                { method: 'PUT', json: { level } },
                (body) => {
                    const value = (body as { level?: unknown } | null)?.level;
                    return isLevel(value) ? value : level;
                },
                { writes: true },
            );
        },
        async invitable(roomId) {
            const outcome = await once(roomId, roomPath(roomId, 'invitable'), { method: 'GET' }, peopleOf, {
                writes: false,
            });
            if (outcome.kind === 'done' && outcome.value === null) {
                return { kind: 'refused', reason: 'unreadable' };
            }
            if (outcome.kind === 'refused' || outcome.kind === 'gone') {
                // No longer the room's admin, or no longer in it: the view says which.
                viewStale(roomId);
            }
            return outcome as RoomActionOutcome<RoomPerson[]>;
        },
        invite(roomId, userId, role) {
            // The answer is the invite's row, not the view: the view is read again.
            return change(roomId, roomPath(roomId, 'invites'), { method: 'POST', json: { userId, role } });
        },
        removeMember(roomId, userId) {
            return change(roomId, roomPath(roomId, `members/${encodeURIComponent(userId)}`), { method: 'DELETE' });
        },
        letInSocio(roomId, dotId) {
            return change(roomId, roomPath(roomId, `socios/${encodeURIComponent(dotId)}/authorize`), {
                method: 'POST',
                json: {},
            });
        },
        removeSocio(roomId, dotId) {
            return change(roomId, roomPath(roomId, `socios/${encodeURIComponent(dotId)}`), { method: 'DELETE' });
        },
        async leave(roomId, plan) {
            const since = leaves.get(roomId) ?? 0;
            const outcome = await gated(roomId, true, async (): Promise<RoomActionOutcome<null>> => {
                if (plan.kind === 'archive') {
                    const archived = await request(roomPath(roomId, 'archive'), { method: 'POST', json: {} }, viewOf);
                    await settle(roomId, since, archived);
                    if (archived.kind !== 'blocked' && archived.kind !== 'busy') {
                        listChanged();
                    }
                    return archived.kind === 'done' ? { kind: 'done', value: null } : archived;
                }
                if (plan.kind === 'handover') {
                    const handed = await request(
                        roomPath(roomId, `members/${encodeURIComponent(plan.successor)}`),
                        { method: 'PATCH', json: { role: 'admin' } },
                        viewOf,
                    );
                    await settle(roomId, since, handed);
                    if (handed.kind !== 'done') {
                        return handed;
                    }
                }
                const taken = await request(roomPath(roomId, 'leave'), { method: 'POST', json: {} }, () => null);
                if (taken.kind !== 'done') {
                    viewStale(roomId);
                    return taken;
                }
                // From here no answer of an earlier request is put in the room's view.
                leaves.set(roomId, since + 1);
                gone.add(roomId);
                await left(roomId).catch(() => {});
                return taken;
            });
            return outcome;
        },
        hasLeft: (roomId) => gone.has(roomId),
        dispose() {
            unsubscribe();
            listeners.clear();
        },
    };
}

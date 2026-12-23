import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { RoomView } from '@socio/shared/rooms/rooms';

import { openCacheDb } from '../../src/data';
import type { AuthedFetch, AuthedRequestInit } from '../../src/net/authed-fetch';
import { createRoomActions, type RoomActionsOptions } from '../../src/sync/room-actions';
import { createRoomLeaves, followMembership } from '../../src/sync/room-leaves';
import { roomReadKind } from '../../src/sync/room-send';
import { createRoomViews, forgetRoom } from '../../src/sync/rooms';
import { CONVERSATIONS, SHELL_SNAPSHOTS, WORKSPACE_SNAPSHOT } from '../../src/sync/shell';
import { openSnapshotCache } from '../../src/sync/snapshot-cache';
import { createNodeSqliteDriver } from '../helpers/node-sqlite-driver';

import { fakeNetwork, OFFLINE, WIFI } from './fakes';
import { CACHE_KEY } from './helpers';

// A room's administration (the scope's `roomActions`, the web's Members panel
// and Leave dialog): the requests, permission refusals read back into the view,
// leaving and handing the admin role on, and a leave's late answers: a view
// read or a shell pull that started before it can't bring the room back.

const ROOM = 'room-1';

const view = (over: Partial<RoomView> = {}): RoomView =>
    ({
        id: ROOM,
        title: 'Launch',
        dotId: 'sebas',
        role: 'admin',
        roomsEnabled: true,
        archivedAt: null,
        members: [],
        socios: [],
        ...over,
    }) as RoomView;

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Call {
    readonly url: string;
    readonly init: AuthedRequestInit | undefined;
}

function setup(answers: Record<string, () => Response | Promise<Response>>, options: Partial<RoomActionsOptions> = {}) {
    const calls: Call[] = [];
    const fetch: AuthedFetch = async (url, init) => {
        calls.push({ url, init });
        const answer = answers[`${init?.method ?? 'GET'} ${url}`];
        if (answer === undefined) {
            throw new Error(`unexpected ${init?.method ?? 'GET'} ${url}`);
        }
        return answer();
    };
    const network = fakeNetwork(WIFI);
    const viewChanged = vi.fn(async (_roomId: string, _view: RoomView) => {});
    const viewStale = vi.fn((_roomId: string) => {});
    const listChanged = vi.fn();
    const left = vi.fn(async (_roomId: string) => {});
    const leaves = createRoomLeaves();
    const actions = createRoomActions({
        leaves,
        fetch,
        network,
        away: () => false,
        hold: () => null,
        invitesChanged: () => {},
        joined: async () => {},
        viewChanged,
        viewStale,
        listChanged,
        left,
        ...options,
    });
    return { actions, leaves, calls, network, viewChanged, viewStale, listChanged, left };
}

const path = (what: string) => `/api/rooms/${ROOM}/${what}`;

describe('a room admin’s changes', () => {
    it('lists whom to invite, then invites with the role chosen and reads the view again', async () => {
        const s = setup({
            [`GET ${path('invitable')}`]: () => json(200, [{ userId: 'u-bo', name: 'Bo', extra: 1 }]),
            [`POST ${path('invites')}`]: () => json(201, { roomId: ROOM, userId: 'u-bo', status: 'invited' }),
        });
        expect(await s.actions.invitable(ROOM)).toEqual({ kind: 'done', value: [{ userId: 'u-bo', name: 'Bo' }] });
        expect(await s.actions.invite(ROOM, 'u-bo', 'admin')).toEqual({ kind: 'done', value: null });
        expect(s.calls[1]).toEqual({
            url: path('invites'),
            init: { method: 'POST', json: { userId: 'u-bo', role: 'admin' } },
        });
        // The invite's answer is its row, not the view: the view is read again.
        expect(s.viewChanged).not.toHaveBeenCalled();
        expect(s.viewStale).toHaveBeenCalledWith(ROOM);
    });

    it('removes a member or takes back an invite, putting the answer’s view', async () => {
        const after = view({ members: [] });
        const s = setup({ [`DELETE ${path('members/u-bo')}`]: () => json(200, after) });
        expect(await s.actions.removeMember(ROOM, 'u-bo')).toEqual({ kind: 'done', value: null });
        expect(s.calls).toEqual([{ url: path('members/u-bo'), init: { method: 'DELETE' } }]);
        expect(s.viewChanged).toHaveBeenCalledWith(ROOM, after);
        expect(s.viewStale).not.toHaveBeenCalled();
    });

    it('lets in a socio asked for (the view read again) and declines one (the view put)', async () => {
        const after = view();
        const s = setup({
            [`POST ${path('socios/nova/authorize')}`]: () => json(200, { dotId: 'nova', status: 'active' }),
            [`DELETE ${path('socios/nova')}`]: () => json(200, after),
        });
        expect(await s.actions.letInSocio(ROOM, 'nova')).toEqual({ kind: 'done', value: null });
        expect(s.calls[0]!.init).toEqual({ method: 'POST', json: {} });
        expect(s.viewStale).toHaveBeenCalledTimes(1);
        expect(await s.actions.removeSocio(ROOM, 'nova')).toEqual({ kind: 'done', value: null });
        expect(s.viewChanged).toHaveBeenCalledWith(ROOM, after);
    });

    it('a role that changed meanwhile is refused by its code, and the view is read again so the buttons go', async () => {
        const s = setup({
            [`DELETE ${path('members/u-bo')}`]: () =>
                json(403, { error: 'Only a room admin can do that.', code: 'not_admin' }),
            [`POST ${path('socios/nova/authorize')}`]: () =>
                json(403, { error: 'Only an admin can change this.', code: 'access.admin_only' }),
            [`GET ${path('invitable')}`]: () => json(403, { code: 'not_admin' }),
            [`DELETE ${path('members/u-cy')}`]: () => json(404, { code: 'not_found' }),
        });
        expect(await s.actions.removeMember(ROOM, 'u-bo')).toEqual({ kind: 'refused', reason: 'not_admin' });
        expect(await s.actions.letInSocio(ROOM, 'nova')).toEqual({ kind: 'refused', reason: 'access.admin_only' });
        expect(await s.actions.invitable(ROOM)).toEqual({ kind: 'refused', reason: 'not_admin' });
        expect(await s.actions.removeMember(ROOM, 'u-cy')).toEqual({ kind: 'gone' });
        expect(s.viewStale).toHaveBeenCalledTimes(4);
        expect(s.viewChanged).not.toHaveBeenCalled();
    });

    it('sends nothing offline, and one request per room at a time', async () => {
        const s = setup({});
        await Promise.resolve();
        s.network.set(OFFLINE);
        expect(await s.actions.invite(ROOM, 'u-bo', 'member')).toEqual({ kind: 'blocked', reason: 'offline' });
        expect(await s.actions.leave(ROOM, { kind: 'leave' })).toEqual({ kind: 'blocked', reason: 'offline' });
        expect(s.calls).toEqual([]);
        expect(s.viewStale).not.toHaveBeenCalled();

        let release = () => {};
        const held = setup({
            [`DELETE ${path('members/u-bo')}`]: () =>
                new Promise<Response>((resolve) => {
                    release = () => resolve(json(200, view()));
                }),
        });
        const first = held.actions.removeMember(ROOM, 'u-bo');
        await Promise.resolve();
        expect(held.actions.busy(ROOM)).toBe(true);
        expect(await held.actions.leave(ROOM, { kind: 'leave' })).toEqual({ kind: 'busy' });
        release();
        expect(await first).toEqual({ kind: 'done', value: null });
        expect(held.left).not.toHaveBeenCalled();
    });
});

describe('leaving', () => {
    it('leaves, then the room goes from the phone and its screens', async () => {
        const s = setup({ [`POST ${path('leave')}`]: () => json(200, { ok: true }) });
        const heard = vi.fn();
        s.leaves.subscribe(() => heard(s.leaves.generation(ROOM), s.left.mock.calls.length));
        expect(await s.actions.leave(ROOM, { kind: 'leave' })).toEqual({ kind: 'done', value: null });
        expect(s.calls).toEqual([{ url: path('leave'), init: { method: 'POST', json: {} } }]);
        expect(s.left).toHaveBeenCalledWith(ROOM);
        expect(s.leaves.standing(ROOM)).toBe(true);
        // Marked before `left` drops the room: no confirmation can write it back in between.
        expect(heard).toHaveBeenCalledExactlyOnceWith(1, 0);
    });

    it('the only admin hands the role on first, then leaves', async () => {
        const handed = view({ members: [] });
        const s = setup({
            [`PATCH ${path('members/u-bo')}`]: () => json(200, handed),
            [`POST ${path('leave')}`]: () => json(200, { ok: true }),
        });
        expect(await s.actions.leave(ROOM, { kind: 'handover', successor: 'u-bo' })).toEqual({
            kind: 'done',
            value: null,
        });
        expect(s.calls.map((call) => [call.init?.method, call.url, call.init?.json])).toEqual([
            ['PATCH', path('members/u-bo'), { role: 'admin' }],
            ['POST', path('leave'), {}],
        ]);
        expect(s.viewChanged).toHaveBeenCalledWith(ROOM, handed);
        expect(s.left).toHaveBeenCalledTimes(1);
    });

    it('a refused hand-over leaves nothing, and a refused leave keeps the room', async () => {
        const s = setup({
            [`PATCH ${path('members/u-bo')}`]: () => json(404, { code: 'not_found' }),
            [`POST ${path('leave')}`]: () => json(409, { code: 'last_admin' }),
        });
        expect(await s.actions.leave(ROOM, { kind: 'handover', successor: 'u-bo' })).toEqual({ kind: 'gone' });
        expect(s.calls).toHaveLength(1);
        expect(await s.actions.leave(ROOM, { kind: 'leave' })).toEqual({ kind: 'refused', reason: 'last_admin' });
        expect(s.left).not.toHaveBeenCalled();
        expect(s.leaves.generation(ROOM)).toBe(0);
        expect(s.leaves.standing(ROOM)).toBe(false);
        expect(s.viewStale).toHaveBeenCalledTimes(2);
    });

    it('the only person archives the room instead and stays in it', async () => {
        const archived = view({ archivedAt: 5 });
        const s = setup({ [`POST ${path('archive')}`]: () => json(200, archived) });
        expect(await s.actions.leave(ROOM, { kind: 'archive' })).toEqual({ kind: 'done', value: null });
        expect(s.viewChanged).toHaveBeenCalledWith(ROOM, archived);
        expect(s.listChanged).toHaveBeenCalledTimes(1);
        expect(s.left).not.toHaveBeenCalled();
    });

    it('accepting an invite to the room again here ends the leave; its generation stays', async () => {
        const s = setup({
            [`POST ${path('leave')}`]: () => json(200, { ok: true }),
            [`POST ${path('accept')}`]: () => json(200, view()),
        });
        await s.actions.leave(ROOM, { kind: 'leave' });
        expect(s.leaves.standing(ROOM)).toBe(true);
        await s.actions.accept(ROOM, 1);
        expect(s.leaves.standing(ROOM)).toBe(false);
        expect(s.leaves.generation(ROOM)).toBe(1);
    });
});

describe('a leave’s late answers', () => {
    async function stores() {
        const directory = mkdtempSync(join(tmpdir(), 'socio-room-leave-'));
        const { db } = await openCacheDb(createNodeSqliteDriver(), directory, CACHE_KEY);
        let answer: (response: Response) => void = () => {};
        let reads = 0;
        const fetch: AuthedFetch = async () => {
            reads += 1;
            return new Promise<Response>((resolve) => {
                answer = resolve;
            });
        };
        // As the scope wires them: the cache asks the leaves before each confirmation, and a view
        // answer or a pull that lists the room again ends a leave.
        const leaves = createRoomLeaves();
        const views = createRoomViews({ db, fetch, onValue: (roomId) => leaves.member(roomId) });
        const cache = await openSnapshotCache({
            db,
            definitions: SHELL_SNAPSHOTS,
            now: () => 1_000,
            admits: leaves.admits,
        });
        const stop = followMembership(leaves, cache);
        /** What the scope does once the server took a leave. */
        const leave = async () => {
            leaves.leave(ROOM);
            await forgetRoom({ views, cache }, ROOM);
        };
        return {
            db,
            views,
            cache,
            leaves,
            leave,
            answer: (response: Response) => answer(response),
            reads: () => reads,
            async close() {
                stop();
                await views.close();
                await cache.close();
                await db.close();
                rmSync(directory, { recursive: true, force: true });
            },
        };
    }

    const workspace = (conversations: unknown[]) =>
        WORKSPACE_SNAPSHOT.split({ user: { id: 'u-ana' }, conversations, spaces: [], dots: [] });
    const roomRow = { id: ROOM, kind: 'room', title: 'Launch', dotId: 'sebas', unread: 4 };

    it('a view read that started before the leave stores nothing', async () => {
        const s = await stores();
        await s.views.put(ROOM, view());
        const item = s.views.item(ROOM);
        const release = item.use();
        const reading = item.refresh();
        await vi.waitFor(() => expect(s.reads()).toBe(1));
        await forgetRoom({ views: s.views, cache: s.cache }, ROOM);
        s.answer(json(200, view({ title: 'Late' })));
        await reading;
        release();
        await s.views.flush();
        expect(await s.views.stored(ROOM)).toBe(false);
        expect(s.views.peek(ROOM)?.state.value ?? null).toBeNull();
        await s.close();
    });

    it('a shell pull that started before the leave doesn’t bring the room back; a later one is the truth', async () => {
        const s = await stores();
        s.cache.applySnapshot(WORKSPACE_SNAPSHOT, '', s.cache.beginPull(), workspace([roomRow]), null);
        expect(s.cache.rows(CONVERSATIONS).has(ROOM)).toBe(true);
        const before = s.cache.beginPull();
        await forgetRoom({ views: s.views, cache: s.cache }, ROOM);
        expect(s.cache.rows(CONVERSATIONS).has(ROOM)).toBe(false);
        // The pull's answer was made before the server took the leave: it still lists the room.
        s.cache.applySnapshot(WORKSPACE_SNAPSHOT, '', before, workspace([roomRow]), null);
        expect(s.cache.rows(CONVERSATIONS).has(ROOM)).toBe(false);
        // A pull after it no longer lists it.
        s.cache.applySnapshot(WORKSPACE_SNAPSHOT, '', s.cache.beginPull(), workspace([]), null);
        expect(s.cache.rows(CONVERSATIONS).has(ROOM)).toBe(false);
        await s.close();
    });

    it('a read mark’s hand-off captured before the leave doesn’t bring the room back', async () => {
        const s = await stores();
        s.cache.applySnapshot(WORKSPACE_SNAPSHOT, '', s.cache.beginPull(), workspace([roomRow]), null);
        const kind = roomReadKind({ cache: s.cache });
        const write = { row: {}, payload: { roomId: ROOM, seq: 30 } } as never;
        const context = {
            fetch: async () => json(200, { lastSeq: 30, unread: 0 }),
            signal: new AbortController().signal,
            resolve: () => null,
            claimed: () => false,
        } as never;
        // The mark went and its answer came; the outbox applies the hand-off later, after the leave.
        const done = (await kind.send(write, context)) as { action: string; handOff?: () => Promise<void> };
        expect(done.handOff).toBeDefined();
        await s.leave();
        await done.handOff!();
        expect(s.cache.rows(CONVERSATIONS).has(ROOM)).toBe(false);
        await s.cache.flush();
        const reopened = await openSnapshotCache({ db: s.db, definitions: SHELL_SNAPSHOTS, now: () => 2_000 });
        expect(reopened.rows(CONVERSATIONS).has(ROOM)).toBe(false);
        await reopened.close();
        await s.close();
    });

    it('no confirmation writes a left room’s row back (a rename’s answer), others’ and deletes still apply', async () => {
        const s = await stores();
        const other = { ...roomRow, id: 'room-2' };
        s.cache.applySnapshot(WORKSPACE_SNAPSHOT, '', s.cache.beginPull(), workspace([roomRow, other]), null);
        await s.leave();
        await s.cache.confirm({
            collection: CONVERSATIONS,
            scope: '',
            key: ROOM,
            value: { ...roomRow, title: 'Late' },
        });
        await s.cache.confirm({
            collection: CONVERSATIONS,
            scope: '',
            key: 'room-2',
            value: { ...other, title: 'Ok' },
        });
        expect(s.cache.rows(CONVERSATIONS).has(ROOM)).toBe(false);
        expect(JSON.parse(s.cache.rows(CONVERSATIONS).get('room-2')!.json).title).toBe('Ok');
        await s.cache.confirm({ collection: CONVERSATIONS, scope: '', key: 'room-2', deleted: true });
        expect(s.cache.rows(CONVERSATIONS).has('room-2')).toBe(false);
        await s.close();
    });

    it('joined again on another client: a pull begun after the leave lists the room and ends it', async () => {
        const s = await stores();
        s.cache.applySnapshot(WORKSPACE_SNAPSHOT, '', s.cache.beginPull(), workspace([roomRow]), null);
        const before = s.cache.beginPull();
        await s.leave();
        // An answer made before the leave: the room stays gone and the leave stands.
        s.cache.applySnapshot(WORKSPACE_SNAPSHOT, '', before, workspace([roomRow]), null);
        expect(s.leaves.standing(ROOM)).toBe(true);
        // Accepted on the web, then the phone refreshes: the list holds it, and its confirmations apply again.
        s.cache.applySnapshot(WORKSPACE_SNAPSHOT, '', s.cache.beginPull(), workspace([roomRow]), null);
        expect(s.cache.rows(CONVERSATIONS).has(ROOM)).toBe(true);
        expect(s.leaves.standing(ROOM)).toBe(false);
        expect(s.leaves.generation(ROOM)).toBe(1);
        await s.cache.confirm({ collection: CONVERSATIONS, scope: '', key: ROOM, value: { ...roomRow, unread: 0 } });
        expect(JSON.parse(s.cache.rows(CONVERSATIONS).get(ROOM)!.json).unread).toBe(0);
        await s.close();
    });

    it('a view read begun after the leave answering is a member’s answer: the leave ends', async () => {
        const s = await stores();
        await s.leave();
        const item = s.views.item(ROOM);
        const release = item.use();
        const reading = item.refresh();
        await vi.waitFor(() => expect(s.reads()).toBe(1));
        s.answer(json(200, view()));
        await reading;
        release();
        expect(s.leaves.standing(ROOM)).toBe(false);
        await s.close();
    });
});

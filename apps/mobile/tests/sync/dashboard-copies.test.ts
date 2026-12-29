import { afterEach, describe, expect, it } from 'vitest';

import type { DashboardResponse, DashboardRunResponse } from '@socio/shared/dashboards/api';
import { salesDashboard, salesRun } from '@socio/shared/dashboards/definition-fixtures';

import {
    createDashboardCopies,
    DASHBOARD_COPIES_KIND,
    dashboardCopyKey,
    pairedRun,
    spaceCopyPrefix,
    spaceOfKey,
    type StoredDashboard,
} from '../../src/sync/dashboard-copies';
import { readDashboardList } from '../../src/sync/dashboard-reader';
import { DashboardSourceError } from '../../src/sync/dashboard-source';
import { createPagesStore, type PagesStore } from '../../src/sync/page-store';

import { syncSetup } from './helpers';

// Dashboards as the phone last read them (CB-452), against a real cache.db:
// kept by their Space, read back by a new store (a cold start offline), the
// run drawn only against the definition version it ran with, and a Space the
// person lost drops its dashboards and their rows in the stored list, also
// when it went while the app was killed.

type Setup = Awaited<ReturnType<typeof syncSetup>>;
const open: Setup[] = [];
afterEach(async () => {
    for (const s of open.splice(0)) {
        await s.close().catch(() => {});
    }
});

const response = (id: string, spaceId: string | null, version = 3): DashboardResponse =>
    ({
        schema: 1,
        dashboard: {
            id,
            title: `Dashboard ${id}`,
            spaceId,
            ownerUserId: 'u1',
            status: 'published',
            version,
            updatedAt: 1,
            access: { edit: false, publish: false, delete: false },
            definition: salesDashboard,
        },
        state: null,
    }) as unknown as DashboardResponse;

const stored = (id: string, spaceId: string | null, run: DashboardRunResponse | null = salesRun): StoredDashboard => ({
    v: 1,
    kind: 'dashboard',
    dashboard: response(id, spaceId),
    tag: 'W/"3"',
    run,
    asked: run?.params ?? null,
    ranAt: 1_000,
    storedAt: 1_000,
});

async function setup() {
    const s = await syncSetup();
    open.push(s);
    const stores: PagesStore[] = [];
    const makeStore = () => {
        const store = createPagesStore({
            scopeId: `test-${stores.length}`,
            db: s.db,
            fetch: s.authed,
            signal: s.scope.signal,
            cache: s.cache,
            scheduler: () => null,
            viewState: { get: () => null, set: () => {} },
            outbox: () => null,
        });
        stores.push(store);
        return store;
    };
    const close = s.close.bind(s);
    s.close = async (options) => {
        for (const store of stores) {
            await store.close();
        }
        await close(options);
    };
    await s.workspace.pull('', null);
    const onDisk = async () =>
        (await s.db.all<{ key: string }>('SELECT key FROM rows WHERE collection = ?', [DASHBOARD_COPIES_KIND]))
            .map((row) => row.key)
            .sort();
    return Object.assign(s, { makeStore, onDisk });
}

describe('dashboard copies’ keys', () => {
    it('keys a personal dashboard alone and a Space’s under the Space, no key another’s prefix', () => {
        expect(dashboardCopyKey(null, 'db 1')).toBe('p/db%201/');
        expect(dashboardCopyKey('every/day', 'db1')).toBe('s/every%2Fday/db1/');
        expect(dashboardCopyKey('everyday', 'db1').startsWith(spaceCopyPrefix('everyday'))).toBe(true);
        expect(dashboardCopyKey('everyday2', 'db1').startsWith(spaceCopyPrefix('everyday'))).toBe(false);
        expect(spaceOfKey('s/every%2Fday/db1/')).toBe('every/day');
        expect(spaceOfKey('p/db1/')).toBeNull();
        expect(spaceOfKey('list')).toBeNull();
    });

    it('draws a stored run only against the definition version it ran with', () => {
        expect(pairedRun(salesRun, 3)).toBe(salesRun);
        expect(pairedRun(salesRun, 4)).toBeNull();
        expect(pairedRun(null, 3)).toBeNull();
    });
});

describe('dashboard copies on disk', () => {
    it('leaves no copy where a dashboard was once it moved, though the app restarted meanwhile', async () => {
        const s = await setup();
        await s.makeStore().dashboards.put(null, 'db1', stored('db1', null));
        await s.makeStore().dashboards.put(null, 'db2', stored('db2', null));
        const pages = s.makeStore().dashboards;
        // Read again from the Space it was shared to.
        await pages.put('everyday', 'db1', stored('db1', 'everyday'));
        await pages.flush();
        expect(await s.onDisk()).toEqual(['p/db2/', 's/everyday/db1/']);
        // Only listed there, never opened: its reader isn't told of a loss, for it is still theirs.
        const lost: string[] = [];
        pages.onLose((id) => lost.push(id));
        const dashboards = [response('db1', 'everyday').dashboard, response('db2', 'everyday').dashboard];
        await readDashboardList({ list: async () => ({ schema: 1 as const, dashboards }) }, pages, () => {}, {
            now: () => 5_000,
        });
        expect(lost).toEqual([]);
        await pages.flush();
        expect(await s.onDisk()).toEqual(['list', 's/everyday/db1/']);
        // So losing the Space leaves nothing of either.
        await pages.dropSpace('everyday');
        await pages.flush();
        expect(await s.onDisk()).toEqual(['list']);
    });

    it('drops what the server’s list no longer names, tells its reader, and keeps a copy newer than the list', async () => {
        const s = await setup();
        await s.makeStore().dashboards.put('everyday', 'unshared', stored('unshared', 'everyday'));
        // A cold start: the copy is found by its key.
        const pages = s.makeStore().dashboards;
        await pages.put('everyday', 'db1', stored('db1', 'everyday'));
        await pages.put(null, 'new', { ...stored('new', null), storedAt: 5_000 });
        const lost: string[] = [];
        pages.onLose((id, refused) => lost.push(`${id} ${refused.code}`));
        const source = {
            list: async () => ({ schema: 1 as const, dashboards: [response('db1', 'everyday').dashboard] }),
        };
        await readDashboardList(source, pages, () => {}, { now: () => 5_000 });
        expect(lost).toEqual(['unshared dashboards.not_found']);
        await pages.flush();
        expect(await s.onDisk()).toEqual(['list', 'p/new/', 's/everyday/db1/']);
        // No answer drops nothing.
        const offline = async () => {
            throw new DashboardSourceError('offline', 'no answer');
        };
        await readDashboardList({ list: offline }, pages, () => {}, { now: () => 9_000 });
        expect(lost).toHaveLength(1);
    });

    it('keeps a dashboard with its run and the list, and a new store reads them back', async () => {
        const s = await setup();
        const pages = s.makeStore();
        await pages.dashboards.put('everyday', 'db1', stored('db1', 'everyday'));
        await pages.dashboards.put(null, 'mine', stored('mine', null));
        await pages.dashboards.putList({
            v: 1,
            kind: 'list',
            list: { schema: 1, dashboards: [response('db1', 'everyday').dashboard, response('mine', null).dashboard] },
            storedAt: 5,
        });
        await pages.flush();
        expect(await s.onDisk()).toEqual(['list', 'p/mine/', 's/everyday/db1/']);

        const cold = s.makeStore();
        const copy = await cold.dashboards.read('everyday', 'db1');
        expect(copy?.run?.version).toBe(3);
        expect(copy?.tag).toBe('W/"3"');
        expect((await cold.dashboards.readList())?.list.dashboards.map((row) => row.id)).toEqual(['db1', 'mine']);
        expect(await cold.dashboards.read(null, 'db1')).toBeNull();
    });

    it('moves a dashboard’s copy when it is kept under another Space', async () => {
        const s = await setup();
        const pages = s.makeStore();
        await pages.dashboards.put(null, 'db1', stored('db1', null));
        await pages.dashboards.put('everyday', 'db1', stored('db1', 'everyday'));
        await pages.flush();
        expect(await s.onDisk()).toEqual(['s/everyday/db1/']);
        await pages.dashboards.drop('everyday', 'db1');
        await pages.flush();
        expect(await s.onDisk()).toEqual([]);
    });

    it('drops a lost Space’s dashboards and its rows in the stored list', async () => {
        const s = await setup();
        const pages = s.makeStore();
        await pages.dashboards.put('everyday', 'db1', stored('db1', 'everyday'));
        await pages.dashboards.put(null, 'mine', stored('mine', null));
        await pages.dashboards.putList({
            v: 1,
            kind: 'list',
            list: { schema: 1, dashboards: [response('db1', 'everyday').dashboard, response('mine', null).dashboard] },
            storedAt: 5,
        });
        await pages.flush();

        s.server.change('workspace', (data) => {
            data.spaces = [];
        });
        await s.workspace.pull('', s.workspace.cursor());
        await pages.flush();
        await expect.poll(() => s.onDisk()).toEqual(['list', 'p/mine/']);
        await expect
            .poll(async () => (await pages.dashboards.readList())?.list.dashboards.map((row) => row.id))
            .toEqual(['mine']);
    });

    it('counts a lost dashboard, tells its readers, and keeps nothing read before it', async () => {
        const s = await setup();
        const pages = s.makeStore();
        await pages.dashboards.put('everyday', 'db1', stored('db1', 'everyday'));
        const heard: string[] = [];
        const stop = pages.dashboards.onLose((id) => heard.push(id));
        const since = pages.dashboards.mark();
        await pages.dashboards.lose(undefined, 'db1', new DashboardSourceError('refused', 'gone', 404));
        expect(heard).toEqual(['db1']);
        expect(await pages.dashboards.read('everyday', 'db1')).toBeNull();
        expect(pages.dashboards.droppedSince('everyday', since, 'db1')).toBe(true);
        expect(pages.dashboards.droppedSince('everyday', since, 'db2')).toBe(false);
        expect(await pages.dashboards.put('everyday', 'db1', stored('db1', 'everyday'), since)).toBe(false);
        expect(await pages.dashboards.read('everyday', 'db1')).toBeNull();
        stop();
    });

    it('finds a Space dashboard’s copy after a restart without the list, and a loss drops every copy of it', async () => {
        const s = await setup();
        const pages = s.makeStore();
        await pages.dashboards.put('everyday', 'db1', stored('db1', 'everyday'));
        await pages.dashboards.put(null, 'mine', stored('mine', null));
        await pages.flush();
        expect(await s.onDisk()).toEqual(['p/mine/', 's/everyday/db1/']);

        const cold = s.makeStore();
        expect(await cold.dashboards.locate('db1')).toBe('everyday');
        expect(await cold.dashboards.locate('mine')).toBeNull();
        expect(await cold.dashboards.locate('other')).toBeUndefined();
        // A refusal that names no Space, or the wrong one, still drops the copy wherever it was kept.
        await cold.dashboards.lose(null, 'db1', new DashboardSourceError('refused', 'gone', 404));
        await cold.flush();
        expect(await s.onDisk()).toEqual(['p/mine/']);
        expect(await cold.dashboards.read('everyday', 'db1')).toBeNull();
    });

    it('drops every copy with the flag off, tells readers, and keeps nothing read before it', async () => {
        const s = await setup();
        const pages = s.makeStore();
        await pages.dashboards.put(null, 'mine', stored('mine', null));
        await pages.dashboards.put('everyday', 'db1', stored('db1', 'everyday'));
        const heard: (string | null)[] = [];
        const stop = pages.dashboards.onDropSpace((spaceId) => heard.push(spaceId));
        const since = pages.dashboards.mark();
        await pages.dashboards.dropList(true);
        expect(heard).toEqual([null]);
        expect(await pages.dashboards.read(null, 'mine')).toBeNull();
        expect(await pages.dashboards.read('everyday', 'db1')).toBeNull();
        expect(pages.dashboards.droppedSince(null, since)).toBe(true);
        expect(await pages.dashboards.put(null, 'mine', stored('mine', null), since)).toBe(false);
        expect(await pages.dashboards.read(null, 'mine')).toBeNull();
        expect(await pages.dashboards.put(null, 'mine', stored('mine', null), pages.dashboards.mark())).toBe(true);
        stop();
    });

    it('keeps nothing a read began before its Space was dropped, and tells readers at once', async () => {
        const s = await setup();
        const pages = s.makeStore();
        const heard: (string | null)[] = [];
        const stop = pages.dashboards.onDropSpace((spaceId) => heard.push(spaceId));
        const since = pages.dashboards.mark();
        await pages.dashboards.dropSpace('everyday');
        expect(heard).toEqual(['everyday']);
        expect(pages.dashboards.droppedSince('everyday', since)).toBe(true);
        expect(pages.dashboards.droppedSince(null, since)).toBe(false);
        expect(await pages.dashboards.put('everyday', 'db1', stored('db1', 'everyday'), since)).toBe(false);
        expect(await pages.dashboards.put(null, 'mine', stored('mine', null), since)).toBe(true);
        await pages.dashboards.putList(
            {
                v: 1,
                kind: 'list',
                list: {
                    schema: 1,
                    dashboards: [response('db1', 'everyday').dashboard, response('mine', null).dashboard],
                },
                storedAt: 5,
            },
            since,
        );
        await pages.flush();
        expect(await s.onDisk()).toEqual(['list', 'p/mine/']);
        expect((await pages.dashboards.readList())?.list.dashboards.map((row) => row.id)).toEqual(['mine']);
        // A read begun after the drop keeps its copy.
        expect(await pages.dashboards.put('everyday', 'db1', stored('db1', 'everyday'), pages.dashboards.mark())).toBe(
            true,
        );
        stop();
    });

    it('drops them as the store opens when the Space went while the app was killed', async () => {
        const s = await setup();
        const pages = s.makeStore();
        await pages.dashboards.put('everyday', 'db1', stored('db1', 'everyday'));
        await pages.close();
        expect(await s.onDisk()).toEqual(['s/everyday/db1/']);

        s.server.change('workspace', (data) => {
            data.spaces = [];
        });
        await s.workspace.pull('', s.workspace.cursor());
        const reopened = s.makeStore();
        await reopened.flush();
        await expect.poll(() => s.onDisk()).toEqual([]);
    });
});

describe('a dashboard that moved, whose new copy can’t be kept', () => {
    /** Copies over a disk that refuses every new row while it is full; deleting still works. */
    async function onDisk() {
        const s = await syncSetup();
        open.push(s);
        let full = false;
        const db = new Proxy(s.db, {
            get(target, name) {
                if (name !== 'transaction') {
                    const own = Reflect.get(target, name) as unknown;
                    return typeof own === 'function' ? own.bind(target) : own;
                }
                return (work: (tx: { run: (...args: unknown[]) => unknown }) => Promise<unknown>) =>
                    target.transaction((tx) =>
                        work(
                            new Proxy(tx, {
                                get(on, key) {
                                    const own = Reflect.get(on, key) as (...args: unknown[]) => unknown;
                                    return (...args: unknown[]) => {
                                        if (full && key === 'run' && /^\s*INSERT INTO rows/i.test(String(args[0]))) {
                                            throw new Error('database or disk is full');
                                        }
                                        return own.apply(on, args);
                                    };
                                },
                            }) as never,
                        ),
                    );
            },
        });
        const copies = createDashboardCopies({ db, fetch: s.authed });
        await copies.put('everyday', 'd1', stored('d1', 'everyday'));
        await copies.flush();
        const kept = async () => {
            await copies.flush();
            const rows = await s.db.all<{ key: string }>('SELECT key FROM rows WHERE collection = ?', [
                DASHBOARD_COPIES_KIND,
            ]);
            return rows.map((row) => row.key);
        };
        expect(await kept()).toEqual(['s/everyday/d1/']);
        return { s, db, copies, kept, fill: () => (full = true) };
    }

    it('leaves none where it was: the disk is full', async () => {
        const { copies, kept, fill } = await onDisk();
        fill();
        await expect(copies.put(null, 'd1', stored('d1', null))).rejects.toThrow('full');
        expect(await kept()).toEqual([]);
        await copies.close();
    });

    it('leaves none where it was: the new one is over the size kept', async () => {
        const { copies, kept } = await onDisk();
        const large = stored('d1', null);
        const definition = { ...salesDashboard, description: 'x'.repeat(4 * 1024 * 1024) };
        await copies.put(null, 'd1', {
            ...large,
            dashboard: { ...large.dashboard, dashboard: { ...large.dashboard.dashboard, definition } },
        });
        expect(await kept()).toEqual([]);
        await copies.close();
    });

    it('still loses it with its Space, and once the list says it moved, on a full disk after a restart', async () => {
        for (const goes of ['space', 'list'] as const) {
            const { s, db, copies, kept, fill } = await onDisk();
            await copies.close();
            fill();
            const later = createDashboardCopies({ db, fetch: s.authed });
            await (goes === 'space' ? later.dropSpace('everyday') : later.keepListed(new Map([['d1', null]]), 2_000));
            await later.flush();
            expect(await kept()).toEqual([]);
            await later.close();
        }
    });
});

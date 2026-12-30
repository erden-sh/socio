import { afterEach, describe, expect, it } from 'vitest';

import { DASHBOARD_ROUTE_CODES, type DashboardResponse, type DashboardRunResponse } from '@socio/shared/dashboards/api';
import { salesDashboard, salesDetail, salesRun } from '@socio/shared/dashboards/definition-fixtures';

import type { SqlStatements } from '../../src/data';
import { dashboardScreen, LAST_SCREEN_KEY, preloadKeptDashboard } from '../../src/shell/last-screen';
import {
    createDashboardCopies,
    DASHBOARD_COPIES_KIND,
    type DashboardCopies,
    dashboardCopyKey,
    pairedRun,
    rowOf,
    spaceCopyPrefix,
    spaceOfKey,
    type StoredDashboard,
} from '../../src/sync/dashboard-copies';
import { createDashboardReader, readDashboardList } from '../../src/sync/dashboard-reader';
import { type DashboardSource, DashboardSourceError } from '../../src/sync/dashboard-source';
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

/** Hears a dashboard from the server, as asked just now, and its run. */
const hear = (copies: DashboardCopies, id: string, spaceId: string | null, version = 3) => {
    const copy = { ...stored(id, spaceId), dashboard: response(id, spaceId, version) };
    const decision = copies.hearDashboard(copy, copies.ask());
    copies.keep(copy, 'ran');
    return decision;
};
const hearList = (copies: DashboardCopies, ...rows: DashboardResponse[]) =>
    copies.hear({ kind: 'list', rows: rows.map(({ dashboard }) => rowOf(dashboard)), readAt: 5 }, copies.ask());
const refusal = new DashboardSourceError('refused', 'gone', 404, DASHBOARD_ROUTE_CODES.notFound);
const refuse = (copies: DashboardCopies, id: string) =>
    copies.hear({ kind: 'refused', id }, copies.ask(), { refused: refusal });

describe('dashboard copies on disk', () => {
    it('keeps a dashboard with its run and the list, and a new store reads them back, unheard of yet', async () => {
        const s = await setup();
        const pages = s.makeStore();
        hear(pages.dashboards, 'db1', 'everyday');
        hear(pages.dashboards, 'mine', null);
        hearList(pages.dashboards, response('db1', 'everyday'), response('mine', null));
        await pages.dashboards.flush();
        expect(await s.onDisk()).toEqual(['list', 'p/mine/', 's/everyday/db1/']);

        const cold = s.makeStore().dashboards;
        const copy = await cold.load('db1');
        expect(copy?.run?.version).toBe(3);
        expect(copy?.tag).toBe('W/"3"');
        expect(cold.known().dashboards.get('db1')?.heard).toBe(0);
        expect(cold.known().list).toMatchObject({ readAt: 5, rows: [{ id: 'db1' }, { id: 'mine' }] });
        expect(await cold.load('other')).toBeNull();
    });

    it('keeps one with a figure of another day where an app that can’t say the day doesn’t find it', async () => {
        const s = await setup();
        const first = s.makeStore();
        const [name, answer] = Object.entries(salesRun.blocks).find(
            ([, one]) => one.status === 'ok' && one.result.rows[0],
        )!;
        const result = answer.status === 'ok' ? answer.result : undefined;
        const withNote = (note: object) => {
            const [row, ...rows] = result!.rows;
            const noted = { ...result!, rows: [{ ...row!, recorded: { net: note } }, ...rows] };
            return {
                ...salesRun,
                blocks: { ...salesRun.blocks, [name]: { status: 'ok', result: noted } },
            } as DashboardRunResponse;
        };
        const runs = {
            plain: salesRun,
            none: withNote({ notSampled: {} }),
            other: withNote({ sampledOn: '2026-11-28' }),
        };
        for (const [id, run] of Object.entries(runs)) {
            const copy = stored(id, null, run);
            first.dashboards.hearDashboard(copy, first.dashboards.ask());
            first.dashboards.keep(copy, 'ran');
        }
        await first.dashboards.flush();
        const rows = await s.db.all<{ key: string; json: string }>('SELECT key, json FROM rows WHERE collection = ?', [
            DASHBOARD_COPIES_KIND,
        ]);
        // Builds before this one take only a copy whose `v` is 1.
        const versions = rows.flatMap(({ key, json }) => (key === 'list' ? [] : [[key, JSON.parse(json).v]]));
        expect(Object.fromEntries(versions)).toEqual({ 'p/plain/': 1, 'p/none/': 1, 'p/other/': 2 });
        // This one reads all of them back, offline.
        const second = s.makeStore();
        for (const [id, run] of Object.entries(runs)) {
            expect((await second.dashboards.load(id))?.run).toEqual(run);
        }
    });

    it('leaves no copy where a dashboard was once it moved, though the app restarted meanwhile', async () => {
        const s = await setup();
        const before = s.makeStore().dashboards;
        hear(before, 'db1', null);
        hear(before, 'db2', null);
        await before.flush();
        const copies = s.makeStore().dashboards;
        // Read again from the Space it was shared to; the other only listed there, never opened.
        hear(copies, 'db1', 'everyday');
        const { lost } = hearList(copies, response('db1', 'everyday'), response('db2', 'everyday'));
        expect(lost).toEqual([]);
        await copies.flush();
        expect(await s.onDisk()).toEqual(['list', 's/everyday/db1/']);
        await copies.dropSpace('everyday');
        await copies.flush();
        expect(await s.onDisk()).toEqual(['list']);
    });

    it('drops what the server’s list no longer names, of this start or an earlier one, and tells its reader', async () => {
        const s = await setup();
        const before = s.makeStore().dashboards;
        hear(before, 'earlier', 'everyday');
        await before.flush();
        const copies = s.makeStore().dashboards;
        hear(copies, 'db1', 'everyday');
        hear(copies, 'unshared', 'everyday');
        const lost: string[] = [];
        copies.onChange((change) => lost.push(...change.lost));
        hearList(copies, response('db1', 'everyday'));
        expect(lost).toEqual(['unshared']);
        await copies.flush();
        expect(await s.onDisk()).toEqual(['list', 's/everyday/db1/']);
    });

    it('drops a lost Space’s dashboards and its rows in the stored list', async () => {
        const s = await setup();
        const pages = s.makeStore();
        hear(pages.dashboards, 'db1', 'everyday');
        hear(pages.dashboards, 'mine', null);
        hearList(pages.dashboards, response('db1', 'everyday'), response('mine', null));
        await pages.dashboards.flush();

        s.server.change('workspace', (data) => {
            data.spaces = [];
        });
        await s.workspace.pull('', s.workspace.cursor());
        await expect.poll(() => s.onDisk()).toEqual(['list', 'p/mine/']);
        await pages.dashboards.flush();
        const later = s.makeStore().dashboards;
        await later.ready;
        expect(later.known().list?.rows?.map((row) => row.id)).toEqual(['mine']);
    });

    it('drops them as the store opens when the Space went while the app was killed', async () => {
        const s = await setup();
        const pages = s.makeStore();
        hear(pages.dashboards, 'db1', 'everyday');
        await pages.dashboards.flush();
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

    it('takes a refused list off the disk, and keeps the dashboards when only the list was refused', async () => {
        const s = await setup();
        const { dashboards: copies } = s.makeStore();
        hear(copies, 'mine', null);
        hearList(copies, response('mine', null));
        await copies.flush();
        copies.hear({ kind: 'list-refused', all: false }, copies.ask(), { refused: refusal });
        await copies.flush();
        expect(await s.onDisk()).toEqual(['p/mine/']);
        expect(copies.held('mine')).not.toBeNull();
    });

    it('drops every copy with the flag off, tells readers, and says why there is no list', async () => {
        const s = await setup();
        const { dashboards: copies } = s.makeStore();
        hear(copies, 'mine', null);
        hear(copies, 'db1', 'everyday');
        const lost: string[] = [];
        copies.onChange((change) => lost.push(...change.lost));
        copies.hear({ kind: 'list-refused', all: true }, copies.ask(), { refused: refusal });
        expect(lost).toEqual(['mine', 'db1']);
        expect(copies.held('mine')).toBeNull();
        expect(copies.listRefusal()).toBe(refusal);
        await copies.flush();
        expect(await s.onDisk()).toEqual([]);
        // Turned on again: what is read from then on is kept.
        expect(hear(copies, 'mine', null).stands).toBe(true);
        await copies.flush();
        expect(await s.onDisk()).toEqual(['p/mine/']);
    });
});

/** Copies over a disk whose next removal or write waits, once `hold` is called, and that can be full. */
async function slowDisk(s: Setup) {
    let held: Promise<void> | null = null;
    let skip = 0;
    let reached = () => {};
    let full = false;
    let order: string[] = [];
    const db = new Proxy(s.db, {
        get(target, name) {
            if (name !== 'transaction') {
                const own = Reflect.get(target, name) as unknown;
                return typeof own === 'function' ? own.bind(target) : own;
            }
            return async (work: (tx: SqlStatements) => Promise<unknown>) => {
                const wait = skip === 0 ? held : null;
                held = skip === 0 ? null : held;
                skip = Math.max(0, skip - 1);
                if (wait !== null) {
                    reached();
                    await wait;
                }
                return target.transaction((tx) =>
                    work({
                        ...tx,
                        all: tx.all.bind(tx),
                        get: tx.get.bind(tx),
                        run: (sql, args) => {
                            if (/^\s*INSERT INTO rows/i.test(sql)) {
                                if (full) {
                                    throw new Error('database or disk is full');
                                }
                                order.push(`write ${String(args?.[2])}`);
                            } else if (/^\s*DELETE FROM rows/i.test(sql)) {
                                order.push('delete');
                            }
                            return tx.run(sql, args);
                        },
                    } as SqlStatements),
                );
            };
        },
    });
    const errors: unknown[] = [];
    const make = () => createDashboardCopies({ db, onError: (error) => errors.push(error) });
    return {
        make,
        errors,
        fill: () => (full = true),
        written: () => order,
        clear: () => (order = []),
        /** Holds the next removal, or the write that follows it; `waiting` resolves once it waits. */
        hold(what: 'removal' | 'write') {
            skip = what === 'write' ? 1 : 0;
            let release = () => {};
            held = new Promise<void>((resolve) => (release = resolve));
            const waiting = new Promise<void>((resolve) => (reached = resolve));
            return { waiting, release: () => release() };
        },
    };
}

describe('a start onto the dashboard last shown', () => {
    const start = async (pages: PagesStore, id: string) => {
        const values = new Map<string, string>([[LAST_SCREEN_KEY, dashboardScreen(id)]]);
        const viewState = {
            get: (key: string) => values.get(key) ?? null,
            set: (key: string, value: string) => void values.set(key, value),
        };
        await preloadKeptDashboard({ viewState, pages });
        return values.get(LAST_SCREEN_KEY);
    };

    it('opens it from its copy, read before the first frame', async () => {
        const s = await setup();
        const pages = s.makeStore();
        hear(pages.dashboards, 'db1', 'everyday');
        await pages.dashboards.flush();
        const cold = s.makeStore();
        expect(await start(cold, 'db1')).toBe('Dashboard/db1');
        expect(cold.dashboards.held('db1')?.run).not.toBeNull();
    });

    it('opens the list when it was lost, or the phone never had it', async () => {
        const s = await setup();
        const pages = s.makeStore();
        hear(pages.dashboards, 'db1', 'everyday');
        await pages.dashboards.flush();
        refuse(pages.dashboards, 'db1');
        await pages.dashboards.flush();
        const cold = s.makeStore();
        expect(await start(cold, 'db1')).toBe('Dashboards');
        expect(await start(cold, 'other')).toBe('Dashboards');
    });

    it('opens the list when its Space was left before', async () => {
        const s = await setup();
        const pages = s.makeStore();
        hear(pages.dashboards, 'db1', 'everyday');
        await pages.dashboards.flush();
        await pages.dashboards.dropSpace('everyday');
        await pages.dashboards.flush();
        expect(await start(s.makeStore(), 'db1')).toBe('Dashboards');
    });

    it('opens the list when its Space went while the app was killed, though its copy is still on disk', async () => {
        const s = await setup();
        const pages = s.makeStore();
        hear(pages.dashboards, 'db1', 'everyday');
        await pages.dashboards.flush();
        await pages.close();
        s.server.change('workspace', (data) => {
            data.spaces = [];
        });
        await s.workspace.pull('', s.workspace.cursor());
        expect(await s.onDisk()).toEqual(['s/everyday/db1/']);
        expect(await start(s.makeStore(), 'db1')).toBe('Dashboards');
    });
});

describe('the one queue to the disk', () => {
    it('removes first, and never writes a dashboard lost before its turn', async () => {
        const s = await setup();
        const disk = await slowDisk(s);
        const copies = disk.make();
        hear(copies, 'old', 'everyday');
        await copies.flush();
        disk.clear();
        const { waiting, release } = disk.hold('write');
        // The first write is under way as the rest is decided.
        hear(copies, 'db1', null);
        await waiting;
        hear(copies, 'db2', 'everyday');
        hear(copies, 'mine', null);
        void copies.dropSpace('everyday');
        // Lost while being written, or while waiting: nothing shows it from the moment it is heard.
        refuse(copies, 'db1');
        expect(copies.held('db1')).toBeNull();
        expect(copies.held('db2')).toBeNull();
        release();
        await copies.flush();
        expect(await s.onDisk()).toEqual(['p/mine/']);
        const written = disk.written().filter((step) => step.startsWith('write'));
        expect(written).toEqual(['write p/db1/', 'write p/mine/']);
        expect(disk.written().at(-1)).toBe('write p/mine/');
        await copies.close();
    });

    it('goes by what was decided last, however slow the disk: lost, then the person’s again', async () => {
        const s = await setup();
        const disk = await slowDisk(s);
        const copies = disk.make();
        const { waiting, release } = disk.hold('write');
        hear(copies, 'db1', null, 3);
        await waiting;
        refuse(copies, 'db1');
        hear(copies, 'db1', null, 4);
        release();
        await copies.flush();
        // A finished write or removal changes nothing that shows.
        expect(copies.held('db1')?.dashboard.dashboard.version).toBe(4);
        expect(copies.known().dashboards.get('db1')?.row.version).toBe(4);
        await copies.close();
        const later = disk.make();
        expect((await later.load('db1'))?.dashboard.dashboard.version).toBe(4);
        await later.close();
    });

    it('reads a copy only once the removals decided are through, and keeps nothing more with an older one', async () => {
        const s = await setup();
        const before = createDashboardCopies({ db: s.db });
        hear(before, 'db1', null);
        await before.flush();
        await before.close();
        const disk = await slowDisk(s);
        const copies = disk.make();
        await copies.ready;
        // The removal waits behind another dashboard's write.
        const { waiting, release } = disk.hold('write');
        hear(copies, 'other', null);
        await waiting;
        refuse(copies, 'db1');
        const loading = copies.load('db1');
        // Time enough to read it from the disk, were it not to wait.
        await new Promise((resolve) => setTimeout(resolve, 50));
        release();
        expect(await loading).toBeNull();

        hear(copies, 'db2', null, 4);
        copies.keep(stored('db2', null));
        expect(copies.held('db2')?.dashboard.dashboard.version).toBe(4);
        await copies.close();
    });

    it.each([
        ['refused', { kind: 'refused', id: 'db1' }],
        ['in a lost Space', { kind: 'space-lost', spaceId: 'everyday' }],
        ['off', { kind: 'list-refused', all: true }],
        ['not listed', { kind: 'list', rows: [], readAt: 5 }],
    ] as const)('never brings back a copy already in the store’s memory once it is %s', async (_why, loss) => {
        const s = await setup();
        const before = createDashboardCopies({ db: s.db });
        hear(before, 'db1', 'everyday');
        await before.flush();
        await before.close();
        const disk = await slowDisk(s);
        const copies = disk.make();
        // Loaded once, so reading it again needs no disk.
        expect(await copies.load('db1')).not.toBeNull();
        const { waiting, release } = disk.hold('write');
        hear(copies, 'other', null);
        await waiting;
        copies.hear(loss, copies.ask(), { refused: refusal });
        expect(await copies.load('db1')).toBeNull();
        release();
        await copies.close();
    });

    it('opens from the server when the copies can’t be read', async () => {
        const s = await setup();
        const errors: unknown[] = [];
        const db = new Proxy(s.db, {
            get(target, name) {
                const own = Reflect.get(target, name) as unknown;
                if (name === 'all') {
                    return (sql: string, args?: never) =>
                        sql.includes('SELECT DISTINCT key')
                            ? Promise.reject(new Error('disk I/O error'))
                            : target.all(sql, args);
                }
                return typeof own === 'function' ? own.bind(target) : own;
            },
        });
        const copies = createDashboardCopies({ db, onError: (error) => errors.push(error) });
        const source = {
            read: async () => ({ status: 'fresh', response: response('db1', null), tag: null }),
            run: async () => salesRun,
        } as unknown as DashboardSource;
        const reader = createDashboardReader({ source, copies, id: 'db1' });
        await reader.open();
        expect(reader.state()).toMatchObject({ from: 'server', run: { version: 3 } });
        expect(errors).toHaveLength(1);
        reader.close();
        await copies.close();
    });

    it('leaves nothing where a dashboard was when its new copy can’t be kept: the disk is full, or it is too large', async () => {
        for (const reason of ['full', 'large'] as const) {
            const s = await setup();
            const disk = await slowDisk(s);
            const copies = disk.make();
            hear(copies, 'db1', 'everyday');
            await copies.flush();
            if (reason === 'full') {
                disk.fill();
                hear(copies, 'db1', null, 4);
            } else {
                const large = response('db1', null, 4);
                const definition = { ...salesDashboard, description: 'x'.repeat(4 * 1024 * 1024) };
                copies.hearDashboard(
                    { ...stored('db1', null), dashboard: { ...large, dashboard: { ...large.dashboard, definition } } },
                    copies.ask(),
                );
            }
            await copies.flush();
            expect(await s.onDisk()).toEqual([]);
            expect(disk.errors).toHaveLength(reason === 'full' ? 1 : 0);
            await copies.close();
        }
    });

    it('starts again with a copy whose removal the app was killed before, which goes once the server refuses it', async () => {
        const s = await setup();
        const killed = await slowDisk(s);
        const copies = killed.make();
        hear(copies, 'db1', 'everyday');
        await copies.flush();
        // The removal waits for the disk, and the app never comes back to it.
        const { waiting } = killed.hold('removal');
        refuse(copies, 'db1');
        await waiting;
        expect(await s.onDisk()).toEqual(['s/everyday/db1/']);

        const offline = new DashboardSourceError('offline', 'no answer');
        const open = async (failure: DashboardSourceError) => {
            const seen: unknown[] = [];
            const later = createDashboardCopies({ db: s.db });
            const fails = () => Promise.reject(failure);
            const reader = createDashboardReader({
                source: { read: fails, run: fails, detail: fails } as unknown as DashboardSource,
                copies: later,
                id: 'db1',
            });
            reader.subscribe(() => seen.push(reader.state().run));
            await reader.open();
            const state = reader.state();
            reader.close();
            await later.flush();
            await later.close();
            return { seen, state };
        };
        // Offline: nobody can say, so it stays, with the offline note.
        const shown = await open(offline);
        expect(shown.state).toMatchObject({ from: 'stored', run: { version: 3 }, error: offline });
        expect(await s.onDisk()).toEqual(['s/everyday/db1/']);
        // Online: it shows at once, until the server's answer takes it from the screen and the disk.
        const refused = await open(refusal);
        expect(refused.seen.some((run) => run !== null)).toBe(true);
        expect(refused.state).toMatchObject({ dashboard: null, run: null, refused: refusal });
        expect(await s.onDisk()).toEqual([]);
    });
});

describe('a copy from before the app started', () => {
    const NAMES = ['read', 'run', 'detail', 'list'] as const;
    const orders = <T>(of: readonly T[]): T[][] =>
        of.length === 0
            ? [[]]
            : of.flatMap((first) => orders(of.filter((item) => item !== first)).map((rest) => [first, ...rest]));

    it('shows at once, and never stays after a refusal, whatever order the answers come in', async () => {
        const s = await setup();
        for (const order of orders(NAMES)) {
            const before = createDashboardCopies({ db: s.db });
            hear(before, 'db1', 'everyday');
            await before.flush();
            await before.close();

            // The run, the detail and the list were answered before the dashboard was lost; the read after.
            const copies = createDashboardCopies({ db: s.db });
            const answers = new Map<string, () => void>();
            const later = <T>(name: string, value: () => T) =>
                new Promise<T>((resolve, reject) => {
                    // Asked again, everything is refused.
                    if (answers.has(name)) {
                        reject(refusal);
                        return;
                    }
                    answers.set(name, () => {
                        try {
                            resolve(value());
                        } catch (error) {
                            reject(error as Error);
                        }
                    });
                });
            const refuses = () => {
                throw refusal;
            };
            const source = {
                read: () => later('read', refuses),
                run: () => later('run', () => salesRun),
                detail: () => later('detail', () => ({ ...salesDetail, version: 3 })),
                list: () =>
                    later('list', () => ({ schema: 1, dashboards: [rowOf(response('db1', 'everyday').dashboard)] })),
                saveState: async () => {},
            } as unknown as DashboardSource;
            const reader = createDashboardReader({ source, copies, id: 'db1' });
            const opening = reader.open();
            await expect.poll(() => reader.state().run).toEqual(salesRun);
            expect(reader.state().from).toBe('stored');
            reader.toggleRow('by_region', 'West');
            reader.choose('basis', 'accrual');
            const listing = readDashboardList(source, copies, () => {});
            await expect.poll(() => [...answers.keys()].sort()).toEqual([...NAMES].sort());
            for (const name of order) {
                answers.get(name)!();
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
            await Promise.all([opening, listing]);
            await expect.poll(() => reader.state().refused, { message: order.join() }).toBe(refusal);
            expect(reader.state(), order.join()).toMatchObject({ dashboard: null, run: null });
            reader.close();
            await copies.flush();
            expect(
                (await s.onDisk()).filter((key) => key !== 'list'),
                order.join(),
            ).toEqual([]);
            await copies.close();
        }
    });
});

describe('signed out, or another workspace open', () => {
    it('hears, tells and writes nothing more, but carries out the removals decided', async () => {
        const s = await setup();
        const disk = await slowDisk(s);
        const copies = disk.make();
        hear(copies, 'lost', null);
        await copies.flush();
        disk.clear();
        const told: string[] = [];
        copies.onChange((change) => told.push(change.copy?.dashboard.dashboard.id ?? 'lost'));
        const { waiting, release } = disk.hold('write');
        hear(copies, 'db1', null);
        await waiting;
        hear(copies, 'db2', null);
        refuse(copies, 'lost');
        const asked = copies.ask();
        const closing = copies.close();
        // Answers still out come after it.
        expect(copies.hearDashboard(stored('late', null), asked).stands).toBe(false);
        expect(copies.held('db1')).toBeNull();
        release();
        await closing;
        expect(copies.hearDashboard(stored('later', null), asked).stands).toBe(false);
        copies.keep(stored('db1', null));
        expect(told).toEqual(['db1', 'db2', 'lost']);
        // Only the write under way as it closed was finished.
        expect(disk.written().filter((step) => step.startsWith('write'))).toEqual(['write p/db1/']);
        expect(await s.onDisk()).toEqual(['p/db1/']);
        expect(await copies.load('db1')).toBeNull();
    });

    it('shows nothing on a screen still waiting for its answers', async () => {
        const s = await setup();
        const { dashboards: copies } = s.makeStore();
        let answer: (read: unknown) => void = () => {};
        const reading = new Promise((resolve) => (answer = resolve));
        const source = { read: () => reading, run: async () => salesRun } as unknown as DashboardSource;
        const reader = createDashboardReader({ source, copies, id: 'db1' });
        const opening = reader.open();
        await copies.close();
        answer({ status: 'fresh', response: response('db1', null), tag: null });
        await opening;
        expect(reader.state()).toMatchObject({ dashboard: null, run: null });
        reader.close();
    });
});

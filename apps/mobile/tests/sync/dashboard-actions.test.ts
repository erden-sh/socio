import { afterEach, describe, expect, it } from 'vitest';

import {
    DASHBOARD_ROUTE_CODES,
    type DashboardListResponse,
    type DashboardResponse,
    type DashboardSummary,
} from '@socio/shared/dashboards/api';
import { salesDashboard, salesDetail, salesRun } from '@socio/shared/dashboards/definition-fixtures';

import type { SqlConnection } from '../../src/data';
import type { AuthedFetch } from '../../src/net/authed-fetch';
import { createDashboardCopies, type DashboardCopies } from '../../src/sync/dashboard-copies';
import { createDashboardReader, type DashboardReader, readDashboardList } from '../../src/sync/dashboard-reader';
import {
    createLiveDashboardSource,
    type DashboardAction,
    type DashboardSource,
    DashboardSourceError,
} from '../../src/sync/dashboard-source';

import { syncSetup } from './helpers';

// Publish, Return to draft and Unshare on the phone: asked for with the
// dashboard as the server has it now, online only, and shown everywhere
// after (the open screen, another one, the list, the copies on a real
// cache.db), whatever was being read meanwhile. A refused action never drops
// a dashboard the person can still read.

const SPACE = 'everyday';
const PUBLISHED = {
    id: 'db1',
    title: 'Acme sales',
    spaceId: SPACE,
    ownerUserId: 'u1',
    status: 'published',
    version: 3,
    updatedAt: 1,
    canEdit: true,
    canPublish: false,
    canReturnToDraft: true,
    canUnshare: true,
} as const satisfies DashboardSummary;
const DRAFT = {
    ...PUBLISHED,
    status: 'draft',
    canPublish: true,
    canReturnToDraft: undefined,
} as unknown as DashboardSummary;

const refusal = (code: DashboardSourceError['code'], status = 409) =>
    new DashboardSourceError('refused', 'x', status, code);
const OFFLINE = new DashboardSourceError('offline', 'No answer.');

/** A server with one dashboard, which its actions change as the real one's do. */
function server(start: DashboardSummary = PUBLISHED) {
    let now: DashboardSummary = start;
    const asked: string[] = [];
    const holds = new Map<string, Promise<void>>();
    const fails = new Map<string, DashboardSourceError>();
    /** Applies the next action, then loses its answer. */
    let loseAnswer = false;
    let description = 'By month.';
    let people = 4;
    /** How many can't read the data, but the person asking: the server never counts them there. */
    let lacking = 1;
    const response = (): DashboardResponse => ({
        schema: 1,
        dashboard: { ...now, definition: { ...salesDashboard, description } },
        state: null,
    });
    /** As the server's: the version, the status and what the person may do. */
    const tagNow = () =>
        `v${now.version} ${now.status} ${[now.canEdit, now.canReturnToDraft, now.canUnshare].map(Boolean).join()}`;
    const heldFails = new Map<string, DashboardSourceError>();
    async function answer<T>(name: string, value: () => T): Promise<T> {
        asked.push(name);
        const at = value();
        const held = holds.get(name);
        await held;
        if (held !== undefined && heldFails.has(name)) {
            throw heldFails.get(name)!;
        }
        const failed = fails.get(name) ?? fails.get('all');
        if (failed !== undefined) {
            throw failed;
        }
        return at;
    }
    const source: DashboardSource = {
        list: () =>
            answer('list', (): DashboardListResponse => ({
                schema: 1,
                dashboards: [{ ...now, description }],
            })),
        read: (_id, tag) =>
            answer('read', () =>
                tag === tagNow()
                    ? { status: 'unchanged' as const }
                    : { status: 'fresh' as const, response: response(), tag: tagNow() },
            ),
        run: (_id, body) =>
            answer('run', () => ({
                ...salesRun,
                version: now.version,
                params: { ...salesRun.params, ...body.params },
            })),
        detail: () => answer('detail', () => ({ ...salesDetail, version: now.version })),
        saveState: () => answer('state', () => {}),
        audience: (_id, as) =>
            answer(as === undefined ? 'audience' : `audience ${as === 'published' ? as : as.space}`, () => ({
                schema: 1 as const,
                people,
                withoutData: Math.min(lacking, people - 1),
            })),
        async act(_id, action, baseVersion, to) {
            const name = `${action} ${baseVersion}`;
            asked.push(name);
            if (fails.has(name) || fails.has('all')) {
                throw (fails.get(name) ?? fails.get('all'))!;
            }
            now = {
                ...now,
                version: now.version + 1,
                ...(action === 'publish'
                    ? { status: 'published' as const, canPublish: false, canReturnToDraft: true as const }
                    : {}),
                ...(action === 'draft' ? { status: 'draft' as const, canPublish: true } : {}),
                ...(action === 'unshare' ? { spaceId: null } : {}),
                ...(action === 'share' ? { spaceId: to ?? null, canShare: undefined, canUnshare: true as const } : {}),
            };
            if (action === 'draft') {
                delete now.canReturnToDraft;
            }
            if (action === 'unshare') {
                delete now.canUnshare;
            }
            const after = response();
            await holds.get(name);
            if (loseAnswer) {
                throw OFFLINE;
            }
            return after;
        },
    };
    return {
        source,
        asked,
        fail: (name: string, error: DashboardSourceError | null) =>
            error === null ? fails.delete(name) : fails.set(name, error),
        /** What the held requests of a kind fail with, once let go. */
        failHeld: (name: string, error: DashboardSourceError) => heldFails.set(name, error),
        loseAnswers: () => {
            loseAnswer = true;
        },
        change: (next: Partial<DashboardSummary>, described = description) => {
            now = { ...now, ...next };
            description = described;
        },
        lacks(next: number) {
            lacking = next;
        },
        count: (next: number) => {
            people = next;
        },
        /** Lets the next requests of a kind go, those held already waiting on. */
        letNext: (name: string) => holds.delete(name),
        /** Holds one kind of request until the returned function is called. */
        hold(name: string) {
            let release = () => {};
            holds.set(
                name,
                new Promise<void>((resolve) => {
                    release = () => {
                        holds.delete(name);
                        resolve();
                    };
                }),
            );
            return release;
        },
    };
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

const noFetch: AuthedFetch = () => Promise.reject(new Error('Nothing reads by itself.'));

async function setup(start?: DashboardSummary) {
    const s = await syncSetup();
    cleanups.push(() => s.close().catch(() => {}));
    const makeCopies = () => {
        const copies = createDashboardCopies({ db: s.db, fetch: noFetch });
        cleanups.push(() => copies.close());
        return copies;
    };
    const copies = makeCopies();
    const fake = server(start);
    const spaceId = (start ?? PUBLISHED).spaceId;
    const reader = async (from: DashboardCopies = copies, at: string | null | undefined = spaceId) => {
        const made = createDashboardReader({ source: fake.source, copies: from, id: 'db1', spaceId: at });
        cleanups.push(() => made.close());
        await made.open();
        return made;
    };
    /** Closes the app: a new store over the same file. */
    const restart = async () => {
        await copies.flush();
        return makeCopies();
    };
    /** The copies, whose reads of a dashboard answer what they found once released. */
    const slowReads = () => {
        let release = () => {};
        let start = () => {};
        const started = new Promise<void>((resolve) => (start = resolve));
        const held = new Promise<void>((resolve) => (release = resolve));
        const slow: DashboardCopies = {
            ...copies,
            read: async (at, id) => {
                const found = await copies.read(at, id);
                start();
                await held;
                return found;
            },
        };
        return { copies: slow, started, release };
    };
    return { ...fake, db: s.db, copies, reader, restart, slowReads };
}

const shown = (reader: DashboardReader) => reader.state().dashboard!.dashboard;
const settled = (reader: DashboardReader) => expect.poll(() => reader.state().run?.version).toBe(shown(reader).version);

describe('asking', () => {
    it('counts the others who see it, and nobody for a draft or one in no Space', async () => {
        const s = await setup();
        const reader = await s.reader();
        expect(await reader.ask('unshare')).toMatchObject({ status: 'ready', others: 3, dashboard: { version: 3 } });
        s.fail('audience', new DashboardSourceError('failed', 'x', 500));
        expect(await reader.ask('draft')).toMatchObject({ status: 'ready', others: null });
        s.asked.length = 0;
        const draft = await setup(DRAFT);
        expect(await (await draft.reader()).ask('unshare')).toMatchObject({ status: 'ready', others: 0 });
        expect(draft.asked).not.toContain('audience');
    });

    it('counts who will see a draft once published, and never the owner alone an older server counts', async () => {
        const s = await setup(DRAFT);
        const reader = await s.reader();
        expect(await reader.ask('publish')).toMatchObject({ status: 'ready', others: 3, withoutData: 1 });
        expect(s.asked).toContain('audience published');
        // It ignores `as=published`, so it answers who sees the draft now.
        s.count(1);
        expect(await reader.ask('publish')).toMatchObject({ status: 'ready', others: null, withoutData: 0 });
        const own = await setup({ ...DRAFT, spaceId: null });
        expect(await (await own.reader()).ask('publish')).toMatchObject({ status: 'ready', others: 0 });
        expect(own.asked).not.toContain('audience published');
    });

    it('counts who gains access in a Space', async () => {
        const s = await setup({ ...PUBLISHED, spaceId: null, canUnshare: undefined, canShare: true });
        const reader = await s.reader();
        expect(await reader.ask('share')).toMatchObject({ status: 'ready' });
        expect(await reader.gain('sales')).toEqual({ others: 3, withoutData: 1 });
        s.fail('audience sales', OFFLINE);
        expect(await reader.gain('sales')).toBeNull();
    });

    it('says nobody else lacks the data when only the person asking does', async () => {
        const draft = await setup(DRAFT);
        draft.lacks(0);
        draft.count(2);
        expect(await (await draft.reader()).ask('publish')).toMatchObject({
            status: 'ready',
            others: 1,
            withoutData: 0,
        });
        const live = await setup({ ...PUBLISHED, spaceId: null, canUnshare: undefined, canShare: true });
        live.lacks(0);
        live.count(2);
        expect(await (await live.reader()).gain('sales')).toEqual({ others: 1, withoutData: 0 });
    });

    it('says it is offline, and sends nothing', async () => {
        const s = await setup();
        const reader = await s.reader();
        s.fail('all', OFFLINE);
        expect(await reader.ask('draft')).toEqual({ status: 'failed', error: OFFLINE });
        s.fail('all', null);
        s.fail('audience', OFFLINE);
        expect(await reader.ask('draft')).toEqual({ status: 'failed', error: OFFLINE });
        expect(s.asked.filter((name) => name.startsWith('draft'))).toEqual([]);
        expect(shown(reader).status).toBe('published');
    });

    it('asks nothing about a dashboard that changed since it was read: it shows it as it is now', async () => {
        const s = await setup();
        const reader = await s.reader();
        s.change({ version: 4, title: 'Acme net sales' });
        expect(await reader.ask('draft')).toEqual({ status: 'changed' });
        expect(shown(reader).title).toBe('Acme net sales');
        await settled(reader);
        // The right may go with no new version.
        s.change({ canUnshare: undefined });
        expect(await reader.ask('unshare')).toEqual({ status: 'changed' });
        expect(shown(reader).canUnshare).toBeUndefined();
    });

    it('asks nothing on an answer older than what another screen read meanwhile', async () => {
        // A new version, and the unchanged one (a 304).
        for (const version of [4, 3]) {
            const s = await setup(DRAFT);
            const [reader, other] = [await s.reader(), await s.reader()];
            s.change({ version });
            const release = s.hold('read');
            const asking = reader.ask('publish');
            await expect.poll(() => s.asked.filter((name) => name === 'read').length).toBe(3);
            s.letNext('read');
            s.change({ version: 5, title: 'Acme net sales' });
            await other.refresh();
            release();
            expect(await asking).toEqual({ status: 'changed' });
            expect(shown(reader)).toMatchObject({ version: 5, title: 'Acme net sales' });
        }
    });

    it('asks nothing when it changed while the people were counted', async () => {
        const s = await setup();
        const [reader, other] = [await s.reader(), await s.reader()];
        const release = s.hold('audience');
        const asking = reader.ask('draft');
        await expect.poll(() => s.asked.includes('audience')).toBe(true);
        await other.act('unshare', 3);
        release();
        expect(await asking).toEqual({ status: 'changed' });
    });
});

// tests/sync/dashboard-orders.test.ts finds most of these by chance; these are the ones it can miss.
describe('answers that cross', () => {
    /** A list source whose answers wait to be given, in any order. */
    const lists = () => {
        const waiting: ((rows: readonly DashboardSummary[]) => void)[] = [];
        const list = () =>
            new Promise<DashboardListResponse>((resolve) => {
                waiting.push((rows) => resolve({ schema: 1, dashboards: [...rows] }));
            });
        return { source: { list }, waiting };
    };
    /** Later than every copy these tests keep. */
    const now = () => Date.now() + 60_000;

    it('drops an older list heard after a newer one, and loses no dashboard it leaves out', async () => {
        const s = await setup();
        const reader = await s.reader();
        const { source, waiting } = lists();
        const rows: (number | undefined)[] = [];
        const older = readDashboardList(source, s.copies, (state) => rows.push(state.list?.dashboards.length), { now });
        const newer = readDashboardList(source, s.copies, () => {}, { now });
        await expect.poll(() => waiting.length).toBe(2);
        waiting[1]!([PUBLISHED]);
        await newer;
        waiting[0]!([]);
        expect((await older).loading).toBe(false);
        expect(rows.at(-1)).toBe(1);
        expect((await s.copies.readList())?.list.dashboards).toHaveLength(1);
        expect(shown(reader).version).toBe(3);
        expect(await s.copies.read(SPACE, 'db1')).not.toBeNull();
    });

    it('loses no dashboard an older list leaves out when a newer one names it while the older is written', async () => {
        const s = await setup();
        const reader = await s.reader();
        const { source, waiting } = lists();
        let written = () => {};
        const held = new Promise<void>((resolve) => (written = resolve));
        const slow: DashboardCopies = {
            ...s.copies,
            putList: async (...args) => {
                const putting = s.copies.putList(...args);
                await (args[0].list.dashboards.length === 0 ? held : putting);
            },
        };
        const older = readDashboardList(source, slow, () => {}, { now });
        const newer = readDashboardList(source, slow, () => {}, { now });
        await expect.poll(() => waiting.length).toBe(2);
        waiting[0]!([]);
        waiting[1]!([PUBLISHED]);
        await newer;
        written();
        await older;
        expect(shown(reader).version).toBe(3);
        expect(await s.copies.read(SPACE, 'db1')).not.toBeNull();
    });

    it('loses no dashboard to an older list whose clearing is under way when a newer one names it', async () => {
        const s = await setup();
        const reader = await s.reader();
        const { source, waiting } = lists();
        // The clearing reads each copy before it goes: the newer list is answered during that read.
        let clearing = () => {};
        const begun = new Promise<void>((resolve) => (clearing = resolve));
        const copies: DashboardCopies = {
            ...s.copies,
            keepListed: (listed, asked, old) => {
                const work = s.copies.keepListed(listed, asked, old);
                clearing();
                return work;
            },
        };
        const older = readDashboardList(source, copies, () => {}, { now });
        const newer = readDashboardList(source, copies, () => {}, { now });
        await expect.poll(() => waiting.length).toBe(2);
        waiting[0]!([]);
        await begun;
        waiting[1]!([PUBLISHED]);
        await Promise.all([older, newer]);
        expect(shown(reader).version).toBe(3);
        expect(await s.copies.read(SPACE, 'db1')).not.toBeNull();
    });

    /** The phone's store after a restart, whose next read of `rows` on disk waits, once `hold` is called. */
    async function heldStore(s: Awaited<ReturnType<typeof setup>>) {
        await s.copies.flush();
        let wait: { sql: RegExp; begun: () => void; held: Promise<void> } | null = null;
        const db: SqlConnection = new Proxy(s.db, {
            get(target, name) {
                const member = Reflect.get(target, name, target) as unknown;
                if (typeof member !== 'function') {
                    return member;
                }
                return async (...args: unknown[]) => {
                    const answer = await (member as (...a: unknown[]) => Promise<unknown>).apply(target, args);
                    if (wait !== null && typeof args[0] === 'string' && wait.sql.test(args[0])) {
                        const { begun, held } = wait;
                        wait = null;
                        begun();
                        await held;
                    }
                    return answer;
                };
            },
        });
        const copies = createDashboardCopies({ db, fetch: noFetch });
        cleanups.push(() => copies.close());
        const hold = (sql: RegExp) => {
            let release = () => {};
            const held = new Promise<void>((resolve) => (release = resolve));
            const begun = new Promise<void>((resolve) => (wait = { sql, begun: resolve, held }));
            return { begun, release: () => release() };
        };
        return { copies, hold };
    }
    const KEYS = /SELECT DISTINCT key FROM rows/;

    it('keeps a dashboard read again while the copies of its loss are still being found', async () => {
        const s = await setup();
        const { copies, hold } = await heldStore(s);
        const reader = await s.reader(copies);
        const finding = hold(KEYS);
        const losing = copies.lose(SPACE, 'db1', new DashboardSourceError('refused', 'x', 404));
        await finding.begun;
        await reader.refresh();
        finding.release();
        await losing;
        expect(shown(reader).version).toBe(3);
        expect((await copies.read(SPACE, 'db1'))?.dashboard.dashboard.version).toBe(3);
        expect(copies.newest('db1')).toBe(3);
    });

    it.each(['an action', 'a read'])(
        'keeps a dashboard %s answered for while a list’s clearing read its copy',
        async (by) => {
            const s = await setup();
            await s.reader();
            // After a restart the clearing reads the copy from disk.
            const { copies, hold } = await heldStore(s);
            const kept = (await s.copies.read(SPACE, 'db1'))!;
            const reading = hold(/SELECT(?! DISTINCT key).* FROM rows/s);
            const clearing = copies.keepListed(new Map(), now());
            let acting: Promise<void> | undefined;
            await reading.begun;
            if (by === 'an action') {
                const { dashboard } = kept.dashboard;
                const next = { ...kept.dashboard, dashboard: { ...dashboard, version: 4 } };
                acting = copies.replace({ ...kept, dashboard: next });
            } else {
                copies.hear('db1');
            }
            const mark = copies.mark();
            reading.release();
            await clearing;
            await acting;
            // Not lost: nothing was counted since.
            expect(copies.droppedSince(SPACE, mark - 1, 'db1')).toBe(false);
            expect((await copies.read(SPACE, 'db1'))?.dashboard.dashboard.version).toBe(by === 'an action' ? 4 : 3);
        },
    );

    it.each(['answered late', 'not answered'])(
        'never goes back to the second of three lists when the first is %s',
        async (first) => {
            const s = await setup();
            const answers: { ok: (version: number) => void; fail: () => void }[] = [];
            const source = {
                list: () =>
                    new Promise<DashboardListResponse>((resolve, reject) => {
                        answers.push({
                            ok: (version) => resolve({ schema: 1, dashboards: [{ ...PUBLISHED, version }] }),
                            fail: () => reject(OFFLINE),
                        });
                    }),
            };
            // The first reads the stored list, which the third replaces before that read is back.
            let reading = () => {};
            const started = new Promise<void>((resolve) => (reading = resolve));
            let release = () => {};
            const held = new Promise<void>((resolve) => (release = resolve));
            let holding = false;
            const copies: DashboardCopies = {
                ...s.copies,
                readList: async () => {
                    const found = await s.copies.readList();
                    if (holding) {
                        holding = false;
                        reading();
                        await held;
                    }
                    return found;
                },
            };
            const versions: (number | undefined)[] = [];
            const read = () =>
                readDashboardList(source, copies, (state) => versions.push(state.list?.dashboards[0]?.version), {
                    now,
                });
            const all = [read(), read(), read()];
            await expect.poll(() => answers.length).toBe(3);
            answers[1]!.ok(5);
            await all[1];
            holding = true;
            if (first === 'not answered') {
                answers[0]!.fail();
            } else {
                answers[0]!.ok(4);
            }
            await started;
            answers[2]!.ok(6);
            await all[2];
            release();
            expect(await all[0]).toMatchObject({ error: null, loading: false });
            expect(versions.filter((version) => version !== undefined)).toEqual([5, 6, 6]);
        },
    );

    it('keeps a list answered after an older read of it that is refused late', async () => {
        const s = await setup();
        const { source, waiting } = lists();
        let refuse = () => {};
        const refused = {
            list: () =>
                new Promise<DashboardListResponse>((_, reject) => {
                    refuse = () =>
                        reject(new DashboardSourceError('refused', 'x', 404, DASHBOARD_ROUTE_CODES.flagsUnavailable));
                }),
        };
        const reader = await s.reader();
        const older = readDashboardList(refused, s.copies, () => {}, { now });
        const newer = readDashboardList(source, s.copies, () => {}, { now });
        await expect.poll(() => waiting.length).toBe(1);
        waiting[0]!([PUBLISHED]);
        await newer;
        refuse();
        expect(await older).toMatchObject({ error: null, list: { dashboards: [{ id: 'db1' }] } });
        expect((await s.copies.readList())?.list.dashboards).toHaveLength(1);
        expect(shown(reader).version).toBe(3);
        expect(await s.copies.read(SPACE, 'db1')).not.toBeNull();
    });

    it('asks again when the dashboard was read elsewhere while a read was being refused', async () => {
        const s = await setup();
        const reader = await s.reader();
        const other = await s.reader();
        const release = s.hold('read');
        s.failHeld('read', new DashboardSourceError('refused', 'x', 404, DASHBOARD_ROUTE_CODES.notFound));
        s.asked.length = 0;
        const asking = reader.ask('draft');
        await expect.poll(() => s.asked.includes('read')).toBe(true);
        s.letNext('read');
        await other.refresh();
        release();
        expect(await asking).toMatchObject({ status: 'ready' });
        expect(shown(reader).version).toBe(3);
        expect(shown(other).version).toBe(3);
    });

    it('shows the newer version another screen read, not the older one its own read answers', async () => {
        const s = await setup();
        const reader = await s.reader();
        const other = await s.reader();
        const versions = new Set<number>();
        reader.subscribe(() => versions.add(shown(reader).version));
        const release = s.hold('read');
        s.change({ version: 4 });
        s.asked.length = 0;
        const reading = reader.refresh();
        await expect.poll(() => s.asked.includes('read')).toBe(true);
        s.letNext('read');
        s.change({ version: 5 });
        await other.refresh();
        release();
        await reading;
        await expect.poll(() => shown(reader).version).toBe(5);
        expect([...versions]).not.toContain(4);
    });

    it('shows what the dashboard is now when an action’s answer is older than what another screen read', async () => {
        const s = await setup();
        const reader = await s.reader();
        const other = await s.reader();
        const release = s.hold('draft 3');
        const acting = reader.act('draft', 3);
        await expect.poll(() => s.asked.includes('draft 3')).toBe(true);
        s.change({ version: 5 });
        await other.refresh();
        release();
        expect(await acting).toEqual({ status: 'done' });
        expect(shown(reader)).toMatchObject({ version: 5, status: 'draft' });
    });

    it('keeps nothing of an action whose Space was lost before its answer', async () => {
        const s = await setup();
        const reader = await s.reader();
        const release = s.hold('draft 3');
        const acting = reader.act('draft', 3);
        await expect.poll(() => s.asked.includes('draft 3')).toBe(true);
        await s.copies.dropSpace(SPACE);
        release();
        await acting;
        expect(reader.state().dashboard).toBeNull();
        expect(await s.copies.read(SPACE, 'db1')).toBeNull();
    });
});

describe('an action that went through', () => {
    it('shows on the screen, in the list and in the copies, which move with it', async () => {
        const s = await setup();
        await readDashboardList(s.source, s.copies, () => {});
        const reader = await s.reader();
        const other = await s.reader();
        expect(await reader.act('unshare', 3)).toEqual({ status: 'done' });
        expect(s.asked).toContain('unshare 3');
        expect(shown(reader)).toMatchObject({ spaceId: null, version: 4 });
        expect(shown(other)).toMatchObject({ spaceId: null, version: 4 });
        await settled(reader);
        await settled(other);
        const later = await s.restart();
        expect(await later.read(SPACE, 'db1')).toBeNull();
        expect((await later.read(null, 'db1'))?.dashboard.dashboard).toMatchObject({ spaceId: null, version: 4 });
        const row = (await later.readList())!.list.dashboards[0]!;
        expect(row).toMatchObject({ spaceId: null, version: 4, description: 'By month.' });
        expect(row.canUnshare).toBeUndefined();
        expect(row).not.toHaveProperty('definition');
        // A list whose row is newer still keeps it.
        const newer = { schema: 1 as const, dashboards: [{ ...row, version: 9 }] };
        expect(s.copies.current(newer, 0)).toEqual(newer);
    });

    it('moves a shared one into its Space everywhere, its lost answer included', async () => {
        for (const lost of [false, true]) {
            const s = await setup({ ...PUBLISHED, spaceId: null, canUnshare: undefined, canShare: true });
            await readDashboardList(s.source, s.copies, () => {});
            const reader = await s.reader();
            if (lost) {
                s.loseAnswers();
            }
            expect(await reader.act('share', 3, 'sales')).toEqual({ status: 'done' });
            expect(shown(reader)).toMatchObject({ spaceId: 'sales', canUnshare: true });
            expect(await s.copies.read(null, 'db1')).toBeNull();
            expect((await s.copies.read('sales', 'db1'))?.dashboard.dashboard.version).toBe(4);
            expect((await s.copies.readList())?.list.dashboards[0]?.spaceId).toBe('sales');
        }
    });

    it('is what an offline reopen shows, though the connection went right after it', async () => {
        const s = await setup();
        const reader = await s.reader();
        s.fail('run', OFFLINE);
        await reader.act('draft', 3);
        s.fail('all', OFFLINE);
        const reopened = await s.reader(await s.restart());
        expect(shown(reopened)).toMatchObject({ status: 'draft', canPublish: true });
        expect(shown(reopened).canReturnToDraft).toBeUndefined();
    });

    it('opens offline from where the dashboard was too', async () => {
        const s = await setup();
        await (await s.reader()).act('unshare', 3);
        s.fail('all', OFFLINE);
        expect(shown(await s.reader(await s.restart(), SPACE))).toMatchObject({ spaceId: null, version: 4 });
    });

    it('is kept though the screen closed before the answer', async () => {
        const s = await setup();
        await readDashboardList(s.source, s.copies, () => {});
        const reader = await s.reader();
        const release = s.hold('unshare 3');
        const acting = reader.act('unshare', 3);
        reader.close();
        release();
        await acting;
        expect(await s.copies.read(SPACE, 'db1')).toBeNull();
        expect((await s.copies.read(null, 'db1'))?.dashboard.dashboard.version).toBe(4);
        expect((await s.copies.readList())?.list.dashboards[0]?.spaceId).toBeNull();
    });

    it('isn’t undone by a read of the dashboard or of the list begun before it', async () => {
        const s = await setup();
        const reader = await s.reader();
        const releaseRead = s.hold('read');
        const releaseList = s.hold('list');
        const states: (string | null | undefined)[] = [];
        s.change({ updatedAt: 2, version: 4 });
        const reading = reader.refresh();
        const listing = readDashboardList(s.source, s.copies, (state) =>
            states.push(state.list?.dashboards[0]?.spaceId),
        );
        await expect.poll(() => s.asked.includes('list')).toBe(true);
        const since = s.copies.mark();
        const before = (await s.copies.read(SPACE, 'db1'))!;
        await reader.act('unshare', 4);
        // From here on, nothing older shows for a moment either, and nothing read before is kept.
        const versions = new Set<number>();
        reader.subscribe(() => versions.add(shown(reader).version));
        expect(await s.copies.put(SPACE, 'db1', before, since)).toBe(true);
        releaseRead();
        releaseList();
        await Promise.all([reading, listing]);
        expect(shown(reader)).toMatchObject({ spaceId: null, version: 5 });
        expect([...versions]).not.toContain(4);
        expect(states.at(-1)).toBeNull();
        expect(await s.copies.read(SPACE, 'db1')).toBeNull();
        expect((await s.copies.read(null, 'db1'))?.dashboard.dashboard.version).toBe(5);
        expect((await s.copies.readList())?.list.dashboards[0]?.spaceId).toBeNull();
    });

    it('never replaces a version read since, on the screen or in the list', async () => {
        const s = await setup();
        const reader = await s.reader();
        const release = s.hold('draft 3');
        const acting = reader.act('draft', 3);
        const since = s.copies.mark();
        s.change({ version: 5, title: 'Acme net sales' }, 'By week.');
        await reader.refresh();
        await readDashboardList(s.source, s.copies, () => {});
        s.fail('all', OFFLINE);
        release();
        expect(await acting).toEqual({ status: 'done' });
        expect(shown(reader)).toMatchObject({ version: 5, title: 'Acme net sales' });
        const older = (await s.copies.read(SPACE, 'db1'))!;
        const four = {
            ...older,
            dashboard: { ...older.dashboard, dashboard: { ...older.dashboard.dashboard, version: 4 } },
        };
        await s.copies.replace(four);
        expect((await s.copies.read(SPACE, 'db1'))?.dashboard.dashboard.version).toBe(5);
        const list = (await s.copies.readList())!.list;
        expect(s.copies.current(list, since).dashboards[0]).toMatchObject({ version: 5, description: 'By week.' });
    });

    it('isn’t undone by a copy read from disk, or by an older read when the dashboard was read again', async () => {
        const s = await setup();
        const reader = await s.reader();
        // The older read is held; the one for the action finds the dashboard unshared elsewhere.
        const release = s.hold('read');
        s.change({ version: 4 });
        const refreshing = reader.refresh();
        await expect.poll(() => s.asked.filter((name) => name === 'read').length).toBe(2);
        s.letNext('read');
        s.change({ version: 5, spaceId: null, canUnshare: undefined });
        expect(await reader.ask('unshare')).toEqual({ status: 'changed' });
        release();
        await refreshing;
        expect(shown(reader)).toMatchObject({ version: 5, spaceId: null });
        expect((await s.copies.read(null, 'db1'))?.dashboard.dashboard.version).toBe(5);
        // A screen opening while another's action lands shows the action's, though its own read fails.
        const slow = s.slowReads();
        const opening = createDashboardReader({ source: s.source, copies: slow.copies, id: 'db1', spaceId: null });
        cleanups.push(() => opening.close());
        const opened = opening.open();
        await slow.started;
        await reader.act('draft', 5);
        s.fail('all', OFFLINE);
        slow.release();
        await opened;
        expect(shown(opening)).toMatchObject({ status: 'draft', version: 6 });
    });

    it('reaches the copies when its answer was lost and the screen closed', async () => {
        const s = await setup();
        await readDashboardList(s.source, s.copies, () => {});
        const [reader, other] = [await s.reader(), await s.reader()];
        s.loseAnswers();
        const release = s.hold('unshare 3');
        const acting = reader.act('unshare', 3);
        reader.close();
        release();
        expect(await acting).toEqual({ status: 'done' });
        expect(shown(other).spaceId).toBeNull();
        expect((await s.copies.read(null, 'db1'))?.dashboard.dashboard.version).toBe(4);
        expect((await s.copies.readList())?.list.dashboards[0]?.spaceId).toBeNull();
    });

    it('counts as done by the newest version, when its answer was lost and it changed again', async () => {
        const s = await setup();
        const [reader, other] = [await s.reader(), await s.reader()];
        s.loseAnswers();
        const release = s.hold('read');
        const acting = reader.act('draft', 3);
        await expect.poll(() => s.asked.filter((name) => name === 'read').length).toBe(3);
        s.letNext('read');
        s.change({ version: 5 });
        await other.refresh();
        release();
        expect(await acting).toEqual({ status: 'done' });
        expect(shown(reader)).toMatchObject({ status: 'draft', version: 5 });
    });

    it('goes by the newer version when an older action’s answer lands during its read', async () => {
        const s = await setup();
        const [reader, other] = [await s.reader(), await s.reader()];
        const releaseOther = s.hold('draft 3');
        const others = other.act('draft', 3);
        s.change({ version: 5, status: 'published', canReturnToDraft: true, canPublish: false });
        s.fail('draft 4', refusal(DASHBOARD_ROUTE_CODES.conflict));
        const releaseRead = s.hold('read');
        const acting = reader.act('draft', 4);
        await expect.poll(() => s.asked.filter((name) => name === 'read').length).toBe(3);
        s.fail('run', OFFLINE);
        releaseOther();
        await others;
        releaseRead();
        expect(await acting).toMatchObject({ status: 'failed' });
        expect(shown(reader)).toMatchObject({ status: 'published', version: 5 });
        expect((await s.copies.read(SPACE, 'db1'))?.dashboard.dashboard.version).toBe(5);
    });

    it('gives way to a newer version an ordinary read found, in the copy too, wherever it moved', async () => {
        for (const spaceId of [SPACE, 'sales']) {
            const s = await setup();
            const [reader, other] = [await s.reader(), await s.reader()];
            const releaseAction = s.hold('draft 3');
            const acting = other.act('draft', 3);
            s.change({ version: 5, status: 'published', spaceId });
            const releaseRead = s.hold('read');
            const refreshing = reader.refresh();
            await expect.poll(() => s.asked.filter((name) => name === 'read').length).toBe(3);
            s.fail('run', OFFLINE);
            releaseAction();
            await acting;
            releaseRead();
            await refreshing;
            expect(shown(reader)).toMatchObject({ status: 'published', version: 5, spaceId });
            expect(s.copies.newest('db1')).toBe(5);
            s.fail('all', OFFLINE);
            const reopened = await s.reader(await s.restart(), undefined);
            expect(shown(reopened)).toMatchObject({ status: 'published', version: 5, spaceId });
        }
    });

    it('stands against an older refusal with no copies kept too', async () => {
        const s = await setup();
        const reader = createDashboardReader({ source: s.source, copies: null, id: 'db1', spaceId: SPACE });
        cleanups.push(() => reader.close());
        await reader.open();
        const release = s.hold('read');
        s.failHeld('read', refusal(DASHBOARD_ROUTE_CODES.notFound, 404));
        const refreshing = reader.refresh();
        await expect.poll(() => s.asked.filter((name) => name === 'read').length).toBe(2);
        s.letNext('read');
        await reader.act('unshare', 3);
        release();
        await refreshing;
        await settled(reader);
        expect(reader.state().refused).toBeNull();
        expect(shown(reader)).toMatchObject({ spaceId: null, version: 4 });
    });

    it('isn’t dropped by a refusal to something asked before it', async () => {
        const gone = refusal(DASHBOARD_ROUTE_CODES.notFound, 404);
        for (const request of ['read', 'run', 'state']) {
            const s = await setup();
            const [reader, other] = [await s.reader(), await s.reader()];
            s.fail(request, gone);
            const release = s.hold(request);
            const before = s.asked.length;
            let refreshing: Promise<void> | undefined;
            if (request === 'state') {
                // Flushed as the screen closes: its refusal comes to a closed reader.
                other.choose('basis', 'accrual');
                other.close();
            } else {
                refreshing = other.refresh();
            }
            await expect.poll(() => s.asked.slice(before)).toContain(request);
            // Access is back: the next requests go through, and the action too.
            s.fail(request, null);
            s.failHeld(request, gone);
            s.letNext(request);
            await reader.act('unshare', 3);
            release();
            await refreshing;
            await expect.poll(() => s.asked.at(-1)).toBeDefined();
            await settled(reader);
            expect(reader.state().refused).toBeNull();
            expect(shown(reader)).toMatchObject({ spaceId: null, version: 4 });
            expect((await s.copies.read(null, 'db1'))?.dashboard.dashboard.version).toBe(4);
        }
    });

    it('counts as done when only its answer was lost', async () => {
        const s = await setup(DRAFT);
        const reader = await s.reader();
        s.loseAnswers();
        expect(await reader.act('publish', 3)).toEqual({ status: 'done' });
        expect(shown(reader).status).toBe('published');
    });
});

describe('an action that didn’t', () => {
    it('gives the checks to fix, with the dashboard they are about', async () => {
        const s = await setup(DRAFT);
        const reader = await s.reader();
        const checks = [{ name: 'match', label: 'Payouts match', status: 'fail' as const, at: 1 }];
        const failing = new DashboardSourceError('refused', 'x', 409, DASHBOARD_ROUTE_CODES.checksFailing, checks);
        s.fail('publish 3', failing);
        // Edited since the question: the checks are the newer definition's.
        s.change({ version: 4 });
        expect(await reader.act('publish', 3)).toEqual({ status: 'failed', error: failing });
        expect(shown(reader)).toMatchObject({ status: 'draft', version: 4 });
    });

    it('reads the dashboard again after a conflict', async () => {
        const s = await setup();
        const reader = await s.reader();
        s.change({ version: 4, title: 'Acme net sales' });
        const conflict = refusal(DASHBOARD_ROUTE_CODES.conflict);
        s.fail('draft 3', conflict);
        expect(await reader.act('draft', 3)).toEqual({ status: 'failed', error: conflict });
        expect(shown(reader).title).toBe('Acme net sales');
        await settled(reader);
    });

    it('never drops a dashboard the person still reads: refused, or a server without the route', async () => {
        for (const code of [DASHBOARD_ROUTE_CODES.forbidden, DASHBOARD_ROUTE_CODES.flagsUnavailable]) {
            const s = await setup();
            const reader = await s.reader();
            s.fail('unshare 3', refusal(code, 404));
            expect(await reader.act('unshare', 3)).toMatchObject({ status: 'failed' });
            expect(reader.state().refused).toBeNull();
            expect(await s.copies.read(SPACE, 'db1')).not.toBeNull();
        }
    });

    it('lets go of one the person lost meanwhile', async () => {
        const s = await setup();
        const reader = await s.reader();
        const gone = refusal(DASHBOARD_ROUTE_CODES.notFound, 404);
        s.fail('all', gone);
        expect(await reader.act('draft', 3)).toEqual({ status: 'failed', error: gone });
        expect(reader.state().refused).toBe(gone);
        expect(await s.copies.read(SPACE, 'db1')).toBeNull();
    });
});

describe('the requests', () => {
    const answering = (status: number, body: unknown) => {
        const sent: { path: string; init: unknown }[] = [];
        const fetch = ((path: string, init?: unknown) => {
            sent.push({ path, init });
            return Promise.resolve(new Response(JSON.stringify(body), { status }));
        }) as unknown as AuthedFetch;
        return { sent, source: createLiveDashboardSource({ fetch }) };
    };

    it('name the version the person saw', async () => {
        const body = { schema: 1, dashboard: { ...PUBLISHED, definition: salesDashboard }, state: null };
        const { sent, source } = answering(200, body);
        for (const action of ['publish', 'draft', 'unshare'] satisfies DashboardAction[]) {
            await source.act('db 1', action, 3);
        }
        expect(sent).toEqual(
            ['publish', 'draft', 'unshare'].map((action) => ({
                path: `/api/dashboards/db%201/${action}`,
                init: { method: 'POST', json: { baseVersion: 3 } },
            })),
        );
    });

    it('name the Space a dashboard goes to, and whom to count', async () => {
        const body = { schema: 1, people: 2, withoutData: 0, dashboard: { ...PUBLISHED, definition: {} }, state: null };
        const { sent, source } = answering(200, body);
        await source.act('db1', 'share', 3, 'sales');
        await source.audience('db1', { space: 'a b' });
        await source.audience('db1', 'published');
        expect(sent.map((request) => request.path)).toEqual([
            '/api/dashboards/db1/share',
            '/api/dashboards/db1/audience?space=a%20b',
            '/api/dashboards/db1/audience?as=published',
        ]);
        expect(sent[0]!.init).toEqual({ method: 'POST', json: { baseVersion: 3, spaceId: 'sales' } });
    });

    it('carry a refusal’s checks, and only what is one', async () => {
        const check = { name: 'match', label: 'Payouts match', status: 'fail', at: 1, left: 1, right: 2 };
        const { source } = answering(409, {
            error: 'x',
            code: DASHBOARD_ROUTE_CODES.checksFailing,
            checks: [check, 'nonsense', { name: 1 }],
        });
        const failed = await source.act('db1', 'publish', 3).catch((error: unknown) => error);
        expect(failed).toMatchObject({ kind: 'refused', code: DASHBOARD_ROUTE_CODES.checksFailing, checks: [check] });
    });

    it('take a count only from an answer that has one', async () => {
        expect((await answering(200, { people: 4, withoutData: 1 }).source.audience('db1')).people).toBe(4);
        const failed = await answering(200, {})
            .source.audience('db1')
            .catch((error: unknown) => error);
        expect(failed).toMatchObject({ kind: 'failed' });
    });
});

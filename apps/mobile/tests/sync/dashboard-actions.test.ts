import { afterEach, describe, expect, it } from 'vitest';

import {
    DASHBOARD_ROUTE_CODES,
    type DashboardListResponse,
    type DashboardResponse,
    type DashboardSummary,
} from '@socio/shared/dashboards/api';
import { salesDashboard, salesDetail, salesRun } from '@socio/shared/dashboards/definition-fixtures';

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
    const response = (): DashboardResponse => ({
        schema: 1,
        dashboard: { ...now, definition: salesDashboard },
        state: null,
    });
    async function answer<T>(name: string, value: () => T): Promise<T> {
        asked.push(name);
        const at = value();
        await holds.get(name);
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
                dashboards: [{ ...now, description: 'By month.' }],
            })),
        read: (_id, tag) =>
            answer('read', () =>
                tag === `v${now.version}`
                    ? { status: 'unchanged' as const }
                    : { status: 'fresh' as const, response: response(), tag: `v${now.version}` },
            ),
        run: (_id, body) =>
            answer('run', () => ({
                ...salesRun,
                version: now.version,
                params: { ...salesRun.params, ...body.params },
            })),
        detail: () => answer('detail', () => ({ ...salesDetail, version: now.version })),
        saveState: () => answer('state', () => {}),
        audience: () => answer('audience', () => ({ schema: 1 as const, people: 4, withoutData: 1 })),
        async act(_id, action, baseVersion) {
            await answer(`${action} ${baseVersion}`, () => {});
            now = {
                ...now,
                version: now.version + 1,
                ...(action === 'publish'
                    ? { status: 'published' as const, canPublish: false, canReturnToDraft: true as const }
                    : {}),
                ...(action === 'draft' ? { status: 'draft' as const, canPublish: true } : {}),
                ...(action === 'unshare' ? { spaceId: null } : {}),
            };
            if (action === 'draft') {
                delete now.canReturnToDraft;
            }
            if (action === 'unshare') {
                delete now.canUnshare;
            }
            const after = response();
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
        loseAnswers: () => {
            loseAnswer = true;
        },
        change: (next: Partial<DashboardSummary>) => {
            now = { ...now, ...next };
        },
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
    return { ...fake, copies, reader, restart };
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
        expect(await (await draft.reader()).ask('publish')).toMatchObject({ status: 'ready' });
        expect(draft.asked).not.toContain('audience');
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
        s.change({ canUnshare: undefined, version: 5 });
        await reader.refresh();
        expect(await reader.ask('unshare')).toEqual({ status: 'changed' });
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

    it('counts as done when only its answer was lost', async () => {
        const s = await setup(DRAFT);
        const reader = await s.reader();
        s.loseAnswers();
        expect(await reader.act('publish', 3)).toEqual({ status: 'done' });
        expect(shown(reader).status).toBe('published');
    });
});

describe('an action that didn’t', () => {
    it('gives the checks to fix, and changes nothing', async () => {
        const s = await setup(DRAFT);
        const reader = await s.reader();
        const checks = [{ name: 'match', label: 'Payouts match', status: 'fail' as const, at: 1 }];
        const failing = new DashboardSourceError('refused', 'x', 409, DASHBOARD_ROUTE_CODES.checksFailing, checks);
        s.fail('publish 3', failing);
        s.asked.length = 0;
        expect(await reader.act('publish', 3)).toEqual({ status: 'failed', error: failing });
        expect(shown(reader).status).toBe('draft');
        expect(s.asked).toEqual(['publish 3']);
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

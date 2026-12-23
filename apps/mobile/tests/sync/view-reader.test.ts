import { afterEach, describe, expect, it } from 'vitest';

import type {
    ViewDefinitionResponse,
    ViewFile,
    ViewIndexRequest,
    ViewListResponse,
    ViewRow,
    ViewRowsPage,
    ViewRowsRequest,
    ViewUser,
} from '@socio/shared/dataset-views/contract';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';
import { TABLE_FIXTURE } from '@socio/shared/dataset-views/fixtures/index';

import { storedLine } from '../../src/shell/dataset-reads';
import { firstRequest } from '../../src/shell/dataset-view';
import { createViewPages, type StoredViewPages, type ViewPages } from '../../src/sync/view-pages';
import {
    appendPage,
    columnRequest,
    createViewReader,
    laterRequest,
    readViewList,
    VIEW_MOVED,
    type ViewReader,
    withTotal,
} from '../../src/sync/view-reader';
import { createViewTags, type TableRef, type ViewSource, ViewSourceError, viewUrls } from '../../src/sync/view-source';
import { en } from '../helpers/words';

import { syncSetup } from './helpers';

// One dataset view as the screen reads it (CB-469 step 8), against a paging
// fake of the view routes and a real cache.db for the stored pages: pages
// follow the signed cursor and append; a stale cursor reopens the view and its
// rows together; a reopen shows the stored pages at once and reconciles them by
// the index (only changed and new keys looked up), never a full resync; offline
// keeps the stored copy with its time; analytical tables and layouts the server
// doesn't read yet open without rows.

type Setup = Awaited<ReturnType<typeof syncSetup>>;
const open: Setup[] = [];
const readers: ViewReader[] = [];
afterEach(async () => {
    for (const reader of readers.splice(0)) {
        reader.close();
    }
    for (const s of open.splice(0)) {
        await s.close().catch(() => {});
    }
});

const REF: TableRef = { datasetId: 'ds 1', table: 'bookings' };
/** The fixture's first page without its `total`: what a server before #164 sends. */
const { total: _total, ...UNCOUNTED } = TABLE_FIXTURE.page;
/** Where the tests open it: a Space, so its stored pages go with it. */
const PLACE: TableRef = REF;
const VIEW: ViewDefinition = {
    ...TABLE_FIXTURE.definition.view,
    id: 'v_big',
    query: { sort: [{ field: 'title', dir: 'asc' }] },
    totals: undefined,
    version: 1,
};

const pad = (n: number) => String(n).padStart(4, '0');
const rowAt = (n: number, stamp = n + 1): ViewRow => ({
    key: JSON.stringify(`b${pad(n)}`),
    stamp: `g1.${stamp}`,
    values: { title: `Booking ${pad(n)}`, amount: n },
});

/** The view routes over `count` rows, by keyset: a cursor names its offset and the view version it was read at. */
function pagingServer(count: number) {
    let rows = Array.from({ length: count }, (_, n) => rowAt(n));
    let version = 1;
    let analytical = false;
    let layout = 'table';
    let down = false;
    let summed = false;
    let counted = false;
    let served: string[] | null | undefined;
    let spaceId: string | null = 'everyday';
    let people: Record<string, ViewUser> = { ...TABLE_FIXTURE.page.users };
    const calls: Array<{ route: string; request?: unknown }> = [];
    const view = () => ({ ...VIEW, version, layout, ...(summed ? { totals: { amount: 'sum' as const } } : {}) });
    const sum = () => rows.reduce((total, row) => total + Number(row.values.amount), 0);
    const offsetOf = (cursor: string | undefined) => {
        if (cursor === undefined) {
            return 0;
        }
        const [, at, offset] = cursor.split(':');
        if (Number(at) !== version) {
            throw new ViewSourceError(
                'cursor-stale',
                'The view changed since this page was read.',
                409,
                'cursor_stale',
            );
        }
        return Number(offset);
    };
    const offline = () => {
        if (down) {
            throw new ViewSourceError('offline', 'Network request failed');
        }
    };
    const page = (request: ViewRowsRequest): ViewRowsPage => {
        const from = offsetOf(request.cursor);
        const limit = request.limit ?? 100;
        const slice = rows.slice(from, from + limit);
        return {
            ...UNCOUNTED,
            viewId: VIEW.id,
            viewVersion: version,
            draftUsed: false,
            rows: slice,
            totals: summed ? { amount: sum() } : undefined,
            ...(counted && request.cursor === undefined ? { total: rows.length } : {}),
            next: from + limit < rows.length ? `c:${version}:${from + limit}` : null,
            truncated: false,
            at: 1,
        };
    };
    const source: ViewSource = {
        live: true,
        tags: createViewTags(),
        async list(): Promise<ViewListResponse> {
            offline();
            calls.push({ route: 'list' });
            const { layouts: fixtureLayouts, ...fixture } = TABLE_FIXTURE.list;
            return {
                ...fixture,
                // null: a server before `layouts` (#164) sends none.
                ...(served === null ? {} : { layouts: served ?? fixtureLayouts }),
                dataset: { ...TABLE_FIXTURE.list.dataset, spaceId },
                table: { ...TABLE_FIXTURE.list.table, analytical },
                views: [{ ...TABLE_FIXTURE.list.views[0]!, id: VIEW.id, version, layout }],
                lastUsedViewId: VIEW.id,
            };
        },
        async definition(): Promise<ViewDefinitionResponse> {
            offline();
            calls.push({ route: 'definition' });
            return { ...TABLE_FIXTURE.definition, view: view() };
        },
        async rows(_ref: TableRef, _viewId: string, request: ViewRowsRequest) {
            offline();
            calls.push({ route: 'rows', request });
            return page(request);
        },
        async index(_ref: TableRef, viewId: string, request: ViewIndexRequest) {
            offline();
            calls.push({ route: 'index', request });
            const from = offsetOf(request.cursor);
            const limit = request.limit ?? 5000;
            const slice = rows.slice(from, from + limit);
            return {
                schema: 1,
                viewId,
                viewVersion: version,
                datasetToken: 'g1.999',
                entries: slice.map((row) => ({ key: row.key, stamp: row.stamp ?? '' })),
                next: from + limit < rows.length ? `c:${version}:${from + limit}` : null,
            };
        },
        async lookup(_ref: TableRef, keys: readonly string[]) {
            offline();
            calls.push({ route: 'lookup', request: keys });
            const wanted = new Set(keys);
            return {
                schema: 1,
                token: 'g1.999',
                rows: rows.filter((row) => wanted.has(row.key)),
                users: {},
                files: {},
            };
        },
        async lookupPeople(ids: readonly string[]) {
            offline();
            calls.push({ route: 'people', request: ids });
            return {
                schema: 1,
                users: Object.fromEntries(ids.filter((id) => people[id] !== undefined).map((id) => [id, people[id]!])),
            };
        },
    } as unknown as ViewSource;
    return {
        source,
        calls,
        set rows(next: ViewRow[]) {
            rows = next;
        },
        get rows() {
            return rows;
        },
        bump() {
            version++;
        },
        analytical(on: boolean) {
            analytical = on;
        },
        layout(next: string) {
            layout = next;
        },
        down(on: boolean) {
            down = on;
        },
        summed(on: boolean) {
            summed = on;
        },
        /** The first page's `total` (#164). */
        counted(on: boolean) {
            counted = on;
        },
        /** The list's `layouts` (#164, #173); null: a server before it; undefined: the fixture's. */
        served(layouts: string[] | null | undefined) {
            served = layouts;
        },
        /** The Space the list names for the dataset. */
        space(id: string | null) {
            spaceId = id;
        },
        person(id: string, change: Partial<ViewUser>) {
            people = { ...people, [id]: { ...people[id]!, ...change } };
        },
    };
}

async function storedPages(): Promise<ViewPages> {
    const s = await syncSetup();
    open.push(s);
    return createViewPages({ db: s.db, fetch: s.authed });
}

function reader(source: ViewSource, pages: ViewPages | null, timeZone = 'America/New_York', viewId = VIEW.id) {
    const made = createViewReader({
        source,
        pages,
        ref: REF,
        viewId,
        timeZone,
        request: (view, layout) => firstRequest(view, layout, null),
        now: () => 1_800_000_000_000,
    });
    readers.push(made);
    return made;
}

const keysOf = (made: ViewReader) => made.state().page?.rows.map((row) => row.key) ?? [];

describe('paging a view', () => {
    it('reads the first page, then follows the cursor a page at a time to the end', async () => {
        const server = pagingServer(250);
        const made = reader(server.source, null);
        await made.open();
        expect(made.state()).toMatchObject({ from: 'live', opening: false, error: null });
        expect(keysOf(made)).toHaveLength(100);
        await made.more();
        await made.more();
        expect(keysOf(made)).toEqual(server.rows.map((row) => row.key));
        expect(made.state().page?.next).toBeNull();
        // At the end, more asks nothing.
        const asked = server.calls.length;
        await made.more();
        expect(server.calls).toHaveLength(asked);
        const later = server.calls.filter((c) => c.route === 'rows').slice(1);
        expect(later.map((c) => c.request)).toEqual([
            { schema: 1, cursor: 'c:1:100', limit: 100 },
            { schema: 1, cursor: 'c:1:200', limit: 100 },
        ]);
    });

    it('sends a later page its cursor with the first read’s size and range, never around', () => {
        expect(laterRequest({ schema: 1, around: 'today', limit: 50 }, 'c1')).toEqual({
            schema: 1,
            cursor: 'c1',
            limit: 50,
        });
        expect(laterRequest({ schema: 1, range: { from: '2026-11-01', to: '2026-11-30' } }, 'c2')).toEqual({
            schema: 1,
            cursor: 'c2',
            range: { from: '2026-11-01', to: '2026-11-30' },
        });
    });

    it('appends a page once per key and group, keeping the first page’s totals and groups', () => {
        const first = { ...TABLE_FIXTURE.page, rows: [rowAt(0), rowAt(1)], next: 'c', totals: { amount: 1 } };
        const merged = appendPage(first, { ...TABLE_FIXTURE.page, rows: [rowAt(1), rowAt(2)], next: null });
        expect(merged.rows.map((row) => row.key)).toEqual([rowAt(0).key, rowAt(1).key, rowAt(2).key]);
        expect(merged.totals).toEqual({ amount: 1 });
        expect(merged.next).toBeNull();
    });

    it('reopens the view and its rows together when a cursor went stale', async () => {
        const server = pagingServer(250);
        const made = reader(server.source, null);
        await made.open();
        await made.more();
        expect(keysOf(made)).toHaveLength(200);
        server.bump();
        server.calls.length = 0;
        await made.more();
        expect(server.calls.map((c) => c.route)).toEqual(['rows', 'list', 'definition', 'rows']);
        expect(server.calls[3]?.request).toEqual({ schema: 1, limit: 100 });
        expect(made.state()).toMatchObject({ more: 'idle', error: null, from: 'live' });
        expect(made.state().definition?.view.version).toBe(2);
        expect(keysOf(made)).toHaveLength(100);
    });

    it('says a page that didn’t come, and tries again', async () => {
        const server = pagingServer(250);
        const made = reader(server.source, null);
        await made.open();
        server.down(true);
        await made.more();
        expect(made.state()).toMatchObject({ more: 'failed', error: { kind: 'offline' } });
        expect(keysOf(made)).toHaveLength(100);
        server.down(false);
        await made.more();
        expect(made.state().more).toBe('idle');
        expect(keysOf(made)).toHaveLength(200);
    });
});

describe('paging and a refresh together', () => {
    it('lets a later page be read after a refresh failed while a page was loading', async () => {
        const server = pagingServer(250);
        let release: () => void = () => {};
        let hold = false;
        const source: ViewSource = {
            ...server.source,
            async rows(ref: TableRef, viewId: string, request: ViewRowsRequest) {
                if (hold && request.cursor !== undefined) {
                    await new Promise<void>((resolve) => {
                        release = resolve;
                    });
                }
                return server.source.rows(ref, viewId, request);
            },
        };
        const made = reader(source, null);
        await made.open();
        hold = true;
        const paging = made.more();
        expect(made.state().more).toBe('loading');
        server.down(true);
        const refresh = made.open();
        expect(made.state()).toMatchObject({ opening: true, more: 'idle' });
        // No later page while the view opens again.
        await made.more();
        expect(made.state().more).toBe('idle');
        await refresh;
        hold = false;
        release();
        await paging;
        expect(made.state()).toMatchObject({ opening: false, more: 'idle', error: { kind: 'offline' } });
        expect(keysOf(made)).toHaveLength(100);

        server.down(false);
        await made.more();
        // The page comes; the refresh's failure still says the rows are a copy until one succeeds.
        expect(made.state()).toMatchObject({ more: 'idle', from: 'stored' });
        expect(keysOf(made)).toHaveLength(200);
    });
});

describe('a row the person wrote', () => {
    it('shows the edit at once, then drops a row the filter no longer keeps and reads the totals again', async () => {
        const pages = await storedPages();
        const server = pagingServer(30);
        server.summed(true);
        const made = reader(server.source, pages);
        await made.open();
        const before = made.state().page?.totals?.amount;
        const moved = { ...server.rows[2]!, stamp: 'g1.900', values: { ...server.rows[2]!.values, amount: 9000 } };
        // On the server the edit moved it out of the view's filter: no longer listed, no longer summed.
        server.rows = server.rows.filter((row) => row.key !== moved.key);

        const writing = made.written(moved);
        expect(made.state().page?.rows.find((row) => row.key === moved.key)?.values.amount).toBe(9000);
        await writing;
        expect(made.state()).toMatchObject({ from: 'live', error: null, reconciled: { dropped: 1 } });
        expect(keysOf(made)).not.toContain(moved.key);
        expect(keysOf(made)).toHaveLength(29);
        expect(made.state().page?.totals?.amount).toBe(Number(before) - 2);
        await pages.flush();
        expect((await pages.read(PLACE, VIEW.id))?.page.rows.map((row) => row.key)).not.toContain(moved.key);
    });

    it('keeps the edited copy, marked stale, when the read after the edit fails', async () => {
        const pages = await storedPages();
        const server = pagingServer(30);
        const made = reader(server.source, pages);
        await made.open();
        const edited = { ...server.rows[2]!, stamp: 'g1.900', values: { ...server.rows[2]!.values, title: 'Moved' } };
        server.down(true);
        await made.written(edited);
        expect(made.state()).toMatchObject({
            from: 'stored',
            storedAt: 1_800_000_000_000,
            opening: false,
            error: { kind: 'offline' },
        });
        expect(made.state().page?.rows[2]?.values.title).toBe('Moved');
        expect(en(storedLine(made.state(), 'UTC'))).toMatch(/^Offline\. Showing this view as of /);
    });
});

describe('a definition and its rows, of one version', () => {
    /** The routes, someone saving the view (a new version) once, right after the read named by `after`. */
    function savedBetween(server: ReturnType<typeof pagingServer>, after: 'definition' | 'index') {
        let armed = false;
        const source: ViewSource = {
            ...server.source,
            async definition(ref: TableRef, viewId: string) {
                const answer = await server.source.definition(ref, viewId);
                if (armed && after === 'definition') {
                    armed = false;
                    server.bump();
                }
                return answer;
            },
            async index(ref: TableRef, viewId: string, request: ViewIndexRequest) {
                const answer = await server.source.index(ref, viewId, request);
                if (armed && after === 'index') {
                    armed = false;
                    server.bump();
                }
                return answer;
            },
        };
        return {
            source,
            arm() {
                armed = true;
            },
        };
    }

    const versions = (made: ViewReader) => ({
        definition: made.state().definition?.view.version,
        page: made.state().page?.viewVersion,
    });

    async function storedAtOne(count = 30) {
        const pages = await storedPages();
        const server = pagingServer(count);
        const first = reader(server.source, pages);
        await first.open();
        await pages.flush();
        first.close();
        return { pages, server };
    }

    it('refuses a reconcile’s index of a version saved after the definition, and reads both again (Sol’s repro)', async () => {
        const { pages, server } = await storedAtOne();
        const moving = savedBetween(server, 'definition');
        moving.arm();
        server.calls.length = 0;
        const again = reader(moving.source, pages);
        await again.open();
        expect(server.calls.map((c) => c.route)).toEqual(['list', 'definition', 'index', 'list', 'definition', 'rows']);
        expect(versions(again)).toEqual({ definition: 2, page: 2 });
        expect(again.state()).toMatchObject({ from: 'live', error: null });
        await pages.flush();
        const kept = await pages.read(PLACE, VIEW.id);
        expect([kept?.definition.view.version, kept?.page.viewVersion]).toEqual([2, 2]);
    });

    it('shows the stored copy, stale, when the definition and the rows still disagree after reading both again', async () => {
        const { pages, server } = await storedAtOne();
        server.bump();
        // A server whose definition still says version 1 while its rows and index are at 2.
        const apart: ViewSource = {
            ...server.source,
            async definition(ref: TableRef, viewId: string) {
                const answer = await server.source.definition(ref, viewId);
                return { ...answer, view: { ...answer.view, version: 1 } };
            },
        };
        server.calls.length = 0;
        const again = reader(apart, pages);
        await again.open();
        expect(server.calls.map((c) => c.route)).toEqual(['list', 'definition', 'index', 'list', 'definition', 'rows']);
        expect(versions(again)).toEqual({ definition: 1, page: 1 });
        expect(again.state()).toMatchObject({
            from: 'stored',
            opening: false,
            error: { kind: 'cursor-stale', code: VIEW_MOVED },
        });
        expect(en(storedLine(again.state(), 'UTC'))).toMatch(
            /^This view changed while it was being read\. Pull to read it again\. Showing this view as of /,
        );
        await pages.flush();
        expect((await pages.read(PLACE, VIEW.id))?.page.viewVersion).toBe(1);
    });

    it('reads the first page again with its definition when the first page came at another version', async () => {
        const server = pagingServer(250);
        const moving = savedBetween(server, 'definition');
        moving.arm();
        const made = reader(moving.source, null);
        await made.open();
        expect(server.calls.map((c) => c.route)).toEqual(['list', 'definition', 'rows', 'list', 'definition', 'rows']);
        expect(versions(made)).toEqual({ definition: 2, page: 2 });
        expect(made.state()).toMatchObject({ from: 'live', error: null });
    });

    it('does the same on a refresh', async () => {
        const server = pagingServer(250);
        const moving = savedBetween(server, 'definition');
        const made = reader(moving.source, null);
        await made.open();
        moving.arm();
        server.calls.length = 0;
        await made.reload();
        expect(server.calls.map((c) => c.route)).toEqual(['list', 'definition', 'rows', 'list', 'definition', 'rows']);
        expect(versions(made)).toEqual({ definition: 2, page: 2 });
        expect(made.state()).toMatchObject({ from: 'live', error: null });
    });

    it('takes a later page of another version as a stale cursor: the view and its rows again, together', async () => {
        const server = pagingServer(250);
        let skew = true;
        const source: ViewSource = {
            ...server.source,
            async rows(ref: TableRef, viewId: string, request: ViewRowsRequest) {
                const page = await server.source.rows(ref, viewId, request);
                if (skew && request.cursor !== undefined) {
                    skew = false;
                    return { ...page, viewVersion: page.viewVersion + 1 };
                }
                return page;
            },
        };
        const made = reader(source, null);
        await made.open();
        server.calls.length = 0;
        await made.more();
        expect(server.calls.map((c) => c.route)).toEqual(['rows', 'list', 'definition', 'rows']);
        expect(versions(made)).toEqual({ definition: 1, page: 1 });
        expect(keysOf(made)).toHaveLength(100);
        expect(made.state()).toMatchObject({ from: 'live', more: 'idle', error: null });
    });

    it('does the same for the read after a written row', async () => {
        const { pages, server } = await storedAtOne();
        const moving = savedBetween(server, 'definition');
        const made = reader(moving.source, pages);
        await made.open();
        moving.arm();
        server.calls.length = 0;
        await made.written({ ...server.rows[1]!, stamp: 'g1.900' });
        expect(server.calls.map((c) => c.route)).toEqual(['list', 'definition', 'index', 'list', 'definition', 'rows']);
        expect(versions(made)).toEqual({ definition: 2, page: 2 });
        expect(made.state()).toMatchObject({ from: 'live', error: null });
    });

    it('and for the totals a reconcile reads again, when the view was saved after its index', async () => {
        const pages = await storedPages();
        const server = pagingServer(30);
        server.summed(true);
        const first = reader(server.source, pages);
        await first.open();
        await pages.flush();
        first.close();
        const moving = savedBetween(server, 'index');
        moving.arm();
        server.calls.length = 0;
        const again = reader(moving.source, pages);
        await again.open();
        expect(server.calls.map((c) => c.route)).toEqual([
            'list',
            'definition',
            'index',
            'rows',
            'list',
            'definition',
            'rows',
        ]);
        expect(versions(again)).toEqual({ definition: 2, page: 2 });
        expect(again.state()).toMatchObject({ from: 'live', error: null });
    });

    it('takes the server’s stale cursor on a reconcile’s later index page as a move: the view and its rows again, once', async () => {
        const pages = await storedPages();
        const server = pagingServer(5_300);
        const first = reader(server.source, pages);
        await first.open();
        while (keysOf(first).length < 5_200) {
            await first.more();
        }
        await pages.flush();
        first.close();
        // Saved after the index's first 5,000: its next cursor is of version 1, a 409 `cursor_stale`.
        const moving = savedBetween(server, 'index');
        moving.arm();
        server.calls.length = 0;
        const again = reader(moving.source, pages);
        await again.open();
        expect(server.calls.map((c) => c.route)).toEqual([
            'list',
            'definition',
            'index',
            'index',
            'list',
            'definition',
            'rows',
        ]);
        expect(server.calls.filter((c) => c.route === 'index').map((c) => c.request)).toEqual([
            { schema: 1, limit: 5_000 },
            { schema: 1, cursor: 'c:1:5000', limit: 200 },
        ]);
        expect(versions(again)).toEqual({ definition: 2, page: 2 });
        expect(again.state()).toMatchObject({ from: 'live', error: null, reconciled: null });
        expect(keysOf(again)).toEqual(server.rows.slice(0, 100).map((row) => row.key));
        await pages.flush();
        const kept = await pages.read(PLACE, VIEW.id);
        expect([kept?.definition.view.version, kept?.page.viewVersion, kept?.page.rows.length]).toEqual([2, 2, 100]);
    });
});

describe('stored pages and reconcile', () => {
    it('keeps every page read, and reopens offline on them with their time', async () => {
        const pages = await storedPages();
        const server = pagingServer(250);
        const first = reader(server.source, pages);
        await first.open();
        await first.more();
        await pages.flush();
        first.close();

        server.down(true);
        const again = reader(server.source, pages);
        await again.open();
        expect(again.state()).toMatchObject({
            from: 'stored',
            storedAt: 1_800_000_000_000,
            opening: false,
            error: { kind: 'offline' },
        });
        expect(keysOf(again)).toEqual(server.rows.slice(0, 200).map((row) => row.key));
        expect(again.state().list?.views[0]?.id).toBe(VIEW.id);
    });

    it('reconciles a reopen by the index as deep as it holds: only changed and new keys are looked up', async () => {
        const pages = await storedPages();
        const server = pagingServer(250);
        const first = reader(server.source, pages);
        await first.open();
        await first.more();
        await pages.flush();
        first.close();

        // Elsewhere: two rows changed, one deleted, one new in the first 200.
        const rows = [...server.rows];
        rows[3] = { ...rowAt(3, 900), values: { title: 'Booking 0003', amount: 33 } };
        rows[150] = rowAt(150, 901);
        rows.splice(10, 1);
        rows.splice(20, 0, { key: '"b0019a"', stamp: 'g1.902', values: { title: 'Booking 0019a', amount: 0 } });
        server.rows = rows;
        server.calls.length = 0;

        const again = reader(server.source, pages);
        await again.open();
        const routes = server.calls.map((c) => c.route);
        expect(routes).toEqual(['list', 'definition', 'index', 'lookup', 'people']);
        expect(server.calls[2]?.request).toEqual({ schema: 1, limit: 200 });
        expect(server.calls[3]?.request).toEqual(['"b0003"', '"b0019a"', '"b0150"']);
        expect(again.state().reconciled).toEqual({ kept: 197, fetched: 3, dropped: 1 });
        expect(keysOf(again)).toEqual(rows.slice(0, 200).map((row) => row.key));
        expect(again.state().page?.rows[3]?.values.amount).toBe(33);
        // Paging goes on from the index's cursor at that depth.
        expect(again.state().page?.next).toBe('c:1:200');
        await again.more();
        expect(keysOf(again)).toEqual(rows.map((row) => row.key));
    });

    it('reconciles every stored row past 5,000, an index page of 5,000 at a time', async () => {
        const pages = await storedPages();
        const server = pagingServer(5_300);
        const first = reader(server.source, pages);
        await first.open();
        while (keysOf(first).length < 5_200) {
            await first.more();
        }
        await pages.flush();
        first.close();
        server.calls.length = 0;

        const again = reader(server.source, pages);
        await again.open();
        expect(again.state().reconciled).toEqual({ kept: 5_200, fetched: 0, dropped: 0 });
        expect(keysOf(again)).toHaveLength(5_200);
        const index = server.calls.filter((c) => c.route === 'index').map((c) => c.request);
        expect(index).toEqual([
            { schema: 1, limit: 5_000 },
            { schema: 1, cursor: 'c:1:5000', limit: 200 },
        ]);
        expect(again.state().page?.next).toBe('c:1:5200');
        await pages.flush();
        expect((await pages.read(PLACE, VIEW.id))?.page.rows).toHaveLength(5_200);
    });

    it('reads totals again on a reopen, though no stored row changed: they count rows past the copy', async () => {
        const pages = await storedPages();
        const server = pagingServer(250);
        server.summed(true);
        const first = reader(server.source, pages);
        await first.open();
        expect(first.state().page?.totals).toEqual({ amount: 31_125 });
        await pages.flush();
        first.close();

        // Elsewhere: the last row's amount changes, its place in the view (by title) doesn't.
        const rows = [...server.rows];
        rows[249] = { ...rowAt(249, 999), values: { ...rowAt(249).values, amount: 10_000 } };
        server.rows = rows;
        server.calls.length = 0;

        const again = reader(server.source, pages);
        await again.open();
        expect(again.state().reconciled).toEqual({ kept: 100, fetched: 0, dropped: 0 });
        expect(again.state()).toMatchObject({ from: 'live', page: { totals: { amount: 40_876 } } });
        expect(server.calls.map((c) => c.route)).toEqual(['list', 'definition', 'index', 'rows']);
        await pages.flush();
        expect((await pages.read(PLACE, VIEW.id))?.page.totals).toEqual({ amount: 40_876 });
    });

    it('names people as they are now on a reopen where no row changed: a rename, a deactivation', async () => {
        const pages = await storedPages();
        const server = pagingServer(30);
        const first = reader(server.source, pages);
        await first.open();
        await pages.flush();
        first.close();
        const [renamed, deactivated] = Object.keys(TABLE_FIXTURE.page.users);
        expect(renamed).toBeDefined();
        expect(deactivated).toBeDefined();
        server.person(renamed!, { name: 'Renamed Person' });
        server.person(deactivated!, { active: false });

        server.calls.length = 0;
        const again = reader(server.source, pages);
        await again.open();
        expect(again.state()).toMatchObject({ from: 'live', reconciled: { fetched: 0, dropped: 0 } });
        expect(server.calls.map((c) => c.route)).toEqual(['list', 'definition', 'index', 'people']);
        expect(again.state().page?.users[renamed!]?.name).toBe('Renamed Person');
        expect(again.state().page?.users[deactivated!]?.active).toBe(false);
        await pages.flush();
        expect((await pages.read(PLACE, VIEW.id))?.page.users[renamed!]?.name).toBe('Renamed Person');
    });

    it('reads the first page again when the definition changed, or the copy was read in another zone', async () => {
        const pages = await storedPages();
        const server = pagingServer(250);
        const first = reader(server.source, pages);
        await first.open();
        await pages.flush();
        first.close();

        server.bump();
        server.calls.length = 0;
        const changed = reader(server.source, pages);
        await changed.open();
        expect(server.calls.map((c) => c.route)).toEqual(['list', 'definition', 'rows']);
        await pages.flush();
        changed.close();

        server.calls.length = 0;
        const elsewhere = reader(server.source, pages, 'Europe/Madrid');
        await elsewhere.open();
        expect(server.calls.map((c) => c.route)).toEqual(['list', 'definition', 'rows']);
    });

    it('seeds the source’s ETags from the stored copy, so an unchanged list or definition is a 304', async () => {
        const pages = await storedPages();
        const stored: StoredViewPages = {
            v: 1,
            timeZone: 'UTC',
            request: { schema: 1, limit: 100 },
            list: TABLE_FIXTURE.list,
            listTag: 'W/"l1"',
            definition: TABLE_FIXTURE.definition,
            definitionTag: 'W/"d1"',
            page: TABLE_FIXTURE.page,
            storedAt: 5,
        };
        await pages.learn(REF.datasetId, 'everyday');
        await pages.put(PLACE, VIEW.id, stored);
        const tags = createViewTags();
        const source = { ...pagingServer(1).source, tags };
        const made = reader(
            { ...source, list: () => Promise.reject(new ViewSourceError('offline', 'x')) },
            pages,
            'UTC',
        );
        await made.open();
        expect(tags.get(viewUrls(REF).list)?.etag).toBe('W/"l1"');
        expect(tags.get(viewUrls(REF).definition(VIEW.id))?.etag).toBe('W/"d1"');
    });

    it('drops a stored view the server says is gone', async () => {
        const pages = await storedPages();
        const server = pagingServer(10);
        const first = reader(server.source, pages);
        await first.open();
        await pages.flush();
        first.close();
        const gone = reader(
            {
                ...server.source,
                definition: () =>
                    Promise.reject(new ViewSourceError('gone', 'View not found.', 404, 'dataspace.view_not_found')),
            },
            pages,
        );
        await gone.open();
        expect(gone.state()).toMatchObject({ page: null, error: { kind: 'gone' } });
        await pages.flush();
        expect(await pages.read(PLACE, VIEW.id)).toBeNull();
    });
});

describe('losing the dataset', () => {
    const refused = (kind: 'gone' | 'refused', code: string) => () =>
        Promise.reject(new ViewSourceError(kind, 'server text', kind === 'gone' ? 404 : 403, code));

    async function twoViewsStored(count = 30) {
        const pages = await storedPages();
        const server = pagingServer(count);
        for (const viewId of [VIEW.id, 'v_other']) {
            const made = reader(server.source, pages, 'America/New_York', viewId);
            await made.open();
            made.close();
        }
        await pages.flush();
        expect(await pages.read(PLACE, 'v_other')).not.toBeNull();
        expect(await pages.readList(PLACE)).not.toBeNull();
        return { pages, server };
    }

    it('drops every stored view of a dataset the person no longer reads, the list too, and shows none', async () => {
        const { pages, server } = await twoViewsStored();
        const revoked = reader({ ...server.source, definition: refused('gone', 'dataspace.dataset_not_found') }, pages);
        await revoked.open();
        expect(revoked.state()).toMatchObject({
            list: null,
            definition: null,
            page: null,
            from: 'none',
            error: { kind: 'gone', code: 'dataspace.dataset_not_found' },
        });
        await pages.flush();
        expect(await pages.read(PLACE, VIEW.id)).toBeNull();
        expect(await pages.read(PLACE, 'v_other')).toBeNull();
        expect(await pages.readList(PLACE)).toBeNull();
    });

    it('drops the dataset on a 403 too, clearing the rows shown', async () => {
        const { pages, server } = await twoViewsStored();
        const refusedRead = reader({ ...server.source, list: refused('refused', 'read_only') }, pages);
        await refusedRead.open();
        expect(refusedRead.state()).toMatchObject({ page: null, list: null, error: { kind: 'refused' } });
        await pages.flush();
        expect(await pages.read(PLACE, 'v_other')).toBeNull();
    });

    it('drops only the view itself when the view alone was deleted', async () => {
        const { pages, server } = await twoViewsStored();
        const gone = reader({ ...server.source, definition: refused('gone', 'dataspace.view_not_found') }, pages);
        await gone.open();
        expect(gone.state()).toMatchObject({ page: null, error: { kind: 'gone' } });
        await pages.flush();
        expect(await pages.read(PLACE, VIEW.id)).toBeNull();
        expect(await pages.read(PLACE, 'v_other')).not.toBeNull();
        expect(await pages.readList(PLACE)).not.toBeNull();
    });
});

describe('losing the dataset while paging', () => {
    const refusedLater =
        (source: ViewSource, kind: 'gone' | 'refused', code: string) =>
        (ref: TableRef, viewId: string, request: ViewRowsRequest) =>
            request.cursor === undefined
                ? source.rows(ref, viewId, request)
                : Promise.reject(new ViewSourceError(kind, 'server text', kind === 'gone' ? 404 : 403, code));

    async function pagedTwoViews() {
        const pages = await storedPages();
        const server = pagingServer(250);
        for (const viewId of ['v_other', VIEW.id]) {
            const made = reader(server.source, pages, 'America/New_York', viewId);
            await made.open();
            await made.more();
            made.close();
        }
        await pages.flush();
        expect((await pages.read(PLACE, VIEW.id))?.page.rows).toHaveLength(200);
        return { pages, server };
    }

    it.each([
        ['a 403', 'refused', 'read_only'],
        ['a dataset 404', 'gone', 'dataspace.dataset_not_found'],
    ] as const)('drops every stored view and clears the rows on %s for a later page', async (_name, kind, code) => {
        const { pages, server } = await pagedTwoViews();
        const made = reader({ ...server.source, rows: refusedLater(server.source, kind, code) }, pages);
        await made.open();
        expect(keysOf(made)).toHaveLength(200);
        expect(made.state().page?.next).not.toBeNull();
        await made.more();
        expect(made.state()).toMatchObject({
            list: null,
            definition: null,
            page: null,
            from: 'none',
            more: 'idle',
            opening: false,
            error: { kind, code },
        });
        await pages.flush();
        expect(await pages.read(PLACE, VIEW.id)).toBeNull();
        expect(await pages.read(PLACE, 'v_other')).toBeNull();
        expect(await pages.readList(PLACE)).toBeNull();
    });

    it('drops only the view itself when it was deleted between pages', async () => {
        const { pages, server } = await pagedTwoViews();
        const made = reader(
            { ...server.source, rows: refusedLater(server.source, 'gone', 'dataspace.view_not_found') },
            pages,
        );
        await made.open();
        await made.more();
        expect(made.state()).toMatchObject({ page: null, from: 'none', more: 'idle', error: { kind: 'gone' } });
        await pages.flush();
        expect(await pages.read(PLACE, VIEW.id)).toBeNull();
        expect(await pages.read(PLACE, 'v_other')).not.toBeNull();
        expect(await pages.readList(PLACE)).not.toBeNull();
    });
});

describe('a refresh whose rows fail', () => {
    /** The routes, the rows read failing (offline) once `fail` is on. */
    function rowsFailing(server: ReturnType<typeof pagingServer>) {
        let fail = false;
        const source: ViewSource = {
            ...server.source,
            rows: (ref: TableRef, viewId: string, request: ViewRowsRequest) =>
                fail
                    ? Promise.reject(new ViewSourceError('offline', 'Network request failed'))
                    : server.source.rows(ref, viewId, request),
        };
        return {
            source,
            fail(on: boolean) {
                fail = on;
            },
        };
    }

    it('keeps the old definition and its rows together when a changed definition’s rows fail, as of their time', async () => {
        const server = pagingServer(250);
        const failing = rowsFailing(server);
        const made = reader(failing.source, null);
        await made.open();
        expect(made.state()).toMatchObject({ from: 'live', storedAt: null });
        server.bump();
        failing.fail(true);
        await made.reload();
        const state = made.state();
        expect(state.definition?.view.version).toBe(1);
        expect(state.page?.viewVersion).toBe(1);
        expect(keysOf(made)).toHaveLength(100);
        expect(state).toMatchObject({
            from: 'stored',
            storedAt: 1_800_000_000_000,
            opening: false,
            error: { kind: 'offline' },
        });
        expect(en(storedLine(state, 'UTC'))).toMatch(/^Offline\. Showing this view as of /);

        failing.fail(false);
        await made.reload();
        expect(made.state()).toMatchObject({ from: 'live', storedAt: null, error: null });
        expect(made.state().definition?.view.version).toBe(2);
        expect(made.state().page?.viewVersion).toBe(2);
    });

    it('shows the stored snapshot still, and keeps it stored, when a reopen’s new definition can’t read its rows', async () => {
        const pages = await storedPages();
        const server = pagingServer(250);
        const failing = rowsFailing(server);
        const first = reader(failing.source, pages);
        await first.open();
        await pages.flush();
        first.close();

        server.bump();
        failing.fail(true);
        const again = reader(failing.source, pages);
        await again.open();
        expect(again.state().definition?.view.version).toBe(1);
        expect(again.state().page?.viewVersion).toBe(1);
        expect(keysOf(again)).toHaveLength(100);
        expect(again.state()).toMatchObject({ from: 'stored', opening: false, error: { kind: 'offline' } });
        await pages.flush();
        expect((await pages.read(PLACE, VIEW.id))?.definition.view.version).toBe(1);
    });
});

describe('what a workspace doesn’t read yet', () => {
    it('opens an analytical table’s view without asking for rows', async () => {
        const server = pagingServer(10);
        server.analytical(true);
        const made = reader(server.source, null);
        await made.open();
        expect(made.state()).toMatchObject({ unavailable: 'analytical', page: null, error: null });
        expect(server.calls.map((c) => c.route)).toEqual(['list', 'definition']);
    });

    it('opens a layout the server doesn’t read rows of as unavailable, the fixtures’ every layout as usual', async () => {
        const server = pagingServer(10);
        server.layout('timeline');
        const made = reader(server.source, null);
        await made.open();
        expect(made.state()).toMatchObject({ unavailable: 'layout' });
        expect(server.calls.some((c) => c.route === 'rows')).toBe(false);
        const preview = reader({ ...server.source, live: false }, null);
        await preview.open();
        expect(preview.state().unavailable).toBeNull();
    });

    it('takes an analytical refusal of a read as unavailable, not as an error', async () => {
        const server = pagingServer(10);
        const made = reader(
            {
                ...server.source,
                rows: () =>
                    Promise.reject(new ViewSourceError('analytical', 'analytical', 400, 'dataspace.view_analytical')),
            },
            null,
        );
        await made.open();
        expect(made.state()).toMatchObject({ unavailable: 'analytical', error: null });
    });
});

describe('layouts the phone doesn’t draw, and the server’s layouts (#164, #173)', () => {
    it('opens a view of a later release’s layout with its definition and no rows, not as an error', async () => {
        const server = pagingServer(10);
        server.layout('timeline');
        server.served(['table', 'list', 'board', 'calendar', 'gallery', 'timeline']);
        const made = reader(server.source, null);
        await made.open();
        expect(made.state()).toMatchObject({ unavailable: 'layout', page: null, error: null, opening: false });
        expect(made.state().definition?.view.layout).toBe('timeline');
        expect(server.calls.map((c) => c.route)).toEqual(['list', 'definition']);
    });

    it.each(['list', 'board', 'calendar', 'gallery'])(
        'reads a %s view’s rows when the server lists it, not from a server before `layouts`',
        async (layout) => {
            const server = pagingServer(10);
            server.layout(layout);
            server.served(['table', 'list', 'board', 'calendar', 'gallery']);
            const made = reader(server.source, null);
            await made.open();
            expect(made.state()).toMatchObject({ unavailable: null, from: 'live', error: null });
            expect(keysOf(made)).toHaveLength(10);
            const old = pagingServer(10);
            old.layout(layout);
            old.served(null);
            const before = reader(old.source, null);
            await before.open();
            expect(before.state()).toMatchObject({ unavailable: 'layout', page: null, error: null });
            expect(old.calls.some((c) => c.route === 'rows')).toBe(false);
        },
    );

    it('reconciles a stored list by the index, and reads a stored board’s first page again', async () => {
        for (const layout of ['list', 'board']) {
            const pages = await storedPages();
            const server = pagingServer(20);
            server.layout(layout);
            server.served(['table', 'list', 'board']);
            const first = reader(server.source, pages);
            await first.open();
            await pages.flush();
            first.close();
            server.calls.splice(0);
            const again = reader(server.source, pages);
            await again.open();
            expect(again.state(), layout).toMatchObject({ unavailable: null, from: 'live', error: null });
            expect(keysOf(again), layout).toHaveLength(20);
            // A board's index reads one column at a time (`group`): it is never asked for a whole board.
            expect(
                server.calls.map((c) => c.route),
                layout,
            ).toEqual(layout === 'board' ? ['list', 'definition', 'rows'] : ['list', 'definition', 'index', 'people']);
        }
    });

    it('reads no rows of a table view the server’s list leaves out of `layouts`', async () => {
        const server = pagingServer(10);
        server.served(['board']);
        const made = reader(server.source, null);
        await made.open();
        expect(made.state()).toMatchObject({ unavailable: 'layout', error: null });
        expect(server.calls.some((c) => c.route === 'rows')).toBe(false);
    });

    it('reads a table view as before from a server that sends no `layouts`, or lists the table', async () => {
        for (const layouts of [null, ['table']]) {
            const server = pagingServer(10);
            server.served(layouts);
            const made = reader(server.source, null);
            await made.open();
            expect(made.state()).toMatchObject({ unavailable: null, from: 'live', error: null });
            expect(keysOf(made)).toHaveLength(10);
        }
    });

    it('takes a rows read’s 400 view_layout_unsupported as the open-on-web state, with its list and definition', async () => {
        const server = pagingServer(10);
        const made = reader(
            {
                ...server.source,
                rows: () =>
                    Promise.reject(
                        new ViewSourceError('layout', 'server text', 400, 'dataspace.view_layout_unsupported'),
                    ),
            },
            null,
        );
        await made.open();
        expect(made.state()).toMatchObject({ unavailable: 'layout', page: null, error: null, opening: false });
        expect(made.state().list?.views[0]?.id).toBe(VIEW.id);
        expect(made.state().definition?.view.id).toBe(VIEW.id);
    });

    it('takes a reconcile’s index refused for its layout the same way', async () => {
        const pages = await storedPages();
        const server = pagingServer(20);
        const first = reader(server.source, pages);
        await first.open();
        await pages.flush();
        first.close();
        const again = reader(
            {
                ...server.source,
                index: () =>
                    Promise.reject(
                        new ViewSourceError('layout', 'server text', 400, 'dataspace.view_layout_unsupported'),
                    ),
            },
            pages,
        );
        await again.open();
        expect(again.state()).toMatchObject({ unavailable: 'layout', page: null, error: null, opening: false });
    });

    it('takes a later page refused for its layout as the open-on-web state, not a failed load', async () => {
        const server = pagingServer(250);
        let refuse = false;
        const made = reader(
            {
                ...server.source,
                rows: (...args: Parameters<typeof server.source.rows>) =>
                    refuse
                        ? Promise.reject(
                              new ViewSourceError('layout', 'server text', 400, 'dataspace.view_layout_unsupported'),
                          )
                        : server.source.rows(...args),
            },
            null,
        );
        await made.open();
        expect(keysOf(made)).toHaveLength(100);
        refuse = true;
        await made.more();
        expect(made.state()).toMatchObject({
            unavailable: 'layout',
            page: null,
            error: null,
            more: 'idle',
            opening: false,
        });
        expect(made.state().definition?.view.id).toBe(VIEW.id);
        // Nothing more to read: the view opens on the web.
        await made.more();
        expect(made.state().page).toBeNull();
    });
});

describe('a board column’s own reads (`group`)', () => {
    const ADA: ViewUser = { name: 'Ada Column', avatar: null, active: true };
    const PLAN: ViewFile = { name: 'plan.pdf', size: 10, type: 'application/pdf', thumb: false };
    /** A board whose column reads answer their group's cards, naming a person and a file only they hold. */
    function boardServer(skew: { version?: boolean; refuse?: ViewSourceError } = {}) {
        const server = pagingServer(30);
        server.layout('board');
        server.served(['table', 'list', 'board']);
        const source: ViewSource = {
            ...server.source,
            async rows(ref: TableRef, viewId: string, request: ViewRowsRequest) {
                const page = await server.source.rows(ref, viewId, request);
                if (request.group === undefined) {
                    return page;
                }
                if (skew.refuse !== undefined) {
                    throw skew.refuse;
                }
                const from = request.cursor === undefined ? 0 : 5;
                return {
                    ...page,
                    viewVersion: skew.version === true ? page.viewVersion + 1 : page.viewVersion,
                    rows: Array.from({ length: 5 }, (_, n) => ({ ...rowAt(100 + from + n), group: request.group })),
                    users: { u_col: ADA },
                    files: { f_col: PLAN },
                    next: request.cursor === undefined ? 'col:1' : null,
                } as ViewRowsPage;
            },
        };
        return { server, source };
    }

    it('sends a column read its group and cursor with the first read’s size, range and draft', () => {
        const first: ViewRowsRequest = {
            schema: 1,
            limit: 50,
            useDraft: true,
            range: { from: 'a', to: 'b' },
        } as ViewRowsRequest;
        expect(columnRequest(first, 'West')).toEqual({
            schema: 1,
            group: 'West',
            limit: 50,
            useDraft: true,
            range: { from: 'a', to: 'b' },
        });
        expect(columnRequest(first, null, 'c:1')).toMatchObject({ group: null, cursor: 'c:1', limit: 50 });
    });

    it('holds a column’s cards with the names and files they mention, appends its next ones, and never stores them', async () => {
        const pages = await storedPages();
        const { server, source } = boardServer();
        const made = reader(source, pages);
        await made.open();
        await made.column('West');
        expect(made.state().column).toMatchObject({ key: 'West', next: 'col:1', users: { u_col: ADA } });
        expect(made.state().column?.rows).toHaveLength(5);
        await made.column('West', 'col:1');
        expect(made.state().column?.rows).toHaveLength(10);
        expect(made.state()).toMatchObject({
            columnRead: null,
            column: { next: null, files: { f_col: PLAN } },
        });
        expect(server.calls.filter((c) => c.route === 'rows').map((c) => (c.request as ViewRowsRequest).group)).toEqual(
            [undefined, 'West', 'West'],
        );
        await pages.flush();
        expect((await pages.read(PLACE, VIEW.id))?.page.rows).toHaveLength(30);
        // The view read again: the column's cards go with the first page they were read under.
        await made.reload();
        expect(made.state()).toMatchObject({ column: null, columnRead: null });
    });

    it('puts a written row in place among a column’s own cards, with the names its answer brought', async () => {
        const { source } = boardServer();
        const made = reader(source, null);
        await made.open();
        await made.column('West');
        const card = made.state().column!.rows[2]!;
        made.patchRow({ ...card, values: { ...card.values, title: 'Renamed' } }, { users: { u_new: ADA } });
        const held = made.state().column!;
        expect(held.rows[2]).toMatchObject({ key: card.key, group: 'West', values: { title: 'Renamed' } });
        expect(held.users).toMatchObject({ u_col: ADA, u_new: ADA });
        expect(held.rows).toHaveLength(5);
    });

    it('keeps whether a column’s last read stopped short, on its first read and a later one', async () => {
        const { source } = boardServer();
        const short: ViewSource = {
            ...source,
            async rows(ref: TableRef, viewId: string, request: ViewRowsRequest) {
                const page = await source.rows(ref, viewId, request);
                return request.group === undefined ? page : { ...page, truncated: true, next: null };
            },
        };
        const made = reader(short, null);
        await made.open();
        await made.column('West');
        expect(made.state().column).toMatchObject({ key: 'West', next: null, truncated: true });
        await made.column('West', 'col:1');
        expect(made.state().column).toMatchObject({ next: null, truncated: true });
    });

    it('reads the view again when a column’s cards come at another version than the board shown', async () => {
        const { server, source } = boardServer({ version: true });
        const made = reader(source, null);
        await made.open();
        server.calls.length = 0;
        await made.column('West');
        expect(server.calls.map((c) => c.route)).toEqual(['rows', 'list', 'definition', 'rows']);
        expect(made.state()).toMatchObject({ column: null, columnRead: null, from: 'live', error: null });
    });

    it('drops the dataset and clears the board when a column’s read says the person lost it', async () => {
        const pages = await storedPages();
        const { source } = boardServer({
            refuse: new ViewSourceError('refused', 'server text', 403, 'dataspace.forbidden'),
        });
        const made = reader(source, pages);
        await made.open();
        await pages.flush();
        expect(await pages.read(PLACE, VIEW.id)).not.toBeNull();
        await made.column('West');
        expect(made.state()).toMatchObject({ page: null, list: null, column: null, error: { kind: 'refused' } });
        await pages.flush();
        expect(await pages.read(PLACE, VIEW.id)).toBeNull();
    });

    it('takes no column read while the view is read again, and ends a failed refresh with no column held', async () => {
        const pages = await storedPages();
        const { server, source } = boardServer();
        const first = reader(source, pages);
        await first.open();
        await first.column('West');
        await pages.flush();
        first.close();
        server.down(true);
        const again = reader(source, pages);
        const reading = again.open();
        // The stored page shows while the read goes on: a column read now is not taken.
        await again.column('West');
        expect(again.state()).toMatchObject({ opening: true, column: null, columnRead: null });
        await reading;
        // The refresh failed: the stored board shows, the column still to read (the screen reads it now).
        expect(again.state()).toMatchObject({ opening: false, from: 'stored', column: null, columnRead: null });
        server.down(false);
        await again.column('West');
        expect(again.state().column?.rows).toHaveLength(5);
    });

    it('says a column read that didn’t come, keeping the board', async () => {
        const { source } = boardServer({ refuse: new ViewSourceError('offline', 'Network request failed') });
        const made = reader(source, null);
        await made.open();
        await made.column('West');
        expect(made.state()).toMatchObject({
            columnRead: { key: 'West', state: 'failed' },
            column: null,
            error: null,
        });
        expect(keysOf(made)).toHaveLength(30);
    });
});

describe('the first page’s total (#164)', () => {
    it('keeps the first page’s total as later pages append, and has none from a server before it', async () => {
        const server = pagingServer(250);
        server.counted(true);
        const made = reader(server.source, null);
        await made.open();
        expect(made.state().page?.total).toBe(250);
        await made.more();
        expect(keysOf(made)).toHaveLength(200);
        expect(made.state().page?.total).toBe(250);

        const older = pagingServer(250);
        const plain = reader(older.source, null);
        await plain.open();
        expect(plain.state().page).not.toHaveProperty('total');
    });

    it('never shows a stored total as live after a reconcile that stops short of the end', async () => {
        const pages = await storedPages();
        const server = pagingServer(250);
        server.counted(true);
        const first = reader(server.source, pages);
        await first.open();
        await pages.flush();
        first.close();
        server.rows = [...server.rows, rowAt(250), rowAt(251)];
        const again = reader(server.source, pages);
        await again.open();
        expect(again.state().reconciled).not.toBeNull();
        expect(again.state().page).not.toHaveProperty('total');
    });

    it('counts the rows held as the total after a reconcile that read to the end', async () => {
        const pages = await storedPages();
        const server = pagingServer(40);
        server.counted(true);
        const first = reader(server.source, pages);
        await first.open();
        await pages.flush();
        first.close();
        server.rows = server.rows.slice(0, 37);
        const again = reader(server.source, pages);
        await again.open();
        expect(again.state().reconciled).toMatchObject({ dropped: 3 });
        expect(again.state().page?.total).toBe(37);
    });

    it('takes a fresh first page’s total when totals make a reconcile read it again', async () => {
        const pages = await storedPages();
        const server = pagingServer(250);
        server.counted(true);
        server.summed(true);
        const first = reader(server.source, pages);
        await first.open();
        await pages.flush();
        first.close();
        server.rows = [...server.rows, rowAt(250)];
        const again = reader(server.source, pages);
        await again.open();
        expect(again.state().page?.total).toBe(251);
    });

    it('withTotal: as it came when fresh or absent; the rows held at the end; else left out', () => {
        const meta = { ...TABLE_FIXTURE.page, total: 9 };
        const rows = [rowAt(1), rowAt(2)];
        expect(withTotal(meta, true, { rows, next: 'c' }).total).toBe(9);
        expect(withTotal(UNCOUNTED, false, { rows, next: null })).not.toHaveProperty('total');
        expect(withTotal(meta, false, { rows, next: null }).total).toBe(2);
        expect(withTotal(meta, false, { rows, next: 'c' })).not.toHaveProperty('total');
    });
});

describe('a table’s list of views', () => {
    it('keeps the list, shows the stored one offline, and none from a server without the routes', async () => {
        const pages = await storedPages();
        const server = pagingServer(1);
        expect(await readViewList(server.source, pages, PLACE, () => 7)).toMatchObject({ from: 'live' });
        await pages.flush();
        server.down(true);
        expect(await readViewList(server.source, pages, PLACE)).toMatchObject({
            from: 'stored',
            storedAt: 7,
            error: { kind: 'offline' },
        });
        const notServed = {
            ...server.source,
            list: () => Promise.reject(new ViewSourceError('not-served', 'x', 404, 'flags.unavailable')),
        };
        expect(await readViewList(notServed, pages, PLACE)).toMatchObject({ list: null, from: 'none' });
        const gone = { ...server.source, list: () => Promise.reject(new ViewSourceError('gone', 'x', 404, 'x')) };
        expect(await readViewList(gone, pages, PLACE)).toMatchObject({ list: null });
        await pages.flush();
        expect(await pages.readList(PLACE)).toBeNull();
    });
});

describe('a calendar’s days and a gallery’s cards (CB-469 wave C)', () => {
    const WEEK = { from: '2026-11-22', to: '2026-11-28' };
    const NEXT_WEEK = { from: '2026-11-29', to: '2026-12-05' };
    /** A reader whose calendar reads the days `days()` says, as the screen's mode and day do. */
    function calendarReader(source: ViewSource, pages: ViewPages | null, days: () => { from: string; to: string }) {
        const made = createViewReader({
            source,
            pages,
            ref: REF,
            viewId: VIEW.id,
            timeZone: 'America/New_York',
            request: (view, layout) => firstRequest(view, layout, layout === 'calendar' ? days() : null),
            now: () => 1_800_000_000_000,
        });
        readers.push(made);
        return made;
    }

    it('reads a calendar’s range, every entry a page takes, and reconciles its copy of the same days', async () => {
        const pages = await storedPages();
        const server = pagingServer(30);
        server.layout('calendar');
        server.served(['table', 'list', 'board', 'calendar', 'gallery']);
        const made = calendarReader(server.source, pages, () => WEEK);
        await made.open();
        expect(made.state()).toMatchObject({ unavailable: null, from: 'live', error: null });
        expect(server.calls.find((c) => c.route === 'rows')?.request).toEqual({ schema: 1, range: WEEK, limit: 500 });
        await pages.flush();
        made.close();
        server.calls.splice(0);
        const again = calendarReader(server.source, pages, () => WEEK);
        await again.open();
        expect(again.state().reconciled).toEqual({ kept: 30, fetched: 0, dropped: 0 });
        // The index reads the same days as the rows.
        expect(server.calls.find((c) => c.route === 'index')?.request).toMatchObject({ range: WEEK });
    });

    it('never shows a stored copy of other days under this range, offline either', async () => {
        const pages = await storedPages();
        const server = pagingServer(30);
        server.layout('calendar');
        server.served(['table', 'list', 'board', 'calendar', 'gallery']);
        const first = calendarReader(server.source, pages, () => WEEK);
        await first.open();
        await pages.flush();
        first.close();
        server.down(true);
        const shown: Array<number | undefined> = [];
        const later = calendarReader(server.source, pages, () => NEXT_WEEK);
        later.subscribe(() => shown.push(later.state().page?.rows.length));
        await later.open();
        expect(later.state()).toMatchObject({ page: null, from: 'none', error: { kind: 'offline' } });
        expect(shown.every((rows) => rows === undefined)).toBe(true);
        // The same days' copy still shows offline, with its time.
        const same = calendarReader(server.source, pages, () => WEEK);
        await same.open();
        expect(same.state()).toMatchObject({ from: 'stored', error: { kind: 'offline' } });
        expect(keysOf(same)).toHaveLength(30);
    });

    it('reads other days on a reload, keeping the days shown up until they come', async () => {
        const server = pagingServer(30);
        server.layout('calendar');
        server.served(['table', 'list', 'board', 'calendar', 'gallery']);
        let days = WEEK;
        const made = calendarReader(server.source, null, () => days);
        await made.open();
        days = NEXT_WEEK;
        server.calls.splice(0);
        const going = made.reload();
        // While the next week is read, the week read stays.
        expect(made.state()).toMatchObject({ opening: true });
        expect(keysOf(made)).toHaveLength(30);
        await going;
        expect(server.calls.find((c) => c.route === 'rows')?.request).toEqual({
            schema: 1,
            range: NEXT_WEEK,
            limit: 500,
        });
        expect(made.state()).toMatchObject({ opening: false, from: 'live', error: null });
    });

    it('pages a gallery 60 cards at a time from its top, and reconciles it on reopen', async () => {
        const pages = await storedPages();
        const server = pagingServer(130);
        server.layout('gallery');
        server.served(['table', 'list', 'board', 'calendar', 'gallery']);
        const made = reader(server.source, pages);
        await made.open();
        expect(server.calls.find((c) => c.route === 'rows')?.request).toEqual({ schema: 1, limit: 60 });
        expect(keysOf(made)).toHaveLength(60);
        await made.more();
        await made.more();
        expect(keysOf(made)).toHaveLength(130);
        await pages.flush();
        made.close();
        server.calls.splice(0);
        const again = reader(server.source, pages);
        await again.open();
        expect(again.state().reconciled).toEqual({ kept: 130, fetched: 0, dropped: 0 });
    });
});

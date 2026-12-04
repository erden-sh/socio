import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ViewRowsPage } from '@socio/shared/dataset-views/contract';
import { TABLE_FIXTURE } from '@socio/shared/dataset-views/fixtures/index';

import { firstRequest } from '../../src/shell/dataset-view';
import { createPagesStore, type PagesStore } from '../../src/sync/page-store';
import {
    createViewPages,
    type StoredViewList,
    type StoredViewPages,
    VIEW_PAGES_KIND,
    VIEW_PLACES,
    type ViewPages,
} from '../../src/sync/view-pages';
import { COPY_DROPPED, createViewReader, readViewList, type ViewReader } from '../../src/sync/view-reader';
import { type TableRef, type ViewSource, ViewSourceError } from '../../src/sync/view-source';

import { syncSetup } from './helpers';

// A dataset view's stored pages against every way the phone stops holding
// them (CB-469 step 8): a Space the person lost (told by /api/workspace alone,
// and as the store opens after a kill), through each dataset's recorded Space
// whichever route opened it, a dataset moved to another Space, a dataset no
// longer read, a deleted view, an answer that lands after a drop, and the
// scope ending. Readers open on a dropped copy show nothing of it.
// The sign-out wipe and Remove from this device are tests/data/wipe.test.ts's.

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

const IN_SPACE: TableRef = { datasetId: 'ds-1', table: 'bookings' };
const PRIVATE: TableRef = { datasetId: 'ds-2', table: 'bookings' };

/** A view's pages stored for a dataset whose Space (null: Private) the phone recorded. */
async function storedIn(pages: ViewPages, ref: TableRef, spaceId: string | null, viewId: string) {
    await pages.learn(ref.datasetId, spaceId);
    await pages.put(ref, viewId, stored(viewId));
}

const page: ViewRowsPage = {
    ...TABLE_FIXTURE.page,
    viewId: 'v1',
    viewVersion: TABLE_FIXTURE.definition.view.version,
    draftUsed: false,
    next: null,
};

const stored = (viewId: string): StoredViewPages => ({
    v: 1,
    timeZone: 'UTC',
    request: { schema: 1, limit: 100 },
    list: { ...TABLE_FIXTURE.list, lastUsedViewId: viewId },
    listTag: null,
    definition: { ...TABLE_FIXTURE.definition, view: { ...TABLE_FIXTURE.definition.view, id: viewId } },
    definitionTag: null,
    page: { ...page, viewId },
    storedAt: 1,
});

const list = (): StoredViewList => ({ v: 1, kind: 'list', list: TABLE_FIXTURE.list, listTag: null, storedAt: 1 });

/** A server that never answers a view route: what shows is the stored copy alone. */
const silent = (): ViewSource => {
    const never = () => new Promise<never>(() => {});
    return {
        live: true,
        list: never,
        definition: never,
        rows: never,
        index: never,
        lookup: never,
    } as unknown as ViewSource;
};

/** The fixture's list, naming the dataset's Space as the server does. */
const listIn = (spaceId: string | null, viewId = 'v1') => ({
    ...TABLE_FIXTURE.list,
    dataset: { ...TABLE_FIXTURE.list.dataset, spaceId },
    lastUsedViewId: viewId,
});

/** A server that answers the view routes, its list held until `answer`. */
function heldList(spaceId: string | null) {
    let answer = () => {};
    const asked = new Promise<void>((resolve) => {
        answer = resolve;
    });
    let listed = () => {};
    const listing = new Promise<void>((resolve) => {
        listed = resolve;
    });
    const source = {
        live: true,
        async list() {
            listed();
            await asked;
            return listIn(spaceId);
        },
        definition: async () => ({ ...TABLE_FIXTURE.definition, view: { ...TABLE_FIXTURE.definition.view, id: 'v1' } }),
        rows: async () => page,
        // The stored rows, unchanged: a reopen keeps every one.
        index: async (_ref: TableRef, viewId: string) => ({
            schema: 1,
            viewId,
            viewVersion: page.viewVersion,
            datasetToken: 'g1.1',
            entries: page.rows.map((row) => ({ key: row.key, stamp: row.stamp ?? '' })),
            next: null,
        }),
        lookup: async () => ({ schema: 1, token: 'g1.1', rows: [], users: {}, files: {} }),
        lookupPeople: async () => ({ schema: 1, users: {} }),
    } as unknown as ViewSource;
    return { source, listing, answer };
}

/** A server that answers the view routes at once. */
const answering = (spaceId: string | null) => {
    const held = heldList(spaceId);
    held.answer();
    return held.source;
};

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
            await store.close().catch(() => {});
        }
        await close(options);
    };
    await s.workspace.pull('', null);
    const records = async () =>
        (
            await s.db.all<{ key: string; json: string }>(
                'SELECT key, json FROM rows WHERE collection = ? ORDER BY key',
                [VIEW_PLACES],
            )
        ).map((row) => [row.key, (JSON.parse(row.json) as { spaceId: string | null }).spaceId]);
    const onDisk = async () =>
        (
            await s.db.all<{ scope: string }>('SELECT scope FROM rows WHERE collection = ? ORDER BY scope', [
                VIEW_PAGES_KIND,
            ])
        ).map((row) => row.scope);
    return Object.assign(s, { makeStore, onDisk, records });
}

function readerOn(store: PagesStore, ref: TableRef, viewId: string, source: ViewSource = silent()) {
    const made = createViewReader({
        source,
        pages: store.tableViews,
        ref,
        viewId,
        timeZone: 'UTC',
        request: (view, layout) => firstRequest(view, layout, null),
    });
    readers.push(made);
    return made;
}

/** The reader shows its stored copy (the server says nothing). */
async function showing(made: ViewReader) {
    void made.open();
    await vi.waitFor(() => expect(made.state().from).toBe('stored'));
}

const lost = (made: ViewReader) =>
    expect(made.state()).toMatchObject({
        list: null,
        definition: null,
        page: null,
        from: 'none',
        error: { kind: 'gone', code: COPY_DROPPED },
    });

/** The workspace's Spaces now: `everyday`, and `garden` when asked. */
async function spaces(s: Awaited<ReturnType<typeof setup>>, ids: readonly string[]) {
    s.server.change('workspace', (data) => {
        data.spaces = ids.map((id) => ({ id, name: id, description: '', createdAt: 1 }));
    });
    await s.workspace.pull('', s.workspace.cursor());
}

describe('a Space the person lost', () => {
    it('drops its datasets’ views and lists, told by /api/workspace alone, and clears an open reader (Sol’s repro)', async () => {
        const s = await setup();
        const pages = s.makeStore();
        await storedIn(pages.tableViews, IN_SPACE, 'everyday', 'v1');
        await pages.tableViews.putList(IN_SPACE, list());
        await storedIn(pages.tableViews, PRIVATE, null, 'v9');
        await pages.flush();
        const made = readerOn(pages, IN_SPACE, 'v1');
        await showing(made);

        // No view route is asked: the workspace's list says the Space went.
        await spaces(s, []);
        await vi.waitFor(() => lost(made));
        await pages.flush();
        expect(await s.onDisk()).toEqual(['view-pages:3:ds-2/bookings/v9/']);
        expect(await s.records()).toEqual([['ds-2', null]]);
        expect(await pages.tableViews.read(IN_SPACE, 'v1')).toBeNull();
        expect(await pages.tableViews.readList(IN_SPACE)).toBeNull();

        // Opened again offline: nothing of it.
        const again = readerOn(pages, IN_SPACE, 'v1');
        void again.open();
        await vi.waitFor(() => expect(again.state().opening).toBe(true));
        expect(again.state()).toMatchObject({ page: null, from: 'none' });
    });

    it('drops them as the store opens, through the recorded Space, when a kill came between the list and the drop', async () => {
        const s = await setup();
        const pages = s.makeStore();
        await storedIn(pages.tableViews, IN_SPACE, 'everyday', 'v1');
        await storedIn(pages.tableViews, PRIVATE, null, 'v9');
        await pages.flush();
        await pages.close();
        s.server.change('workspace', (data) => {
            data.spaces = [];
        });
        await s.workspace.pull('', s.workspace.cursor());
        await s.cache.flush();
        expect(await s.onDisk()).toHaveLength(2);

        const next = s.makeStore();
        await vi.waitFor(async () => expect(await s.onDisk()).toEqual(['view-pages:3:ds-2/bookings/v9/']));
        await next.flush();
        expect(await s.records()).toEqual([['ds-2', null]]);
        expect(await next.tableViews.read(IN_SPACE, 'v1')).toBeNull();
    });
});

describe('a dataset moved to another Space', () => {
    it('follows the move: losing the new Space drops it, and the old route finds nothing offline (Sol’s repro)', async () => {
        const s = await setup();
        await spaces(s, ['everyday', 'garden']);
        const pages = s.makeStore();
        // Read in `everyday`, through its tree.
        await readerOn(pages, IN_SPACE, 'v1', answering('everyday')).open();
        await pages.flush();
        expect(await s.records()).toEqual([['ds-1', 'everyday']]);
        // Moved to `garden`, a refresh learns it: the record moves, the copy stays the dataset's.
        await readViewList(answering('garden'), pages.tableViews, IN_SPACE);
        await pages.flush();
        expect(await s.records()).toEqual([['ds-1', 'garden']]);
        expect(await s.onDisk()).toEqual(['view-pages:3:ds-1/bookings/', 'view-pages:3:ds-1/bookings/v1/']);

        // `garden` revoked: the dataset goes, though `everyday` stays.
        await spaces(s, ['everyday']);
        await vi.waitFor(async () => expect(await s.onDisk()).toEqual([]));
        await pages.flush();
        expect(await s.records()).toEqual([]);
        // Reopened offline through the old route (everyday's tree): nothing shows.
        const again = readerOn(pages, IN_SPACE, 'v1');
        void again.open();
        await vi.waitFor(() => expect(again.state().opening).toBe(true));
        expect(again.state()).toMatchObject({ list: null, page: null, from: 'none' });
    });
});

describe('a dataset no longer read', () => {
    it('drops its views and its record, tells every reader of it, and keeps other datasets', async () => {
        const s = await setup();
        const pages = s.makeStore();
        const otherDataset: TableRef = { ...IN_SPACE, datasetId: 'ds-3' };
        await storedIn(pages.tableViews, IN_SPACE, 'everyday', 'v1');
        await storedIn(pages.tableViews, otherDataset, 'everyday', 'v1');
        await pages.flush();
        const here = readerOn(pages, IN_SPACE, 'v1');
        const there = readerOn(pages, IN_SPACE, 'v1');
        const kept = readerOn(pages, otherDataset, 'v1');
        await showing(here);
        await showing(there);
        await showing(kept);

        await pages.tableViews.dropDataset('ds-1');
        lost(here);
        lost(there);
        expect(kept.state().from).toBe('stored');
        await pages.flush();
        expect(await s.onDisk()).toEqual(['view-pages:3:ds-3/bookings/v1/']);
        expect(await s.records()).toEqual([['ds-3', 'everyday']]);
    });
});

describe('a deleted view', () => {
    it('drops that view alone, and clears only its readers', async () => {
        const s = await setup();
        const pages = s.makeStore();
        await storedIn(pages.tableViews, IN_SPACE, 'everyday', 'v1');
        await pages.tableViews.put(IN_SPACE, 'v2', stored('v2'));
        await pages.tableViews.putList(IN_SPACE, list());
        await pages.flush();
        const gone = readerOn(pages, IN_SPACE, 'v1');
        const other = readerOn(pages, IN_SPACE, 'v2');
        await showing(gone);
        await showing(other);

        await pages.tableViews.drop(IN_SPACE, 'v1');
        expect(gone.state()).toMatchObject({ page: null, from: 'none', error: { kind: 'gone' } });
        expect(gone.state().list).not.toBeNull();
        expect(other.state().from).toBe('stored');
        await pages.flush();
        expect(await s.onDisk()).toEqual(['view-pages:3:ds-1/bookings/', 'view-pages:3:ds-1/bookings/v2/']);
    });
});

describe('a dataset with no recorded Space', () => {
    it('keeps its pages off disk, then stores them once a list names its Space', async () => {
        const s = await setup();
        const pages = s.makeStore();
        await pages.tableViews.put(IN_SPACE, 'v1', stored('v1'));
        await pages.flush();
        expect(await s.onDisk()).toEqual([]);

        await readViewList(answering('everyday'), pages.tableViews, IN_SPACE);
        await pages.tableViews.put(IN_SPACE, 'v1', stored('v1'));
        await pages.flush();
        expect(await s.onDisk()).toEqual(['view-pages:3:ds-1/bookings/', 'view-pages:3:ds-1/bookings/v1/']);
    });
});

describe('the scope ending', () => {
    it('tells a reader nothing more once its store closed, and another workspace’s cache.db holds none of it', async () => {
        const a = await setup();
        const b = await setup();
        const pages = a.makeStore();
        await storedIn(pages.tableViews, IN_SPACE, 'everyday', 'v1');
        await pages.flush();
        const made = readerOn(pages, IN_SPACE, 'v1');
        await showing(made);
        await pages.close();
        made.close();

        const other = createViewPages({ db: b.db, fetch: b.authed });
        expect(await other.read(IN_SPACE, 'v1')).toBeNull();
        expect(await other.heldSpaces()).toEqual(new Set());
        await other.close();
        // A's copy stays in A's cache.db alone, for A's next open.
        expect(await a.onDisk()).toEqual(['view-pages:3:ds-1/bookings/v1/']);
    });

    it('drops copies of the older key layouts (by the Space) as the store opens', async () => {
        const s = await setup();
        for (const old of ['view-pages:1:ds-1/bookings/v1/', 'view-pages:2:everyday/ds-1/bookings/v1/']) {
            await s.db.run('INSERT INTO rows VALUES (?, ?, ?, ?, ?, ?)', [VIEW_PAGES_KIND, old, 'v', '{}', null, 1]);
            await s.db.run('INSERT INTO scopes (scope, lastUsed, bytes) VALUES (?, ?, ?)', [old, 1, 2]);
        }
        const pages = s.makeStore();
        await pages.flush();
        await vi.waitFor(async () =>
            expect(await s.db.all('SELECT scope FROM scopes WHERE scope LIKE ?', ['view-pages:%'])).toEqual([]),
        );
        expect(await s.db.all('SELECT scope FROM rows WHERE collection = ?', [VIEW_PAGES_KIND])).toEqual([]);
    });
});

it('keeps the error a reader already shows for its own loss', async () => {
    const s = await setup();
    const pages = s.makeStore();
    await storedIn(pages.tableViews, IN_SPACE, 'everyday', 'v1');
    await pages.flush();
    const refused: ViewSource = {
        ...silent(),
        list: () => Promise.reject(new ViewSourceError('refused', 'server text', 403, 'read_only')),
    };
    const made = readerOn(pages, IN_SPACE, 'v1', refused);
    await made.open();
    await pages.flush();
    expect(made.state()).toMatchObject({ page: null, error: { kind: 'refused' } });
    expect(await s.onDisk()).toEqual([]);
});

describe('a dataset opened through a link that names no Space', () => {
    it('shares its stored pages with its Space’s route, and losing that Space drops them', async () => {
        const s = await setup();
        const pages = s.makeStore();
        // Read through its Space's tree; reopened through a link, online then offline.
        await readerOn(pages, IN_SPACE, 'v1', answering('everyday')).open();
        await pages.flush();
        const linked = readerOn(pages, IN_SPACE, 'v1', answering('everyday'));
        await linked.open();
        // Reconciled over the copy its Space's route stored, not read anew.
        expect(linked.state()).toMatchObject({
            from: 'live',
            error: null,
            reconciled: { kept: page.rows.length, fetched: 0, dropped: 0 },
        });
        const offline = readerOn(pages, IN_SPACE, 'v1');
        await showing(offline);
        expect(offline.state().page?.rows).toHaveLength(page.rows.length);

        await spaces(s, []);
        await vi.waitFor(() => lost(linked));
        lost(offline);
        await pages.flush();
        expect(await s.onDisk()).toEqual([]);
        expect(await pages.tableViews.readList(IN_SPACE)).toBeNull();
    });

    it('keeps a private dataset’s views under the Private group', async () => {
        const s = await setup();
        const pages = s.makeStore();
        await readViewList(answering(null), pages.tableViews, IN_SPACE, () => 5);
        await pages.flush();
        expect(await s.onDisk()).toEqual(['view-pages:3:ds-1/bookings/']);
        expect(await s.records()).toEqual([['ds-1', null]]);
        expect(await pages.tableViews.heldSpaces()).toEqual(new Set());
    });
});

describe('an answer to a read that began before a drop', () => {
    /** The store, its `learn` or `putList` held open once it has done its work, until `release`. */
    function holding(real: ViewPages, step: 'learn' | 'putList') {
        let release = () => {};
        const released = new Promise<void>((resolve) => {
            release = resolve;
        });
        let entered = () => {};
        const inside = new Promise<void>((resolve) => {
            entered = resolve;
        });
        const held: ViewPages = {
            ...real,
            [step]: async (...args: never[]) => {
                await (real[step] as (...a: never[]) => Promise<void>)(...args);
                entered();
                await released;
            },
        };
        return { pages: held, inside, release };
    }

    for (const step of ['learn', 'putList'] as const) {
        it(`is not shown, and nothing of it stays, when another table’s read revokes the dataset during its \`${step}\` (Sol’s repro)`, async () => {
            const s = await setup();
            const pages = s.makeStore();
            const gated = holding(pages.tableViews, step);
            const reading = readViewList(answering('everyday'), gated.pages, IN_SPACE, () => 5);
            await gated.inside;
            // Another table of the dataset: the server refuses it, the dataset is no longer read.
            const refused = {
                ...silent(),
                list: () => Promise.reject(new ViewSourceError('refused', 'x', 403, 'read_only')),
            } as ViewSource;
            expect(await readViewList(refused, pages.tableViews, { ...IN_SPACE, table: 'rooms' })).toMatchObject({
                list: null,
                error: { kind: 'refused' },
            });
            gated.release();
            expect(await reading).toMatchObject({
                list: null,
                from: 'none',
                error: { kind: 'gone', code: COPY_DROPPED },
            });
            await pages.flush();
            expect(await s.onDisk()).toEqual([]);
            expect(await s.records()).toEqual([]);
            expect(await pages.tableViews.readList(IN_SPACE)).toBeNull();
        });
    }

    it('is neither kept nor shown by the dataset’s list of views', async () => {
        const s = await setup();
        const pages = s.makeStore();
        const held = heldList('everyday');
        const reading = readViewList(held.source, pages.tableViews, IN_SPACE, () => 5);
        await held.listing;
        await pages.tableViews.dropSpace('everyday');
        held.answer();
        expect(await reading).toMatchObject({ list: null, from: 'none', error: { kind: 'gone', code: COPY_DROPPED } });
        await pages.flush();
        expect(await s.onDisk()).toEqual([]);
        expect(await s.records()).toEqual([]);
    });

    it('is not kept by a list read that began before its dataset was dropped', async () => {
        const s = await setup();
        const pages = s.makeStore();
        const held = heldList(null);
        const reading = readViewList(held.source, pages.tableViews, PRIVATE, () => 5);
        await held.listing;
        await pages.tableViews.dropDataset(PRIVATE.datasetId);
        held.answer();
        expect(await reading).toMatchObject({ list: null, error: { code: COPY_DROPPED } });
        await pages.flush();
        expect(await s.onDisk()).toEqual([]);
    });

    it('is not kept by a reader, when the Space the list names was lost while it read', async () => {
        const s = await setup();
        const pages = s.makeStore();
        const held = heldList('everyday');
        const made = readerOn(pages, IN_SPACE, 'v1', held.source);
        const opening = made.open();
        await held.listing;
        await pages.tableViews.dropSpace('everyday');
        held.answer();
        await opening;
        lost(made);
        await pages.flush();
        expect(await s.onDisk()).toEqual([]);
        expect(await s.records()).toEqual([]);
    });
});

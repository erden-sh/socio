import { afterEach, describe, expect, it, vi } from 'vitest';

import { SPACE_PLACE_REFUSED, type SpaceDatasetItem } from '@socio/shared/spaces/space-items';

import type { AuthedFetch, AuthedRequestInit } from '../../src/net/authed-fetch';
import { NetworkError } from '../../src/net/errors';
import { datasetScreen, datasetShown, type DatasetShown } from '../../src/shell/space-items';
import { createPagesStore, type PagesStore } from '../../src/sync/page-store';
import {
    itemChanged,
    locateDataset,
    placeBody,
    placeDataset,
    PRIVATE_ITEMS,
    SPACE_ITEMS,
    SPACE_ITEMS_SNAPSHOT,
} from '../../src/sync/space-items';
import { en } from '../helpers/words';

import { syncSetup } from './helpers';

// Datasets in Spaces (CB-469), against a real cache.db: a Space's items and the
// Private group pulled with their ETags (a 304 changes nothing), kept whole on
// each 200 so a change lands whatever its version's hash (#663: equality, not
// order), an unknown kind kept, read back offline by a new store, dropped with
// the Space, and a placement's PATCH and its refusals in the server's words.

type Setup = Awaited<ReturnType<typeof syncSetup>>;
const open: Setup[] = [];
afterEach(async () => {
    for (const s of open.splice(0)) {
        await s.close().catch(() => {});
    }
});

const json = (body: unknown, status = 200, etag?: string) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', ...(etag === undefined ? {} : { etag }) },
    });

const page = { kind: 'page', id: 'p1', parentId: null, title: 'Project X', position: '000000000000001.p1', version: 3 };
const dataset = {
    kind: 'dataset',
    id: 'ds1',
    parentId: 'p1',
    title: 'Tasks',
    position: '000000000000002.ds1',
    version: 10,
    owner: 'person',
    tables: [{ name: 'tasks', title: 'Tasks', rows: 12, analytical: false }],
};

async function setup() {
    const s = await syncSetup();
    open.push(s);
    const asked: Array<{ path: string; init?: AuthedRequestInit }> = [];
    let items: unknown[] = [page, dataset];
    let mine: unknown[] = [];
    let tag = 'W/"a"';
    // The dataset's detail (`GET /api/data/datasets/:id`), a Space list's refusal, and a held answer.
    let detail: () => Response = () => json({ error: 'Dataset not found.' }, 404);
    let spaceStatus = 200;
    let hold: Promise<void> = Promise.resolve();
    const stores: PagesStore[] = [];
    const routed: AuthedFetch = async (input, init) => {
        if (input.startsWith('/api/data/datasets/')) {
            asked.push({ path: input });
            return detail();
        }
        if (/^\/api\/spaces\/[^/]+\/items$/.test(input) && spaceStatus !== 200) {
            asked.push({ path: input });
            await hold;
            return json({ error: 'Space not found.' }, spaceStatus);
        }
        if (/^\/api\/spaces\/[^/]+\/items$/.test(input) || input === '/api/data/private-items') {
            asked.push({ path: input, ...(init === undefined ? {} : { init }) });
            await hold;
            const sent = (init?.headers as Record<string, string> | undefined)?.['if-none-match'];
            if (sent === tag) {
                return new Response(null, { status: 304, headers: { etag: tag } });
            }
            return input.startsWith('/api/spaces/')
                ? json({ schema: 1, spaceId: 'everyday', items }, 200, tag)
                : json({ schema: 1, scope: 'private', items: mine }, 200, tag);
        }
        return s.authed(input, init);
    };
    const makeStore = () => {
        const store = createPagesStore({
            scopeId: `test-${stores.length}`,
            db: s.db,
            fetch: routed,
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
    return Object.assign(s, {
        makeStore,
        routed,
        asked,
        set: (next: {
            items?: unknown[];
            mine?: unknown[];
            tag?: string;
            detail?: () => Response;
            spaceStatus?: number;
            hold?: Promise<void>;
        }) => {
            items = next.items ?? items;
            mine = next.mine ?? mine;
            tag = next.tag ?? tag;
            detail = next.detail ?? detail;
            spaceStatus = next.spaceStatus ?? spaceStatus;
            hold = next.hold ?? hold;
        },
    });
}

const ids = (store: PagesStore, spaceId: string) => [...store.items.space(spaceId).collection.keys()].sort();

describe('a Space’s items (CB-469)', () => {
    it('pulls pages and datasets by id, sends the ETag back, and a 304 changes nothing', async () => {
        const s = await setup();
        const store = s.makeStore();
        const space = store.items.space('everyday');
        expect((await space.pull()).outcome).toBe('fresh');
        expect(ids(store, 'everyday')).toEqual(['ds1', 'p1']);
        expect(s.asked[0]?.path).toBe('/api/spaces/everyday/items');
        await space.pull();
        expect(s.asked[1]?.init?.headers).toEqual({ 'if-none-match': 'W/"a"' });
        expect(store.items.dataset('ds1', 'everyday')).toMatchObject({ title: 'Tasks', parentId: 'p1' });
        expect(store.items.dataset('p1', 'everyday')).toBeNull();
    });

    it('takes a rename whose new version is lower: versions are hashes, compared for equality only (#663)', async () => {
        const s = await setup();
        const store = s.makeStore();
        await store.items.space('everyday').pull();
        s.set({ items: [page, { ...dataset, title: 'Open tasks', parentId: null, version: 3 }], tag: 'W/"b"' });
        await store.items.space('everyday').pull();
        const renamed = store.items.dataset('ds1', 'everyday');
        expect(renamed).toMatchObject({ title: 'Open tasks', parentId: null, version: 3 });
        expect(itemChanged({ version: 10 }, renamed!)).toBe(true);
        expect(itemChanged(renamed, { version: 3 })).toBe(false);
        expect(itemChanged(null, { version: 3 })).toBe(true);
    });

    it('keeps an item of a kind it doesn’t know, and refuses a body that isn’t the list', async () => {
        const s = await setup();
        const store = s.makeStore();
        s.set({
            items: [page, { kind: 'dashboard', id: 'db1', parentId: null, title: 'KPIs', position: 'z', version: 1 }],
        });
        await store.items.space('everyday').pull();
        expect(ids(store, 'everyday')).toEqual(['db1', 'p1']);
        s.set({ items: [{ id: 'x' }], tag: 'W/"c"' });
        const pull = await store.items.space('everyday').pull();
        expect(pull.outcome).toBe('failed');
        expect(ids(store, 'everyday')).toEqual(['db1', 'p1']);
    });

    it('shows the last list offline in a new store, and drops it with the Space', async () => {
        const s = await setup();
        const first = s.makeStore();
        await first.items.space('everyday').pull();
        await s.cache.flush();
        const second = s.makeStore();
        await second.items.space('everyday').loaded;
        expect(ids(second, 'everyday')).toEqual(['ds1', 'p1']);
        await second.items.dropSpace('everyday');
        await s.cache.flush();
        const rows = await s.db.all<{ key: string }>('SELECT key FROM rows WHERE collection = ? AND scope = ?', [
            SPACE_ITEMS,
            'everyday',
        ]);
        expect(rows).toEqual([]);
        expect(SPACE_ITEMS_SNAPSHOT.scopedPath?.('a b')).toBe('/api/spaces/a%20b/items');
    });

    it('pulls the Private group from its own route', async () => {
        const s = await setup();
        const store = s.makeStore();
        s.set({ mine: [{ ...dataset, id: 'ds2', parentId: null, socio: { id: 's1', name: 'Scout' } }] });
        await store.items.private().pull();
        expect([...store.items.private().collection.keys()]).toEqual(['ds2']);
        expect(store.items.dataset('ds2', null)).toMatchObject({ socio: { name: 'Scout' } });
        expect(s.asked.map((a) => a.path)).toEqual(['/api/data/private-items']);
        expect(s.cache.rows(PRIVATE_ITEMS).has('ds2')).toBe(true);
    });
});

describe('placing a dataset (CB-469, editors only)', () => {
    it('sends the Space and the parent, and only the Space’s null to take it out', () => {
        expect(placeBody({ spaceId: 'sp', parentId: 'p1' })).toEqual({ sharedSpaceId: 'sp', spaceParentId: 'p1' });
        expect(placeBody({ spaceId: 'sp', parentId: null })).toEqual({ sharedSpaceId: 'sp', spaceParentId: null });
        expect(placeBody({ spaceId: null, parentId: 'p1' })).toEqual({ sharedSpaceId: null });
    });

    it('PATCHes the dataset and gives each refusal’s status and code, never its text', async () => {
        const sent: Array<{ input: string; init?: AuthedRequestInit }> = [];
        let answer: () => Response | Promise<Response> = () => json({ id: 'ds1' });
        const fetch = async (input: string, init?: AuthedRequestInit) => {
            sent.push({ input, ...(init === undefined ? {} : { init }) });
            return answer();
        };
        const place = { spaceId: 'sp', parentId: 'p1' };
        expect(await placeDataset({ fetch, datasetId: 'ds 1', place })).toEqual({ outcome: 'placed' });
        expect(sent[0]).toEqual({
            input: '/api/data/datasets/ds%201',
            init: { method: 'PATCH', json: { sharedSpaceId: 'sp', spaceParentId: 'p1' } },
        });
        answer = () => json({ error: SPACE_PLACE_REFUSED, code: 'dataspace.space_place_refused' }, 403);
        expect(await placeDataset({ fetch, datasetId: 'ds1', place })).toEqual({
            outcome: 'refused',
            status: 403,
            code: 'dataspace.space_place_refused',
        });
        answer = () => json({ error: 'That page isn’t in this Space.', code: 'dataspace.page_not_in_space' }, 404);
        expect(await placeDataset({ fetch, datasetId: 'ds1', place })).toEqual({
            outcome: 'refused',
            status: 404,
            code: 'dataspace.page_not_in_space',
        });
        // An older server's refusal with no code.
        answer = () => json({ error: SPACE_PLACE_REFUSED }, 403);
        expect(await placeDataset({ fetch, datasetId: 'ds1', place })).toEqual({
            outcome: 'refused',
            status: 403,
            code: null,
        });
        answer = () => {
            throw new NetworkError('offline');
        };
        expect(await placeDataset({ fetch, datasetId: 'ds1', place })).toEqual({
            outcome: 'refused',
            status: null,
            code: null,
        });
    });
});

const detailBody = (sharedSpaceId: string | null, access: string, id = 'ds1') => ({
    dataset: { id, name: 'Room bookings', sharedSpaceId, spaceParentId: null, access, scratchForDotId: null },
    tables: [
        { name: 'bookings', rowCount: 240, kind: 'transactional', columns: [] },
        { name: 'events', rowCount: Number.NaN, kind: 'analytical', columns: [] },
    ],
});

describe('finding a dataset a link names without its Space (F8)', () => {
    const detail = (sharedSpaceId: string | null, access: string) => json(detailBody(sharedSpaceId, access, 'ds 1'));
    const locate = (
        answer: () => Response | Promise<Response>,
        held: Partial<Record<string, true>> = {},
        options: { heldSpaces?: readonly string[]; network?: boolean } = {},
    ) => {
        const sent: string[] = [];
        const fetch = async (input: string) => {
            sent.push(input);
            return answer();
        };
        const holds = (spaceId: string | null) => held[spaceId ?? 'private'] === true;
        return {
            sent,
            found: locateDataset({
                fetch,
                datasetId: 'ds 1',
                holds,
                heldSpaces: options.heldSpaces ?? ['s1', 's2'],
                ...(options.network === undefined ? {} : { network: options.network }),
            }),
        };
    };

    it('opens a dataset the phone holds in Private without asking, unless asked to ask', async () => {
        const { sent, found } = locate(() => detail('s1', 'read'), { private: true });
        expect(await found).toEqual({ where: 'private', via: 'held', item: null });
        expect(sent).toEqual([]);
        // A refresh, or a held place that no longer lists it: the server's answer wins.
        const again = locate(() => detail('s1', 'read'), { private: true }, { network: true });
        expect(await again.found).toMatchObject({ where: 'space', spaceId: 's1', via: 'network' });
        expect(again.sent).toEqual(['/api/data/datasets/ds%201']);
    });

    it('asks the server once and opens a dataset the person reads in its Space, with its detail as an item', async () => {
        const { sent, found } = locate(() => detail('s2', 'read'));
        const place = await found;
        expect(place).toMatchObject({ where: 'space', spaceId: 's2', via: 'network' });
        expect(sent).toEqual(['/api/data/datasets/ds%201']);
        expect(place.where === 'space' && place.item).toMatchObject({
            kind: 'dataset',
            id: 'ds 1',
            title: 'Room bookings',
            owner: 'person',
            tables: [
                { name: 'bookings', title: 'bookings', rows: 240, analytical: false },
                { name: 'events', title: 'events', rows: null, analytical: true },
            ],
        });
        // The server's Space wins over a stale copy the phone holds elsewhere.
        expect(await locate(() => detail('s2', 'read'), { s1: true }).found).toMatchObject({
            where: 'space',
            spaceId: 's2',
        });
    });

    it('opens the owner’s own dataset in no Space in Private, even before the phone holds it', async () => {
        expect(await locate(() => detail(null, 'owner')).found).toMatchObject({ where: 'private', via: 'network' });
        // Readable but in no Space and not theirs (a socio's shared area): nowhere on the phone.
        expect(await locate(() => detail(null, 'shared')).found).toEqual({ where: 'missing' });
    });

    it('says missing, the same way and with nothing of it, for one they may not read and one that isn’t there', async () => {
        const refusal = () => json({ error: 'Dataset not found.', code: 'dataspace.dataset_not_found' }, 404);
        expect(await locate(refusal).found).toEqual({ where: 'missing' });
        expect(await locate(() => json({ error: 'Forbidden.' }, 403)).found).toEqual({ where: 'missing' });
        // A refusal wins over a copy the phone still holds of a Space they lost.
        expect(await locate(refusal, { s1: true }).found).toEqual({ where: 'missing' });
    });

    it('with no answer goes by the copies the phone holds, else unknown', async () => {
        const offline = () => {
            throw new NetworkError('offline');
        };
        expect(await locate(offline, { s2: true }).found).toEqual({
            where: 'space',
            spaceId: 's2',
            via: 'held',
            item: null,
        });
        expect(await locate(offline, { private: true }, { network: true }).found).toEqual({
            where: 'private',
            via: 'held',
            item: null,
        });
        expect(await locate(offline).found).toEqual({ where: 'unknown' });
        expect(await locate(() => json({ error: 'Away.' }, 503)).found).toEqual({ where: 'unknown' });
        expect(await locate(() => json({ items: [] })).found).toEqual({ where: 'unknown' });
        // Another dataset's body is no answer for this one.
        expect(await locate(() => json(detailBody('s1', 'read', 'other'))).found).toEqual({ where: 'unknown' });
    });
});

/**
 * The dataset screen's steps (screens/dataset.tsx `Dataset` and `DatasetIn`) over a real store: find
 * its place (`locateDataset`), choose that list, draw what `datasetShown` says while the list's first
 * pull is out and after it answers, and ask the server once more when it says `relocate`.
 */
describe('the dataset screen’s decisions over a real store (F8; the screen itself: tests/shell/dataset-render.test.ts)', () => {
    async function screen(s: Awaited<ReturnType<typeof setup>>, store: PagesStore) {
        const steps: string[] = [];
        const locate = (network: boolean) =>
            locateDataset({
                fetch: s.routed,
                datasetId: 'ds1',
                holds: (id) => store.items.dataset('ds1', id) !== null,
                heldSpaces: ['everyday'],
                network,
            });
        let network = false;
        for (;;) {
            const place = await locate(network);
            const list =
                place.where === 'space'
                    ? store.items.space(place.spaceId)
                    : place.where === 'private'
                      ? store.items.private()
                      : null;
            const listed = () =>
                (list === null ? undefined : (list.collection.get('ds1') as SpaceDatasetItem | undefined)) ?? undefined;
            const pull = list?.pull();
            const before = datasetShown({ place, listed: listed(), settled: false });
            steps.push(`before:${shownName(before)}`);
            await pull;
            const after = datasetShown({ place, listed: listed(), settled: true });
            steps.push(`after:${shownName(after)}`);
            if (after.show === 'relocate' && !network) {
                network = true;
                continue;
            }
            return { steps, shown: after, place };
        }
    }
    const shownName = (shown: DatasetShown) =>
        shown.show === 'item' ? `item(${shown.from}:${shown.item.title})` : shown.show;

    it('draws nothing, then the dataset, while a Space’s list answers late after a successful lookup', async () => {
        const s = await setup();
        const store = s.makeStore();
        let release = () => {};
        s.set({
            detail: () => json(detailBody('everyday', 'read')),
            hold: new Promise<void>((resolve) => {
                release = resolve;
            }),
        });
        const shown = screen(s, store);
        // The list's answer is out: the screen draws the server's copy, never "isn't here".
        await vi.waitFor(() => expect(s.asked.map((a) => a.path)).toContain('/api/spaces/everyday/items'));
        release();
        const { steps } = await shown;
        expect(steps).toEqual(['before:item(detail:Room bookings)', 'after:item(list:Tasks)']);
        expect(steps.some((step) => step.includes('missing'))).toBe(false);
    });

    it('waits, not "isn’t here", for a held Private list’s first answer', () => {
        const place = { where: 'private', via: 'held', item: null } as const;
        expect(datasetShown({ place, listed: undefined, settled: false })).toEqual({ show: 'wait' });
        expect(datasetShown({ place: null, listed: undefined, settled: true })).toEqual({ show: 'wait' });
    });

    it('follows a dataset held in Private that moved into a Space elsewhere, asking the server once', async () => {
        const s = await setup();
        const first = s.makeStore();
        s.set({ mine: [{ ...dataset, parentId: null }] });
        await first.items.private().pull();
        expect(first.items.dataset('ds1', null)).not.toBeNull();
        // Elsewhere it moved into Everyday: Private no longer lists it, the server names the Space.
        s.set({ mine: [], tag: 'W/"moved"', detail: () => json(detailBody('everyday', 'read')) });
        const { steps, place } = await screen(s, first);
        // Its held copy shows until Private's answer drops it; then the server is asked where it went.
        expect(steps).toEqual([
            'before:item(list:Tasks)',
            'after:relocate',
            'before:item(detail:Room bookings)',
            'after:item(list:Tasks)',
        ]);
        expect(place).toMatchObject({ where: 'space', spaceId: 'everyday', via: 'network' });
        expect(s.asked.filter((a) => a.path.startsWith('/api/data/datasets/'))).toHaveLength(1);
    });

    it('draws an owner’s dataset from its detail when its Space’s list refuses them', async () => {
        const s = await setup();
        const store = s.makeStore();
        s.set({ detail: () => json(detailBody('everyday', 'owner')), spaceStatus: 404 });
        const { steps, shown } = await screen(s, store);
        expect(steps).toEqual(['before:item(detail:Room bookings)', 'after:item(detail:Room bookings)']);
        expect(shown.show === 'item' && en(datasetScreen(shown.item, { hidden: true }).intro)).toBe(
            'In a Space you can’t open · 2 tables',
        );
    });

    it('says "isn’t here", naming nothing, for a refused detail', async () => {
        const s = await setup();
        const store = s.makeStore();
        s.set({ detail: () => json({ error: 'Dataset not found.', code: 'dataspace.dataset_not_found' }, 404) });
        const { steps, shown } = await screen(s, store);
        expect(steps).toEqual(['before:missing', 'after:missing']);
        expect(shown).toEqual({ show: 'missing' });
        expect(s.asked.map((a) => a.path)).toEqual(['/api/data/datasets/ds1']);
    });
});

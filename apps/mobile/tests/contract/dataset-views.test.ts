import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openCacheDb } from '../../src/data';
import { createAuthedFetch } from '../../src/net/authed-fetch';
import { memoryJarStore, openCookieJar } from '../../src/net/cookie-jar';
import type { FetchFunction } from '../../src/net/fetch-function';
import { readJson } from '../../src/net/read-body';
import { SIGN_IN_PATH } from '../../src/net/sign-in';
import { readErrorCopy } from '../../src/shell/dataset-reads';
import { boardView, firstRequest, openView } from '../../src/shell/dataset-view';
import { newRowRefusalCopy, REFUSAL_COPY, refusalCopy } from '../../src/shell/dataset-writes';
import { createViewPages } from '../../src/sync/view-pages';
import { createViewReader } from '../../src/sync/view-reader';
import { createLiveViewSource, type TableRef, ViewSourceError } from '../../src/sync/view-source';
import { createNodeSqliteDriver } from '../helpers/node-sqlite-driver';
import { CACHE_KEY } from '../sync/helpers';

// The dataset views' contract test (CB-469 step 8): the live source and the
// reader against a real local Socio server with the `dataset-views` flag on,
// seeded by `node apps/mobile/e2e/servers.mjs --datasets` (240 made-up
// bookings and a shared view sorted by amount on workspace A). It needs
// `pnpm run build`, and runs only when SOCIO_CONTRACT_CREDENTIALS names the
// credentials file servers.mjs wrote with its `datasets`; CI skips it.

const CREDENTIALS = process.env.SOCIO_CONTRACT_CREDENTIALS;

interface Credentials {
    password: string;
    accounts: { email: string }[];
    servers: { origin: string }[];
    datasets?: Record<
        string,
        {
            datasetId: string;
            viewId: string;
            boardViewId?: string;
            listViewId?: string;
            galleryViewId?: string;
            table: string;
            rows: number;
            control: number;
        }
    >;
}

const credentials = CREDENTIALS === undefined ? null : (JSON.parse(readFileSync(CREDENTIALS, 'utf8')) as Credentials);
const seeded = credentials?.datasets?.A;

const nodeFetch: FetchFunction = (url, init) => fetch(url, init as RequestInit);

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

async function setup() {
    const origin = credentials!.servers[0]!.origin;
    const jar = await openCookieJar({ origin, store: memoryJarStore() });
    const request = createAuthedFetch({
        origin,
        jar,
        fetch: nodeFetch,
        userAgent: 'Socio/0.1.0 (contract test)',
        signal: new AbortController().signal,
    });
    const signIn = await request(SIGN_IN_PATH, {
        method: 'POST',
        json: { email: credentials!.accounts[0]!.email, password: credentials!.password },
    });
    await readJson(signIn);
    const directory = mkdtempSync(join(tmpdir(), 'socio-views-contract-'));
    const opened = await openCacheDb(createNodeSqliteDriver(), directory, CACHE_KEY);
    cleanups.push(async () => {
        await opened.db.close();
        rmSync(directory, { recursive: true, force: true });
    });
    const pages = createViewPages({ db: opened.db, fetch: request });
    const source = createLiveViewSource({ fetch: request, timeZone: 'America/Chicago' });
    const ref: TableRef = { datasetId: seeded!.datasetId, table: seeded!.table };
    const reader = (viewId = seeded!.viewId) => {
        const made = createViewReader({
            source,
            pages,
            ref,
            viewId,
            timeZone: 'America/Chicago',
            request: (view, layout) => firstRequest(view, layout, null),
        });
        cleanups.push(() => made.close());
        return made;
    };
    return { request, source, pages, ref, reader };
}

describe.skipIf(seeded === undefined)('dataset views against a local server', () => {
    it('lists the table’s views and reads the shared one, every page by its cursor', async () => {
        const { source, ref, reader } = await setup();
        const list = await source.list(ref);
        expect(list.table).toMatchObject({ name: seeded!.table, analytical: false, hasKey: true });
        expect(list.views.map((v) => v.id)).toContain(seeded!.viewId);
        const made = reader();
        await made.open();
        expect(made.state()).toMatchObject({ from: 'live', error: null, unavailable: null });
        expect(made.state().page?.rows).toHaveLength(100);
        while (made.state().page?.next !== null) {
            await made.more();
            expect(made.state().error).toBeNull();
        }
        const rows = made.state().page!.rows;
        expect(rows).toHaveLength(seeded!.rows);
        expect(new Set(rows.map((row) => row.key)).size).toBe(seeded!.rows);
        // Keys are opaque JSON strings, every row stamped, in the view's order (amount, largest first).
        expect(rows.every((row) => typeof row.key === 'string' && row.stamp !== null)).toBe(true);
        const amounts = rows.map((row) => Number(row.values.amount));
        expect(amounts).toEqual([...amounts].sort((a, b) => b - a));
    });

    it('sends the layouts it serves and the first page’s total; the phone opens a gallery on the web', async () => {
        const { source, ref, reader } = await setup();
        const list = await source.list(ref);
        expect(list.layouts).toEqual(expect.arrayContaining(['table', 'list', 'board']));
        const first = await source.rows(ref, seeded!.viewId, { schema: 1, limit: 100 });
        expect(first.total).toBe(seeded!.rows);
        const second = await source.rows(ref, seeded!.viewId, { schema: 1, cursor: first.next!, limit: 100 });
        expect(second.total).toBeUndefined();
        if (seeded!.galleryViewId !== undefined) {
            expect(list.views.find((v) => v.id === seeded!.galleryViewId)?.layout).toBe('gallery');
            const gallery = reader(seeded!.galleryViewId);
            await gallery.open();
            expect(gallery.state()).toMatchObject({ unavailable: 'layout', page: null, error: null, opening: false });
            expect(gallery.state().definition?.view.layout).toBe('gallery');
        }
    });

    it.skipIf(seeded?.listViewId === undefined)(
        'reads a list view page by page, and reconciles it on reopen',
        async () => {
            const { pages, reader } = await setup();
            const made = reader(seeded!.listViewId);
            await made.open();
            expect(made.state()).toMatchObject({ from: 'live', error: null, unavailable: null });
            expect(made.state().definition?.view.layout).toBe('list');
            expect(made.state().page?.rows).toHaveLength(100);
            while (made.state().page?.next !== null) {
                await made.more();
                expect(made.state().error).toBeNull();
            }
            const titles = made.state().page!.rows.map((row) => String(row.values.title));
            expect(titles).toHaveLength(seeded!.rows);
            expect(titles).toEqual([...titles].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
            await pages.flush();
            made.close();
            const again = reader(seeded!.listViewId);
            await again.open();
            expect(again.state()).toMatchObject({ from: 'live', error: null });
            expect(again.state().reconciled).toEqual({ kept: seeded!.rows, fetched: 0, dropped: 0 });
        },
    );

    it.skipIf(seeded?.boardViewId === undefined)(
        'reads a board: every column’s group, 50 cards a visible column, each column paged by its own cursor',
        async () => {
            const { source, ref, pages, reader } = await setup();
            const made = reader(seeded!.boardViewId);
            await made.open();
            const { list, definition, page } = made.state();
            expect(made.state()).toMatchObject({ from: 'live', error: null, unavailable: null });
            expect(page?.next).toBeNull();
            // West is hidden: folded, its cards not on the first page; the other rooms 60 cards each, 50 sent.
            expect(page?.groups?.map((g) => [g.key, g.count, g.folded])).toEqual([
                ['West', 60, true],
                ['North', 60, false],
                ['South', 60, false],
                ['East', 60, false],
                // "No Room": empty, but there to move a card into.
                [null, 0, false],
            ]);
            expect(page?.rows).toHaveLength(150);
            const opened = openView(list!, definition!.view, page);
            const board = boardView(page!, opened, { timeZone: 'America/Chicago' }, undefined);
            expect(board.columns.map((c) => [c.key, c.hidden, c.folded])).toEqual([
                ['West', true, true],
                ['North', false, false],
                ['South', false, false],
                ['East', false, false],
                [null, false, false],
            ]);
            expect(board.swipeable[board.focus]?.key).toBe('North');
            expect(board.cards).toHaveLength(50);
            expect(board.more).not.toBeNull();
            // The focused column's next cards, by its cursor: the last 10, then its end.
            const later = await source.rows(ref, seeded!.boardViewId!, {
                schema: 1,
                group: 'North',
                cursor: board.more!,
            });
            expect(later.rows).toHaveLength(10);
            expect(later.next).toBeNull();
            const whole = boardView(page!, opened, { timeZone: 'America/Chicago' }, 'North', {
                key: 'North',
                rows: later.rows,
                next: later.next,
            });
            expect(new Set(whole.cards.map((c) => c.key)).size).toBe(60);
            expect(whole.more).toBeNull();
            // A folded column reads its own first page.
            const west = await source.rows(ref, seeded!.boardViewId!, { schema: 1, group: 'West' });
            expect(west.rows).toHaveLength(50);
            expect(west.rows.every((row) => row.values.room === 'West')).toBe(true);
            expect(west.next).not.toBeNull();
            // A board isn't reconciled by the index on reopen: its first page is read again.
            await pages.flush();
            made.close();
            const again = reader(seeded!.boardViewId);
            await again.open();
            expect(again.state()).toMatchObject({ from: 'live', error: null, reconciled: null });
            expect(again.state().page?.rows).toHaveLength(150);
        },
    );

    it.skipIf(seeded?.boardViewId === undefined)(
        'moves a card as a cell edit of the room, and answers a move from a stale room cell_conflict',
        async () => {
            const { source, ref } = await setup();
            const first = await source.rows(ref, seeded!.boardViewId!, { schema: 1, group: 'South', limit: 1 });
            const card = first.rows[0]!;
            const moved = await source.editCell(ref, card.key, { field: 'room', from: 'South', to: 'East' });
            expect(moved.outcome).toBe('saved');
            cleanups.push(
                async () => void (await source.editCell(ref, card.key, { field: 'room', from: 'East', to: 'South' })),
            );
            if (moved.outcome === 'saved') {
                expect(moved.written.row.values.room).toBe('East');
            }
            // A second phone still showing it in South.
            const late = await source.editCell(ref, card.key, { field: 'room', from: 'South', to: 'North' });
            expect(late.outcome).toBe('conflict');
            if (late.outcome === 'conflict') {
                expect(late.conflict).toMatchObject({ field: 'room', current: 'East', row: { key: card.key } });
            }
        },
    );

    it('takes a cursor the server didn’t answer as stale, worded as the phone’s, not the server’s', async () => {
        const { source, ref } = await setup();
        const refused = await source.rows(ref, seeded!.viewId, { schema: 1, cursor: 'not-a-cursor' }).then(
            () => null,
            (error: unknown) => error,
        );
        expect(refused).toBeInstanceOf(ViewSourceError);
        expect(refused).toMatchObject({ kind: 'cursor-stale', code: 'dataspace.cursor_invalid', status: 400 });
        expect(readErrorCopy(refused as ViewSourceError)).toBe(
            'This view changed while you scrolled. Pull to read it again.',
        );
    });

    it('reopens on its stored pages and reconciles them by the index: nothing changed, nothing looked up', async () => {
        const { pages, reader } = await setup();
        const first = reader();
        await first.open();
        await first.more();
        await pages.flush();
        first.close();
        const again = reader();
        await again.open();
        expect(again.state()).toMatchObject({ from: 'live', error: null });
        expect(again.state().reconciled).toEqual({ kept: 200, fetched: 0, dropped: 0 });
        expect(again.state().page?.next).not.toBeNull();
        await again.more();
        expect(again.state().page?.rows).toHaveLength(seeded!.rows);
    });

    it('reopens the view from the top when a draft makes the cursor stale, then drops the draft', async () => {
        const { source, ref, reader } = await setup();
        const made = reader();
        await made.open();
        const definition = made.state().definition!;
        const draft = await source.saveDraft(
            ref,
            seeded!.viewId,
            { ...definition.view, query: { sort: [{ field: 'amount', dir: 'asc' }] } },
            definition.view.version,
        );
        cleanups.push(async () => void (await source.dropDraft(ref, seeded!.viewId)));
        expect(draft.outcome).toBe('saved');
        await made.more();
        expect(made.state()).toMatchObject({ error: null, more: 'idle' });
        expect(made.state().definition?.draft).toBeDefined();
        expect(made.state().page?.rows).toHaveLength(100);
        const amounts = made.state().page!.rows.map((row) => Number(row.values.amount));
        expect(amounts).toEqual([...amounts].sort((a, b) => a - b));
    });

    it('answers a save from an older version with the conflict, and a cell edit with the row, or its conflict', async () => {
        const { source, ref } = await setup();
        const { view } = await source.definition(ref, seeded!.viewId);
        const stale = await source.saveView(ref, seeded!.viewId, view, view.version - 1);
        expect(stale.outcome).toBe('conflict');
        if (stale.outcome === 'conflict') {
            expect(stale.conflict.current.version).toBe(view.version);
        }
        const rows = await source.rows(ref, seeded!.viewId, { schema: 1, limit: 1 });
        const held = rows.rows[0]!;
        const title = String(held.values.title);
        const edit = await source.editCell(ref, held.key, { field: 'title', from: title, to: 'Changed' });
        expect(edit.outcome).toBe('saved');
        if (edit.outcome === 'saved') {
            expect(edit.written.row).toMatchObject({ key: held.key, values: { title: 'Changed' } });
            expect(edit.written.row.stamp).not.toBe(held.stamp);
        }
        cleanups.push(
            async () => void (await source.editCell(ref, held.key, { field: 'title', from: 'Changed', to: title })),
        );
        // A second writer that read the cell before the first: the server's value and row, to settle.
        const late = await source.editCell(ref, held.key, { field: 'title', from: title, to: 'Mine' });
        expect(late.outcome).toBe('conflict');
        if (late.outcome === 'conflict') {
            expect(late.conflict).toMatchObject({ field: 'title', current: 'Changed', row: { key: held.key } });
        }
        await expect(source.rows(ref, 'v_missing', { schema: 1 })).rejects.toMatchObject({ kind: 'gone' });
    });

    it('answers an edit of a row that isn’t there row_gone, and a new row on a taken key key_taken', async () => {
        const { source, ref } = await setup();
        const gone = await source.editCell(ref, JSON.stringify('bk-none'), { field: 'title', from: 'x', to: 'y' });
        expect(gone).toMatchObject({ outcome: 'refused', status: 404, code: 'row_gone' });
        if (gone.outcome === 'refused') {
            expect(refusalCopy(gone)).toBe(REFUSAL_COPY.row_gone);
        }
        const rows = await source.rows(ref, seeded!.viewId, { schema: 1, limit: 1 });
        const held = rows.rows[0]!;
        const taken = await source.createRow(ref, { id: JSON.parse(held.key) as string, title: 'Twice' });
        expect(taken).toMatchObject({ outcome: 'refused', status: 409, code: 'key_taken' });
        if (taken.outcome === 'refused') {
            expect(newRowRefusalCopy(taken, false)).toBe(REFUSAL_COPY.key_taken);
        }
    });

    // Last: it adds a row, which the tests above count.
    it('adds a new row once for its createId: a replay answers 200 with the same row', async () => {
        const { source, ref } = await setup();
        const id = `bk-contract-${Date.now()}`;
        const createId = `contract-${Date.now()}`;
        const made = await source.createRow(ref, { id, title: 'Made by the contract test', amount: 1 }, createId);
        expect(made).toMatchObject({
            outcome: 'created',
            replayed: false,
            written: { row: { key: JSON.stringify(id) } },
        });
        const again = await source.createRow(ref, { id, title: 'Made by the contract test', amount: 1 }, createId);
        expect(again).toMatchObject({
            outcome: 'created',
            replayed: true,
            written: { row: { key: JSON.stringify(id) } },
        });
        const rows = await source.rows(ref, seeded!.viewId, { schema: 1, limit: 1 });
        expect(rows.total).toBe(seeded!.rows + 1);
    });
});

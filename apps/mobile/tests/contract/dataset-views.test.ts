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
import {
    boardView,
    calendarEntries,
    calendarHolds,
    calendarRange,
    firstRequest,
    galleryCover,
    openView,
} from '../../src/shell/dataset-view';
import { newRowRefusalCopy, REFUSAL_COPY, refusalCopy } from '../../src/shell/dataset-writes';
import { createImageCache, datasetImageId } from '../../src/sync/image-cache';
import { createViewPages } from '../../src/sync/view-pages';
import { createViewReader } from '../../src/sync/view-reader';
import { createLiveViewSource, type TableRef, ViewSourceError } from '../../src/sync/view-source';
import { createNodeSqliteDriver } from '../helpers/node-sqlite-driver';
import { en } from '../helpers/words';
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
            calendarViewId?: string;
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
    const reader = (viewId = seeded!.viewId, days: { from: string; to: string } | null = null) => {
        const made = createViewReader({
            source,
            pages,
            ref,
            viewId,
            timeZone: 'America/Chicago',
            request: (view, layout) => firstRequest(view, layout, layout === 'calendar' ? days : null),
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

    it('sends the layouts it serves, every one the phone draws, and the first page’s total', async () => {
        const { source, ref } = await setup();
        const list = await source.list(ref);
        expect(list.layouts).toEqual(expect.arrayContaining(['table', 'list', 'board', 'calendar', 'gallery']));
        const first = await source.rows(ref, seeded!.viewId, { schema: 1, limit: 100 });
        expect(first.total).toBe(seeded!.rows);
        const second = await source.rows(ref, seeded!.viewId, { schema: 1, cursor: first.next!, limit: 100 });
        expect(second.total).toBeUndefined();
    });

    it.skipIf(seeded?.galleryViewId === undefined)(
        'reads a gallery 60 cards a page with its covers’ files, and serves a cover’s bytes to the image cache',
        async () => {
            const { request, pages, reader } = await setup();
            const made = reader(seeded!.galleryViewId);
            await made.open();
            const { list, definition, page } = made.state();
            expect(made.state()).toMatchObject({ from: 'live', error: null, unavailable: null });
            expect(definition?.view.layout).toBe('gallery');
            expect(page?.rows).toHaveLength(60);
            expect(page?.next).not.toBeNull();
            const cover = definition!.view.options.cardCover;
            expect(cover).toBe('photo');
            const covers = page!.rows.map((row) => galleryCover(row, cover, page!.files));
            // The first four bookings have a picture; the fifth a PDF and the rest none: the placeholder.
            expect(covers.slice(0, 6).map((c) => c.state)).toEqual([
                'image',
                'image',
                'image',
                'image',
                'missing',
                'missing',
            ]);
            expect(covers.slice(4).every((c) => c.state === 'missing')).toBe(true);
            const images = covers.flatMap((c) => (c.state === 'image' ? [c] : []));
            expect(images.map((c) => [c.file.name, c.file.type])).toEqual([
                ['north-room.png', 'image/png'],
                ['south-room.png', 'image/png'],
                ['east-room.png', 'image/png'],
                ['west-room.png', 'image/png'],
            ]);
            expect(Object.values(page!.files).map((f) => f.type)).toContain('application/pdf');
            expect(openView(list!, definition!.view, page).layout).toBe('gallery');
            // The cover's bytes, through the dataset-files GET with the session, into the image cache.
            const root = mkdtempSync(join(tmpdir(), 'socio-views-images-'));
            cleanups.push(() => rmSync(root, { recursive: true, force: true }));
            const { workspaceLayout } = await import('../../src/data');
            const fs = await import('node:fs/promises');
            const { existsSync, readdirSync, statSync } = await import('node:fs');
            const cache = createImageCache({
                fetch: request,
                files: {
                    list: async (path) => (existsSync(path) ? readdirSync(path) : []),
                    remove: (path) => fs.rm(path, { force: true }),
                    mkdir: async (path) => void (await fs.mkdir(path, { recursive: true })),
                    size: async (path) => (existsSync(path) ? statSync(path).size : 0),
                    write: (path, bytes) => fs.writeFile(path, bytes),
                    move: (from, to) => fs.rename(from, to),
                },
                layout: workspaceLayout(root, 'c'.repeat(64)),
                setFileProtection: async () => {},
            });
            const loaded = await cache.load(datasetImageId(seeded!.datasetId, images[0]!.fileId), 0, 'dataset');
            expect(loaded.state).toBe('ready');
            const bytes = new Uint8Array(readFileSync((loaded as { path: string }).path));
            expect([...bytes.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
            // A PDF is served as a file, never kept as a picture; a file the dataset hasn't, gone.
            const pdf = Object.entries(page!.files).find(([, f]) => f.type === 'application/pdf')![0];
            expect(await cache.load(datasetImageId(seeded!.datasetId, pdf), 0, 'dataset')).toEqual({ state: 'failed' });
            expect(await cache.load(datasetImageId(seeded!.datasetId, 'f_none'), 0, 'dataset')).toEqual({
                state: 'gone',
            });
            // Paged from its top to every booking, then reconciled on reopen.
            while (made.state().page?.next !== null) {
                await made.more();
                expect(made.state().error).toBeNull();
            }
            expect(made.state().page?.rows).toHaveLength(seeded!.rows);
            await pages.flush();
            made.close();
            const again = reader(seeded!.galleryViewId);
            await again.open();
            expect(again.state().reconciled).toEqual({ kept: seeded!.rows, fetched: 0, dropped: 0 });
        },
    );

    it.skipIf(seeded?.calendarViewId === undefined)(
        'reads a calendar’s days in the phone’s zone, each range by itself, and reconciles the same days on reopen',
        async () => {
            const { pages, reader } = await setup();
            // November 2026's month grid: six weeks from Sunday, Nov 1, every booking's day in it.
            const month = calendarRange('month', '2026-11-15');
            const made = reader(seeded!.calendarViewId, month);
            await made.open();
            const { list, definition, page } = made.state();
            expect(made.state()).toMatchObject({ from: 'live', error: null, unavailable: null });
            expect(definition?.view.layout).toBe('calendar');
            expect(page?.range).toMatchObject({ ...month, dateField: 'day', timeZone: 'America/Chicago' });
            expect(calendarHolds(page!, month)).toBe(true);
            expect(page?.rows).toHaveLength(seeded!.rows);
            expect(page?.next).toBeNull();
            const opened = openView(list!, definition!.view, page);
            const entries = calendarEntries(page!, opened, { timeZone: 'America/Chicago' });
            expect(entries).toHaveLength(seeded!.rows);
            expect(entries.every((e) => e.startDay >= '2026-11-01' && e.endDay <= '2026-11-28')).toBe(true);
            // A date field's entries are all-day: no time, on their own day.
            expect(entries.every((e) => e.time === null && e.startDay === e.endDay)).toBe(true);
            expect(entries.filter((e) => e.startDay === '2026-11-03')).toHaveLength(9);
            await pages.flush();
            made.close();
            // One day reads that day alone; its range is not the month's, so the month's copy isn't shown for it.
            const day = calendarRange('day', '2026-11-03');
            const one = reader(seeded!.calendarViewId, day);
            await one.open();
            expect(one.state()).toMatchObject({ from: 'live', error: null, reconciled: null });
            expect(one.state().page?.rows).toHaveLength(9);
            expect(one.state().page?.rows.every((row) => row.values.day === '2026-11-03')).toBe(true);
            expect(one.state().page?.range).toMatchObject(day);
            await pages.flush();
            one.close();
            // The same day again: reconciled by the index of those days, nothing fetched.
            const again = reader(seeded!.calendarViewId, day);
            await again.open();
            expect(again.state().reconciled).toEqual({ kept: 9, fetched: 0, dropped: 0 });
        },
    );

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
        expect(en(readErrorCopy(refused as ViewSourceError))).toBe(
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

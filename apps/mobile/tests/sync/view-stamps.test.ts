import { afterEach, describe, expect, it } from 'vitest';

import { VIEW_STAMP_CODES, type ViewRowsPage, type ViewRowsRequest } from '@socio/shared/dataset-views/contract';
import { TABLE_FIXTURE } from '@socio/shared/dataset-views/fixtures/index';

import { storedLine } from '../../src/shell/dataset-reads';
import { firstRequest } from '../../src/shell/dataset-view';
import { HttpError } from '../../src/sync/errors';
import {
    columnSlot,
    createViewReader,
    focusReader,
    type ReaderTimers,
    shownStamps,
    type ViewReader,
} from '../../src/sync/view-reader';
import {
    readErrorOf,
    retryAfterSeconds,
    type TableRef,
    type ViewSource,
    ViewSourceError,
} from '../../src/sync/view-source';
import {
    STAMP_RETRY_FIRST_MS,
    STAMP_RETRY_MAX_MS,
    stampPercent,
    stampRetryDelayMs,
    stampWaitOf,
} from '../../src/sync/view-stamps';
import { en } from '../helpers/words';

// A view read while the server builds the dataset's row stamps after an upgrade (503
// `dataspace.stamps_preparing` with its progress, `dataspace.stamps_not_ready` at the setup's
// start, `dataspace.stamps_no_space` when the disk can't hold them): placed by the code alone,
// the progress read from the params, and the reader reading again by itself, with back-off or the
// server's Retry-After, only while preparing, and never once its screen has gone.

const REF: TableRef = { datasetId: 'ds 1', table: 'bookings' };
const PARAMS = { done: 120, total: 400, percent: 30 };

const refusal = (code: string, params?: unknown, retryAfter: string | null = null) =>
    readErrorOf(
        new HttpError(
            '/x',
            503,
            'server text',
            code,
            params === undefined ? { error: 'server text', code } : { error: 'server text', code, params },
            retryAfter,
        ),
    );

describe('a stamp refusal, by its code', () => {
    it('places stamps_preparing and stamps_not_ready as preparing, stamps_no_space as no-space', () => {
        expect(refusal(VIEW_STAMP_CODES.preparing, PARAMS)).toMatchObject({
            kind: 'preparing',
            status: 503,
            code: VIEW_STAMP_CODES.preparing,
            params: PARAMS,
            retryAfterSeconds: null,
        });
        expect(refusal(VIEW_STAMP_CODES.notReady)).toMatchObject({ kind: 'preparing', params: null });
        expect(refusal(VIEW_STAMP_CODES.noSpace, PARAMS)).toMatchObject({ kind: 'no-space', params: PARAMS });
        // Any other 503 is still a failed read.
        expect(refusal('dataspace.something_new').kind).toBe('failed');
    });

    it('keeps the answer’s Retry-After, in seconds or as a date', () => {
        expect(refusal(VIEW_STAMP_CODES.preparing, PARAMS, '7').retryAfterSeconds).toBe(7);
        expect(retryAfterSeconds('Thu, 01 Jan 2026 00:00:10 GMT', Date.UTC(2026, 0, 1))).toBe(10);
        expect(retryAfterSeconds('soon')).toBeNull();
        expect(retryAfterSeconds(null)).toBeNull();
    });

    it('reads the progress from percent, else done of total, else none', () => {
        expect(stampPercent(PARAMS)).toBe(30);
        expect(stampPercent({ percent: 99.6 })).toBe(100);
        expect(stampPercent({ percent: -4 })).toBe(0);
        expect(stampPercent({ done: 1, total: 3 })).toBe(33);
        expect(stampPercent({ done: 5, total: 5 })).toBe(99);
        expect(stampPercent({ done: 5, total: 0 })).toBeNull();
        expect(stampPercent({ percent: '30' })).toBeNull();
        expect(stampPercent({})).toBeNull();
        expect(stampPercent(null)).toBeNull();
    });

    it('is a stamp wait only for the two kinds, with their progress', () => {
        expect(stampWaitOf(refusal(VIEW_STAMP_CODES.preparing, PARAMS))).toEqual({ state: 'preparing', percent: 30 });
        expect(stampWaitOf(refusal(VIEW_STAMP_CODES.preparing, { done: 'x' }))).toEqual({
            state: 'preparing',
            percent: null,
        });
        expect(stampWaitOf(refusal(VIEW_STAMP_CODES.notReady))).toEqual({ state: 'preparing', percent: null });
        expect(stampWaitOf(refusal(VIEW_STAMP_CODES.noSpace, PARAMS))).toEqual({ state: 'no-space', percent: 30 });
        expect(stampWaitOf(new ViewSourceError('failed', 'x', 503))).toBeNull();
        expect(stampWaitOf(null)).toBeNull();
    });

    it('waits 2 s, doubling to 30 s, or the server’s Retry-After between 1 s and 5 minutes', () => {
        expect([0, 1, 2, 3, 4, 5, 40].map((n) => stampRetryDelayMs(n))).toEqual([
            STAMP_RETRY_FIRST_MS,
            4000,
            8000,
            16_000,
            STAMP_RETRY_MAX_MS,
            STAMP_RETRY_MAX_MS,
            STAMP_RETRY_MAX_MS,
        ]);
        expect(stampRetryDelayMs(3, 5)).toBe(5000);
        expect(stampRetryDelayMs(0, 0)).toBe(1000);
        expect(stampRetryDelayMs(0, 86_400)).toBe(300_000);
        expect(stampRetryDelayMs(2, null)).toBe(8000);
    });
});

/** Timers the test runs by hand: each wait asked, and whether it was cleared. */
function handTimers() {
    const waits: Array<{ run: () => void; ms: number; cleared: boolean }> = [];
    const timers: ReaderTimers = {
        set(run, ms) {
            const wait = { run, ms, cleared: false };
            waits.push(wait);
            return wait;
        },
        clear(handle) {
            (handle as { cleared: boolean }).cleared = true;
        },
    };
    const live = () => waits.filter((w) => !w.cleared);
    return {
        timers,
        waits,
        live,
        /** Runs the one wait still set, and lets its read settle. */
        async fire() {
            const [wait] = live();
            expect(wait, 'a wait is set').toBeDefined();
            wait!.cleared = true;
            wait!.run();
            await new Promise((resolve) => setTimeout(resolve, 0));
        },
    };
}

/** The fixture's first page, with a cursor to a later one when `more`. */
const FIRST: ViewRowsPage = { ...TABLE_FIXTURE.page, next: 'c.1' };
const LATER: ViewRowsPage = {
    ...TABLE_FIXTURE.page,
    rows: TABLE_FIXTURE.page.rows.map((row) => ({ ...row, key: `${row.key}-later` })),
    next: null,
};

/**
 * The fixture's table: each rows read answers `refusals` in turn while any is left, then a page
 * (the first, a later one for a cursor, a column's cards for a group). `requests` records them.
 */
function stampingSource(refusals: ViewSourceError[]) {
    const requests: ViewRowsRequest[] = [];
    const source = {
        live: true,
        async list() {
            return TABLE_FIXTURE.list;
        },
        async definition() {
            return TABLE_FIXTURE.definition;
        },
        async rows(_ref: TableRef, _viewId: string, request: ViewRowsRequest): Promise<ViewRowsPage> {
            requests.push(request);
            const next = refusals.shift();
            if (next !== undefined) {
                throw next;
            }
            return request.cursor === undefined && request.group === undefined ? FIRST : LATER;
        },
    } as unknown as ViewSource;
    return {
        source,
        refusals,
        requests,
        asked: () => requests.length,
    };
}

const readers: ViewReader[] = [];
/** The stamp refusal the screen would say now (`shownStamps`). */
const shown = (made: ViewReader) => shownStamps(made.state());
afterEach(() => {
    for (const made of readers.splice(0)) {
        made.close();
    }
});

function reader(source: ViewSource, timers: ReaderTimers) {
    const made = createViewReader({
        source,
        pages: null,
        ref: REF,
        viewId: TABLE_FIXTURE.list.lastUsedViewId,
        timeZone: 'UTC',
        request: (view, layout) => firstRequest(view, layout, null),
        timers,
    });
    readers.push(made);
    return made;
}

describe('a view whose stamps are being prepared', () => {
    it('reads again by itself, each wait longer, keeping the progress up until the rows come', async () => {
        const hand = handTimers();
        const server = stampingSource([
            refusal(VIEW_STAMP_CODES.notReady),
            refusal(VIEW_STAMP_CODES.preparing, PARAMS),
            refusal(VIEW_STAMP_CODES.preparing, { ...PARAMS, percent: 80 }),
        ]);
        const made = reader(server.source, hand.timers);
        await made.open();
        expect(made.state()).toMatchObject({ opening: false, page: null, error: { kind: 'preparing' } });
        expect(stampWaitOf(made.state().error)).toEqual({ state: 'preparing', percent: null });
        expect(hand.live().map((w) => w.ms)).toEqual([2000]);

        await hand.fire();
        expect(stampWaitOf(made.state().error)).toEqual({ state: 'preparing', percent: 30 });
        expect(hand.live().map((w) => w.ms)).toEqual([4000]);

        await hand.fire();
        expect(stampWaitOf(made.state().error)).toEqual({ state: 'preparing', percent: 80 });
        expect(hand.live().map((w) => w.ms)).toEqual([8000]);

        await hand.fire();
        expect(made.state()).toMatchObject({ from: 'live', error: null, opening: false });
        expect(made.state().page?.rows.length).toBe(TABLE_FIXTURE.page.rows.length);
        expect(hand.live()).toEqual([]);
        expect(server.asked()).toBe(4);
    });

    it('keeps the refusal shown while it reads again by itself', async () => {
        const hand = handTimers();
        let release: () => void = () => {};
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const server = stampingSource([refusal(VIEW_STAMP_CODES.preparing, PARAMS)]);
        const rows = server.source.rows.bind(server.source);
        let calls = 0;
        server.source.rows = async (...args) => {
            calls++;
            if (calls === 2) {
                await held;
            }
            return rows(...args);
        };
        const made = reader(server.source, hand.timers);
        await made.open();
        const [wait] = hand.live();
        wait!.run();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(made.state()).toMatchObject({ opening: true, error: { kind: 'preparing' } });
        release();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(made.state()).toMatchObject({ opening: false, error: null, from: 'live' });
    });

    it('waits the server’s Retry-After when it sends one', async () => {
        const hand = handTimers();
        const server = stampingSource([refusal(VIEW_STAMP_CODES.preparing, PARAMS, '12')]);
        const made = reader(server.source, hand.timers);
        await made.open();
        expect(hand.live().map((w) => w.ms)).toEqual([12_000]);
    });

    it('never reads again by itself once the screen has gone', async () => {
        const hand = handTimers();
        const server = stampingSource([refusal(VIEW_STAMP_CODES.preparing, PARAMS)]);
        const made = reader(server.source, hand.timers);
        await made.open();
        expect(hand.live()).toHaveLength(1);
        const [wait] = hand.live();
        made.close();
        expect(hand.live()).toEqual([]);
        // Even a wait a platform fires late reads nothing.
        wait!.run();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(server.asked()).toBe(1);
    });

    it('starts the waits over on a pull, which replaces the one set', async () => {
        const hand = handTimers();
        const server = stampingSource([
            refusal(VIEW_STAMP_CODES.preparing, PARAMS),
            refusal(VIEW_STAMP_CODES.preparing, PARAMS),
            refusal(VIEW_STAMP_CODES.preparing, PARAMS),
        ]);
        const made = reader(server.source, hand.timers);
        await made.open();
        await hand.fire();
        expect(hand.live().map((w) => w.ms)).toEqual([4000]);
        await made.reload();
        expect(hand.live().map((w) => w.ms)).toEqual([2000]);
        expect(hand.waits.filter((w) => w.cleared)).toHaveLength(2);
    });
});

describe('a view the server lacks the disk space to prepare', () => {
    it('says so and never reads again by itself; a pull may then read it', async () => {
        const hand = handTimers();
        const server = stampingSource([refusal(VIEW_STAMP_CODES.noSpace, PARAMS)]);
        const made = reader(server.source, hand.timers);
        await made.open();
        expect(made.state()).toMatchObject({ opening: false, page: null, error: { kind: 'no-space' } });
        expect(stampWaitOf(made.state().error)).toEqual({ state: 'no-space', percent: 30 });
        expect(hand.waits).toEqual([]);
        await made.open();
        expect(made.state()).toMatchObject({ from: 'live', error: null });
        expect(server.asked()).toBe(2);
    });
});

/** A reader with its first page read, then `refusals` for the reads after it. */
async function opened(refusals: ViewSourceError[]) {
    const hand = handTimers();
    const server = stampingSource([]);
    const made = reader(server.source, hand.timers);
    await made.open();
    expect(made.state()).toMatchObject({ from: 'live', error: null });
    server.refusals.push(...refusals);
    return { hand, server, made };
}

describe('a later page whose stamps are being prepared', () => {
    it('reads it again by itself with the progress shown, then clears it once the page comes', async () => {
        const { hand, server, made } = await opened([
            refusal(VIEW_STAMP_CODES.preparing, PARAMS),
            refusal(VIEW_STAMP_CODES.preparing, { ...PARAMS, percent: 60 }),
        ]);
        await made.more();
        expect(made.state()).toMatchObject({ more: 'failed', error: null });
        expect(shown(made)).toMatchObject({ kind: 'preparing' });
        expect(stampWaitOf(shown(made))).toEqual({ state: 'preparing', percent: 30 });
        expect(hand.live().map((w) => w.ms)).toEqual([2000]);
        await hand.fire();
        expect(stampWaitOf(shown(made))).toEqual({ state: 'preparing', percent: 60 });
        expect(hand.live().map((w) => w.ms)).toEqual([4000]);
        await hand.fire();
        expect(made.state()).toMatchObject({ more: 'idle', error: null });
        expect(shown(made)).toBeNull();
        expect(made.state().page?.rows).toHaveLength(FIRST.rows.length + LATER.rows.length);
        expect(server.requests.slice(1).map((r) => r.cursor)).toEqual(['c.1', 'c.1', 'c.1']);
        expect(hand.live()).toEqual([]);
    });

    it('clears the progress when the person’s own Load more reads the page', async () => {
        const { hand, made } = await opened([refusal(VIEW_STAMP_CODES.preparing, PARAMS)]);
        await made.more();
        expect(hand.live()).toHaveLength(1);
        await made.more();
        expect(made.state()).toMatchObject({ more: 'idle', error: null });
        expect(shown(made)).toBeNull();
        // The wait the manual read replaced reads nothing.
        expect(hand.live()).toEqual([]);
    });

    it('says the disk is short of space and never reads it again by itself', async () => {
        const { hand, made } = await opened([refusal(VIEW_STAMP_CODES.noSpace, PARAMS)]);
        await made.more();
        expect(made.state()).toMatchObject({ more: 'failed', error: null });
        expect(shown(made)).toMatchObject({ kind: 'no-space' });
        expect(hand.waits).toEqual([]);
        await made.more();
        expect(made.state()).toMatchObject({ more: 'idle', error: null });
        expect(shown(made)).toBeNull();
    });
});

describe('a board column whose stamps are being prepared', () => {
    it('shows the progress over the board, reads the column again by itself, then clears it', async () => {
        const { hand, server, made } = await opened([refusal(VIEW_STAMP_CODES.preparing, PARAMS)]);
        await made.column('opt_a');
        expect(made.state()).toMatchObject({
            columnRead: { key: 'opt_a', state: 'failed' },
            error: null,
        });
        expect(shown(made)).toMatchObject({ kind: 'preparing' });
        expect(stampWaitOf(shown(made))).toEqual({ state: 'preparing', percent: 30 });
        expect(hand.live().map((w) => w.ms)).toEqual([2000]);
        await hand.fire();
        expect(made.state()).toMatchObject({ columnRead: null, error: null, column: { key: 'opt_a' } });
        expect(shown(made)).toBeNull();
        expect(server.requests.slice(1).map((r) => r.group)).toEqual(['opt_a', 'opt_a']);
        expect(hand.live()).toEqual([]);
    });

    it('drops the wait when another column is read', async () => {
        const { hand, made } = await opened([refusal(VIEW_STAMP_CODES.preparing, PARAMS)]);
        await made.column('opt_a');
        expect(hand.live()).toHaveLength(1);
        await made.column('opt_b');
        expect(hand.live()).toEqual([]);
        expect(made.state()).toMatchObject({ columnRead: null, error: null, column: { key: 'opt_b' } });
        expect(shown(made)).toBeNull();
    });

    it('drops the progress when the column’s read again fails otherwise', async () => {
        const { hand, made } = await opened([
            refusal(VIEW_STAMP_CODES.preparing, PARAMS),
            new ViewSourceError('offline', 'Network request failed'),
        ]);
        await made.column('opt_a');
        expect(shown(made)).toMatchObject({ kind: 'preparing' });
        await hand.fire();
        expect(made.state()).toMatchObject({ columnRead: { key: 'opt_a', state: 'failed' }, error: null });
        expect(shown(made)).toBeNull();
        expect(hand.live()).toEqual([]);
    });

    it('drops the low-disk line when the person’s own read again of the column fails otherwise', async () => {
        const { made } = await opened([
            refusal(VIEW_STAMP_CODES.noSpace, PARAMS),
            new ViewSourceError('failed', 'server text', 500),
        ]);
        await made.column('opt_a');
        expect(shown(made)).toMatchObject({ kind: 'no-space' });
        await made.column('opt_a');
        expect(made.state()).toMatchObject({ columnRead: { key: 'opt_a', state: 'failed' }, error: null });
        expect(shown(made)).toBeNull();
    });

    it('keeps a later page’s stamp line when a column fails otherwise', async () => {
        const hand = handTimers();
        const server = stampingSource([]);
        const made = reader(server.source, hand.timers);
        await made.open();
        server.refusals.push(refusal(VIEW_STAMP_CODES.noSpace, PARAMS));
        await made.more();
        expect(shown(made)).toMatchObject({ kind: 'no-space' });
        server.refusals.push(new ViewSourceError('offline', 'Network request failed'));
        await made.column('opt_a');
        expect(shown(made)).toMatchObject({ kind: 'no-space' });
    });

    it('says the disk is short of space over the board and never reads it again by itself', async () => {
        const { hand, made } = await opened([refusal(VIEW_STAMP_CODES.noSpace, PARAMS)]);
        await made.column('opt_a');
        expect(made.state()).toMatchObject({
            columnRead: { key: 'opt_a', state: 'failed' },
            error: null,
        });
        expect(shown(made)).toMatchObject({ kind: 'no-space' });
        expect(stampWaitOf(shown(made))).toEqual({ state: 'no-space', percent: 30 });
        expect(hand.waits).toEqual([]);
    });
});

describe('each read’s stamp line is its own', () => {
    /** A view read, then refreshed into `stamps_no_space`: the page read before stays, as a copy. */
    async function refusedRefresh() {
        const { hand, server, made } = await opened([refusal(VIEW_STAMP_CODES.noSpace, PARAMS)]);
        await made.open();
        expect(made.state()).toMatchObject({ from: 'stored', error: { kind: 'no-space' } });
        expect(en(storedLine(made.state(), 'UTC'))).toMatch(/^Showing this view as of /);
        return { hand, server, made };
    }

    it('keeps the first page’s low-disk line and the copy’s time when a later page comes', async () => {
        const { hand, made } = await refusedRefresh();
        await made.more();
        expect(made.state()).toMatchObject({ more: 'idle', from: 'stored', error: { kind: 'no-space' } });
        expect(made.state().page?.rows).toHaveLength(FIRST.rows.length + LATER.rows.length);
        expect(stampWaitOf(shown(made))).toEqual({ state: 'no-space', percent: 30 });
        expect(en(storedLine(made.state(), 'UTC'))).toMatch(/^Showing this view as of /);
        expect(hand.waits).toEqual([]);
    });

    it('keeps the first page’s low-disk line and the copy’s time when a column comes', async () => {
        const { made } = await refusedRefresh();
        await made.column('opt_a');
        expect(made.state()).toMatchObject({ columnRead: null, column: { key: 'opt_a' }, error: { kind: 'no-space' } });
        expect(stampWaitOf(shown(made))).toEqual({ state: 'no-space', percent: 30 });
        expect(en(storedLine(made.state(), 'UTC'))).toMatch(/^Showing this view as of /);
    });

    it('says the first page’s refusal over a later page’s, then the later page’s once the view reads', async () => {
        const { made, server } = await opened([refusal(VIEW_STAMP_CODES.preparing, { ...PARAMS, percent: 70 })]);
        await made.more();
        expect(stampWaitOf(shown(made))).toEqual({ state: 'preparing', percent: 70 });
        // A column refused too: the later page's line still leads.
        server.refusals.push(refusal(VIEW_STAMP_CODES.noSpace, PARAMS));
        await made.column('opt_a');
        expect(made.state().stamps).toMatchObject({
            first: null,
            more: { kind: 'preparing' },
            columns: { [columnSlot('opt_a')]: { kind: 'no-space' } },
        });
        expect(stampWaitOf(shown(made))).toEqual({ state: 'preparing', percent: 70 });
        // The later page comes: the column's line is the one left.
        await made.more();
        expect(stampWaitOf(shown(made))).toEqual({ state: 'no-space', percent: 30 });
        // A pull reads the view afresh: the pages and columns read before go, their lines with them.
        await made.reload();
        expect(made.state().stamps).toEqual({ first: null, more: null, columns: {} });
        expect(shown(made)).toBeNull();
    });

    it('drops another column’s line when a column is read', async () => {
        const { made } = await opened([refusal(VIEW_STAMP_CODES.noSpace, PARAMS)]);
        await made.column('opt_a');
        expect(shown(made)).toMatchObject({ kind: 'no-space' });
        await made.column(null);
        expect(made.state().stamps.columns).toEqual({});
        expect(shown(made)).toBeNull();
    });
});

describe('a screen kept mounted out of view', () => {
    it('reads nothing again while out of view, and reads again as it comes back', async () => {
        const hand = handTimers();
        const server = stampingSource([
            refusal(VIEW_STAMP_CODES.preparing, PARAMS),
            refusal(VIEW_STAMP_CODES.preparing, PARAMS),
        ]);
        const made = reader(server.source, hand.timers);
        await made.open();
        expect(hand.live()).toHaveLength(1);
        const [set] = hand.live();
        // Another tab, or a page pushed over it: the screen stays mounted, its reader open.
        made.pause();
        expect(hand.live()).toEqual([]);
        set!.run();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(server.asked()).toBe(1);
        made.resume();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(server.asked()).toBe(2);
        expect(stampWaitOf(made.state().error)).toEqual({ state: 'preparing', percent: 30 });
        // In view again, it waits as before (the second in a row).
        expect(hand.live().map((w) => w.ms)).toEqual([4000]);
    });

    it('holds a refusal that comes in while out of view until it is back', async () => {
        const hand = handTimers();
        let release: () => void = () => {};
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const server = stampingSource([refusal(VIEW_STAMP_CODES.preparing, PARAMS)]);
        const rows = server.source.rows.bind(server.source);
        server.source.rows = async (...args) => {
            await held;
            return rows(...args);
        };
        const made = reader(server.source, hand.timers);
        const opening = made.open();
        made.pause();
        release();
        await opening;
        expect(made.state().error).toMatchObject({ kind: 'preparing' });
        expect(hand.waits).toEqual([]);
        made.resume();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(made.state()).toMatchObject({ from: 'live', error: null });
        expect(server.asked()).toBe(2);
    });

    it('reads the view once on a return, in place of the read again it held', async () => {
        const hand = handTimers();
        const server = stampingSource([refusal(VIEW_STAMP_CODES.preparing, PARAMS)]);
        const lists: number[] = [];
        const list = server.source.list.bind(server.source);
        server.source.list = async (...args) => {
            lists.push(lists.length);
            return list(...args);
        };
        const made = reader(server.source, hand.timers);
        await made.open();
        expect(lists).toHaveLength(1);
        made.pause();
        // The screen's focus callback on its return.
        focusReader(made, true);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(lists).toHaveLength(2);
        expect(server.asked()).toBe(2);
        expect(made.state()).toMatchObject({ from: 'live', error: null });
        expect(hand.live()).toEqual([]);
    });

    it('drops a held column read on a return: the view’s read replaces it', async () => {
        const { hand, server, made } = await opened([refusal(VIEW_STAMP_CODES.preparing, PARAMS)]);
        await made.column('opt_a');
        made.pause();
        focusReader(made, true);
        await new Promise((resolve) => setTimeout(resolve, 0));
        // The first page, the refused column, then the return's first page: no column read again.
        expect(server.requests.map((r) => r.group ?? null)).toEqual([null, 'opt_a', null]);
        expect(hand.live()).toEqual([]);
    });

    it('resumes a held read on a first focus, reporting it', async () => {
        const hand = handTimers();
        const server = stampingSource([refusal(VIEW_STAMP_CODES.preparing, PARAMS)]);
        const made = reader(server.source, hand.timers);
        await made.open();
        made.pause();
        focusReader(made, false);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(server.asked()).toBe(2);
        made.pause();
        expect(made.resume()).toBe(false);
    });

    it('reads nothing on a resume when nothing waited', async () => {
        const { server, made } = await opened([]);
        made.pause();
        made.resume();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(server.asked()).toBe(1);
    });
});

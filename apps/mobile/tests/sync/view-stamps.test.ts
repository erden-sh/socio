import { afterEach, describe, expect, it } from 'vitest';

import { VIEW_STAMP_CODES, type ViewRowsPage } from '@socio/shared/dataset-views/contract';
import { TABLE_FIXTURE } from '@socio/shared/dataset-views/fixtures/index';

import { firstRequest } from '../../src/shell/dataset-view';
import { HttpError } from '../../src/sync/errors';
import { createViewReader, type ReaderTimers, type ViewReader } from '../../src/sync/view-reader';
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

/** The fixture's table, its rows refused with `refusals` in turn, then read. */
function stampingSource(refusals: ViewSourceError[]) {
    let rowsAsked = 0;
    const source = {
        live: true,
        async list() {
            return TABLE_FIXTURE.list;
        },
        async definition() {
            return TABLE_FIXTURE.definition;
        },
        async rows(): Promise<ViewRowsPage> {
            rowsAsked++;
            const next = refusals.shift();
            if (next !== undefined) {
                throw next;
            }
            return TABLE_FIXTURE.page;
        },
    } as unknown as ViewSource;
    return { source, asked: () => rowsAsked };
}

const readers: ViewReader[] = [];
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

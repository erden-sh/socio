/**
 * Dataset views, more layouts (CB-451, build step 10): lists, boards,
 * calendars and galleries saved and read through the view service, as
 * the person. Every layout's 3a fixture reads as its page; a board sends
 * every column with its count and pages each column alone, and its "Move
 * to" is a cell edit with its conflict; a calendar reads one range in the
 * viewer's zone, across zones and daylight-saving changes; a date-ordered
 * list opens at today; and what a layout needs is checked when it is
 * saved and forgiven when it is loaded.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ColumnType } from '@socio/shared/data-types';
import {
    VIEW_READ_LIMITS,
    VIEW_WRITE_CODES,
    viewRowsPage,
    type ViewRowsPage,
    type ViewRowsRequest,
} from '@socio/shared/dataset-views/contract';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';
import {
    BOOKINGS_FIELDS,
    BOOKINGS_ROWS,
    FIXTURE_CONTEXT,
    VIEW_FIXTURES,
} from '@socio/shared/dataset-views/fixtures/index';
import { rowKey } from '@socio/shared/dataset-views/schema';

import { specFixture } from './helpers/spec-fixture.js';

const BOOKINGS_TYPES: Record<string, ColumnType> = {
    id: 'TEXT',
    title: 'TEXT',
    room: 'TEXT',
    starts_at: 'DATETIME',
    ends_at: 'DATETIME',
    day: 'TEXT',
    amount: 'INTEGER',
    share: 'REAL',
    guests: 'INTEGER',
    done: 'BOOLEAN',
    owner: 'TEXT',
    team: 'JSON',
    tags: 'JSON',
    photo: 'TEXT',
    notes: 'TEXT',
    meta: 'JSON',
};

const ME = FIXTURE_CONTEXT.me;
const NY = FIXTURE_CONTEXT.timeZone;

/** Cards on a board: stage is a select (with a value it no longer has), owner a person. */
const CARDS = [
    { id: 1, title: 'One', stage: 's_a', done: 1, owner: 'u_ana', amount: 10 },
    { id: 2, title: 'Two', stage: 's_b', done: 0, owner: 'u_ben', amount: 20 },
    { id: 3, title: 'Three', stage: 's_a', done: 0, owner: 'u_ana', amount: 30 },
    { id: 4, title: 'Four', stage: null, done: 1, owner: null, amount: 40 },
    { id: 5, title: 'Five', stage: 's_old', done: 0, owner: 'u_cam', amount: 50 },
    { id: 6, title: 'Six', stage: 's_a', done: 1, owner: 'u_ben', amount: 60 },
    { id: 7, title: 'Seven', stage: 's_b', done: 0, owner: 'u_ana', amount: 70 },
    { id: 8, title: 'Eight', stage: 's_a', done: 0, owner: null, amount: 80 },
    { id: 9, title: 'Nine', stage: 's_a', done: 1, owner: 'u_ana', amount: 90 },
    { id: 10, title: 'Ten', stage: '', done: null, owner: 'u_ben', amount: 100 },
    { id: 11, title: 'Eleven', stage: 's_b', done: 0, owner: 'u_ana', amount: 110 },
    { id: 12, title: 'Twelve', stage: 's_a', done: 1, owner: 'u_cam', amount: 120 },
];
const STAGES = [
    { id: 's_a', label: 'Doing', color: 'blue' },
    { id: 's_b', label: 'Review', color: 'green' },
    { id: 's_c', label: 'Shipped', color: 'gray' },
];

/**
 * Entries on a calendar, around New York's daylight-saving changes
 * (2026-03-08: a day of 23 hours; 2026-11-01: one of 25), a multi-day
 * entry, one late on the 22nd in New York that is the 23rd in Tokyo,
 * one stored as ms and one as an offset-less wall time.
 */
const EVENTS = [
    { id: 1, title: 'Oct 31, 23:59 EDT', at: '2026-11-01T03:59:00Z' },
    { id: 2, title: 'Nov 1, 00:00 EDT', at: '2026-11-01T04:00:00Z' },
    { id: 3, title: 'Nov 1, 23:59 EST', at: '2026-11-02T04:59:00Z' },
    { id: 4, title: 'Nov 2, 00:00 EST', at: '2026-11-02T05:00:00Z' },
    { id: 5, title: 'Mar 8, 23:59 EDT', at: '2026-03-09T03:59:00Z' },
    { id: 6, title: 'Mar 9, 00:00 EDT', at: '2026-03-09T04:00:00Z' },
    { id: 7, title: 'Mar 7, 23:59 EST', at: '2026-03-08T04:59:00Z' },
    { id: 8, title: 'Mar 8, 00:00 EST', at: '2026-03-08T05:00:00Z' },
    { id: 9, title: 'Oct 30 to Nov 2', at: '2026-10-30T15:00:00Z', until: '2026-11-02T15:00:00Z', day: '2026-10-30' },
    { id: 10, title: 'Nov 22 in New York, Nov 23 in Tokyo', at: '2026-11-23T03:30:00Z', day: '2026-11-22' },
    { id: 11, title: 'No date', at: null },
    { id: 12, title: 'Nov 25, as ms', at: 1_795_618_800_000, day: '2026-11-25' },
    { id: 13, title: 'Nov 24, wall time', at: '2026-11-24 09:00:00', day: '2026-11-24' },
];

let f: Awaited<ReturnType<typeof specFixture>>;
const versions = new Map<string, number>();

async function setting(
    table: string,
    field: string,
    kind: string,
    settings: Record<string, unknown> = {},
    label = field.charAt(0).toUpperCase() + field.slice(1),
) {
    const key = `${table}.${field}`;
    const saved = await f.space.saveFieldSetting(ME, f.dataset.id, table, field, {
        schema: 1,
        kind,
        label,
        settings,
        baseVersion: versions.get(key) ?? 0,
    });
    if (!saved.ok) {
        throw new Error(JSON.stringify(saved.refusal));
    }
    versions.set(key, (versions.get(key) ?? 0) + 1);
}

beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: FIXTURE_CONTEXT.now });
    f = await specFixture([
        {
            name: 'bookings',
            columns: BOOKINGS_FIELDS.map((field) => ({
                name: field.field,
                type: BOOKINGS_TYPES[field.field]!,
                ...(field.isKey ? { primaryKey: true } : {}),
            })),
            rows: BOOKINGS_ROWS.map((r) => r.values),
        },
        {
            name: 'cards',
            columns: [
                { name: 'id', type: 'INTEGER', primaryKey: true },
                { name: 'title', type: 'TEXT' },
                { name: 'stage', type: 'TEXT' },
                { name: 'done', type: 'BOOLEAN' },
                { name: 'owner', type: 'TEXT' },
                { name: 'amount', type: 'INTEGER' },
            ],
            rows: CARDS,
        },
        {
            name: 'events',
            columns: [
                { name: 'id', type: 'INTEGER', primaryKey: true },
                { name: 'title', type: 'TEXT' },
                { name: 'at', type: 'DATETIME' },
                { name: 'until', type: 'DATETIME' },
                { name: 'day', type: 'TEXT' },
            ],
            rows: EVENTS,
        },
    ]);
    for (const field of BOOKINGS_FIELDS.filter((x) => x.kind !== 'id')) {
        const { options, currency, minorUnits } = field.settings;
        await setting(
            'bookings',
            field.field,
            field.kind,
            {
                ...(options ? { options: options.map(({ id, label, color }) => ({ id, label, color })) } : {}),
                ...(currency ? { currency } : {}),
                ...(minorUnits ? { minorUnits } : {}),
            },
            field.label,
        );
    }
    await setting('cards', 'stage', 'select', { options: STAGES });
    await setting('cards', 'done', 'checkbox');
    await setting('cards', 'owner', 'person');
    await setting('events', 'at', 'datetime');
    await setting('events', 'until', 'datetime');
    await setting('events', 'day', 'date');
}, 60_000);
afterAll(() => {
    vi.useRealTimers();
    f?.close();
});

const views = () => f.space.tableViews;

/** Saves a view of `table` as Ana (who may save shared views), with its fields in column order. */
function save(table: string, extra: Partial<ViewDefinition>) {
    return views().create(ME, f.dataset.id, table, {
        schema: 1,
        definition: {
            schema: 1,
            dataset: f.dataset.id,
            table,
            name: 'A view',
            layout: 'table',
            query: {},
            fields: [{ field: 'id' }, { field: 'title' }],
            options: {},
            visibility: 'personal',
            ...extra,
        },
    }).view;
}

async function read(table: string, viewId: string, body: Omit<ViewRowsRequest, 'schema'> = {}, zone: string = NY) {
    return viewRowsPage.parse(
        await views().rows(ME, f.dataset.id, table, viewId, { schema: 1, ...body }, zone),
    ) as ViewRowsPage;
}

/** What a read refuses: its status and code, or its problems' paths. */
async function refused(run: () => unknown) {
    try {
        await run();
    } catch (error) {
        const e = error as {
            status?: number;
            body?: { code?: string; problems?: Array<{ path: string }> };
            code?: string;
        };
        return { status: e.status, code: e.body?.code ?? e.code, paths: e.body?.problems?.map((p) => p.path) };
    }
    throw new Error('It was not refused.');
}

const key = (id: number) => rowKey([id]);
const keys = (page: { rows: Array<{ key: string }> }) => page.rows.map((r) => r.key);

describe('the 3a fixtures', () => {
    it('reads every layout’s fixture as the fixture’s page', async () => {
        const list = views().list(ME, f.dataset.id, 'bookings', 1);
        expect(list.layouts).toEqual(['table', 'list', 'board', 'calendar', 'gallery']);
        const fixtures = VIEW_FIXTURES.filter((x) => x.name !== 'unknown');
        expect(fixtures.map((x) => x.definition.view.layout)).toEqual([
            'table',
            'list',
            'board',
            'calendar',
            'gallery',
        ]);
        for (const fixture of fixtures) {
            const { id: _id, version: _version, ...definition } = fixture.definition.view;
            const made = views().create(ME, f.dataset.id, 'bookings', {
                schema: 1,
                definition: { ...definition, dataset: f.dataset.id },
            });
            expect(views().get(ME, f.dataset.id, 'bookings', made.view.id, 1).skipped).toEqual([]);
            const { schema: _schema, ...request } = fixture.request;
            const page = await read('bookings', made.view.id, request);
            const want = fixture.page;
            const got = {
                rows: page.rows.map((r) => ({ key: r.key, ...(r.group !== undefined ? { group: r.group } : {}) })),
                groups: page.groups?.map(({ next, ...g }) => ({ ...g, next: next !== null })),
                fields: page.fields.map((x) => x.field),
                compact: page.compact,
                next: page.next,
                ...(page.opensAt ? { opensAt: page.opensAt } : {}),
                ...(page.range ? { range: page.range } : {}),
                ...(page.totals ? { totals: page.totals } : {}),
                truncated: page.truncated,
            };
            expect([fixture.name, got]).toEqual([
                fixture.name,
                {
                    rows: want.rows.map((r) => ({ key: r.key, ...(r.group !== undefined ? { group: r.group } : {}) })),
                    groups: want.groups?.map(({ next, ...g }) => ({ ...g, next: next !== null })),
                    fields: want.fields.map((x) => x.field),
                    compact: want.compact,
                    next: want.next,
                    ...(want.opensAt ? { opensAt: want.opensAt } : {}),
                    ...(want.range ? { range: want.range } : {}),
                    ...(want.totals ? { totals: want.totals } : {}),
                    truncated: want.truncated,
                },
            ]);
        }
    }, 60_000);
});

describe('boards', () => {
    const board = (extra: Partial<ViewDefinition> = {}) =>
        save('cards', {
            layout: 'board',
            query: { sort: [{ field: 'amount', dir: 'desc' }] },
            fields: [{ field: 'title', priority: 1 }, { field: 'amount' }, { field: 'stage' }],
            options: { groupField: 'stage', titleField: 'title' },
            totals: { amount: 'sum' },
            ...extra,
        });

    it('sends every column with its count and totals, and pages each column alone', async () => {
        const view = board({
            options: { groupField: 'stage', columns: [{ value: 's_b' }, { value: 's_c', hidden: true }] },
        });
        const first = await read('cards', view.id, { limit: 2 });
        expect(first.groups!.map(({ next, ...g }) => ({ ...g, next: next !== null }))).toEqual([
            { key: 's_b', label: 'Review', count: 3, totals: { amount: 200 }, next: true, folded: false },
            { key: 's_c', label: 'Shipped', count: 0, totals: { amount: null }, next: true, folded: true },
            { key: 's_a', label: 'Doing', count: 6, totals: { amount: 390 }, next: true, folded: false },
            { key: 's_old', label: 'Unknown option', count: 1, totals: { amount: 50 }, next: false, folded: false },
            { key: null, label: 'No Stage', count: 2, totals: { amount: 140 }, next: false, folded: false },
        ]);
        // Each column's first cards, in the view's order, under their column; no page-wide cursor.
        expect(first.rows.map((r) => [r.key, r.group])).toEqual([
            [key(11), 's_b'],
            [key(7), 's_b'],
            [key(12), 's_a'],
            [key(9), 's_a'],
            [key(5), 's_old'],
            [key(10), null],
            [key(4), null],
        ]);
        expect([first.next, first.total, first.compact, first.totals]).toEqual([null, 12, ['title'], undefined]);
        // Each column pages on its own, by its cursor.
        const column = async (group: string | null) => {
            const entry = first.groups!.find((g) => g.key === group)!;
            const out = first.rows.filter((r) => r.group === group).map((r) => r.key);
            let cursor = entry.next;
            for (let i = 0; cursor && i < 10; i++) {
                const page = await read('cards', view.id, { group, cursor, limit: 2 });
                expect(page.rows.every((r) => r.group === group)).toBe(true);
                expect(page.groups).toBeUndefined();
                out.push(...keys(page));
                cursor = page.next;
            }
            return out;
        };
        expect(await column('s_a')).toEqual([12, 9, 8, 6, 3, 1].map(key));
        expect(await column('s_b')).toEqual([11, 7, 2].map(key));
        // A column read from its top answers its own entry.
        const top = await read('cards', view.id, { group: 's_a', limit: 4 });
        expect(keys(top)).toEqual([12, 9, 8, 6].map(key));
        expect(top.groups).toEqual([
            { key: 's_a', label: 'Doing', count: 6, totals: { amount: 390 }, next: top.next, folded: false },
        ]);
        // A cursor goes on in its own column only, and always with its column.
        const doing = first.groups!.find((g) => g.key === 's_a')!.next!;
        expect(await refused(() => read('cards', view.id, { group: 's_b', cursor: doing }))).toMatchObject({
            status: 409,
            code: 'cursor_stale',
        });
        expect(await refused(() => read('cards', view.id, { cursor: doing }))).toMatchObject({
            status: 400,
            paths: ['$.group'],
        });
        // The index of a column lists what its pages do.
        const index = await views().index(ME, f.dataset.id, 'cards', view.id, { schema: 1, group: 's_a' }, NY);
        expect(index.entries.map((e) => e.key)).toEqual([12, 9, 8, 6, 3, 1].map(key));
        expect(await refused(() => views().index(ME, f.dataset.id, 'cards', view.id, { schema: 1 }, NY))).toMatchObject(
            { status: 400, paths: ['$.group'] },
        );
    });

    it('opens a hidden column, and columns past the fill limit, folded with their first cursor', async () => {
        const view = board({ options: { groupField: 'stage', columns: [{ value: 's_a', hidden: true }] } });
        const first = await read('cards', view.id, { limit: 3 });
        const doing = first.groups!.find((g) => g.key === 's_a')!;
        expect([doing.folded, doing.count, typeof doing.next]).toEqual([true, 6, 'string']);
        expect(first.rows.some((r) => r.group === 's_a')).toBe(false);
        const opened = await read('cards', view.id, { group: 's_a', cursor: doing.next!, limit: 3 });
        expect(keys(opened)).toEqual([12, 9, 8].map(key));
        // Visible columns past the limit come folded too, with their cards a read away.
        const limit = VIEW_READ_LIMITS as { boardColumns: number };
        const was = limit.boardColumns;
        limit.boardColumns = 1;
        try {
            const capped = await read('cards', board().id, { limit: 3 });
            expect(capped.groups!.map((g) => [g.key, g.folded, g.next !== null])).toEqual([
                ['s_a', false, true],
                ['s_b', true, true],
                ['s_c', true, true],
                ['s_old', true, true],
                [null, true, true],
            ]);
            expect(new Set(capped.rows.map((r) => r.group))).toEqual(new Set(['s_a']));
        } finally {
            limit.boardColumns = was;
        }
    });

    it('reads at most a column’s page of cards, however many are asked for', async () => {
        const limits = VIEW_READ_LIMITS as { boardRows: number };
        const was = limits.boardRows;
        limits.boardRows = 2;
        try {
            const view = board();
            const first = await read('cards', view.id, { limit: 500 });
            expect(first.rows.filter((r) => r.group === 's_a').map((r) => r.key)).toEqual([12, 9].map(key));
            const doing = first.groups!.find((g) => g.key === 's_a')!;
            expect(doing.next).toEqual(expect.any(String));
            const column = await read('cards', view.id, { group: 's_a', limit: 500 });
            expect([keys(column), typeof column.next]).toEqual([[12, 9].map(key), 'string']);
        } finally {
            limits.boardRows = was;
        }
    });

    it('groups by a checkbox and by a person', async () => {
        const done = await read('cards', board({ options: { groupField: 'done' }, fields: [{ field: 'title' }] }).id, {
            limit: 1,
        });
        // An empty checkbox reads as not checked: no "No Done" column.
        expect(done.groups!.map((g) => [g.key, g.label, g.count])).toEqual([
            ['true', 'Checked', 5],
            ['false', 'Not checked', 7],
        ]);
        expect(done.rows.map((r) => [r.key, r.group])).toEqual([
            [key(12), 'true'],
            [key(11), 'false'],
        ]);
        const view = board({ options: { groupField: 'done' }, fields: [{ field: 'title' }] });
        expect(keys(await read('cards', view.id, { group: 'true', limit: 10 }))).toEqual([12, 9, 6, 4, 1].map(key));
        expect(await refused(() => read('cards', view.id, { group: null }))).toMatchObject({ paths: ['$.group'] });
        const owners = await read(
            'cards',
            board({
                options: {
                    groupField: 'owner',
                    columns: [{ value: 'ada' }, { value: 'u_cam', hidden: true }, { value: 'u_gone' }],
                },
            }).id,
            { limit: 1 },
        );
        // Listed people first (an empty column kept to move a card into), then the people rows name.
        const columns = owners.groups!.map((g) => [g.key, g.label, g.count, g.folded]);
        // Someone no longer in the workspace keeps their listed column, named by id.
        expect(columns.slice(0, 3)).toEqual([
            ['ada', 'Ada', 0, false],
            ['u_cam', 'Cam Lee', 2, true],
            ['u_gone', 'u_gone', 0, false],
        ]);
        expect(new Set(columns.slice(3, 5).map((c) => JSON.stringify(c)))).toEqual(
            new Set([
                JSON.stringify(['u_ana', 'Ana Ruiz', 5, false]),
                JSON.stringify(['u_ben', 'Ben Okafor', 3, false]),
            ]),
        );
        expect(columns.slice(5)).toEqual([[null, 'No Owner', 2, false]]);
    });

    it('moves a card with a cell edit, and a stale move is a conflict with the current value', async () => {
        const view = board();
        const count = async (group: string | null) =>
            (await read('cards', view.id)).groups!.find((g) => g.key === group)!.count;
        expect([await count('s_b'), await count('s_c')]).toEqual([3, 0]);
        // The clock stands still: every read and write here is in one millisecond.
        const moved = views().editCell(ME, f.dataset.id, 'cards', key(2), {
            schema: 1,
            field: 'stage',
            from: 's_b',
            to: 's_c',
        });
        expect(moved.row.values.stage).toBe('s_c');
        expect([await count('s_b'), await count('s_c')]).toEqual([2, 1]);
        expect(keys(await read('cards', view.id, { group: 's_c' }))).toEqual([key(2)]);
        // Someone else's "Move to" from where the card was: a conflict carrying where it is now.
        let conflict: { status?: number; body?: { code: string; current: unknown; row: { key: string } } } = {};
        try {
            views().editCell(ME, f.dataset.id, 'cards', key(2), { schema: 1, field: 'stage', from: 's_b', to: 's_a' });
        } catch (error) {
            conflict = error as typeof conflict;
        }
        expect([conflict.status, conflict.body?.code, conflict.body?.current, conflict.body?.row.key]).toEqual([
            409,
            VIEW_WRITE_CODES.cellConflict,
            's_c',
            key(2),
        ]);
        // A replayed move answers unchanged; a move to "No Stage" empties the cell.
        expect(
            views().editCell(ME, f.dataset.id, 'cards', key(2), { schema: 1, field: 'stage', from: 's_b', to: 's_c' })
                .row.values.stage,
        ).toBe('s_c');
        views().editCell(ME, f.dataset.id, 'cards', key(2), { schema: 1, field: 'stage', from: 's_c', to: null });
        expect(keys(await read('cards', view.id, { group: null }))).toContain(key(2));
        views().editCell(ME, f.dataset.id, 'cards', key(2), { schema: 1, field: 'stage', from: null, to: 's_b' });
        expect(Date.now()).toBe(FIXTURE_CONTEXT.now);
    });

    it('exports every column, whatever the board', async () => {
        const out = await views().exportCsv(ME, f.dataset.id, 'cards', board().id, { schema: '1' }, NY);
        const text = await new Response(out.body).text();
        expect(text.trim().split('\r\n')).toHaveLength(CARDS.length + 1);
    });
});

describe('calendars', () => {
    const calendar = (options: ViewDefinition['options'] = { dateField: 'at', endField: 'until' }) =>
        save('events', { layout: 'calendar', fields: [{ field: 'title' }, { field: 'at' }], options });
    const span = async (viewId: string, from: string, to: string, zone: string = NY) =>
        keys(await read('events', viewId, { range: { from, to }, limit: 500 }, zone));

    it('reads the entries that meet a range, in the viewer’s zone, and sends the range back', async () => {
        const view = calendar();
        const page = await read('events', view.id, { range: { from: '2026-11-23', to: '2026-11-29' } });
        expect(page.range).toEqual({
            from: '2026-11-23',
            to: '2026-11-29',
            dateField: 'at',
            endField: 'until',
            timeZone: NY,
        });
        // By date, without a sort of its own: the ms value and the wall time read as instants.
        expect(keys(page)).toEqual([13, 12].map(key));
        expect(page.total).toBe(2);
        // Late on the 22nd in New York is the 23rd in Tokyo and in UTC.
        expect(await span(view.id, '2026-11-23', '2026-11-23')).toEqual([]);
        expect(await span(view.id, '2026-11-22', '2026-11-22')).toEqual([key(10)]);
        expect(await span(view.id, '2026-11-23', '2026-11-23', 'Asia/Tokyo')).toEqual([key(10)]);
        expect(await span(view.id, '2026-11-23', '2026-11-23', 'UTC')).toEqual([key(10)]);
    });

    it('bounds days across daylight-saving changes, and draws a multi-day entry on every day it covers', async () => {
        const view = calendar();
        // November 1 in New York has 25 hours; March 8 has 23.
        expect(await span(view.id, '2026-11-01', '2026-11-01')).toEqual([9, 2, 3].map(key));
        expect(await span(view.id, '2026-10-31', '2026-10-31')).toEqual([9, 1].map(key));
        expect(await span(view.id, '2026-11-02', '2026-11-02')).toEqual([9, 4].map(key));
        expect(await span(view.id, '2026-03-08', '2026-03-08')).toEqual([8, 5].map(key));
        expect(await span(view.id, '2026-03-07', '2026-03-07')).toEqual([key(7)]);
        expect(await span(view.id, '2026-03-09', '2026-03-09')).toEqual([key(6)]);
        // Without an end, an entry is on the day it starts only.
        const starts = calendar({ dateField: 'at' });
        expect(await span(starts.id, '2026-11-01', '2026-11-01')).toEqual([2, 3].map(key));
        expect((await read('events', starts.id, { range: { from: '2026-11-01', to: '2026-11-01' } })).range).toEqual({
            from: '2026-11-01',
            to: '2026-11-01',
            dateField: 'at',
            timeZone: NY,
        });
        // A date field is a day wherever the viewer is.
        const days = calendar({ dateField: 'day' });
        expect(await span(days.id, '2026-11-22', '2026-11-25', 'Asia/Tokyo')).toEqual([10, 13, 12].map(key));
    });

    it('pages within a range, and holds a cursor to its range', async () => {
        const view = calendar();
        const range = { from: '2026-10-25', to: '2026-11-05' };
        const first = await read('events', view.id, { range, limit: 2 });
        expect(keys(first)).toEqual([9, 1].map(key));
        expect(first.total).toBeUndefined();
        const second = await read('events', view.id, { range, limit: 2, cursor: first.next! });
        expect(keys(second)).toEqual([2, 3].map(key));
        expect(
            await refused(() =>
                read('events', view.id, { range: { from: '2026-10-26', to: '2026-11-05' }, cursor: first.next! }),
            ),
        ).toMatchObject({ status: 409, code: 'cursor_stale' });
        const index = await views().index(ME, f.dataset.id, 'events', view.id, { schema: 1, range }, NY);
        expect(index.entries.map((e) => e.key)).toEqual([9, 1, 2, 3, 4].map(key));
    });

    it('needs a range of at most 92 days, and takes it only for a calendar', async () => {
        const view = calendar();
        expect(await refused(() => read('events', view.id))).toMatchObject({ status: 400, paths: ['$.range'] });
        expect(
            await refused(() => read('events', view.id, { range: { from: '2026-01-01', to: '2026-04-03' } })),
        ).toMatchObject({ status: 400 });
        expect((await read('events', view.id, { range: { from: '2026-01-01', to: '2026-04-02' } })).rows).toHaveLength(
            4,
        );
        const table = save('events', {});
        expect(
            await refused(() => read('events', table.id, { range: { from: '2026-01-01', to: '2026-01-02' } })),
        ).toMatchObject({ status: 400, paths: ['$.range'] });
        expect(await refused(() => read('events', table.id, { group: 'x' }))).toMatchObject({
            status: 400,
            paths: ['$.group'],
        });
        // An export reads every dated and undated entry.
        const out = await views().exportCsv(ME, f.dataset.id, 'events', view.id, { schema: '1' }, NY);
        expect((await new Response(out.body).text()).trim().split('\r\n')).toHaveLength(EVENTS.length + 1);
    });
});

describe('lists and galleries', () => {
    it('opens a date-ordered list at today, and pages on from there', async () => {
        const view = save('events', { layout: 'list', query: { sort: [{ field: 'at', dir: 'asc' }] } });
        // Today is November 21 in New York: the first entry on or after it is the 22nd's.
        const first = await read('events', view.id, { around: 'today', limit: 2 });
        expect(first.opensAt).toEqual({ group: null, row: key(10) });
        expect(keys(first)).toEqual([10, 13].map(key));
        expect(first.total).toBe(EVENTS.length);
        // The undated entry sorts last, and the next page reaches it.
        const second = await read('events', view.id, { cursor: first.next!, limit: 2 });
        expect(keys(second)).toEqual([12, 11].map(key));
        expect(second.next).toBeNull();
        // The index of the same span lists the same rows.
        const index = await views().index(
            ME,
            f.dataset.id,
            'events',
            view.id,
            { schema: 1, around: 'today', limit: 2 },
            NY,
        );
        expect(index.entries.map((e) => e.key)).toEqual([10, 13].map(key));
        // From the top, it starts at its earliest entry, as without `around`.
        expect(keys(await read('events', view.id, { limit: 1 }))).toEqual([key(7)]);
        // Not date-ordered ascending, or nothing above today: it opens at the top.
        for (const sort of [
            [{ field: 'at', dir: 'desc' as const }],
            [{ field: 'title', dir: 'asc' as const }],
            [{ field: 'at', dir: 'asc' as const, empty: 'first' as const }],
        ]) {
            const page = await read('events', save('events', { layout: 'gallery', query: { sort } }).id, {
                around: 'today',
                limit: 1,
            });
            expect(page.opensAt).toBeUndefined();
        }
        const later = save('events', {
            layout: 'list',
            query: { filter: { field: 'at', op: 'after', value: '2026-11-21' }, sort: [{ field: 'at', dir: 'asc' }] },
        });
        const top = await read('events', later.id, { around: 'today' });
        expect([top.opensAt, keys(top)]).toEqual([undefined, [10, 13, 12].map(key)]);
        // Rows above today and an undated one, but none on or after today: it opens at the top too.
        const past = save('events', {
            layout: 'list',
            query: {
                filter: {
                    any: [
                        { field: 'id', op: 'eq', value: 1 },
                        { field: 'id', op: 'eq', value: 11 },
                    ],
                },
                sort: [{ field: 'at', dir: 'asc' }],
            },
        });
        const opened = await read('events', past.id, { around: 'today' });
        expect([opened.opensAt, keys(opened), opened.next]).toEqual([undefined, [1, 11].map(key), null]);
        const pastIndex = await views().index(ME, f.dataset.id, 'events', past.id, { schema: 1, around: 'today' }, NY);
        expect(pastIndex.entries.map((e) => e.key)).toEqual([1, 11].map(key));
    });

    it('checks what a layout names when saved, and forgives it when loaded', async () => {
        const problems = async (extra: Partial<ViewDefinition>, table = 'cards') =>
            (await refused(() => save(table, extra))).paths?.sort();
        expect(await problems({ layout: 'board', options: { groupField: 'title' } })).toEqual([
            '$.definition.options.groupField',
        ]);
        expect(await problems({ layout: 'board', options: { groupField: 'nope' } })).toEqual([
            '$.definition.options.groupField',
        ]);
        expect(
            await problems({
                layout: 'board',
                options: { groupField: 'stage', columns: [{ value: 's_x' }, { value: true }, { value: null }] },
                totals: { amount: 'avg' },
                query: { groupBy: [{ field: 'owner' }] },
            }),
        ).toEqual([
            '$.definition.options.columns[0].value',
            '$.definition.options.columns[1].value',
            '$.definition.query.groupBy',
            '$.definition.totals',
        ]);
        expect(
            await problems({ layout: 'board', options: { groupField: 'done', columns: [{ value: null }] } }),
        ).toEqual(['$.definition.options.columns[0].value']);
        expect(
            await problems({ layout: 'calendar', options: { dateField: 'title', endField: 'day' } }, 'events'),
        ).toEqual(['$.definition.options.dateField']);
        expect(await problems({ layout: 'gallery', options: { cardCover: 'title' } }, 'events')).toEqual([
            '$.definition.options.cardCover',
        ]);
        expect(
            await problems({
                layout: 'list',
                fields: [
                    { field: 'title', priority: 1 },
                    { field: 'id', priority: 1 },
                    { field: 'stage', hidden: true, priority: 2 },
                ],
            }),
        ).toEqual(['$.definition.fields[1].priority', '$.definition.fields[2].priority']);
        // Options another layout reads are kept as they are.
        const table = save('cards', { options: { groupField: 'title', dateField: 'nope' } });
        expect(table.options).toEqual({ groupField: 'title', dateField: 'nope' });
        // Priority fields lead a small screen, in priority order.
        const listed = save('cards', {
            layout: 'list',
            fields: [{ field: 'title', priority: 2 }, { field: 'amount' }, { field: 'stage', priority: 1 }],
        });
        expect((await read('cards', listed.id)).compact).toEqual(['stage', 'title']);
        // A board whose field no longer fits loads, says so, and refuses its rows until it is fixed.
        const view = save('cards', { layout: 'board', options: { groupField: 'owner' }, fields: [{ field: 'title' }] });
        await setting('cards', 'owner', 'text');
        try {
            expect(
                views()
                    .get(ME, f.dataset.id, 'cards', view.id, 1)
                    .skipped.map((p) => p.path),
            ).toEqual(['$.options.groupField']);
            expect(await refused(() => read('cards', view.id))).toMatchObject({
                status: 400,
                paths: ['$.options.groupField'],
            });
        } finally {
            await setting('cards', 'owner', 'person');
        }
        expect((await read('cards', view.id)).groups!.length).toBeGreaterThan(1);
    });
});

it('opens at the top when the row it would open at is too large to send', async () => {
    const small = await specFixture(
        [
            {
                name: 'notes',
                columns: [
                    { name: 'id', type: 'INTEGER', primaryKey: true },
                    { name: 'at', type: 'DATETIME' },
                    { name: 'body', type: 'TEXT' },
                ],
                rows: [
                    { id: 1, at: '2026-11-01T12:00:00Z', body: 'past' },
                    { id: 2, at: '2026-12-01T12:00:00Z', body: 'x'.repeat(2_000) },
                ],
            },
        ],
        {},
        { queryMaxBytes: 1_000 },
    );
    try {
        const save = await small.space.saveFieldSetting(ME, small.dataset.id, 'notes', 'at', {
            schema: 1,
            kind: 'datetime',
            settings: {},
            baseVersion: 0,
        });
        expect(save.ok).toBe(true);
        const view = small.space.tableViews.create(ME, small.dataset.id, 'notes', {
            schema: 1,
            definition: {
                schema: 1,
                dataset: small.dataset.id,
                table: 'notes',
                name: 'Notes',
                layout: 'list',
                query: { sort: [{ field: 'at', dir: 'asc' }] },
                fields: [{ field: 'id' }, { field: 'at' }, { field: 'body' }],
                options: {},
                visibility: 'personal',
            },
        }).view;
        const page = await small.space.tableViews.rows(
            ME,
            small.dataset.id,
            'notes',
            view.id,
            { schema: 1, around: 'today' },
            NY,
        );
        expect([page.opensAt, keys(page), typeof page.next]).toEqual([undefined, [key(1)], 'string']);
        // The index of the same span opens alike: from the top, both rows.
        const index = await small.space.tableViews.index(
            ME,
            small.dataset.id,
            'notes',
            view.id,
            { schema: 1, around: 'today' },
            NY,
        );
        expect(index.entries.map((e) => e.key)).toEqual([key(1), key(2)]);
    } finally {
        small.close();
    }
});

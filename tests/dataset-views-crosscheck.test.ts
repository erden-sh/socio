/**
 * Dataset views (CB-451, build step 8) agree with the client evaluator:
 * each 3a fixture's filter and sort, saved as a table view over the
 * fixture rows and read page by page through the view service (keyset
 * paging with signed cursors), gives the rows `matchesFilter` keeps, in
 * the order `compareRows` puts them, so a view looks the same read from
 * the server or re-applied offline by Socio Mobile.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import type { ColumnType } from '@socio/shared/data-types';
import type { FilterNode, QuerySort } from '@socio/shared/dataset-query/spec';
import type { ViewRow } from '@socio/shared/dataset-views/contract';
import { compareRows, matchesFilter, type EvaluateContext } from '@socio/shared/dataset-views/evaluate';
import {
    BOOKINGS_FIELDS,
    BOOKINGS_ROWS,
    BOOKINGS_USERS,
    FIXTURE_CONTEXT,
    VIEW_FIXTURES,
} from '@socio/shared/dataset-views/fixtures/index';

import { specFixture } from './helpers/spec-fixture.js';

const TYPES: Record<string, ColumnType> = {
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

const ctx: EvaluateContext = {
    fields: BOOKINGS_FIELDS,
    timeZone: FIXTURE_CONTEXT.timeZone,
    me: FIXTURE_CONTEXT.me,
    now: FIXTURE_CONTEXT.now,
    users: BOOKINGS_USERS,
};

let f: Awaited<ReturnType<typeof specFixture>>;
/** The rows as the default view reads them back: what a client caches and evaluates. */
let stored: ViewRow[];

const ME = FIXTURE_CONTEXT.me;
const tz = FIXTURE_CONTEXT.timeZone;

beforeAll(async () => {
    // "Today" and relative dates as the fixtures have them.
    vi.useFakeTimers({ toFake: ['Date'], now: FIXTURE_CONTEXT.now });
    f = await specFixture([
        {
            name: 'bookings',
            columns: BOOKINGS_FIELDS.map((field) => ({
                name: field.field,
                type: TYPES[field.field]!,
                ...(field.isKey ? { primaryKey: true } : {}),
            })),
            rows: BOOKINGS_ROWS.map((r) => r.values),
        },
    ]);
    // The fields' kinds, saved as a person saves them (build step 4).
    for (const field of BOOKINGS_FIELDS.filter((x) => x.kind !== 'id')) {
        const { options, currency, minorUnits } = field.settings;
        const saved = await f.space.saveFieldSetting(ME, f.dataset.id, 'bookings', field.field, {
            schema: 1,
            kind: field.kind,
            settings: {
                ...(options ? { options: options.map(({ id, label, color }) => ({ id, label, color })) } : {}),
                ...(currency ? { currency } : {}),
                ...(minorUnits ? { minorUnits } : {}),
            },
            baseVersion: 0,
        });
        expect([field.field, saved.ok]).toEqual([field.field, true]);
    }
    stored = await readAll('default', 500);
}, 60_000);
afterAll(() => {
    vi.useRealTimers();
    f?.close();
});

/** Every row of a view, two at a time, following each page's `next`. */
async function readAll(viewId: string, limit: number): Promise<ViewRow[]> {
    const rows: ViewRow[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 100; i++) {
        // Each page spends the person's query budget: a minute later it is whole again.
        vi.advanceTimersByTime(61_000);
        const page = await f.space.tableViews.rows(
            ME,
            f.dataset.id,
            'bookings',
            viewId,
            { schema: 1, limit, ...(cursor ? { cursor } : {}) },
            tz,
        );
        rows.push(...page.rows);
        if (!page.next) {
            return rows;
        }
        cursor = page.next;
    }
    throw new Error('Too many pages.');
}

it('reads every fixture view in the evaluator’s rows and order, page by page', async () => {
    expect(stored.map((r) => r.key)).toEqual(BOOKINGS_ROWS.map((r) => r.key));
    const fixtures = VIEW_FIXTURES.filter((v) => v.expect.sortEvaluable && v.name !== 'unknown');
    expect(fixtures.length).toBeGreaterThan(2);
    for (const fixture of fixtures) {
        const query = fixture.definition.view.query;
        const filter = query.filter as FilterNode | undefined;
        const sort = (query.sort ?? []) as QuerySort[];
        const made = f.space.tableViews.create(ME, f.dataset.id, 'bookings', {
            schema: 1,
            definition: {
                schema: 1,
                dataset: f.dataset.id,
                table: 'bookings',
                name: `As ${fixture.name}`,
                layout: 'table',
                query: { ...(filter ? { filter } : {}), ...(sort.length ? { sort } : {}) },
                fields: BOOKINGS_FIELDS.map((x) => ({ field: x.field })),
                options: {},
                visibility: 'personal',
            },
        });
        const server = (await readAll(made.view.id, 2)).map((r) => r.key);
        const client = stored
            .filter((r) => matchesFilter(r.values, filter, ctx) === true)
            .sort((a, b) => compareRows(a, b, sort, ctx))
            .map((r) => r.key);
        expect([fixture.name, server]).toEqual([fixture.name, client]);
        // And the fixture's own expectations, where the client can tell.
        for (const [key, expected] of Object.entries(fixture.expect.matches)) {
            if (expected !== null) {
                expect([fixture.name, key, server.includes(key)]).toEqual([fixture.name, key, expected]);
            }
        }
    }
}, 60_000);

it('pages each sort direction and empty placement the way compareRows orders them', async () => {
    const sorts: QuerySort[][] = [];
    for (const field of ['title', 'room', 'starts_at', 'day', 'amount', 'share', 'done', 'owner', 'id']) {
        for (const dir of ['asc', 'desc'] as const) {
            sorts.push([{ field, dir }]);
            sorts.push([{ field, dir, empty: 'first' }]);
        }
    }
    sorts.push([
        { field: 'done', dir: 'asc' },
        { field: 'amount', dir: 'desc' },
    ]);
    for (const sort of sorts) {
        const made = f.space.tableViews.create(ME, f.dataset.id, 'bookings', {
            schema: 1,
            definition: {
                schema: 1,
                dataset: f.dataset.id,
                table: 'bookings',
                name: 'Sorted',
                layout: 'table',
                query: { sort },
                fields: [{ field: 'id' }],
                options: {},
                visibility: 'personal',
            },
        });
        const server = (await readAll(made.view.id, 1)).map((r) => r.key);
        const client = [...stored].sort((a, b) => compareRows(a, b, sort, ctx)).map((r) => r.key);
        expect([sort, server]).toEqual([sort, client]);
    }
}, 120_000);

/**
 * `datetime` fields on TEXT columns (CB-646): instants stored as ISO 8601
 * text, as many datasets and plugins keep them, read the same way in
 * transactional tables (SQLite), analytical ones (DuckDB) and the client
 * (`cellInstant`): filters, windows, buckets in the viewer's zone, sorts
 * and extremes. Text without an offset is UTC; text that names no instant,
 * empty text included, is empty, never an error and never a wrong date.
 */
import { DuckDBInstance } from '@duckdb/node-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { FieldSetting } from '@socio/shared/dataset-query/kinds';
import { kindFitsColumn } from '@socio/shared/dataset-query/kinds';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import { cellInstant } from '@socio/shared/dataset-views/format';

import { DUCKDB } from '../src/server/dataspace/query-spec/duckdb.js';

import { specFixture, type SpecTable } from './helpers/spec-fixture.js';

const NOW = Date.UTC(2026, 10, 20, 15); // Friday, November 20, 2026, 10:00 in New York
const NY = 'America/New_York';

const SETTINGS: FieldSetting[] = [{ column: 'logged_at', kind: 'datetime' }];

const TABLE = (rows: Array<Record<string, unknown>>): SpecTable => ({
    name: 'events',
    columns: [
        { name: 'id', type: 'INTEGER' },
        { name: 'logged_at', type: 'TEXT' },
        { name: 'amount', type: 'INTEGER' },
    ],
    rows,
    settings: SETTINGS,
});

const ROWS: Array<Record<string, unknown>> = [
    // UTC with Z, no fraction.
    { id: 1, logged_at: '2026-11-18T10:00:00Z', amount: 1 },
    // An offset: 2026-11-15T22:30:00Z.
    { id: 2, logged_at: '2026-11-16T00:30:00+02:00', amount: 2 },
    // No offset is UTC; milliseconds.
    { id: 3, logged_at: '2026-11-19T08:15:30.250', amount: 4 },
    // A space for T and microseconds (cut to milliseconds).
    { id: 4, logged_at: '2026-11-01 03:00:00.123456Z', amount: 8 },
    // November 1, 2026, 05:30 UTC: 01:30 EDT, before New York's clock goes back.
    { id: 5, logged_at: '2026-11-01T05:30:00Z', amount: 16 },
    // 06:30 UTC: 01:30 EST, after it.
    { id: 6, logged_at: '2026-11-01T06:30:00Z', amount: 32 },
    // Midnight UTC on October 1 is September 30 in New York.
    { id: 7, logged_at: '2026-10-01T00:00:00Z', amount: 64 },
    // A month-only day in a datetime column is its UTC midnight.
    { id: 8, logged_at: '2026-09-15', amount: 128 },
    // Not instants: empty, invalid and a month past 12.
    { id: 9, logged_at: '', amount: 256 },
    { id: 10, logged_at: 'not a date', amount: 512 },
    { id: 11, logged_at: '2026-13-01T00:00:00Z', amount: 1024 },
    { id: 12, logged_at: null, amount: 2048 },
    // After id 2 in time, before it as text.
    { id: 13, logged_at: '2026-11-15T23:00:00Z', amount: 0 },
];

let sqlite: Awaited<ReturnType<typeof specFixture>>;
let duck: Awaited<ReturnType<typeof specFixture>>;
beforeAll(async () => {
    sqlite = await specFixture([TABLE(ROWS)], { now: () => NOW });
    duck = await specFixture([TABLE(ROWS)], { now: () => NOW, analyticalPerMinute: 100_000 }, {}, { engine: 'duckdb' });
}, 120_000);
afterAll(() => {
    sqlite?.close();
    duck?.close();
});

const ids = (r: SpecResult) => r.rows.map((row) => row.values.id);
const source = (f: typeof sqlite) => ({ source: { dataset: f.dataset.id, table: 'events' } });

/** Runs a spec on both engines; the answers must be the same, and SQLite's is returned. */
async function both(spec: Record<string, unknown>) {
    const [a, b] = [await sqlite.run({ ...source(sqlite), ...spec }), await duck.run({ ...source(duck), ...spec })];
    expect(b.engine).toBe('duckdb');
    const comparable = ({ engine: _e, at: _a, cached: _c, ...rest }: SpecResult) => rest;
    expect(comparable(b)).toEqual(comparable(a));
    return a;
}

/** Runs a view's spec (rows, no measures) on both engines; the same rows in the same order. */
async function rowsOfBoth(spec: Record<string, unknown>) {
    const [a, b] = [await sqlite.run({ ...source(sqlite), ...spec }), await duck.run({ ...source(duck), ...spec })];
    expect(b.engine).toBe('duckdb');
    expect(ids(b)).toEqual(ids(a));
    return a;
}

const sum = { name: 'total', op: 'sum', field: 'amount' } as const;
const buckets = (r: SpecResult) =>
    r.rows.filter((row) => row.values.total !== null).map((row) => [row.values.logged_at, row.values.total]);

describe('a datetime field on a TEXT column', () => {
    it('fits TEXT, and still DATETIME, TIMESTAMP and INTEGER', () => {
        for (const type of ['TEXT', 'VARCHAR(40)', 'DATETIME', 'TIMESTAMP', 'INTEGER']) {
            expect([type, kindFitsColumn('datetime', { type })]).toEqual([type, true]);
        }
        expect(kindFitsColumn('datetime', { type: 'REAL' })).toBe(false);
    });

    it('buckets by month in UTC and in New York', async () => {
        const utc = await both({
            time: { field: 'logged_at', bucket: 'month' },
            measures: [sum],
            fill: false,
            timeZone: 'UTC',
        });
        expect(buckets(utc)).toEqual([
            ['2026-09-01', 128],
            ['2026-10-01', 64],
            ['2026-11-01', 1 + 2 + 4 + 8 + 16 + 32],
        ]);
        // In New York, October 1 00:00 UTC is in September, and November 1 03:00 UTC in October.
        const ny = await both({
            time: { field: 'logged_at', bucket: 'month' },
            measures: [sum],
            fill: false,
            timeZone: NY,
        });
        expect(buckets(ny)).toEqual([
            ['2026-09-01', 128 + 64],
            ['2026-10-01', 8],
            ['2026-11-01', 1 + 2 + 4 + 16 + 32],
        ]);
    });

    it('buckets by day across New York’s clock change and midnight UTC', async () => {
        const window = { between: ['2026-10-31', '2026-11-02'] };
        const utc = await both({
            time: { field: 'logged_at', bucket: 'day' },
            window,
            measures: [sum],
            timeZone: 'UTC',
        });
        expect(buckets(utc)).toEqual([['2026-11-01', 8 + 16 + 32]]);
        const ny = await both({ time: { field: 'logged_at', bucket: 'day' }, window, measures: [sum], timeZone: NY });
        // 03:00 UTC is October 31 at 23:00 EDT; 05:30 and 06:30 UTC are both 01:30 on November 1.
        expect(buckets(ny)).toEqual([
            ['2026-10-31', 8],
            ['2026-11-01', 16 + 32],
        ]);
    });

    it('filters the last 7 days, and on and between instants', async () => {
        const within = await rowsOfBoth({
            filter: { all: [{ field: 'logged_at', op: 'within', value: { relative: 'past', count: 7, unit: 'day' } }] },
            sort: [{ field: 'id', dir: 'asc' }],
            timeZone: NY,
        });
        expect(ids(within)).toEqual([1, 2, 3, 13]);
        const before = await rowsOfBoth({
            filter: { all: [{ field: 'logged_at', op: 'before', value: '2026-11-01T01:30' }] },
            sort: [{ field: 'id', dir: 'asc' }],
            timeZone: NY,
        });
        // 01:30 in New York that morning is the first one, 05:30 UTC: neither 01:30 is before it.
        expect(ids(before)).toEqual([4, 7, 8]);
        const empty = await rowsOfBoth({
            filter: { all: [{ field: 'logged_at', op: 'is_empty' }] },
            sort: [{ field: 'id', dir: 'asc' }],
        });
        // Empty is blank, as for every datetime column; text that names no instant is in no window.
        expect(ids(empty)).toEqual([9, 12]);
    });

    it('sorts by instant, not by text, with what names no instant last', async () => {
        const sorted = await rowsOfBoth({
            sort: [
                { field: 'logged_at', dir: 'asc' },
                { field: 'id', dir: 'asc' },
            ],
        });
        expect(ids(sorted)).toEqual([8, 7, 4, 5, 6, 2, 13, 1, 3, 9, 10, 11, 12]);
    });

    it('answers the earliest and latest instant', async () => {
        const r = await both({
            measures: [
                { name: 'first', op: 'min', field: 'logged_at' },
                { name: 'last', op: 'max', field: 'logged_at' },
            ],
        });
        // As ms since the epoch, as for DATETIME columns.
        expect(r.rows[0]!.values).toEqual({
            first: Date.UTC(2026, 8, 15),
            last: Date.UTC(2026, 10, 19, 8, 15, 30, 250),
        });
    });
});

describe('DuckDB reads ISO text as cellInstant does', () => {
    it('for every stored spelling, valid or not', async () => {
        const values = [
            '2026-11-23T14:00',
            '2026-11-23T14:00:00Z',
            '2026-11-23T14:00:00+02:00',
            '2026-11-23T14:00:00-05:00',
            '2026-11-23 14:00:00',
            '2026-11-23T14:00:00.1Z',
            '2026-11-23T14:00:00.123Z',
            '2026-11-23T14:00:00.123456Z',
            '2026-11-23 14:00:00.1239Z',
            '2026-11-23T14:00:00z',
            '2026-11-23T14:00+0500',
            '2026-11-23T14:00+05:00',
            ' 2026-11-23T14:00Z ',
            '\t2026-11-23\n',
            '\u00a02026-11-23T14:00Z\u3000',
            '2026-02-30T10:00Z',
            '2026-02-31T10:00Z',
            '2026-02-32T10:00Z',
            '2026-04-31',
            '2026-00-10T00:00Z',
            '2026-11-00T00:00Z',
            '2026-11-23',
            '2026-11-23T24:00Z',
            '2026-11-23T24:30Z',
            '2026-11-23T24:00:00.000Z',
            '2026-11-23T24:00:00.001Z',
            '2026-11-23T24:00:01Z',
            // Fractions longer than any integer holds: 24:00 only with zeros.
            '2026-11-23T24:00:00.12345678901234567890Z',
            '2026-11-23T24:00:00.12345678901234567890+02:00',
            '2026-11-23T24:00:00.12345678901234567890',
            '2026-11-23T24:00:00.00000000000000000000Z',
            '2026-11-23T24:00:00.00000000000000000000-0500',
            '2026-11-23T24:00:00.00000000000000000001',
            '2026-11-23T14:00:00.12345678901234567890Z',
            '2026-11-23T14:00:00.98765432109876543210+02:00',
            '2026-11-23 14:00:00.12345678901234567890',
            '2026-11-23T23:60Z',
            '2026-11-23T25:00Z',
            '2026-11-23T14:00+23:59',
            '2026-11-23T14:00+24:00',
            '2026-11-23T14:00+05:60',
            '2026-11-23T14:00-2400',
            '2026-11-23T14:00:60Z',
            '2026-11-23T14:00:00.5',
            '2026-11-23T14:00junk',
            '2026-11-23T14:00:00.123456789Z',
            '2026-11-23T14:00:00+14:59',
            '2026-11-23T14:00:00-0000',
            '2026-11-23T14:00+25:00',
            '0000-01-01T00:00Z',
            '0050-01-01T00:00Z',
            '0099-01-01',
            '0100-01-01',
            '2026-13-01',
            '2026-12-32T00:00',
            '1969-12-31T23:59:59.5Z',
            '2024-02-29T12:00:00Z',
            '2026-11-23t14:00',
            '2026-11-23T1:00',
            '2026-11-23T14:00 +05:00',
            '2026-11-23T14:00:00.Z',
            '+2026-11-23T14:00Z',
            '12',
            '',
            '   ',
            null,
        ];
        const instance = await DuckDBInstance.create(':memory:');
        const connection = await instance.connect();
        try {
            const rows = values.map((v, i) => `(${i}, ${v === null ? 'NULL' : `'${v.replace(/'/g, "''")}'`})`);
            const sql = `SELECT i, ${DUCKDB.instantOf('c', '', 'TEXT')} AS ms FROM (SELECT i, CAST(x AS VARCHAR) AS c FROM (VALUES ${rows.join(', ')}) t(i, x)) ORDER BY i`;
            const read = (await (await connection.run(sql)).getRowObjectsJson()) as Array<{ ms: string | null }>;
            const got = read.map((r, i) => [values[i], r.ms === null ? null : Number(r.ms)]);
            expect(got).toEqual(values.map((v) => [v, cellInstant(v) ?? null]));
        } finally {
            connection.closeSync();
            instance.closeSync();
        }
    }, 60_000);
});

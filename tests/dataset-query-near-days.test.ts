/**
 * An analytical query reads only the rows near the days it asks for
 * (`Dialect.nearDays`), which must never change an answer: here the same
 * specs over random rows, with that condition and without.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { DUCKDB } from '../src/server/dataspace/query-spec/duckdb.js';
import { SpecRunner } from '../src/server/dataspace/query-spec/run.js';

import { specFixture } from './helpers/spec-fixture.js';

// Real queries, dozens a test: a slow computer needs its time.
vi.setConfig({ testTimeout: 120_000 });

const NOW = Date.UTC(2026, 10, 20, 15);
/** Zones as far from UTC as there are, half and quarter hours, and clocks that change (by half an hour, too). */
const ZONES = [
    'UTC',
    'Pacific/Kiritimati',
    'Etc/GMT+12',
    'Pacific/Pago_Pago',
    'America/New_York',
    'Australia/Lord_Howe',
    'Asia/Kathmandu',
];

/** A generator of its own, so a failure happens again. */
let seed = 42;
const random = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
const below = (n: number) => Math.floor(random() * n);
const one = <T>(of: readonly T[]) => of[below(of.length)]!;
const HOUR = 3_600_000;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Around the clock changes of 2026, the ends of months and years, and today; to the ms before and after midnight. */
const EDGES = ['2025-12-31', '2026-03-08', '2026-04-05', '2026-10-04', '2026-11-01', '2026-11-20', '2026-12-01'];
const instant = () => {
    const near = Date.parse(`${one(EDGES)}T00:00:00Z`) + (below(97) - 48) * HOUR;
    return new Date(near + one([0, -1, 1, 15 * 60_000, below(HOUR)])).toISOString();
};
/** Days at the ends of the calendar, and where the condition stops being written. */
const FAR = [
    '0001-01-01',
    '0099-12-31',
    '0100-01-01',
    '0999-12-31',
    '1000-01-01',
    '8999-12-31',
    '9000-01-01',
    '9999-12-31',
];
const rows = Array.from({ length: 600 }, (_, id) => ({
    id,
    paid_at: one([true, true, true, false]) ? instant() : null,
    booked_at: instant(),
    paid_on: one([true, true, true, false]) ? instant().slice(0, 10) : one([null, ...FAR]),
    booked_on: instant().slice(0, 10),
    far_at: one([instant(), ...FAR.flatMap((day) => [`${day}T00:00:00.000Z`, `${day}T23:59:59.999Z`])]),
    region: one(['East', 'West', '', null]),
    amount: one([null, below(1000)]),
    checked: one([true, false]),
}));

const TABLE = {
    columns: [
        { name: 'id', type: 'INTEGER' as const },
        { name: 'paid_at', type: 'DATETIME' as const },
        { name: 'booked_at', type: 'DATETIME' as const },
        { name: 'far_at', type: 'DATETIME' as const },
        { name: 'paid_on', type: 'TEXT' as const, analyticalType: 'DATE' },
        { name: 'booked_on', type: 'TEXT' as const, analyticalType: 'DATE' },
        { name: 'region', type: 'TEXT' as const },
        { name: 'amount', type: 'INTEGER' as const },
        { name: 'checked', type: 'BOOLEAN' as const },
    ],
    rows,
    settings: [
        { column: 'paid_on', kind: 'date' as const },
        { column: 'booked_on', kind: 'date' as const },
    ],
};

let f: Awaited<ReturnType<typeof specFixture>>;
beforeAll(async () => {
    f = await specFixture(
        [
            // Partitioned by a column no query reads, by a date and by an instant: here only what is skipped differs.
            { ...TABLE, name: 'payments' },
            { ...TABLE, name: 'by_day', partitionBy: 'booked_on' },
            { ...TABLE, name: 'by_instant', partitionBy: 'booked_at' },
        ],
        {},
        {},
        { engine: 'duckdb' },
    );
}, 120_000);
afterAll(() => f?.close());

/** Runs a spec as it is, and without the condition; whether it had one, and both answers. */
async function twice(spec: Record<string, unknown>, exact?: Parameters<SpecRunner['run']>[5]) {
    const near = DUCKDB.nearDays;
    const statements: string[] = [];
    const answers: unknown[] = [];
    try {
        for (const nearDays of [near, undefined]) {
            Object.assign(DUCKDB, { nearDays });
            const runner = new SpecRunner(
                {
                    ...f.sources,
                    specAnalyticsQuery: (who, id, sql, params) => {
                        statements.push(sql);
                        return f.space.specAnalyticsQuery(who, id, sql, params);
                    },
                },
                { now: () => NOW },
            );
            const source = { dataset: f.dataset.id, table: 'payments', ...(spec.source as object) };
            const answer = await runner.run('u_ana', { spec: { ...spec, source } }, 'view', 'person', NOW, exact);
            expect('problems' in answer ? answer.problems : [], JSON.stringify(spec)).toEqual([]);
            answers.push(answer);
        }
    } finally {
        Object.assign(DUCKDB, { nearDays: near });
    }
    const reads = (sql: string) => / AS t WHERE /.test(sql);
    expect(reads(statements[1]!)).toBe(false);
    expect(answers[0], JSON.stringify(spec)).toEqual(answers[1]);
    return reads(statements[0]!);
}

const sum = { name: 'total', op: 'sum', field: 'amount' };
const count = { name: 'n', op: 'count' };
const between = () => {
    const from = Date.parse(`${one(EDGES)}T00:00:00Z`) + (below(5) - 2) * 24 * HOUR;
    return { between: [day(from), day(from + below(40) * 24 * HOUR)] };
};

it('gives the same answers over random dates, zones, windows and groupings', async () => {
    for (let i = 0; i < 60; i++) {
        const windows = one<object>([
            { window: between() },
            { window: between() },
            { windows: [between(), between()] },
            { windows: ['ytd', 'previous_year'] },
            { window: one(['trailing_12_months', 'this_month', 'previous_month']) },
        ]);
        const bucket = one([undefined, 'day', 'week', 'month', 'quarter']);
        const running = bucket
            ? one<object[]>([
                  [],
                  [],
                  [{ name: 'balance', running: { of: 'total' } }],
                  [{ name: 'since', running: { of: 'total', from: '2026-02-15' } }],
              ])
            : [];
        const near = await twice({
            time: { field: one(['paid_at', 'booked_at', 'paid_on', 'booked_on']), ...(bucket ? { bucket } : {}) },
            ...windows,
            measures: [sum, count, ...running],
            timeZone: one(ZONES),
            ...(random() < 0.4 ? { groupBy: [{ field: 'region' }] } : {}),
            ...(random() < 0.3 ? { totals: true } : {}),
            ...(random() < 0.3 ? { filter: { field: 'region', op: 'is', value: 'East' } } : {}),
            source: {
                table: one(['payments', 'by_day', 'by_instant']),
                ...(random() < 0.3 ? { verified: { field: 'checked', op: 'is', value: true } } : {}),
            },
        });
        // A balance since the start reads all there is.
        expect(near).toBe(!running.some((m) => !('from' in (m as { running: object }).running)));
    }
});

it('leaves alone what counts rows of other days, or whose dates aren’t stored as dates', async () => {
    const window = { between: ['2026-11-01', '2026-11-30'] };
    const time = { field: 'paid_at' };
    for (const timeZone of ZONES) {
        // Fallback dates: the answer also says how many rows have none.
        const fallback = { field: { coalesce: ['paid_at', 'booked_at'] }, bucket: 'day' };
        expect(await twice({ time: fallback, window, measures: [sum, count], timeZone })).toBe(false);
        // Rows, whose keys count from the table's first.
        expect(await twice({ time, window, timeZone })).toBe(false);
        // All time, alone or beside a window.
        expect(await twice({ time, measures: [sum, count], timeZone })).toBe(false);
    }
    expect(DUCKDB.nearDays!('t."x"', 'TEXT', { from: '2026-11-01', to: null })).toBeUndefined();
    expect(DUCKDB.nearDays!('t."x"', 'INTEGER', { from: '2026-11-01', to: null })).toBeUndefined();
    for (const from of [null, '0001-01-01', '1000-12-31', '9000-01-01']) {
        expect(DUCKDB.nearDays!('t."x"', 'TIMESTAMP', { from, to: '2026-12-31' })).toBeUndefined();
    }
    expect(DUCKDB.nearDays!('t."x"', 'DATE', { from: '1001-01-01', to: '9999-12-31' })).toBe(
        `t."x" >= DATE '1000-12-31'`,
    );
    expect(DUCKDB.nearDays!('t."x"', 'DATE', { from: '2026-03-01', to: '2026-12-31' })).toBe(
        `t."x" >= DATE '2026-02-28' AND t."x" < DATE '2027-01-02'`,
    );
});

it('gives the same answers at the ends of the calendar', async () => {
    // A query's days start with the year 100; the rows go back to the first.
    const asked = [...FAR.filter((day) => day >= '0100'), '1001-01-01', '1001-12-31'].sort();
    for (const from of asked) {
        for (const to of asked.filter((day) => day >= from)) {
            for (const field of ['paid_on', 'far_at']) {
                await twice({
                    time: { field },
                    window: { between: [from, to] },
                    measures: [sum, count],
                    timeZone: one(ZONES),
                });
            }
        }
    }
});

it('gives the same answers where an instant’s day is in the year 10000', async () => {
    // As text, that day comes between the years 1000 and 1001, and before today.
    for (const timeZone of ['Asia/Kathmandu', 'Pacific/Kiritimati', 'Europe/Paris', 'Etc/GMT+12']) {
        const time = { field: 'far_at' };
        for (const window of [
            { between: ['1000-01-01', '1001-12-31'] },
            { between: ['1001-01-01', '1001-12-31'] },
            { between: ['2026-11-01', '2026-11-30'] },
        ]) {
            await twice({ time, window, measures: [sum, count], timeZone });
        }
        const balance = { name: 'balance', running: { of: 'total' } };
        const month = { between: ['2026-11-01', '2026-11-30'] };
        await twice({
            time: { ...time, bucket: 'month' },
            window: month,
            measures: [sum, balance],
            timeZone,
        });
        await twice({
            time,
            windows: [month, { between: ['1000-01-01', '1001-12-31'] }],
            measures: [sum, count],
            timeZone,
        });
    }
});

it('gives a table row’s detail the same rows', async () => {
    const spec = {
        time: { field: 'paid_at', bucket: 'day' },
        window: { between: ['2026-10-25', '2026-11-25'] },
        measures: [sum, count],
        groupBy: [{ field: 'region' }],
    };
    for (const timeZone of ZONES) {
        expect(await twice({ ...spec, timeZone }, [{ field: 'region', value: 'East' }])).toBe(true);
        expect(
            await twice({ ...spec, timeZone }, [{ time: ['booked_at'], bucket: 'month', value: '2026-11-01' }]),
        ).toBe(true);
    }
});

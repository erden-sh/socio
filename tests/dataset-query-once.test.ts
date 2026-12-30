/**
 * Figures by a date and time, on both engines, against the same worked out
 * here row by row: times in several forms, rows without one, and days in a
 * zone whose clocks change. And how often SQLite works out a time: once for
 * each row that a range, steps or a grouping by it reads, and otherwise only
 * where a figure takes the row (`Dialect.once`).
 */
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExactGroup, FirstGroups } from '@socio/shared/dataset-query/spec';

import { SQLITE } from '../src/server/dataspace/query-spec/sqlite.js';

import { specFixture } from './helpers/spec-fixture.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const fn of cleanup.splice(0)) {
        fn();
    }
});

const ZONE = 'America/New_York';
interface Row {
    who: string;
    amount: number;
    ok: string;
    at: string | null;
}
/** Every 5 hours from March 1 to 20: clocks go forward on March 8. */
const ROWS: Row[] = Array.from({ length: 96 }, (_, i) => {
    const instant = new Date(Date.UTC(2026, 2, 1, 1) + i * 5 * 3_600_000);
    const utc = instant.toISOString();
    const ahead = new Date(instant.getTime() + 2 * 3_600_000).toISOString().slice(0, 19);
    return {
        who: `c-${i % 7}`,
        amount: (i * 37) % 101,
        ok: i % 4 ? 'yes' : 'no',
        // As UTC, with an offset, and without a time at all.
        at: i % 11 === 0 ? null : i % 3 ? utc : `${ahead}+02:00`,
    };
});
const dayOf = (at: string) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, dateStyle: 'short' }).format(new Date(at));
const [FROM, TO] = ['2026-03-04', '2026-03-15'];
const added = (rows: readonly Row[]) => (rows.length ? rows.reduce((sum, { amount }) => sum + amount, 0) : null);

const world = async (engine: 'sqlite' | 'duckdb') => {
    const f = await specFixture(
        [
            {
                name: 'events',
                columns: [
                    { name: 'who', type: 'TEXT' },
                    { name: 'amount', type: 'INTEGER' },
                    { name: 'ok', type: 'TEXT' },
                    // DuckDB's fixture keeps no offsets in a timestamp: both engines read the text.
                    { name: 'at', type: 'TEXT' },
                ],
                rows: ROWS as unknown as Array<Record<string, unknown>>,
                settings: [{ column: 'at', kind: 'datetime' }],
            },
        ],
        { analyticalPerMinute: 100_000 },
        {},
        { engine },
    );
    cleanup.push(f.close);
    return f;
};
const QUERY = {
    measures: [{ name: 'sum', op: 'sum', field: 'amount' }],
    window: { between: [FROM, TO] },
    totals: true,
};
const LATE = '2026-03-09';
const FILTERS = [
    { name: 'no filter', keeps: () => true },
    { name: 'a filter', filter: { field: 'who', op: 'is_not', value: 'c-3' }, keeps: ({ who }: Row) => who !== 'c-3' },
    {
        name: 'a filter by the day itself',
        filter: { field: 'at', op: 'on_or_after', value: LATE },
        keeps: ({ at }: Row) => at !== null && dayOf(at) >= LATE,
    },
];

describe.each(['sqlite', 'duckdb'] as const)('figures by a date and time on %s', (engine) => {
    it('are of the days in the zone, whatever the filter', async () => {
        const f = await world(engine);
        for (const { name, filter, keeps } of FILTERS) {
            const spec = { ...QUERY, ...(filter ? { filter } : {}) };
            const mine = ROWS.filter((row) => keeps(row) && row.at !== null).map((row) => ({
                ...row,
                day: dayOf(row.at!),
            }));
            const inside = mine.filter(({ day }) => day >= FROM && day <= TO);
            const days = await f.run(
                { ...spec, time: { field: 'at', bucket: 'day' }, fill: false },
                { timeZone: ZONE },
            );
            const wanted = [...new Set(inside.map(({ day }) => day))].sort();
            expect(
                days.rows.map(({ values }) => [values.at, values.sum]),
                name,
            ).toEqual(wanted.map((day) => [day, added(inside.filter((row) => row.day === day))]));
            expect(days.totals, name).toEqual({ sum: added(inside) });

            const checked = {
                dataset: f.dataset.id,
                table: 'events',
                verified: { field: 'ok', op: 'is', value: 'yes' },
            };
            const verified = await f.run({ ...spec, source: checked, time: { field: 'at' } }, { timeZone: ZONE });
            const out = inside.filter(({ ok }) => ok === 'no');
            expect(verified.totals, name).toEqual({ sum: added(inside.filter(({ ok }) => ok === 'yes')) });
            expect(verified.excluded, name).toEqual({ rows: out.length, value: { sum: added(out) } });

            const first: FirstGroups = { rows: 2, others: true, sort: [{ field: 'sum', dir: 'desc' }] };
            const groups = { ...spec, groupBy: [{ field: 'who' }], time: { field: 'at' } };
            const { rows, totals } = await f.run(groups, { timeZone: ZONE, first });
            const by = [...new Set(inside.map(({ who }) => who))]
                .map((who) => [who, added(inside.filter((row) => row.who === who))!] as const)
                .sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
            const rest = by.slice(2).reduce((sum, [, one]) => sum + one, 0);
            expect(
                rows.map(({ values, other }) => [other ? 'others' : values.who, values.sum]),
                name,
            ).toEqual([...by.slice(0, 2), ['others', rest]]);
            expect(totals, name).toEqual({ sum: added(inside) });

            // The rows of one day alone, as an opened row of a table by day has them.
            const opened = { exact: [{ time: ['at'], bucket: 'day' as const, value: LATE }], timeZone: ZONE };
            const one = await f.run({ ...spec, time: { field: 'at' } }, opened);
            expect(one.totals, name).toEqual({ sum: added(inside.filter(({ day }) => day === LATE)) });
        }
    }, 60_000);
});

/** How often SQLite works out a time (`Dialect.instantOf`) to answer a spec, and how it plans to. */
async function worked(f: Awaited<ReturnType<typeof world>>, spec: Record<string, unknown>, exact?: ExactGroup[]) {
    const real = SQLITE.instantOf;
    const spy = vi.spyOn(SQLITE, 'instantOf').mockImplementation((...of) => `counted(${real(...of)})`);
    let sql = '';
    // The data space's own connection doesn't have `counted`: the statement runs on the one below.
    await f.runner
        .run(
            'u_ana',
            { spec: { source: { dataset: f.dataset.id, table: 'events' }, ...spec }, timeZone: ZONE },
            ...(['view', 'person', undefined, exact, undefined, undefined] as const),
            {
                onStatement: ({ steps }) => (sql = steps.map((step) => step.sql).join('\n')),
            },
        )
        .catch(() => undefined);
    spy.mockRestore();
    const read = new DatabaseSync(f.space.datasetPath({ id: f.dataset.id, ownerUserId: 'u_ana' }), { readOnly: true });
    try {
        let times = 0;
        read.function('counted', { deterministic: true }, (value) => {
            times++;
            return value as number | null;
        });
        read.prepare(sql).all();
        const plan = read.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
        return { times, plan: plan.map(({ detail }) => String(detail)) };
    } finally {
        read.close();
    }
}

describe('on SQLite, a time is worked out', () => {
    // The total and the rows each read the table.
    const READERS = 2;
    const RARE = { field: 'amount', op: 'eq', value: 37 };
    const rare = ROWS.filter(({ amount }) => amount === 37).length;

    it('once for each row a figure by it reads, and none are stored', async () => {
        const f = await world('sqlite');
        const time = { field: 'at' };
        for (const [name, spec, rows] of [
            ['a total', { ...QUERY, time }, ROWS.length],
            ['by day', { ...QUERY, time: { ...time, bucket: 'day' }, fill: false }, ROWS.length],
            ['a filter by something else', { ...QUERY, time, filter: RARE }, rare],
        ] as const) {
            const { times, plan } = await worked(f, spec);
            expect(times, name).toBe(READERS * rows);
            expect(
                plan.filter((one) => one === 'CO-ROUTINE q2'),
                name,
            ).toHaveLength(READERS);
            expect(
                plan.filter((one) => /^MATERIALIZE q\d/.test(one)),
                name,
            ).toEqual([]);
        }
    });

    it('only for the rows a figure with a filter of its own takes', async () => {
        const f = await world('sqlite');
        const latest = { measures: [{ name: 'latest', op: 'max', field: 'at', where: RARE }] };
        const { times } = await worked(f, latest);
        expect(rare).toBeGreaterThan(0);
        // As often as SQLite names it for one of them, whatever the others are.
        const alone = await worked(f, { measures: [{ name: 'latest', op: 'max', field: 'at' }], filter: RARE });
        expect(times).toBe(alone.times);
        expect(times).toBeLessThan(ROWS.length);
        // Dates that nothing reads, without a range or steps, change nothing.
        expect((await worked(f, { ...latest, time: { field: 'at' } })).times).toBe(times);
    });

    it('again where the filter itself asks for it, a few times at most', async () => {
        const f = await world('sqlite');
        const day: ExactGroup[] = [{ time: ['at'], bucket: 'day', value: LATE }];
        const spec = { ...QUERY, time: { field: 'at' } };
        const byDate = await worked(f, { ...spec, filter: { field: 'at', op: 'on_or_after', value: LATE } });
        const opened = await worked(f, spec, day);
        const late = ROWS.filter(({ at }) => at !== null && dayOf(at) >= LATE);
        // Once to filter every row, and once more for each that is kept.
        expect(byDate.times).toBe(READERS * (ROWS.length + late.length));
        // A day is made of its time named three times: to tell that there is one, its zone's offset, and itself.
        const one = late.filter(({ at }) => dayOf(at!) === LATE);
        expect(opened.times).toBeLessThanOrEqual(READERS * (3 * ROWS.length + 4 * one.length));
    });
});

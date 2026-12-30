/**
 * Figures by a date and time, on both engines, against the same worked out
 * here row by row: times in several forms, rows without one, and days in a
 * zone whose clocks change. On SQLite each row's time is worked out once,
 * after the filter, and nothing is stored on the way (`Dialect.once`).
 */
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import type { ExactGroup, FirstGroups } from '@socio/shared/dataset-query/spec';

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

it('works each row out once on SQLite, after the filter, and stores none of them', async () => {
    const f = await world('sqlite');
    const read = new DatabaseSync(f.space.datasetPath({ id: f.dataset.id, ownerUserId: 'u_ana' }), { readOnly: true });
    cleanup.unshift(() => read.close());
    const day: ExactGroup[] = [{ time: ['at'], bucket: 'day', value: LATE }];
    for (const { name, filter, exact } of [...FILTERS, { name: 'a day opened', filter: undefined, exact: day }].map(
        (one) => ({ exact: undefined, ...one }),
    )) {
        let sql = '';
        const spec = { ...QUERY, ...(filter ? { filter } : {}), time: { field: 'at' } };
        await f.runner.run(
            'u_ana',
            { spec: { source: { dataset: f.dataset.id, table: 'events' }, ...spec }, timeZone: ZONE },
            ...(['view', 'person', undefined, exact, undefined, undefined] as const),
            { onStatement: ({ steps }) => (sql = steps.map((step) => step.sql).join('\n')) },
        );
        const plan = read
            .prepare(`EXPLAIN QUERY PLAN ${sql}`)
            .all()
            .map(({ detail }) => String(detail));
        // It runs beside each of the two that read it, the total and the rows.
        expect(
            plan.filter((one) => one === 'CO-ROUTINE q2'),
            name,
        ).toHaveLength(2);
        expect(
            plan.filter((one) => /^MATERIALIZE q\d/.test(one)),
            name,
        ).toEqual([]);
        // The day comes after the filter, unless only the rows of one day are asked for.
        const step = (from: string, to: string) => sql.slice(sql.indexOf(`${from} AS`), sql.indexOf(`${to} AS`));
        expect(step('q2', 'q3').includes('_local_day'), name).toBe(!!exact);
    }
});

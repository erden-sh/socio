/**
 * A statement calls its columns what the table and the metric do, and is still
 * the same statement: awkward names give the answers plain ones give, on both engines.
 */
import { DatabaseSync } from 'node:sqlite';

import { DuckDBInstance } from '@duckdb/node-api';
import { expect, it, vi } from 'vitest';

import type { SpecResult } from '@socio/shared/dataset-query/result';

import { ColumnNames } from '../src/server/dataspace/query-spec/names.js';

import { specFixture, type SpecTable } from './helpers/spec-fixture.js';

const claimed = (...names: string[]) => {
    const all = new ColumnNames();
    return names.map((name) => all.claim(name));
};

it('keeps a name that can stand as it is, and makes any other one that can, each only once', () => {
    expect(claimed('is_test', 'Region', 'date', 'status')).toEqual(['is_test', 'Region', 'date', 'status']);
    expect(claimed('paid on', 'say "hi"; --', "Ada's", 'Año', '2025 total')).toEqual([
        'paid_on',
        'say_hi',
        'Ada_s',
        'Ano',
        'column_2025_total',
    ]);
    // Engines don't tell these apart, nor do the last two leave a letter.
    expect(claimed('Name', 'name', 'NAME', 'n a m e', '名前', 'имя')).toEqual([
        'Name',
        'name_1',
        'NAME_2',
        'n_a_m_e',
        'column_1',
        'column_2',
    ]);
    // Reserved by an engine, or the compiler's own.
    expect(claimed('order', 'Select', 'q0', 'c_t', 'k0', 't', 'value')).toEqual([
        'order_1',
        'Select_1',
        'q0_1',
        'c_t_1',
        'k0_1',
        't_1',
        'value_1',
    ]);
});

it('gives every keyword and function a name both engines read as the column', async () => {
    const instance = await DuckDBInstance.create(':memory:');
    const duck = await instance.connect();
    const lite = new DatabaseSync(':memory:');
    try {
        const listed = await duck.runAndReadAll(
            `SELECT keyword_name FROM duckdb_keywords() UNION SELECT function_name FROM duckdb_functions()`,
        );
        const own = lite
            .prepare('SELECT DISTINCT name FROM pragma_function_list')
            .all()
            .map(({ name }) => String(name));
        const more =
            'index indexed autoincrement raise isnull notnull current_date current_time current_timestamp commit';
        const words = [...listed.getRows().map(([word]) => String(word)), ...own, ...more.split(' ')];
        const wrong: string[] = [];
        for (const word of new Set(words)) {
            const [c] = claimed(word);
            const sql = `WITH q0 AS (SELECT t.v AS ${c} FROM (SELECT 7 AS v) AS t), q1 AS (SELECT *, CASE WHEN ${c} IS NOT NULL THEN ${c} + 1 END AS one_more FROM q0 WHERE (${c} >= 7 AND NOT ${c} IN (1, 2)))
                SELECT q1.${c}, ${c} AS v, sum(${c}) AS s, count(DISTINCT ${c}) AS n, max(one_more) AS m FROM q1 GROUP BY ${c} ORDER BY ${c} DESC`;
            const a = lite.prepare(sql).get() as Record<string, unknown>;
            const b = (await duck.runAndReadAll(sql)).getRows()[0]!;
            if (![Object.values(a), b].every((row) => String(row.map(Number)) === '7,7,7,1,8')) {
                wrong.push(word);
            }
        }
        expect(words.length).toBeGreaterThan(800);
        expect(wrong).toEqual([]);
    } finally {
        lite.close();
        duck.closeSync();
        instance.closeSync();
    }
}, 60_000);

/** The same rows under plain names and under names that are words of SQL, the compiler's, or made of another's. */
const PLAIN = ['pk', 'amount', 'kind', 'paid', 'place', 'labels', 'flag', 'seats'];
const AWKWARD = [
    ['order', 'Value', 'type', 'paid_on', 'paid_on_day', 'id', 'q0', 'PAID_ON_MS'],
    ['k0', 'sum', 'select', 'date', 'group', 'key', 'counted_on', 'date_local_day'],
    ['t', 'c_val0', 'All_Rows', 'x', 'current_date', 'value', 'user', 'count'],
];
const TYPES = ['INTEGER', 'INTEGER', 'TEXT', 'DATETIME', 'TEXT', 'JSON', 'BOOLEAN', 'REAL'] as const;
const ROWS = [
    [1, 100, 'charge', '2026-01-10T12:00:00Z', 'north', '["a","b"]', true, 1.5],
    [2, 250, 'refund', '2026-01-31T23:30:00-05:00', 'south', '["b"]', false, 2],
    [3, null, 'charge', '2026-02-03', null, '[]', false, null],
    [4, 75, 'Charge', '2026-03-01T00:00:00Z', 'north', null, null, 0.25],
];
const tableOf = (names: readonly string[]): SpecTable => ({
    name: 'payments',
    columns: names.map((name, i) => ({ name, type: TYPES[i]!, ...(i ? {} : { primaryKey: true }) })),
    rows: ROWS.map((row) => Object.fromEntries(row.map((value, i) => [names[i]!, value]))),
    settings: [
        { column: names[1]!, kind: 'currency', settings: { currency: 'USD', minorUnits: true } },
        {
            column: names[5]!,
            kind: 'multi_select',
            settings: { options: ['a', 'b'].map((id) => ({ id, label: id })) },
        },
    ] as never,
});
const specsOf = ([, amount, kind, paid, place, labels, flag, seats]: readonly string[]) => {
    const charges = { name: amount, op: 'sum', field: amount, where: { field: kind, op: 'is', value: 'charge' } };
    const measures = [
        charges,
        { name: 'how_many', op: 'count' },
        { name: seats, op: 'max', field: paid },
        { name: 'each', op: 'count_distinct', field: place },
        { name: 'rate', expr: { div: [amount, 'how_many'] } },
    ];
    const window = { between: ['2026-01-01', '2026-03-31'] };
    const time = { field: paid, bucket: 'month' };
    return [
        { measures, time, window, totals: true, timeZone: 'America/New_York', groupBy: [{ field: place }] },
        { measures: [charges, { name: 'so_far', running: { of: amount } }], time, window },
        { measures: [{ name: seats, op: 'avg', field: seats }], filter: { field: flag, op: 'is', value: false } },
        { measures: [charges], filter: { field: labels, op: 'has_any_of', value: ['b'] } },
        { measures: [{ name: 'n', op: 'count' }], filter: { field: labels, op: 'is_empty' } },
        { filter: { field: seats, op: 'gt', value: 0 }, sort: [{ field: paid, dir: 'desc' }] },
    ];
};

it.each(['sqlite', 'duckdb'] as const)(
    'answers the same whatever the columns are called (%s)',
    async (engine) => {
        const answers = async (names: readonly string[]) => {
            const f = await specFixture([tableOf(names)], { now: () => Date.UTC(2026, 2, 20) }, {}, { engine });
            try {
                const all: unknown[] = [];
                for (const spec of specsOf(names)) {
                    const { rows, totals } = (await f.run(spec)) as SpecResult;
                    // By place: the names are what differs.
                    all.push([rows.map(({ values }) => Object.values(values)), totals && Object.values(totals)]);
                }
                return all;
            } finally {
                f.close();
            }
        };
        const plain = await answers(PLAIN);
        expect(plain[0]).not.toEqual([[], null]);
        for (const names of AWKWARD) {
            expect(await answers(names), names.join(' ')).toEqual(plain);
        }
    },
    120_000,
);

/** The steps a statement names: `q0 AS (`, `c0(c_b, c_i) AS (`, `ranked AS MATERIALIZED (`. */
const stepsOf = (sql: string) =>
    [...sql.matchAll(/(?:^WITH (?:RECURSIVE )?|,\n)(\w+)(?:\([^)]*\))? AS (?:NOT )?(?:MATERIALIZED )?\(/g)].map(
        ([, name]) => name!,
    );

it.each(['sqlite', 'duckdb'] as const)(
    'reads a table called what one of the statement’s own steps is, on %s',
    async (engine) => {
        const specs = [
            ...specsOf(PLAIN).map((spec) => ({ spec, extra: {} })),
            // Rows by element, days compared with the days before, and the first groups with the rest as one.
            { spec: { measures: [{ name: 'n', op: 'count' }], groupBy: [{ field: 'tags', each: true }] }, extra: {} },
            {
                spec: {
                    measures: [{ name: 'n', op: 'count' }],
                    time: { field: 'paid' },
                    windows: ['ytd', 'previous_year'],
                },
                extra: {},
            },
            {
                spec: { measures: [{ name: 'n', op: 'count' }], groupBy: [{ field: 'place' }] },
                extra: { first: { rows: 1, others: true, sort: [{ field: 'n', dir: 'desc' }] } },
            },
        ] as Array<{ spec: Record<string, unknown>; extra: object }>;
        const options = { analyticalPerMinute: 100_000, now: () => Date.UTC(2026, 2, 20) };
        const { columns, rows, settings } = tableOf(PLAIN);
        const withTags = (name: string): SpecTable => ({
            ...{ name, settings },
            columns: [...columns, { name: 'tags', type: 'JSON' }],
            rows: rows.map((row) => ({ ...row, tags: row.labels })),
        });
        const plain = await specFixture([withTags('payments')], options, {}, { engine });
        const steps = new Set<string>();
        const answers: unknown[] = [];
        const drawn = ({ rows, totals }: SpecResult) => ({ rows, totals });
        try {
            const asked = vi.spyOn(plain.space, engine === 'sqlite' ? 'query' : 'specAnalyticsQuery');
            for (const { spec, extra } of specs) {
                answers.push(drawn(await plain.run(spec, extra)));
            }
            for (const [, , sql] of asked.mock.calls) {
                stepsOf(sql).forEach((step) => steps.add(step));
            }
        } finally {
            plain.close();
        }
        // Every kind there is, so that a new one is tried here too.
        expect([...steps]).toEqual(
            expect.arrayContaining(['q0', 'q1', 'q2', 'q3', 'qe', 'a0', 'm0', 'c0', 'f0', 'ranked', 'chosen', 'qo']),
        );
        const names = [...steps, 't', 'z', 'n', 'r'].map((name) => (name === 'q2' ? 'Q2' : name));
        const named = await specFixture(names.map(withTags), options, {}, { engine });
        try {
            for (const table of names) {
                const source = { dataset: named.dataset.id, table };
                for (const [i, { spec, extra }] of specs.entries()) {
                    expect(drawn(await named.run({ ...spec, source }, extra)), `${table}, ${i}`).toEqual(answers[i]);
                }
            }
        } finally {
            named.close();
        }
    },
    120_000,
);

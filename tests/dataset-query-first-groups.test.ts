/**
 * Only the first groups of a query (`CompileInput.first`), on both engines, against the same worked out here row by row: which
 * groups they are, and what the others come to from their own rows.
 */
import { afterEach, describe, expect, it } from 'vitest';

import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { FirstGroups } from '@socio/shared/dataset-query/spec';

import { specFixture } from './helpers/spec-fixture.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const fn of cleanup.splice(0)) {
        fn();
    }
});

interface Row {
    id: string;
    region: string | null;
    channel: string;
    buyer: number;
    amount: number | null;
    day: string;
}
/** The same rows each time: a small generator with a fixed seed. */
function rowsOf(count: number): Row[] {
    let seed = 7;
    const next = (below: number) => {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        return Math.floor((seed / 2_147_483_648) * below);
    };
    const regions = ['West', 'west', 'East', 'North', 'South', 'Élan', 'Zed', null];
    return Array.from({ length: count }, (_, i) => ({
        id: `r${i}`,
        region: regions[next(regions.length)]!,
        channel: ['shop', 'web', 'fair'][next(3)]!,
        buyer: next(12),
        amount: next(5) ? next(1000) : null,
        day: `2026-0${1 + next(2)}-${String(1 + next(28)).padStart(2, '0')}`,
    }));
}
const ROWS: Row[] = [
    ...rowsOf(240),
    // A group whose amounts nobody entered, one with rows in January alone, and two that tie.
    ...['2026-01-05', '2026-02-05'].map((day, i) => row(`blank${i}`, 'Blank', null, day)),
    row('past', 'Past', 5000, '2026-01-06'),
    row('tie1', 'Tie A', 77, '2026-02-06'),
    row('tie2', 'Tie B', 77, '2026-02-06'),
];
function row(id: string, region: string, amount: number | null, day: string): Row {
    return { id, region, channel: 'web', buyer: 99, amount, day };
}

const [JANUARY, FEBRUARY] = [
    { from: '2026-01-01', to: '2026-01-31' },
    { from: '2026-02-01', to: '2026-02-28' },
];
const MEASURES = [
    { name: 'sum', op: 'sum', field: 'amount' },
    { name: 'mean', op: 'avg', field: 'amount' },
    { name: 'buyers', op: 'count_distinct', field: 'buyer' },
    { name: 'each', expr: { div: ['sum', 'buyers'] } },
] as const;
type Figures = Record<'sum' | 'mean' | 'buyers' | 'each', number | null>;

function figures(rows: readonly Row[]): Figures {
    const amounts = rows.flatMap(({ amount }) => (amount === null ? [] : [amount]));
    const sum = amounts.length ? amounts.reduce((a, b) => a + b, 0) : null;
    const buyers = new Set(rows.map(({ buyer }) => buyer)).size;
    return { sum, mean: sum === null ? null : sum / amounts.length, buyers, each: sum === null ? null : sum / buyers };
}

/** What the query must answer: each row's splits (none for the others), then its figures. */
function expected(splits: ReadonlyArray<'region' | 'channel'>, first: FirstGroups) {
    const inside = (dates: { from: string; to: string }) => (r: Row) => r.day >= dates.from && r.day <= dates.to;
    const [shown, over] = [ROWS.filter(inside(FEBRUARY)), ROWS.filter(inside(first.over ?? FEBRUARY))];
    const near = first.beside ? [...over, ...ROWS.filter(inside(first.beside))] : over;
    const keyOf = (r: Row) => JSON.stringify(splits.map((name) => r[name]));
    const [by] = first.sort;
    const ranked = [...new Set(near.map(keyOf))]
        .map((key) => {
            const mine = over.filter((r) => keyOf(r) === key);
            return { key, at: JSON.parse(key) as Array<string | null>, rows: mine.length, is: figures(mine) };
        })
        .sort((a, b) => {
            if (!a.rows !== !b.rows) {
                return a.rows ? -1 : 1;
            }
            const [x, y] = [a, b].map(({ is }) => is[by!.field as keyof Figures]);
            if (x !== y) {
                return x === null ? 1 : y === null ? -1 : (x! - y!) * (by!.dir === 'desc' ? -1 : 1);
            }
            for (const [i, value] of a.at.entries()) {
                const other = b.at[i]!;
                if (value !== other) {
                    return value === null
                        ? 1
                        : other === null
                          ? -1
                          : Buffer.compare(Buffer.from(value), Buffer.from(other));
                }
            }
            return 0;
        })
        .map(({ key }) => key);
    const chosen = new Set(ranked.slice(0, first.rows));
    const rows = [...chosen].flatMap((key) => {
        const mine = shown.filter((r) => keyOf(r) === key);
        return mine.length ? [[key, figures(mine)] as const] : [];
    });
    const rest = shown.filter((r) => !chosen.has(keyOf(r)));
    return {
        rows: new Map([...rows, ...(first.others && rest.length ? [['others', figures(rest)] as const] : [])]),
        totals: figures(shown),
        of: ranked.length,
        limited: ranked.length > first.rows ? { groups: first.rows, of: ranked.length } : undefined,
    };
}
const shownOf = (result: SpecResult, splits: readonly string[]) =>
    new Map(
        result.rows.map(({ values, other }) => [
            other ? 'others' : JSON.stringify(splits.map((name) => values[name])),
            values as unknown as Figures,
        ]),
    );

describe.each(['sqlite', 'duckdb'] as const)('the first groups on %s', (engine) => {
    it('are those with the first figures, and the others are what their own rows make', async () => {
        const f = await specFixture(
            [
                {
                    name: 'payments',
                    columns: [
                        { name: 'id', type: 'TEXT' },
                        { name: 'region', type: 'TEXT' },
                        { name: 'channel', type: 'TEXT' },
                        { name: 'buyer', type: 'INTEGER' },
                        { name: 'amount', type: 'INTEGER' },
                        { name: 'day', type: 'TEXT' },
                    ],
                    rows: ROWS as unknown as Array<Record<string, unknown>>,
                    settings: [{ column: 'day', kind: 'date' }],
                },
            ],
            { analyticalPerMinute: 100_000 },
            {},
            { engine },
        );
        cleanup.push(f.close);
        const ask = (splits: readonly string[], first: FirstGroups, bucket?: 'week') =>
            f.run(
                {
                    groupBy: splits.map((field) => ({ field })),
                    measures: MEASURES.map((one) => ({ ...one })),
                    time: { field: 'day', ...(bucket ? { bucket } : {}) },
                    window: { between: [FEBRUARY.from, FEBRUARY.to] },
                    totals: true,
                    sort: [...first.sort],
                } as never,
                { first },
            );
        for (const splits of [['region'], ['region', 'channel']] as const) {
            for (const field of ['sum', 'mean', 'buyers', 'each']) {
                for (const dir of ['asc', 'desc'] as const) {
                    for (const [rows, others, dates] of [
                        [1, true, {}],
                        [4, false, {}],
                        [4, true, { beside: JANUARY }],
                        [3, true, { over: JANUARY, beside: FEBRUARY }],
                        [100, true, {}],
                    ] as const) {
                        const first: FirstGroups = { rows, others, sort: [{ field, dir }], ...dates };
                        const [result, want] = [await ask(splits, first), expected(splits, first)];
                        const said = JSON.stringify([splits, first]);
                        const got = shownOf(result, splits);
                        expect(result.engine).toBe(engine);
                        expect([...got.keys()].sort(), said).toEqual([...want.rows.keys()].sort());
                        expect(result.limited, said).toEqual(want.limited);
                        // Every date it read, those the groups are chosen by too.
                        const read = 'beside' in dates ? { from: JANUARY.from, to: FEBRUARY.to } : FEBRUARY;
                        expect(result.sourceRange, said).toEqual(read);
                        for (const [key, figure] of [...want.rows, ['total', want.totals] as const]) {
                            const mine = key === 'total' ? (result.totals as Figures) : got.get(key)!;
                            for (const [name, value] of Object.entries(figure)) {
                                const is = mine[name as keyof Figures];
                                expect(is === null, `${said} ${key} ${name}`).toBe(value === null);
                                expect(Number(is), `${said} ${key} ${name}`).toBeCloseTo(Number(value), 6);
                            }
                        }
                        // Asked for those very groups, it says the same of them.
                        const rowsOf = ({ rows, totals, limited }: SpecResult) => ({ rows, totals, limited });
                        const groups = result.rows
                            .filter((row) => !row.other)
                            .map(({ values }) => splits.map((name) => values[name] ?? null));
                        if (groups.length === Math.min(rows, want.of)) {
                            const chosen = { groups, of: want.of };
                            expect(rowsOf(await ask(splits, { ...first, chosen })), said).toEqual(rowsOf(result));
                        }
                        // The others are the last row, whatever the order.
                        expect(result.rows.findIndex(({ other }) => other)).toBe(
                            got.has('others') ? result.rows.length - 1 : -1,
                        );
                    }
                }
            }
        }
        // By step: the same groups in each, chosen by all the dates together.
        const first: FirstGroups = { rows: 2, others: true, sort: [{ field: 'sum', dir: 'desc' }] };
        const whole = shownOf(await ask(['region'], first), ['region']);
        const steps = await ask(['region'], first, 'week');
        const added = new Map<string, number>();
        for (const { values, other } of steps.rows) {
            const key = other ? 'others' : JSON.stringify([values.region]);
            added.set(key, (added.get(key) ?? 0) + Number(values.sum ?? 0));
        }
        expect(added).toEqual(new Map([...whole].map(([key, { sum }]) => [key, sum])));
        const bySplit = steps.subtotals!.region!.map(({ values, other }) => [
            other ? 'others' : JSON.stringify([values.region]),
            values.sum,
        ]);
        expect(new Map(bySplit as Array<[string, number]>)).toEqual(added);
    }, 120_000);

    it('puts a group last whose arithmetic makes a figure of amounts nobody entered, and refuses what has no rest', async () => {
        const f = await specFixture(
            [
                {
                    name: 'payments',
                    columns: [
                        { name: 'region', type: 'TEXT' },
                        { name: 'charge', type: 'INTEGER' },
                        { name: 'refund', type: 'INTEGER' },
                        { name: 'tags', type: 'JSON' },
                    ],
                    rows: [
                        { region: 'East', charge: 100, refund: 10, tags: ['a', 'b'] },
                        { region: 'Blank', charge: null, refund: 50, tags: ['a'] },
                    ],
                },
            ],
            { analyticalPerMinute: 100_000 },
            {},
            { engine },
        );
        cleanup.push(f.close);
        const measures = [
            { name: 'charges', op: 'sum', field: 'charge' },
            { name: 'refunds', op: 'sum', field: 'refund' },
            { name: 'rows', op: 'count' },
            { name: 'net', expr: { sub: ['charges', 'refunds'] } },
        ];
        const first: FirstGroups = { rows: 1, others: false, sort: [{ field: 'net', dir: 'asc' }] };
        const of = async (rows?: Record<string, string>) => {
            const figure = { zeroFilled: ['net'], ...(rows ? { rows } : {}) };
            const { rows: shown } = await f.run({ groupBy: [{ field: 'region' }], measures }, { first, figure });
            return shown.map(({ values }) => values.region);
        };
        // Its net would be -50, the least.
        expect(await of()).toEqual(['Blank']);
        expect(await of({ charges: 'rows', refunds: 'rows' })).toEqual(['East']);
        const several = f.run({ groupBy: [{ field: 'tags', each: true }], measures }, { first });
        await expect(several).rejects.toThrow('several values');
    }, 60_000);

    it.each(['ranked', 'Chosen', 'qo', 'ranked_step'])(
        'are those of a table called %s',
        async (name) => {
            const f = await specFixture(
                [
                    {
                        name,
                        columns: [
                            { name: 'ranked', type: 'TEXT' },
                            { name: 'chosen', type: 'INTEGER' },
                        ],
                        rows: [
                            { ranked: 'East', chosen: 1 },
                            { ranked: 'West', chosen: 5 },
                            { ranked: 'North', chosen: 3 },
                        ],
                    },
                ],
                { analyticalPerMinute: 100_000 },
                {},
                { engine },
            );
            cleanup.push(f.close);
            const first: FirstGroups = { rows: 1, others: true, sort: [{ field: 'qo', dir: 'desc' }] };
            const measures = [{ name: 'qo', op: 'sum', field: 'chosen' }];
            const { rows, limited } = await f.run({ groupBy: [{ field: 'ranked' }], measures }, { first });
            expect(rows.map(({ values, other }) => [values.ranked, values.qo, !!other])).toEqual([
                ['West', 5, false],
                [null, 4, true],
            ]);
            expect(limited).toEqual({ groups: 1, of: 3 });
        },
        60_000,
    );
});

it.each(['sqlite', 'duckdb'] as const)(
    'reads every group to choose from, past what an answer has, on %s',
    async (engine) => {
        const count = 4_000;
        const rows = Array.from({ length: count }, (_, i) => ({ region: `r${i}`, channel: `c${i}`, amount: i }));
        const columns = [
            { name: 'region', type: 'TEXT' as const },
            { name: 'channel', type: 'TEXT' as const },
            { name: 'amount', type: 'INTEGER' as const },
        ];
        const spec = {
            groupBy: [{ field: 'region' }, { field: 'channel' }],
            measures: [{ name: 'sum', op: 'sum', field: 'amount' }],
            totals: true,
        };
        const sum = (count * (count - 1)) / 2;
        // As they are, and far lower ones: neither is of a read that nobody gets whole.
        for (const caps of [{}, { queryMaxRows: 10, analyticsQueryMaxRows: 10 }]) {
            const f = await specFixture([{ name: 'sales', columns: [...columns], rows }], {}, caps, { engine });
            cleanup.push(f.close);
            // Its groups, each of the two splits' totals, and the whole's: 12,001 rows.
            const all = await f.run(spec, { first: { most: 5_000 } });
            expect([all.rows.length, all.truncated, all.totals]).toEqual([count, false, { sum }]);
            const few = await f.run(spec, { first: { most: 1_000 } });
            expect([few.rows.length < count, few.truncated]).toEqual([true, true]);
            // An answer to the same query keeps its own.
            expect((await f.run(spec)).truncated).toBe(true);
        }
    },
    60_000,
);

/**
 * A dashboard table row's detail narrowing (CB-452, `CompileInput.exact`):
 * rows whose grouping value equals the row's exactly, as an unbucketed
 * `groupBy` of the field computes it. Text keeps its case, integers past
 * 2^53 stay exact, and a datetime's day is read at the offset of that
 * day, not the window's.
 */
import { afterEach, expect, it } from 'vitest';

import { specFixture } from './helpers/spec-fixture.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const fn of cleanup.splice(0)) {
        fn();
    }
});

const NY = 'America/New_York';

async function events(rows: Array<Record<string, unknown>>) {
    const f = await specFixture([
        {
            name: 'events',
            columns: [
                { name: 'id', type: 'TEXT', primaryKey: true },
                { name: 'ref', type: 'INTEGER' },
                { name: 'kind', type: 'TEXT' },
                { name: 'paid_at', type: 'DATETIME' },
                { name: 'event_at', type: 'DATETIME' },
            ],
            rows,
        },
    ]);
    cleanup.push(f.close);
    return f;
}

const ids = (rows: Array<{ values: Record<string, unknown> }>) => rows.map((r) => r.values.id).sort();

it('keeps groups that differ only in case apart', async () => {
    const f = await events([{ id: 'a', kind: 'West' }, { id: 'b', kind: 'west' }, { id: 'c', kind: '' }, { id: 'd' }]);
    const spec = {};
    expect(ids((await f.run(spec, { exact: [{ field: 'kind', value: 'West' }] })).rows)).toEqual(['a']);
    expect(ids((await f.run(spec, { exact: [{ field: 'kind', value: 'west' }] })).rows)).toEqual(['b']);
    // Empty text groups with no value, as a grouping counts it.
    expect(ids((await f.run(spec, { exact: [{ field: 'kind', value: null }] })).rows)).toEqual(['c', 'd']);
});

it('narrows by an integer past 2^53 exactly, as the group answered it', async () => {
    const f = await events([
        { id: 'a', ref: '9007199254740992' },
        { id: 'b', ref: '9007199254740993' },
        { id: 'c', ref: '9007199254740994' },
    ]);
    const groups = await f.run({ groupBy: [{ field: 'ref' }], measures: [{ name: 'n', op: 'count' }] });
    const values = groups.rows.map((r) => r.values.ref);
    expect(values).toHaveLength(3);
    for (const value of values) {
        const narrowed = await f.run(
            { groupBy: [{ field: 'ref' }], measures: [{ name: 'n', op: 'count' }] },
            { exact: [{ field: 'ref', value: value as string | number }] },
        );
        expect(narrowed.rows.map((r) => [r.values.ref, r.values.n])).toEqual([[value, 1]]);
    }
});

it('reads a datetime’s day at that day’s offset, whatever window the spec filters to', async () => {
    const f = await events([
        // 00:30 in New York in summer (UTC-4): July 1 and July 2 there.
        { id: 'a', paid_at: '2026-01-10T12:00:00Z', event_at: '2026-07-01T04:30:00Z' },
        { id: 'b', paid_at: '2026-01-11T12:00:00Z', event_at: '2026-07-02T04:30:00Z' },
    ]);
    // The window is January's (winter, UTC-5); the days narrowed to are July's (summer, UTC-4).
    const spec = {
        time: { field: 'paid_at' },
        window: { between: ['2026-01-01', '2026-01-31'] },
        groupBy: [{ field: 'id' }],
        measures: [{ name: 'n', op: 'count' }],
    };
    const day = (value: string) => f.run(spec, { timeZone: NY, exact: [{ field: 'event_at', value }] });
    expect(ids((await day('2026-07-01')).rows)).toEqual(['a']);
    expect(ids((await day('2026-07-02')).rows)).toEqual(['b']);
});

it('narrows by an integer past 2^53 exactly in an analytical table, through a HUGEINT cast', async () => {
    const f = await specFixture(
        [
            {
                name: 'events',
                columns: [
                    { name: 'id', type: 'TEXT', primaryKey: true },
                    { name: 'ref', type: 'INTEGER' },
                ],
                rows: [
                    { id: 'a', ref: '9007199254740992' },
                    { id: 'b', ref: '9007199254740993' },
                    { id: 'c', ref: '9007199254740994' },
                    { id: 'd', ref: 7 },
                ],
            },
        ],
        {},
        {},
        { engine: 'duckdb' },
    );
    cleanup.push(f.close);
    const spec = { groupBy: [{ field: 'ref' }], measures: [{ name: 'n', op: 'count' }] };
    const groups = await f.run(spec);
    expect(groups.engine).toBe('duckdb');
    const values = groups.rows.map((r) => r.values.ref);
    // Past 2^53 a group answers its value as text, which a number would round.
    expect(values).toEqual(expect.arrayContaining(['9007199254740992', '9007199254740993', '9007199254740994', 7]));
    for (const value of values) {
        const narrowed = await f.run(spec, { exact: [{ field: 'ref', value: value as string | number }] });
        expect(narrowed.rows.map((r) => [r.values.ref, r.values.n])).toEqual([[value, 1]]);
    }
    // The rows themselves, unaggregated: only the one row of the middle value.
    expect(ids((await f.run({}, { exact: [{ field: 'ref', value: '9007199254740993' }] })).rows)).toEqual(['b']);
});

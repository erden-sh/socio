/**
 * Dataset views (CB-451, build step 8) name rows as stamps and changes do:
 * key values in key order, and a row whose key holds a NULL (SQLite lets
 * rows share one) by its rowid, so keyset pages neither skip nor repeat
 * rows. A grouped table's group counts are all of them, or none.
 */
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it } from 'vitest';

import type { ViewRow } from '@socio/shared/dataset-views/contract';
import { isStamp } from '@socio/shared/dataset-views/schema';

import { syncStamps } from '../src/server/dataspace/stamps.js';

import { specFixture } from './helpers/spec-fixture.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const fn of cleanup.splice(0)) {
        fn();
    }
});

async function fixture(columns: Parameters<typeof specFixture>[0][0]['columns'], rows: Array<Record<string, unknown>>) {
    const f = await specFixture([{ name: 't', columns, rows }]);
    cleanup.push(f.close);
    const space = f.space as unknown as { datasetPath(row: unknown): string; row(id: string): unknown };
    const file = () => space.datasetPath(space.row(f.dataset.id));
    /** Every row of a view, `limit` at a time, following each page's `next`. */
    const read = async (viewId: string, limit: number) => {
        const out: ViewRow[] = [];
        let cursor: string | undefined;
        for (let i = 0; i < 50; i++) {
            const body = { schema: 1, limit, ...(cursor ? { cursor } : {}) };
            const page = await f.space.tableViews.rows('u_ana', f.dataset.id, 't', viewId, body, 'UTC');
            out.push(...page.rows);
            if (!page.next) {
                return out;
            }
            cursor = page.next;
        }
        throw new Error('Too many pages.');
    };
    return { ...f, file, read };
}

it('pages a table whose key holds NULLs without skipping a row, naming those rows by rowid', async () => {
    const f = await fixture(
        [
            { name: 'id', type: 'TEXT', primaryKey: true },
            { name: 'name', type: 'TEXT' },
        ],
        [{ id: 'z', name: 'three' }],
    );
    // SQLite lets a TEXT key be NULL, twice.
    const db = new DatabaseSync(f.file());
    db.exec(`INSERT INTO t (id, name) VALUES (NULL, 'one'), (NULL, 'two')`);
    db.close();
    const rows = await f.read('default', 1);
    expect(rows.map((r) => r.values.name)).toEqual(['one', 'two', 'three']);
    const keys = rows.map((r) => r.key);
    expect(new Set(keys).size).toBe(3);
    expect(keys.slice(0, 2).every((k) => k.startsWith('r:'))).toBe(true);
    expect(keys[2]).toBe('"z"');
    // Those rows have no stamp to compare: the client reads them whole.
    expect(rows.map((r) => r.stamp === null)).toEqual([true, true, false]);
    // A lookup by those keys finds each row.
    const lookup = await f.space.tableViews.lookup('u_ana', f.dataset.id, 't', { schema: 1, keys });
    expect(lookup.rows.map((r) => [r.key, r.values.name])).toEqual([
        [keys[0], 'one'],
        [keys[1], 'two'],
        ['"z"', 'three'],
    ]);
});

it('orders a composite key as the table declares it, as stamps and changes do', async () => {
    const f = await fixture([{ name: 'seed', type: 'TEXT', primaryKey: true }], []);
    const db = new DatabaseSync(f.file());
    db.exec(`CREATE TABLE t2 (a TEXT, b TEXT, n INTEGER, PRIMARY KEY (b, a))`);
    // Made behind the data space's back (as an imported file would be): its stamps, as the engine gives them.
    syncStamps(db, 't2');
    db.close();
    const since = (await f.space.tableViews.rows('u_ana', f.dataset.id, 't', 'default', { schema: 1 }, 'UTC'))
        .datasetToken;
    await f.space.write(f.socio, f.dataset.id, {
        op: 'insert',
        table: 't2',
        rows: [
            { a: 'first', b: 'second', n: 1 },
            { a: 'alpha', b: 'beta', n: 2 },
        ],
    });
    const page = await f.space.tableViews.rows('u_ana', f.dataset.id, 't2', 'default', { schema: 1 }, 'UTC');
    expect(page.rows.map((r) => r.key)).toEqual(['["beta","alpha"]', '["second","first"]']);
    expect(page.rows.every((r) => isStamp(r.stamp))).toBe(true);
    const changes = f.space.changesFor('u_ana', f.dataset.id, 't2', since);
    expect(changes.upserts.map((r) => r.key).sort()).toEqual(['["beta","alpha"]', '["second","first"]']);
    const lookup = await f.space.tableViews.lookup('u_ana', f.dataset.id, 't2', {
        schema: 1,
        keys: ['["second","first"]'],
    });
    expect(lookup.rows).toEqual([
        { key: '["second","first"]', stamp: page.rows[1]!.stamp, values: { a: 'first', b: 'second', n: 1 } },
    ]);
});

it('leaves out group counts it can’t give in full', async () => {
    const rows = Array.from({ length: 501 }, (_, i) => ({ id: `r${String(i).padStart(3, '0')}`, kind: `k${i}` }));
    const f = await fixture(
        [
            { name: 'id', type: 'TEXT', primaryKey: true },
            { name: 'kind', type: 'TEXT' },
        ],
        rows,
    );
    const made = f.space.tableViews.create('u_ana', f.dataset.id, 't', {
        schema: 1,
        definition: {
            schema: 1,
            dataset: f.dataset.id,
            table: 't',
            name: 'By kind',
            layout: 'table',
            query: { groupBy: [{ field: 'kind' }] },
            fields: [{ field: 'id' }, { field: 'kind' }],
            options: {},
            visibility: 'personal',
        },
    });
    const page = await f.space.tableViews.rows('u_ana', f.dataset.id, 't', made.view.id, { schema: 1 }, 'UTC');
    expect(page.groups).toBeUndefined();
    expect(page.rows[0]!.group).toBe('k0');
});

it('names an unkeyed table’s rows by the rowid alias its columns leave free', async () => {
    const f = await fixture([{ name: 'seed', type: 'TEXT', primaryKey: true }], []);
    const db = new DatabaseSync(f.file());
    db.exec(
        `CREATE TABLE t3 (rowid TEXT, name TEXT); INSERT INTO t3 VALUES ('x', 'one'), ('y', 'two'), ('z', 'three')`,
    );
    db.exec(`CREATE TABLE t4 (rowid TEXT, _rowid_ TEXT, oid TEXT); INSERT INTO t4 VALUES ('a', 'b', 'c')`);
    db.close();
    const rows: ViewRow[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
        const body = { schema: 1, limit: 1, ...(cursor ? { cursor } : {}) };
        const page = await f.space.tableViews.rows('u_ana', f.dataset.id, 't3', 'default', body, 'UTC');
        rows.push(...page.rows);
        if (!page.next) {
            break;
        }
        cursor = page.next;
    }
    expect(rows.map((r) => [r.key, r.values.rowid, r.values.name])).toEqual([
        ['r:1', 'x', 'one'],
        ['r:2', 'y', 'two'],
        ['r:3', 'z', 'three'],
    ]);
    const lookup = await f.space.tableViews.lookup('u_ana', f.dataset.id, 't3', { schema: 1, keys: ['r:2'] });
    expect(lookup.rows.map((r) => r.values.name)).toEqual(['two']);
    // Every alias taken by a column: refused, not misread.
    await expect(
        f.space.tableViews.rows('u_ana', f.dataset.id, 't4', 'default', { schema: 1 }, 'UTC'),
    ).rejects.toMatchObject({ status: 400, code: 'dataspace.view_no_rowid' });
    await expect(
        f.space.tableViews.lookup('u_ana', f.dataset.id, 't4', { schema: 1, keys: ['r:1'] }),
    ).rejects.toMatchObject({ status: 400, code: 'dataspace.view_no_rowid' });
});

it('makes a cursor stale when the table changes under the view', async () => {
    const f = await fixture(
        [
            { name: 'id', type: 'TEXT', primaryKey: true },
            { name: 'kind', type: 'TEXT' },
        ],
        [
            { id: 'a', kind: 'x' },
            { id: 'b', kind: 'y' },
            { id: 'c', kind: 'x' },
        ],
    );
    const view = (name: string, query: Record<string, unknown>) =>
        f.space.tableViews.create('u_ana', f.dataset.id, 't', {
            schema: 1,
            definition: {
                schema: 1,
                dataset: f.dataset.id,
                table: 't',
                name,
                layout: 'table',
                query,
                fields: [{ field: 'id' }],
                options: {},
                visibility: 'personal',
            },
        }).view.id;
    const filtered = view('Filtered', { filter: { field: 'kind', op: 'is', value: 'x' } });
    const sorted = view('Sorted', { sort: [{ field: 'kind', dir: 'asc' }] });
    const first = async (id: string) =>
        (await f.space.tableViews.rows('u_ana', f.dataset.id, 't', id, { schema: 1, limit: 1 }, 'UTC')).next!;
    const cursors = { filtered: await first(filtered), sorted: await first(sorted) };
    // The table made again without the filtered and sorted column.
    const db = new DatabaseSync(f.file());
    db.exec(`DROP TABLE t; CREATE TABLE t (id TEXT PRIMARY KEY); INSERT INTO t VALUES ('a'), ('b'), ('c')`);
    syncStamps(db, 't');
    db.close();
    for (const [id, cursor] of [
        [filtered, cursors.filtered],
        [sorted, cursors.sorted],
    ] as const) {
        await expect(
            f.space.tableViews.rows('u_ana', f.dataset.id, 't', id, { schema: 1, limit: 1, cursor }, 'UTC'),
        ).rejects.toMatchObject({ status: 409, body: { code: 'cursor_stale' } });
        // From the top, the view opens without the part that no longer fits.
        const fresh = await f.space.tableViews.rows('u_ana', f.dataset.id, 't', id, { schema: 1 }, 'UTC');
        expect(fresh.rows.map((r) => r.key)).toEqual(['"a"', '"b"', '"c"']);
    }
});

it('keeps a read’s first token across its pages, so a write between them is in the changes', async () => {
    const f = await fixture(
        [
            { name: 'id', type: 'TEXT', primaryKey: true },
            { name: 'n', type: 'INTEGER' },
        ],
        [
            { id: 'a', n: 1 },
            { id: 'b', n: 2 },
        ],
    );
    const first = await f.space.tableViews.rows('u_ana', f.dataset.id, 't', 'default', { schema: 1, limit: 1 }, 'UTC');
    // Written before the page boundary: no page of this read holds it.
    await f.space.write(f.socio, f.dataset.id, { op: 'insert', table: 't', rows: [{ id: '0', n: 0 }] });
    const second = await f.space.tableViews.rows(
        'u_ana',
        f.dataset.id,
        't',
        'default',
        { schema: 1, limit: 1, cursor: first.next! },
        'UTC',
    );
    expect([first.rows[0]!.key, second.rows[0]!.key]).toEqual(['"a"', '"b"']);
    expect(second.datasetToken).toBe(first.datasetToken);
    const changes = f.space.changesFor('u_ana', f.dataset.id, 't', second.datasetToken);
    expect(changes.upserts.map((r) => r.key)).toEqual(['"0"']);
});

it('totals more columns than one spec measures, names rows with keys too long by rowid, and groups only grouped rows', async () => {
    const numbers = Array.from({ length: 21 }, (_, i) => `n${i}`);
    const long = 'k'.repeat(2_100);
    const f = await fixture(
        [
            { name: 'id', type: 'TEXT', primaryKey: true },
            ...numbers.map((name) => ({ name, type: 'INTEGER' as const })),
        ],
        [
            { id: 'a', ...Object.fromEntries(numbers.map((n, i) => [n, i])) },
            { id: long, ...Object.fromEntries(numbers.map((n) => [n, 1])) },
        ],
    );
    const made = f.space.tableViews.create('u_ana', f.dataset.id, 't', {
        schema: 1,
        definition: {
            schema: 1,
            dataset: f.dataset.id,
            table: 't',
            name: 'Totals',
            layout: 'table',
            query: {
                segments: {
                    name: 'size',
                    rules: [{ label: 'Big', when: { field: 'n1', op: 'gte', value: 2 } }],
                    other: 'Small',
                },
            },
            fields: [{ field: 'id' }, ...numbers.map((field) => ({ field }))],
            options: {},
            visibility: 'personal',
            totals: Object.fromEntries(numbers.map((n) => [n, 'sum'])),
        },
    });
    const page = await f.space.tableViews.rows('u_ana', f.dataset.id, 't', made.view.id, { schema: 1 }, 'UTC');
    expect(page.totals).toEqual(Object.fromEntries(numbers.map((n, i) => [n, i + 1])));
    // A segment shown as a column is no grouping.
    expect(page.groups).toBeUndefined();
    expect(page.rows.every((r) => r.group === undefined)).toBe(true);
    // The long key goes by its rowid, which a lookup reads back.
    const keys = page.rows.map((r) => r.key);
    expect(keys[0]).toBe('"a"');
    expect(keys[1]).toMatch(/^r:\d+$/);
    expect(page.rows[1]!.values.id).toBe(long);
    const lookup = await f.space.tableViews.lookup('u_ana', f.dataset.id, 't', { schema: 1, keys: [keys[1]] });
    expect(lookup.rows.map((r) => [r.key, r.values.id])).toEqual([[keys[1], long]]);
});

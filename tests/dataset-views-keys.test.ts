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

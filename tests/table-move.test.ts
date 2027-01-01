import { existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DatasetDoors } from '../src/server/dataspace/doors.js';
import { DatasetEngine } from '../src/server/dataspace/engine.js';
import { finishHeldMove, holdMove } from '../src/server/dataspace/moves.js';
import { QueryRunner } from '../src/server/dataspace/query-runner.js';
import { finishMove, holdSource, SourceKeepsChanging } from '../src/server/dataspace/table-move.js';
import { enterWal } from '../src/server/dataspace/wal.js';

const cleanup: Array<() => unknown> = [];
afterEach(() => {
    for (const work of cleanup.splice(0).reverse()) {
        work();
    }
});

const MB = 1024 * 1024;
/** Everything that names a table, and all rows, to the letter. */
function everything(path: string) {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
        const schema = db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').all();
        const tables = schema.filter(({ type, sql }) => type === 'table' && sql).map(({ name }) => String(name));
        const rows = tables.map((name) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]);
        return JSON.stringify([schema, rows, db.prepare('PRAGMA integrity_check').all()]);
    } finally {
        db.close();
    }
}
const names = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
        return db
            .prepare(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '~_%' ESCAPE '~' ORDER BY name",
            )
            .all()
            .map(({ name }) => String(name));
    } finally {
        db.close();
    }
};

describe.each(['delete', 'wal'] as const)('tables leaving a dataset in %s mode', (mode) => {
    /** `orders` with an index, history, stamps, a view, a trigger, a check rule and another table that refers to it. */
    function world() {
        const dir = mkdtempSync(join(tmpdir(), 'cb-move-'));
        cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
        const runner = new QueryRunner();
        cleanup.push(() => runner.close());
        const engine = new DatasetEngine(runner, undefined, () => mode);
        cleanup.push(() => engine.stop());
        const source = join(dir, 'source.sqlite');
        engine.create(source);
        const id = { name: 'id', type: 'TEXT' as const, primaryKey: true };
        engine.createTable(source, { table: 'orders', columns: [id, { name: 'amount', type: 'INTEGER' }] }, MB);
        engine.createTable(source, { table: 'people', columns: [id] }, MB);
        engine.createIndex(source, 'orders', { name: 'by_amount', columns: ['amount'] }, MB);
        const insert = (key: string, amount = 1) =>
            engine.insert(source, 'orders', [{ id: key, amount }], MB, ['id'], { writer: 'alice' });
        insert('a', 5);
        insert('a', 7);
        const db = new DatabaseSync(source);
        // As the engine switched it, at its first write.
        expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: mode });
        db.exec(`
            CREATE TABLE checked (n INTEGER CHECK (checked.n > 0));
            INSERT INTO checked VALUES (1);
            CREATE TABLE lines (id TEXT REFERENCES orders(id), n INTEGER);
            INSERT INTO lines VALUES ('a', 1);
            CREATE VIEW large AS SELECT * FROM orders WHERE amount > 6;
            CREATE TRIGGER count_orders AFTER INSERT ON orders BEGIN INSERT INTO people VALUES (new.id); END;`);
        db.close();
        const target = join(dir, 'target.sqlite');
        const { held } = engine;
        const hold = (moving = ['orders', 'checked']) =>
            holdMove({ datasetId: 'd1', source, target, moving, durable: [dir, join(dir, 'none')] }, held);
        return { dir, engine, source, target, held, hold, insert };
    }

    it('are read there until the new dataset is saved, and then are in that one alone', async () => {
        const f = world();
        const before = everything(f.source);
        const move = await f.hold();
        // Held, and nobody notices: not a character differs.
        expect(everything(f.source)).toBe(before);
        expect(f.engine.rows(f.source, 'orders', 0, 5).rows).toEqual([['a', 7]]);
        expect(f.held.has(f.source)).toBe(true);
        // Nobody writes to it: not here, and not from a process of the server's.
        expect(() => f.insert('b')).toThrow('in use right now');
        const sql = "INSERT INTO orders (id, amount) VALUES ('b', 1)";
        const options = { writer: 'alice', allowDelete: false, timeoutMs: 5_000 };
        await expect(f.engine.batch(f.source, [[{ sql, params: [] }]], MB, options)).rejects.toThrow(
            'in use right now',
        );
        expect(await move.commit()).toBe('done');
        expect(f.held.has(f.source)).toBe(false);
        expect(names(f.source)).toEqual(['lines', 'people']);
        expect(names(f.target)).toEqual(['checked', 'orders']);
        expect(f.engine.rows(f.target, 'orders', 0, 5).rows).toEqual([['a', 7]]);
        const moved = f.engine.tables(f.target).find(({ name }) => name === 'orders')!;
        expect(moved.indexes).toEqual([{ name: 'by_amount', columns: ['amount'], unique: false }]);
        // Its history went along, and both go on being written.
        const target = new DatabaseSync(f.target, { readOnly: true });
        expect(target.prepare('SELECT count(*) AS n FROM _history_orders').get()).toEqual({ n: 1 });
        target.close();
        f.engine.insert(f.source, 'people', [{ id: 'p' }], MB, ['id']);
        expect(() => f.insert('b')).toThrow(/No table/);
    });

    it.each(['undone', 'killed'])('stay to the letter when the move is %s', async (how) => {
        const f = world();
        const before = everything(f.source);
        const move = await f.hold();
        await (how === 'undone' ? move.undo() : killed(f.source));
        await vi.waitFor(() => expect(move.holds()).toBe(false), 5_000);
        expect(everything(f.source)).toBe(before);
        expect(f.held.has(f.source)).toBe(false);
        if (how === 'killed') {
            expect(await move.commit()).toBe('busy');
        }
        f.insert('b');
        expect(f.engine.rows(f.source, 'orders', 0, 5).rows).toHaveLength(2);
    });

    it('are copied again when the dataset was written meanwhile, and refused when it always is', async () => {
        const f = world();
        let writes = 1;
        const write = async () => {
            if (writes-- > 0) {
                f.insert(`w${writes}`);
            }
        };
        const source = await holdSource({ source: f.source, target: f.target, moving: ['orders'] }, write);
        expect(source.commit()).toBe('done');
        // The write that came in between is in the copy.
        expect(f.engine.rows(f.target, 'orders', 0, 5).rows).toHaveLength(2);

        const busy = world();
        writes = 9;
        const always = () => Promise.resolve(void busy.insert(`w${writes--}`));
        const kept = holdSource({ source: busy.source, target: busy.target, moving: ['orders'] }, always);
        await expect(kept).rejects.toThrow(SourceKeepsChanging);
        expect(names(busy.source)).toContain('orders');
        // Nor is a table moved that another move has taken.
        const late = holdSource({ source: f.source, target: f.target, moving: ['orders'] });
        await expect(late).rejects.toThrow(SourceKeepsChanging);
    });

    it('are copied again when a write switches the journal meanwhile', async () => {
        const f = world();
        let times = 0;
        const move = await holdSource({ source: f.source, target: f.target, moving: ['orders'] }, async () => {
            if (!times++) {
                const db = new DatabaseSync(f.source);
                // Out of WAL it can't while the move is in the file: then it stays as it is.
                if (mode === 'wal') {
                    expect(() => db.exec('PRAGMA journal_mode=DELETE')).toThrow('locked');
                } else {
                    expect(enterWal(db, f.source)).toBe('wal');
                }
                db.exec('UPDATE orders SET amount=9');
                db.close();
            }
        });
        expect([times, move.commit()]).toEqual([2, 'done']);
        expect(f.engine.rows(f.target, 'orders', 0, 5).rows).toEqual([['a', 9]]);
        expect(names(f.source)).not.toContain('orders');
    });

    it('leave alone, and those that refer to them too, with every row', async () => {
        for (const [moving, left] of [
            [['orders'], ['checked', 'lines', 'people']],
            [['lines'], ['checked', 'orders', 'people']],
        ] as const) {
            const f = world();
            const move = await f.hold([...moving]);
            expect(await move.commit()).toBe('done');
            expect([names(f.source), names(f.target)]).toEqual([left, moving]);
            const all = [f.source, f.target].flatMap((path) => f.engine.tables(path));
            expect(all.map(({ name, rowCount }) => [name, rowCount]).sort()).toEqual([
                ['checked', 1],
                ['lines', 1],
                ['orders', 1],
                ['people', 0],
            ]);
        }
    });

    it('are gone for good when somebody else finished the move meanwhile', async () => {
        const f = world();
        const move = await holdSource({ source: f.source, target: f.target, moving: ['orders'] });
        // Its reader makes it let go of the source, and a server that starts finishes it.
        const reader = new DatabaseSync(f.source, { readOnly: true });
        reader.exec('BEGIN; SELECT * FROM orders');
        const first = move.commit();
        reader.close();
        if (first === 'busy') {
            expect(finishMove(f.source, ['orders'], move.mark!)).toBe('done');
            expect(move.commit()).toBe('done');
        }
        expect(first).toBe(mode === 'wal' ? 'done' : 'busy');
        expect(names(f.source)).not.toContain('orders');
    });

    it('let go of the source in time, whatever the process is doing', async () => {
        const f = world();
        const files = { datasetId: 'd1', source: f.source, target: f.target, moving: ['orders'], durable: [] };
        // While it waits for somebody's write.
        const writer = new DatabaseSync(f.source);
        writer.exec('BEGIN IMMEDIATE');
        const waiting = holdMove(files, f.held, { heldMs: 2_000 });
        await expect(waiting).rejects.toThrow('The tables could not be moved');
        expect(f.held.has(f.source)).toBe(false);
        writer.exec('ROLLBACK');
        writer.close();
        // While the door is shut: it gets no hold once that opens.
        const doors = new DatasetDoors();
        const alone = doors.alone(f.source, () => new Promise(() => {}));
        await expect(holdMove(files, doors, { heldMs: 100 })).rejects.toThrow('The tables could not be moved');
        await alone;
        expect(doors.has(f.source)).toBe(false);
        // While nobody says how the promotion went.
        const silent = await holdMove(files, f.held, { heldMs: 2_000 });
        await vi.waitFor(() => expect([silent.holds(), f.held.has(f.source)]).toEqual([false, false]), 5_000);
        expect(names(f.source)).toContain('orders');
        // While it waits for a reader to commit, which only a rollback journal makes it do.
        if (mode === 'delete') {
            const move = await holdMove(files, f.held, { heldMs: 3_000 });
            const reader = new DatabaseSync(f.source, { readOnly: true });
            reader.exec('BEGIN; SELECT * FROM orders');
            expect(await move.commit()).toBe('busy');
            expect(f.held.has(f.source)).toBe(false);
            reader.close();
            expect(names(f.source)).toContain('orders');
        }
    }, 30_000);

    it('are taken out later beside a long read too, and let new readers in meanwhile', async () => {
        const f = world();
        const { mark } = await f.hold(['orders']);
        await killed(f.source);
        const reader = new DatabaseSync(f.source, { readOnly: true });
        reader.exec('BEGIN; SELECT * FROM orders');
        const task = { datasetId: 'd1', source: f.source, moving: ['orders'], mark, durable: [] };
        const over = finishHeldMove(task, f.held);
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        const other = new DatabaseSync(f.source, { readOnly: true });
        other.exec('PRAGMA busy_timeout=1000');
        expect(other.prepare('SELECT count(*) AS n FROM people').get()).toEqual({ n: 0 });
        other.close();
        await new Promise((resolve) => setTimeout(resolve, 4_000));
        reader.close();
        expect(await over).toBe('done');
        expect(names(f.source)).not.toContain('orders');
    }, 30_000);

    it('leave analytical tables where they are, and those can’t be moved', async () => {
        const f = world();
        f.engine.createAnalyticalTable(f.source, {
            table: 'events',
            kind: 'analytical',
            columns: [{ name: 'day', type: 'DATE', notNull: true }],
            partitionBy: { column: 'day', grain: 'day' },
        });
        const move = await f.hold(['orders']);
        expect(await move.commit()).toBe('done');
        const analytical = [f.source, f.target].map((path) => f.engine.analyticalTables(path).map(({ name }) => name));
        expect(analytical).toEqual([['events'], []]);
        const db = new DatabaseSync(f.target, { readOnly: true });
        expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%olap%'").all()).toEqual([]);
        db.close();
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        await expect(f.hold(['events'])).rejects.toThrow('The tables could not be moved');
        expect(log.mock.calls.flat().join()).toContain('analytical table');
        log.mockRestore();
        expect(f.held.has(f.source)).toBe(false);
    });

    it('leave once a reader that was there is done', async () => {
        const f = world();
        const move = await f.hold();
        const reader = new DatabaseSync(f.source, { readOnly: true });
        reader.exec('BEGIN');
        expect(reader.prepare('SELECT count(*) AS n FROM orders').get()).toEqual({ n: 1 });
        const over = move.commit();
        await new Promise((resolve) => setTimeout(resolve, 6_000));
        expect(reader.prepare('SELECT count(*) AS n FROM orders').get()).toEqual({ n: 1 });
        reader.exec('COMMIT');
        reader.close();
        expect(await over).toBe('done');
        expect(names(f.source)).not.toContain('orders');
    }, 30_000);

    it('are taken out after a stop between the two commits, unless the source was written since', async () => {
        const f = world();
        const move = await f.hold();
        await killed(f.source);
        await vi.waitFor(() => expect(f.held.has(f.source)).toBe(false));
        const finish = () =>
            finishHeldMove(
                { datasetId: 'd1', source: f.source, moving: ['orders'], mark: move.mark, durable: [] },
                f.held,
            );
        f.insert('later');
        const before = everything(f.source);
        expect(await finish()).toBe('changed');
        expect(everything(f.source)).toBe(before);

        const again = world();
        const { mark } = await again.hold();
        await killed(again.source);
        const task = { datasetId: 'd1', source: again.source, moving: ['orders'], mark, durable: [again.dir] };
        // Nobody can say it didn't change.
        expect(await finishHeldMove({ ...task, mark: null }, again.held)).toBe('changed');
        expect(await finishHeldMove(task, again.held)).toBe('done');
        expect(names(again.source)).toEqual(['checked', 'lines', 'people']);
        // And a second time, when the stop came after it.
        expect(await finishHeldMove(task, again.held)).toBe('done');
        expect(existsSync(again.target)).toBe(true);
    });
});

/** Kills the process of a move, as a crash would: the child of this one that has the file open. */
async function killed(source: string) {
    const files = (pid: string) => {
        try {
            const parent = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')[1];
            const open = () => readdirSync(`/proc/${pid}/fd`).map((fd) => readlinkSync(`/proc/${pid}/fd/${fd}`));
            return Number(parent) === process.pid ? open() : [];
        } catch {
            // It ended meanwhile.
            return [];
        }
    };
    const pids = readdirSync('/proc').filter((name) => /^\d+$/.test(name) && files(name).includes(source));
    expect(pids).toHaveLength(1);
    process.kill(Number(pids[0]), 'SIGKILL');
    // Its locks go with it.
    await vi.waitFor(() => expect(files(pids[0]!)).toEqual([]), 5_000);
}

it('lets go of everything when its process can’t even start or copy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-move-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const held = new DatasetDoors();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const task = { datasetId: 'd1', source: join(dir, 'a.sqlite'), target: join(dir, 'b.sqlite') };
    for (const options of [{ entry: join(dir, 'none.js') }, {}]) {
        const move = holdMove({ ...task, moving: ['a'], durable: [] }, held, options);
        await expect(move).rejects.toThrow('The tables could not be moved');
        expect(held.has(task.source)).toBe(false);
    }
    // A source that is gone stays gone.
    expect(readdirSync(dir)).toEqual([]);
    log.mockRestore();
});

import { spawn } from 'node:child_process';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { text } from 'node:stream/consumers';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { AskedExports } from '../src/server/dataspace/asked-exports.js';
import { copyDataset, makeExport, NoSpace } from '../src/server/dataspace/dataset-copy.js';
import { DatasetExports, type ExportsOptions } from '../src/server/dataspace/exports.js';

import { exported } from './support/exported.js';

const cleanup: Array<() => unknown> = [];
afterEach(() => {
    for (const work of cleanup.splice(0).reverse()) {
        work();
    }
});
function folder() {
    const dir = mkdtempSync(join(tmpdir(), 'cb-exports-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}
function dataset(dir: string, mode: 'DELETE' | 'WAL') {
    const path = join(dir, 'data.sqlite');
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA journal_mode=${mode}; CREATE TABLE orders (id INTEGER PRIMARY KEY, who TEXT)`);
    db.exec("INSERT INTO orders VALUES (1, 'Ada')");
    db.close();
    return path;
}
/** The numbers from 1 to `n`, as a table. */
const numbers = (n: number) =>
    `(WITH RECURSIVE up(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM up WHERE value < ${n}) SELECT value FROM up)`;
const rowsOf = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
        return db
            .prepare('SELECT who FROM orders ORDER BY id')
            .all()
            .map(({ who }) => who);
    } finally {
        db.close();
    }
};

describe('a copy of a dataset', () => {
    it('has the rows that only the file beside it has, in WAL', () => {
        const dir = folder();
        const path = dataset(dir, 'WAL');
        // A server that has it open: its last rows aren't in the file itself yet.
        const server = new DatabaseSync(path);
        cleanup.push(() => server.close());
        server.exec("PRAGMA wal_autocheckpoint=0; INSERT INTO orders VALUES (2, 'Bob')");
        expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
        copyFileSync(path, join(dir, 'plain'));
        expect(rowsOf(join(dir, 'plain'))).toEqual(['Ada']);

        copyDataset(path, join(dir, 'copy'));
        expect(rowsOf(join(dir, 'copy'))).toEqual(['Ada', 'Bob']);
        expect(exported(path, 'csv', 'orders').toString()).toBe('id,who\r\n1,Ada\r\n2,Bob\r\n');
        writeFileSync(join(dir, 'taken'), exported(path, 'sqlite'));
        expect(rowsOf(join(dir, 'taken'))).toEqual(['Ada', 'Bob']);
        // A file on its own, for whoever takes it: not one that looks for another beside it.
        expect([...exported(path, 'sqlite').subarray(18, 20)]).toEqual([1, 1]);
        // It goes on as before.
        server.exec("INSERT INTO orders VALUES (3, 'Alice')");
        expect(rowsOf(path)).toEqual(['Ada', 'Bob', 'Alice']);
    });

    it('keeps writes out while it copies, only then, and asks the file each time how it is written', async () => {
        const dir = folder();
        const path = dataset(dir, 'DELETE');
        const db = new DatabaseSync(path);
        // Large enough that a copy takes many of the writer's changes.
        db.exec(`CREATE TABLE pad (x); INSERT INTO pad SELECT zeroblob(4000) FROM ${numbers(10_000)};
                 CREATE TABLE last (n INTEGER); INSERT INTO last VALUES (0); CREATE TABLE first (n INTEGER);`);
        db.exec('ALTER TABLE orders ADD COLUMN n INTEGER; UPDATE orders SET n = 0');
        db.close();
        // Another process changes a row at the start of the file and one at its end together, over and over.
        const writer = spawn(
            process.execPath,
            [
                '--no-warnings',
                '-e',
                `const db = new (require('node:sqlite').DatabaseSync)(${JSON.stringify(path)});
                 db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=OFF');
                 let n = 0;
                 const write = () => { n++; db.exec('BEGIN IMMEDIATE; UPDATE orders SET n = ' + n + '; UPDATE last SET n = ' + n + '; COMMIT'); };
                 setInterval(() => { for (let i = 0; i < 20; i++) write(); process.send(n); }, 0);`,
            ],
            { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
        );
        cleanup.push(() => writer.kill('SIGKILL'));
        const wrote = () => new Promise<number>((resolve) => writer.once('message', (n) => resolve(Number(n))));
        let before = 0;
        for (let i = 0; i < 8; i++) {
            // It writes, before each copy and after the one before.
            await wrote();
            copyDataset(path, join(dir, `copy${i}`));
            const copy = new DatabaseSync(join(dir, `copy${i}`), { readOnly: true });
            const { a, b } = copy.prepare('SELECT (SELECT n FROM orders) AS a, (SELECT n FROM last) AS b').get()!;
            expect(copy.prepare('PRAGMA quick_check').get()).toEqual({ quick_check: 'ok' });
            copy.close();
            expect(a).toBe(b);
            expect(Number(a)).toBeGreaterThan(before);
            before = Number(a);
        }
        const over = new Promise((resolve) => writer.once('exit', resolve));
        writer.kill('SIGTERM');
        await over;

        // Another server changes how it is written, and has rows beside it.
        const server = new DatabaseSync(path);
        cleanup.push(() => server.close());
        server.exec(
            "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; INSERT INTO orders VALUES (1000, 'Alice', 0)",
        );
        copyDataset(path, join(dir, 'after'));
        expect(rowsOf(join(dir, 'after'))).toEqual(['Ada', 'Alice']);
    });
});

describe('exports, one after another', () => {
    /** A process that makes its file once `go` is there, or never. */
    function slow(options: Partial<ExportsOptions> = {}) {
        const dir = folder();
        const path = dataset(dir, 'DELETE');
        const entry = join(dir, 'worker.mjs');
        writeFileSync(
            entry,
            `import { existsSync, writeFileSync } from 'node:fs';
             process.on('disconnect', () => process.exit());
             process.once('message', ({ target, table }) => {
                 writeFileSync(target + '-of-' + table, '');
                 setInterval(() => {
                     if (existsSync(${JSON.stringify(join(dir, 'go'))})) { writeFileSync(target, table); process.send({ ok: true }); }
                 }, 5);
             });`,
        );
        const made = join(dir, 'exports');
        const exports = new DatasetExports({ dir: made, freeBytes: () => 2 ** 40, entry, ...options });
        cleanup.push(() => exports.close());
        const files = () => (existsSync(made) ? readdirSync(made, { recursive: true }).map(String) : []);
        return {
            ...{ dir, path, made, exports, files },
            ask: (table: string, signal?: AbortSignal) =>
                exports.run({ datasetId: 'd1', path, format: 'csv', table }, signal),
            go: () => writeFileSync(join(dir, 'go'), ''),
            /** Whose turn it is. */
            making: () => files().flatMap((name) => name.split('-of-')[1] ?? []),
        };
    }
    const code = (name: string) => ({ code: `dataspace.${name}` });

    it('makes one at a time, and lets go of each file as it is taken', async () => {
        const f = slow();
        const first = f.ask('first');
        const second = f.ask('second');
        await vi.waitFor(() => expect(f.making()).toEqual(['first']), 10_000);
        f.go();
        const [one, other] = [await first, await second];
        // Its name on the disk says nothing of whose it is or what is in it.
        expect(readdirSync(f.made).every((name) => /^[0-9a-f-]{36}$/.test(name))).toBe(true);
        const taken = one.take();
        await vi.waitFor(() => expect(readdirSync(f.made)).toHaveLength(1));
        expect([taken.size, await text(taken.body)]).toEqual([5, 'first']);
        expect(() => one.take()).toThrow();
        await other.discard();
        expect(f.files()).toEqual([]);
    });

    it('refuses one when enough are waiting, and goes on when somebody leaves', async () => {
        const f = slow({ maxWaiting: 2 });
        const leave = ['first', 'second'].map(() => new AbortController());
        const first = f.ask('first', leave[0]!.signal);
        const second = f.ask('second', leave[1]!.signal);
        const third = f.ask('third');
        await expect(f.ask('fourth')).rejects.toMatchObject({ status: 503, ...code('export_busy') });
        await vi.waitFor(() => expect(f.making()).toEqual(['first']), 10_000);
        // One that waits, then the one being made: its process ends, and its files go.
        leave[1]!.abort();
        await expect(second).rejects.toMatchObject(code('export_failed'));
        leave[0]!.abort();
        await expect(first).rejects.toMatchObject(code('export_failed'));
        await vi.waitFor(() => expect(f.making()).toEqual(['third']), 10_000);
        // The server stops.
        f.exports.close();
        expect(f.files()).toEqual([]);
        await expect(third).rejects.toMatchObject(code('export_failed'));
        await expect(f.ask('late')).rejects.toMatchObject(code('export_failed'));
    });

    it('goes on after one that takes too long, one whose process dies, and one whose dataset is gone', async () => {
        const f = slow({ timeoutMs: 1_000 });
        await expect(f.ask('t')).rejects.toMatchObject({ status: 504, ...code('export_timeout') });
        const worker = join(f.dir, 'worker.mjs');
        copyFileSync(worker, join(f.dir, 'kept.mjs'));
        writeFileSync(worker, 'process.exit(1)');
        await expect(f.ask('t')).rejects.toMatchObject(code('export_failed'));
        copyFileSync(join(f.dir, 'kept.mjs'), worker);
        rmSync(f.path);
        await expect(f.ask('t')).rejects.toMatchObject(code('export_failed'));
        expect(f.files()).toEqual([]);
        dataset(f.dir, 'DELETE');
        f.go();
        expect((await f.ask('t')).take().size).toBe(1);
    });

    it('says that a dataset is in use when a write has it for longer than the copy waits', async () => {
        const f = slow({ entry: undefined });
        const writer = new DatabaseSync(f.path);
        cleanup.push(() => writer.close());
        writer.exec('BEGIN EXCLUSIVE');
        await expect(f.ask('orders')).rejects.toMatchObject({ status: 503, ...code('dataset_busy') });
        writer.exec('ROLLBACK');
        const file = await f.ask('orders');
        expect(await text(file.take().body)).toBe('id,who\r\n1,Ada\r\n');
    }, 20_000);

    it('needs room on the disk for its files, with what is only beside the dataset, and looks as it writes', async () => {
        const MB = 1024 * 1024;
        const f = slow({ freeBytes: () => 64 * MB + 100_000 });
        const server = new DatabaseSync(f.path);
        cleanup.push(() => server.close());
        f.go();
        await (await f.ask('t')).discard();
        server.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE more (x, y);');
        server.exec(`INSERT INTO more SELECT 1.0 / value, 2.0 / value FROM ${numbers(100_000)}`);
        await expect(f.ask('t')).rejects.toMatchObject({ status: 503, ...code('export_no_space') });

        // As text, decimals are longer than their table.
        const files = { copy: join(f.dir, 'copy'), target: join(f.dir, 'file') };
        const job = { source: f.path, ...files, reserve: 10 * MB };
        const used = () =>
            Object.values(files).reduce((sum, file) => sum + (existsSync(file) ? statSync(file).size : 0), 0);
        const disk = (bytes: number) => () => bytes - used();
        for (const format of ['csv', 'sqlite'] as const) {
            expect(() => makeExport({ ...job, format, table: 'more' }, undefined, disk(14 * MB))).toThrow(NoSpace);
            expect(used()).toBeLessThanOrEqual(4 * MB);
            Object.values(files).forEach((file) => rmSync(file, { force: true }));
            makeExport({ ...job, format, table: 'more' }, undefined, disk(40 * MB));
            Object.values(files).forEach((file) => rmSync(file, { force: true }));
        }
    });

    it('removes what a server that died left, without another export, and not another server’s own', async () => {
        const f = slow({ sweepMs: 50 });
        for (const [name, minutes] of [
            ['left', 31],
            ['another-servers', 5],
        ] as const) {
            mkdirSync(join(f.made, name), { recursive: true });
            writeFileSync(join(f.made, name, 'copy'), 'x');
            const at = Date.now() / 1000 - minutes * 60;
            utimesSync(join(f.made, name), at, at);
        }
        await vi.waitFor(() => expect(readdirSync(f.made)).toEqual(['another-servers']), 5_000);
    });

    it('says how one that was asked for goes, and ends it once nobody asks', async () => {
        const f = slow();
        const asked = new AskedExports(f.exports, 400);
        const ask = (table: string) => asked.begin('ada', { datasetId: 'd1', path: f.path, format: 'csv', table });
        const { id: first } = ask('first');
        const { id: second } = ask('second');
        const { id: third } = ask('third');
        expect(() => asked.state('bob', first)).toThrow(
            expect.objectContaining({ status: 404, ...code('export_gone') }),
        );
        const asking = setInterval(() => asked.state('ada', third), 50);
        cleanup.push(() => clearInterval(asking));
        expect([asked.state('ada', first).state, asked.state('ada', second).state]).toEqual(['making', 'waiting']);
        asked.cancel('ada', first);
        // The second's page is closed: the third's turn comes.
        await vi.waitFor(() => expect(asked.state('ada', third).state).toBe('making'), 10_000);
        expect(() => asked.state('ada', second)).toThrow(expect.objectContaining(code('export_gone')));
        f.go();
        await vi.waitFor(() => expect(asked.state('ada', third).state).toBe('ready'), 10_000);
        // What fails without a refusal can be tried again; a file nobody fetches goes.
        expect(() =>
            asked.give('ada', third, () => {
                throw new Error('busy');
            }),
        ).toThrow('busy');
        expect(asked.state('ada', third).state).toBe('ready');
        // An end is told however often, and not for longer because somebody asks.
        const { id: given } = ask('given');
        await vi.waitFor(() => expect(asked.state('ada', given).state).toBe('ready'), 10_000);
        asked.give('ada', given, (_, file) => file.take().body.destroy());
        expect([asked.state('ada', given).state, asked.state('ada', given).state]).toEqual(['taken', 'taken']);
        await vi.waitFor(() => expect(() => asked.state('ada', given)).toThrow('any more'), 5_000);
        clearInterval(asking);
        await vi.waitFor(() => expect(f.files()).toEqual([]), 10_000);
        expect(() => asked.give('ada', third, () => undefined)).toThrow(expect.objectContaining(code('export_gone')));
    });
});

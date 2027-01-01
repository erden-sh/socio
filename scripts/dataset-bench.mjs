// What people reading a dataset cost those who write to it, and the whole server (analytics-85).
// Three readers without a pause, a small write every few milliseconds, and a server asked every
// 10 ms. The data is made up. Run it on a quiet machine:
//
//   pnpm run bench:datasets [--load queries|batches] [--journal wal|delete]
//       [--seconds 60] [--rows 3300000] [--checkout DIR]
//
// `queries`: three at a time, about 4 s each, as a dashboard's blocks. `batches`: read batches of
// five such queries, back to back and overlapping, with looser time limits than Socio's own: the
// load that keeps a dataset in use without a gap. `--checkout` measures another version: a folder
// with that version and its packages installed. Prints one line of JSON.
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';

const { values } = parseArgs({
    options: {
        load: { type: 'string', default: 'queries' },
        journal: { type: 'string', default: 'wal' },
        seconds: { type: 'string', default: '60' },
        rows: { type: 'string', default: '3300000' },
        checkout: { type: 'string', default: resolve(import.meta.dirname, '..') },
    },
});
const [seconds, rows] = [Number(values.seconds), Number(values.rows)];
if (
    !['queries', 'batches'].includes(values.load) ||
    !['wal', 'delete'].includes(values.journal) ||
    !(seconds > 0 && rows > 0)
) {
    console.error('Usage: --load queries|batches --journal wal|delete --seconds N --rows N --checkout DIR');
    process.exit(2);
}
const from = (name) => import(pathToFileURL(resolve(values.checkout, 'src/server/dataspace', name)).href);
const { DatasetEngine } = await from('engine.ts');
const { QueryRunner } = await from('query-runner.ts');

const ROOM = 2 ** 40;
const SQL = 'SELECT region, count(*) AS n, max(x) AS m FROM orders GROUP BY region';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const codeOf = (error) => error.code ?? error.message;
const count = (all, name) => (all[name] = (all[name] ?? 0) + 1);

const dir = mkdtempSync(join(tmpdir(), 'dataset-bench-'));
const path = join(dir, 'd.sqlite');
const runner = new QueryRunner();
// An engine from before WAL takes no notice of the setting.
const engine = new DatasetEngine(runner, undefined, () => values.journal);
const server = createServer((_request, response) => response.end('ok'));
// Another thread asks, so that a server that stands still is seen.
const ASKER = `
    const { get } = require('node:http');
    const { parentPort, workerData } = require('node:worker_threads');
    let slowest = 0, open = 0;
    const asking = setInterval(() => {
        const from = performance.now();
        open++;
        get({ port: workerData, host: '127.0.0.1', agent: false }, (answer) => {
            answer.resume();
            answer.on('end', () => { open--; slowest = Math.max(slowest, performance.now() - from); });
        }).on('error', () => open--);
    }, 10);
    parentPort.once('message', () => {
        clearInterval(asking);
        const end = () => (open ? setTimeout(end, 5) : parentPort.postMessage(slowest));
        end();
    });
    parentPort.postMessage('up');`;
try {
    engine.create(path);
    const columns = [
        { name: 'id', type: 'INTEGER', primaryKey: true },
        { name: 'region', type: 'TEXT' },
        { name: 'x', type: 'TEXT' },
    ];
    engine.createTable(path, { table: 'orders', columns }, ROOM, { writer: 'bench' });
    const db = new DatabaseSync(path);
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${rows})
        INSERT INTO orders SELECT i, 'r' || (i % 7), printf('%0100d', i * 7919) FROM n`);
    db.close();
    const sizes = engine.sizes(path);
    let id = rows;
    const write = () =>
        engine.insert(path, 'orders', [{ id: ++id, region: 'r1', x: 'n' }], ROOM, undefined, {
            writer: 'bench',
            sizes,
        });
    const mode = () => {
        const reader = new DatabaseSync(path, { readOnly: true });
        const [answer] = Object.values(reader.prepare('PRAGMA journal_mode').get());
        reader.close();
        return answer;
    };
    // Its first writes switch it, while nobody reads.
    for (let i = 0; i < 100 && mode() !== values.journal; i++) {
        write();
        await pause(50);
    }
    const journal = mode();

    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    let on = true;
    const reads = [];
    const failed = {};
    const read = () =>
        values.load === 'queries'
            ? engine.query(path, SQL, [], { maxRows: 500, maxBytes: 1e6, timeoutMs: 5_000 })
            : engine.readBatch(path, Array(5).fill({ sql: SQL }), {
                  maxRows: 500,
                  maxBytes: 1e6,
                  maxTotalBytes: 1e7,
                  timeoutMs: 20_000,
                  totalTimeoutMs: 60_000,
              });
    const readers = [0, 1, 2].map(async (k) => {
        await pause(k * (values.load === 'queries' ? 700 : 6_000));
        while (on) {
            const start = performance.now();
            await read().catch((error) => count(failed, codeOf(error)));
            reads.push(performance.now() - start);
        }
    });
    await pause(1_500);
    const asker = new Worker(ASKER, { eval: true, workerData: server.address().port });
    await new Promise((up) => asker.once('message', up));

    let saved = 0;
    let slowest = 0;
    let largest = 0;
    let since;
    let stretch = 0;
    const refused = {};
    const end = performance.now() + seconds * 1_000;
    while (performance.now() < end) {
        const start = performance.now();
        try {
            write();
            saved++;
            since = undefined;
        } catch (error) {
            count(refused, codeOf(error));
            since ??= start;
        }
        const now = performance.now();
        slowest = Math.max(slowest, now - start);
        stretch = Math.max(stretch, since === undefined ? 0 : now - since);
        largest = Math.max(largest, statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0);
        await pause(4);
    }
    on = false;
    await Promise.all(readers);
    const answer = await new Promise((told) => {
        asker.once('message', told);
        asker.postMessage('end');
    });
    await asker.terminate();
    const ms = Math.round;
    console.log(
        JSON.stringify({
            load: values.load,
            journal,
            seconds,
            fileMb: ms(statSync(path).size / 1e6),
            reads: {
                ended: reads.length,
                failed,
                averageMs: ms(reads.reduce((a, b) => a + b, 0) / reads.length),
                longestMs: ms(Math.max(...reads)),
            },
            writes: { saved, refused, slowestMs: ms(slowest), longestRefusedStretchMs: ms(stretch) },
            serverSlowestAnswerMs: ms(answer),
            largestWalMb: ms(largest / 1e6),
        }),
    );
} finally {
    engine.stop?.();
    runner.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
}

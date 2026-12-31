/**
 * Exports of whole datasets and tables (analytics-87). A process of its own
 * makes each file, one at a time on this server, and the answer streams it
 * from disk, so the server's thread never reads a dataset for one.
 *
 * A file goes to whoever asked for it, once, and leaves its folder as soon as
 * it is opened for that. Its name there is a random id.
 */
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, fstatSync, mkdirSync, openSync, rmSync, statSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { datasetBusy } from '@socio/foundation/dataspace/dataset-busy';

import type { ExportFormat, ExportJob } from './dataset-copy.js';

export interface ExportAsk {
    datasetId: string;
    /** The dataset's file. */
    path: string;
    format: ExportFormat;
    /** Which table, for CSV. */
    table?: string | undefined;
}

/** A finished file. Whoever has it takes it once, or lets it go. */
export interface ExportFile {
    take(): { body: Readable; size: number };
    /** Removes it, unless it was taken. */
    discard(): Promise<void>;
}

export interface ExportsOptions {
    /** Where files are made, on the datasets' disk. */
    dir: string;
    freeBytes: (dir: string) => number;
    /** How long one may take once its turn has come. */
    timeoutMs?: number;
    /** How many wait while one is made. */
    maxWaiting?: number;
    /** How often it looks for what a server that died left. */
    sweepMs?: number;
    /** The worker's file (a test's). */
    entry?: string;
}

const MINUTE = 60_000;
/** Left free on the disk, whatever an export needs. */
const RESERVE = 64 * 1024 * 1024;
/** Longer than any export lives: what is older was left by a server that died. */
const LEFTOVER_MS = 30 * MINUTE;

function workerEntry() {
    const built = fileURLToPath(new URL('./export-worker.js', import.meta.url));
    return existsSync(built) ? built : fileURLToPath(new URL('./export-worker.ts', import.meta.url));
}
const noSpace = () =>
    new DataError(
        'There isn’t enough free disk space on the server to export this. Ask an admin.',
        503,
        'dataspace.export_no_space',
    );
const failed = () => new DataError('The export failed. Try again.', 503, 'dataspace.export_failed');

export class DatasetExports {
    private active = false;
    /** The folders of the one being made, and of files nobody took yet. */
    private readonly folders = new Set<string>();
    private readonly waiting: Array<() => void> = [];
    private readonly closing = new AbortController();
    private readonly sweeping: ReturnType<typeof setInterval>;

    constructor(private readonly options: ExportsOptions) {
        void this.sweep();
        this.sweeping = setInterval(() => void this.sweep(), options.sweepMs ?? 10 * MINUTE);
        this.sweeping.unref();
    }

    /** Makes an export when its turn comes, and says so to `started`. A `signal` that aborts ends it, waiting or being made. */
    async run(ask: ExportAsk, signal?: AbortSignal, started?: () => void): Promise<ExportFile> {
        if (this.active && this.waiting.length >= (this.options.maxWaiting ?? 5)) {
            throw new DataError(
                'Too many exports are waiting already. Try again in a few minutes.',
                503,
                'dataspace.export_busy',
            );
        }
        const ended = signal ? AbortSignal.any([signal, this.closing.signal]) : this.closing.signal;
        // Without a line it starts at once: who asks hears so in the first answer.
        if (this.active || ended.aborted) {
            await this.turn(ended);
        }
        this.active = true;
        const folder = join(this.options.dir, randomUUID());
        const discard = async () => {
            await rm(folder, { recursive: true, force: true });
            this.folders.delete(folder);
        };
        try {
            this.folders.add(folder);
            started?.();
            await this.make(ask, folder, ended);
        } catch (error) {
            await discard();
            throw error instanceof DataError ? error : failed();
        } finally {
            this.active = false;
            this.waiting.shift()?.();
        }
        return {
            take: () => {
                const fd = openSync(join(folder, 'file'), 'r');
                const { size } = fstatSync(fd);
                // Who reads it still has it.
                void discard().catch(() => undefined);
                return { body: createReadStream('', { fd, autoClose: true }), size };
            },
            discard,
        };
    }

    close() {
        clearInterval(this.sweeping);
        this.closing.abort();
        // The server may be gone before the export's process has said it is.
        for (const folder of this.folders) {
            rmSync(folder, { recursive: true, force: true });
        }
    }

    private async turn(ended: AbortSignal) {
        if (ended.aborted) {
            throw failed();
        }
        await new Promise<void>((resolve, reject) => {
            const go = () => {
                // Its turn from this moment on: nobody gets in between.
                this.active = true;
                ended.removeEventListener('abort', leave);
                resolve();
            };
            const leave = () => {
                this.waiting.splice(this.waiting.indexOf(go), 1);
                reject(failed());
            };
            ended.addEventListener('abort', leave, { once: true });
            this.waiting.push(go);
        });
    }

    private async make(ask: ExportAsk, folder: string, ended: AbortSignal) {
        if (ended.aborted) {
            throw failed();
        }
        // The copy, with what is only beside the file in WAL, and what is made of it are there together
        // for a moment. How long text gets isn't known yet: its process looks as it writes.
        const beside = statSync(`${ask.path}-wal`, { throwIfNoEntry: false })?.size ?? 0;
        const size = statSync(ask.path).size + beside;
        mkdirSync(this.options.dir, { recursive: true, mode: 0o700 });
        if (this.options.freeBytes(this.options.dir) < size * 2 + RESERVE) {
            throw noSpace();
        }
        mkdirSync(folder, { mode: 0o700 });
        const entry = this.options.entry ?? workerEntry();
        const child = fork(entry, [], {
            execArgv: ['--no-warnings', ...(entry.endsWith('.ts') ? ['--import', 'tsx'] : [])],
            // Never the app's environment: it holds the platform's secrets.
            env: { DO_NOT_TRACK: '1' },
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
        const stop = () => void child.kill('SIGKILL');
        let late = false;
        const timer = setTimeout(
            () => {
                late = true;
                stop();
            },
            this.options.timeoutMs ?? 10 * MINUTE,
        );
        ended.addEventListener('abort', stop, { once: true });
        try {
            let reply: { ok: boolean; busy?: boolean; full?: boolean; error?: string } | undefined;
            await new Promise<void>((resolve) => {
                child.on('message', (said: typeof reply) => {
                    reply = said;
                    stop();
                });
                // Its files are removed only once nothing writes them.
                child.once('exit', () => resolve());
                child.on('error', () => child.pid === undefined && resolve());
                const job: ExportJob = {
                    source: ask.path,
                    copy: join(folder, 'copy'),
                    target: join(folder, 'file'),
                    format: ask.format,
                    table: ask.table,
                    reserve: RESERVE,
                };
                // One that is gone already says so by its exit.
                child.send(job, () => undefined);
            });
            if (reply?.ok && !ended.aborted) {
                return;
            }
            if (late) {
                throw new DataError(
                    'The export took too long and was stopped. Export one table at a time, or ask an admin.',
                    504,
                    'dataspace.export_timeout',
                );
            }
            if (reply?.busy) {
                throw datasetBusy();
            }
            if (reply?.full) {
                throw noSpace();
            }
            if (reply?.error) {
                console.error(`Data space: an export of dataset ${ask.datasetId} failed: ${reply.error}`);
            }
            throw failed();
        } finally {
            clearTimeout(timer);
            ended.removeEventListener('abort', stop);
        }
    }

    /** Removes what a server that died left. Another server's own, during an update, is younger. */
    private async sweep() {
        const names = await readdir(this.options.dir).catch(() => []);
        for (const name of names) {
            const path = join(this.options.dir, name);
            try {
                if (Date.now() - (await stat(path)).mtimeMs > LEFTOVER_MS) {
                    await rm(path, { recursive: true, force: true });
                }
            } catch {
                // Gone meanwhile, or tried again next time.
            }
        }
    }
}

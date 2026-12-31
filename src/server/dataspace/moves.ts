/** The server's side of moving tables out of a dataset (`table-move.ts`): starts the process and tells it how it went. */
import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { datasetBusy } from '@socio/foundation/dataspace/dataset-busy';

import { HELD_MS, type MoveReply, type MoveTask, type MoveWord } from './table-move.js';

/** Longer than a copy of the largest dataset takes. */
const LIMIT_MS = 10 * 60_000;

function workerEntry() {
    const built = fileURLToPath(new URL('./move-worker.js', import.meta.url));
    return existsSync(built) ? built : fileURLToPath(new URL('./move-worker.ts', import.meta.url));
}

/** The files that moves hold, each as often as it is held: nothing on the server's thread writes to one. */
export class HeldFiles {
    private readonly holds = new Map<string, number>();
    has(path: string) {
        return this.holds.has(path);
    }
    /** Holds a file; what it returns lets go of it, once. */
    hold(path: string): () => void {
        this.holds.set(path, (this.holds.get(path) ?? 0) + 1);
        let mine = true;
        return () => {
            const left = this.holds.get(path)! - 1;
            if (mine) {
                mine = false;
                if (left) {
                    this.holds.set(path, left);
                } else {
                    this.holds.delete(path);
                }
            }
        };
    }
}

/** The process's file, and a shorter time to hold a source (tests). */
interface MoveTestOptions {
    entry?: string;
    heldMs?: number;
}

/** A move whose source is held: its tables are still there for readers, and nobody writes. */
export interface HeldMove {
    mark: string | null;
    /** Whether the source is held still. */
    holds(): boolean;
    /** The new dataset is saved: the source gives the tables up, or was written since. `busy`: to be finished later. */
    commit(): Promise<'done' | 'changed' | 'busy'>;
    /** The source keeps everything. */
    undo(): Promise<void>;
}

function start(task: MoveTask, entry: string) {
    const child = fork(entry, [], {
        execArgv: ['--no-warnings', ...(entry.endsWith('.ts') ? ['--import', 'tsx'] : [])],
        // Never the app's environment: it holds the platform's secrets.
        env: { DO_NOT_TRACK: '1' },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const stop = () => void child.kill('SIGKILL');
    const timer = setTimeout(stop, LIMIT_MS);
    const replies: MoveReply[] = [];
    let heard: () => void = () => {};
    let gone = false;
    child.on('message', (reply: MoveReply) => {
        replies.push(reply);
        heard();
    });
    const over = new Promise<void>((resolve) => {
        const end = () => {
            gone = true;
            clearTimeout(timer);
            heard();
            resolve();
        };
        child.once('exit', end);
        child.on('error', () => child.pid === undefined && end());
    });
    child.send(task, () => undefined);
    return {
        over,
        stop,
        gone: () => gone,
        tell: (word: MoveWord) => void child.send(word, () => undefined),
        /** Its next reply; undefined when it ended without one. */
        next: async () => {
            while (!replies.length && !gone) {
                await new Promise<void>((resolve) => (heard = resolve));
            }
            return replies.shift();
        },
    };
}

function refused(reply: MoveReply | undefined, datasetId: string): DataError {
    if (reply?.step === 'failed') {
        if (reply.busy) {
            return datasetBusy();
        }
        console.error(`Data space: moving tables out of dataset ${datasetId} failed: ${reply.error}`);
    }
    return new DataError(
        'The tables could not be moved. Nothing has changed. Try again.',
        503,
        'dataspace.move_failed',
    );
}

/**
 * Copies `source` to `target` with only `moving` in it, and holds the source.
 * The source is among the `held` files meanwhile: a write by this process
 * would wait on the server's thread for a transaction that waits for the thread.
 * `durable`: what has to be on the disk before the source gives its tables up.
 */
export async function holdMove(
    task: { datasetId: string; source: string; target: string; moving: string[]; durable: string[] },
    held: HeldFiles,
    { entry = workerEntry(), heldMs = HELD_MS }: MoveTestOptions = {},
): Promise<HeldMove> {
    const { datasetId, ...files } = task;
    const worker = start({ kind: 'hold', ...files }, entry);
    let release = () => {};
    /** Holds the source, and stops the process if it takes too long, whatever it is doing. */
    const hold = () => {
        const letGo = held.hold(task.source);
        const late = setTimeout(worker.stop, heldMs);
        release = () => {
            clearTimeout(late);
            letGo();
        };
    };
    void worker.over.then(() => release());
    let reply = await worker.next();
    // Once for each copy it makes; between two of them others write.
    while (reply?.step === 'ready' || reply?.step === 'again') {
        if (reply.step === 'ready') {
            hold();
            worker.tell('hold');
        } else {
            release();
        }
        reply = await worker.next();
    }
    if (reply?.step !== 'held') {
        worker.stop();
        await worker.over;
        throw refused(reply, datasetId);
    }
    const { mark } = reply;
    return {
        mark,
        holds: () => !worker.gone(),
        commit: async () => {
            worker.tell('commit');
            const reply = await worker.next();
            worker.stop();
            await worker.over;
            if (reply?.step === 'failed') {
                console.error(`Data space: dataset ${datasetId} could not give its tables up yet: ${reply.error}`);
            }
            return reply?.step === 'over' ? reply.left : 'busy';
        },
        undo: async () => {
            worker.stop();
            await worker.over;
        },
    };
}

/** Finishes a move that a stop left between its two commits; `changed`: the source was written since, and keeps its tables. */
export async function finishHeldMove(
    task: { datasetId: string; source: string; moving: string[]; mark: string | null; durable: string[] },
    held: HeldFiles,
    { entry = workerEntry(), heldMs = HELD_MS }: MoveTestOptions = {},
): Promise<'done' | 'changed' | 'busy'> {
    const { datasetId, ...rest } = task;
    const release = held.hold(task.source);
    const worker = start({ kind: 'finish', ...rest }, entry);
    const late = setTimeout(worker.stop, heldMs);
    const reply = await worker.next();
    worker.stop();
    await worker.over;
    clearTimeout(late);
    release();
    if (reply?.step !== 'over') {
        throw refused(reply, datasetId);
    }
    return reply.left;
}

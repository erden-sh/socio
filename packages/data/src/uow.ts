import { AsyncLocalStorage } from 'node:async_hooks';
import { constants, type DatabaseSync } from 'node:sqlite';
import { clearImmediate, setImmediate } from 'node:timers';

import { blocking } from './blocking.js';
import { isLockBusy, tryBeginImmediate } from './lock-probe.js';
import { ACQUIRE_TIMEOUT_MS, Mutex } from './mutex.js';

/** Work that runs once the outermost unit of work has committed. */
export type AfterCommit = () => void | Promise<void>;

export interface UnitOfWorkOptions {
    /** Names the unit in the lock's timeout and the event-loop guard's report. */
    label?: string;
    /**
     * How long it waits, off the thread, for another process's write lock
     * (`WRITE_LOCK_WAIT_MS` by default). Given, it bounds the whole wait:
     * its turn behind this process's other units (at least the in-process
     * lock's own timeout), then the other process's lock with what is left,
     * so a write queued behind one that waits as long is not dropped first
     * (`writeSoon` waits longer).
     */
    waitMs?: number;
    /** Inside an open unit of work: a nested one that can roll back alone. */
    savepoint?: boolean;
}

/**
 * One transaction, the data layer's only writer path (CB-110). Repositories
 * find it through the async context, so services just call them inside
 * `run`. Its body does database work only: no network, model calls, timers
 * or file I/O. Slow work goes before `run`, or in `afterCommit`.
 */
export interface UnitOfWork {
    /** One transaction. Nested calls join it; `savepoint` gives a nested one. */
    run<T>(work: () => Promise<T>, options?: UnitOfWorkOptions): Promise<T>;
    /**
     * Runs after the outermost commit (never on rollback), in the order
     * given, before that `run` resolves; errors are logged, not thrown.
     * Outside a unit of work it runs at once.
     */
    afterCommit(effect: AfterCommit): void;
}

/** What `ModuleContext.data` gives modules: the platform's unit of work. */
export interface DataContext {
    uow: UnitOfWork;
}

export class UnitOfWorkError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'UnitOfWorkError';
    }
}

/**
 * How long a unit of work waits, off the thread, for SQLite's write lock
 * while another process holds it (a deploy's other task, Litestream, a
 * backup CLI). Shorter than the in-process lock's own timeout, so the
 * units queued behind it fail on this, not on that.
 */
export const WRITE_LOCK_WAIT_MS = 10_000;

/**
 * Another process held SQLite's write lock for longer than the writer
 * would wait: nothing was written, and the caller may try again. A unit of
 * work throws it after `waitedMs` of waiting off the thread; `transactSync`
 * at once (`waitedMs` 0 on a connection with no busy timeout), since it
 * can't wait.
 */
export class WriteLockBusyError extends Error {
    constructor(
        readonly label: string,
        readonly waitedMs: number,
    ) {
        super(
            `"${label}" waited ${waitedMs} ms for the database write lock, which another process holds; nothing was written, try again.`,
        );
        this.name = 'WriteLockBusyError';
    }
}

interface Tx {
    label: string;
    /** Set at commit or rollback: using it after that is a leak. */
    closed: boolean;
    /** Set when the event-loop guard found it still open. */
    spanned: boolean;
    effects: AfterCommit[];
    savepoints: number;
    /** A write from outside the unit joined it (production only). */
    foreign: boolean;
}

/** What the connection guard watches: writes and transaction control. */
const GUARDED = new Set<number>([
    constants.SQLITE_INSERT,
    constants.SQLITE_UPDATE,
    constants.SQLITE_DELETE,
    constants.SQLITE_TRANSACTION,
    constants.SQLITE_SAVEPOINT,
]);
const CONTROL = new Set<number>([constants.SQLITE_TRANSACTION, constants.SQLITE_SAVEPOINT]);

/**
 * The SQLite unit of work on one connection, which the app's own tables
 * share (`Store`, `WorkspaceStore` and the repositories):
 *
 * 1. an in-process FIFO lock (`Mutex`), so one unit runs at a time;
 * 2. `BEGIN IMMEDIATE`, so the write lock is taken up front. While another
 *    process holds it, the unit waits for it off the thread: it tries
 *    with no busy timeout and, when the lock is taken, tries again after
 *    a pause (2 ms, doubling to 50 ms), for at most `writeLockWaitMs`
 *    (`WRITE_LOCK_WAIT_MS`), then fails with `WriteLockBusyError`. A
 *    synchronous `busy_timeout` wait would freeze the whole process
 *    instead (the 3.7 s stall in memos/reports, CB-318);
 * 3. the work, with the transaction in an `AsyncLocalStorage`;
 * 4. `COMMIT`, or `ROLLBACK` on any error; the lock is released;
 * 5. the `afterCommit` effects.
 *
 * Drizzle's own `transaction()` is not used: its callback must be sync.
 *
 * A unit's body awaits, so while it is open, other async work that is
 * ready in the same turn of the event loop runs too, on the same
 * connection: parallel tool calls in one model step, a `Promise.all`, work
 * started with `void`. (A `setImmediate` check catches only a unit that
 * outlives its turn: that fails tests, `strict`, and is logged once per
 * label in production.) Such work must not write inside the unit, where
 * it would commit or roll back with it. So:
 *
 * - legacy synchronous transactions go through `transact`, which runs
 *   them at once when no unit is open or waiting, and otherwise queues
 *   them on the lock behind it (first come, first served);
 *   `transactSync`, for callers that can't wait, fails loudly instead of
 *   joining another context's unit; records nothing reads back at once
 *   (audit rows, usage stamps) use `writeSoon` (packages/data/src/open.ts), which
 *   queues them the same way without making their callers wait;
 * - a connection guard (SQLite's authorizer) fails any `BEGIN`, `COMMIT`
 *   or savepoint from outside the open unit, and any write from outside it
 *   in tests; in production such a write joins the unit, and is reported
 *   if the unit then rolls it back. Statements are checked when prepared,
 *   so one prepared before the unit opened and run during it is not seen.
 *
 * The rule for new code: on this connection, every write from an async
 * path (a route, a tool, a listener, a timer) goes through `transaction()`
 * or `writeSoon` (packages/data/src/open.ts), or a repository inside `run`; never a
 * bare `.prepare('INSERT …').run()`. Work a listener or `afterCommit`
 * starts that opens its own unit waits for `nextTurn()` (packages/data/src/events.ts)
 * first. New socio tools that write get registered in the interleaving
 * sweep (tests/tool-interleaving-sweep.test.ts); tests/integration/plain-writes.test.ts
 * counts prepared writes outside infra/. See docs/DATA-LAYER.md.
 *
 * `Handle` is what repositories query with (`executor()`): the same for
 * every unit today, since there is one connection; a pooled database
 * would hand out each transaction's own.
 */
export class SqliteUnitOfWork<Handle> implements UnitOfWork {
    private storage = new AsyncLocalStorage<Tx>();
    private lock: Mutex;
    private acquireTimeoutMs: number;
    private reported = new Set<string>();
    /** The unit holding the connection's transaction, if any. */
    private current: Tx | undefined;

    constructor(
        private db: DatabaseSync,
        private handle: Handle,
        private options: {
            /** Fail on a spanned or leaked unit; on by default under vitest. */
            strict?: boolean;
            acquireTimeoutMs?: number;
            /** How long a unit waits for another process's write lock (`WRITE_LOCK_WAIT_MS`). */
            writeLockWaitMs?: number;
            now?: () => number;
            log?: (line: string) => void;
            /** Lost writes (always reported, never deduplicated): console.error. */
            error?: (line: string) => void;
        } = {},
    ) {
        this.acquireTimeoutMs = options.acquireTimeoutMs ?? ACQUIRE_TIMEOUT_MS;
        this.lock = new Mutex(this.acquireTimeoutMs);
        db.setAuthorizer((action) => this.authorize(action));
    }

    /** The connection guard: see the class notes. */
    private authorize(action: number) {
        const open = this.current;
        if (!open || !GUARDED.has(action) || this.storage.getStore() === open) {
            return constants.SQLITE_OK;
        }
        if (CONTROL.has(action) || this.strict) {
            throw new UnitOfWorkError(
                `A ${CONTROL.has(action) ? 'transaction' : 'write'} from outside the unit of work "${open.label}" ran while it was open: run it through the unit of work, which queues it (CB-110).`,
            );
        }
        open.foreign = true;
        return constants.SQLITE_OK;
    }

    /**
     * Whether a write may run on the connection now, without waiting: in
     * this context's own unit, or with no unit open or queued (CB-110). A
     * write that can't goes through `transact`, behind the units ahead.
     */
    get writable() {
        const tx = this.storage.getStore();
        if (tx && !tx.closed) {
            return true;
        }
        return !this.current && this.lock.heldBy === undefined;
    }

    /** Units and queued writes waiting for the lock (diagnostics, tests). */
    get waiting() {
        return this.lock.waiting;
    }

    /** The label of a unit open on the connection outside this context. */
    get foreignUnit(): string | undefined {
        const open = this.current;
        return open && this.storage.getStore() !== open ? open.label : undefined;
    }

    private get strict() {
        return this.options.strict ?? process.env.VITEST === 'true';
    }

    private log(line: string) {
        (this.options.log ?? ((text) => console.error(text)))(line);
    }

    /** In production, each kind of report once per label. */
    private report(kind: string, label: string, message: string) {
        if (this.strict) {
            throw new UnitOfWorkError(message);
        }
        const key = `${kind}:${label}`;
        if (this.reported.has(key)) {
            return;
        }
        this.reported.add(key);
        this.log(message);
    }

    /**
     * `work` outside this context's unit of work (and what it schedules):
     * a write it starts is its own, queued behind the unit, not part of it.
     */
    outside<T>(work: () => T): T {
        return this.storage.exit(work);
    }

    /** Whether a unit of work is open in this async context. */
    get active() {
        const tx = this.storage.getStore();
        return !!tx && !tx.closed;
    }

    /**
     * What a repository queries with: the open unit's handle, else the base
     * one (a read outside a unit is one autocommit statement). Work that
     * outlived its unit (fire-and-forget) fails in tests.
     */
    executor(): Handle {
        const tx = this.storage.getStore();
        if (tx?.closed) {
            this.report('leak', tx.label, `A unit of work was used after it ended: ${tx.label}`);
        }
        return this.handle;
    }

    async run<T>(
        work: () => Promise<T>,
        { label = 'unit of work', savepoint = false, waitMs }: UnitOfWorkOptions = {},
    ): Promise<T> {
        const open = this.storage.getStore();
        if (open && !open.closed) {
            return savepoint ? this.nested(open, work) : work();
        }
        // A finished unit's context (a timer it started) begins a new one.
        const now = this.options.now ?? Date.now;
        const queued = waitMs === undefined ? 0 : now();
        const release = await (waitMs === undefined
            ? this.lock.acquire(label)
            : this.lock.acquire(label, Math.max(this.acquireTimeoutMs, waitMs)));
        const tx: Tx = {
            label,
            closed: false,
            spanned: false,
            effects: [],
            savepoints: 0,
            foreign: false,
        };
        let result: T;
        try {
            if (this.db.isTransaction) {
                throw new UnitOfWorkError(`A transaction was already open on the connection: ${label}`);
            }
            // At once when the lock is free: no extra turn, so a unit opens
            // exactly when it did before (callers count on that ordering).
            if (!tryBeginImmediate(this.db)) {
                await this.beginWhenFree(label, waitMs === undefined ? undefined : waitMs - (now() - queued));
            }
            this.current = tx;
            const guard = setImmediate(() => {
                if (!tx.closed) {
                    tx.spanned = true;
                }
            });
            try {
                result = await this.storage.run(tx, work);
                if (tx.spanned) {
                    this.report('spanned', label, `A unit of work spanned the event loop: ${label}`);
                }
                this.current = undefined;
                this.db.exec('COMMIT');
            } finally {
                clearImmediate(guard);
                tx.closed = true;
                this.current = undefined;
                if (this.db.isTransaction) {
                    this.db.exec('ROLLBACK');
                    if (tx.foreign) {
                        (this.options.error ?? ((line) => console.error(line)))(
                            `Data loss: writes from outside the unit of work were rolled back with it: ${label}`,
                        );
                    }
                }
            }
        } finally {
            release();
        }
        for (const effect of tx.effects) {
            try {
                await effect();
            } catch (error) {
                this.log(`After-commit effect failed (${label}): ${error instanceof Error ? error.name : 'unknown'}`);
            }
        }
        return result;
    }

    /**
     * `BEGIN IMMEDIATE` once no other process holds the write lock, after a
     * first try found it held: waits for it off the thread (see the class
     * notes). Runs while this unit holds the in-process lock, so nothing
     * else here takes it meanwhile but a synchronous transaction, which ends
     * before the next try.
     */
    private async beginWhenFree(label: string, waitMs = this.options.writeLockWaitMs ?? WRITE_LOCK_WAIT_MS) {
        const now = this.options.now ?? Date.now;
        const started = now();
        const deadline = started + waitMs;
        for (let pause = 2; ; pause = Math.min(pause * 2, 50)) {
            await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(pause, deadline - now()))));
            // Past the deadline, even if the lock is free now (the loop ran
            // late): the caller was told how long it waits at most.
            if (now() >= deadline) {
                throw new WriteLockBusyError(label, now() - started);
            }
            if (this.db.isTransaction) {
                throw new UnitOfWorkError(`A transaction was already open on the connection: ${label}`);
            }
            if (tryBeginImmediate(this.db)) {
                return;
            }
        }
    }

    /**
     * A legacy synchronous transaction (raw SQL on this connection): at once
     * when no other context's unit is open and no other process holds the
     * write lock, else queued on the lock behind the unit, or waiting for
     * the other process's lock off the thread as a unit does; inside this
     * context's unit, a savepoint of it. Callers await it.
     */
    transact<T>(
        work: () => T,
        { label = 'transaction', waitMs }: { label?: string; waitMs?: number } = {},
    ): Promise<T> {
        // Behind a unit that is open or waiting for the lock: first come,
        // first served, so writes that depend on each other keep their order.
        if (!this.writable) {
            return this.run(async () => work(), { label, savepoint: true, waitMs });
        }
        let done: { value: T } | undefined;
        try {
            done = this.transactNow(work, label);
        } catch (error) {
            return Promise.reject(error as Error);
        }
        // Another process holds the write lock: wait for it as a unit does.
        return done ? Promise.resolve(done.value) : this.run(async () => work(), { label, savepoint: true, waitMs });
    }

    /**
     * `transactSync`, but answers undefined instead of waiting when another
     * process holds the write lock: nothing ran then. For `transact` and
     * `writeSoon`, which then wait off the thread.
     */
    transactNow<T>(work: () => T, label = 'transaction'): { value: T } | undefined {
        if (this.joinable(label)) {
            return { value: this.transactSync(work, { label }) };
        }
        if (!tryBeginImmediate(this.db)) {
            return undefined;
        }
        return { value: this.commitWith(work) };
    }

    /** A unit of this context, or a transaction the caller opened itself, that a write joins. */
    private joinable(label: string) {
        const open = this.storage.getStore();
        if (open && !open.closed) {
            return true;
        }
        this.refuseForeign(label);
        return this.db.isTransaction;
    }

    private refuseForeign(label: string) {
        const foreign = this.foreignUnit;
        if (foreign) {
            throw new UnitOfWorkError(
                `"${label}" can't start while the unit of work "${foreign}" is open on the connection: it has to wait for it (transact).`,
            );
        }
    }

    /** `work` inside the transaction just begun: committed, or rolled back on error. */
    private commitWith<T>(work: () => T): T {
        try {
            const result = work();
            this.db.exec('COMMIT');
            return result;
        } catch (error) {
            if (this.db.isTransaction) {
                this.db.exec('ROLLBACK');
            }
            throw error;
        }
    }

    /**
     * `transact` for a caller that can't wait: it fails while another
     * context's unit is open instead of joining it. A transaction the caller
     * opened itself (a migration, a fixture) is joined. While another
     * process holds the write lock it waits the connection's own busy
     * timeout, on the thread: none on the server's shared connection once
     * it serves (`stopLockWaits`), so it fails at once with
     * `WriteLockBusyError` there instead of freezing the process.
     */
    transactSync<T>(work: () => T, { label = 'transaction' }: { label?: string } = {}): T {
        const open = this.storage.getStore();
        if (open && !open.closed) {
            const name = `uow_${++open.savepoints}`;
            this.db.exec(`SAVEPOINT ${name}`);
            try {
                const result = work();
                this.db.exec(`RELEASE ${name}`);
                return result;
            } catch (error) {
                this.db.exec(`ROLLBACK TO ${name}`);
                this.db.exec(`RELEASE ${name}`);
                throw error;
            }
        }
        this.refuseForeign(label);
        if (this.db.isTransaction) {
            return work();
        }
        const now = this.options.now ?? Date.now;
        const started = now();
        try {
            // Named in the stall line when the busy timeout made it wait.
            blocking(`write lock wait: ${label}`, () => this.db.exec('BEGIN IMMEDIATE'));
        } catch (error) {
            if (isLockBusy(error)) {
                throw new WriteLockBusyError(label, now() - started);
            }
            throw error;
        }
        return this.commitWith(work);
    }

    /** A savepoint inside the open unit; its effects go if it rolls back. */
    private async nested<T>(tx: Tx, work: () => Promise<T>) {
        const name = `uow_${++tx.savepoints}`;
        const effects = tx.effects.length;
        this.db.exec(`SAVEPOINT ${name}`);
        try {
            const result = await work();
            this.db.exec(`RELEASE ${name}`);
            return result;
        } catch (error) {
            this.db.exec(`ROLLBACK TO ${name}`);
            this.db.exec(`RELEASE ${name}`);
            tx.effects.length = effects;
            throw error;
        }
    }

    afterCommit(effect: AfterCommit) {
        const tx = this.storage.getStore();
        if (tx && !tx.closed) {
            tx.effects.push(effect);
            return;
        }
        void (async () => {
            try {
                await effect();
            } catch (error) {
                this.log(`After-commit effect failed: ${error instanceof Error ? error.name : 'unknown'}`);
            }
        })();
    }
}

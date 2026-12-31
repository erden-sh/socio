/**
 * Tables that leave a dataset for one of their own (analytics-90). They are in
 * one of the two at any moment that lasts: the source gives them up in a
 * transaction that stays open until the app's database has the new dataset.
 *
 * It copies whole files and waits for others, so it runs in a process of its
 * own (`move-worker.ts`), never on the server's thread.
 */
import { closeSync, existsSync, fsyncSync, openSync, rmSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';

import { sqliteFailureOf } from '@socio/data/sqlite-errors';

import { OLAP_TABLES } from './analytics/declare.js';
import { copyDataset } from './dataset-copy.js';
import { openToWrite } from './one-file.js';
import { HISTORY_PREFIX, hiddenTable, OLAP_PREFIX, quoted, STAMP_BUMP } from './sql.js';
import { dropStamps, raiseFloorToNow, restartGeneration, stampState } from './stamps.js';

/** How long the copy, or the source's own turn, waits for somebody else's write. */
const BUSY_MS = 5_000;
/** How long a commit waits for readers. Nobody new gets in to read meanwhile, so not for long. */
const COMMIT_MS = 500;
/** Nobody may keep others from writing to a dataset for longer, from the first wait for it to the end. */
export const HELD_MS = 30_000;
/** How often a copy is made again because the source was written meanwhile. */
const TRIES = 3;

/** SQLite's "busy", in any of its forms. */
export const isBusy = (error: unknown) => ((sqliteFailureOf(error)?.errcode ?? 0) & 0xff) === 5;
/** The source is written so often that no copy of it stays true. */
export class SourceKeepsChanging extends Error {}

/** What the server asks the process for, and what the two say to each other (`moves.ts`, `move-worker.ts`). */
export type MoveTask =
    | { kind: 'hold'; source: string; target: string; moving: string[]; durable: string[] }
    | { kind: 'finish'; source: string; moving: string[]; mark: string | null; durable: string[] };
/** What the server says: the source may be held now, and then that the new dataset is saved. */
export type MoveWord = 'hold' | 'commit';
export type MoveReply =
    | { step: 'ready' }
    | { step: 'again' }
    | { step: 'held'; mark: string | null }
    | { step: 'over'; left: 'done' | 'changed' | 'busy' }
    | { step: 'failed'; busy: boolean; error: string };

const tableNames = (db: DatabaseSync) =>
    db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite%'")
        .all()
        .map((row) => String(row.name))
        .filter((name) => !hiddenTable(name));

/** Drops tables with their history, stamps, triggers and indexes, in the caller's write transaction. */
function dropTablesIn(db: DatabaseSync, tables: readonly string[]) {
    const known = new Set(tableNames(db));
    for (const table of tables.filter((name) => known.has(name))) {
        db.exec(`DROP TABLE ${quoted(table)}`);
        db.exec(`DROP TABLE IF EXISTS ${quoted(`${HISTORY_PREFIX}${table}`)}`);
        dropStamps(db, table);
        raiseFloorToNow(db);
    }
}

/**
 * The file's last write: every write through the engine takes the next stamp.
 * Undefined for a file without stamps, of which nobody can say it didn't change.
 */
function writeMark(db: DatabaseSync): string | undefined {
    const state = stampState(db);
    return state && `${state.generation}:${state.value}`;
}

/** Tables leave as they are, whatever refers to them from the ones that stay: no foreign key may refuse that. */
function open(path: string) {
    const db = openToWrite(path, { enableForeignKeyConstraints: false });
    db.exec(`PRAGMA busy_timeout=${BUSY_MS}; PRAGMA trusted_schema=OFF;`);
    return db;
}

/** Has a file, or a folder's names, on the disk for good. One that isn't there has nothing to lose. */
export function syncToDisk(path: string) {
    if (!existsSync(path)) {
        return;
    }
    const file = openSync(path, 'r');
    try {
        fsyncSync(file);
    } finally {
        closeSync(file);
    }
}

/** Leaves all but `moving` out of a new copy, which goes its own way from here (CB-451), and has it on the disk for good. */
export function prepareTarget(target: string, moving?: readonly string[]) {
    const db = open(target);
    try {
        db.exec('BEGIN IMMEDIATE');
        if (stampState(db)) {
            restartGeneration(db);
        }
        takeOut(
            db,
            tableNames(db).filter((name) => moving && !moving.includes(name)),
        );
        if (moving) {
            dropCatalog(db);
        }
        db.exec('COMMIT');
    } finally {
        db.close();
    }
    syncToDisk(target);
}

/**
 * Analytical tables (CB-369) stay where they are: their rows are in files
 * beside the source, which a copy lacks, so it mustn't list them either.
 */
function dropCatalog(db: DatabaseSync) {
    const parts = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    for (const name of parts.map((row) => String(row.name))) {
        if (name.toLowerCase().startsWith(OLAP_PREFIX)) {
            db.exec(`DROP TABLE ${quoted(name)}`);
        }
    }
}

function refuseAnalytical(db: DatabaseSync, moving: readonly string[]) {
    const listed = db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(OLAP_TABLES)
        ? db.prepare(`SELECT name FROM ${OLAP_TABLES}`).all()
        : [];
    const names = new Set(listed.map((row) => String(row.name).toLowerCase()));
    if (moving.some((name) => names.has(name.toLowerCase()))) {
        throw new Error('An analytical table can’t be moved.');
    }
}

/** The source's side of a move, its transaction open. Ending the process undoes it. */
export interface HeldSource {
    /** The source as it was copied (`writeMark`), for a start after a crash. */
    mark: string | undefined;
    /**
     * Gives the tables up for good. `busy`: somebody still reads the file (with a
     * rollback journal a commit waits for them), so it let go of it, to be tried
     * again. `changed`: it was written since, and keeps them.
     */
    commit(): 'done' | 'busy' | 'changed';
}

/**
 * Copies the source to `target`, with `moving` alone in it, and takes those out
 * of the source without committing: others go on reading them there. `ready` is
 * awaited before the source is held, for whoever must not write to it from then
 * on, and `again` says that it isn't held after all: it was written meanwhile.
 */
export async function holdSource(
    { source, target, moving }: { source: string; target: string; moving: readonly string[] },
    ready: () => Promise<void> = async () => {},
    again: () => void = () => {},
): Promise<HeldSource> {
    // `data_version` says whether another connection wrote since this one last
    // looked, in either journal mode. It holds no lock while the copy is made:
    // that one's end would take it away (`copyDataset`).
    const db = open(source);
    const version = () => (db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version;
    // A large change must not lock readers out before it is committed.
    db.exec('PRAGMA cache_spill=OFF');
    let copied: number;
    const gone = () => {
        const there = tableNames(db);
        return moving.filter((name) => !there.includes(name)).length;
    };
    try {
        refuseAnalytical(db, moving);
        for (let attempt = 1; ; attempt++) {
            copied = version();
            rmSync(target, { force: true });
            copyDataset(source, target);
            prepareTarget(target, moving);
            await ready();
            db.exec('BEGIN IMMEDIATE');
            if (version() === copied) {
                break;
            }
            db.exec('ROLLBACK');
            if (attempt === TRIES) {
                throw new SourceKeepsChanging('The dataset was written each time it was copied.');
            }
            again();
        }
        if (gone()) {
            // Another move took them while this one waited: the copy lacks them.
            throw new SourceKeepsChanging('A table that was to move is gone.');
        }
        const mark = writeMark(db);
        takeOut(db, moving);
        db.exec(`PRAGMA busy_timeout=${COMMIT_MS}`);
        return {
            mark,
            commit: () => {
                try {
                    if (!db.isTransaction) {
                        db.exec('BEGIN IMMEDIATE');
                        if (version() !== copied) {
                            // Or somebody finished this move already (`finishMove`).
                            const left = moving.length && gone() === moving.length ? 'done' : 'changed';
                            db.close();
                            return left;
                        }
                        takeOut(db, moving);
                    }
                    db.exec('COMMIT');
                } catch (error) {
                    if (!isBusy(error)) {
                        throw error;
                    }
                    if (db.isTransaction) {
                        db.exec('ROLLBACK');
                    }
                    return 'busy';
                }
                db.close();
                return 'done';
            },
        };
    } catch (error) {
        db.close();
        throw error;
    }
}

/** Drops tables as a write of its own, in the caller's transaction. */
export function takeOut(db: DatabaseSync, moving: readonly string[]) {
    if (moving.length && stampState(db)) {
        db.exec(STAMP_BUMP);
    }
    dropTablesIn(db, moving);
}

/**
 * After a stop between the two commits: the new dataset is there, and the
 * source still has the tables. They go if nothing was written to the source
 * since the copy. If something was, they stay: that may be nowhere else.
 * `busy` as in `HeldSource.commit`.
 */
export function finishMove(
    source: string,
    moving: readonly string[],
    mark: string | null,
): 'done' | 'changed' | 'busy' {
    const db = open(source);
    try {
        db.exec(`PRAGMA busy_timeout=${COMMIT_MS}; PRAGMA cache_spill=OFF; BEGIN IMMEDIATE`);
        const there = tableNames(db).filter((name) => moving.includes(name));
        const changed = there.length > 0 && (mark === null || writeMark(db) !== mark);
        if (there.length && !changed) {
            takeOut(db, moving);
        }
        db.exec('COMMIT');
        return changed ? 'changed' : 'done';
    } catch (error) {
        if (isBusy(error)) {
            return 'busy';
        }
        throw error;
    } finally {
        // What wasn't committed is undone.
        db.close();
    }
}

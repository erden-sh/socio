/**
 * A dataset's file, copied and made into what a person takes away. It reads
 * and writes whole files, for seconds on a large dataset, so it runs in a
 * process of its own (`export-worker.ts`), never on the server's thread.
 */
import { closeSync, constants, copyFileSync, openSync, rmSync, statfsSync, statSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { csvRow } from '@socio/shared/text/csv';

import { hiddenTable, identifier, quoted, TRIGGER_PREFIX } from './sql.js';

/** How long the copy waits for a write that has the file. */
const BUSY_MS = 5_000;
/** Text is written once this much of it is ready. */
const CHUNK = 256 * 1024;

/**
 * Copies a dataset's file as it is at one moment, to a file that isn't there.
 *
 * The file itself says how it is written, asked for each copy: during an
 * update one server may have changed that while another hasn't heard of it.
 *
 * - With a rollback journal a reader keeps writers from committing, so it is
 *   held for as short as can be: for a plain copy of its bytes. While this
 *   reads, nobody changes the file or how it is written.
 * - In WAL a plain copy would miss what is only in the file beside it (`-wal`).
 *   SQLite's own copy has it, and nobody waits for a reader there.
 *
 * On Linux, closing any handle on a file ends all of its process's SQLite locks
 * on it, and the plain copy closes one. So nothing may rely on this read once
 * the bytes are copied, and this process must have the dataset open nowhere else.
 */
export function copyDataset(source: string, target: string) {
    const db = new DatabaseSync(source, { readOnly: true, allowExtension: false });
    try {
        db.exec(`PRAGMA busy_timeout=${BUSY_MS}`);
        db.exec('BEGIN');
        // The first read: from here on the file stays as it is, or this has its moment of it.
        db.prepare('SELECT count(*) FROM sqlite_master').get();
        const { journal_mode: mode } = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
        if (mode !== 'wal') {
            copyFileSync(source, target, constants.COPYFILE_EXCL);
        }
        db.exec('COMMIT');
        if (mode === 'wal') {
            db.prepare('VACUUM INTO ?').run(target);
        }
    } finally {
        db.close();
    }
}

/** What an export writes next would use the disk space that has to stay free. */
export class NoSpace extends Error {}
/** Asked before `bytes` more are written; throws `NoSpace`. */
type Room = (bytes: number) => void;

/** A table of a copy as CSV (RFC 4180; BLOBs as base64; what a spreadsheet would run as a formula starts with an apostrophe). */
export function writeCsv(copy: string, table: string, target: string, room: Room) {
    const db = new DatabaseSync(copy, { readOnly: true, allowExtension: false });
    const out = openSync(target, 'wx', 0o600);
    try {
        const statement = db.prepare(`SELECT * FROM ${identifier(table)}`);
        statement.setReadBigInts(true);
        statement.setReturnArrays(true);
        let text = `${csvRow(statement.columns().map((column) => column.name))}\r\n`;
        const flush = () => {
            const bytes = Buffer.from(text);
            // Text can be several times as long as its table: only writing it tells.
            room(bytes.length);
            // A write may take only a part of it.
            for (let at = 0; at < bytes.length;) {
                at += writeSync(out, bytes, at);
            }
            text = '';
        };
        for (const row of statement.iterate() as Iterable<unknown[]>) {
            text += `${csvRow(row)}\r\n`;
            if (text.length >= CHUNK) {
                flush();
            }
        }
        flush();
    } finally {
        closeSync(out);
        db.close();
    }
}

/** A copy as a file to take away: the dataset's tables only, without the engine's own tables and triggers. It changes the copy. */
export function writeSqlite(copy: string, target: string, room: Room) {
    room(statSync(copy).size);

    const db = new DatabaseSync(copy, { allowExtension: false });
    try {
        // The copy goes away whatever happens to it.
        db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;');
        const names = (type: 'table' | 'trigger') =>
            db
                .prepare('SELECT name FROM sqlite_master WHERE type=?')
                .all(type)
                .map((row) => String(row.name));
        for (const name of names('trigger')) {
            if (name.startsWith(TRIGGER_PREFIX)) {
                db.exec(`DROP TRIGGER ${quoted(name)}`);
            }
        }
        for (const name of names('table')) {
            if (!name.toLowerCase().startsWith('sqlite') && hiddenTable(name)) {
                db.exec(`DROP TABLE ${quoted(name)}`);
            }
        }
        db.exec('PRAGMA user_version=0');
        // Written once, beside the copy: a VACUUM in place would write it to SQLite's own temporary folder first.
        db.prepare('VACUUM INTO ?').run(target);
    } finally {
        db.close();
    }
}

export type ExportFormat = 'csv' | 'sqlite';

export interface ExportJob {
    /** The dataset's file. */
    source: string;
    /** A file for the copy, and one for what is made; neither is there yet. */
    copy: string;
    target: string;
    format: ExportFormat;
    /** Which table, for CSV. */
    table?: string | undefined;
    /** Bytes of the disk that stay free. */
    reserve: number;
}

const freeOn = (file: string) => {
    const { bavail, bsize } = statfsSync(dirname(file));
    return bavail * bsize;
};

/** Makes an export: the dataset is held for its copy alone, and `copied` says when it no longer is. */
export function makeExport(
    { source, copy, target, format, table, reserve }: ExportJob,
    copied?: () => void,
    free: (file: string) => number = freeOn,
) {
    const room: Room = (bytes) => {
        if (free(target) - bytes < reserve) {
            throw new NoSpace('Too little disk space is left.');
        }
    };
    copyDataset(source, copy);
    copied?.();
    if (format === 'csv') {
        writeCsv(copy, table!, target, room);
    } else {
        writeSqlite(copy, target, room);
    }
    rmSync(copy, { force: true });
}

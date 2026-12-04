/**
 * A person's row writes from a dataset view (CB-451, build step 9), in
 * the engine's write transaction (`DatasetEngine.editCell`, `createRow`):
 *
 * - **A cell edit** is a compare-and-set on one field: the row is read,
 *   and written only while the field still holds what the client read.
 *   A cell already at the new value is left as it is (an outbox replay
 *   that landed before, answered even if the value no longer fits), and
 *   so is one someone changed since (a conflict): neither writes, so
 *   neither takes a stamp.
 * - **A new row** may carry a `createId`: the rows made by one are kept
 *   in `_stamp_creates` for a day, in the same transaction as the row,
 *   so a replay answers the row it made instead of adding another. A key
 *   names a row only until it is reused: two triggers on the table mark an
 *   entry gone when a row takes its key again (an insert, a REPLACE, a key
 *   changed onto it), and an entry whose triggers aren't on the table any
 *   more (it was deleted, renamed or rebuilt) answers gone too.
 *
 * Who wrote is the write's `writer` (`_writer`), so row history names the
 * person on every row the edit replaced, as for every other write.
 */
import type { DatabaseSync, StatementSync } from 'node:sqlite';

import { DataError } from '@socio/foundation/dataspace/data-error';
import type { KeyValue } from '@socio/shared/dataset-views/schema';

import { STAMP_CREATES_TABLE, TRIGGER_PREFIX, bindable, cell, identifier, type guardWrites } from './sql.js';
import { keyColumns, keyOf, readRowStamps } from './stamps.js';

/** A row by its key values in key order, or by its rowid (a key a read couldn't name). */
export type RowRef = { values: readonly KeyValue[] } | { rowid: number | bigint | string };

/** A row as a write read it, in its transaction. Values as `cell` reads them. */
export interface StoredRow {
    keyValues: unknown[];
    /** The key values' SQLite types (`typeof()`): an integer past 2^53 reads as text. */
    keyTypes: string[];
    /** The rowid; undefined for a WITHOUT ROWID table. */
    rowid: unknown;
    values: Record<string, unknown>;
    /** `<generation>.<value>` of the write that last changed it; null when the wire can't name the row. */
    stamp: string | null;
}

export interface CellEdit {
    ref: RowRef;
    field: string;
    /**
     * The value to store, as `bindable` takes it. Called once the cell is
     * known not to hold it already, so a landed replay never depends on it;
     * it may throw a refusal (a `DataError`).
     */
    value: () => unknown;
    /** The cell holds the edit's value already. */
    holds(current: unknown): boolean;
    /** The cell still holds what the client read (`from`). */
    matches(current: unknown): boolean;
}
export type CellEditOutcome = { kind: 'gone' } | { kind: 'same' | 'conflict' | 'written'; row: StoredRow };

export interface RowCreate {
    /**
     * Values by column, as `bindable` takes them; columns left out take
     * their defaults. Called after a replayed create id is looked up, so a
     * replay never depends on them; it may throw a refusal (a `DataError`).
     */
    values: () => Record<string, unknown>;
    /** A client's create id: its row within `since` is answered instead of a new one. */
    replay?: { id: string; user: string; at: number; since: number };
}
export type RowCreateOutcome = { kind: 'taken' } | { kind: 'gone' } | { kind: 'created' | 'replayed'; row: StoredRow };

/**
 * An answer that writes nothing: thrown out of the write so its
 * transaction rolls back (a `DataError`, which the engine passes on as it
 * is), and caught by the engine's method, so it is never sent.
 */
export class NothingWritten<T> extends DataError {
    constructor(readonly outcome: T) {
        super('Nothing to write.', 409);
    }
}

type Guard = ReturnType<typeof guardWrites>;

/**
 * A prepared write that reads integers as BigInt: `run()` answers the
 * connection's last insert rowid, which past 2^53 throws as a number.
 */
function writing(statement: StatementSync) {
    statement.setReadBigInts(true);
    return statement;
}

function rowWhere(keys: readonly string[], ref: RowRef, alias: string | undefined) {
    if ('rowid' in ref) {
        if (!alias) {
            return undefined;
        }
        return { sql: `${identifier(alias, 'column')} = ?`, params: [BigInt(String(ref.rowid))] };
    }
    if (!keys.length || ref.values.length !== keys.length || ref.values.some((v) => v === null)) {
        return undefined;
    }
    return {
        sql: keys.map((k) => `${identifier(k, 'column')} = ?`).join(' AND '),
        params: ref.values.map((v, i) => bindable(v, keys[i])),
    };
}

/** One row by key or rowid, with its stamp, read in the caller's transaction. */
export function findRow(
    db: DatabaseSync,
    table: string,
    ref: RowRef,
    alias: string | undefined,
): StoredRow | undefined {
    const keys = keyColumns(db, table);
    const where = rowWhere(keys, ref, alias);
    if (!where) {
        return undefined;
    }
    const statement = db.prepare(
        `SELECT ${[alias ? identifier(alias, 'column') : 'NULL', ...keys.map((k) => `typeof(${identifier(k, 'column')})`), '*'].join(', ')} FROM ${identifier(table)} WHERE ${where.sql}`,
    );
    statement.setReadBigInts(true);
    statement.setReturnArrays(true);
    const skip = 1 + keys.length;
    const names = statement
        .columns()
        .slice(skip)
        .map((column) => column.name);
    const found = statement.get(...where.params) as unknown as unknown[] | undefined;
    if (!found) {
        return undefined;
    }
    const values = Object.fromEntries(names.map((name, i) => [name, cell(found[skip + i])]));
    const keyValues = keys.map((k) => values[k]);
    const keyTypes = found.slice(1, skip).map(String);
    // Only a key the wire names has a stamp: no NULL, no blob, no integer past 2^53.
    const named = keyValues.every(
        (v, i) => v !== null && typeof v !== 'object' && !(typeof v === 'string' && keyTypes[i] === 'integer'),
    );
    const stamps = named && keys.length ? readRowStamps(db, table, [keyValues as KeyValue[]]) : new Map();
    return {
        keyValues,
        keyTypes,
        rowid: alias ? cell(found[0]) : undefined,
        values,
        stamp: (stamps.values().next().value as string | undefined) ?? null,
    };
}

/** A cell edit's compare-and-set, in a write transaction. */
export function applyCellEdit(
    db: DatabaseSync,
    as: Guard,
    table: string,
    edit: CellEdit,
    alias: string | undefined,
): CellEditOutcome {
    const before = findRow(db, table, edit.ref, alias);
    if (!before) {
        throw new NothingWritten<CellEditOutcome>({ kind: 'gone' });
    }
    if (!(edit.field in before.values)) {
        throw new DataError(`Column "${edit.field}" is not in "${table}".`, 400, 'dataspace.column_not_in_table', {
            column: edit.field,
            table,
        });
    }
    const current = before.values[edit.field];
    if (edit.holds(current)) {
        throw new NothingWritten<CellEditOutcome>({ kind: 'same', row: before });
    }
    const to = edit.value();
    if (!edit.matches(current)) {
        throw new NothingWritten<CellEditOutcome>({ kind: 'conflict', row: before });
    }
    const where = rowWhere(keyColumns(db, table), edit.ref, alias)!;
    // OR ABORT: a column's own ON CONFLICT REPLACE would delete the row
    // holding the value, and IGNORE would answer written for nothing.
    const update = as('dml', () =>
        db.prepare(
            `UPDATE OR ABORT ${identifier(table)} SET ${identifier(edit.field, 'column')} = ? WHERE ${where.sql}`,
        ),
    );
    if (Number(writing(update).run(bindable(to, edit.field), ...where.params).changes) !== 1) {
        throw new DataError(
            `The edit of "${edit.field}" changed no row of "${table}".`,
            400,
            'dataspace.database_error',
        );
    }
    return { kind: 'written', row: findRow(db, table, edit.ref, alias)! };
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
const createsTrigger = (kind: 'insert' | 'update', table: string) => `${TRIGGER_PREFIX}creates_${kind}_${table}`;

/** The key a row is stored under (`keyOf`, as row stamps hold it), read in the caller's transaction. */
function storedKey(db: DatabaseSync, table: string, keys: readonly string[], ref: RowRef, alias: string | undefined) {
    const where = rowWhere(keys, ref, alias);
    if (!where) {
        return undefined;
    }
    const found = db
        .prepare(`SELECT ${keyOf('r', keys)} AS k FROM ${identifier(table)} AS r WHERE ${where.sql}`)
        .get(...where.params) as { k: string } | undefined;
    return found?.k;
}

/** Both of a table's create-id triggers are on it (not on a table it was renamed to, nor dropped with a rebuild). */
function createsGuarded(db: DatabaseSync, table: string) {
    const on = db.prepare("SELECT tbl_name AS t FROM sqlite_master WHERE type = 'trigger' AND name = ?");
    return (['insert', 'update'] as const).every(
        (kind) => (on.get(createsTrigger(kind, table)) as { t: string } | undefined)?.t === table,
    );
}

/**
 * Puts a table's create-id triggers on it, when they aren't: an insert
 * or a key change onto a recorded row's key marks its entry gone (a key
 * reused names another row). Entries recorded before they were lost are
 * marked gone too (kept until their day is over, so a replay of one still
 * answers gone), and a trigger by their name left on a renamed table goes.
 */
function guardCreates(db: DatabaseSync, table: string, keys: readonly string[]) {
    if (createsGuarded(db, table)) {
        return;
    }
    writing(db.prepare(`UPDATE ${STAMP_CREATES_TABLE} SET gone = 1 WHERE tableName = ?`)).run(table);
    const mark = (row: string) =>
        `UPDATE ${STAMP_CREATES_TABLE} SET gone = 1 WHERE tableName = '${table.replaceAll("'", "''")}' AND rowKey = ${keyOf(row, keys)};`;
    const insert = quoted(createsTrigger('insert', table));
    const update = quoted(createsTrigger('update', table));
    db.exec(
        `DROP TRIGGER IF EXISTS ${insert}; DROP TRIGGER IF EXISTS ${update};
      CREATE TRIGGER ${insert} AFTER INSERT ON ${quoted(table)} BEGIN ${mark('new')} END;
      CREATE TRIGGER ${update} AFTER UPDATE ON ${quoted(table)} WHEN ${keyOf('old', keys)} IS NOT ${keyOf('new', keys)} BEGIN ${mark('new')} END;`,
    );
}

/** A new row, or the one a replayed create id made, in a write transaction. */
export function applyRowCreate(
    db: DatabaseSync,
    as: Guard,
    table: string,
    create: RowCreate,
    alias: string | undefined,
): RowCreateOutcome {
    const { replay } = create;
    const keys = keyColumns(db, table);
    if (replay) {
        db.exec(
            `CREATE TABLE IF NOT EXISTS ${STAMP_CREATES_TABLE} (tableName TEXT NOT NULL, userId TEXT NOT NULL, createId TEXT NOT NULL, ref TEXT NOT NULL, rowKey TEXT NOT NULL, gone INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, PRIMARY KEY (tableName, userId, createId)) WITHOUT ROWID;
          CREATE INDEX IF NOT EXISTS ${STAMP_CREATES_TABLE}_by_key ON ${STAMP_CREATES_TABLE} (tableName, rowKey);`,
        );
        const made = db
            .prepare(
                `SELECT ref, rowKey, gone FROM ${STAMP_CREATES_TABLE} WHERE tableName = ? AND userId = ? AND createId = ? AND at >= ?`,
            )
            .get(table, replay.user, replay.id, replay.since) as
            | { ref: string; rowKey: string; gone: number }
            | undefined;
        if (made) {
            // The row it made, while its key still names that row.
            const ref = JSON.parse(made.ref) as RowRef;
            const same =
                !made.gone &&
                keys.length > 0 &&
                createsGuarded(db, table) &&
                storedKey(db, table, keys, ref, alias) === made.rowKey;
            const row = same ? findRow(db, table, ref, alias) : undefined;
            throw new NothingWritten<RowCreateOutcome>(row ? { kind: 'replayed', row } : { kind: 'gone' });
        }
    }
    const values = create.values();
    if (keys.length && keys.every((k) => values[k] !== undefined && values[k] !== null)) {
        if (findRow(db, table, { values: keys.map((k) => values[k] as KeyValue) }, alias)) {
            throw new NothingWritten<RowCreateOutcome>({ kind: 'taken' });
        }
    }
    const names = Object.keys(values);
    const insert = as('dml', () =>
        db.prepare(
            names.length
                ? `INSERT OR ABORT INTO ${identifier(table)} (${names.map((n) => identifier(n, 'column')).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
                : `INSERT OR ABORT INTO ${identifier(table)} DEFAULT VALUES`,
        ),
    );
    // OR ABORT, as for an edit: a column's own REPLACE or IGNORE never
    // deletes another row or adds none; a rowid past 2^53 reads back exactly.
    const result = writing(insert).run(...names.map((name) => bindable(values[name], name)));
    if (Number(result.changes) !== 1) {
        throw new DataError(`The new row of "${table}" was not added.`, 400, 'dataspace.database_error');
    }
    const row = alias
        ? findRow(db, table, { rowid: String(result.lastInsertRowid) }, alias)
        : findRow(db, table, { values: keys.map((k) => values[k] as KeyValue) }, alias);
    if (!row) {
        throw new Error('A new row could not be read back in its own transaction.');
    }
    if (replay && keys.length) {
        // By key when the key names it (a rowid may change on VACUUM), else by rowid.
        const byKey = row.keyValues.every((v) => v !== null && (typeof v === 'string' || typeof v === 'number'));
        const ref: RowRef = byKey ? { values: row.keyValues as KeyValue[] } : { rowid: String(row.rowid) };
        const rowKey = storedKey(db, table, keys, ref, alias);
        if (rowKey === undefined) {
            throw new Error('A new row could not be read back in its own transaction.');
        }
        guardCreates(db, table, keys);
        writing(db.prepare(`DELETE FROM ${STAMP_CREATES_TABLE} WHERE at < ?`)).run(replay.since);
        writing(
            db.prepare(
                `INSERT INTO ${STAMP_CREATES_TABLE} (tableName, userId, createId, ref, rowKey, at) VALUES (?, ?, ?, ?, ?, ?)`,
            ),
        ).run(table, replay.user, replay.id, JSON.stringify(ref), rowKey, replay.at);
    }
    return { kind: 'created', row };
}

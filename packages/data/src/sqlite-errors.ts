/**
 * What a failed statement's error says about SQLite, without its values:
 * the result code `node:sqlite` reported, wherever it sits in the error's
 * `cause` chain (Drizzle wraps it in a `DrizzleQueryError`, whose message
 * carries the statement's parameters, so that message is never read here).
 */

/** SQLite's result codes this names; any other is `SQLITE_<n>`. */
const CODE_NAMES: Record<number, string> = {
    1: 'SQLITE_ERROR',
    5: 'SQLITE_BUSY',
    6: 'SQLITE_LOCKED',
    8: 'SQLITE_READONLY',
    10: 'SQLITE_IOERR',
    11: 'SQLITE_CORRUPT',
    13: 'SQLITE_FULL',
    14: 'SQLITE_CANTOPEN',
    19: 'SQLITE_CONSTRAINT',
    261: 'SQLITE_BUSY_RECOVERY',
    262: 'SQLITE_LOCKED_SHAREDCACHE',
    517: 'SQLITE_BUSY_SNAPSHOT',
    773: 'SQLITE_BUSY_TIMEOUT',
};

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
/** How deep a `cause` chain is followed. */
const MAX_DEPTH = 8;

export interface SqliteFailure {
    /** The result code, extended where SQLite gave one (517: SQLITE_BUSY_SNAPSHOT). */
    errcode: number;
    /** Its name: `SQLITE_BUSY`, `SQLITE_BUSY_SNAPSHOT`, `SQLITE_<n>` for one not named here. */
    name: string;
}

/** The errors in `error`'s `cause` chain, `error` first. */
export function causeChain(error: unknown): unknown[] {
    const chain: unknown[] = [];
    let current: unknown = error;
    while (current !== undefined && current !== null && chain.length < MAX_DEPTH && !chain.includes(current)) {
        chain.push(current);
        current = (current as { cause?: unknown }).cause;
    }
    return chain;
}

/** The SQLite result in `error` or its causes, if any. */
export function sqliteFailureOf(error: unknown): SqliteFailure | undefined {
    for (const link of causeChain(error)) {
        const errcode = (link as { errcode?: unknown }).errcode;
        if (typeof errcode === 'number' && Number.isInteger(errcode)) {
            return { errcode, name: CODE_NAMES[errcode] ?? CODE_NAMES[errcode & 0xff] ?? `SQLITE_${errcode}` };
        }
    }
    return undefined;
}

/**
 * Whether `error`, or one of its causes, is SQLite's busy or locked result
 * (extended codes such as SQLITE_BUSY_SNAPSHOT included): another
 * connection held a lock the statement needed, so it did not run.
 */
export function isBusyFailure(error: unknown): boolean {
    const failure = sqliteFailureOf(error);
    const primary = failure ? failure.errcode & 0xff : undefined;
    return primary === SQLITE_BUSY || primary === SQLITE_LOCKED;
}

/**
 * A failed Drizzle statement's verb and first table (`insert data_audit`),
 * from the SQL text the app wrote, never its parameters; undefined when
 * there is none or it doesn't read as one.
 */
export function statementShapeOf(error: unknown): string | undefined {
    for (const link of causeChain(error)) {
        const query = (link as { query?: unknown }).query;
        if (typeof query !== 'string') {
            continue;
        }
        const verb =
            /^\s*(select|insert|update|delete|replace|with|begin|commit|rollback|savepoint|release|pragma)\b/i.exec(
                query,
            )?.[1];
        if (!verb) {
            return undefined;
        }
        const table = /\b(?:from|into|update)\s+["`[]?([A-Za-z_][A-Za-z0-9_]*)/i.exec(query)?.[1];
        return table ? `${verb.toLowerCase()} ${table}` : verb.toLowerCase();
    }
    return undefined;
}

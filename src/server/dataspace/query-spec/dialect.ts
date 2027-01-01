/**
 * What differs between the engines a query spec compiles to (CB-452):
 * SQLite for transactional tables (`./sqlite.ts`), DuckDB for analytical
 * ones (`./duckdb.ts`). The compiler (`./compile.ts`) writes one statement
 * shape for both and asks the dialect only for what each engine spells
 * differently: reading a stored cell, text and list matching, days and
 * buckets, the calendar, null ordering and parameters.
 *
 * Every function takes SQL the compiler wrote (column aliases, bound
 * parameters) and a column's base type (`baseColumnType`), never a value
 * a person sent. SQLite's cells carry their own type, so it ignores the
 * declared one; DuckDB's columns are typed, so it reads by it.
 */
import type { DateBucket } from '@socio/shared/dataset-query/spec';

export type ListOp = 'has_any_of' | 'has_all_of' | 'has_none_of';

export interface Dialect {
    readonly engine: 'sqlite' | 'duckdb';
    /** The n-th bound value (from 1). */
    param(n: number): string;
    /**
     * The table a statement reads, its name quoted already, so that no step of the statement can be meant: a
     * person may call a table `q3` too.
     */
    table(quoted: string): string;
    /** A row's key when its table has no primary key. */
    readonly rowKey: string;
    /** The same, where each row can tell it by itself; not of a table with these columns (undefined). */
    rowPlace?(columns: ReadonlyArray<{ name: string }>): string | undefined;
    /** One value that orders rows as these ORDER BY terms do. */
    sortKey?(terms: readonly string[]): string;
    /** `q0`'s copy of a column an instant is read from, trimmed, when the engine reads instants from text. */
    instantText?(column: string): string;

    /** A column as a view's row shows it. */
    shown(c: string, type: string): string;
    /** `cellNumber`. */
    numberOf(c: string, type: string): string;
    /** A number cell exactly, when `numberOf` rounds it (DuckDB's decimals): its digits as text. */
    exactOf?(c: string, type: string): string | undefined;
    /** `cellDay`, as `YYYY-MM-DD` text. */
    dayOf(c: string, type: string): string;
    /**
     * A condition on a stored date column that holds for every row whose day,
     * in any time zone, is in the range, and spares the engine reading most
     * others: none when the column isn't one it can skip by. Rows it lets
     * through still go through the exact condition.
     */
    nearDays?(column: string, type: string, range: { from: string | null; to: string | null }): string | undefined;
    /** `cellInstant`, as ms since the epoch; `s` is `instantText`'s column, when there is one. */
    instantOf(c: string, s: string, type: string): string;
    /** `isChecked`. */
    checkedOf(c: string, type: string): string;
    /** Null or `''`: empty for every kind that isn't a list. */
    isBlank(c: string, type: string): string;
    /** The value as JavaScript's `String()` spells it, for ids compared as text. */
    textOf(c: string, type: string): string;
    /** Whether the cell is a number (numbers sort before text). */
    isNumber(c: string, type: string): string;
    /** ASCII lower case, as the evaluator's `fold`. */
    lower(c: string, type: string): string;
    /** The same of a text, writing `c` once: for one that is long or costly to work out. */
    lowerOnce(c: string): string;
    /**
     * The name of the person whose id is `id`, a text; the id itself for one who isn't among `people`, which has
     * some. `join`: puts a join after the table the rows come from, and answers the number that sets its columns apart.
     */
    nameOf(
        id: string,
        people: ReadonlyArray<{ id: string; name: string }>,
        bind: (value: string) => string,
        join: (sql: (n: number) => string) => number,
    ): string;
    /** Text compared by its bytes. */
    binary(c: string): string;
    /** Whether folded text ends with a bound value. */
    endsWith(low: string, p: string): string;
    /** A list cell (`cellItems`) with no items. */
    noItems(c: string, type: string): string;
    /** A list cell against the bound values `wanted`, distinct. */
    hasItems(op: ListOp, c: string, type: string, wanted: string[]): string;

    /**
     * A grouping by element (`each`): the rows of `from`, once per distinct
     * element of the JSON array in column `c` (a text or number, as text,
     * spelled as `hasItems` reads it) in column `alias`, and once with a
     * null `alias` when the row has none: null, `[]`, an array holding an
     * object or an array, anything that isn't a JSON array.
     */
    eachElement(from: string, c: string, type: string, alias: string): string;
    /** The rows `eachElement` puts under the bound element `p`, or under none for `null`. */
    holdsElement(c: string, type: string, p: string | null): string;

    /** The calendar day of an instant (ms, the zone's offset already added). */
    localDay(ms: string): string;
    /** A day's bucket start (`bucketStart`); weeks start on Monday. */
    bucketOf(day: string, bucket: DateBucket): string;
    /** A bucket's place in a window: how many buckets after `first` (a bucket start) it starts. */
    bucketPlace(b: string, first: string, bucket: DateBucket): string;
    /**
     * A CTE `name(c_b, c_i)`: the buckets from `first` through the one
     * holding `last`, each with its place, at most `max + 1` of them (one
     * past the cap, so a fill past it is seen and refused).
     */
    calendar(name: string, first: string, last: string, bucket: DateBucket, max: number): string;
    /**
     * The integer type a declared column type is read as, when its values
     * are whole numbers held otherwise (DuckDB's `DECIMAL(p,0)`): the
     * compiler then reads it as an INTEGER column.
     */
    wholeNumbers?(declared: string): string | undefined;
    /** Equal, nulls included. */
    same(a: string, b: string): string;
    /**
     * A step of a statement (`name AS (select)`) whose columns are worked out once for each of its rows, as they
     * are read and without keeping any. Left out by an engine that does so by itself.
     */
    once?(name: string, select: string): string;
    /** A number as a floating-point one, for division. */
    real(x: string): string;
    /**
     * A derived measure's addition, subtraction or multiplication. `int`
     * operands are exact integers (counts, sums and extremes of INTEGER
     * columns, and arithmetic over them), as SQLite keeps them; the rest
     * are floating point (bound constants are REAL in SQLite).
     */
    arith(op: 'add' | 'sub' | 'mul', parts: Array<{ sql: string; int: boolean }>): string;
    /**
     * The aggregate for a sum or an average (also a running sum): over
     * floating-point values, one with SQLite's compensated summation, so
     * 1e16 + 1 - 1e16 is 1, not 0.
     */
    total(op: 'sum' | 'avg', int: boolean): string;
    /**
     * Over how many of the rows behind a figure it decides what is asked of them all (`BehindAsked`), when that takes
     * long: past it, it decides nothing. While SQLite reads, what is written to the same dataset waits.
     */
    mostDecided?: number;
    /** One ORDER BY term with SQLite's null order (nulls first ascending, last descending). */
    orderTerm(term: string): string;
}

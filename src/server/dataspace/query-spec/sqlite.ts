/**
 * SQLite expressions for field values (CB-451): how the
 * compiler reads a stored cell as a number, a day, an instant, a list or
 * a checkbox. Each one is the SQL twin of a reader in
 * `@socio/shared/dataset-views/format` (`cellNumber`, `cellDay`,
 * `cellInstant`, `cellItems`, `isChecked`), so a filter computed here and
 * one computed by a client's evaluator agree on every value
 * (`tests/dataset-query-crosscheck.test.ts` holds them to it).
 *
 * Every function takes SQL that names a column alias the compiler made;
 * none takes a value a person sent. Constants are SQL literals the
 * compiler wrote; values are bound by the caller.
 */
import type { DateBucket } from '@socio/shared/dataset-query/spec';

import type { Dialect } from './dialect.js';

/** The characters JavaScript's `String.prototype.trim` removes. */
const JS_SPACE =
    'char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)';
const DIGIT = '[0-9]';
const DATE_GLOB = `'${DIGIT}${DIGIT}${DIGIT}${DIGIT}-${DIGIT}${DIGIT}-${DIGIT}${DIGIT}'`;
const DATETIME_GLOB = `'${DIGIT}${DIGIT}${DIGIT}${DIGIT}-${DIGIT}${DIGIT}-${DIGIT}${DIGIT}[T ]${DIGIT}${DIGIT}:${DIGIT}${DIGIT}*'`;

/** A text cell trimmed as JavaScript trims; null for any other type. */
export const trimmedText = (c: string) => `CASE WHEN typeof(${c}) = 'text' THEN trim(${c}, ${JS_SPACE}) END`;

/** Null or `''`: empty for every kind that isn't a list (`isEmpty`). */
export const isBlank = (c: string) => `(${c} IS NULL OR ${c} COLLATE BINARY = '')`;

/**
 * `cellNumber`: a number, or text that is a JSON number with spaces
 * around it. `json_valid` (RFC 8259 by default) and the character check
 * hold it to exactly the JSON number grammar.
 */
export function numberOf(c: string) {
    const t = `trim(${c}, ' ')`;
    return `CASE typeof(${c}) WHEN 'integer' THEN ${c} WHEN 'real' THEN ${c} WHEN 'text' THEN CASE WHEN ${t} <> '' AND ${t} NOT GLOB '*[^0-9eE.+-]*' AND json_valid(${t}) AND json_type(${t}) IN ('integer', 'real') THEN CAST(${t} AS REAL) END END`;
}

/**
 * `cellDay`: a `date` cell's calendar day. A number is ms since the epoch
 * (its UTC day); text starts with a real `YYYY-MM-DD` (years 0100 on, as
 * JavaScript's `Date.UTC` reads years below 100 as 19xx).
 */
export function dayOf(c: string) {
    const d = `substr(${c}, 1, 10)`;
    return `CASE WHEN typeof(${c}) IN ('integer', 'real') THEN CASE WHEN abs(${c}) <= 8.64e15 THEN date(${c} / 1000.0, 'unixepoch') END WHEN typeof(${c}) = 'text' AND ${d} GLOB ${DATE_GLOB} AND substr(${c}, 1, 2) <> '00' AND date(${d}) = ${d} THEN ${d} END`;
}

/**
 * `cellInstant`: a `datetime` cell as ms since the epoch. A number is
 * one already; text is `YYYY-MM-DD` (midnight UTC) or `YYYY-MM-DD[T ]HH:MM`
 * with optional seconds and fraction and an optional `Z`, `+HH:MM` or
 * `+HHMM`, and without an offset it is UTC. Fractions past milliseconds
 * are cut, as `Date.parse` cuts them. `s` is the cell trimmed
 * (`trimmedText`), `c` the cell itself.
 */
export function instantOf(c: string, s: string) {
    // Named once each through nested selects: the rest after HH:MM, the
    // zone's length, and the seconds and fraction between them.
    const zone = `CASE WHEN r GLOB '*[Zz]' THEN 1 WHEN r GLOB '*[+-]${DIGIT}${DIGIT}:${DIGIT}${DIGIT}' THEN 6 WHEN r GLOB '*[+-]${DIGIT}${DIGIT}${DIGIT}${DIGIT}' THEN 5 ELSE 0 END`;
    // The offset in ms, worked out here rather than by SQLite, whose range for offsets varies by version.
    const offsetMs = `CASE WHEN z >= 5 THEN (CASE substr(r, -z, 1) WHEN '-' THEN -1 ELSE 1 END) * (CAST(substr(r, -z + 1, 2) AS INTEGER) * 60 + CAST(substr(r, -2) AS INTEGER)) * 60000 ELSE 0 END`;
    const secondsOk = `(m = '' OR m GLOB ':${DIGIT}${DIGIT}' OR (m GLOB ':${DIGIT}${DIGIT}.${DIGIT}*' AND substr(m, 5) NOT GLOB '*[^0-9]*'))`;
    // The clock as Date.parse holds it, whatever the SQLite version forgives:
    // hours to 23, or 24:00 exactly; minutes and seconds to 59; offsets to 23:59.
    const clockOk = `(substr(s, 15, 2) <= '59' AND (m = '' OR substr(m, 2, 2) <= '59') AND (substr(s, 12, 2) < '24' OR (substr(s, 12, 2) = '24' AND substr(s, 15, 2) = '00' AND (m = '' OR substr(m, 2) NOT GLOB '*[^0.]*'))) AND (z < 5 OR (substr(r, -z + 1, 2) <= '23' AND substr(r, -2) <= '59')))`;
    const fraction = `CASE WHEN length(m) > 4 THEN CAST(substr(substr(m, 5) || '00', 1, 3) AS INTEGER) ELSE 0 END`;
    const parsed = `(SELECT CASE WHEN ${secondsOk} AND ${clockOk} THEN unixepoch(substr(s, 1, 10) || 'T' || substr(s, 12, 5) || substr(m, 1, 3) || 'Z') * 1000 + ${fraction} - ${offsetMs} END FROM (SELECT s, r, z, substr(r, 1, length(r) - z) AS m FROM (SELECT s, r, ${zone} AS z FROM (SELECT ${s} AS s, substr(${s}, 17) AS r))))`;
    return `CASE WHEN typeof(${c}) IN ('integer', 'real') THEN CASE WHEN abs(${c}) <= 8.64e15 THEN ${c} END WHEN ${s} GLOB ${DATE_GLOB} THEN unixepoch(${s}) * 1000 WHEN ${s} GLOB ${DATETIME_GLOB} THEN ${parsed} END`;
}

/** `isChecked`: `true` (stored 1), `1`, `"1"` or `"true"`. */
export const checkedOf = (c: string) =>
    `(CASE WHEN typeof(${c}) IN ('integer', 'real') THEN ${c} = 1 WHEN typeof(${c}) = 'text' THEN ${c} COLLATE BINARY IN ('1', 'true') ELSE 0 END)`;

/**
 * `cellItems` as JSON text for `json_each`: an array's items, stored as
 * JSON text (`'[ ]'` too), or one item for any other non-empty text or a
 * number. Only text and number items count (`ITEM_TYPES`).
 */
export const itemsOf = (c: string) =>
    `CASE WHEN ${c} IS NULL OR typeof(${c}) = 'blob' OR ${c} = '' THEN '[]' WHEN typeof(${c}) = 'text' AND json_valid(${c}) AND json_type(${c}) = 'array' THEN ${c} ELSE json_array(${c}) END`;
export const ITEM_TYPES = `type IN ('text', 'integer', 'real')`;

/** Zeros for `jsNumber`'s layout: at most 20 after the digits, 5 after the point. */
const ZEROS = `'000000000000000000000'`;
const series = (from: number, to: number) =>
    `(SELECT column1 AS k FROM (VALUES ${Array.from({ length: to - from + 1 }, (_, i) => `(${from + i})`).join(', ')}))`;

/**
 * A positive REAL's shortest spelling as `d.ddde±x` text, the same on
 * both engines (DuckDB's twin is in `./duckdb.ts`): the fewest
 * significant digits whose decimal reads back as the same number. Up to
 * 15 digits that decimal is unique, so the engine's own rounding gives it
 * (SQLite's `printf` is off by one in the last digit only next to a tie,
 * where no such decimal reads back). With 16 or 17, several decimals may
 * read back and SQLite's rounding may miss the nearest, so it is the
 * middle one of those that read back (the lower of two middle ones),
 * searched around the engine's rounding: the nearest to the number,
 * as JavaScript picks, except at the edges of that range.
 */
function shortestE(x: string) {
    const fits = (t: string) => `CAST(${t} AS REAL) = ${x}`;
    const short = `(SELECT printf('%!.*e', k - 1, ${x}) AS t FROM ${series(1, 15)} WHERE ${fits(`printf('%!.*e', k - 1, ${x})`)} ORDER BY k LIMIT 1)`;
    const long = (k: number) => {
        // The rounding's digits (padded: SQLite's '!' drops trailing zeros) and exponent.
        const base = `printf('%!.*e', ${k - 1}, ${x})`;
        const digits = `CAST(substr(replace(substr(b, 1, instr(b, 'e') - 1), '.', '') || ${ZEROS}, 1, ${k}) AS INTEGER)`;
        const exp = `CAST(substr(b, instr(b, 'e') + 1) AS INTEGER)`;
        const text = `(substr(CAST(d + k AS TEXT), 1, 1) || '.' || substr(CAST(d + k AS TEXT), 2) || 'e' || e)`;
        // The middle of the decimals that read back (the lower of two), the nearest to the number but at its edges.
        const fitting = `SELECT ${text} AS t, row_number() OVER (ORDER BY k) AS r, count(*) OVER () AS c FROM (SELECT ${digits} AS d, ${exp} AS e FROM (SELECT ${base} AS b)), ${series(-25, 25)} WHERE d + k >= ${10 ** (k - 1)} AND d + k < ${10 ** k} AND ${fits(text)}`;
        return `(SELECT t FROM (${fitting}) WHERE r = (c + 1) / 2)`;
    };
    return `coalesce(${short}, ${long(16)}, ${long(17)})`;
}

/**
 * A REAL as JavaScript's `String()` lays out its shortest spelling
 * (`shortestE`): `0.1`, `100`, `10000000000000000000`, `1e+21`, `2.5e-7`.
 * It is how a list item or array element is spelled on both engines, so
 * filters and groupings by element agree; the client's `cellItems` spells
 * numbers so too (every number with up to 15 digits alike). Not SQLite's
 * own REAL text, which changes with SQLite's version. Null for an infinity.
 */
export function jsNumber(x: string) {
    const n = `(e + 1)`;
    const layout = `CASE WHEN length(d) <= ${n} AND ${n} <= 21 THEN d || substr(${ZEROS}, 1, ${n} - length(d)) WHEN ${n} > 0 AND ${n} <= 21 THEN substr(d, 1, ${n}) || '.' || substr(d, ${n} + 1) WHEN ${n} > -6 AND ${n} <= 0 THEN '0.' || substr(${ZEROS}, 1, -${n}) || d ELSE substr(d, 1, 1) || CASE WHEN length(d) > 1 THEN '.' || substr(d, 2) ELSE '' END || 'e' || CASE WHEN e >= 0 THEN '+' ELSE '-' END || abs(e) END`;
    return `(CASE WHEN ${x} = 0 THEN '0' ELSE (SELECT CASE WHEN ${x} < 0 THEN '-' ELSE '' END || ${layout} FROM (SELECT rtrim(replace(substr(s, 1, instr(s, 'e') - 1), '.', ''), '0') AS d, CAST(substr(s, instr(s, 'e') + 1) AS INTEGER) AS e FROM (SELECT ${shortestE(`abs(${x})`)} AS s) WHERE s IS NOT NULL)) END)`;
}
/**
 * Whether two items have the same text (`itemText`), spelling a REAL only
 * when it is compared with text: two items of one type, or two numbers,
 * are the same text exactly when they are equal.
 */
const sameItem = (a: string, b: string) =>
    `(CASE WHEN typeof(${a}) = typeof(${b}) OR (typeof(${a}) <> 'text' AND typeof(${b}) <> 'text') THEN ${a} = ${b} ELSE ${itemText(a)} = ${itemText(b)} END)`;
/** A list item's text (`ITEM_TYPES`): text as is, an integer's digits, a REAL as `jsNumber` spells it. */
export const itemText = (v: string) =>
    `(CASE typeof(${v}) WHEN 'real' THEN ${jsNumber(v)} ELSE CAST(${v} AS TEXT) END)`;
/** A list cell with no items. */
export const noItems = (c: string) => `NOT EXISTS (SELECT 1 FROM json_each(${itemsOf(c)}) WHERE ${ITEM_TYPES})`;

/**
 * Whether a cell is a JSON array of scalars, the only value a grouping by
 * element (`each`) reads: text that is valid JSON, an array, and holds no
 * object or array. `json_type` is reached only on valid JSON.
 */
export const scalarArray = (c: string) =>
    `(CASE WHEN typeof(${c}) = 'text' AND json_valid(${c}) THEN json_type(${c}) = 'array' AND NOT EXISTS (SELECT 1 FROM json_each(${c}) WHERE type IN ('object', 'array')) ELSE 0 END)`;
/** A scalar array's elements for `json_each`, or none. */
const elementsOf = (c: string) => `CASE WHEN ${scalarArray(c)} THEN ${c} ELSE '[]' END`;

/** A day's bucket start (`bucketStart`). Weeks start on Monday. */
export function bucketOf(day: string, bucket: DateBucket) {
    switch (bucket) {
        case 'day':
            return day;
        case 'week':
            return `date(${day}, '-' || ((CAST(strftime('%w', ${day}) AS INTEGER) + 6) % 7) || ' days')`;
        case 'month':
            return `strftime('%Y-%m-01', ${day})`;
        case 'quarter':
            return `(strftime('%Y', ${day}) || '-' || printf('%02d', ((CAST(strftime('%m', ${day}) AS INTEGER) - 1) / 3) * 3 + 1) || '-01')`;
        case 'year':
            return `strftime('%Y-01-01', ${day})`;
    }
}

/** The start of the bucket after the one starting on `start`. */
export function nextBucket(start: string, bucket: DateBucket) {
    const step = { day: '+1 day', week: '+7 days', month: '+1 month', quarter: '+3 months', year: '+1 year' }[bucket];
    return `date(${start}, '${step}')`;
}

/**
 * A value as JavaScript's `String()` spells it, for ids compared as text:
 * a whole real as an integer (`5.0` is `"5"`), anything else as SQLite
 * casts it.
 */
export const textOf = (c: string) =>
    `CASE WHEN typeof(${c}) = 'real' AND ${c} = CAST(${c} AS INTEGER) AND abs(${c}) < 1e15 THEN CAST(CAST(${c} AS INTEGER) AS TEXT) ELSE CAST(${c} AS TEXT) END`;

/**
 * SQLite as the compiler's dialect (`./dialect.ts`): cells carry their own
 * type, so the declared one is ignored and each reader checks `typeof`.
 */
export const SQLITE: Dialect = {
    engine: 'sqlite',
    param: (n) => `?${n}`,
    rowKey: 't.rowid',
    instantText: trimmedText,
    shown: (c) => c,
    numberOf: (c) => numberOf(c),
    dayOf: (c) => dayOf(c),
    instantOf: (c, s) => instantOf(c, s),
    checkedOf: (c) => checkedOf(c),
    isBlank: (c) => isBlank(c),
    textOf: (c) => textOf(c),
    isNumber: (c) => `typeof(${c}) IN ('integer', 'real')`,
    lower: (c) => `lower(${c})`,
    binary: (c) => `${c} COLLATE BINARY`,
    endsWith: (low, p) => `length(${low}) >= length(${p}) AND substr(${low}, -length(${p})) = ${p}`,
    noItems: (c) => noItems(c),
    hasItems(op, c, _type, wanted) {
        const matching = `FROM json_each(${itemsOf(c)}) WHERE ${ITEM_TYPES} AND ${itemText('value')} IN (${wanted.join(', ')})`;
        switch (op) {
            case 'has_any_of':
                return `EXISTS (SELECT 1 ${matching})`;
            case 'has_none_of':
                return `NOT EXISTS (SELECT 1 ${matching})`;
            case 'has_all_of':
                return `((SELECT count(DISTINCT ${itemText('value')}) ${matching}) = ${wanted.length})`;
        }
    },
    eachElement(from, c, _type, alias) {
        const col = `${from}.${c}`;
        // The first of equal elements only, so a row counts once under each.
        const first = `NOT EXISTS (SELECT 1 FROM json_each(${col}) AS p WHERE p.key < e.key AND p.${ITEM_TYPES} AND ${sameItem('p.value', 'e.value')})`;
        return `SELECT ${from}.*, CASE WHEN e.key IS NOT NULL THEN ${itemText('e.value')} END AS ${alias} FROM ${from} LEFT JOIN json_each(${elementsOf(col)}) AS e ON e.${ITEM_TYPES} AND ${itemText('e.value')} IS NOT NULL AND ${first}`;
    },
    holdsElement(c, _type, p) {
        const matching = `FROM json_each(${elementsOf(c)}) WHERE ${ITEM_TYPES} AND ${itemText('value')} ${p === null ? 'IS NOT NULL' : `= ${p}`}`;
        return p === null ? `NOT EXISTS (SELECT 1 ${matching})` : `EXISTS (SELECT 1 ${matching})`;
    },
    localDay: (ms) => `date((${ms}) / 1000.0, 'unixepoch')`,
    bucketOf,
    bucketPlace(b, f, bucket) {
        const months = (d: string) =>
            `(CAST(strftime('%Y', ${d}) AS INTEGER) * 12 + CAST(strftime('%m', ${d}) AS INTEGER))`;
        switch (bucket) {
            case 'day':
                return `CAST(round(julianday(${b}) - julianday(${f})) AS INTEGER)`;
            case 'week':
                return `CAST(round((julianday(${b}) - julianday(${f})) / 7) AS INTEGER)`;
            case 'month':
                return `(${months(b)} - ${months(f)})`;
            case 'quarter':
                return `((${months(b)} - ${months(f)}) / 3)`;
            case 'year':
                return `(CAST(strftime('%Y', ${b}) AS INTEGER) - CAST(strftime('%Y', ${f}) AS INTEGER))`;
        }
    },
    calendar: (name, first, last, bucket, max) =>
        `${name}(c_b, c_i) AS (SELECT ${first}, 0 WHERE ${first} IS NOT NULL UNION ALL SELECT ${nextBucket('c_b', bucket)}, c_i + 1 FROM ${name} WHERE ${nextBucket('c_b', bucket)} <= ${last} LIMIT ${max + 1})`,
    same: (a, b) => `${a} IS ${b}`,
    real: (x) => `(${x}) * 1.0`,
    total: (op) => op,
    arith: (op, parts) => `(${parts.map((p) => p.sql).join({ add: ' + ', sub: ' - ', mul: ' * ' }[op])})`,
    orderTerm: (term) => term,
};

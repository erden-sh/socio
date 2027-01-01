/**
 * DuckDB as the query spec compiler's dialect (CB-452), for analytical
 * tables: the same statement as SQLite's (`./sqlite.ts`), with each
 * engine-specific piece spelled for DuckDB. It is run by the analytics
 * process (`../analytics/`), never in the app.
 *
 * Analytical columns are typed (`ANALYTICAL_COLUMN_TYPES`): TEXT,
 * INTEGER, REAL, DECIMAL, BOOLEAN, DATE, TIMESTAMP and JSON, so each
 * reader works from the declared type rather than checking every cell.
 * The readers keep the evaluator's meaning (`cellNumber`, `cellDay`,
 * `cellInstant`, `cellItems`, `isChecked`) for every type a field kind
 * may sit on (`KIND_COLUMN_TYPES`); a type no kind puts there reads as
 * empty.
 *
 * - Numbers: DECIMAL is read as DOUBLE, so measures come back as numbers,
 *   as SQLite's do, never as the exact text DuckDB gives decimals.
 * - Days are `YYYY-MM-DD` text, as in SQLite, so the compiler compares,
 *   buckets and keys them the same way for both engines.
 * - Zones: local days use the same offsets SQLite's statement does
 *   (`zoneStretches`, bound as values), not DuckDB's ICU time zones, so
 *   both engines and the client agree on every instant.
 * - Nulls sort as SQLite sorts them: first ascending, last descending.
 */
import { addDays } from '@socio/shared/dataset-query/dates';
import type { DateBucket } from '@socio/shared/dataset-query/spec';

import { hidesRowPlace, ROW_PLACE } from '../analytics/declare.js';

import type { Dialect } from './dialect.js';

const NUMERIC = new Set(['INTEGER', 'REAL', 'DECIMAL', 'NUMERIC']);
const TEXTUAL = new Set(['TEXT', 'JSON']);

/** A textual column as VARCHAR (JSON is held as text). */
const asText = (c: string, type: string) => (type === 'TEXT' ? c : `CAST(${c} AS VARCHAR)`);
/**
 * A DOUBLE as SQLite's `textOf` spells it: a whole one below 1e15 as an
 * integer; any other as SQLite casts a REAL to text, 15 significant
 * digits when they read back as the same number, else 17, and a point
 * in every mantissa (`1.0e-06`, `1.0e+20`, `1234567890123456.0`).
 */
const realText = (x: string) => {
    const g15 = `printf('%.15g', ${x})`;
    const g = `CASE WHEN CAST(${g15} AS DOUBLE) = ${x} THEN ${g15} ELSE printf('%.17g', ${x}) END`;
    const pointed = `CASE WHEN regexp_full_match(${g}, '-?[0-9]+') THEN ${g} || '.0' ELSE regexp_replace(${g}, '^(-?[0-9]+)e', '\\1.0e') END`;
    return `CASE WHEN ${x} = trunc(${x}) AND abs(${x}) < 1e15 THEN CAST(CAST(${x} AS BIGINT) AS VARCHAR) ELSE ${pointed} END`;
};
const DAY = `'%Y-%m-%d'`;
const DATE_TEXT = `'[0-9]{4}-[0-9]{2}-[0-9]{2}'`;
/** The JSON number grammar, which `cellNumber` holds text to. */
const JSON_NUMBER = `'-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][+-]?[0-9]+)?'`;
/** Text as a bound value arrives: DuckDB's JSON takes no half of a surrogate pair. */
const wellFormed = (text: string) => Buffer.from(text).toString();
const UPPER = `'ABCDEFGHIJKLMNOPQRSTUVWXYZ'`;
const LOWER = `'abcdefghijklmnopqrstuvwxyz'`;
/** DuckDB's `date_trunc` and `date_diff` parts for each bucket. */
const PART: Record<DateBucket, string> = {
    day: 'day',
    week: 'week',
    month: 'month',
    quarter: 'quarter',
    year: 'year',
};

/** The characters JavaScript's `String.prototype.trim` removes, as `cellInstant` trims stored text. */
const JS_SPACE = [
    9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233,
    8239, 8287, 12288, 65279,
]
    .map((code) => `chr(${code})`)
    .join(' || ');
/**
 * Stored ISO 8601 text, as `cellInstant` reads it: `YYYY-MM-DD`, or the day,
 * `T` or a space, `HH:MM`, optional seconds and fraction, and an optional
 * `Z`, `+HH:MM` or `+HHMM`, its groups named in order by `ISO_PARTS`.
 */
const ISO_INSTANT = `'^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:[T ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\\.([0-9]+))?)?([Zz]|[+-][0-9]{2}:?[0-9]{2})?)?$'`;
const ISO_PARTS = `['y', 'mo', 'd', 'h', 'mi', 's', 'f', 'z']`;

/**
 * `cellInstant` over a TEXT column, as ms since the epoch: the twin of
 * SQLite's `instantOf`. Without an offset the text is UTC; a fraction past
 * milliseconds is cut, as `Date.parse` cuts it; a day past its month's end
 * (up to 31) runs into the next month, and `24:00` is the next midnight,
 * as `Date.parse` reads them. Any other text, empty text included, is no
 * instant (null), never an error.
 */
function instantText(c: string) {
    const t = `trim(${c}, ${JS_SPACE})`;
    // Every cast is a TRY_CAST: DuckDB may read the parts of text that didn't match, and that is never an error.
    const p = `regexp_extract(${t}, ${ISO_INSTANT}, ${ISO_PARTS})`;
    const part = (name: string) => `struct_extract(${p}, '${name}')`;
    const n = (name: string) => `TRY_CAST(${part(name)} AS BIGINT)`;
    const z = part('z');
    const zone = `replace(${z}, ':', '')`;
    const offsetMs = `CASE WHEN length(${z}) >= 5 THEN (CASE substr(${zone}, 1, 1) WHEN '-' THEN -1 ELSE 1 END) * (TRY_CAST(substr(${zone}, 2, 2) AS BIGINT) * 60 + TRY_CAST(substr(${zone}, 4, 2) AS BIGINT)) * 60000 ELSE 0 END`;
    const fraction = `CASE WHEN ${part('f')} <> '' THEN TRY_CAST(substr(${part('f')} || '00', 1, 3) AS BIGINT) ELSE 0 END`;
    // Hours to 23, or 24:00 exactly (a fraction of zeros only, checked as text: it may be longer
    // than any integer holds); minutes and seconds to 59; offsets to 23:59.
    const clockOk = `(${part('h')} = '' OR ((${n('mi')} <= 59 AND coalesce(${n('s')}, 0) <= 59) AND (${n('h')} < 24 OR (${n('h')} = 24 AND ${n('mi')} = 0 AND coalesce(${n('s')}, 0) = 0 AND NOT regexp_matches(${part('f')}, '[^0]'))) AND (length(${z}) < 5 OR (TRY_CAST(substr(${zone}, 2, 2) AS BIGINT) <= 23 AND TRY_CAST(substr(${zone}, 4, 2) AS BIGINT) <= 59))))`;
    const dayOk = `${n('mo')} BETWEEN 1 AND 12 AND ${n('d')} BETWEEN 1 AND 31`;
    const days = `(date_diff('day', DATE '1970-01-01', make_date(${n('y')}, greatest(1, least(12, ${n('mo')})), 1)) + ${n('d')} - 1)`;
    const clock = `(coalesce(${n('h')}, 0) * 3600000 + coalesce(${n('mi')}, 0) * 60000 + coalesce(${n('s')}, 0) * 1000 + ${fraction})`;
    return `CASE WHEN regexp_full_match(${t}, ${ISO_INSTANT}) THEN CASE WHEN ${dayOk} AND ${clockOk} THEN ${days} * 86400000 + ${clock} - ${offsetMs} END END`;
}

/** The number in ms of `c` when it is one an instant may be (`abs <= 8.64e15`, as `Date` holds). */
const msNumber = (c: string, type: string) =>
    `CASE WHEN abs(${c}) <= 8.64e15 THEN ${type === 'DECIMAL' || type === 'NUMERIC' ? `CAST(${c} AS DOUBLE)` : c} END`;

/**
 * Whether text is a JSON array. DuckDB evaluates both sides of an `AND`,
 * so `json_type` is reached only through a `CASE`, never on text that
 * isn't JSON.
 */
export const isJsonArray = (t: string) => `CASE WHEN json_valid(${t}) THEN json_type(${t}) = 'ARRAY' ELSE false END`;

/**
 * `cellItems` as a VARCHAR list: a JSON array's text and number items, or
 * one item for any other non-empty value, each as SQLite's `textOf` spells it.
 */
function items(c: string, type: string) {
    const t = asText(c, type);
    // Any other text (a JSON string or object too) is one item, its text, as SQLite reads it.
    const one = `json_array(${TEXTUAL.has(type) ? t : c})`;
    const json = `CASE WHEN ${c} IS NULL OR ${t} = '' THEN '[]' WHEN ${isJsonArray(t)} THEN ${t} ELSE CAST(${one} AS VARCHAR) END`;
    const kept = `list_filter(CAST(json_extract(${json}, '$[*]') AS JSON[]), lambda x: json_type(x) IN ('VARCHAR', 'BIGINT', 'UBIGINT', 'DOUBLE'))`;
    return `list_transform(${kept}, lambda x: CASE json_type(x) WHEN 'VARCHAR' THEN json_extract_string(x, '$') WHEN 'DOUBLE' THEN ${realText('CAST(x AS DOUBLE)')} ELSE CAST(x AS VARCHAR) END)`;
}

/**
 * A grouping by element's (`each`) list, the twin of SQLite's
 * `elementText`: the distinct texts, and the whole numbers below 2^53 in
 * magnitude as digits (`1000.0` is `1000`), of a JSON array that holds no
 * object or array, else none. A number is read as a double; any other
 * (a fraction, 2^53 or more, an infinity) is no element.
 */
function elements(c: string, type: string) {
    const t = asText(c, type);
    const list = `CAST(json_extract(${t}, '$[*]') AS JSON[])`;
    const nested = `len(list_filter(${list}, lambda x: json_type(x) IN ('OBJECT', 'ARRAY'))) = 0`;
    const d = 'CAST(x AS DOUBLE)';
    const whole = `isfinite(${d}) AND ${d} > -9007199254740992.0 AND ${d} < 9007199254740992.0 AND ${d} = trunc(${d})`;
    const text = `CASE WHEN json_type(x) = 'VARCHAR' THEN json_extract_string(x, '$') WHEN json_type(x) IN ('BIGINT', 'UBIGINT', 'DOUBLE') THEN CASE WHEN ${whole} THEN CAST(CAST(${d} AS BIGINT) AS VARCHAR) END END`;
    const all = `list_filter(list_transform(${list}, lambda x: ${text}), lambda x: x IS NOT NULL)`;
    return `list_distinct(CASE WHEN ${c} IS NOT NULL AND (CASE WHEN ${isJsonArray(t)} THEN ${nested} ELSE false END) THEN ${all} ELSE CAST([] AS VARCHAR[]) END)`;
}

/** How far a calendar of `count` buckets reaches. */
function span(bucket: DateBucket, count: number) {
    switch (bucket) {
        case 'day':
            return `INTERVAL ${count} DAY`;
        case 'week':
            return `INTERVAL ${count * 7} DAY`;
        case 'month':
            return `INTERVAL ${count} MONTH`;
        case 'quarter':
            return `INTERVAL ${count * 3} MONTH`;
        case 'year':
            return `INTERVAL ${count} YEAR`;
    }
}

export const DUCKDB: Dialect = {
    engine: 'duckdb',
    // DECIMAL(p,0) holds whole numbers: read exactly, as INTEGER columns are
    // (SQLite stores them as integers); a scale above 0 stays DOUBLE.
    wholeNumbers(declared) {
        const m = /^\s*DECIMAL\s*\(\s*(\d+)\s*,\s*0\s*\)\s*$/i.exec(declared);
        return m ? (Number(m[1]) > 18 ? 'HUGEINT' : 'BIGINT') : undefined;
    },
    param: (n) => `$${n}`,
    // A step sees only those before it, and the table is read in the first.
    table: (quoted) => quoted,
    // Analytical tables have no keys: a row's place in the scan.
    rowKey: 'row_number() OVER ()',
    rowPlace: (columns) => (hidesRowPlace(columns) ? undefined : `t."${ROW_PLACE}"`),
    sortKey: (terms) =>
        `create_sort_key(${terms
            .map((term) =>
                term.endsWith(' DESC') ? `${term.slice(0, -5)}, 'DESC NULLS LAST'` : `${term}, 'ASC NULLS FIRST'`,
            )
            .join(', ')})`,
    // Decimals as numbers, as SQLite answers them, never DuckDB's exact text.
    shown: (c, type) => (type === 'DECIMAL' || type === 'NUMERIC' ? `CAST(${c} AS DOUBLE)` : c),
    exactOf: (c, type) => (type === 'DECIMAL' || type === 'NUMERIC' ? `CAST(${c} AS VARCHAR)` : undefined),
    numberOf(c, type) {
        if (type === 'INTEGER' || type === 'REAL') {
            return c;
        }
        if (type === 'DECIMAL' || type === 'NUMERIC') {
            return `CAST(${c} AS DOUBLE)`;
        }
        if (TEXTUAL.has(type)) {
            const t = `trim(${asText(c, type)}, ' ')`;
            return `CASE WHEN regexp_full_match(${t}, ${JSON_NUMBER}) THEN CAST(${t} AS DOUBLE) END`;
        }
        return 'CAST(NULL AS DOUBLE)';
    },
    nearDays(column, type, { from, to }) {
        // Days compare as text, and an instant in the last hours of 9999 has a day in the year 10000 in some zones,
        // which as text comes just after the year 1000: a window from 1001 on can't hold it, any other might. Past
        // 8999 nothing is written either, so no day more leaves the calendar.
        const plain = (day: string | null): day is string =>
            day !== null && /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= '1001' && day < '9000';
        if ((type !== 'DATE' && type !== 'TIMESTAMP') || !plain(from)) {
            return undefined;
        }
        // The column as stored, so whole files and row groups are skipped by their smallest and largest value. No
        // zone is a day off UTC, so the days' instants lie within a day on each side.
        const first = `${column} >= DATE '${addDays(from, -1)}'`;
        return plain(to) ? `${first} AND ${column} < DATE '${addDays(to, 2)}'` : first;
    },
    dayOf(c, type) {
        if (type === 'DATE' || type === 'TIMESTAMP') {
            // Years 0100 on, as `cellDay` and SQLite read stored days.
            return `CASE WHEN year(${c}) >= 100 THEN strftime(${c}, ${DAY}) END`;
        }
        if (NUMERIC.has(type)) {
            return `CASE WHEN abs(${c}) <= 8.64e15 THEN strftime(epoch_ms(CAST(floor(${c}) AS BIGINT)), ${DAY}) END`;
        }
        if (TEXTUAL.has(type)) {
            // A real `YYYY-MM-DD` at the start, years 0100 on.
            const d = `substr(${asText(c, type)}, 1, 10)`;
            return `CASE WHEN regexp_full_match(${d}, ${DATE_TEXT}) AND substr(${d}, 1, 2) <> '00' AND strftime(TRY_CAST(${d} AS DATE), ${DAY}) = ${d} THEN ${d} END`;
        }
        return 'CAST(NULL AS VARCHAR)';
    },
    instantOf(c, _s, type) {
        if (type === 'TIMESTAMP') {
            return `epoch_ms(${c})`;
        }
        if (type === 'DATE') {
            return `epoch_ms(CAST(${c} AS TIMESTAMP))`;
        }
        if (NUMERIC.has(type)) {
            return msNumber(c, type);
        }
        if (type === 'TEXT') {
            return instantText(c);
        }
        // No field kind keeps an instant in any other type (`KIND_COLUMN_TYPES`).
        return 'CAST(NULL AS BIGINT)';
    },
    checkedOf(c, type) {
        if (type === 'BOOLEAN') {
            return `coalesce(${c}, false)`;
        }
        if (NUMERIC.has(type)) {
            return `coalesce(${c} = 1, false)`;
        }
        if (TEXTUAL.has(type)) {
            return `coalesce(${asText(c, type)} IN ('1', 'true'), false)`;
        }
        return 'false';
    },
    isBlank: (c, type) => (TEXTUAL.has(type) ? `(${c} IS NULL OR ${asText(c, type)} = '')` : `(${c} IS NULL)`),
    textOf(c, type) {
        if (type === 'TEXT') {
            return c;
        }
        if (type === 'REAL' || type === 'DECIMAL' || type === 'NUMERIC') {
            return realText(`CAST(${c} AS DOUBLE)`);
        }
        if (type === 'BOOLEAN') {
            return `CAST(CAST(${c} AS INTEGER) AS VARCHAR)`;
        }
        return `CAST(${c} AS VARCHAR)`;
    },
    isNumber: (_c, type) => (NUMERIC.has(type) ? 'true' : 'false'),
    lower(c, type) {
        // `translate` folds A to Z alone, as SQLite does, but takes ten times as long as `lower`, which
        // folds other letters too. On a text of as many bytes as characters, plain ASCII, they are the same.
        const text = asText(c, type);
        return `CASE WHEN strlen(${text}) = length(${text}) THEN lower(${text}) ELSE ${DUCKDB.lowerOnce(text)} END`;
    },
    lowerOnce: (c) => `translate(${c}, ${UPPER}, ${LOWER})`,
    nameOf(id, people, bind, join) {
        // A table of them, one bound text, joined to the rows as they are read: a CASE of 2,000 names goes through
        // them all for each row, and a subquery holds every column of every row. The first of two with one id
        // counts, as in a CASE.
        const names = new Map([...people].reverse().map((p) => [wellFormed(p.id), wellFormed(p.name)]));
        const table = `SELECT unnest(from_json(${bind(JSON.stringify([...names]))}, '[["VARCHAR"]]')) AS c_v`;
        const n = join((i) => `LEFT JOIN (${table}) AS c_p${i} ON c_p${i}.c_v[1] = ${id}`);
        return `coalesce(c_p${n}.c_v[2], ${id})`;
    },
    binary: (c) => c,
    endsWith: (low, p) => `suffix(${low}, ${p})`,
    noItems: (c, type) => `(len(${items(c, type)}) = 0)`,
    hasItems(op, c, type, wanted) {
        const list = `[${wanted.map((w) => `CAST(${w} AS VARCHAR)`).join(', ')}]`;
        switch (op) {
            case 'has_any_of':
                return `list_has_any(${items(c, type)}, ${list})`;
            case 'has_none_of':
                return `NOT list_has_any(${items(c, type)}, ${list})`;
            case 'has_all_of':
                return `list_has_all(${items(c, type)}, ${list})`;
        }
    },
    eachElement(from, c, type, alias) {
        // One row per element, and one with null for a row with none.
        return `SELECT * EXCLUDE (c_each), unnest(CASE WHEN len(c_each) = 0 THEN CAST([NULL] AS VARCHAR[]) ELSE c_each END) AS ${alias} FROM (SELECT *, ${elements(c, type)} AS c_each FROM ${from})`;
    },
    holdsElement: (c, type, p) =>
        p === null ? `(len(${elements(c, type)}) = 0)` : `list_contains(${elements(c, type)}, CAST(${p} AS VARCHAR))`,
    localDay: (ms) => `strftime(epoch_ms(CAST(floor(${ms}) AS BIGINT)), ${DAY})`,
    bucketOf: (day, bucket) =>
        bucket === 'day' ? day : `strftime(date_trunc('${PART[bucket]}', CAST(${day} AS DATE)), ${DAY})`,
    bucketPlace(b, f, bucket) {
        const diff = (part: string) => `date_diff('${part}', CAST(${f} AS DATE), TRY_CAST(${b} AS DATE))`;
        switch (bucket) {
            case 'day':
                return diff('day');
            case 'week':
                return `(${diff('day')} // 7)`;
            case 'month':
                return diff('month');
            case 'quarter':
                return `(${diff('month')} // 3)`;
            case 'year':
                return diff('year');
        }
    },
    calendar(name, first, last, bucket, max) {
        // A list of bucket starts, bounded before it is made: never more than max + 1.
        const starts = `range(a, least(z, a + ${span(bucket, max + 1)}), ${span(bucket, 1)})`;
        return `${name}(c_b, c_i) AS (SELECT strftime(d, ${DAY}), row_number() OVER (ORDER BY d) - 1 FROM (SELECT unnest(${starts}) AS d FROM (SELECT CAST(${first} AS TIMESTAMP) AS a, CAST(${last} AS TIMESTAMP) + INTERVAL 1 DAY AS z) WHERE a IS NOT NULL AND z IS NOT NULL))`;
    },
    same: (a, b) => `${a} IS NOT DISTINCT FROM ${b}`,
    real: (x) => `CAST(${x} AS DOUBLE)`,
    // In SQLite's order, left to right: a step of two integers as HUGEINT,
    // exact as SQLite's and never a BIGINT overflow (a max of 5e9 squared;
    // past BIGINT, where SQLite turns to REAL, the runner answers a number,
    // `shapeResult`); a step with any other operand, and every step after
    // it, as DOUBLE. So 1e16 + 1 - 1e16 + 0.0 is 1, as in SQLite, not 0.
    arith(op, parts) {
        const sign = { add: ' + ', sub: ' - ', mul: ' * ' }[op];
        let int = parts[0]!.int;
        let sql = `CAST(${parts[0]!.sql} AS ${int ? 'HUGEINT' : 'DOUBLE'})`;
        for (const part of parts.slice(1)) {
            int = int && part.int;
            const type = int ? 'HUGEINT' : 'DOUBLE';
            sql = `(CAST(${sql} AS ${type})${sign}CAST(${part.sql} AS ${type}))`;
        }
        return `(${sql})`;
    },
    // DuckDB's plain sum and avg of DOUBLE aren't compensated; fsum and favg are.
    total: (op, int) => (int ? op : op === 'sum' ? 'fsum' : 'favg'),
    orderTerm: (term) => (term.endsWith(' DESC') ? `${term} NULLS LAST` : `${term} NULLS FIRST`),
};

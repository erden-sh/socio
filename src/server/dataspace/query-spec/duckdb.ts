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
import type { DateBucket } from '@socio/shared/dataset-query/spec';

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

/** Zeros for `jsNumber`'s layout: at most 20 after the digits, 5 after the point. */
const ZEROS = `'000000000000000000000'`;

/** A value named once: `body` reads it as `name`. */
const bind = (value: string, name: string, body: string) => `list_transform([${value}], lambda ${name}: ${body})[1]`;

/** SQLite's `shortestE` (`./sqlite.ts`), by the same steps: a positive DOUBLE's shortest spelling as `d.ddde±x`. */
function shortestE(x: string) {
    const fits = (t: string) => `CAST(${t} AS DOUBLE) = ${x}`;
    const short = `list_filter(list_transform(range(1, 16), lambda k: printf('%.*e', k - 1, ${x})), lambda t: ${fits('t')})[1]`;
    const long = (k: number) => {
        const parts = `{'d': CAST(replace(substr(b, 1, instr(b, 'e') - 1), '.', '') AS BIGINT), 'e': CAST(substr(b, instr(b, 'e') + 1) AS INTEGER)}`;
        const text = (j: string) =>
            `substr(CAST(p.d + ${j} AS VARCHAR), 1, 1) || '.' || substr(CAST(p.d + ${j} AS VARCHAR), 2) || 'e' || CAST(p.e AS VARCHAR)`;
        const fitting = `list_filter(list_transform(list_filter(range(-25, 26), lambda j: p.d + j >= ${10 ** (k - 1)} AND p.d + j < ${10 ** k}), lambda j: ${text('j')}), lambda t: ${fits('t')})`;
        // The middle one (the lower of two), as SQLite's.
        const middle = bind(fitting, 'f', `CASE WHEN len(f) = 0 THEN NULL ELSE f[(len(f) + 1) // 2] END`);
        return bind(`printf('%.*e', ${k - 1}, ${x})`, 'b', bind(parts, 'p', middle));
    };
    return `coalesce(${short}, ${long(16)}, ${long(17)})`;
}

/** SQLite's `jsNumber` (`./sqlite.ts`): a DOUBLE as JavaScript lays out its shortest spelling. Null for an infinity. */
export function jsNumber(x: string) {
    const layout = `CASE WHEN length(p.d) <= p.e + 1 AND p.e + 1 <= 21 THEN p.d || substr(${ZEROS}, 1, p.e + 1 - length(p.d)) WHEN p.e + 1 > 0 AND p.e + 1 <= 21 THEN substr(p.d, 1, p.e + 1) || '.' || substr(p.d, p.e + 2) WHEN p.e + 1 > -6 AND p.e + 1 <= 0 THEN '0.' || substr(${ZEROS}, 1, -(p.e + 1)) || p.d ELSE substr(p.d, 1, 1) || CASE WHEN length(p.d) > 1 THEN '.' || substr(p.d, 2) ELSE '' END || 'e' || CASE WHEN p.e >= 0 THEN '+' ELSE '-' END || CAST(abs(p.e) AS VARCHAR) END`;
    const parts = `{'d': rtrim(replace(substr(s, 1, instr(s, 'e') - 1), '.', ''), '0'), 'e': CAST(substr(s, instr(s, 'e') + 1) AS INTEGER)}`;
    const text = bind(
        shortestE(`abs(${x})`),
        's',
        `CASE WHEN s IS NULL THEN NULL ELSE ${bind(parts, 'p', `CASE WHEN ${x} < 0 THEN '-' ELSE '' END || ${layout}`)} END`,
    );
    return `(CASE WHEN ${x} = 0 THEN '0' ELSE ${text} END)`;
}

/**
 * `cellItems` as a VARCHAR list: a JSON array's text and number items, or
 * one item for any other non-empty value, each as SQLite spells list items
 * (`itemText`): integers in BIGINT's range as digits, every other number
 * as JavaScript spells it (`jsNumber`: `1.5`, `100` for `1e2`,
 * `10000000000000000000`).
 */
function items(c: string, type: string) {
    const t = asText(c, type);
    // Any other text (a JSON string or object too) is one item, its text, as SQLite reads it.
    const one = `json_array(${TEXTUAL.has(type) ? t : c})`;
    const json = `CASE WHEN ${c} IS NULL OR ${t} = '' THEN '[]' WHEN ${isJsonArray(t)} THEN ${t} ELSE CAST(${one} AS VARCHAR) END`;
    const kept = `list_filter(CAST(json_extract(${json}, '$[*]') AS JSON[]), lambda x: json_type(x) IN ('VARCHAR', 'BIGINT', 'UBIGINT', 'DOUBLE'))`;
    // DuckDB reads a non-negative integer as UBIGINT; one past BIGINT is a REAL to SQLite.
    const integer = `json_type(x) = 'BIGINT' OR (json_type(x) = 'UBIGINT' AND CAST(x AS UBIGINT) <= 9223372036854775807)`;
    const spelled = `list_transform(${kept}, lambda x: CASE WHEN json_type(x) = 'VARCHAR' THEN json_extract_string(x, '$') WHEN ${integer} THEN CAST(x AS VARCHAR) ELSE ${jsNumber('CAST(x AS DOUBLE)')} END)`;
    // An infinity has no spelling: it is no item, as SQLite skips it.
    return `list_filter(${spelled}, lambda x: x IS NOT NULL)`;
}

/**
 * A grouping by element's (`each`) list: the distinct items of a JSON
 * array that holds no object or array (`items`, so spelled as filters read
 * them), else none.
 */
function elements(c: string, type: string) {
    const t = asText(c, type);
    const nested = `len(list_filter(CAST(json_extract(${t}, '$[*]') AS JSON[]), lambda x: json_type(x) IN ('OBJECT', 'ARRAY'))) = 0`;
    return `list_distinct(CASE WHEN ${c} IS NOT NULL AND (CASE WHEN ${isJsonArray(t)} THEN ${nested} ELSE false END) THEN ${items(c, type)} ELSE CAST([] AS VARCHAR[]) END)`;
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
    // Analytical tables have no keys: a row's place in the scan.
    rowKey: 'row_number() OVER ()',
    // Decimals as numbers, as SQLite answers them, never DuckDB's exact text.
    shown: (c, type) => (type === 'DECIMAL' || type === 'NUMERIC' ? `CAST(${c} AS DOUBLE)` : c),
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
    lower: (c, type) => `translate(${asText(c, type)}, ${UPPER}, ${LOWER})`,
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

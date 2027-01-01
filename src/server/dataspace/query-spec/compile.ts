/**
 * The query spec compiler (CB-451, CB-452): a checked spec (`checkSpec`)
 * becomes one parameterized statement. For a transactional table it is
 * SQLite, run through `DataSpace.query` so the read-only authorizer, the
 * query runner's process, the timeout and the row and byte caps all
 * apply; for an analytical table it is DuckDB, run by the analytics
 * process under its limits. Both share this file: what the engines spell
 * differently is the dialect's (`./dialect.ts`, `./sqlite.ts`,
 * `./duckdb.ts`), so the two answer every spec alike.
 *
 * - **Nothing a person sent becomes SQL text.** Table and column names
 *   go through `identifier()`; every value (filter values, option ids,
 *   labels, dates, constants) is a numbered `?NNN` parameter. The rest is
 *   SQL this file wrote.
 * - **It agrees with the client evaluator** (`matchesFilter`,
 *   `compareRows` in `@socio/shared/dataset-views/evaluate`): the same
 *   empties, the same ASCII case folding, the same reading of stored
 *   numbers, days and instants (the dialect's readers), the same date helpers
 *   (`@socio/shared/dataset-query/dates`).
 *
 * The statement is a chain of CTEs over the table:
 *
 * - `q0` names each column the spec reads (`f<n>`) and the row key;
 * - `q1` reads them as numbers, days, instants and checkboxes;
 * - `q2` keeps the rows the filter matches and works out local days in
 *   the spec's zone (a balanced `CASE` over the zone's offsets,
 *   `zoneStretches`, for both engines: SQLite has no zones, and so DuckDB
 *   agrees with it and the client);
 * - `q3` adds the time, groupings, segments and each measure's flags.
 *
 * A view (no measures, no time bucket, no comparison windows) selects
 * rows from `q3`. An aggregate groups `q3` once per window (the display
 * window, or each comparison window), fills empty time buckets from a
 * calendar, computes running values with window functions over the
 * source range and only then keeps the display buckets, and puts
 * the database's totals first, so a cut-short answer keeps them.
 */
import { DataError } from '@socio/foundation/dataspace/data-error';
import type { ColumnInfo } from '@socio/shared/data-types';
import {
    addDays,
    bucketEnd,
    bucketsOf,
    bucketStart,
    containsDay,
    periodRange,
    relativeRange,
    todayIn,
    wallInstant,
    windowLabel,
    windowRange,
    zoneStart,
    zoneStretches,
    type ClosedRange,
    type DateRange,
} from '@socio/shared/dataset-query/dates';
import {
    baseColumnType,
    DATE_KINDS,
    GROUPABLE_KINDS,
    NUMBER_KINDS,
    TEXT_KINDS,
    type FieldKind,
} from '@socio/shared/dataset-query/kinds';
import type { FilterOp } from '@socio/shared/dataset-query/operators';
import type { SpecColumn, SqlStepName } from '@socio/shared/dataset-query/result';
import {
    specSegments,
    type BaseMeasure,
    type DateBucket,
    type DerivedMeasure,
    type ExactGroup,
    type FilterNode,
    type FilterValue,
    type MeasureExpr,
    type QueryMeasure,
    type QuerySegment,
    type QuerySpec,
    type RunningMeasure,
    type SpecProblem,
    type FigureMeasures,
    type FirstGroups,
} from '@socio/shared/dataset-query/spec';
import { takesAmounts } from '@socio/shared/metrics/figure';

import { identifier } from '../sql.js';

import type { SpecField } from './check.js';
import type { Dialect } from './dialect.js';
import { ColumnNames } from './names.js';
import { SQLITE } from './sqlite.js';

export type SqlParam = string | number | null;
/**
 * A page's after-value: a bound value; a binary one as hex (a key may be a
 * BLOB); or an integer past 2^53 as its digits, which JavaScript can't hold.
 */
export type AfterValue = SqlParam | { blob: string } | { int: string };

export interface CompileInput {
    /** A spec `checkSpec` passed. */
    spec: QuerySpec;
    /** The table's fields (`specFields`). */
    fields: Map<string, SpecField>;
    table: { name: string; columns: ColumnInfo[] };
    /** The spec's zone, resolved: the spec's own, else the viewer's or the workspace's. */
    timeZone: string;
    now: number;
    /** The viewer, for `$me`. */
    me: string;
    /** People by id, to sort a person field by name. */
    people?: ReadonlyArray<{ id: string; name: string }>;
    /**
     * A view's page (rows only, CB-451): at most `limit + 1` rows after
     * `after`, a previous row's sort values (`orderTerms` of them, in the
     * order the plan's `orderTerms` counts), by keyset; `keysOnly` leaves
     * the fields out. Each row then ends with its own sort values.
     * `rowid` (the table's rowid alias) ends a keyed table's order, since
     * SQLite lets rows share a NULL key: the order then names one row.
     * SQLite only. `within` narrows the page to a layout's span (a board
     * column, a calendar's range) and `skip` leaves a span out (what lies
     * above today when a view opens there), both beside the spec's own
     * filter: built by the server, not checked as a person's filter is.
     */
    page?: {
        limit: number;
        after?: AfterValue[];
        keysOnly?: boolean;
        rowid?: string;
        within?: FilterNode;
        skip?: FilterNode;
    };
    /**
     * Rows whose grouping value for each field equals `value` exactly, as
     * an unbucketed `groupBy` of that field computes it (`null`: no
     * value): a dashboard table row's detail (CB-452). Built by the
     * server from a result's group, beside the spec's own filter; each
     * field is one `exactProblems` passed.
     */
    exact?: ReadonlyArray<ExactGroup>;
    /** What the server says of a metric's measures. */
    figure?: FigureMeasures;
    /** Only the first of the groups, for a spec with groups and figures; not with `windows`, running values or `each`. */
    first?: FirstGroups;
    /** Only so many rows, for a spec that lists them (`FirstRows`); one with groups and figures doesn't use it. */
    listed?: number;
    /**
     * The most rows a DuckDB read keeps, and how many the table has, in how many files: a list of them may ask for no
     * more (`sortsShort`, `picksFirst`). `picks`: whether it does the latter, whatever the table's size, for tests.
     */
    kept?: { rows: number; of: number; files?: number; picks?: boolean };
    /** The key columns in key order (`PRAGMA table_info`'s `pk`); default: in column order. */
    keys?: readonly string[];
    /** The engine the statement is for: SQLite (the default) or DuckDB. */
    dialect?: Dialect;
}

export type { ExactGroup };

/** Why `exact` can't narrow this table: a field it doesn't have, or can't group on. */
export function exactProblems(exact: ReadonlyArray<ExactGroup>, fields: Map<string, SpecField>): SpecProblem[] {
    const cant = (field: string): SpecProblem => ({
        path: '$.filter',
        message: `The rows can't be narrowed by "${field.slice(0, 80)}" here.`,
    });
    const kindOf = (f: SpecField) => (f.kind === 'id' ? f.baseKind : f.kind);
    return exact.flatMap((group) => {
        if ('segment' in group) {
            return [];
        }
        if ('time' in group) {
            return group.time.flatMap((name) => {
                const f = fields.get(name);
                return f && f.nameable && DATE_KINDS.includes(kindOf(f)) ? [] : [cant(name)];
            });
        }
        const f = fields.get(group.field);
        if (group.each) {
            return f && f.nameable && f.kind === 'json' && group.bucket === undefined ? [] : [cant(group.field)];
        }
        if (!f || !f.nameable || !GROUPABLE_KINDS.includes(f.kind)) {
            return [cant(group.field)];
        }
        const bucketFits =
            group.bucket === undefined ||
            (typeof group.bucket === 'string' ? DATE_KINDS : NUMBER_KINDS).includes(kindOf(f));
        return bucketFits ? [] : [cant(group.field)];
    });
}

/** A grouping of the answer, as `run.ts` shapes it. */
/** A currency field's unit, as its column carries it: its code, and whether it is in minor units. */
export interface ColumnUnit {
    currency?: string;
    minorUnits?: boolean;
}
const unitOf = (field: SpecField): ColumnUnit =>
    field.kind === 'currency'
        ? { ...(field.currency ? { currency: field.currency } : {}), ...(field.minorUnits ? { minorUnits: true } : {}) }
        : {};

/** A choice field's choices, as its column carries them, so that a client says "North" for `north`. */
export type ColumnChoices = Pick<SpecColumn, 'options'>;
const choicesIn = ({ options }: SpecField): ColumnChoices =>
    options?.length ? { options: options.map(({ id, label }) => ({ id, label })) } : {};

export interface PlanGroup extends ColumnUnit, ColumnChoices {
    /** The column name: the field, the segment, or `<field>:<bucket>` in a view. */
    name: string;
    field?: string;
    kind: FieldKind;
    /** A segment's labels by rule, and `other` last. */
    labels?: string[];
    checkbox?: boolean;
}
export interface PlanMeasure {
    name: string;
    kind: FieldKind;
    base: boolean;
    running: boolean;
    field?: string;
    currency?: string;
    minorUnits?: boolean;
}
export interface PlanWindow {
    label: string;
    range: ClosedRange | null;
}
export interface Plan {
    mode: 'rows' | 'aggregate';
    engine: Dialect['engine'];
    today: string;
    timeZone: string;
    sourceRange: DateRange;
    /** Rows: the table fields shown, in column order. */
    fields: Array<{ name: string; kind: FieldKind } & ColumnUnit & ColumnChoices>;
    /** Rows: the key columns (none: the rowid). */
    keys: string[];
    groups: PlanGroup[];
    /** The time bucket and the column it is shown in (aggregates). */
    bucket?: DateBucket;
    timeName?: string;
    timeKind?: FieldKind;
    measures: PlanMeasure[];
    /** The answer's column of each of them (aggregates). */
    measureColumns?: string[];
    /** The display window (one entry, or none), or the comparison windows. */
    windows: PlanWindow[];
    comparison: boolean;
    totals: boolean;
    subtotals: boolean;
    /** The most groups shown (`FirstGroups.rows`); a row then says whether it is of the others (`c_o`). */
    first?: number;
    verified: boolean;
    coverage?: string[];
    /** Base measures, in `measures` order, by their index there. */
    baseMeasures: number[];
    /** A page's rows end with this many sort values (`CompileInput.page`). */
    orderTerms?: number;
    /** The most rows listed (`FirstRows.listed`). */
    listed?: number;
    /** The rows behind these base measures, `limit` of them (`FigureMeasures.behind`); one more may be read. */
    behind?: { measures: string[]; limit: number; oldest?: readonly string[] };
}

/** What `head`'s parts do, in their order. */
const HEAD_STEPS = ['read', 'convert', 'keep', 'group', 'split'] as const;

export interface CompiledSpec {
    sql: string;
    /** Figures only: the parts `sql` is put together from, each by what it does. */
    steps?: Array<{ step: SqlStepName; sql: string }>;
    params: SqlParam[];
    plan: Plan;
}

/** The most buckets one window may fill (`bucketsOf`'s cap). */
export const MAX_BUCKETS = 5_000;

/** Numbered parameters, one per distinct value, so a value used twice is bound once. */
class Binder {
    readonly params: SqlParam[] = [];
    private index = new Map<string, number>();
    constructor(private name: (n: number) => string) {}
    bind(value: SqlParam | boolean): string {
        const v = typeof value === 'boolean' ? Number(value) : value;
        const key = v === null ? 'null' : `${typeof v}:${v}`;
        let at = this.index.get(key);
        if (at === undefined) {
            this.params.push(v);
            at = this.params.length;
            this.index.set(key, at);
        }
        return this.name(at);
    }
}

/** ASCII lower case, as SQLite's `lower()` and the evaluator's `fold`. */
const fold = (text: string) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());
const LIST_KINDS: readonly FieldKind[] = ['multi_select', 'people', 'file'];
const and = (parts: string[]) => (parts.length ? `(${parts.join(' AND ')})` : '1');
const or = (parts: string[]) => (parts.length ? `(${parts.join(' OR ')})` : '0');

/** What else a column is read as, and how that is named: `paid_on_day`. */
type ReadAs = 'number' | 'day' | 'ms' | 'checked' | 'local_day';

/** One field's part of the layers: its columns in `q0`, the names of what is made of them, and its local day. */
interface FieldLayers {
    name: string;
    alias: string;
    names: string[];
    /** What is made of it, from the column alone. */
    late: string[];
    day?: { name: string; sql: string };
}

/**
 * The columns a spec reads, each named once in `q0` and read as the
 * kinds need in `q1` and `q2`.
 */
class FieldRefs {
    private used = new Map<string, { alias: string; needs: Map<ReadAs, string> }>();
    constructor(
        private fields: Map<string, SpecField>,
        private d: Dialect,
        /** A column's base type (`baseColumnType`). */
        readonly typeOf: (name: string) => string,
        /** The type a column is cast to as it is read (`Dialect.wholeNumbers`). */
        readonly castOf: (name: string) => string | undefined,
        /** Its name in the statement, and those of the columns made of it. */
        private names: ColumnNames,
        private nameOf: (name: string) => string,
    ) {}
    private entry(name: string) {
        let e = this.used.get(name);
        if (!e) {
            // Checked: the field exists and `identifier()` takes its name.
            identifier(name, 'column');
            e = { alias: this.nameOf(name), needs: new Map() };
            this.used.set(name, e);
        }
        return e;
    }
    raw(name: string) {
        return this.entry(name).alias;
    }
    private need(name: string, what: ReadAs): string {
        const e = this.entry(name);
        let as = e.needs.get(what);
        if (!as) {
            if (what === 'local_day') {
                this.need(name, 'ms');
            }
            as = this.names.claim(`${e.alias}_${what}`);
            e.needs.set(what, as);
        }
        return as;
    }
    num = (name: string) => this.need(name, 'number');
    day = (name: string) => this.need(name, 'day');
    ms = (name: string) => this.need(name, 'ms');
    checked = (name: string) => this.need(name, 'checked');
    /** A `datetime` field's calendar day in the spec's zone (or a `date` field's day). */
    localDay = (name: string) =>
        this.fields.get(name)?.kind === 'datetime' ? this.need(name, 'local_day') : this.need(name, 'day');
    /** `q0`'s, `q1`'s and `q2`'s columns, and of each field what they are, by name. */
    layers(zoneOffset: (ms: string) => string) {
        const q0: string[] = [];
        const q1: string[] = [];
        const q2: string[] = [];
        const each: FieldLayers[] = [];
        const d = this.d;
        for (const [name, { alias, needs }] of this.used) {
            const type = this.typeOf(name);
            const cast = this.castOf(name);
            const column = `t.${identifier(name, 'column')}`;
            q0.push(`${cast ? `CAST(${column} AS ${cast})` : column} AS ${alias}`);
            const late: string[] = [];
            let day: FieldLayers['day'];
            const make = (sql: string, later = sql) => {
                q1.push(sql);
                late.push(later);
            };
            const ms = needs.get('ms');
            if (ms) {
                const trimmed = d.instantText?.(`t.${identifier(name, 'column')}`);
                const text = trimmed ? this.names.claim(`${alias}_text`) : alias;
                if (trimmed) {
                    q0.push(`${trimmed} AS ${text}`);
                }
                const parsed = (from: string) => `${d.instantOf(alias, from, type)} AS ${ms}`;
                make(parsed(text), parsed(d.instantText?.(alias) ?? alias));
            }
            const number = needs.get('number');
            if (number) {
                make(`${d.numberOf(alias, type)} AS ${number}`);
            }
            const plainDay = needs.get('day');
            if (plainDay) {
                make(`${d.dayOf(alias, type)} AS ${plainDay}`);
            }
            const checked = needs.get('checked');
            if (checked) {
                make(`${d.checkedOf(alias, type)} AS ${checked}`);
            }
            const localDay = needs.get('local_day');
            if (localDay) {
                day = {
                    name: localDay,
                    sql: `CASE WHEN ${ms} IS NOT NULL THEN ${d.localDay(`${ms} + ${zoneOffset(ms!)}`)} END AS ${localDay}`,
                };
                q2.push(day.sql);
            }
            each.push({ name, alias, late, names: [...needs.values()], ...(day ? { day } : {}) });
        }
        return { q0, q1, q2, each };
    }
}

/**
 * Whether DuckDB sorts only for the first rows. It does up to 5,000 of them, or 0.7% of the rows it expects (its own
 * rule, `TopN::CanOptimize`); past that it sorts them all, and slower than with the count beside them, since numbering
 * an analytical table's rows then keeps the sort on one thread. It expects fewer rows than a filter leaves, so a
 * filtered list isn't asked this way. For 10,001 rows, before and after: 1 million 1.0 and 1.5 s (so it stays as
 * before), 2 million 3.1 and 0.6 s, 6 million 10.4 and 1.2 s.
 */
const sortsShort = (first: number, of: number) => first <= 5_000 || first <= of * 0.007;

/** Of which tables a filtered list `picksFirst`: this many rows or more, in files of this many on average. */
export const PICKS_FROM = { rows: 300_000, perFile: 10_000 };
/** DuckDB's own limit for `arg_min`. */
const MOST_PICKED = 999_999;
/**
 * Whether a filtered list first finds which rows it keeps, holding no more of each than its sort value and its place
 * in the table, and then reads those. It opens each file twice, which in smaller ones takes longer than what it
 * spares. For 10,001 rows, before and after: 300,000 0.40 and 0.30 s, 3 million 3.4 and 0.8 s, 6 million 7.6 and
 * 1.5 s; 1 million in files of 1,000 0.74 and 1.0 s (so it stays as before).
 */
const picksFirst = ({ rows, of, files = 0, picks }: NonNullable<CompileInput['kept']>) =>
    files > 0 && rows < MOST_PICKED && (picks ?? (of >= PICKS_FROM.rows && of / files >= PICKS_FROM.perFile));

/** Compiles a checked spec to one statement (SQLite unless the input names a dialect) and the plan to shape its rows. */
export function compileSpec(input: CompileInput): CompiledSpec {
    return new Compiler(input).compile();
}

class Compiler {
    private d: Dialect;
    private b: Binder;
    private refs: FieldRefs;
    private spec: QuerySpec;
    private today: string;
    private zone: string;
    private segments: QuerySegment[];
    private measures: QueryMeasure[];
    private byName = new Map<string, QueryMeasure>();
    /** `q3`'s extra columns. */
    private q3: string[] = [];
    /** A grouping by element (`each`): `qe`, `q3` with a row per element, holds its key. */
    private each?: { alias: string; raw: string; type: string };
    /** The day a row counts on, and how many rows a group has. */
    private readonly countedOn: string;
    private readonly allRows: string;
    /** What the rows are joined to for their order (`Dialect.nameOf`). */
    private readonly joins: string[] = [];
    /** Each measure's columns: a row's value and whether it takes the row, their total, and the measure. */
    private readonly columns: ReadonlyArray<Record<'result' | 'value' | 'taken' | 'total', string>>;
    private span: { from: number; to: number } = { from: -Infinity, to: Infinity };

    constructor(private input: CompileInput) {
        this.spec = input.spec;
        this.zone = input.timeZone;
        this.today = todayIn(this.zone, input.now);
        this.d = input.dialect ?? SQLITE;
        this.b = new Binder(this.d.param);
        const casts = new Map<string, string>();
        const types = new Map(
            input.table.columns.map((c) => {
                const cast = this.d.wholeNumbers?.(c.type);
                if (cast) {
                    casts.set(c.name, cast);
                }
                return [c.name, cast ? 'INTEGER' : baseColumnType(c.type)];
            }),
        );
        const names = new ColumnNames();
        // The table's own first: what is made of them gives way.
        const columns = new Map([...input.fields.keys()].map((name) => [name, names.claim(name)]));
        this.refs = new FieldRefs(
            input.fields,
            this.d,
            (name) => types.get(name) ?? 'TEXT',
            (name) => casts.get(name),
            names,
            (name) => columns.get(name) ?? names.claim(name),
        );
        this.segments = specSegments(this.spec);
        const behind = input.figure?.behind?.measures;
        this.measures = (this.spec.measures ?? []).filter((m) => !behind || ('op' in m && behind.includes(m.name)));
        for (const m of this.measures) {
            this.byName.set(m.name, m);
        }
        this.columns = this.measures.map(({ name }) => ({
            result: names.claim(name),
            value: names.claim(`${name}_value`),
            taken: names.claim(`in_${name}`),
            total: names.claim(`${name}_total`),
        }));
        this.countedOn = names.claim('counted_on');
        this.allRows = names.claim('all_rows');
    }

    private field(name: string): SpecField {
        const field = this.input.fields.get(name);
        if (!field) {
            // checkSpec refuses unknown fields; reaching here is a bug, not input.
            throw new Error(`Unknown field ${name}: run checkSpec first.`);
        }
        return field;
    }
    private kindOf(name: string): FieldKind {
        const field = this.field(name);
        return field.kind === 'id' ? field.baseKind : field.kind;
    }
    private get aggregate() {
        return !!this.measures.length || !!this.spec.time?.bucket || !!this.spec.windows?.length;
    }

    // Filters ----------------------------------------------------------------

    /** A filter as SQL that is 1 or 0, never null. */
    filter(node: FilterNode): string {
        if ('all' in node) {
            return and(node.all.map((n) => this.filter(n)));
        }
        if ('any' in node) {
            return or(node.any.map((n) => this.filter(n)));
        }
        return this.condition(node.field, node.op, node.value);
    }

    private empty(name: string, kind: FieldKind) {
        const raw = this.refs.raw(name);
        const type = this.refs.typeOf(name);
        return LIST_KINDS.includes(kind) ? this.d.noItems(raw, type) : this.d.isBlank(raw, type);
    }

    /** A filter value with `$me` resolved to the viewer. */
    private resolve(value: unknown): unknown {
        return value && typeof value === 'object' && !Array.isArray(value) && '$me' in value ? this.input.me : value;
    }

    private condition(name: string, op: FilterOp, value: FilterValue | undefined): string {
        const kind = this.kindOf(name);
        const b = this.b;
        if (op === 'is_empty') {
            return this.empty(name, kind);
        }
        if (op === 'is_not_empty') {
            return `NOT ${this.empty(name, kind)}`;
        }
        const list = (Array.isArray(value) ? value : [value]).map((v) => this.resolve(v));
        const one = list[0];
        if (TEXT_KINDS.includes(kind)) {
            const want = fold(String(one));
            const empty = this.empty(name, kind);
            if (want === '' && (op === 'is' || op === 'is_not')) {
                return op === 'is' ? empty : `NOT ${empty}`;
            }
            const low = this.d.lower(this.refs.raw(name), this.refs.typeOf(name));
            const p = b.bind(want);
            switch (op) {
                case 'is':
                    return `(NOT ${empty} AND ${low} = ${p})`;
                case 'is_not':
                    return `(${empty} OR ${low} <> ${p})`;
                case 'contains':
                    return `(NOT ${empty} AND instr(${low}, ${p}) > 0)`;
                case 'not_contains':
                    return `(${empty} OR instr(${low}, ${p}) = 0)`;
                case 'starts_with':
                    return `(NOT ${empty} AND instr(${low}, ${p}) = 1)`;
                case 'ends_with':
                    return `(NOT ${empty} AND ${this.d.endsWith(low, p)})`;
            }
        }
        if (NUMBER_KINDS.includes(kind)) {
            const n = this.refs.num(name);
            const [x, y] = list.map((v) => b.bind(v as number));
            const ops: Partial<Record<FilterOp, string>> = { eq: '=', lt: '<', lte: '<=', gt: '>', gte: '>=' };
            if (op === 'neq') {
                return `(${n} IS NULL OR ${n} <> ${x})`;
            }
            if (op === 'between') {
                return `coalesce(${n} >= ${x} AND ${n} <= ${y}, 0)`;
            }
            return `coalesce(${n} ${ops[op]} ${x}, 0)`;
        }
        switch (kind) {
            case 'checkbox':
                return `(${this.refs.checked(name)} = ${one === true ? 1 : 0})`;
            case 'date':
                return this.dateCondition(name, op, value);
            case 'datetime':
                return this.datetimeCondition(name, op, value);
            case 'select':
            case 'person': {
                const raw = this.refs.raw(name);
                const type = this.refs.typeOf(name);
                const empty = this.d.isBlank(raw, type);
                const text = `(${this.d.textOf(raw, type)})`;
                const wanted = list.map((v) => b.bind(String(v)));
                switch (op) {
                    case 'is':
                        return `(NOT ${empty} AND ${text} = ${wanted[0]})`;
                    case 'is_not':
                        return `(${empty} OR ${text} <> ${wanted[0]})`;
                    case 'is_any_of':
                        return `(NOT ${empty} AND ${text} IN (${wanted.join(', ')}))`;
                    case 'is_none_of':
                        return `(${empty} OR ${text} NOT IN (${wanted.join(', ')}))`;
                }
                break;
            }
            case 'multi_select':
            case 'people': {
                const wanted = [...new Set(list.map(String))].map((v) => b.bind(v));
                switch (op) {
                    case 'has_any_of':
                    case 'has_none_of':
                    case 'has_all_of':
                        return this.d.hasItems(op, this.refs.raw(name), this.refs.typeOf(name), wanted);
                }
                break;
            }
        }
        // checkSpec holds every operator to its kind.
        throw new Error(`No SQL for "${op}" on ${kind}: run checkSpec first.`);
    }

    /** A filter's day: `today`, or `YYYY-MM-DD`. */
    private dayValue(value: unknown): string {
        return value === 'today' ? this.today : String(value);
    }
    /** A `within` value's dates. */
    private within(value: FilterValue | undefined): ClosedRange {
        const v = value as { relative?: 'past' | 'next'; count?: number; unit?: never; period?: never };
        return 'period' in v
            ? periodRange(v.period as never, this.today)
            : relativeRange(v.relative!, v.count!, v.unit!, this.today);
    }

    private dateCondition(name: string, op: FilterOp, value: FilterValue | undefined) {
        const d = this.refs.day(name);
        const b = this.b;
        if (op === 'within') {
            const range = this.within(value);
            return `coalesce(${d} >= ${b.bind(range.from)} AND ${d} <= ${b.bind(range.to)}, 0)`;
        }
        if (op === 'between') {
            const [from, to] = (value as unknown[]).map((v) => b.bind(this.dayValue(v)));
            return `coalesce(${d} >= ${from} AND ${d} <= ${to}, 0)`;
        }
        const ops: Partial<Record<FilterOp, string>> = {
            is: '=',
            before: '<',
            after: '>',
            on_or_before: '<=',
            on_or_after: '>=',
        };
        return `coalesce(${d} ${ops[op]} ${b.bind(this.dayValue(value))}, 0)`;
    }

    /** A bound as [first instant, first instant after]: a day covers the day in the zone. */
    private instantBound(value: unknown): [number, number] {
        if (value === 'today' || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value))) {
            const day = this.dayValue(value);
            return [zoneStart(day, this.zone), zoneStart(addDays(day, 1), this.zone)];
        }
        const at = wallInstant(String(value), this.zone);
        if (at === undefined) {
            throw new Error(`Not a date and time: ${String(value).slice(0, 40)}; run checkSpec first.`);
        }
        return [at, at + 1];
    }

    private datetimeCondition(name: string, op: FilterOp, value: FilterValue | undefined) {
        const ms = this.refs.ms(name);
        const b = this.b;
        const range = (from: number, to: number) => `coalesce(${ms} >= ${b.bind(from)} AND ${ms} < ${b.bind(to)}, 0)`;
        if (op === 'within') {
            const days = this.within(value);
            return range(zoneStart(days.from, this.zone), zoneStart(addDays(days.to, 1), this.zone));
        }
        if (op === 'between') {
            const [from, to] = (value as unknown[]).map((v) => this.instantBound(v));
            return range(from[0], to[1]);
        }
        const [start, end] = this.instantBound(value);
        switch (op) {
            case 'is':
                return range(start, end);
            case 'before':
                return `coalesce(${ms} < ${b.bind(start)}, 0)`;
            case 'after':
                return `coalesce(${ms} >= ${b.bind(end)}, 0)`;
            case 'on_or_before':
                return `coalesce(${ms} < ${b.bind(end)}, 0)`;
            case 'on_or_after':
                return `coalesce(${ms} >= ${b.bind(start)}, 0)`;
        }
        throw new Error(`No SQL for "${op}" on datetime: run checkSpec first.`);
    }

    // Sorting rows, as `compareRows` ---------------------------------------------

    /** ORDER BY terms for one field: empties last (or first), then its sort key in `dir`. */
    private fieldSort(name: string, dir: 'asc' | 'desc', empty: 'first' | 'last' = 'last'): string[] {
        const field = this.field(name);
        const kind = field.kind;
        const raw = this.refs.raw(name);
        const type = this.refs.typeOf(name);
        const dl = this.d;
        const blank = dl.isBlank(raw, type);
        const d = dir === 'desc' ? ' DESC' : '';
        const emptyLast = (isEmpty: string) =>
            `(CASE WHEN ${isEmpty} THEN ${empty === 'first' ? 0 : 1} ELSE ${empty === 'first' ? 1 : 0} END)`;
        switch (kind) {
            case 'checkbox':
                return [`${this.refs.checked(name)}${d}`];
            case 'number':
            case 'currency':
            case 'percent': {
                const n = this.refs.num(name);
                return [emptyLast(`${n} IS NULL`), `${n}${d}`];
            }
            case 'date': {
                const day = this.refs.day(name);
                return [emptyLast(`${day} IS NULL`), `${day}${d}`];
            }
            case 'datetime': {
                const ms = this.refs.ms(name);
                return [emptyLast(`${ms} IS NULL`), `${ms}${d}`];
            }
            case 'select': {
                const options = field.options ?? [];
                const text = `(${dl.textOf(raw, type)})`;
                const index = options.length
                    ? `CASE ${text} ${options.map((o, i) => `WHEN ${this.b.bind(o.id)} THEN ${i}`).join(' ')} ELSE ${options.length} END`
                    : '0';
                const keyed = (key: string) => `(CASE WHEN ${blank} THEN NULL ELSE ${key} END)${d}`;
                return [emptyLast(blank), keyed(index), keyed(dl.lower(text, 'TEXT')), keyed(dl.binary(text))];
            }
            case 'person': {
                const people = this.input.people ?? [];
                const text = `(${dl.textOf(raw, type)})`;
                // Past 2,000 people, by id.
                const join = (sql: (n: number) => string) => this.joins.push(sql(this.joins.length)) - 1;
                const name =
                    people.length && people.length <= 2_000
                        ? dl.nameOf(text, people, (v) => this.b.bind(v), join)
                        : text;
                const keyed = (key: string) => `(CASE WHEN ${blank} THEN NULL ELSE ${key} END)${d}`;
                return [emptyLast(blank), keyed(dl.lowerOnce(name)), keyed(dl.binary(name))];
            }
            default: {
                // Text, ids: numbers before text, then text as NOCASE and code points.
                const numeric = dl.isNumber(raw, type);
                const keyed = (key: string) => `(CASE WHEN ${blank} THEN NULL ELSE ${key} END)${d}`;
                return [
                    emptyLast(blank),
                    keyed(`(CASE WHEN ${numeric} THEN 0 ELSE 1 END)`),
                    keyed(`(CASE WHEN ${numeric} THEN ${raw} END)`),
                    keyed(dl.lower(raw, type)),
                    keyed(dl.binary(raw)),
                ];
            }
        }
    }

    // Time, groupings and segments --------------------------------------------

    /** The spec's time fields, in fallback order. */
    private timeFields(): string[] {
        const time = this.spec.time;
        if (!time) {
            return [];
        }
        return typeof time.field === 'string' ? [time.field] : time.field.coalesce;
    }
    /** `q3`'s `countedOn` (the row's day in the zone) and `c_tf` (which fallback field gave it). */
    private timeColumns() {
        const names = this.timeFields();
        if (!names.length) {
            return;
        }
        const days = names.map((n) => this.refs.localDay(n));
        this.q3.push(
            days.length === 1 ? `${days[0]} AS ${this.countedOn}` : `coalesce(${days.join(', ')}) AS ${this.countedOn}`,
        );
        if (days.length > 1) {
            this.q3.push(`CASE ${days.map((d, i) => `WHEN ${d} IS NOT NULL THEN ${i}`).join(' ')} END AS c_tf`);
        }
    }

    /** A grouping's key in `q3` (`c_g<n>`) and its natural order (option order, empty last). */
    /** A field grouping's value for a row: what `groupBy` groups by, and what `exact` compares. */
    private groupValue(group: { field: string; bucket?: DateBucket | { step: number } }): string {
        const kind = this.kindOf(group.field);
        const raw = this.refs.raw(group.field);
        if (DATE_KINDS.includes(kind)) {
            const day = this.refs.localDay(group.field);
            return typeof group.bucket === 'string' ? this.d.bucketOf(day, group.bucket) : day;
        }
        if (NUMBER_KINDS.includes(kind)) {
            const num = this.refs.num(group.field);
            return typeof group.bucket === 'object'
                ? `(floor(${this.d.real(num)} / ${this.b.bind(group.bucket.step)}) * ${this.b.bind(group.bucket.step)})`
                : num;
        }
        if (kind === 'checkbox') {
            return this.refs.checked(group.field);
        }
        return `CASE WHEN ${this.d.isBlank(raw, this.refs.typeOf(group.field))} THEN NULL ELSE ${raw} END`;
    }

    /** `exact`'s conditions: each group's value equal to the row's, exactly (`IS NULL` for none). */
    private exactConditions(): string[] {
        return (this.input.exact ?? []).map((group) => {
            if ('segment' in group) {
                const { rules } = group.segment;
                const place = `CASE ${rules.map((r, i) => `WHEN ${this.filter(r.when)} THEN ${i}`).join(' ')} ELSE ${rules.length} END`;
                return `(${place}) IN (${group.places.map((p) => this.b.bind(p)).join(', ')})`;
            }
            if ('time' in group) {
                const days = group.time.map((n) => this.refs.localDay(n));
                const day = days.length === 1 ? days[0]! : `coalesce(${days.join(', ')})`;
                return `coalesce(${this.d.binary(this.d.bucketOf(day, group.bucket))} = ${this.d.binary(this.b.bind(group.value))}, 0)`;
            }
            const { field, value } = group;
            if (group.each) {
                const bound = value === null ? null : this.b.bind(String(value));
                return this.d.holdsElement(this.refs.raw(field), this.refs.typeOf(field), bound);
            }
            const key = this.groupValue(group);
            if (value === null) {
                return `(${key} IS NULL)`;
            }
            const bound = this.groupBound(field, value);
            if (bound === null) {
                return '0';
            }
            return NUMBER_KINDS.includes(this.kindOf(field))
                ? `coalesce(${key} = ${bound}, 0)`
                : `coalesce(${this.d.binary(key)} = ${this.d.binary(bound)}, 0)`;
        });
    }

    /** A group's value as an answer has it, to compare with `groupValue`; null for a number that is none. */
    private groupBound(field: string, value: string | number | boolean): string | null {
        if (!NUMBER_KINDS.includes(this.kindOf(field))) {
            return this.b.bind(typeof value === 'boolean' ? (value ? 1 : 0) : value);
        }
        // An integer past 2^53 comes back as its exact text: compared as that integer, not a float or text.
        return typeof value === 'string' && /^-?\d{1,40}$/.test(value)
            ? `CAST(${this.b.bind(value)} AS HUGEINT)`
            : typeof value === 'number' && Number.isFinite(value)
              ? this.b.bind(value)
              : null;
    }

    private groupKey(
        group: NonNullable<QuerySpec['groupBy']>[number],
        n: number,
    ): PlanGroup & { order: (key: string, dir: string) => string[] } {
        // For the first groups alone, what the row holds: its group is made of that in `qo`.
        const alias = this.input.first ? `c_key${n}` : `c_g${n}`;
        if ('segment' in group) {
            const segment = this.segments.find((s) => s.name === group.segment)!;
            const rules = segment.rules.map((r, i) => `WHEN ${this.filter(r.when)} THEN ${i}`).join(' ');
            this.q3.push(`CASE ${rules} ELSE ${segment.rules.length} END AS ${alias}`);
            return {
                name: segment.name,
                kind: 'text',
                labels: [...segment.rules.map((r) => r.label), segment.other],
                order: (key, dir) => [`${key}${dir}`],
            };
        }
        const field = this.field(group.field);
        const kind = this.kindOf(group.field);
        const nullsLast = (key: string, dir: string) => [`(${key} IS NULL)`, `${key}${dir}`];
        if (group.each) {
            // Its key is made in `qe`, a row per element, not in `q3`.
            this.each = { alias, raw: this.refs.raw(group.field), type: this.refs.typeOf(group.field) };
            return { name: group.field, field: group.field, kind: 'text', order: nullsLast };
        }
        const key = this.groupValue(group);
        let order = nullsLast;
        const shownKind: FieldKind = DATE_KINDS.includes(kind) ? 'date' : field.kind;
        if (!DATE_KINDS.includes(kind) && !NUMBER_KINDS.includes(kind) && kind !== 'checkbox') {
            if (field.kind === 'select' && field.options?.length) {
                const options = field.options;
                order = (k, dir) => [
                    `(${k} IS NULL)`,
                    `(CASE ${this.d.binary(k)} ${options.map((o, i) => `WHEN ${this.b.bind(o.id)} THEN ${i}`).join(' ')} ELSE ${options.length} END)${dir}`,
                    `${k}${dir}`,
                ];
            }
        }
        this.q3.push(`${key} AS ${alias}`);
        const bucketed = typeof group.bucket === 'string' && !this.aggregate;
        return {
            name: bucketed ? `${group.field}:${group.bucket}` : group.field,
            field: group.field,
            kind: shownKind,
            ...(shownKind === 'currency' ? unitOf(field) : {}),
            ...choicesIn(field),
            ...(kind === 'checkbox' ? { checkbox: true } : {}),
            order,
        };
    }

    // The zone -------------------------------------------------------------------

    /** The zone's offset at an instant, as a balanced CASE over its offsets in the span read. */
    private zoneOffset(ms: string): string {
        const all = zoneStretches(this.zone);
        const lo = this.span.from;
        const hi = this.span.to;
        let first = 0;
        while (first + 1 < all.length && all[first + 1]!.at <= lo) {
            first++;
        }
        const stretches = all.slice(first).filter((s, i) => i === 0 || s.at <= hi);
        const tree = (items: typeof stretches): string => {
            if (items.length === 1) {
                return this.b.bind(items[0]!.offset);
            }
            const mid = Math.ceil(items.length / 2);
            return `CASE WHEN ${ms} < ${this.b.bind(items[mid]!.at)} THEN ${tree(items.slice(0, mid))} ELSE ${tree(items.slice(mid))} END`;
        };
        return `(${tree(stretches)})`;
    }

    // Compile ------------------------------------------------------------------------

    compile(): CompiledSpec {
        if (this.input.figure?.behind) {
            return this.compileBehind(this.input.figure.behind);
        }
        return this.aggregate ? this.compileAggregate() : this.compileRows();
    }

    /** The windows: the display window (or all time), or each comparison window. */
    private windowPlan(): { windows: PlanWindow[]; comparison: boolean } {
        const spec = this.spec;
        if (spec.windows?.length) {
            return {
                windows: spec.windows.map((w) => ({ label: windowLabel(w), range: windowRange(w, this.today) })),
                comparison: true,
            };
        }
        return {
            windows: [
                {
                    label: spec.window ? windowLabel(spec.window) : 'all',
                    range: spec.window ? windowRange(spec.window, this.today) : null,
                },
            ],
            comparison: false,
        };
    }

    /** Sets the span the zone's offsets must cover: the days read, a day either side. */
    private setSpan(range: DateRange) {
        this.span = {
            from: range.from === null ? -Infinity : Date.parse(`${range.from}T00:00:00Z`) - 2 * 86_400_000,
            to: range.to === null ? Infinity : Date.parse(`${range.to}T00:00:00Z`) + 3 * 86_400_000,
        };
    }

    /** `q0`'s condition: the rows near the days read, when nothing in the answer counts any other. */
    private near: string | undefined;
    private setNear(range: DateRange) {
        const [name, ...fallbacks] = this.timeFields();
        // With fallback dates the answer also counts the rows that have none.
        if (name !== undefined && !fallbacks.length && !this.refs.castOf(name)) {
            this.near = this.d.nearDays?.(`t.${identifier(name, 'column')}`, this.refs.typeOf(name), range);
        }
    }

    /**
     * `keyed`: with each row's key. `place`: that key, where each row tells it by itself (`rowPlace`); its steps are
     * then read more than once, each time only for what is asked there. `once`: the fields whose dates every row's
     * figures need (`readOfEveryRow`).
     */
    private head(
        where: string,
        { keyed = true, place, once }: { keyed?: boolean; place?: string; once?: ReadonlySet<string> } = {},
    ) {
        const t = this.d.table(identifier(this.input.table.name, 'table'));
        const keys = this.keyColumns();
        const rowid = this.input.page?.rowid;
        // A page goes by the table's rowid alias: a column may be named rowid.
        const keyCols = keys.length
            ? keys.map((k, i) => `t.${identifier(k, 'column')} AS k${i}`)
            : keyed
              ? [`${rowid ? `t.${identifier(rowid, 'column')}` : (place ?? this.d.rowKey)} AS k0`]
              : [];
        if (keys.length && rowid) {
            keyCols.push(`t.${identifier(rowid, 'column')} AS k_r`);
        }
        const { q0, q1, q2, each } = this.refs.layers((ms) => this.zoneOffset(ms));
        const from = `${t} AS t${this.near ? ` WHERE ${this.near}` : ''}`;
        const as = place ? 'AS NOT MATERIALIZED' : 'AS';
        const head = [
            `q0 ${as} (SELECT ${[...keyCols, ...q0].join(', ')} FROM ${from})`,
            `q1 ${as} (SELECT ${['*', ...q1].join(', ')} FROM q0)`,
        ];
        const elements = this.each
            ? [`qe AS (${this.d.eachElement('q3', this.each.raw, this.each.type, this.each.alias)})`]
            : [];
        if (!once || !this.d.once) {
            return [
                ...head,
                `q2 ${as} (SELECT ${['*', ...q2].join(', ')} FROM q1 WHERE ${where})`,
                `q3 ${as} (SELECT ${['*', ...this.q3].join(', ')} FROM q2)`,
                ...elements,
            ];
        }
        // What is worked out once is so for every row the filter keeps, read or not: the rest is made after that
        // step, where it is named, so that a figure of few rows makes it of those alone.
        const kept = keyCols.map((column) => column.slice(column.lastIndexOf(' ') + 1));
        const made: string[] = [];
        const days: string[] = [];
        for (const field of each) {
            // The filter names a day only of the step it is in.
            const named = !!field.day && where.includes(field.day.name);
            const early = named || once.has(field.name);
            kept.push(field.alias);
            if (early) {
                kept.push(...field.names.filter((name) => name !== field.day?.name));
            } else {
                made.push(...field.late);
            }
            if (field.day) {
                (named ? kept : days).push(field.day.sql);
            }
        }
        const after = (columns: string[], step: string) =>
            columns.length ? `(SELECT ${['*', ...columns].join(', ')} FROM ${step})` : step;
        return [
            ...head,
            this.d.once('q2', `SELECT ${kept.join(', ') || '1'} FROM q1 WHERE ${where}`),
            `q3 AS (SELECT ${['*', ...this.q3].join(', ')} FROM ${after(days, after(made, 'q2'))})`,
            ...elements,
        ];
    }

    /**
     * The fields whose dates are worth working out before anything reads them: each row's figures need them, most of
     * them several times. A date and time to group by isn't one where a range of plain dates, quick to read, may
     * leave nearly every row out.
     */
    private readOfEveryRow(ranged: boolean, counted: boolean): ReadonlySet<string> {
        const times = counted ? this.timeFields() : [];
        const slow = (name: string) => this.field(name).kind === 'datetime';
        const groups = (this.spec.groupBy ?? []).flatMap((g) =>
            'field' in g && DATE_KINDS.includes(this.kindOf(g.field)) ? [g.field] : [],
        );
        // A time's fields are all dates, or all dates and times.
        return new Set([...times, ...groups.filter((name) => !ranged || !slow(name) || times.some(slow))]);
    }

    /** A `datetime` grouping other than the time: its days may lie outside the rows' dates. */
    private wholeSpan() {
        // A datetime grouping or narrowing (`exact`) reads days outside the window: every offset of the zone.
        return [
            ...(this.spec.groupBy ?? []).flatMap((g) => ('field' in g ? [g.field] : [])),
            ...(this.input.exact ?? []).flatMap((e) => ('field' in e ? [e.field] : 'time' in e ? e.time : [])),
        ].some((name) => this.field(name).kind === 'datetime' && !this.timeFields().includes(name));
    }

    private keyColumns() {
        return this.input.keys
            ? [...this.input.keys]
            : this.input.table.columns.filter((c) => c.primaryKey).map((c) => c.name);
    }

    /** The condition that a row's day falls in a range (no range: every row). */
    private inRange(range: DateRange | null) {
        if (!range || (range.from === null && range.to === null)) {
            return '1';
        }
        const parts = [`${this.countedOn} IS NOT NULL`];
        if (range.from !== null) {
            parts.push(`${this.countedOn} >= ${this.b.bind(range.from)}`);
        }
        if (range.to !== null) {
            parts.push(`${this.countedOn} <= ${this.b.bind(range.to)}`);
        }
        return and(parts);
    }

    // A view: rows ----------------------------------------------------------------------

    /** The fields a row shows, in column order. */
    private shownFields(): SpecField[] {
        const shown = [...this.input.fields.values()].filter(
            (f) => f.nameable && f.kind !== 'blob' && f.baseKind !== 'blob',
        );
        for (const f of shown) {
            this.refs.raw(f.name);
        }
        return shown;
    }
    private shownColumns(shown: SpecField[]): string[] {
        return shown.map((f) => {
            const raw = this.refs.raw(f.name);
            const cell = this.d.shown(raw, this.refs.typeOf(f.name));
            return cell === raw ? raw : `${cell} AS ${raw}`;
        });
    }

    private compileRows(): CompiledSpec {
        const spec = this.spec;
        const span = this.input.page;
        const where = and([
            ...(spec.filter ? [this.filter(spec.filter)] : []),
            ...this.exactConditions(),
            ...(span?.within ? [this.filter(span.within)] : []),
            // A filter is 1 or 0, never null: NOT leaves out exactly its rows.
            ...(span?.skip ? [`NOT ${this.filter(span.skip)}`] : []),
        ]);
        const shown = this.shownFields();
        this.timeColumns();
        const range = spec.window ? windowRange(spec.window, this.today) : null;
        this.setSpan(this.wholeSpan() ? { from: null, to: null } : (range ?? { from: null, to: null }));
        const groups = (spec.groupBy ?? []).map((g, i) => this.groupKey(g, i));
        // Segments not grouped on still show, as a column each.
        const segmentCols: PlanGroup[] = [];
        this.segments.forEach((segment, i) => {
            if ((spec.groupBy ?? []).some((g) => 'segment' in g && g.segment === segment.name)) {
                return;
            }
            const rules = segment.rules.map((r, k) => `WHEN ${this.filter(r.when)} THEN ${k}`).join(' ');
            this.q3.push(`CASE ${rules} ELSE ${segment.rules.length} END AS c_s${i}`);
            segmentCols.push({
                name: segment.name,
                kind: 'text',
                labels: [...segment.rules.map((r) => r.label), segment.other],
            });
        });
        const order: string[] = [];
        groups.forEach((g, i) => order.push(...g.order(`c_g${i}`, '')));
        for (const s of spec.sort ?? []) {
            order.push(...this.fieldSort(s.field, s.dir, s.empty));
        }
        const keys = this.keyColumns();
        order.push(...(keys.length ? keys.map((_, i) => `k${i}`) : ['k0']));
        const page = this.input.page;
        const { listed, kept } = this.input;
        const narrowed = where !== and([]) || !!this.near || range !== null;
        const first = listed ?? (kept && !narrowed && sortsShort(kept.rows + 1, kept.of) ? kept.rows + 1 : undefined);
        // DuckDB counts them by themselves, and sorts only for the first: beside the rows it would hold every
        // column of each of them.
        const apart = first !== undefined && this.d.engine === 'duckdb';
        const place =
            kept && first === undefined && narrowed && !page && !keys.length && picksFirst(kept)
                ? this.d.rowPlace?.(this.input.table.columns)
                : undefined;
        // The answer says how many only of a list asked to be short, and beside a total. One whose rows are picked
        // first counts them on its way, and keeps the rows as long as before: an answer is cut by its bytes too.
        const counted = !!place || (apart && (listed !== undefined || !!spec.totals));
        if (keys.length && page?.rowid) {
            order.push('k_r');
        }
        const select = [
            ...(keys.length ? keys.map((_, i) => `k${i}`) : ['k0']),
            ...(page?.keysOnly ? [] : this.shownColumns(shown)),
            ...groups.map((_, i) => `c_g${i}`),
            ...segmentCols.map((_, i) => `c_s${this.segments.findIndex((s) => s.name === segmentCols[i]!.name)}`),
            ...(page || apart || place ? [] : ['count(*) OVER () AS c_n']),
            ...(counted ? ['c_n'] : []),
        ];
        let after = '';
        let limit = '';
        if (page && this.d.engine !== 'sqlite') {
            // Keyset paging reads SQLite's types and literals (CB-451).
            throw new Error('A view page compiles for SQLite only.');
        }
        if (page) {
            const terms = order.map((t) =>
                t.endsWith(' DESC') ? { e: t.slice(0, -5), desc: true } : { e: t, desc: false },
            );
            select.push(...terms.map((t, i) => `${t.e} AS c_o${i}`));
            // Each sort value's SQLite type: an integer past 2^53 reads back as text.
            select.push(...terms.map((t, i) => `typeof(${t.e}) AS c_y${i}`));
            after = page.after ? ` AND ${this.keyset(terms, page.after)}` : '';
            limit = ` LIMIT ${this.b.bind(page.limit + 1)}`;
        }
        if (first !== undefined) {
            limit = ` LIMIT ${this.b.bind(first)}`;
        }
        const head = this.head(where, { ...(place ? { place } : {}) });
        const by = order.map(this.d.orderTerm).join(', ');
        const joined = this.joins.map((join) => ` ${join}`).join('');
        const picked = () =>
            [
                `WITH ${head.join(',\n')}`,
                `q4 AS NOT MATERIALIZED (SELECT * FROM q3 WHERE ${this.inRange(range)})`,
                `q5 AS MATERIALIZED (SELECT arg_min(k0, ${this.d.sortKey!(order)}, ${this.b.bind(kept!.rows + 1)}) AS c_first, count(*) AS c_n FROM q4${joined})\nSELECT ${select.join(', ')} FROM q4${joined}, (SELECT c_n FROM q5) AS n WHERE k0 IN (SELECT unnest(c_first) FROM q5) ORDER BY ${by}`,
            ].join(',\n');
        const sql = place
            ? picked()
            : apart
              ? `WITH ${head.join(',\n')},\nq4 AS NOT MATERIALIZED (SELECT * FROM q3 WHERE ${this.inRange(range)})\nSELECT ${select.join(', ')} FROM q4${joined}${counted ? ', (SELECT count(*) AS c_n FROM q4) AS n' : ''} ORDER BY ${by}${limit}`
              : `WITH ${head.join(',\n')}\nSELECT ${select.join(', ')} FROM q3${joined} WHERE ${this.inRange(range)}${after} ORDER BY ${by}${limit}`;
        return {
            sql,
            params: this.b.params,
            plan: {
                mode: 'rows',
                engine: this.d.engine,
                today: this.today,
                timeZone: this.zone,
                sourceRange: range ?? { from: null, to: null },
                fields: shown.map((f) => ({ name: f.name, kind: f.kind, ...unitOf(f), ...choicesIn(f) })),
                keys,
                groups: [...groups.map(({ order: _, ...g }) => g), ...segmentCols],
                measures: [],
                windows: range ? [{ label: windowLabel(spec.window!), range }] : [],
                comparison: false,
                totals: !!spec.totals,
                subtotals: false,
                verified: false,
                baseMeasures: [],
                ...(page ? { orderTerms: order.length } : {}),
                ...(listed === undefined ? {} : { listed }),
            },
        };
    }

    /**
     * The rows behind a figure (`FigureMeasures.behind`): its query's own
     * dates, filter and narrowing, and of those the rows one of its measures
     * takes, verified as it needs them. Those that bring it something first;
     * `lacking`: only those that one of these takes but that hold no amount for it, whatever else they bring. What else is asked
     * (`BehindAsked`) is decided over all of them, beside how many there are.
     */
    private compileBehind({ limit, lacking, oldest = [], same }: NonNullable<FigureMeasures['behind']>): CompiledSpec {
        const { spec, d } = this;
        const where = and([...(spec.filter ? [this.filter(spec.filter)] : []), ...this.exactConditions()]);
        const shown = this.shownFields();
        this.timeColumns();
        const range = spec.window ? windowRange(spec.window, this.today) : null;
        this.setSpan(this.wholeSpan() ? { from: null, to: null } : (range ?? { from: null, to: null }));
        this.setNear(range ?? { from: null, to: null });
        this.measureColumns();
        const verified = this.hasVerified();
        const measures = this.measures.filter((m): m is BaseMeasure => 'op' in m);
        const exact = measures.map((m, i) => {
            const sums = m.field && takesAmounts(m);
            const digits = sums && d.exactOf?.(this.refs.raw(m.field!), this.refs.typeOf(m.field!));
            return sums ? digits || this.columns[i]!.value : '1';
        });
        const taken = measures.map((_, i) => and([this.columns[i]!.taken, ...(verified ? [`c_ok${i}`] : [])]));
        const brings = or(measures.map((_, i) => and([taken[i]!, `${this.columns[i]!.value} IS NOT NULL`])));
        // As the figure counts them (`rowCounts`): a row a count has no value for lacks no amount.
        const lacks = measures.flatMap((m, i) =>
            takesAmounts(m) && lacking?.includes(m.name) ? [and([taken[i]!, `${this.columns[i]!.value} IS NULL`])] : [],
        );
        const [only] = measures;
        const extreme = measures.length === 1 && (only!.op === 'min' || only!.op === 'max') ? only!.op : undefined;
        // By the amount as it is stored where `value` rounds it: `q4`'s own column, not the rounded one shown under its name.
        const { value } = this.columns[0]!;
        const amount = extreme && exact[0] !== value ? `q4.${this.refs.raw(only!.field!)}` : value;
        const keys = this.keyColumns();
        // An analytical table's rows have no key, and numbering them all would only cost time.
        const key = keys.length ? keys.map((_, i) => `k${i}`) : d.engine === 'sqlite' ? ['k0'] : [];
        const times = this.timeFields();
        const dates = oldest.map((name) => (this.kindOf(name) === 'date' ? this.refs.day(name) : this.refs.ms(name)));
        const one = same === undefined ? undefined : this.refs.raw(same);
        const order = [
            // Of the rows that lack an amount, one may still bring another: they all go by their dates.
            ...(lacking ? [] : ['(CASE WHEN c_has THEN 0 ELSE 1 END)']),
            // By the first that all of them have; the others' terms are the same for every row then.
            ...dates.map((date, i) => `CASE WHEN c_by = ${i} THEN ${date} END`),
            ...(extreme ? [`${amount}${extreme === 'max' ? ' DESC' : ''}`] : []),
            ...(times.length ? [`${this.countedOn} DESC`] : []),
            // One date is its own day already: sorting by it again would read it from its text twice more for each row.
            ...(times.length === 1 && this.kindOf(times[0]!) === 'date'
                ? []
                : times.flatMap((name) => this.fieldSort(name, 'desc'))),
            ...key,
        ];
        // How many there are: DuckDB counts them by themselves, since beside the rows it would hold every column
        // of each of them. SQLite either reads the table twice or holds them, which near a million rows takes
        // it past a query's time: it reads one row more instead, which says whether these are all. Asked to decide
        // something over all of them, it does so where they are few enough (`mostDecided`).
        const decides = dates.length > 0 || one !== undefined;
        const apart = d.engine === 'duckdb' || decides;
        const select = [
            ...key,
            ...this.shownColumns(shown),
            ...measures.flatMap((_, i) => [
                `CASE WHEN ${taken[i]} THEN 1 ELSE 0 END AS c_y${i}`,
                `CASE WHEN ${taken[i]} AND ${this.columns[i]!.value} IS NOT NULL THEN ${exact[i]} END AS c_a${i}`,
            ]),
            ...(apart ? ['c_n', 'c_c'] : []),
            ...(dates.length ? ['c_by'] : []),
            ...(one ? ['c_same'] : []),
        ];
        const head = this.head(where, { keyed: !!key.length });
        const over = [
            'count(*) AS c_n',
            'count(CASE WHEN c_has THEN 1 END) AS c_c',
            ...dates.map((date, i) => `count(${date}) AS c_d${i}`),
            ...(one
                ? [`CASE WHEN count(${one}) = count(*) AND min(${one}) = max(${one}) THEN 1 ELSE 0 END AS c_same`]
                : []),
        ];
        const most = decides ? d.mostDecided : undefined;
        // One more than it decides over says that there are more: then it says nothing of them, not even how many.
        const all = `SELECT ${over.join(', ')} FROM ${most === undefined ? 'q4' : `(SELECT * FROM q4 LIMIT ${most + 1}) AS f HAVING count(*) <= ${most}`}`;
        const by = dates.map((_, i) => `WHEN c_d${i} = c_n THEN ${i}`).join(' ');
        const from = !apart
            ? 'q4'
            : `q4 LEFT JOIN (${by ? `SELECT *, CASE ${by} END AS c_by FROM (${all}) AS m` : all}) AS n ON 1 = 1`;
        const sql = `WITH ${head.join(',\n')},\nq4 AS ${apart ? 'NOT MATERIALIZED ' : ''}(SELECT *, ${brings} AS c_has FROM q3 WHERE ${and([this.inRange(range), lacking && !lacks.length ? '1 = 0' : or(lacking ? lacks : taken)])})\nSELECT ${select.join(', ')} FROM ${from} ORDER BY ${order.map(d.orderTerm).join(', ')} LIMIT ${this.b.bind(apart ? limit : limit + 1)}`;
        return {
            sql,
            params: this.b.params,
            plan: {
                mode: 'rows',
                engine: d.engine,
                today: this.today,
                timeZone: this.zone,
                sourceRange: range ?? { from: null, to: null },
                fields: shown.map((f) => ({ name: f.name, kind: f.kind, ...unitOf(f), ...choicesIn(f) })),
                keys,
                groups: [],
                measures: [],
                windows: range ? [{ label: windowLabel(spec.window!), range }] : [],
                comparison: false,
                totals: true,
                subtotals: false,
                verified,
                baseMeasures: [],
                behind: { measures: measures.map((m) => m.name), limit, ...(dates.length ? { oldest } : {}) },
            },
        };
    }

    /**
     * The rows after a previous row's sort values, as `ORDER BY` puts
     * them (SQLite's: null first ascending, last descending), nested so it
     * grows with the terms, not their square.
     */
    private keyset(terms: Array<{ e: string; desc: boolean }>, after: AfterValue[]): string {
        if (after.length !== terms.length) {
            throw new Error('A page goes on after one value per sort term.');
        }
        let out = '0';
        for (let i = terms.length - 1; i >= 0; i--) {
            const { e, desc } = terms[i]!;
            const value = after[i]!;
            // Binary data and integers past 2^53 can't be bound here: checked literals
            // compare as SQLite's BLOBs and 64-bit INTEGERs do.
            let literal: string | undefined;
            if (value !== null && typeof value === 'object') {
                if ('blob' in value && /^(?:[0-9a-f]{2})*$/.test(value.blob)) {
                    literal = `X'${value.blob}'`;
                } else if ('int' in value && /^-?\d{1,19}$/.test(value.int)) {
                    literal = value.int;
                } else {
                    throw new Error('A binary after-value is lowercase hex; an integer one, its digits.');
                }
            }
            const v = literal ?? (value as SqlParam);
            const at = () => literal ?? this.b.bind(v);
            const past =
                v === null
                    ? desc
                        ? '0'
                        : `${e} IS NOT NULL`
                    : desc
                      ? `(${e} < ${at()} OR ${e} IS NULL)`
                      : `${e} > ${at()}`;
            out = i === terms.length - 1 ? past : `(${past} OR (${e} IS ${v === null ? 'NULL' : at()} AND ${out}))`;
        }
        return out;
    }

    // Aggregates ----------------------------------------------------------------------

    private hasVerified() {
        return !!this.spec.source.verified || this.measures.some((m) => 'op' in m && !!m.verified);
    }

    /** A measure's kind and currency in the answer. */
    private plans = new Map<string, PlanMeasure>();
    /** Each measure's plan, worked out once (derived ones read their inputs'). */
    private measurePlan(m: QueryMeasure): PlanMeasure {
        let plan = this.plans.get(m.name);
        if (!plan) {
            // A placeholder first, so a (refused) cycle can't recurse.
            this.plans.set(m.name, { name: m.name, kind: 'number', base: false, running: false });
            plan = this.planOf(m);
            this.plans.set(m.name, plan);
        }
        return plan;
    }
    private planOf(m: QueryMeasure): PlanMeasure {
        if ('op' in m) {
            const field = m.field ? this.field(m.field) : undefined;
            const kind = m.field ? this.kindOf(m.field) : undefined;
            const counts = m.op === 'count' || m.op === 'count_distinct';
            const shown: FieldKind = counts
                ? 'number'
                : (m.op === 'min' || m.op === 'max') && kind && DATE_KINDS.includes(kind)
                  ? kind
                  : field && NUMBER_KINDS.includes(field.kind)
                    ? field.kind
                    : 'number';
            return {
                name: m.name,
                kind: shown,
                base: true,
                running: false,
                field: m.field,
                ...(!counts && field?.kind === 'currency' && field.currency ? { currency: field.currency } : {}),
                ...(!counts && field?.kind === 'currency' && field.minorUnits ? { minorUnits: true } : {}),
            };
        }
        // Derived and running measures carry their inputs' currency (checkSpec allows one).
        const deps = this.depsOf(m);
        const units = deps.map((d) => this.measurePlan(this.byName.get(d)!)).filter((p) => p.currency);
        return {
            name: m.name,
            kind: units.length ? 'currency' : 'number',
            base: false,
            running: 'running' in m || deps.some((d) => this.measurePlan(this.byName.get(d)!).running),
            ...(units[0]?.currency ? { currency: units[0].currency } : {}),
            ...(units[0]?.minorUnits ? { minorUnits: true } : {}),
        };
    }
    private depsOf(m: QueryMeasure): string[] {
        if ('op' in m) {
            return [];
        }
        if ('running' in m) {
            return [m.running.of];
        }
        const out: string[] = [];
        const walk = (e: MeasureExpr) => {
            if (typeof e === 'string') {
                out.push(e);
            } else if (typeof e === 'object') {
                Object.values(e)[0].forEach(walk);
            }
        };
        walk(m.expr);
        return out;
    }
    private isRunning(name: string, seen = new Set<string>()): boolean {
        const m = this.byName.get(name);
        if (!m || seen.has(name)) {
            return false;
        }
        seen.add(name);
        return 'running' in m || this.depsOf(m).some((d) => this.isRunning(d, seen));
    }

    /**
     * The column another measure reads a measure from: a base measure's
     * aggregate (its `total`, or its verified part `c_v<n>` when any rows
     * are checked), any other measure's own column (its `result`).
     */
    private inputCol(name: string): string {
        const m = this.byName.get(name)!;
        const i = this.measures.indexOf(m);
        return 'op' in m ? (this.hasVerified() ? `c_v${i}` : this.columns[i]!.total) : this.columns[i]!.result;
    }
    /** A derived measure's arithmetic over its inputs' columns: each one named once, never inlined. */
    private exprSql(e: MeasureExpr, zeroFilled = false): string {
        if (typeof e === 'number') {
            // Floating point, as SQLite binds it, even alone (a whole number binds as an integer in DuckDB).
            return this.d.real(this.b.bind(e));
        }
        if (typeof e === 'string') {
            const m = this.byName.get(e)!;
            const zero = zeroFilled && 'op' in m && (m.op === 'sum' || m.op === 'count');
            return zero ? `coalesce(${this.inputCol(e)}, 0)` : this.inputCol(e);
        }
        const [op, args] = Object.entries(e)[0] as [string, MeasureExpr[]];
        const parts = args.map((x) => this.exprSql(x, zeroFilled));
        switch (op) {
            case 'add':
            case 'sub':
            case 'mul':
                return this.d.arith(
                    op,
                    parts.map((sql, i) => ({ sql, int: this.exprInt(args[i]!) })),
                );
            default:
                // Null on zero.
                return `(CASE WHEN ${parts[1]} = 0 THEN NULL ELSE ${this.d.real(parts[0]!)} / ${parts[1]} END)`;
        }
    }
    /** A derived measure's column: its arithmetic, a metric's figure with its gaps filled (`FigureMeasures.zeroFilled`). */
    private derivedSql(m: DerivedMeasure): string {
        if (!this.input.figure?.zeroFilled?.includes(m.name)) {
            return this.exprSql(m.expr);
        }
        const present = or([...new Set(this.depsOf(m))].map((name) => `${this.inputCol(name)} IS NOT NULL`));
        return `CASE WHEN ${present} THEN ${this.exprSql(m.expr, true)} END`;
    }
    /** Whether an expression is an exact integer: see `Dialect.arith`. */
    private exprInt(e: MeasureExpr): boolean {
        if (typeof e === 'number') {
            return false;
        }
        if (typeof e === 'string') {
            return this.measureInt(e);
        }
        const [op, args] = Object.entries(e)[0] as [string, MeasureExpr[]];
        return op !== 'div' && args.every((x) => this.exprInt(x));
    }
    private ints = new Map<string, boolean>();
    /** Whether a measure is an exact integer: counts, sums and extremes of INTEGER columns, and integer arithmetic over them. */
    private measureInt(name: string): boolean {
        const known = this.ints.get(name);
        if (known !== undefined) {
            return known;
        }
        // A placeholder first, so a (refused) cycle can't recurse.
        this.ints.set(name, false);
        const m = this.byName.get(name)!;
        const int =
            'op' in m
                ? m.op === 'count' || m.op === 'count_distinct' || (m.op !== 'avg' && this.integerField(m.field))
                : 'running' in m
                  ? this.measureInt(m.running.of)
                  : this.exprInt(m.expr);
        this.ints.set(name, int);
        return int;
    }
    /** Whether a field holds exact integers: a number kind over an INTEGER column. */
    private integerField(field: string | undefined): boolean {
        return !!field && NUMBER_KINDS.includes(this.kindOf(field)) && this.refs.typeOf(field) === 'INTEGER';
    }
    /** A measure's level: base measures 0, any other one past every measure it reads (checkSpec refuses cycles). */
    private levels = new Map<string, number>();
    private levelOf(name: string, depth = 0): number {
        const known = this.levels.get(name);
        if (known !== undefined) {
            return known;
        }
        const m = this.byName.get(name)!;
        const level =
            'op' in m || depth > this.measures.length
                ? 0
                : 1 + Math.max(0, ...this.depsOf(m).map((d) => this.levelOf(d, depth + 1)));
        this.levels.set(name, level);
        return level;
    }
    /**
     * `from` with every measure's own column (`result`), one subquery per level,
     * so each measure is computed once and a measure that reads another
     * reads its column: the statement grows with the spec, not with how
     * often measures refer to each other. Base measures show every row,
     * or (for totals) the verified ones; without `running`, running
     * values are null.
     */
    private layered(
        from: string,
        options: { base: 'all' | 'verified'; running?: (of: string, m: RunningMeasure) => string },
    ): string {
        const base = this.measures.flatMap((m, i) =>
            'op' in m
                ? [`${options.base === 'verified' ? `c_v${i}` : this.columns[i]!.total} AS ${this.columns[i]!.result}`]
                : [],
        );
        let sql = `SELECT ${['*', ...base].join(', ')} FROM ${from}`;
        const levels = this.measures.map((m) => this.levelOf(m.name));
        for (let level = 1; level <= Math.max(0, ...levels); level++) {
            const cols = this.measures.flatMap((m, i) => {
                if (levels[i] !== level || 'op' in m) {
                    return [];
                }
                if ('running' in m) {
                    return [
                        `${options.running ? options.running(this.inputCol(m.running.of), m) : 'NULL'} AS ${this.columns[i]!.result}`,
                    ];
                }
                return [`${this.derivedSql(m)} AS ${this.columns[i]!.result}`];
            });
            sql = `SELECT ${['*', ...cols].join(', ')} FROM (${sql})`;
        }
        return `(${sql})`;
    }

    /** A bucket's place in a window: how many buckets after the window's first (`first`, a bucket start) it starts. */
    private bucketPlace(b: string, first: string, bucket: DateBucket): string {
        return this.d.bucketPlace(b, this.b.bind(first), bucket);
    }

    /** The aggregates of each base measure (`total`), its verified part (`c_v`) and its excluded part (`c_x`). */
    private baseAggregates(inWindow: string, empty: boolean): string[] {
        const out: string[] = [];
        const verified = this.hasVerified();
        this.measures.forEach((m, i) => {
            if (!('op' in m)) {
                return;
            }
            const value = this.columns[i]!.value;
            const flag = this.columns[i]!.taken;
            const agg = (extra: string) => {
                const when = and([inWindow, flag, ...(extra ? [extra] : [])].filter((p) => p !== '1'));
                switch (m.op) {
                    case 'count':
                        return `count(CASE WHEN ${when} AND ${value} IS NOT NULL THEN 1 END)`;
                    case 'count_distinct':
                        return `count(DISTINCT CASE WHEN ${when} THEN ${value} END)`;
                    case 'sum':
                    case 'avg':
                        return `${this.d.total(m.op, this.integerField(m.field))}(CASE WHEN ${when} THEN ${value} END)`;
                    default:
                        return `${m.op}(CASE WHEN ${when} THEN ${value} END)`;
                }
            };
            out.push(`${empty ? 'NULL' : agg('')} AS ${this.columns[i]!.total}`);
            if (verified) {
                out.push(`${empty ? 'NULL' : agg(`c_ok${i}`)} AS c_v${i}`);
                out.push(`${empty ? 'NULL' : agg(`NOT c_ok${i}`)} AS c_x${i}`);
            }
        });
        if (verified) {
            out.push(`${empty ? 'NULL' : `count(CASE WHEN ${inWindow} AND c_unv THEN 1 END)`} AS c_unv`);
        }
        return out;
    }

    /** `q3`'s per-measure value, filter and verified flags. */
    private measureColumns() {
        const verified = this.hasVerified();
        const source = this.spec.source.verified ? this.filter(this.spec.source.verified) : '1';
        const oks: string[] = [];
        this.measures.forEach((m, i) => {
            if (!('op' in m)) {
                return;
            }
            let value = '1';
            if (m.field) {
                const kind = this.kindOf(m.field);
                const counted = m.op === 'count' && !this.input.figure?.amounts?.includes(m.name);
                if (counted || m.op === 'count_distinct') {
                    const raw = this.refs.raw(m.field);
                    value = `CASE WHEN ${this.empty(m.field, kind)} THEN NULL ELSE ${raw} END`;
                } else if (NUMBER_KINDS.includes(kind)) {
                    value = this.refs.num(m.field);
                } else if (kind === 'date') {
                    value = this.refs.day(m.field);
                } else {
                    value = this.refs.ms(m.field);
                }
            }
            this.q3.push(`${value} AS ${this.columns[i]!.value}`);
            this.q3.push(`${m.where ? this.filter(m.where) : '1'} AS ${this.columns[i]!.taken}`);
            if (verified) {
                const ok = and([source, ...(m.verified ? [this.filter(m.verified)] : [])].filter((p) => p !== '1'));
                this.q3.push(`${ok} AS c_ok${i}`);
                oks.push(`c_ok${i}`);
            }
        });
        if (verified) {
            // A row is unverified when the source's check, or any measure's, leaves it out.
            const ok = and(
                [
                    source,
                    ...this.measures.flatMap((m) => ('op' in m && m.verified ? [this.filter(m.verified)] : [])),
                ].filter((p) => p !== '1'),
            );
            this.q3.push(`NOT ${ok} AS c_unv`);
        }
    }

    /**
     * The first groups (`ranked`, all of them, and `chosen`), and `qo`: `q3` with every other group's rows as one
     * group, before anything is added up. What each measure is over those is then worked out from their own rows.
     */
    private firstGroups(
        first: FirstGroups,
        groups: ReadonlyArray<{ order: (key: string, dir: string) => string[] }>,
        shown: DateRange | null,
    ): string[] {
        const { over = shown, beside } = first;
        const keys = groups.map((_, i) => `c_key${i}`);
        const same = keys.map((key) => this.d.same(`q3.${key}`, `r.${key}`)).join(' AND ');
        const mine = keys.map((key, i) => `CASE WHEN r.c_in IS NOT NULL THEN q3.${key} END AS c_g${i}`);
        const qo = `qo AS (SELECT q3.*, ${mine.join(', ')}, CASE WHEN r.c_in IS NULL THEN 1 ELSE 0 END AS c_o FROM q3 LEFT JOIN chosen r ON ${same})`;
        if (first.chosen) {
            const rows = first.chosen.groups.map((group) => {
                const cells = keys.map((key, i) => {
                    const [by, value] = [this.spec.groupBy![i]!, group[i] ?? null];
                    return `${(value !== null && 'field' in by && this.groupBound(by.field, value)) || 'NULL'} AS ${key}`;
                });
                return `SELECT ${[...cells, '1 AS c_in'].join(', ')}`;
            });
            return [`chosen AS MATERIALIZED (${rows.join(' UNION ALL ')})`, qo];
        }
        const dated = this.inRange(over);
        const near = beside ? or([dated, this.inRange(beside)]) : dated;
        const figure = (name: string) => {
            const column = (of: string) => this.columns[this.measures.findIndex((m) => m.name === of)]!.result;
            // A sum over rows without an amount isn't known, whatever its arithmetic makes of it.
            const unknown = Object.entries(this.input.figure?.rows ?? {}).map(([sum, rows]) =>
                and([`${column(sum)} IS NULL`, `${column(rows)} > 0`]),
            );
            return unknown.length ? `(CASE WHEN ${or(unknown)} THEN NULL ELSE ${column(name)} END)` : column(name);
        };
        const order = first.sort.flatMap(({ field, dir }) => {
            const desc = dir === 'desc' ? ' DESC' : '';
            const at = (this.spec.groupBy ?? []).findIndex((g) => ('field' in g ? g.field : g.segment) === field);
            const key = at < 0 ? figure(field) : '';
            return at < 0 ? [`(${key} IS NULL)`, `${key}${desc}`] : groups[at]!.order(keys[at]!, desc);
        });
        const place = ['(c_in = 0)', ...order, ...groups.flatMap((group, i) => group.order(keys[i]!, ''))];
        const figures = [...this.baseAggregates(dated, false), `count(CASE WHEN ${dated} THEN 1 END) AS c_in`];
        const added = `SELECT ${[...keys, ...figures, `count(*) AS ${this.allRows}`].join(', ')} FROM q3 WHERE ${near} GROUP BY ${keys.join(', ')}`;
        return [
            `ranked AS MATERIALIZED (SELECT * FROM ${this.layered(`(${added})`, { base: 'all' })})`,
            `chosen AS MATERIALIZED (SELECT ${[...keys, 'c_in'].join(', ')} FROM ranked ORDER BY ${place.map(this.d.orderTerm).join(', ')} LIMIT ${this.b.bind(first.rows)})`,
            qo,
        ];
    }

    private compileAggregate(): CompiledSpec {
        const { spec } = this;
        const { first } = this.input;
        const bucket = spec.time?.bucket;
        const { windows, comparison } = this.windowPlan();
        const where = and([...(spec.filter ? [this.filter(spec.filter)] : []), ...this.exactConditions()]);
        this.timeColumns();
        const groups = (spec.groupBy ?? []).map((g, i) => this.groupKey(g, i));
        this.measureColumns();
        const verified = this.hasVerified();
        const runnings = this.measures.filter((m): m is RunningMeasure => 'running' in m);
        const timeOrdered = (m: (typeof runnings)[number]) =>
            !!bucket && (m.running.order === undefined || this.timeFields().includes(m.running.order));
        // The rows each window reads: the display window, widened back
        // to the earliest date a running value needs. Rows before the window
        // count only as opening balances, so they fold into opening keys that
        // sort before every bucket: '' for all earlier history, then ' 1',
        // ' 2', … from each running value's start date on.
        const reads = windows.map((w) => {
            if (!w.range) {
                return { from: null, to: null, openings: [] as string[], all: false };
            }
            const display = w.range;
            let all = false;
            const starts = new Set<string>();
            for (const r of runnings.filter(timeOrdered)) {
                const start = r.running.from ?? 'all';
                if (start === 'all') {
                    all = true;
                } else if (start !== 'window' && start < display.from) {
                    starts.add(start);
                }
            }
            const openings = [...starts].sort();
            return { from: all ? null : (openings[0] ?? display.from), to: display.to, openings, all };
        });
        const sourceRange: DateRange = windows.every((w) => w.range)
            ? {
                  from: reads.some((r) => r.from === null)
                      ? null
                      : reads.reduce((min, r) => (r.from! < min ? r.from! : min), reads[0]!.from!),
                  to: reads.reduce((max, r) => (r.to! > max ? r.to! : max), reads[0]!.to!),
              }
            : { from: null, to: null };
        // The groups may be chosen by other dates than those shown.
        const nearRange = [first?.over, first?.beside].reduce<DateRange>(
            (all, one) =>
                one
                    ? {
                          from: all.from !== null && one.from < all.from ? one.from : all.from,
                          to: all.to !== null && one.to > all.to ? one.to : all.to,
                      }
                    : all,
            sourceRange,
        );
        this.setSpan(this.wholeSpan() ? { from: null, to: null } : nearRange);
        this.setNear(nearRange);
        const g = [...groups.map((_, i) => `c_g${i}`), ...(first ? ['c_o'] : [])];
        /** The rows as the figures are grouped. */
        const grouped = first ? 'qo' : this.each ? 'qe' : 'q3';
        const blocks: NonNullable<CompiledSpec['steps']> = [];
        const add = (step: SqlStepName, sql: string) => blocks.push({ step, sql });
        const selects: string[] = [];
        // The union's columns, in order.
        const measureCols = this.measures.map((_, i) => this.columns[i]!.result);
        const baseIdx = this.measures.flatMap((m, i) => ('op' in m ? [i] : []));
        const extra = [
            ...(verified ? ['c_unv', ...baseIdx.map((i) => `c_x${i}`)] : []),
            ...(this.timeFields().length > 1 ? [...this.timeFields().map((_, i) => `c_cov${i}`), 'c_none'] : []),
            ...(first ? ['c_of'] : []),
        ];
        const columns = () => ['c_kind', 'c_w', 'c_i', 'c_b', ...g, ...measureCols, ...extra];
        const row = (values: Record<string, string>) =>
            columns()
                .map((c) => `${values[c] ?? 'NULL'} AS ${c}`)
                .join(', ');
        const measureValues = Object.fromEntries(measureCols.map((name) => [name, name]));
        // Filling an open-ended calendar past the cap is refused when shaped, never cut short.
        const openFill = !!bucket && spec.fill !== false && windows.some((w) => !w.range);
        if (openFill) {
            extra.push('c_over');
        }

        if (first) {
            this.firstGroups(first, groups, windows[0]!.range).forEach((sql) => add('group', sql));
        }
        if (
            first &&
            (!groups.length || comparison || runnings.length || this.each || first.chosen?.groups.length === 0)
        ) {
            // A row with several values would count once for each in the rest; the others have no such rest.
            throw new Error(
                'The first groups are of one window, without running values or a field with several values.',
            );
        }
        const left = first && !first.others ? ['c_o = 0'] : [];

        windows.forEach((w, j) => {
            const read = reads[j]!;
            const display = w.range;
            const keys = [...(bucket ? ['c_b'] : []), ...g];
            let bucketExpr = bucket ? this.d.bucketOf(this.countedOn, bucket) : null;
            // Rows before the window keep their own buckets, so every measure
            // is computed per bucket as it would be if shown. A start
            // (the window's, or a running value's) inside a bucket splits off
            // the bucket's earlier rows under a key that sorts just before it.
            const bounds = bucket && display ? [...new Set([...read.openings, display.from])].sort() : [];
            const split = bounds.filter((b) => bucketStart(b, bucket!) < b);
            const splitKey = (b: string) => `${addDays(bucketStart(b, bucket!), -1)}~${split.indexOf(b)}`;
            if (split.length) {
                bucketExpr = `CASE ${split.map((b) => `WHEN ${this.countedOn} >= ${this.b.bind(bucketStart(b, bucket!))} AND ${this.countedOn} < ${this.b.bind(b)} THEN ${this.b.bind(splitKey(b))}`).join(' ')} ELSE ${bucketExpr} END`;
            }
            /** The first key of rows on or after `start`, before the window. */
            const keyFrom = (start: string) => {
                const first = bucketStart(start, bucket!);
                if (first === start) {
                    return first;
                }
                const next = split.find((b) => b > start && bucketStart(b, bucket!) === first);
                return next ? splitKey(next) : first;
            };
            const readCond = bucket
                ? and([`${this.countedOn} IS NOT NULL`, this.inRange(read)])
                : this.inRange(display);
            // a: the grouped rows the window reads.
            add(
                'add_up',
                `a${j} AS (SELECT ${[...(bucket ? [`${bucketExpr} AS c_b`] : []), ...g, ...this.baseAggregates('1', false), `count(*) AS ${this.allRows}`].join(', ')} FROM ${grouped} WHERE ${readCond}${keys.length ? ` GROUP BY ${keys.join(', ')}` : ''})`,
            );
            let filled = `a${j}`;
            if (bucket) {
                /** Those that are 0 where there are no rows. */
                const counts = new Set([
                    'c_unv',
                    ...this.measures.flatMap((m, i) =>
                        'op' in m && (m.op === 'count' || m.op === 'count_distinct')
                            ? [this.columns[i]!.total, `c_v${i}`, `c_x${i}`]
                            : [],
                    ),
                ]);
                const aggCols = this.measures.flatMap((m, i) =>
                    'op' in m ? [this.columns[i]!.total, ...(verified ? [`c_v${i}`, `c_x${i}`] : [])] : [],
                );
                if (verified) {
                    aggCols.push('c_unv');
                }
                const firstBucket = display ? bucketStart(display.from, bucket) : null;
                let inWindow: string;
                if (spec.fill === false) {
                    // Only the buckets with rows, each with its place in the window worked out, not looked up.
                    const place = firstBucket ? this.bucketPlace('a.c_b', firstBucket, bucket) : '0';
                    inWindow = `SELECT ${['a.c_b AS c_b', `${place} AS c_i`, ...g.map((x) => `a.${x}`), ...aggCols.map((col) => `a.${col}`)].join(', ')} FROM a${j} a${firstBucket ? ` WHERE a.c_b >= ${this.b.bind(firstBucket)}` : ''}`;
                } else {
                    if (display) {
                        try {
                            bucketsOf(display, bucket, this.today, MAX_BUCKETS);
                        } catch {
                            throw tooManyBuckets(bucket);
                        }
                    }
                    // c: the window's calendar of buckets, with each one's place in it.
                    const first = firstBucket ? this.b.bind(firstBucket) : `(SELECT min(c_b) FROM a${j})`;
                    const last = display ? this.b.bind(display.to) : `(SELECT max(c_b) FROM a${j})`;
                    add('calendar', this.d.calendar(`c${j}`, first, last, bucket, MAX_BUCKETS));
                    const zeroed = (col: string) => {
                        return counts.has(col) ? `coalesce(a.${col}, 0) AS ${col}` : `a.${col} AS ${col}`;
                    };
                    inWindow = `SELECT ${['c.c_b AS c_b', 'c.c_i AS c_i', ...g.map((x) => `k.${x}`), ...aggCols.map(zeroed)].join(', ')} FROM c${j} c CROSS JOIN (${g.length ? `SELECT DISTINCT ${g.join(', ')} FROM a${j}` : 'SELECT 1'}) k LEFT JOIN a${j} a ON a.c_b = c.c_b${g.map((x) => ` AND ${this.d.same(`a.${x}`, `k.${x}`)}`).join('')}`;
                }
                // Rows before the window feed running values only (their c_i is null).
                const before = firstBucket
                    ? ` UNION ALL SELECT ${['c_b', 'NULL', ...g, ...aggCols].join(', ')} FROM a${j} WHERE c_b < ${this.b.bind(firstBucket)}`
                    : '';
                add('fill', `f${j} AS (${inWindow}${before})`);
                filled = `f${j}`;
            }
            // m: measures over the grouped rows, running values over the source range.
            const running = (of: string, m: (typeof runnings)[number]) => {
                const ordered = timeOrdered(m);
                const gi = (spec.groupBy ?? []).findIndex((x) => 'field' in x && x.field === m.running.order);
                const orderKey = ordered ? 'c_b' : `c_g${gi}`;
                // In the order the groups are shown: option order, empty last.
                const orderBy = ordered ? ['c_b'] : groups[gi]!.order(orderKey, '');
                const partition = keys.filter((k) => k !== orderKey);
                const start = m.running.from ?? 'all';
                const gate =
                    !ordered || start === 'all'
                        ? '1'
                        : start === 'window'
                          ? display
                              ? `c_b >= ${this.b.bind(bucketStart(display.from, bucket!))}`
                              : '1'
                          : display && start < display.from
                            ? `c_b >= ${this.b.bind(keyFrom(start))}`
                            : `c_b >= ${this.b.bind(bucketStart(start, bucket!))}`;
                const value = gate === '1' ? of : `CASE WHEN ${gate} THEN ${of} END`;
                return `${this.d.total('sum', this.measureInt(m.running.of))}(${value}) OVER (${partition.length ? `PARTITION BY ${partition.join(', ')} ` : ''}ORDER BY ${orderBy.map(this.d.orderTerm).join(', ')} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`;
            };
            const unverifiedCol: Record<string, string> = verified ? { c_unv: 'c_unv' } : {};
            add(
                'measure',
                `m${j} AS (SELECT ${row({
                    c_kind: '9',
                    c_w: String(j),
                    c_i: bucket ? 'c_i' : 'NULL',
                    c_b: bucket ? 'c_b' : 'NULL',
                    ...Object.fromEntries(g.map((x) => [x, x])),
                    ...measureValues,
                    ...unverifiedCol,
                    ...(openFill && !display ? { c_over: `(SELECT count(*) > ${MAX_BUCKETS} FROM c${j})` } : {}),
                })} FROM ${this.layered(filled, { base: 'all', running })})`,
            );
            const shown = [...(bucket ? ['c_i IS NOT NULL'] : []), ...left];
            selects.push(`SELECT * FROM m${j}${shown.length ? ` WHERE ${shown.join(' AND ')}` : ''}`);

            // Totals over the display window, by the database, first in the answer.
            if (spec.totals || verified || first || this.timeFields().length > 1) {
                const inWin = this.inRange(display);
                const totals = (kind: number, by: string[]) => {
                    const aggs = this.baseAggregates('1', false);
                    const keyed = by.map((k) =>
                        k === 'c_b' ? `${this.d.bucketOf(this.countedOn, bucket!)} AS c_b` : k,
                    );
                    const inner = `SELECT ${[...keyed, ...aggs, `count(*) AS ${this.allRows}`, ...(kind === 0 && this.timeFields().length > 1 ? [...this.timeFields().map((_, i) => `count(CASE WHEN c_tf = ${i} THEN 1 END) AS c_cov${i}`), `(SELECT count(*) FROM q3 WHERE ${this.countedOn} IS NULL) AS c_none`] : [])].join(', ')} FROM ${by.some((k) => g.includes(k)) && (first || by.includes(this.each?.alias ?? '')) ? grouped : 'q3'} WHERE ${and([inWin, ...(by.includes('c_b') ? [`${this.countedOn} IS NOT NULL`] : [])].filter((p) => p !== '1'))}${by.length ? ` GROUP BY ${by.join(', ')}` : ''}`;
                    const values: Record<string, string> = {
                        c_kind: String(kind),
                        c_w: String(j),
                        c_b: by.includes('c_b') ? 'z.c_b' : 'NULL',
                        c_i:
                            by.includes('c_b') && display
                                ? this.bucketPlace('z.c_b', bucketStart(display.from, bucket!), bucket!)
                                : by.includes('c_b')
                                  ? '0'
                                  : 'NULL',
                        ...Object.fromEntries(g.filter((x) => by.includes(x)).map((x) => [x, `z.${x}`])),
                        ...Object.fromEntries(
                            this.measures.map((_, i) => [this.columns[i]!.result, `z.${this.columns[i]!.result}`]),
                        ),
                        ...(verified
                            ? {
                                  c_unv: 'z.c_unv',
                                  ...Object.fromEntries(baseIdx.map((i) => [`c_x${i}`, `z.c_x${i}`])),
                              }
                            : {}),
                        ...(kind === 0 && this.timeFields().length > 1
                            ? {
                                  ...Object.fromEntries(this.timeFields().map((_, i) => [`c_cov${i}`, `z.c_cov${i}`])),
                                  c_none: 'z.c_none',
                              }
                            : {}),
                        ...(kind === 0 && first
                            ? {
                                  c_of: first.chosen ? this.b.bind(first.chosen.of) : `(SELECT count(*) FROM ranked)`,
                              }
                            : {}),
                    };
                    const kept = by.includes('c_o') && left.length ? ` WHERE ${left.join(' AND ')}` : '';
                    selects.unshift(
                        `SELECT ${row(values)} FROM ${this.layered(`(${inner})`, { base: verified ? 'verified' : 'all' })} z${kept}`,
                    );
                };
                const dims = [...(bucket ? ['c_b'] : []), ...groups.map((_, i) => `c_g${i}`)];
                if (spec.totals && dims.length === 2) {
                    const by = (dim: string) => (first && dim !== 'c_b' ? [dim, 'c_o'] : [dim]);
                    totals(2, by(dims[1]!));
                    totals(1, by(dims[0]!));
                }
                totals(0, []);
            }
        });

        // Order: totals first, then the data in the spec's order or the natural one.
        const order: string[] = ['c_kind', ...(first ? ['c_o'] : [])];
        const groupOrders = groups.map((grp, i) => grp.order(`c_g${i}`, ''));
        const sortKey = (name: string, dir: string, empty: 'first' | 'last' = 'last') => {
            const desc = dir === 'desc' ? ' DESC' : '';
            if (bucket && this.timeFields().includes(name)) {
                return comparison ? [`c_i${desc}`] : [`c_b${desc}`];
            }
            const gi = (spec.groupBy ?? []).findIndex((x) => ('field' in x ? x.field : x.segment) === name);
            if (gi >= 0) {
                return groups[gi]!.order(`c_g${gi}`, desc);
            }
            const mi = this.measures.findIndex((m) => m.name === name);
            const key = comparison ? `c_s${mi}` : this.columns[mi]!.result;
            return [`(${key} IS NULL) ${empty === 'first' ? 'DESC' : ''}`.trim(), `${key}${desc}`];
        };
        for (const s of spec.sort ?? []) {
            order.push(...sortKey(s.field, s.dir, s.empty));
        }
        if (bucket) {
            order.push(comparison ? 'c_i' : 'c_b');
        }
        groupOrders.forEach((o) => order.push(...o));
        order.push('c_w');
        // With comparison windows, a measure sorts by its first window's value.
        const sortMeasures = comparison
            ? (spec.sort ?? []).flatMap((s) => {
                  const mi = this.measures.findIndex((m) => m.name === s.field);
                  const part = [...(bucket ? ['c_i'] : []), ...g];
                  return mi >= 0
                      ? [
                            `max(CASE WHEN c_w = 0 THEN ${this.columns[mi]!.result} END) OVER (PARTITION BY c_kind${part.map((p) => `, ${p}`).join('')}) AS c_s${mi}`,
                        ]
                      : [];
              })
            : [];
        const union = selects.join('\nUNION ALL\n');
        // No range and no steps: nothing reads the time.
        const counted = blocks.some(({ sql }) => sql.includes(this.countedOn));
        const once = this.readOfEveryRow(
            windows.some(({ range }) => !!range),
            counted,
        );
        const parts = [...this.head(where, { once }).map((sql, i) => ({ step: HEAD_STEPS[i]!, sql })), ...blocks];
        const result = `SELECT ${columns().join(', ')} FROM (SELECT *${sortMeasures.map((s) => `, ${s}`).join('')} FROM (${union})) ORDER BY ${order.map(this.d.orderTerm).join(', ')}`;
        const timeNames = this.timeFields();
        return {
            sql: `WITH RECURSIVE ${parts.map(({ sql }) => sql).join(',\n')}\n${result}`,
            steps: [...parts, { step: 'result', sql: result }],
            params: this.b.params,
            plan: {
                mode: 'aggregate',
                engine: this.d.engine,
                today: this.today,
                timeZone: this.zone,
                sourceRange: nearRange,
                fields: [],
                keys: [],
                groups: groups.map(({ order: _, ...grp }) => grp),
                ...(bucket ? { bucket, timeName: timeNames[0], timeKind: 'date' as FieldKind } : {}),
                measures: this.measures.map((m) => this.measurePlan(m)),
                measureColumns: measureCols,
                windows,
                comparison,
                totals: !!spec.totals,
                subtotals: !!spec.totals && [...(bucket ? ['c_b'] : []), ...groups].length === 2,
                ...(first ? { first: first.rows } : {}),
                verified,
                ...(timeNames.length > 1 ? { coverage: timeNames } : {}),
                baseMeasures: baseIdx,
            },
        };
    }
}

/** A filled answer past the bucket cap: refused, never cut short. */
export function tooManyBuckets(bucket: DateBucket) {
    return new DataError(
        `This answer would fill more than 5,000 ${bucket} buckets: use a larger bucket, a shorter window, or fill: false.`,
        400,
        'dataspace.spec_too_many_buckets',
        { bucket },
    );
}

/** Whether a bucket starting on `start` contains today. */
export function bucketPartial(start: string, bucket: DateBucket, today: string) {
    return containsDay({ from: start, to: bucketEnd(start, bucket) }, today);
}

/**
 * A metric's definition: what a number means, once, for every dashboard,
 * chat answer and app that shows it, as versioned JSON. Its measures,
 * conditions and arithmetic are the query spec's own
 * (`../dataset-query/spec.ts`); nothing here holds SQL.
 *
 * - `checkMetricDefinition` is what a save must pass: the strict schema,
 *   then the rules of the metric's kind, each problem with its JSON path.
 *   `./units.ts` then checks it against the source's field settings, and a
 *   ratio against its two parts; the server checks the query against the
 *   live table.
 * - `readMetricDefinition` is what a client reads: a metric a newer
 *   schema shaped differently is kept as `unsupported` with its name,
 *   label and meaning, never dropped.
 */
import { z } from 'zod';

import { hostileJson, utf8Length } from '../dashboards/definition.js';
import {
    baseMeasure,
    coded,
    filterCondition,
    filterNode,
    measureExpr,
    QUERY_SPEC_LIMITS,
    querySource,
    queryTime,
    SPEC_NAME,
    specPath,
    type FilterNode,
    type MeasureExpr,
    type SpecProblem,
    zodProblems,
} from '../dataset-query/spec.js';

import { keptRows } from './query.js';

/**
 * The definition's schema version. A new optional field keeps the number
 * only when a client that leaves it out still shows the right figure;
 * anything that changes the figure bumps it.
 */
export const METRICS_SCHEMA = 1;

/** The bounds of one definition. */
export const METRIC_LIMITS = {
    /** The definition as JSON, in bytes. */
    bytes: 64 * 1024,
    label: 160,
    /** Characters in the meaning, or in why two kinds of money are compared. */
    text: 1_000,
    measures: 10,
    exclude: 20,
    dimensions: 20,
} as const;

/** How a number behaves over time and across groups. */
export const METRIC_KINDS = ['flow', 'balance', 'ratio', 'distinct'] as const;
export type MetricKind = (typeof METRIC_KINDS)[number];

/** Which kind of money an amount is. */
export const MONEY_BASES = ['run_rate', 'pipeline', 'booked', 'billed', 'collected'] as const;
export type MoneyBasis = (typeof MONEY_BASES)[number];

// The query spec's own words for a name, so its measures' names get the same code.
const NAME_FORMAT = 'Use letters, digits and _ (up to 63, starting with a letter or _).';
const NAME_RESERVED = 'This name is reserved: choose another.';
/** A metric's name: letters, digits and `_`, and nothing a plain object already answers (`constructor`). */
export const metricName = z
    .string()
    .regex(SPEC_NAME, NAME_FORMAT)
    .refine((name) => !(name in Object.prototype), NAME_RESERVED);
/** One version of a metric: a new version of it doesn't change what names it. */
export const metricPin = z.object({ metric: metricName, version: z.number().int().min(1) }).strict();
const label = z.string().trim().min(1).max(METRIC_LIMITS.label);
const text = z.string().trim().min(1).max(METRIC_LIMITS.text);

// Every field a kind may lack is optional here; `metricProblems` says which kind needs which.
export const metricDefinition = z
    .object({
        schema: z.literal(METRICS_SCHEMA),
        metric: metricName,
        label,
        /** What it counts, in a sentence. */
        meaning: text,
        kind: z.enum(METRIC_KINDS),
        /** For money only. */
        basis: z.enum(MONEY_BASES).optional(),
        source: querySource.optional(),
        /** The date a flow or a distinct count is dated by; the dashboard picks the steps. */
        time: queryTime.omit({ bucket: true }).optional(),
        measures: z.array(baseMeasure).min(1).max(METRIC_LIMITS.measures).optional(),
        /** The figure: one of the measures, or arithmetic over them. */
        value: measureExpr.optional(),
        /** Rows left out, each kind of them with the label the panel shows. */
        exclude: z
            .array(z.object({ label, when: filterNode }).strict())
            .max(METRIC_LIMITS.exclude)
            .optional(),
        /** The fields it may be split by. */
        dimensions: z.array(filterCondition.shape.field).max(METRIC_LIMITS.dimensions).optional(),
        /** How often a published level is sampled: daily, whether it says so or not. `hourly` is read but not saved. */
        sample: z.enum(['daily', 'hourly']).optional(),
        better: z.enum(['up', 'down', 'none']).optional(),
        /** A ratio's two metrics, each at one version, so its figure changes only with its own version. */
        numerator: metricPin.optional(),
        denominator: metricPin.optional(),
        /** Why a ratio compares two kinds of money. */
        comparedBecause: text.optional(),
        /** How a ratio reads: 0.32 as 32%, or 3.2 orders per customer. Worked out from its parts when absent. */
        shownAs: z.enum(['percent', 'number']).optional(),
        // `checks` goes here, with the dashboards' own check schemas, once `share` and `fresh` checks exist.
    })
    .strict();
export type MetricDefinition = z.infer<typeof metricDefinition>;

export type MetricCheck =
    | { ok: true; definition: MetricDefinition; problems: [] }
    | { ok: false; problems: SpecProblem[] };

type Path = Array<string | number>;

/**
 * Whether `input` is a definition a save accepts. Lists every shape
 * problem, and every broken rule of the top-level fields whose shape is
 * right. A field with a wrong part (one measure's name, say) is held to
 * the rules once its shape is fixed.
 */
export function checkMetricDefinition(input: unknown): MetricCheck {
    const hostile = hostileJson(input);
    if (hostile) {
        return { ok: false, problems: [hostile] };
    }
    if (utf8Length(JSON.stringify(input ?? null)) > METRIC_LIMITS.bytes) {
        const kb = METRIC_LIMITS.bytes / 1024;
        return { ok: false, problems: [coded('$', 'metric_too_large', `Keep a metric under ${kb} KB.`, { kb })] };
    }
    const slots = viewerSlots(input, []);
    const parsed = metricDefinition.safeParse(input);
    // A slot where a name belongs is one problem, not also a wrong type.
    const inSlot = (path: string) =>
        slots.some((s) => path === s.path || path.startsWith(`${s.path}.`) || path.startsWith(`${s.path}[`));
    const problems = [
        ...slots,
        ...(parsed.success
            ? metricProblems(parsed.data)
            : [
                  ...zodProblems(parsed.error, input)
                      .filter((p) => !inSlot(p.path))
                      .map((p) => (p.code ? p : { ...p, code: shapeCode(p.message) })),
                  ...readableProblems(input),
              ]),
    ];
    return parsed.success && !problems.length
        ? { ok: true, definition: parsed.data, problems: [] }
        : { ok: false, problems };
}

/** The code of a shape problem the shared schemas leave without one. */
const shapeCode = (message: string) =>
    message === NAME_FORMAT ? 'name_format' : message === NAME_RESERVED ? 'name_reserved' : 'shape_wrong';

/** The rules' problems for the top-level fields of `input` that have the right shape, once its kind does. */
function readableProblems(input: unknown): SpecProblem[] {
    const kind = metricDefinition.pick({ kind: true }).strip().safeParse(input);
    if (!kind.success) {
        return [];
    }
    const fields: Record<string, unknown> = {};
    const unread = new Set<string>();
    for (const [key, schema] of Object.entries(metricDefinition.shape)) {
        const value = (input as Record<string, unknown>)[key];
        const field = schema.safeParse(value);
        if (field.success) {
            fields[key] = field.data;
        } else if (value !== undefined) {
            unread.add(key);
        }
    }
    return metricProblems({ ...fields, ...kind.data }, unread);
}

/** Everything that depends on who is looking, wherever it stands. The input is depth-checked first. */
function viewerSlots(node: unknown, path: Path): SpecProblem[] {
    if (!node || typeof node !== 'object') {
        return [];
    }
    if (Array.isArray(node)) {
        return node.flatMap((item, i) => viewerSlots(item, [...path, i]));
    }
    return [
        ...['$me', '$param', '$switch']
            .filter((slot) => Object.hasOwn(node, slot))
            .map((slot) =>
                coded(
                    specPath(path),
                    'viewer_slot',
                    `A metric is sampled with nobody looking, so it can’t use ${slot}: filter by it on the dashboard instead.`,
                    { slot },
                ),
            ),
        ...Object.entries(node).flatMap(([key, value]) => viewerSlots(value, [...path, key])),
    ];
}

/** The measures an expression names, each with its place. */
export function exprMeasures(expr: MeasureExpr, path: Path = []): Array<{ name: string; path: Path }> {
    if (typeof expr === 'string') {
        return [{ name: expr, path }];
    }
    return typeof expr === 'number'
        ? []
        : Object.entries(expr).flatMap(([op, args]) =>
              (args as MeasureExpr[]).flatMap((arg, i) => exprMeasures(arg, [...path, op, i])),
          );
}

/** An expression's terms and operators, and how deep it nests, as the query spec counts them. */
function exprSize(expr: MeasureExpr): { nodes: number; depth: number } {
    if (typeof expr !== 'object') {
        return { nodes: 1, depth: 0 };
    }
    const args = (Object.values(expr)[0] as MeasureExpr[]).map(exprSize);
    return { nodes: 1 + args.reduce((n, a) => n + a.nodes, 0), depth: 1 + Math.max(...args.map((a) => a.depth)) };
}

/**
 * How many measures multiply together in each term: 0 for a plain number,
 * 1 for a figure that adds up (measures added, subtracted, or scaled by a
 * number), NaN when the terms differ or a measure divides.
 */
function exprDegree(expr: MeasureExpr): number {
    if (typeof expr !== 'object') {
        return typeof expr === 'string' ? 1 : 0;
    }
    const [op, args] = Object.entries(expr)[0] as [string, MeasureExpr[]];
    const degrees = args.map(exprDegree);
    if (op === 'mul') {
        return degrees.reduce((sum, d) => sum + d, 0);
    }
    return op === 'div'
        ? degrees[1] === 0
            ? degrees[0]!
            : NaN
        : degrees.every((d) => d === degrees[0])
          ? degrees[0]!
          : NaN;
}

/**
 * The rules between a definition's parts. `unread` names the fields that
 * are there but have the wrong shape, so they aren't called missing.
 */
function metricProblems(
    def: Partial<MetricDefinition> & Pick<MetricDefinition, 'kind'>,
    unread: ReadonlySet<string> = new Set(),
): SpecProblem[] {
    const has = (field: keyof MetricDefinition) => def[field] !== undefined || unread.has(field);
    const problems: SpecProblem[] = [];
    const problem = (path: Path, code: string, message: string, params?: Record<string, string | number>) =>
        problems.push(coded(specPath(path), code, message, params));
    const needs = (field: 'source' | 'measures' | 'value' | 'numerator' | 'denominator') => {
        if (!has(field)) {
            problem([field], 'part_needed', `A ${def.kind} metric needs "${field}".`, { field, kind: def.kind });
        }
    };

    if (def.kind === 'ratio') {
        for (const field of [
            'basis',
            'source',
            'time',
            'measures',
            'value',
            'exclude',
            'dimensions',
            'sample',
        ] as const) {
            if (has(field)) {
                problem([field], 'ratio_parts_only', `A ratio has only its two parts: take "${field}" out.`, { field });
            }
        }
        for (const part of ['numerator', 'denominator'] as const) {
            needs(part);
            if (def.metric !== undefined && def[part]?.metric === def.metric) {
                problem([part], 'ratio_itself', 'A ratio can’t be a part of itself.');
            }
        }
        return problems;
    }

    for (const field of ['numerator', 'denominator', 'comparedBecause', 'shownAs'] as const) {
        if (has(field)) {
            problem([field], 'ratio_only', `Only a ratio has "${field}".`, { field });
        }
    }
    needs('source');
    needs('measures');
    needs('value');
    if (def.kind === 'balance' && has('time')) {
        problem(['time'], 'balance_time', 'A balance is a level at a moment, so it has no date: take "time" out.');
    } else if (def.kind !== 'balance' && !has('time')) {
        problem(['time'], 'time_needed', 'Say which date it’s counted on: set time.field.');
    }

    if (def.sample === 'hourly') {
        // Taken daily without a word, it would look like it was heard.
        problem(['sample'], 'sample_daily', 'Samples are taken once a day: take "sample" out, or set it to "daily".');
    }

    const measures = def.measures ?? [];
    const names = new Set<string>();
    measures.forEach((m, i) => {
        if (names.has(m.name)) {
            problem(['measures', i, 'name'], 'measure_twice', `The measure "${m.name}" is named twice.`, {
                name: m.name,
            });
        }
        names.add(m.name);
        if (m.op !== 'count' && m.field === undefined) {
            problem(['measures', i, 'field'], 'measure_field', `"${m.op}" needs a field.`, { op: m.op });
        }
        if (def.kind === 'distinct' && m.op !== 'count_distinct') {
            problem(['measures', i, 'op'], 'distinct_op', 'A distinct count uses "count_distinct".');
        } else if (def.kind === 'flow' && m.op !== 'sum' && m.op !== 'count') {
            problem(
                ['measures', i, 'op'],
                'flow_op',
                `A flow adds up over days, and "${m.op}" doesn’t: use "sum" or "count".`,
                {
                    op: m.op,
                },
            );
        }
    });

    // In a query, the figure, its measures and what it's split by are columns side by side.
    const time = def.time?.field;
    const columns = new Set([
        ...(def.dimensions ?? []),
        ...(time === undefined ? [] : typeof time === 'string' ? [time] : time.coalesce),
    ]);
    const taken = (path: Path, name: string) => {
        if (columns.has(name)) {
            problem(path, 'name_taken', `"${name}" is already its date or a dimension: choose another name.`, { name });
        }
    };
    taken(['metric'], def.metric ?? '');
    measures.forEach((m, i) => taken(['measures', i, 'name'], m.name));

    if (def.value !== undefined) {
        const refs = exprMeasures(def.value);
        for (const { name, path } of def.measures ? refs : []) {
            if (!names.has(name)) {
                problem(['value', ...path], 'no_measure', `This metric has no measure "${name}".`, { name });
            }
        }
        const { nodes, depth } = exprSize(def.value);
        const { exprNodes, exprDepth } = QUERY_SPEC_LIMITS;
        if (nodes > exprNodes || depth > exprDepth) {
            problem(
                ['value'],
                'value_too_large',
                `Use at most ${exprNodes} terms and operators, nested at most ${exprDepth} levels.`,
                { nodes: exprNodes, depth: exprDepth },
            );
        }
        if (def.kind === 'distinct' && typeof def.value !== 'string') {
            problem(['value'], 'distinct_value', 'Distinct counts don’t add up: name one measure.');
        } else if (def.kind !== 'distinct' && exprDegree(def.value) !== 1) {
            problem(
                ['value'],
                'value_not_additive',
                'Add or subtract measures, or scale them by a number. To divide one by another, define a ratio of two metrics.',
            );
        }
        if (def.metric !== undefined && names.has(def.metric) && def.value !== def.metric) {
            problem(
                ['value'],
                'measure_metric_name',
                `The measure "${def.metric}" has the metric’s name but isn’t its value: rename it.`,
                {
                    name: def.metric,
                },
            );
        }
    }

    const twice = (values: string[], at: (i: number) => Path, code: string, what: string) =>
        values.forEach((value, i) => {
            if (values.indexOf(value) !== i) {
                problem(at(i), code, `The ${what} "${value}" is listed twice.`, { name: value });
            }
        });
    twice(
        (def.exclude ?? []).map((e) => e.label),
        (i) => ['exclude', i, 'label'],
        'exclude_twice',
        'exclusion',
    );
    twice(def.dimensions ?? [], (i) => ['dimensions', i], 'dimension_twice', 'dimension');

    const filter = (node: FilterNode | undefined, path: Path) => {
        if (!node) {
            return;
        }
        const { filterDepth, filterConditions } = QUERY_SPEC_LIMITS;
        const { depth, conditions } = filterSize(node);
        if (depth > filterDepth) {
            problem(path, 'filter_too_deep', `Nest conditions at most ${filterDepth} levels deep.`, {
                max: filterDepth,
            });
        }
        if (conditions > filterConditions) {
            problem(path, 'filter_too_long', `Use at most ${filterConditions} conditions.`, { max: filterConditions });
        }
    };
    filter(def.source?.verified, ['source', 'verified']);
    measures.forEach((m, i) => {
        filter(m.where, ['measures', i, 'where']);
        filter(m.verified, ['measures', i, 'verified']);
    });
    def.exclude?.forEach((e, i) => filter(e.when, ['exclude', i, 'when']));
    problems.push(...keptRows(def.exclude).problems);
    return problems;
}

/** A filter's conditions, and its levels of groups. */
function filterSize(node: FilterNode): { depth: number; conditions: number } {
    if ('field' in node) {
        return { depth: 0, conditions: 1 };
    }
    const members = ('all' in node ? node.all : node.any).map(filterSize);
    return {
        depth: 1 + Math.max(...members.map((m) => m.depth)),
        conditions: members.reduce((n, m) => n + m.conditions, 0),
    };
}

// Versions --------------------------------------------------------------------

/** JSON with every object's keys sorted and absent fields left out: the same text for the same value. */
export function canonicalJson(value: unknown): string {
    return JSON.stringify(value, (_key, v: unknown) =>
        v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
            : v,
    );
}

/**
 * Whether an edit needs a new version: it changes what the metric counts,
 * a ratio's pinned versions included, or takes out a dimension a dashboard
 * may split it by. Wording (the label, the meaning, the exclusions'
 * labels, why two kinds of money are compared), whether a ratio reads as a
 * percentage, which way is better, how often it's sampled and a new
 * dimension don't.
 */
export function meaningChanged(before: MetricDefinition, after: MetricDefinition): boolean {
    const counted = ({
        label: _l,
        meaning: _m,
        better: _b,
        comparedBecause: _c,
        shownAs: _a,
        sample: _s,
        dimensions: _d,
        exclude,
        ...rest
    }: MetricDefinition) => canonicalJson({ ...rest, exclude: (exclude ?? []).map((e) => e.when) });
    const kept = new Set(after.dimensions);
    return counted(before) !== counted(after) || (before.dimensions ?? []).some((d) => !kept.has(d));
}

// Reading ---------------------------------------------------------------------

/** A metric this client can't work with: what it can still show of it. */
export interface UnsupportedMetric {
    kind: 'unsupported';
    /** The kind the definition gave it. */
    was: string;
    metric: string;
    label: string;
    meaning: string;
}

const wireMetric = z.object({
    schema: z.number().int().min(1),
    metric: z.string(),
    label: z.string(),
    meaning: z.string(),
    kind: z.string(),
});

/**
 * A stored definition as a client reads it: a field it doesn't know is
 * left out (see `METRICS_SCHEMA`), and a newer schema, or a part shaped
 * differently, makes it `unsupported`. `null` when not even its name and
 * wording can be read.
 */
export function readMetricDefinition(input: unknown): MetricDefinition | UnsupportedMetric | null {
    if (hostileJson(input)) {
        return null;
    }
    const known = metricDefinition.strip().safeParse(input);
    if (known.success) {
        return known.data;
    }
    const wire = wireMetric.safeParse(input);
    if (!wire.success) {
        return null;
    }
    const { metric, label: name, meaning, kind } = wire.data;
    return { kind: 'unsupported', was: kind, metric, label: name, meaning };
}

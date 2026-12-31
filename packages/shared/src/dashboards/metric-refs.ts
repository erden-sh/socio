/**
 * A dashboard whose blocks name metrics (`../metrics/definition.ts`) instead
 * of writing their query: the form its author saves. `metrics` at the top
 * pins one version of each, and a block's query names them with only what the
 * block may choose: its dates, steps, splits and filters.
 *
 *     "metrics": { "net_sales": { "version": 3 } },
 *     "blocks": { "sales": { "query": { "metric": "net_sales", "window": "this_month" }, … } }
 *
 * - `checkMetricDashboard` holds the form to its shape and to the rules that
 *   need nothing but the form.
 * - `metricUseProblems` holds each query to the metrics it names, once the
 *   server has found them for the person saving.
 *
 * Only the server reads this form, and only behind the `metrics` flag:
 * `dashboardDefinition` doesn't know it, so without the flag a reference is
 * refused like any field there isn't. Nothing here says which version a name
 * stands for beyond what it is given, so two versions of one metric can be
 * checked against the same block.
 */
import { z } from 'zod';

import {
    coded,
    DATE_BUCKETS,
    filterNode,
    QUERY_SPEC_LIMITS,
    querySort,
    queryWindow,
    specPath,
    type FilterCondition,
    type FilterNode,
    type SpecProblem,
    zodProblems,
} from '../dataset-query/spec.js';
import { listFormat } from '../locale.js';
import { exprMeasures, metricName, metricPin, type MetricDefinition } from '../metrics/definition.js';
import { keptRows } from '../metrics/query.js';
import type { ResolvedPart } from '../metrics/units.js';

import { updateDashboardBody } from './api.js';
import {
    barBlock,
    blockQuery,
    calloutBlock,
    checksBlock,
    DASHBOARD_LIMITS,
    dashboardDefinition,
    dashboardDefinitionJsonSchema,
    dashboardName,
    lineBlock,
    notesBlock,
    statusBlock,
    tableBlock,
    textBlock,
    tilesBlock,
    unreadableDefinition,
} from './definition.js';
import { METRIC_COMPARISONS, type MetricComparison } from './metric-compare.js';
import { paramValues } from './params.js';
import { sharedBlock } from './resolve.js';
import { limitOrder, rowLimit } from './row-limit.js';
import { AUTO_STEP } from './steps.js';

type Path = Array<string | number>;

export const METRIC_REF_LIMITS = {
    /** Metrics one dashboard names. */
    metrics: 20,
    /** Metrics one query names. */
    perQuery: 8,
    /** Characters in why a chart shows two kinds of money. */
    because: 1_000,
} as const;

/** The column of a query's steps (`bucket`), whichever date each of its metrics is counted on. */
export const METRIC_TIME_COLUMN = 'time';

/**
 * The dates a figure is compared with, each a column of its own,
 * `<metric>:previous`: the same stretch of days just before the window, or
 * the same dates a year earlier.
 */
export { METRIC_COMPARISONS, type MetricComparison };

// The form --------------------------------------------------------------------

/** A window, or the parameter that holds one. */
const windowSlot = z.union([queryWindow, z.object({ $param: dashboardName }).strict()]);

/** A step, or `auto` for one the server chooses by the window's length (`./steps.ts`). */
const QUERY_STEPS = [...DATE_BUCKETS, AUTO_STEP] as const;

/** A block's query over one metric, or over several side by side. */
export const metricQueryForm = z
    .object({
        metric: metricName.optional(),
        metrics: z.array(metricName).min(1).max(METRIC_REF_LIMITS.perQuery).optional(),
        window: windowSlot.optional(),
        compare: z.enum(METRIC_COMPARISONS).optional(),
        bucket: z.enum(QUERY_STEPS).optional(),
        /** Some of the metrics' own dimensions. */
        groupBy: z.array(z.string().min(1).max(128)).min(1).max(QUERY_SPEC_LIMITS.aggregateGroups).optional(),
        /** On the metrics' own dimensions only; a value may be a parameter. */
        filter: filterNode.optional(),
        /** By a figure, a comparison (`<metric>:previous`), a split or the steps. */
        sort: z.array(querySort).max(QUERY_SPEC_LIMITS.sorts).optional(),
        /** Only its first groups by `sort`. */
        limit: rowLimit.optional(),
    })
    .strict();
export type MetricQueryForm = z.infer<typeof metricQueryForm>;

/** As a choice beside the other queries it names at least one: a query that names nothing is no query. */
const metricQuery = [metricQueryForm.required({ metric: true }), metricQueryForm.required({ metrics: true })] as const;
const query = z.union([...blockQuery.options, ...metricQuery]);
const detail = tableBlock.shape.detail.unwrap();
const tile = tilesBlock.shape.tiles.element;
const series = barBlock.shape.series.element;
const column = tableBlock.shape.columns.element;
const { tiles, series: seriesMax, tableColumns } = DASHBOARD_LIMITS;
const chart = {
    query,
    series: z
        .array(series.partial({ label: true }))
        .min(1)
        .max(seriesMax),
    /** Why it shows two kinds of money together. */
    comparedBecause: z.string().trim().min(1).max(METRIC_REF_LIMITS.because).optional(),
};

/** A definition whose blocks may name metrics. A figure that is a metric's needs no label: it has the metric's. */
export const metricDashboard = dashboardDefinition.extend({
    /** The version of each metric the blocks name. */
    metrics: z.record(metricName, metricPin.pick({ version: true })),
    blocks: z.record(
        dashboardName,
        z.discriminatedUnion('type', [
            tilesBlock.extend({
                query,
                tiles: z
                    .array(tile.partial({ label: true }))
                    .min(1)
                    .max(tiles),
            }),
            barBlock.extend(chart),
            lineBlock.extend(chart),
            tableBlock.extend({
                query,
                columns: z
                    .array(column.partial({ label: true }))
                    .min(1)
                    .max(tableColumns),
                detail: detail.extend({ query: z.union([detail.shape.query, ...metricQuery]) }).optional(),
            }),
            checksBlock,
            statusBlock,
            textBlock,
            calloutBlock,
            notesBlock,
        ]),
    ),
});
export type MetricDashboard = z.infer<typeof metricDashboard>;

/** The JSON Schema of what a save accepts from someone who has metrics: with or without them. */
export const metricDashboardJsonSchema = () =>
    dashboardDefinitionJsonSchema(metricDashboard.partial({ metrics: true }), {
        metrics: 'The metrics the blocks name, each with its version; in a query, the metrics it shows side by side.',
        metric: 'The metric to show, by its name in the dashboard’s "metrics".',
        compare:
            'Also show each figure for the dates before, or a year earlier, as "<metric>:previous" or "<metric>:previous_year". Of a period that isn’t over, only as many days of the earlier one.',
        better: 'Which direction of change is good. Without it, what the metric says, and neither if it doesn’t say; for a figure without a metric, up.',
        comparedBecause: 'Why the chart shows two kinds of money together.',
    });

/** A save from someone who has metrics. `repick`: names whose metric is gone, to mean what has that name and version now. */
export const updateMetricDashboardBody = updateDashboardBody.extend({
    repick: z.array(metricName).max(METRIC_REF_LIMITS.metrics).optional(),
});
export type UpdateMetricDashboardBody = z.infer<typeof updateMetricDashboardBody>;

/** A block over a metric, looked at before it is added (`onlyBlock` in `./metric-block.ts`): a definition of that block alone. */
export const previewBlockBody = z
    .object({
        definition: z
            .object({
                blocks: z.record(z.string(), z.unknown()).refine((all) => {
                    const [block, ...others] = Object.values(all);
                    return !others.length && isObject(block) && isMetricQuery(block.query);
                }),
                // Only its metrics are read for it.
                sources: z.object({}).strict(),
            })
            .loose()
            .refine((def) => !Object.hasOwn(def, 'checks')),
        params: paramValues.optional(),
    })
    .strict();

const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
/** Whether a query, as written, names metrics rather than a source or another block. */
export const isMetricQuery = (written: unknown): written is MetricQueryForm =>
    isObject(written) && (Object.hasOwn(written, 'metric') || Object.hasOwn(written, 'metrics'));
/** The metrics a query names, in order. */
export const queryMetrics = ({ metric, metrics }: MetricQueryForm): string[] =>
    metrics ?? (metric === undefined ? [] : [metric]);

/** Every query of `blocks` that names metrics, with its place, whatever else is wrong with them. */
export function metricQueries(blocks: unknown): Array<{ block: string; path: Path; query: MetricQueryForm }> {
    return Object.entries(isObject(blocks) ? blocks : {}).flatMap(([block, written]) => {
        const { query: own, detail: rows } = isObject(written) ? written : {};
        return [
            { path: ['blocks', block, 'query'], query: own },
            { path: ['blocks', block, 'detail', 'query'], query: isObject(rows) ? rows.query : undefined },
        ].flatMap((found) => (isMetricQuery(found.query) ? [{ ...found, block, query: found.query }] : []));
    });
}

/** Whether a definition, as written, uses metrics: any other is `checkDashboardDefinition`'s alone. */
export const usesMetrics = (input: unknown): boolean =>
    isObject(input) && (Object.hasOwn(input, 'metrics') || metricQueries(input.blocks).length > 0);

/** `input` without a `metrics` that names none, so a dashboard that uses no metric is stored as it always was. */
export function withoutEmptyMetrics(input: unknown): unknown {
    if (!usesMetrics(input)) {
        return input;
    }
    const { metrics, ...rest } = input as { metrics?: unknown };
    const none = !!metrics && typeof metrics === 'object' && !Array.isArray(metrics) && !Object.keys(metrics).length;
    return none && !usesMetrics(rest) ? rest : input;
}

/** A list of problems, and what adds one to it. */
function collector() {
    const problems: SpecProblem[] = [];
    const problem = (path: Path, code: string, message: string, params?: Record<string, string | number>) => {
        problems.push(coded(specPath(path), code, message, params));
    };
    return { problems, problem };
}

// The form's own rules ---------------------------------------------------------

/** What only the metric says. A query over a source has these; here they would change what the figure counts. */
const METRICS_OWN = ['source', 'time', 'measures', 'segments', 'windows', 'totals', 'timeZone', 'fill'];

/** A metric query's shape, read by itself: as one choice of a union its problems would be another choice's. */
function queryShape(written: MetricQueryForm, path: Path): SpecProblem[] {
    const own = METRICS_OWN.filter((key) => Object.hasOwn(written, key));
    const rest = Object.fromEntries(Object.entries(written).filter(([key]) => !own.includes(key)));
    const parsed = metricQueryForm.safeParse(rest);
    return [
        ...own.map((field) =>
            coded(
                specPath([...path, field]),
                'metric_decides',
                `The metric decides "${field}": take it out, or use another metric.`,
                { field },
            ),
        ),
        ...(parsed.success ? [] : zodProblems(parsed.error, rest, path)),
    ];
}

export type MetricDashboardCheck =
    | { ok: true; definition: MetricDashboard; problems: [] }
    | { ok: false; problems: SpecProblem[] };

/**
 * Whether `input`, which uses metrics, has the form's shape and names each
 * metric with its version, listing every problem. What stays for later: the
 * metrics themselves (`metricUseProblems`), and the rules between a dashboard's
 * parts, which its expanded definition is held to.
 */
export function checkMetricDashboard(input: unknown): MetricDashboardCheck {
    const unreadable = unreadableDefinition(input);
    if (unreadable) {
        return { ok: false, problems: [unreadable] };
    }
    const queries = metricQueries((input as { blocks?: unknown } | null)?.blocks);
    const parsed = metricDashboard.safeParse(input);
    const places = queries.map(({ path }) => specPath(path));
    const inQuery = (at: string) =>
        places.some((place) => at === place || at.startsWith(`${place}.`) || at.startsWith(`${place}[`));
    const shape = [
        ...(parsed.success ? [] : zodProblems(parsed.error, input).filter((p) => !inQuery(p.path))),
        ...queries.flatMap(({ query: written, path }) => queryShape(written, path)),
    ];
    if (!parsed.success || shape.length) {
        return { ok: false, problems: shape };
    }
    const problems = formProblems(parsed.data, queries);
    return problems.length ? { ok: false, problems } : { ok: true, definition: parsed.data, problems: [] };
}

function formProblems(def: MetricDashboard, queries: ReturnType<typeof metricQueries>): SpecProblem[] {
    const { problems, problem } = collector();
    const used = new Set<string>();
    for (const { path, query: written } of queries) {
        if (written.metric !== undefined && written.metrics !== undefined) {
            problem([...path, 'metrics'], 'metric_or_metrics', 'Use "metric" for one metric or "metrics" for several.');
        }
        const names = [...(written.metric === undefined ? [] : [written.metric]), ...(written.metrics ?? [])];
        names.forEach((name, i) => {
            const at = [...path, ...(written.metric === undefined ? ['metrics', i] : ['metric'])];
            if (names.indexOf(name) !== i) {
                problem(at, 'metric_twice', `"${name}" is named twice.`, { name });
            } else if (!Object.hasOwn(def.metrics, name)) {
                problem(
                    at,
                    'metric_version_needed',
                    `Say which version of "${name}" this uses: add "${name}": { "version": 1 } to the dashboard's "metrics".`,
                    { name },
                );
            }
            used.add(name);
        });
        if (written.compare && written.window === undefined) {
            problem([...path, 'compare'], 'compare_window', 'A comparison needs dates to compare: add "window".');
        }
    }
    const pinned = Object.keys(def.metrics);
    for (const name of pinned.filter((n) => !used.has(n))) {
        problem(['metrics', name], 'metric_unused', `No block uses "${name}": take it out.`, { name });
    }
    if (pinned.length > METRIC_REF_LIMITS.metrics) {
        problem(['metrics'], 'metrics_max', `Use at most ${METRIC_REF_LIMITS.metrics} metrics.`, {
            max: METRIC_REF_LIMITS.metrics,
        });
    }
    // A label may be left out only where a metric gives one.
    for (const [name, block] of Object.entries(def.blocks)) {
        const metrics = new Set(metricsOf(def, name));
        for (const { path, column: figure, label } of figuresOf(name, block)) {
            if (label === undefined && !metrics.has(figure)) {
                problem([...path, 'label'], 'label_needed', `Give "${figure}" a label: only a metric brings its own.`, {
                    name: figure,
                });
            }
        }
    }
    return problems;
}

/** The metric query a block's figures come from: its own, or that of the block it names. */
function metricQueryOf(def: MetricDashboard, name: string): MetricQueryForm | undefined {
    const written = (of: string) => {
        const block = Object.hasOwn(def.blocks, of) ? def.blocks[of]! : undefined;
        return block && 'query' in block ? block.query : undefined;
    };
    const own = written(name);
    const other = own && !isMetricQuery(own) ? sharedBlock(own) : undefined;
    const found = other === undefined ? own : written(other);
    return isMetricQuery(found) ? found : undefined;
}
/** The metrics whose figures a block may show. */
export const metricsOf = (def: MetricDashboard, name: string): string[] => {
    const found = metricQueryOf(def, name);
    return found ? queryMetrics(found) : [];
};

/** The figures a block shows: a tile's measure, a chart's series, a table's columns. */
function figuresOf(name: string, block: MetricDashboard['blocks'][string]) {
    const at = (part: string, i: number): Path => ['blocks', name, part, i];
    switch (block.type) {
        case 'tiles':
            return block.tiles.map((t, i) => ({ path: at('tiles', i), column: t.measure, label: t.label }));
        case 'bar':
        case 'line':
            return block.series.map((s, i) => ({ path: at('series', i), column: s.column, label: s.label }));
        case 'table':
            return block.columns.map((c, i) => ({ path: at('columns', i), column: c.column, label: c.label }));
        default:
            return [];
    }
}

// Rules over the metrics named --------------------------------------------------

/** A metric at the version a dashboard names, as the server found it; a ratio with the two it divides. */
export interface DashboardMetric extends ResolvedPart {
    parts?: { numerator: ResolvedPart; denominator: ResolvedPart };
}

/** The definitions that read a table: a ratio's two, or the metric's own. */
export const readsOf = ({ definition, parts }: DashboardMetric): MetricDefinition[] =>
    parts ? [parts.numerator.definition, parts.denominator.definition] : [definition];

/** The fields every table behind `metrics` may be split and filtered by. */
export function sharedDimensions(metrics: readonly DashboardMetric[]): string[] {
    const [first = [], ...rest] = metrics.flatMap(readsOf).map((def) => def.dimensions ?? []);
    return first.filter((field) => rest.every((fields) => fields.includes(field)));
}

/**
 * A filter as lists of conditions, one of each of which must hold: "and" of
 * "or", however it is written. Nothing when that takes more than a filter may have.
 */
function clauses(node: FilterNode): FilterCondition[][] | undefined {
    if ('field' in node) {
        return [[node]];
    }
    const members = ('all' in node ? node.all : node.any).map(clauses);
    let lists: FilterCondition[][] = 'all' in node ? [] : [[]];
    for (const member of members) {
        if (!member) {
            return undefined;
        }
        // Any of several "ands": for every way to pick a list from each, one of those picked holds.
        lists =
            'all' in node ? [...lists, ...member] : lists.flatMap((list) => member.map((other) => [...list, ...other]));
        if (lists.reduce((n, list) => n + list.length, 0) > QUERY_SPEC_LIMITS.filterConditions) {
            return undefined;
        }
    }
    return lists;
}

/**
 * A metric's exclusions and a block's filter as one, in the two levels a
 * query's filter may nest; `tooLong` when that takes more conditions than it may have.
 */
export function metricFilter(
    { exclude }: MetricDefinition,
    block: FilterNode | undefined,
): { filter?: FilterNode; tooLong?: true } {
    return bothFilters(keptRows(exclude).filter, block);
}

/** Two filters as one that keeps the rows both keep, in the two levels a query's filter may nest; `tooLong` as `metricFilter`'s. */
export function bothFilters(
    own: FilterNode | undefined,
    block: FilterNode | undefined,
): { filter?: FilterNode; tooLong?: true } {
    if (!own || !block) {
        const filter = own ?? block;
        return filter ? { filter } : {};
    }
    const lists = clauses({ all: [own, block] });
    return lists
        ? { filter: { all: lists.map((list) => (list.length === 1 ? list[0]! : { any: list })) } }
        : { filter: { all: [own, block] }, tooLong: true };
}

/** A filter that keeps the rows any of `filters` keeps, in the same two levels; nothing when that takes more than it may have. */
export function anyFilter(filters: readonly FilterNode[]): FilterNode | undefined {
    const lists = clauses({ any: [...filters] });
    return lists && { all: lists.map((list) => (list.length === 1 ? list[0]! : { any: list })) };
}

/** The windows that end today. A balance is known only as it is now, so nothing divides by it for any other. */
export const endsToday = (window: unknown) =>
    window === 'ytd' ||
    window === 'this_month' ||
    window === 'this_quarter' ||
    window === 'trailing_12_months' ||
    (isObject(window) && Object.hasOwn(window, 'last_n'));

/** The server's messages are English; clients translate the codes. */
const either = (names: readonly string[]) => listFormat({ type: 'disjunction' }, 'en-US').format(names);

/** The conditions of a filter, each with its place. */
function conditions(node: FilterNode, path: Path): Array<{ field: string; path: Path }> {
    if ('field' in node) {
        return [{ field: node.field, path: [...path, 'field'] }];
    }
    const [key, members] = 'all' in node ? (['all', node.all] as const) : (['any', node.any] as const);
    return members.flatMap((member, i) => conditions(member, [...path, key, i]));
}

/**
 * What the metrics a dashboard names don't allow: a split that isn't one of
 * their dimensions, dates for a level that has none, two kinds of money in one
 * chart. `metrics` has each name's metric at its version. One it lacks is the
 * server's to report, and a query or a chart over it is left alone.
 */
export function metricUseProblems(def: MetricDashboard, metrics: ReadonlyMap<string, DashboardMetric>): SpecProblem[] {
    const found = (names: readonly string[]) => {
        const all = names.flatMap((name) => metrics.get(name) ?? []);
        return all.length === names.length ? all : undefined;
    };
    return [
        ...metricQueries(def.blocks).flatMap(({ query: written, path }) => {
            const named = found(queryMetrics(written));
            return [...(named ? dateProblems(def, written, named, path) : []), ...fieldProblems(written, named, path)];
        }),
        ...Object.keys(def.blocks).flatMap((name) => figureProblems(def, name, found)),
    ];
}

/** A query's dates against how its metrics are counted. */
function dateProblems(
    def: MetricDashboard,
    query: MetricQueryForm,
    metrics: readonly DashboardMetric[],
    path: Path,
): SpecProblem[] {
    const { problems, problem } = collector();
    const isLevel = (read: MetricDefinition) => read.kind === 'balance';
    /** Its name for the message, and its label for a screen's own words. */
    const saidOf = (m: DashboardMetric | undefined) => m && { name: m.definition.metric, label: m.definition.label };
    /** A level's history isn't kept: each of these would need it. `code`: a ratio over one keeps its dates, and only these go. */
    const noPast = (
        { name, label }: { name: string; label: string },
        fields: ReadonlyArray<'window' | 'bucket' | 'compare'>,
        code: 'level_now' | 'level_steps',
    ) => {
        for (const field of fields.filter((f) => query[f] !== undefined)) {
            const message = `"${name}" uses a level, known only as it is now: take "${field}" out.`;
            problem([...path, field], code, message, { name, label, field });
        }
    };
    const levels = metrics.filter((m) => readsOf(m).every(isLevel));
    const level = saidOf(levels[0]);
    const over = saidOf(metrics.find((m) => readsOf(m).some(isLevel)));
    if (level !== undefined && levels.length < metrics.length) {
        const message = `"${level.name}" is a level, known only as it is now, and the others are counted over dates: give it its own block.`;
        problem([...path, 'metrics'], 'level_alone', message, level);
    } else if (level !== undefined) {
        noPast(level, ['window', 'bucket', 'compare'], 'level_now');
    } else if (query.window === undefined) {
        const { name, label } = saidOf(metrics[0])!;
        const message = `Say which dates "${name}" covers: add "window", such as "this_month" or { "last_n": { "count": 90, "unit": "day" } }.`;
        problem([...path, 'window'], 'window_needed', message, { name, label });
    } else if (over !== undefined) {
        noPast(over, ['bucket', 'compare'], 'level_steps');
        if (!windowValues(def, query.window).every(endsToday)) {
            const message = `"${over.name}" uses a level, known only as it is now: use dates that end today, such as "ytd", or a parameter with only such choices.`;
            problem([...path, 'window'], 'level_window', message, over);
        }
    }
    return problems;
}

/** Every window a slot may hold. A parameter that takes any window holds one of unknown dates. */
function windowValues(def: MetricDashboard, window: NonNullable<MetricQueryForm['window']>): unknown[] {
    if (typeof window !== 'object' || !('$param' in window)) {
        return [window];
    }
    const param = def.parameters?.find((p) => p.name === window.$param);
    return param?.kind === 'window' && param.choices ? param.choices : [undefined];
}

/**
 * What a query splits, filters and sorts by, against its metrics' dimensions. Without
 * `metrics`, one of them isn't known: only what its own names say.
 */
function fieldProblems(
    query: MetricQueryForm,
    metrics: readonly DashboardMetric[] | undefined,
    path: Path,
): SpecProblem[] {
    const { problems, problem } = collector();
    const { groupBy = [], filter, sort = [], bucket, compare, limit } = query;
    const names = queryMetrics(query);
    const dimensions = metrics && sharedDimensions(metrics);
    const who = names.map((name) => `"${name}"`).join(', ');
    const fits = (field: string, at: Path, code: string, verb: string) => {
        if (dimensions && !dimensions.includes(field)) {
            const allowed = dimensions.length ? `can be ${verb} by ${either(dimensions)}` : `can’t be ${verb}`;
            const params = { field, metrics: names.join(', '), dimensions: dimensions.join(', ') };
            problem(at, code, `${who} ${allowed}, not by "${field}".`, params);
        }
    };
    groupBy.forEach((field, i) => {
        fits(field, [...path, 'groupBy', i], 'split_unknown', 'split');
        if (groupBy.indexOf(field) !== i) {
            problem([...path, 'groupBy', i], 'split_twice', `"${field}" is listed twice.`, { field });
        }
    });
    if (filter) {
        conditions(filter, [...path, 'filter']).forEach((c) => fits(c.field, c.path, 'filter_unknown', 'filtered'));
        const long = metrics?.find((m) => readsOf(m).some((def) => metricFilter(def, filter).tooLong));
        if (long) {
            const params = {
                ...{ name: long.definition.metric, label: long.definition.label },
                max: QUERY_SPEC_LIMITS.filterConditions,
            };
            const message = `With what "${params.name}" leaves out, this filter takes more than ${params.max} conditions: use fewer.`;
            problem([...path, 'filter'], 'metric_filter_long', message, params);
        }
    }
    // The answer's columns stand side by side: the steps, the splits and the metrics.
    const columns = [...(bucket ? [METRIC_TIME_COLUMN] : []), ...new Set(groupBy), ...names];
    for (const name of columns.filter((column, i) => columns.indexOf(column) !== i)) {
        problem(path, 'column_twice', `Two of this query's columns would be called "${name}".`, { name });
    }
    const sortable = [...columns, ...(compare ? names.map((name) => `${name}:${compare}`) : [])];
    sort.forEach(({ field }, i) => {
        if (!sortable.includes(field)) {
            const message = `This query has no column "${field}" to sort by.`;
            problem([...path, 'sort', i, 'field'], 'sort_unknown', message, { field });
        }
    });
    if (limit) {
        const times = bucket ? [METRIC_TIME_COLUMN] : [];
        const by = limitOrder({ limit, groups: groupBy.length, sort, times, figures: names, compare }, path);
        if (path[2] === 'detail') {
            // Said here: the plain dashboard made of this one has no limit to refuse any more.
            const message = 'A row opens to all of its rows: put the limit in the table itself.';
            problem([...path, 'limit'], 'limit_detail', message);
        } else if ('message' in by) {
            problems.push(by);
        }
    }
    return problems;
}

/**
 * Whether a metric's groups add up to a whole, so that each has a share of it and bars of it may be stacked.
 * A flow's do; a level's do when all it counts is added, as an average or a highest isn't.
 */
export function addsUp({ definition: { kind, measures = [], value } }: DashboardMetric): boolean {
    const used = value === undefined ? [] : exprMeasures(value).map(({ name }) => name);
    const added = measures.every(({ name, op }) => !used.includes(name) || op === 'sum' || op === 'count');
    return (kind === 'flow' || kind === 'balance') && added;
}

/** Figures a chart draws or a table shares out that don't belong together. */
function figureProblems(
    def: MetricDashboard,
    name: string,
    found: (names: readonly string[]) => DashboardMetric[] | undefined,
): SpecProblem[] {
    const { problems, problem } = collector();
    const block = def.blocks[name]!;
    const known = new Set(metricsOf(def, name));
    /** A column's metric: its own, or the one it compares. */
    const metricOf = (column: string) => {
        const metric = column.split(':')[0]!;
        return known.has(metric) ? found([metric])?.[0] : undefined;
    };
    if (block.type === 'table') {
        block.columns.forEach(({ column, show }, i) => {
            const metric = show === 'share' ? metricOf(column) : undefined;
            if (metric && !addsUp(metric)) {
                const { metric: of, label } = metric.definition;
                const message = `"${of}" doesn’t add up across rows, so a row has no share of it. Show its value instead.`;
                problem(['blocks', name, 'columns', i, 'show'], 'share_not_additive', message, { name: of, label });
            }
        });
    }
    if (block.type !== 'bar' && block.type !== 'line') {
        return problems;
    }
    const series = block.series.flatMap((s) => metricOf(s.column) ?? []);
    const compared = block.comparison && metricOf(block.comparison.column);
    const units = (compared ? [...series, compared] : series).map((m) => m.unit);
    const scales = units.map((u) =>
        u.unit === 'money' ? `${u.currency}${u.minorUnits ? ' minor units' : ''}` : u.unit,
    );
    const other = scales.find((scale) => scale !== scales[0]);
    if (other) {
        const message = `One axis can’t show both ${scales[0]} and ${other}: use two charts.`;
        problem(['blocks', name, 'series'], 'chart_units', message, { first: scales[0]!, other });
    }
    const bases = [...new Set(units.flatMap((unit) => (unit.unit === 'money' ? [unit.basis] : [])))];
    if (bases.length > 1 && !block.comparedBecause) {
        const message = 'These are different kinds of money. Use two charts, or say why in "comparedBecause".';
        problem(['blocks', name, 'series'], 'chart_bases', message, { bases: bases.join(', ') });
    }
    // Bars stack unless the block says not to.
    const stacks = block.type === 'bar' && block.stacked !== false;
    const loose = stacks && series.length > 1 && series.find((m) => !addsUp(m));
    if (loose) {
        const { metric: of, label } = loose.definition;
        const message = `"${of}" doesn’t add up with others, so its bars can’t be stacked: set "stacked" to false.`;
        problem(['blocks', name, 'stacked'], 'stack_not_additive', message, { name: of, label });
    }
    return problems;
}

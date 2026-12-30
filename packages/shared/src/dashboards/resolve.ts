/**
 * A dashboard block's query made into a plain query spec (CB-452):
 * the source named by key, and the viewer's parameters put in their
 * typed slots. Parameters fill slots, never text:
 *
 * - `{ "$param": name }` as a filter value: a choice's value, or a date
 *   range's `[from, to]` (for `between`).
 * - `{ "$param": name }` as `window`, or an item of `windows`: a window
 *   parameter's window, or a date range as `{ between: [from, to] }`.
 * - `{ "$switch": name, "cases": { <choice>: <name> } }` as a `field`,
 *   `of` or `order`: the field or measure name for the chosen value.
 *   Every choice needs a case, so a viewer can't pick a field the
 *   definition doesn't list.
 *
 * What comes out is checked by the query spec's own schema; the server
 * then checks it against the source's live fields, as for any spec, and
 * runs it as the viewer. The compiler never sees a slot.
 */
import { todayIn, windowRange } from '../dataset-query/dates.js';
import {
    queryWindow,
    coded,
    querySpec,
    specPath,
    zodProblems,
    type QuerySort,
    type QuerySpec,
    type SpecProblem,
} from '../dataset-query/spec.js';
import { ianaTimeZone } from '../time-zone.js';

import type { BlockQuery, DashboardCheck, DashboardDefinition, DashboardParam, DateRangeValue } from './definition.js';
import { METRIC_COMPARISONS, type MetricComparison } from './metric-compare.js';
import { limitOrder, rowLimit, type LimitOrder, type RowLimit } from './row-limit.js';
import { autoStep, isAutoStep } from './steps.js';

/** A parameter's value: a choice's value, a window, or a date range. */
export type ParamValue = string | QuerySpec['window'] | DateRangeValue;
export type ParamValues = Record<string, ParamValue>;

/** What resolving needs beyond the definition: the zone `timeZone: "workspace"` means. */
export interface ResolveContext {
    workspaceTimeZone: string;
    /** The time relative dates are read at, for a step chosen by their length (`autoStep`); now without one. */
    at?: number;
}

/** A block query that names a source (not another block). */
export type SourceQuery = Record<string, unknown> & { source: string };
/** The block whose query a `{ block }` query shares; undefined for a query of its own. */
export const sharedBlock = (query: BlockQuery): string | undefined =>
    'source' in query ? undefined : (query as { block: string }).block;

type Path = Array<string | number>;

/** Where a switch may stand: a field or measure name. */
const SWITCH_KEYS = new Set(['field', 'of', 'order']);
/** The most switch combinations one query's check at save tries. */
export const SWITCH_COMBINATIONS = 64;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isParam = (v: unknown): v is { $param: string } =>
    isObject(v) && Object.keys(v).length === 1 && typeof v.$param === 'string';
export const isSwitch = (v: unknown): v is { $switch: string; cases: Record<string, unknown> } =>
    isObject(v) && '$switch' in v;

/** Each parameter's default. */
export function defaultParams(def: Pick<DashboardDefinition, 'parameters'>): ParamValues {
    return Object.fromEntries([...(def.parameters ?? [])].reverse().map((p) => [p.name, p.default]));
}

/** The zone a definition's queries run in. */
export function dashboardTimeZone(def: Pick<DashboardDefinition, 'timeZone'>, ctx: ResolveContext) {
    return !def.timeZone || def.timeZone === 'workspace' ? ctx.workspaceTimeZone : def.timeZone;
}

class Filler {
    readonly problems: SpecProblem[] = [];
    /** The slots that had problems, so the spec's own check doesn't report them again. */
    readonly bad: string[] = [];
    private readonly params: Map<string, DashboardParam>;

    constructor(
        def: Pick<DashboardDefinition, 'parameters'>,
        private readonly values: ParamValues,
    ) {
        // The first of two parameters with one name is the one that counts (the save reports the second).
        this.params = new Map([...(def.parameters ?? [])].reverse().map((p) => [p.name, p]));
    }

    problem(path: Path, code: string, message: string, params?: Record<string, string | number>) {
        this.problems.push(coded(specPath(path), code, message, params));
    }

    private param(name: string, path: Path) {
        const param = this.params.get(name);
        if (!param) {
            this.problem(path, 'no_parameter', `There is no parameter "${name}".`, { name });
        }
        return param;
    }

    /**
     * `node` with its slots filled. `inValue`: `node` is a filter
     * condition's `value` or an item of its list, the only places besides a
     * window a parameter may stand. Never inside a token there
     * (`{ relative, count, unit }`): a parameter there would make shapes
     * the save never checked.
     */
    fill(node: unknown, path: Path, key: string | number | undefined, inValue = false): unknown {
        if (Array.isArray(node)) {
            return node.flatMap((item, i) => {
                const value = this.fill(
                    item,
                    [...path, i],
                    key === 'windows' ? 'window' : i,
                    inValue && key === 'value',
                );
                // A list parameter inside a list (`is_any_of: [{ $param }]`) is its items.
                return inValue && isParam(item) && Array.isArray(value) ? value : [value];
            });
        }
        if (isParam(node) || isSwitch(node)) {
            const before = this.problems.length;
            let value: unknown;
            if (isSwitch(node)) {
                value = this.switchValue(node, path, key);
            } else if (key === 'window' || inValue) {
                value = this.paramValue(node.$param, path, key === 'window');
            } else {
                this.problem(
                    path,
                    'parameter_misplaced',
                    'A parameter fills a filter value or a window; to pick a field or measure, use a $switch.',
                );
            }
            // A switch whose chosen value has no case (a default the save refuses) is a bad slot too.
            if (this.problems.length > before || value === undefined) {
                this.bad.push(specPath(path));
            }
            // A bad switch or a misplaced parameter stands as a harmless name, so the
            // spec's own check reports only the rest.
            const misplaced = isParam(node) && key !== 'window' && !inValue;
            return value === undefined && (isSwitch(node) || misplaced) ? '_' : (value ?? node);
        }
        if (isObject(node)) {
            return Object.fromEntries(
                Object.entries(node).map(([k, v]) => [k, this.fill(v, [...path, k], k, k === 'value')]),
            );
        }
        return node;
    }

    /** The viewer's value for `param` (an own key only, never the prototype's), else its default. */
    private value(param: DashboardParam): ParamValue {
        return Object.hasOwn(this.values, param.name) ? this.values[param.name]! : param.default;
    }

    private paramValue(name: string, path: Path, window: boolean): unknown {
        const param = this.param(name, path);
        if (!param) {
            return { $param: name };
        }
        const value = this.value(param);
        if (window) {
            if (param.kind === 'choice') {
                this.problem(
                    path,
                    'window_takes_window',
                    `"${name}" is a choice; a window takes a window or date range parameter.`,
                    {
                        name,
                    },
                );
                return { $param: name };
            }
            return param.kind === 'date_range' ? { between: value } : value;
        }
        if (param.kind === 'window') {
            this.problem(
                path,
                'window_not_value',
                `"${name}" is a window; use it as the query's window, not as a value.`,
                {
                    name,
                },
            );
            return { $param: name };
        }
        return value;
    }

    private switchValue(node: { $switch: unknown; cases?: unknown }, path: Path, key: string | number | undefined) {
        if (typeof key !== 'string' || !SWITCH_KEYS.has(key)) {
            this.problem(
                path,
                'switch_place',
                'A switch picks a field or measure name: use it as a field, of or order.',
            );
            return undefined;
        }
        const keys = Object.keys(node);
        if (
            typeof node.$switch !== 'string' ||
            !isObject(node.cases) ||
            keys.some((k) => k !== '$switch' && k !== 'cases')
        ) {
            this.problem(
                path,
                'switch_shape',
                'Write a switch as { "$switch": <parameter>, "cases": { <choice>: <name> } }.',
            );
            return undefined;
        }
        const param = this.param(node.$switch, [...path, '$switch']);
        if (!param) {
            return undefined;
        }
        if (param.kind !== 'choice') {
            this.problem(
                [...path, '$switch'],
                'switch_not_choice',
                `"${param.name}" isn't a choice; only a choice switches.`,
                {
                    name: param.name,
                },
            );
            return undefined;
        }
        const cases = node.cases;
        for (const choice of param.choices) {
            if (!Object.hasOwn(cases, choice.value) || typeof cases[choice.value] !== 'string') {
                this.problem(
                    [...path, 'cases'],
                    'switch_case_missing',
                    `Give the choice "${choice.value}" a field or measure name.`,
                    { value: choice.value },
                );
            }
        }
        for (const extra of Object.keys(cases).filter((k) => !param.choices.some((c) => c.value === k))) {
            this.problem(
                [...path, 'cases', extra],
                'switch_case_extra',
                `"${extra}" isn't one of "${param.name}"'s choices.`,
                { value: extra, name: param.name },
            );
        }
        const chosen = String(this.value(param));
        const value = Object.hasOwn(cases, chosen) ? cases[chosen] : undefined;
        return typeof value === 'string' ? value : undefined;
    }
}

/** `compare`: the earlier dates its figures are shown beside, which the spec knows nothing of; `sort`: the order of both, which may be by one of those. */
export type ResolvedQuery =
    | {
          ok: true;
          spec: QuerySpec;
          compare?: MetricComparison;
          sort?: QuerySort[];
          /** Only its first groups, and what they are chosen by. */
          limit?: RowLimit & { by: LimitOrder };
      }
    | { ok: false; problems: SpecProblem[] };

/**
 * A block query (`{ source }` form) as a query spec, for `values`.
 * Problems have paths from `path`, the query's place in the definition.
 */
export function resolveBlockQuery(
    def: Pick<DashboardDefinition, 'sources' | 'parameters' | 'timeZone'>,
    query: SourceQuery,
    values: ParamValues,
    ctx: ResolveContext | undefined,
    path: Path = [],
): ResolvedQuery {
    const filler = new Filler(def, values);
    const { source, compare, limit, ...rest } = query;
    const filled = filler.fill(rest, path, undefined) as Record<string, unknown>;
    const resolvedSource = Object.hasOwn(def.sources, source) ? def.sources[source] : undefined;
    if (!resolvedSource) {
        filler.problem([...path, 'source'], 'no_source', `There is no source "${source}".`, { name: source });
        filler.bad.push(specPath([...path, 'source']));
    }
    const zone =
        filled.timeZone ??
        (ctx ? dashboardTimeZone(def, ctx) : def.timeZone === 'workspace' ? undefined : def.timeZone);
    if (isAutoStep(filled)) {
        const window = queryWindow.safeParse(filled.window);
        const today = todayIn((typeof zone === 'string' && ianaTimeZone(zone)) || 'UTC', ctx?.at ?? Date.now());
        // One without a window has a problem of its own; another's is the window's.
        const bucket = window.success ? autoStep(windowRange(window.data, today)) : 'month';
        filled.time = { ...(filled.time as object), bucket };
        if (filled.window === undefined) {
            const message = 'An "auto" bucket is chosen by the length of the window: give the query a window.';
            filler.problem([...path, 'time', 'bucket'], 'auto_step_window', message);
        }
    }
    if (compare !== undefined) {
        const at = [...path, 'compare'];
        if (!isComparison(compare)) {
            filler.problem(at, 'compare_with', 'Compare with "previous" or "previous_year".');
        } else if (filled.window === undefined) {
            filler.problem(at, 'compare_window', 'A comparison needs dates to compare: add "window".');
        } else if (filled.windows !== undefined) {
            filler.problem(at, 'compare_windows', 'Use "compare" or a list of "windows", not both.');
        } else if (!Array.isArray(filled.measures) || !filled.measures.length) {
            filler.problem(at, 'compare_measures', 'A comparison is of figures: add a measure.');
        }
    }
    const candidate = { ...filled, source: resolvedSource, ...(zone ? { timeZone: zone } : {}) };
    const parsed = querySpec.safeParse(candidate);
    const within = (at: string) =>
        filler.bad.some((bad) => at === bad || at.startsWith(`${bad}.`) || at.startsWith(`${bad}[`));
    const problems = [
        ...filler.problems,
        ...(parsed.success ? [] : zodProblems(parsed.error, candidate, path)).filter(
            (problem) => !within(problem.path),
        ),
    ];
    let limited: { limit?: RowLimit & { by: LimitOrder } } = {};
    if (limit !== undefined && parsed.success) {
        const { groupBy = [], sort = [], time, windows, measures = [] } = parsed.data;
        const asked = {
            ...{ limit, groups: groupBy.length, sort },
            // Without steps, a date the query groups by is a group like any other.
            times: !time?.bucket ? [] : typeof time.field === 'string' ? [time.field] : time.field.coalesce,
            figures: measures.map(({ name }) => name),
            compare: isComparison(compare) ? compare : undefined,
        };
        const by = limitOrder(asked, path);
        const several = groupBy.find((one) => 'field' in one && one.each);
        const running = measures.some((one) => 'running' in one);
        if ('message' in by) {
            problems.push(by);
        } else if (several && 'field' in several) {
            const { field } = several;
            const message = `"${field}" can hold several values in one row, so a limit can't put the rest together: that row would count once for each. Group by another field, or take the limit out.`;
            problems.push(coded(specPath([...path, 'limit']), 'limit_each', message, { field }));
        } else if (windows || running || !measures.length) {
            const message = 'A limit is of the groups of figures: it doesn\'t go with "windows" or running values.';
            problems.push(coded(specPath([...path, 'limit']), 'limit_with', message));
        } else {
            limited = { limit: { ...rowLimit.parse(limit), by } };
        }
    }
    if (parsed.success && !problems.length && !filler.bad.length) {
        if (!isComparison(compare)) {
            return { ok: true, spec: parsed.data, ...limited };
        }
        const { sort, ...spec } = parsed.data;
        const earlier = new Set(spec.measures?.map(({ name }) => `${name}:${compare}`));
        const own = sort?.filter(({ field }) => !earlier.has(field));
        return {
            ok: true,
            spec: { ...spec, ...(own?.length ? { sort: own } : {}) },
            compare,
            ...(sort ? { sort } : {}),
            ...limited,
        };
    }
    // A switch on a value its parameter doesn't offer: the save reports the parameter itself.
    return {
        ok: false,
        problems: problems.length
            ? problems
            : [coded(filler.bad[0]!, 'switch_no_case', 'This switch has no case for the chosen value.')],
    };
}

const isComparison = (value: unknown): value is MetricComparison =>
    (METRIC_COMPARISONS as readonly unknown[]).includes(value);

/** The query a block runs: its own, or the block it names (`{ block }`); none for a block without one. */
export function blockSource(
    def: Pick<DashboardDefinition, 'blocks'>,
    name: string,
): { block: string; query: SourceQuery } | null {
    const block = Object.hasOwn(def.blocks, name) ? def.blocks[name] : undefined;
    if (!block || !('query' in block)) {
        return null;
    }
    const shared = sharedBlock(block.query);
    if (shared !== undefined) {
        const other = Object.hasOwn(def.blocks, shared) ? def.blocks[shared] : undefined;
        return other && 'query' in other && sharedBlock(other.query) === undefined
            ? { block: shared, query: other.query as SourceQuery }
            : null;
    }
    return { block: name, query: block.query as SourceQuery };
}

/** The parameters a query reads, by its switches and its `$param` slots. */
export function usedParams(node: unknown, out = new Set<string>()): Set<string> {
    if (Array.isArray(node)) {
        node.forEach((item) => usedParams(item, out));
    } else if (isObject(node)) {
        if (isSwitch(node) && typeof node.$switch === 'string') {
            out.add(node.$switch);
        }
        if (isParam(node) && typeof node.$param === 'string') {
            out.add(node.$param);
        }
        Object.values(node).forEach((v) => usedParams(v, out));
    }
    return out;
}

/** A window a list holds twice (the viewer's pick and a fixed one, say): each would be the same column. */
function windowRepeats(spec: QuerySpec, path: Path): SpecProblem[] {
    const keys = (spec.windows ?? []).map((w) => JSON.stringify(w));
    return keys.flatMap((k, i) =>
        keys.indexOf(k) === i
            ? []
            : [coded(specPath([...path, 'windows', i]), 'window_twice', 'This window is listed twice.')],
    );
}

/**
 * A check side's spec: one figure over the whole window. A bucket would
 * answer its first bucket's figure only, so it is dropped, whatever it names.
 */
export function wholeWindow(spec: QuerySpec): QuerySpec {
    return spec.time?.bucket ? { ...spec, time: { field: spec.time.field } } : spec;
}

/**
 * The specs a block's spec runs as. A dashboard query may have a
 * `window` and comparison `windows` together (a tile's figure and its
 * "vs last year"); the server runs those as two specs, the window's and
 * the comparisons', whose columns (`net`, `net:previous_year`) the run
 * puts in one result.
 */
export function runSpecs(spec: QuerySpec): QuerySpec[] {
    if (spec.window === undefined || !spec.windows?.length) {
        return [spec];
    }
    const { windows, ...main } = spec;
    const { window: _window, ...comparisons } = spec;
    return [main, { ...comparisons, windows }];
}

/** The parameters a query's lists of windows (`windows: [{ $param }]`) hold. */
function windowListParams(node: unknown, out = new Set<string>()): Set<string> {
    if (Array.isArray(node)) {
        node.forEach((item) => windowListParams(item, out));
    } else if (isObject(node)) {
        if (Object.hasOwn(node, 'windows') && Array.isArray(node.windows)) {
            for (const item of node.windows) {
                if (isParam(item) && typeof item.$param === 'string') {
                    out.add(item.$param);
                }
            }
        }
        Object.values(node).forEach((v) => windowListParams(v, out));
    }
    return out;
}

/**
 * The parameter values that make every query a block query can run:
 * each value of each parameter it reads that has a fixed set of values
 * (a choice, a window with choices), the other parameters at their
 * defaults. `tooMany` when that is more than `SWITCH_COMBINATIONS`;
 * `problems` for a list's window parameter without choices, whose values
 * can't all be checked.
 */
export function queryCombos(
    def: Pick<DashboardDefinition, 'parameters'>,
    query: SourceQuery,
    path: Path = [],
): { combos: ParamValues[]; problems: SpecProblem[]; tooMany: boolean } {
    const params = new Map([...(def.parameters ?? [])].reverse().map((p) => [p.name, p]));
    const problems: SpecProblem[] = [];
    const varied: Array<[string, ParamValue[]]> = [];
    // Every parameter with a fixed set of values: each value a viewer may pick is checked.
    for (const name of usedParams(query)) {
        const param = params.get(name);
        if (param?.kind === 'choice') {
            varied.push([name, param.choices.map((c) => c.value)]);
        } else if (param?.kind === 'window' && param.choices) {
            varied.push([name, param.choices]);
        }
    }
    for (const name of windowListParams(query)) {
        const param = params.get(name);
        if (param && param.kind !== 'choice' && !(param.kind === 'window' && param.choices)) {
            // Any window could repeat another in the list: only a fixed set can be checked.
            problems.push(
                coded(
                    specPath([...path, 'windows']),
                    'windows_need_choices',
                    `In a list of windows, "${name}" needs choices, so each one can be checked.`,
                    { name },
                ),
            );
        }
    }
    let combos: ParamValues[] = [defaultParams(def)];
    for (const [name, choices] of varied) {
        combos = combos.flatMap((values) => choices.map((c) => ({ ...values, [name]: c })));
        if (combos.length > SWITCH_COMBINATIONS) {
            return { combos: [], problems, tooMany: true };
        }
    }
    return { combos, problems, tooMany: false };
}

/** Problems without repeats, in the order first met. */
export function uniqueProblems(problems: Iterable<SpecProblem>): SpecProblem[] {
    const seen = new Set<string>();
    return [...problems].filter((p) => {
        const key = `${p.path}\n${p.message}`;
        return seen.has(key) ? false : (seen.add(key), true);
    });
}

/**
 * A block query's problems for every value its parameters with a fixed
 * set of values (choices, windows with choices) can take (`queryCombos`), so a viewer's choice can
 * never make a query the save didn't check: a window picked twice in one
 * list, for example. Only shape problems: the server adds those against
 * the sources' live fields.
 */
export function blockQueryProblems(
    def: Pick<DashboardDefinition, 'sources' | 'parameters' | 'timeZone'>,
    query: SourceQuery,
    path: Path,
): SpecProblem[] {
    const { combos, problems, tooMany } = queryCombos(def, query, path);
    if (tooMany) {
        return [
            coded(
                specPath(path),
                'too_many_queries',
                `Its parameters make more than ${SWITCH_COMBINATIONS} queries; use fewer.`,
                { max: SWITCH_COMBINATIONS },
            ),
        ];
    }
    return uniqueProblems([
        ...problems,
        ...combos.flatMap((values) => {
            const resolved = resolveBlockQuery(def, query, values, undefined, path);
            return resolved.ok ? windowRepeats(resolved.spec, path) : resolved.problems;
        }),
    ]);
}

/** The queries a check needs, by name: a comparison's two, or the one its kind names. */
export type CheckSideName = 'left' | 'right' | 'count' | 'share' | 'fresh';
export const checkSideNames = (check: DashboardCheck): readonly CheckSideName[] =>
    'compare' in check ? ['left', 'right'] : 'count' in check ? ['count'] : 'share' in check ? ['share'] : ['fresh'];

/**
 * A check's side as a block query: one measure, named `value`; `rows` and
 * `unmatched` for a count. A share has both, and for a field's sum also the
 * `whole`, the `part` of it that matches, and the `lowest` and `highest`
 * amounts, which tell whether the amounts have one sign. A newest date is
 * the latest up to today; its field is also the query's time field, which
 * must be a date.
 */
export function checkQuery(check: DashboardCheck, side: CheckSideName): SourceQuery {
    const reads = (c: { source: string; filter?: unknown; time?: unknown; window?: unknown }, measures: unknown[]) => ({
        source: c.source,
        measures,
        ...(c.filter === undefined ? {} : { filter: c.filter }),
        ...(c.time === undefined ? {} : { time: c.time }),
        ...(c.window === undefined ? {} : { window: c.window }),
    });
    if ('compare' in check) {
        const s = check.compare[side === 'right' ? 'right' : 'left'];
        return reads(s, [{ name: 'value', ...s.measure }]);
    }
    if ('fresh' in check) {
        const { field } = check.fresh;
        const where = { field, op: 'on_or_before', value: 'today' };
        return reads({ ...check.fresh, time: { field } }, [{ name: 'newest', op: 'max', field, where }]);
    }
    const c = 'count' in check ? check.count : check.share;
    const rows = [
        { name: 'rows', op: 'count' },
        { name: 'unmatched', op: 'count', where: c.where },
    ];
    if ('count' in check || check.share.of.op === 'count') {
        return reads(c, rows);
    }
    const { field } = check.share.of;
    return reads(c, [
        ...rows,
        { name: 'whole', op: 'sum', field },
        { name: 'part', op: 'sum', field, where: c.where },
        { name: 'lowest', op: 'min', field },
        { name: 'highest', op: 'max', field },
    ]);
}

/** A block's spec for `values`, and the block whose query it is (`runs`), which the server runs once. */
export function blockSpec(def: DashboardDefinition, name: string, values: ParamValues, ctx: ResolveContext) {
    const source = blockSource(def, name);
    return source ? { runs: source.block, ...resolveBlockQuery(def, source.query, values, ctx) } : null;
}

/** One side of a check as a spec for `values`. */
export function checkSpec(
    def: DashboardDefinition,
    check: DashboardCheck,
    side: CheckSideName,
    values: ParamValues,
    ctx: ResolveContext,
) {
    return resolveBlockQuery(def, checkQuery(check, side), values, ctx);
}

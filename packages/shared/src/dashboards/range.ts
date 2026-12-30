/**
 * A dashboard's date range: its window parameter named `range` that takes
 * any window and is kept in the link. Blocks and checks follow it with
 * `"window": { "$param": "range" }`, as they read any parameter; one with
 * dates of its own keeps them, and the page says so.
 */
import { todayIn, windowLabel, windowRange, type ClosedRange } from '../dataset-query/dates.js';
import type { QueryWindow } from '../dataset-query/spec.js';

import { parseBinding, type DashboardCheck, type DashboardParam, type ReadDefinition } from './definition.js';
import { encodeWindow } from './params.js';
import {
    blockSource,
    checkQuery,
    checkSideNames,
    type CheckSideName,
    type ParamValue,
    type ParamValues,
} from './resolve.js';

export const RANGE_PARAM = 'range';
export type RangeParam = Extract<DashboardParam, { kind: 'window' }>;

/** The parameter that is the dashboard's date range, if it has one. */
export const rangeParam = (def: Pick<ReadDefinition, 'parameters'>): RangeParam | undefined =>
    (def.parameters ?? []).find(
        (param): param is RangeParam =>
            param.name === RANGE_PARAM && param.kind === 'window' && !param.choices && param.remember === 'url',
    );

/** Whether two sets of settings differ in the date range and nothing else. */
export function onlyRangeDiffers(a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>): boolean {
    const text = (values: Readonly<Record<string, unknown>>, ranges: boolean) =>
        JSON.stringify(
            Object.entries(values)
                .filter(([name]) => (name === RANGE_PARAM) === ranges)
                .sort(([x], [y]) => (x < y ? -1 : 1)),
        );
    return text(a, false) === text(b, false) && text(a, true) !== text(b, true);
}

/** Two windows that name the same days, however their keys are ordered. */
export const sameDates = (a: QueryWindow, b: QueryWindow) => encodeWindow(a) === encodeWindow(b);

/** A window's days, with today in `timeZone`: never the reader's own. */
export const rangeDays = (window: QueryWindow, timeZone: string, now: number = Date.now()): ClosedRange =>
    windowRange(window, todayIn(timeZone, now));

/**
 * The dates a block or a check covers beside the dashboard's range: it
 * follows it (`range`), has a window of its own, covers every date
 * (`all`), or limits its dates some other way (`own`: a filter on its date,
 * or several windows).
 */
export type Dates = 'range' | 'all' | 'own' | QueryWindow;

const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
type Query = Record<string, unknown>;
const list = (value: unknown): readonly unknown[] =>
    Array.isArray(value) ? value : value === undefined ? [] : [value];

/** A date range as one text, however its keys are ordered. */
const datesKey = (dates: Dates) => (typeof dates === 'object' ? encodeWindow(dates) : dates);

/** Some figures' dates, and what tells them from others': dates without a short name (`own`) differ too. */
interface Scope {
    dates: Dates;
    key: string;
}
const named = (dates: Dates): Scope => ({ dates, key: datesKey(dates) });
const unnamed = (...parts: unknown[]): Scope => ({ dates: 'own', key: `own ${JSON.stringify(parts)}` });

/** A parameter's value: what the figures ran with, else its default. */
const valueOf = (def: ReadDefinition, name: string, params: ParamValues): ParamValue | undefined =>
    Object.hasOwn(params, name) ? params[name] : def.parameters?.find((param) => param.name === name)?.default;

/** `node` with its parameters' values in their places. */
function filled(def: ReadDefinition, node: unknown, params: ParamValues): unknown {
    if (Array.isArray(node)) {
        return node.map((item) => filled(def, item, params));
    }
    if (!isObject(node)) {
        return node;
    }
    if (typeof node.$param === 'string') {
        // One without a value could hold dates: it stays, and counts as naming some.
        return valueOf(def, node.$param, params) ?? node;
    }
    if (typeof node.$switch === 'string' && isObject(node.cases)) {
        return node.cases[String(valueOf(def, node.$switch, params))] ?? node;
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, filled(def, value, params)]));
}

/** A window as written in a query. */
function windowDates(def: ReadDefinition, window: unknown, params: ParamValues): Dates {
    if (window === undefined) {
        return 'all';
    }
    if (isObject(window) && window.$param === RANGE_PARAM) {
        return 'range';
    }
    const value = filled(def, window, params);
    return Array.isArray(value)
        ? { between: value as [string, string] }
        : isObject(value) && '$param' in value
          ? 'own'
          : (value as QueryWindow);
}

/** A filter value that names dates: relative to today, a calendar period, or a day; or a parameter without a value. */
const NAMES_DATES = /"(?:relative|period|\$param)":|"(?:today|yesterday|tomorrow)"|"\d{4}-\d{2}-\d{2}/;

/**
 * What of a filter (or a running total's start, `{ from }`) limits dates, or undefined: with `fields`, only
 * conditions on one of them count. Its groups stay as they are, since all
 * and any of the same conditions cover different dates.
 */
function dateLimit(node: unknown, fields: readonly unknown[] | undefined): unknown {
    if (!isObject(node)) {
        return undefined;
    }
    if ('field' in node) {
        const { field, op, value } = node;
        // A switch without a case for its value could be any field.
        const counts = !fields?.length || typeof field !== 'string' || fields.includes(field) || fields.some(isObject);
        return counts && NAMES_DATES.test(JSON.stringify(value) ?? '') ? [field, op, value] : undefined;
    }
    if ('from' in node) {
        return node;
    }
    const limits = list(node.all ?? node.any).map((part) => dateLimit(part, fields));
    const some = limits.filter((limit) => limit !== undefined);
    // Any other condition of an "any" lets in rows of every date: it is part of the limit.
    return !some.length ? undefined : node.any ? node : some.length === 1 ? some[0] : { all: some };
}

/**
 * Whether a query is a metric's as clients get it (`shownQuery` in
 * `./metric-expand.ts`): its measures stand in for the metrics' own, and it
 * names neither their date nor their comparison.
 */
const ofMetrics = (query: Query) =>
    list(query.measures).some(
        (measure) => isObject(measure) && typeof measure.field === 'string' && measure.field.includes(':'),
    );

/**
 * The dates of figures over `window`, which `filter` and the measures' own
 * conditions (`wheres`) may limit further. Within a window only a condition
 * on the date it goes by does that: another date, such as when a customer
 * signed up, says which rows count, not which dates. Which date a metric
 * goes by isn't known here, so any may be it.
 */
function scopeOf(def: ReadDefinition, query: Query, window: unknown, wheres: readonly unknown[], params: ParamValues) {
    const dates = windowDates(def, window, params);
    const time = filled(def, isObject(query.time) ? query.time.field : undefined, params);
    const fields =
        window === undefined || ofMetrics(query)
            ? undefined
            : isObject(time) && Array.isArray(time.coalesce)
              ? time.coalesce
              : list(time);
    const limits = [query.filter, ...wheres].flatMap((node) => {
        const limit = dateLimit(filled(def, node, params), fields);
        return limit === undefined ? [] : [limit];
    });
    return limits.length || dates === 'own'
        ? unnamed(dates === 'own' ? window : datesKey(dates), limits)
        : named(dates);
}

/** The measure names in a derived measure's arithmetic. */
const namesIn = (expr: unknown): string[] =>
    typeof expr === 'string'
        ? [expr]
        : Array.isArray(expr)
          ? expr.flatMap(namesIn)
          : isObject(expr)
            ? Object.values(expr).flatMap(namesIn)
            : [];

/**
 * What limits the dates of a query's measures beside its window: their conditions, and a running total's start
 * outside it. With `measure`, only of those that one is worked out from.
 */
function wheresOf(query: Query, measure?: string): unknown[] {
    const measures = list(query.measures).filter(isObject);
    const used = new Set(measure === undefined ? measures.map(({ name }) => name) : [measure]);
    // A set takes what is added while it is gone through: each measure once, whatever they name.
    for (const name of used) {
        const one = measures.find((other) => other.name === name);
        const { of } = isObject(one?.running) ? one.running : {};
        [...namesIn(one?.expr), ...(typeof of === 'string' ? [of] : [])].forEach((other) => used.add(other));
    }
    return measures.flatMap(({ name, where, running }) => {
        // From every date by default: a total carried into the window counts days before it.
        const from = isObject(running) ? (running.from ?? 'all') : 'window';
        const carried = from !== 'window' && !(from === 'all' && query.window === undefined);
        return used.has(name) ? [...(where === undefined ? [] : [where]), ...(carried ? [{ from }] : [])] : [];
    });
}

/** A block's dates: its window's, else its one comparison window's. Several comparisons have no short name. */
function blockScope(def: ReadDefinition, query: Query, params: ParamValues, measure?: string): Scope {
    const windows = list(query.windows);
    return query.window === undefined && windows.length > 1
        ? unnamed(windows, query.filter)
        : scopeOf(def, query, query.window ?? windows[0], wheresOf(query, measure), params);
}

/** The dates of one column of a block's result: a comparison's (`net:previous_year`) are its own window's. */
function columnScope(def: ReadDefinition, query: Query, column: string, params: ParamValues): Scope {
    const colon = column.indexOf(':');
    const measure = colon < 0 ? column : column.slice(0, colon);
    const label = colon < 0 ? undefined : column.slice(colon + 1);
    if (label !== undefined) {
        const window = list(query.windows).find((one) => {
            const dates = windowDates(def, one, params);
            return dates !== 'own' && dates !== 'all' && dates !== 'range' && windowLabel(dates) === label;
        });
        if (window !== undefined) {
            return scopeOf(def, query, window, wheresOf(query, measure), params);
        }
        if (ofMetrics(query)) {
            // A metric's comparison moves with its window: the days before it, or the same days a year earlier.
            return unnamed(blockScope(def, query, params).key, label);
        }
    }
    return blockScope(def, query, params, measure);
}

/** The dates of one side of a check. Which rows a count or a share looks for says nothing of its dates. */
function sideScope(def: ReadDefinition, check: DashboardCheck, side: CheckSideName, params: ParamValues): Scope {
    const query = checkQuery(check, side);
    return scopeOf(def, query, query.window, 'compare' in check ? wheresOf(query) : [], params);
}

/** A check's dates; with `figure`, those of that one of its figures. */
function checkScope(
    def: ReadDefinition,
    check: DashboardCheck,
    params: ParamValues,
    figure?: string,
): Scope | undefined {
    if ('fresh' in check) {
        return undefined;
    }
    const names = checkSideNames(check);
    const sides = names.filter((side) => side === figure);
    const [first, ...others] = (sides.length ? sides : names).map((side) => sideScope(def, check, side, params));
    return others.every(({ key }) => key === first!.key) ? first : unnamed(first, others);
}

const queryOf = (def: ReadDefinition, name: string): Query | undefined =>
    blockSource(def as Parameters<typeof blockSource>[0], name)?.query;

/** The dates a block's figures cover; undefined for one without a query. */
export function blockDates(def: ReadDefinition, name: string, params: ParamValues): Dates | undefined {
    const query = queryOf(def, name);
    return query && blockScope(def, query, params).dates;
}

/** Whether a block's query says its dates itself. */
export const blockHasWindow = (def: ReadDefinition, name: string): boolean => queryOf(def, name)?.window !== undefined;

/** The dates a check covers; undefined for one about how new the data is, which no range changes. */
export const checkDates = (def: ReadDefinition, check: DashboardCheck, params: ParamValues): Dates | undefined =>
    checkScope(def, check, params)?.dates;

/** Whether one of the named checks covers other dates than the dashboard's range. */
export const checksOtherDates = (def: ReadDefinition, names: readonly string[], params: ParamValues): boolean =>
    !!rangeParam(def) &&
    (def.checks ?? []).some((check) => {
        const dates = names.includes(check.name) ? checkDates(def, check, params) : undefined;
        return dates !== undefined && dates !== 'range';
    });

/**
 * The dates of the checks that guard a block following the range: `range`
 * first when some follow it too. Undefined for a block that doesn't, and
 * for one no check of dates guards.
 */
export function guardDates(def: ReadDefinition, name: string, params: ParamValues): Dates[] | undefined {
    const block = Object.hasOwn(def.blocks, name) ? def.blocks[name] : undefined;
    if (!block || block.type === 'unsupported' || blockDates(def, name, params) !== 'range') {
        return undefined;
    }
    const names = new Set(block.unverifiedWhen ?? []);
    const all = (def.checks ?? []).flatMap((check) => {
        const dates = names.has(check.name) ? checkDates(def, check, params) : undefined;
        return dates === undefined ? [] : [dates];
    });
    const distinct = [...new Map(all.map((dates) => [datesKey(dates), dates])).values()];
    return distinct.length ? distinct.sort((a, b) => Number(b === 'range') - Number(a === 'range')) : undefined;
}

/**
 * The dates of the figures a text quotes (`refs`, its bindings that have a
 * value): undefined when they all follow the range or have no dates to say
 * (`dateless`: a block that has none), `mixed` when they don't share the
 * same dates.
 */
export function quotedDates(
    def: ReadDefinition,
    refs: readonly string[],
    params: ParamValues,
    dateless: (block: string) => boolean = () => false,
): Exclude<Dates, 'range'> | 'mixed' | undefined {
    const found = new Map<string, Dates>();
    for (const ref of refs) {
        const binding = parseBinding(ref);
        const check = binding?.kind === 'check' ? def.checks?.find(({ name }) => name === binding.check) : undefined;
        const query = binding?.kind === 'tile' && !dateless(binding.block) ? queryOf(def, binding.block) : undefined;
        const scope =
            binding?.kind === 'check'
                ? check && checkScope(def, check, params, binding.figure)
                : binding && query && columnScope(def, query, binding.column, params);
        if (scope) {
            found.set(scope.key, scope.dates);
        }
    }
    const [first, ...others] = found.values();
    return others.length ? 'mixed' : first === 'range' ? undefined : first;
}

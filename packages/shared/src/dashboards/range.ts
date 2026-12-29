/**
 * A dashboard's date range: its window parameter named `range` that takes
 * any window and is kept in the link. Blocks and checks follow it with
 * `"window": { "$param": "range" }`, as they read any parameter; one with
 * dates of its own keeps them, and the page says so.
 */
import { todayIn, windowRange, type ClosedRange } from '../dataset-query/dates.js';
import type { QueryWindow } from '../dataset-query/spec.js';

import type { DashboardCheck, DashboardParam, ReadDefinition } from './definition.js';
import { encodeWindow } from './params.js';
import { blockSource, checkQuery, checkSideNames, type ParamValues } from './resolve.js';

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
 * (`all`), or limits its dates some other way (`own`: a filter on a date).
 */
export type Dates = 'range' | 'all' | 'own' | QueryWindow;

const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
/** A filter that names dates: relative to today, a calendar period, or a day. */
const NAMES_DATES = /"(?:relative|period)":|"(?:today|yesterday|tomorrow)"|"\d{4}-\d{2}-\d{2}/;

function queryDates(query: Record<string, unknown>, params: ParamValues): Dates {
    const { window } = query;
    if (isObject(window) && typeof window.$param === 'string') {
        const name = window.$param;
        const value = Object.hasOwn(params, name) ? params[name] : undefined;
        return name === RANGE_PARAM
            ? 'range'
            : value === undefined
              ? 'own'
              : Array.isArray(value)
                ? { between: value }
                : (value as QueryWindow);
    }
    if (window !== undefined) {
        return window as QueryWindow;
    }
    return NAMES_DATES.test(JSON.stringify(query) ?? '') ? 'own' : 'all';
}

/** The dates a block's figures cover; undefined for one without a query. */
export function blockDates(def: ReadDefinition, name: string, params: ParamValues): Dates | undefined {
    const source = blockSource(def as Parameters<typeof blockSource>[0], name);
    return source ? queryDates(source.query, params) : undefined;
}

/** Whether a block's query says its dates itself. */
export const blockHasWindow = (def: ReadDefinition, name: string): boolean =>
    blockSource(def as Parameters<typeof blockSource>[0], name)?.query.window !== undefined;

/** The dates a check covers; undefined for one about how new the data is, which no range changes. */
export function checkDates(check: DashboardCheck, params: ParamValues): Dates | undefined {
    if ('fresh' in check) {
        return undefined;
    }
    const sides = checkSideNames(check).map((side) => queryDates(checkQuery(check, side), params));
    const [first, ...others] = sides;
    return others.every((other) => JSON.stringify(other) === JSON.stringify(first)) ? first : 'own';
}

/** Whether one of the named checks covers other dates than the dashboard's range. */
export const checksOtherDates = (def: ReadDefinition, names: readonly string[], params: ParamValues): boolean =>
    !!rangeParam(def) &&
    (def.checks ?? []).some((check) => {
        const dates = names.includes(check.name) ? checkDates(check, params) : undefined;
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
        const dates = names.has(check.name) ? checkDates(check, params) : undefined;
        return dates === undefined ? [] : [dates];
    });
    const distinct = [...new Map(all.map((dates) => [JSON.stringify(dates), dates])).values()];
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
        const [kind, owner = ''] = ref.split('.');
        const check = kind === 'check' ? def.checks?.find((one) => one.name === owner) : undefined;
        const dates = check
            ? checkDates(check, params)
            : kind === 'tile' && !dateless(owner)
              ? blockDates(def, owner, params)
              : undefined;
        if (dates !== undefined) {
            // Dates without a short name are the same only for the same query.
            const query = check ? owner : blockSource(def as Parameters<typeof blockSource>[0], owner)?.block;
            found.set(dates === 'own' ? `${kind} ${query}` : JSON.stringify(dates), dates);
        }
    }
    const [first, ...others] = found.values();
    return others.length ? 'mixed' : first === 'range' ? undefined : first;
}

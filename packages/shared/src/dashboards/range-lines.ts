/**
 * What a dashboard with a date range (`./range.ts`) offers and says, the
 * same on the web and in the phone app: the ranges to choose from, a range's
 * name, and the lines about which dates figures and checks cover. A line is
 * a key of the web's `dashboards` namespace and its values; each app puts it
 * into words with its own `t`.
 */
import { windowRange } from '../dataset-query/dates.js';
import { type DateBucket, NAMED_WINDOWS, type QueryWindow } from '../dataset-query/spec.js';
import { daysText } from '../locale.js';

import type { DashboardResponse } from './api.js';
import type { ReadDefinition } from './definition.js';
import { bindingsFor, blockUnverified, type DashboardCheckResult, type DashboardFigures } from './evaluate.js';
import { metricsOf, type MetricDashboard } from './metric-refs.js';
import {
    blockDates,
    blockHasWindow,
    checkDates,
    guardDates,
    quotedDates,
    rangeParam,
    sameDates,
    type Dates,
    type RangeParam,
} from './range.js';
import type { ParamValues } from './resolve.js';

export interface RangeLine {
    /** `dashboards:<key>`. */
    readonly key: string;
    readonly values?: Readonly<Record<string, string | number | RangeLine | readonly (string | RangeLine)[]>>;
}
/** A line, or a text that needs no words, such as two dates. */
export type RangeText = string | RangeLine;

const line = (key: string, values?: RangeLine['values']): RangeLine =>
    values ? { key: `dashboards:${key}`, values } : { key: `dashboards:${key}` };

const last = (count: number): QueryWindow => ({ last_n: { count, unit: 'day' } });
/** The ranges offered: up to today, then finished ones. */
const RANGES: readonly (readonly QueryWindow[])[] = [
    [last(7), last(30), last(90), 'this_month', 'this_quarter', 'ytd', 'trailing_12_months'],
    ['previous_month', 'previous_quarter', 'previous_year'],
];

/**
 * The ranges to choose from, in groups: the usual ones, then the author's default and the one in use when they
 * are neither. `known`: the named windows the server runs (`DashboardRunResponse.windows`); no other is offered.
 */
export function rangeChoices(
    param: RangeParam,
    value: QueryWindow,
    known: readonly string[] = NAMED_WINDOWS,
): readonly (readonly QueryWindow[])[] {
    const groups = RANGES.map((group) => group.filter((one) => typeof one !== 'string' || known.includes(one)));
    const usual = groups.flat();
    const extra = [param.default, value].filter(
        (window, i, all) =>
            !(typeof window === 'object' && 'between' in window) &&
            !usual.some((one) => sameDates(one, window)) &&
            all.findIndex((one) => sameDates(one, window)) === i,
    );
    return extra.length ? [...groups, extra] : groups;
}

function windowText(within: 'range' | 'dates', window: QueryWindow): RangeText {
    if (typeof window === 'string') {
        return line(`${within}.${window}`);
    }
    return 'between' in window
        ? daysText(...window.between)
        : line(`${within}.last-${window.last_n.unit}`, { count: window.last_n.count });
}

/** A range's name on its own: "Last 30 days". */
export const rangeName = (window: QueryWindow): RangeText => windowText('range', window);
/** Dates within a sentence: "the last 30 days", "all dates". */
export const datesText = (dates: Exclude<Dates, 'range'>): RangeText =>
    dates === 'all' || dates === 'own' ? line(`dates.${dates}`) : windowText('dates', dates);

/** While another range loads: which one the figures are still for. */
export const rangeStillLine = (shown: QueryWindow): RangeLine => line('range.still', { dates: datesText(shown) });

/** After a range couldn't be loaded (`busy`: too much was asked for at once): which one the figures are for, and since when. */
export const rangeFailedLine = (
    { wanted, busy }: { readonly wanted: QueryWindow; readonly busy: boolean },
    shown: QueryWindow,
    since: string,
): RangeLine =>
    line(busy ? 'range.failed-busy' : 'range.failed', { wanted: datesText(wanted), shown: datesText(shown), since });

/** On a block whose step gives more points over the range chosen than it draws: what to do about it. */
export const tooManyLine = (step: DateBucket, type: string): RangeLine =>
    line(type === 'table' ? 'range.too-many-rows' : `range.too-many-${step}`);

const ownLine = (dates: Exclude<Dates, 'range'>): RangeLine =>
    dates === 'all' || dates === 'own'
        ? line(`dates.block-${dates}`)
        : line('dates.block', { dates: datesText(dates) });

/**
 * On a level, which is as it is now whatever the range says. More of it where the range leaves today out:
 * a count of today under last month's dates reads as last month's.
 */
function nowLine(def: ReadDefinition, params: ParamValues, today: string): RangeLine {
    const param = rangeParam(def);
    if (!param) {
        return line('dates.now');
    }
    const { from, to } = windowRange((params[param.name] as QueryWindow | undefined) ?? param.default, today);
    return line(from <= today && today <= to ? 'dates.now' : 'dates.now-not-range');
}

/** The blocks of a dashboard whose figures are levels, as they are now. */
export const datelessBlocks = (
    def: ReadDefinition,
    { metrics, notes }: Pick<DashboardResponse['dashboard'], 'metrics' | 'notes'>,
): readonly string[] =>
    notes?.dateless ?? Object.keys(metrics?.blocks ?? {}).filter((name) => !blockHasWindow(def, name));

/** The same of a definition nobody saved, from it as it was written and with its metrics filled in (`def`). */
export const unsavedDateless = (written: unknown, def: ReadDefinition): readonly string[] =>
    Object.keys(def.blocks).filter(
        (name) => metricsOf(written as MetricDashboard, name).length > 0 && !blockHasWindow(def, name),
    );

/** Whether a block's line says that its figures are as they are now. */
export const saysNow = ({ key }: RangeLine): boolean => key.startsWith('dashboards:dates.now');

/**
 * The line under a block of a dashboard with a date range: the dates it
 * covers, or the figures its text quotes, when they don't follow the range;
 * else for which dates its figures are checked, so a check over other dates
 * never reads as one of these. `levels`: the blocks that show how much there is now (`datelessBlocks`),
 * which say so, with a range or without one, to a client that gives `today` in the run's zone.
 * `refused`: the block was to be read and couldn't be, so only dates of its own are to say.
 */
export function blockDatesLine(
    def: ReadDefinition,
    name: string,
    params: ParamValues,
    figures: DashboardFigures,
    levels: readonly string[] = [],
    refused = false,
    today?: string,
): RangeLine | undefined {
    const block = Object.hasOwn(def.blocks, name) ? def.blocks[name] : undefined;
    const dateless = (of: string) => levels.includes(of);
    if (!block || block.type === 'unsupported') {
        return undefined;
    }
    if ('markdown' in block) {
        const refs = Object.keys(bindingsFor(block.markdown ?? '', figures));
        const dates = quotedDates(def, refs, params, dateless);
        if (dates === 'now') {
            return today === undefined ? undefined : nowLine(def, params, today);
        }
        return dates === 'mixed' ? line('dates.block-mixed') : dates && ownLine(dates);
    }
    if (dateless(name)) {
        return figures.results[name] && today !== undefined ? nowLine(def, params, today) : undefined;
    }
    if (!figures.results[name] && !refused) {
        return undefined;
    }
    const dates = blockDates(def, name, params);
    if (dates !== undefined && dates !== 'range') {
        return ownLine(dates);
    }
    if (refused) {
        return undefined;
    }
    const guards = guardDates(def, name, params);
    // A check that isn't passing already marks the block.
    if (!guards || blockUnverified(block, figures)) {
        return undefined;
    }
    const others = guards.flatMap((one) => (one === 'range' ? [] : [datesText(one)]));
    return others.length ? line('dates.checked-for', { dates: others }) : line('dates.checked');
}

/**
 * In a list of checks: the dates one covers, when they aren't the range's. Nothing to someone who can't
 * read its data: the definition they get leaves its dates out, which would read as all dates.
 */
export function checkDatesLine(
    def: ReadDefinition,
    { name, reasonCode }: Pick<DashboardCheckResult, 'name' | 'reasonCode'>,
    params: ParamValues,
): RangeLine | undefined {
    if (reasonCode === 'no_access') {
        return undefined;
    }
    const check = def.checks?.find((one) => one.name === name);
    const dates = check && checkDates(def, check, params);
    return dates === undefined || dates === 'range' ? undefined : line('dates.check', { dates: datesText(dates) });
}

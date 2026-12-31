/**
 * What a save asks of a dashboard's checks once it has a date range: dates,
 * where a check of every date marks a block that shows only some.
 */
import { coded, specPath, type SpecProblem } from '../dataset-query/spec.js';
import { canonicalJson } from '../jcs.js';

import type { DashboardCheck, DashboardDefinition, ReadDefinition } from './definition.js';
import { blockDates, checkDates, rangeParam } from './range.js';
import { blockSource, checkQuery, checkSideNames } from './resolve.js';

/** A check without dates, by its place, and a block it marks that follows the range. */
export interface UndatedGuard {
    at: number;
    check: DashboardCheck;
    block: string;
}

/** Whether it covers every date, and may hold for them all and not for some: a share, a sum, a row there must be. */
const saysNothingOfSome = (def: DashboardDefinition, check: DashboardCheck) =>
    // No rows that shouldn't be there, or few enough, are as few in any dates.
    !('count' in check && check.count.expect !== 'nonzero') && checkDates(def as ReadDefinition, check, {}) === 'all';

/** Whether a block follows the range and is marked by this check. */
const guards = (def: DashboardDefinition, check: string, block: string) =>
    Object.hasOwn(def.blocks, block) &&
    !!def.blocks[block]!.unverifiedWhen?.includes(check) &&
    blockDates(def as ReadDefinition, block, {}) === 'range';

/**
 * The checks to ask dates of. Only one over the table of the block it marks:
 * another table may have no dates. `before`: the definition saved last, whose
 * checks aren't asked about while they and what they mark stay as they are.
 */
export function undatedGuards(def: DashboardDefinition, before?: DashboardDefinition): UndatedGuard[] {
    if (!rangeParam(def)) {
        return [];
    }
    const tableOf = (name: unknown) => {
        const source = typeof name === 'string' && Object.hasOwn(def.sources, name) ? def.sources[name] : undefined;
        return source && canonicalJson({ ...source, verified: null });
    };
    return (def.checks ?? []).flatMap((check, at) => {
        if (!saysNothingOfSome(def, check)) {
            return [];
        }
        const tables = checkSideNames(check).map((side) => tableOf(checkQuery(check, side).source));
        const was = before?.checks?.find(({ name }) => name === check.name);
        const same = !!was && !!rangeParam(before!) && canonicalJson(was) === canonicalJson(check);
        const block = Object.keys(def.blocks).find((name) => {
            const table = guards(def, check.name, name) ? tableOf(blockSource(def, name)?.query.source) : undefined;
            return table !== undefined && tables.includes(table) && !(same && guards(before!, check.name, name));
        });
        return block === undefined ? [] : [{ at, check, block }];
    });
}

/** Each as what is wrong with the definition, at the check's place. */
export const undatedProblems = (def: DashboardDefinition, before?: DashboardDefinition): SpecProblem[] =>
    undatedGuards(def, before).map(({ at, check, block }) => {
        const kind = 'compare' in check ? 'compare' : 'share' in check ? 'share' : 'count';
        const message = `"${check.name}" checks every date, and "${block}", which it marks, follows the date range. Give the check "time" and "window": { "$param": "range" }, or a window of its own.`;
        return coded(specPath(['checks', at, kind]), 'check_dates', message, { check: check.name, block });
    });

/**
 * What a save asks of a dashboard's checks once it has a date range: dates,
 * where a check of every date marks a block that shows only some.
 */
import { coded, specPath, type SpecProblem } from '../dataset-query/spec.js';
import { canonicalJson } from '../jcs.js';

import type { DashboardCheck, DashboardDefinition, ReadDefinition } from './definition.js';
import type { ExpandedDashboard } from './metric-expand.js';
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

const sourceOf = (def: DashboardDefinition, name: unknown) =>
    typeof name === 'string' && Object.hasOwn(def.sources, name) ? def.sources[name] : undefined;

/** The table a source of this name reads, whichever rows of it are verified. */
function tableOf(def: DashboardDefinition, name: unknown): string | undefined {
    const source = sourceOf(def, name);
    return source && canonicalJson({ ...source, verified: null });
}
const checkTables = (def: DashboardDefinition, check: DashboardCheck) =>
    checkSideNames(check).map((side) => tableOf(def, checkQuery(check, side).source));

/** The tables a block's figures come from: with metrics, those of each of them and of both parts of a ratio. */
function blockTables({ definition: def, plans }: WholeDashboard, name: string) {
    const from = blockSource(def, name);
    const plan = from ? plans?.get(from.block)?.query : undefined;
    const queries = plan && 'reads' in plan ? plan.reads.map(({ query }) => query) : from ? [from.query] : [];
    return queries.map(({ source }) => tableOf(def, source));
}

/** A check, and the sources it reads: another `verified` filter counts other rows. */
const checkAsks = (def: DashboardDefinition, check: DashboardCheck) =>
    canonicalJson([check, checkSideNames(check).map((side) => sourceOf(def, checkQuery(check, side).source) ?? null)]);

/** What a block's figures are asked with: its query, or the one it shares, and the source that is over. */
function askedWith(def: DashboardDefinition, name: string): string {
    const { source, ...query } = blockSource(def, name)?.query ?? {};
    return canonicalJson([query, sourceOf(def, source) ?? null]);
}

/** A definition with its metrics written out, and what each of its blocks over metrics reads. */
type WholeDashboard = Pick<ExpandedDashboard, 'definition'> & Partial<Pick<ExpandedDashboard, 'plans'>>;

/**
 * The checks to ask dates of. Only one over a table of the block it marks:
 * another table may have no dates. `before`: the definition saved last. Its
 * checks aren't asked about until the check itself, or what the block it marks
 * counts (its query, its tables, their filters), is changed. Choosing other
 * dates, a time zone or a metric's newer version isn't such a change: a save
 * mustn't fail on a check nobody touched. `def` and `before` are as they are
 * written; `whole` is `def` with its metrics written out.
 */
export function undatedGuards(
    def: DashboardDefinition,
    before?: DashboardDefinition,
    whole: WholeDashboard = { definition: def },
): UndatedGuard[] {
    if (!rangeParam(def)) {
        return [];
    }
    const old = before && rangeParam(before) ? before : undefined;
    return (def.checks ?? []).flatMap((check, at) => {
        if (!saysNothingOfSome(def, check)) {
            return [];
        }
        const tables = checkTables(def, check);
        const was = old?.checks?.find(({ name }) => name === check.name);
        const same = !!was && checkAsks(old!, was) === checkAsks(def, check);
        const block = Object.keys(def.blocks).find(
            (name) =>
                guards(def, check.name, name) &&
                blockTables(whole, name).some((table) => table !== undefined && tables.includes(table)) &&
                !(same && guards(old!, check.name, name) && askedWith(old!, name) === askedWith(def, name)),
        );
        return block === undefined ? [] : [{ at, check, block }];
    });
}

/** Each as what is wrong with the definition, at the check's place. */
export const undatedProblems = (...asked: Parameters<typeof undatedGuards>): SpecProblem[] =>
    undatedGuards(...asked).map(({ at, check, block }) => {
        const kind = 'compare' in check ? 'compare' : 'share' in check ? 'share' : 'count';
        const message = `"${check.name}" checks every date, and "${block}", which it marks, follows the date range. Give the check "time" and "window": { "$param": "range" }, or a window of its own.`;
        return coded(specPath(['checks', at, kind]), 'check_dates', message, { check: check.name, block });
    });

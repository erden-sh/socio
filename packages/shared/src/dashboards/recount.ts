/**
 * What a newer version of a metric counts otherwise than the one a dashboard
 * shows, short enough for a sentence beside the figure. For everyone who reads
 * the figure and the newer version's data, with metrics or without: only what
 * the owner called what is left out, a column's label and a currency. A
 * formula, a condition or a column's own name is how it is worked out, and
 * isn't in here: such a change says only that it counts otherwise.
 */
import { z } from 'zod';

import type { MetricUnit } from '../metrics/units.js';

import { drawnAt } from './api.js';
import { figureShown, formatDifference, formatFigure } from './blocks.js';
import { dashboardName, type DASHBOARDS_SCHEMA } from './definition.js';
import { unitColumn } from './explain-lines.js';
import { sameFigure } from './explain-words.js';
import type { ComparedPart, VersionChange } from './newer-version.js';
import { paramValues } from './params.js';

export type CountChange =
    | { what: 'leaves_out'; how: 'added' | 'removed' | 'changed'; names: string[] }
    /** The date it goes by, by their labels where both have one. */
    | { what: 'date'; from?: string; to?: string }
    /** Which rows count as verified: only those are added up. */
    | { what: 'verified'; how: 'only' | 'all' | 'other' }
    | { what: 'table' }
    /** ISO 4217. */
    | { what: 'currency'; from: string; to: string }
    /** Of a ratio: which of the two it divides counts otherwise. Only for who has metrics. */
    | { what: 'part'; names: string[] }
    /** Otherwise in a way there are no words for here. */
    | { what: 'other' };

export interface CountChanges {
    /** The first few, one at the least. */
    changes: CountChange[];
    /** How many there are besides. */
    more?: number;
}

/** How many are named: a sentence, not a list. */
const NAMED = 2;

/**
 * @param labelOf a column's label, of the earlier version's table or the newer one's
 * @param countsAs whether two versions of a part count the same, whatever else they say
 * @param verifiesParts whether a measure of either version counts only rows verified by a rule of its own
 */
export function countChanges(
    changes: readonly VersionChange[],
    labelOf: (column: string, side: 'from' | 'to') => string | undefined,
    countsAs: (from: ComparedPart, to: ComparedPart) => boolean = () => false,
    verifiesParts = false,
): CountChanges {
    const said: CountChange[] = [];
    let other = false;
    for (const change of changes) {
        switch (change.what) {
            // Changes no figure.
            case 'label':
            case 'meaning':
            case 'splits':
                break;
            case 'leaves_out':
                for (const how of ['added', 'removed', 'changed'] as const) {
                    said.push(...change[how].map((name): CountChange => ({ what: 'leaves_out', how, names: [name] })));
                }
                break;
            case 'date': {
                const [from, to] = (['from', 'to'] as const).map((side) =>
                    change[side].length === 1 ? labelOf(change[side][0]!, side) : undefined,
                );
                if (!change.from.length || !change.to.length) {
                    other = true;
                } else {
                    said.push({ what: 'date', ...(from && to && from !== to ? { from, to } : {}) });
                }
                break;
            }
            case 'verified':
                // With a rule on a measure too, neither version counts all rows.
                said.push({
                    what: 'verified',
                    how: verifiesParts || (change.from && change.to) ? 'other' : change.to ? 'only' : 'all',
                });
                break;
            case 'table':
                said.push({ what: 'table' });
                break;
            case 'unit': {
                const [from, to] = [change.from, change.to].map((unit) =>
                    unit.unit === 'money' ? unit.currency : undefined,
                );
                if (from && to && from !== to) {
                    said.push({ what: 'currency', from, to });
                }
                if (from === undefined || to === undefined || scaled(change)) {
                    other = true;
                }
                break;
            }
            case 'part':
                if (!countsAs(change.from, change.to)) {
                    if (change.from.metric === change.to.metric) {
                        said.push({ what: 'part', names: [change.to.label] });
                    } else {
                        other = true;
                    }
                }
                break;
            default:
                other = true;
        }
    }
    const all: CountChange[] = [...said, ...(other || !said.length ? [{ what: 'other' as const }] : [])];
    const more = all.length - NAMED;
    return { changes: grouped(all.slice(0, NAMED)), ...(more > 0 ? { more } : {}) };
}

/** The same for who isn't told how a figure is worked out: not which numbers a ratio divides. */
export function withoutParts({ changes, more }: CountChanges): CountChanges {
    const said = changes.filter(({ what }) => what !== 'part' && what !== 'other');
    return {
        changes: said.length < changes.length ? [...said, { what: 'other' }] : said,
        ...(more ? { more } : {}),
    };
}

const scaled = ({ from, to }: Extract<VersionChange, { what: 'unit' }>) =>
    from.unit === 'money' && to.unit === 'money' && !!from.minorUnits !== !!to.minorUnits;

/** "Also leaves out A and B", not each by itself. */
function grouped(changes: readonly CountChange[]): CountChange[] {
    const out: CountChange[] = [];
    for (const change of changes) {
        const last = out.at(-1);
        if (
            (change.what === 'leaves_out' && last?.what === 'leaves_out' && last.how === change.how) ||
            (change.what === 'part' && last?.what === 'part')
        ) {
            (last as { names: string[] }).names.push(...change.names);
        } else {
            out.push('names' in change ? { ...change, names: [...change.names] } : change);
        }
    }
    return out;
}

/** `POST /dashboards/:id/newer/figure`: of all a block shows of a metric. */
export const newerFigureBody = z
    .object({
        block: dashboardName,
        metric: dashboardName,
        at: drawnAt.optional(),
        /** As the page runs with them. */
        params: paramValues.optional(),
    })
    .strict();
export type NewerFigureBody = z.infer<typeof newerFigureBody>;

export interface CountedFigure {
    value: number;
    unit: MetricUnit;
}
/** One figure by the version the dashboard shows and by the newer one, both read of the same data. */
export interface NewerFigure {
    from: CountedFigure;
    to: CountedFigure;
    /**
     * When the newer way came out, as what is said about it has it (`changedAt`, or `at` with what a
     * figure means): beside words for another way this isn't their figure.
     */
    since: number;
    /** As it is now, over no dates. */
    level?: true;
}
export interface NewerFigureResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    /** Absent where there is nothing to say: no newer way to count it for this person, no figure, or data that changed meanwhile. */
    figure?: NewerFigure;
}

/** What the newer figure is to the one shown, as a sentence says it. */
export type FigureStep =
    | { is: 'same' | 'almost' }
    /** `points`: of a percentage. Neither where the two can't be subtracted. */
    | { is: 'less' | 'more'; value: string; difference?: string; points?: number }
    | { is: 'other'; value: string };

/** By the figures as they are shown, so that who subtracts them finds the same. */
export function figureStep(from: CountedFigure, to: CountedFigure): FigureStep {
    const [before, after] = [unitColumn(from.unit), unitColumn(to.unit)];
    const value = formatFigure(to.value, after);
    const alike =
        before.kind === after.kind && before.currency === after.currency && !!before.minorUnits === !!after.minorUnits;
    const [was, is] = [figureShown(from.value, before), figureShown(to.value, after)];
    if (!alike || !was || !is) {
        return { is: 'other', value };
    }
    if (was.value === is.value) {
        return { is: sameFigure(from.value, to.value, to.unit) ? 'same' : 'almost' };
    }
    const digits = Math.max(was.digits, is.digits);
    const apart = Number(Math.abs(is.value - was.value).toFixed(digits));
    const how = is.value < was.value ? 'less' : 'more';
    return after.kind === 'percent'
        ? { is: how, value, points: apart }
        : { is: how, value, difference: formatDifference(apart, after) };
}

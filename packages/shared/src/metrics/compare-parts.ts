/**
 * A ratio beside itself over the newer versions of its parts, for its owner,
 * who decides whether to publish a version over them. Nothing here saves anything.
 */
import type { VersionChange } from '../dashboards/newer-version.js';
import type { ClosedRange } from '../dataset-query/dates.js';
import type { SpecProblem } from '../dataset-query/spec.js';

import type { MetricFigure, NewerPart } from './api.js';
import type { METRICS_SCHEMA } from './definition.js';
import type { MetricUnit } from './units.js';

/** The dates each figure is compared over: windows of a query, today's included but in the last month's. */
export const COMPARED_PERIODS = ['this_month', 'previous_month', 'trailing_12_months'] as const;
export interface ComparedPeriod extends ClosedRange {
    period: (typeof COMPARED_PERIODS)[number];
}

/** `failed`: it couldn't be read now, such as one that took too long. */
export type PartsFigure = Pick<MetricFigure, 'value' | 'empty' | 'sample' | 'asOf'> | { failed: true };

/** The ratio with some of its parts at their newer version. */
export interface PartsWay {
    /** Those parts, by name. None: the ratio as it is published. */
    take: string[];
    /** What its figures are in. Absent where that can't be told, and then it has none. */
    unit?: MetricUnit;
    /** One for each of the periods. */
    figures?: PartsFigure[];
    /** What keeps it from being published; of the ratio as it is, what would now. */
    problems: SpecProblem[];
}

export interface ComparedNewerPart extends NewerPart {
    /** What the newer version says otherwise. Absent where the owner can't read the data of the one used. */
    changes?: VersionChange[];
}

export interface PartsComparison {
    /**
     * What a decision by it goes back with: another one once anything but the figures
     * is otherwise, such as a version, a unit, what the owner reads or the dates.
     * Not for rows that came since, a draft, or what is kept: those leave the choice as it is.
     */
    of: string;
    metric: string;
    label: string;
    /** The version published now, whose parts these are. */
    version: number;
    /** A draft of its next version there is already: another can't be made beside it. */
    draftVersion?: number;
    parts: ComparedNewerPart[];
    periods: ComparedPeriod[];
    /** As it is, then with each newer part alone, then with both. */
    ways: PartsWay[];
    /** The data changed each time while the figures were read: what is between them isn't only the definitions'. */
    unsteady?: true;
    at: number;
}

export interface ComparePartsResponse {
    schema: typeof METRICS_SCHEMA;
    /** Null when none of its parts has a newer version to take any more. */
    comparison: PartsComparison | null;
}

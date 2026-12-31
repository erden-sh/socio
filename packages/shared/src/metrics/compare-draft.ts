/**
 * A metric's draft beside what is published of it, for its owner, who decides
 * whether to publish or discard it. Nothing here saves anything.
 */
import type { VersionChange } from '../dashboards/newer-version.js';
import type { ClosedRange } from '../dataset-query/dates.js';
import type { SpecProblem } from '../dataset-query/spec.js';

import type { MetricDashboard } from './api.js';
import type { PartsFigure } from './compare-parts.js';
import type { METRICS_SCHEMA } from './definition.js';
import type { MetricUnit } from './units.js';

export interface DraftSide {
    version: number;
    /** What its figure is in: a draft's, what its columns say now, as it would go live. Absent where it has no figure. */
    unit?: MetricUnit;
    /** Over the comparison's dates; a level's is as of now. */
    figure?: PartsFigure;
}

export interface DraftComparison {
    /**
     * What publishing goes back with (`publishMetricBody.of`): another one once the draft, what is
     * published, whose they are, their units or what keeps the draft from being published is otherwise.
     * Not for rows that came since: those leave the choice as it is.
     */
    of: string;
    /** Of the metric, for discarding the draft. */
    revision: number;
    draft: DraftSide & { label: string; meaning: string };
    /** The version published now; absent for a metric never published, or whose data the owner can't read. */
    published?: DraftSide;
    /** What the draft says otherwise than that one. */
    changes?: VersionChange[];
    /** When the figures were read. */
    at: number;
    /** The dates of the figures; absent where both are levels, which are as of now. */
    range?: ClosedRange;
    /** What keeps the draft from being published. */
    problems: SpecProblem[];
    /** What discarding the draft would leave without it, as `MetricDiscarded.dashboards` then names them. */
    losesDashboards: MetricDashboard[];
    /** The data changed each time while the figures were read: what is between them isn't only the definitions'. */
    unsteady?: true;
}

export interface CompareDraftResponse {
    schema: typeof METRICS_SCHEMA;
    /** Null when there is no draft any more. */
    comparison: DraftComparison | null;
}

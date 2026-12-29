/** What other features, and the HTTP edge, know of Erden. */
import { Context } from 'effect';

import type { MetricProblem } from '@socio/shared/metrics/api';
import type { VersionedMetric } from '@socio/shared/metrics/turtle';

/** Making a project and saving one, whose routes set their own body limit (`routes.ts`): POST the first, PUT the other. */
export const ERDEN_CREATE_PATH = /^\/api\/erden\/projects$/;
export const ERDEN_SAVE_PATH = /^\/api\/erden\/projects\/[^/]+$/;

/** What Erden says of drafts about to go live. Only `failed` and `busy` keep them from it (`ErdenAnswer`). */
export type MetricsAnswer =
    | { status: 'passed' | 'busy' | 'unavailable' }
    /** Each problem with the draft it is in and the field to change. */
    | { status: 'failed'; problems: MetricProblem[] };

export interface ErdenChecksShape {
    /**
     * Drafts going live together, with the published versions their ratios
     * divide (`parts`). A fault that was there without the drafts is logged, and
     * not held against them. Takes seconds: never call it in a unit of work.
     */
    metrics(drafts: readonly VersionedMetric[], parts: readonly VersionedMetric[]): Promise<MetricsAnswer>;
}

export class ErdenChecks extends Context.Service<ErdenChecks, ErdenChecksShape>()('socio/erden/ErdenChecks') {}

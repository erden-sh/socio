/**
 * The metrics routes' requests and answers, for the server, the agents' tools
 * and the web. A metric is named by its name, which never changes; one of its
 * versions by `MetricPin`.
 *
 * Who: a definition is read by whoever reads its data (a ratio's, by whoever
 * reads both its parts'). A draft is seen only by its owner, the person who
 * made it or whom an agent made it for; only they change, publish and archive
 * the metric. A metric someone can't see is answered as one that isn't there.
 */
import type { z } from 'zod';

import type { WriteVia } from '../dataspace/write-via.js';

import type { METRICS_SCHEMA, MetricKind, metricPin, MoneyBasis } from './definition.js';
import type { MetricUnit } from './units.js';

export type MetricPin = z.infer<typeof metricPin>;

/** The `code` of every refusal, beside its `error` text. */
export const METRIC_ROUTE_CODES = {
    /** 404: no such metric or version, or one the person can't see. */
    notFound: 'metrics.not_found',
} as const;
export type MetricRouteCode = (typeof METRIC_ROUTE_CODES)[keyof typeof METRIC_ROUTE_CODES];

/** One version, as the person asking sees it. */
export interface MetricVersion {
    version: number;
    status: 'draft' | 'published';
    /** Its last save: a published version is saved again only to change its wording. */
    savedAt: number;
    savedBy: string;
    /** The agent or socio that save came through, when one did. */
    via?: WriteVia;
    publishedAt?: number;
    publishedBy?: string;
}

/** A metric, as one of its versions describes it. */
export interface MetricSummary {
    metric: string;
    label: string;
    meaning: string;
    kind: MetricKind | 'unsupported';
    basis?: MoneyBasis;
    /** What its figures are in, as its owner confirmed it: recorded with the version, not read from the columns now. */
    unit: MetricUnit;
    /** The version described: the newest published one the person sees, else their draft. */
    version: number;
    status: MetricVersion['status'];
    ownerUserId: string;
    /** No new dashboard or ratio may use it; what already does still works. */
    archivedAt?: number;
    /** For its owner alone: what a change names as `baseRevision`. */
    revision?: number;
    /** For its owner alone: the draft waiting to be published. */
    draftVersion?: number;
    canEdit: boolean;
}

export interface MetricResponse {
    schema: typeof METRICS_SCHEMA;
    /** The stored definition of `version`; read it with `readMetricDefinition`. */
    metric: MetricSummary & {
        definition: unknown;
        /**
         * Set when its columns no longer say `unit`, or no longer fit it (`now` is
         * null): its figures would be in something else, so don't show or sample
         * them until its owner publishes a version in the new unit. Only someone
         * who reads its data can be told.
         */
        unitChanged?: { now: MetricUnit | null };
    };
    /** The versions the person sees, newest first. */
    versions: MetricVersion[];
}

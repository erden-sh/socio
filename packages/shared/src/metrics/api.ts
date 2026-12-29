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
import { z } from 'zod';

import type { SpecProblem } from '../dataset-query/spec.js';
import type { WriteVia } from '../dataspace/write-via.js';

import { METRICS_SCHEMA, metricPin, type MetricKind, type MoneyBasis } from './definition.js';
import type { MetricUnit, UnitCheck } from './units.js';

export type MetricPin = z.infer<typeof metricPin>;

/** The bounds of the routes and of what agents make. */
export const METRIC_API_LIMITS = {
    /** Never-published metrics agents and socios may hold for one person; the person's own aren't counted. */
    agentDrafts: 50,
    /** Definitions one person may check a minute. */
    validationsPerMinute: 60,
} as const;

/** The `code` of every refusal, beside its `error` text. */
export const METRIC_ROUTE_CODES = {
    /** 404: no such metric or version, or one the person can't see. */
    notFound: 'metrics.not_found',
    /** 403: the person sees it but isn't its owner. */
    forbidden: 'metrics.forbidden',
    /** 403: an agent or a socio tried to change a published version's wording, which everyone would see at once. */
    draftsOnly: 'metrics.drafts_only',
    /** 400: a definition with problems; `problems` lists them with their JSON paths. */
    invalid: 'metrics.invalid',
    /** 409: it changed since `baseRevision`; `current` is the metric now. */
    conflict: 'metrics.conflict',
    /** 409: a new meaning for a published version while the metric has a draft (`version`): change that one. */
    draftExists: 'metrics.draft_exists',
    /** 409: it is archived: restore it first. */
    archived: 'metrics.archived',
    /** 409: that version is published: nothing discards it. */
    published: 'metrics.published',
    /** 403: an agent or a socio tried to discard a draft someone else saved too. */
    notItsDraft: 'metrics.not_its_draft',
    /** 429: agents already hold `max` never-published metrics for the person. */
    draftLimit: 'metrics.draft_limit',
    /** 429: more than `max` definitions checked in a minute. */
    checkLimit: 'metrics.check_limit',
} as const;
export type MetricRouteCode = (typeof METRIC_ROUTE_CODES)[keyof typeof METRIC_ROUTE_CODES];

/** A definition's problem; `metric` names whose, where several are published together. */
export type MetricProblem = SpecProblem & { metric?: string };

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

/** A new metric. */
export const createMetricBody = z.object({ definition: z.unknown() }).strict();
export type CreateMetricBody = z.infer<typeof createMetricBody>;

const version = z.number().int().min(1);
const baseRevision = z.number().int().min(1);
/**
 * A definition to check. One with the name of the person's own metric is a
 * change of it, from `version`; without that, from its draft or else what is
 * published now.
 */
export const validateMetricBody = createMetricBody.extend({ version: version.optional() }).strict();
export type ValidateMetricBody = z.infer<typeof validateMetricBody>;
/**
 * A change that starts from `version`. A draft is changed in place. For a
 * published version, a new meaning (`meaningChanged`) makes the next version,
 * a draft; anything else changes that version's wording at once.
 */
export const saveMetricBody = z.object({ version, baseRevision, definition: z.unknown() }).strict();
export type SaveMetricBody = z.infer<typeof saveMetricBody>;

/** The draft the person looked at, to publish or to discard. */
export const publishMetricBody = z.object({ version, baseRevision }).strict();
export type PublishMetricBody = z.infer<typeof publishMetricBody>;

export const discardMetricBody = publishMetricBody;
export type DiscardMetricBody = z.infer<typeof discardMetricBody>;

export interface MetricDiscarded {
    schema: typeof METRICS_SCHEMA;
    discarded: MetricPin;
    /** Whether all of it is gone, since it was never published: its name is free again. */
    freed: boolean;
    /** What is left of it; null when nothing is, or when it is over data the caller can't read. */
    metric: MetricResponse['metric'] | null;
    /** The person's other draft metrics that use the version discarded, by name: they need another. */
    usedBy: string[];
}

export const archiveMetricBody = z.object({ baseRevision }).strict();
export type ArchiveMetricBody = z.infer<typeof archiveMetricBody>;

/** The unit of a definition that saves, or its problems. A refused save answers `metrics.invalid` with the same `problems`. */
export type MetricValidation = UnitCheck;

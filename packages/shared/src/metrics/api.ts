/**
 * The metrics routes' requests and answers, for the server, the agents' tools
 * and the web. A metric is named by its name, which never changes; one of its
 * versions by `MetricPin`.
 *
 * Routes, under `/api`, behind the `metrics` flag:
 *
 * - `GET /metrics` (`listMetricsQuery`): the metrics the person sees, a page at a time.
 * - `GET /metrics/:name`, with `?version=`: one, with its versions.
 * - `GET /metrics/:name/choices`, with `?version=`: how a dashboard may show one (`MetricChoicesResponse`).
 * - `POST /metrics/:name/query` (`queryMetricBody`): one's figure over a range (`MetricFigure`).
 * - `POST /metrics/validate` (`createMetricBody`): a definition's problems, or its unit.
 * - `POST /metrics/try` (`tryMetricBody`): a definition's figures and a few of its rows, unsaved.
 * - `POST /metrics` (`createMetricBody`), `PUT /metrics/:name` (`saveMetricBody`),
 *   `POST /metrics/:name/publish` (`publishMetricBody`), and
 *   `POST /metrics/:name/archive` and `/restore` (`archiveMetricBody`).
 * - `POST /metrics/:name/draft/compare`: the owner's draft beside what is published (`CompareDraftResponse`).
 * - `POST /metrics/:name/versions/compare` (`compareMetricVersionsBody`): what one version says otherwise than an
 *   older one (`MetricVersionsCompared`).
 * - `POST /metrics/:name/discard` (`discardMetricBody`): a draft thrown away (`MetricDiscarded`).
 * - `PUT /metrics/:name/newer-parts` (`keepPartsBody`): a ratio's owner stays with its parts as they are (`MetricNewerParts`).
 * - `POST /metrics/:name/newer-parts/compare`: its figures with those parts as they are and newer (`ComparePartsResponse`).
 * - `POST /metrics/:name/newer-parts/publish` (`publishPartsBody`): a version over them, saved and published at once.
 * - `POST /metrics/:name/take-over`: an admin's, for a metric whose owner has left.
 * - `GET /metrics/data-gone` (`MetricsDataGone`) and `POST /metrics/:name/remove` (`archiveMetricBody`,
 *   `MetricRemoved`): metrics whose data was deleted, for their owner and admins (`MetricDataGone`).
 *
 * Who: a definition is read by whoever reads its data (a ratio's, by whoever
 * reads both its parts'). Someone who only sees a published dashboard that uses
 * a version gets its `MetricOutline`: what it means and whom to ask. A draft is seen only by its owner, the person who
 * made it or whom an agent made it for; only they change, publish and archive
 * the metric. A metric someone can't see is answered as one that isn't there.
 */
import { z } from 'zod';

import type { MetricChoices } from '../dashboards/metric-block.js';
import type { VersionChange } from '../dashboards/newer-version.js';
import type { CountChanges } from '../dashboards/recount.js';
import type { BucketCut, EmptyReason, MissingAmounts, SpecColumn, SpecRow } from '../dataset-query/result.js';
import { DATE_BUCKETS, queryWindow, type SpecProblem } from '../dataset-query/spec.js';
import type { WriteVia } from '../dataspace/write-via.js';
import { ianaTimeZone } from '../time-zone.js';

import {
    METRIC_KINDS,
    MONEY_BASES,
    METRICS_SCHEMA,
    metricPin,
    type MetricKind,
    type MoneyBasis,
} from './definition.js';
import type { MetricSampleState, SampleNote } from './samples.js';
import type { AmountUnit, MetricUnit, UnitCheck } from './units.js';

export type MetricPin = z.infer<typeof metricPin>;

/** The bounds of the routes and of what agents make. */
export const METRIC_API_LIMITS = {
    /** Never-published metrics agents and socios may hold for one person; the person's own aren't counted. */
    agentDrafts: 50,
    /** Definitions one person may check a minute. */
    validationsPerMinute: 60,
    /** Metrics in one answer of the list. */
    listed: 100,
    /** Characters of the words a list is searched for. */
    words: 200,
    /** The place in a list the next page starts after: a name, or with `pick` a label too. */
    after: 300,
    /** The rows a try shows, newest first. */
    triedRows: 10,
    /** The wordings one version answers, newest first. */
    wordings: 50,
} as const;

/** The `code` of every refusal, beside its `error` text. */
export const METRIC_ROUTE_CODES = {
    /** 404: the `metrics` flag is off for the person: every route answers as absent. */
    flagsUnavailable: 'flags.unavailable',
    /** 400: a body or a query that isn't the route's shape. */
    badRequest: 'metrics.bad_request',
    /** 413: a body over the definition's size limit. */
    tooLarge: 'metrics.too_large',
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
    /** 403: a metric is taken over by an admin who reads its data, once its owner has left or can't read it. */
    notYours: 'metrics.not_yours',
    /** 409: that version is published: nothing discards it. */
    published: 'metrics.published',
    /** 409: the data it counts was deleted, so it can't be brought back into use. */
    dataGone: 'metrics.data_gone',
    /** 409: only an archived metric whose data was deleted is removed for good. */
    notRemovable: 'metrics.not_removable',
    /** 403: an agent or a socio tried to discard a draft someone else saved too. */
    notItsDraft: 'metrics.not_its_draft',
    /** 429: agents already hold `max` never-published metrics for the person. */
    draftLimit: 'metrics.draft_limit',
    /** 400: a definition tried over a range with more steps than one answer holds. */
    tooManySteps: 'metrics.too_many_steps',
    /** 403: the person sees what it means, on a dashboard, but can't read the data it counts. */
    noData: 'metrics.no_data',
    /** 409: a column's unit changed since the version was saved: its figures would be in something else. */
    unitChanged: 'metrics.unit_changed',
    /** 400: a draft's balance asked for a range before today, or for steps: only published ones are recorded. */
    noPast: 'metrics.no_past',
    /** 429: more than `max` definitions checked in a minute. */
    checkLimit: 'metrics.check_limit',
    /** 409: too many publish at once, or what these metrics use kept changing: the same request may pass in a moment. */
    checkAgain: 'metrics.check_again',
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
    /** The date it is counted on: a field, or those it falls back through. */
    datedBy?: string | string[];
    /** The labels of what it leaves out. */
    leavesOut?: string[];
    /** A ratio's two metrics, the one divided first. */
    ratioOf?: [MetricPin, MetricPin];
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
    /** For its owner alone: the newest published version, where that isn't described as they can't read its data. */
    unseenVersion?: number;
    canEdit: boolean;
    /** The person asking may take it out of use, or bring it back. */
    canArchive?: true;
    canRestore?: true;
    /** Its owner has left or can't read its data now, and the person asking is an admin who can: they may take it over. */
    canTakeOver?: true;
    /** For its owner alone: parts of its newest published version that were published anew since. */
    newerParts?: NewerPart[];
    /** Of a level's newest published version, for its owner and admins: whether its nightly value is still recorded. */
    recording?: MetricRecording;
}

/**
 * A part of a ratio with a newer published version than the one it uses, told
 * its owner when they read that one's data. An archived part isn't told: no new version may use it.
 */
export interface NewerPart extends MetricPin {
    /** What the newer version is called. */
    label: string;
    /** The newest version whose data they read. */
    newer: number;
    /** They chose not to be told of it (`keepPartsBody`): of one after it they are. */
    kept?: true;
    /** Of a metric itself (`MetricSummary`): its draft doesn't use the older version any more. */
    drafted?: true;
}

/** Since when a level is recorded; nothing when it never was. It says nothing of the data itself. */
export interface MetricRecording {
    /** The first day with a value. */
    since?: string;
    /** The first day without one since the last that has one, and why; without a reason, nothing was tried. */
    stopped?: { since: string; why?: Exclude<MetricSampleState, 'taken'> };
}

/** A level that isn't recorded any more, by the name people know it by. */
export type UnrecordedMetric = { metric: string; label: string } & NonNullable<MetricRecording['stopped']>;

/** One save of a version, by the words it gave it. */
export interface MetricWording {
    label: string;
    meaning: string;
    savedAt: number;
    savedBy: string;
    via?: WriteVia;
}

export const listMetricsQuery = z
    .object({
        /** Words that must all be in its name, label or meaning. */
        q: z.string().max(METRIC_API_LIMITS.words).optional(),
        /** Reads this dataset, itself or through a ratio's part. */
        dataset: z.string().min(1).max(64).optional(),
        kind: z.enum(METRIC_KINDS).optional(),
        basis: z.enum(MONEY_BASES).optional(),
        /** `true`: the archived ones instead of the others. */
        archived: z.enum(['true', 'false']).optional(),
        limit: z.coerce.number().int().min(1).max(METRIC_API_LIMITS.listed).optional(),
        /**
         * To pick one for a dashboard with this status: by label, and those it
         * can't take last, each with why (`cannotAdd`). A page's `next` is for the same `pick`.
         */
        pick: z.enum(['draft', 'published']).optional(),
        /** By label, as people read a list, rather than by name. A page's `next` is for the same order. */
        sort: z.literal('label').optional(),
        /** The answer before's `next`. */
        after: z.string().max(METRIC_API_LIMITS.after).optional(),
    })
    .strict();
export type ListMetricsQuery = z.infer<typeof listMetricsQuery>;

export interface MetricListItem extends MetricSummary {
    /**
     * Asked for with `pick`: why a dashboard can't take the version described. It is
     * a draft and the dashboard is published, or its columns no longer say its unit.
     */
    cannotAdd?: 'draft' | 'unit_changed';
}
export interface MetricListResponse {
    schema: typeof METRICS_SCHEMA;
    /** By name, or with `pick` in its order; without their definitions. */
    metrics: MetricListItem[];
    /** Set when there are more: ask again with it as `after`. */
    next?: string;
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
    /** What `version` was called, newest first: since it was published, or for its owner since it was drafted. */
    wordings: MetricWording[];
    /** The versions the person sees, newest first. */
    versions: MetricVersion[];
}

/** What a metric is called and means, and whose it is. */
export interface MetricWords extends MetricPin {
    label: string;
    meaning: string;
    ownerUserId: string;
}

/**
 * A version as someone sees it who can't read its data but can open a published
 * dashboard that uses it. The rest of a definition says things of the data: the
 * names of its tables and columns, the values it filters by, and what a ratio divides.
 */
export interface MetricOutline {
    schema: typeof METRICS_SCHEMA;
    outline: MetricWords;
}

/**
 * A metric whose data was deleted: every version's dataset is gone, a ratio's when a part's is.
 * Its owner is told of it, and an admin of a published one: nobody else could see
 * it any more, and an admin may never have read its data, so nothing here says
 * what it counts. The buttons go by what it says one can do.
 */
export interface MetricDataGone {
    metric: string;
    ownerUserId: string;
    /** What a change names as `baseRevision`. */
    revision: number;
    /**
     * Which metric of that name it is, once published: an admin's change of someone else's says it
     * (`ArchiveMetricBody.id`), as the name, and the revision, may be another's by then.
     */
    id?: string;
    /** Its newest version, which a save over other data starts from. */
    version: number;
    status: MetricVersion['status'];
    archivedAt?: number;
    /** Published dashboards use it: once it is removed, they say that it is gone. */
    onDashboards?: true;
    canArchive?: true;
    /** An admin who isn't its owner: as its owner, they can save a version over other data. */
    canTakeOver?: true;
    /** Removed for good, which frees its name: an archived one, or one that was never published. */
    canRemove?: true;
    /** For its owner, of one they saved last themselves: what it was. */
    definition?: unknown;
}
/** `GET /metrics/:name` of one. */
export interface MetricGone {
    schema: typeof METRICS_SCHEMA;
    dataGone: MetricDataGone;
}
/** `GET /metrics/data-gone`: by name, without their definitions. */
export interface MetricsDataGone {
    schema: typeof METRICS_SCHEMA;
    metrics: MetricDataGone[];
}
/** The name is free again. */
export interface MetricRemoved {
    schema: typeof METRICS_SCHEMA;
    removed: string;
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
/** `of`: the comparison the owner decides by (`DraftComparison.of`); where that isn't what is so now, nothing is published. */
export const publishMetricBody = z.object({ version, baseRevision, of: z.string().min(1).max(64).optional() }).strict();
export type PublishMetricBody = z.infer<typeof publishMetricBody>;

/** Two versions of a metric, the older one first. */
export const compareMetricVersionsBody = z
    .object({ from: version, to: version })
    .strict()
    .refine(({ from, to }) => from < to);
export type CompareMetricVersionsBody = z.infer<typeof compareMetricVersionsBody>;
/** `POST /metrics/:name/versions/compare`: what `to` says otherwise than `from`. */
export interface MetricVersionsCompared {
    schema: typeof METRICS_SCHEMA;
    from: number;
    to: number;
    /** Absent when the owner can't read the data of one of them (`hidden`); for anyone else there is no such version. */
    changes?: VersionChange[];
    hidden?: number;
}

export const discardMetricBody = z.object({ version, baseRevision }).strict();
export type DiscardMetricBody = z.infer<typeof discardMetricBody>;

/**
 * By a ratio's part, the newer version its owner was told of and doesn't take now.
 * They are told again of one after it. `null` takes that back. `of`: the comparison
 * they decide by (`PartsComparison.of`); once it isn't what is so now, nothing is kept.
 */
export const keepPartsBody = z
    .object({
        keep: z
            .record(metricPin.shape.metric, version.nullable())
            .refine((o) => Object.keys(o).length <= 2, 'A ratio has two parts.'),
        of: z.string().max(64).optional(),
    })
    .strict();
export type KeepPartsBody = z.infer<typeof keepPartsBody>;

/**
 * The comparison the owner decides by (`PartsComparison.of`), and by part the newer
 * version the ratio takes. Where that comparison isn't what is so now, nothing is published.
 */
export const publishPartsBody = z
    .object({
        of: z.string().min(1).max(64),
        take: z
            .record(metricPin.shape.metric, version)
            .refine((o) => [1, 2].includes(Object.keys(o).length), 'Take one or both of its parts.'),
    })
    .strict();
export type PublishPartsBody = z.infer<typeof publishPartsBody>;

export interface MetricNewerParts {
    schema: typeof METRICS_SCHEMA;
    newerParts: NewerPart[];
}

/** A dashboard that uses a metric. */
export interface MetricDashboard {
    id: string;
    title: string;
}

/** One the person can open, and the version of the metric it shows. */
export interface MetricDashboardUse extends MetricDashboard {
    status: 'draft' | 'published';
    /** The Space it is in; absent for one that is its owner's alone. */
    spaceId?: string;
    version: number;
    /** When a version that counts otherwise came out, where the newest one the person reads does: the figures differ. */
    countedUntil?: number;
    /** With it: what that newest one counts otherwise. */
    changes?: CountChanges;
    /** With it: which version that is. */
    newest?: number;
}

/** `GET /metrics/:name/dashboards`, by title: never that there are others the person can't open. */
export interface MetricDashboardsResponse {
    schema: typeof METRICS_SCHEMA;
    dashboards: MetricDashboardUse[];
}

export interface MetricDiscarded {
    schema: typeof METRICS_SCHEMA;
    discarded: MetricPin;
    /** Whether all of it is gone, since it was never published: its name is free again. */
    freed: boolean;
    /** What is left of it; null when nothing is, or when it is over data the caller can't read. */
    metric: MetricResponse['metric'] | null;
    /** The person's other draft metrics that use the version discarded, by name: it is gone from them until they are saved again. */
    usedBy: string[];
    /**
     * The person's draft dashboards that use it, themselves or through one of those, by title: what
     * shows it there says it is gone, until the person chooses another and saves.
     */
    dashboards: MetricDashboard[];
}

export const archiveMetricBody = z
    .object({
        baseRevision,
        /** `MetricDataGone.id`: whoever isn't its owner has to say it. */
        id: z.string().min(1).max(64).optional(),
    })
    .strict();
/** With `id` where its data was deleted, as in `archiveMetricBody`. */
export const takeOverMetricBody = archiveMetricBody.pick({ id: true }).strict();
export type TakeOverMetricBody = z.infer<typeof takeOverMetricBody>;
export type ArchiveMetricBody = z.infer<typeof archiveMetricBody>;

/** The unit of a definition that saves, or its problems. A refused save answers `metrics.invalid` with the same `problems`. */
export type MetricValidation = UnitCheck;

export const tryMetricBody = z
    .object({
        definition: z.unknown(),
        /** The days it counts, in the workspace's zone; the last 90 when absent. A balance is its value now, whatever this says. */
        range: queryWindow.optional(),
        /** Its figure for each step of the range too. */
        bucket: z.enum(DATE_BUCKETS).optional(),
    })
    .strict();
export type TryMetricBody = z.infer<typeof tryMetricBody>;

/** The days a figure counts, both ends too. `partial`: today is one of them, and isn't over. */
export interface MetricRange {
    from: string;
    to: string;
    partial?: true;
    /** It ends today on any day, such as the last 90 days: with `partial`, no more days are to come. */
    rolling?: true;
}

/** What a saved metric is asked for, as `TryMetricBody` asks it of a definition. */
export const queryMetricBody = tryMetricBody
    .pick({ range: true, bucket: true })
    .extend({
        version: version.optional(),
        /**
         * The zone its days are in, for a dashboard with one of its own; the workspace's
         * when absent, and always for a level's past, which is recorded by the workspace's days.
         */
        timeZone: z
            .string()
            .max(64)
            .refine((zone) => ianaTimeZone(zone) !== undefined)
            .transform((zone) => ianaTimeZone(zone)!)
            .optional(),
    })
    .strict();
export type QueryMetricBody = z.infer<typeof queryMetricBody>;

/** How a dashboard may show a metric, for who reads its data. */
export interface MetricChoicesResponse {
    schema: typeof METRICS_SCHEMA;
    choices: MetricChoices;
}

/** A saved metric's figure, with what a person needs to know what it is. */
export interface MetricFigure extends Pick<
    MetricTry,
    | 'value'
    | 'empty'
    | 'missing'
    | 'amountsUnchecked'
    | 'partsLeaveOut'
    | 'series'
    | 'range'
    | 'timeZone'
    | 'asOf'
    | 'at'
> {
    metric: MetricSummary;
    /** Of a level, or a ratio over one, in the past: the day its value is from, or why there is none. */
    sample?: SampleNote;
}

/**
 * A definition run as the person asking. Null figures: nothing to add up, or
 * nothing to divide by. A whole number past 2^53 is the nearest one a number holds.
 */
export interface MetricTry {
    schema: typeof METRICS_SCHEMA;
    unit: MetricUnit;
    value: number | null;
    /** Why there is no value; absent when that can't be told. */
    empty?: EmptyReason;
    /** The rows without an amount that the value leaves out. */
    missing?: MissingAmounts[];
    /** Those couldn't be counted, so that none are named says nothing. */
    amountsUnchecked?: true;
    /** The value if nothing were left out, for a definition with exclusions: what they change. */
    withExcluded?: number | null;
    /** What the value is made of: its measures by name, or a ratio's two metrics. */
    parts: Array<{ name: string; version?: number; value: number | null; unit: AmountUnit }>;
    /** A ratio's parts that leave something out, by the versions counted: what the ratio itself leaves out. */
    partsLeaveOut?: Array<MetricPin & { leavesOut: string[] }>;
    /** With `bucket`: the figure of every step (`metrics.too_many_steps` when they are too many), by its first day. A definition tried has none for a balance; a saved one's (`MetricFigure`) are its values at the end of each step (`sample`), and today's step its value now. `cut`: how many of its days count, where the range or today cuts it, as on a dashboard (`SpecRow.cut`). */
    series?: Array<
        { from: string; value: number | null; sample?: SampleNote; cut?: BucketCut } & Pick<
            MetricTry,
            'empty' | 'missing'
        >
    >;
    /** The days counted. Null for a balance tried, or a saved one asked only for its value now: those count no days. */
    range: MetricRange | null;
    timeZone: string;
    /** Today, in `timeZone`, when `value` has a balance's value now in it. */
    asOf?: string;
    /**
     * Some of the rows it counts, exclusions left out; null for a ratio, whose two
     * metrics have their own. The newest first by the day they count on; those
     * that hold no amount come after.
     */
    rows: { columns: SpecColumn[]; items: Array<SpecRow['values']> } | null;
    at: number;
}

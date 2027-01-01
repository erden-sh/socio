/**
 * How a dashboard's figure is worked out (`POST /dashboards/:id/explain`):
 * what it means, the arithmetic behind it, the data it counts and what it
 * leaves out, read as the person asking and only when they ask. Of a figure
 * whose data they can't read they get its words alone: no figure, no counts,
 * no definition, since what it filters by says something of the data.
 */
import { z } from 'zod';

import type { EmptyReason, MissingAmounts, SpecCell, SpecResult, SqlStepName } from '../dataset-query/result.js';
import { QUERY_SPEC_LIMITS, type BaseMeasure, type FilterNode, type MeasureExpr } from '../dataset-query/spec.js';
import type { FieldDisplay } from '../dataset-views/contract.js';
import type { MetricRange } from '../metrics/api.js';
import type { MetricDefinition, MetricKind } from '../metrics/definition.js';
import type { RowBehind, RowsBehind } from '../metrics/rows-behind.js';
import type { NotSampled } from '../metrics/samples.js';
import type { AmountUnit, MetricUnit } from '../metrics/units.js';

import { type BlockAnswer, drawnAt } from './api.js';
import { dashboardName, type DASHBOARDS_SCHEMA } from './definition.js';
import { paramValues } from './params.js';
import type { CountChanges } from './recount.js';

export const dashboardExplainBody = z
    .object({
        block: dashboardName,
        /** One of the metrics the block shows (`DashboardMetricsInfo.blocks`). */
        metric: dashboardName,
        /** One row of a table or column of a chart, by its key (`tableRowKey`); everything the block shows without it. */
        row: z.string().min(1).max(4_096).optional(),
        at: drawnAt.optional(),
        /** What a table's rows open to instead, over all of them: for a metric only they show (`DashboardMetricsInfo.details`). */
        detail: z.literal(true).optional(),
        /** As the page runs with them. */
        params: paramValues.optional(),
        fresh: z.boolean().optional(),
    })
    .strict();
export type DashboardExplainBody = z.infer<typeof dashboardExplainBody>;

/** A metric's own words, which whoever may open the dashboard gets. */
export interface ExplainedMetric {
    metric: string;
    version: number;
    label: string;
    meaning: string;
    unit: MetricUnit;
    /** Who to ask about it, also for access to its data. */
    ownerUserId: string;
}

/** What a figure is called and means: its unit only for who reads its data. */
export type ExplainedWords = Omit<ExplainedMetric, 'unit'> &
    Partial<Pick<ExplainedMetric, 'unit'>> & {
        /** The day since which the dashboard uses this version, when it used another one before. */
        since?: string;
        /** The newest version published since, when it came out, where it counts otherwise and the person reads its data. */
        recounted?: {
            version: number;
            publishedAt: number;
            /** When the way it counts came out, with it or with a version before it (`NewerFigure.since`). */
            changedAt?: number;
            changes?: CountChanges;
            /** This person may switch the dashboard to it, as of this answer. */
            canSwitch?: true;
            /** Nobody can: the metric is archived. */
            stays?: true;
        };
    };

/** One of the sums or counts a figure is made of. */
export interface ExplainedMeasure {
    name: string;
    op: BaseMeasure['op'];
    value: SpecCell;
    unit: AmountUnit;
    /** The rows it is over; null when they couldn't be counted. */
    rows: number | null;
}

/**
 * Rows an exclusion leaves out that none before it does, in the definition's order: each row is in one of them,
 * so that they add up to all that is missing. Only rows the figure would count otherwise: not those of another
 * kind than its measures take, nor those without the amount they add up.
 */
export interface ExplainedLeftOut {
    label: string;
    /** Null when they weren't counted: past `EXPLAIN_LIMITS.leftOut`, or more than one query or filter may ask for. */
    rows: number | null;
    /** What the figure would be over these rows alone. */
    value: SpecCell;
}

/**
 * The sample a level's past figure is: the day it is of, in the zone it was recorded in,
 * and when it was taken; or why there is none.
 */
export type ExplainedRecorded = { day: string; takenAt: number; timeZone: string } | { notSampled: NotSampled };

/** A figure that reads a table: the metric itself, or one of the two a ratio divides. */
export interface ExplainedRead extends ExplainedMetric {
    /**
     * A level's past, recorded at the time with this `version`. The rows behind it weren't
     * kept, so it can't be worked out again: `measures` and `leftOut` are empty.
     */
    recorded?: ExplainedRecorded;
    kind: Exclude<MetricKind, 'ratio'>;
    value: SpecCell;
    empty?: EmptyReason;
    missing?: MissingAmounts[];
    /** How `value` is made of `measures`: one's name, or arithmetic over them. */
    arithmetic: MeasureExpr;
    measures: ExplainedMeasure[];
    data: { dataset: string; name: string; table: string };
    /** The date its rows are counted on: a field, or the first of several that has one; none for a level. */
    datedBy: string[];
    /** What people call those fields, by name; one without a label of its own isn't in it. */
    dateLabels?: Record<string, string>;
    leftOut: ExplainedLeftOut[];
    definition: MetricDefinition;
}

export interface ExplainedFigure {
    status: 'ok';
    /** Over all the block shows, as the block works it out. */
    value: SpecCell;
    empty?: EmptyReason;
    missing?: MissingAmounts[];
    /** The amounts it may lack couldn't be counted, so that none are named says nothing. */
    amountsUnchecked?: true;
    /** The days it counts, until today where nothing it counts is dated later; null when it has none. */
    range: MetricRange | null;
    /** With a level in it: the day that is from. */
    asOf?: string;
    timeZone: string;
    /** With a recorded level in it: the workspace's zone, whose days and times those are. */
    recordedZone?: string;
    /** What the block narrows it to, its parameters filled in: part of the figure, not of what the metric means. */
    filter?: FilterNode;
    /** The metric itself, or the two parts a ratio divides, in that order. */
    reads: ExplainedRead[];
    /** A ratio's own; any other's is its read's. */
    definition?: MetricDefinition;
    at: number;
}

export interface DashboardExplainResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    /** The dashboard's version that was read. */
    version: number;
    /** Null when the metric isn't there any more. */
    metric: ExplainedWords | null;
    /** Of a metric by itself: what its amounts are in, a draft's as its columns say now. Its rows and its query are asked for with it. */
    units?: string;
    /** The figure, or why there is none, as the block says it. */
    answer: ExplainedFigure | Exclude<BlockAnswer, { status: 'ok' }>;
}

export const dashboardExplainRowsBody = dashboardExplainBody.extend({
    /** Whose rows: a ratio's divisor is 1 (`ExplainedFigure.reads`). */
    read: z.number().int().min(0).max(1).default(0),
    /**
     * Only the rows that hold no amount for one of these measures (`MissingAmounts.measure`), which a long list of
     * them all may not reach. Of one, they are exactly those its count and its `question` are of. Says nothing of a query.
     */
    lacking: z.array(z.string().min(1).max(64)).min(1).max(QUERY_SPEC_LIMITS.measures).optional(),
});
export type DashboardExplainRowsBody = z.input<typeof dashboardExplainRowsBody>;

/** A column of the table, with what it takes to show its values (`formatCell`). */
export type ExplainedField = Pick<FieldDisplay, 'field' | 'label' | 'kind' | 'fallback' | 'settings'>;

/** A row behind a figure: what names it, its date and what it brings, and none of its other columns. */
export interface ExplainedRow extends Pick<RowBehind, 'brings' | 'counted'> {
    /** Its title, or its key when it has none; and the date it counts on. By field. */
    values: Record<string, SpecCell>;
}

/** The rows one read of a figure is made of (`RowsBehind`), in their order. */
export interface ExplainedRows extends Pick<RowsBehind, 'truncated' | 'timeZone' | 'at'> {
    status: 'ok';
    /** All there are; absent when `rows` isn't all of them and counting the others takes too long. */
    total?: RowsBehind['total'];
    /**
     * What the table's view titles a row by, or where several rows have one title, a column that tells them
     * apart; absent when that is its key, or nothing.
     */
    title?: ExplainedField;
    /** That column holds numbers that tell rows apart, as "Order 1042": no amounts, so they are shown as they are. */
    numbered?: true;
    /** Beside that: the title several of them have. */
    also?: ExplainedField;
    /** What tells a row without a title apart; empty for a table without a key. */
    key: ExplainedField[];
    /** Who or what company a row is about, where a column says so and what names the row doesn't. */
    about?: ExplainedField;
    /**
     * The dates a row may count on, of which it has the first that isn't empty. A level counts on none: for
     * its rows, the first date of theirs that all of them have.
     */
    dates: ExplainedField[];
    /** The rows go by that date, the oldest first: a level's, where what has been there longest matters most. */
    oldestFirst?: true;
    rows: ExplainedRow[];
    /** The people its titles and keys name, by id. */
    users?: SpecResult['users'];
    /** The files its titles name, by id. */
    files?: Record<string, { name: string }>;
}

/** The answer to `POST /dashboards/:id/explain/rows`: one read, so one line of the audit, per list. */
/**
 * A level's past, recorded at the time: nothing it was worked out from was kept, neither its rows nor
 * a query that would give them again. `ExplainedRead.recorded` says when, or why there is no figure.
 */
export interface ExplainedAsRecorded {
    status: 'recorded';
}

export interface DashboardExplainRowsResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    /** The dashboard's version that was read. */
    version: number;
    answer: ExplainedRows | ExplainedAsRecorded | Exclude<BlockAnswer, { status: 'ok' }>;
}

/**
 * `POST /dashboards/metrics/:name/explain`, with `/rows` and `/query`: the figure on a metric's own page, over the dates a new
 * dashboard starts at (`metricAlone`), to who reads its data; a draft's to its owner. The answers are a dashboard's,
 * their `version` being `aloneVersion`.
 */
export const metricExplainBody = dashboardExplainBody
    .pick({ at: true, fresh: true })
    .extend({
        version: z.number().int().min(1),
        /** The rows and the query of a figure whose amounts were in these (`DashboardExplainResponse.units`): in others they aren't of it. */
        units: z.string().max(2_000).optional(),
        read: dashboardExplainRowsBody.shape.read,
        lacking: dashboardExplainRowsBody.shape.lacking,
    })
    .strict();
export type MetricExplainBody = z.input<typeof metricExplainBody>;

/** Which save of a metric is explained by itself: its owner's by revision, as a draft is saved within its version. */
export const aloneVersion = ({ version, revision }: { version: number; revision?: number | undefined }): number =>
    revision ?? version;

export const EXPLAIN_LIMITS = {
    /** Exclusions counted: each is a query of its own. */
    leftOut: 5,
} as const;

/** Whose query: a ratio's divisor is 1, as for its rows. */
export const dashboardExplainQueryBody = dashboardExplainRowsBody;
export type DashboardExplainQueryBody = DashboardExplainRowsBody;

/** The statement that worked out one read of a figure, its values filled in. */
export interface ExplainedQuery {
    status: 'ok';
    engine: SpecResult['engine'];
    /** Its parts in order. Joined by line breaks they are all of it, and run as it did. */
    steps: Array<{ step: SqlStepName; sql: string }>;
}

export interface DashboardExplainQueryResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    version: number;
    answer: ExplainedQuery | ExplainedAsRecorded | Exclude<BlockAnswer, { status: 'ok' }>;
}

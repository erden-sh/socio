/** What other features may know of metrics. */
import { Context } from 'effect';

import type { OwnedItem, TransferParties, TransferTally } from '@socio/shared/auth';
import type { LevelSamples } from '@socio/shared/dashboards/level-results';
import type { DashboardMetric } from '@socio/shared/dashboards/metric-refs';
import type { CountChanges } from '@socio/shared/dashboards/recount';
import type { ClosedRange } from '@socio/shared/dataset-query/dates';
import type { SpecCell, SpecColumn } from '@socio/shared/dataset-query/result';
import type {
    MetricDashboard,
    MetricDashboardUse,
    MetricListItem,
    MetricPin,
    MetricProblem,
    NewerPart,
    UnrecordedMetric,
} from '@socio/shared/metrics/api';
import type { UnsampledSplit } from '@socio/shared/metrics/samples';

import type { DataReader } from '../dataspace/contract.js';

/** A version something names, with the id it had when that was saved. */
export interface MetricUse extends MetricPin {
    /**
     * What `MetricStanding.versionId` said when it was saved: another version that
     * has its name and number since isn't the one meant. Kept on the server,
     * never taken from a request nor answered to a client. Left out while
     * nothing is saved yet.
     */
    versionId?: string;
    /** A draft as it would be published now: in the unit its columns say, not the one it was saved with. */
    goingLive?: true;
}

/** A version something is published with: a draft at the revision checked, or one already published. */
export interface PublishPin extends MetricUse {
    baseRevision?: number;
    /** What is published now already uses it, so an archived metric stays allowed. */
    inUse?: boolean;
}

/** Whose a version is, and whether others see it. */
export interface MetricStanding extends Required<Omit<MetricUse, 'goingLive'>> {
    ownerUserId: string;
    published: boolean;
}

/** A newer published version that counts otherwise, of those whose data the reader reads. */
export interface Recounted {
    /** The newest one, and when it came out. */
    version: number;
    publishedAt: number;
    /** When its way of counting came out, which a later one may only have worded anew, and who published that. */
    changedAt: number;
    changedBy: string | null;
    /** What the newest one counts otherwise than the one meant; absent for who can't read that one's data. */
    changes?: CountChanges;
}

/** A version as a dashboard shows and publishes it. */
export interface UsedMetric {
    standing: MetricStanding;
    /** Its definition and the unit it was saved with; a ratio's with those of its two parts. */
    metric: DashboardMetric;
    /** A ratio's two parts: a draft one goes live with it. */
    parts: MetricStanding[];
    /** Whether the reader reads each of those parts' data. Of one they don't, nothing is to be told: it may be a metric they never see. */
    readsParts: boolean[];
    /** Out of use: what uses it already goes on, and nothing new may. */
    archived: boolean;
    /** The metric's, for its owner alone: it counts a draft's saves too. */
    revision?: number;
    /** Whether the reader reads its data. Without that they get no figures. */
    reads: boolean;
    /** Its columns no longer say the unit it was saved with, so its figures aren't to be shown. Told only to who reads its data. */
    unitChanged?: true;
    /** Its data couldn't be read just now, so whether its unit changed isn't known (`used` with `unread: 'told'`). */
    unread?: true;
    /** The newest version published since this one whose data the reader reads, whether or not they read this one's. */
    newer?: number;
    /** What that one counts otherwise than this one; absent when both always show one figure, whatever else it says. */
    recounted?: Recounted;
    /** When the metric was made: what named one of its name before meant another. */
    madeAt: number;
}

/** A level's samples over some dates, whole and by a split. */
export interface LevelAsk {
    use: MetricUse;
    /** From its first day to its last, both included. */
    range: ClosedRange;
    /** The fields its figure is split by. */
    splits: readonly string[];
}
/** What was kept of them. A sample has one split: by more, only the whole is here. */
export interface LevelKept {
    whole: LevelSamples;
    split?: LevelSamples;
    /** Why there are none by the one split asked for. */
    never?: UnsampledSplit;
    /** Tells the split's choices from any other value, as it is sampled. */
    isChoice?: (value: SpecCell) => boolean;
    /** The splits' columns. */
    columns: SpecColumn[];
}

/** What dashboards ask of metrics. */
export interface MetricUsesShape {
    /**
     * What each of `uses` means now, in their order; nothing for one that isn't
     * there, or isn't the version meant any more, or that the reader may not see:
     *
     * - `through: 'data'`: only what they read the data of. For a new use of a
     *   metric: naming one is no way to learn what it says.
     * - `through: 'dashboard'`: also what they don't, for its definition. The
     *   caller vouches that they can open a dashboard that uses it.
     *
     * Someone else's draft is nothing either way. `unread: 'told'`: one whose data can't be read just
     * now is answered as such; without it, that is an error for all of them.
     */
    used(
        who: string | DataReader,
        uses: readonly MetricUse[],
        through: 'data' | 'dashboard',
        unread?: 'told',
    ): Promise<Array<UsedMetric | undefined>>;
    /** Every metric the reader sees that reads a dataset, by label, archived ones too: never that there are others. */
    over(reader: DataReader, dataset: string): Promise<Array<Pick<MetricListItem, 'metric' | 'label'>>>;
    /**
     * Which levels among `versions` aren't recorded each night any more, of those
     * the person owns, or of all of them for an admin. One that nothing keeps
     * recorded, such as a version that was replaced, isn't told.
     */
    unrecorded(userId: string, versions: readonly MetricStanding[]): Promise<UnrecordedMetric[]>;
    /**
     * By name, of these metrics: the parts of the person's own ratios that were
     * published anew since (`NewerPart`). Whichever version is meant, it is
     * the ratio's newest published one that is asked about. One without any isn't named.
     */
    newerParts(userId: string, names: readonly string[]): Promise<Record<string, NewerPart[]>>;
    /**
     * A level's nightly samples, for who reads its data now and in its unit: that is
     * checked before and after they are read. Undefined for anyone else. The caller
     * vouches as for `used` through a dashboard.
     */
    kept(who: string | DataReader, asked: LevelAsk): Promise<LevelKept | undefined>;
    /** What `publishWith` would refuse of these now, but for what Erden's check finds. */
    publishProblems(userId: string, pins: readonly PublishPin[]): Promise<MetricProblem[]>;
    /**
     * The one way metrics go live: the drafts among `pins`, checked, then
     * published in one unit of work with whatever `write` does in it. Everything
     * is written or nothing is. The check runs Erden, for seconds, so it is
     * done before that unit of work: never call this inside one. `write` gets the
     * drafts just published. `before` runs in that unit of work ahead of all
     * else, while they are still drafts: what it throws refuses the whole.
     */
    publishWith<T>(
        userId: string,
        pins: readonly PublishPin[],
        write: (drafts: readonly MetricPin[]) => Promise<T>,
        before?: () => Promise<unknown>,
    ): Promise<T>;
}

export class MetricUses extends Context.Service<MetricUses, MetricUsesShape>()('socio/metrics/MetricUses') {}

/**
 * A person's metrics in a transfer: the published ones move with the data
 * they describe, in the same transaction. `infra/sqlite/ownership.ts`
 * implements it.
 */
export interface MetricOwnershipShape {
    /** The metrics that would move, archived ones as deleted. */
    owned(userId: string): OwnedItem[];
    transfer(parties: TransferParties): TransferTally;
}

/** What dashboards tell metrics: a port declared here, since dashboards are built over metrics. */
export interface MetricPinsShape {
    /**
     * The ids of the versions that published dashboards use
     * (`MetricStanding.versionId`), each once: those go on being sampled,
     * however old. For the server's own work, never an answer.
     */
    pinnedVersions(): Promise<string[]>;
}

export class MetricPins extends Context.Service<MetricPins, MetricPinsShape>()('socio/metrics/MetricPins') {}

/** A version that is going for good (`MetricStanding.versionId`), and what it was called. */
export interface LostMetric {
    versionId: string;
    label: string;
}

/** Which dashboards use a metric's version: a port as `MetricPins` is, for the same reason. */
export interface MetricDashboardsShape {
    /** Whether the reader can open a published dashboard that uses it (`MetricStanding.versionId`). */
    shows(reader: DataReader, versionId: string): Promise<boolean>;
    /** The drafts the reader sees that use one of them, each once, by title. */
    drafts(reader: DataReader, versionIds: readonly string[]): Promise<MetricDashboard[]>;
    /** Those the reader sees that use one of them, drafts too, each once, by title. */
    using(
        reader: DataReader,
        versionIds: readonly string[],
    ): Promise<Array<Omit<MetricDashboardUse, 'version'> & { versionId: string }>>;
    /** Drops what is kept by a metric's name, as it is removed: another may take the name. Part of the caller's unit of work. */
    forget(metric: string): Promise<void>;
    /** Keeps what versions were called, as they go for good: their dashboards say it from then on. Part of the caller's unit of work. */
    keepLabels(lost: readonly LostMetric[]): Promise<void>;
}

export class MetricDashboards extends Context.Service<MetricDashboards, MetricDashboardsShape>()(
    'socio/metrics/MetricDashboards',
) {}

/** Which dashboards use a dataset's column: a port as `MetricPins` is, for the same reason. */
export interface ColumnUsesShape {
    /** The titles of those the person sees now, by title. */
    using(userId: string, column: { dataset: string; table: string; column: string }): Promise<string[]>;
}

export class ColumnUses extends Context.Service<ColumnUses, ColumnUsesShape>()('socio/metrics/ColumnUses') {}

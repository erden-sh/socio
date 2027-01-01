import type { DashboardEvent, DashboardState, DashboardStatus, DashboardVersion } from '@socio/shared/dashboards/api';

import type { LostMetric } from '../../metrics/contract.js';

/** A stored `via` as the API names it (shared with the views' `createdVia`). */
export { viaOf } from '@socio/shared/dataspace/write-via';

/** A metric a dashboard's definition names, with the id its version had when that was saved. */
export interface SavedMetric {
    metric: string;
    version: number;
    versionId: string;
    /** What it was called, once that version is gone. */
    lostLabel?: string | null;
}

/** A dashboard as stored: its definition is checked before every write, and read leniently. */
export interface StoredDashboard {
    id: string;
    ownerUserId: string;
    spaceId: string | null;
    createdFor: string | null;
    title: string;
    definition: unknown;
    /** Beside its definition, never in it, and for the server alone. Left out without any. */
    metrics?: readonly SavedMetric[];
    version: number;
    status: DashboardStatus;
    createdAt: number;
    updatedAt: number;
    updatedBy: string;
    /** The agent or socio the last save came through (`agent:<grantId>`, `socio:<dotId>`); null for the person's own. */
    updatedVia: string | null;
    /** When it was last published; kept when it returns to draft. */
    publishedAt: number | null;
}

/** A dashboard without its definition (up to 256 KB): what a list needs. */
export type StoredDashboardSummary = Omit<StoredDashboard, 'definition' | 'metrics'>;

/**
 * What a list shows of a dashboard's definition, read in the list's own
 * query (`candidates`), as the store answers it: JSON text, or null when
 * the definition has none. The service checks each before it lists it.
 */
export interface StoredDashboardOutline {
    /** The definition's `description`. */
    description: unknown;
    /** 1 when the definition names metrics. */
    usesMetrics: unknown;
    /** The definition's `layout.rows`, as JSON text. */
    layout: unknown;
    /** Each block's `type` by its name, as a JSON object's text. */
    blockTypes: unknown;
    /** The `dataset` each source reads, each once, as a JSON array's text. */
    datasets: unknown;
}

/** A listed dashboard: its summary and what its definition says about it. */
export type StoredDashboardListing = StoredDashboardSummary & { outline: StoredDashboardOutline };

/** A change of status or place that isn't publishing. */
export type DashboardMove = Exclude<DashboardEvent, 'published'>;

/** Dashboards' storage (CB-452). Writes are units of work; every update names the version it starts from. */
export interface DashboardRepository {
    /** A live (not deleted) dashboard, its definition without `$schema` (`withoutSchemaRef`). */
    get(id: string): Promise<StoredDashboard | undefined>;
    /** Live dashboards that are personal to `userId`, made for them, or in one of `spaceIds`. */
    candidates(userId: string, spaceIds: readonly string[]): Promise<StoredDashboardListing[]>;
    /** These live dashboards as `get` answers each, in one read and no order. */
    all(ids: readonly string[]): Promise<StoredDashboard[]>;
    /** The live drafts an agent or a socio made for `userId` (`createdFor`) that nobody ever published or deleted. */
    countAgentDrafts(userId: string): Promise<number>;
    /**
     * A new dashboard at version 1, with its first version. With
     * `agentDraftLimit`, the count of `countAgentDrafts` for its `createdFor`
     * and the insert are one transaction: false, nothing written, when the
     * person already has that many.
     */
    insert(dashboard: StoredDashboard, options?: { agentDraftLimit?: number }): Promise<boolean>;
    /**
     * The definition saved as `baseVersion + 1`, with its version row; false
     * when it is no longer at `baseVersion`, or, with `draftOnly`, no longer
     * a draft (published since it was read). `unchanged`: the same definition
     * again, under the same conditions, which makes no version; written only
     * so that a `$schema` an unreleased build stored goes. `otherRows`: the
     * tables whose open rows, everyone's, are forgotten with it.
     */
    save(
        id: string,
        change: Pick<StoredDashboard, 'title' | 'definition' | 'metrics' | 'updatedBy' | 'updatedAt' | 'updatedVia'>,
        baseVersion: number,
        options?: { draftOnly?: boolean; unchanged?: boolean; otherRows?: readonly string[] },
    ): Promise<boolean>;
    /**
     * A draft published by `by` at `at` as version `baseVersion + 1` (a history
     * entry with the same definition); false when it isn't a live draft at
     * `baseVersion` any more.
     */
    publish(id: string, by: string, at: number, baseVersion: number): Promise<boolean>;
    /**
     * A published dashboard returned to draft, one in a Space moved to its
     * owner's own, or one in no Space moved to `spaceId`, as version `baseVersion + 1` (a history entry with the same
     * definition); false when it is no longer that at `baseVersion`.
     */
    move(
        id: string,
        move: DashboardMove,
        by: string,
        at: number,
        baseVersion: number,
        spaceId?: string,
    ): Promise<boolean>;
    /** Soft-deleted; false when it was already gone. */
    remove(id: string, by: string, at: number): Promise<boolean>;
    /** The ids of the metric versions that live published dashboards were saved over, each once. */
    pinnedVersions(): Promise<string[]>;
    /** The live dashboards that were last saved over a metric's version, drafts too. */
    savedOver(versionId: string): Promise<StoredDashboardSummary[]>;
    versions(id: string): Promise<DashboardVersion[]>;
    /** The version of `metric` in each save up to the dashboard's version `until`, newest first; null where it didn't name it. */
    metricVersions(id: string, metric: string, until: number): Promise<Array<{ savedAt: number; uses: number | null }>>;
    state(id: string, userId: string): Promise<(DashboardState & { updatedAt: number }) | undefined>;
    /**
     * The person's state as `merge` makes it from the one before, read and written as one unit.
     * `version`: the dashboard's then, which a save may have changed since the caller read it.
     */
    updateState(
        id: string,
        userId: string,
        merge: (before: DashboardState | undefined, version: number | undefined) => DashboardState,
        at: number,
    ): Promise<DashboardState>;
    /** By metric, the newest version the person chose not to move the dashboard to. */
    keptFrom(id: string, userId: string): Promise<Record<string, number>>;
    /** One transaction, for a write that relies on what it reads first. */
    together<T>(work: () => Promise<T>): Promise<T>;
    /** Drops a metric from everyone's. */
    forgetKept(metric: string): Promise<void>;
    /** What versions that are going were called, for the dashboards saved over them. */
    keepLabels(lost: readonly LostMetric[]): Promise<void>;
    /** Adds `versions` to those, and takes out the ones that are null. */
    keepFrom(id: string, userId: string, versions: Readonly<Record<string, number | null>>, at: number): Promise<void>;
}

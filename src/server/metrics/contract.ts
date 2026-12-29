/** What other features may know of metrics. */
import { Context } from 'effect';

import type { OwnedItem, TransferParties, TransferTally } from '@socio/shared/auth';
import type { DashboardMetric } from '@socio/shared/dashboards/metric-refs';
import type { MetricPin, UnrecordedMetric } from '@socio/shared/metrics/api';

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
}

/** A version something is published with: a draft at the revision checked, or one already published. */
export interface PublishPin extends MetricUse {
    baseRevision?: number;
    /** What is published now already uses it, so an archived metric stays allowed. */
    inUse?: boolean;
}

/** Whose a version is, and whether others see it. */
export interface MetricStanding extends Required<MetricUse> {
    ownerUserId: string;
    published: boolean;
}

/** A version as a dashboard shows and publishes it. */
export interface UsedMetric {
    standing: MetricStanding;
    /** Its definition and the unit it was saved with; a ratio's with those of its two parts. */
    metric: DashboardMetric;
    /** A ratio's two parts: a draft one goes live with it. */
    parts: MetricStanding[];
    /** Out of use: what uses it already goes on, and nothing new may. */
    archived: boolean;
    /** Whether the reader reads its data. Without that they get no figures. */
    reads: boolean;
    /** Its columns no longer say the unit it was saved with, so its figures aren't to be shown. Told only to who reads its data. */
    unitChanged?: true;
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
     * Someone else's draft is nothing either way.
     */
    used(
        who: string | DataReader,
        uses: readonly MetricUse[],
        through: 'data' | 'dashboard',
    ): Promise<Array<UsedMetric | undefined>>;
    /**
     * Which levels among `versions` aren't recorded each night any more, of those
     * the person owns, or of all of them for an admin. `published`: a published
     * dashboard uses them, which keeps an older or archived version recorded.
     */
    unrecorded(userId: string, versions: readonly MetricStanding[], published: boolean): Promise<UnrecordedMetric[]>;
    /**
     * The one way metrics go live: the drafts among `pins`, checked, then
     * published in one unit of work with whatever `write` does in it. Everything
     * is written or nothing is. The check runs Erden, for seconds, so it is
     * done before that unit of work: never call this inside one. `write` gets the
     * drafts just published.
     */
    publishWith<T>(
        userId: string,
        pins: readonly PublishPin[],
        write: (drafts: readonly MetricPin[]) => Promise<T>,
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
    /** How many of a person's metrics had a value recorded these last nights, with their access. */
    recorded(userId: string, now?: number): number;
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

/** Which dashboards use a dataset's column: a port as `MetricPins` is, for the same reason. */
export interface ColumnUsesShape {
    /** The titles of those the person sees now, by title. */
    using(userId: string, column: { dataset: string; table: string; column: string }): Promise<string[]>;
}

export class ColumnUses extends Context.Service<ColumnUses, ColumnUsesShape>()('socio/metrics/ColumnUses') {}

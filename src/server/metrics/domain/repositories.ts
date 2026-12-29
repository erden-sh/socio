import type { MetricUnit } from '@socio/shared/metrics/units';

/** A metric's own row: who changes it, and how many times it changed. */
export interface StoredMetric {
    name: string;
    ownerUserId: string;
    /** The person an agent or a socio made it for, when one did. */
    createdFor: string | null;
    /** Counts every change: a save, a publish, an archive. */
    revision: number;
    createdAt: number;
    updatedAt: number;
    archivedAt: number | null;
    archivedBy: string | null;
}

/** One save. */
export interface MetricSave {
    definition: unknown;
    /** What it counts, whatever it's called (`formulaKey`). */
    formula: string;
    /** What its figures were in when it was checked. */
    unit: MetricUnit;
    savedBy: string;
    savedAt: number;
    /** The agent or socio it came through (`agent:<grantId>`, `socio:<dotId>`); null for the person's own. */
    savedVia: string | null;
}

/** A version as it reads now: its newest save, and when it was published. */
export interface StoredMetricVersion extends MetricSave {
    version: number;
    /** The metric's revision that save made. */
    revision: number;
    publishedAt: number | null;
    publishedBy: string | null;
    publishedRevision: number | null;
}

/** A metric with its versions, newest first. */
export interface StoredMetricWithVersions extends StoredMetric {
    versions: StoredMetricVersion[];
}

/** A draft version to publish, at the revision its checks read. */
export interface MetricPublish {
    metric: string;
    version: number;
    revision: number;
    formula: string;
    unit: MetricUnit;
}

/** What a check of a definition found in the store; a write that relies on it holds only while it is still so. */
export interface MetricBasis {
    /** The metrics `withFormula` answered for its formula. */
    formula: { key: string; except: string; same: Awaited<ReturnType<MetricRepository['withFormula']>> };
    /** A ratio's parts, at the revisions read. */
    parts: Array<Pick<StoredMetric, 'name' | 'revision'>>;
}

/**
 * Why a unit of work can't go on: the metric changed since it was checked, what
 * its check relied on did (`basis`), or another published metric took its formula. Thrown, never answered, so that a
 * caller's transaction that publishes metrics rolls back whole.
 */
export class MetricMoved extends Error {
    constructor(
        readonly why: 'revision' | 'basis' | 'formula',
        readonly metric: string,
        /** With `formula`: the published metric that has it. */
        readonly other?: string,
    ) {
        super(`The metric "${metric}" can't be changed any more (${why}).`);
    }
}

/** Metrics' storage. Each write is a unit of work, or part of the caller's. */
export interface MetricRepository {
    /** A metric by its exact name, archived or not. */
    get(name: string): Promise<StoredMetricWithVersions | undefined>;
    /** Whether a name is used, in any case. */
    taken(name: string): Promise<boolean>;
    /** The live metrics but `except` whose published version now, or draft, has this formula. */
    withFormula(
        formula: string,
        except: string,
    ): Promise<Array<{ metric: string; version: number; published: boolean }>>;
    /**
     * A new metric with its version 1, a draft. Nothing is written when its
     * name is `taken`, or when `agentDraftLimit` live metrics made for the
     * same person by agents were never published (`draft_limit`). `MetricMoved`
     * when `basis` no longer holds.
     */
    insert(
        metric: Pick<StoredMetric, 'name' | 'ownerUserId' | 'createdFor'>,
        save: MetricSave,
        options?: { basis?: MetricBasis; agentDraftLimit?: number },
    ): Promise<'made' | 'taken' | 'draft_limit'>;
    /**
     * A save of `version`, a new draft when there is none; false when the live
     * metric isn't at `baseRevision`. A published version keeps its formula.
     */
    save(name: string, version: number, save: MetricSave, baseRevision: number): Promise<boolean>;
    /**
     * Every draft published, or `MetricMoved` thrown. One whose unit isn't what
     * it was saved with is saved again by who publishes it: they confirmed this one.
     */
    publish(drafts: readonly MetricPublish[], by: string, at: number): Promise<void>;
    /**
     * Archived, or (`archived: false`) brought back; false when it isn't at
     * `baseRevision` or already is so. `MetricMoved` when what it brings back
     * counts what another published metric does now.
     */
    archive(name: string, archived: boolean, by: string, at: number, baseRevision: number): Promise<boolean>;
}

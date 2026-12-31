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
    /** The last revision its owner may not see: they took it over once its data was deleted, which they may never have read. */
    unseenTo: number | null;
}

/** The ids of the versions a ratio was saved over; null for one that wasn't there. */
export interface MetricParts {
    numerator: string | null;
    denominator: string | null;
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
    /** A ratio's, resolved by the server as it was saved: a pin is a name and a number, which can be used again. */
    parts?: MetricParts | null;
}

/** A version as it reads now: its newest save, and when it was published. */
export interface StoredMetricVersion extends MetricSave {
    version: number;
    /** Its own, never used again; a draft given to another owner gets a new one. Never in an answer nor a definition. */
    id: string | null;
    /** The metric's revision that save made. */
    revision: number;
    publishedAt: number | null;
    publishedBy: string | null;
    publishedRevision: number | null;
    /** The labels of its definition's exclusions: a list leaves out what they exclude by. */
    leavesOut: string[];
}

/** One save's words. */
export type StoredWording = Pick<MetricSave, 'definition' | 'parts' | 'savedBy' | 'savedAt' | 'savedVia'> & {
    label: unknown;
    meaning: unknown;
};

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

/**
 * Why a unit of work can't go on: the metric changed since it was checked, or
 * another published metric took its formula. Thrown, never answered, so that a
 * caller's transaction that publishes metrics rolls back whole.
 */
export class MetricMoved extends Error {
    constructor(
        readonly why: 'revision' | 'formula',
        readonly metric: string,
        /** With `formula`: the published metric that has it. */
        readonly other?: string,
    ) {
        super(`The metric "${metric}" can't be changed any more (${why}).`);
    }
}

/** Metrics' storage. Each write is a unit of work, or part of the caller's. */
export interface MetricRepository {
    /**
     * Everything `work` reads and writes, in one unit of work: what it reads,
     * here or of the data space, can't change before it writes. It awaits
     * nothing but the database.
     */
    together<T>(work: () => Promise<T>): Promise<T>;
    /** A metric by its exact name, archived or not. */
    get(name: string): Promise<StoredMetricWithVersions | undefined>;
    /**
     * Every metric by name, archived or not, for a list: its versions'
     * definitions have only their wording, kind, basis, date and what they read.
     */
    all(): Promise<StoredMetricWithVersions[]>;
    /** A version's saves from revision `from` on, newest first. */
    wordings(name: string, version: number, from: number, limit: number): Promise<StoredWording[]>;
    /** Whether a name is used, in any case. */
    taken(name: string): Promise<boolean>;
    /**
     * The live metrics but `except` whose published version now, or draft, has this formula. A ratio's names
     * its `parts`, which others may be called since: one over other versions doesn't count the same.
     */
    withFormula(
        formula: string,
        except: string,
        parts?: MetricParts | null,
    ): Promise<Array<{ metric: string; version: number; published: boolean }>>;
    /**
     * A new metric with its version 1, a draft. Nothing is written when its
     * name is `taken`, or when `agentDraftLimit` live metrics made for the
     * same person by agents were never published (`draft_limit`).
     */
    insert(
        metric: Pick<StoredMetric, 'name' | 'ownerUserId' | 'createdFor'>,
        save: MetricSave,
        options?: { agentDraftLimit?: number },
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
     * A draft version deleted with its saves, and the metric with it when it
     * was never published: the owner's next one of that name goes on from its
     * revision. Which of the two went; false when it isn't a draft at `baseRevision`.
     */
    discard(name: string, version: number, baseRevision: number): Promise<false | 'version' | 'metric'>;
    /**
     * A metric removed whole, published or not, with its saves and what was recorded
     * of it. The next one of that name goes on from its revision, for its owner, those before
     * them and `by`: a late request of theirs conflicts. False when it isn't at
     * `baseRevision`. The caller has checked that nothing can count it any more.
     */
    remove(name: string, baseRevision: number, by: string): Promise<boolean>;
    /** Whether a version of this id was removed so. */
    lostVersion(versionId: string): Promise<{ datasetId: string | null } | undefined>;
    /**
     * A metric given from one owner to another; false when it is no longer
     * `from`'s. Its draft gets a new id: it may come to mean something else, and
     * what the owner before saved over it meant theirs. `unseen`: the new one doesn't get to see
     * what was saved before.
     */
    handOver(name: string, from: string, to: string, at: number, options?: { unseen?: boolean }): Promise<boolean>;
    /** What a version's saves came through, each once (`savedVia`). */
    savers(name: string, version: number): Promise<Array<string | null>>;
    /** The person's draft ratios saved over the version of this id, by name. */
    draftsUsing(ownerUserId: string, versionId: string): Promise<Array<{ name: string; id: string | null }>>;
    /**
     * Archived, or (`archived: false`) brought back; false when it isn't at
     * `baseRevision` or already is so. `MetricMoved` when what it brings back
     * counts what another published metric does now.
     */
    archive(name: string, archived: boolean, by: string, at: number, baseRevision: number): Promise<boolean>;
    /** The newer versions of parts of their ratios that a person doesn't take now. */
    keptParts(ownerUserId: string): Promise<Array<{ metric: string; part: string; version: number }>>;
    /** Those of one ratio, by part; `null` takes it back. An older version than the one kept changes nothing. */
    keepParts(metric: string, ownerUserId: string, parts: ReadonlyArray<[string, number | null]>): Promise<void>;
}

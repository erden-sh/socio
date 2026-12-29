import type { SpecCell } from '@socio/shared/dataset-query/result';
import type { Figure } from '@socio/shared/metrics/figure';
import type { MetricSampleState } from '@socio/shared/metrics/samples';

/** Which sample: a version's, on a day, whole or by one split. */
export interface SampleKey {
    /** `StoredMetricVersion.id`: a name and a number can mean another version later. */
    versionId: string;
    /** The day whose value it is (`YYYY-MM-DD`), in `timeZone`. */
    day: string;
    /** The field it is split by; empty for the whole figure. */
    split: string;
}

/** A split's group and its figure. `other`: all the values that aren't among its field's choices, together; which and how many isn't kept. */
export type SampleGroup = Figure & { group: SpecCell; other?: true };

interface SampleRead extends SampleKey {
    /** The dataset it was read from: the sample goes when that is purged. */
    datasetId: string;
    takenAt: number;
    timeZone: string;
}

/** A value, whole or by group, or why there is none. */
export type SampleOutcome =
    | { state: 'taken'; figure: Figure; groups: null }
    | { state: 'taken'; figure: null; groups: SampleGroup[] }
    | { state: Exclude<MetricSampleState, 'taken'>; figure: null; groups: null };
export type StoredSample = SampleRead & SampleOutcome;

/**
 * Samples' storage. It knows nothing of who may see them: whoever reads from
 * it for a person has to check that they read `datasetId` now.
 */
export interface SampleRepository {
    /**
     * Keeps a sample; false when that day has its value already, which never
     * changes. A reason why there is none gives way to a value, or to a newer reason.
     */
    record(sample: StoredSample): Promise<boolean>;
    /** Every sample of a day, of whichever version. */
    ofDay(day: string): Promise<StoredSample[]>;
    /** How a version's samples went before a day, whole or by one split, the latest first. */
    statesBefore(of: SampleKey): Promise<MetricSampleState[]>;
    /** The first and the last day a version has a value for, whole or by one split, and the latest night tried; `from`, the first one tried. */
    span(
        of: Pick<SampleKey, 'versionId' | 'split'>,
    ): Promise<{ first?: string; taken?: string; latest?: { from: string; day: string; state: MetricSampleState } }>;
    /** A version's samples, whole or by one split, from one day to another, both included, by day. */
    between(of: Pick<SampleKey, 'versionId' | 'split'>, from: string, to: string): Promise<StoredSample[]>;
}

/** Who was told that versions of their metrics aren't recorded any more, since they can't read them. */
export interface ToldRepository {
    /**
     * Keeps that a person is told of these, which weren't recorded on `day`, and
     * answers which are news to them: those they weren't told of, or that were
     * recorded again since the day they were told of.
     */
    tell(ownerUserId: string, versionIds: readonly string[], day: string): Promise<string[]>;
}

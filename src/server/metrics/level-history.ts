/**
 * What a level was, from its nightly samples: at the end of a range and of each
 * of its steps. It knows nothing of who asks: `Metrics` checks that they read the
 * level's data now, before and after.
 */
import { addDays, bucketsOf, containsDay, type ClosedRange } from '@socio/shared/dataset-query/dates';
import type { DateBucket } from '@socio/shared/dataset-query/spec';
import type { MetricRecording } from '@socio/shared/metrics/api';
import type { Figure } from '@socio/shared/metrics/figure';
import { sampleAtEnd, type SampleNote, type UntriedLevel } from '@socio/shared/metrics/samples';

import type { SampleRepository } from './domain/samples.js';

export type LevelSamples = Pick<SampleRepository, 'between' | 'span'>;

/** A figure, and which sample it is, or why there is none; without a note it is the value now. */
export interface NotedFigure {
    figure: Figure;
    note?: SampleNote;
}

/** A published version, and the dataset it reads. */
export interface LevelVersion {
    versionId: string;
    datasetId: string;
}

/**
 * The level at the end of `range`, and of each step. The step with today in it,
 * and a range that has today, are `now`: it is asked for once, if at all.
 */
export async function levelHistory(
    samples: LevelSamples,
    { versionId, datasetId }: LevelVersion,
    { range, bucket, today }: { range: ClosedRange; bucket?: DateBucket | undefined; today: string },
    now: () => Promise<Figure>,
    /** Asked where no night of it was tried: whether one will be. */
    untriedNow: () => Promise<UntriedLevel | undefined>,
): Promise<{ whole: NotedFigure; steps?: Array<NotedFigure & { from: string }> }> {
    const of = { versionId, split: '' };
    // One of another dataset would be another version's: nothing is ever shown of data nobody checked.
    const kept = (await samples.between(of, range.from, range.to)).filter((s) => s.datasetId === datasetId);
    const { first, latest } = await samples.span(of);
    const untried = latest ? undefined : await untriedNow();
    let live: Promise<Figure> | undefined;
    const at = async (period: ClosedRange): Promise<NotedFigure> => {
        if (containsDay(period, today)) {
            return { figure: await (live ??= now()) };
        }
        if (period.from > today) {
            return { figure: { value: null, why: 'no_dates' } };
        }
        const { sample, note } = sampleAtEnd(kept, period, first, untried);
        return { figure: sample?.figure ?? { value: null, why: 'not_sampled' }, note };
    };
    const whole = await at(range);
    if (!bucket) {
        return { whole };
    }
    const steps: Array<NotedFigure & { from: string }> = [];
    for (const { start, end } of bucketsOf(range, bucket, today)) {
        // A step the range cuts short is the level at the last day asked for.
        const period = { from: start < range.from ? range.from : start, to: end > range.to ? range.to : end };
        steps.push({ from: start, ...(await at(period)) });
    }
    return { whole, steps };
}

/**
 * Since when a level is recorded, and since when it isn't any more, by last
 * night: nothing is said of tonight before it is over.
 */
export async function recordingOf(samples: LevelSamples, versionId: string, today: string): Promise<MetricRecording> {
    const { first, taken, latest } = await samples.span({ versionId, split: '' });
    const yesterday = addDays(today, -1);
    if (!latest || (taken !== undefined && taken >= yesterday)) {
        return first === undefined ? {} : { since: first };
    }
    // The night after the last one kept; the first one tried where none was.
    const from = taken === undefined ? latest.from : addDays(taken, 1);
    if (from > yesterday) {
        return first === undefined ? {} : { since: first };
    }
    const why = taken === undefined || latest.day > taken ? latest.state : 'taken';
    return {
        ...(first === undefined ? {} : { since: first }),
        stopped: { since: from, ...(why === 'taken' ? {} : { why }) },
    };
}

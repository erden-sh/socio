/**
 * A level in a block with dates: its past from its nightly samples, today's
 * figure from its table (`levelResult`). The samples come through `kept`, which
 * checks that the viewer reads the level's data now, as a query of it would.
 *
 * A block that asks for a level only as it is now, in one figure or by its
 * splits, runs as any other: nothing here has a part in it.
 */
import { DASHBOARD_RUN_CODES } from '@socio/shared/dashboards/api';
import { levelResult, needsLive, withOthersTogether, type LevelAsked } from '@socio/shared/dashboards/level-results';
import type { MetricPlan, MetricRead } from '@socio/shared/dashboards/metric-expand';
import type { ReadResult } from '@socio/shared/dashboards/metric-merge';
import { containsDay, todayIn, windowLabel, windowRange, type ClosedRange } from '@socio/shared/dataset-query/dates';
import type { SpecCell, SpecResult } from '@socio/shared/dataset-query/result';
import type { QueryMeasure, QueryWindow } from '@socio/shared/dataset-query/spec';

import type { DataReader } from '../dataspace/contract.js';
import type { MetricUse, MetricUsesShape } from '../metrics/contract.js';

import type { NotRun } from './metric-reads.js';

export type LevelSource = Pick<MetricUsesShape, 'kept'>;
/** A block's dates, its parameters filled in, in its own zone. */
export interface BlockDates {
    window: QueryWindow;
    timeZone: string;
    /** As `ResolvedQuery`'s. */
    asOf?: { window: QueryWindow; today: string };
}
type Answer = { status: 'ok'; result: ReadResult } | NotRun;

/** What is asked of every level of a block; `choices`, told by the first of them that is split. */
export interface LevelBlock extends Omit<LevelAsked, 'splits'> {
    choices?: (value: SpecCell) => boolean;
}

/**
 * What a block asks of its levels' past; undefined when it asks only for what they
 * are now, unless that isn't what is wanted of them (`onlyPast`).
 */
export function levelBlock(
    plan: MetricPlan,
    { window, timeZone }: BlockDates,
    recordedZone: string,
    at: number,
    onlyPast = false,
): LevelBlock | undefined {
    if (!plan.dated) {
        return undefined;
    }
    const shown = { timeZone, today: todayIn(timeZone, at) };
    const range = windowRange(window, shown.today);
    const day = todayIn(recordedZone, at);
    // For some hours the two zones aren't on the same day. Dates that end today in the block's own are still "now".
    const today = containsDay(range, shown.today) && !containsDay(range, day) ? shown.today : day;
    return onlyPast || plan.bucket || plan.compare || !containsDay(range, today)
        ? {
              range,
              today,
              recordedZone,
              shown,
              label: windowLabel(window),
              at,
              ...(plan.bucket ? { bucket: plan.bucket } : {}),
          }
        : undefined;
}

/**
 * One level of a block over its dates, or over the earlier ones it is compared with
 * (`earlier`). `now` reads its table; without it, the dates with today in them are
 * empty like any that no sample says.
 */
export async function readLevel(
    source: LevelSource,
    who: string | DataReader,
    plan: MetricPlan,
    { read, use }: { read: MetricRead; use: MetricUse },
    block: LevelBlock,
    earlier: ClosedRange | undefined,
    now: (() => Promise<{ status: 'ok'; result: SpecResult } | NotRun>) | undefined,
): Promise<Answer> {
    const { choices: _, ...asked } = { ...block, range: earlier ?? block.range };
    const { splits } = plan;
    let kept;
    try {
        kept = await source.kept(who, { use, range: asked.range, splits });
    } catch {
        return { status: 'error', code: DASHBOARD_RUN_CODES.queryFailed };
    }
    if (!kept) {
        return { status: 'no_access', source: read.query.source };
    }
    const { isChoice, columns, whole, split } = kept;
    block.choices ??= isChoice;
    let live: ReadResult | undefined;
    if (now && needsLive(asked)) {
        const answer = await now();
        if (answer.status !== 'ok') {
            return answer;
        }
        live = isChoice
            ? withOthersTogether(answer.result, read.query.measures as QueryMeasure[], splits[0]!, isChoice)
            : answer.result;
    }
    const never = plan.dated?.filtered ? 'filtered' : splits.length > 1 ? 'several_splits' : kept.never;
    return {
        status: 'ok',
        result: levelResult(
            { ...asked, splits: live ? live.columns.filter(({ role }) => role !== 'measure') : columns },
            {
                whole,
                ...(split ? { split } : {}),
                ...(never ? { never } : {}),
                ...(live ? { live } : {}),
            },
        ),
    };
}

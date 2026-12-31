/**
 * Which of a dashboard's metrics aren't recorded each night any more, as the
 * web and the phone say it above the figures: since when, why, and whether
 * those figures are up to date all the same.
 */
import { dateTimeFormat } from '../locale.js';

import type { DashboardNotes, DashboardResponse } from './api.js';
import type { ShownRun } from './kept.js';

type Unrecorded = NonNullable<DashboardNotes['unrecorded']>[number];

/** The keys of `dashboards:unrecorded.why`. */
export type UnrecordedReason = 'owner-left' | 'owner-no-access' | 'unit-changed' | 'timed-out' | 'failed';
const REASONS: Partial<Record<NonNullable<Unrecorded['why']>, UnrecordedReason>> = {
    owner_left: 'owner-left',
    owner_no_access: 'owner-no-access',
    unit_changed: 'unit-changed',
    timed_out: 'timed-out',
    too_slow: 'timed-out',
    failed: 'failed',
};

/** Those that stopped on one day for one reason, by their labels. */
export interface UnrecordedLine {
    metrics: string[];
    day: string;
    reason?: UnrecordedReason;
}

/** The metrics to say it of. A server from before `notes` says it in `metrics`, without the blocks that use each. */
export function unrecordedOf({
    notes,
    metrics,
}: Pick<DashboardResponse['dashboard'], 'metrics' | 'notes'>): Unrecorded[] {
    if (notes || !metrics?.unrecorded) {
        return notes?.unrecorded ?? [];
    }
    const { names, blocks, details } = metrics;
    return metrics.unrecorded.map(({ metric, ...told }) => {
        const uses = (name: string) => {
            const info = names[name];
            return (
                name === metric || (!!info && 'parts' in info && !!info.parts?.some((part) => part.metric === metric))
            );
        };
        return {
            ...told,
            // One only in the rows a block opens to isn't in the block's own answer.
            blocks: Object.keys(blocks).filter((block) =>
                blocks[block]!.some((name) => uses(name) && !details?.[block]?.includes(name)),
            ),
        };
    });
}

/**
 * What is said of them: `read` when the figures beside it are up to date, which is where they could be read and
 * none is a past one from that history. `run`: what is shown; none while any of it is from before a refresh.
 */
export function unrecordedNote(unrecorded: readonly Unrecorded[], run: ShownRun | undefined) {
    const past = Object.values(run?.blocks ?? {}).some((one) => one.status === 'ok' && one.result.sampled);
    const isRead = ({ blocks }: Unrecorded) => {
        const answers = blocks.flatMap((block) => run?.blocks[block] ?? []);
        return answers.length > 0 && answers.every(({ status }) => status === 'ok');
    };
    const lines = new Map<string, UnrecordedLine>();
    for (const { label, since, why } of unrecorded) {
        const reason = why && REASONS[why];
        const key = `${since} ${reason ?? ''}`;
        const day = dateTimeFormat({
            month: 'long',
            day: 'numeric',
            ...(since.startsWith(String(new Date().getFullYear())) ? {} : { year: 'numeric' }),
            timeZone: 'UTC',
        }).format(Date.parse(since));
        const line = lines.get(key) ?? { metrics: [], day, ...(reason ? { reason } : {}) };
        line.metrics.push(label);
        lines.set(key, line);
    }
    return { count: unrecorded.length, read: !past && unrecorded.every(isRead), lines: [...lines.values()] };
}

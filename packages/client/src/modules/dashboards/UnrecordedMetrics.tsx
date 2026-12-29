import { useId, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { DashboardMetricsInfo } from '@socio/shared/dashboards/api';
import type { ReadDefinition } from '@socio/shared/dashboards/definition';
import { keptSince, type ShownRun } from '@socio/shared/dashboards/kept';
import { dateTimeFormat } from '@socio/shared/locale';
import type { UnrecordedMetric } from '@socio/shared/metrics/api';

import { Button } from '@/components/ui/button';

/** The lines shown without asking: more would push the figures down for people who see them every day. */
const LINES = 2;

/**
 * Whether every block that shows a metric, or a ratio that divides it, got its
 * figures in this run: one that keeps those of an earlier run didn't.
 */
function isRead(
    metric: string,
    { names, blocks }: DashboardMetricsInfo,
    def: ReadDefinition,
    run: ShownRun | undefined,
) {
    const shows = (name: string) => {
        const info = names[name];
        return name === metric || (!!info && 'parts' in info && !!info.parts?.some((part) => part.metric === metric));
    };
    const answers = Object.entries(blocks).flatMap(([block, shown]) => {
        const mine = shown.filter(shows);
        const answer = mine.length ? run?.blocks[block] : undefined;
        const drawn = def.blocks[block];
        // A metric only in the rows a table opens to isn't in the table's own answer: nothing has read it yet.
        const has = (name: string) =>
            answer?.status === 'ok' && answer.result.columns.some((column) => column.name === name);
        return answer ? [mine.every(has) && !(drawn && keptSince(block, drawn, run))] : [];
    });
    return answers.length > 0 && answers.every(Boolean);
}

/**
 * Which of a dashboard's metrics aren't recorded each night any more, since when
 * and why. The figures beside it are read as they are now, so it says first that
 * they are up to date, where they could be read. `run`: what the page shows.
 */
export function UnrecordedMetrics({
    unrecorded,
    info,
    def,
    run,
}: {
    unrecorded: readonly [UnrecordedMetric, ...UnrecordedMetric[]];
    info: DashboardMetricsInfo;
    def: ReadDefinition;
    run: ShownRun | undefined;
}) {
    const { t } = useTranslation(['dashboards']);
    const [open, setOpen] = useState(false);
    const list = useId();
    const read = unrecorded.every(({ metric }) => isRead(metric, info, def, run));
    const dayOf = ({ since }: UnrecordedMetric) =>
        dateTimeFormat({
            month: 'long',
            day: 'numeric',
            ...(since.startsWith(String(new Date().getFullYear())) ? {} : { year: 'numeric' }),
            timeZone: 'UTC',
        }).format(Date.parse(since));
    const reasonOf = ({ why }: UnrecordedMetric) => {
        switch (why) {
            case 'owner_left':
                return t('dashboards:unrecorded.why.owner-left');
            case 'owner_no_access':
                return t('dashboards:unrecorded.why.owner-no-access');
            case 'unit_changed':
                return t('dashboards:unrecorded.why.unit-changed');
            case 'timed_out':
            case 'too_slow':
                return t('dashboards:unrecorded.why.timed-out');
            case 'failed':
                return t('dashboards:unrecorded.why.failed');
            default:
                return undefined;
        }
    };
    const box = 'mb-4 rounded-md border bg-muted/50 px-3 py-2 text-sm';
    const [first] = unrecorded;
    if (unrecorded.length === 1) {
        const [reason, values] = [reasonOf(first), { metric: first.label, day: dayOf(first) }];
        return (
            <p data-slot="dashboard-unrecorded" className={box}>
                {read
                    ? reason
                        ? t('dashboards:unrecorded.one.read-why', { ...values, reason })
                        : t('dashboards:unrecorded.one.read', values)
                    : reason
                      ? t('dashboards:unrecorded.one.stopped-why', { ...values, reason })
                      : t('dashboards:unrecorded.one.stopped', values)}
            </p>
        );
    }
    // Those that stopped together, on one line.
    const together = new Map<string, UnrecordedMetric[]>();
    for (const metric of unrecorded) {
        const key = `${metric.since} ${reasonOf(metric) ?? ''}`;
        together.set(key, [...(together.get(key) ?? []), metric]);
    }
    const folds = together.size > LINES;
    const count = unrecorded.length;
    return (
        <div data-slot="dashboard-unrecorded" className={box}>
            <p>
                {read
                    ? t('dashboards:unrecorded.several.read', { count })
                    : t('dashboards:unrecorded.several.stopped', { count })}{' '}
                {folds && (
                    <Button
                        variant="link"
                        className="h-auto p-0"
                        aria-expanded={open}
                        aria-controls={list}
                        onClick={() => setOpen(!open)}
                    >
                        {open ? t('dashboards:unrecorded.hide') : t('dashboards:unrecorded.show')}
                    </Button>
                )}
            </p>
            <ul id={list} hidden={folds && !open} className="mt-1 list-disc space-y-1 pl-5">
                {[...together].map(([key, some]) => {
                    const values = { metrics: some.map(({ label }) => label), day: dayOf(some[0]!) };
                    const reason = reasonOf(some[0]!);
                    return (
                        <li key={key}>
                            {reason
                                ? t('dashboards:unrecorded.line-why', { ...values, reason })
                                : t('dashboards:unrecorded.line', values)}
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

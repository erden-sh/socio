import { useEffect, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import { formatFigure } from '@socio/shared/dashboards/blocks';
import { unitColumn } from '@socio/shared/dashboards/explain-lines';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import { METRIC_ROUTE_CODES, type MetricResponse } from '@socio/shared/metrics/api';
import type { PartsComparison, PartsWay } from '@socio/shared/metrics/compare-parts';

import { useErrorText } from '../../i18n/error-text';
import { ApiError } from '../../lib/api';

import { metricPath } from './DashboardsNav';
import { useProblemLine } from './problem-line';
import { send } from './send';

import { Button } from '@/components/ui/button';

/** What is wrong, a line each; the sentences name the metric a problem is of, and each is of the ratio. */
export function Problems({
    heading,
    problems,
    label,
}: {
    heading: string;
    problems: readonly SpecProblem[];
    label: string;
}) {
    const line = useProblemLine();
    const lines = problems.map((problem) => line({ ...problem, params: { ...problem.params, label } }));
    return lines.length === 0 ? null : (
        <div className="grid gap-1">
            <p>{heading}</p>
            <ul className="grid list-disc gap-1 pl-5">
                {[...new Set(lines)].map((words) => (
                    <li key={words}>{words}</li>
                ))}
            </ul>
        </div>
    );
}

/** Refused for what is so now, and not for a slow line or a busy server: what the page shows isn't so any more. */
export const isOver = (failure: unknown) =>
    failure instanceof ApiError &&
    [403, 404, 409].includes(failure.status) &&
    failure.code !== METRIC_ROUTE_CODES.checkAgain;

/** A choice of parts as one text, so that what is said of it is said of no other. */
const keyOf = (parts: Iterable<string>) => JSON.stringify([...parts].sort());

/**
 * One step that publishes a ratio over the newer parts a person ticks, as they compared them. A part no way with it
 * can be published can't be ticked. It goes with the comparison they decide by (`of`): where that isn't so
 * any more, nothing is published.
 */
export function usePublishParts(
    path: string,
    comparison: PartsComparison | null | undefined,
    ticked: ReadonlySet<string>,
    {
        showing,
        begin,
        over,
        reload,
    }: {
        /** Its signal ends when the page shows something else, or is left. */
        showing: RefObject<AbortController | undefined>;
        /** They pressed the button. */
        begin: () => void;
        /** What they compared isn't so any more. */
        over: () => Promise<void>;
        reload: () => Promise<void>;
    },
) {
    const { t } = useTranslation(['dashboards.newer']);
    const errorText = useErrorText(['metrics', 'dataspace']);
    const [busy, setBusy] = useState(false);
    /** Why the choice `of` these parts wasn't published. */
    const [refusal, setRefusal] = useState<{ of: string; problems: SpecProblem[] }>();
    const alert = useRef<HTMLDivElement>(null);
    const chosen = keyOf(ticked);
    const refused = refusal?.of === chosen ? refusal : undefined;
    /** The choice by now, for an answer that comes later than a render. */
    const latest = useRef(chosen);
    useEffect(() => {
        latest.current = chosen;
        // Gone for good: a choice made again is tried again.
        setRefusal((was) => (was?.of === chosen ? was : undefined));
    }, [chosen]);
    useEffect(() => {
        if (refused) {
            alert.current?.focus();
        }
    }, [refused]);
    if (!comparison) {
        return { busy, canTake: () => false, draft: null, bar: null };
    }
    const { label, version, draftVersion, parts, periods, ways, unsteady } = comparison;
    const way = ticked.size ? ways.find(({ take }) => keyOf(take) === chosen) : undefined;
    /** What is chosen, and what that does to last month: the cards are far above the button on a phone. */
    const choice = () => {
        const version = (part: (typeof parts)[number], is: number) =>
            t('dashboards.newer:changed.part-of', { version: is, label: part.label });
        const taken = parts.filter(({ metric }) => ticked.has(metric)).map((part) => version(part, part.newer));
        const month = periods.findIndex(({ period }) => period === 'previous_month');
        const figureOf = ({ figures, unit }: PartsWay) => {
            const figure = figures?.[month];
            return unit && figure && 'value' in figure && figure.value !== null
                ? formatFigure(figure.value, unitColumn(unit))
                : undefined;
        };
        const [from, to] = [ways[0]!, way!].map(figureOf);
        return [
            t('dashboards.newer:parts.chosen', { parts: taken }),
            ...parts
                .filter(({ metric }) => !ticked.has(metric))
                .map((part) => t('dashboards.newer:parts.stays', { label: part.label, version: part.version })),
            ...(from !== undefined && to !== undefined && from !== to && !unsteady
                ? [t('dashboards.newer:parts.last-month', { from, to })]
                : []),
        ].join(' ');
    };
    const publish = async () => {
        const { signal } = showing.current!;
        begin();
        setBusy(true);
        setRefusal(undefined);
        const take = Object.fromEntries(
            parts.flatMap(({ metric, newer }) => (ticked.has(metric) ? [[metric, newer] as const] : [])),
        );
        const answer = await send<MetricResponse>(`${path}/publish`, 'POST', {
            ...{ of: comparison.of, take },
        });
        setBusy(false);
        if (answer.ok) {
            toast.success(t('dashboards.newer:parts.published', { label, version: answer.data.metric.version }));
            if (!showing.current!.signal.aborted) {
                await reload();
            }
            return;
        }
        const failed = t('dashboards.newer:parts.publish-error', { label, version: version + 1 });
        if (signal.aborted) {
            // They may be on another page by now, which says nothing of what this was.
            toast.error(failed);
            return;
        }
        const { problems, error } = answer;
        if (isOver(error)) {
            await over();
        } else if (latest.current === chosen && problems) {
            setRefusal({ of: chosen, problems });
        } else {
            // Its reasons, if any, are of what they had chosen then.
            toast.error(errorText(error, failed));
        }
    };
    const can = (metric: string) => ways.some(({ take, problems }) => take.includes(metric) && !problems.length);
    const any = draftVersion === undefined && parts.some(({ metric }) => can(metric));
    return {
        busy,
        /** Whether the ratio can be published with this part, alone or with the other. */
        canTake: (metric: string) => draftVersion === undefined && can(metric),
        /** Why nothing can be published, above all else. */
        draft: draftVersion !== undefined && (
            <p className="rounded-2xl border bg-card p-5">
                {t('dashboards.newer:parts.draft', { label, version: draftVersion })}{' '}
                <Link to={metricPath(comparison.metric)} className="font-medium underline underline-offset-4">
                    {t('dashboards.newer:parts.draft-first')}
                </Link>
            </p>
        ),
        /** The button, with what it does and why it can't or didn't. */
        bar: any && (
            <div className="grid justify-items-start gap-3">
                {refused && (
                    <div ref={alert} tabIndex={-1} role="alert" className="outline-none">
                        <Problems
                            heading={t('dashboards.newer:parts.refused')}
                            problems={refused.problems}
                            label={label}
                        />
                    </div>
                )}
                {way && <Problems heading={t('dashboards.newer:parts.cant')} problems={way.problems} label={label} />}
                <div className="grid gap-1">
                    <p role="status">{way ? choice() : t('dashboards.newer:parts.choose')}</p>
                    <p className="text-muted-foreground">{t('dashboards.newer:parts.dashboards')}</p>
                </div>
                <Button
                    className="max-[700px]:min-h-11 max-[700px]:w-full"
                    disabled={busy || !way || way.problems.length > 0}
                    onClick={() => void publish()}
                >
                    {t('dashboards.newer:parts.publish', { label, version: version + 1 })}
                </Button>
            </div>
        ),
    };
}

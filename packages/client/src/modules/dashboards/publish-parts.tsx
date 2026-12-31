import { useEffect, useRef, useState, type RefObject } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import { METRIC_ROUTE_CODES, type MetricResponse } from '@socio/shared/metrics/api';
import type { PartsComparison } from '@socio/shared/metrics/compare-parts';

import { useErrorText } from '../../i18n/error-text';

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

/** A choice of parts as one text, so that what is said of it is said of no other. */
const keyOf = (parts: Iterable<string>) => JSON.stringify([...parts].sort());

/**
 * One step that publishes a ratio over the newer parts a person ticks, as they compared them. A part no way with it
 * can be published can't be ticked. When something isn't what they looked at any more, nothing is
 * published, and `reload` shows it as it is.
 */
export function usePublishParts(
    path: string,
    comparison: PartsComparison | null | undefined,
    ticked: ReadonlySet<string>,
    /** Its signal ends when the page shows something else, or is left. */
    showing: RefObject<AbortController | undefined>,
    reload: () => Promise<void>,
) {
    const { t } = useTranslation(['dashboards.newer']);
    const errorText = useErrorText(['metrics', 'dataspace']);
    const [busy, setBusy] = useState(false);
    /** Why the choice `of` these parts wasn't published. */
    const [refusal, setRefusal] = useState<{ of: string; problems?: SpecProblem[]; refreshed?: true }>();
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
    const refreshed = refused?.refreshed && (
        <div ref={alert} tabIndex={-1} role="alert" className="outline-none">
            <p>{t('dashboards.newer:parts.refreshed')}</p>
        </div>
    );
    if (!comparison) {
        return { ...{ busy, refreshed }, canTake: () => false, draft: null, bar: null };
    }
    const { label, version, draftVersion, parts, ways } = comparison;
    const way = ticked.size ? ways.find(({ take }) => keyOf(take) === chosen) : undefined;
    const publish = async () => {
        const { signal } = showing.current!;
        setBusy(true);
        setRefusal(undefined);
        const take = Object.fromEntries(
            parts.flatMap(({ metric, newer }) => (ticked.has(metric) ? [[metric, newer] as const] : [])),
        );
        const answer = await send<MetricResponse>(`${path}/publish`, 'POST', { version, take });
        setBusy(false);
        if (answer.ok) {
            toast.success(t('dashboards.newer:parts.published', { label, version: answer.data.metric.version }));
            if (!showing.current!.signal.aborted) {
                await reload();
            }
            return;
        }
        const { problems, error } = answer;
        const code = 'code' in error ? error.code : undefined;
        if (!signal.aborted && (code === METRIC_ROUTE_CODES.conflict || code === METRIC_ROUTE_CODES.draftExists)) {
            setRefusal({ of: keyOf([]), refreshed: true });
            await reload();
        } else if (!signal.aborted && latest.current === chosen && problems) {
            setRefusal({ of: chosen, problems });
        } else {
            // Its reasons, if any, are of what they had chosen then.
            toast.error(errorText(error, t('dashboards.newer:parts.publish-error')));
        }
    };
    const can = (metric: string) => ways.some(({ take, problems }) => take.includes(metric) && !problems.length);
    const any = draftVersion === undefined && parts.some(({ metric }) => can(metric));
    return {
        ...{ busy, refreshed },
        /** Whether the ratio can be published with this part, alone or with the other. */
        canTake: (metric: string) => draftVersion === undefined && can(metric),
        /** Why nothing can be published, above all else. */
        draft: draftVersion !== undefined && (
            <p className="rounded-2xl border bg-card p-5">
                {t('dashboards.newer:parts.draft', { label, version: draftVersion })}
            </p>
        ),
        /** The button, with what it does and why it can't or didn't. */
        bar: any && (
            <div className="grid justify-items-start gap-3">
                {refused?.problems && (
                    <div ref={alert} tabIndex={-1} role="alert" className="outline-none">
                        <Problems
                            heading={t('dashboards.newer:parts.not-published')}
                            problems={refused.problems}
                            label={label}
                        />
                    </div>
                )}
                {way && <Problems heading={t('dashboards.newer:parts.cant')} problems={way.problems} label={label} />}
                <p className="text-muted-foreground">
                    {!way && `${t('dashboards.newer:parts.choose')} `}
                    {t('dashboards.newer:parts.dashboards')}
                </p>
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

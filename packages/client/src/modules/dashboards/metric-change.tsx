import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import type { MetricDiscarded, MetricGone, MetricRemoved, MetricResponse } from '@socio/shared/metrics/api';

import { useErrorText } from '../../i18n/error-text';
import { ApiError } from '../../lib/api';

import { send } from './send';
import { Problems } from './ShowMetric';

type Refusal = { error: unknown; problems?: readonly SpecProblem[] };
export type MetricChange = 'archive' | 'restore' | 'take-over' | 'publish' | 'discard' | 'remove';
export type MetricChanged = MetricResponse | MetricGone | MetricDiscarded | MetricRemoved;

/**
 * Changes one metric, and says how it went: on the page, or in a message to who
 * left it meanwhile. `onStale` is for a refusal that says it isn't what the page shows.
 */
export function useMetricChange(metric: string, label: string, onStale: () => void) {
    const { t } = useTranslation(['dashboards.metrics']);
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<Refusal>();
    /** Whether the page is still open. */
    const here = useRef(true);
    useEffect(() => {
        here.current = true;
        return () => {
            here.current = false;
        };
    }, []);
    /** `body`: what the person decided by. `done` is called only while the page is open. */
    const change = async (what: MetricChange, body: object | undefined, done: (answer: MetricChanged) => void) => {
        setBusy(true);
        setRefused(undefined);
        const answer = await send<MetricChanged>(`/metrics/${encodeURIComponent(metric)}/${what}`, 'POST', body);
        if (answer.ok) {
            toast.success(t(`dashboards.metrics:done.${what}`, { label }));
            if ('discarded' in answer.data && answer.data.usedBy.length) {
                toast.message(t('dashboards.metrics:discard.metrics', { names: answer.data.usedBy }));
            }
        } else if (!here.current) {
            toast.error(t(`dashboards.metrics:failed.${what}`, { label }));
        }
        if (!here.current) {
            return;
        }
        setBusy(false);
        if (answer.ok) {
            done(answer.data);
            return;
        }
        const { error, problems } = answer;
        // The server names the other metric a problem is with; this one is the page's to name.
        const named = problems?.map((problem) => ({ ...problem, params: { label, ...problem.params } }));
        setRefused({ error, ...(named ? { problems: named } : {}) });
        if (error instanceof ApiError && [409, 404, 403].includes(error.status)) {
            onStale();
        }
    };
    return { busy, refused, change };
}

/** Why a change wasn't made. */
export function Refused({ refused }: { refused: Refusal | undefined }) {
    const { t } = useTranslation(['dashboards.metrics']);
    const errorText = useErrorText(['metrics']);
    return (
        refused && (
            <div role="alert" className="grid gap-1 text-sm text-destructive">
                <p>
                    {refused.problems?.length
                        ? t('dashboards.metrics:not-changed')
                        : errorText(refused.error, t('dashboards.metrics:error'))}
                </p>
                {!!refused.problems?.length && <Problems problems={refused.problems} />}
            </div>
        )
    );
}

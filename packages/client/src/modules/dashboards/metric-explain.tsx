import { useCallback, useState, type ReactNode } from 'react';

import type { ExplainAsked } from '@socio/plugin-ui/blocks';
import { aloneVersion } from '@socio/shared/dashboards/explain';
import { ALONE_BLOCK } from '@socio/shared/dashboards/metric-block';
import type { MetricUnit } from '@socio/shared/metrics/units';

import { ExplainPanel } from './ExplainPanel';

import { Button } from '@/components/ui/button';

const none = () => undefined;

/**
 * "How it's worked out" on a metric's own page: the panel dashboards have, over
 * the figure of one version. `panel` goes where it stays while the figure is read again.
 */
export function useMetricExplain({
    metric: { metric, version, revision, label, meaning, unit, ownerUserId },
    draft = false,
    shown,
    at,
    onStale,
    onRefused,
}: {
    metric: {
        metric: string;
        version: number;
        /** For its owner. */
        revision?: number | undefined;
        label: string;
        meaning: string;
        unit?: MetricUnit | undefined;
        ownerUserId: string;
    };
    /** That version is a draft. */
    draft?: boolean;
    /** The figure on the page. */
    shown: number | null | undefined;
    /** When it was read. */
    at?: number | undefined;
    /** It was saved again since. */
    onStale: () => void;
    onRefused: (failure: unknown) => unknown;
}): { link: (text: string) => ReactNode; panel: ReactNode } {
    const [asked, setAsked] = useState<ExplainAsked>();
    const close = useCallback(() => setAsked(undefined), []);
    return {
        link: (text) => (
            <Button
                variant="link"
                className="h-auto justify-self-start p-0 text-sm max-[700px]:min-h-11"
                onClick={(event) => setAsked({ block: ALONE_BLOCK, metrics: [metric], from: event.currentTarget })}
            >
                {text}
            </Button>
        ),
        panel: (
            <ExplainPanel
                on={{ metric, version, draft }}
                asked={asked}
                info={{
                    names: {
                        [metric]: { version, label, meaning, ownerUserId, reads: true, ...(unit ? { unit } : {}) },
                    },
                    blocks: { [ALONE_BLOCK]: [metric] },
                }}
                version={aloneVersion({ version, revision })}
                params={{}}
                waiting={false}
                shown={() => shown}
                readAt={() => at}
                onChanged={none}
                onNewer={onStale}
                onRefused={onRefused}
                onClose={close}
            />
        ),
    };
}

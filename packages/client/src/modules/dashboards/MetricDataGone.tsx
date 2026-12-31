import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import type { MetricDataGone as Gone, MetricGone, MetricsDataGone } from '@socio/shared/metrics/api';

import { api } from '../../lib/api';
import { useShell } from '../../shell/shell-context';
import { usePeopleNames } from '../dataspace/views/people';

import { metricPath, METRICS_PATH } from './DashboardsNav';
import { Refused, useMetricChange } from './metric-change';
import { type MetricUses, MetricUsesList } from './MetricUses';

import { ConfirmDelete } from '@/components/confirm-delete';
import { Button } from '@/components/ui/button';

/** What it was called, which only an owner who saved it themselves is told; else its name. */
export function goneLabel({ metric, definition }: Gone): string {
    const label = definition && typeof definition === 'object' && 'label' in definition ? definition.label : undefined;
    return typeof label === 'string' && label ? label : metric;
}

/**
 * A metric whose data was deleted, for its owner and admins: what is left to do
 * is archive it, and then remove it for good. Every press names what is shown.
 * Taking it over isn't offered: that is for giving it other data, which the web can't yet.
 */
export function MetricDataGone({
    gone,
    uses,
    onChanged,
    onStale,
}: {
    gone: Gone;
    uses: MetricUses;
    onChanged: (answer: MetricGone) => void;
    onStale: () => void;
}) {
    const { t } = useTranslation(['dashboards.metrics']);
    const navigate = useNavigate();
    const label = goneLabel(gone);
    const { busy, refused, change } = useMetricChange(gone.metric, label, onStale);
    const [asking, setAsking] = useState<Gone>();
    const asked = asking === gone;
    const unpublished = gone.status === 'draft';
    const what = gone.canRemove ? 'remove' : 'archive';
    const press = async () => {
        const { revision: baseRevision, id } = gone;
        await change(what, { baseRevision, ...(id === undefined ? {} : { id }) }, (answer) => {
            if ('dataGone' in answer) {
                onChanged(answer);
            } else if ('removed' in answer) {
                void navigate(METRICS_PATH);
            } else {
                onStale();
            }
        });
        setAsking(undefined);
    };
    return (
        <div className="grid gap-5 [overflow-wrap:anywhere]">
            <Refused refused={refused} />
            <section
                data-slot="metric-gone"
                className="grid justify-items-start gap-2 rounded-xl border bg-muted/50 px-4 py-3 text-sm"
            >
                <h2 className="font-semibold">{t('dashboards.metrics:gone.title')}</h2>
                <p>{t('dashboards.metrics:gone.line')}</p>
                {!unpublished && (
                    <p>{gone.onDashboards ? t('dashboards.metrics:gone.used') : t('dashboards.metrics:gone.unused')}</p>
                )}
                <p>
                    {gone.archivedAt !== undefined
                        ? t('dashboards.metrics:gone.archived')
                        : unpublished
                          ? t('dashboards.metrics:gone.draft')
                          : t('dashboards.metrics:gone.in-use')}
                </p>
                <Button
                    variant="outline"
                    className="max-[700px]:min-h-11"
                    disabled={busy}
                    onClick={() => setAsking(gone)}
                >
                    {what === 'remove' ? t('dashboards.metrics:remove.open') : t('dashboards.metrics:archive.open')}
                </Button>
            </section>
            <MetricUsesList uses={uses} version={gone.version} noHidden />
            {asked && what === 'archive' && (
                <ConfirmDelete
                    slot="metric-archive"
                    variant="default"
                    title={t('dashboards.metrics:archive.title', { label })}
                    action={t('dashboards.metrics:archive.action')}
                    onClose={() => setAsking(undefined)}
                    onConfirm={press}
                >
                    {t('dashboards.metrics:gone.archive')}
                </ConfirmDelete>
            )}
            {asked && what === 'remove' && (
                <ConfirmDelete
                    slot="metric-remove"
                    title={t('dashboards.metrics:remove.title', { label })}
                    action={t('dashboards.metrics:remove.action')}
                    onClose={() => setAsking(undefined)}
                    onConfirm={press}
                >
                    {t('dashboards.metrics:remove.line')}
                    {gone.onDashboards && ` ${t('dashboards.metrics:remove.dashboards')}`}
                </ConfirmDelete>
            )}
        </div>
    );
}

export interface MetricsGone {
    /** Those that fit the list shown and what was typed; absent until they are known. */
    shown?: Gone[];
    failed: boolean;
    retry: () => void;
}

/** The metrics whose data was deleted, which the list of metrics doesn't have: for their owner and admins. */
export function useMetricsGone(archived: boolean, typed: string): MetricsGone {
    const [read, setRead] = useState<Gone[] | 'failed'>();
    const [tries, setTries] = useState(0);
    useEffect(() => {
        const ended = new AbortController();
        api<MetricsDataGone>('/metrics/data-gone', 'GET', undefined, ended.signal).then(
            ({ metrics }) => !ended.signal.aborted && setRead(metrics),
            () => !ended.signal.aborted && setRead('failed'),
        );
        return () => ended.abort();
    }, [tries]);
    // By name, as their words aren't told. It has no spaces: "net sales" finds net_sales.
    const asked = typed.trim().toLowerCase().replace(/\s+/g, '_');
    const fits = (one: Gone) => (one.archivedAt !== undefined) === archived && one.metric.includes(asked);
    return {
        ...(Array.isArray(read) ? { shown: read.filter(fits) } : {}),
        failed: read === 'failed',
        retry: () => {
            setRead(undefined);
            setTries((n) => n + 1);
        },
    };
}

/** Those, by name, under the list. */
export function MetricsGoneList({ gone: { shown = [], failed, retry } }: { gone: MetricsGone }) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards']);
    const me = useShell().workspace.user.id;
    const names = usePeopleNames([...new Set(shown.map((one) => one.ownerUserId).filter((id) => id !== me))], {});
    if (failed) {
        return (
            <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
                <p>{t('dashboards.metrics:gone.error')}</p>
                <Button variant="outline" size="sm" className="max-[700px]:min-h-11" onClick={retry}>
                    {t('dashboards:page.retry')}
                </Button>
            </div>
        );
    }
    if (!shown.length) {
        return null;
    }
    return (
        <section aria-labelledby="metrics-gone" data-slot="metrics-gone" className="grid gap-1">
            <h2 id="metrics-gone" className="text-sm font-semibold">
                {t('dashboards.metrics:gone.list')}
            </h2>
            <ul className="divide-y">
                {shown.map(({ metric, ownerUserId }) => {
                    const owner = names[ownerUserId]?.name;
                    return (
                        <li key={metric}>
                            <Link
                                to={metricPath(metric)}
                                className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm outline-none [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <span className="font-medium">{metric}</span>
                                <span className="text-muted-foreground">
                                    {ownerUserId === me
                                        ? t('dashboards.metrics:owner.you')
                                        : owner && t('dashboards.metrics:owner.name', { name: owner })}
                                </span>
                            </Link>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

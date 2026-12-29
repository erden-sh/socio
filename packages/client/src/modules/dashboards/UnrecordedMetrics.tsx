import { useTranslation } from '@socio/i18n/react';
import { dateTimeFormat } from '@socio/shared/locale';
import type { UnrecordedMetric } from '@socio/shared/metrics/api';

/** Which of a dashboard's metrics aren't recorded each night any more, since when and why: those that stopped together on one line. */
export function UnrecordedMetrics({ metrics }: { metrics: readonly UnrecordedMetric[] }) {
    const { t } = useTranslation(['dashboards']);
    const together = new Map<string, UnrecordedMetric[]>();
    for (const metric of metrics) {
        const key = `${metric.since} ${metric.why ?? ''}`;
        together.set(key, [...(together.get(key) ?? []), metric]);
    }
    const line = ({ since, why }: UnrecordedMetric, labels: string[]) => {
        const day = Date.parse(since);
        const thisYear = since.startsWith(String(new Date().getFullYear()));
        const values = {
            metrics: labels,
            day: dateTimeFormat({
                month: 'long',
                day: 'numeric',
                ...(thisYear ? {} : { year: 'numeric' }),
                timeZone: 'UTC',
            }).format(day),
        };
        switch (why) {
            case 'owner_left':
                return t('dashboards:unrecorded.owner-left', values);
            case 'owner_no_access':
                return t('dashboards:unrecorded.owner-no-access', values);
            case 'unit_changed':
                return t('dashboards:unrecorded.unit-changed', values);
            case 'timed_out':
            case 'too_slow':
                return t('dashboards:unrecorded.timed-out', values);
            case 'failed':
                return t('dashboards:unrecorded.failed', values);
            default:
                return t('dashboards:unrecorded.plain', values);
        }
    };
    return (
        <ul
            data-slot="dashboard-unrecorded"
            className="mb-4 grid gap-1 rounded-md border bg-muted/50 px-3 py-2 text-sm"
        >
            {[...together].map(([key, some]) => (
                <li key={key}>
                    {line(
                        some[0]!,
                        some.map(({ label }) => label),
                    )}
                </li>
            ))}
        </ul>
    );
}

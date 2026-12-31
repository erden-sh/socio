import { Link } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import type { DashboardMetricsInfo } from '@socio/shared/dashboards/api';

/** The way to a dashboard's metrics beside their newer versions. */
export function CompareLink({ dashboardId }: { dashboardId: string }) {
    const { t } = useTranslation(['dashboards']);
    return (
        <Link
            to={`/dashboards/${encodeURIComponent(dashboardId)}/compare`}
            className="font-medium text-foreground underline underline-offset-4"
        >
            {t('dashboards:newer.compare')}
        </Link>
    );
}

/**
 * That metrics of a dashboard have a newer version, one quiet line for who may move it: the server tells nobody
 * else (`DashboardMetricInfo.newer`). Not of those they chose to keep.
 */
export function NewerVersions({ dashboardId, info }: { dashboardId: string; info: DashboardMetricsInfo }) {
    const { t } = useTranslation(['dashboards']);
    const newer = Object.values(info.names).flatMap((one) =>
        'newer' in one && one.newer && !one.newer.kept ? [one.label] : [],
    );
    return newer.length === 0 ? null : (
        <p data-slot="dashboard-newer" className="mb-4 text-sm text-muted-foreground">
            {newer.length === 1
                ? t('dashboards:newer.one', { metric: newer[0]! })
                : t('dashboards:newer.several', { count: newer.length })}{' '}
            <CompareLink dashboardId={dashboardId} />
        </p>
    );
}

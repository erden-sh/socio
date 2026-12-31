import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import { METRIC_ROUTE_CODES } from '@socio/shared/metrics/api';
import { MODULE_IDS } from '@socio/shared/modules';

import { ApiError } from '../../lib/api';
import { WorkspacePage } from '../../views/WorkspacePage';

import { Button } from '@/components/ui/button';

/** Whether there is no such metric for the person: removed, not theirs to see, or never there. */
export const isNoMetric = (error: unknown) => error instanceof ApiError && error.code === METRIC_ROUTE_CODES.notFound;

/**
 * Instead of a metric's page that the person can't have. It is one page for an address that leads nowhere and
 * for someone without metrics, who may have been sent the link: it doesn't tell which.
 */
export function PageUnavailable() {
    const { t } = useTranslation(['dashboards']);
    return (
        <WorkspacePage slot="page-unavailable" module={MODULE_IDS.dashboards} title={t('dashboards:title')}>
            <p role="alert" className="text-sm">
                {t('dashboards:page.unavailable')}
            </p>
            <Button variant="outline" className="mt-3 max-[700px]:min-h-11" asChild>
                <Link to="/dashboards">
                    <ArrowLeft />
                    {t('dashboards:page.to-list')}
                </Link>
            </Button>
        </WorkspacePage>
    );
}

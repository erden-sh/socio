import { Link } from 'react-router';

import { useTranslation } from '@socio/i18n/react';

import { metricPath } from './DashboardsNav';

/** A link to a metric's own page. */
export function AboutMetric({ metric, label }: { metric: string; label: string }) {
    const { t } = useTranslation(['dashboards']);
    return (
        <Link
            to={metricPath(metric)}
            className="inline-flex items-center justify-self-start text-sm font-medium underline underline-offset-4 [overflow-wrap:anywhere] max-[700px]:min-h-11"
        >
            {t('dashboards:nav.about', { label })}
        </Link>
    );
}

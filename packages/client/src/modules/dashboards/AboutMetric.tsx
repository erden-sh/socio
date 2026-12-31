import { Link } from 'react-router';

import { useTranslation } from '@socio/i18n/react';

import { metricPath } from './DashboardsNav';

import { cn } from '@/lib/utils';

/** A link to a metric's own page. `aside`: in a tab of its own, from where something is being chosen that would be lost. */
export function AboutMetric({
    metric,
    label,
    aside = false,
    className,
}: {
    metric: string;
    label: string;
    aside?: boolean;
    className?: string;
}) {
    const { t } = useTranslation(['dashboards']);
    return (
        <Link
            to={metricPath(metric)}
            {...(aside ? { target: '_blank', rel: 'noreferrer' } : {})}
            className={cn(
                'inline-flex items-center justify-self-start text-sm font-medium underline underline-offset-4 [overflow-wrap:anywhere] max-[700px]:min-h-11',
                className,
            )}
        >
            {aside ? t('dashboards:nav.about-aside', { label }) : t('dashboards:nav.about', { label })}
        </Link>
    );
}

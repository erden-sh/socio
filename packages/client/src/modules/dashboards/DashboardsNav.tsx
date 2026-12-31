import { NavLink } from 'react-router';

import { useTranslation } from '@socio/i18n/react';

import { cn } from '@/lib/utils';

/** Where the metrics are listed. Not `/metrics`: that is the server's own, for whoever watches it. */
export const METRICS_PATH = '/dashboards/metrics';
export const metricPath = (metric: string) => `/metrics/${encodeURIComponent(metric)}`;

/** Between the dashboards and the metrics they are made of, for who has metrics. */
export function DashboardsNav() {
    const { t } = useTranslation(['dashboards']);
    return (
        <nav aria-label={t('dashboards:nav.label')} data-slot="dashboards-nav" className="mb-5 flex gap-5 border-b">
            {(
                [
                    ['/dashboards', t('dashboards:title')],
                    [METRICS_PATH, t('dashboards:nav.metrics')],
                ] as const
            ).map(([to, label]) => (
                <NavLink
                    key={to}
                    to={to}
                    end
                    prefetch="intent"
                    className={({ isActive }) =>
                        cn(
                            '-mb-px flex min-h-11 items-center border-b-2 border-transparent text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
                            isActive && 'border-primary font-medium text-foreground',
                        )
                    }
                >
                    {label}
                </NavLink>
            ))}
        </nav>
    );
}

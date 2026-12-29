import { useTranslation } from '@socio/i18n/react';
import { ChecksCard } from '@socio/plugin-ui/blocks';
import type { DashboardCheckResult } from '@socio/shared/dashboards/evaluate';

/** Why a dashboard wasn't published, or a published one wasn't changed or shared: the checks that must pass first, with their figures. */
export function FailingChecks({
    action,
    checks,
}: {
    action: 'publish' | 'save' | 'share';
    checks: readonly DashboardCheckResult[];
}) {
    const { t } = useTranslation(['dashboards']);
    return (
        <div role="alert" data-slot="dashboard-failing-checks" className="mb-4 grid gap-2 text-sm">
            <p className="text-destructive">
                {action === 'publish'
                    ? t('dashboards:failing.publish')
                    : action === 'share'
                      ? t('dashboards:failing.share')
                      : t('dashboards:failing.save')}
            </p>
            <ChecksCard title={t('dashboards:failing.title')} checks={checks} />
        </div>
    );
}

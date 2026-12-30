import { useTranslation } from '@socio/i18n/react';
import { type DashboardAudience, reachOf } from '@socio/shared/dashboards/api';

import { useShell } from '../../shell/shell-context';

/** Who sees a dashboard once it is published, and how many of them can't read all its data, or why that isn't said. */
export function PublishAudience({ spaceId, audience }: { spaceId: string | null; audience: DashboardAudience }) {
    const { t } = useTranslation(['dashboards']);
    const { workspace } = useShell();
    if (spaceId === null) {
        return <p>{t('dashboards:publish.alone')}</p>;
    }
    const space = workspace.spaces.find((s) => s.id === spaceId)?.name ?? spaceId;
    const others = Math.max(0, audience.people - 1);
    const without = reachOf(audience);
    return (
        <>
            <p>
                {others
                    ? t('dashboards:publish.count', { count: others, space })
                    : t('dashboards:publish.nobody', { space })}
            </p>
            {others > 0 && without !== 0 && (
                <p>
                    {without === 1 && others === 1
                        ? t('dashboards:publish.one-without-data')
                        : without === 'no_access'
                          ? t('dashboards:reach.no-access')
                          : without === 'shared_area'
                            ? t('dashboards:reach.shared-area')
                            : t('dashboards:share.without-data', { count: without })}
                </p>
            )}
        </>
    );
}

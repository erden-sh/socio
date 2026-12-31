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
    return (
        <>
            <p>
                {others
                    ? t('dashboards:publish.count', { count: others, space })
                    : t('dashboards:publish.nobody', { space })}
            </p>
            <Admins audience={audience} />
            <WithoutData audience={audience} />
        </>
    );
}

/** How many of the others see it only as admins, who aren't among the Space's people; nothing when none does. */
export function Admins({ audience, className }: { audience: DashboardAudience; className?: string }) {
    const { t } = useTranslation(['dashboards']);
    const { admins, people } = audience;
    if (!admins) {
        return null;
    }
    return (
        <p className={className}>
            {people === 2 ? t('dashboards:publish.one-admin') : t('dashboards:publish.admins', { count: admins })}
        </p>
    );
}

/** How many of the others can't read all its data, or why that isn't said; nothing when they all can. */
export function WithoutData({ audience, className }: { audience: DashboardAudience; className?: string }) {
    const { t } = useTranslation(['dashboards']);
    const others = Math.max(0, audience.people - 1);
    const without = reachOf(audience);
    if (!others || without === 0) {
        return null;
    }
    return (
        <p className={className}>
            {without === 'no_access'
                ? t('dashboards:reach.no-access')
                : without === 'shared_area'
                  ? t('dashboards:reach.shared-area')
                  : others === 1
                    ? t('dashboards:publish.one-without-data')
                    : t('dashboards:share.without-data', { count: without })}
        </p>
    );
}

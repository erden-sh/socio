import { GraduationCap } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';

import { onDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { HomeWidget } from '../../shell/HomeWidget';
import { useShell } from '../../shell/shell-context';

/** For admins: Learning proposals waiting for review, loaded once. */
export function ProposalsWidget() {
    const { admin } = useShell();
    return admin ? <PendingProposals /> : null;
}

/** The card, once its words are in (`learning.widget`, on demand). */
const PendingProposals = onDemand(['learning.widget'], function PendingProposals() {
    const { t } = useTranslation(['learning.widget']);
    const [pending, setPending] = useState<number>();
    useEffect(() => {
        const controller = new AbortController();
        void api<{ pendingProposals: number }[]>('/learning/containers', 'GET', undefined, controller.signal)
            .then((containers) => setPending(containers.reduce((sum, item) => sum + item.pendingProposals, 0)))
            .catch(() => undefined);
        return () => controller.abort();
    }, []);
    return (
        <HomeWidget
            icon={GraduationCap}
            tone="emerald"
            title={t('learning.widget:title')}
            to="/learning"
            actionable={!!pending}
            value={
                pending === undefined
                    ? '…'
                    : pending
                      ? t('learning.widget:pending', { count: pending })
                      : t('learning.widget:none')
            }
        >
            {t('learning.widget:description')}
        </HomeWidget>
    );
});

import { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';

import { Trans, useTranslation } from '@socio/i18n/react';
import {
    DASHBOARD_ROUTE_CODES,
    type DashboardAudience,
    type DashboardResponse,
    type DashboardSummary,
    reachOf,
} from '@socio/shared/dashboards/api';
import type { DashboardCheckResult } from '@socio/shared/dashboards/evaluate';
import type { Space } from '@socio/shared/types';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { postWrite } from '../../lib/change-channel';

import { send } from './send';

import { ConfirmDelete } from '@/components/confirm-delete';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

/**
 * Shares the person's own dashboard to a Space they edit: they pick it, see how
 * many people gain access and how many of those can't read all its data (or why
 * that can't be said), and confirm. `onFailing` has the checks that stopped a published one.
 */
export function ShareDashboard({
    dashboard,
    spaces,
    onClose,
    onChanged,
    onFailing,
}: {
    dashboard: DashboardSummary;
    /** The Spaces the person edits. */
    spaces: readonly Pick<Space, 'id' | 'name'>[];
    onClose: () => void;
    onChanged: () => void;
    onFailing: (checks: DashboardCheckResult[]) => void;
}) {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards']);
    const field = useId();
    const path = `/dashboards/${encodeURIComponent(dashboard.id)}`;
    const draft = dashboard.status === 'draft';
    const [spaceId, setSpaceId] = useState(spaces.length === 1 ? spaces[0]!.id : '');
    /** The latest count, with the Space it is for; null when it couldn't be read. */
    const [counted, setCounted] = useState<{ spaceId: string; audience: DashboardAudience | null }>();
    const audience = counted?.spaceId === spaceId ? counted.audience : undefined;
    const space = spaces.find((s) => s.id === spaceId)?.name ?? '';
    useEffect(() => {
        if (draft || !spaceId) {
            return;
        }
        let live = true;
        api<DashboardAudience>(`${path}/audience?space=${encodeURIComponent(spaceId)}`).then(
            (answer) => live && setCounted({ spaceId, audience: answer }),
            () => live && setCounted({ spaceId, audience: null }),
        );
        return () => {
            live = false;
        };
    }, [draft, path, spaceId]);
    const share = async () => {
        const answer = await send<DashboardResponse>(`${path}/share`, 'POST', {
            baseVersion: dashboard.version,
            spaceId,
        });
        onClose();
        if (answer.ok) {
            postWrite(path);
            toast.success(t('dashboards:share.shared', { space }));
            onChanged();
        } else if (answer.checks) {
            onFailing(answer.checks);
        } else if ('code' in answer.error && answer.error.code === DASHBOARD_ROUTE_CODES.conflict) {
            toast.error(t('dashboards:move.conflict'));
            onChanged();
        } else {
            toast.error(errorText(answer.error, t('dashboards:move.error')));
        }
    };
    const gain = audience ? Math.max(0, audience.people - 1) : 0;
    const without = audience ? reachOf(audience) : 0;
    return (
        <ConfirmDelete
            slot="dashboard-share"
            title={t('dashboards:share.title')}
            action={t('dashboards:share.action')}
            variant="default"
            disabled={!spaceId || (!draft && audience === undefined)}
            onClose={onClose}
            onConfirm={share}
            field={
                <div className="grid gap-3 text-sm">
                    <div className="grid gap-1.5">
                        <label htmlFor={field} className="font-medium">
                            {t('dashboards:share.space')}
                        </label>
                        <Select value={spaceId} onValueChange={setSpaceId}>
                            <SelectTrigger id={field} className="w-full">
                                <SelectValue placeholder={t('dashboards:share.choose')} />
                            </SelectTrigger>
                            <SelectContent>
                                {spaces.map((s) => (
                                    <SelectItem key={s.id} value={s.id}>
                                        {s.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                    <div aria-live="polite" data-slot="dashboard-gain">
                        {!spaceId ? null : draft ? (
                            t('dashboards:share.gain-draft', { space })
                        ) : audience === undefined ? (
                            t('dashboards:move.counting')
                        ) : audience === null ? (
                            t('dashboards:share.gain-unknown', { space })
                        ) : gain === 0 ? (
                            t('dashboards:share.gain-nobody', { space })
                        ) : (
                            <>
                                <Trans
                                    t={t}
                                    i18nKey="dashboards:share.gain"
                                    count={gain}
                                    values={{ space }}
                                    components={{ b: <strong /> }}
                                />
                                {without !== 0 && (
                                    <p className="mt-2 text-muted-foreground">
                                        {without === 'no_access'
                                            ? t('dashboards:reach.no-access')
                                            : without === 'shared_area'
                                              ? t('dashboards:reach.shared-area')
                                              : t('dashboards:share.without-data', { count: without })}
                                    </p>
                                )}
                            </>
                        )}
                    </div>
                </div>
            }
        >
            {t('dashboards:share.description')}
        </ConfirmDelete>
    );
}

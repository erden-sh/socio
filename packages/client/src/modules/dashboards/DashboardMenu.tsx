import { MoreHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { Trans, useTranslation } from '@socio/i18n/react';
import {
    DASHBOARD_ROUTE_CODES,
    type DashboardAudience,
    type DashboardResponse,
    type DashboardSummary,
} from '@socio/shared/dashboards/api';
import type { DashboardCheckResult } from '@socio/shared/dashboards/evaluate';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { postWrite } from '../../lib/change-channel';
import { useShell } from '../../shell/shell-context';

import { send } from './send';
import { ShareDashboard } from './ShareDashboard';

import { ConfirmDelete } from '@/components/confirm-delete';
import { Button } from '@/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DialogReturnFocus } from '@/components/ui/return-focus';

type Action = 'draft' | 'unshare' | 'share';

/**
 * The dashboard's ⋯ menu: return it to draft, take it out of its Space, or share
 * it to one, each after a confirmation that says who loses or gains access. Nothing
 * shows for someone who may do none. `onChanged` runs once the dashboard isn't what
 * the page shows; `onFailing` has the checks that stopped a share.
 */
export function DashboardMenu({
    dashboard,
    onChanged,
    onFailing,
}: {
    dashboard: DashboardSummary;
    onChanged: () => void;
    onFailing: (checks: DashboardCheckResult[]) => void;
}) {
    const { t } = useTranslation(['dashboards']);
    const { workspace } = useShell();
    const [asking, setAsking] = useState<Action>();
    const chosen = useRef<Action>(undefined);
    const trigger = useRef<HTMLButtonElement>(null);
    const { spaceId } = dashboard;
    const space = workspace.spaces.find((s) => s.id === spaceId)?.name ?? spaceId ?? '';
    const edited = workspace.spaces.filter((s) => s.access === 'editor');
    const canShare = dashboard.canShare && edited.length > 0;
    if (!dashboard.canReturnToDraft && !dashboard.canUnshare && !canShare) {
        return null;
    }
    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button ref={trigger} variant="outline" size="icon" aria-label={t('dashboards:menu.label')}>
                        <MoreHorizontal />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                    align="end"
                    aria-label={t('dashboards:menu.label')}
                    // The confirmation opens once the menu has given focus back to ⋯, which gets it again after.
                    onCloseAutoFocus={(event) => {
                        event.preventDefault();
                        trigger.current?.focus();
                        setAsking(chosen.current);
                        chosen.current = undefined;
                    }}
                >
                    {dashboard.canReturnToDraft && (
                        <DropdownMenuItem className="max-[700px]:min-h-11" onSelect={() => (chosen.current = 'draft')}>
                            {t('dashboards:menu.draft')}
                        </DropdownMenuItem>
                    )}
                    {dashboard.canUnshare && (
                        <DropdownMenuItem
                            className="max-[700px]:min-h-11"
                            onSelect={() => (chosen.current = 'unshare')}
                        >
                            <span className="max-w-64 truncate">{t('dashboards:menu.unshare', { space })}</span>
                        </DropdownMenuItem>
                    )}
                    {canShare && (
                        <DropdownMenuItem className="max-[700px]:min-h-11" onSelect={() => (chosen.current = 'share')}>
                            {t('dashboards:menu.share')}
                        </DropdownMenuItem>
                    )}
                </DropdownMenuContent>
            </DropdownMenu>
            {asking && (
                <DialogReturnFocus value={trigger.current}>
                    {asking === 'share' ? (
                        <ShareDashboard
                            dashboard={dashboard}
                            spaces={edited}
                            onClose={() => setAsking(undefined)}
                            onChanged={() => onChanged()}
                            onFailing={onFailing}
                        />
                    ) : (
                        <ConfirmMove
                            action={asking}
                            dashboard={dashboard}
                            space={space}
                            onClose={() => setAsking(undefined)}
                            onChanged={onChanged}
                        />
                    )}
                </DialogReturnFocus>
            )}
        </>
    );
}

function ConfirmMove({
    action,
    dashboard,
    space,
    onClose,
    onChanged,
}: {
    action: Exclude<Action, 'share'>;
    dashboard: DashboardSummary;
    space: string;
    onClose: () => void;
    onChanged: () => void;
}) {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards']);
    const path = `/dashboards/${encodeURIComponent(dashboard.id)}`;
    // A draft, or a dashboard in no Space, is already its owner's alone: nobody to count.
    const alone = dashboard.status === 'draft' || dashboard.spaceId === null;
    /** How many others see it now; null when that couldn't be read. */
    const [others, setOthers] = useState<number | null | undefined>(alone ? 0 : undefined);
    useEffect(() => {
        if (alone) {
            return;
        }
        let live = true;
        api<DashboardAudience>(`${path}/audience`).then(
            (audience) => live && setOthers(Math.max(0, audience.people - 1)),
            () => live && setOthers(null),
        );
        return () => {
            live = false;
        };
    }, [alone, path]);
    const confirm = async () => {
        const answer = await send<DashboardResponse>(`${path}/${action}`, 'POST', { baseVersion: dashboard.version });
        onClose();
        if (answer.ok) {
            postWrite(path);
            toast.success(action === 'draft' ? t('dashboards:move.drafted') : t('dashboards:move.unshared'));
            onChanged();
        } else if ('code' in answer.error && answer.error.code === DASHBOARD_ROUTE_CODES.conflict) {
            toast.error(t('dashboards:move.conflict'));
            onChanged();
        } else {
            toast.error(errorText(answer.error, t('dashboards:move.error')));
        }
    };
    const after =
        action === 'unshare'
            ? dashboard.needsMetrics
                ? t('dashboards:move.unshare-after-metrics')
                : t('dashboards:move.unshare-after')
            : dashboard.needsMetrics
              ? t('dashboards:move.draft-after-metrics')
              : dashboard.spaceId === null
                ? t('dashboards:move.draft-after-personal')
                : t('dashboards:move.draft-after', { space });
    return (
        <ConfirmDelete
            slot="dashboard-move"
            title={
                action === 'draft' ? t('dashboards:move.draft-title') : t('dashboards:move.unshare-title', { space })
            }
            action={action === 'draft' ? t('dashboards:menu.draft') : t('dashboards:move.unshare')}
            variant="default"
            disabled={others === undefined}
            onClose={onClose}
            onConfirm={confirm}
        >
            <span className="block text-foreground" aria-live="polite">
                {others === undefined ? (
                    t('dashboards:move.counting')
                ) : others === null ? (
                    t('dashboards:move.lose-unknown', { space })
                ) : others === 0 ? (
                    dashboard.status === 'draft' ? (
                        t('dashboards:move.lose-draft')
                    ) : (
                        t('dashboards:move.lose-nobody')
                    )
                ) : (
                    <Trans
                        t={t}
                        i18nKey="dashboards:move.lose"
                        count={others}
                        values={{ space }}
                        components={{ b: <strong /> }}
                    />
                )}
            </span>
            <span className="mt-2 block">{after}</span>
        </ConfirmDelete>
    );
}

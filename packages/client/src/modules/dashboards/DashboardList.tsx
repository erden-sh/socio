import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { DashboardListResponse, DashboardSummary } from '@socio/shared/dashboards/api';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { LocalTime } from '../../lib/local-time';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';

import { ago } from './format';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/** `/dashboards`: the dashboards the person sees, newest first, with where each is kept. */
export function DashboardList() {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards']);
    const { workspace } = useShell();
    const [list, setList] = useState<DashboardSummary[]>();
    const [error, setError] = useState<unknown>();
    useEffect(() => {
        api<DashboardListResponse>('/dashboards').then(
            (answer) => setList([...answer.dashboards].sort((a, b) => b.updatedAt - a.updatedAt)),
            (failure: unknown) => setError(failure),
        );
    }, []);
    const spaceName = (id: string | null) =>
        id ? (workspace.spaces.find((space) => space.id === id)?.name ?? id) : t('dashboards:list.personal');
    return (
        <WorkspacePage
            slot="dashboards-page"
            module={MODULE_IDS.dashboards}
            title={t('dashboards:title')}
            description={t('dashboards:list.subtitle')}
            measure="form"
            actions={
                <Button asChild>
                    <Link to="/dashboards/new">
                        <Plus /> {t('dashboards:list.new')}
                    </Link>
                </Button>
            }
        >
            {error ? (
                <p role="alert" className="text-sm text-destructive">
                    {errorText(error, t('dashboards:list.error'))}
                </p>
            ) : !list ? (
                <Skeleton className="h-32" />
            ) : !list.length ? (
                <p className="text-sm text-muted-foreground">{t('dashboards:list.empty')}</p>
            ) : (
                <ul className="grid divide-y rounded-lg border" data-slot="dashboard-list">
                    {list.map((dashboard) => (
                        <li key={dashboard.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                            <Link
                                to={`/dashboards/${encodeURIComponent(dashboard.id)}`}
                                className="font-medium hover:underline"
                            >
                                {dashboard.title}
                            </Link>
                            {dashboard.status === 'draft' && (
                                <Badge variant="outline">{t('dashboards:list.draft')}</Badge>
                            )}
                            <span className="ml-auto text-xs text-muted-foreground">
                                {spaceName(dashboard.spaceId)} ·{' '}
                                <Trans
                                    t={t}
                                    i18nKey="dashboards:list.updated"
                                    components={{
                                        time: <LocalTime value={dashboard.updatedAt} format={(at) => ago(at)} />,
                                    }}
                                />
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </WorkspacePage>
    );
}

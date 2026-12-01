import { useCallback, useEffect, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { ReplyReportsAdminView } from '@socio/shared/chat/reply-reports';
import type { CloudConnection, CloudStatus } from '@socio/shared/cloud';
import { dateTimeFormat } from '@socio/shared/locale';

import { useOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { LocalTime } from '../../lib/local-time';

import { loadReplyReports } from './ReplyReportsCard';

import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

const when = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' });
const dateTime = (value: number) => when.format(value);

/** A failure the server gave no reason for: its words are looked up at render, once they're in. */
const NO_REASON = Symbol('no reason');

const VARIANT: Record<CloudConnection, 'default' | 'secondary' | 'destructive' | 'outline'> = {
    off: 'outline',
    'not-connected': 'outline',
    connected: 'default',
    paused: 'secondary',
    revoked: 'destructive',
    lost: 'destructive',
};

/**
 * The Platform page's "Cloud connection" card (admins): how this server
 * stands with Ingenio's cloud services, from `GET /api/cloud`: its
 * deployment id and mode, what it may use, when it enrolled and last
 * synced, what to do when it is revoked or its identity is lost, and how
 * many AI reply reports could never be sent (CB-382).
 */
export function CloudConnectionCard() {
    const { t } = useTranslation(['operator.cloud']);
    // The latest t, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const ready = useOnDemand(['operator.cloud']);
    const [status, setStatus] = useState<CloudStatus>();
    const [loadError, setLoadError] = useState<string | typeof NO_REASON>('');
    const load = useCallback(
        () =>
            api<CloudStatus>('/cloud')
                .then((next) => {
                    setStatus(next);
                    setLoadError('');
                })
                .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : NO_REASON)),
        [],
    );
    useEffect(() => void load(), [load]);
    const [reports, setReports] = useState<ReplyReportsAdminView>();
    useEffect(() => {
        loadReplyReports()
            .then(setReports)
            .catch(() => setReports(undefined));
    }, []);
    if (!ready) {
        return null;
    }
    return (
        <Card className="mt-6" data-slot="cloud-connection">
            <CardHeader>
                <CardTitle className="flex items-center gap-2">
                    {t('operator.cloud:title')}
                    {status && (
                        <Badge variant={VARIANT[status.connection]}>
                            {t(`operator.cloud:state.${status.connection}`)}
                        </Badge>
                    )}
                </CardTitle>
                <CardDescription>{t('operator.cloud:description')}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
                {!status && !loadError && <Skeleton className="h-16" />}
                {loadError && (
                    <p className="text-destructive">
                        {loadError === NO_REASON ? t('operator.cloud:load-failed') : loadError}
                    </p>
                )}
                {status && (
                    <>
                        <p className="text-muted-foreground" data-slot="cloud-explain">
                            {t(`operator.cloud:explain.${status.connection}`)}
                        </p>
                        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
                            <dt className="text-muted-foreground">{t('operator.cloud:issuer')}</dt>
                            <dd className="break-all">{status.issuer}</dd>
                            {status.deploymentId && (
                                <>
                                    <dt className="text-muted-foreground">{t('operator.cloud:deployment')}</dt>
                                    <dd className="font-mono break-all">{status.deploymentId}</dd>
                                </>
                            )}
                            {status.deploymentMode && (
                                <>
                                    <dt className="text-muted-foreground">{t('operator.cloud:mode')}</dt>
                                    <dd>
                                        {status.deploymentMode === 'hosted'
                                            ? t('operator.cloud:hosted')
                                            : t('operator.cloud:self-hosted')}
                                    </dd>
                                </>
                            )}
                            {status.deploymentId && (
                                <>
                                    <dt className="text-muted-foreground">{t('operator.cloud:allowed')}</dt>
                                    <dd>
                                        {status.scopes.length
                                            ? status.scopes.join(', ')
                                            : t('operator.cloud:allowed-none')}
                                    </dd>
                                </>
                            )}
                            {status.enrolledAt && (
                                <>
                                    <dt className="text-muted-foreground">{t('operator.cloud:enrolled')}</dt>
                                    <dd>
                                        <LocalTime value={status.enrolledAt} format={dateTime} />
                                    </dd>
                                </>
                            )}
                            {status.deploymentId && (
                                <>
                                    <dt className="text-muted-foreground">{t('operator.cloud:last-sync')}</dt>
                                    <dd>
                                        {status.lastSyncAt ? (
                                            <LocalTime value={status.lastSyncAt} format={dateTime} />
                                        ) : (
                                            t('operator.cloud:not-yet')
                                        )}
                                    </dd>
                                </>
                            )}
                            {!!reports?.failed && (
                                <>
                                    <dt className="text-muted-foreground">{t('operator.cloud:reports-not-sent')}</dt>
                                    <dd data-slot="cloud-reports-failed">
                                        {t('operator.cloud:reports-not-sent-count', { n: reports.failed })}
                                    </dd>
                                </>
                            )}
                        </dl>
                    </>
                )}
            </CardContent>
        </Card>
    );
}

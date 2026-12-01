import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import type {
    DomainCertificate,
    DomainOp,
    DomainOpStarted,
    DomainsStatus,
    ManagedHostname,
} from '@socio/shared/domains';
import { dateTimeFormat } from '@socio/shared/locale';

import { useErrorText } from '../../i18n/error-text';
import { useOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { useLiveTopic } from '../../lib/change-channel';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

const time = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' });
const when = (ms: number) => time.format(ms);

/** A failure the server gave no reason for: its words are looked up at render, once they're in. */
const NO_REASON = Symbol('no reason');

/** The card's words that more than one part uses: an operation's name, a certificate's expiry. */
function useDomainWords() {
    const { t } = useTranslation(['operator.domains']);
    return {
        /** "Provision app.example.com". */
        op: (op: Pick<DomainOp, 'kind' | 'hostname'>) =>
            t('operator.domains:op', { kind: t(`operator.domains:kind.${op.kind}`), hostname: op.hostname }),
        expiry: (cert?: DomainCertificate) => {
            if (!cert) {
                return t('operator.domains:certificate.none');
            }
            if (!cert.expiresOn) {
                return t('operator.domains:certificate.pending');
            }
            const days = Math.round((new Date(cert.expiresOn).getTime() - Date.now()) / 86_400_000);
            return days < 0
                ? t('operator.domains:certificate.expired', { date: new Date(cert.expiresOn) })
                : t('operator.domains:certificate.until', { date: new Date(cert.expiresOn), count: days });
        },
    };
}

function HostRow({ host, onRemove, busy }: { host: ManagedHostname; onRemove?: () => void; busy?: boolean }) {
    const { t } = useTranslation(['operator.domains']);
    const { expiry } = useDomainWords();
    return (
        <div
            data-slot="domain-row"
            data-hostname={host.hostname}
            className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm"
        >
            <span className="font-medium">{host.hostname}</span>
            <Badge variant={host.proxyHostOk ? 'secondary' : 'destructive'}>
                {host.proxyHostOk
                    ? t('operator.domains:proxy.ok')
                    : host.proxyHostId
                      ? t('operator.domains:proxy.drifted')
                      : t('operator.domains:proxy.none')}
            </Badge>
            <span className="text-muted-foreground">
                {host.dnsContent
                    ? t('operator.domains:a-record', { address: host.dnsContent })
                    : t('operator.domains:no-a-record')}{' '}
                · {expiry(host.certificate)}
            </span>
            {onRemove && (
                <Button
                    className="ml-auto"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    aria-label={t('operator.domains:remove-label', { hostname: host.hostname })}
                    onClick={onRemove}
                >
                    {t('operator.domains:remove')}
                </Button>
            )}
        </div>
    );
}

/**
 * The Platform page's "Domains" card (operators): the base setup
 * (`DOMAINS_BASE` and its wildcard), "Set up domains" or "Repair",
 * hostnames provisioned on their own with their certificates' expiry, a
 * form to provision one under the zone, and the recent operations. An
 * operation runs in the background; the card polls until it ends.
 */
export function DomainsCard() {
    const { t } = useTranslation(['operator.domains']);
    // The latest t, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const ready = useOnDemand(['operator.domains']);
    const words = useDomainWords();
    // A refusal in the reader's words (`useErrorText`), else the server's English.
    const errorText = useErrorText(['domains', 'common']);
    const [status, setStatus] = useState<DomainsStatus>();
    const [failedLoad, setFailedLoad] = useState<string | typeof NO_REASON>('');
    const [hostname, setHostname] = useState('');
    const load = useCallback(
        () =>
            api<DomainsStatus>('/domains')
                .then((next) => {
                    setStatus(next);
                    setFailedLoad('');
                })
                .catch((e) => setFailedLoad(e instanceof Error ? e.message : NO_REASON)),
        [],
    );
    useEffect(() => void load(), [load]);
    useLiveTopic('domains', load);
    const running = !!status?.running;
    useEffect(() => {
        if (!running) {
            return;
        }
        const timer = setInterval(() => void load(), 2000);
        return () => clearInterval(timer);
    }, [running, load]);
    const start = async (call: () => Promise<DomainOpStarted>) => {
        try {
            const { op } = await call();
            toast.success(
                latestT.current('operator.domains:started', {
                    kind: latestT.current(`operator.domains:kind.${op.kind}`),
                    hostname: op.hostname,
                }),
            );
            return true;
        } catch (e) {
            toast.error(errorText(e, latestT.current('operator.domains:start-failed')));
            return false;
        } finally {
            await load();
        }
    };
    const provision = async (event: FormEvent) => {
        event.preventDefault();
        if (
            await start(() =>
                api<DomainOpStarted>('/domains/hosts', 'POST', {
                    hostname: hostname.trim(),
                }),
            )
        ) {
            setHostname('');
        }
    };
    const lastBaseOp = status?.ops.find((op) => op.kind === 'ensure_base');
    if (!ready) {
        return null;
    }
    return (
        <Card className="mt-6" data-slot="domains">
            <CardHeader>
                <CardTitle>{t('operator.domains:title')}</CardTitle>
                <CardDescription>
                    {status?.settings
                        ? t('operator.domains:description', {
                              context: 'settings',
                              base: status.settings.base,
                              zone: status.settings.zone,
                              ip: status.settings.targetIp,
                              upstream: status.settings.upstream,
                          })
                        : t('operator.domains:description')}
                </CardDescription>
                {status?.enabled && (
                    <CardAction>
                        <Button
                            disabled={running}
                            onClick={() => void start(() => api<DomainOpStarted>('/domains/base', 'POST', {}))}
                        >
                            {lastBaseOp ? t('operator.domains:repair') : t('operator.domains:set-up')}
                        </Button>
                    </CardAction>
                )}
            </CardHeader>
            <CardContent className="grid gap-4 text-sm">
                {!status && !failedLoad && <Skeleton className="h-16" />}
                {failedLoad && (
                    <p className="text-destructive">
                        {failedLoad === NO_REASON ? t('operator.domains:load-failed') : failedLoad}
                    </p>
                )}
                {status && !status.enabled && (
                    <p className="text-muted-foreground" data-slot="domains-off">
                        {t('operator.domains:off', { names: status.missing })}
                    </p>
                )}
                {status?.enabled && (
                    <>
                        {status.error && <p className="text-destructive">{status.error}</p>}
                        {!status.settings?.acmeEmail && (
                            <p className="text-muted-foreground">{t('operator.domains:no-acme')}</p>
                        )}
                        {status.running && (
                            <p data-slot="domains-running">
                                {status.running.steps.length
                                    ? t('operator.domains:running-steps', {
                                          kind: t(`operator.domains:kind.${status.running.kind}`),
                                          hostname: status.running.hostname,
                                          count: status.running.steps.length,
                                      })
                                    : t('operator.domains:running', {
                                          kind: t(`operator.domains:kind.${status.running.kind}`),
                                          hostname: status.running.hostname,
                                      })}
                            </p>
                        )}
                        <div className="grid gap-2" data-slot="domains-base">
                            <div className="flex items-center gap-2">
                                <span className="font-medium">{t('operator.domains:base')}</span>
                                <Badge variant={status.base?.ok ? 'secondary' : 'outline'}>
                                    {status.base?.ok
                                        ? t('operator.domains:base-state.ready')
                                        : status.base?.hostnames.length
                                          ? t('operator.domains:base-state.repair')
                                          : t('operator.domains:base-state.none')}
                                </Badge>
                                {status.base?.certificate && (
                                    <span className="text-muted-foreground">
                                        {words.expiry(status.base.certificate)}
                                    </span>
                                )}
                            </div>
                            {status.base?.hostnames.map((host) => (
                                <HostRow key={host.hostname} host={host} />
                            ))}
                        </div>
                        <div className="grid gap-2" data-slot="domains-hosts">
                            <span className="font-medium">{t('operator.domains:hosts')}</span>
                            {!status.hosts.length && (
                                <p className="text-muted-foreground">{t('operator.domains:hosts-empty')}</p>
                            )}
                            {status.hosts.map((host) => (
                                <HostRow
                                    key={host.hostname}
                                    host={host}
                                    busy={running}
                                    onRemove={() =>
                                        void start(() =>
                                            api<DomainOpStarted>(
                                                `/domains/hosts/${encodeURIComponent(host.hostname)}`,
                                                'DELETE',
                                            ),
                                        )
                                    }
                                />
                            ))}
                            <form className="flex gap-2" onSubmit={provision}>
                                <Input
                                    aria-label={t('operator.domains:host-input')}
                                    placeholder={t('operator.domains:host-placeholder', {
                                        zone: status.settings?.zone ?? 'example.com',
                                    })}
                                    value={hostname}
                                    onChange={(event) => setHostname(event.target.value)}
                                />
                                <Button type="submit" variant="outline" disabled={running || !hostname.trim()}>
                                    {t('operator.domains:provision')}
                                </Button>
                            </form>
                        </div>
                    </>
                )}
                {!!status?.ops.length && (
                    <div className="grid gap-1" data-slot="domains-ops">
                        <span className="font-medium">{t('operator.domains:recent')}</span>
                        {status.ops.slice(0, 10).map((op) => (
                            <div key={op.id} data-slot="domain-op" className="text-muted-foreground">
                                <Badge
                                    variant={
                                        op.status === 'failed'
                                            ? 'destructive'
                                            : op.status === 'ok'
                                              ? 'secondary'
                                              : 'outline'
                                    }
                                >
                                    {t(`operator.domains:status.${op.status}`)}
                                </Badge>{' '}
                                {words.op(op)} · {when(op.startedAt)} · {op.actor}
                                {op.steps.length
                                    ? ` · ${
                                          op.steps
                                              .filter((step) => step.action !== 'kept')
                                              .map((step) =>
                                                  t('operator.domains:step', {
                                                      item: t(`operator.domains:item.${step.item}`),
                                                      name: step.name,
                                                      action: t(`operator.domains:action.${step.action}`),
                                                  }),
                                              )
                                              .join(', ') || t('operator.domains:nothing-to-change')
                                      }`
                                    : ''}
                                {op.error && <span className="text-destructive"> · {op.error}</span>}
                            </div>
                        ))}
                    </div>
                )}
            </CardContent>
        </Card>
    );
}

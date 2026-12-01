import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import type { AgentGrantAdminView, AgentSettingsView } from '@socio/shared/agent-grants';
import { dateTimeFormat } from '@socio/shared/locale';
import { MODULE_IDS } from '@socio/shared/modules';

import { ConfirmDelete } from '../../components/confirm-delete';
import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { WorkspacePage } from '../../views/WorkspacePage';
import { AgentOrigin, AgentScopes } from '../settings/ConnectedAgentsSection';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

/** `toast.error` of a failed request, in the reader's language (`useErrorText`). */
function useFailed() {
    const errorText = useErrorText(['agents']);
    return useCallback((error: unknown, fallback: string) => toast.error(errorText(error, fallback)), [errorText]);
}
// The list loads in the browser, so these read the reader's locale and time zone.
const dateTime = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' });

/** The allowlist of client domains: off (any domain) until an admin sets it. */
function DomainAllowlist({ settings, onSaved }: { settings: AgentSettingsView; onSaved: () => void }) {
    const { t } = useTranslation(['agents']);
    const [text, setText] = useState((settings.allowedDomains ?? []).join(', '));
    const failed = useFailed();
    const save = async (allowedDomains: string[] | null) => {
        try {
            await api('/admin/agent-grants/settings', 'PUT', { allowedDomains });
            toast.success(allowedDomains ? t('agents:domains.saved') : t('agents:domains.any-saved'));
            onSaved();
        } catch (e) {
            failed(e, t('agents:domains.save-failed'));
        }
    };
    const submit = (e: FormEvent) => {
        e.preventDefault();
        const domains = text
            .split(/[\s,]+/)
            .map((domain) => domain.trim())
            .filter(Boolean);
        void save(domains.length ? domains : null);
    };
    const on = settings.allowedDomains !== null;
    return (
        <Card data-slot="agent-allowlist">
            <CardHeader>
                <CardTitle>{t('agents:domains.title')}</CardTitle>
                <CardDescription>
                    {on
                        ? settings.allowedDomains!.length
                            ? t('agents:domains.on', { domains: settings.allowedDomains! })
                            : t('agents:domains.on-none')
                        : t('agents:domains.off')}
                </CardDescription>
            </CardHeader>
            <CardContent>
                <form className="flex flex-wrap gap-2" onSubmit={submit}>
                    <Input
                        aria-label={t('agents:domains.title')}
                        placeholder={t('agents:domains.placeholder')}
                        className="max-w-md"
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                    />
                    <Button type="submit">{t('agents:domains.save')}</Button>
                    {on && (
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={() => {
                                setText('');
                                void save(null);
                            }}
                        >
                            {t('agents:domains.any')}
                        </Button>
                    )}
                </form>
            </CardContent>
        </Card>
    );
}

/**
 * `/admin/agents` (CB-90): every person's connected agents, with what they
 * may do and when they were last used. An admin can disconnect any.
 */
export function AgentsAdminPage() {
    const { t } = useTranslation(['agents']);
    const latestT = useRef(t);
    latestT.current = t;
    const when = (at: number | null) => (at ? dateTime.format(at) : t('agents:none'));
    const [data, setData] = useState<{
        grants: AgentGrantAdminView[];
        settings: AgentSettingsView;
    }>();
    const [revoking, setRevoking] = useState<AgentGrantAdminView>();
    const failed = useFailed();
    const load = useCallback(
        () =>
            api<{ grants: AgentGrantAdminView[]; settings: AgentSettingsView }>('/admin/agent-grants')
                .then(setData)
                .catch((e) => failed(e, latestT.current('agents:load-failed'))),
        [failed],
    );
    useEffect(() => void load(), [load]);
    return (
        <WorkspacePage
            slot="admin-agents"
            module={MODULE_IDS.connectedAgents}
            bodyClassName="grid gap-6"
            title={t('agents:title')}
            description={t('agents:description')}
        >
            {!data ? (
                <Skeleton className="h-32" />
            ) : (
                <>
                    <Table data-slot="admin-agent-list">
                        <TableHeader>
                            <TableRow>
                                <TableHead>{t('agents:list.person')}</TableHead>
                                <TableHead>{t('agents:list.agent')}</TableHead>
                                <TableHead>{t('agents:list.from')}</TableHead>
                                <TableHead>{t('agents:list.scopes')}</TableHead>
                                <TableHead>{t('agents:list.connected')}</TableHead>
                                <TableHead>{t('agents:list.last-used')}</TableHead>
                                <TableHead />
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {data.grants.map((grant) => (
                                <TableRow key={grant.grantId} data-grant={grant.grantId}>
                                    <TableCell>{grant.personName}</TableCell>
                                    <TableCell>
                                        <span className="font-medium">{grant.label}</span>
                                        <span className="text-muted-foreground block text-xs">{grant.clientName}</span>
                                    </TableCell>
                                    <TableCell>
                                        <AgentOrigin grant={grant} />
                                    </TableCell>
                                    <TableCell>
                                        <AgentScopes scopes={grant.scopes} />
                                    </TableCell>
                                    <TableCell>{when(grant.createdAt)}</TableCell>
                                    <TableCell>{when(grant.lastUsedAt)}</TableCell>
                                    <TableCell>
                                        <Button variant="ghost" size="sm" onClick={() => setRevoking(grant)}>
                                            {t('agents:disconnect.button')}
                                        </Button>
                                    </TableCell>
                                </TableRow>
                            ))}
                            {data.grants.length === 0 && (
                                <TableRow>
                                    <TableCell colSpan={7} className="text-muted-foreground">
                                        {t('agents:list.empty')}
                                    </TableCell>
                                </TableRow>
                            )}
                        </TableBody>
                    </Table>
                    <DomainAllowlist settings={data.settings} onSaved={() => void load()} />
                </>
            )}
            {revoking && (
                <ConfirmDelete
                    title={t('agents:disconnect.title', { agent: revoking.label })}
                    action={t('agents:disconnect.button')}
                    slot="confirm-disconnect-agent"
                    onClose={() => setRevoking(undefined)}
                    onConfirm={async () => {
                        try {
                            await api(`/admin/agent-grants/${encodeURIComponent(revoking.grantId)}`, 'DELETE');
                            toast.success(t('agents:disconnect.done', { agent: revoking.label }));
                            await load();
                        } catch (e) {
                            failed(e, t('agents:disconnect.failed'));
                        }
                        setRevoking(undefined);
                    }}
                >
                    {t('agents:disconnect.description', { person: revoking.personName })}
                </ConfirmDelete>
            )}
        </WorkspacePage>
    );
}

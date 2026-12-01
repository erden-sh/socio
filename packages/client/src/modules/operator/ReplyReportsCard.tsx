import { useCallback, useContext, useEffect, useId, useRef, useState } from 'react';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { Account } from '@socio/shared/auth';
import type { ReplyReportsAdminView } from '@socio/shared/chat/reply-reports';
import { dateTimeFormat, formatNumber } from '@socio/shared/locale';
import type { User } from '@socio/shared/types';

import { useErrorText } from '../../i18n/error-text';
import { useOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { useLiveTopic } from '../../lib/change-channel';
import { LocalTime } from '../../lib/local-time';
import { CurrentUser, useIsAdmin } from '../../shell/current-user';
import { ShellContext } from '../../shell/shell-context';

import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';

const when = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' });
const dateTime = (value: number) => when.format(value);

/** `GET /api/cloud/reply-reports` (admins), for this card and the Cloud connection card. */
export const loadReplyReports = () => api<ReplyReportsAdminView>('/cloud/reply-reports');

/** Who turned sharing on: you, else their name from the people list, else their id. */
function useAdminName(id: string | undefined) {
    const me = useContext(CurrentUser);
    const [names, setNames] = useState<Map<string, string>>();
    useEffect(() => {
        if (!id || id === me?.id) {
            return;
        }
        const controller = new AbortController();
        api<{ accounts?: Account[]; unlinked?: User[] }>('/accounts', 'GET', undefined, controller.signal)
            .then((list) =>
                setNames(
                    new Map([
                        ...(list.accounts ?? []).map((account) => [account.userId, account.name] as const),
                        ...(list.unlinked ?? []).map((user) => [user.id, user.name] as const),
                    ]),
                ),
            )
            .catch(() => {
                // Mock sign-in has no people list: the id stands in.
            });
        return () => controller.abort();
    }, [id, me?.id]);
    if (!id) {
        return undefined;
    }
    return id === me?.id ? { you: true as const } : { you: false as const, name: names?.get(id) ?? id };
}

/**
 * The Platform page's "Share AI reply reports with Ingenio" card (CB-382,
 * docs/specs/REPLY-REPORTS.md §6), for admins: shown while this server can
 * share (the cloud connection grants `reports:write`), or while sharing is
 * on, so it can always be turned off. Turning it on first shows what
 * leaves and asks to confirm; it says who turned it on and when, and the
 * reports waiting to go and those that never will. It reads the setting
 * again when the workspace's state changes (another admin) and when the
 * tab comes back.
 */
export function ReplyReportsCard() {
    const { t } = useTranslation(['operator.cloud']);
    // The latest t, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const ready = useOnDemand(['operator.cloud']);
    const admin = useIsAdmin();
    const shell = useContext(ShellContext);
    const refreshShell = shell?.refresh;
    // The workspace's state, as the shell polls it: another admin's change shows here too.
    const shared = shell?.workspace.replyReports?.consent ?? null;
    const [view, setView] = useState<ReplyReportsAdminView>();
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // A refusal in the reader's words (`useErrorText`), else the server's English.
    const errorText = useErrorText(['cloud']);
    const switchId = useId();
    const load = useCallback(
        () =>
            loadReplyReports()
                .then(setView)
                .catch(() => setView(undefined)),
        [],
    );
    useEffect(() => {
        if (admin) {
            void load();
        }
    }, [admin, load, shared]);
    // Another tab's change, and this tab coming back: the setting, availability and counts again.
    useLiveTopic(admin ? 'setup' : undefined, load);
    const by = useAdminName(view?.sharing ? view.by : undefined);
    if (!admin || !view || (!view.available && !view.sharing) || !ready) {
        return null;
    }
    const save = async (sharing: boolean) => {
        setBusy(true);
        setError('');
        try {
            setView(await api<ReplyReportsAdminView>('/cloud/reply-reports', 'PUT', { sharing }));
            // Everyone's thumbs-down follows the workspace payload.
            void refreshShell?.();
        } catch (e) {
            setError(errorText(e, latestT.current('operator.cloud:reports.save-failed')));
            void load();
        } finally {
            setBusy(false);
        }
    };
    return (
        <Card className="mt-6" data-slot="reply-reports">
            <CardHeader>
                <CardTitle>{t('operator.cloud:reports.label')}</CardTitle>
                <CardDescription>{t('operator.cloud:reports.body')}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
                <div className="flex items-center gap-2">
                    {/* Not disabled while saving: that would take the keyboard's focus. */}
                    <Switch
                        id={switchId}
                        checked={view.sharing}
                        disabled={!view.sharing && !view.available}
                        aria-busy={busy}
                        onCheckedChange={(checked) => {
                            if (busy) {
                                return;
                            }
                            if (checked) {
                                setConfirming(true);
                            } else {
                                void save(false);
                            }
                        }}
                    />
                    <label htmlFor={switchId}>{t('operator.cloud:reports.label')}</label>
                </div>
                {view.sharing && !view.available && (
                    <p className="text-muted-foreground" data-slot="reply-reports-paused">
                        {t('operator.cloud:reports.paused')}
                    </p>
                )}
                {error && (
                    <p className="rounded-lg bg-destructive/10 p-3 text-destructive" role="alert">
                        {error}
                    </p>
                )}
                <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
                    {view.sharing && view.since && (
                        <>
                            <dt className="text-muted-foreground">{t('operator.cloud:reports.turned-on')}</dt>
                            <dd data-slot="reply-reports-since">
                                {by?.you ? (
                                    <Trans
                                        t={t}
                                        i18nKey="operator.cloud:reports.by-you"
                                        components={{ when: <LocalTime value={view.since} format={dateTime} /> }}
                                    />
                                ) : by ? (
                                    <Trans
                                        t={t}
                                        i18nKey="operator.cloud:reports.by"
                                        values={{ name: by.name }}
                                        components={{ when: <LocalTime value={view.since} format={dateTime} /> }}
                                    />
                                ) : (
                                    <LocalTime value={view.since} format={dateTime} />
                                )}
                            </dd>
                        </>
                    )}
                    <dt className="text-muted-foreground">{t('operator.cloud:reports.queued')}</dt>
                    <dd data-slot="reply-reports-queued">{formatNumber(view.queued)}</dd>
                    <dt className="text-muted-foreground">{t('operator.cloud:reports.failed')}</dt>
                    <dd data-slot="reply-reports-failed">{formatNumber(view.failed)}</dd>
                </dl>
            </CardContent>
            {confirming && (
                <AlertDialog open onOpenChange={(open) => !open && setConfirming(false)}>
                    <AlertDialogContent data-slot="reply-reports-consent">
                        <AlertDialogHeader>
                            <AlertDialogTitle>{t('operator.cloud:reports.confirm.title')}</AlertDialogTitle>
                            <AlertDialogDescription>{t('operator.cloud:reports.body')}</AlertDialogDescription>
                        </AlertDialogHeader>
                        <p className="text-sm text-muted-foreground">{t('operator.cloud:reports.confirm.each')}</p>
                        <AlertDialogFooter>
                            <AlertDialogCancel>{t('operator.cloud:reports.confirm.cancel')}</AlertDialogCancel>
                            <Button
                                data-part="reply-reports-turn-on"
                                onClick={() => {
                                    setConfirming(false);
                                    void save(true);
                                }}
                            >
                                {t('operator.cloud:reports.confirm.turn-on')}
                            </Button>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
            )}
        </Card>
    );
}

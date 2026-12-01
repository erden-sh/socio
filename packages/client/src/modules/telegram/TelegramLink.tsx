import { useEffect, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { TelegramStatus } from '@socio/shared/types';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { useLiveTopic } from '../../lib/change-channel';

import { Button } from '@/components/ui/button';

interface LinkState {
    status: TelegramStatus;
    bot: string | null;
    linked: { username: string | null; linkedAt: number } | null;
}
/** How Telegram's state on this server reads, when it isn't online (`telegram:status`). */
const STATUS_CONTEXT = {
    not_configured: 'not-configured',
    connecting: 'connecting',
    online: undefined,
    failed: 'failed',
} as const satisfies Record<TelegramStatus, string | undefined>;

/**
 * Settings → Account → Telegram: links the signed-in user's Telegram
 * account with a one-time t.me link.
 */
export function TelegramLink() {
    const { t } = useTranslation(['telegram']);
    const errorText = useErrorText(['telegram']);
    // The latest t, for the link's requests, which a language change doesn't repeat.
    const latestT = useRef(t);
    latestT.current = t;
    const [state, setState] = useState<LinkState>();
    const [link, setLink] = useState<{ url: string; expiresAt: number }>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const load = () =>
        api<LinkState>('/telegram/link')
            .then(setState)
            .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    useEffect(() => {
        void load();
        const timer = setInterval(() => void load(), 3000);
        return () => clearInterval(timer);
    }, []);
    useLiveTopic('telegram-link', load);
    const act = async (method: 'POST' | 'DELETE') => {
        setBusy(true);
        setError('');
        try {
            if (method === 'POST') {
                setLink(await api<{ url: string; expiresAt: number }>('/telegram/link', 'POST', {}));
            } else {
                await api('/telegram/link', 'DELETE', {});
                setLink(undefined);
            }
            await load();
        } catch (e) {
            setError(errorText(e, latestT.current('telegram:failed')));
        } finally {
            setBusy(false);
        }
    };
    return (
        <section className="grid gap-2" data-slot="telegram-link">
            <h3 className="font-medium">{t('telegram:title')}</h3>
            {!state ? (
                <p className="text-muted-foreground">{t('telegram:loading')}</p>
            ) : state.linked ? (
                <>
                    <p className="text-muted-foreground">
                        {t('telegram:linked', {
                            context: state.linked.username ? 'named' : undefined,
                            username: state.linked.username ?? '',
                        })}{' '}
                        {t('telegram:message', { context: state.bot ? 'named' : undefined, bot: state.bot ?? '' })}
                    </p>
                    <div>
                        <Button variant="outline" disabled={busy} onClick={() => void act('DELETE')}>
                            {t('telegram:unlink')}
                        </Button>
                    </div>
                </>
            ) : state.status !== 'online' ? (
                <p className="text-muted-foreground">
                    {t('telegram:status', { context: STATUS_CONTEXT[state.status] })}
                </p>
            ) : link && link.expiresAt > Date.now() ? (
                <>
                    <p className="text-muted-foreground">{t('telegram:open-hint', { minutes: 10 })}</p>
                    <div>
                        <Button asChild>
                            <a href={link.url} target="_blank" rel="noreferrer">
                                {t('telegram:open', { bot: state.bot ?? '' })}
                            </a>
                        </Button>
                    </div>
                </>
            ) : (
                <>
                    <p className="text-muted-foreground">{t('telegram:intro')}</p>
                    <div>
                        <Button disabled={busy} onClick={() => void act('POST')}>
                            {t('telegram:link')}
                        </Button>
                    </div>
                </>
            )}
            {error && (
                <p className="rounded-lg bg-destructive/10 p-3 text-destructive" role="alert">
                    {error}
                </p>
            )}
        </section>
    );
}

import { useEffect, useState } from 'react';

import { Trans, useTranslation } from '@socio/i18n/react';
import { dateTimeFormat } from '@socio/shared/locale';
import type { PersonReleases as Seen } from '@socio/shared/updates/release-seen';

import { useErrorText } from '../../i18n/error-text';
import { useOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { LocalTime } from '../../lib/local-time';

const when = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' });
const firstSeen = (value: number) => when.format(value);

/**
 * Admins, on a person's row in People (CB-166): which releases they were
 * shown and when, newest release first, and the newest they opened What's
 * new on. For support: a fix they ask about may be in a release they never
 * saw. Its words load on demand (`whats-new`), with the releases.
 */
export function PersonReleases({ userId, name }: { userId: string; name: string }) {
    const worded = useOnDemand(['whats-new']);
    const { t } = useTranslation(['whats-new']);
    const [seen, setSeen] = useState<Seen>();
    const message = useErrorText(['updates']);
    // Why the load failed: put in words at render (useErrorText).
    const [error, setError] = useState<{ cause: unknown }>();
    useEffect(() => {
        const controller = new AbortController();
        api<Seen>(`/admin/people/${encodeURIComponent(userId)}/releases`, 'GET', undefined, controller.signal)
            .then(setSeen)
            .catch((cause: unknown) => {
                if (!controller.signal.aborted) {
                    setError({ cause });
                }
            });
        return () => controller.abort();
    }, [userId]);
    if (!worded) {
        return null;
    }
    return (
        <section
            data-slot="person-releases"
            aria-label={t('whats-new:person.label', { name })}
            className="grid gap-1 rounded-md border border-dashed p-2 text-sm"
        >
            {error ? (
                <span className="text-muted-foreground">{message(error.cause, t('whats-new:person.load-failed'))}</span>
            ) : !seen ? (
                <span className="text-muted-foreground">{t('whats-new:person.loading')}</span>
            ) : (
                <>
                    <span className="text-muted-foreground">
                        {seen.lastSeen
                            ? t('whats-new:person.last', { version: seen.lastSeen })
                            : t('whats-new:person.never')}
                    </span>
                    {seen.views.length ? (
                        <ul className="grid gap-0.5" aria-label={t('whats-new:person.list')}>
                            {seen.views.map((view) => (
                                <li key={view.version} className="flex flex-wrap gap-x-2">
                                    <span className="font-medium">
                                        {t('whats-new:version', { version: view.version })}
                                    </span>
                                    <span className="text-muted-foreground">
                                        <Trans
                                            t={t}
                                            i18nKey="whats-new:person.first-seen"
                                            components={{
                                                time: <LocalTime value={view.firstSeenAt} format={firstSeen} />,
                                            }}
                                        />
                                    </span>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <span>{t('whats-new:person.none')}</span>
                    )}
                </>
            )}
        </section>
    );
}

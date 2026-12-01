import { useEffect, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { dateTimeFormat } from '@socio/shared/locale';
import type { ContinuousCopyStatus } from '@socio/shared/types';

import { useOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { useContinuousLine } from '../settings/setup-lines';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

const when = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' });
const sentence = (line: string) => `${line[0].toUpperCase()}${line.slice(1)}.`;

/** A failure the server gave no reason for: its words are looked up at render, once they're in. */
const NO_REASON = Symbol('no reason');

/**
 * The continuous copy of the database (CB-109): Litestream's replica on
 * the backup volume, how new its newest copy is, and the last write. Not
 * shown when LITESTREAM_REPLICA_DIR isn't set.
 */
export function ContinuousCopyCard() {
    const { t } = useTranslation(['operator.data']);
    // The latest t, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const ready = useOnDemand(['operator.data', 'settings.backups']);
    const continuousLine = useContinuousLine();
    const [copy, setCopy] = useState<ContinuousCopyStatus | null>();
    const [error, setError] = useState<string | typeof NO_REASON>('');
    useEffect(() => {
        const controller = new AbortController();
        api<{ continuous: ContinuousCopyStatus | null }>('/operator/replication', 'GET', undefined, controller.signal)
            .then((next) => !controller.signal.aborted && setCopy(next.continuous))
            .catch((e: unknown) => {
                if (!controller.signal.aborted) {
                    setError(e instanceof Error ? e.message : NO_REASON);
                }
            });
        return () => controller.abort();
    }, []);
    if (copy === null || !ready) {
        return null;
    }
    return (
        <Card className="mt-6" data-slot="continuous-copy">
            <CardHeader>
                <CardTitle>{t('operator.data:copy.title')}</CardTitle>
                <CardDescription>{t('operator.data:copy.description')}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-1 text-sm">
                {error && (
                    <p className="text-destructive">{error === NO_REASON ? t('operator.data:load-failed') : error}</p>
                )}
                {copy && (
                    <>
                        <p className={copy.behind ? 'text-destructive' : undefined}>{sentence(continuousLine(copy))}</p>
                        {copy.lastWriteAt !== undefined && (
                            <p className="text-muted-foreground">
                                {t('operator.data:copy.last-write', { when: when.format(copy.lastWriteAt) })}
                            </p>
                        )}
                    </>
                )}
            </CardContent>
        </Card>
    );
}

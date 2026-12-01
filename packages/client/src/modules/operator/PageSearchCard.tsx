import { useEffect, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { formatNumber, numberFormat } from '@socio/shared/locale';
import type { PageRevisionStats, SearchIndexSizes, SearchStatsView } from '@socio/shared/pages/page-search';

import { useOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

// Units as the reader's locale writes them ("1.5 MB", "12.5 ms"), from Intl.
const mb = numberFormat({ style: 'unit', unit: 'megabyte', unitDisplay: 'short', maximumFractionDigits: 1 });
const ms = numberFormat({ style: 'unit', unit: 'millisecond', unitDisplay: 'short', maximumFractionDigits: 1 });
const megabytes = (bytes: number) => mb.format(bytes / 1024 / 1024);
const millis = (value: number | null) => (value === null ? '–' : ms.format(value));

/** A failure the server gave no reason for: its words are looked up at render, once they're in. */
const NO_REASON = Symbol('no reason');

/** The index's parts, and the earlier versions of pages kept on edits (only here, as counts; search never reads them). */
export function usePageSearchLines() {
    const { t } = useTranslation(['operator.data']);
    return {
        sizes: (sizes: SearchIndexSizes) =>
            t('operator.data:search.sizes', {
                count: sizes.pages,
                words: megabytes(sizes.wordBytes),
                trigram: megabytes(sizes.trigramBytes),
                text: megabytes(sizes.textBytes),
            }),
        revisions: (stats: PageRevisionStats) =>
            t('operator.data:search.revisions', {
                count: stats.revisions,
                pages: t('operator.data:search.pages', { count: stats.pages }),
                size: stats.bytes,
            }),
    };
}

/**
 * Page search over time: each day's searches, how many found nothing or
 * were corrected, their p50, p95 and p99, and the index's sizes then
 * and now. Counts and timings only: the rollup never keeps what anyone
 * searched for.
 */
export function PageSearchCard() {
    const { t } = useTranslation(['operator.data']);
    // The latest t, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const ready = useOnDemand(['operator.data']);
    const lines = usePageSearchLines();
    const [stats, setStats] = useState<SearchStatsView>();
    const [error, setError] = useState<string | typeof NO_REASON>('');
    useEffect(() => {
        const controller = new AbortController();
        api<SearchStatsView>('/operator/page-search', 'GET', undefined, controller.signal)
            .then((next) => !controller.signal.aborted && setStats(next))
            .catch((e: unknown) => {
                if (!controller.signal.aborted) {
                    setError(e instanceof Error ? e.message : NO_REASON);
                }
            });
        return () => controller.abort();
    }, []);
    if (!ready) {
        return null;
    }
    return (
        <Card className="mt-6" data-slot="page-search-stats">
            <CardHeader>
                <CardTitle>{t('operator.data:search.title')}</CardTitle>
                <CardDescription>{t('operator.data:search.description')}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
                {error && (
                    <p className="text-destructive">{error === NO_REASON ? t('operator.data:load-failed') : error}</p>
                )}
                {!stats && !error && <Skeleton className="h-16" />}
                {stats && (
                    <p className="text-muted-foreground" data-slot="page-search-index">
                        {t('operator.data:search.index-now', { sizes: lines.sizes(stats.now) })}
                    </p>
                )}
                {stats?.revisions && (
                    <p className="text-muted-foreground" data-slot="page-revisions-kept">
                        {lines.revisions(stats.revisions)}
                    </p>
                )}
                {stats && !stats.days.length && (
                    <p className="text-muted-foreground">{t('operator.data:search.empty')}</p>
                )}
                {stats && !!stats.days.length && (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>{t('operator.data:search.day')}</TableHead>
                                <TableHead className="text-right">{t('operator.data:search.searches')}</TableHead>
                                <TableHead className="text-right">{t('operator.data:search.nothing-found')}</TableHead>
                                <TableHead className="text-right">{t('operator.data:search.corrected')}</TableHead>
                                <TableHead className="text-right">{t('operator.data:search.p50')}</TableHead>
                                <TableHead className="text-right">{t('operator.data:search.p95')}</TableHead>
                                <TableHead className="text-right">{t('operator.data:search.p99')}</TableHead>
                                <TableHead>{t('operator.data:search.index')}</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {stats.days.map((day) => (
                                <TableRow key={day.day} data-slot="page-search-day">
                                    <TableCell>{day.day}</TableCell>
                                    <TableCell className="text-right">{formatNumber(day.queries)}</TableCell>
                                    <TableCell className="text-right">{formatNumber(day.empty)}</TableCell>
                                    <TableCell className="text-right">{formatNumber(day.corrected)}</TableCell>
                                    <TableCell className="text-right">{millis(day.p50)}</TableCell>
                                    <TableCell className="text-right">{millis(day.p95)}</TableCell>
                                    <TableCell className="text-right">{millis(day.p99)}</TableCell>
                                    <TableCell className="text-muted-foreground">
                                        {day.sizes
                                            ? megabytes(
                                                  day.sizes.wordBytes + day.sizes.trigramBytes + day.sizes.textBytes,
                                              )
                                            : '–'}
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                )}
            </CardContent>
        </Card>
    );
}

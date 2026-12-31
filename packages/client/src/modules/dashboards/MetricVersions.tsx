import { ChevronRight } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { dateTimeFormat } from '@socio/shared/locale';
import type { MetricVersion, MetricVersionsCompared } from '@socio/shared/metrics/api';

import { onDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { useShell } from '../../shell/shell-context';
import { usePeopleNames } from '../dataspace/views/people';

import type { OnRefused } from './MetricDraft';
import { VersionChanges } from './VersionChanges';

import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

/** How many are shown before the person asks for all. */
const FIRST = 5;
const day = dateTimeFormat({ month: 'short', day: 'numeric', year: 'numeric' });

/**
 * The published versions the person reads, newest first, once there are two:
 * when each came out, by whom, and what it says otherwise than an older one of
 * their choice. `answer`: the answer about the metric they are from; what is compared belongs to it too.
 */
export function MetricVersions({
    metric,
    versions,
    answer,
    onRefused,
}: {
    metric: string;
    versions: readonly MetricVersion[];
    answer: object;
    onRefused: OnRefused;
}) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards']);
    const me = useShell().workspace.user.id;
    const [all, setAll] = useState(false);
    /** By version, the older one it is compared with; null while it is closed. The newest is open from the start. */
    const [chosen, setChosen] = useState<Readonly<Record<number, number | null>>>({});
    const id = useId();
    const published = versions.filter(({ status }) => status === 'published');
    const others = [...new Set(published.flatMap(({ publishedBy }) => publishedBy ?? []))].filter((who) => who !== me);
    const names = usePeopleNames(others, {});
    if (published.length < 2) {
        return null;
    }
    return (
        <section className="grid justify-items-start gap-2 border-t pt-4" data-slot="metric-versions">
            <h2 className="font-semibold">{t('dashboards.metrics:versions.title')}</h2>
            <ul className="w-full divide-y text-sm">
                {(all ? published : published.slice(0, FIRST)).map(({ version, publishedAt, publishedBy }, i) => {
                    const older = published.slice(i + 1);
                    const asked = chosen[version];
                    // One that has left the list since isn't compared with any more.
                    const picked = asked && !older.some((one) => one.version === asked) ? older[0]?.version : asked;
                    const from = picked === undefined && i === 0 ? older[0]?.version : (picked ?? undefined);
                    const on = publishedAt === undefined ? '' : day.format(publishedAt);
                    const name = publishedBy && names[publishedBy]?.name;
                    const place = `${id}-${version}`;
                    return (
                        <li key={version} className="grid gap-2 py-2">
                            <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
                                <span className="font-medium">
                                    {t('dashboards.metrics:versions.version', { version })}
                                </span>
                                <span className="text-muted-foreground">
                                    {publishedBy === me
                                        ? t('dashboards.metrics:versions.by-you', { day: on })
                                        : name
                                          ? t('dashboards.metrics:versions.by', { day: on, name })
                                          : t('dashboards.metrics:versions.on', { day: on })}
                                </span>
                                {older.length > 0 && (
                                    <Button
                                        variant="link"
                                        className="group h-auto gap-1 p-0 has-[>svg]:px-0 max-[700px]:min-h-11 max-[700px]:basis-full max-[700px]:justify-start min-[701px]:ml-auto"
                                        aria-expanded={from !== undefined}
                                        aria-controls={place}
                                        aria-label={t('dashboards.metrics:versions.what-in', { version })}
                                        onClick={() =>
                                            setChosen({
                                                ...chosen,
                                                [version]: from === undefined ? older[0]!.version : null,
                                            })
                                        }
                                    >
                                        <ChevronRight
                                            aria-hidden="true"
                                            className="size-4 transition-transform group-aria-expanded:rotate-90"
                                        />
                                        {t('dashboards.metrics:versions.what')}
                                    </Button>
                                )}
                            </div>
                            {older.length > 0 && (
                                <div id={place} hidden={from === undefined} className="grid gap-2">
                                    {from !== undefined && older.length === 1 && (
                                        <p className="text-muted-foreground">
                                            {t('dashboards.metrics:versions.since', { version: from })}
                                        </p>
                                    )}
                                    {from !== undefined && older.length > 1 && (
                                        <label className="flex flex-wrap items-center gap-2 text-muted-foreground">
                                            {t('dashboards.metrics:versions.compared-with')}
                                            <Select
                                                value={String(from)}
                                                onValueChange={(value) =>
                                                    setChosen({ ...chosen, [version]: Number(value) })
                                                }
                                            >
                                                <SelectTrigger
                                                    className="w-auto text-foreground max-[700px]:min-h-11"
                                                    aria-label={t('dashboards.metrics:versions.compared-with')}
                                                >
                                                    <SelectValue />
                                                </SelectTrigger>
                                                <SelectContent>
                                                    {older.map((one) => (
                                                        <SelectItem key={one.version} value={String(one.version)}>
                                                            {t('dashboards.metrics:versions.version', {
                                                                version: one.version,
                                                            })}
                                                        </SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                        </label>
                                    )}
                                    {from !== undefined && (
                                        <Changed {...{ metric, from, answer, onRefused }} to={version} />
                                    )}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
            {!all && published.length > FIRST && (
                <Button variant="outline" className="max-[700px]:min-h-11" onClick={() => setAll(true)}>
                    {t('dashboards.metrics:uses.all', { count: published.length })}
                </Button>
            )}
        </section>
    );
}

interface ChangedProps {
    metric: string;
    from: number;
    to: number;
    answer: object;
    onRefused: OnRefused;
}

function WordedChanged({ metric, from, to, answer, onRefused }: ChangedProps) {
    const { t } = useTranslation(['dashboards.metrics', 'dashboards.newer', 'dashboards']);
    const [read, setRead] = useState<{ of: object; from: number; compared?: MetricVersionsCompared }>();
    const [tries, setTries] = useState(0);
    useEffect(() => {
        const ended = new AbortController();
        const at = `/metrics/${encodeURIComponent(metric)}/versions/compare`;
        api<MetricVersionsCompared>(at, 'POST', { from, to }, ended.signal).then(
            (compared) => !ended.signal.aborted && setRead({ of: answer, from, compared }),
            (failure: unknown) => {
                // Not theirs to read any more: the page is read again, once, and the list with it.
                if (!ended.signal.aborted && !onRefused(failure)) {
                    setRead({ of: answer, from });
                }
            },
        );
        return () => ended.abort();
    }, [metric, from, to, answer, onRefused, tries]);
    const now = read?.of === answer && read.from === from ? read : undefined;
    if (!now) {
        return <Skeleton aria-hidden="true" className="h-5 w-72 max-w-full" />;
    }
    if (!now.compared) {
        return (
            <div role="alert" className="flex flex-wrap items-center gap-3">
                <p>{t('dashboards.metrics:versions.error')}</p>
                <Button
                    variant="outline"
                    size="sm"
                    className="max-[700px]:min-h-11"
                    onClick={() => {
                        setRead(undefined);
                        setTries((n) => n + 1);
                    }}
                >
                    {t('dashboards:page.retry')}
                </Button>
            </div>
        );
    }
    const { changes, hidden } = now.compared;
    return changes ? (
        <VersionChanges changes={changes} />
    ) : (
        <p>{t('dashboards.newer:changes-hidden', { version: hidden! })}</p>
    );
}

const Changed = onDemand(['dashboards.newer'], WordedChanged);

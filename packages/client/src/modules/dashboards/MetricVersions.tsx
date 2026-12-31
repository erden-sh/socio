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
import { Skeleton } from '@/components/ui/skeleton';

/** How many are shown before the person asks for all. */
const FIRST = 5;
const day = dateTimeFormat({ month: 'short', day: 'numeric', year: 'numeric' });

/**
 * The published versions the person reads, newest first, once there are two:
 * when each came out, by whom, and what it says otherwise than the one before
 * it. `answer`: the answer about the metric they are from; what is compared belongs to it too.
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
    /** Those they opened or closed. The newest is open from the start. */
    const [chosen, setChosen] = useState<Readonly<Record<number, boolean>>>({});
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
                    /** The one before it that they may read. */
                    const before = published[i + 1]?.version;
                    const open = chosen[version] ?? i === 0;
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
                                {before !== undefined && (
                                    <Button
                                        variant="link"
                                        className="group h-auto gap-1 p-0 has-[>svg]:px-0 max-[700px]:min-h-11 max-[700px]:basis-full max-[700px]:justify-start min-[701px]:ml-auto"
                                        aria-expanded={open}
                                        aria-controls={place}
                                        aria-label={t('dashboards.metrics:versions.what-in', { version })}
                                        onClick={() => setChosen({ ...chosen, [version]: !open })}
                                    >
                                        <ChevronRight
                                            aria-hidden="true"
                                            className="size-4 transition-transform group-aria-expanded:rotate-90"
                                        />
                                        {t('dashboards.metrics:versions.what')}
                                    </Button>
                                )}
                            </div>
                            {before !== undefined && (
                                <div id={place} hidden={!open} className="grid gap-2">
                                    {open && (
                                        <>
                                            {/* One between them isn't theirs to read. */}
                                            {before < version - 1 && (
                                                <p className="text-muted-foreground">
                                                    {t('dashboards.metrics:versions.since', { version: before })}
                                                </p>
                                            )}
                                            <Changed {...{ metric, answer, onRefused }} from={before} to={version} />
                                        </>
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

import { Search } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { useRangeWords } from '@socio/plugin-ui/blocks';
import { formatFigure } from '@socio/shared/dashboards/blocks';
import { unitColumn } from '@socio/shared/dashboards/explain-lines';
import { rangeDays } from '@socio/shared/dashboards/range';
import { datesText } from '@socio/shared/dashboards/range-lines';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';
import { daysText } from '@socio/shared/locale';
import {
    METRIC_API_LIMITS,
    type MetricListItem,
    type MetricListResponse,
    type MetricSummary,
} from '@socio/shared/metrics/api';

import { useErrorText } from '../../i18n/error-text';
import { onDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { useShell } from '../../shell/shell-context';
import { askableSocios, openAsk } from '../ask/ask-context';
import { usePeopleNames } from '../dataspace/views/people';

import { FigureReads, useListedFigure } from './metric-figure';
import { NewerPartsLine } from './NewerPartsLine';
import './add-block.css';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

/** Metrics a page of the list has. */
const PAGE = 20;
/** Typing asks once it pauses. */
const SEARCH_WAIT_MS = 250;

export interface MetricListProps {
    /** The dates the page shows its figures for, and the zone its days are in, where it is known. */
    range: QueryWindow;
    timeZone?: string;
    /** The version of a metric the dashboard uses already. */
    versionOn: (metric: string) => number | undefined;
    /** Whether others see what is added at once: a draft can't go there. */
    live: boolean;
    /** `version`: the one a block would use. */
    onPick: (metric: MetricSummary, version: number) => void;
    /** Before the person goes to a socio instead. */
    onAsk: () => void;
}

/**
 * The metrics a person may use, to pick one for a block: its name, meaning and
 * the kind of money it is, with its figure over the dashboard's dates. The list
 * comes first; each figure comes when it is there.
 */
function WordedMetricList({ range, timeZone, versionOn, live, onPick, onAsk }: MetricListProps) {
    const { t } = useTranslation(['dashboards.add', 'dashboards']);
    const errorText = useErrorText(['metrics', 'dataspace']);
    const said = useRangeWords();
    const { workspace } = useShell();
    const [typed, setTyped] = useState('');
    const words = typed.trim();
    /** The list asked for, by its words and the dashboard's status, which orders it. Asked for again later, it is another. */
    const [list, setList] = useState({ words, live });
    if (list.words !== words || list.live !== live) {
        setList({ words, live });
    }
    const [found, setFound] = useState<{ list: typeof list; metrics: MetricListItem[]; next?: string }>();
    const [failure, setFailure] = useState<unknown>();
    const [tries, setTries] = useState(0);
    /** Where the next page starts, in the list it is a place in. */
    const [more, setMore] = useState<{ list: typeof list; after: string }>();
    const after = more?.list === list ? more.after : undefined;
    const current = found?.list === list;
    const reads = useRef<FigureReads>(undefined);
    reads.current ??= new FigureReads();
    /** Whether anything was found before: the first answer comes without a pause. */
    const started = useRef(false);

    useEffect(() => {
        const ended = new AbortController();
        const query = new URLSearchParams({
            // By name, and last what this dashboard can't take: the server knows, so no row moves when its figure comes.
            pick: list.live ? 'published' : 'draft',
            limit: String(PAGE),
            ...(list.words ? { q: list.words } : {}),
            ...(after ? { after } : {}),
        });
        const ask = () => {
            started.current = true;
            api<MetricListResponse>(`/metrics?${query.toString()}`, 'GET', undefined, ended.signal).then(
                ({ metrics, next }) => {
                    if (ended.signal.aborted) {
                        return;
                    }
                    setFailure(undefined);
                    setFound((before) => ({
                        list,
                        metrics: after && before?.list === list ? [...before.metrics, ...metrics] : metrics,
                        ...(next ? { next } : {}),
                    }));
                },
                (error: unknown) => !ended.signal.aborted && setFailure(error),
            );
        };
        const timer = setTimeout(ask, started.current && !after ? SEARCH_WAIT_MS : 0);
        return () => {
            clearTimeout(timer);
            ended.abort();
        };
    }, [list, after, tries]);

    const none = found && !found.list.words && !found.metrics.length;
    if (none && !failure && !words) {
        const socios = askableSocios(workspace.dots).length > 0;
        return (
            <div className="add-block-none" data-slot="metrics-none">
                <h3>{t('dashboards.add:none.title')}</h3>
                <p>{t(socios ? 'dashboards.add:none.line-socio' : 'dashboards.add:none.line')}</p>
                {socios && (
                    <Button
                        onClick={() => {
                            onAsk();
                            openAsk({ draft: t('dashboards.add:none.prompt') });
                        }}
                    >
                        {t('dashboards.add:none.ask')}
                    </Button>
                )}
            </div>
        );
    }
    const dates = said(datesText(range));
    const own = typeof range === 'object' && 'between' in range;
    const days = own || !timeZone ? undefined : rangeDays(range, timeZone);
    return (
        <div className="add-block-list">
            <label className="grid gap-1 text-xs text-muted-foreground">
                {t('dashboards.add:find')}
                <span className="relative">
                    <Search
                        aria-hidden="true"
                        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
                    />
                    <Input
                        type="search"
                        className="pl-9 text-foreground max-[700px]:h-11"
                        maxLength={METRIC_API_LIMITS.words}
                        value={typed}
                        onChange={(event) => {
                            setTyped(event.target.value);
                        }}
                    />
                </span>
            </label>
            <p role="status" className="sr-only">
                {words && found && current
                    ? found.next
                        ? t('dashboards.add:found-more', { count: found.metrics.length })
                        : t('dashboards.add:found', { count: found.metrics.length })
                    : ''}
            </p>
            {failure ? (
                <div role="alert" className="grid justify-items-start gap-2 text-sm">
                    <p className="text-destructive">{errorText(failure, t('dashboards.add:error'))}</p>
                    <Button variant="outline" size="sm" onClick={() => setTries((n) => n + 1)}>
                        {t('dashboards:page.retry')}
                    </Button>
                </div>
            ) : !found ? (
                <div aria-busy="true" className="grid gap-4">
                    <span className="sr-only">{t('dashboards.add:loading')}</span>
                    <Skeleton className="h-14" />
                    <Skeleton className="h-14" />
                    <Skeleton className="h-14" />
                </div>
            ) : !found.metrics.length ? (
                <p className="text-sm text-muted-foreground">{t('dashboards.add:no-match')}</p>
            ) : (
                <>
                    <p className="add-block-dates">
                        {days
                            ? t('dashboards.add:figures-days', { dates, days: daysText(days.from, days.to) })
                            : t('dashboards.add:figures', { dates })}
                    </p>
                    <ul aria-busy={!current}>
                        {found.metrics.map((metric) => (
                            <MetricRow
                                key={metric.metric}
                                metric={metric}
                                reads={reads.current!}
                                version={versionOn(metric.metric) ?? metric.version}
                                range={range}
                                {...(timeZone ? { timeZone } : {})}
                                live={live}
                                onPick={onPick}
                            />
                        ))}
                    </ul>
                    {found.next && (
                        // Off while another list is on its way: the next page is this one's.
                        <Button
                            variant="outline"
                            disabled={!current}
                            onClick={() => setMore({ list, after: found.next! })}
                        >
                            {t('dashboards.add:more')}
                        </Button>
                    )}
                </>
            )}
        </div>
    );
}

function MetricRow({
    metric: listed,
    reads,
    version,
    range,
    timeZone,
    live,
    onPick,
}: Pick<MetricListProps, 'range' | 'timeZone' | 'live' | 'onPick'> & {
    metric: MetricListItem;
    reads: FigureReads;
    version: number;
}) {
    const { t } = useTranslation(['dashboards.add', 'dashboards']);
    const me = useShell().workspace.user.id;
    const known = listed.version === version ? listed.cannotAdd : undefined;
    const { row, figure } = useListedFigure(reads, listed, version, range, timeZone, !!known);
    const answer = typeof figure === 'object' ? figure : undefined;
    // The dashboard may use an earlier version, whose words may be others.
    const metric = answer?.metric ?? listed;
    const changed = known === 'unit_changed' || figure === 'unit-changed';
    const mine = listed.ownerUserId === me;
    const owner = usePeopleNames(changed && !mine ? [listed.ownerUserId] : [], {})[listed.ownerUserId]?.name;
    const draft = listed.version === version && listed.status === 'draft';
    const why = useId();
    const refused =
        draft && live
            ? t('dashboards.add:row.draft')
            : changed
              ? mine
                  ? t('dashboards.add:row.unit-changed-own')
                  : owner
                    ? t('dashboards.add:row.unit-changed-owner', { name: owner })
                    : t('dashboards.add:row.unit-changed')
              : undefined;
    const basis = metric.unit.unit === 'money' ? metric.unit.basis : undefined;
    // A ratio over a level in the past is no figure a block would show: a block over one has dates that end today.
    const value = answer && !answer.sample ? answer.value : undefined;
    return (
        <li ref={row}>
            <button
                type="button"
                className="add-block-metric"
                aria-disabled={refused ? true : undefined}
                aria-describedby={refused ? why : undefined}
                onClick={() => !refused && onPick(metric, version)}
            >
                <span className="add-block-name">
                    {metric.label}
                    {basis && <Badge variant="secondary">{t(`dashboards:explain.basis.${basis}`)}</Badge>}
                    {draft && <Badge variant="outline">{t('dashboards:list.draft')}</Badge>}
                </span>
                {!refused && typeof value === 'number' && (
                    <span className="add-block-value">
                        {formatFigure(value, unitColumn(metric.unit))}
                        {metric.kind === 'balance' && <small>{t('dashboards.add:row.now')}</small>}
                    </span>
                )}
                {!refused && figure === 'waiting' && <Skeleton aria-hidden="true" className="h-5 w-16" />}
                <span className="add-block-meaning">{metric.meaning}</span>
                {!refused && value === null && (
                    <span className="add-block-note">
                        {t(`dashboards:explain.empty.${answer!.empty ?? 'unknown'}`)}
                    </span>
                )}
            </button>
            {refused && (
                <p id={why} className="add-block-note">
                    {refused}
                </p>
            )}
            <NewerPartsLine ratio={metric} parts={listed.newerParts} className="add-block-note" />
        </li>
    );
}

export const MetricList = onDemand(['dashboards.add'], WordedMetricList);

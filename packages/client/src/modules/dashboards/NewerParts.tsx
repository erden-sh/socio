import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import { useNoteWords } from '@socio/plugin-ui/blocks';
import { formatDays, formatFigure } from '@socio/shared/dashboards/blocks';
import { unitColumn } from '@socio/shared/dashboards/explain-lines';
import { recordedDay } from '@socio/shared/dashboards/recorded-notes';
import type { MetricNewerParts, NewerPart } from '@socio/shared/metrics/api';
import type {
    ComparedNewerPart,
    ComparePartsResponse,
    PartsComparison,
    PartsFigure,
    PartsWay,
} from '@socio/shared/metrics/compare-parts';
import { MODULE_IDS } from '@socio/shared/modules';

import { watchReturns } from '../../hooks/use-tab-refresh';
import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { useCrumbTitle } from '../../shell/crumb-title';
import { WorkspacePage } from '../../views/WorkspacePage';

import { AboutMetric } from './AboutMetric';
import { metricPath } from './DashboardsNav';
import { useDifference } from './difference';
import { isNoMetric, PageUnavailable } from './PageUnavailable';
import { isOver, Problems, usePublishParts } from './publish-parts';
import { VersionChanges } from './VersionChanges';
import './compare.css';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';

const CARD = 'grid gap-4 rounded-2xl border bg-card p-5 [overflow-wrap:anywhere]';
/** What was looked at isn't so any more: that alone, or that their press did nothing too. */
type Changed = 'shown' | 'not-saved' | 'not-published';

const compare = (path: string, signal: AbortSignal) =>
    api<ComparePartsResponse>(`${path}/compare`, 'POST', undefined, signal).catch((failure: unknown) => ({ failure }));

/**
 * A ratio whose parts have newer versions, for its owner: its figures as it is
 * and over each of them, and what they count differently. An answer changes only
 * what it was asked about, and only while the page shows what it was asked for (`showing`). What they decide goes
 * back with the comparison they decide by (`of`): where that isn't so any more, nothing is saved and they look again.
 */
export function NewerParts({ name }: { name: string }) {
    const { t } = useTranslation(['dashboards.newer', 'dashboards']);
    const errorText = useErrorText(['metrics', 'dataspace']);
    const path = `/metrics/${encodeURIComponent(name)}/newer-parts`;
    const [found, setFound] = useState<Pick<ComparePartsResponse, 'comparison'> | { failure: unknown }>();
    /** The parts they chose to take at the newer version. */
    const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
    const showing = useRef<AbortController>(undefined);
    /** The parts whose Keep or Undo isn't answered yet: until then theirs can't be pressed again, so no two cross. */
    const [waiting, setWaiting] = useState<ReadonlySet<string>>(new Set());
    /** What they are told of a page that isn't what they opened. */
    const [changed, setChanged] = useState<Changed>();
    const shown = useRef(found);
    useEffect(() => {
        shown.current = found;
    }, [found]);
    /** The look on coming back to the tab. */
    const looking = useRef<AbortController>(undefined);
    const load = useCallback(
        async (why?: Changed) => {
            looking.current?.abort();
            showing.current?.abort();
            const { signal } = (showing.current = new AbortController());
            setFound(undefined);
            setTicked(new Set());
            setChanged(why);
            const answer = await compare(path, signal);
            if (!signal.aborted) {
                setFound(answer);
            }
        },
        [path],
    );
    useEffect(() => {
        void load();
        return () => {
            looking.current?.abort();
            showing.current?.abort();
        };
    }, [load]);
    const comparison = found && 'comparison' in found ? found.comparison : undefined;
    /** Once they press, what was being looked for is of before. */
    const begin = useCallback(() => {
        looking.current?.abort();
        setChanged(undefined);
    }, []);
    const over = useCallback(() => load('not-published'), [load]);
    const publish = usePublishParts(path, comparison, ticked, { showing, begin, over, reload: load });
    /** Back at the tab, the figures are read again under what is shown, and what isn't so any more goes. */
    const pending = waiting.size > 0 || publish.busy;
    useEffect(() => {
        if (pending) {
            return;
        }
        return watchReturns(() => {
            const before = shown.current;
            if (!before || 'failure' in before) {
                return;
            }
            looking.current?.abort();
            const { signal } = (looking.current = new AbortController());
            void compare(path, signal).then((now) => {
                if (signal.aborted || ('failure' in now && !isOver(now.failure))) {
                    return;
                }
                if ('failure' in now || now.comparison?.of !== before.comparison?.of) {
                    setChanged('shown');
                    setTicked(new Set());
                }
                setFound(now);
            });
        });
    }, [pending, path]);
    useCrumbTitle(name, comparison?.label ?? '');

    const page = { slot: 'newer-parts', module: MODULE_IDS.dashboards, title: t('dashboards.newer:title') };
    const since = changed && (
        <p role="alert" className="text-sm">
            {changed !== 'shown' && `${t(`dashboards.newer:parts.${changed}`)} `}
            {t('dashboards.newer:parts.changed')}
        </p>
    );
    // Where they were at something, they read what became of it instead.
    if (!changed && found && 'failure' in found && isNoMetric(found.failure)) {
        return <PageUnavailable />;
    }
    if (!comparison) {
        return (
            <WorkspacePage {...page}>
                {found && since && <div className="mb-3">{since}</div>}
                {!found ? (
                    <div aria-busy="true">
                        <span className="sr-only">{t('dashboards.newer:parts.loading')}</span>
                        <Skeleton className="h-96 max-w-3xl" />
                    </div>
                ) : 'failure' in found ? (
                    <div role="alert" className="grid justify-items-start gap-3 text-sm">
                        <p className="text-destructive">{errorText(found.failure, t('dashboards.newer:error'))}</p>
                        <Button variant="outline" className="max-[700px]:min-h-11" onClick={() => void load()}>
                            {t('dashboards:page.retry')}
                        </Button>
                    </div>
                ) : (
                    <div className="grid gap-3 text-sm">
                        <p>{t('dashboards.newer:parts.nothing')}</p>
                        <Link to={metricPath(name)} className="font-medium underline underline-offset-4">
                            {t('dashboards.newer:parts.back')}
                        </Link>
                    </div>
                )}
            </WorkspacePage>
        );
    }
    const { label, parts, ways, unsteady } = comparison;
    const tick = (metric: string, is: boolean) => {
        // Over what is ticked by now: keeping a version unticks it once the server has answered.
        setTicked((now) => {
            const next = new Set(now);
            next[is ? 'add' : 'delete'](metric);
            return next;
        });
    };
    const keep = async ({ metric, newer }: NewerPart, kept: boolean) => {
        const { signal } = showing.current!;
        begin();
        setWaiting((now) => new Set([...now, metric]));
        const answer = await api<MetricNewerParts>(path, 'PUT', {
            keep: { [metric]: kept ? newer : null },
            of: comparison.of,
        }).catch((failure: unknown) => ({ failure }));
        setWaiting((now) => new Set([...now].filter((one) => one !== metric)));
        if (signal.aborted) {
            return;
        }
        if ('failure' in answer && isOver(answer.failure)) {
            await load('not-saved');
            return;
        }
        if ('failure' in answer) {
            toast.error(errorText(answer.failure, t('dashboards.newer:keep-error')));
            return;
        }
        if (kept) {
            tick(metric, false);
        }
        const told = answer.newerParts.find((part) => part.metric === metric)?.kept;
        setFound((now) =>
            now && 'comparison' in now && now.comparison
                ? {
                      comparison: {
                          ...now.comparison,
                          parts: now.comparison.parts.map(({ kept: was, ...part }) => {
                              const is = part.metric === metric ? told : was;
                              return { ...part, ...(is ? { kept: is } : {}) };
                          }),
                      },
                  }
                : now,
        );
    };
    const both = parts.length > 1 ? ways.at(-1) : undefined;
    return (
        <WorkspacePage {...page} description={t('dashboards.newer:parts.description', { label, count: parts.length })}>
            <div className="grid max-w-3xl gap-4 text-sm">
                {since}
                <AboutMetric metric={name} label={label} />
                {publish.draft}
                {unsteady && (
                    <div className="grid justify-items-start gap-2">
                        <p>{t('dashboards.newer:unsteady')}</p>
                        <Button variant="outline" className="max-[700px]:min-h-11" onClick={() => void load()}>
                            {t('dashboards.newer:again')}
                        </Button>
                    </div>
                )}
                {/* What is wrong with it either way, each card says of its own. */}
                {!ways[0]!.unit && (
                    <Problems
                        heading={t('dashboards.newer:parts.no-figures')}
                        problems={ways[0]!.problems}
                        label={label}
                    />
                )}
                {parts.map((part, i) => (
                    <Part
                        key={part.metric}
                        {...{ part, comparison }}
                        way={ways[i + 1]!}
                        waiting={publish.busy || waiting.has(part.metric)}
                        onKeep={(kept) => void keep(part, kept)}
                        ticked={ticked.has(part.metric)}
                        disabled={publish.busy || !publish.canTake(part.metric)}
                        onTick={(is) => tick(part.metric, is)}
                    />
                ))}
                {both && (
                    <section aria-labelledby="newer-parts-both" className={CARD}>
                        <h2 id="newer-parts-both" className="text-base font-semibold">
                            {t('dashboards.newer:parts.both')}
                        </h2>
                        <WayFigures
                            comparison={comparison}
                            way={both}
                            heading={t('dashboards.newer:parts.with-both')}
                        />
                    </section>
                )}
                {publish.bar}
            </div>
        </WorkspacePage>
    );
}

/** One part: the ratio over its newer version, what that counts differently, and whether to hear of it again. */
function Part({
    part,
    comparison,
    way,
    ticked,
    disabled,
    waiting,
    onTick,
    onKeep,
}: {
    part: ComparedNewerPart;
    comparison: PartsComparison;
    way: PartsWay;
    ticked: boolean;
    /** The ratio can't be published with it. */
    disabled: boolean;
    /** For an answer: of its own Keep or Undo, or of publishing. */
    waiting: boolean;
    onTick: (ticked: boolean) => void;
    onKeep: (keep: boolean) => void;
}) {
    const { t } = useTranslation(['dashboards.newer']);
    const { label, version, newer, changes, kept } = part;
    return (
        <section aria-label={label} className={CARD}>
            <div className="grid gap-1">
                <h2 className="text-base font-semibold">{label}</h2>
                <p className="text-muted-foreground">
                    {t('dashboards.newer:parts.uses', { ratio: comparison.label, version, newer })}
                </p>
                <AboutMetric metric={part.metric} label={label} />
            </div>
            <WayFigures
                comparison={comparison}
                way={way}
                heading={t('dashboards.newer:parts.with', { version: newer })}
            />
            <div className="grid gap-2">
                <h3 className="font-medium">{t('dashboards.newer:changes', { version: newer })}</h3>
                {changes ? (
                    <VersionChanges changes={changes} />
                ) : (
                    <p>{t('dashboards.newer:changes-hidden', { version })}</p>
                )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                <p role="status" className="w-full empty:hidden">
                    {kept && t('dashboards.newer:kept', { version, next: newer + 1 })}
                </p>
                {/* oxlint-disable-next-line jsx-a11y/label-has-associated-control -- Checkbox renders its button inside */}
                <label className="flex min-h-11 items-center gap-2 font-medium">
                    <Checkbox
                        checked={ticked}
                        disabled={disabled}
                        onCheckedChange={(is) => onTick(is === true)}
                        aria-label={t('dashboards.newer:parts.use-of', { version: newer, label })}
                    />
                    {t('dashboards.newer:parts.use', { version: newer })}
                </label>
                <Button
                    variant="outline"
                    size="sm"
                    className="max-[700px]:min-h-11"
                    aria-label={
                        kept
                            ? t('dashboards.newer:undo-of', { label })
                            : t('dashboards.newer:keep-of', { version, label })
                    }
                    disabled={waiting}
                    onClick={() => onKeep(!kept)}
                >
                    {kept ? t('dashboards.newer:undo') : t('dashboards.newer:keep', { version })}
                </Button>
            </div>
        </section>
    );
}

/** The ratio's figures as it is and this way, over each of the dates, and what keeps this way from being published. */
function WayFigures({ comparison, way, heading }: { comparison: PartsComparison; way: PartsWay; heading: string }) {
    const { t } = useTranslation(['dashboards.newer', 'dashboards']);
    const note = useNoteWords('recorded');
    const difference = useDifference();
    const { label, periods, ways, unsteady } = comparison;
    const sides = [ways[0]!, way];
    const headings = [t('dashboards.newer:parts.now'), heading];
    const today = periods[0]!.to;
    const valueOf = (figure: PartsFigure | undefined) => (figure && 'value' in figure ? figure.value : null);
    /** Why there is none, or of which day it is: under the dates, as the figures have no room for it. */
    const noteOf = (figure: PartsFigure | undefined) => {
        if (!figure || 'failed' in figure) {
            return undefined;
        }
        const { value, empty, sample } = figure;
        if (value === null) {
            return t(`dashboards:explain.empty.${empty ?? 'unknown'}`);
        }
        return sample && 'sampledOn' in sample
            ? note({ key: sample.ofPart ? 'uses' : 'on', values: { day: recordedDay(sample.sampledOn, today) } })
            : undefined;
    };
    return (
        <div className="grid gap-2">
            <table className="compared">
                <thead>
                    <tr>
                        <th scope="col">
                            <span className="sr-only">{t('dashboards.newer:dates')}</span>
                        </th>
                        {[...headings, t('dashboards.newer:difference')].map((words) => (
                            <th key={words} scope="col">
                                {words}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {periods.map(({ period, from, to }, i) => {
                        const figures = sides.map((side) => side.figures?.[i]);
                        const columns = sides.map(({ unit }) => unit && unitColumn(unit));
                        const [was, is] = figures.map(valueOf);
                        const notes = figures.map(noteOf);
                        const alike = notes[0] !== undefined && notes[0] === notes[1];
                        return (
                            <tr key={period}>
                                <th scope="row">
                                    <span>{t(`dashboards:range.${period}`)}</span>
                                    <span className="compared-quiet">{formatDays(from, to)}</span>
                                    {alike && <span className="compared-quiet">{notes[0]}</span>}
                                    {notes.map(
                                        (words, side) =>
                                            words &&
                                            !alike && (
                                                <span key={headings[side]} className="compared-quiet">
                                                    {t('dashboards.newer:parts.note', {
                                                        side: headings[side]!,
                                                        note: words,
                                                    })}
                                                </span>
                                            ),
                                    )}
                                    {figures.some((figure) => figure && 'asOf' in figure) && (
                                        <span className="compared-quiet">{t('dashboards.newer:parts.as-of')}</span>
                                    )}
                                </th>
                                {figures.map((figure, side) => {
                                    const value = valueOf(figure);
                                    return (
                                        <td key={headings[side]} data-label={headings[side]}>
                                            {figure && 'failed' in figure
                                                ? t('dashboards.newer:failed')
                                                : value === null
                                                  ? '–'
                                                  : formatFigure(value, columns[side])}
                                        </td>
                                    );
                                })}
                                <td data-label={t('dashboards.newer:difference')}>
                                    {unsteady ? '–' : difference([was!, columns[0]], [is!, columns[1]])}
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
            <Problems heading={t('dashboards.newer:parts.cant')} problems={way.problems} label={label} />
        </div>
    );
}

import { useCallback, useEffect, useRef, useState } from 'react';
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
import { api, ApiError } from '../../lib/api';
import { useCrumbTitle } from '../../shell/crumb-title';
import { WorkspacePage } from '../../views/WorkspacePage';

import { useDifference } from './difference';
import { useProblemLine } from './problem-line';
import { VersionChanges } from './VersionChanges';
import './compare.css';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

const CARD = 'grid gap-4 rounded-2xl border bg-card p-5 [overflow-wrap:anywhere]';
/** Refused for what is so now, and not for a slow line or a busy server: what the page shows isn't so any more. */
const isOver = (failure: unknown) => failure instanceof ApiError && [403, 404, 409].includes(failure.status);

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
    const showing = useRef<AbortController>(undefined);
    /** The parts whose Keep or Undo isn't answered yet: until then theirs can't be pressed again, so no two cross. */
    const [waiting, setWaiting] = useState<ReadonlySet<string>>(new Set());
    /** What they are told of a page that isn't what they opened: that alone, or that their press did nothing too. */
    const [changed, setChanged] = useState<'shown' | 'not-saved'>();
    const shown = useRef(found);
    useEffect(() => {
        shown.current = found;
    }, [found]);
    /** The look on coming back to the tab. */
    const looking = useRef<AbortController>(undefined);
    const load = useCallback(
        async (why?: 'not-saved') => {
            looking.current?.abort();
            showing.current?.abort();
            const { signal } = (showing.current = new AbortController());
            setFound(undefined);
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
    /** Back at the tab, the figures are read again under what is shown, and what isn't so any more goes. */
    const pending = waiting.size > 0;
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
                }
                setFound(now);
            });
        });
    }, [pending, path]);
    const comparison = found && 'comparison' in found ? found.comparison : undefined;
    useCrumbTitle(name, comparison?.label ?? '');

    const page = { slot: 'newer-parts', module: MODULE_IDS.dashboards, title: t('dashboards.newer:title') };
    const since = changed && (
        <p role="alert" className="text-sm">
            {changed === 'not-saved' && `${t('dashboards.newer:parts.not-saved')} `}
            {t('dashboards.newer:parts.changed')}
        </p>
    );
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
                    <p className="text-sm">{t('dashboards.newer:parts.nothing')}</p>
                )}
            </WorkspacePage>
        );
    }
    const { label, parts, ways, unsteady } = comparison;
    const keep = async ({ metric, newer }: NewerPart, kept: boolean) => {
        const { signal } = showing.current!;
        looking.current?.abort();
        setChanged(undefined);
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
                    <Problems heading={t('dashboards.newer:parts.no-figures')} way={ways[0]!} label={label} />
                )}
                {parts.map((part, i) => (
                    <Part
                        key={part.metric}
                        {...{ part, comparison }}
                        way={ways[i + 1]!}
                        waiting={waiting.has(part.metric)}
                        onKeep={(kept) => void keep(part, kept)}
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
            </div>
        </WorkspacePage>
    );
}

/** One part: the ratio over its newer version, what that counts differently, and whether to hear of it again. */
function Part({
    part,
    comparison,
    way,
    waiting,
    onKeep,
}: {
    part: ComparedNewerPart;
    comparison: PartsComparison;
    way: PartsWay;
    waiting: boolean;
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
            <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
                <p role="status" className="w-full empty:hidden">
                    {kept && t('dashboards.newer:kept', { version, next: newer + 1 })}
                </p>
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
            <Problems heading={t('dashboards.newer:parts.cant')} way={way} label={label} />
        </div>
    );
}

/** What is wrong with a way, a line each; the sentences name the metric a problem is of, and each is of the ratio. */
function Problems({ heading, way, label }: { heading: string; way: PartsWay; label: string }) {
    const line = useProblemLine();
    const problems = way.problems.map((problem) => ({ ...problem, params: { ...problem.params, label } }));
    return problems.length === 0 ? null : (
        <div className="grid gap-1">
            <p>{heading}</p>
            <ul className="grid list-disc gap-1 pl-5">
                {[...new Set(problems.map(line))].map((words) => (
                    <li key={words}>{words}</li>
                ))}
            </ul>
        </div>
    );
}

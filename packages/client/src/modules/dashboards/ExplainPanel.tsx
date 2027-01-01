import { LockKeyhole } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    BlockState,
    KindOfMoney,
    type ExplainAsked,
    useAskedFigure,
    useNewerFigure,
    useRecountWords,
} from '@socio/plugin-ui/blocks';
import {
    DASHBOARD_DATED_LEVELS,
    type DashboardMetricInfo,
    type DashboardMetricsInfo,
} from '@socio/shared/dashboards/api';
import { formatDayOf, formatDays, formatExact, formatFigure, formatMoment } from '@socio/shared/dashboards/blocks';
import type { DashboardExplainResponse, ExplainedFigure, ExplainedRead } from '@socio/shared/dashboards/explain';
import { figureLines, unitColumn, type FigureLine } from '@socio/shared/dashboards/explain-lines';
import {
    changedText,
    filterText,
    hasRecorded,
    isOfNow,
    isPlainRead,
    isSoFar,
    lackingTexts,
    noFigureText,
    sameFigure,
} from '@socio/shared/dashboards/explain-words';
import type { LackingParts } from '@socio/shared/dashboards/missing-lines';
import type { ParamValues } from '@socio/shared/dashboards/resolve';
import type { ClosedRange } from '@socio/shared/dataset-query/dates';
import type { SpecCell } from '@socio/shared/dataset-query/result';
import type { FilterNode } from '@socio/shared/dataset-query/spec';
import { canonicalJson } from '@socio/shared/metrics/definition';
import type { MetricUnit } from '@socio/shared/metrics/units';
import { jsonTokens } from '@socio/shared/text/json-tokens';

import { useErrorText } from '../../i18n/error-text';
import { useInlinedOrOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { usePeopleNames } from '../dataspace/views/people';

import { AboutMetric } from './AboutMetric';
import { useAskWho } from './ask-who';
import { useReaderWords } from './block-error';
import { explainAt, isRowGone, isTooLongAgo, type ExplainedOn, type FigureAsked } from './explain-asked';
import { ExplainQuery } from './ExplainQuery';
import { RecordedFigure, RecordedPart, useExplainWords } from './ExplainRecorded';
import { ExplainRows } from './ExplainRows';
import { askNewerFigure } from './newer-figure';
import { NewerPartsLine } from './NewerPartsLine';
import { CompareLink } from './NewerVersions';
import './explain.css';

import { Badge } from '@/components/ui/badge';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useIsMobile } from '@/hooks/use-mobile';

export interface ExplainPanelProps {
    on: ExplainedOn;
    /** What someone asked about; nothing while the panel is closed. */
    asked: ExplainAsked | undefined;
    info: DashboardMetricsInfo;
    /** The version the page's figures are of, a metric's own as `aloneVersion` has it; undefined when they couldn't be read. */
    version: number | undefined;
    params: ParamValues;
    /** Whose the dashboard is: whom to ask that it be changed. */
    owner?: string;
    /** Whether the person may change it themselves. */
    canEdit?: boolean;
    /** The page is waiting for its own figures: what to ask about isn't settled yet. */
    waiting: boolean;
    /** The figure the page shows, in the row with this key if there is one, or undefined when it shows none to compare with. */
    shown: (block: string, metric: string, row?: string) => SpecCell | undefined;
    /** The figure of the column that the block's figure is compared with, and its days; nothing without those. */
    compared?: (
        block: string,
        metric: string,
        comparison: string,
    ) => { days: ClosedRange; value: SpecCell } | undefined;
    /** When the block's figures on the page were read; undefined when it shows none. */
    readAt: (block: string) => number | undefined;
    /** The block's figure has changed since. */
    onChanged: (block: string) => void;
    /** Someone saved the dashboard since. */
    onNewer: () => void;
    /** The server refused it: the page checks that the dashboard may still be read. */
    onRefused: (error: unknown) => void;
    onClose: () => void;
}

const numberOf = (value: SpecCell) => (value === null ? null : Number(value));

/**
 * How a dashboard's figure is worked out: beside the page on a wide screen,
 * over it from below on a narrow one. It asks the server only when opened, and
 * no longer once closed.
 */
export function ExplainPanel(props: ExplainPanelProps) {
    const { info, onClose } = props;
    // Someone may save the dashboard while the panel is open: only what its block still shows can be asked about.
    const metrics = props.asked?.metrics.filter((metric) => {
        const is = info.names[metric];
        return info.blocks[props.asked!.block]?.includes(metric) && !!is && !('gone' in is);
    });
    const asked = props.asked && metrics?.length ? { ...props.asked, metrics } : undefined;
    const removed = !!props.asked && !asked;
    useEffect(() => {
        if (removed) {
            onClose();
        }
    }, [removed, onClose]);
    const narrow = useIsMobile();
    // What it was about stays while it slides away, and the button gets the focus back.
    const last = useRef<ExplainAsked>(undefined);
    last.current = asked ?? last.current;
    return (
        <Sheet open={!!asked} onOpenChange={(open) => !open && onClose()}>
            <SheetContent
                side={narrow ? 'bottom' : 'right'}
                data-slot="explain-panel"
                className={
                    narrow
                        ? 'max-h-[88dvh] gap-0 overflow-y-auto rounded-t-2xl p-0 outline-none'
                        : 'w-full gap-0 overflow-y-auto p-0 outline-none sm:max-w-md'
                }
                // The panel, not its close button: a screen reader starts at the title.
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    (event.currentTarget as HTMLElement).focus();
                }}
                onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    last.current?.from.focus();
                }}
            >
                {last.current && (
                    <Explained
                        // Another figure starts afresh, even while the last one slides away.
                        key={JSON.stringify([
                            last.current.block,
                            last.current.metric,
                            last.current.row?.key,
                            last.current.lacking,
                        ])}
                        {...props}
                        asked={last.current}
                        open={!!asked}
                    />
                )}
            </SheetContent>
        </Sheet>
    );
}

/** `at`: the moment it was asked about, which its rows and its query are of too. */
type Answer = { at: number | undefined } & (
    | { response: DashboardExplainResponse; changed: boolean }
    | { failure: unknown }
);

function Explained({ asked, open, ...props }: ExplainPanelProps & { asked: ExplainAsked; open: boolean }) {
    const { t } = useTranslation(['dashboards', 'blocks']);
    const errorText = useErrorText(['dashboards', 'dataspace']);
    const readerWords = useReaderWords();
    const [chosen, setMetric] = useState(asked.metric ?? asked.metrics[0]!);
    const metric = asked.metrics.includes(chosen) ? chosen : asked.metrics[0]!;
    const [answer, setAnswer] = useState<Answer>();
    const [tries, setTries] = useState(0);
    const page = useRef(props);
    page.current = props;
    const { on, version, waiting } = props;
    const path = explainAt(on);
    const { block, detail } = asked;
    const row = asked.row?.key;
    /** What is asked about it, but for the moment. */
    const about: FigureAsked['body'] =
        'dashboardId' in on
            ? {
                  ...{ block, metric, params: props.params },
                  ...(detail ? { detail } : {}),
                  ...(row === undefined ? {} : { row }),
              }
            : { version: on.version };
    const settings = JSON.stringify(about);
    /** The newer version the page was asked to load: once, never in a loop. */
    const loadedFor = useRef<number>(undefined);
    useEffect(() => {
        if (!open) {
            return;
        }
        setAnswer(undefined);
        if (waiting) {
            return;
        }
        // Closing the panel, leaving the page or choosing another figure ends the request.
        const ended = new AbortController();
        const { shown, onChanged, onNewer } = page.current;
        // What was on the page then is what is asked about, though the day may have changed since.
        const at = page.current.readAt(block);
        const body = { ...(JSON.parse(settings) as typeof about), ...(at === undefined ? {} : { at }) };
        api<DashboardExplainResponse>(`${path}?${DASHBOARD_DATED_LEVELS}`, 'POST', body, ended.signal).then(
            (response) => {
                if (ended.signal.aborted) {
                    return;
                }
                const before = shown(block, metric, row);
                // As the page reads its own, so that the two compare.
                const figure = response.answer.status === 'ok' ? response.answer.value : undefined;
                const unit = response.metric?.unit ?? { unit: 'number' as const };
                // Of a draft the page may have the unit its columns said before.
                const is = page.current.info.names[metric];
                const moved =
                    'version' in page.current.on &&
                    !!is &&
                    'unit' in is &&
                    canonicalJson(is.unit) !== canonicalJson(response.metric?.unit ?? is.unit);
                const newer = moved || (version !== undefined && response.version !== version);
                const changed =
                    !newer && before !== undefined && figure !== undefined && !sameFigure(before, figure, unit);
                setAnswer({ response, changed, at });
                if (newer) {
                    // The page loads and runs it, and then this asks again with its settings.
                    if (loadedFor.current !== response.version) {
                        loadedFor.current = response.version;
                        onNewer();
                    }
                } else if (changed && response.answer.status === 'ok' && isOfNow(response.answer)) {
                    onChanged(block);
                }
            },
            (failure: unknown) => {
                if (ended.signal.aborted) {
                    return;
                }
                setAnswer({ failure, at });
                if (isRowGone(failure)) {
                    // The page still shows it. Nothing else is gone.
                    onChanged(block);
                } else {
                    page.current.onRefused(failure);
                }
            },
        );
        return () => ended.abort();
    }, [open, path, block, metric, row, tries, version, settings, waiting]);

    // The page knows the words already: they are there while the figure is worked out.
    const known = props.info.names[metric];
    const words: Pick<DashboardMetricInfo, 'version' | 'label' | 'meaning' | 'unit' | 'ownerUserId'> | undefined =
        (answer && 'response' in answer ? answer.response.metric : undefined) ??
        (known && !('gone' in known) ? known : undefined);
    const owner = words?.ownerUserId;
    const ownerName = usePeopleNames(owner ? [owner] : [], {})[owner ?? '']?.name;
    const { response, at } = answer && 'response' in answer ? answer : {};
    /** Too old to be worked out, until the page has read it again. */
    const tooOld = answer && 'failure' in answer && isTooLongAgo(answer.failure) ? answer : undefined;
    const readAt = props.readAt(block);
    const readAgain = !!tooOld && readAt !== undefined && readAt !== tooOld.at;
    useEffect(() => {
        if (readAgain) {
            setTries((n) => n + 1);
        }
    }, [readAgain]);
    const result = response?.answer;
    const again = () => setTries((n) => n + 1);
    /** Asked again for its rows' sake once while it is open, never in a loop. */
    const caughtUp = useRef(false);
    useEffect(() => {
        caughtUp.current = false;
    }, [open, metric]);
    const onStale = () => {
        if (!caughtUp.current) {
            caughtUp.current = true;
            again();
        }
    };
    const recounted = response?.metric?.recounted;
    const what = useRecountWords()(recounted?.changes, 'now');
    const whole = 'dashboardId' in on && row === undefined && !detail && result?.status === 'ok';
    const newerFigure = useAskedFigure(
        open && whole && recounted ? JSON.stringify([settings, at, response!.version, recounted.changedAt]) : undefined,
        (signal) =>
            askNewerFigure(
                (on as { dashboardId: string }).dashboardId,
                { block, metric, params: props.params, ...(at === undefined ? {} : { at }) },
                signal,
            ),
    );
    const comes = useNewerFigure()(
        newerFigure,
        recounted?.changedAt,
        result?.status === 'ok' ? result.value : undefined,
    );
    const newer = known && 'newer' in known ? known.newer : undefined;
    // Who may switch it reads that they can; who may not, whom to ask. Nobody can switch to one that is archived.
    const archived = !!known && 'archived' in known;
    // The page isn't told of a version that came out since it was read; who may change the dashboard may switch to it.
    const canSwitch = !!newer || (!!recounted && !!props.canEdit && !archived);
    const askWho = useAskWho(recounted && !canSwitch && !archived ? props.owner : undefined);
    const stays = canSwitch
        ? 'dashboards:newer.yours'
        : askWho
          ? 'dashboards:newer.stays-asked'
          : what === undefined
            ? 'dashboards:newer.stays'
            : 'dashboards:newer.stays-until';
    const unit = words?.unit ?? { unit: 'number' as const };
    const basis = unit.unit === 'money' ? unit.basis : undefined;
    return (
        <div className="explain">
            <SheetHeader className="p-0 pr-10">
                <SheetTitle className="flex flex-wrap items-center gap-2 text-lg">
                    {asked.row
                        ? t('dashboards:explain.title-of', { label: words?.label ?? metric, row: asked.row.title })
                        : (words?.label ?? metric)}
                    {/* A metric's page opens it for two of its versions. */}
                    {'version' in on && (
                        <Badge variant="outline">
                            {on.draft
                                ? t('dashboards:explain.of-draft', { version: on.version })
                                : t('dashboards:explain.of-version', { version: on.version })}
                        </Badge>
                    )}
                </SheetTitle>
                <SheetDescription className="sr-only">{t('dashboards:explain.how')}</SheetDescription>
            </SheetHeader>
            {asked.metrics.length > 1 && (
                <div className="explain-choice" role="group" aria-label={t('dashboards:explain.metric')}>
                    {asked.metrics.map((name) => {
                        const one = props.info.names[name];
                        return (
                            <button
                                key={name}
                                type="button"
                                aria-pressed={name === metric}
                                onClick={() => setMetric(name)}
                            >
                                {one && !('gone' in one) ? one.label : name}
                            </button>
                        );
                    })}
                </div>
            )}
            {/* Said when it changes: the figure, or why there is none. */}
            <div aria-live="polite" aria-busy={!answer}>
                {!answer ? (
                    <div className="explain-waiting">
                        <span className="sr-only">{t('dashboards:explain.loading')}</span>
                        <i />
                        <i />
                    </div>
                ) : 'failure' in answer && asked.row && isRowGone(answer.failure) ? (
                    <p className="explain-empty">{t('dashboards:explain.row-gone', { row: asked.row.title })}</p>
                ) : tooOld ? (
                    <p className="explain-empty">
                        {'version' in on
                            ? t('dashboards:explain.too-long-ago-page')
                            : t('dashboards:explain.too-long-ago')}
                    </p>
                ) : 'failure' in answer ? (
                    <BlockState
                        compact
                        state={{
                            status: 'error',
                            message: errorText(answer.failure, t('dashboards:explain.error')),
                            onRetry: again,
                        }}
                    />
                ) : result?.status === 'error' ? (
                    <BlockState
                        compact
                        state={{
                            status: 'error',
                            message: readerWords(result.code, result.message),
                            onRetry: again,
                        }}
                    />
                ) : result?.status === 'no_access' ? (
                    <div className="explain-no-access">
                        <p>
                            <LockKeyhole aria-hidden="true" />
                            {ownerName
                                ? t('dashboards:explain.no-data-owner', { name: ownerName })
                                : t('dashboards:explain.no-data')}
                        </p>
                    </div>
                ) : (
                    result &&
                    words && (
                        <Figure
                            figure={result}
                            unit={unit}
                            split={asked.row?.split}
                            changed={answer.changed}
                            shownToo={sameFigure(props.shown(block, metric, row), result.value, unit)}
                            // Of the figure shown there: a row's own days may be fewer.
                            compared={
                                row === undefined && !answer.changed && asked.comparison
                                    ? props.compared?.(block, metric, asked.comparison)
                                    : undefined
                            }
                        />
                    )
                )}
            </div>
            {words?.meaning && <p>{words.meaning}</p>}
            {basis && <KindOfMoney basis={basis} />}
            {words && 'dashboardId' in on && <AboutMetric metric={metric} label={words.label} />}
            {response?.metric?.since && (
                <p className="explain-quiet">
                    {t('dashboards:explain.since', {
                        version: response.metric.version,
                        day: formatMoment(response.metric.since),
                    })}
                </p>
            )}
            {(recounted || newer) && 'dashboardId' in on && (
                <p className={recounted ? undefined : 'explain-quiet'}>
                    {recounted
                        ? [
                              t(stays, {
                                  version: response!.metric!.version,
                                  newer: recounted.version,
                                  day: formatDayOf(recounted.publishedAt),
                              }),
                              ...(what === undefined && stays === 'dashboards:newer.stays'
                                  ? []
                                  : [
                                        t('dashboards:newer.what', {
                                            newer: recounted.version,
                                            changes: what ?? t('blocks:recount.now.other'),
                                        }),
                                    ]),
                              ...(comes ? [comes] : []),
                              ...(stays === 'dashboards:newer.stays-asked'
                                  ? [t('dashboards:newer.ask', { name: askWho! })]
                                  : []),
                          ].join(' ')
                        : t('dashboards:newer.since', { version: newer!.version })}
                    {/* Only who may change the dashboard is told of one to change to. */}
                    {canSwitch && (
                        <>
                            {' '}
                            <CompareLink dashboardId={on.dashboardId} />
                        </>
                    )}
                </p>
            )}
            {known && 'newerParts' in known && (
                <NewerPartsLine
                    ratio={{ metric, label: known.label }}
                    parts={known.newerParts}
                    className="explain-quiet"
                />
            )}
            {result?.status === 'no_access' && words && (
                <dl>
                    <Row label={t('dashboards:explain.version')}>{words.version}</Row>
                </dl>
            )}
            {result?.status === 'ok' && words ? (
                <Details
                    figure={result}
                    label={words.label}
                    unit={unit}
                    split={asked.row?.split}
                    lacking={asked.lacking?.[metric]}
                    owner={ownerName}
                    ownerUserId={words.ownerUserId}
                    asked={{
                        path,
                        open,
                        body: {
                            ...about,
                            ...(at === undefined ? {} : { at }),
                            ...(response?.units === undefined ? {} : { units: response.units }),
                        },
                        version: response!.version,
                        onStale,
                        onTooLongAgo: (failure) => setAnswer({ failure, at }),
                        onRefused: props.onRefused,
                    }}
                />
            ) : (
                answer &&
                result?.status !== 'no_access' &&
                ownerName && (
                    <dl>
                        <Row label={t('dashboards:explain.owner')}>{ownerName}</Row>
                    </dl>
                )
            )}
        </div>
    );
}

/** The figure as its block shows it, the days it is of, and what it lacks. */
function Figure({
    figure,
    unit,
    split,
    changed,
    shownToo,
    compared,
}: {
    figure: ExplainedFigure;
    unit: MetricUnit;
    /** What the block calls the one field it is split by, of one of its rows. */
    split: string | undefined;
    /** It isn't the one the person clicked. */
    changed: boolean;
    /** The page behind shows it by now; its refresh may take a while, or fail. */
    shownToo: boolean;
    compared: { days: ClosedRange; value: SpecCell } | undefined;
}) {
    const { t } = useTranslation(['dashboards']);
    const { range, asOf } = figure;
    const said = useExplainWords();
    const value = numberOf(figure.value);
    const text = formatFigure(value, unitColumn(unit));
    const days = range && formatDays(range.from, range.to);
    const why = changed && changedText(figure, text, shownToo);
    const earlier = compared && formatDays(compared.days.from, compared.days.to);
    return (
        <>
            {value === null ? (
                <p className="explain-empty">{said(noFigureText(figure, split, changed))}</p>
            ) : (
                <p className="explain-figure">{text}</p>
            )}
            {days && (
                <p className="explain-quiet">
                    {isSoFar(figure, Date.now()) ? t('dashboards:explain.so-far', { days }) : days}
                </p>
            )}
            {/* Beside a period too: a ratio may divide what a period had by what there is on a day. */}
            {asOf && <p className="explain-quiet">{t('dashboards:explain.as-of', { day: formatMoment(asOf) })}</p>}
            {earlier && (
                <p className="explain-quiet">
                    {compared.value === null
                        ? t('dashboards:explain.compared-none', { days: earlier })
                        : t('dashboards:explain.compared', {
                              days: earlier,
                              figure: formatFigure(numberOf(compared.value), unitColumn(unit)),
                          })}
                </p>
            )}
            {why && <p className="explain-note">{said(why)}</p>}
            <RecordedFigure figure={figure} />
            {value === null && <Lacking figure={figure} />}
        </>
    );
}

/**
 * The rows whose amounts are empty: under the arithmetic whose counts leave them
 * out, or under the reason there is no figure. `of`: those of these parts alone.
 */
function Lacking({
    figure,
    of,
    inside,
}: {
    figure: ExplainedFigure;
    of?: ExplainedRead[];
    /** Under the part's own heading, which names it. */
    inside?: boolean;
}) {
    const said = useExplainWords();
    const texts = lackingTexts(figure, of, inside);
    return texts.length === 0 ? null : (
        <div className="explain-lacking">
            {texts.map((text, i) => (
                // Two metrics' lines may read the same.
                <p key={i}>{said(text)}</p>
            ))}
        </div>
    );
}

function Details({
    figure,
    label,
    unit,
    split,
    lacking,
    owner,
    ownerUserId,
    asked,
}: {
    figure: ExplainedFigure;
    label: string;
    unit: MetricUnit;
    split: string | undefined;
    /** It was opened for the rows that lack these amounts, by its part. */
    lacking: LackingParts[string] | undefined;
    owner: string | undefined;
    ownerUserId: string;
    asked: FigureAsked;
}) {
    const { t } = useTranslation(['dashboards']);
    const { definition, value, amountsUnchecked: unchecked } = figure;
    const ratio = figure.reads.length > 1;
    // Beside another metric that has rows, one without any is 0: the figure's own value says so.
    const reads = ratio ? figure.reads : figure.reads.map((read) => ({ ...read, value }));
    const definitions = [
        ...(definition ? [{ label, definition }] : []),
        ...reads.map((read) => ({ label: read.label, definition: read.definition })),
    ];
    /** Whether any of its rows has no amount: they can be shown by themselves. */
    const lacks = reads.some((read) => !read.recorded && !!read.missing?.length);
    const [chosen, setOnly] = useState(!!lacking);
    const only = chosen && lacks;
    /** The amounts to list the rows without: those it was opened for alone, since the page said how many rows that is; else any. */
    const without = (read: ExplainedRead, i: number) =>
        (lacking ? lacking[i ? 1 : 0] : read.missing?.map(({ measure }) => measure)) ?? [];
    const list = useRef<HTMLDivElement>(null);
    /** Opened for them, the panel goes to those rows once they are there: before, it has no room to scroll. */
    const sought = useRef(!!lacking);
    const onListed = () => {
        if (sought.current) {
            sought.current = false;
            list.current?.scrollIntoView?.({ block: 'start' });
        }
    };
    const people = usePeopleNames(ratio ? [...new Set(reads.map((read) => read.ownerUserId))] : [], {});
    const rest = (
        <>
            {figure.filter && <Narrowed filter={figure.filter} />}
            {owner && <Row label={t('dashboards:explain.owner')}>{owner}</Row>}
        </>
    );
    return (
        <>
            {ratio && value !== null && (
                <div>
                    <Lines
                        lines={reads.map((read, i) => {
                            const { lines } = figureLines(read, unchecked);
                            return {
                                label: i ? t('dashboards:explain.divided-by', { label: read.label }) : read.label,
                                // Without rows a part counts as 0, as the figure counts it.
                                value: read.value ?? (read.empty === 'no_rows' ? 0 : null),
                                unit: read.unit,
                                ...(isPlainRead(read) && lines[0]!.rows !== undefined ? { rows: lines[0]!.rows } : {}),
                            };
                        })}
                        total={{ label, value, unit }}
                    />
                    <Lacking figure={figure} of={reads.filter(isPlainRead)} />
                </div>
            )}
            {reads.map((read, i) => (
                // oxlint-disable-next-line react/no-array-index-key -- a part is its place: both may be one metric
                <section key={i} aria-label={read.label}>
                    {ratio && <h3>{read.label}</h3>}
                    {ratio && <RecordedPart figure={figure} read={read} split={split} />}
                    <Read
                        read={read}
                        part={ratio}
                        unchecked={unchecked}
                        notes={
                            value !== null &&
                            (!ratio || !isPlainRead(read)) && <Lacking figure={figure} of={[read]} inside={ratio} />
                        }
                    >
                        {!ratio && rest}
                        {/* Its own only when someone else defined it. */}
                        {ratio && read.ownerUserId !== ownerUserId && people[read.ownerUserId]?.name && (
                            <Row label={t('dashboards:explain.owner')}>{people[read.ownerUserId]!.name}</Row>
                        )}
                    </Read>
                </section>
            ))}
            {ratio && (figure.filter || owner) && <dl>{rest}</dl>}
            <Tabs defaultValue="rows" ref={list}>
                <TabsList aria-label={t('dashboards:explain.tabs')}>
                    <TabsTrigger value="rows">{t('dashboards:explain.rows.tab')}</TabsTrigger>
                    <TabsTrigger value="definition">{t('dashboards:explain.definition')}</TabsTrigger>
                    <TabsTrigger value="query">{t('dashboards:explain.query.tab')}</TabsTrigger>
                </TabsList>
                <TabsContent value="rows" className="explain-tab">
                    {lacks && (
                        <button type="button" className="explain-more" onClick={() => setOnly(!only)}>
                            {t(only ? 'dashboards:explain.rows.show-all' : 'dashboards:explain.rows.only-without')}
                        </button>
                    )}
                    {reads.map((read, i) =>
                        only && !without(read, i).length ? null : (
                            // oxlint-disable-next-line react/no-array-index-key -- a part is its place: both may be one metric
                            <section key={i}>
                                {ratio && <h3>{t('dashboards:explain.rows.of', { label: read.label })}</h3>}
                                {read.recorded ? (
                                    <p className="explain-quiet">
                                        {t(
                                            hasRecorded(read)
                                                ? 'dashboards:explain.recorded.no-rows'
                                                : 'dashboards:explain.recorded.no-figure',
                                        )}
                                    </p>
                                ) : (
                                    <ExplainRows
                                        // The other list starts afresh.
                                        key={String(only)}
                                        asked={asked}
                                        read={read}
                                        at={i ? 1 : 0}
                                        ofTwo={ratio}
                                        lacking={only ? without(read, i) : undefined}
                                        onListed={onListed}
                                    />
                                )}
                            </section>
                        ),
                    )}
                </TabsContent>
                <TabsContent value="definition" className="explain-tab">
                    {definitions.map((one, i) => (
                        // A ratio's parts come in their order, and may be the same metric.
                        // oxlint-disable-next-line react/no-array-index-key -- a definition is its place
                        <section key={i}>
                            {definitions.length > 1 && (
                                <h3>{t('dashboards:explain.definition-of', { label: one.label })}</h3>
                            )}
                            <JsonCode value={one.definition} label={one.label} />
                        </section>
                    ))}
                </TabsContent>
                <TabsContent value="query" className="explain-tab">
                    {reads.some((read) => !read.recorded) && (
                        <p className="explain-quiet">{t('dashboards:explain.query.by-socio')}</p>
                    )}
                    {reads.map((read, i) => (
                        // oxlint-disable-next-line react/no-array-index-key -- a part is its place: both may be one metric
                        <section key={i}>
                            {ratio && <h3>{t('dashboards:explain.query.of', { label: read.label })}</h3>}
                            <ExplainQuery asked={asked} read={read} at={i ? 1 : 0} />
                        </section>
                    ))}
                </TabsContent>
            </Tabs>
        </>
    );
}

/**
 * What one figure over a table is made of, where it reads and what it leaves
 * out. A ratio's `part` with one line says it in the ratio's own arithmetic.
 */
function Read({
    read,
    part,
    unchecked,
    notes,
    children,
}: {
    read: ExplainedRead;
    part: boolean;
    unchecked: boolean | undefined;
    /** Right under its arithmetic. */
    notes: ReactNode;
    children: ReactNode;
}) {
    const { t } = useTranslation(['dashboards']);
    const { lines, adds, formula } = figureLines(read, unchecked);
    const { dataset: _, name, table } = read.data;
    return (
        <>
            {read.value !== null && !read.recorded && (!part || adds || formula) && (
                <Lines
                    lines={lines}
                    {...(formula ? { formula } : {})}
                    {...(adds || formula ? { total: { label: read.label, value: read.value, unit: read.unit } } : {})}
                />
            )}
            {notes}
            <dl>
                <Row label={t('dashboards:explain.data')}>
                    {t('dashboards:explain.table', { dataset: name, table })}
                </Row>
                {read.datedBy.length > 0 && (
                    <Row label={t('dashboards:explain.dated-by')}>
                        {read.datedBy.map((column) => {
                            const label = read.dateLabels?.[column];
                            return (
                                <span key={column}>
                                    {label ?? <code>{column}</code>}
                                    {read.datedBy.length > 1 && ', '}
                                </span>
                            );
                        })}
                        {read.datedBy.length > 1 && <span>{t('dashboards:explain.dated-first')}</span>}
                    </Row>
                )}
                {read.leftOut.length > 0 && (
                    <Row label={t('dashboards:explain.left-out')}>
                        <ul>
                            {read.leftOut.map(({ label, rows, value }) => (
                                <li key={label}>
                                    {rows === null
                                        ? t('dashboards:explain.left-out-unknown', { label })
                                        : value === null || rows === 0
                                          ? t('dashboards:explain.left-out-item', { label, count: rows })
                                          : t('dashboards:explain.left-out-value', {
                                                label,
                                                count: rows,
                                                value: formatExact(value, unitColumn(read.unit)),
                                            })}
                                </li>
                            ))}
                        </ul>
                    </Row>
                )}
                {children}
            </dl>
        </>
    );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div>
            <dt>{label}</dt>
            <dd>{children}</dd>
        </div>
    );
}

function Lines({ lines, total, formula }: { lines: FigureLine[]; total?: FigureLine; formula?: string }) {
    const { t } = useTranslation(['dashboards']);
    return (
        <div className="explain-lines">
            <table>
                <tbody>
                    {lines.map(({ label, value, unit, rows }, i) => (
                        // The same part may be added twice.
                        // oxlint-disable-next-line react/no-array-index-key -- a line is its place
                        <tr key={i}>
                            <th scope="row">
                                {rows === undefined ? label : t('dashboards:explain.line', { label, count: rows })}
                            </th>
                            <td>{value === null ? '–' : formatExact(value, unitColumn(unit))}</td>
                        </tr>
                    ))}
                </tbody>
                {total && (
                    <tfoot>
                        <tr>
                            <th scope="row">
                                {total.label}
                                {formula && <span>{formula}</span>}
                            </th>
                            <td>{formatExact(total.value, unitColumn(total.unit))}</td>
                        </tr>
                    </tfoot>
                )}
            </table>
        </div>
    );
}

/** The conditions a block adds, in the words the dataset views use for theirs. */
function Narrowed({ filter }: { filter: FilterNode }) {
    const { t } = useTranslation(['dashboards', 'dataspace.views']);
    if (!useInlinedOrOnDemand(['dataspace.views'])) {
        return null;
    }
    return (
        <Row label={t('dashboards:explain.narrowed')}>
            {filterText(filter, (op) => t(`dataspace.views:ops.${op}` as never))}
        </Row>
    );
}

/** The lines of a definition that show before someone asks for the rest: most come for the arithmetic. */
const FIRST_LINES = 6;

/** JSON with its keys, texts and numbers told apart by color, its first lines until opened. */
function JsonCode({ value, label }: { value: unknown; label: string }) {
    const { t } = useTranslation(['dashboards']);
    const [all, setAll] = useState(false);
    const id = useId();
    const lines = JSON.stringify(value, null, 2).split('\n');
    // One more line than the first few isn't worth a button.
    const long = lines.length > FIRST_LINES + 1;
    const text = (all || !long ? lines : [...lines.slice(0, FIRST_LINES), '  …']).join('\n');
    return (
        <>
            <pre id={id} className="explain-code" role="group" aria-label={label}>
                <code>
                    {jsonTokens(text).map(({ kind, text }, i) =>
                        kind === 'space' ? (
                            text
                        ) : (
                            // oxlint-disable-next-line react/no-array-index-key -- a piece of text is its place
                            <span key={i} data-token={kind}>
                                {text}
                            </span>
                        ),
                    )}
                </code>
            </pre>
            {long && (
                <button
                    type="button"
                    className="explain-more"
                    aria-expanded={all}
                    aria-controls={id}
                    onClick={() => setAll(!all)}
                >
                    {t(all ? 'dashboards:explain.show-less' : 'dashboards:explain.show-all')}
                </button>
            )}
        </>
    );
}

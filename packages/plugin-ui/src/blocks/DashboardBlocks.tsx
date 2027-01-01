import { Fragment, type ComponentProps, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { BlockAnswer, DashboardMetricsInfo, DashboardNotes, FigureMeaning } from '@socio/shared/dashboards/api';
import {
    chartX,
    formatMoment,
    formatShare,
    stepIn,
    stepOf,
    tableRowKey,
    tileCell,
} from '@socio/shared/dashboards/blocks';
import {
    type DashboardBlock,
    parseBinding,
    type ReadDefinition,
    type UnsupportedBlock,
} from '@socio/shared/dashboards/definition';
import {
    bindingsFor,
    blockShown,
    blockUnverified,
    conditionHolds,
    type DashboardCheckResult,
    type DashboardFigures,
} from '@socio/shared/dashboards/evaluate';
import { isNotNow, keptNote, keptTime, readAt, type KeptNote, type ShownRun } from '@socio/shared/dashboards/kept';
import { missingLines, type LackingParts, type MissingLine } from '@socio/shared/dashboards/missing-lines';
import { blockDates, checksOtherDates, filled, narrowed } from '@socio/shared/dashboards/range';
import { blockDatesLine, checkDatesLine, saysNow, tooManyLine } from '@socio/shared/dashboards/range-lines';
import { blockDays, comparedDays, type RecordedText } from '@socio/shared/dashboards/recorded-notes';
import type { NewerFigure } from '@socio/shared/dashboards/recount';
import { blockSource, type ParamValues } from '@socio/shared/dashboards/resolve';
import { type ClosedRange, todayIn } from '@socio/shared/dataset-query/dates';
import type { SpecColumn, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import { dateTimeFormat } from '@socio/shared/locale';

import { BlockCard, BlockState, type BlockStatus } from './Block';
import { BarChart, LineChart } from './ChartBlock';
import { ChecksCard, StatusPill } from './Checks';
import { DataTable } from './DataTable';
import { ExplainButton, type ExplainRow } from './ExplainButton';
import { type AskNewer, MeaningButton, type SaidMeaning } from './MeaningButton';
import { useRangeWords } from './range-words';
import { MissingRows, RecordedZone, useNoteWords } from './Recorded';
import { Callout, Notes, TextBlock } from './Text';
import { Tiles, type TileProps } from './Tiles';
import './dashboard.css';

/**
 * A block's own refusal in words (`BlockAnswer`'s `code` and English
 * `message`): the workspace translates the code; a plugin page shows the
 * English. Undefined for none.
 */
export type BlockErrorText = (
    code: string | undefined,
    message: string | undefined,
    /** The block follows the page's date range: a shorter one may help. */
    inRange?: boolean,
) => string | undefined;

/** A run's answer as the blocks draw it: a saved dashboard's has its `version`, an inline one's none. */
export type DashboardAnswer = Omit<ShownRun, 'version'>;

/** What the blocks draw from: the definition, its run (absent while the first one loads) and what the page does. */
export interface DashboardBlocksProps {
    def: ReadDefinition;
    run?: DashboardAnswer;
    /** The run failed as a whole: every block says so, with a retry. */
    failed?: { message: string; retry: () => void };
    /** Asks again, for a block that couldn't be read just now. */
    onRetry?: () => void;
    /** A table row's nested table. */
    loadDetail: (block: string, row: SpecRow, label: string) => Promise<SpecResult>;
    open: Record<string, string[]>;
    onOpen: (block: string, keys: string[]) => void;
    /** A block's refusal in words; by default its English. */
    blockErrorText?: BlockErrorText;
    /** More about it, on a line of its own, for who can change the query. */
    blockErrorHint?: BlockErrorText;
    /**
     * The page has the dashboard's date range: a block with other dates says which, and one that follows it for which
     * dates it is checked. Without it, each block says the days of its figures, unless they are plain from it.
     */
    dates?: boolean;
    /** The days it says there: a tile that follows the range and has just those doesn't say them again. */
    rangeDays?: ClosedRange;
    /** The blocks that show how much there is now, whatever the dates (`datelessBlocks`): each says so. */
    dateless?: readonly string[];
    /** What the figures mean (`DashboardNotes.meanings`): without `explain`, each block that shows some has a small button that says it. */
    meanings?: DashboardNotes['meanings'];
    /** Whom to ask that the dashboard count a figure the way its metric does now; absent for who can do it, or without a name. */
    askWho?: string | undefined;
    /** Asks what a block's figure comes to the way its metric is counted now, once someone reads there that it is another. */
    askNewer?: (asked: { block: string; metric: string }, signal: AbortSignal) => Promise<NewerFigure | undefined>;
    /** How a figure is worked out: with it, each block over metrics has a small button that asks for it. */
    explain?: { metrics: DashboardMetricsInfo; open: (asked: ExplainAsked) => void };
}

/** A block's figures someone asks about, and the button they used. */
export interface ExplainAsked {
    block: string;
    /** The metrics to choose from, the first one shown unless `metric` says which. */
    metrics: string[];
    /** Of what the block's rows open to, rather than of the block itself. */
    detail?: true;
    /** For the rows without an amount, which its figures leave out: those first, and only for the amounts it says. */
    lacking?: LackingParts;
    metric?: string;
    /** The column its tile compares it with, for a tile that does: another of the block may not, or with other days. */
    comparison?: string;
    /**
     * One of its rows, by its key (`tableRowKey`) and as the block calls it: "Nov 2026".
     * `split`: what the block calls the one field it is split by.
     */
    row?: { key: string; title: string; split?: string };
    from: HTMLElement | SVGElement;
}

/** A column as its block calls it. */
interface Named {
    column: string;
    label?: string | undefined;
}

/** What `figures` mean, each once: a comparison's is its own figure's. */
function meaningsOf(
    figures: readonly Named[],
    known: Record<string, FigureMeaning> | undefined,
    result: SpecResult | undefined,
    type: string,
): SaidMeaning[] {
    const said = new Map<string, SaidMeaning>();
    for (const { column, label } of figures) {
        const figure = column.split(':')[0]!;
        const meaning = known && Object.hasOwn(known, figure) ? known[figure] : undefined;
        if (meaning && !said.has(figure)) {
            const total = result && (type === 'tiles' || result.totals) ? tileCell(result, figure) : undefined;
            said.set(figure, {
                ...{ ...meaning, label: label ?? figure, metric: figure },
                ...(total === undefined ? {} : { shown: total }),
            });
        }
    }
    return [...said.values()];
}

const englishOf: BlockErrorText = (_code, message) => message || undefined;

/** The comparison window a column names (`net:previous_year`), for "vs previous year". */
const windowOf = (column: string | undefined) => (column?.includes(':') ? column.slice(column.indexOf(':') + 1) : '');

const NAMED_VERSUS = new Set([
    'ytd',
    'previous_year',
    'trailing_12_months',
    'this_month',
    'this_quarter',
    'previous_month',
    'previous_quarter',
    'previous_period',
]);
const LAST_N = /^last_(\d+)_(day|week|month|quarter|year)$/;
const BETWEEN = /^between_(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/;
const day = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number);
    return dateTimeFormat({ dateStyle: 'medium', timeZone: 'UTC' }).format(Date.UTC(y!, m! - 1, d!));
};

/**
 * A comparison window's words after "vs", from its label (`windowLabel`): a named
 * window, the last few units, two dates, or the label itself for one this client
 * doesn't know.
 */
export function useVersusWords(): (label: string) => string {
    const { t } = useTranslation(['dashboards']);
    return (label) => {
        if (NAMED_VERSUS.has(label)) {
            return t(`dashboards:versus.${label}` as never);
        }
        const last = LAST_N.exec(label);
        if (last) {
            return t(`dashboards:versus.last-${last[2]}` as never, { count: Number(last[1]) });
        }
        const between = BETWEEN.exec(label);
        if (between) {
            return t('dashboards:versus.between', { from: day(between[1]!), to: day(between[2]!) });
        }
        return label.replaceAll('_', ' ');
    };
}

/** The checks a block lists, in its order, with what the run answered for each. */
function checksOf(names: readonly string[], checks: readonly DashboardCheckResult[]) {
    return names.flatMap((name) => checks.filter((check) => check.name === name));
}

/** Whether a block takes its place: a callout only once the run says its condition holds. */
const shown = (block: DashboardBlock | UnsupportedBlock, run: DashboardAnswer | undefined, figures: DashboardFigures) =>
    block.type !== 'callout' || (!!run && blockShown(block, figures));

/**
 * The x column a chart reads: the one it names, or its answer's time column
 * outside any comparison window (`chartX`) when it names none. A definition
 * stored before its x was checked against the query may name one the answer
 * doesn't have: the time column stands in for it too.
 */
export function xOf(result: SpecResult | undefined, x: string | undefined): string {
    if (result) {
        if (x !== undefined && result.columns.some((column) => column.name === x)) {
            return x;
        }
        const time = chartX(result, undefined);
        if (time) {
            return time;
        }
    }
    return x ?? '';
}

/**
 * A dashboard's blocks, row by row as its layout places them: each
 * block's answer from the run, its unverified and warning marks, and
 * its texts' bound figures, all decided by the shared rules
 * (`@socio/shared/dashboards/evaluate`), as on Socio Mobile. Draws a run
 * it is given; `Dashboard` runs one too. The workspace's dashboard page
 * and plugin pages draw with this one implementation (CB-452, step 15d).
 */
export function DashboardBlocks(props: DashboardBlocksProps) {
    const { def, run } = props;
    const figures: DashboardFigures = {
        results: Object.fromEntries(
            Object.entries(run?.blocks ?? {}).flatMap(([name, answer]) =>
                answer.status === 'ok' ? [[name, answer.result]] : [],
            ),
        ),
        checks: run?.checks ?? [],
    };
    const places = def.layout.rows.flatMap(({ blocks }) =>
        blocks.filter((name) => Object.hasOwn(def.blocks, name) && shown(def.blocks[name]!, run, figures)),
    );
    const lacking = missingLines(def, props.failed ? [] : places, figures.results);
    const opened = (lines: readonly MissingLine[] = []) =>
        lines.map(({ text, block, parts }) => {
            const metrics = explainedIn(props.explain, block, Object.keys(parts));
            return {
                text,
                ...(metrics.length
                    ? { open: (from: HTMLElement) => props.explain!.open({ block, metrics, lacking: parts, from }) }
                    : {}),
            };
        });
    return (
        <div className="dashboard-rows" data-slot="dashboard-blocks">
            {def.layout.rows.map((row, i) => {
                // A callout whose condition doesn't hold takes no room: the row's other blocks share it.
                const places = row.blocks.flatMap((name, at) =>
                    Object.hasOwn(def.blocks, name) && shown(def.blocks[name]!, run, figures)
                        ? [{ name, width: row.widths?.[at] ?? 1 }]
                        : [],
                );
                if (!places.length) {
                    return null;
                }
                const together = places.flatMap(({ name }) => opened(lacking.shared[name]));
                return (
                    // Rows have no names; their order is the definition's.
                    // oxlint-disable-next-line react/no-array-index-key -- a layout row is its place
                    <Fragment key={i}>
                        <div
                            className="dashboard-row"
                            style={{ gridTemplateColumns: places.map((p) => `minmax(0, ${p.width}fr)`).join(' ') }}
                        >
                            {places.map(({ name }) => (
                                <OneBlock
                                    key={name}
                                    name={name}
                                    block={def.blocks[name]!}
                                    figures={figures}
                                    missing={opened(lacking.own[name])}
                                    {...props}
                                />
                            ))}
                        </div>
                        {together.length > 0 && (
                            <div className="dashboard-missing" data-slot="dashboard-missing">
                                <MissingRows lines={together} />
                            </div>
                        )}
                    </Fragment>
                );
            })}
        </div>
    );
}

/** The metrics among `columns` of a block that can be explained, a comparison's under its own metric. */
function explainedIn(explain: DashboardBlocksProps['explain'], block: string, columns: readonly string[]): string[] {
    const known = explain?.metrics.blocks[block] ?? [];
    return [...new Set(columns.map((column) => column.split(':')[0]!))].filter((metric) => {
        const is = explain?.metrics.names[metric];
        return known.includes(metric) && !!is && !('gone' in is);
    });
}

/** Under a block that shows something from before a refresh that couldn't read it: since when. The page says why, once. */
function KeptLine({ at, of }: KeptNote) {
    const { t } = useTranslation(['blocks']);
    return (
        <p className="block-note" data-slot="block-kept">
            {t(of === 'line' ? 'blocks:state.kept-line' : 'blocks:state.kept', { time: keptTime(at) })}
        </p>
    );
}

function OneBlock({
    name,
    block,
    figures,
    missing,
    ...props
}: DashboardBlocksProps & {
    name: string;
    block: DashboardBlock | UnsupportedBlock;
    figures: DashboardFigures;
    /** The rows it alone leaves out for having no amount. */
    missing: ComponentProps<typeof MissingRows>['lines'];
}): ReactNode {
    const versusOf = useVersusWords();
    const saidRange = useRangeWords();
    const saidNote = useNoteWords('recorded');
    const { t } = useTranslation(['dashboards']);
    const id = `block-${name}`;
    const answer: BlockAnswer | undefined = props.run?.blocks[name];
    const whole = answer?.status === 'ok' ? answer.result : undefined;
    // The amounts it lacks are said under it, or once for several blocks: not in its card too.
    const result = whole?.totalsMissing
        ? once(whole, 'without-missing', () => {
              const { totalsMissing: _, ...rest } = whole;
              return rest;
          })
        : whole;
    const refused = answer?.status === 'error' ? answer : undefined;
    const inRange = !!refused && !!props.dates && blockDates(props.def, name, props.run?.params ?? {}) === 'range';
    const hint = refused && props.blockErrorHint?.(refused.code, refused.message);
    const state: BlockStatus | undefined = props.failed
        ? { status: 'error', message: props.failed.message, onRetry: props.failed.retry }
        : !props.run
          ? { status: 'loading' }
          : answer?.status === 'no_access'
            ? { status: 'no-access' }
            : answer?.status === 'error'
              ? {
                    status: 'error',
                    message: answer.step
                        ? saidRange(tooManyLine(answer.step, block.type))
                        : (props.blockErrorText ?? englishOf)(answer.code, answer.message, inRange),
                    ...(hint ? { hint } : {}),
                    ...(isNotNow(answer.code) && props.onRetry ? { onRetry: props.onRetry } : {}),
                }
              : undefined;
    const note = props.failed ? undefined : keptNote(name, block, props.run);
    const params = props.run?.params ?? {};
    const said =
        props.run && !props.failed && (props.dates || props.dateless?.length)
            ? blockDatesLine(
                  props.def,
                  name,
                  params,
                  figures,
                  props.dateless,
                  answer?.status === 'error',
                  todayIn(props.run.timeZone, props.run.at),
              )
            : undefined;
    const dates = said && (props.dates || saysNow(said)) ? said : undefined;
    const days =
        props.run && !props.failed && !props.dates && !dates
            ? daysUnder(props.def, name, params, result, figures)
            : undefined;
    const tileDays = !props.dates && !!(result?.window ?? result?.windows);
    /** A level's tiles say in themselves that they are as of now; its other blocks say it under them. */
    const asOf =
        dates && result && block.type === 'tiles' && props.dateless?.includes(name) ? saidRange(dates) : undefined;
    /** Under the block: whose dates, since when it is from, and whose days its levels are recorded by. */
    const kept = (
        <>
            <MissingRows lines={missing} />
            {result && !props.failed && <RecordedZone result={result} />}
            {dates && !asOf && (
                <p className="block-note" data-slot="block-dates">
                    {saidRange(dates)}
                </p>
            )}
            {days && (
                <p className="block-note" data-slot="block-dates">
                    {saidNote(days)}
                </p>
            )}
            {note && <KeptLine {...note} />}
        </>
    );
    const { explain } = props;
    const explained = (columns: readonly string[]) => explainedIn(explain, name, columns);
    /** The button for them; none without any. */
    const corner = (label: string, figures: readonly Named[], comparison?: string) => {
        const metrics = explained(figures.map(({ column }) => column));
        const meanings = explain ? [] : meaningsOf(figures, props.meanings?.[name], result, block.type);
        const { askNewer } = props;
        if (meanings.length) {
            const ask: AskNewer | undefined =
                askNewer && props.run
                    ? {
                          beside: JSON.stringify([
                              ...[name, props.run.params, props.run.at, readAt(props.run as ShownRun, name)],
                              'version' in props.run ? props.run.version : null,
                          ]),
                          ask: (metric, signal) => askNewer({ block: name, metric }, signal),
                      }
                    : undefined;
            return { corner: <MeaningButton label={label} meanings={meanings} askNewer={ask} askWho={props.askWho} /> };
        }
        return explain && metrics.length
            ? {
                  corner: (
                      <ExplainButton
                          label={label}
                          onOpen={(from) =>
                              explain.open({ block: name, metrics, from, ...(comparison ? { comparison } : {}) })
                          }
                      />
                  ),
              }
            : {};
    };
    /** What asks about one of the block's rows, which `label` names; none without metrics. */
    const rows = (label: Named, columns: readonly Named[]): { onExplainRow?: ExplainRow } => {
        const metrics = explained(columns.map(({ column }) => column));
        if (!explain || !metrics.length || !result) {
            return {};
        }
        const groups = result.columns.filter(({ role }) => role === 'group');
        const split =
            groups.length === 1
                ? [label, ...columns].find(({ column }) => column === groups[0]!.name)?.label
                : undefined;
        return {
            onExplainRow: (row, title, from, column) => {
                const metric = metrics.find((one) => one === column?.split(':')[0]);
                const key = tableRowKey(result, row, label.column);
                explain.open({
                    ...{ block: name, metrics, from },
                    ...(metric ? { metric } : {}),
                    row: { key, title, ...(split ? { split } : {}) },
                });
            },
        };
    };
    const bindings = (markdown: string) => bindingsFor(markdown, figures);
    /** What a tile is compared with: its days, or the name of its window where the answer doesn't say them. */
    const versus = (column: string, measure: string) => {
        const window = windowOf(column);
        const days = result && window && comparedDays(result, measure, column)?.days;
        // Beside other tiles they may take two lines: then they part after the dash, not within a date.
        const whole = days && days.replaceAll(' ', '\u00A0').replace('\u2009\u2013', '\u202F\u2013');
        return window && t('dashboards:page.vs', { window: whole || versusOf(window) });
    };
    switch (block.type) {
        case 'tiles': {
            const unverified = blockUnverified(block, figures);
            const above = blockDates(props.def, name, params) === 'range' ? props.rangeDays : undefined;
            const tiles: TileProps[] = block.tiles.map((tile) => {
                const spark = tile.spark && figures.results[tile.spark.block];
                return {
                    label: tile.label,
                    result,
                    measure: tile.measure,
                    ...(tile.comparison
                        ? {
                              comparison: tile.comparison,
                              comparisonLabel: tile.comparisonLabel ?? versus(tile.comparison, tile.measure),
                          }
                        : {}),
                    ...(tile.showPrevious ? { showPrevious: true } : {}),
                    ...(tile.better ? { better: tile.better } : {}),
                    ...(tile.highlight ? { highlight: true } : {}),
                    ...(spark && tile.spark ? { spark: { result: spark, measure: tile.spark.measure } } : {}),
                    ...(tile.warnWhen && props.run && conditionHolds(tile.warnWhen, figures)
                        ? { warning: { mark: t('dashboards:page.warning') } }
                        : {}),
                    ...(unverified ? { unverified: true } : {}),
                    ...(above ? { above } : {}),
                    ...(tileDays && !asOf && !narrowed(props.def, name, tile.measure, params) ? { days: true } : {}),
                    ...(asOf ? { asOf } : {}),
                    ...(state ? { state } : {}),
                    ...corner(tile.label, [{ column: tile.measure, label: tile.label }], tile.comparison),
                };
            });
            return (
                <div id={id} className="dashboard-block" data-block={name}>
                    <Tiles label={block.title} tiles={tiles} />
                    {kept}
                </div>
            );
        }
        case 'bar':
        case 'line': {
            const Chart = block.type === 'bar' ? BarChart : LineChart;
            const unverified = blockUnverified(block, figures);
            const x = xOf(result, block.x);
            const bucket = result ? stepOf(result, x, block.bucket) : block.bucket;
            const shown =
                result && once(result, `chart:${unverified}`, () => (unverified ? markUnverified(result) : result));
            return (
                <div id={id} className="dashboard-block" data-block={name}>
                    <Chart
                        title={block.title}
                        {...(block.description ? { description: block.description } : {})}
                        result={shown}
                        x={x}
                        xLabel={block.xLabel}
                        {...(bucket ? { bucket } : {})}
                        series={block.series}
                        {...(block.comparison ? { comparison: block.comparison } : {})}
                        {...corner(block.title, block.series)}
                        {...rows({ column: x, label: block.xLabel }, block.series)}
                        {...(block.type === 'bar' && block.stacked !== undefined ? { stacked: block.stacked } : {})}
                        {...(state ? { state } : {})}
                    />
                    {kept}
                </div>
            );
        }
        case 'table': {
            const detail = block.detail;
            const bucket = result && stepOf(result, block.label.column, block.label.bucket);
            const unverified = blockUnverified(block, figures);
            // Unverified figures left out of the total show only when the definition asks;
            // a block whose unverifiedWhen check isn't passing marks every row.
            const shape = (answer: SpecResult): SpecResult => {
                const { excluded, ...counted } = answer;
                const table = { ...counted, ...(block.showExcluded && excluded ? { excluded } : {}) };
                return unverified ? markUnverified(table) : table;
            };
            return (
                <div id={id} className="dashboard-block" data-block={name}>
                    <DataTable
                        title={block.title}
                        {...(block.description ? { description: block.description } : {})}
                        result={
                            result && once(result, `table:${unverified}:${!!block.showExcluded}`, () => shape(result))
                        }
                        label={bucket ? { ...block.label, bucket } : block.label}
                        columns={block.columns}
                        {...corner(block.title, block.columns)}
                        {...rows(block.label, block.columns)}
                        {...(detail
                            ? {
                                  loadDetail: async (row: SpecRow) =>
                                      shape(await props.loadDetail(name, row, block.label.column)),
                                  ...(detail.label ? { detailLabel: detail.label } : {}),
                                  detailBucket: (column: SpecColumn) =>
                                      stepIn(filled(props.def, detail.query, params) as object, column),
                                  expanded: props.open[name] ?? [],
                                  onExpandedChange: (keys: string[]) => props.onOpen(name, keys),
                              }
                            : {})}
                        {...(state ? { state } : {})}
                    />
                    {kept}
                </div>
            );
        }
        case 'checks': {
            const checks = checksOf(block.checks, figures.checks).map((check) => {
                const covers = props.dates && checkDatesLine(props.def, check, params);
                return covers ? { ...check, dates: saidRange(covers) } : check;
            });
            const gaps = checksOf(block.gaps ?? [], figures.checks).flatMap((check) =>
                check.newest !== undefined
                    ? [t('dashboards:page.gap-fresh', { label: check.label, newest: formatMoment(check.newest) })]
                    : check.share !== undefined && check.max !== undefined
                      ? [
                            t('dashboards:page.gap-share', {
                                label: check.label,
                                share: formatShare(check.share, check.max),
                            }),
                        ]
                      : typeof check.unmatched === 'number'
                        ? [t('dashboards:page.gap', { label: check.label, count: check.unmatched })]
                        : [],
            );
            const format = checks.find((check) => check.format)?.format;
            return (
                <div className="dashboard-block" data-block={name}>
                    <ChecksCard
                        id={id}
                        title={block.title}
                        checks={checks}
                        {...(gaps.length ? { gaps } : {})}
                        {...(format ? { format } : {})}
                        // Results kept from before age while the page shows them.
                        {...(props.run && !props.run.kept ? { now: props.run.at } : {})}
                        {...(state ? { state } : {})}
                    />
                    {kept}
                </div>
            );
        }
        case 'status': {
            const checks = checksOf(block.checks, figures.checks);
            // The pill links to the checks block that lists the same checks, when there is one.
            const target = Object.entries(props.def.blocks).find(
                ([, other]) => other.type === 'checks' && block.checks.every((c) => other.checks.includes(c)),
            )?.[0];
            return (
                <div id={id} className="dashboard-block dashboard-status" data-block={name}>
                    <BlockCard title={block.title}>
                        {props.run ? (
                            <StatusPill
                                checks={checks}
                                otherDates={
                                    !!props.dates && checksOtherDates(props.def, block.checks, props.run.params)
                                }
                                {...(target ? { href: `#block-${target}` } : {})}
                            />
                        ) : (
                            <BlockState compact state={state ?? { status: 'loading' }} />
                        )}
                        {kept}
                    </BlockCard>
                </div>
            );
        }
        case 'text':
            return (
                <div id={id} className="dashboard-block" data-block={name}>
                    <TextBlock label={block.title} text={block.markdown} bindings={bindings(block.markdown)} />
                    {kept}
                </div>
            );
        case 'callout':
            return (
                <div id={id} className="dashboard-block" data-block={name}>
                    <Callout
                        tone={block.tone}
                        lead={block.lead}
                        {...(block.markdown ? { text: block.markdown, bindings: bindings(block.markdown) } : {})}
                    />
                    {kept}
                </div>
            );
        case 'notes':
            return (
                <section id={id} className="dashboard-block dashboard-notes" data-block={name} aria-label={block.title}>
                    <Notes text={block.markdown} bindings={bindings(block.markdown)} />
                    {kept}
                </section>
            );
        default:
            return (
                <div id={id} className="dashboard-block" data-block={name}>
                    <BlockCard title={block.title}>
                        <BlockState compact state={{ status: 'empty', message: t('dashboards:page.unsupported') }} />
                    </BlockCard>
                </div>
            );
    }
}

/** Whether `column` holds the dates that a block's period is of: its steps, or a grouping by the same date. */
function isPeriods(def: ReadDefinition, name: string, params: ParamValues, column: SpecColumn): boolean {
    const source = blockSource(def as Parameters<typeof blockSource>[0], name);
    const query = source && (filled(def, source.query, params) as { time?: { field?: unknown } });
    return column.role === 'time' || (column.role === 'group' && !!column.field && column.field === query?.time?.field);
}

/**
 * The days to say under a block on a page that says none above it. Not under tiles, which say them in themselves, nor
 * where the rows or the axis are the dates that the period is of, nor of figures that leave out some of its days.
 */
function daysUnder(
    def: ReadDefinition,
    name: string,
    params: ParamValues,
    result: SpecResult | undefined,
    figures: DashboardFigures,
): RecordedText | undefined {
    const block = def.blocks[name]!;
    const daysOf = (from: string, answer: Parameters<typeof blockDays>[0], columns: readonly string[]) => {
        const days = blockDays(answer, columns);
        return days && !columns.some((column) => narrowed(def, from, column, params)) ? days : undefined;
    };
    if ('markdown' in block) {
        const quoted = Object.keys(bindingsFor(block.markdown ?? '', figures)).map((ref) => {
            const binding = parseBinding(ref);
            const of = binding?.kind === 'tile' ? figures.results[binding.block] : undefined;
            return of && binding?.kind === 'tile' ? daysOf(binding.block, of, [binding.column]) : undefined;
        });
        const [first, ...others] = quoted;
        return others.every((one) => JSON.stringify(one) === JSON.stringify(first)) ? first : undefined;
    }
    if (!result || (block.type !== 'table' && block.type !== 'bar' && block.type !== 'line')) {
        return undefined;
    }
    const [by, columns] =
        block.type === 'table' ? [block.label.column, block.columns] : [xOf(result, block.x), block.series];
    const shown = result.columns.find((one) => one.name === by);
    return shown && isPeriods(def, name, params, shown)
        ? undefined
        : daysOf(
              name,
              result,
              [...columns].map(({ column }) => column),
          );
}

/**
 * The same shaped copy of a run's answer on every render: a table drops its
 * rows' details when its result changes, so a copy made per render would
 * close them while they load.
 */
const shapes = new WeakMap<object, Map<string, SpecResult>>();
function once(result: SpecResult, key: string, make: () => SpecResult): SpecResult {
    let byKey = shapes.get(result);
    if (!byKey) {
        byKey = new Map();
        shapes.set(result, byKey);
    }
    let shaped = byKey.get(key);
    if (!shaped) {
        shaped = make();
        byKey.set(key, shaped);
    }
    return shaped;
}

/** A block whose `unverifiedWhen` check isn't passing: every row is marked unverified. */
function markUnverified<R extends { rows: SpecRow[] }>(result: R): R {
    return { ...result, rows: result.rows.map((row) => ({ ...row, unverified: true as const })) };
}

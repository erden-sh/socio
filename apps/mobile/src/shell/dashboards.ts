import {
    blockErrorCode,
    DASHBOARD_ROUTE_CODES,
    DASHBOARD_RUN_CODES,
    type BlockAnswer,
    type DashboardMetricsInfo,
    type DashboardNotes,
    type DashboardRouteCode,
    type DashboardRunCode,
    type DashboardRunResponse,
    type DashboardSummary,
} from '@socio/shared/dashboards/api';
import {
    bucketLabel,
    cellName,
    cellText,
    change,
    chartModel,
    chartNote,
    chartX,
    columnOf,
    figure,
    formatFigure,
    formatLimit,
    formatMoment,
    formatRatio,
    formatShare,
    hasPoints,
    NO_WORDS,
    rowLabel,
    rowPartial,
    shortCut,
    shownOf,
    stepOf,
    tableRowKey,
    chartCell,
    sumOf,
    tileCell,
    tileFigure,
    worstStatus,
    type Better,
    type Bucket,
    type ChartModel,
    type CheckStatus,
    type FigureColumn,
    type NoteText,
    type ValueWords,
} from '@socio/shared/dashboards/blocks';
import {
    parseBinding,
    type DashboardBlock,
    type DashboardParam,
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
import { keptFigures, keptNote, keptTime, readAt, type ShownRun } from '@socio/shared/dashboards/kept';
import { acceptParam, encodeWindow, offeredWindows } from '@socio/shared/dashboards/params';
import {
    blockDates,
    checksOtherDates,
    RANGE_PARAM,
    rangeDays,
    rangeParam,
    sameDates,
} from '@socio/shared/dashboards/range';
import {
    blockDatesLine,
    datelessBlocks,
    checkDatesLine,
    rangeChoices,
    rangeFailedLine,
    rangeName,
    rangeStillLine,
    saysNow,
    tooManyLine,
} from '@socio/shared/dashboards/range-lines';
import {
    comparedDays,
    isNotAddedUp,
    missingAmounts,
    recordedDay,
    recordedNotes,
    type RecordedNotes,
    type RecordedText,
    sampledOn,
    saysWhy,
    tileRecorded,
    tilePartial,
    tileSoFar,
    usesDay,
    whenNotes,
} from '@socio/shared/dashboards/recorded-notes';
import type { ParamValue, ParamValues } from '@socio/shared/dashboards/resolve';
import { type ClosedRange, todayIn } from '@socio/shared/dataset-query/dates';
import type { BucketCut, SpecCell, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import {
    NAMED_WINDOWS,
    type QueryWindow,
    RELATIVE_UNITS,
    type RelativeUnit,
    SAVED_WINDOWS,
} from '@socio/shared/dataset-query/spec';
import { daysText, dateTimeFormat, numberFormat } from '@socio/shared/locale';

import { dashboards, type Line, webBlocks, webDashboards, type Words, type WordValue } from '../i18n/words';
import type { DashboardReadState, RangeFailed, RowDetail, ShownRow } from '../sync/dashboard-reader';
import { detailKey } from '../sync/dashboard-reader';
import type { DashboardSourceError } from '../sync/dashboard-source';
import type { ShellWorkspace } from '../sync/shell';
import { stacksAccessory } from '../ui/type-scale';

// Dashboards on the phone (CB-452), under Node: whether the
// workspace has them, the list's groups, every block's view model from a
// definition and its run, the settings sheet's rows, and every line in words
// (`app.dashboards`). The figures and rules are shared's
// (`@socio/shared/dashboards`): the change, the chart's series, the checks'
// worst state, a row's key, the conditions and the bound figures. A refusal
// and a block's error are worded by `code` alone, never the server's text:
// `ROUTE_COPY` and `RUN_COPY` are each a `Record` over shared's closed lists,
// so a code shared adds fails the typecheck until it is worded here.

/** The web's flag, as the server evaluated it for the person (packages/shared/src/flags.ts). */
export const DASHBOARDS_FLAG = 'dashboards';

/** Whether the person has dashboards: the More row shows only then. */
export const dashboardsOn = (workspace: Pick<ShellWorkspace, 'flags'> | null | undefined): boolean =>
    workspace?.flags?.on.includes(DASHBOARDS_FLAG) === true;

// ----- Words for codes -----

/** Every route refusal in words. */
export const ROUTE_COPY: Readonly<Record<DashboardRouteCode, Words>> = {
    [DASHBOARD_ROUTE_CODES.flagsUnavailable]: dashboards('route.flags-unavailable'),
    [DASHBOARD_ROUTE_CODES.notFound]: dashboards('route.not-found'),
    [DASHBOARD_ROUTE_CODES.forbidden]: dashboards('route.forbidden'),
    [DASHBOARD_ROUTE_CODES.badRequest]: dashboards('route.bad-request'),
    [DASHBOARD_ROUTE_CODES.invalid]: dashboards('route.invalid'),
    [DASHBOARD_ROUTE_CODES.conflict]: dashboards('route.conflict'),
    [DASHBOARD_ROUTE_CODES.checksFailing]: dashboards('route.checks-failing'),
    [DASHBOARD_ROUTE_CODES.reloadToEdit]: dashboards('route.reload-to-edit'),
    [DASHBOARD_ROUTE_CODES.reviewChanged]: dashboards('route.review-changed'),
    [DASHBOARD_ROUTE_CODES.checkAgain]: dashboards('route.check-again'),
    [DASHBOARD_ROUTE_CODES.inAnotherSpace]: dashboards('route.in-another-space'),
    [DASHBOARD_ROUTE_CODES.tooLarge]: dashboards('route.too-large'),
    [DASHBOARD_ROUTE_CODES.unknownBlock]: dashboards('route.unknown-block'),
    [DASHBOARD_ROUTE_CODES.noDetail]: dashboards('route.no-detail'),
    [DASHBOARD_ROUTE_CODES.noMetric]: dashboards('route.no-metric'),
    [DASHBOARD_ROUTE_CODES.rowNotFound]: dashboards('route.row-not-found'),
    [DASHBOARD_ROUTE_CODES.drawnTooLongAgo]: dashboards('route.drawn-too-long-ago'),
};

/** Every block error in words. */
export const RUN_COPY: Readonly<Record<DashboardRunCode, Words>> = {
    [DASHBOARD_RUN_CODES.sourceUnavailable]: dashboards('run.source-unavailable'),
    [DASHBOARD_RUN_CODES.queryFailed]: dashboards('run.query-failed'),
    [DASHBOARD_RUN_CODES.tooManyToSort]: dashboards('run.too-many-to-sort'),
    [DASHBOARD_RUN_CODES.figureGone]: dashboards('run.figure-gone'),
    [DASHBOARD_RUN_CODES.figureChanged]: dashboards('run.figure-changed'),
    [DASHBOARD_RUN_CODES.specProblems]: dashboards('run.spec-problems'),
    [DASHBOARD_RUN_CODES.tableMissing]: dashboards('run.table-missing'),
    [DASHBOARD_RUN_CODES.queryTimeout]: dashboards('run.timeout'),
    [DASHBOARD_RUN_CODES.analyticsTimeout]: dashboards('run.timeout'),
    [DASHBOARD_RUN_CODES.analyticsBusy]: dashboards('run.busy'),
    [DASHBOARD_RUN_CODES.analyticsOff]: dashboards('run.analytics-off'),
    [DASHBOARD_RUN_CODES.rateLimited]: dashboards('run.rate-limited'),
    [DASHBOARD_RUN_CODES.tooManyBuckets]: dashboards('run.too-many-buckets'),
};

/** A block error's line, by its code; a code the list doesn't have reads as `query_failed`. */
export const runCodeLine = (code: unknown): Words => RUN_COPY[blockErrorCode(code)];

/** Why a read or a run failed: the route's code, no answer, or anything else. */
export function sourceErrorLine(
    error: (Pick<DashboardSourceError, 'kind' | 'code' | 'status'> & { reviewFirst?: boolean }) | null,
): Words {
    if (error?.reviewFirst) {
        return dashboards('route.review-first');
    }
    if (error?.kind === 'refused' && error.code !== null) {
        return ROUTE_COPY[error.code];
    }
    if (error === null || error.kind === 'offline') {
        return dashboards('page.unreachable');
    }
    return error.status === 429 ? RUN_COPY[DASHBOARD_RUN_CODES.rateLimited] : dashboards('page.failed');
}

// ----- The list -----

export interface DashboardRow {
    readonly id: string;
    readonly title: string;
    readonly spaceId: string | null;
    readonly draft: boolean;
    /** "Draft" for a draft; none otherwise. */
    readonly subtitle: Words | null;
}

export interface DashboardGroup {
    /** `personal`, or the Space's id. */
    readonly key: string;
    readonly title: Line;
    readonly rows: readonly DashboardRow[];
}

const rowOf = (summary: DashboardSummary): DashboardRow => ({
    id: summary.id,
    title: summary.title,
    spaceId: summary.spaceId,
    draft: summary.status === 'draft',
    subtitle: summary.status === 'draft' ? dashboards('list.draft') : null,
});

/**
 * The list's groups: the person's own dashboards first, then one group per Space they read, in the
 * Spaces list's order, each in the server's order (by title). A dashboard of a Space the phone doesn't
 * list (lost since) isn't shown; an empty group isn't either.
 */
export function dashboardGroups(
    list: readonly DashboardSummary[],
    spaces: readonly { readonly id: string; readonly name: string }[],
): DashboardGroup[] {
    const groups: DashboardGroup[] = [];
    const personal = list.filter((summary) => summary.spaceId === null).map(rowOf);
    if (personal.length > 0) {
        groups.push({ key: 'personal', title: dashboards('list.personal'), rows: personal });
    }
    for (const space of spaces) {
        const rows = list.filter((summary) => summary.spaceId === space.id).map(rowOf);
        if (rows.length > 0) {
            groups.push({ key: space.id, title: space.name, rows });
        }
    }
    return groups;
}

// ----- A dashboard's lines -----

/** What the line under the title is decided from. */
export interface RunLineState {
    readonly run: ShownRun | null;
    readonly definition: ReadDefinition | null;
    readonly error: Pick<DashboardSourceError, 'kind' | 'code' | 'status'> | null;
    readonly running: boolean;
    readonly rangeFailed?: RangeFailed | null;
    readonly now: number;
}

/** The date range that couldn't be loaded, once nothing else is asked for: then "Try again" stands beside the line. */
export const rangeFailedOf = (state: Pick<RunLineState, 'run' | 'running' | 'rangeFailed'>): RangeFailed | null =>
    state.run !== null && !state.running ? (state.rangeFailed ?? null) : null;

/** What the page shows from before a refresh. */
const olderOf = ({ definition, run }: RunLineState) => (definition === null ? undefined : keptFigures(definition, run));

/**
 * The line under the title: when the run shown ran, whether it is an offline copy, and what of it is
 * from before a refresh that found the data busy, or for which dates it is after another date range
 * couldn't be loaded (as the web's page says it).
 */
export function runLine(state: RunLineState): Words | null {
    const { run, error } = state;
    if (run === null) {
        return null;
    }
    const older = olderOf(state);
    const failed = rangeFailedOf(state);
    if (failed !== null) {
        return rangeFailedLine(
            failed,
            run.params[RANGE_PARAM] as QueryWindow,
            keptTime(older?.since ?? run.at, state.now),
        );
    }
    if (error !== null && !state.running) {
        // With nothing of the run itself showing, its time would be that of a refresh that read nothing.
        const time = older && !older.updated ? older.since : run.at;
        return error.kind === 'offline' ? dashboards('page.offline', { time }) : dashboards('page.stale', { time });
    }
    if (older === undefined) {
        return dashboards('page.updated', { time: run.at });
    }
    const since = keptTime(older.since, state.now);
    return older.updated
        ? dashboards(older.later ? 'page.updated-kept-later' : 'page.updated-kept', {
              time: keptTime(run.at, state.now),
              count: older.count,
              since,
          })
        : dashboards(older.later ? 'page.kept-later' : 'page.kept', { since });
}

/** What a screen reader was told of figures that are no longer current: of which run and why, and its line. */
export interface StaleNotice {
    readonly of: string;
    readonly line: Words;
    /** The pull to refresh it is from: after another, the same words are said again. */
    readonly pulls: number;
}

/**
 * What a screen reader is told once the run shown stops being current: `runLine`'s offline or stale
 * line, said once per outage, or its line about figures from before a refresh, once for each pull to
 * refresh, and when an automatic read changes it.
 * `held` stays while a read or a run is out, and while the same run fails again, and goes only once
 * the dashboard is settled with every figure the run's, or shows no run.
 */
export function staleNotice(
    held: StaleNotice | null,
    state: RunLineState & { readonly reading: boolean; readonly pulls: number },
): StaleNotice | null {
    const { run, error, running, reading, pulls } = state;
    if (run === null) {
        return null;
    }
    const failed = rangeFailedOf(state);
    const older = error === null ? olderOf(state) : undefined;
    if (running || (error === null && failed === null && (reading || older === undefined))) {
        return running || reading ? held : null;
    }
    // By what is older, not by the words: "today" ending changes the line with nothing new to say.
    const of =
        failed !== null
            ? `range ${failed.n}`
            : older === undefined
              ? `${run.at}`
              : `${run.at} ${older.updated} ${older.count} ${older.since} ${pulls}`;
    const line = runLine(state);
    return line === null || held?.of === of ? held : { of, line, pulls };
}

/** The line over the list, always there: when it was read, and whether the last read got no answer. */
export const listLine = (readAt: number, offline: boolean): Words =>
    dashboards(offline ? 'list.offline' : 'list.updated', { time: readAt });

// ----- Blocks -----

/** Why a block has no figures to draw. */
export type BlockState =
    | { readonly kind: 'loading' }
    | { readonly kind: 'no-access'; readonly line: Words }
    | { readonly kind: 'error'; readonly line: Words }
    /** `more`: further reasons, said after it. */
    | { readonly kind: 'empty'; readonly line: Words; readonly more?: readonly Words[] };

const LOADING: BlockState = { kind: 'loading' };

/** A block over data the person can't read: its title, above, says which. */
const NO_ACCESS = dashboards('block.no-access');

/** Whether a run stopped because it took too long, where fewer dates would take less. */
const tookTooLong = (code: unknown) =>
    code === DASHBOARD_RUN_CODES.queryTimeout || code === DASHBOARD_RUN_CODES.analyticsTimeout;

/** A block's state from its answer: none when it has figures. `inRange`: it follows the dashboard's date range. */
export function answerState(
    answer: BlockAnswer | undefined,
    ran: boolean,
    type = '',
    inRange = false,
): BlockState | null {
    if (answer === undefined) {
        return ran ? { kind: 'error', line: RUN_COPY[DASHBOARD_RUN_CODES.queryFailed] } : LOADING;
    }
    switch (answer.status) {
        case 'ok':
            return null;
        case 'no_access':
            return { kind: 'no-access', line: NO_ACCESS };
        case 'error':
            return {
                kind: 'error',
                line: answer.step
                    ? tooManyLine(answer.step, type)
                    : inRange && tookTooLong(answer.code)
                      ? dashboards('run.timeout-range')
                      : runCodeLine(answer.code),
            };
    }
}

/** The figure a tile, cell or axis shows; empty for none. */
export const figureText = (value: number | null, column: FigureColumn | undefined) => formatFigure(value, column);

/**
 * The column a block reads, or, when the result has no such column, its time column: a time axis's
 * column is named after the time field the query read, which a parameter's `$switch` changes (the
 * definition says `month`, the result `paid_on`). The web reads it the same way. A chart that names
 * no x reads the time column by design (shared's `chartX`): that isn't a fallback.
 */
export function columnOrTime(
    result: Pick<SpecResult, 'columns'>,
    name: string | undefined,
): { name: string; fellBack: boolean } {
    if (name === undefined) {
        return { name: chartX(result, undefined) ?? '', fellBack: false };
    }
    if (result.columns.some((column) => column.name === name)) {
        return { name, fellBack: false };
    }
    const time = result.columns.find((column) => column.role === 'time');
    return time === undefined ? { name, fellBack: false } : { name: time.name, fellBack: true };
}

/** A label cell's words: a bucket's start, a datetime in the run's zone, a choice's or person's name, else the value as text. */
export function labelText(
    result: Pick<SpecResult, 'columns' | 'users'>,
    row: Pick<SpecRow, 'values' | 'other'>,
    { column: name, bucket }: { column: string; bucket: Bucket | undefined },
    timeZone: string,
    words: ValueWords,
): string {
    const column = columnOf(result, name);
    const value = cellName(row.values[name] ?? null, column, result.users);
    if (value === null) {
        return row.other ? (words.other ?? '—') : words.none;
    }
    if (column?.kind === 'checkbox') {
        return rowLabel(result, row, { column: name }, 'full', words);
    }
    if (bucket !== undefined) {
        return bucketLabel(value, bucket, 'period');
    }
    if (typeof value === 'string' && column?.kind === 'datetime' && !Number.isNaN(Date.parse(value))) {
        return dateTimeFormat({ timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(Date.parse(value));
    }
    if (typeof value === 'string' && column?.kind === 'date' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
        return bucketLabel(value, 'day', 'full');
    }
    return typeof value === 'number' ? formatFigure(value, column) : String(value);
}

/** The windows a comparison column may name, said after "vs". */
const VERSUS = [
    'previous_year',
    'previous_period',
    'previous_month',
    'previous_quarter',
    'ytd',
    'trailing_12_months',
    'this_month',
    'this_quarter',
] as const;

/**
 * What a tile's figure is compared with: its days, "vs Dec 1 – 10, 2025", or its period's name where the answer doesn't
 * say them. Should they take two lines, they part after the dash, not within a date.
 */
function againstLine(result: SpecResult | undefined, measure: string, column: string | undefined): Words | null {
    const days = result && column !== undefined ? comparedDays(result, measure, column)?.days : undefined;
    return days === undefined
        ? versusLine(result, column)
        : dashboards('tile.versus', { window: days.replaceAll(' ', '\u00A0').replace('\u2009\u2013', '\u202F\u2013') });
}

/** "vs previous year" for a comparison column (`net:previous_year`), from its window; none for another. */
export function versusLine(result: Pick<SpecResult, 'columns'> | undefined, column: string | undefined): Words | null {
    if (column === undefined) {
        return null;
    }
    const window =
        (result && columnOf(result, column)?.window) ??
        (column.includes(':') ? column.slice(column.indexOf(':') + 1) : '');
    return (VERSUS as readonly string[]).includes(window)
        ? dashboards('tile.versus', { window: dashboards(`versus.${window}`) })
        : null;
}

/** How a figure moved, in words: a percent's change in points, else as a share of the previous figure. */
export interface ChangeView {
    readonly direction: 'up' | 'down' | 'flat';
    readonly tone: 'good' | 'bad' | 'flat';
    readonly text: Line;
}

/**
 * A tile's change: a percent moves in points ("4.2 pts"), never a percent of a percent; anything else
 * as a share of the previous figure ("6.3%"), or the difference when the previous figure was 0.
 */
export function tileChange(
    value: SpecCell | undefined,
    previous: SpecCell | undefined,
    column: FigureColumn | undefined,
    better: Better | undefined,
): ChangeView | null {
    const moved = change(value, previous, better);
    if (moved === null || (column?.kind === 'percent' && moved.points === null)) {
        return null;
    }
    const text: Line =
        column?.kind === 'percent'
            ? dashboards('tile.points', { value: Math.abs(moved.points!) })
            : moved.ratio === null
              ? formatFigure(Math.abs(moved.difference), column)
              : formatRatio(Math.abs(moved.ratio)).replace(/^\+/, '');
    return { direction: moved.direction, tone: moved.tone, text };
}

/** A table's change cell: signed; a percent in points; none when the previous figure was 0. */
export function cellChange(
    value: SpecCell | undefined,
    previous: SpecCell | undefined,
    column: FigureColumn | undefined,
    better: Better | undefined,
): ChangeView | null {
    const moved = change(value, previous, better);
    const points = column?.kind === 'percent';
    if (moved === null || (points ? moved.points : moved.ratio) === null) {
        return null;
    }
    const sign = moved.difference > 0 ? '+' : moved.difference < 0 ? '−' : '';
    return {
        direction: moved.direction,
        tone: moved.tone,
        text: points
            ? dashboards('change.points', { sign, value: Math.abs(moved.points!) })
            : formatRatio(moved.ratio!),
    };
}

export interface TileView {
    /** The metric it shows, when it can say how the figure is worked out. */
    readonly explain: string | null;
    /** The column its figure is compared with. */
    readonly comparison?: string;
    readonly label: string;
    readonly value: string;
    /** No figure in the period. */
    readonly empty: boolean;
    /** Why there is none; null when that isn't known. */
    readonly none: Words | null;
    /** A level alone in its block: that it is as of now, which the block says of several. */
    readonly asOf?: Words;
    /** The days a partial figure is of; the day it is from, and that of the one it is compared with, where that isn't its period's last. */
    readonly recorded: readonly Words[];
    readonly change: ChangeView | null;
    readonly versus: Line | null;
    /** The previous figure, after the change ("($1,305,910)"). */
    readonly previous: Words | null;
    readonly partial: boolean;
    readonly warning: boolean;
    readonly unverified: boolean;
    readonly highlight: boolean;
    /** This period's line, from another block; null without one. */
    readonly spark: readonly (number | null)[] | null;
}

/** What a legend entry stands for: a series, the comparison, or the series added up. */
export type ChartSlot = number | 'comparison' | 'total';

/** One of the block's rows or columns, as the block calls it: "Nov 2026". */
export interface ExplainRow extends ShownRow {
    readonly title: string;
    /** What the block calls the one field it is split by. */
    readonly split?: string;
}

/** One column's figures, which a tap on it shows. */
export interface ChartColumn {
    /** "Nov 2026", or a whole week: "Dec 7 – Dec 13, 2026". */
    readonly title: string;
    readonly partial: boolean;
    /** How much of it counts, where that is known: "Partial, 4 of 7 days". */
    readonly cut?: Words;
    readonly unverified: boolean;
    /** Several values together, drawn in their gray. */
    readonly other?: true;
    /** Each slot's figure in full, "—" for none, in the order they are listed; with its day, as a cell's. */
    readonly figures: readonly {
        readonly slot: ChartSlot;
        readonly label: Line;
        readonly value: string;
        readonly day?: Line;
    }[];
    /** Why a figure is missing. */
    readonly reasons: readonly Words[];
    /** What asks how its figures are worked out; null for several values together. */
    readonly asks: ExplainRow | null;
}

export interface ChartView {
    readonly model: ChartModel;
    readonly columns: readonly ChartColumn[];
    readonly stacked: boolean;
    /** The series' and comparison's legend, in order. */
    readonly legend: readonly { readonly label: string; readonly slot: number | 'comparison' | 'rest' }[];
    /** "20 of 137 shown"; null when it shows every group, or the others together. */
    readonly limited: Words | null;
    /** "* Dec 2026 is partial (2 of 31 days)", and the earlier period's days where they differ (`chartNote`); null with nothing to say. */
    readonly partialNote: Words | null;
    /** The buckets holding figures not checked yet (`model.unverified`), each marked under the chart; null with none. */
    readonly unverifiedNote: Words | null;
    /** From which days a balance's past figures are, and why some are missing. */
    readonly recorded: readonly Words[];
    /** What a screen reader says for the chart. */
    readonly summary: Words;
}

export interface CellView {
    readonly text: Line;
    readonly tone?: ChangeView['tone'];
    /** A share's part of the whole, 0 to 1, for its bar. */
    readonly share?: number;
    /** The day a balance's past figure was recorded, where that isn't its period's last. */
    readonly day?: Line;
    /** The two as a screen reader says them: "168, recorded November 27". */
    readonly spoken?: Words;
}

export interface TableRowView {
    readonly key: string;
    readonly label: string;
    readonly partial: boolean;
    /** As a chart column's. */
    readonly cut?: Words;
    readonly unverified: boolean;
    /** Several values together: they open to nothing, and their name recedes. */
    readonly other?: true;
    readonly cells: readonly CellView[];
    /** As a chart column's; null in a row's detail too, whose rows aren't the block's. */
    readonly asks: ExplainRow | null;
}

export type DetailView =
    | { readonly kind: 'loading' }
    | { readonly kind: 'failed'; readonly line: Words }
    /** `lines`: why; empty when all that is known is that there are no rows. */
    | { readonly kind: 'empty'; readonly lines: readonly Words[] }
    | {
          readonly kind: 'rows';
          readonly rows: readonly TableRowView[];
          readonly truncated: Words | null;
          readonly recorded: readonly Words[];
      };

export interface TableView {
    readonly label: string;
    readonly columns: readonly string[];
    readonly rows: readonly (TableRowView & { readonly open: boolean; readonly detail: DetailView | null })[];
    readonly total: readonly CellView[] | null;
    /** Unverified figures left out of the total, as their own row (`showExcluded`). */
    readonly excluded: readonly CellView[] | null;
    /** As a chart's. */
    readonly limited: Words | null;
    readonly truncated: Words | null;
    /** As a chart's. */
    readonly recorded: readonly Words[];
    /** Rows open to their detail. */
    readonly opens: boolean;
}

/** A table's columns on the phone: none narrower than its figures, scrolled sideways past the screen. */
export interface TableLayout {
    /** At large text a name stands over its row's figures, as wide as the card. */
    readonly stacked: boolean;
    /** The label column's width. */
    readonly label: number;
    /** Each figure column's width. */
    readonly figure: number;
    /** The space it has. */
    readonly available: number;
    /** The whole table's width: that space, or more when it scrolls. */
    readonly width: number;
    /** Whether the columns need more than the space: the table scrolls sideways. */
    readonly scrolls: boolean;
    /** Where a scroll of the figures comes to rest: a whole column on, so that the names have whole ones beside them. */
    readonly stops: readonly number[];
}
/** What a table's texts need at the reader's text size, in points. */
export interface TableNeeds {
    /** Its longest name, and its longest figure or word of a heading. */
    readonly label: number;
    /** The longest single word of its names, with what stands beside them. */
    readonly word?: number;
    readonly figure: number;
    readonly fontScale: number;
}

/**
 * The narrowest label column: a name like "Northeast" on one line beside its chevron (an Unverified
 * tag goes under the name, never beside it), so a two-figure table fits a 390-point phone's card.
 */
export const TABLE_LABEL_MIN = 112;
/** How far the label column widens for one long word, which would break in the middle otherwise. */
export const TABLE_WORD_MAX = 148;
/** The lines a name takes at most beside its figures; past them it is cut. */
export const TABLE_NAME_LINES = 2;
/** A figure column where there is room: a figure like "$1,234,567" or "+12.4 pts" at the body size. */
export const TABLE_FIGURE_MIN = 96;
/** The narrowest one, where its own figures are short: a heading's word still fits. */
export const TABLE_FIGURE_LEAST = 72;
/** The gap before each figure column (the rows' `gap-2`). */
export const TABLE_GAP = 8;
/** The shade at the edge of a table that goes on: whole figures end before it. */
export const TABLE_SHADE = 14;

/**
 * The widths of a table of `columns` figure columns in `available` points: every column at least what its
 * figures need; the space left over shared out (the label's share 1.6 a figure's). Past the screen it
 * scrolls sideways (CB-452: up to 20 columns) under the names, which stay. As many whole columns as fit
 * take the space beside them, short of the shade at the edge, so that at rest none is cut: "$123" of "$123,500" reads as an amount.
 */
export function tableLayout(available: number, columns: number, need: TableNeeds): TableLayout {
    const least = Math.ceil(Math.max(TABLE_FIGURE_LEAST, need.figure));
    // Beside the narrowest names, a figure this long would be cut: they go over the figures as well.
    const beside = available - TABLE_GAP - TABLE_SHADE - least;
    const stacked = stacksAccessory(need.fontScale) || (available > 0 && beside < TABLE_LABEL_MIN);
    const widest = Math.min(need.label, TABLE_LABEL_MIN * need.fontScale, beside);
    const word = Math.min(need.word ?? 0, TABLE_WORD_MAX * need.fontScale, beside);
    const label = stacked ? available : Math.round(Math.max(TABLE_LABEL_MIN, widest, word));
    /** Where the first figure column starts. */
    const start = stacked ? 0 : label + TABLE_GAP;
    const across = (figure: number, count = columns) => count * (figure + TABLE_GAP) - TABLE_GAP;
    if (stacked && available > 0 && across(least) <= available) {
        const figure = (available + TABLE_GAP) / columns - TABLE_GAP;
        return { stacked, label, figure, available, width: available, scrolls: false, stops: [] };
    }
    const wanted = Math.max(TABLE_FIGURE_MIN, least);
    const figureOf = start + across(wanted) <= available ? wanted : least;
    if (!stacked && start + across(figureOf) <= available) {
        const share = (available - start - across(figureOf)) / (columns + 1.6);
        return {
            ...{ stacked, label: label + share * 1.6, figure: figureOf + share },
            ...{ available, width: available, scrolls: false, stops: [] },
        };
    }
    // One wider than the whole card is as wide as that: its figures shrink.
    const space = available > 0 ? available - start - TABLE_SHADE : least;
    const whole = Math.max(1, Math.min(columns, Math.floor((space + TABLE_GAP) / (least + TABLE_GAP))));
    const figure = (space + TABLE_GAP) / whole - TABLE_GAP;
    const width = start + across(figure) + TABLE_SHADE;
    const stops = Array.from({ length: columns - whole + 1 }, (_, i) => i * (figure + TABLE_GAP));
    return { stacked, label, figure, available, width, scrolls: true, stops };
}

export interface CheckView {
    readonly name: string;
    readonly label: string;
    readonly status: CheckStatus;
    readonly line: Words;
    /** The dates it covers, when they aren't the dashboard's date range. */
    readonly dates: Words | null;
}

interface Base {
    readonly name: string;
    readonly title: string;
    readonly description: string | null;
    /** Its figures, or only its tiles' small lines, are from before a refresh that couldn't read them. */
    readonly kept: Words | null;
    /** On a dashboard with a date range: the dates it covers when it has its own, or those its figures are checked for. */
    readonly dates: Words | null;
    /** Whose days its balances are recorded by, where they aren't the dashboard's, or were another zone's before. */
    readonly zones: readonly Words[];
    /** The metrics it shows that can say how they are worked out, to those who can't read their data too. */
    readonly explains: readonly string[];
}

/** The words a block's figures need as text: those for values that have none of their own, and the total row's name. */
export interface BlockWords extends ValueWords {
    readonly total?: string;
}

export type BlockView =
    | (Base & {
          readonly kind: 'tiles';
          readonly state: BlockState | null;
          readonly tiles: readonly TileView[];
          /** Said once under them all: that rows without an amount aren't in their figures. */
          readonly recorded: readonly Words[];
      })
    | (Base & {
          readonly kind: 'chart';
          readonly type: 'bar' | 'line';
          readonly state: BlockState | null;
          readonly chart: ChartView | null;
          readonly unverified: boolean;
      })
    | (Base & {
          readonly kind: 'table';
          readonly state: BlockState | null;
          readonly table: TableView | null;
          readonly unverified: boolean;
      })
    | (Base & {
          readonly kind: 'checks';
          readonly state: BlockState | null;
          readonly checked: Words | null;
          readonly checks: readonly CheckView[];
          readonly gaps: readonly Words[];
      })
    | (Base & {
          readonly kind: 'status';
          readonly state: BlockState | null;
          readonly status: CheckStatus | null;
          readonly pill: Words;
      })
    | (Base & { readonly kind: 'text' | 'notes'; readonly markdown: string })
    | (Base & {
          readonly kind: 'callout';
          readonly tone: 'info' | 'warning' | 'success';
          readonly lead: string;
          readonly markdown: string | null;
      })
    | (Base & { readonly kind: 'unsupported' });

/** The run's answers as shared's conditions read them. */
export function figuresOf(run: DashboardRunResponse | null): DashboardFigures {
    return {
        results: Object.fromEntries(
            Object.entries(run?.blocks ?? {}).flatMap(([name, answer]) =>
                answer.status === 'ok' ? [[name, answer.result]] : [],
            ),
        ),
        checks: run?.checks ?? [],
    };
}

const BINDING = /\{\{\s*([A-Za-z0-9_.:-]{1,128})\s*\}\}/g;
/** Every ASCII punctuation character, which CommonMark lets a backslash escape. */
const PUNCTUATION = /[!-/:-@[-`{-~]/g;

/**
 * A text's Markdown with each `{{ name }}` put in as a bold figure, escaped so a value is never
 * Markdown; a name with no value shows a dash. As the web's `bindFigures`, before parsing here, so
 * the escape is what keeps a value plain.
 */
export function boundMarkdown(markdown: string, bindings: Readonly<Record<string, string>>): string {
    return markdown.replace(BINDING, (_, name: string) => {
        const value = Object.hasOwn(bindings, name) ? bindings[name]! : '—';
        return `**${value.replace(PUNCTUATION, (c) => `\\${c}`)}**`;
    });
}

/** How long ago `at` was, for "Checked 12 minutes ago". */
export function checkedLine(at: number, now: number): Words {
    const minutes = Math.max(0, Math.round((now - at) / 60_000));
    if (minutes < 1) {
        return dashboards('checks.checked', { context: 'now' });
    }
    if (minutes < 60) {
        return dashboards('checks.checked', { context: 'minutes', count: minutes });
    }
    const hours = Math.round(minutes / 60);
    return hours < 48
        ? dashboards('checks.checked', { context: 'hours', count: hours })
        : dashboards('checks.checked', { context: 'days', count: Math.round(hours / 24) });
}

const checksOf = (names: readonly string[], checks: readonly DashboardCheckResult[]) =>
    names.flatMap((name) => checks.filter((check) => check.name === name));

/** A check's line: its figures compared, its share and limit, its counts, or that it couldn't run (never the server's reason). */
export function checkLine(check: DashboardCheckResult): Words {
    if (check.status === 'unknown') {
        return check.reasonCode === 'nothing_to_check'
            ? dashboards('checks.nothing-to-check')
            : check.reasonCode === 'mixed_signs'
              ? dashboards('checks.mixed-signs')
              : check.reasonCode === 'no_dates'
                ? dashboards('checks.no-dates')
                : dashboards('checks.cant-run');
    }
    const show = (value: number | null | undefined) => (value == null ? '—' : formatFigure(value, check.format));
    if (check.left !== undefined && check.right !== undefined) {
        return dashboards('checks.compare', {
            ...(check.tolerance === undefined ? {} : { context: check.status === 'pass' ? 'within' : 'over' }),
            left: show(check.left),
            right: show(check.right),
            difference: show(check.difference),
            tolerance: show(check.tolerance),
        });
    }
    if (check.newest !== undefined && check.limit !== undefined) {
        return dashboards('checks.fresh', { newest: formatMoment(check.newest), limit: formatMoment(check.limit) });
    }
    if (check.share !== undefined && check.max !== undefined) {
        const figures = { share: formatShare(check.share, check.max), max: formatLimit(check.max) };
        return check.whole
            ? dashboards('checks.share-sum', {
                  ...figures,
                  whole: formatFigure(check.whole.value, check.whole.column),
              })
            : dashboards('checks.share', { ...figures, count: check.rows ?? 0 });
    }
    return dashboards('checks.count', { count: check.rows ?? 0, unmatched: check.unmatched ?? 0 });
}

/** The pill's words: the worst state and how many are in it, or none yet. */
export function pillLine(
    checks: readonly Pick<DashboardCheckResult, 'status'>[],
    /** One of them covers other dates than the date range: passing, they say nothing of it. */
    otherDates = false,
): {
    status: CheckStatus | null;
    pill: Words;
} {
    const status = worstStatus(checks);
    if (status === null) {
        return { status, pill: dashboards('checks.none') };
    }
    if (status === 'pass' && otherDates) {
        return { status, pill: dashboards('pill.own-dates') };
    }
    const count = checks.filter((check) => check.status === status).length;
    return { status, pill: dashboards('pill.status', { context: status, count }) };
}

function tilesView(
    block: Extract<DashboardBlock, { type: 'tiles' }>,
    result: SpecResult | undefined,
    figures: DashboardFigures,
    ran: boolean,
    explains: readonly string[],
    /** The days said over the blocks, for a block that follows them. */
    above: ClosedRange | undefined,
): TileView[] {
    const unverified = blockUnverified(block, figures);
    return block.tiles.map((tile) => {
        const column = result ? columnOf(result, tile.measure) : undefined;
        const value = result ? tileFigure(result, tile.measure) : null;
        const previous = result && tile.comparison ? tileFigure(result, tile.comparison) : null;
        const said = result ? tileRecorded(result, tile.measure, tile.comparison) : {};
        const sparkResult =
            tile.spark && Object.hasOwn(figures.results, tile.spark.block)
                ? figures.results[tile.spark.block]
                : undefined;
        return {
            explain: explains.includes(tile.measure) ? tile.measure : null,
            label: tile.label,
            value: figureText(value, column),
            empty: value === null,
            none: value === null && said.none ? recordedWords(said.none) : null,
            recorded:
                value === null
                    ? []
                    : [result && tileSoFar(result, tile.measure, above), said.on, said.against].flatMap((note) =>
                          note ? [recordedWords(note)] : [],
                      ),
            change:
                result && tile.comparison
                    ? tileChange(tileCell(result, tile.measure), tileCell(result, tile.comparison), column, tile.better)
                    : null,
            ...(tile.comparison === undefined ? {} : { comparison: tile.comparison }),
            versus: tile.comparisonLabel ?? againstLine(result, tile.measure, tile.comparison),
            previous:
                tile.showPrevious === true && previous !== null
                    ? dashboards('tile.previous', { value: formatFigure(previous, column) })
                    : null,
            partial: !!result && tilePartial(result, tile.measure),
            warning: ran && tile.warnWhen !== undefined && conditionHolds(tile.warnWhen, figures),
            unverified,
            highlight: tile.highlight === true,
            spark:
                // Under a figure only, as on the web.
                sparkResult && tile.spark && value !== null
                    ? sparkResult.rows.map((row) => figure(row.values[tile.spark!.measure]))
                    : null,
        };
    });
}

/** How much of a period counts, for what shows it. */
const cutOf = (cut: BucketCut | undefined): { readonly cut?: Words } =>
    cut ? { cut: webBlocks('mark.partial-days', { done: cut.days, count: cut.of }) } : {};

/** Each column's figures, as the web's tooltip has them: with several series, what they add up to as well. */
/** What asks about one of a block's rows, which `label` names. Several values together are no one row. */
function asksOf(
    result: SpecResult,
    row: SpecRow,
    title: string,
    column: string,
    named: readonly { readonly column: string; readonly label?: string | undefined }[],
): ExplainRow | null {
    if (row.other) {
        return null;
    }
    const groups = result.columns.filter(({ role }) => role === 'group');
    const split = groups.length === 1 ? named.find((one) => one.column === groups[0]!.name)?.label : undefined;
    return { key: tableRowKey(result, row, column), column, title, ...(split ? { split } : {}) };
}

function chartColumns(
    model: ChartModel,
    reasons: (i: number) => readonly Words[],
    asks: (i: number) => ExplainRow | null,
): ChartColumn[] {
    const text = (value: number) => formatFigure(value, model.column);
    return model.periods.map((title, i) => {
        const shown = ({ values, days, uses }: ChartModel['series'][number]) => {
            const value = values[i] ?? null;
            const day = value === null ? undefined : days?.[i];
            return {
                value: value === null ? '—' : text(value),
                ...(day ? { day: uses?.[i] ? webBlocks('recorded.uses-day', { day }) : day } : {}),
            };
        };
        const total = figure(sumOf(model.series.map((series) => chartCell(series, i))));
        return {
            title,
            partial: model.partial[i] === true,
            ...cutOf(model.cuts?.[i]),
            unverified: model.unverified[i] === true,
            ...(model.others?.[i] ? { other: true as const } : {}),
            reasons: reasons(i),
            asks: asks(i),
            figures: [
                ...model.series.map((series, slot) => ({ slot, label: series.label, ...shown(series) })),
                ...(model.comparison
                    ? [{ slot: 'comparison' as const, label: model.comparison.label, ...shown(model.comparison) }]
                    : []),
                ...(model.series.length > 1 && total !== null
                    ? [
                          {
                              slot: 'total' as const,
                              label: dashboards('table.total'),
                              value: text(total),
                          },
                      ]
                    : []),
            ],
        };
    });
}

/**
 * The columns whose names, and whose figures, may take the most room under the chart: all of them but
 * those that differ only in their digits, which are all as wide (`tabular-nums`). Which of the rest is
 * the widest only the phone's own layout knows, so none is left out by its length.
 */
export function legendRoom(columns: readonly ChartColumn[]) {
    const each = (said: (column: ChartColumn) => unknown) => [
        ...new Map(columns.map((column) => [JSON.stringify(said(column)).replace(/\d/g, '0'), column])).values(),
    ];
    return {
        titles: each(({ title, partial, cut, unverified }) => [title, partial, cut, unverified]),
        figures: each(({ figures, reasons }) => [
            figures.map(({ slot, value, day }) => [slot === 'total', value, day]),
            reasons,
        ]),
    };
}

/** A shared note as a line of the app's, its parts too. */
function noteWords(
    { key, values }: NoteText | RecordedText,
    line: (key: string, values: Words['values']) => Words,
): Words {
    const word = <T extends string | number>(value: T | NoteText | RecordedText): T | Words =>
        typeof value === 'object' ? noteWords(value, line) : value;
    const filled = Object.entries(values).map(([name, value]): [string, WordValue] => [
        name,
        Array.isArray(value) ? value.map(word) : word(value),
    ]);
    return line(key, Object.fromEntries(filled));
}

/** What is said of a block's figures (`recorded-notes.ts`), in the web's words. */
export const recordedWords = (note: RecordedText): Words =>
    noteWords(note, (key, values) => webBlocks(`recorded.${key}`, values));

/** A chart or table without any row: why, where that is known, else that there is nothing. */
function emptyState(reasons: readonly RecordedText[]): BlockState {
    const [line, ...more] = reasons.map(recordedWords);
    return { kind: 'empty', line: line ?? dashboards('block.empty'), ...(more.length ? { more } : {}) };
}

type ChartBlock = Extract<DashboardBlock, { type: 'bar' | 'line' }>;

/** A chart's notes on its balances' past figures, a total's only where nothing else says why it is empty. */
function chartNotes(block: ChartBlock, result: SpecResult, titles: readonly string[], words: BlockWords) {
    const x = columnOrTime(result, block.x).name;
    const bucket = stepOf(result, x, block.bucket);
    return recordedNotes(result, {
        columns: [...block.series, ...(block.comparison ? [block.comparison] : [])],
        rowName: (_, i) => titles[i] ?? '',
        ...(result.rows.length ? {} : { total: words.total ?? '—' }),
        ...(bucket ? { bucket } : {}),
        ...(columnOf(result, x)?.role === 'group' ? { split: block.xLabel } : {}),
    });
}

/**
 * What a screen reader says for a chart: its points, and which of its periods or groups have no figure.
 * One with a reason isn't named: the line under the chart says it, with why.
 */
function chartSummary(block: ChartBlock, result: SpecResult, model: ChartModel): Words {
    // A period with only the figure it is compared with has a point too.
    const drawn = [...model.series, ...(model.comparison ? [model.comparison] : [])];
    const missing = [...model.titles.keys()].filter((i) => drawn.every(({ values }) => values[i] == null));
    // Called by its month, a row doesn't show that it is of the other values, and the line under the chart says nothing.
    const byGroup = columnOf(result, columnOrTime(result, block.x).name)?.role === 'group';
    // The reason of a figure it is compared with names the earlier period, not this one.
    const reasoned = (i: number) =>
        block.series.some(({ column }) => {
            const row = result.rows[i];
            const note = row?.recorded?.[column];
            return (
                !!row?.empty?.[column] ||
                (note !== undefined && 'notSampled' in note) ||
                (row !== undefined && byGroup && isNotAddedUp(row, column))
            );
        });
    const unsaid = missing.filter((i) => !reasoned(i)).map((i) => model.titles[i]!);
    const values = {
        title: block.title,
        series: block.series.map((series) => series.label),
        x: block.xLabel,
        count: model.titles.length - missing.length,
    };
    if (unsaid.length === 0) {
        return dashboards('chart.summary', values);
    }
    const named = unsaid.length > MOST_MISSING ? unsaid.slice(0, MOST_MISSING - 1) : unsaid;
    const more = unsaid.length - named.length;
    return dashboards('chart.summary-missing', {
        ...values,
        missing: [...named, ...(more > 0 ? [webBlocks('recorded.more', { count: more })] : [])],
    });
}
/** The most of a chart's missing periods a screen reader says by name. */
const MOST_MISSING = 4;

/** Why one of its columns lacks a figure: as of a chart of that column alone, whose name is said already. */
function columnReasons(block: ChartBlock, result: SpecResult, title: string, i: number, words: BlockWords) {
    // One group's own reason isn't of the whole, which only an answer without any group has beside it.
    const alone = { ...result, rows: [result.rows[i]!], totals: result.ungrouped ? result.totals : null };
    return chartNotes(block, alone, [title], words).reasons.map(recordedWords);
}

function chartView(block: ChartBlock, result: SpecResult, words: ValueWords): ChartView {
    const x = columnOrTime(result, block.x).name;
    const bucket = stepOf(result, x, block.bucket);
    const input = {
        x,
        ...(bucket ? { bucket } : {}),
        series: block.series,
        ...(block.comparison ? { comparison: block.comparison } : {}),
        words,
    };
    const model = chartModel(result, input);
    const note = chartNote(result, input, model);
    const unverified = model.titles.filter((_, i) => model.unverified[i] === true);
    const named = [{ column: x, label: block.xLabel }, ...block.series];
    const columns = chartColumns(
        model,
        (i) => columnReasons(block, result, model.titles[i]!, i, words),
        (i) => asksOf(result, result.rows[i]!, model.periods[i]!, x, named),
    );
    return {
        model,
        columns,
        stacked: block.type === 'bar' && block.stacked === true,
        legend: [
            ...block.series.map((series, slot) => ({ label: series.label, slot })),
            ...(block.comparison ? [{ label: block.comparison.label, slot: 'comparison' as const }] : []),
            ...(model.others ? [{ label: words.other ?? '—', slot: 'rest' as const }] : []),
        ],
        limited: limitedLine(result, false),
        partialNote: note && noteWords(note, (key, values) => dashboards(`chart.${key}`, values)),
        unverifiedNote: unverified.length === 0 ? null : dashboards('chart.unverified', { labels: unverified }),
        recorded: chartNotes(block, result, model.titles, words).notes.map(recordedWords),
        summary: chartSummary(block, result, model),
    };
}

type TableBlock = Extract<DashboardBlock, { type: 'table' }>;
interface LabelColumn {
    column: string;
    bucket: Bucket | undefined;
    /** What it is called, for a note that names it. */
    label?: string | undefined;
}

/** A table's notes on its balances' past figures, or those of a row's detail, which shows its rows alone. */
function tableNotes(
    block: TableBlock,
    result: SpecResult,
    label: LabelColumn,
    timeZone: string,
    words: BlockWords,
    detail = false,
): RecordedNotes {
    return recordedNotes(result, {
        columns: block.columns.flatMap(({ column, label, show, comparison }) => [
            { column, label, dated: show !== 'change' && show !== 'share' },
            ...(show === 'change' && comparison ? [{ column: comparison, label, dated: false }] : []),
        ]),
        rowName: (row) => labelText(result, row, label, timeZone, words),
        ...(label.bucket ? { bucket: label.bucket } : {}),
        ...(label.label && columnOf(result, label.column)?.role === 'group' ? { split: label.label } : {}),
        ...(detail && result.rows.length ? {} : { total: words.total ?? '—' }),
    });
}

function cellsOf(
    source: Pick<SpecResult, 'columns' | 'totals' | 'users' | 'today'>,
    { values, recorded }: Pick<SpecRow, 'values' | 'recorded'>,
    columns: TableBlock['columns'],
    total: boolean,
    words: ValueWords,
    /** The days differ: each figure says its own, where that isn't its period's last. */
    dated: boolean,
): CellView[] {
    return columns.map((column) => {
        const spec = columnOf(source, column.column);
        const value = figure(values[column.column]);
        if (column.show === 'change') {
            const moved = cellChange(values[column.column], values[column.comparison ?? ''], spec, column.better);
            return moved === null ? { text: '—' } : { text: moved.text, tone: moved.tone };
        }
        if (column.show === 'share') {
            const whole = figure(source.totals?.[column.column]);
            if (total || value === null || !whole) {
                return { text: total ? '' : '—' };
            }
            const share = value / whole;
            return {
                text: numberFormat({ style: 'percent', maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(
                    share,
                ),
                share: Math.min(1, Math.abs(share)),
            };
        }
        const on = dated && value !== null ? sampledOn(recorded, column.column) : undefined;
        const text = cellText(source, values[column.column], column.column, words);
        if (!on) {
            return { text };
        }
        const day = recordedDay(on, source.today, 'short');
        const uses = usesDay(recorded, column.column);
        return {
            text,
            day: uses ? webBlocks('recorded.uses-day', { day }) : day,
            spoken: dashboards(uses ? 'table.figure-uses' : 'table.figure-recorded', {
                figure: text,
                day: recordedDay(on, source.today),
            }),
        };
    });
}

/** How many of its groups a block shows, in the web's words; `total`: with one in sight, which is of them all. */
function limitedLine(result: Pick<SpecResult, 'limited' | 'rows'>, total: boolean) {
    const shown = shownOf(result);
    return shown && webBlocks(total ? 'state.limited-total' : 'state.limited', shown);
}
const truncatedLine = ({ truncated, rows, listedOf: of }: Pick<SpecResult, 'truncated' | 'rows' | 'listedOf'>) =>
    !truncated
        ? null
        : of === undefined
          ? dashboards('table.truncated', { count: rows.length })
          : webBlocks('state.limited', { shown: rows.length, of });

function rowsOf(
    result: SpecResult,
    block: TableBlock,
    label: LabelColumn,
    timeZone: string,
    words: ValueWords,
    dated: boolean,
    detail = false,
): TableRowView[] {
    /** What else tells its rows apart, beside their name. */
    const others = result.columns.filter(({ name, role }) => role !== 'measure' && name !== label.column);
    return result.rows.map((row) => {
        const named = labelText(result, row, label, timeZone, words);
        const title = [named, ...others.map(({ name }) => rowLabel(result, row, { column: name }, 'period', words))];
        return {
            key: tableRowKey(result, row, block.label.column),
            label: named,
            partial: rowPartial(row),
            ...cutOf(shortCut(row)),
            unverified: row.unverified === true,
            ...(row.other ? { other: true as const } : {}),
            cells: cellsOf(result, row, block.columns, false, words, dated),
            asks: detail
                ? null
                : asksOf(result, row, title.join(', '), block.label.column, [block.label, ...block.columns]),
        };
    });
}

function detailView(block: TableBlock, detail: RowDetail | undefined, timeZone: string, words: BlockWords): DetailView {
    if (detail === undefined || detail.status === 'loading') {
        return { kind: 'loading' };
    }
    if (detail.status === 'failed') {
        // No answer is said of the row, over its own Try again; the page's line says to pull.
        const line = detail.error.kind === 'offline' ? dashboards('table.unreachable') : sourceErrorLine(detail.error);
        return { kind: 'failed', line };
    }
    const { answer } = detail;
    if (answer.status !== 'ok') {
        return {
            kind: 'failed',
            line: answer.status === 'no_access' ? NO_ACCESS : runCodeLine(answer.code),
        };
    }
    const result = answer.result;
    // Labeled by the detail's own label, else its first column that isn't a figure.
    const named =
        block.detail?.label?.column ??
        result.columns.find((column) => column.role !== 'measure')?.name ??
        block.label.column;
    const column = columnOrTime(result, named);
    const label = {
        column: column.name,
        bucket: column.fellBack ? ('day' as const) : undefined,
        label: block.detail?.label?.label,
    };
    const { notes, reasons, oneDay } = tableNotes(block, result, label, timeZone, words, true);
    if (result.rows.length === 0) {
        return { kind: 'empty', lines: reasons.map(recordedWords) };
    }
    return {
        kind: 'rows',
        rows: rowsOf(result, block, label, timeZone, words, !oneDay, true),
        truncated: truncatedLine(result),
        recorded: notes.map(recordedWords),
    };
}

/** The column a table's rows are named by. */
function tableLabel(block: TableBlock, result: SpecResult): LabelColumn {
    const { name, fellBack } = columnOrTime(result, block.label.column);
    const bucket = stepOf(result, name, block.label.bucket) ?? (fellBack ? 'day' : undefined);
    return { column: name, bucket, label: block.label.label };
}

function tableView(
    block: TableBlock,
    result: SpecResult,
    timeZone: string,
    words: BlockWords,
    open: readonly string[],
    details: Readonly<Record<string, RowDetail>>,
    name: string,
): TableView {
    const label = tableLabel(block, result);
    const { notes, oneDay } = tableNotes(block, result, label, timeZone, words);
    const opens = block.detail !== undefined;
    const excluded =
        block.showExcluded === true && result.excluded && result.excluded.rows > 0
            ? block.columns.map((column): CellView => {
                  const value =
                      column.show === 'change' || column.show === 'share'
                          ? null
                          : (result.excluded!.value[column.column] ?? null);
                  return { text: value === null ? '—' : formatFigure(value, columnOf(result, column.column)) };
              })
            : null;
    return {
        label: block.label.label,
        columns: block.columns.map((column) => column.label),
        rows: rowsOf(result, block, label, timeZone, words, !oneDay).map((row) => {
            const isOpen = opens && !row.other && open.includes(row.key);
            return {
                ...row,
                open: isOpen,
                detail: isOpen ? detailView(block, details[detailKey(name, row.key)], timeZone, words) : null,
            };
        }),
        total: result.totals
            ? cellsOf(
                  result,
                  { values: result.totals, ...(result.totalsRecorded ? { recorded: result.totalsRecorded } : {}) },
                  block.columns,
                  true,
                  words,
                  !oneDay,
              )
            : null,
        excluded,
        limited: limitedLine(result, !!result.totals),
        truncated: truncatedLine(result),
        recorded: notes.map(recordedWords),
        opens,
    };
}

/** Whether a block takes its place: a callout only once the run says its condition holds. */
function shown(block: DashboardBlock | UnsupportedBlock, run: DashboardRunResponse | null, figures: DashboardFigures) {
    return block.type !== 'callout' || (run !== null && blockShown(block, figures));
}

export interface BlocksInput {
    readonly definition: ReadDefinition;
    readonly run: ShownRun | null;
    /** The run failed as a whole and none shows: every block says so. */
    readonly failed: Words | null;
    readonly open: Readonly<Record<string, readonly string[]>>;
    readonly details: Readonly<Record<string, RowDetail>>;
    /** The metrics each block shows (`DashboardMetricsInfo.blocks`). */
    readonly metrics?: DashboardMetricsInfo | undefined;
    readonly notes?: DashboardNotes | undefined;
    /** The days the date range over the blocks says (`rangeShown`). */
    readonly rangeDays?: ClosedRange | undefined;
    /** The device's clock, for "Checked 3 minutes ago". */
    readonly now: number;
    /** The words for values that have none of their own, in the app's language ("No value", "Yes"). */
    readonly words?: BlockWords;
}

/**
 * Every block, stacked in the layout's row order (a phone ignores `widths`), each with what it draws:
 * its figures, or why it has none (loading, the person can't read its source, its error's line).
 */
export function dashboardBlocks(input: BlocksInput): BlockView[] {
    const { definition, run, words = NO_WORDS } = input;
    const figures = figuresOf(run);
    const ran = run !== null;
    const views: BlockView[] = [];
    for (const row of definition.layout.rows) {
        for (const name of row.blocks) {
            if (!Object.hasOwn(definition.blocks, name)) {
                continue;
            }
            const block = definition.blocks[name]!;
            if (!shown(block, run, figures)) {
                continue;
            }
            const view = blockView(name, block, input, figures, ran, words);
            if (view !== null) {
                views.push(view);
            }
        }
    }
    return views;
}

/**
 * A block's metrics that are still there: each can say how it is worked out, or who to ask for access.
 * Not those only its opened rows show: the block's own figures say nothing of them.
 */
export const explainable = (metrics: DashboardMetricsInfo | undefined, block: string): string[] => {
    const inRows = metrics?.details && Object.hasOwn(metrics.details, block) ? metrics.details[block]! : [];
    return (metrics && Object.hasOwn(metrics.blocks, block) ? metrics.blocks[block]! : []).filter((name) => {
        const is = metrics?.names[name];
        return is !== undefined && !('gone' in is) && !inRows.includes(name);
    });
};

/** The days, in the run's zone, that what a block shows was read on: its own figures, or those that its text quotes. */
function daysRead(name: string, { definition, run }: Dated, figures: DashboardFigures): string[] {
    const block = definition.blocks[name]!;
    const quoted =
        'markdown' in block
            ? Object.keys(bindingsFor(block.markdown ?? '', figures)).flatMap((ref) => {
                  const binding = parseBinding(ref);
                  return binding?.kind === 'tile' ? [binding.block] : [];
              })
            : [];
    const from = quoted.length ? quoted : [name];
    return [...new Set(from.map((one) => todayIn(run.timeZone, readAt(run, one))))];
}
type Dated = BlocksInput & { readonly run: ShownRun };

/** Under a block: the dates it covers, where those aren't the range's, or that its figures are as of now. */
function datesOf(name: string, input: Dated, figures: DashboardFigures, ranged: boolean): Words | null {
    const { definition: def, run, now } = input;
    const answer = Object.hasOwn(run.blocks, name) ? run.blocks[name] : undefined;
    const levels = datelessBlocks(def, input);
    const [day, ...others] = daysRead(name, input, figures);
    const line = blockDatesLine(def, name, run.params, figures, levels, answer?.status === 'error', day);
    if (line === undefined || !(ranged || saysNow(line))) {
        return null;
    }
    if (!saysNow(line)) {
        return line;
    }
    if (others.length) {
        return webDashboards('dates.block-mixed');
    }
    // Kept since an earlier day, such as without a connection, a level is no longer as of now.
    return day === todayIn(run.timeZone, now) ? line : webDashboards('explain.as-of', { day: formatMoment(day!) });
}

function blockView(
    name: string,
    block: DashboardBlock | UnsupportedBlock,
    input: BlocksInput,
    figures: DashboardFigures,
    ran: boolean,
    words: BlockWords,
): BlockView | null {
    const { run } = input;
    const note = keptNote(name, block, run);
    const def = input.definition;
    // Only a dashboard with a date range has dates to tell apart; a level says that it is one on any.
    const ranged = run !== null && rangeParam(def) !== undefined;
    const answer = run !== null && Object.hasOwn(run.blocks, name) ? run.blocks[name] : undefined;
    const result = answer?.status === 'ok' ? answer.result : undefined;
    const base = {
        name,
        title: block.title,
        description: 'description' in block && typeof block.description === 'string' ? block.description : null,
        kept: note
            ? dashboards(note.of === 'line' ? 'block.line-from' : 'block.from', { time: keptTime(note.at, input.now) })
            : null,
        dates: run === null ? null : datesOf(name, { ...input, run }, figures, ranged),
        explains: explainable(input.metrics, name),
        zones: result ? whenNotes(result).map(recordedWords) : [],
    };
    const failed: BlockState | null = input.failed !== null && !ran ? { kind: 'error', line: input.failed } : null;
    const inRange = ranged && blockDates(def, name, run.params) === 'range';
    const state = failed ?? answerState(answer, ran, block.type, inRange);
    const timeZone = run?.timeZone ?? 'UTC';
    switch (block.type) {
        case 'tiles': {
            const tiles = tilesView(block, result, figures, ran, base.explains, inRange ? input.rangeDays : undefined);
            const [one] = tiles;
            const asOf = tiles.length === 1 && datelessBlocks(def, input).includes(name) ? base.dates : null;
            return {
                ...base,
                ...(asOf && { dates: null }),
                kind: 'tiles',
                state,
                tiles: one && asOf ? [{ ...one, asOf }] : tiles,
                recorded: result
                    ? missingAmounts(
                          result,
                          new Map(block.tiles.map(({ measure, label }) => [measure, label])),
                          (measure) => tileFigure(result, measure) !== null,
                      ).map(recordedWords)
                    : [],
            };
        }
        case 'bar':
        case 'line': {
            const chart = result && result.rows.length > 0 ? chartView(block, result, words) : null;
            const reasons = result ? chartNotes(block, result, chart?.model.titles ?? [], words).reasons : [];
            // Without a single point it says why instead of drawing an empty chart.
            const bare =
                chart !== null &&
                !hasPoints(chart.model) &&
                saysWhy(
                    result!,
                    block.series.map(({ column }) => column),
                );
            return {
                ...base,
                kind: 'chart',
                type: block.type,
                state: state ?? (result && (chart === null || bare) ? emptyState(reasons) : null),
                chart: bare ? null : chart,
                unverified: blockUnverified(block, figures),
            };
        }
        case 'table':
            return {
                ...base,
                kind: 'table',
                state:
                    state ??
                    (result && result.rows.length === 0
                        ? emptyState(tableNotes(block, result, tableLabel(block, result), timeZone, words).reasons)
                        : null),
                table:
                    result && result.rows.length > 0
                        ? tableView(block, result, timeZone, words, input.open[name] ?? [], input.details, name)
                        : null,
                unverified: blockUnverified(block, figures),
            };
        case 'checks': {
            const checks = checksOf(block.checks, figures.checks);
            const gaps = checksOf(block.gaps ?? [], figures.checks).flatMap((check) =>
                check.newest !== undefined
                    ? [dashboards('checks.gap-fresh', { label: check.label, newest: formatMoment(check.newest) })]
                    : check.share !== undefined && check.max !== undefined
                      ? [
                            dashboards('checks.gap-share', {
                                label: check.label,
                                share: formatShare(check.share, check.max),
                            }),
                        ]
                      : typeof check.unmatched === 'number'
                        ? [dashboards('checks.gap', { label: check.label, count: check.unmatched })]
                        : [],
            );
            const at = checks.length > 0 ? Math.min(...checks.map((check) => check.at)) : null;
            return {
                ...base,
                kind: 'checks',
                state: failed ?? (ran ? null : LOADING),
                checked: at === null ? null : checkedLine(at, input.now),
                checks: checks.map((check) => ({
                    name: check.name,
                    label: check.label,
                    status: check.status,
                    line: checkLine(check),
                    dates: (ranged && checkDatesLine(def, check, run.params)) || null,
                })),
                gaps,
            };
        }
        case 'status': {
            const { status, pill } = pillLine(
                checksOf(block.checks, figures.checks),
                ranged && checksOtherDates(def, block.checks, run.params),
            );
            return { ...base, kind: 'status', state: failed ?? (ran ? null : LOADING), status, pill };
        }
        case 'text':
        case 'notes':
            return {
                ...base,
                kind: block.type,
                markdown: boundMarkdown(block.markdown, bindingsFor(block.markdown, figures)),
            };
        case 'callout':
            return {
                ...base,
                kind: 'callout',
                tone: block.tone,
                lead: block.lead,
                markdown:
                    block.markdown === undefined
                        ? null
                        : boundMarkdown(block.markdown, bindingsFor(block.markdown, figures)),
            };
        default:
            return { ...base, kind: 'unsupported' };
    }
}

// ----- Settings -----

export interface ParamOption {
    readonly value: string;
    readonly label: Line;
    readonly help: string | null;
    readonly checked: boolean;
}

export type ParamRow =
    | {
          readonly kind: 'choice' | 'window';
          readonly name: string;
          readonly label: string;
          /** The value chosen, in words. */
          readonly value: Line;
          readonly help: string | null;
          readonly options: readonly ParamOption[];
          /** A window the person set themself (any window, no choices): its two dates or its last few units. */
          readonly custom?: CustomWindowRow | null;
      }
    | {
          readonly kind: 'date_range';
          readonly name: string;
          readonly label: string;
          readonly value: Words;
          readonly from: string;
          readonly to: string;
      };

/** The settings sheet's entries for a window the person sets themself, as the web's ParamBar: two dates, or the last few units. */
export const WINDOW_DATES = '~dates';
export const WINDOW_LAST = '~last';

export type CustomWindowRow =
    | { readonly kind: 'dates'; readonly from: string; readonly to: string }
    | { readonly kind: 'last'; readonly count: number; readonly unit: RelativeUnit };

/** The units a "Last" window counts, each in words. */
export const WINDOW_UNITS = RELATIVE_UNITS.map((unit) => ({
    value: unit,
    label: webDashboards(`window.unit.${unit}`),
}));

/** A window value the person set themself, when it is one. */
function customWindow(value: ParamValue | undefined): CustomWindowRow | null {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        if ('between' in value) {
            return { kind: 'dates', from: value.between[0], to: value.between[1] };
        }
        if ('last_n' in value) {
            return { kind: 'last', count: value.last_n.count, unit: value.last_n.unit };
        }
    }
    return null;
}

const isoDay = (date: Date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/**
 * The value a window option sets, as the web's: "Dates" starts at the last 30 days (today
 * included), "Last" at 30 days, to adjust; a named window is its name.
 */
export function windowPick(option: string, now: Date = new Date()): ParamValue {
    if (option === WINDOW_DATES) {
        const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
        return { between: [isoDay(from), isoDay(now)] } as ParamValue;
    }
    if (option === WINDOW_LAST) {
        return { last_n: { count: 30, unit: 'day' } } as ParamValue;
    }
    return option;
}

/** A window in words: a named one by its name, a last-n one or a range of dates. */
export function windowLine(window: QueryWindow | ParamValue | undefined): Line {
    if (typeof window === 'string') {
        return (NAMED_WINDOWS as readonly string[]).includes(window) ? dashboards(`window.${window}`) : window;
    }
    if (window !== null && typeof window === 'object' && !Array.isArray(window)) {
        if ('last_n' in window) {
            return dashboards('window.last', { context: window.last_n.unit, count: window.last_n.count });
        }
        if ('between' in window) {
            return dashboards('window.between', { from: dayValue(window.between[0]), to: dayValue(window.between[1]) });
        }
    }
    return dashboards('window.custom');
}

/** A calendar date as the datetime formatter takes it: its midnight in UTC, said in UTC. */
const dayValue = (iso: string) => Date.parse(`${iso}T12:00:00Z`);

/** The dashboard's date range as its button and sheet show it. */
export interface RangeView {
    readonly label: string;
    /** The range asked for, by name; its days, unless they are its name. */
    readonly value: Words | string;
    readonly days: string | null;
    /** While it loads: which range the figures are still for. */
    readonly still: Words | null;
    readonly groups: readonly (readonly {
        readonly key: string;
        readonly label: Words | string;
        readonly window: QueryWindow;
        readonly checked: boolean;
    }[])[];
    /** The days its two date fields start with; null until the dashboard ran, whose time zone says which day it is. */
    readonly from: string | null;
    readonly to: string | null;
}

/** A dashboard's date range: the one its figures are of (`shown`), the one asked for since (`value`), and its days once they are known. */
function rangeOf(state: Pick<DashboardReadState, 'definition' | 'run' | 'params' | 'asked'>, now: number) {
    const param = state.definition === null ? undefined : rangeParam(state.definition);
    if (param === undefined) {
        return null;
    }
    // A value the definition before a save took may not be one this takes.
    const taken = (values: ParamValues | null) => acceptParam(param, values?.[RANGE_PARAM]) as QueryWindow | undefined;
    const shown = taken(state.params) ?? param.default;
    const value = taken(state.asked) ?? shown;
    const own = typeof value === 'object' && 'between' in value;
    const days = own
        ? { from: value.between[0], to: value.between[1] }
        : state.run === null
          ? null
          : rangeDays(value, state.run.timeZone, now);
    return { param, value, shown, own, days };
}

/** The days the date range over the blocks says, where they are known. */
export const rangeShown = (...of: Parameters<typeof rangeOf>): ClosedRange | undefined =>
    rangeOf(...of)?.days ?? undefined;

/** The dashboard's date range, or null for one without. */
export function rangeView(
    state: Pick<DashboardReadState, 'definition' | 'run' | 'params' | 'asked'>,
    now: number,
): RangeView | null {
    const range = rangeOf(state, now);
    if (range === null) {
        return null;
    }
    const { param, value, shown, own, days } = range;
    return {
        label: param.label,
        value: rangeName(value),
        days: own || days === null ? null : daysText(days.from, days.to),
        still: state.run !== null && !sameDates(value, shown) ? rangeStillLine(shown) : null,
        // Only what the server says it runs: it may be older than the app.
        groups: rangeChoices(param, value, state.run?.windows ?? SAVED_WINDOWS).map((group) =>
            group.map((window) => ({
                key: encodeWindow(window),
                label: rangeName(window),
                window,
                checked: sameDates(window, value),
            })),
        ),
        from: days?.from ?? null,
        to: days?.to ?? null,
    };
}

/** The settings sheet's rows, one per parameter, with each value as it shows. */
export function paramRows(parameters: readonly DashboardParam[], values: ParamValues): ParamRow[] {
    return parameters.map((param): ParamRow => {
        const value = Object.hasOwn(values, param.name) ? values[param.name] : param.default;
        if (param.kind === 'date_range') {
            const [from, to] = Array.isArray(value) ? (value as [string, string]) : param.default;
            return {
                kind: 'date_range',
                name: param.name,
                label: param.label,
                value: dashboards('window.between', { from: dayValue(from), to: dayValue(to) }),
                from,
                to,
            };
        }
        if (param.kind === 'choice') {
            const current = param.choices.find((choice) => choice.value === value);
            return {
                kind: 'choice',
                name: param.name,
                label: param.label,
                value: current?.label ?? String(value ?? ''),
                help: current?.help ?? null,
                options: param.choices.map((choice) => ({
                    value: choice.value,
                    label: choice.label,
                    help: choice.help ?? null,
                    checked: choice.value === value,
                })),
            };
        }
        // Any window (no choices): the person may also set two dates, or the last few units.
        const anyWindow = !param.choices;
        const custom = anyWindow ? customWindow(value) : null;
        const named = offeredWindows(param, value).map((name) => ({
            value: name,
            label: dashboards(`window.${name}`),
            help: null,
            checked: value === name,
        }));
        return {
            kind: 'window',
            name: param.name,
            label: param.label,
            value: windowLine(value),
            help: null,
            options: anyWindow
                ? [
                      ...named,
                      {
                          value: WINDOW_DATES,
                          label: webDashboards('window.dates'),
                          help: null,
                          checked: custom?.kind === 'dates',
                      },
                      {
                          value: WINDOW_LAST,
                          label: webDashboards('window.last'),
                          help: null,
                          checked: custom?.kind === 'last',
                      },
                  ]
                : named,
            custom,
        };
    });
}

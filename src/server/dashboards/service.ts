/**
 * Dashboards (CB-452, build step 12b): personal and Space dashboards,
 * drafts and publishing, saves by version, the history and each
 * person's remembered state. Definitions are the shared contract's
 * (`@socio/shared/dashboards/definition`); this service decides who
 * sees and changes them and checks every save against the sources'
 * live fields, as the person saving.
 *
 * Who (decisions 4 and 9):
 * - A personal dashboard is its owner's alone.
 * - A dashboard in a Space is seen by everyone who reads the Space and
 *   changed by its editors.
 * - A draft is seen and changed only by the person it is for (whom an
 *   agent made it for, else its owner), who publishes it.
 * - Only its owner returns a published dashboard to draft or takes it out of
 *   its Space (`mayMove`), so neither ever hides it from the person doing it.
 *   Only its owner shares one in no Space, to a Space they edit.
 * Seeing a dashboard never grants its data: each block runs as the
 * viewer (12c).
 */
import { createHash, randomBytes } from 'node:crypto';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { RateLimits } from '@socio/foundation/http/rate-limits';
import {
    type BlockAnswer,
    AGENT_DRAFT_LIMITS,
    DASHBOARD_AGENT_CODES,
    DASHBOARD_PROBLEM_CODES,
    DASHBOARD_ROUTE_CODES,
    DASHBOARD_RUN_CODES,
    DRAWN_MS,
    type CreateDashboardBody,
    type DashboardAudience,
    type DashboardDetailBody,
    type DashboardDetailResponse,
    type DashboardListItem,
    type DashboardMetricInfo,
    type DashboardListResponse,
    type DashboardOutlineRow,
    type DashboardResponse,
    type DashboardReview,
    type ReviewedFigure,
    type DashboardAgentCode,
    type DashboardRouteCode,
    type DashboardRunBody,
    type DashboardRunResponse,
    type UnsavedRunResponse,
    type DashboardState,
    type DashboardStateBody,
    type DashboardSummary,
    type DashboardValidation,
    type DatasetUsesResponse,
    type DashboardVersionsResponse,
    type KeepVersionsBody,
    type ShareDashboardBody,
    type MoveDashboardBody,
    type PublishDashboardBody,
    type DashboardNotes,
    type FigureMeaning,
} from '@socio/shared/dashboards/api';
import { tileFigure } from '@socio/shared/dashboards/blocks';
import {
    blockingChecks,
    checkDashboardDefinition,
    notSavedYet,
    DASHBOARD_BLOCK_TYPES,
    DASHBOARD_LIMITS,
    DASHBOARDS_SCHEMA,
    checkSides,
    readDashboardDefinition,
    readerForm,
    type DashboardDefinition,
    type ReadDefinition,
} from '@socio/shared/dashboards/definition';
import {
    aloneVersion,
    type DashboardExplainBody,
    type DashboardExplainQueryBody,
    type DashboardExplainQueryResponse,
    type DashboardExplainResponse,
    type DashboardExplainRowsBody,
    type DashboardExplainRowsResponse,
} from '@socio/shared/dashboards/explain';
import { withoutRecorded } from '@socio/shared/dashboards/level-results';
import { ALONE_BLOCK, metricAlone } from '@socio/shared/dashboards/metric-block';
import {
    planColumns,
    type ExpandedDashboard,
    type MetricPlan,
    type MetricsMissing,
} from '@socio/shared/dashboards/metric-expand';
import {
    metricDashboard,
    usesMetrics,
    type MetricDashboard,
    type UpdateMetricDashboardBody,
    metricQueries,
    queryMetrics,
    readsOf,
    withoutEmptyMetrics,
} from '@socio/shared/dashboards/metric-refs';
import type { CompareVersionsBody, CompareVersionsResponse } from '@socio/shared/dashboards/newer-version';
import { acceptParam, rememberedParams, resolveParams } from '@socio/shared/dashboards/params';
import { blockHasWindow } from '@socio/shared/dashboards/range';
import { type NewerFigureBody, type NewerFigureResponse, withoutParts } from '@socio/shared/dashboards/recount';
import {
    blockSource,
    dashboardTimeZone,
    defaultParams,
    queryCombos,
    SWITCH_COMBINATIONS,
    resolveBlockQuery,
    runSpecs,
    wholeWindow,
    uniqueProblems,
    type ParamValues,
    type ResolveContext,
    type SourceQuery,
} from '@socio/shared/dashboards/resolve';
import { undatedProblems } from '@socio/shared/dashboards/undated-guards';
import { todayIn } from '@socio/shared/dataset-query/dates';
import {
    type BehindAsked,
    NAMED_WINDOWS,
    specPath,
    type QuerySpec,
    type SpecProblem,
    type SpecValidation,
} from '@socio/shared/dataset-query/spec';
import {
    METRIC_ROUTE_CODES,
    type MetricPin,
    type MetricProblem,
    type UnrecordedMetric,
} from '@socio/shared/metrics/api';
import { canonicalJson } from '@socio/shared/metrics/definition';

import {
    draftsOnly,
    outOfTime,
    readerOf,
    writerOf,
    writerReader,
    writerVia,
    type DataReader,
    type DataSpecsShape,
    type DataTableViewsShape,
    type DataWriter,
} from '../dataspace/contract.js';
import type { LostMetric, MetricUse, UsedMetric } from '../metrics/contract.js';

import { columnProblems, usesColumn, type QueryAnswer } from './columns.js';
import {
    viaOf,
    type DashboardMove,
    type DashboardRepository,
    type SavedMetric,
    type StoredDashboard,
    type StoredDashboardListing,
    type StoredDashboardOutline,
    type StoredDashboardSummary,
} from './domain/repositories.js';
import { explainedQuery, explainedRows, explainedWords, explainFigure, readsBehind, rowsShown } from './explain.js';
import { lockedControls, lockedForm, withoutControls, withoutValues, type LockedForm } from './locked.js';
import {
    outOfReach,
    readMetrics,
    type MetricReading,
    type MetricRun,
    type MetricRuns,
    type NotRun,
} from './metric-reads.js';
import {
    authored,
    checkMetricPage,
    checkMetricSave,
    DRAFT_UNIT_CHANGED,
    notLost,
    isAmong,
    sameMetrics,
    savedMetrics,
    metricsOnPage,
    pageProblems,
    type GoesLive,
    type SaveOver,
    type DashboardMetrics,
} from './metric-saves.js';
import { comparedVersions, figureOf, isDated, type ComparedSide } from './newer.js';
import { otherRows, type MetricReads } from './open-rows.js';
import { fingerprint, goingLive, onDashboard, reviewed, withExact } from './review.js';
import {
    clockOf,
    DashboardRuns,
    detailProbes,
    detailProblems,
    tableFor,
    untold,
    type RunHow,
    steppedPlans,
} from './runs.js';
import { withoutWorkings } from './told.js';

/** The other values' name for clients from before they had one of their own. */
const OTHER_VALUES = 'Other values';

/**
 * An answer for a client that can't say which day a level's figure is from: only what is
 * sent is shortened, the query's own answers stay whole for whoever shares them.
 */
const undated = (answer: BlockAnswer): BlockAnswer =>
    answer.status === 'ok' ? { status: 'ok', result: withoutRecorded(answer.result, OTHER_VALUES) } : answer;

/** A refused request, answered as `{ error, code, … }` with `status`. */
export class DashboardError extends Error {
    constructor(
        message: string,
        readonly status: 400 | 403 | 404 | 409 | 413 | 429,
        readonly code: DashboardRouteCode | DashboardAgentCode | typeof METRIC_ROUTE_CODES.notFound,
        /** What the answer has beside the message; the numbers its translation names go in `params`. */
        readonly extra: Record<string, unknown> = {},
    ) {
        super(message);
    }
}

/** What the amounts of a metric and of its parts are in, as text to compare. */
const unitsOf = (used: UsedMetric | undefined) =>
    canonicalJson(
        [used?.metric, used?.metric.parts?.numerator, used?.metric.parts?.denominator].map((one) => one?.unit ?? null),
    );

/** What a metric and its parts are: which versions, by their ids, how they are defined, and in what units. */
const madeOf = (used: UsedMetric | undefined) =>
    canonicalJson(used ? [used.metric, [used.standing, ...used.parts].map(({ versionId }) => versionId)] : null);
/** Instead of a figure that was read while its metric was saved again, so that it may be of neither. */
const MOVED: NotRun = { status: 'error', code: DASHBOARD_RUN_CODES.queryFailed };

/** On its own page a metric whose data can't be read any more isn't there; a dashboard says so in its place. */
function seenAlone<T extends { answer: { status: string } }>(of: Explainable, response: T): T {
    if (typeof of !== 'string' && response.answer.status === 'no_access') {
        throw noSuchMetric();
    }
    return response;
}

/** How far a client's clock, or another server's, may be ahead. */
const CLOCKS_MS = 60_000;

const notFound = () =>
    new DashboardError(
        'This dashboard isn’t available. It may have been deleted, or it isn’t shared with you.',
        404,
        DASHBOARD_ROUTE_CODES.notFound,
    );
/**
 * How long deciding over all of a figure's rows may take (`BehindAsked`): a third of what a run has, so that they can
 * still be read without it.
 */
const DECIDE_MS = 10_000;
/** Whether a read stopped at the time a query may take. */
const tookTooLong = (answer: { status: string; code?: string }) =>
    answer.status === 'error' &&
    (answer.code === DASHBOARD_RUN_CODES.queryTimeout || answer.code === DASHBOARD_RUN_CODES.analyticsTimeout);
const noSuchMetric = () => new DashboardError('There is no such metric.', 404, METRIC_ROUTE_CODES.notFound);
const forbidden = (message: string) => new DashboardError(message, 403, DASHBOARD_ROUTE_CODES.forbidden);
const invalid = (problems: SpecProblem[]) =>
    new DashboardError('This dashboard has problems.', 400, DASHBOARD_ROUTE_CODES.invalid, { problems });

/** The saved definition to who may change it, since a save of anything less would lose the rest; to others as they may know it. */
const asWritten = (
    { canEdit, definition }: DashboardResponse['dashboard'],
    open: LockedForm,
    reading: MetricReading | undefined,
) =>
    canEdit
        ? definition
        : withoutControls(toldOf(open, reading), lockedOf(open, reading), controlsOf(definition, open, reading));

/** What a reader gets of a definition, whoever may change it, before its controls. */
const toldOf = (open: LockedForm, reading: MetricReading | undefined) =>
    reading?.locked.length ? reading.told : open.definition;
const lockedOf = (open: LockedForm, reading: MetricReading | undefined) => [...open.locked, ...(reading?.locked ?? [])];
const controlsOf = (definition: unknown, open: LockedForm, reading: MetricReading | undefined) =>
    lockedControls(definition, toldOf(open, reading), lockedOf(open, reading));

/** By metric, the version published since the one a dashboard uses, for who may change it and reads that one's data. */
const newerOf = ({ canEdit }: Pick<DashboardSummary, 'canEdit'>, reading: MetricReading | undefined) =>
    Object.fromEntries(
        [...(canEdit && reading ? reading.used : [])].flatMap(([name, { newer, archived }]) =>
            newer === undefined || archived ? [] : [[name, newer] as const],
        ),
    );

/** What everyone is told beside the figures (`DashboardNotes`); `unrecorded` is this person's to know. */
function notesOf(
    { info: { names, blocks, details }, expanded, used }: MetricReading,
    unrecorded: readonly UnrecordedMetric[],
    personName: (userId: string) => string | undefined,
): DashboardNotes {
    const def = readDashboardDefinition(expanded.definition);
    const uses = (name: string, metric: string) => {
        const info = names[name];
        return name === metric || (!!info && 'parts' in info && !!info.parts?.some((part) => part.metric === metric));
    };
    const meaningOf = ({ metric, standing, recounted, archived }: UsedMetric): FigureMeaning => {
        const owner = personName(standing.ownerUserId);
        const by = recounted?.changedBy ? personName(recounted.changedBy) : undefined;
        return {
            meaning: metric.definition.meaning,
            ...(metric.unit.unit === 'money' ? { basis: metric.unit.basis } : {}),
            ...(owner ? { owner } : {}),
            ...(recounted
                ? {
                      recounted: {
                          at: recounted.changedAt,
                          ...(by ? { by } : {}),
                          // The same to everyone, with metrics or without: nothing of how it is worked out.
                          ...(recounted.changes ? { changes: withoutParts(recounted.changes) } : {}),
                          // As `newerOf`: nothing may move to one that is archived.
                          ...(archived ? { stays: true as const } : {}),
                      },
                  }
                : {}),
        };
    };
    const meanings = Object.entries(blocks).flatMap(([block, shown]) => {
        const own = shown.flatMap((name) => {
            const metric = details?.[block]?.includes(name) ? undefined : used.get(name);
            return metric ? [[name, metric] as const] : [];
        });
        // Over one they can't read it shows no figure at all.
        return own.length && own.every(([, { reads }]) => reads)
            ? [[block, Object.fromEntries(own.map(([name, metric]) => [name, meaningOf(metric)]))] as const]
            : [];
    });
    return {
        ...(meanings.length ? { meanings: Object.fromEntries(meanings) } : {}),
        dateless: def ? Object.keys(blocks).filter((name) => !blockHasWindow(def, name)) : [],
        ...(unrecorded.length
            ? {
                  unrecorded: unrecorded.map(({ metric, ...told }) => ({
                      ...told,
                      // One only in the rows a block opens to isn't in the block's own answer.
                      blocks: Object.entries(blocks).flatMap(([block, shown]) =>
                          shown.some((name) => uses(name, metric) && !details?.[block]?.includes(name)) ? [block] : [],
                      ),
                  })),
              }
            : {}),
    };
}

const CANT_CHANGE = 'You can see this dashboard but not change it.';
const reviewFirst = () =>
    new DashboardError(
        'Look at what this dashboard publishes before you publish it, on the web.',
        409,
        DASHBOARD_ROUTE_CODES.reloadToEdit,
        { reviewFirst: true },
    );
const reviewChanged = () =>
    new DashboardError(
        'What this dashboard publishes changed since you looked at it. Look again, then publish.',
        409,
        DASHBOARD_ROUTE_CODES.reviewChanged,
    );
/** A write that found the dashboard changed, thrown to take back what was written with it. */
class NotWritten extends Error {}

/** Why a person may not move a dashboard. */
const MOVE_REFUSED: Record<DashboardMove, string> = {
    returned_to_draft: 'Only its owner can return this dashboard to draft.',
    unshared: 'Only its owner can take this dashboard out of its Space.',
    shared: 'Only its owner can share this dashboard, and only to a Space they edit.',
};

const noDetail = (block: string) =>
    new DashboardError(`"${block}" has no detail for its rows.`, 400, DASHBOARD_ROUTE_CODES.noDetail, { block });
const rowNotFound = (block: string) =>
    new DashboardError('That row isn’t in this table any more.', 404, DASHBOARD_ROUTE_CODES.rowNotFound, { block });
/** A row's answer; refused when the row isn't there or opens to nothing. */
function openedRow(answer: BlockAnswer | 'row_not_found' | 'no_detail', block: string): BlockAnswer {
    if (answer === 'row_not_found') {
        throw rowNotFound(block);
    }
    if (answer === 'no_detail') {
        throw noDetail(block);
    }
    return answer;
}

/**
 * The two queries of each table with a detail; one pair per read of a detail
 * over metrics. The rows of a metric's table are grouped by the same fields
 * whichever of its reads is asked, and a metric's detail reads a row's dates by
 * the date that metric is counted on.
 */
function detailPairs(def: DashboardDefinition, plans?: ExpandedDashboard['plans']) {
    const reads = (plan: MetricPlan | MetricsMissing | undefined) => (plan && 'reads' in plan ? plan.reads : []);
    return Object.entries(def.blocks).flatMap(([name, block]) => {
        // A table that reads another block's query runs that query (`blockSource`).
        const shown = block.type === 'table' && block.detail ? blockSource(def, name) : null;
        if (block.type !== 'table' || !block.detail || !shown) {
            return [];
        }
        if ([plans?.get(shown.block)?.query, plans?.get(name)?.detail].some((plan) => plan && 'missing' in plan)) {
            return [];
        }
        const at = specPath(['blocks', name, 'detail', 'query']);
        const parentQuery = reads(plans?.get(shown.block)?.query)[0]?.query ?? shown.query;
        const counted = reads(plans?.get(name)?.detail);
        const metric = parentQuery !== shown.query || counted.length > 0;
        if (!counted.length) {
            return [{ at, metric, parentQuery, detailQuery: block.detail.query as SourceQuery }];
        }
        return counted.map(({ query }) => ({
            ...{ at, metric, detailQuery: query, parentQuery: tableFor(parentQuery, query) },
        }));
    });
}

/** A spec's check, or what it was refused with. */
type CheckedSpec = { done: ReturnType<DashboardsPorts['specs']['validate']> } | { failed: unknown };

/** The open rows kept per table block. */
const OPEN_ROWS = 200;

export interface DashboardsPorts {
    repo: DashboardRepository;
    /** The workspace's Spaces and who reads and edits them (`Spaces`). */
    spaces: {
        spaces(): ReadonlyArray<{ id: string }>;
        readsSpace(userId: string, spaceId: string): boolean;
        /** Whether they read it only as a workspace admin. Without it, nobody is said to. */
        readsSpaceAsAdmin?(userId: string, spaceId: string): boolean;
        editsSpace(userId: string, spaceId: string): boolean;
        /**
         * Whether the socio of a chat may read a Space now (`socioReads`: one it
         * has that everyone reading the chat may read). Without it, a socio
         * reads no Space's dashboards.
         */
        socioReads?(threadId: string, spaceId: string, dotId: string): boolean;
    };
    /** Specs checked against live tables as a person (`DataSpecs`). */
    specs: DataSpecsShape;
    /** What a table's views title its rows by. Without it, the rows behind a figure have no names. */
    views?: Pick<DataTableViewsShape, 'list' | 'get' | 'fileNames'>;
    /** Whether a person has dashboards at all. Without it, everybody does. */
    has?: (userId: string) => boolean;
    /** The metrics a definition may name, for the people who have them. Without it, nobody does. */
    metrics?: DashboardMetrics;
    /** What the workspace calls a person, also one who left it. Without it, nobody is named. */
    personName?: (userId: string) => string | undefined;
    /** The workspace's zone, for a definition in `workspace` time. */
    workspaceTimeZone: () => string;
    now?: () => number;
}

/** Whether metrics refused what was asked of them, as their own routes answer it. */
const isMetricRefusal = (error: unknown): error is Error & { code: string; extra?: { problems?: MetricProblem[] } } =>
    error instanceof Error &&
    (Object.values(METRIC_ROUTE_CODES) as unknown[]).includes((error as { code?: unknown }).code);

/** The versions a dashboard over `used` is published with. */
const pinsFor = (used: readonly UsedMetric[]): SavedMetric[] => {
    const own = used.map(({ standing: { metric, version, versionId } }) => ({ metric, version, versionId }));
    return [...own, ...goingLive(used).filter((one) => !isAmong(own, one))];
};
/** What was checked, or `400 dashboards.invalid`. */
function passed(checked: (Savable & { ok: true }) | { ok: false; problems: SpecProblem[] }): Savable {
    if (!checked.ok) {
        throw invalid(checked.problems);
    }
    return checked;
}

/** A definition that saves, and the metrics it names. */
interface Savable {
    definition: DashboardDefinition | MetricDashboard;
    metrics?: SavedMetric[];
    /** With its metrics written out, where it names some. */
    expanded?: ExpandedDashboard;
}
/** What a save replaces. */
type SavedOver = SaveOver & { before?: unknown };

/** What a save asks of its checks, once the blocks they mark follow the dashboard's range. */
const datesToAsk = ({ definition, expanded }: Savable, before: unknown): SpecProblem[] =>
    undatedProblems(definition as DashboardDefinition, before as DashboardDefinition | undefined, expanded);

/** JSON text the store answered, parsed; undefined for anything else. */
function parsed(text: unknown): unknown {
    if (typeof text !== 'string') {
        return undefined;
    }
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return undefined;
    }
}

const BLOCK_TYPES = new Set<string>(DASHBOARD_BLOCK_TYPES);

/**
 * What a list shows of a definition (`DashboardListItem`), from the parts
 * the store took out of it. Read leniently, as a client reads a
 * definition: a part that isn't the shape a save checks is left out, a
 * block of a type this server doesn't know is `unsupported`, and nothing
 * is longer than a definition may have.
 */
export function listedOutline(
    stored: StoredDashboardOutline,
): Pick<DashboardListItem, 'description' | 'outline' | 'datasets'> {
    const description =
        typeof stored.description === 'string' && stored.description.trim()
            ? stored.description.slice(0, DASHBOARD_LIMITS.description)
            : undefined;
    const types = parsed(stored.blockTypes);
    const typeOf = (name: unknown) => {
        const type =
            typeof name === 'string' && types && typeof types === 'object' && Object.hasOwn(types, name)
                ? (types as Record<string, unknown>)[name]
                : undefined;
        return typeof type === 'string' && BLOCK_TYPES.has(type) ? type : 'unsupported';
    };
    const rows = parsed(stored.layout);
    const outline: DashboardOutlineRow[] = [];
    for (const row of Array.isArray(rows) ? rows.slice(0, DASHBOARD_LIMITS.rows) : []) {
        const names: unknown = row && typeof row === 'object' ? (row as { blocks?: unknown }).blocks : undefined;
        if (!Array.isArray(names) || !names.length) {
            continue;
        }
        const blocks = names.slice(0, DASHBOARD_LIMITS.blocksPerRow).map(typeOf);
        const widths: unknown = (row as { widths?: unknown }).widths;
        const fits =
            Array.isArray(widths) &&
            widths.length === blocks.length &&
            widths.every((w) => Number.isInteger(w) && (w as number) >= 1 && (w as number) <= 12);
        outline.push(fits ? { blocks, widths: widths as number[] } : { blocks });
    }
    const read = parsed(stored.datasets);
    const datasets = [
        ...new Set(
            (Array.isArray(read) ? read : []).filter(
                (id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 64,
            ),
        ),
    ].slice(0, DASHBOARD_LIMITS.sources);
    return {
        ...(description ? { description } : {}),
        ...(outline.length ? { outline } : {}),
        ...(datasets.length ? { datasets } : {}),
    };
}

/**
 * What a figure is explained on: a dashboard, or a metric by itself, whose one block is `ALONE_BLOCK`: as it is now, or
 * as it was `found` by who goes on with that.
 */
type Explainable = string | MetricPin | { found: UsedMetric };

/** The person a dashboard is for while it is a draft. */
const forWhom = (d: StoredDashboardSummary) => d.createdFor ?? d.ownerUserId;

export class Dashboards {
    private now: () => number;
    private runs: DashboardRuns;
    /**
     * The metrics each answered dashboard was saved over, of the same read: a save since may mean others.
     * Beside the answer, since nobody is told their ids; without them its metrics read as gone.
     */
    private answered = new WeakMap<object, readonly SavedMetric[]>();
    private validations = new RateLimits(DASHBOARD_LIMITS.validationsPerMinute, 60_000);

    constructor(private ports: DashboardsPorts) {
        this.now = ports.now ?? (() => Date.now());
        this.runs = new DashboardRuns({ specs: ports.specs, levels: ports.metrics });
    }

    /**
     * Whether a person may name metrics in a dashboard (`DashboardMetrics.on`), and is told what those of one are.
     * Without, they open one that uses metrics as any other, but neither change nor publish it.
     */
    hasMetrics(userId: string): boolean {
        return this.ports.metrics?.on(userId) ?? false;
    }

    // Access -------------------------------------------------------------------

    /**
     * Whether a reader sees a dashboard: a person (or a connected agent acting
     * for them) by the person's access; a socio in a chat only the person's
     * personal dashboards and those of Spaces the socio may use in that chat,
     * as its page tools read Spaces (step 13).
     */
    sees(who: string | DataReader, d: StoredDashboardSummary): boolean {
        const reader = readerOf(who);
        const userId = reader.userId;
        const space = d.spaceId;
        if (space !== null && !this.reachesSpace(reader, space)) {
            return false;
        }
        if (d.status === 'draft') {
            return userId === forWhom(d) && (space === null || this.ports.spaces.readsSpace(userId, space));
        }
        return space === null ? d.ownerUserId === userId : this.ports.spaces.readsSpace(userId, space);
    }

    /** A socio's reach into a Space's dashboards: only in a chat, and only a Space it may use there. */
    private reachesSpace(reader: DataReader, spaceId: string) {
        return (
            reader.kind !== 'dot' ||
            (!!reader.threadId && !!this.ports.spaces.socioReads?.(reader.threadId, spaceId, reader.dotId))
        );
    }

    edits(who: string | DataReader, d: StoredDashboardSummary): boolean {
        const userId = readerOf(who).userId;
        if (!this.sees(who, d)) {
            return false;
        }
        const space = d.spaceId;
        if (d.status === 'draft') {
            return userId === forWhom(d) && (space === null || this.ports.spaces.editsSpace(userId, space));
        }
        return space === null ? d.ownerUserId === userId : this.ports.spaces.editsSpace(userId, space);
    }

    /** `edits`, and for one that uses metrics, whether they have those: what a save, publishing and sharing need. */
    private changes(who: string | DataReader, d: StoredDashboard | StoredDashboardListing): boolean {
        const metrics = 'outline' in d ? d.outline.usesMetrics : usesMetrics(d.definition);
        return this.edits(who, d) && (!metrics || this.hasMetrics(readerOf(who).userId));
    }

    private summary(who: string | DataReader, d: StoredDashboard | StoredDashboardListing): DashboardSummary {
        const canEdit = this.changes(who, d);
        return {
            id: d.id,
            title: d.title,
            spaceId: d.spaceId,
            ownerUserId: d.ownerUserId,
            status: d.status,
            ...(d.createdFor ? { createdFor: d.createdFor } : {}),
            ...(viaOf(d.updatedVia) ? { updatedVia: viaOf(d.updatedVia)! } : {}),
            version: d.version,
            updatedAt: d.updatedAt,
            canEdit,
            canPublish: canEdit && d.status === 'draft',
            ...(this.mayMove(who, d, 'returned_to_draft') ? { canReturnToDraft: true as const } : {}),
            ...(this.mayMove(who, d, 'unshared') ? { canUnshare: true as const } : {}),
            ...(this.mayMove(who, d, 'shared') ? { canShare: true as const } : {}),
            ...(!canEdit && this.edits(who, d) ? { needsMetrics: true as const } : {}),
        };
    }

    /**
     * Whether a person may return a dashboard to draft, or take it out of its
     * Space. Its owner alone: a draft and a personal dashboard are seen only by
     * them, so another editor would lose it too. What a Space sees they change
     * only while they edit it; a draft nobody else sees they may always take
     * back, even where they no longer edit. They share one in no Space only
     * to a Space they edit (`to`; without it, whether it could be shared at
     * all), and one with metrics only while they have those, as more people get
     * to see it. Never an agent or a socio.
     */
    private mayMove(
        who: string | DataReader,
        d: StoredDashboard | StoredDashboardListing,
        move: DashboardMove,
        to?: string,
    ) {
        const reader = readerOf(who);
        if (reader.kind !== 'user' || reader.agent || reader.plugin !== undefined) {
            return false;
        }
        if (reader.userId !== d.ownerUserId || reader.userId !== forWhom(d) || !this.sees(reader, d)) {
            return false;
        }
        if (move === 'shared') {
            return (
                d.spaceId === null &&
                this.changes(reader, d) &&
                (to === undefined || this.ports.spaces.editsSpace(reader.userId, to))
            );
        }
        return move === 'unshared'
            ? d.spaceId !== null && (d.status === 'draft' || this.edits(reader, d))
            : d.status === 'published' && this.edits(reader, d);
    }

    /** A dashboard the person sees, else a 404 (a dashboard they can't see is one that isn't there). */
    private async visible(who: string | DataReader, id: string) {
        const d = await this.ports.repo.get(id);
        if (!d || !this.sees(who, d)) {
            throw notFound();
        }
        return d;
    }

    private async editable(who: string | DataReader, id: string) {
        const d = await this.visible(who, id);
        if (!this.changes(who, d)) {
            throw forbidden(CANT_CHANGE);
        }
        return d;
    }

    // Reads --------------------------------------------------------------------

    /**
     * `GET /dashboards`: every dashboard the person sees, by title. `space`
     * narrows it: a Space's id for that Space's, `none` for their personal ones.
     */
    /**
     * The datasets a socio reaches in the person's chats, exactly as the
     * socio's own `list_data_sources` lists them (its grants, its company
     * area, its scratch dataset, each only when the person may read it):
     * ids only, for New dashboard's "can't read it yet" note. An unknown
     * socio reaches none; any other failure is thrown, not read as "none".
     */
    socioDatasets(userId: string, dotId: string): { datasets: string[] } {
        try {
            return { datasets: this.ports.specs.sources({ kind: 'dot', userId, dotId }).map(({ id }) => id) };
        } catch (error) {
            // A socio that doesn't exist (or no longer does) reaches nothing.
            // Anything else (a rate limit, a busy data space) is not an
            // answer about access: it propagates, and the screen says nothing.
            if ((error as { code?: unknown }).code === 'dataspace.socio_not_found') {
                return { datasets: [] };
            }
            throw error;
        }
    }

    async list(who: string | DataReader, space?: string): Promise<DashboardListResponse> {
        const reader = readerOf(who);
        const reads = this.datasetsOf(reader);
        return {
            schema: DASHBOARDS_SCHEMA,
            dashboards: (await this.listedFor(reader, space)).map((d): DashboardListItem => {
                const { datasets, ...outline } = listedOutline(d.outline);
                const theirs = datasets?.filter(reads);
                return { ...this.summary(reader, d), ...outline, ...(theirs?.length ? { datasets: theirs } : {}) };
            }),
        };
    }

    /** What a list shows a reader. */
    private async listedFor(reader: DataReader, space?: string): Promise<StoredDashboardListing[]> {
        const userId = reader.userId;
        const readable = this.ports.spaces
            .spaces()
            .map((s) => s.id)
            .filter((id) => this.ports.spaces.readsSpace(userId, id) && this.reachesSpace(reader, id));
        const rows = await this.ports.repo.candidates(
            userId,
            space === undefined || space === 'none' ? readable : readable.filter((id) => id === space),
        );
        return rows.filter(
            (d) =>
                this.sees(reader, d) &&
                (space === undefined || (space === 'none' ? d.spaceId === null : d.spaceId === space)),
        );
    }

    /** Whether a reader can open a published dashboard that uses a metric's version (`MetricDashboardsShape`). */
    async shows(who: string | DataReader, versionId: string) {
        const reader = readerOf(who);
        return (
            this.hasMetrics(reader.userId) &&
            (await this.ports.repo.savedOver(versionId)).some((d) => d.status === 'published' && this.sees(reader, d))
        );
    }

    /** The draft dashboards a reader sees that use one of these versions of metrics (`MetricDashboardsShape`). */
    async draftsOver(who: string | DataReader, versionIds: readonly string[]) {
        const using = await this.savedOver(who, versionIds);
        return using.filter(({ status }) => status === 'draft').map(({ id, title }) => ({ id, title }));
    }

    /** The dashboards a reader sees that use one of these versions of metrics, and which (`MetricDashboardsShape`). */
    async savedOver(who: string | DataReader, versionIds: readonly string[]) {
        const reader = readerOf(who);
        if (!this.hasMetrics(reader.userId)) {
            return [];
        }
        const using = await Promise.all(
            versionIds.map(async (versionId) =>
                (await this.ports.repo.savedOver(versionId))
                    .filter((d) => this.sees(reader, d))
                    .map(({ id, title, status, spaceId }) => ({
                        ...{ id, title, status, versionId },
                        ...(spaceId === null ? {} : { spaceId }),
                    })),
            ),
        );
        return [...new Map(using.flat().map((d) => [d.id, d])).values()].sort(
            (a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
        );
    }

    /** Which newer versions of a metric people chose not to be told of, dropped as it is removed (`MetricDashboardsShape`). */
    forgetMetric(metric: string) {
        return this.ports.repo.forgetKept(metric);
    }

    /** What metrics that are going were called, kept for the dashboards that use them (`MetricDashboardsShape`). */
    keepMetricLabels(lost: readonly LostMetric[]) {
        return this.ports.repo.keepLabels(lost);
    }

    /** The titles of the dashboards the person sees that read the column, themselves or through a metric, by title. */
    async using(userId: string, at: { dataset: string; table: string; column: string }) {
        const reader = readerOf(userId);
        // The columns a rows answer has, as the compiler plans them: the first one labels rows without a label.
        const { dataset, table } = at;
        const first = this.ports.specs.validate(reader, { spec: { source: { dataset, table } } }).columns?.[0];
        return (await this.maybeOver(reader, dataset)).flatMap(({ title, definition, its }) =>
            usesColumn(definition, its, { ...at, first }) ? [title] : [],
        );
    }

    /** What a person who can delete or move a dataset sees that takes figures from it (`DatasetUsesResponse`). */
    async over(userId: string, dataset: string): Promise<DatasetUsesResponse> {
        this.ports.specs.requireManaged(userId, dataset);
        const reader = readerOf(userId);
        const from = (source: unknown) => (source as { dataset?: unknown } | undefined)?.dataset === dataset;
        const dashboards = (await this.maybeOver(reader, dataset, 'told')).filter(
            ({ definition, its }) =>
                Object.values((definition as { sources?: object }).sources ?? {}).some(from) ||
                its.some((metric) => readsOf(metric).some(({ source }) => from(source))),
        );
        return {
            schema: DASHBOARDS_SCHEMA,
            dashboards: dashboards.map(({ id, title, status, spaceId }) => ({ id, title, status, spaceId })),
            ...(this.hasMetrics(userId) ? { metrics: await this.ports.metrics!.over!(reader, dataset) } : {}),
        };
    }

    /** The dashboards a reader sees that name a dataset or any metric, by title, each with what its metrics mean now. */
    private async maybeOver(reader: DataReader, dataset: string, unread?: 'told') {
        const listed = (await this.listedFor(reader)).filter(
            ({ outline }) => outline.usesMetrics || listedOutline(outline).datasets?.includes(dataset),
        );
        const read = new Map((await this.ports.repo.all(listed.map((d) => d.id))).map((d) => [d.id, d]));
        // Each metric once, however many dashboards name it.
        const named = new Map([...read.values()].flatMap(savedMetrics).map((use) => [use.versionId, use]));
        const found = (await this.ports.metrics?.used(reader, [...named.values()], 'dashboard', unread)) ?? [];
        const metrics = new Map([...named.keys()].map((id, i) => [id, found[i]?.metric]));
        return listed.flatMap(({ id }) => {
            const d = read.get(id);
            // Checked again, as it is read after the list.
            return d && this.sees(reader, d)
                ? [{ ...d, its: savedMetrics(d).flatMap(({ versionId }) => metrics.get(versionId) ?? []) }]
                : [];
        });
    }

    /**
     * `GET /dashboards/:id`, with its validator: an ETag that changes with
     * the version, the status, what the person may do and their state, so
     * an unchanged dashboard answers 304.
     */
    async read(who: string | DataReader, id: string): Promise<{ answer: DashboardResponse; etag: string }> {
        const reader = readerOf(who);
        const d = await this.visible(reader, id);
        const state = await this.ports.repo.state(id, reader.userId);
        const summary = this.summary(reader, d);
        const shown = state && (await this.stateTo(who, d, state));
        // The state by its content, not its time: two saves in one millisecond still differ.
        const stateTag = shown
            ? createHash('sha256')
                  .update(JSON.stringify([shown.params, shown.open]))
                  .digest('base64url')
                  .slice(0, 16)
            : '-';
        const rights = [summary.canEdit, summary.canReturnToDraft, summary.canUnshare, summary.canShare]
            .map((may) => (may ? 1 : 0))
            .join('');
        const etag = `W/"${[d.id, d.version, d.status, stateTag, rights].join('.')}"`;
        const dashboard = { ...summary, definition: d.definition };
        if (d.metrics) {
            this.answered.set(dashboard, d.metrics);
        }
        return {
            answer: {
                schema: DASHBOARDS_SCHEMA,
                dashboard,
                state: shown ?? null,
            },
            etag,
        };
    }

    /**
     * An answered dashboard as a client gets it. To edit (`edit`), it is as it was
     * saved, for who may change it, and with its metrics named for who has them; to read, as every client draws it: its metrics filled in, its checks in
     * `readerForm`. What its metrics are comes beside it for who has them.
     */
    async shown(
        userId: string,
        dashboard: DashboardResponse['dashboard'],
        edit: boolean,
    ): Promise<DashboardResponse['dashboard']> {
        const { definition } = dashboard;
        const whole = edit && (!usesMetrics(definition) || this.hasMetrics(userId));
        const open = this.opened(readerOf(userId), dashboard);
        const reading = await this.reading(userId, open.definition, this.answered.get(dashboard));
        const locked = whole && dashboard.canEdit ? [] : lockedOf(open, reading);
        // Whoever may change it has it whole, whatever of its data they read.
        const closed = dashboard.canEdit && !edit ? lockedForm(definition, this.datasetsOf(readerOf(userId))) : open;
        const unread = edit ? [] : [...lockedOf(closed, reading), ...closed.checks.map((name) => `check.${name}`)];
        const unrecorded = reading
            ? await this.ports.metrics!.unrecorded(
                  userId,
                  // That one is a level, and why it stopped, says something of its data: its owner knows both.
                  [...reading.used.values()].flatMap(({ standing, parts, reads }) =>
                      [standing, ...parts].filter((one) => reads || one.ownerUserId === userId),
                  ),
              )
            : [];
        const shown = whole
            ? asWritten(dashboard, open, reading)
            : readerForm(
                  withoutControls(
                      reading?.drawn ?? open.definition,
                      locked,
                      dashboard.canEdit ? new Set() : controlsOf(definition, open, reading),
                  ),
              );
        return shown === definition && !reading && !unread.length
            ? dashboard
            : {
                  ...dashboard,
                  definition: shown,
                  ...(locked.length ? { locked } : {}),
                  ...(unread.length ? { unread } : {}),
                  ...(reading ? { notes: notesOf(reading, unrecorded, (id) => this.ports.personName?.(id)) } : {}),
                  ...(reading && this.hasMetrics(userId)
                      ? {
                            metrics: {
                                ...reading.info,
                                names: await this.namesTo(userId, dashboard, reading),
                                ...(unrecorded.length ? { unrecorded } : {}),
                            },
                        }
                      : {}),
              };
    }

    /**
     * An answered dashboard's definition as its author wrote it, as far as the reader may know it: an agent's.
     * Without the flag, its metrics are filled in: the agent has no other way to know what one is.
     * `newer`: by metric, the version published since the one it uses, for the person who may move it.
     */
    async written(who: string | DataReader, dashboard: DashboardResponse['dashboard']) {
        const open = this.opened(readerOf(who), dashboard);
        const reading = await this.reading(who, open.definition, this.answered.get(dashboard));
        const definition =
            reading && !this.hasMetrics(readerOf(who).userId)
                ? withoutControls(
                      reading.drawn,
                      lockedOf(open, reading),
                      controlsOf(dashboard.definition, open, reading),
                  )
                : asWritten(dashboard, open, reading);
        return { definition, newer: newerOf(dashboard, reading) };
    }

    /**
     * What each metric is; to who may change the dashboard which has a newer version, and whether they keep
     * theirs; and to a ratio's owner, whatever they may do here, which of its parts have one.
     */
    private async namesTo(userId: string, dashboard: DashboardResponse['dashboard'], reading: MetricReading) {
        const newer = Object.entries(newerOf(dashboard, reading));
        const kept = newer.length ? await this.ports.repo.keptFrom(dashboard.id, userId) : {};
        const theirs = [...reading.used].flatMap(([name, { standing }]) =>
            standing.ownerUserId === userId ? [name] : [],
        );
        const parts = theirs.length ? await this.ports.metrics!.newerParts(userId, theirs) : {};
        const told = { ...reading.info.names };
        const tell = (name: string, more: Partial<DashboardMetricInfo>) => {
            told[name] = { ...(told[name] as DashboardMetricInfo), ...more };
        };
        for (const [name, version] of newer) {
            tell(name, { newer: { version, ...((kept[name] ?? 0) >= version ? { kept: true as const } : {}) } });
        }
        for (const [name, newerParts] of Object.entries(parts)) {
            tell(name, { newerParts });
        }
        return told;
    }

    /**
     * `PUT /dashboards/:id/newer`: the person stays on the versions the dashboard uses, and isn't told again of
     * those newer ones. What names no such version of its metrics changes nothing.
     */
    async keepVersions(userId: string, id: string, { keep, version }: KeepVersionsBody): Promise<DashboardResponse> {
        await this.editable(userId, id);
        // With the write: in between, the metric could be removed and the dashboard get another of its name.
        await this.ports.repo.together(async () => {
            const d = await this.editable(userId, id);
            if (version !== undefined && version !== d.version) {
                return;
            }
            const used = await this.usedNow(userId, savedMetrics(d));
            const told = used.flatMap(({ standing: { metric }, newer }) => {
                const version = Object.hasOwn(keep, metric) ? keep[metric]! : undefined;
                return version === null || (version !== undefined && newer !== undefined && version <= newer)
                    ? [[metric, version] as const]
                    : [];
            });
            if (told.length) {
                await this.ports.repo.keepFrom(id, userId, Object.fromEntries(told), this.now());
            }
        });
        return (await this.read(userId, id)).answer;
    }

    /** Whether a reader reads a dataset, each asked once: a socio or a plugin may reach less than its person. */
    private datasetsOf(reader: DataReader) {
        const { specs } = this.ports;
        if (reader.kind !== 'user' || reader.plugin !== undefined) {
            const reached = new Set(specs.sources(reader).map(({ id }) => id));
            return (id: string) => reached.has(id);
        }
        const known = new Map<string, boolean>();
        return (id: string) => {
            const reads = known.get(id) ?? specs.readsDataset(reader.userId, id);
            known.set(id, reads);
            return reads;
        };
    }

    /** An answered dashboard's definition without how it reads data the reader can't (`lockedForm`): whole to who may change it. */
    private opened(
        reader: DataReader,
        { canEdit, definition }: Pick<DashboardResponse['dashboard'], 'canEdit' | 'definition'>,
    ): LockedForm {
        if (canEdit) {
            return { definition, locked: [], checks: [] };
        }
        const unread = usesMetrics(definition) && !metricDashboard.safeParse(definition).success;
        return lockedForm(definition, this.datasetsOf(reader), unread);
    }

    /** The controls of `d` that a reader doesn't get (`lockedControls`), nor their values. */
    private async withheld(who: string | DataReader, d: StoredDashboard): Promise<ReadonlySet<string>> {
        const { canEdit } = this.summary(who, d);
        const { definition } = d;
        if (canEdit || !(definition as { parameters?: unknown[] }).parameters?.length) {
            return new Set();
        }
        const open = this.opened(readerOf(who), { canEdit, definition });
        return controlsOf(definition, open, await this.reading(who, open.definition, d.metrics));
    }

    /** A person's saved state as they may know it now: what it leaves out stays saved. */
    private async stateTo(
        who: string | DataReader,
        d: StoredDashboard,
        { params, open }: DashboardState,
    ): Promise<DashboardState> {
        if (this.summary(who, d).canEdit) {
            return { params, open };
        }
        const withheld = await this.withheld(who, d);
        const controls = (readDashboardDefinition(d.definition)?.parameters ?? []).filter(
            ({ name }) => !withheld.has(name),
        );
        // Nor a choice of a control that is gone, or that it doesn't have any more.
        const chosen = Object.entries(params).filter(([name, value]) =>
            controls.some((control) => control.name === name && acceptParam(control, value) !== undefined),
        );
        return { params: Object.fromEntries(chosen), open: await this.openTo(who, d, open) };
    }

    /**
     * A person's open rows, only of the tables that are there and that they can read
     * now: a row's key is made of its table's values. The others stay saved.
     */
    private async openTo(who: string | DataReader, d: StoredDashboard, rows: Record<string, string[]>) {
        const { canEdit } = this.summary(who, d);
        if (canEdit || !Object.keys(rows).length) {
            return rows;
        }
        const open = this.opened(readerOf(who), { canEdit, definition: d.definition });
        const locked = lockedOf(open, await this.reading(who, open.definition, d.metrics));
        const { blocks } = d.definition as { blocks: Record<string, { type?: unknown }> };
        const isTable = (name: string) => Object.hasOwn(blocks, name) && blocks[name]?.type === 'table';
        return Object.fromEntries(Object.entries(rows).filter(([name]) => isTable(name) && !locked.includes(name)));
    }

    /** A definition's metrics for who may open its dashboard; undefined without any. */
    private async reading(
        who: string | DataReader,
        definition: unknown,
        saved: readonly SavedMetric[] = [],
        /** A plugin's page, or a dashboard to someone who can't change it: neither is told that a metric is gone. */
        to?: 'page' | 'reader',
    ) {
        const { metrics } = this.ports;
        if (!metrics || !usesMetrics(definition)) {
            return undefined;
        }
        const reader = readerOf(who);
        return readMetrics(
            to === 'page' ? metricsOnPage(metrics) : metrics,
            reader,
            { definition, metrics: saved },
            to && outOfReach,
        );
    }

    private readerOnly(who: string | DataReader, d: StoredDashboard) {
        return this.summary(who, d).canEdit ? undefined : ('reader' as const);
    }

    /** A stored definition as this server draws it, its metrics filled in, and what those answer; without `def`, it can't be read. */
    private async readable(
        who: string | DataReader,
        { definition, metrics }: Pick<StoredDashboard, 'definition' | 'metrics'>,
        to?: 'page' | 'reader',
    ) {
        const reading = await this.reading(who, definition, metrics, to);
        return {
            def: readDashboardDefinition(reading?.expanded.definition ?? definition),
            metrics: reading?.runs,
            used: reading?.used,
        };
    }

    /** `GET /dashboards/:id/versions`: the saved versions, newest first. */
    async versions(who: string | DataReader, id: string): Promise<DashboardVersionsResponse> {
        await this.visible(who, id);
        return { schema: DASHBOARDS_SCHEMA, versions: await this.ports.repo.versions(id) };
    }

    // Checks -------------------------------------------------------------------

    /** `POST /dashboards/validate`: a definition's problems, shape and live fields, for the reader asking. */
    async validate(who: string | DataReader, input: unknown, dashboard?: string): Promise<DashboardValidation> {
        // Each check runs every spec of the definition on the event loop: a person asks a few a minute.
        if (!this.validations.take(readerOf(who).userId)) {
            throw new DataError(
                `Too many dashboard checks: at most ${DASHBOARD_LIMITS.validationsPerMinute} a minute. Wait a minute, then try again.`,
                429,
                'dataspace.query_rate_limited',
                { max: DASHBOARD_LIMITS.validationsPerMinute },
            );
        }
        // As a save over that one is checked: what it names already may be archived.
        const over = dashboard === undefined ? undefined : await this.editable(who, dashboard);
        const checked = await this.checked(who, input, {
            saved: over ? savedMetrics(over) : [],
            before: over?.definition,
        });
        const problems = checked.ok ? [] : checked.problems;
        return { ok: !problems.length, problems };
    }

    /** What a save checks, `over` the metrics saved before and the definition they were saved in (`before`). */
    private async checked(
        who: string | DataReader,
        written: unknown,
        over?: SavedOver,
    ): Promise<(Savable & { ok: true }) | { ok: false; problems: SpecProblem[] }> {
        const checked = await this.checkedParts(who, written, over);
        if (!checked.ok) {
            return checked;
        }
        const later = notSavedYet(checked.definition as DashboardDefinition);
        const problems = later.length ? later : datesToAsk(checked, over?.before);
        return problems.length ? { ok: false, problems } : checked;
    }

    /** Its shape, its rules and its live fields: with the `metrics` flag a definition may name some. */
    private async checkedParts(
        who: string | DataReader,
        written: unknown,
        over: SaveOver = {},
    ): Promise<(Savable & { ok: true }) | { ok: false; problems: SpecProblem[] }> {
        const reader = readerOf(who);
        const metrics = this.hasMetrics(reader.userId) ? this.ports.metrics : undefined;
        const input = metrics ? withoutEmptyMetrics(written) : written;
        if (metrics && usesMetrics(input)) {
            const checked = await checkMetricSave(metrics, reader, input, over);
            if (!checked.ok) {
                return checked;
            }
            const { definition, plans } = checked.expanded;
            const problems = authored(checked.expanded, this.liveProblems(who, definition, { plans }));
            return problems.length ? { ok: false, problems } : checked;
        }
        const checked = checkDashboardDefinition(input);
        const problems = checked.ok ? this.liveProblems(who, checked.definition) : checked.problems;
        return checked.ok && !problems.length ? checked : { ok: false, problems };
    }

    /** One that runs for this reader now, or `400 dashboards.invalid`: it may hold what isn't saved yet (`notSavedYet`). */
    private async runnableParts(who: string | DataReader, input: unknown): Promise<Savable> {
        return passed(await this.checkedParts(who, input));
    }

    /** A definition that saves for this reader now, or `400 dashboards.invalid`. */
    private async valid(who: string | DataReader, input: unknown, over?: SavedOver): Promise<Savable> {
        return passed(await this.checked(who, input, over));
    }

    /** A stored definition as more people may see it now, for the person who decides so. */
    private goesLive(userId: string, d: StoredDashboard, live: GoesLive) {
        return this.checked(userId, d.definition, { saved: savedMetrics(d), live, before: d.definition });
    }

    /** What each of these metrics is now to someone who may change the dashboard that names them. */
    private async usedNow(userId: string, metrics: readonly SavedMetric[] = []) {
        const used = metrics.length ? await this.ports.metrics!.used(userId, metrics, 'dashboard') : [];
        return used.flatMap((is) => (is ? [is] : []));
    }

    /** What each of these metrics reads, by its name. */
    private async metricReads(userId: string, metrics: readonly SavedMetric[] = []): Promise<MetricReads> {
        const used = metrics.length ? await this.ports.metrics?.used(userId, metrics, 'dashboard') : undefined;
        return new Map(
            metrics.map(({ metric, versionId }, i) => {
                const is = used?.[i];
                // One that is gone is the same only as itself.
                return [metric, is ? readsOf(is.metric).map(({ source, time }) => ({ source, time })) : versionId];
            }),
        );
    }

    /**
     * `GET /dashboards/:id/review`: what the person who may publish it looks at
     * first. Its checks run now, as they do again when it is published.
     */
    async review(userId: string, id: string, again = false): Promise<DashboardReview> {
        const d = await this.editable(userId, id);
        const used = await this.usedNow(userId, savedMetrics(d));
        const figures = await this.figuresOf(userId, used);
        // Saved again while its figure was read: all of it once more, so that the two are of one save.
        if (!again && figures.includes('moved')) {
            return this.review(userId, id, true);
        }
        const checked = await this.goesLive(userId, d, { shown: [], drafts: true });
        const problems = checked.ok
            ? await this.publishProblems(userId, used)
            : withExact(checked.problems, await this.exactProblems(userId, used, checked.problems), d.definition);
        const { def } = await this.readable(userId, d);
        if (!def) {
            throw notFound();
        }
        return {
            schema: DASHBOARDS_SCHEMA,
            version: d.version,
            spaceId: d.spaceId,
            review: fingerprint(d, used),
            ...(used.length ? { metrics: reviewed(used, figures) } : {}),
            checks: await this.checksNow(userId, def, def.checks ?? []),
            mustPass: blockingChecks(def).map(({ name }) => name),
            audience: await this.audience(userId, id, { published: d.status === 'draft' }),
            ...(problems.length ? { problems } : {}),
        };
    }

    /**
     * The figure of each of `used`, as it was found, for who reads its data: what its own page shows, worked out as
     * "How it's worked out" says. None of one in another unit since, which is among the review's problems.
     */
    private async figuresOf(userId: string, used: readonly UsedMetric[]) {
        const at = this.now();
        const figure = async (found: UsedMetric, how: RunHow): Promise<ReviewedFigure | 'moved' | undefined> => {
            if (!found.reads || found.unitChanged) {
                return undefined;
            }
            const body = { block: ALONE_BLOCK, metric: found.standing.metric, at };
            const read = await this.explained(userId, { found }, body, how, true).catch((error: unknown) => {
                // It isn't there any more, or not theirs to read.
                if (error instanceof DashboardError && error.status === 404) {
                    return undefined;
                }
                throw error;
            });
            if (!read || read.answer === MOVED) {
                return 'moved';
            }
            if (read.answer.status !== 'ok') {
                return { failed: true };
            }
            const { value, empty, missing, amountsUnchecked, range } = read.answer;
            return {
                value: tileFigure({ totals: { value }, rows: [] }, 'value'),
                ...{ range, at },
                ...(empty ? { empty } : {}),
                ...(missing?.length ? { missing } : {}),
                ...(amountsUnchecked ? { amountsUnchecked } : {}),
            };
        };
        return this.runs.within({ fresh: true, at }, (how) => Promise.all(used.map((one) => figure(one, how))));
    }

    /** What keeps `used` from being published with their dashboard. */
    private async publishProblems(userId: string, used: readonly UsedMetric[]) {
        return used.length ? onDashboard(await this.ports.metrics!.publishProblems(userId, pinsFor(used)), used) : [];
    }

    /**
     * What is wrong with the metrics of a dashboard that can't go live, beyond what `refused` says of them. Each is
     * asked about by itself: one that can't be asked about, such as an archived one, says nothing of the others.
     */
    private async exactProblems(userId: string, used: readonly UsedMetric[], refused: readonly SpecProblem[]) {
        const settled = new Set(refused.flatMap(({ code, path }) => (code === DRAFT_UNIT_CHANGED ? [] : [path])));
        const found = await Promise.all(
            used
                .filter(({ standing }) => !settled.has(`$.metrics.${standing.metric}`))
                .map((one) =>
                    this.publishProblems(userId, [one]).catch((error: unknown) => {
                        if (isMetricRefusal(error)) {
                            return [];
                        }
                        throw error;
                    }),
                ),
        );
        return found.flat();
    }

    /** These checks of a definition past the cache, with the dashboard's defaults rather than what the person last chose. */
    private async checksNow(who: string | DataReader, def: ReadDefinition, checks: ReadDefinition['checks'] & object) {
        if (!checks.length) {
            return [];
        }
        const only = { ...def, blocks: {}, checks };
        // One time for the dates and what is read over them, as the dashboard's own run has.
        const at = this.now();
        const ctx = { workspaceTimeZone: this.ports.workspaceTimeZone(), at };
        return (await this.runs.run(who, only, defaultParams(def), ctx, { fresh: true, at })).checks;
    }

    /**
     * Writes what others see from then on, with the `metrics` it uses (and what goes live with them), in
     * one unit of work that looks at them once more: archived meanwhile, in another
     * unit, or their data no longer the person's to read, a new use (not among
     * `shown`) is refused.
     * Such a refusal is then a problem of the definition, which `check` says; undefined
     * for one that isn't any more. What `before` and `write` throw takes everything back.
     */
    private async withMetrics<T>(
        userId: string,
        metrics: readonly SavedMetric[] = [],
        shown: readonly SavedMetric[],
        { write, check, before }: { write(): Promise<T>; check(): Promise<unknown>; before?: () => Promise<unknown> },
    ): Promise<T | undefined> {
        if (!metrics.length) {
            await before?.();
            return write();
        }
        const pins = metrics.map((one) => ({ ...one, inUse: isAmong(shown, one) }));
        try {
            return await this.ports.metrics!.publishWith(userId, pins, write, before);
        } catch (error) {
            if (!isMetricRefusal(error)) {
                throw error;
            }
            if (error.code === METRIC_ROUTE_CODES.checkAgain) {
                throw new DashboardError(error.message, 409, DASHBOARD_ROUTE_CODES.checkAgain);
            }
            await check();
            const problems = error.extra?.problems;
            if (problems?.length) {
                throw invalid(onDashboard(problems, await this.usedNow(userId, metrics)));
            }
            return undefined;
        }
    }

    /**
     * Before a definition goes live (a publish, or a save of a published
     * dashboard): its `onFail: "block"` checks, run past the cache as the
     * person, with the dashboard's defaults rather than what they last chose.
     * One that fails or can't run refuses it with those results, which hold
     * only figures this person can read. Running takes a while, so the
     * person's right to change the dashboard is checked again after; the
     * write itself still names the version these checks ran for.
     */
    private async mustPass(who: string | DataReader, id: string, def: DashboardDefinition) {
        const blocking = blockingChecks(def);
        if (!blocking.length) {
            return;
        }
        const checks = await this.checksNow(who, def, blocking);
        const failing = checks.filter((check) => check.status !== 'pass');
        if (failing.length) {
            const labels = failing.map((check) => check.label).join('; ');
            throw new DashboardError(
                `These checks must pass first: ${labels}.`,
                409,
                DASHBOARD_ROUTE_CODES.checksFailing,
                {
                    params: { checks: labels },
                    checks: failing,
                },
            );
        }
        await this.editable(who, id);
    }

    /**
     * Every query a definition can run (each block's, each table's detail,
     * each check side, for every value its switches can take) checked
     * against its source's live table as the reader: a field that doesn't
     * exist, an operator its kind doesn't take, a source they can't read.
     * Plugin sources aren't checked: this server doesn't read them yet, and
     * their blocks answer `dashboards.source_unavailable` when run.
     */
    private liveProblems(
        who: string | DataReader,
        def: DashboardDefinition,
        {
            tolerateUnreadable = false,
            plans,
            only,
            checkedSpecs = new Map(),
        }: {
            /** A plugin's page: data that can't be read, by the reader or just now, isn't a problem; its blocks answer that. */
            tolerateUnreadable?: boolean;
            /** What its metric queries run as: those are checked, not the ones `def` shows in their place. */
            plans?: ExpandedDashboard['plans'];
            /**
             * For a plugin's page: what has no metrics, or only the queries over them. Those beyond the most
             * that are checked are each a problem of their own then, not one of the whole definition.
             */
            only?: 'plain' | 'metrics';
            /** The specs checked so far, for a definition checked in parts: the cap is for all of them. */
            checkedSpecs?: Map<string, CheckedSpec>;
        } = {},
    ): SpecProblem[] {
        const queries: Array<{
            query: SourceQuery;
            path: Array<string | number>;
            own?: (path: string) => string | undefined;
            /** A check side: it runs as one figure over the whole window (`wholeWindow`). */
            whole?: boolean;
            /** The answer's columns where the query is one of several behind it. */
            answered?: ReadonlySet<string>;
        }> = [];
        for (const [name, block] of Object.entries(def.blocks)) {
            const add = (query: SourceQuery, path: string[], plan?: MetricPlan | MetricsMissing) => {
                if (only && (only === 'metrics') !== !!plan) {
                    return;
                }
                if (plan && 'missing' in plan) {
                    // Nothing is known of what it reads: what stands in its place for clients is no query.
                    return;
                }
                if (plan) {
                    const answered = new Set(planColumns(plan));
                    queries.push(...plan.reads.map((read) => ({ query: read.query, path, answered })));
                } else {
                    queries.push({ query, path });
                }
            };
            const plan = plans?.get(name);
            if ('query' in block && 'source' in block.query) {
                add(block.query as SourceQuery, ['blocks', name, 'query'], plan?.query);
            }
            if (block.type === 'table' && block.detail) {
                add(block.detail.query as SourceQuery, ['blocks', name, 'detail', 'query'], plan?.detail);
            }
        }
        (only === 'metrics' ? [] : (def.checks ?? [])).forEach((check, i) =>
            queries.push(...checkSides(check, i).map((side) => ({ ...side, whole: true }))),
        );

        const problems: SpecProblem[] = [];
        const unreadable = new Set<string>();
        // One spec checked once: the same spec from another block or switch value answers from here.
        // A spec that is refused (a source the reader can't read) is remembered too, and counts to the cap.
        let capped = false;
        const limitProblem = (path: string): SpecProblem => ({
            path,
            code: DASHBOARD_PROBLEM_CODES.checkLimit,
            params: { max: DASHBOARD_LIMITS.liveChecks },
            message: `This dashboard needs more than ${DASHBOARD_LIMITS.liveChecks} different queries checked (blocks, tables, checks and switch values together). Remove some blocks, checks or switch values.`,
        });
        /** Whether there is nothing more to check, once the cap is reached at `path`. */
        const ends = (path: string) => {
            if (capped && only === 'metrics') {
                problems.push(limitProblem(path));
                capped = false;
            }
            return capped;
        };
        /** A spec's check, from the memo or run now; undefined once the cap is reached (`capped`). */
        const check = (spec: QuerySpec) => {
            const memo = JSON.stringify(spec);
            let attempt = checkedSpecs.get(memo);
            if (!attempt) {
                if (checkedSpecs.size >= DASHBOARD_LIMITS.liveChecks) {
                    capped = true;
                    return undefined;
                }
                try {
                    attempt = { done: this.ports.specs.validate(who, { spec }) };
                } catch (error) {
                    attempt = { failed: error };
                }
                checkedSpecs.set(memo, attempt);
            }
            if ('failed' in attempt) {
                throw attempt.failed;
            }
            return attempt.done;
        };
        // Each block query's answer columns, for every parameter value that changes them.
        const answers = new Map<string, QueryAnswer[]>();
        for (const { query, path, own = (p: string) => p, whole, answered: planned } of queries) {
            const source = Object.hasOwn(def.sources, query.source) ? def.sources[query.source] : undefined;
            if (!source || !('dataset' in source)) {
                continue;
            }
            const at = specPath(path);
            // The shape check before this one reported too many combinations.
            for (const values of queryCombos(def, query, path).combos) {
                const resolved = resolveBlockQuery(def, query, values, undefined, path);
                if (!resolved.ok) {
                    problems.push(...resolved.problems);
                    continue;
                }
                try {
                    // A window with comparison windows runs as two specs: each is checked,
                    // and the answer has the first's columns and the comparisons' added.
                    const columns = new Set<string>();
                    let answered = true;
                    // The merged answer's columns are the first spec's, then the comparisons':
                    // its default x is the first's time column outside a window.
                    let time: boolean | undefined;
                    // Checked as it runs: a check side without its bucket.
                    for (const spec of runSpecs(whole ? wholeWindow(resolved.spec) : resolved.spec)) {
                        const checked = check(spec);
                        if (!checked) {
                            break;
                        }
                        for (const p of checked.problems) {
                            const mine = own(at + p.path.slice(1));
                            if (mine !== undefined) {
                                problems.push({ ...p, path: mine });
                            }
                        }
                        if (!checked.ok || !checked.columns) {
                            answered = false;
                        }
                        checked.columns?.forEach((c) => columns.add(c));
                        time ??= checked.timeColumn !== undefined;
                    }
                    const { compare } = resolved;
                    if (compare) {
                        resolved.spec.measures?.forEach(({ name }) => columns.add(`${name}:${compare}`));
                    }
                    if (capped) {
                        break;
                    }
                    if (answered) {
                        const key = path.join('.');
                        answers.set(key, [
                            ...(answers.get(key) ?? []),
                            { values, columns: planned ?? columns, time: time === true },
                        ]);
                    }
                } catch (error) {
                    // Theirs to see or not, or its file missing or in use: each block's run says so.
                    if (tolerateUnreadable) {
                        continue;
                    }
                    if (!(error instanceof DataError && error.status === 404)) {
                        throw error;
                    }
                    if (!unreadable.has(`${at}`)) {
                        unreadable.add(`${at}`);
                        problems.push({
                            path: own(`${at}.source`) ?? at,
                            message: `You can’t read the source "${query.source}", so this query can’t be checked.`,
                        });
                    }
                }
            }
            if (ends(at)) {
                break;
            }
        }
        if (!capped) {
            problems.push(...columnProblems(def, answers));
            for (const pair of detailPairs(def, plans).filter(
                ({ metric }) => !only || (only === 'metrics') === metric,
            )) {
                problems.push(...this.detailProblems(def, check, pair, tolerateUnreadable));
                if (ends(pair.at)) {
                    break;
                }
            }
        }
        if (capped) {
            problems.push(limitProblem('$'));
        }
        return uniqueProblems(problems);
    }

    /**
     * A table's detail must open for every row its table can show: the
     * two queries (for every value their switches take) are held to what a
     * row's groups can narrow (`detailProblems`), and the detail's table
     * to having the grouped fields (`detailProbe`). A definition that
     * saves never answers `dashboards.no_detail` for its own rows.
     */
    private detailProblems(
        def: DashboardDefinition,
        check: (spec: QuerySpec) => SpecValidation | undefined,
        { at, parentQuery, detailQuery }: ReturnType<typeof detailPairs>[number],
        tolerateUnreadable: boolean,
    ): SpecProblem[] {
        const problems: SpecProblem[] = [];
        // Resolved as a run resolves them: the workspace's zone is the one a query without its own reads in.
        const ctx = { workspaceTimeZone: this.ports.workspaceTimeZone() };
        const bothDatasets = [parentQuery, detailQuery].every((q) => {
            const source = Object.hasOwn(def.sources, q.source) ? def.sources[q.source] : undefined;
            return !!source && 'dataset' in source;
        });
        if (!bothDatasets) {
            return problems;
        }
        const { combos, tooMany } = queryCombos(def, {
            source: parentQuery.source,
            parent: parentQuery,
            detail: detailQuery,
        });
        if (tooMany) {
            problems.push({
                path: at,
                message: `The table and its detail make more than ${SWITCH_COMBINATIONS} queries together through their parameters, so the detail can't be checked; use fewer.`,
            });
            return problems;
        }
        for (const values of combos) {
            const parent = resolveBlockQuery(def, parentQuery, values, ctx);
            const detail = resolveBlockQuery(def, detailQuery, values, ctx);
            // Their own problems are reported with their queries.
            if (!parent.ok || !detail.ok) {
                continue;
            }
            const found = detailProblems(parent.spec, detail.spec);
            problems.push(...found.map((message) => ({ path: at, message })));
            if (found.length) {
                continue;
            }
            try {
                for (const spec of detailProbes(parent.spec, detail.spec)) {
                    const checked = check(spec);
                    if (!checked) {
                        return problems;
                    }
                    for (const p of checked.problems) {
                        problems.push({
                            path: at,
                            message: `The detail can't be narrowed to a row of the table: ${p.message}`,
                        });
                    }
                }
            } catch (error) {
                // Data that can't be read is told with its query, or on a page by its run.
                if (!tolerateUnreadable && !(error instanceof DataError && error.status === 404)) {
                    throw error;
                }
            }
        }
        return problems;
    }

    // Writes -------------------------------------------------------------------

    /**
     * `POST /dashboards`: a new draft for the person, personal or in a
     * Space they edit, at version 1.
     */
    /**
     * `POST /dashboards`: a new draft. An agent's or a socio's (step 14) is
     * made for the person it acts for (`createdFor`), who alone sees it until
     * they publish it (decision 9), and names what it came through (`via`).
     * A socio adds one to a Space only where the person edits and the socio
     * may use that Space in this chat; its definition is checked as the
     * socio reads, so a source it can't reach is a problem.
     */
    async create(who: string | DataWriter, body: CreateDashboardBody): Promise<DashboardResponse> {
        const writer = writerOf(who);
        const reader = writerReader(writer);
        const userId = writer.userId;
        const spaceId = body.spaceId ?? null;
        if (
            spaceId !== null &&
            !(this.ports.spaces.editsSpace(userId, spaceId) && this.reachesSpace(reader, spaceId))
        ) {
            throw forbidden('You can add dashboards only to a Space you edit.');
        }
        const { definition, metrics } = await this.valid(reader, body.definition);
        const at = this.now();
        const d: StoredDashboard = {
            id: `db_${randomBytes(12).toString('base64url')}`,
            ownerUserId: userId,
            spaceId,
            createdFor: draftsOnly(writer) ? userId : null,
            title: definition.title,
            definition,
            ...(metrics ? { metrics } : {}),
            version: 1,
            status: 'draft',
            createdAt: at,
            updatedAt: at,
            updatedBy: userId,
            updatedVia: writerVia(writer),
            publishedAt: null,
        };
        // The count and the insert are one transaction, so concurrent makers can't both take the last place.
        const made = await this.ports.repo.insert(
            d,
            draftsOnly(writer) ? { agentDraftLimit: AGENT_DRAFT_LIMITS.dashboards } : {},
        );
        if (!made) {
            throw new DashboardError(
                `You already have ${AGENT_DRAFT_LIMITS.dashboards} draft dashboards made by agents. Delete or publish some drafts first, then try again.`,
                429,
                DASHBOARD_AGENT_CODES.draftLimit,
                { params: { max: AGENT_DRAFT_LIMITS.dashboards } },
            );
        }
        return (await this.read(reader, d.id)).answer;
    }

    /**
     * `PUT /dashboards/:id`: saves the definition while it is still at
     * `baseVersion`, else `409 dashboards.conflict` with the current one
     * (no silent merge, no last write wins: decision 3). An agent or a
     * socio changes drafts only (`403 dashboards.drafts_only`), and a draft
     * published while it worked is not changed: that is a conflict. A
     * published dashboard changes at once, so its blocking checks must pass
     * on the new definition (`mustPass`). A save that changes nothing makes
     * no version. `partial`: the client was sent the
     * reader's form (`readerForm`), so its save would lose what that leaves out,
     * or put a plain query in a metric's place. Only the person themself
     * chooses a lost metric again (`repick`).
     */
    async update(
        who: string | DataWriter,
        id: string,
        body: UpdateMetricDashboardBody,
        { partial = false }: { partial?: boolean } = {},
    ): Promise<DashboardResponse> {
        const writer = writerOf(who);
        const reader = writerReader(writer);
        const userId = writer.userId;
        const agent = draftsOnly(writer);
        const d = await this.editable(reader, id);
        if (agent && d.status !== 'draft') {
            throw new DashboardError(
                'Agents change drafts only: this dashboard is published. Make a draft copy of it instead.',
                403,
                DASHBOARD_AGENT_CODES.draftsOnly,
            );
        }
        if (partial && (usesMetrics(d.definition) || readerForm(d.definition) !== d.definition)) {
            throw new DashboardError(
                'Copy your changes, reload this page, then make them again: this page is too old to edit this dashboard.',
                409,
                DASHBOARD_ROUTE_CODES.reloadToEdit,
            );
        }
        const conflict = async (current: StoredDashboard) =>
            new DashboardError(
                'Someone saved this dashboard since you opened it. Keep yours, take theirs, or save yours as a new dashboard.',
                409,
                DASHBOARD_ROUTE_CODES.conflict,
                { current: (await this.read(reader, current.id)).answer.dashboard },
            );
        if (d.version !== body.baseVersion) {
            throw await conflict(d);
        }
        if (body.repick?.length && (reader.kind !== 'user' || reader.agent || reader.plugin !== undefined)) {
            throw forbidden('Only the person whose dashboard this is can choose a lost metric again.');
        }
        if (body.repick?.length && !usesMetrics(body.definition)) {
            throw invalid(notLost(body.repick));
        }
        const before = savedMetrics(d);
        const live = d.status === 'published';
        const check = () =>
            this.valid(reader, body.definition, {
                saved: before,
                before: d.definition,
                repick: body.repick,
                ...(live ? { live: { shown: before } } : {}),
            });
        const { definition, metrics } = await check();
        // Nothing changed, a `$schema` sent with it aside: no checks and no new version. Another version of a
        // metric under the same name and number is a change.
        const unchanged = JSON.stringify(definition) === JSON.stringify(d.definition) && sameMetrics(metrics, before);
        if (live && !unchanged) {
            await this.mustPass(reader, id, definition as DashboardDefinition);
        }
        const rows = otherRows(
            { definition: d.definition as DashboardDefinition, reads: await this.metricReads(userId, before) },
            { definition: definition as DashboardDefinition, reads: await this.metricReads(userId, metrics) },
        );
        const write = () =>
            this.ports.repo.save(
                id,
                {
                    title: definition.title,
                    definition,
                    ...(metrics ? { metrics } : {}),
                    updatedBy: userId,
                    updatedAt: this.now(),
                    updatedVia: writerVia(writer),
                },
                body.baseVersion,
                {
                    draftOnly: agent,
                    unchanged,
                    otherRows: rows,
                },
            );
        const saved =
            live && !unchanged ? await this.withMetrics(userId, metrics, before, { write, check }) : await write();
        if (!saved) {
            const now = await this.ports.repo.get(id);
            if (!now || !this.sees(reader, now)) {
                throw notFound();
            }
            throw await conflict(now);
        }
        const { answer } = await this.read(reader, id);
        if (unchanged && answer.dashboard.version !== body.baseVersion) {
            // Saved by someone else since: theirs is never answered as this save's.
            throw await conflict(await this.visible(reader, id));
        }
        return answer;
    }

    /**
     * `POST /dashboards/:id/publish`: the person it is for makes a draft
     * visible to the Space, once its blocking checks pass (`mustPass`). With
     * `baseVersion`, only while it is still that version: what they looked at.
     * Drafts of metrics it uses go live with it, or none of it does, and only as
     * the person reviewed them (`review`).
     */
    async publish(
        userId: string,
        id: string,
        { baseVersion, review }: PublishDashboardBody = {},
    ): Promise<DashboardResponse> {
        const d = await this.editable(userId, id);
        if (d.status === 'draft') {
            const conflict = async () =>
                new DashboardError(
                    'Someone saved this dashboard since you opened it. Check it, then publish again.',
                    409,
                    DASHBOARD_ROUTE_CODES.conflict,
                    { current: (await this.read(userId, id)).answer.dashboard },
                );
            if (baseVersion !== undefined && baseVersion !== d.version) {
                throw await conflict();
            }
            // The same checks as a save, for this person now: a source may have changed since the draft was made.
            const check = async () => passed(await this.goesLive(userId, d, { shown: [], drafts: true }));
            const { definition, metrics } = await check();
            const drafts = goingLive(await this.usedNow(userId, metrics));
            if (drafts.length && review === undefined) {
                throw reviewFirst();
            }
            const asReviewed = async () => {
                if (review !== undefined && review !== fingerprint(d, await this.usedNow(userId, metrics))) {
                    throw reviewChanged();
                }
            };
            await asReviewed();
            await this.mustPass(userId, id, definition as DashboardDefinition);
            /** Once more, now that nothing else can change: Erden's check may have taken seconds. */
            const before = async () => {
                await this.editable(userId, id);
                await asReviewed();
            };
            const write = async () => {
                if (!(await this.ports.repo.publish(id, userId, this.now(), d.version))) {
                    throw new NotWritten();
                }
                return true;
            };
            const parts = drafts.filter((one) => !isAmong(metrics ?? [], one));
            const all = metrics && [...metrics, ...parts];
            const written = await this.withMetrics(userId, all, [], { write, check, before }).catch(
                async (error: unknown) => {
                    // Another press may have published it meanwhile, whatever stopped this one: that is the answer.
                    if (error instanceof NotWritten || (await this.ports.repo.get(id))?.status === 'published') {
                        return false;
                    }
                    throw error;
                },
            );
            if (!written) {
                const now = await this.ports.repo.get(id);
                if (!now || !this.sees(userId, now)) {
                    throw notFound();
                }
                if (now.status === 'draft') {
                    throw await conflict();
                }
            }
        }
        return (await this.read(userId, id)).answer;
    }

    /**
     * `POST /dashboards/:id/draft`: a published dashboard becomes its owner's
     * draft again, in the same Space; publishing it runs its checks again.
     */
    returnToDraft(userId: string, id: string, body: MoveDashboardBody): Promise<DashboardResponse> {
        return this.move(userId, id, 'returned_to_draft', body.baseVersion);
    }

    /**
     * `POST /dashboards/:id/unshare`: a dashboard leaves its Space for its
     * owner's own list, a draft or published as it was.
     */
    unshare(userId: string, id: string, body: MoveDashboardBody): Promise<DashboardResponse> {
        return this.move(userId, id, 'unshared', body.baseVersion);
    }

    /**
     * `POST /dashboards/:id/share`: the owner's dashboard, in no Space, moves
     * into one they edit. A draft stays theirs alone until they publish it. A
     * published one the Space sees at once, so it goes through what publishing
     * does: valid for the owner now, its blocking checks passing.
     */
    share(userId: string, id: string, body: ShareDashboardBody): Promise<DashboardResponse> {
        return this.move(userId, id, 'shared', body.baseVersion, body.spaceId);
    }

    /** Refuses to share a dashboard that is in a Space: straight from one to another isn't a move there is. */
    private inNoSpace(userId: string, d: StoredDashboard) {
        if (d.spaceId !== null && this.mayMove(userId, d, 'unshared')) {
            throw new DashboardError(
                'This dashboard is already in a Space. Unshare it first, then share it to another one.',
                409,
                DASHBOARD_ROUTE_CODES.inAnotherSpace,
            );
        }
    }

    private async move(userId: string, id: string, move: DashboardMove, baseVersion: number, to?: string) {
        const moved = (d: StoredDashboard) =>
            move === 'returned_to_draft' ? d.status === 'draft' : d.spaceId === (to ?? null);
        const conflict = async () =>
            new DashboardError(
                'Someone changed this dashboard since you opened it. Check it, then try again.',
                409,
                DASHBOARD_ROUTE_CODES.conflict,
                { current: (await this.read(userId, id)).answer.dashboard },
            );
        const d = await this.visible(userId, id);
        // Already so (a second click, a retry): the dashboard as it is, as publishing answers.
        if (!moved(d)) {
            const allowed = (now: StoredDashboard) => {
                if (!this.mayMove(userId, now, move, to)) {
                    throw forbidden(MOVE_REFUSED[move]);
                }
            };
            if (move === 'shared') {
                this.inNoSpace(userId, d);
            }
            allowed(d);
            const write = () => this.ports.repo.move(id, move, userId, this.now(), baseVersion, to);
            let done: boolean;
            if (move === 'shared' && d.status === 'published') {
                // The checks run on the definition read here, so it has to be the version the move names.
                if (d.version !== baseVersion) {
                    throw await conflict();
                }
                const shown = savedMetrics(d);
                const check = async () => passed(await this.goesLive(userId, d, { shown }));
                const { definition, metrics } = await check();
                await this.mustPass(userId, id, definition as DashboardDefinition);
                // They take a while: the person may no longer edit the Space.
                allowed(d);
                done = !!(await this.withMetrics(userId, metrics, shown, { write, check }));
            } else {
                done = await write();
            }
            if (!done) {
                const now = await this.visible(userId, id);
                if (!moved(now)) {
                    throw await conflict();
                }
            }
        }
        return (await this.read(userId, id)).answer;
    }

    /**
     * `GET /dashboards/:id/audience`, for someone who may change it: how many
     * active people see it now, and how many of the others can't read a dataset it
     * draws from, its metrics' too (a plugin's source isn't counted: nobody reads those yet), when
     * the person may be told who reads all of them (`readersKnown`).
     * With `to`, a Space the person could share it to: the same, as if it were there.
     * `published`: as if the person who may publish it had, where it is now.
     */
    async audience(
        userId: string,
        id: string,
        { to, published = false }: { to?: string | undefined; published?: boolean } = {},
    ): Promise<DashboardAudience> {
        const stored = await this.visible(userId, id);
        if (to !== undefined) {
            this.inNoSpace(userId, stored);
            if (!this.mayMove(userId, stored, 'shared', to)) {
                throw forbidden(MOVE_REFUSED.shared);
            }
        } else if (
            published
                ? !this.changes(userId, stored)
                : !this.edits(userId, stored) && !this.mayMove(userId, stored, 'unshared')
        ) {
            throw forbidden(CANT_CHANGE);
        }
        const d: StoredDashboard = {
            ...stored,
            ...(to === undefined ? {} : { spaceId: to }),
            ...(published ? { status: 'published' as const } : {}),
        };
        const metrics = usesMetrics(d.definition) ? this.ports.metrics : undefined;
        // None is there for people who don't have dashboards.
        const people = this.ports.specs
            .activePeople()
            .filter((person) => this.sees(person, d) && (this.ports.has?.(person) ?? true));
        const used = (await metrics?.used(userId, savedMetrics(d), 'dashboard')) ?? [];
        const sources = [
            ...Object.values(readDashboardDefinition(d.definition)?.sources ?? {}),
            ...used.flatMap((use) => (use ? readsOf(use.metric).map(({ source }) => source) : [])),
        ];
        const datasets = new Set(
            sources
                .map((source) => (source as { dataset?: unknown } | null | undefined)?.dataset)
                .filter((dataset) => typeof dataset === 'string'),
        );
        const others = people.filter((person) => person !== userId);
        const { spaceId } = d;
        const asAdmin = others.filter((one) => spaceId && this.ports.spaces.readsSpaceAsAdmin?.(one, spaceId)).length;
        const seen = {
            schema: DASHBOARDS_SCHEMA,
            people: people.length,
            ...(asAdmin ? { admins: asAdmin } : {}),
        } as const;
        const known = new Set([...datasets].map((dataset) => this.ports.specs.readersKnown(userId, dataset)));
        const unknown = known.has('no_access') ? 'no_access' : known.has('shared_area') ? 'shared_area' : undefined;
        if (others.length > 0 && unknown) {
            return { ...seen, unknown };
        }
        const withoutData = others.filter((person) =>
            [...datasets].some((dataset) => !this.ports.specs.readsDataset(person, dataset)),
        );
        return { ...seen, withoutData: withoutData.length };
    }

    /** `DELETE /dashboards/:id`: soft, by someone who may change it, or could if they had metrics. */
    async remove(userId: string, id: string): Promise<{ ok: true }> {
        if (!this.edits(userId, await this.visible(userId, id))) {
            throw forbidden(CANT_CHANGE);
        }
        if (!(await this.ports.repo.remove(id, userId, this.now()))) {
            throw notFound();
        }
        return { ok: true };
    }

    /**
     * `PUT /dashboards/:id/state`: the person's remembered parameters
     * (those the definition keeps for the person, at values it takes) and
     * each table block's open rows. What the body leaves out stays: a
     * table it doesn't name keeps its rows, and an empty list closes them.
     */
    async saveState(
        userId: string,
        id: string,
        body: DashboardStateBody,
        /** The dashboard's version the open rows are of; not told by an older client. */
        version?: number,
    ): Promise<DashboardState> {
        const d = await this.visible(userId, id);
        const { def } = await this.readable(userId, d);
        if (!def) {
            throw notFound();
        }
        const tables = new Set(
            Object.entries(def.blocks)
                .filter(([, block]) => block.type === 'table' && block.detail)
                .map(([name]) => name),
        );
        // Rows of another version may be of a table that is another by now. The page reads the new one by itself.
        const of = version ?? d.version;
        const changed = Object.entries(of === d.version ? (body.open ?? {}) : {})
            .filter(([name]) => tables.has(name))
            .map(([name, keys]) => [name, [...new Set(keys)].slice(0, OPEN_ROWS)] as const);
        /** The rows open before, per table the dashboard still has, with the body's tables replaced. */
        const openAfter = (before: Record<string, string[]>) => {
            const open = new Map(Object.entries(before).filter(([name]) => tables.has(name)));
            for (const [name, keys] of changed) {
                if (keys.length) {
                    open.set(name, keys);
                } else {
                    open.delete(name);
                }
            }
            return Object.fromEntries(open);
        };
        const withheld = await this.withheld(userId, d);
        /** What the person chose, and what they had chosen of the controls they don't get now: no answer says it. */
        const chosen = (before: ParamValues = {}, asked: Record<string, unknown>) => ({
            ...withoutValues(rememberedParams(def, resolveParams(def, before, asked)), withheld),
            ...Object.fromEntries(Object.entries(before).filter(([name]) => withheld.has(name))),
        });
        // A control the person doesn't get is a name the dashboard doesn't have, and choosing it changes nothing.
        const params = Object.entries(body.params ?? {}).filter(
            ([name]) => !withheld.has(name) && def.parameters?.some((param) => param.name === name),
        );
        if (!params.length && !changed.length) {
            const before = await this.ports.repo.state(id, userId);
            return this.stateTo(userId, d, { params: before?.params ?? {}, open: openAfter(before?.open ?? {}) });
        }
        // Merged with the state before inside the write, so a person's
        // concurrent saves (open rows here, a parameter there) don't undo each other.
        const saved = await this.ports.repo.updateState(
            id,
            userId,
            (before, now) => ({
                params: params.length ? chosen(before?.params, Object.fromEntries(params)) : (before?.params ?? {}),
                // Saved since it was read above: what that left open stays as it is.
                open: now === of ? openAfter(before?.open ?? {}) : (before?.open ?? {}),
            }),
            this.now(),
        );
        return this.stateTo(userId, d, saved);
    }

    // Runs ---------------------------------------------------------------------

    /** The moment relative dates are read as of: now, or for a question about an answer on someone's screen the one it was drawn at. */
    private momentOf({ at }: { at?: number | undefined }): Pick<RunHow, 'at' | 'now'> {
        const now = this.now();
        if (at === undefined) {
            return { at: now };
        }
        if (at > now + CLOCKS_MS || at < now - DRAWN_MS) {
            throw new DashboardError(
                'That answer is from too long ago. Load the dashboard again.',
                409,
                DASHBOARD_ROUTE_CODES.drawnTooLongAgo,
            );
        }
        return at >= now ? { at: now } : { at, now };
    }

    /** A dashboard the person sees, its definition as read, and the values it runs with. */
    private async runnable(
        who: string | DataReader,
        id: string,
        body: { params?: Record<string, unknown> | undefined } & { at?: number | undefined },
    ) {
        const d = await this.visible(who, id);
        const { def, metrics, used } = await this.readable(who, d, this.readerOnly(who, d));
        if (!def) {
            throw notFound();
        }
        const state = await this.ports.repo.state(id, readerOf(who).userId);
        const values = resolveParams(def, state?.params, body.params);
        const moment = this.momentOf(body);
        const ctx = { workspaceTimeZone: this.ports.workspaceTimeZone(), at: moment.at };
        const again = () => this.readable(who, d, this.readerOnly(who, d));
        return { d, def, metrics: steppedPlans(def, metrics, values, ctx), used, values, ctx, moment, again };
    }

    /**
     * A metric by itself, as `metricAlone` shows it to who reads its data: as `runnable` has a dashboard. All of it is of
     * one look at the metric: the dashboard around it, what is read, and the save it says that is of. A draft is
     * as it would be published now, for its owner to decide by.
     */
    private async runnableAlone(
        who: string | DataReader,
        of: Exclude<Explainable, string>,
        body: { at?: number | undefined },
    ) {
        const find = async (use: MetricUse) => {
            const { metrics } = this.ports;
            const [is] =
                metrics && this.hasMetrics(readerOf(who).userId)
                    ? await metrics.used(who, [{ ...use, goingLive: true }], 'data', 'told')
                    : [];
            if (!is) {
                throw noSuchMetric();
            }
            return is;
        };
        const read = async (is: UsedMetric) => {
            const { metric, version, versionId } = is.standing;
            const d = {
                version: aloneVersion({ version, revision: is.revision }),
                definition: metricAlone(is.metric),
                metrics: [{ metric, version, versionId }],
            };
            const reading = await readMetrics({ used: async () => [is] }, readerOf(who), d);
            const def = readDashboardDefinition(reading?.expanded.definition);
            if (!reading || !def) {
                throw noSuchMetric();
            }
            return { d, def, metrics: reading.runs, used: reading.used };
        };
        const { d, def, metrics, used } = await read('found' in of ? of.found : await find(of));
        const moment = this.momentOf(body);
        const ctx = { workspaceTimeZone: this.ports.workspaceTimeZone(), at: moment.at };
        const values = defaultParams(def);
        // The very version found: another of its name isn't the one asked about.
        const again = async () => read(await find(d.metrics[0]!));
        return { d, def, metrics: steppedPlans(def, metrics, values, ctx), used, values, ctx, moment, again };
    }

    /**
     * `POST /dashboards/:id/run`: each block's answer and each check's
     * result, run as the person with the defaults, their remembered
     * values and the request's (in that order). `blocks` narrows it to
     * those blocks and what they need.
     */
    async run(
        who: string | DataReader,
        id: string,
        body: DashboardRunBody,
        /** The request: when it is abandoned, its queries stop. */
        signal?: AbortSignal,
        /** The client says that it shows which day a level's figure is from (`DASHBOARD_DATED_LEVELS`). */
        dated = false,
    ): Promise<DashboardRunResponse> {
        const { d, def, metrics, used, values, ctx } = await this.runnable(who, id, body);
        const unknown = (body.blocks ?? []).find((name) => !Object.hasOwn(def.blocks, name));
        if (unknown !== undefined) {
            throw new DashboardError(
                `This dashboard has no block "${unknown}".`,
                400,
                DASHBOARD_ROUTE_CODES.unknownBlock,
                { block: unknown },
            );
        }
        const at = this.now();
        const { blocks, checks } = await this.runs.run(who, def, values, ctx, {
            ...(body.blocks ? { only: body.blocks } : {}),
            fresh: body.fresh ?? false,
            at,
            signal,
            metrics,
        });
        return {
            schema: DASHBOARDS_SCHEMA,
            version: d.version,
            params: withoutValues(values, await this.withheld(who, d)),
            timeZone: dashboardTimeZone(def, ctx),
            windows: NAMED_WINDOWS,
            blocks: metrics
                ? this.stillShown(who, def, blocks, await this.afterReads(who, d, this.readerOnly(who, d)), dated)
                : blocks,
            checks,
            ...this.draftsOf(who, used),
            at,
        };
    }

    /**
     * How the metrics of `d` run once its reads are done: a unit, or an access, that
     * changed meanwhile gives no figure.
     */
    private async afterReads(
        who: string | DataReader,
        d: Pick<StoredDashboard, 'definition' | 'metrics'>,
        to?: 'reader',
    ): Promise<MetricRuns | undefined> {
        const { metrics } = await this.readable(who, d, to);
        return metrics;
    }

    /**
     * `POST /dashboards/:id/newer/compare`: what a metric of the dashboard says by the version it uses and by the
     * newest one, for who may move it. Both are read as of one moment and of the same data, or it says that they aren't.
     */
    async compareVersions(
        userId: string,
        id: string,
        { metric, params }: CompareVersionsBody,
        signal?: AbortSignal,
    ): Promise<CompareVersionsResponse> {
        const d = await this.editable(userId, id);
        const standing = async () => {
            const all = await this.usedNow(userId, savedMetrics(d));
            const from = all.find((one) => one.standing.metric === metric);
            const [to] =
                from && !from.archived && from.newer !== undefined
                    ? await this.ports.metrics!.used(userId, [{ metric, version: from.newer }], 'data')
                    : [];
            return from && to ? { from, to, all } : undefined;
        };
        const is = await standing();
        if (!is) {
            return { schema: DASHBOARDS_SCHEMA, version: d.version, comparison: null };
        }
        const stored = d.definition as MetricDashboard;
        const state = await this.ports.repo.state(id, userId);
        const values = resolveParams(stored as DashboardDefinition, state?.params, params);
        const ctx = { workspaceTimeZone: this.ports.workspaceTimeZone(), at: this.now() };
        const comparison = await comparedVersions(
            { specs: this.ports.specs, metrics: this.ports.metrics! },
            { ...ctx, userId, stored, values, from: is.from, to: is.to },
            (side) => this.runSide(userId, side, ctx, { fresh: false, at: ctx.at, signal }),
            async () => {
                await this.editable(userId, id);
                const after = await standing();
                // One published in between is for the next time: these figures are of the one before.
                return after?.to.standing.version === is.to.standing.version ? after : undefined;
            },
        );
        return { schema: DASHBOARDS_SCHEMA, version: d.version, comparison };
    }

    /**
     * `POST /dashboards/:id/newer/figure`: what all a block shows of a metric comes to by the version it uses and by the
     * newer one that counts otherwise, for whoever sees the dashboard and reads the data of both, with metrics or
     * without. Nothing says why there is none: the words beside it stand without it.
     */
    async newerFigure(
        userId: string,
        id: string,
        { block, metric, params, at }: NewerFigureBody,
        signal?: AbortSignal,
    ): Promise<NewerFigureResponse> {
        const none = { schema: DASHBOARDS_SCHEMA } as const;
        const d = await this.visible(userId, id);
        const standing = async () => {
            const all = await this.usedNow(userId, savedMetrics(d));
            const from = all.find((one) => one.standing.metric === metric);
            const [to] =
                from?.reads && from.recounted
                    ? await this.ports.metrics!.used(userId, [{ metric, version: from.recounted.version }], 'data')
                    : [];
            return from && to ? { from, to, all } : undefined;
        };
        const is = await standing();
        if (!is) {
            return none;
        }
        const stored = d.definition as MetricDashboard;
        const state = await this.ports.repo.state(id, userId);
        const values = resolveParams(stored as DashboardDefinition, state?.params, params);
        const moment = this.momentOf({ at });
        const ctx = { workspaceTimeZone: this.ports.workspaceTimeZone(), at: moment.at };
        const asked = { ...ctx, userId, stored, values, block, from: is.from, to: is.to };
        const comparison = await comparedVersions(
            { specs: this.ports.specs, metrics: this.ports.metrics! },
            asked,
            (side) => this.runSide(userId, side, ctx, { fresh: false, ...moment, signal }),
            async () => {
                await this.visible(userId, id);
                const after = await standing();
                return after?.to.standing.version === is.to.standing.version ? after : undefined;
            },
        );
        const figure = comparison && figureOf(comparison, is, isDated(asked));
        const { changedAt: since } = is.from.recounted!;
        return { ...none, ...(figure ? { figure: { ...figure, since } } : {}) };
    }

    /** One version's figures, on the dashboard of tiles made for it. */
    private async runSide(
        userId: string,
        side: ComparedSide,
        ctx: { workspaceTimeZone: string; at: number },
        how: RunHow,
    ) {
        const { def, metrics } = await this.readable(userId, side);
        const { blocks } = await this.runs.run(userId, def!, {}, ctx, {
            ...how,
            metrics: steppedPlans(def!, metrics, {}, ctx),
        });
        return this.stillShown(userId, def!, blocks, await this.afterReads(userId, side), true);
    }

    /** A run's answers, but for the blocks whose metrics `after` refuses; `dated` as `run`'s. */
    private stillShown(
        who: string | DataReader,
        def: ReadDefinition,
        blocks: DashboardRunResponse['blocks'],
        after: MetricRuns | undefined,
        dated = false,
    ): DashboardRunResponse['blocks'] {
        return Object.fromEntries(
            Object.entries(blocks).map(([name, answer]) => {
                const now = after?.get(blockSource(def as DashboardDefinition, name)!.block);
                const shown = now ? this.toldTo(who, 'status' in now ? now : answer) : answer;
                return [name, dated ? shown : undated(shown)];
            }),
        );
    }

    /** An answer over metrics as it is given: how they are worked out is for who has them then. */
    private toldTo(who: string | DataReader, answer: BlockAnswer): BlockAnswer {
        return this.hasMetrics(readerOf(who).userId) ? answer : withoutWorkings(answer);
    }

    /** The metrics among `used` that are still drafts, for who has metrics; nothing without any. */
    private draftsOf(
        who: string | DataReader,
        used: ReadonlyMap<string, UsedMetric> | undefined,
    ): Pick<DashboardRunResponse, 'draftMetrics'> {
        const drafts = [...(used ?? [])].flatMap(([name, { standing }]) => (standing.published ? [] : [name]));
        return drafts.length && this.hasMetrics(readerOf(who).userId) ? { draftMetrics: drafts } : {};
    }

    /** `draftsOf` a dashboard just read or saved. */
    async draftMetrics(who: string | DataReader, dashboard: DashboardResponse['dashboard']): Promise<string[]> {
        const reading = await this.reading(who, dashboard.definition, this.answered.get(dashboard));
        return this.draftsOf(who, reading?.used).draftMetrics ?? [];
    }

    /**
     * An unsaved definition run as the reader (step 14b, an agent's
     * `preview_dashboard` with a definition): checked first, as a save
     * would be (`400 dashboards.invalid` with its problems), then run past
     * the result cache with its defaults and `params`. Saves nothing,
     * remembers no parameter values; the same caps and rate as a run.
     * A plugin's page (step 15) passes `how`: only some blocks, the
     * cache unless it asks for a fresh read, and `unreadable: 'blocks'`: a
     * source it can't read isn't a problem, its blocks answer `no_access`.
     * Metrics are held to what a save holds them to, and are for who has them. A
     * plugin's page shows a metric's figures to whoever reads its data, as a saved
     * dashboard does. One they can't use, or that a block can't show, is no
     * problem of the page: only the blocks over it say so.
     */
    async preview(
        who: string | DataReader,
        input: unknown,
        params?: DashboardRunBody['params'],
        how: {
            blocks?: readonly string[];
            fresh?: boolean;
            unreadable?: 'blocks';
            signal?: AbortSignal;
            /** Whether what its blocks draw is answered too: the definition with its metrics filled in. */
            drawn?: boolean;
        } = { fresh: true },
    ): Promise<UnsavedRunResponse> {
        const onPage = how.unreadable === 'blocks';
        const { def, metrics, after } = await this.unsaved(who, input, onPage);
        const unknown = (how.blocks ?? []).find((name) => !Object.hasOwn(def.blocks, name));
        if (unknown !== undefined) {
            throw new DashboardError(
                `This dashboard has no block "${unknown}".`,
                400,
                DASHBOARD_ROUTE_CODES.unknownBlock,
                { block: unknown },
            );
        }
        const values = resolveParams(def, undefined, params);
        const at = this.now();
        const ctx = { workspaceTimeZone: this.ports.workspaceTimeZone(), at };
        const { blocks, checks } = await this.runs.run(who, def, values, ctx, {
            ...(how.blocks ? { only: how.blocks } : {}),
            fresh: how.fresh ?? false,
            at,
            signal: how.signal,
            metrics: steppedPlans(def, metrics, values, ctx),
        });
        // What is told of the metrics is what may be told by then, as their figures are.
        const now = await after?.();
        return {
            schema: DASHBOARDS_SCHEMA,
            params: values,
            timeZone: dashboardTimeZone(def, ctx),
            blocks: now ? this.stillShown(who, def, blocks, now.metrics) : blocks,
            checks,
            ...this.draftsOf(who, now?.used),
            ...((onPage || how.drawn) && now ? { definition: now.def } : {}),
            at,
        };
    }

    /**
     * An unsaved definition as it runs, or `400 dashboards.invalid`. One with
     * metrics is read as if it had been saved; `after` reads those again once
     * the figures are there.
     */
    private async unsaved(who: string | DataReader, input: unknown, onPage: boolean) {
        /** A page's figures are for whoever reads their data, as a saved dashboard's; trying one's own needs metrics. */
        const has = () => (onPage ? !!this.ports.metrics : this.hasMetrics(readerOf(who).userId));
        const written = has() ? withoutEmptyMetrics(input) : input;
        if (!has() || !usesMetrics(written)) {
            return { def: this.inline(who, written, onPage), metrics: undefined, after: undefined };
        }
        const page = onPage ? await this.validPage(who, written) : undefined;
        const saved = page ?? (await this.runnableParts(who, written));
        const read = async () => {
            const { def, metrics, used } = await this.readable(who, saved, onPage ? 'page' : undefined);
            if (!def) {
                throw invalid([{ path: '$', message: 'This definition can’t be read.' }]);
            }
            // One they may not read says only that.
            const runs = [...(metrics ?? [])].map(
                ([name, run]) => [name, 'status' in run ? run : (page?.stopped.get(name) ?? run)] as const,
            );
            return { def, metrics: metrics && new Map(runs), used };
        };
        const after = async () => {
            const now = await read();
            if (!has()) {
                // Refused as it is from then on.
                this.inline(who, input, onPage);
                throw notFound();
            }
            return now;
        };
        return { ...(await read()), after };
    }

    /**
     * A plugin page's definition over metrics (`checkMetricPage`), its fields checked where they can be
     * read, and what answers its queries over metrics that can't run (`stopped`), by their runs' names.
     */
    private async validPage(who: string | DataReader, input: unknown) {
        const checked = await checkMetricPage(this.ports.metrics!, readerOf(who), input);
        if (!checked.ok) {
            throw invalid(checked.problems);
        }
        const { definition, plans } = checked.expanded;
        // What has no metrics first, so that the most checks there may be are used up by them only for themselves.
        const checkedSpecs = new Map<string, CheckedSpec>();
        const live = (['plain', 'metrics'] as const).flatMap((only) =>
            this.liveProblems(who, definition, { tolerateUnreadable: true, plans, only, checkedSpecs }),
        );
        const { page, stopped } = pageProblems(checked.definition, [
            ...checked.stopped,
            ...authored(checked.expanded, live),
        ]);
        if (page.length) {
            throw invalid(page);
        }
        const answers = [...stopped].map(([name, { message }]): [string, NotRun] => [
            name,
            { status: 'error', code: DASHBOARD_RUN_CODES.specProblems, message },
        ]);
        return { ...checked, stopped: new Map(answers) };
    }

    /**
     * A table row's nested table on an unsaved definition (step 15, a
     * plugin's page): checked as `preview` checks it, then as `detail`.
     */
    async previewDetail(
        who: string | DataReader,
        input: unknown,
        body: DashboardDetailBody,
        unreadable?: 'blocks',
        signal?: AbortSignal,
    ): Promise<Omit<DashboardDetailResponse, 'version'>> {
        const { def, metrics, after } = await this.unsaved(who, input, unreadable === 'blocks');
        const values = resolveParams(def, undefined, body.params);
        const moment = this.momentOf(body);
        const ctx = { workspaceTimeZone: this.ports.workspaceTimeZone(), at: moment.at };
        const answer = await this.rowDetail(
            who,
            def,
            values,
            ctx,
            body,
            moment,
            steppedPlans(def, metrics, values, ctx),
            signal,
        );
        const shown = after
            ? this.rowStillShown(who, def, body.block, answer, (await after()).metrics)
            : openedRow(answer, body.block);
        return { schema: DASHBOARDS_SCHEMA, answer: shown };
    }

    /** An unsaved definition checked as a save would check it, as the reader reads its sources. */
    private inline(who: string | DataReader, input: unknown, tolerateUnreadable: boolean) {
        const checked = checkDashboardDefinition(input);
        if (!checked.ok) {
            throw invalid(checked.problems);
        }
        // Save-time authorization stays strict; a plugin's page asks for an unreadable source to fail only its own blocks.
        const live = this.liveProblems(who, checked.definition, { tolerateUnreadable });
        if (live.length) {
            throw invalid(live);
        }
        const def = readDashboardDefinition(checked.definition);
        if (!def) {
            throw invalid([{ path: '$', message: 'This definition can’t be read.' }]);
        }
        return def;
    }

    /**
     * What a figure of a block is explained from, or `notRun`: why there is
     * none, as its block says it. `settled` takes what was read and gives it
     * back, or that reason when there is one by then.
     */
    private async explaining(
        who: string | DataReader,
        of: Explainable,
        body: DashboardExplainBody & { units?: string | undefined },
        asOf: RunHow,
        /** Whether a past level may be behind it: shown as what was recorded, with its day, never worked out. */
        recorded = false,
    ) {
        /** How a figure is worked out is for who has metrics, also by the time it is answered. */
        const told = () => {
            if (!this.hasMetrics(readerOf(who).userId)) {
                throw notFound();
            }
        };
        const { d, def, metrics, used, values, ctx, moment, again } =
            typeof of === 'string' ? await this.runnable(who, of, body) : await this.runnableAlone(who, of, body);
        told();
        const source = blockSource(def as DashboardDefinition, body.block);
        /** The plans behind it: its block's, or what the rows of that open to, which only shows with the block. */
        const plans = source ? [source.block, ...(body.detail ? [`${body.block}.detail`] : [])] : [];
        const written = metricQueries((d.definition as DashboardDefinition).blocks).find(({ block, path }) =>
            body.detail
                ? block === body.block && path.includes('detail', 2)
                : block === source?.block && !path.includes('detail', 2),
        );
        const refusedIn = (runs: MetricRuns | undefined): NotRun | undefined =>
            plans.map((name) => runs?.get(name)).find((one): one is NotRun => !!one && 'status' in one);
        const run = refusedIn(metrics) ?? metrics?.get(plans.at(-1) ?? '');
        if (!run || !written || !queryMetrics(written.query).includes(body.metric)) {
            throw this.noMetric(body);
        }
        if (body.detail && body.row !== undefined) {
            throw rowNotFound(body.block);
        }
        const metric = used?.get(body.metric);
        const units = unitsOf(metric);
        /** As `run` checks after its reads: a unit, or an access, that changed meanwhile gives no figure, nor does a definition. */
        const settled = async <Read>(answer: Read): Promise<Read | NotRun> => {
            const { metrics: after, used: now } = await again();
            told();
            // What may be read by now is known of the metric as it is now, not as it was read.
            // The block's other metrics too: whether they have rows decides whether this one, without any, is 0.
            const same = queryMetrics(written.query).every(
                (name) => madeOf(now?.get(name)) === madeOf(used?.get(name)),
            );
            return refusedIn(after) ?? (same ? answer : MOVED);
        };
        const asked = {
            ...{ version: d.version, metric, zone: dashboardTimeZone(d.definition as DashboardDefinition, ctx) },
            /** Asked when it is answered: the right may be gone by then. */
            mayChange: () => 'id' in d && this.changes(who, d),
        };
        const refused = (notRun: NotRun) => ({ ...asked, notRun });
        if ('status' in run || !metric) {
            return refused('status' in run ? run : { status: 'error', code: DASHBOARD_RUN_CODES.figureGone });
        }
        if (body.units !== undefined && body.units !== units) {
            return refused({ status: 'error', code: DASHBOARD_RUN_CODES.figureChanged });
        }
        const how = clockOf(run, { ...asOf, ...moment });
        const block = def.blocks[body.block];
        const label = block?.type === 'table' ? block.label.column : ((block as { x?: string } | undefined)?.x ?? '');
        // Only then whether the row is there, which says something of the figures too.
        const found =
            body.row === undefined
                ? undefined
                : await settled(await this.runs.place(who, def, run, { row: body.row, label }, values, ctx, how));
        if (found === 'row_not_found') {
            throw rowNotFound(body.block);
        }
        if (found === 'no_place' || (found && found.status !== 'ok')) {
            return refused(found === 'no_place' ? { status: 'error', code: DASHBOARD_RUN_CODES.queryFailed } : found);
        }
        const place = found?.place;
        const past = this.runs.pastLevels(who, def, run, values, ctx, how, place?.days);
        if (!recorded && readsBehind(run, body.metric).some((read) => past.has(run.reads.indexOf(read)))) {
            // Worked out from the table it would be today's figure, over today's rows, not the one shown.
            return refused({ status: 'error', code: DASHBOARD_RUN_CODES.queryFailed });
        }
        return { ...asked, metric, def, values, ctx, plan: run, past, place, query: written.query, settled, how };
    }

    /** What `read` answers, read once more by itself where the metric was saved again meanwhile. */
    private async steady<T extends { answer: { status: string } }>(of: Explainable, read: () => Promise<T>) {
        const first = await read();
        return seenAlone(of, first.answer === MOVED ? await read() : first);
    }

    private noMetric({ block, metric }: DashboardExplainBody) {
        const message = `The block "${block}" doesn't show "${metric}".`;
        return new DashboardError(message, 400, DASHBOARD_ROUTE_CODES.noMetric, { block, metric });
    }

    /**
     * `POST /dashboards/:id/explain`: how one figure of a block is worked
     * out, over all the block shows or in one of its rows, for whoever has
     * metrics and may open the dashboard.
     */
    async explain(
        who: string | DataReader,
        of: Explainable,
        body: DashboardExplainBody,
        signal?: AbortSignal,
        /** As `run`'s. */
        dated = false,
    ): Promise<DashboardExplainResponse> {
        // All its reads in the time of one run, and no longer than the panel is open.
        const how = { fresh: body.fresh ?? false, at: this.now(), signal };
        return this.steady(of, () => this.runs.within(how, (within) => this.explained(who, of, body, within, dated)));
    }

    /** The day the dashboard, as it was at `at`, moved to this version of a metric; undefined when it had never used another. */
    private async usedSince(
        id: string,
        { version: at, metric: used, zone }: { version: number; metric: UsedMetric | undefined; zone: string },
    ) {
        if (!used) {
            return undefined;
        }
        const { metric, version } = used.standing;
        // Someone may have saved it since it was read.
        const saves = (await this.ports.repo.metricVersions(id, metric, at)).map(({ savedAt, uses }) => ({
            savedAt,
            // Before the metric was made, its name was another's.
            uses: savedAt < used.madeAt ? null : uses,
        }));
        const before = saves.findIndex(({ uses }) => uses !== version);
        const moved = before > 0 && saves.slice(before).some(({ uses }) => uses !== null && uses !== version);
        return moved ? todayIn(zone, saves[before - 1]!.savedAt) : undefined;
    }

    private async explained(
        who: string | DataReader,
        of: Explainable,
        body: DashboardExplainBody,
        how: RunHow,
        dated: boolean,
    ): Promise<DashboardExplainResponse> {
        const asked = await this.explaining(who, of, body, how, dated);
        const { version, metric } = asked;
        const since = typeof of === 'string' ? await this.usedSince(of, asked) : undefined;
        // On a dashboard, which stays with its version: a metric's own page is of the one it names.
        const recounted = typeof of === 'string' ? metric?.recounted : undefined;
        const answered = (answer: DashboardExplainResponse['answer']): DashboardExplainResponse => ({
            schema: DASHBOARDS_SCHEMA,
            version,
            metric: metric
                ? {
                      ...explainedWords(metric.standing, metric.metric, metric.reads && answer.status !== 'no_access'),
                      ...(since ? { since } : {}),
                      ...(recounted && metric.reads && answer.status !== 'no_access'
                          ? {
                                recounted: {
                                    version: recounted.version,
                                    publishedAt: recounted.publishedAt,
                                    changedAt: recounted.changedAt,
                                    ...(recounted.changes ? { changes: recounted.changes } : {}),
                                    // As `newerOf`, but now: the page may have been read before either changed.
                                    ...(metric.archived
                                        ? { stays: true as const }
                                        : asked.mayChange()
                                          ? { canSwitch: true as const }
                                          : {}),
                                },
                            }
                          : {}),
                  }
                : null,
            answer,
            ...(typeof of === 'string' ? {} : { units: unitsOf(metric) }),
        });
        if ('notRun' in asked) {
            return answered(asked.notRun);
        }
        const { settled, metric: used, how: asOf, ...rest } = asked;
        const explaining = { ...rest, metric: body.metric, used };
        const answer = await explainFigure(this.runs, this.ports.specs, readerOf(who), explaining, asOf);
        return answered(await settled(answer));
    }

    /**
     * `POST /dashboards/:id/explain/rows`: the rows that figure is made of,
     * or one of the two a ratio divides, to whoever may read all of it.
     */
    async explainRows(
        who: string | DataReader,
        of: Explainable,
        body: DashboardExplainRowsBody,
        signal?: AbortSignal,
    ): Promise<DashboardExplainRowsResponse> {
        const how = { fresh: body.fresh ?? false, at: this.now(), signal };
        return this.steady(of, () => this.runs.within(how, (within) => this.explainedRows(who, of, body, within)));
    }

    private async explainedRows(
        who: string | DataReader,
        of: Explainable,
        body: DashboardExplainRowsBody,
        how: RunHow,
    ): Promise<DashboardExplainRowsResponse> {
        const asked = await this.explaining(who, of, body, how, true);
        const answered = (answer: DashboardExplainRowsResponse['answer']): DashboardExplainRowsResponse => ({
            schema: DASHBOARDS_SCHEMA,
            version: asked.version,
            answer,
        });
        if ('notRun' in asked) {
            return answered(asked.notRun);
        }
        const { def, values, ctx, plan, place, past, settled, how: asOf } = asked;
        const { parts } = asked.metric.metric;
        const read = readsBehind(plan, body.metric)[body.read ?? 0];
        if (!read) {
            throw this.noMetric(body);
        }
        if (past.has(plan.reads.indexOf(read))) {
            // The rows a level had then weren't kept: today's aren't those of the figure shown.
            return answered(await settled({ status: 'recorded' as const }));
        }
        const exact = place?.exact[plan.reads.indexOf(read)];
        const part = parts ? (body.read ? parts.denominator : parts.numerator) : asked.metric.metric;
        const shown = rowsShown(this.ports.views, readerOf(who), part);
        const behind = (more: BehindAsked, how: RunHow) =>
            this.runs.rowsBehind(who, def, read, values, ctx, how, { exact, lacking: body.lacking, ...more });
        const decided = async () => {
            const answer = await this.runs.within(asOf, (within) => behind(shown.decide, within), DECIDE_MS, outOfTime);
            // Not for someone who has left.
            return tookTooLong(answer) && !asOf.signal?.aborted ? undefined : answer;
        };
        // Rather the first rows in no order it names than none.
        const found = (Object.keys(shown.decide).length && (await decided())) || (await behind({}, asOf));
        const answer = await settled(found);
        if (answer.status !== 'ok') {
            return answered(answer);
        }
        return answered(explainedRows(this.ports.views, readerOf(who), part, answer.result, shown));
    }

    /**
     * `POST /dashboards/:id/explain/query`: the statement that figure, or one
     * of the two a ratio divides, is worked out by, to whoever may read all of it.
     */
    async explainQuery(
        who: string | DataReader,
        of: Explainable,
        body: DashboardExplainQueryBody,
        signal?: AbortSignal,
    ): Promise<DashboardExplainQueryResponse> {
        const how = { fresh: body.fresh ?? false, at: this.now(), signal };
        const read = async (within: RunHow): Promise<DashboardExplainQueryResponse> => {
            const asked = await this.explaining(who, of, body, within, true);
            const answered = (answer: DashboardExplainQueryResponse['answer']): DashboardExplainQueryResponse => ({
                schema: DASHBOARDS_SCHEMA,
                version: asked.version,
                answer,
            });
            if ('notRun' in asked) {
                return answered(asked.notRun);
            }
            const at = (body.read ?? 0) as 0 | 1;
            const { metric } = asked.metric;
            const { parts } = metric;
            if (at && !parts) {
                throw this.noMetric(body);
            }
            const { plan, past, settled, how: asOf } = asked;
            if (past.has(plan.reads.indexOf(readsBehind(plan, body.metric)[at]!))) {
                // A statement over its table would give today's figure, not the one shown.
                return answered(await settled({ status: 'recorded' as const }));
            }
            const part = parts ? (at ? parts.denominator : parts.numerator) : metric;
            const explaining = { ...asked, metric: body.metric };
            return answered(await settled(await explainedQuery(this.runs, explaining, part, at, readerOf(who), asOf)));
        };
        return this.steady(of, () => this.runs.within(how, read));
    }

    /**
     * `POST /dashboards/:id/detail`: a table row's nested table, its
     * `detail` query narrowed to the row's groups. The row is found by
     * its key in the block's own result, as the person reads it now.
     */
    async detail(
        who: string | DataReader,
        id: string,
        body: DashboardDetailBody,
        signal?: AbortSignal,
        /** As `run`'s. */
        dated = false,
    ): Promise<DashboardDetailResponse> {
        const { d, def, metrics, values, ctx, moment } = await this.runnable(who, id, body);
        const answer = await this.rowDetail(who, def, values, ctx, body, moment, metrics, signal);
        const found = metrics
            ? this.rowStillShown(
                  who,
                  def,
                  body.block,
                  answer,
                  await this.afterReads(who, d, this.readerOnly(who, d)),
                  dated,
              )
            : openedRow(answer, body.block);
        return { schema: DASHBOARDS_SCHEMA, version: d.version, answer: found };
    }

    /** A row's answer over metrics as `stillShown` gives a block's: those of its table count as well as its own. */
    private rowStillShown(
        who: string | DataReader,
        def: ReadDefinition,
        block: string,
        answer: BlockAnswer | 'row_not_found' | 'no_detail',
        after: MetricRuns | undefined,
        dated = false,
    ): BlockAnswer {
        const parts = [blockSource(def as DashboardDefinition, block)!.block, `${block}.detail`];
        const refused = parts.flatMap((part) => {
            const now = after?.get(part);
            return now && 'status' in now ? [now] : [];
        })[0];
        // Only then whether the row is there, which says something of the figures too.
        const own = refused ?? openedRow(answer, block);
        const found = parts.some((part) => after?.has(part)) ? this.toldTo(who, own) : own;
        return dated ? found : undated(found);
    }

    private async rowDetail(
        who: string | DataReader,
        def: ReadDefinition,
        values: ParamValues,
        ctx: ResolveContext,
        body: DashboardDetailBody,
        moment: Pick<RunHow, 'at' | 'now'>,
        metrics?: MetricRuns,
        signal?: AbortSignal,
    ) {
        const block = Object.hasOwn(def.blocks, body.block) ? def.blocks[body.block] : undefined;
        if (!block) {
            throw new DashboardError(
                `This dashboard has no block "${body.block}".`,
                400,
                DASHBOARD_ROUTE_CODES.unknownBlock,
                { block: body.block },
            );
        }
        const source = blockSource(def as DashboardDefinition, body.block);
        if (block.type !== 'table' || !block.detail || !source) {
            throw noDetail(body.block);
        }
        const [shown, opened] = [metrics?.get(source.block), metrics?.get(`${body.block}.detail`)];
        for (const run of [shown, opened]) {
            if (run && 'status' in run) {
                return run;
            }
        }
        const answer = await this.runs.detail(
            who,
            def,
            {
                table: { query: source.query, plan: shown as MetricRun | undefined },
                detail: { query: block.detail.query as SourceQuery, plan: opened as MetricRun | undefined },
                label: block.label.column,
            },
            body.row,
            values,
            ctx,
            { fresh: body.fresh ?? false, ...moment, signal },
        );
        return typeof answer === 'string' ? answer : untold(answer, block.title);
    }
}

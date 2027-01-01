/**
 * The dashboards routes' requests and answers (CB-452), for the
 * server, the web client and Socio Mobile. Every answer carries the
 * schema (`DASHBOARDS_SCHEMA`). Routes, under `/api`:
 *
 * - `GET /dashboards`: the dashboards the person sees (`DashboardListResponse`).
 * - `GET /dashboards/:id`: one, with the person's remembered state (`DashboardResponse`).
 *   Every answer has its checks in a form older clients read (`readerForm`):
 *   without `onFail`, a `share` or `fresh` as a `count`. An editor asks for them whole with
 *   `?form=edit` (`DASHBOARD_EDIT_FORM`), on its saves too. A reader needs no
 *   form: a check's result in a run carries every figure it draws.
 * - `POST /dashboards` (`createDashboardBody`), `PUT /dashboards/:id`
 *   (`updateDashboardBody`, `409 dashboards.conflict` with the current one
 *   when `baseVersion` is behind), `POST /dashboards/:id/publish`
 *   (`publishDashboardBody`, or no body),
 *   `POST /dashboards/:id/draft` and `POST /dashboards/:id/unshare` (`moveDashboardBody`),
 *   `POST /dashboards/:id/share` into a Space (`shareDashboardBody`),
 *   `GET /dashboards/:id/review` (`DashboardReview`: what to look at before publishing),
 *   `GET /dashboards/:id/audience` (`DashboardAudience`; `?space=<id>`: as if it were shared there;
 *   `?as=published`: as if it were published where it is),
 *   `DELETE /dashboards/:id`, `GET /dashboards/:id/versions`.
 * - `POST /dashboards/validate`: a definition's problems, with JSON paths.
 * - `POST /dashboards/preview` (`previewBlockBody`), with metrics: a definition of one block, run before it is saved (`UnsavedRunResponse`).
 * - `POST /dashboards/:id/run` (`dashboardRunBody`): each block's answer
 *   and the checks, every query run as the person asking (`?levels=dated`: `DASHBOARD_DATED_LEVELS`).
 * - `POST /dashboards/:id/detail` (`dashboardDetailBody`): a table row's folded detail (`?levels=dated` too).
 * - `POST /dashboards/:id/newer/figure` (`newerFigureBody`): what a figure of a block comes to counted the way its
 *   metric's newer version does (`NewerFigureResponse`), asked for when someone opens what is said about it.
 * - `PUT /dashboards/:id/state` (`dashboardStateBody`): the person's parameters and open rows.
 *
 * Seeing a dashboard never grants its data: a block whose source the
 * person can't read answers `no_access`, and the rest still run.
 */
import { z } from 'zod';

import type { SpecResult } from '../dataset-query/result.js';
import type { DateBucket, SpecProblem } from '../dataset-query/spec.js';
import type { WriteVia } from '../dataspace/write-via.js';
import type { NewerPart, UnrecordedMetric } from '../metrics/api.js';
import type { MoneyBasis } from '../metrics/definition.js';
import type { MetricUnit } from '../metrics/units.js';

import { dashboardName, DASHBOARD_LIMITS, DASHBOARDS_SCHEMA } from './definition.js';
import type { DashboardCheckResult } from './evaluate.js';
import type { ExplainedFigure } from './explain.js';
import { paramValues } from './params.js';
import type { CountChanges } from './recount.js';
import type { ParamValues } from './resolve.js';

/**
 * The query an editor adds to its reads and saves: the definition whole, as
 * stored. A save without it, to a dashboard whose checks differ in the
 * reader's form, is refused (`dashboards.reload_to_edit`): it would change them unseen.
 */
export const DASHBOARD_EDIT_FORM = 'form=edit';

/**
 * The query a client adds to a run, a row's detail and an explanation when it says which day a level's
 * figure is from, and why one is empty (`SpecRow.recorded`, `ExplainedRead.recorded`). Without it a
 * past figure isn't explained (`dashboards.query_failed`), and one of
 * another day than its period's last comes empty: a client that can't say so
 * would show it as the last day's. An older server leaves it alone.
 */
export const DASHBOARD_DATED_LEVELS = 'levels=dated';

/**
 * The `code` of every refusal a dashboards route answers, beside its
 * `error` text. Closed: a server answers no other, and both clients
 * compare these constants.
 */
export const DASHBOARD_ROUTE_CODES = {
    /** 404: the `dashboards` flag is off for the person: every route answers as absent. */
    flagsUnavailable: 'flags.unavailable',
    /** 404: no such dashboard, or one the person may not see (another's personal one, a draft not theirs). */
    notFound: 'dashboards.not_found',
    /** 403: the person sees it but may not do this (edit, publish, delete, create in that Space). */
    forbidden: 'dashboards.forbidden',
    /** 400: a body that isn't the route's shape. */
    badRequest: 'dashboards.bad_request',
    /** 400: a definition with problems; `problems` lists them with their JSON paths. */
    invalid: 'dashboards.invalid',
    /** 409: someone saved since `baseVersion`; `current` is the dashboard now. */
    conflict: 'dashboards.conflict',
    /**
     * 409: a check with `onFail: "block"` isn't passing, so the dashboard isn't
     * published, or a published one isn't changed; `checks` has those checks' results.
     */
    checksFailing: 'dashboards.checks_failing',
    /**
     * 409: a save from a client that wasn't sent the checks whole; the person reloads and edits again. Also a
     * publish that has to be reviewed first, from a client that didn't (`reviewFirst`): an older one's words for
     * this send the person to the web, or have them reload.
     */
    reloadToEdit: 'dashboards.reload_to_edit',
    /** 409: what the person reviewed isn't what would be published any more (`DashboardReview.review`): they look again. */
    reviewChanged: 'dashboards.review_changed',
    /** 409: what goes live couldn't be checked just now, so nothing did: the same request may pass in a moment. */
    checkAgain: 'dashboards.check_again',
    /** 409: sharing a dashboard that is in another Space; its owner unshares it first. */
    inAnotherSpace: 'dashboards.in_another_space',
    /** 413: a body over the definition's size limit. */
    tooLarge: 'dashboards.too_large',
    /** 400: a run or detail naming a block the definition doesn't have. */
    unknownBlock: 'dashboards.unknown_block',
    /** 400: a detail for a block that isn't a table with `detail`. */
    noDetail: 'dashboards.no_detail',
    /** 400: an explanation of a figure the block doesn't show. */
    noMetric: 'dashboards.no_metric',
    /** 404: a detail for a row the block's result doesn't have (any more). */
    rowNotFound: 'dashboards.row_not_found',
    /** 409: a question about an answer of a moment this server doesn't go back to (`drawnAt`); the person reloads. */
    drawnTooLongAgo: 'dashboards.drawn_too_long_ago',
} as const;
/** The `code` of a problem in a definition's check that has words of its own (`SpecProblem.code`). */
export const DASHBOARD_PROBLEM_CODES = {
    /** The definition needs more different queries checked than a check runs; `max` is the cap. */
    checkLimit: 'dashboards.check_limit',
} as const;
export type DashboardRouteCode = (typeof DASHBOARD_ROUTE_CODES)[keyof typeof DASHBOARD_ROUTE_CODES];

/**
 * The codes only an agent's or a socio's writes answer (step 14), never a
 * route's: the routes write as the person, so the apps don't word them.
 */
export const DASHBOARD_AGENT_CODES = {
    /**
     * 403: an agent or a socio changes drafts only (decision 9): a published
     * dashboard stays as it is; make a draft copy of it instead.
     */
    draftsOnly: 'dashboards.drafts_only',
    /**
     * 429: the person already has the most drafts agents and socios may
     * keep for them (`AGENT_DRAFT_LIMITS.dashboards`); delete or publish
     * some first. `max` names the limit.
     */
    draftLimit: 'dashboards.draft_limit',
    /** 400: a tool's arguments don't fit (both or neither of two alternatives given). */
    invalidArguments: 'dashboards.invalid_arguments',
    /** 400: a patch isn't a JSON Patch (RFC 6902). */
    invalidPatch: 'dashboards.invalid_patch',
    /** 400: a patch's operation can't be applied; `operation` is its position. */
    patchFailed: 'dashboards.patch_failed',
    /** 400: an answer is too large to preview, even without rows. */
    previewTooLarge: 'dashboards.preview_too_large',
} as const;

/**
 * The most drafts agents and socios may hold for one person at a time:
 * dashboards, and dataset views (the views they made plus the drafts they
 * wrote of existing ones). A person's own drafts have no limit.
 */
export const AGENT_DRAFT_LIMITS = { dashboards: 50, views: 50 } as const;
export type DashboardAgentCode = (typeof DASHBOARD_AGENT_CODES)[keyof typeof DASHBOARD_AGENT_CODES];

/** A refused request: `error` in the reader's words, `code` from `DASHBOARD_ROUTE_CODES`. */
export interface DashboardRefusal {
    error: string;
    code: DashboardRouteCode;
    problems?: SpecProblem[];
    /** With `dashboards.checks_failing`: the blocking checks that aren't passing, as the person asking read them. */
    checks?: DashboardCheckResult[];
    /** With `dashboards.reload_to_edit`, to a publish: it has to be reviewed first (`GET /dashboards/:id/review`). */
    reviewFirst?: true;
}

/**
 * The `code` a block's `error` answer carries. Closed: the server passes
 * a spec runner's code through only when it is listed here, and answers
 * `dashboards.query_failed` for any other (`blockErrorCode`).
 */
export const DASHBOARD_RUN_CODES = {
    /** A plugin data source: this server doesn't read them yet. */
    sourceUnavailable: 'dashboards.source_unavailable',
    /** Anything else that failed. */
    queryFailed: 'dashboards.query_failed',
    /** What it shows isn't there any more: someone who edits the dashboard picks something else. */
    figureGone: 'dashboards.figure_gone',
    /** What its amounts are in has changed since it was saved, so they would be read as something else. */
    figureChanged: 'dashboards.figure_changed',
    /** The query no longer fits its source (a field was removed or retyped since the save). */
    specProblems: 'dataspace.spec_problems',
    /** The source's table is gone. */
    tableMissing: 'dataspace.dataset_table_missing',
    /** The query took too long. */
    queryTimeout: 'dataspace.query_timeout',
    analyticsTimeout: 'dataspace.analytics_query_timeout',
    /** Analytical tables are busy or off: try again later. */
    analyticsBusy: 'dataspace.analytics_busy',
    analyticsOff: 'dataspace.analytics_off',
    /** Too many queries from this person just now: try again shortly. */
    rateLimited: 'dataspace.query_rate_limited',
    /** More rows than are read at once, and an order that only all of them together have: the first ones shown might not be. */
    tooManyToSort: 'dashboards.too_many_to_sort',
    /** The window holds more buckets than a chart draws. */
    tooManyBuckets: 'dataspace.spec_too_many_buckets',
} as const;
export type DashboardRunCode = (typeof DASHBOARD_RUN_CODES)[keyof typeof DASHBOARD_RUN_CODES];

const RUN_CODES = new Set<string>(Object.values(DASHBOARD_RUN_CODES));

/** A failure's code as a block answers it: listed codes as they are, any other `dashboards.query_failed`. */
export const blockErrorCode = (code: unknown): DashboardRunCode =>
    typeof code === 'string' && RUN_CODES.has(code) ? (code as DashboardRunCode) : DASHBOARD_RUN_CODES.queryFailed;

export const DASHBOARD_STATUSES = ['draft', 'published'] as const;
export type DashboardStatus = (typeof DASHBOARD_STATUSES)[number];

/** A dashboard as lists show it. */
export interface DashboardSummary {
    id: string;
    title: string;
    /** The Space it is in; null for a personal dashboard. */
    spaceId: string | null;
    ownerUserId: string;
    /**
     * `draft`: seen only by the person it was made for (its owner, or
     * `createdFor` when an agent made it) until they publish it.
     */
    status: DashboardStatus;
    /** The person an agent made the draft for, when it was. */
    createdFor?: string;
    /** The agent or socio its last save came through, when one did (the person is `updatedBy`). */
    updatedVia?: DashboardVia;
    /** Bumped by every save; an update names the version it started from. */
    version: number;
    updatedAt: number;
    /** What the person asking may do. */
    canEdit: boolean;
    canPublish: boolean;
    /** Set when the person may return it to draft (`POST /dashboards/:id/draft`). */
    canReturnToDraft?: true;
    /** Set when the person may take it out of its Space (`POST /dashboards/:id/unshare`). */
    canUnshare?: true;
    /** Set when it is the person's own, in no Space: they may share it to any Space they edit (`POST /dashboards/:id/share`). */
    canShare?: true;
    /** Set when they could change it, but it uses metrics and they don't have those: they can't edit, publish nor share it. */
    needsMetrics?: true;
}

/**
 * A row of a dashboard's layout as a list's preview draws it: each block's
 * type in order (`unsupported` for one this server doesn't know), and the
 * row's relative widths when its layout gives them. Never a block's query,
 * text or title.
 */
export interface DashboardOutlineRow {
    blocks: string[];
    widths?: number[];
}

/**
 * A dashboard as `GET /dashboards` lists it: the summary, with what its
 * definition says about it, read in the same query as the list (no
 * dashboard's definition is sent). Each field is left out when the
 * definition has nothing for it.
 */
export interface DashboardListItem extends DashboardSummary {
    /** The definition's description. */
    description?: string;
    /** The layout's rows, at most `DASHBOARD_LIMITS.rows` of at most `blocksPerRow` blocks. */
    outline?: DashboardOutlineRow[];
    /**
     * The datasets its sources read, by id, each once, at most
     * `DASHBOARD_LIMITS.sources`: only those the person reads. Only ids: a
     * client names them from its own list of datasets.
     */
    datasets?: string[];
}

export interface DashboardListResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    dashboards: DashboardListItem[];
}

/**
 * `GET /dashboards/over/:dataset`, for who can delete or move the dataset: what they
 * see that takes figures from it, by title and by label. Never that there is more they can't see.
 */
export interface DatasetUsesResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    dashboards: Array<Pick<DashboardListItem, 'id' | 'title' | 'status' | 'spaceId'>>;
    /** Absent without the `metrics` flag. */
    metrics?: Array<{ metric: string; label: string }>;
}

/** The person's remembered state: parameter values (`remember: "person"`) and each table's open rows. */
export interface DashboardState {
    params: ParamValues;
    open: Record<string, string[]>;
}

/** A number defined once for the workspace, as a dashboard uses it. */
export interface DashboardMetricInfo {
    version: number;
    label: string;
    meaning: string;
    /** Told only to who reads its data, as `archived` is. */
    unit?: MetricUnit;
    ownerUserId: string;
    /** Whether the person reads its data. Without that they get no figures, and nothing of how they are worked out. */
    reads: boolean;
    archived?: true;
    /** Its columns no longer say `unit`: no figures until its owner confirms a new version. */
    unitChanged?: true;
    /**
     * The newest version published since, for who may change the dashboard and reads that one's data; not of
     * one that is archived, which nothing may move to. `kept`: they chose not to be told of it (`keepVersionsBody`).
     */
    newer?: { version: number; kept?: true };
    /** Of a ratio, for its owner alone, whether or not they may change the dashboard: parts published anew since. */
    newerParts?: NewerPart[];
    /** What a ratio divides, and by what. Told only to who reads its data. */
    parts?: Array<Pick<DashboardMetricInfo, 'version' | 'label' | 'meaning' | 'ownerUserId'> & { metric: string }>;
}

/** The metrics a dashboard names, sent beside its definition and only to who has metrics. */
export interface DashboardMetricsInfo {
    /** By name; `gone` when the version it was saved over isn't there any more. */
    names: Record<string, DashboardMetricInfo | { version: number; gone: true }>;
    /** Each block that shows some, and which. */
    blocks: Record<string, string[]>;
    /** Of a block's, those only the rows it opens to show: its own answer says nothing of them. */
    details?: Record<string, string[]>;
    /** Those of them, and of the metrics its ratios divide, that aren't recorded each night any more: told their owner and admins. */
    unrecorded?: UnrecordedMetric[];
}

/** What a figure is, in its owner's sentence, and the owner's name where the workspace still knows them. */
export interface FigureMeaning {
    meaning: string;
    /** The kind of money it is, for an amount of money. */
    basis?: MoneyBasis;
    owner?: string;
    /**
     * The dashboard counts it as before: when another way to count it came out, and who published that, where the
     * workspace still knows them. Only to who reads the data of that version. No version is named. `changes`: what
     * it counts otherwise, without what says how it is worked out. `stays`: nobody can change the dashboard to it.
     */
    recounted?: { at: number; by?: string; changes?: CountChanges; stays?: true };
}

/**
 * What is to be said beside the figures of a dashboard with metrics, to everyone who sees them,
 * whether or not they have metrics. What a run can say of its own figures is in its answers.
 */
export interface DashboardNotes {
    /** The blocks that show metrics and have no dates to say: levels, as they are now. */
    dateless?: string[];
    /**
     * What the figures mean, by their block and the column it shows them in. Only of blocks whose figures the
     * person may read, and nothing else of them: neither their rows nor how they are worked out.
     */
    meanings?: Record<string, Record<string, FigureMeaning>>;
    /** `DashboardMetricsInfo.unrecorded`, to the same people, with the blocks whose own figures use each. */
    unrecorded?: Array<Omit<UnrecordedMetric, 'metric'> & { blocks: string[] }>;
}

export interface DashboardResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    /** The stored definition; read it with `readDashboardDefinition`. */
    dashboard: DashboardSummary & {
        definition: unknown;
        metrics?: DashboardMetricsInfo;
        /** Absent from a server from before it: `metrics` says it then, to who has them (`datelessBlocks`). */
        notes?: DashboardNotes;
        /**
         * The blocks whose query stands in for one over data the person couldn't read
         * when this was answered, and `<block>.detail` for a table whose rows alone open to
         * some. A run that has figures for one (`unlockedSince`) means that has changed: read it again.
         */
        locked?: string[];
        /**
         * What shows figures of data the person can't read as of this answer, also to who may change the
         * dashboard: blocks and rows as `locked` names them, and checks as `check.<name>`. What a client shows of
         * one is from before, or from a time in between when they could (`showsUnread`).
         */
        unread?: string[];
        /**
         * To who edits it (`DASHBOARD_EDIT_FORM`): `POST /dashboards/validate` takes this dashboard's id from
         * them, and then checks as a save over it does. An older server refuses the key.
         */
        checkedAsSaved?: true;
    };
    state: DashboardState | null;
}

/** Whether a run has figures for a block the dashboard was answered without: its own query isn't here to draw them by. */
export const unlockedSince = (
    { locked = [] }: Pick<DashboardResponse['dashboard'], 'locked'>,
    blocks: Readonly<Record<string, BlockAnswer>>,
): boolean => locked.some((name) => Object.hasOwn(blocks, name) && blocks[name]!.status === 'ok');

/** What a client shows figures of: a run's blocks and checks, the tables with rows opened, a figure explained, and metrics by themselves. */
export interface FiguresShown {
    blocks?: Readonly<Record<string, BlockAnswer>> | undefined;
    checks?: ReadonlyArray<Pick<DashboardCheckResult, 'name' | 'reasonCode'>> | undefined;
    rows?: ReadonlySet<string> | undefined;
    /** Of which block, or of what its rows open to: it is there though the block may show nothing just then. */
    explained?: { block: string; detail?: boolean | undefined } | undefined;
    /** By name: a review has their figures, of no block. */
    metrics?: readonly string[] | undefined;
}
/**
 * Whether any of it is of data the person can't read (`unread`; a server from before it names the blocks in
 * `locked`). By what shows, not by what was said before: data may be taken back, shared and taken back again.
 */
export const showsUnread = (
    { unread, locked = [], metrics: named }: Pick<DashboardResponse['dashboard'], 'locked' | 'unread' | 'metrics'>,
    { blocks = {}, checks = [], rows, explained, metrics = [] }: FiguresShown,
): boolean =>
    (unread ?? locked).some(
        (name) =>
            (Object.hasOwn(blocks, name) && blocks[name]!.status === 'ok') ||
            checks.some((check) => `check.${check.name}` === name && check.reasonCode !== 'no_access') ||
            !!rows?.has(name.replace(/\.detail$/, '')) ||
            (!!explained && name === (explained.detail ? `${explained.block}.detail` : explained.block)),
    ) ||
    metrics.some((metric) => {
        const is = named && Object.hasOwn(named.names, metric) ? named.names[metric]! : undefined;
        // One that is gone, such as a draft that was discarded, has no figure for anyone.
        return !!is && ('gone' in is || is.reads === false);
    });

export const createDashboardBody = z
    .object({
        /** A Space the person edits; absent or null for a personal dashboard. */
        spaceId: z.string().min(1).max(64).nullable().optional(),
        definition: z.unknown(),
    })
    .strict();
export type CreateDashboardBody = z.infer<typeof createDashboardBody>;

export const updateDashboardBody = z.object({ baseVersion: z.number().int().min(1), definition: z.unknown() }).strict();
export type UpdateDashboardBody = z.infer<typeof updateDashboardBody>;

/**
 * Publishing a draft: the version the person saw. One that is behind answers
 * `409 dashboards.conflict` with the dashboard now, and publishes nothing. Without
 * it, or with no body at all, the draft is published as it is saved now.
 */
export const publishDashboardBody = z.object({
    baseVersion: z.number().int().min(1).optional(),
    /** What the person looked at (`DashboardReview.review`): needed when drafts of metrics go live with it. */
    review: z.string().min(1).max(100).optional(),
});
export type PublishDashboardBody = z.infer<typeof publishDashboardBody>;

/** Returning a dashboard to draft, or unsharing it: the version the person saw. */
export const moveDashboardBody = z.object({ baseVersion: z.number().int().min(1) }).strict();
export type MoveDashboardBody = z.infer<typeof moveDashboardBody>;

/** Sharing a dashboard to a Space the person edits. */
export const shareDashboardBody = moveDashboardBody.extend({ spaceId: z.string().min(1).max(64) });
export type ShareDashboardBody = z.infer<typeof shareDashboardBody>;

/**
 * `GET /dashboards/:id/audience`, for someone who may change the dashboard: counts, never names.
 * - `?space=<id>`: as if its owner shared it to that Space, which they edit. A draft still counts only them.
 * - `?as=published`: for the person who may publish the draft, as if it were published where it is, in
 *   its Space or in none. A published one answers as it does without it.
 * The two together answer `400 dashboards.bad_request`.
 */
export interface DashboardAudience {
    schema: typeof DASHBOARDS_SCHEMA;
    /** The active people whose access lets them see it (now, or as asked), the person asking included. */
    people: number;
    /** Those of them other than the person asking who see it only as workspace admins, who see every Space. Left out when none does. */
    admins?: number;
    /**
     * Those of them other than the person asking who can't read at least one dataset the
     * definition lists as a source, whether or not a block still uses it: at most `people - 1`.
     * Left out, with `unknown`, when the person asking couldn't tell who reads all of that data.
     */
    withoutData?: number;
    /** Why `withoutData` is left out. */
    unknown?: DashboardReachUnknown;
}

/** A metric as someone about to publish a dashboard looks at it. */
export interface ReviewedPart {
    metric: string;
    version: number;
    label: string;
    meaning: string;
    ownerUserId: string;
    /** Another one whenever anything of it changes, how it is worked out too. It says nothing itself. */
    revision: string;
    /** Told to who reads its data. */
    unit?: MetricUnit;
    /** It goes live with the dashboard; everyone who can read its data may use it from then on. */
    draft?: true;
    /** Counted as it is now, over no dates. Told to who reads its data. */
    level?: true;
}

export interface ReviewedMetric extends ReviewedPart {
    /** What a ratio divides, and by what (`divides`): those of the two whose data the person reads. */
    parts?: Array<ReviewedPart & { divides?: true }>;
    /** The newest version published since: the dashboard stays on its own. */
    newer?: number;
    /** The save looked at, for its owner alone. */
    saved?: number;
    /** Of this very save, by itself: over the last days, or now. For who reads its data. */
    figure?: ReviewedFigure;
}

/** A metric's figure as someone about to publish it looks at it, or that it couldn't be worked out. */
export type ReviewedFigure =
    | (Pick<ExplainedFigure, 'empty' | 'missing' | 'amountsUnchecked' | 'range' | 'at'> & { value: number | null })
    | { failed: true };

/** `GET /dashboards/:id/review`: what the person who may publish a dashboard looks at first. */
export interface DashboardReview {
    schema: typeof DASHBOARDS_SCHEMA;
    version: number;
    /** Where it would be seen: that Space, or nobody else (null). */
    spaceId: string | null;
    /** Says what was looked at, for `publishDashboardBody`: the dashboard, its Space and its metrics, as they were. */
    review: string;
    /** The metrics it names; left out when it names none. */
    metrics?: ReviewedMetric[];
    /** Every check, run now as the person with the dashboard's own settings. */
    checks: DashboardCheckResult[];
    /** Those that have to pass before it is published, by name. */
    mustPass: string[];
    /** Who will see it once it is published. */
    audience: DashboardAudience;
    /** What else stops it now, as publishing would answer it. */
    problems?: SpecProblem[];
}

/**
 * Why nobody is told who else can read a dashboard's data: the person asking can't read some of
 * it (`no_access`), or some is in a socio's shared area, which is for admins and
 * whoever used the socio, and nobody can look that up (`shared_area`).
 */
export type DashboardReachUnknown = 'no_access' | 'shared_area';

/** What an audience says of the others' access to the data: how many lack some, or why that isn't said. */
export const reachOf = ({ withoutData, unknown }: DashboardAudience): number | DashboardReachUnknown =>
    withoutData ?? (unknown === 'shared_area' ? 'shared_area' : 'no_access');

/** `409 dashboards.conflict`: someone saved since `baseVersion`; the current one, to compare and choose. */
export interface DashboardConflict {
    error: string;
    code: typeof DASHBOARD_ROUTE_CODES.conflict;
    current: DashboardResponse['dashboard'];
}

/** `dashboard`: the one it would be saved over, whose metrics may be archived since, and whose checks aren't asked for dates while they stay as they are. */
export const validateDashboardBody = z
    .object({ definition: z.unknown(), dashboard: z.string().min(1).max(64).optional() })
    .strict();

/** `POST /dashboards/validate`; a refused save answers `dashboards.invalid` with the same `problems`. */
export interface DashboardValidation {
    ok: boolean;
    problems: SpecProblem[];
}

/**
 * The connected agent (its grant) or the socio a save came through, for
 * the person it acted for: shown as "through <agent>". The same type as
 * a view's `createdVia`.
 */
export type DashboardVia = WriteVia;

/** A draft published, a published dashboard returned to draft, one taken out of its Space, or one shared to a Space. */
export const DASHBOARD_EVENTS = ['published', 'returned_to_draft', 'unshared', 'shared'] as const;
export type DashboardEvent = (typeof DASHBOARD_EVENTS)[number];

export interface DashboardVersion {
    version: number;
    title: string;
    savedAt: number;
    savedBy: string;
    via?: DashboardVia;
    /** Set on a version made by something other than a save, whose definition is the one before it. */
    event?: DashboardEvent;
}
export interface DashboardVersionsResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    versions: DashboardVersion[];
}

export const dashboardRunBody = z
    .object({
        /** The viewer's choices; the remembered and default values fill the rest. */
        params: paramValues.optional(),
        /** Only these blocks (and the checks they need); all when absent. */
        blocks: z.array(dashboardName).min(1).max(DASHBOARD_LIMITS.blocks).optional(),
        /** Skip the cache. */
        fresh: z.boolean().optional(),
    })
    .strict();
export type DashboardRunBody = z.infer<typeof dashboardRunBody>;

/**
 * One block's answer:
 * - `ok`: its result (a block sharing another's query gets the same one).
 * - `no_access`: the person can't read `source` (the definition's
 *   source name); the block shows its title and says so.
 * - `error`: its query failed; `code` is one of `DASHBOARD_RUN_CODES`.
 * Blocks without a query (text, checks, status, notes) have no answer.
 */
export type BlockAnswer =
    | { status: 'ok'; result: SpecResult }
    | { status: 'no_access'; source: string }
    | {
          status: 'error';
          code: DashboardRunCode;
          message?: string;
          /** With `tooManyBuckets`, over a range the reader chose: the step that gives too many points (`tooManyLine`). */
          step?: DateBucket;
      };

export interface DashboardRunResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    /** The definition's version that ran, so a kept answer is always read with its own definition. */
    version: number;
    /** The values it ran with, after defaults and remembered state. */
    params: ParamValues;
    timeZone: string;
    /** The named windows this server runs (`NAMED_WINDOWS`), for a client newer than it; an older server doesn't say. */
    windows?: readonly string[];
    blocks: Record<string, BlockAnswer>;
    checks: DashboardCheckResult[];
    /** Those of its metrics that are still drafts, by name: their figures can change until they are published. */
    draftMetrics?: string[];
    at: number;
}

/** What a definition that isn't saved answers when it is run. */
export interface UnsavedRunResponse extends Omit<DashboardRunResponse, 'version' | 'windows'> {
    /** To who draws it and whose definition names metrics (a plugin's page, a block to add): that definition with them filled in. */
    definition?: unknown;
    /**
     * To a plugin's page: a row's detail may name the moment its table was read (`dashboardDetailBody.at`).
     * The page's own copy of these blocks can be newer than the server, and an older one refuses a field it doesn't know.
     */
    rowsAsRead?: true;
}

/**
 * When the answer someone asks about was worked out, as its run said (`DashboardRunResponse.at`):
 * what is relative to today in the dashboard is read as of then, while who may read what is always
 * checked now. The server refuses one from longer ago than `DRAWN_MS`, or that is still to come.
 */
export const drawnAt = z.number().int().positive();
export const DRAWN_MS = 7 * 86_400_000;

export const dashboardDetailBody = z
    .object({
        block: dashboardName,
        /** The opened row's key (`tableRowKey`), which the server finds in the block's result. */
        row: z.string().min(1).max(4_096),
        at: drawnAt.optional(),
        params: paramValues.optional(),
        fresh: z.boolean().optional(),
    })
    .strict();
export type DashboardDetailBody = z.infer<typeof dashboardDetailBody>;

export interface DashboardDetailResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    /** The definition's version that ran. */
    version: number;
    answer: BlockAnswer;
}

/**
 * By metric, the newer version a person was told of and doesn't move to now: they are told again of one after it.
 * `null` takes that back.
 */
export const keepVersionsBody = z
    .object({
        keep: z
            .record(dashboardName, z.number().int().min(1).nullable())
            .refine((o) => Object.keys(o).length <= 20, 'Too many metrics.'),
        /** The dashboard's version they looked at. Once it was saved since, the names may mean other metrics: nothing is kept. */
        version: z.number().int().min(1).optional(),
    })
    .strict();
export type KeepVersionsBody = z.infer<typeof keepVersionsBody>;

export const dashboardStateBody = z
    .object({
        params: paramValues.optional(),
        /** Each table block's open rows, by `tableRowKey`. */
        open: z
            .record(dashboardName, z.array(z.string().min(1).max(4_096)).max(200))
            .refine((o) => Object.keys(o).length <= DASHBOARD_LIMITS.blocks, 'Too many blocks.')
            .optional(),
    })
    .strict();
export type DashboardStateBody = z.infer<typeof dashboardStateBody>;

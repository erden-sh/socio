/**
 * `POST /api/data/specs/run` (CB-451, CB-452): a query spec checked for
 * the person asking, compiled to one statement and run as them, with its
 * answer shaped into a `SpecResult`. A transactional table's spec is
 * SQLite, run through `DataSpace.query`; an analytical table's is DuckDB,
 * run by the analytics process under its limits (`specAnalyticsQuery`),
 * with a stricter per-viewer rate of its own. People, and their socios
 * within their reach, read analytical tables only this way, through the
 * compiler: never with DuckDB SQL of their own (decision 5). Answers are kept briefly per dataset version, statement
 * and viewer (the embedded views' model, with the viewer in the key,
 * because `$me` and access differ per person), and runs that miss the
 * cache are limited per viewer.
 *
 * Every query that runs, or is answered from the cache, is reported to
 * `onQuery` with its timings and outcome but never its values or who
 * asked (only the kind of asker), for `data_query_runs` in Operations.
 */
import { DataError } from '@socio/foundation/dataspace/data-error';
import type { CellValue, DatasetDetail, QueryResult } from '@socio/shared/data-types';
import { bucketCuts, containsDay, type ClosedRange, type WindowBucket } from '@socio/shared/dataset-query/dates';
import type { FieldSetting } from '@socio/shared/dataset-query/kinds';
import type { SpecCell, SpecColumn, SpecResult, SpecRow, SpecRunBody } from '@socio/shared/dataset-query/result';
import type {
    EveryGroup,
    FigureMeasures,
    FilterValue,
    FirstGroups,
    FirstRows,
    SpecProblem,
} from '@socio/shared/dataset-query/spec';
import { rowidKey, rowKey, type KeyValue } from '@socio/shared/dataset-views/schema';
import { exactAmount } from '@socio/shared/metrics/rows-behind';
import type { DataQueryOutcome, DataQueryRun } from '@socio/shared/operations/operations-data-sources';
import { ianaTimeZone } from '@socio/shared/time-zone';

import type { Turn } from '../analytics/line.js';
import { readerOf, type DataReader, type PatientRead, type ReadCaps, type ScheduledReads } from '../contract.js';

import { checkSpec, parseSpec, specFields } from './check.js';
import {
    bucketPartial,
    compileSpec,
    exactProblems,
    tooManyBuckets,
    type CompiledSpec,
    type ExactGroup,
    type Plan,
} from './compile.js';
import { DUCKDB } from './duckdb.js';
import { ranStatement } from './statement.js';

/** What the runner reads, as the person asking. */
export interface SpecRunSources {
    /** The dataset and its tables, through the person's own read access (404 otherwise). */
    detailFor(userId: string, datasetId: string, options?: { counts?: boolean }): DatasetDetail;
    /** The dataset's version, for the cache: it changes with every write; through the same access. */
    datasetVersion(userId: string, datasetId: string): number | string;
    /** The table's field settings; none without it. */
    fieldSettings?(datasetId: string, table: string): FieldSetting[];
    /** The most rows a `specAnalyticsQuery` keeps. Without it, the statement asks for them all. */
    analyticsRowCap?(): number;
    /** The workspace's people, to sort and name person fields. */
    specPeople?(): ReadonlyArray<{ id: string; name: string }>;
    /**
     * Refuses (the data space's 404) a dataset a socio can't reach: neither
     * its scratch dataset nor one granted to it. Without it, socios read no
     * specs.
     */
    socioReach?(socio: Extract<DataReader, { kind: 'dot' }>, datasetId: string): void;
    /**
     * Refuses (the data space's 404) a dataset a plugin's page can't reach
     * for the person (step 15): neither a live binding its installed
     * manifest declares nor a dataset the person shared with it. Without
     * it, plugin pages read no specs.
     */
    pluginReach?(pluginId: string, userId: string, datasetId: string): void;
    /**
     * Audits a plugin page's query answered from the cache or a run
     * already going (step 15): every plugin read is on the record, as the
     * person's, through the plugin, whichever way it was answered.
     */
    auditPluginRead?(pluginId: string, userId: string, datasetId: string, detail: string): void;
    /**
     * The data space's read-only query, as the reader (a socio as itself,
     * audited as its own): authorizer, runner process, timeout, row and byte caps.
     */
    query(
        actor: DataReader,
        datasetId: string,
        sql: string,
        params: Array<string | number | null>,
        /** The row cap, when narrower than the data space's. */
        maxRows?: number,
        /** Stops the query (and its wait for a runner) once nobody wants its answer. */
        signal?: AbortSignal,
        /** The caps of a read the server makes for itself, instead of an answer's. */
        caps?: ReadCaps,
    ): Promise<QueryResult & { datasetId: string }>;
    /**
     * A compiled spec's DuckDB statement on an analytical table, as the
     * person (their read access), in the analytics process under its
     * memory, temp, time and row limits; a socio's (`who` a socio reader)
     * also within the socio's own reach, audited as its own. Only the
     * compiler's statements come here. Without it, specs on analytical
     * tables are refused.
     */
    specAnalyticsQuery?(
        who: string | Extract<DataReader, { kind: 'dot' }>,
        datasetId: string,
        sql: string,
        params: Array<string | number | null>,
        /** A plugin's page asking for the person (step 15), named in the audit. */
        plugin?: string,
        /** Socio's own, on a schedule: the audit entry that covers it. */
        scheduled?: ScheduledReads,
        /** Its place in the engine's line. */
        turn?: Turn,
        /** As `query`'s. */
        caps?: ReadCaps,
    ): Promise<QueryResult & { datasetId: string }>;
}

/** One source query, for Operations (`data_query_runs`): a dataset's table. */
export type SpecQueryTiming = DataQueryRun & {
    sourceKind: 'dataset';
    bytes: number;
    outcome: Exclude<DataQueryOutcome, 'shape'>;
};

export interface SpecRunOptions {
    /** How long an answer is reused for the same dataset version, statement and viewer. */
    cacheTtlMs?: number;
    /** Runs a minute per viewer that miss the cache. */
    perMinute?: number;
    /** Of those, runs a minute per viewer on analytical tables (DuckDB); 30 by default. */
    analyticalPerMinute?: number;
    /** Of a dashboard's runs a minute per viewer (they have a budget of their own); 600 by default. */
    dashboardPerMinute?: number;
    maxEntries?: number;
    maxBytes?: number;
    now?: () => number;
    /** The per-person rate, shared with other surfaces (`sharedQueryBudget`); its own when absent. */
    budget?: QueryBudget;
    /** Each query, run or cached: a later change records them. */
    onQuery?: (timing: SpecQueryTiming) => void;
    /** Whether a filtered list `picksFirst`, whatever the table's size: for tests. */
    picksFirst?: boolean;
}

/** A spec that didn't check: every problem, with its path. */
/** What `EveryGroup` may read: its groups, and with two groupings each one's totals and the whole's. */
const capsOf = ({ most }: EveryGroup): ReadCaps => ({ maxRows: 3 * most + 1, maxBytes: 8 * 1024 * 1024 });

export interface SpecRunRefusal {
    ok: false;
    problems: SpecProblem[];
}

interface Entry {
    at: number;
    bytes: number;
    result: Omit<SpecResult, 'cached'>;
}

/** `{ "$param": name }` tokens replaced by the dashboard's values. */
export function withParams(spec: unknown, params: Record<string, FilterValue> | undefined): unknown {
    const isParam = (v: unknown): v is { $param: string } =>
        !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && '$param' in v;
    const walk = (v: unknown, depth: number): unknown => {
        if (depth > 40 || !v || typeof v !== 'object') {
            return v;
        }
        if (isParam(v)) {
            return params && Object.hasOwn(params, v.$param) ? params[v.$param] : v;
        }
        if (Array.isArray(v)) {
            return v.flatMap((item) => {
                const out = walk(item, depth + 1);
                // A list parameter inside a list (`is_any_of: [{ $param }]`) is its items.
                return isParam(item) && Array.isArray(out) ? out : [out];
            });
        }
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, depth + 1)]));
    };
    return params ? walk(spec, 0) : spec;
}

/**
 * A dataset and its tables as the reader may read them: through the
 * person's own read access, and for a socio also its own reach (its
 * scratch dataset or a grant), with every table of the dataset, analytical
 * ones too (CB-652); for a plugin's page also the plugin's reach (a
 * declared binding or the person's grant). Throws the data space's 404
 * otherwise, the same as for a dataset that doesn't exist.
 */
export function readerDetail(
    sources: Pick<SpecRunSources, 'detailFor' | 'socioReach' | 'pluginReach'>,
    reader: DataReader,
    datasetId: string,
    /** Row counts scan every table: only a reader that shows them asks. */
    counts = false,
): DatasetDetail {
    if (reader.kind !== 'dot') {
        if (reader.plugin !== undefined) {
            if (!sources.pluginReach) {
                throw new DataError('Dataset not found.', 404, 'dataspace.dataset_not_found');
            }
            sources.pluginReach(reader.plugin, reader.userId, datasetId);
        }
        return sources.detailFor(reader.userId, datasetId, { counts });
    }
    if (!sources.socioReach) {
        throw new DataError('Dataset not found.', 404, 'dataspace.dataset_not_found');
    }
    sources.socioReach(reader, datasetId);
    return sources.detailFor(reader.userId, datasetId, { counts });
}

/**
 * The data space's one runner, shared by `POST /api/data/specs/run` and
 * the features that run specs of their own (dashboards, `DataSpecs.run`),
 * so a person has one cache and one rate whichever surface asks.
 */
const runners = new WeakMap<SpecRunSources, SpecRunner>();
export function sharedSpecRunner(sources: SpecRunSources): SpecRunner {
    let runner = runners.get(sources);
    if (!runner) {
        runner = new SpecRunner(sources, { budget: sharedQueryBudget(sources) });
        runners.set(sources, runner);
    }
    return runner;
}

/**
 * One person's queries a minute that reach the database, across every
 * surface that spends them: spec runs, view reads (rows, indexes, lookups,
 * export pages) and view totals. A cache hit costs nothing.
 */
export class QueryBudget {
    private rate = new Map<string, number[]>();
    private analyticalRate = new Map<string, number[]>();
    private dashboardRate = new Map<string, number[]>();
    private scheduledRate = new Map<string, number[]>();
    constructor(
        readonly perMinute = 120,
        readonly analyticalPerMinute = 30,
        /**
         * A dashboard run asks one query per block and check, so its live
         * queries have a minute of their own: a few parameter changes on a
         * big dashboard can't spend what views, plugin pages and agents
         * need. On analytical tables (DuckDB) a person's dashboards spend
         * this one too: what keeps them from holding up everything else is
         * the engine's line (`../analytics/line.ts`), where a person's views
         * come before their dashboards and people take turns.
         */
        readonly dashboardPerMinute = 600,
        /**
         * Socio's own scheduled reads, the whole workspace's together: they
         * never spend a person's minute, and can't crowd out what people ask.
         */
        readonly scheduledPerMinute = 120,
        /** Of those, on analytical tables. */
        readonly scheduledAnalyticalPerMinute = 10,
    ) {}
    /** Each spends one of `userId`'s queries this minute, or throws the 429; what it returns gives that one back. */
    chargeScheduled(analytical: boolean, now: number = Date.now()) {
        const spent = [this.limit(this.scheduledRate, this.scheduledPerMinute, 'all', now)];
        if (analytical) {
            spent.push(this.limit(this.scheduledRate, this.scheduledAnalyticalPerMinute, 'analytical', now));
        }
        return () => spent.forEach((giveBack) => giveBack());
    }
    /** How long until a scheduled query of either kind has room again (ms); 0 when it has some. */
    scheduledRoomIn(now: number = Date.now()) {
        const wait = (who: string, max: number) => {
            const recent = (this.scheduledRate.get(who) ?? []).filter((at) => at > now - 60_000);
            return recent.length < max ? 0 : recent[recent.length - max]! + 60_000 - now;
        };
        return Math.max(wait('all', this.scheduledPerMinute), wait('analytical', this.scheduledAnalyticalPerMinute));
    }
    chargeDashboard(userId: string, now: number = Date.now()) {
        return this.limit(this.dashboardRate, this.dashboardPerMinute, userId, now);
    }
    charge(userId: string, now: number = Date.now()) {
        return this.limit(this.rate, this.perMinute, userId, now);
    }
    chargeAnalytical(userId: string, now: number = Date.now()) {
        return this.limit(this.analyticalRate, this.analyticalPerMinute, userId, now);
    }
    private limit(rate: Map<string, number[]>, max: number, viewer: string, now: number) {
        const recent = (rate.get(viewer) ?? []).filter((at) => at > now - 60_000);
        if (recent.length >= max) {
            rate.set(viewer, recent);
            throw new DataError(
                `Too many queries: at most ${max} a minute. Wait a minute, or refresh less often.`,
                429,
                'dataspace.query_rate_limited',
                { max },
            );
        }
        recent.push(now);
        rate.set(viewer, recent);
        return () => {
            const spent = rate.get(viewer) ?? [];
            const at = spent.lastIndexOf(now);
            if (at >= 0) {
                spent.splice(at, 1);
            }
        };
    }
}

const budgets = new WeakMap<object, QueryBudget>();
/** The one budget of a data space's surfaces (keyed by the space). */
export function sharedQueryBudget(space: object): QueryBudget {
    let budget = budgets.get(space);
    if (!budget) {
        budget = new QueryBudget();
        budgets.set(space, budget);
    }
    return budget;
}

/** How long a query nobody waits for goes on in the analytics process. */
const ABANDONED_MS = 2_000;

/** A query being run, shared by whoever asks for it meanwhile. */
interface Shared {
    run: Promise<Entry>;
    abort: AbortController;
    waiters: number;
    /** Stops it, since everyone left; whoever joins calls that off. */
    stopping?: NodeJS.Timeout;
    /** The analytics process has it. */
    begun: boolean;
    /** It waits in the engine's line, or did. */
    queued: boolean;
    /** Who to tell when it does: every dashboard that asked for it. */
    onWait: Array<() => void>;
    /** Takes it off the list: whoever asks from now on starts another. */
    forget(): void;
}

/** Why a caller's read stopped: the reason it gave, or that it was abandoned. */
const stopped = ({ reason }: AbortSignal) =>
    reason instanceof DataError
        ? reason
        : new DataError('The request was canceled, so its query was stopped.', 409, 'dataspace.query_canceled');

export class SpecRunner {
    private cache = new Map<string, Entry>();
    /** Counts the scheduled runs, so no two are taken for the same. */
    private scheduledRuns = 0;
    private running = new Map<string, Shared>();
    private budget: QueryBudget;
    private bytes = 0;
    private ttl: number;
    private maxEntries: number;
    private maxBytes: number;
    private now: () => number;

    constructor(
        private sources: SpecRunSources,
        private options: SpecRunOptions = {},
    ) {
        this.ttl = options.cacheTtlMs ?? 15_000;
        this.budget =
            options.budget ??
            new QueryBudget(
                options.perMinute ?? 120,
                options.analyticalPerMinute ?? 30,
                options.dashboardPerMinute ?? 600,
            );
        this.maxEntries = options.maxEntries ?? 200;
        this.maxBytes = options.maxBytes ?? 16 * 1024 * 1024;
        this.now = options.now ?? Date.now;
    }

    /** Where each query's timings go (Operations), when the routes that record them are built. */
    reportTo(onQuery: NonNullable<SpecRunOptions['onQuery']>) {
        this.options.onQuery = onQuery;
    }

    /**
     * The answer, or the spec's problems. Throws the data space's errors (404, 429, 504 …).
     * `who`: a person's id, or a reader. A connected agent's or a socio's
     * run is recorded as the `agent` surface (a socio's with the `socio`
     * asker), never with who asked. A scheduled reader's shares no answer
     * with the person's own, and isn't kept for anyone.
     */
    async run(
        who: string | DataReader,
        body: SpecRunBody,
        surface: SpecQueryTiming['surface'] = 'view',
        asker: SpecQueryTiming['asker'] = 'person',
        /** The time relative dates resolve at, when a caller fixed it (a dataset view's paged read, CB-451). */
        at?: number,
        /** Only the rows of one group (`CompileInput.exact`): a dashboard table row's detail. */
        exact?: ReadonlyArray<ExactGroup>,
        /** The caller's request: when it is abandoned, a query nobody else shares stops. */
        signal?: AbortSignal,
        /** What the caller says of a metric's measures. */
        figure?: FigureMeasures,
        /** One of many a person asked for by opening a dashboard. */
        patient?: PatientRead,
        /** Only the first groups (`CompileInput.first`), or every one of them, for the server to choose from; or the first rows. */
        groups?: FirstGroups | EveryGroup | FirstRows,
    ): Promise<SpecResult | SpecRunRefusal> {
        if (signal?.aborted) {
            throw stopped(signal);
        }
        const first = groups && 'rows' in groups ? groups : undefined;
        const caps = groups && 'most' in groups ? capsOf(groups) : undefined;
        const started = this.now();
        const reader = readerOf(who);
        const { userId } = reader;
        if (reader.kind === 'dot') {
            surface = 'agent';
            asker = 'socio';
        } else if (reader.plugin !== undefined) {
            surface = 'plugin_page';
            asker = 'plugin';
        } else if (reader.agent) {
            surface = 'agent';
        }
        const input = withParams(body.spec, body.params);
        const { spec, problems } = parseSpec(input);
        if (!spec) {
            return { ok: false, problems };
        }
        const source = spec.source;
        if (!('dataset' in source)) {
            return {
                ok: false,
                problems: [
                    { path: '$.source', message: 'Plugin data sources aren’t available yet; use a dataset table.' },
                ],
            };
        }
        const detail = readerDetail(this.sources, reader, source.dataset);
        const table = detail.tables.find((t) => t.name === source.table);
        if (!table) {
            return {
                ok: false,
                problems: [
                    {
                        path: '$.source.table',
                        message: `Dataset "${detail.dataset.name}" has no table "${source.table.slice(0, 80)}".`,
                    },
                ],
            };
        }
        const settings = this.sources.fieldSettings?.(source.dataset, source.table);
        const check = checkSpec(input, { table, settings });
        if (!check.ok || !check.spec) {
            return { ok: false, problems: check.problems };
        }
        const engine = check.engine ?? 'sqlite';
        const analyticsQuery = this.sources.specAnalyticsQuery?.bind(this.sources);
        if (engine === 'duckdb' && !analyticsQuery) {
            return {
                ok: false,
                problems: [
                    {
                        path: '$.source.table',
                        message: `"${table.name}" is an analytical table, and analytical tables aren’t available here.`,
                    },
                ],
            };
        }
        const timeZone =
            (check.spec.timeZone && ianaTimeZone(check.spec.timeZone)) ||
            (body.timeZone && ianaTimeZone(body.timeZone)) ||
            'UTC';
        const fields = specFields(table.columns, settings);
        const narrowing = exact?.length
            ? [
                  ...exactProblems(exact, fields),
                  // A segment's rules read this table's fields: each is checked as a filter of it.
                  ...exact.flatMap((group) =>
                      'segment' in group
                          ? group.segment.rules.flatMap(
                                (r) => checkSpec({ source: spec.source, filter: r.when }, { table, settings }).problems,
                            )
                          : [],
                  ),
              ]
            : [];
        if (narrowing.length) {
            return { ok: false, problems: narrowing };
        }
        const people = this.sources.specPeople?.() ?? [];
        const rowCap = this.sources.analyticsRowCap?.();
        const compiled = compileSpec({
            spec: check.spec,
            fields,
            ...(exact?.length ? { exact } : {}),
            ...(figure ? { figure } : {}),
            ...(first ? { first } : {}),
            ...(groups && 'listed' in groups ? { listed: groups.listed } : {}),
            table: { name: table.name, columns: table.columns },
            timeZone,
            now: at ?? started,
            me: userId,
            people,
            ...(engine === 'duckdb' ? { dialect: DUCKDB } : {}),
            // A read with caps of its own may keep more.
            ...(engine === 'duckdb' && rowCap !== undefined && !caps
                ? {
                      kept: {
                          ...{ rows: rowCap, of: table.rowCount, files: table.analytical?.parts },
                          ...(this.options.picksFirst === undefined ? {} : { picks: this.options.picksFirst }),
                      },
                  }
                : {}),
        });
        if (compiled.steps) {
            patient?.onStatement?.(ranStatement(engine, compiled.steps, compiled.params));
        }
        const version = this.sources.datasetVersion(userId, source.dataset);
        // The plan too: names, labels and windows shape the answer, and the statement doesn't hold them.
        const scheduled = reader.kind === 'user' && reader.scheduled;
        const key = JSON.stringify([
            source.dataset,
            version,
            // A scheduled run is shared with nobody: each read is checked against its own audit entry.
            scheduled ? { scheduled: this.scheduledRuns++ } : userId,
            compiled.sql,
            compiled.params,
            compiled.plan,
            // The same statement as an answer's, which may be cut short where this one isn't.
            ...(caps ? [caps] : []),
        ]);
        const timing = (
            entry: { readMs: number; rows: number; bytes: number; truncated: boolean },
            cached: boolean,
            outcome: SpecQueryTiming['outcome'] = 'ok',
            errorCode?: string,
        ) =>
            this.options.onQuery?.({
                startedAt: started,
                sourceKind: 'dataset',
                sourceRef: `${source.dataset}/${table.name}`,
                surface,
                asker,
                engine,
                readMs: entry.readMs,
                totalMs: Math.max(0, this.now() - started),
                rows: entry.rows,
                bytes: entry.bytes,
                outcome,
                ...(errorCode ? { errorCode } : {}),
                cached,
                truncated: entry.truncated,
            });
        const plugin = reader.kind === 'user' ? reader.plugin : undefined;
        /** A reused answer, audited when a plugin's page asked (step 15). */
        const reused = (result: Entry['result'], how: string) => {
            if (plugin !== undefined) {
                this.sources.auditPluginRead?.(
                    plugin,
                    userId,
                    source.dataset,
                    `${how}: ${result.rows.length} row(s)${result.truncated ? ', truncated' : ''}`,
                );
            }
            return { ...result, cached: true };
        };
        const hit = this.cache.get(key);
        if (hit && !body.fresh && started - hit.at < this.ttl) {
            timing(
                { readMs: 0, rows: hit.result.rows.length, bytes: hit.bytes, truncated: hit.result.truncated },
                true,
            );
            return reused(hit.result, 'cached spec');
        }
        // A person's dashboard alone: an agent, a socio or a plugin's page has another surface.
        const waits = surface === 'dashboard' && !scheduled ? patient : undefined;
        const byAgent = asker === 'socio' || (reader.kind === 'user' && reader.agent);
        // Each kind has a place of its own in the engine's line: one joins another's read only once it has begun.
        const placeOf = (kind: string) => `${kind} ${key}`;
        const place = placeOf(engine !== 'duckdb' ? '' : byAgent ? 'agent' : waits ? 'dashboard' : 'person');
        const pending =
            this.running.get(place) ??
            ['person', 'dashboard', 'agent'].map((kind) => this.running.get(placeOf(kind))).find((one) => one?.begun);
        if (pending) {
            if (waits?.onWait) {
                if (pending.queued) {
                    waits.onWait();
                } else {
                    pending.onWait.push(waits.onWait);
                }
            }
            const entry = await this.join(pending, signal);
            timing(
                { readMs: 0, rows: entry.result.rows.length, bytes: entry.bytes, truncated: entry.result.truncated },
                true,
            );
            return reused(entry.result, 'shared spec run');
        }
        const spent = scheduled
            ? [this.budget.chargeScheduled(engine === 'duckdb', started)]
            : [
                  surface === 'dashboard'
                      ? this.budget.chargeDashboard(userId, started)
                      : this.budget.charge(userId, started),
              ];
        if (engine === 'duckdb' && !scheduled && !waits) {
            spent.push(this.budget.chargeAnalytical(userId, started));
        }
        // One query, shared by whoever asks for it meanwhile: it stops when every one of them has gone.
        const abort = new AbortController();
        const shared: Shared = {
            run: undefined!,
            abort,
            waiters: 0,
            begun: false,
            queued: false,
            onWait: waits?.onWait ? [waits.onWait] : [],
            forget: () => {
                if (this.running.get(place) === shared) {
                    this.running.delete(place);
                }
            },
        };
        const turn: Turn = {
            ...(scheduled
                ? { of: 'schedule', asks: 'schedule' }
                : byAgent
                  ? { of: `agents of ${userId}`, asks: 'agent' }
                  : { of: userId, asks: 'person' }),
            signal: abort.signal,
            onStart: () => {
                shared.begun = true;
            },
            onWait: () => {
                shared.queued = true;
                shared.onWait.forEach((tell) => tell());
            },
            ...(waits ? { patient: true } : {}),
        };
        const read =
            engine === 'duckdb'
                ? analyticsQuery!(
                      reader.kind === 'dot' ? reader : userId,
                      source.dataset,
                      compiled.sql,
                      compiled.params,
                      plugin,
                      scheduled || undefined,
                      turn,
                      caps,
                  )
                : this.sources.query(
                      reader.kind === 'dot'
                          ? reader
                          : {
                                kind: 'user',
                                userId,
                                ...(plugin !== undefined ? { plugin } : {}),
                                ...(scheduled ? { scheduled } : {}),
                            },
                      source.dataset,
                      compiled.sql,
                      compiled.params,
                      undefined,
                      abort.signal,
                      caps,
                  );
        shared.run = read
            .then((raw): Entry => {
                const result = shapeResult(compiled, raw, people, this.now());
                const entry: Entry = { at: this.now(), bytes: JSON.stringify(raw.rows).length, result };
                if (!scheduled) {
                    this.store(key, entry);
                }
                timing({ readMs: raw.ms, rows: raw.rows.length, bytes: entry.bytes, truncated: raw.truncated }, false);
                return entry;
            })
            .catch((error: unknown) => {
                if (engine === 'duckdb' && !shared.begun) {
                    // The engine never saw it, so it costs nothing.
                    spent.forEach((giveBack) => giveBack());
                }
                if (error instanceof DataError && error.code === 'dataspace.query_canceled') {
                    // Nobody waited for it: no failure to look into.
                    throw error;
                }
                const status = error instanceof DataError ? error.status : 500;
                const outcome: SpecQueryTiming['outcome'] =
                    status === 504
                        ? 'timeout'
                        : status === 413
                          ? 'too_large'
                          : status === 403 || status === 404
                            ? 'no_access'
                            : 'error';
                const code = error instanceof DataError && error.code ? error.code : String(status);
                timing({ readMs: 0, rows: 0, bytes: 0, truncated: false }, false, outcome, code);
                throw error;
            })
            .finally(shared.forget);
        this.running.set(place, shared);
        const entry = await this.join(shared, signal);
        return { ...entry.result, cached: false };
    }

    /**
     * Nobody waits for a run any more: it stops. One the analytics process has
     * goes on for `ABANDONED_MS`, for whoever reloads the page or refreshes it
     * again to join. When it was the asker's time that ran out it is left to
     * finish, since they are still there: asked again, it is ready. One they go
     * on without (`outOfTime`) stops at once: what they ask next needs its place.
     */
    private abandon(shared: Shared, reason: DataError) {
        const stop = () => {
            shared.abort.abort(reason);
            shared.forget();
        };
        if (!shared.begun || reason.code === 'dataspace.query_timeout') {
            stop();
        } else if (reason.code !== 'dataspace.analytics_busy') {
            shared.stopping = setTimeout(stop, ABANDONED_MS).unref();
        }
    }

    /** Waits for a shared run; a caller that is abandoned leaves it, and the last one to leave stops it. */
    private join(shared: Shared, signal?: AbortSignal) {
        shared.waiters++;
        clearTimeout(shared.stopping);
        if (!signal) {
            return shared.run;
        }
        return new Promise<Entry>((resolve, reject) => {
            const leave = () => {
                const reason = stopped(signal);
                if (--shared.waiters <= 0) {
                    this.abandon(shared, reason);
                }
                reject(reason);
            };
            if (signal.aborted) {
                leave();
                return;
            }
            signal.addEventListener('abort', leave, { once: true });
            shared.run.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
        });
    }

    private store(key: string, entry: Entry) {
        const old = this.cache.get(key);
        if (old) {
            this.bytes -= old.bytes;
            this.cache.delete(key);
        }
        if (entry.bytes > this.maxBytes) {
            return;
        }
        this.cache.set(key, entry);
        this.bytes += entry.bytes;
        const cutoff = this.now() - this.ttl;
        for (const [k, e] of this.cache) {
            if (this.cache.size <= this.maxEntries && this.bytes <= this.maxBytes && e.at >= cutoff) {
                break;
            }
            // Oldest first (insertion order): expired, or over the caps.
            this.cache.delete(k);
            this.bytes -= e.bytes;
        }
    }
}

/** Integer text outside SQLite's 64-bit integers. */
function beyondInt64(text: string) {
    return (
        /^-?\d+$/.test(text) &&
        (BigInt(text) > 9_223_372_036_854_775_807n || BigInt(text) < -9_223_372_036_854_775_808n)
    );
}

const scalar = (v: CellValue | undefined): SpecCell =>
    v === undefined || v === null ? null : typeof v === 'object' ? null : v;

/**
 * The columns a plan's answer has, in order, before any row is read:
 * what `shapeResult` answers, and what a dashboard's blocks may name
 * (`validateSpec`'s `columns`).
 */
export function planColumns(plan: Plan): SpecColumn[] {
    if (plan.mode === 'rows') {
        return [
            ...plan.fields.map((f) => ({
                name: f.name,
                kind: f.kind,
                role: 'field' as const,
                field: f.name,
                ...(f.currency ? { currency: f.currency } : {}),
                ...(f.minorUnits ? { minorUnits: true } : {}),
                ...(f.options ? { options: f.options } : {}),
            })),
            ...plan.groups
                .filter((g) => g.name !== g.field)
                .map((g) => ({
                    name: g.name,
                    kind: g.kind,
                    role: (g.labels ? 'segment' : 'group') as SpecColumn['role'],
                    ...(g.field ? { field: g.field } : {}),
                    ...(g.currency ? { currency: g.currency } : {}),
                    ...(g.minorUnits ? { minorUnits: true } : {}),
                    ...(g.options ? { options: g.options } : {}),
                })),
        ];
    }
    const timeName = plan.timeName ?? 'time';
    const labels = plan.windows.map((w) => w.label);
    const suffix = (name: string, w: number) => (plan.comparison ? `${name}:${labels[w]}` : name);
    const columns: SpecColumn[] = [];
    if (plan.comparison && plan.bucket) {
        columns.push({ name: 'period', kind: 'number', role: 'period' });
    }
    for (const g of plan.groups) {
        columns.push({
            name: g.name,
            kind: g.kind,
            role: g.labels ? 'segment' : 'group',
            ...(g.field ? { field: g.field } : {}),
            ...(g.currency ? { currency: g.currency } : {}),
            ...(g.minorUnits ? { minorUnits: true } : {}),
            ...(g.options ? { options: g.options } : {}),
        });
    }
    plan.windows.forEach((w, j) => {
        if (!plan.comparison && j > 0) {
            return;
        }
        const partial = plan.comparison && w.range ? { partial: containsDay(w.range, plan.today) } : {};
        const windowed = plan.comparison ? { window: w.label } : {};
        if (plan.bucket) {
            columns.push({
                name: suffix(timeName, j),
                kind: 'date',
                role: 'time',
                field: timeName,
                ...windowed,
                ...partial,
            });
        }
        for (const m of plan.measures) {
            columns.push({
                name: suffix(m.name, j),
                kind: m.kind,
                role: 'measure',
                measure: m.name,
                ...(m.field ? { field: m.field } : {}),
                ...(m.currency ? { currency: m.currency } : {}),
                ...(m.minorUnits ? { minorUnits: true } : {}),
                ...windowed,
                ...partial,
            });
        }
    });
    return columns;
}

/** The statement's rows as a `SpecResult`: the compiler's plan names what each column holds. */
export function shapeResult(
    compiled: CompiledSpec,
    raw: QueryResult,
    people: ReadonlyArray<{ id: string; name: string }>,
    at: number,
): Omit<SpecResult, 'cached'> {
    const plan = compiled.plan;
    const index = new Map(raw.columns.map((c, i) => [c, i]));
    const measured = new Set(plan.measureColumns);
    const get = (row: CellValue[], column: string) => {
        const i = index.get(column);
        const value = i === undefined ? null : scalar(row[i]);
        // DuckDB keeps integer measures exact past BIGINT (HUGEINT), where
        // SQLite has turned to REAL: a number there too. Within BIGINT,
        // both answer exact text past 2^53.
        return plan.engine === 'duckdb' &&
            typeof value === 'string' &&
            (measured.has(column) || /^c_x\d/.test(column)) &&
            beyondInt64(value)
            ? Number(value)
            : value;
    };
    const windowInfo = (w: { label: string; range: ClosedRange | null }) =>
        w.range
            ? { label: w.label, from: w.range.from, to: w.range.to, partial: containsDay(w.range, plan.today) }
            : undefined;
    const base = {
        engine: plan.engine,
        truncated: raw.truncated,
        timeZone: plan.timeZone,
        today: plan.today,
        sourceRange: plan.sourceRange,
        at,
    };
    const groupValue = (g: Plan['groups'][number], value: SpecCell): SpecCell => {
        if (g.labels) {
            return typeof value === 'number' ? (g.labels[value] ?? null) : null;
        }
        if (g.checkbox) {
            return value === null ? null : value === 1 || value === true;
        }
        return value;
    };
    const personIds = new Set<string>();
    const users = () => {
        if (!personIds.size) {
            return {};
        }
        const byId = new Map(people.map((p) => [p.id, p.name]));
        const out: Record<string, { name: string }> = {};
        for (const id of personIds) {
            const name = byId.get(id);
            if (name !== undefined) {
                out[id] = { name };
            }
        }
        return Object.keys(out).length ? { users: out } : {};
    };
    const notePeople = (kind: string, value: SpecCell) => {
        if (kind === 'person' && typeof value === 'string' && value) {
            personIds.add(value);
        } else if (kind === 'people' && typeof value === 'string') {
            try {
                const items: unknown = JSON.parse(value);
                if (Array.isArray(items)) {
                    items.filter((x): x is string => typeof x === 'string').forEach((x) => personIds.add(x));
                }
            } catch {
                // Not a list: no people to name.
            }
        }
    };

    const columns = planColumns(plan);
    if (plan.behind) {
        const { behind, keys } = plan;
        const rows = raw.rows.slice(0, behind.limit).map((row): SpecRow => {
            const cell = (name: string) => scalar(row[index.get(name)!]);
            const own = (keys.length ? keys.map((_, i) => `k${i}`) : ['k0']).filter((name) => index.has(name));
            const values = Object.fromEntries(
                plan.fields.map((f, i) => {
                    const value = scalar(row[own.length + i]);
                    notePeople(f.kind, value);
                    return [f.name, value];
                }),
            );
            const brings = behind.measures.flatMap((name, i) =>
                Number(cell(`c_y${i}`)) ? [[name, exactAmount(cell(`c_a${i}`))] as const] : [],
            );
            const [first] = own.map((name) => cell(name) as KeyValue);
            const key = keys.length
                ? rowKey(own.map((name) => cell(name) as KeyValue))
                : own.length
                  ? rowidKey(first as number | string)
                  : undefined;
            return { ...(key === undefined ? {} : { key }), values, brings: Object.fromEntries(brings) };
        });
        if (!rows.length && raw.truncated) {
            // The first row alone is past the size cap: how many there are isn't known, and they aren't none.
            throw new DataError('These rows are too large to show.', 413);
        }
        const brought = rows.filter(({ brings }) => Object.values(brings!).some((amount) => amount !== null)).length;
        const [first] = raw.rows;
        const told = (name: string) => (first && index.has(name) ? scalar(first[index.get(name)!]) : null);
        const all =
            first && told('c_n') !== null
                ? { rows: Number(first[index.get('c_n')!]), counted: Number(first[index.get('c_c')!]) }
                : undefined;
        // Too many to decide over (`mostDecided`) are more than it gives.
        const many = !!first && index.has('c_n') && !all;
        const truncated = raw.truncated || many || (all?.rows ?? raw.rows.length) > rows.length;
        // Without a count of their own, all there are is known only when these are.
        const totals = all ?? (truncated ? null : { rows: rows.length, counted: brought });
        const by = told('c_by') === null ? undefined : behind.oldest?.[Number(told('c_by'))];
        const decided = {
            ...(by === undefined ? {} : { by }),
            ...(Number(told('c_same')) ? { same: true as const } : {}),
        };
        return { ...base, truncated, columns, rows, totals, behind: decided, ...users() };
    }
    if (plan.mode === 'rows') {
        const keyCount = Math.max(plan.keys.length, 1);
        const rows: SpecRow[] = raw.rows.map((row) => {
            const values: Record<string, SpecCell> = {};
            plan.fields.forEach((f, i) => {
                const value = scalar(row[keyCount + i]);
                values[f.name] = value;
                notePeople(f.kind, value);
            });
            plan.groups.forEach((g, i) => {
                if (g.name === g.field) {
                    return;
                }
                values[g.name] = groupValue(g, scalar(row[keyCount + plan.fields.length + i]));
            });
            const keyValues = row.slice(0, keyCount).map((v) => scalar(v) as KeyValue);
            const key = plan.keys.length ? rowKey(keyValues) : rowidKey(keyValues[0] as number | string);
            return { key, values };
        });
        const count = raw.rows.length ? Number(raw.rows[0]![raw.columns.length - 1] ?? 0) : 0;
        const cut = plan.listed !== undefined && count > rows.length;
        const window = plan.windows[0] ? windowInfo(plan.windows[0]) : undefined;
        return {
            ...base,
            ...(cut ? { truncated: true, listedOf: count } : {}),
            columns,
            rows,
            totals: plan.totals ? { count } : null,
            ...(window ? { window } : {}),
            ...users(),
        };
    }

    // Aggregates. A filled calendar past the cap is refused, never cut short.
    const over = index.get('c_over');
    if (over !== undefined && raw.rows.some((row) => row[over] === 1 || row[over] === true)) {
        throw tooManyBuckets(plan.bucket!);
    }
    const timeName = plan.timeName ?? 'time';
    const labels = plan.windows.map((w) => w.label);
    const suffix = (name: string, w: number) => (plan.comparison ? `${name}:${labels[w]}` : name);

    /** Rows of one kind, merged across windows by their grouping (and bucket place, with comparison windows). */
    const pivot = (kind: number, dims: string[]): SpecRow[] => {
        const out = new Map<string, SpecRow & { partialWindows: string[]; buckets: WindowBucket[] }>();
        for (const row of raw.rows) {
            if (Number(row[index.get('c_kind')!]) !== kind) {
                continue;
            }
            const w = Number(row[index.get('c_w')!]);
            const place = get(row, 'c_i');
            const bucket = get(row, 'c_b');
            const groupValues = plan.groups.map((_, i) => get(row, `c_g${i}`));
            const other = !!plan.first && get(row, 'c_o') === 1;
            const keyParts = [
                ...(dims.includes('c_b') ? [plan.comparison ? place : bucket] : []),
                ...groupValues.filter((_, i) => dims.includes(`c_g${i}`)),
                other,
            ];
            const key = JSON.stringify(plan.comparison ? keyParts : [w, ...keyParts]);
            let target = out.get(key);
            if (!target) {
                const values: Record<string, SpecCell> = {};
                if (plan.comparison && plan.bucket && dims.includes('c_b')) {
                    values.period = typeof place === 'number' ? place + 1 : null;
                }
                plan.groups.forEach((g, i) => {
                    if (dims.includes(`c_g${i}`)) {
                        values[g.name] = other ? null : groupValue(g, groupValues[i]!);
                        notePeople(g.kind, groupValues[i]!);
                    }
                });
                // Every window's columns, empty until its row comes.
                labels.forEach((_, j) => {
                    if (!plan.comparison && j > 0) {
                        return;
                    }
                    if (plan.bucket && dims.includes('c_b')) {
                        values[suffix(timeName, j)] = null;
                    }
                    for (const m of plan.measures) {
                        values[suffix(m.name, j)] = null;
                    }
                });
                target = { values, partialWindows: [], buckets: [], ...(other ? { other: true as const } : {}) };
                out.set(key, target);
            }
            if (plan.bucket && dims.includes('c_b')) {
                target.values[suffix(timeName, w)] = bucket;
                if (typeof bucket === 'string' && bucketPartial(bucket, plan.bucket, plan.today)) {
                    target.partialWindows.push(labels[w]!);
                }
                if (typeof bucket === 'string') {
                    target.buckets.push({
                        window: plan.comparison ? labels[w] : undefined,
                        start: bucket,
                        range: plan.windows[w]?.range ?? null,
                    });
                }
            }
            plan.measures.forEach((m, i) => {
                target.values[suffix(m.name, w)] = get(row, plan.measureColumns![i]!);
            });
            const unverified = get(row, 'c_unv');
            if (kind === 9 && typeof unverified === 'number' && unverified > 0) {
                target.unverified = true;
            }
        }
        return [...out.values()].map(({ partialWindows, buckets, ...row }) => {
            const cut = plan.bucket && bucketCuts(buckets, plan.bucket, plan.today);
            return {
                ...row,
                ...(partialWindows.length ? { partial: plan.comparison ? partialWindows : true } : {}),
                ...(cut ? { cut } : {}),
            };
        });
    };
    const dims = [...(plan.bucket ? ['c_b'] : []), ...plan.groups.map((_, i) => `c_g${i}`)];
    const rows = pivot(9, dims);
    const totalRows = raw.rows.filter((r) => Number(r[index.get('c_kind')!]) === 0);
    let totals: Record<string, SpecCell> | null = null;
    if (plan.totals) {
        totals = {};
        for (const row of totalRows) {
            const w = Number(row[index.get('c_w')!]);
            if (!plan.comparison && w > 0) {
                continue;
            }
            plan.measures.forEach((m, i) => {
                totals![suffix(m.name, w)] = get(row, plan.measureColumns![i]!);
            });
        }
    }
    const first = totalRows.find((r) => Number(r[index.get('c_w')!]) === 0);
    const excluded =
        plan.verified && first
            ? {
                  excluded: {
                      rows: Number(get(first, 'c_unv') ?? 0),
                      value: Object.fromEntries(
                          totalRows.flatMap((row) => {
                              const w = Number(row[index.get('c_w')!]);
                              return plan.comparison || w === 0
                                  ? plan.baseMeasures.map((i) => [
                                        suffix(plan.measures[i]!.name, w),
                                        get(row, `c_x${i}`) as number | null,
                                    ])
                                  : [];
                          }),
                      ),
                  },
              }
            : {};
    const of = plan.first && first ? Number(get(first, 'c_of') ?? 0) : 0;
    const limited = plan.first && of > plan.first ? { limited: { groups: plan.first, of } } : {};
    const coverage =
        plan.coverage && first
            ? {
                  coverage: {
                      fields: Object.fromEntries(
                          plan.coverage.map((f, i) => [f, Number(get(first, `c_cov${i}`) ?? 0)]),
                      ),
                      none: Number(get(first, 'c_none') ?? 0),
                  },
              }
            : {};
    const subtotals = plan.subtotals
        ? {
              subtotals: {
                  [dims[0] === 'c_b' ? timeName : plan.groups[0]!.name]: pivot(1, [dims[0]!]),
                  [dims[1] === 'c_b' ? timeName : plan.groups[dims[0] === 'c_b' ? 0 : 1]!.name]: pivot(2, [dims[1]!]),
              },
          }
        : {};
    const windowFields = plan.comparison
        ? { windows: plan.windows.map(windowInfo).filter((w) => w !== undefined) }
        : plan.windows[0]?.range
          ? { window: windowInfo(plan.windows[0])! }
          : {};
    return {
        ...base,
        columns,
        rows,
        totals,
        ...subtotals,
        ...excluded,
        ...limited,
        ...coverage,
        ...windowFields,
        ...users(),
    };
}

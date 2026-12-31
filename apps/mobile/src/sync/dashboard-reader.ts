import {
    DASHBOARD_ROUTE_CODES,
    type BlockAnswer,
    type DashboardAudience,
    type DashboardListResponse,
    type DashboardReachUnknown,
    type DashboardResponse,
    type DashboardRunBody,
    type DashboardState,
    type DashboardSummary,
    reachOf,
    unlockedSince,
} from '@socio/shared/dashboards/api';
import { tableRowKey, tileCell } from '@socio/shared/dashboards/blocks';
import { readDashboardDefinition, type DashboardParam, type ReadDefinition } from '@socio/shared/dashboards/definition';
import type { DashboardExplainResponse } from '@socio/shared/dashboards/explain';
import { isOfNow, sameFigure } from '@socio/shared/dashboards/explain-words';
import { keepAll, keepFigures, keptFigures, readAt, type ShownRun } from '@socio/shared/dashboards/kept';
import { acceptParam, rememberedParams, resolveParams } from '@socio/shared/dashboards/params';
import { onlyRangeDiffers, RANGE_PARAM, rangeParam, sameDates } from '@socio/shared/dashboards/range';
import type { ParamValue, ParamValues } from '@socio/shared/dashboards/resolve';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';

import {
    createDashboardCopies,
    type DashboardCopies,
    type OpenRows,
    pairedRun,
    type StoredDashboard,
    sameTable,
} from './dashboard-copies';
import {
    createLiveDashboardSource,
    type DashboardAction,
    type DashboardSource,
    DashboardSourceError,
    type LiveDashboardSourceOptions,
    unanswered,
} from './dashboard-source';

// One dashboard while a screen shows it (CB-452), under Node:
// - `open()` shows the stored copy at once (the definition, and the last run
//   only when it ran with that definition's version), then reads the
//   definition with its ETag (a 304 keeps the stored one), then runs. A
//   refusal clears it from the screen and the disk in that step. A run
//   isn't asked again when the stored one ran with the same choices less than
//   `RUN_REUSE_MS` ago: the runs share a per-person limit with the data
//   routes, so coming back to the screen doesn't spend it.
// - Offline (no answer), the stored copy stays, with its run's time. `catchUp()`
//   then does again what opening does, once the server answers (catch-up.ts).
// - `refresh()` (pull to refresh) reads the definition again and runs with
//   `fresh: true`, skipping the server's cache.
// - `choose()` changes a parameter and runs again; the parameters kept for
//   the person (`remember: "person"`, the default) and each table's open rows
//   are saved with `PUT /state`, `STATE_DEBOUNCE_MS` after the last change.
// - `explain()` asks how a figure is worked out (`POST /explain`), only when
//   the person asks, and keeps nothing of the answer.
// - `toggleRow()` opens a table row and reads its detail (`POST /detail`,
//   keyed by `tableRowKey`), in memory only; rows the person's state keeps
//   open read theirs after each run. What a row opened to stays while its run
//   shows, so closed and opened again it is there at once, offline too. Open
//   rows whose save got no answer are kept as `unsaved` in the copy, for every
//   reader: the server's older ones don't replace them, and they are sent again
//   once it answers (`behind` until then).
// - A run that answers another definition version than the one shown reads
//   the definition again once; until they agree no run shows. A row's detail
//   of another version than the shown run's is dropped, and the definition is
//   read and run again (once per version it answered), so a breakdown never
//   shows under another version's headings.
// - The settings shown with a run are the ones it ran with, and a run's
//   choices go into the copy's remembered state, so an offline reopen shows
//   the figures with the settings that made them. A choice shows in `asked`
//   while its run is out; the run's answer makes it `params`, and a run that
//   fails puts it back, so the settings never label figures of others. When only
//   the date range was chosen, `rangeFailed` says which, to say so and try again.
// - Every answer goes through the copies' `hear`, which alone says whether it
//   stands (dashboard-decisions.ts); but a refused count or action isn't one
//   about the dashboard (an older server has no such route). What it changes shows in that same step,
//   on every reader of the dashboard (`onChange`), and one that settles
//   nothing is asked for again.
// - `ask()` and `act()` publish the dashboard, return it to draft, unshare or
//   share it, online only and never queued. `ask` reads it again first, so the
//   question is about what the server has now. What `act` is answered shows
//   at once, even when the screen closed meanwhile. A failed action reads the
//   dashboard again, and only that read says whether it is still the person's.
// No React Native: tests/sync runs it under Node.

/** A stored run with the same choices this recent is shown, not run again. */
export const RUN_REUSE_MS = 60_000;
/** How long the person's choices settle before they are saved. */
export const STATE_DEBOUNCE_MS = 800;

/** How often something is asked again while its answers settle nothing. */
const READ_AGAIN_TRIES = 3;

/** A table row's detail, as the screen shows it. */
export type RowDetail =
    | { readonly status: 'loading' }
    | { readonly status: 'ready'; readonly answer: BlockAnswer }
    | { readonly status: 'failed'; readonly error: DashboardSourceError };

/** The figures were read too long ago for the server to say what they were made of. */
export const isTooLongAgo = ({ code }: DashboardSourceError) => code === DASHBOARD_ROUTE_CODES.drawnTooLongAgo;

/** One of a block's rows: its key (`tableRowKey`), and the column that names the block's rows. */
export interface ShownRow {
    readonly key: string;
    readonly column: string;
}

/** What a figure is read from: the block's answer, or one of its rows alone; undefined once that row isn't in it. */
export function shownOf(result: SpecResult, row: ShownRow | undefined): SpecResult | undefined {
    if (row === undefined) {
        return result;
    }
    const one = result.rows.find((each) => tableRowKey(result, each, row.column) === row.key);
    // The block's totals and dates aren't the row's.
    const { totals: _totals, totalsRecorded: _recorded, window: _window, ...rest } = result;
    return one && { ...rest, totals: null, rows: [one] };
}

/** How a figure is worked out, as far as the server said. */
export type DashboardExplained =
    /** `changed`: the figure isn't the one that showed when it was asked about. */
    | { readonly status: 'ready'; readonly response: DashboardExplainResponse; readonly changed: boolean }
    /** `at`: when the figure it was asked about was read. */
    | { readonly status: 'failed'; readonly error: DashboardSourceError; readonly at?: number }
    /** Nothing to show: the question was taken back, or the dashboard was lost. */
    | { readonly status: 'dropped' };

/** The key of a row's detail: its block and row key. */
export const detailKey = (block: string, row: string) => `${block}\u0000${row}`;

export interface RangeFailed {
    readonly wanted: QueryWindow;
    /** Too much was asked for at once. */
    readonly busy: boolean;
    /** Which run it was, so the same outcome is said again. */
    readonly n: number;
}

export interface DashboardReadState {
    /** The dashboard's answer shown (stored or the server's); null before any. */
    readonly dashboard: DashboardResponse | null;
    /** Its definition, read as a client reads it; null before any, or when it can't be read. */
    readonly definition: ReadDefinition | null;
    /** A definition this build can't read at all (a newer schema). */
    readonly unreadable: boolean;
    /** The run shown, always of `dashboard`'s version; null while none is. */
    readonly run: ShownRun | null;
    /**
     * The settings that label what shows: the shown run's (what it ran with), else the defaults,
     * the person's state, then this visit's choices.
     */
    readonly params: ParamValues;
    /**
     * The settings of a run asked for a choice and not yet answered; null otherwise. The settings
     * sheet shows them, while `params` still labels the figures shown. A run that fails puts the
     * choice back.
     */
    readonly asked: ParamValues | null;
    /** Where what shows came from: nothing yet, the phone's copy, or the server this visit. */
    readonly from: 'none' | 'stored' | 'server';
    /** The definition or run is being read. */
    readonly opening: boolean;
    readonly running: boolean;
    /** Anything is out: a read, a run or a row's detail. */
    readonly reading: boolean;
    /** The pulls to refresh so far: each one's outcome is said, though it reads the same. */
    readonly pulls: number;
    /** The last read's or run's failure; what shows is the copy from before it. */
    readonly error: DashboardSourceError | null;
    /** The date range chosen last whose figures couldn't be read; what shows is still for the one before it. */
    readonly rangeFailed: RangeFailed | null;
    /** The dashboard can't be read any more (gone, refused, the flag off): nothing shows. */
    readonly refused: DashboardSourceError | null;
    /** Each table's open rows, by `tableRowKey`. */
    readonly open: Readonly<Record<string, readonly string[]>>;
    /** The open rows' details, by `detailKey`. */
    readonly details: Readonly<Record<string, RowDetail>>;
}

/** Whether a dashboard may be acted on now, as the server has it. */
export type DashboardAsk =
    | {
          readonly status: 'ready';
          readonly dashboard: DashboardSummary;
          /** How many others see it now, or will once a draft is published; null when that couldn't be counted. */
          readonly others: number | null;
          /** How many of those can't read all its data, or why that can't be said. */
          readonly withoutData: number | DashboardReachUnknown;
      }
    /** Someone changed it, or the person's rights: the screen shows it as it is now. */
    | { readonly status: 'changed' }
    | { readonly status: 'failed'; readonly error: DashboardSourceError };

export type DashboardActOutcome =
    | { readonly status: 'done' }
    | { readonly status: 'failed'; readonly error: DashboardSourceError };

/** Whether the person may do it, by what the server says of the dashboard; an older server says nothing. */
export function mayAct(dashboard: DashboardSummary, action: DashboardAction): boolean {
    switch (action) {
        case 'publish':
            return dashboard.status === 'draft' && dashboard.canPublish === true;
        case 'draft':
            return dashboard.canReturnToDraft === true;
        case 'unshare':
            return dashboard.canUnshare === true;
        case 'share':
            return dashboard.canShare === true;
    }
}

/**
 * An audience but the person asking: `people` counts them, `withoutData` only the others who can't
 * read all its data.
 */
const othersOf = (audience: DashboardAudience) => ({
    others: Math.max(0, audience.people - 1),
    withoutData: reachOf(audience),
});

/** Whether a dashboard is as the action leaves it. */
const isDone = (dashboard: DashboardSummary, action: DashboardAction, to: string | undefined) =>
    action === 'publish'
        ? dashboard.status === 'published'
        : action === 'draft'
          ? dashboard.status === 'draft'
          : dashboard.spaceId === (to ?? null);

export interface DashboardReader {
    state(): DashboardReadState;
    subscribe(listener: () => void): () => void;
    /** Shows the stored copy, then reads and runs (once per reader). */
    open(): Promise<void>;
    /** Reads the definition again and runs with `fresh: true`. */
    refresh(): Promise<void>;
    /** Whether the last read or run, an open row's detail or a save of open rows got no answer, with none out now. */
    behind(): boolean;
    /** How many outages are over: counts up once all of it is answered, by any read. */
    outage(): number;
    /**
     * Reads and runs again as opening does, keeping the settings shown, or only the open rows when
     * just they are behind; resolves with whether any of it still is.
     */
    catchUp(): Promise<boolean>;
    /** Changes a parameter: runs again, and saves it when it is kept for the person. */
    choose(name: string, value: ParamValue): void;
    /** Opens or closes a table row, reading its detail when it opens. */
    toggleRow(block: string, row: string): void;
    /** Reads an open row's detail again (after a failure). */
    retryRow(block: string, row: string): void;
    /**
     * Asks how the figure `metric` of a block is worked out, with the settings that show. Where the answer
     * is of a newer version, or another figure than the one that shows, the dashboard is read again too.
     * `row`: of one of its rows alone, a table's or a chart's column.
     */
    explain(block: string, metric: string, signal: AbortSignal, row?: ShownRow): Promise<DashboardExplained>;
    /** People's names by id, as far as they are known or can be read; each is asked for once. */
    names(ids: readonly string[]): Promise<Readonly<Record<string, string>>>;
    /** Reads the dashboard again, and who sees it, before asking the person to confirm an action. */
    ask(action: DashboardAction): Promise<DashboardAsk>;
    /** How many others would see it in a Space, and how many of those can't read all its data; null when not counted. */
    gain(
        spaceId: string,
    ): Promise<{ readonly others: number; readonly withoutData: number | DashboardReachUnknown } | null>;
    /** Does it, to the version the person was asked about; a share, to the Space `to`. */
    act(action: DashboardAction, baseVersion: number, to?: string): Promise<DashboardActOutcome>;
    /** Stops: saves what waits to be saved, and takes no more answers. */
    close(): void;
}

export interface DashboardReaderOptions {
    readonly source: DashboardSource;
    /** Where copies are kept; null keeps nothing (the dev preview). */
    readonly copies: DashboardCopies | null;
    readonly id: string;
    readonly onError?: (error: unknown) => void;
    readonly now?: () => number;
    readonly setTimer?: (run: () => void, ms: number) => unknown;
    readonly clearTimer?: (timer: unknown) => void;
}

const EMPTY: DashboardReadState = {
    dashboard: null,
    definition: null,
    unreadable: false,
    run: null,
    params: {},
    asked: null,
    from: 'none',
    opening: true,
    running: false,
    reading: false,
    pulls: 0,
    error: null,
    rangeFailed: null,
    refused: null,
    open: {},
    details: {},
};

/** The state save last queued for each dashboard, by its workspace's owner (its copies, else its source). */
const saveQueues = new WeakMap<object, Map<string, Promise<void>>>();

/** Runs `send` after every save queued before it for the dashboard, readers that closed included. */
function queueSave(owner: object, id: string, send: () => Promise<void>): Promise<void> {
    let queues = saveQueues.get(owner);
    if (queues === undefined) {
        queues = new Map();
        saveQueues.set(owner, queues);
    }
    const next = (queues.get(id) ?? Promise.resolve()).then(send);
    queues.set(id, next);
    void next.then(() => {
        if (queues.get(id) === next) {
            queues.delete(id);
        }
    });
    return next;
}

/** A dashboard's answer with `values`' remembered parameters in its state, as the save will send them. */
function withChoices(dashboard: DashboardResponse, def: ReadDefinition, values: ParamValues): DashboardResponse {
    const state: DashboardState = {
        params: { ...dashboard.state?.params, ...rememberedParams(def, values) },
        open: dashboard.state?.open ?? {},
    };
    return { ...dashboard, state };
}

/** Values as a request body takes them: a parameter with no value is left out. */
export const sentParams = (values: ParamValues): NonNullable<DashboardRunBody['params']> =>
    Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as NonNullable<
        DashboardRunBody['params']
    >;

/** Parameter values as one text, whatever order their names come in. */
const valuesText = (values: ParamValues) =>
    JSON.stringify(Object.entries(values).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

const sameValues = (a: ParamValues | null, b: ParamValues) => a !== null && valuesText(a) === valuesText(b);

const asError = (error: unknown) =>
    error instanceof DashboardSourceError
        ? error
        : new DashboardSourceError('failed', error instanceof Error ? error.message : String(error));

/** Whether a refusal means the dashboard isn't the person's to read now: its copy goes. */
const lost = (error: DashboardSourceError) =>
    error.kind === 'refused' &&
    (error.code === DASHBOARD_ROUTE_CODES.notFound ||
        error.code === DASHBOARD_ROUTE_CODES.forbidden ||
        error.code === DASHBOARD_ROUTE_CODES.flagsUnavailable);

export function createDashboardReader(options: DashboardReaderOptions): DashboardReader {
    const { source, id } = options;
    const copies = options.copies ?? createDashboardCopies();
    const onError = options.onError ?? (() => {});
    const now = options.now ?? Date.now;
    const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
    const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
    let state: DashboardReadState = EMPTY;
    const listeners = new Set<() => void>();
    let closed = false;
    let opened: Promise<void> | null = null;
    /** What shows, as it is kept. */
    let stored: StoredDashboard | null = null;
    /** This visit's choices: once the person chooses, every setting as the sheet showed it, with the change. */
    let chosen: ParamValues = {};
    /** The tables whose open rows the person changed this visit: the server's state rules the rest. */
    const toggled = new Set<string>();
    /** The latest run asked; an answer to an older one is dropped, and its request canceled. */
    let runs = 0;
    let running: AbortController | null = null;
    /** Until the screen closes: what its rows' details are read for. */
    const here = new AbortController();
    const supersede = () => {
        runs += 1;
        running?.abort();
        running = null;
        return runs;
    };
    /** Each detail's latest read, by `detailKey`. */
    const detailReads = new Map<string, number>();
    /** What the shown run's rows opened to, by `detailKey`, closed ones too. */
    const opensTo = new Map<string, BlockAnswer>();
    /** Another run shows, or none: what rows opened to was the last one's, but for tables it `kept` the figures of. */
    const forgetDetails = (kept: Readonly<Record<string, unknown>> = {}) => {
        detailReads.clear();
        for (const key of [...opensTo.keys()]) {
            if (!Object.hasOwn(kept, key.slice(0, key.indexOf('\u0000')))) {
                opensTo.delete(key);
            }
        }
    };
    /** The details being read, each until it settles. */
    const detailsOut = new Set<Promise<void>>();
    /** What is out: reads, runs and details, each counted until all it started in turn has begun or ended. */
    let out = 0;
    /** The catch-up out, and whether a pull to refresh waits for it. */
    let catching: Promise<void> | null = null;
    let pulled = false;
    /** The catch-up out took a pull to refresh over: every run it starts from then is fresh. */
    let tookPull = false;
    let outages = 0;
    let wasLacking = false;
    let reads = 0;
    /** The state save waiting: parameters, and the tables whose open rows changed. */
    let pendingParams = false;
    const pendingOpen = new Map<string, readonly string[]>();
    /** A save of open rows got no answer: an outage until they are saved. */
    let saveLost = false;
    let saveTimer: unknown = null;
    /** Saves queue per workspace (its copies, else the source) and dashboard, across readers. */
    const saveOwner: object = options.copies ?? source;

    /** Something shown got no answer: the dashboard, its run, or an open row's detail. */
    const lacking = () =>
        unanswered(state.error) ||
        Object.values(state.details).some((detail) => detail.status === 'failed' && unanswered(detail.error));
    /**
     * Counts `work` as out until it ends. Only then, with nothing else out, is an outage over: what shows
     * in between can lack nothing just because it was cleared to be read again.
     */
    async function whileOut<T>(work: () => Promise<T>): Promise<T> {
        out += 1;
        // No listener is called: nothing that shows has changed yet, and the next change carries it.
        state = { ...state, reading: true };
        try {
            return await work();
        } finally {
            out -= 1;
            if (out === 0) {
                const now = lacking();
                outages += wasLacking && !now ? 1 : 0;
                wasLacking = now;
                set({ reading: false });
            }
        }
    }
    const set = (next: Partial<DashboardReadState>) => {
        if (closed) {
            return;
        }
        state = { ...state, ...next };
        for (const listener of [...listeners]) {
            listener();
        }
    };

    const valuesFor = (def: ReadDefinition | null, dashboard: DashboardResponse | null) =>
        def === null ? {} : resolveParams(def, dashboard?.state?.params, chosen);

    /** Versions a detail answered, and tables whose rows opened, that the definition was read again for. */
    const refreshedFor = new Set<number | string>();

    const versionKnown = () => copies.known().dashboards.get(id)?.row.version;
    /** Whether the server has answered for the dashboard since the app started, after `asked`. */
    const heardSince = (asked: number) => (copies.known().dashboards.get(id)?.heard ?? 0) > asked;
    /** The server answered something of the dashboard: false when that was asked before it was lost, then read again. */
    const answered = (asked: number) => {
        const { stands, again } = copies.hear({ kind: 'answered', id }, asked);
        if (again) {
            // Not waited for: a save's answer comes from the queue this read waits on.
            void readWhole(false);
        }
        return stands;
    };

    /**
     * Hears a failure. Whether it refuses the dashboard, which then clears here and everywhere (`gone`), or is
     * asked about again when that settles nothing (`again`).
     */
    function refused(failed: DashboardSourceError, asked: number): 'gone' | 'again' | false {
        if (!lost(failed)) {
            return false;
        }
        if (!copies.hear({ kind: 'refused', id }, asked, { refused: failed }).again) {
            return 'gone';
        }
        // Not waited for: a save's refusal comes from the queue this read waits on.
        void readWhole(false);
        return 'again';
    }

    const stopChanges = copies.onChange((change) => {
        if (closed) {
            return;
        }
        if (change.lost.includes(id)) {
            stored = null;
            supersede();
            forgetDetails();
            set({ ...EMPTY, opening: false, refused: change.refused });
        } else if (change.by !== api && change.copy?.dashboard.dashboard.id === id) {
            follow(change.copy);
        }
    });

    /** Shows the dashboard as another reader heard it, unless this one shows that version. */
    function follow(copy: StoredDashboard) {
        if (copy.dashboard.dashboard.version !== state.dashboard?.dashboard.version) {
            rerun(...take(copy));
        }
    }

    /**
     * Whether this visit's toggles of a table count in the server's answer. In another version only those that
     * still wait for the server, of a table that is the same in it: what it has, it says itself.
     */
    function stillToggled(block: string, next: DashboardResponse): boolean {
        const shown = state.dashboard;
        if (shown === null || shown.dashboard.version === next.dashboard.version) {
            return true;
        }
        const waiting = pendingOpen.has(block) || Object.hasOwn(copies.held(id)?.unsaved ?? {}, block);
        return waiting && sameTable(shown, next, block);
    }

    /** The server's answer with this visit's toggled tables' open rows, as the screen shows them. */
    const withToggled = (response: DashboardResponse): DashboardResponse => {
        const same = [...toggled].filter((block) => stillToggled(block, response));
        return same.length === 0
            ? response
            : {
                  ...response,
                  state: {
                      params: response.state?.params ?? {},
                      open: {
                          ...response.state?.open,
                          ...Object.fromEntries(same.map((block) => [block, [...(state.open[block] ?? [])]])),
                      },
                  },
              };
    };

    /** A dashboard's answer as it is kept: this visit's toggles stay in it until their save lands, and the last run. */
    const whole = (response: DashboardResponse, tag: string | null): StoredDashboard => ({
        v: 1,
        kind: 'dashboard',
        dashboard: withToggled(response),
        tag,
        run: stored?.run ?? null,
        asked: stored?.asked ?? null,
        ranAt: stored?.ranAt ?? null,
        storedAt: now(),
    });

    /**
     * Shows another version of the dashboard, dropping the runs begun before. Returns the settings that
     * showed, for a run of it to keep, and whether a run was out.
     */
    function take(next: StoredDashboard): [shown: ParamValues | null, again: boolean] {
        const shown = state.run === null ? null : (state.asked ?? state.params);
        const again = state.running;
        supersede();
        forgetDetails();
        stored = {
            ...next,
            dashboard: withToggled(next.dashboard),
            run: next.run ?? stored?.run ?? null,
            asked: next.run === null ? (stored?.asked ?? null) : next.asked,
            ranAt: next.run === null ? (stored?.ranAt ?? null) : next.ranAt,
        };
        show(stored.dashboard, stored.run, 'server');
        set({
            opening: false,
            running: false,
            asked: null,
            error: null,
            rangeFailed: null,
            refused: null,
            details: {},
        });
        return [shown, again];
    }

    /** Runs the version shown when no run of it is, or one was dropped (`again`), with the settings that showed before. */
    function rerun(shown: ParamValues | null, again: boolean) {
        if (closed) {
            return;
        }
        if (state.run === null || again) {
            void run(false, false, shown);
        } else {
            loadOpenDetails();
        }
    }

    /**
     * Reads the dashboard, whole, again while its answers settle nothing, even once this reader closed.
     * `callerRuns`: the caller runs what is `changed`; otherwise it is run here. `followed`: a newer version that
     * another reader heard shows, and runs, instead. An error when it couldn't be read, or is lost.
     */
    const readWhole = (callerRuns: boolean) => whileOut(() => readDefinition(callerRuns));

    async function readDefinition(
        callerRuns: boolean,
    ): Promise<'changed' | 'unchanged' | 'followed' | DashboardSourceError> {
        // A save still out (this reader's, or one a closed reader sent on leaving) lands first: read
        // before it, the server answers the settings it replaces.
        await saveQueues
            .get(saveOwner)
            ?.get(id)
            ?.catch(() => {});
        for (let tries = 0; tries < READ_AGAIN_TRIES; tries += 1) {
            const sent = stored;
            const asked = copies.ask();
            try {
                const read = await source.read(id, sent?.tag ?? null);
                // Unchanged is the copy whose tag was sent, with the settings it has by now.
                const same = [copies.held(id), stored, sent].find((copy) => copy?.tag === sent?.tag);
                const given = read.status === 'fresh' ? read : { response: same?.dashboard, tag: sent?.tag ?? null };
                if (given.response === undefined) {
                    throw new Error('Unchanged, with no copy to be.');
                }
                const next = whole(given.response, given.tag);
                const { stands, lost } = copies.hearDashboard(next, asked, api);
                if (lost.includes(id)) {
                    return state.refused ?? new DashboardSourceError('refused', 'It was lost.');
                }
                if (!stands) {
                    // Another reader heard a newer one, whole; else, or known only from the list, it is read again.
                    const other = copies.held(id);
                    if (other !== null && !closed && other.dashboard.dashboard.version === versionKnown()) {
                        follow(other);
                        return 'followed';
                    }
                    continue;
                }
                sendUnsaved();
                if (read.status === 'unchanged' && state.dashboard !== null) {
                    set({ from: 'server', error: null, refused: null });
                    return 'unchanged';
                }
                if (callerRuns) {
                    stored = next;
                    show(next.dashboard, next.run, 'server');
                    set({ error: null, refused: null });
                } else {
                    const took = take(next);
                    rerun(...took);
                }
                return 'changed';
            } catch (error) {
                const failed = asError(error);
                if (lost(failed)) {
                    if (copies.hear({ kind: 'refused', id }, asked, { refused: failed }).again) {
                        continue;
                    }
                } else if (!heardSince(asked)) {
                    set({ error: failed });
                }
                return failed;
            }
        }
        return new DashboardSourceError('failed', 'The dashboard kept changing.');
    }

    async function ask(action: DashboardAction): Promise<DashboardAsk> {
        const version = state.dashboard?.dashboard.version;
        const failed = await readWhole(false);
        if (failed instanceof DashboardSourceError) {
            return { status: 'failed', error: failed };
        }
        /** The dashboard while it is still the one the person looks at, and theirs to act on. */
        const asked = () => {
            const now = state.dashboard?.dashboard;
            return now !== undefined && now.version === version && mayAct(now, action) ? now : null;
        };
        const dashboard = asked();
        if (dashboard === null) {
            return { status: 'changed' };
        }
        // One in no Space, and a draft that isn't being published, are their owner's alone: nobody to count.
        const publishing = action === 'publish';
        if (dashboard.spaceId === null || (dashboard.status === 'draft' && !publishing)) {
            return { status: 'ready', dashboard, others: 0, withoutData: 0 };
        }
        let others: number | null;
        let withoutData: number | DashboardReachUnknown = 0;
        try {
            const since = copies.ask();
            const counted = othersOf(await source.audience(id, publishing ? 'published' : undefined));
            answered(since);
            // An older server counts a draft's owner alone, and doesn't say so: that is no count.
            others = publishing && counted.others === 0 ? null : counted.others;
            withoutData = counted.withoutData;
        } catch (error) {
            const failure = asError(error);
            if (failure.kind === 'offline') {
                return { status: 'failed', error: failure };
            }
            others = null;
        }
        // It may have changed, or gone, while they were counted.
        if (state.refused !== null) {
            return { status: 'failed', error: state.refused };
        }
        const still = asked();
        return still === null ? { status: 'changed' } : { status: 'ready', dashboard: still, others, withoutData };
    }

    async function gain(space: string) {
        try {
            const since = copies.ask();
            const others = othersOf(await source.audience(id, { space }));
            answered(since);
            return others;
        } catch {
            return null;
        }
    }

    async function act(action: DashboardAction, baseVersion: number, to?: string): Promise<DashboardActOutcome> {
        const asked = copies.ask();
        try {
            // The answer carries no ETag: the next read takes the dashboard whole.
            const next = whole(await source.act(id, action, baseVersion, to), null);
            const { stands, lost } = copies.hearDashboard(next, asked, api);
            if (stands) {
                rerun(...take(next));
            } else if (!lost.includes(id)) {
                // Changed again before the answer came: show what it is now.
                await readWhole(false);
            }
            return { status: 'done' };
        } catch (error) {
            const failure = asError(error);
            // The answer may have been lost after the server took it: the dashboard itself says.
            const read = await readWhole(false);
            const now = copies.held(id)?.dashboard.dashboard;
            return !(read instanceof DashboardSourceError) && now !== undefined && isDone(now, action, to)
                ? { status: 'done' }
                : { status: 'failed', error: failure };
        }
    }

    /** Before `next` shows: toggles that don't count in it go, and aren't sent. */
    function forgetOtherRows(next: DashboardResponse) {
        const others = [...toggled].filter((block) => !stillToggled(block, next));
        for (const block of others) {
            toggled.delete(block);
            pendingOpen.delete(block);
        }
        if (others.length > 0) {
            // The copy came without them: when they were all that waited for the server, nothing does.
            endSaveOutage();
        }
    }

    /** Shows a dashboard's answer, with its run when it ran with that version. */
    function show(dashboard: DashboardResponse, run: ShownRun | null, from: 'stored' | 'server') {
        forgetOtherRows(dashboard);
        const definition = readDashboardDefinition(dashboard.dashboard.definition);
        const kept = dashboard.state?.open ?? {};
        const paired = pairedRun(run, dashboard.dashboard.version);
        set({
            dashboard,
            definition,
            unreadable: definition === null,
            // Saved without its date range, there is none to try again.
            rangeFailed: definition !== null && rangeParam(definition) !== undefined ? state.rangeFailed : null,
            run: paired,
            // The settings shown are the ones the shown run ran with.
            params:
                definition === null || paired === null
                    ? valuesFor(definition, dashboard)
                    : resolveParams(definition, paired.params),
            from,
            // The person's open rows as their state keeps them; only the tables toggled this visit keep theirs.
            open:
                from === 'stored'
                    ? kept
                    : {
                          ...kept,
                          ...Object.fromEntries([...toggled].map((block) => [block, state.open[block] ?? []])),
                      },
        });
    }

    const run = (fresh: boolean, retried = false, shown: ParamValues | null = null) =>
        whileOut(() => runNow(fresh, retried, shown));

    async function runNow(fresh: boolean, retried: boolean, shown: ParamValues | null): Promise<void> {
        const def = state.definition;
        const dashboard = state.dashboard;
        if (def === null || dashboard === null || closed) {
            return;
        }
        // A pull to refresh keeps the settings shown (those remembered only for this visit too).
        const params =
            shown !== null
                ? resolveParams(def, dashboard.state?.params, shown, chosen)
                : fresh && state.run !== null
                  ? resolveParams(def, dashboard.state?.params, state.params, chosen)
                  : valuesFor(def, dashboard);
        /**
         * The range that couldn't be loaded, after this run: a run in the background (the shown settings
         * again) leaves it to be tried again, unless it was for that range; one the person asked for ends it.
         */
        const still = (ran: ParamValues) => {
            const before = state.rangeFailed;
            return shown !== null &&
                !fresh &&
                before !== null &&
                // Its value is a window only while the definition has a date range.
                rangeParam(def) !== undefined &&
                !sameDates(before.wanted, ran[RANGE_PARAM] as QueryWindow)
                ? before
                : null;
        };
        const n = supersede();
        const { signal } = (running = new AbortController());
        const asked = copies.ask();
        set({ running: true, asked: sameValues(state.params, params) ? null : params });
        try {
            const body = { params: sentParams(params), ...(fresh ? { fresh: true } : {}) };
            const ran = await source.run(id, body, signal);
            if (!answered(asked) || closed || n !== runs) {
                return;
            }
            const answer = keepFigures(state.run, ran);
            const read = state.dashboard?.dashboard;
            if (answer.version !== read?.version || unlockedSince(read, answer.blocks)) {
                // Saved since the definition was read, or its data shared with the person since: read it again,
                // once, then show the run if they agree.
                if (!retried && (await readWhole(true)) === 'changed') {
                    return run(fresh, true, shown ?? (fresh ? params : null));
                }
                if (n !== runs) {
                    return;
                }
                putBack();
                set({ running: false, asked: null });
                loadOpenDetails();
                return;
            }
            set({
                run: answer,
                params: resolveParams(def, answer.params),
                asked: null,
                running: false,
                error: null,
                rangeFailed: still(params),
                details: {},
            });
            forgetDetails(answer.kept?.blocks);
            if (stored !== null) {
                // The run's choices go into the copy's remembered state too (the save sends them),
                // so a reopen offline shows these figures with these settings.
                stored = {
                    ...stored,
                    dashboard: withChoices(stored.dashboard, def, params),
                    run: answer,
                    asked: params,
                    ranAt: now(),
                    storedAt: now(),
                };
                copies.keep(stored, 'ran');
            }
            loadOpenDetails();
        } catch (error) {
            const failed = asError(error);
            // Refused for the dashboard: nothing of it shows or stays on the phone, with no read first,
            // even from a run a newer one superseded or a closed reader's (the refusal is the dashboard's).
            const refusal = refused(failed, asked);
            // A closed reader's run takes no other failure: its rollback would save over a newer screen's.
            if (refusal === 'gone' || closed || n !== runs) {
                return;
            }
            const rangeFailed =
                refusal === false && rangeParam(def) && state.run !== null && onlyRangeDiffers(state.params, params)
                    ? { wanted: params[RANGE_PARAM] as QueryWindow, busy: failed.status === 429, n }
                    : still(params);
            putBack();
            // Asked too often, or too much at once, for the settings shown: what shows stays, and says since when.
            const shownRun = state.run;
            const kept =
                failed.status === 429 &&
                shownRun?.version === dashboard.dashboard.version &&
                sameValues(state.params, params)
                    ? keepAll(shownRun)
                    : null;
            // With no figure to keep, only the failure says anything.
            const says = keptFigures(def, kept) === undefined ? { error: failed } : { run: kept, error: null };
            set({ running: false, asked: null, rangeFailed, ...(refusal === 'again' ? {} : says) });
            // In the copy too, with the time it ran: a reopening says the same, and asks again.
            if (refusal !== 'again' && says.error === null && stored !== null) {
                stored = { ...stored, run: kept };
                copies.keep(stored, 'ran');
            }
            // The run shown stays: its open rows read their details, so each settles (a failure with Retry).
            loadOpenDetails();
        }
    }

    /**
     * A choice whose run didn't answer goes back: the settings shown stay the shown figures'. The
     * person's state is saved again (its save may have gone before the run failed), so a reopen
     * agrees with what showed.
     */
    function putBack() {
        const def = state.definition;
        if (def === null || sameValues(valuesFor(def, state.dashboard), state.params)) {
            return;
        }
        // Every setting as shown, so nothing comes back from a default or the stored state.
        chosen = { ...state.params };
        pendingParams = true;
        saveSoon();
    }

    function loadOpenDetails() {
        const run = state.run;
        if (run === null || state.definition === null) {
            return;
        }
        for (const [block, keys] of Object.entries(state.open)) {
            const answer = Object.hasOwn(run.blocks, block) ? run.blocks[block] : undefined;
            const def = state.definition.blocks[block];
            if (answer?.status !== 'ok' || def?.type !== 'table' || !def.detail) {
                continue;
            }
            const present = new Set(answer.result.rows.map((row) => tableRowKey(answer.result, row, def.label.column)));
            for (const key of keys) {
                if (present.has(key) && !detailReads.has(detailKey(block, key))) {
                    loadDetail(block, key);
                }
            }
        }
    }

    function loadDetail(block: string, row: string) {
        const key = detailKey(block, row);
        const answer = opensTo.get(key);
        if (answer !== undefined) {
            detailReads.set(key, ++reads);
            set({ details: { ...state.details, [key]: { status: 'ready', answer } } });
            return;
        }
        const read = whileOut(() => readDetail(block, row)).finally(() => detailsOut.delete(read));
        detailsOut.add(read);
    }

    async function readDetail(block: string, row: string) {
        const key = detailKey(block, row);
        const n = ++reads;
        detailReads.set(key, n);
        set({ details: { ...state.details, [key]: { status: 'loading' } } });
        const settle = (detail: RowDetail) => {
            if (detailReads.get(key) === n) {
                set({ details: { ...state.details, [key]: detail } });
            }
        };
        const asked = copies.ask();
        const shown = state.run?.version;
        const at = state.run === null ? undefined : readAt(state.run, block);
        try {
            // The row is the shown run's: its detail runs with that run's values, as of when its table was read.
            const params = sentParams(state.run?.params ?? state.params);
            const body = { block, row, params, ...(at === undefined ? {} : { at }) };
            const answer = await source.detail(id, body, here.signal);
            if (!answered(asked) || closed || detailReads.get(key) !== n) {
                return;
            }
            // The person may read what the row opens to by now, and the definition doesn't say how to draw it.
            const opened =
                answer.answer.status === 'ok' &&
                state.dashboard?.dashboard.locked?.includes(`${block}.detail`) === true;
            // What it is read again for, once: another version, or a table whose rows open by now, until they do.
            const why = opened && answer.version === shown ? block : answer.version;
            if (opened || answer.version !== shown || answer.version !== state.run?.version) {
                // Saved since the shown run: its breakdown may not fit these headings. Read and run again.
                detailReads.delete(key);
                const { [key]: _stale, ...details } = state.details;
                if (refreshedFor.has(why)) {
                    set({
                        details: {
                            ...details,
                            [key]: {
                                status: 'failed',
                                error: new DashboardSourceError('failed', 'The dashboard changed.'),
                            },
                        },
                    });
                    return;
                }
                refreshedFor.add(why);
                set({ details });
                // The settings shown, taken before the read: the run again keeps them, as a refresh does.
                const shown = state.run !== null ? state.params : null;
                const read = await readWhole(true);
                if (read === 'changed' || read === 'unchanged') {
                    // Within a recovery that took a pull to refresh over, this run replaces the pull's: fresh too.
                    await run(tookPull, false, shown);
                } else if (
                    !closed &&
                    state.refused === null &&
                    detailReads.get(key) === undefined &&
                    state.details[key] === undefined &&
                    (state.open[block] ?? []).includes(row)
                ) {
                    // The read again failed (offline): the row settles with Retry, never loading forever.
                    set({
                        details: {
                            ...state.details,
                            [key]: {
                                status: 'failed',
                                error: state.error ?? new DashboardSourceError('offline', 'No answer.'),
                            },
                        },
                    });
                }
                return;
            }
            if (answer.answer.status === 'ok') {
                refreshedFor.delete(block);
                if (detailReads.get(key) === n) {
                    opensTo.set(key, answer.answer);
                }
            }
            settle({ status: 'ready', answer: answer.answer });
        } catch (error) {
            const failed = asError(error);
            // Refused for the dashboard: it goes even when the row was closed or read again meanwhile.
            if (refused(failed, asked) === 'gone') {
                return;
            }
            if (at !== undefined && isTooLongAgo(failed) && detailReads.get(key) === n && !closed) {
                // Its table's figures are too old to open: they are read again, and the open rows with them.
                if (renewed?.at !== at) {
                    renewed = { at, done: run(state.running, false, state.asked ?? state.params) };
                }
                await renewed.done;
            }
            settle({ status: 'failed', error: failed });
        }
    }

    /** The run that took the place of figures too old to open a row of: one for them all, never in a loop. */
    let renewed: { readonly at: number; readonly done: Promise<void> } | null = null;

    /** The newer version an explanation had the dashboard read again for: once, never in a loop. */
    let explainedFor: number | null = null;

    async function explain(
        block: string,
        metric: string,
        signal: AbortSignal,
        row?: ShownRow,
    ): Promise<DashboardExplained> {
        const from = state.run;
        if (from === null) {
            return { status: 'dropped' };
        }
        const asked = copies.ask();
        try {
            const body = {
                ...{ block, metric, ...(row ? { row: row.key } : {}) },
                ...{ params: sentParams(from.params), at: readAt(from, block) },
            };
            const response = await source.explain(id, body, signal);
            if (!answered(asked) || closed || signal.aborted) {
                return { status: 'dropped' };
            }
            const { version, answer, metric: words } = response;
            const shown = state.run;
            if (shown === null || version !== shown.version) {
                if (explainedFor !== version) {
                    explainedFor = version;
                    void readWhole(false);
                }
                return { status: 'ready', response, changed: false };
            }
            const shows = Object.hasOwn(shown.blocks, block) ? shown.blocks[block] : undefined;
            const figures = shows?.status === 'ok' ? shownOf(shows.result, row) : undefined;
            const before = figures && (tileCell(figures, metric) ?? null);
            const changed =
                before !== undefined &&
                answer.status === 'ok' &&
                !sameFigure(before, answer.value, words?.unit ?? { unit: 'number' });
            // One recorded since isn't what the dashboard would show now. Figures never outlive the person's access either.
            if (
                (changed && answer.status === 'ok' && isOfNow(answer)) ||
                (before !== undefined && answer.status === 'no_access')
            ) {
                // In place of a run that is out, with its settings: it may have been answered before the change.
                void run(true, false, state.asked ?? state.params);
            }
            return { status: 'ready', response, changed };
        } catch (error) {
            const failed = asError(error);
            if (closed || signal.aborted) {
                return { status: 'dropped' };
            }
            if (failed.code === DASHBOARD_ROUTE_CODES.rowNotFound) {
                // The dashboard still shows it. Nothing else is gone.
                void run(true, false, state.asked ?? state.params);
            } else if (failed.kind === 'refused' && !isTooLongAgo(failed)) {
                // That figure may be gone, or metrics off, or the whole dashboard lost, which only reading it tells.
                void readWhole(false);
            }
            return { status: 'failed', error: failed, at: readAt(from, block) };
        }
    }

    const known: Record<string, string> = {};
    /** Each person's lookup, out or answered: one the server knows no name of isn't asked for again either. */
    const lookups = new Map<string, Promise<void>>();
    async function names(ids: readonly string[]) {
        const missing = [...new Set(ids)].filter((one) => !lookups.has(one));
        if (missing.length > 0) {
            const lookup = source.names(missing).then(
                (found) => void Object.assign(known, found),
                // A name is a help: without an answer the sheet goes without it, and asks again next time.
                () => missing.forEach((one) => lookups.delete(one)),
            );
            missing.forEach((one) => lookups.set(one, lookup));
        }
        await Promise.all(ids.map((one) => lookups.get(one)));
        return known;
    }

    /** Drops the save waiting; whether there was one. */
    function clearSave() {
        const waited = saveTimer !== null;
        if (waited) {
            clearTimer(saveTimer);
            saveTimer = null;
        }
        return waited;
    }

    function saveSoon() {
        clearSave();
        saveTimer = setTimer(() => {
            saveTimer = null;
            void save();
        }, STATE_DEBOUNCE_MS);
    }

    /** Sends the open rows an earlier save got no answer for, now that the server answers. */
    function sendUnsaved() {
        if (takeUnsaved()) {
            saveSoon();
        }
    }

    /** Has the next save send every open row the server hasn't taken, any reader's; whether there are some. */
    function takeUnsaved() {
        const unsaved = Object.entries(closed ? {} : (copies.held(id)?.unsaved ?? {}));
        unsaved.forEach(([block, rows]) => pendingOpen.set(block, rows));
        return unsaved.length > 0;
    }

    /** Whether open rows wait for the server with no save of them out or about to go. */
    const unsent = () =>
        saveQueues.get(saveOwner)?.has(id) !== true &&
        Object.keys(copies.held(id)?.unsaved ?? {}).some((block) => !pendingOpen.has(block));

    /** The server took these open rows, sent as this version's, or refused them for good. */
    function settleOpen(version: number, sent: OpenRows) {
        copies.saved(id, version, sent);
        endSaveOutage();
    }

    /** Ends the outage of a save that got no answer, once no open rows wait for the server. */
    function endSaveOutage() {
        if (saveLost && copies.held(id)?.unsaved === undefined) {
            saveLost = false;
            outages += 1;
        }
    }

    async function save() {
        const def = state.definition;
        if (def === null || (!pendingParams && pendingOpen.size === 0)) {
            return;
        }
        // The person's choices as they stand: one whose run failed was put back (`putBack`).
        const params = pendingParams ? sentParams(rememberedParams(def, valuesFor(def, state.dashboard))) : undefined;
        const rows = [...pendingOpen];
        const shown = state.dashboard!.dashboard.version;
        pendingParams = false;
        pendingOpen.clear();
        // One save at a time per dashboard, this reader's and any other's (a reopen while one is out),
        // in the order they were made: an older save never lands last.
        await queueSave(saveOwner, id, async () => {
            // The rows as the person last left them, in whichever reader: none of a table saved meanwhile.
            const held = copies.held(id);
            const open = Object.fromEntries(
                rows.flatMap(([block, own]) => {
                    const last = held === null ? own : held.unsaved?.[block];
                    return last === undefined ? [] : [[block, [...last]]];
                }),
            );
            const some = Object.keys(open).length > 0;
            const version = held?.dashboard.dashboard.version ?? shown;
            if (!some && Object.keys(params ?? {}).length === 0) {
                return;
            }
            const asked = copies.ask();
            try {
                // Remembering is a convenience: a failed save leaves the screen as it is,
                await source.saveState(id, { ...(params ? { params } : {}), ...(some ? { open } : {}) }, version);
                settleOpen(version, open);
                answered(asked);
            } catch (error) {
                const failed = asError(error);
                // (its open rows wait in the copy when no answer came)
                if (!unanswered(failed)) {
                    settleOpen(version, open);
                } else if (some) {
                    saveLost = true;
                }
                // unless it says the dashboard isn't the person's now: then it goes, as on any refusal,
                // even once the screen closed (a save flushed on leaving).
                if (refused(failed, asked)) {
                    return;
                }
                onError(error);
            }
            // Rows carried on to a version that came meanwhile, which this save didn't name: they go again as its.
            if (some && copies.held(id)?.dashboard.dashboard.version !== version && !closed) {
                sendUnsaved();
            }
        });
    }

    /** Keeps the open rows in the copy too, so a reopen offline shows them as the person left them. */
    function keepOpen(block: string) {
        const rows = state.open[block] ?? [];
        pendingOpen.set(block, rows);
        if (state.dashboard !== null) {
            copies.toggled(id, state.dashboard.dashboard.version, block, rows);
        }
        if (stored === null) {
            return;
        }
        const dashboard: DashboardResponse = {
            ...stored.dashboard,
            state: {
                params: stored.dashboard.state?.params ?? {},
                open: Object.fromEntries(Object.entries(state.open).map(([name, keys]) => [name, [...keys]])),
            },
        };
        stored = { ...stored, dashboard, storedAt: now() };
        copies.keep(stored);
    }

    async function openNow() {
        const copy = await copies.load(id);
        if (closed || state.refused !== null) {
            return;
        }
        if (copy !== null && state.dashboard === null) {
            stored = copy;
            // As if toggled this visit: the server's answer has older ones.
            Object.keys(copy.unsaved ?? {}).forEach((block) => toggled.add(block));
            show(copy.dashboard, copy.run, 'stored');
        }
        await readAndRun(null);
    }

    /** The definition from the server, then a run unless one ran just now with the settings: `shown`'s, or the saved ones. */
    async function readAndRun(shown: ParamValues | null) {
        const read = await readWhole(true);
        // A pull to refresh while the definition was read is this read's: its run is the fresh one.
        const fresh = pulled;
        pulled = false;
        if (closed) {
            return;
        }
        if (read === 'followed') {
            return;
        }
        if (read instanceof DashboardSourceError) {
            set({ opening: false });
            // The stored run's open rows read their details too, so each settles (offline: failed, with Retry).
            loadOpenDetails();
            return;
        }
        set({ opening: false });
        if (fresh) {
            tookPull = true;
            await run(true, false, shown);
            return;
        }
        const def = state.definition;
        const params =
            shown === null || def === null
                ? valuesFor(def, state.dashboard)
                : resolveParams(def, state.dashboard?.state?.params, shown, chosen);
        const recent =
            stored !== null &&
            state.run !== null &&
            stored.ranAt !== null &&
            // Figures kept from before are asked for again.
            state.run.kept === undefined &&
            now() - stored.ranAt < RUN_REUSE_MS &&
            sameValues(stored.asked, params);
        if (recent) {
            retryOpenDetails();
            return;
        }
        await run(false, false, shown);
    }

    /** The open rows, those that got no answer read again too: no run cleared them. */
    function retryOpenDetails() {
        for (const [key, detail] of Object.entries(state.details)) {
            if (detail.status === 'failed' && unanswered(detail.error)) {
                detailReads.delete(key);
            }
        }
        loadOpenDetails();
    }
    async function recover() {
        if (unanswered(state.error)) {
            await readAndRun(settingsShown());
        } else {
            retryOpenDetails();
        }
        // The open rows' answers count too; one of a newer version reads and runs once more.
        while (detailsOut.size > 0) {
            await Promise.all(detailsOut);
        }
        if (!lacking() && takeUnsaved()) {
            // Now, so its outcome is this recovery's.
            clearSave();
            await save();
        }
    }
    const behind = () => out === 0 && !closed && (lacking() || unsent());
    // The settings shown, taken before the read: a newer definition drops the run they label,
    // and they still hold where the new definition takes them (`resolveParams` checks each).
    const settingsShown = () => (state.run !== null ? state.params : null);

    const api: DashboardReader = {
        state: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        open() {
            opened ??= whileOut(openNow).catch((error: unknown) => {
                onError(error);
                set({ opening: false, error: asError(error) });
            });
            return opened;
        },
        async refresh() {
            await whileOut(async () => {
                // As `reading`: the next change carries it.
                state = { ...state, pulls: state.pulls + 1 };
                await opened;
                if (catching !== null) {
                    // One at a time: the catch-up takes the pull over, unless its own run is out already.
                    pulled = true;
                    await catching;
                    if (!pulled) {
                        return;
                    }
                    pulled = false;
                }
                const shown = settingsShown();
                const read = await readWhole(true);
                if (read === 'changed' || read === 'unchanged') {
                    await run(true, false, shown);
                }
            });
        },
        behind,
        outage: () => outages,
        async catchUp() {
            if (behind()) {
                const recovery = whileOut(recover);
                catching = recovery.catch(() => {});
                try {
                    await recovery;
                } finally {
                    catching = null;
                    tookPull = false;
                }
            }
            return !closed && (lacking() || unsent());
        },
        choose(name, value) {
            const def = state.definition;
            const param: DashboardParam | undefined = def?.parameters?.find((p) => p.name === name);
            const accepted = param === undefined ? undefined : acceptParam(param, value);
            if (param === undefined || accepted === undefined) {
                return;
            }
            // From every setting the sheet shows, so changing one never resets another to its default.
            chosen = { ...(state.asked ?? state.params), [name]: accepted };
            if ((param.remember ?? 'person') === 'person') {
                pendingParams = true;
                saveSoon();
            }
            void run(false);
        },
        toggleRow(block, row) {
            toggled.add(block);
            const current = state.open[block] ?? [];
            const opening = !current.includes(row);
            const key = detailKey(block, row);
            const open = { ...state.open, [block]: opening ? [...current, row] : current.filter((k) => k !== row) };
            if (opening) {
                set({ open });
                loadDetail(block, row);
            } else {
                detailReads.delete(key);
                const { [key]: _closed, ...details } = state.details;
                set({ open, details });
            }
            keepOpen(block);
            saveSoon();
        },
        retryRow(block, row) {
            loadDetail(block, row);
        },
        explain,
        names,
        ask,
        gain,
        act,
        close() {
            if (clearSave()) {
                void save();
            }
            closed = true;
            // Answers still out are dropped: a run's failure would put back and save older settings.
            supersede();
            here.abort();
            stopChanges();
            listeners.clear();
        },
    };
    return api;
}

/** The Dashboards list as a screen shows it. */
export interface DashboardListState {
    readonly list: DashboardListResponse | null;
    /** When the shown list was read: the server's this visit, else the stored copy's. */
    readonly storedAt: number | null;
    readonly from: 'none' | 'stored' | 'server';
    readonly loading: boolean;
    readonly error: DashboardSourceError | null;
}

export const NO_DASHBOARD_LIST: DashboardListState = {
    list: null,
    storedAt: null,
    from: 'none',
    loading: true,
    error: null,
};

/** The list as it is known now, with how its last read went. */
export function shownList(
    copies: DashboardCopies,
    read: Pick<DashboardListState, 'loading' | 'error'>,
): DashboardListState {
    const { list } = copies.known();
    return list === null || list.rows === null
        ? { ...NO_DASHBOARD_LIST, loading: read.loading, error: read.error ?? copies.listRefusal() }
        : {
              list: { schema: 1, dashboards: [...list.rows] },
              storedAt: list.readAt,
              from: list.asked === 0 ? 'stored' : 'server',
              loading: read.loading,
              error: read.error?.kind === 'refused' ? null : read.error,
          };
}

/** Whether the list shown is offline: its last read got no list, for any reason but a refusal. */
export const listOffline = ({ error }: Pick<DashboardListState, 'error'>): boolean =>
    error !== null && error.kind !== 'refused';

/**
 * Reads the Dashboards list: what is known of it at once (`onState`), then the server's, again while its
 * answers settle nothing. A refusal (the flag off, say) drops what showed; no answer keeps the list
 * with its time. `last` is the failure shown: it stays until this read is answered, so an offline
 * list doesn't look current while it is read again.
 */
export async function readDashboardList(
    source: Pick<DashboardSource, 'list'>,
    copies: DashboardCopies,
    onState: (state: DashboardListState) => void,
    options: { readonly now?: () => number; readonly last?: DashboardSourceError | null } = {},
): Promise<DashboardListState> {
    const now = options.now ?? Date.now;
    const show = (loading: boolean, error: DashboardSourceError | null = null) => {
        const state = shownList(copies, { loading, error });
        onState(state);
        return state;
    };
    await copies.ready;
    show(true, options.last?.kind === 'refused' ? null : (options.last ?? null));
    for (let tries = 0; tries < READ_AGAIN_TRIES; tries += 1) {
        const asked = copies.ask();
        try {
            const { dashboards } = await source.list();
            if (!copies.hear({ kind: 'list', rows: dashboards, readAt: now() }, asked).again) {
                break;
            }
        } catch (error) {
            const refused = asError(error);
            if (!lost(refused)) {
                // A list asked for later was answered: this one's failure is old.
                return show(false, (copies.known().list?.asked ?? 0) > asked ? null : refused);
            }
            const all = refused.code === DASHBOARD_ROUTE_CODES.flagsUnavailable;
            if (!copies.hear({ kind: 'list-refused', all }, asked, { refused }).again) {
                break;
            }
        }
    }
    return show(false);
}

/**
 * Asks for the list where no screen shows it, as the shell says dashboards are off: the server's
 * refusal, not the flag the phone last read, is what takes the copies off the phone.
 */
export async function askForDashboards(
    scope: LiveDashboardSourceOptions & { readonly pages: { readonly dashboards: DashboardCopies } },
): Promise<void> {
    await readDashboardList(createLiveDashboardSource(scope), scope.pages.dashboards, () => {});
}

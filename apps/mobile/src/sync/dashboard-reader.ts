import {
    DASHBOARD_ROUTE_CODES,
    type BlockAnswer,
    type DashboardAudience,
    type DashboardListResponse,
    type DashboardResponse,
    type DashboardRunBody,
    type DashboardRunResponse,
    type DashboardState,
    type DashboardSummary,
} from '@socio/shared/dashboards/api';
import { tableRowKey } from '@socio/shared/dashboards/blocks';
import { readDashboardDefinition, type DashboardParam, type ReadDefinition } from '@socio/shared/dashboards/definition';
import { acceptParam, rememberedParams, resolveParams } from '@socio/shared/dashboards/params';
import type { ParamValue, ParamValues } from '@socio/shared/dashboards/resolve';

import { type DashboardCopies, pairedRun, type StoredDashboard, type StoredDashboardList } from './dashboard-copies';
import { type DashboardAction, type DashboardSource, DashboardSourceError } from './dashboard-source';

// One dashboard while a screen shows it (CB-452), under Node:
// - `open()` shows the stored copy at once (the definition, and the last run
//   only when it ran with that definition's version), then reads the
//   definition with its ETag (a 304 keeps the stored one), then runs. A run
//   isn't asked again when the stored one ran with the same choices less than
//   `RUN_REUSE_MS` ago: the runs share a per-person limit with the data
//   routes, so coming back to the screen doesn't spend it.
// - Offline (no answer), the stored copy stays, with its run's time.
// - `refresh()` (pull to refresh) reads the definition again and runs with
//   `fresh: true`, skipping the server's cache.
// - `choose()` changes a parameter and runs again; the parameters kept for
//   the person (`remember: "person"`, the default) and each table's open rows
//   are saved with `PUT /state`, `STATE_DEBOUNCE_MS` after the last change.
// - `toggleRow()` opens a table row and reads its detail (`POST /detail`,
//   keyed by `tableRowKey`), in memory only; rows the person's state keeps
//   open read theirs after each run.
// - A run that answers another definition version than the one shown reads
//   the definition again once; until they agree no run shows. A row's detail
//   of another version than the shown run's is dropped, and the definition is
//   read and run again (once per version it answered), so a breakdown never
//   shows under another version's headings.
// - The settings shown with a run are the ones it ran with, and a run's
//   choices go into the copy's remembered state, so an offline reopen shows
//   the figures with the settings that made them. A choice shows in `asked`
//   while its run is out; the run's answer makes it `params`, and a run that
//   fails puts it back, so the settings never label figures of others.
// - A Space the person lost (the copies' `dropSpace`) clears the screen at
//   once, and an answer to a read begun before that drop is neither kept
//   nor shown (`mark`, `droppedSince`).
// - `ask()` and `act()` publish the dashboard, return it to draft, unshare or
//   share it, online only and never queued. `ask` reads it again first, so the
//   question is about what the server has now. What `act` is answered shows
//   at once, and replaces the copy and the list's row (the copies' `replace`),
//   even when the screen closed meanwhile; a read begun before it is dropped.
//   A failed action reads the dashboard again, and only that read says
//   whether it is still the person's: a refusal to an action never drops it.
// No React Native: tests/sync runs it under Node.

/** A stored run with the same choices this recent is shown, not run again. */
export const RUN_REUSE_MS = 60_000;
/** How long the person's choices settle before they are saved. */
export const STATE_DEBOUNCE_MS = 800;

/** How often an action reads a dashboard that others keep changing before it gives up. */
const READ_AGAIN_TRIES = 3;

/** A table row's detail, as the screen shows it. */
export type RowDetail =
    | { readonly status: 'loading' }
    | { readonly status: 'ready'; readonly answer: BlockAnswer }
    | { readonly status: 'failed'; readonly error: DashboardSourceError };

/** The key of a row's detail: its block and row key. */
export const detailKey = (block: string, row: string) => `${block}\u0000${row}`;

export interface DashboardReadState {
    /** The dashboard's answer shown (stored or the server's); null before any. */
    readonly dashboard: DashboardResponse | null;
    /** Its definition, read as a client reads it; null before any, or when it can't be read. */
    readonly definition: ReadDefinition | null;
    /** A definition this build can't read at all (a newer schema). */
    readonly unreadable: boolean;
    /** The run shown, always of `dashboard`'s version; null while none is. */
    readonly run: DashboardRunResponse | null;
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
    /** The last read's or run's failure; what shows is the copy from before it. */
    readonly error: DashboardSourceError | null;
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
          /** How many of those can't read all its data. */
          readonly withoutData: number;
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
const othersOf = ({ people, withoutData }: DashboardAudience) => ({ others: Math.max(0, people - 1), withoutData });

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
    /** Changes a parameter: runs again, and saves it when it is kept for the person. */
    choose(name: string, value: ParamValue): void;
    /** Opens or closes a table row, reading its detail when it opens. */
    toggleRow(block: string, row: string): void;
    /** Reads an open row's detail again (after a failure). */
    retryRow(block: string, row: string): void;
    /** Reads the dashboard again, and who sees it, before asking the person to confirm an action. */
    ask(action: DashboardAction): Promise<DashboardAsk>;
    /** How many others would see it in a Space, and how many of those can't read all its data; null when not counted. */
    gain(spaceId: string): Promise<{ readonly others: number; readonly withoutData: number } | null>;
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
    /** Where the person opened it from: its Space, null for a personal one; undefined when unknown (a link). */
    readonly spaceId: string | null | undefined;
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
    error: null,
    refused: null,
    open: {},
    details: {},
};

/**
 * Each workspace's list refusals, counted (by its copies, else its source): a list read begun before
 * one shows and keeps nothing, so an older answer never brings back a list the server refused.
 */
const listLosses = new WeakMap<object, number>();

/**
 * Each workspace's list reads, in order: a count that moves as one begins and as one's answer shows,
 * and the newest read answered. An answer to a read begun before that one is old.
 */
interface ListReads {
    count: number;
    answered: {
        readonly began: number;
        readonly at: number;
        /** The copies' count as it began. */
        readonly since: number;
        readonly list: DashboardListResponse;
        readonly storedAt: number;
    } | null;
}
const listReads = new WeakMap<object, ListReads>();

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
    const { source, copies, id } = options;
    const onError = options.onError ?? (() => {});
    const now = options.now ?? Date.now;
    const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
    const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
    let state: DashboardReadState = EMPTY;
    const listeners = new Set<() => void>();
    let closed = false;
    let opened: Promise<void> | null = null;
    /** The stored copy as last kept, with its Space. */
    let stored: StoredDashboard | null = null;
    let spaceId = options.spaceId;
    /** This visit's choices: once the person chooses, every setting as the sheet showed it, with the change. */
    let chosen: ParamValues = {};
    /** The tables whose open rows the person changed this visit: the server's state rules the rest. */
    const toggled = new Set<string>();
    /** The latest run asked; an answer to an older one is dropped. */
    let runs = 0;
    /** Each detail's latest read, by `detailKey`. */
    const detailReads = new Map<string, number>();
    let reads = 0;
    /** The state save waiting: parameters, and the tables whose open rows changed. */
    let pendingParams = false;
    const pendingOpen = new Set<string>();
    let saveTimer: unknown = null;
    /** Saves queue per workspace (its copies, else the source) and dashboard, across readers. */
    const saveOwner: object = copies ?? source;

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

    /** The drops and replacements so far, taken as a read begins. */
    const mark = () => copies?.mark() ?? taken;
    /** Whether an action replaced the dashboard after `since`: with no copies, one of this reader's. */
    const replacedSince = (since: number) => (copies === null ? taken > since : copies.replacedSince(id, since));
    /** The server answered for the dashboard, so it was the person's: a refusal to anything asked before is old. */
    const heard = <T>(answer: T): T => {
        copies?.hear(id);
        return answer;
    };
    /** Whether a refusal to something asked at `since` is old news: the dashboard was read or changed after it. */
    const isOld = (since: number) => replacedSince(since) || (copies !== null && copies.heardSince(id, since));
    /** Whether the dashboard's Space (`where`, else the one known) was dropped since `since`. */
    const droppedSince = (since: number, where?: string | null) =>
        copies !== null &&
        ((where !== undefined && copies.droppedSince(where, since, id)) ||
            copies.droppedSince(spaceId ?? null, since, id));
    /** Changes as the dashboard is lost (`forget`): a read or write begun before it applies nothing. */
    let generation = 0;
    /** The version last read or kept here; 0 for none. */
    const storedVersion = () => stored?.dashboard.dashboard.version ?? 0;
    /** Changes as an action's answer shows (`take`): a definition read before it applies nothing. */
    let taken = 0;

    /**
     * Whether the dashboard was lost since `gen`. A copy written meanwhile may have landed after the
     * loss dropped it, so it goes again.
     */
    async function lostSince(gen: number) {
        if (gen === generation) {
            return false;
        }
        if (copies !== null && spaceId !== undefined) {
            await copies.drop(spaceId, id).catch(onError);
        }
        return true;
    }

    /** Versions a detail answered that the definition was read again for. */
    const refreshedFor = new Set<number>();

    /** The dashboard is no longer the person's: nothing of it shows, and answers in flight are dropped. */
    function forget(refused: DashboardSourceError) {
        stored = null;
        generation += 1;
        runs += 1;
        detailReads.clear();
        set({ ...EMPTY, opening: false, refused });
    }

    /** The dashboard isn't the person's to read now (a refused read, run or detail): its copy goes too. */
    async function lose(refused: DashboardSourceError) {
        forget(refused);
        // Counted and told: another reader of it (another tab) clears too, and keeps nothing begun before.
        await copies?.lose(spaceId, id, refused).catch(onError);
    }

    /**
     * A refusal meaning the dashboard isn't the person's now, to a request begun at `gen`: it goes, even
     * after this reader closed (its copy and every other reader of it; this screen only while open).
     * False for any other failure, or one begun before an earlier loss. One to a request sent at `since`,
     * when the server has answered for the dashboard after it, is old news: the dashboard is read
     * again, and that says whether it goes ('again').
     */
    async function refused(
        failed: DashboardSourceError,
        gen: number,
        since: number,
    ): Promise<'gone' | 'again' | false> {
        if (!lost(failed) || gen !== generation) {
            return false;
        }
        if (isOld(since)) {
            // Not waited for: a save's refusal comes from the queue this read waits on.
            void readAgain();
            return 'again';
        }
        if (closed) {
            await copies?.lose(spaceId, id, failed).catch(onError);
        } else {
            await lose(failed);
        }
        return 'gone';
    }

    /** The server's answer with this visit's toggled tables' open rows, as the screen shows them. */
    const withToggled = (response: DashboardResponse): DashboardResponse =>
        toggled.size === 0
            ? response
            : {
                  ...response,
                  state: {
                      params: response.state?.params ?? {},
                      open: {
                          ...response.state?.open,
                          ...Object.fromEntries([...toggled].map((block) => [block, [...(state.open[block] ?? [])]])),
                      },
                  },
              };

    const spaceLost = () =>
        new DashboardSourceError('refused', 'The Space was lost.', 403, DASHBOARD_ROUTE_CODES.forbidden);

    const stopDrops =
        copies?.onDropSpace((dropped) => {
            if (closed) {
                return;
            }
            if (dropped === null) {
                // Every dashboard went (the workspace turned them off): as the refusal that dropped them.
                forget(
                    new DashboardSourceError(
                        'refused',
                        'Dashboards are off.',
                        404,
                        DASHBOARD_ROUTE_CODES.flagsUnavailable,
                    ),
                );
            } else if (spaceId === dropped) {
                forget(spaceLost());
            }
        }) ?? (() => {});

    // Another reader of this dashboard was refused it: so is this one.
    const stopLosses =
        copies?.onLose((lost, refused) => {
            if (!closed && lost === id && state.refused === null) {
                forget(refused);
            }
        }) ?? (() => {});

    /** Another reader's action changed this dashboard: this one shows it too. */
    const stopReplaces =
        copies?.onReplace((next, by) => {
            if (!closed && by !== api && next.dashboard.dashboard.id === id) {
                rerun(...take(next));
            }
        }) ?? (() => {});

    /**
     * Shows the dashboard as an action left it, dropping reads and runs begun before. Returns the
     * settings that showed, for a run of the newer version to keep, and whether a run was out.
     */
    function take(next: StoredDashboard): [shown: ParamValues | null, again: boolean] {
        const shown = state.run === null ? null : (state.asked ?? state.params);
        const again = state.running;
        taken += 1;
        runs += 1;
        detailReads.clear();
        stored = {
            ...next,
            dashboard: withToggled(next.dashboard),
            run: stored?.run ?? null,
            asked: stored?.asked ?? null,
            ranAt: stored?.ranAt ?? null,
        };
        spaceId = next.dashboard.dashboard.spaceId;
        show(stored.dashboard, stored.run, 'server');
        set({ opening: false, running: false, asked: null, error: null, refused: null, details: {} });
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

    /** The newest version known of the dashboard, this reader's or another's. */
    const newest = () => Math.max(copies?.newest(id) ?? 0, storedVersion());

    /**
     * The server's answer to an action, or to a read for one begun at `since`: shown here, kept (even once
     * this reader closed), and told to the list and the other readers. False, and nothing changes, when
     * the dashboard was lost since or a newer version of it is known.
     */
    async function apply(response: DashboardResponse, tag: string | null, since: number): Promise<boolean> {
        const { version, spaceId: where } = response.dashboard;
        if (droppedSince(since, where) || newest() > version) {
            return false;
        }
        const took = take({
            v: 1,
            kind: 'dashboard',
            dashboard: response,
            tag,
            run: null,
            asked: null,
            ranAt: null,
            storedAt: now(),
        });
        const writing = stored === null ? undefined : copies?.replace(stored, api);
        rerun(...took);
        await writing?.catch(onError);
        return true;
    }

    /** Reads the dashboard again for an action, even once this reader closed. Returns why it couldn't. */
    async function readAgain(): Promise<DashboardSourceError | null> {
        // As `readDefinition`: a save still out lands first.
        await saveQueues
            .get(saveOwner)
            ?.get(id)
            ?.catch(() => {});
        const gen = generation;
        // An answer older than what an action or another screen learned meanwhile says nothing about now: ask again.
        for (let tries = 0; tries < READ_AGAIN_TRIES; tries += 1) {
            const since = mark();
            const took = taken;
            try {
                const read = heard(await source.read(id, stored?.tag ?? null));
                if (gen !== generation) {
                    return state.refused ?? spaceLost();
                }
                if (droppedSince(since, read.status === 'fresh' ? read.response.dashboard.spaceId : undefined)) {
                    return spaceLost();
                }
                if (read.status === 'fresh') {
                    if (await apply(read.response, read.tag, since)) {
                        return null;
                    }
                } else if (took === taken && newest() <= storedVersion()) {
                    set({ from: 'server', error: null, refused: null });
                    return null;
                }
            } catch (error) {
                const failed = asError(error);
                if (lost(failed) && gen === generation && isOld(since)) {
                    continue;
                }
                if (!(await refused(failed, gen, since)) && gen === generation) {
                    set({ error: failed });
                }
                return failed;
            }
        }
        return new DashboardSourceError('failed', 'The dashboard kept changing.');
    }

    async function ask(action: DashboardAction): Promise<DashboardAsk> {
        const version = state.dashboard?.dashboard.version;
        const failed = await readAgain();
        if (failed !== null) {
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
        let withoutData = 0;
        try {
            const counted = othersOf(await source.audience(id, publishing ? 'published' : undefined));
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
            return othersOf(await source.audience(id, { space }));
        } catch {
            return null;
        }
    }

    async function act(action: DashboardAction, baseVersion: number, to?: string): Promise<DashboardActOutcome> {
        const since = mark();
        try {
            const response = await source.act(id, action, baseVersion, to);
            // The answer carries no ETag: the next read takes the dashboard whole.
            if (!(await apply(response, null, since)) && !droppedSince(since, response.dashboard.spaceId)) {
                // Changed again before the answer came: show what it is now.
                await readAgain();
            }
            return { status: 'done' };
        } catch (error) {
            const failure = asError(error);
            // The answer may have been lost after the server took it: the dashboard itself says.
            const unread = await readAgain();
            const now = stored?.dashboard.dashboard;
            return unread === null && now !== undefined && isDone(now, action, to)
                ? { status: 'done' }
                : { status: 'failed', error: failure };
        }
    }

    /** Shows a dashboard's answer, with its run when it ran with that version. */
    function show(dashboard: DashboardResponse, run: DashboardRunResponse | null, from: 'stored' | 'server') {
        const definition = readDashboardDefinition(dashboard.dashboard.definition);
        const kept = dashboard.state?.open ?? {};
        const paired = pairedRun(run, dashboard.dashboard.version);
        set({
            dashboard,
            definition,
            unreadable: definition === null,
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

    /** Keeps a copy read since `since`; false when its Space was dropped since (nothing kept). */
    async function keep(next: StoredDashboard, since: number): Promise<boolean> {
        if (copies === null || closed) {
            stored = next;
            return true;
        }
        const where = next.dashboard.dashboard.spaceId;
        if (droppedSince(since, where)) {
            return false;
        }
        stored = next;
        try {
            // `put` drops a copy from where it was, unless a newer one is kept already.
            spaceId = where;
            return await copies.put(where, id, next, since);
        } catch (error) {
            onError(error);
            return true;
        }
    }

    /** The stored copy, and where it was looked for last. */
    async function readStored(): Promise<{ copy: StoredDashboard | null; where: string | null | undefined }> {
        let where = spaceId;
        if (copies === null) {
            return { copy: null, where };
        }
        try {
            if (where === undefined) {
                // A link names no Space: the stored list knows where it was.
                const list = await copies.readList();
                const row = list?.list.dashboards.find((summary) => summary.id === id);
                // Not in it (a link's copy kept without a visit to the list): where the copy was kept.
                where = row === undefined ? ((await copies.locate(id)) ?? null) : row.spaceId;
            }
            const copy = await copies.read(where, id);
            // Opened from where it was before it moved (unshared since): its copy says where it is.
            const at = copy === null ? await copies.locate(id) : undefined;
            return at === undefined || at === where ? { copy, where } : { copy: await copies.read(at, id), where: at };
        } catch (error) {
            onError(error);
            return { copy: null, where };
        }
    }

    /** Reads the definition with the stored ETag. Returns whether it changed. */
    async function readDefinition(): Promise<'changed' | 'unchanged' | 'failed'> {
        const since = mark();
        const gen = generation;
        const took = taken;
        // A save still out (this reader's, or one a closed reader sent on leaving) lands first: read
        // before it, the server answers the settings it replaces. The stored copy already shows.
        await saveQueues
            .get(saveOwner)
            ?.get(id)
            ?.catch(() => {});
        if (closed || gen !== generation) {
            return 'failed';
        }
        const known = newest();
        try {
            const read = heard(await source.read(id, stored?.tag ?? null));
            // Lost meanwhile (a refused run or detail): an answer to a read begun before applies nothing.
            if (closed || gen !== generation) {
                return 'failed';
            }
            if (droppedSince(since, read.status === 'fresh' ? read.response.dashboard.spaceId : undefined)) {
                forget(spaceLost());
                return 'failed';
            }
            if (read.status === 'unchanged' && stored !== null) {
                set({ from: 'server', error: null, refused: null });
                return 'unchanged';
            }
            if (read.status === 'fresh' && newest() > known && read.response.dashboard.version < newest()) {
                // An action, or a read that crossed this one, brought a newer version: this older one shows nowhere.
                if (storedVersion() < newest()) {
                    await readAgain();
                }
                return 'failed';
            }
            if (read.status === 'fresh') {
                const run = stored?.run ?? null;
                const next: StoredDashboard = {
                    v: 1,
                    kind: 'dashboard',
                    // This visit's toggles stay in the copy until their save lands.
                    dashboard: withToggled(read.response),
                    tag: read.tag,
                    run,
                    asked: stored?.asked ?? null,
                    ranAt: stored?.ranAt ?? null,
                    storedAt: now(),
                };
                // Checked again after the write: the Space may have gone while it was kept.
                if (!(await keep(next, since)) || droppedSince(since, read.response.dashboard.spaceId)) {
                    forget(spaceLost());
                    return 'failed';
                }
                if (closed || (await lostSince(gen)) || storedVersion() > read.response.dashboard.version) {
                    return 'failed';
                }
                show(read.response, run, 'server');
                set({ error: null, refused: null });
                return 'changed';
            }
            return 'failed';
        } catch (error) {
            const failed = asError(error);
            if ((await refused(failed, gen, since)) || closed || gen !== generation || took !== taken) {
                return 'failed';
            }
            set({ error: failed });
            return 'failed';
        }
    }

    async function run(fresh: boolean, retried = false, shown: ParamValues | null = null): Promise<void> {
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
        const n = ++runs;
        const since = mark();
        const gen = generation;
        set({ running: true, asked: sameValues(state.params, params) ? null : params });
        try {
            const answer = heard(
                await source.run(id, { params: sentParams(params), ...(fresh ? { fresh: true } : {}) }),
            );
            if (closed || n !== runs) {
                return;
            }
            if (droppedSince(since)) {
                forget(spaceLost());
                return;
            }
            if (answer.version !== state.dashboard?.dashboard.version) {
                // Saved since the definition was read: read it again, once, then show the run if they agree.
                if (!retried && (await readDefinition()) === 'changed') {
                    return run(fresh, true, shown ?? (fresh ? params : null));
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
                details: {},
            });
            detailReads.clear();
            if (stored !== null) {
                // The run's choices go into the copy's remembered state too (the save sends them),
                // so a reopen offline shows these figures with these settings.
                const next: StoredDashboard = {
                    ...stored,
                    dashboard: withChoices(stored.dashboard, def, params),
                    run: answer,
                    asked: params,
                    ranAt: now(),
                    storedAt: now(),
                };
                if (!(await keep(next, since)) || droppedSince(since)) {
                    forget(spaceLost());
                    return;
                }
                if (await lostSince(gen)) {
                    return;
                }
            }
            loadOpenDetails();
        } catch (error) {
            const failed = asError(error);
            // Refused for the dashboard: nothing of it shows or stays on the phone, with no read first,
            // even from a run a newer one superseded or a closed reader's (the refusal is the dashboard's).
            const refusal = await refused(failed, gen, since);
            if (refusal === 'gone') {
                return;
            }
            // A closed reader's run takes no other failure: its rollback would save over a newer screen's.
            if (closed || n !== runs) {
                return;
            }
            putBack();
            set({ running: false, asked: null, ...(refusal === 'again' ? {} : { error: failed }) });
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
                    void loadDetail(block, key);
                }
            }
        }
    }

    async function loadDetail(block: string, row: string) {
        const key = detailKey(block, row);
        const n = ++reads;
        const gen = generation;
        detailReads.set(key, n);
        set({ details: { ...state.details, [key]: { status: 'loading' } } });
        const settle = (detail: RowDetail) => {
            if (detailReads.get(key) === n) {
                set({ details: { ...state.details, [key]: detail } });
            }
        };
        const since = mark();
        const shown = state.run?.version;
        try {
            // The row is the shown run's: its detail runs with that run's values.
            const answer = await source.detail(id, {
                block,
                row,
                params: sentParams(state.run?.params ?? state.params),
            });
            if (closed || detailReads.get(key) !== n || droppedSince(since)) {
                return;
            }
            if (answer.version !== shown || answer.version !== state.run?.version) {
                // Saved since the shown run: its breakdown may not fit these headings. Read and run again, once per version.
                detailReads.delete(key);
                const { [key]: _stale, ...details } = state.details;
                if (refreshedFor.has(answer.version)) {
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
                refreshedFor.add(answer.version);
                set({ details });
                // The settings shown, taken before the read: the run again keeps them, as a refresh does.
                const shown = state.run !== null ? state.params : null;
                if ((await readDefinition()) !== 'failed') {
                    await run(false, false, shown);
                } else if (
                    !closed &&
                    gen === generation &&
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
            settle({ status: 'ready', answer: answer.answer });
        } catch (error) {
            const failed = asError(error);
            // Refused for the dashboard: it goes even when the row was closed or read again meanwhile.
            if ((await refused(failed, gen, since)) === 'gone') {
                return;
            }
            settle({ status: 'failed', error: failed });
        }
    }

    function saveSoon() {
        if (saveTimer !== null) {
            clearTimer(saveTimer);
        }
        saveTimer = setTimer(() => {
            saveTimer = null;
            void save();
        }, STATE_DEBOUNCE_MS);
    }

    async function save() {
        const def = state.definition;
        if (def === null || (!pendingParams && pendingOpen.size === 0)) {
            return;
        }
        const body: { params?: NonNullable<DashboardRunBody['params']>; open?: Record<string, string[]> } = {};
        if (pendingParams) {
            // The person's choices as they stand: one whose run failed was put back (`putBack`).
            body.params = sentParams(rememberedParams(def, valuesFor(def, state.dashboard)));
        }
        if (pendingOpen.size > 0) {
            body.open = Object.fromEntries([...pendingOpen].map((block) => [block, [...(state.open[block] ?? [])]]));
        }
        pendingParams = false;
        pendingOpen.clear();
        if (body.params !== undefined && Object.keys(body.params).length === 0 && body.open === undefined) {
            return;
        }
        // One save at a time per dashboard, this reader's and any other's (a reopen while one is out),
        // in the order they were made: an older save never lands last.
        const gen = generation;
        await queueSave(saveOwner, id, async () => {
            const since = mark();
            try {
                // Remembering is a convenience: a failed save leaves the screen as it is,
                await source.saveState(id, body);
            } catch (error) {
                const failed = asError(error);
                // unless it says the dashboard isn't the person's now: then it goes, as on any refusal,
                // even once the screen closed (a save flushed on leaving).
                if (await refused(failed, gen, since)) {
                    return;
                }
                onError(error);
            }
        });
    }

    /** Keeps the open rows in the copy too, so a reopen offline shows them as the person left them. */
    function keepOpen() {
        if (stored === null) {
            return;
        }
        const dashboard: DashboardResponse = {
            ...stored.dashboard,
            state: {
                params: stored.dashboard.state?.params ?? {},
                open: Object.fromEntries(Object.entries(state.open).map(([block, rows]) => [block, [...rows]])),
            },
        };
        const gen = generation;
        void keep({ ...stored, dashboard, storedAt: now() }, mark()).then(() => lostSince(gen));
    }

    async function openNow() {
        const since = mark();
        const gen = generation;
        const took = taken;
        const { copy, where } = await readStored();
        if (closed || gen !== generation) {
            return;
        }
        // Another reader's action showed meanwhile: the copy read is from before it.
        const older = took !== taken;
        if (!older) {
            spaceId = where;
        }
        if (copy !== null && !older && droppedSince(since, copy.dashboard.dashboard.spaceId)) {
            // Its Space went while the copy was read: nothing of it shows.
            forget(spaceLost());
            return;
        }
        if (copy !== null && !older) {
            stored = copy;
            show(copy.dashboard, copy.run, 'stored');
        }
        const read = await readDefinition();
        if (closed) {
            return;
        }
        if (read === 'failed') {
            set({ opening: false });
            // The stored run's open rows read their details too, so each settles (offline: failed, with Retry).
            loadOpenDetails();
            return;
        }
        set({ opening: false });
        const params = valuesFor(state.definition, state.dashboard);
        const recent =
            stored !== null &&
            state.run !== null &&
            stored.ranAt !== null &&
            now() - stored.ranAt < RUN_REUSE_MS &&
            sameValues(stored.asked, params);
        if (recent) {
            loadOpenDetails();
            return;
        }
        await run(false);
    }

    const api: DashboardReader = {
        state: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        open() {
            opened ??= openNow().catch((error: unknown) => {
                onError(error);
                set({ opening: false, error: asError(error) });
            });
            return opened;
        },
        async refresh() {
            await opened;
            // The settings shown, taken before the read: a newer definition drops the run they label,
            // and they still hold where the new definition takes them (`resolveParams` checks each).
            const shown = state.run !== null ? state.params : null;
            const read = await readDefinition();
            if (read !== 'failed') {
                await run(true, false, shown);
            }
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
                void loadDetail(block, row);
            } else {
                detailReads.delete(key);
                const { [key]: _closed, ...details } = state.details;
                set({ open, details });
            }
            pendingOpen.add(block);
            keepOpen();
            saveSoon();
        },
        retryRow(block, row) {
            void loadDetail(block, row);
        },
        ask,
        gain,
        act,
        close() {
            if (saveTimer !== null) {
                clearTimer(saveTimer);
                saveTimer = null;
                void save();
            }
            closed = true;
            // Answers still out are dropped: a run's failure would put back and save older settings.
            runs += 1;
            stopDrops();
            stopLosses();
            stopReplaces();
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

/** A list's answer with the rows a read that crossed it (answered after `began`) has in a newer version. */
function withNewer(list: DashboardListResponse, answered: ListReads['answered'], began: number): DashboardListResponse {
    if (answered === null || answered.at < began) {
        return list;
    }
    const known = new Map(answered.list.dashboards.map((row) => [row.id, row]));
    const dashboards = list.dashboards.map((row) => {
        const other = known.get(row.id);
        return other !== undefined && other.version > row.version ? other : row;
    });
    return { ...list, dashboards };
}

/**
 * Reads the Dashboards list: the stored copy at once (`onState`), then the server's, which is kept.
 * A refusal (the flag off, say) drops what showed; no answer keeps the stored copy with its time.
 */
export async function readDashboardList(
    source: Pick<DashboardSource, 'list'>,
    copies: Pick<
        DashboardCopies,
        'readList' | 'putList' | 'keepListed' | 'dropList' | 'mark' | 'droppedSince' | 'current'
    > | null,
    onState: (state: DashboardListState) => void,
    options: {
        readonly now?: () => number;
        readonly onError?: (error: unknown) => void;
        /** What shows now (a pull to refresh): kept when the read gets no answer, and the stored copy isn't read. */
        readonly shown?: DashboardListState;
    } = {},
): Promise<DashboardListState> {
    const now = options.now ?? Date.now;
    const onError = options.onError ?? (() => {});
    let state: DashboardListState = options.shown ?? NO_DASHBOARD_LIST;
    const owner: object = copies ?? source;
    const losses = listLosses.get(owner) ?? 0;
    const reads = listReads.get(owner) ?? { count: 0, answered: null };
    listReads.set(owner, reads);
    reads.count += 1;
    const began = reads.count;
    /** What a read begun after this one was answered: this one's answer, or its failure, is old. */
    const newer = () => (reads.answered !== null && reads.answered.began > began ? reads.answered : null);
    // Taken before anything is read: a Space dropped while the stored list or the server's is read stays gone.
    const since = copies?.mark() ?? 0;
    const superseded = () => (listLosses.get(owner) ?? 0) !== losses;
    const set = (next: DashboardListState) => {
        // Refused since this read began: what it read shows nothing.
        if (superseded()) {
            return;
        }
        // A dashboard an action changed since this read began shows as the action left it.
        state = next.list === null || copies === null ? next : { ...next, list: copies.current(next.list, since) };
        onState(state);
    };
    const kept = (list: DashboardListResponse) =>
        copies === null
            ? list
            : { ...list, dashboards: list.dashboards.filter((row) => !copies.droppedSince(row.spaceId, since)) };
    if (copies !== null && options.shown === undefined) {
        const stored = await copies.readList().catch((error: unknown) => {
            onError(error);
            return null;
        });
        if (stored !== null && newer() === null) {
            set({ list: kept(stored.list), storedAt: stored.storedAt, from: 'stored', loading: true, error: null });
        }
    }
    /**
     * Shows the last answered read's list, not this one's: the stored one, which actions and lost Spaces
     * have changed since. `failed` shows with it unless that read began after this one.
     */
    const showAnswered = async (failed: DashboardSourceError | null) => {
        let answered: ListReads['answered'];
        let stored: StoredDashboardList | null | undefined;
        let mark: number;
        do {
            answered = reads.answered!;
            mark = copies?.mark() ?? 0;
            stored = await copies?.readList().catch(() => null);
            // Another read answered while the stored list was read: that one shows.
        } while (reads.answered !== answered);
        const { list, storedAt, since: from } = answered;
        const found = stored?.storedAt === storedAt ? stored.list : null;
        const lostAfter = found === null ? from : mark;
        set({
            list: {
                ...(found ?? list),
                dashboards: (found ?? list).dashboards.filter((row) => !copies?.droppedSince(row.spaceId, lostAfter)),
            },
            storedAt,
            from: 'server',
            loading: false,
            error: newer() === null ? failed : null,
        });
        return state;
    };
    const asked = now();
    try {
        const answered = await source.list();
        const answer = withNewer(answered, reads.answered, began);
        const at = now();
        const list = kept(answer);
        if (superseded()) {
            return state;
        }
        if (newer() !== null) {
            return await showAnswered(null);
        }
        reads.count += 1;
        reads.answered = { began, at: reads.count, since, list, storedAt: at };
        set({ list, storedAt: at, from: 'server', loading: false, error: null });
        await copies?.putList({ v: 1, kind: 'list', list, storedAt: at }, since).catch(onError);
        if (newer() === null) {
            const listed = copies?.current(answer, since).dashboards ?? [];
            await copies
                ?.keepListed(new Map(listed.map((row) => [row.id, row.spaceId])), asked, () => newer() !== null)
                .catch(onError);
        }
        if (copies !== null && superseded() && newer() === null) {
            // A refusal came while it was written: it goes again.
            await copies.dropList().catch(onError);
        }
    } catch (error) {
        const failed = asError(error);
        const other = reads.answered;
        if (newer() !== null || (failed.kind !== 'refused' && other !== null && other.at > began)) {
            // Another read was answered meanwhile: what showed before it never comes back, and a refusal
            // of one asked before it is old.
            return await showAnswered(failed);
        }
        if (lost(failed)) {
            listLosses.set(owner, (listLosses.get(owner) ?? 0) + 1);
        }
        if (copies !== null && lost(failed)) {
            // Not the person's to see now: the stored list goes too, so an offline reopen shows none
            // (and with the flag off, every dashboard's copy).
            await copies.dropList(failed.code === DASHBOARD_ROUTE_CODES.flagsUnavailable).catch(onError);
        }
        if (lost(failed)) {
            // This refusal is the newest word: it shows whatever began before it.
            state = { ...NO_DASHBOARD_LIST, loading: false, error: failed };
            onState(state);
            return state;
        }
        set(
            failed.kind === 'refused'
                ? { ...NO_DASHBOARD_LIST, loading: false, error: failed }
                : { ...state, loading: false, error: failed },
        );
    }
    return state;
}

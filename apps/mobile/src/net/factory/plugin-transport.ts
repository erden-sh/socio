import { AbortedError, NetworkError } from '../errors';
import { readJson } from '../read-body';

import { askedForm, askedQuestions, clip, readRequest, requestText } from './plugin-details';
import { bind, type PluginSession, waitOn } from './plugin-session';
import { brokerTaskId, qualifiedTaskId, taskMachine } from './task-ids';
import { APP_WORDS_HEADER, APP_WORDS_LASTING, type BrokerConnection, steadyNow } from './waiting';

// The Factory app's reads through the Factory plugin on the workspace (socio-78 PR 6), in place of the broker's own
// phone API that the app once reached through Cloudflare Access. Every screen's client (waiting.ts, work.ts, …) still asks for the broker's
// paths through `call`; this transport answers them from the plugin (socio-plugins factory/plugin/src/server/phone.ts
// and app-call.ts), so the clients and their tests stay as they are:
//
// - **Views** (`/api/waiting`, `/api/work`, `/api/sessions`, `/api/accounts`, `/api/projects`) read
//   `GET /api/app/<view>`: what every machine this person keeps last pushed, joined. Each list's items come with
//   their `machine`; anything else a machine sent is under `byMachine`, and is put back at the top here (the first
//   machine's, and a list of plain values joined), so a view reads as the broker's would. With no machine, each
//   view's lists are empty. The `machines` it lists (when each last pushed, and whether that is stale) are kept
//   for the screens (`machines()`).
// - **What a push leaves out** is read back from its machine (plugin-details.ts): an approval's whole request
//   (its text, an AskUserQuestion's questions, an elicitation's form), kept while it waits, and a session's last
//   reply, kept while its state does. A question or form whose request can't be read is left unreadable (the Inbox
//   counts it) rather than shown as a permission. An open Claude sign-in is pushed as a flag with its account
//   (socio-plugins#287): its page is read from its machine (`signin`), kept in memory while it is listed.
// - **Approval ids** are each broker's own count, so two machines can both have approval 1: the views name each
//   approval by an id of this connection's (`approvalId`), and a request about one goes to its machine by its own.
// - **Task ids** are each broker's own count too, so two machines can both have `t-2`: every task id the views and
//   reads hand the screens carries its machine (task-ids.ts, `t-2@beastie`), and a request about a task goes to the
//   machine its id names, with the broker's own id. The screens never show one (names.ts).
// - **One item's reads** (a task's chat, an approval's whole request, a session, its transcript and one picture of
//   it) go to the one machine that holds it, `GET /api/app/<op>?machine=<m>&…`, run there by its broker and answered
//   through the plugin. A task's machine is its id's; a session's is the owner map's: one map for the plugin's run,
//   from the freshest view read that lists the session; with only one machine, that one. The plugin answers 202
//   `{ pending }` when the broker takes longer than its wait, and `GET /api/app/call?id=` asks again; a call it let
//   go (404 `no_call`) is a timeout.
// - **Machines** (`/api/live`) read the plugin's own `GET /api/live`: its board of every linked machine's latest
//   reading, which machines.ts reads as it reads a broker's Live snapshot.
// - **Changes** are the plugin's held poll, `GET /api/app/changes?since=&epoch=&wait=`: an answer newer than the
//   views read, or of a new epoch (the plugin restarted), is heard as `reconnected`, which reads every view.
// - **Actions** (socio-78 6b: answer, approve, send, ack, start, cancel, session-send, session-ack, session/upload,
//   signin-code) go the same way,
//   `POST /api/app/<op>?machine=<m>` with the broker's own body: about a task to the machine its id names, with the
//   broker's own id; about a session to the machine the owner map names; an approval by this connection's id to its
//   machine with its broker's id; a new task to the machine whose work view lists its profile and folder, its id
//   answered with that machine; a sign-in's code to the machine whose waiting list shows it open. A write is sent
//   once: one the plugin let go, or still pending, says so rather than "try again".
//
// Everything stops with the workspace scope's signal. Node-only, like the rest of src/net.

/** The views the plugin serves, and the lists each has even when no machine sent one. */
export const PLUGIN_VIEWS = {
    waiting: ['items'],
    work: ['tasks', 'profiles', 'kinds'],
    sessions: ['sessions'],
    accounts: ['accounts'],
    projects: ['projects'],
} as const satisfies Record<string, readonly string[]>;
type View = keyof typeof PLUGIN_VIEWS;

/** One item's reads, by the broker path the clients ask and the field that names the item. */
const ITEM_READS: Readonly<Record<string, { op: string; key: 'task' | 'id' }>> = {
    '/api/chat': { op: 'chat', key: 'task' },
    '/api/session': { op: 'session', key: 'id' },
    '/api/session/transcript': { op: 'session/transcript', key: 'id' },
    '/api/session/image': { op: 'session/image', key: 'id' },
};

/**
 * The broker's actions, by the path the clients post to: the op, and the body field naming what it acts on: a task
 * (its id names the machine), a session (the owner map's), an approval (this connection's id), or a profile and folder.
 */
const ACTIONS: Readonly<Record<string, { op: string; by: 'task' | 'to' | 'session' | 'id' | 'profile' | 'account' }>> =
    {
        '/api/signin-code': { op: 'signin-code', by: 'account' },
        '/api/answer': { op: 'answer', by: 'task' },
        '/api/approve': { op: 'approve', by: 'id' },
        '/api/send': { op: 'send', by: 'to' },
        '/api/ack': { op: 'ack', by: 'task' },
        '/api/start': { op: 'start', by: 'profile' },
        '/api/cancel': { op: 'cancel', by: 'task' },
        '/api/session-send': { op: 'session-send', by: 'session' },
        '/api/session-ack': { op: 'session-ack', by: 'session' },
        // One picture for a later reply, base64 in JSON (socio-plugins#285): to the session's machine.
        '/api/session/upload': { op: 'session/upload', by: 'session' },
    };

/** Where the clients' requests are addressed: a name for the route, never a host the app reaches. */
export const PLUGIN_ROUTE_ORIGIN = 'https://factory-plugin.invalid';

/** How many times a pending call is asked again, each held by the plugin up to its wait. */
export const PENDING_TRIES = 3;
/** The change poll's hold, in seconds (the plugin's most). */
export const CHANGES_WAIT_S = 20;
/** An unchanged answer back sooner than this wasn't held: the next poll waits first. */
export const CHANGES_MIN_HOLD_MS = 1_000;
/** The change poll's wait after a failed poll: doubling from the first to the last. */
export const CHANGES_RETRY_MS = [5_000, 60_000] as const;
/** How many reads of what a push leaves out go at once. */
export const DETAIL_READS_AT_ONCE = 4;
/** How long a view waits for what its push left out: past it, the view shows without it and reads again once it's in. */
export const DETAIL_WAIT_MS = 4_000;

/** A machine as the views list it: when it last pushed (the plugin's clock), and whether that is stale. */
export interface PluginMachine {
    readonly machine: string;
    readonly ageMs: number;
    readonly stale: boolean;
}

export interface PluginConnection extends BrokerConnection {
    /** The machines the last view listed, or null before any view was read. */
    machines(): readonly PluginMachine[] | null;
}

export interface PluginTransportOptions {
    readonly session: PluginSession;
    /** The workspace scope's signal: the change poll stops with it. */
    readonly signal: AbortSignal;
    /** Waits between change polls (tests pass less). */
    readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
    /** How long a view waits for its details (tests pass less). */
    readonly detailWaitMs?: number;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

// An answer this transport makes itself: its words are the app's, for people, so `call` shows them as they are.
const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', [APP_WORDS_HEADER]: '1' },
    });
/** The app's own words for an answer it could not read: a lasting failure, whatever its 502 (not a Retry). */
const unreadable = (error: string) =>
    new Response(JSON.stringify({ error }), {
        status: 502,
        headers: { 'content-type': 'application/json', [APP_WORDS_HEADER]: APP_WORDS_LASTING },
    });
/** A machine's or the plugin's own answer, passed on (its ids made the phone's): its words are not the app's. */
const relay = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const NOT_PLACED = 'That isn’t on a machine you keep in Factory. Pull to refresh.';

export function createPluginConnection({
    session,
    signal: scope,
    sleep = wait,
    detailWaitMs = DETAIL_WAIT_MS,
}: PluginTransportOptions): PluginConnection {
    /**
     * The owner map: the machines that hold each session, for one plugin run (epoch). Each view keeps its
     * latest read's placements (which machines it lists each item on), taken only from a read fresher than the one
     * it holds: a higher revision, or the same revision asked later, a total order. An item's owner is the freshest
     * placement among the views' latest reads, worked out again for the items a view's new read adds or drops, so a
     * view that no longer lists an item leaves the placements the other views still hold, and the answers' arrival
     * order never changes the outcome. A new run clears it all at once.
     */
    const owners = new Map<string, Fresh & { machines: ReadonlySet<string> }>();
    /** Each view's latest placements, and how fresh its read was: also the change poll's baseline. */
    const placed = new Map<View, Fresh & { items: ReadonlyMap<string, ReadonlySet<string>> }>();
    /** Counts the view reads asked, so an answer can be told from one asked later. */
    let asked = 0;
    let machines: PluginMachine[] | null = null;
    /** The read the machines came from, in this run. */
    let machinesFrom: Fresh | null = null;
    /** An approval's id here, by its machine and its broker's id, and back. */
    const approvalIds = new Map<string, number>();
    const approvalOf = new Map<number, { machine: string; id: number }>();
    /** What the pushes leave out, as read from the machines: an approval's request while it waits. */
    const requests = new Map<string, Promise<ReturnType<typeof readRequest>>>();
    /**
     * An open Claude sign-in's page, by its machine, account and attempt (when it opened, `at`: a renewed sign-in is
     * a new page), read while the waiting list shows it (memory only, never in a push or a log), for one plugin run,
     * with when it runs out on this phone's steady clock (`steadyNow`, as the Waiting client counts it).
     */
    const signins = new Map<string, Promise<{ url: string; until: number } | null>>();
    type Reply = { text: string; more: boolean; ask?: Json | null };
    /** A session's last reply, clipped, and what it asks (socio-231), for the one state it is in, by its machine and id. */
    const replies = new Map<
        string,
        {
            state: string;
            read: Promise<Reply | null>;
            settled: boolean;
            /** Whether its reply said the session asks something this phone can answer, read again each time (socio-231). */
            asks: boolean;
            /** What it read, once settled. */
            value?: Reply | null;
            /** The reply shown while it is read again: what the last read of the same state said. */
            shown?: Reply;
        }
    >();
    /** The sessions each view listed last, whose replies are kept. */
    const replyUsers = new Map<View, Set<string>>();
    /** The change poll's latest answer: a view read older than it is read again. */
    let polled: { rev: number; epoch: string } | null = null;
    let rereading = false;

    const listeners = new Set<(change: { type: string; task: string | null }) => void>();
    const tell = () => {
        for (const listener of [...listeners]) {
            listener({ type: 'reconnected', task: null });
        }
    };
    /** Every view read again, once, soon: a view came back older than what the poll has seen. */
    const readAllAgain = () => {
        if (rereading) {
            return;
        }
        rereading = true;
        setTimeout(() => {
            rereading = false;
            tell();
        }, 0);
    };

    const approvalId = (machine: string, id: number) => {
        const key = `${machine}\n${id}`;
        let mine = approvalIds.get(key);
        if (mine === undefined) {
            mine = approvalIds.size + 1;
            approvalIds.set(key, mine);
            approvalOf.set(mine, { machine, id });
        }
        return mine;
    };

    /**
     * The plugin run (epoch) the owner map is of. Epochs are opaque and answers come back in any order, so an answer
     * of an epoch the map isn't of asks the plugin which run is current (`/api/app/changes` with no wait) before it
     * counts, with an ask sent after that answer came: the current run's replaces the map at once, and an answer of
     * any other run counts for nothing. An ask's answer never undoes one asked later. Runs an ask found not current
     * (`stale`) are ignored with no ask; the change poll takes its epoch as current. A view that didn't
     * count is read again once, and an ask that fails fails the read: no view is shown that the map doesn't follow.
     */
    let tick = 0;
    let run: string | null = null;
    /** When the ask that set `run` was sent: an ask sent before it can't undo it. */
    let runAt = 0;
    const stale = new Set<string>();
    let confirming: { readonly at: number; readonly done: Promise<string> } | null = null;
    const adopt = (epoch: string, at: number) => {
        if (at < runAt) {
            return;
        }
        runAt = at;
        if (epoch === run) {
            return;
        }
        if (run !== null) {
            stale.add(run);
        }
        stale.delete(epoch);
        run = epoch;
        owners.clear();
        placed.clear();
        signins.clear();
        machinesFrom = null;
        machines = null;
    };
    /** The plugin's current run, from an ask sent after `arrived`: one still out is shared only if sent after it. */
    const confirm = (arrived: number) => {
        if (confirming === null || confirming.at < arrived) {
            const at = ++tick;
            const done = session
                .fetch('/api/app/changes?since=0&wait=0', { headers: { accept: 'application/json' } })
                .then(async (answer) => {
                    const body = answer.ok ? await readJson(answer).catch(rethrowAbortElse(null)) : null;
                    if (!isRecord(body) || typeof body.epoch !== 'string') {
                        throw new Error(`Factory answered ${answer.status} to which run is current.`);
                    }
                    adopt(body.epoch, at);
                    return body.epoch;
                });
            const mine = { at, done };
            confirming = mine;
            done.catch(() => {}).finally(() => confirming === mine && (confirming = null));
        }
        return confirming.done;
    };
    /** Whether an answer of `epoch` counts, the current run asked for first when it may have changed. */
    const current = async (epoch: string | null, signal?: AbortSignal) => {
        if (epoch === null || epoch === run) {
            return true;
        }
        if (run === null) {
            adopt(epoch, 0);
            return true;
        }
        if (stale.has(epoch)) {
            return false;
        }
        const now = await waitOn(confirm(++tick), signal);
        if (epoch !== now) {
            stale.add(epoch);
        }
        return epoch === run;
    };

    /** The freshest placement of `name` among the views' latest reads, kept in the owner map, or none. */
    const settle = (name: string) => {
        let best: (Fresh & { machines: ReadonlySet<string> }) | null = null;
        for (const at of placed.values()) {
            const held = at.items.get(name);
            if (held !== undefined && (best === null || fresher(at, best))) {
                best = { rev: at.rev, order: at.order, machines: held };
            }
        }
        if (best === null) {
            owners.delete(name);
        } else {
            owners.set(name, best);
        }
    };

    /** Takes what a view read says of the machines and the items' places, unless a fresher read of it already did. */
    const learn = async (view: View, body: Json, order: number, signal?: AbortSignal) => {
        const epoch = typeof body.epoch === 'string' ? body.epoch : null;
        const fresh: Fresh = { rev: typeof body.rev === 'number' ? body.rev : 0, order };
        // A view that left the poll's answer behind (it was asked before a push the poll already saw) reads again.
        if (polled !== null && typeof body.rev === 'number' && (epoch !== polled.epoch || body.rev < polled.rev)) {
            readAllAgain();
        }
        // An answer from a plugin run another answer already replaced counts for nothing, whatever order it came in.
        // The run is checked again after the wait, with nothing asynchronous between that and the writes below: an ask
        // may have changed the run meanwhile.
        if (!(await current(epoch, signal)) || (epoch !== null && epoch !== run)) {
            return false;
        }
        const before = placed.get(view);
        if (before !== undefined && fresher(before, fresh)) {
            return true;
        }
        if (Array.isArray(body.machines) && (machinesFrom === null || !fresher(machinesFrom, fresh))) {
            machinesFrom = fresh;
            machines = body.machines.filter(isRecord).map((row) => ({
                machine: String(row.machine),
                ageMs: typeof row.ageMs === 'number' ? row.ageMs : 0,
                stale: row.stale === true,
            }));
        }
        const listed = new Map<string, Set<string>>();
        for (const value of Object.values(body)) {
            if (!Array.isArray(value)) {
                continue;
            }
            for (const item of value) {
                if (!isRecord(item) || typeof item.machine !== 'string') {
                    continue;
                }
                // A session list's items name themselves by `id`; an approval's `id` is its broker's. A task's machine
                // is its id's, so tasks aren't placed here.
                const named = [
                    item.session,
                    ...(view === 'sessions' ? [item.id] : []),
                    // An open sign-in, by its account: where its code goes.
                    ...(view === 'waiting' && item.type === 'signin' && typeof item.account === 'string'
                        ? [signinKey(item.account)]
                        : []),
                    // A work view's profile, by each folder it starts tasks in: where a new task goes.
                    ...(view === 'work' && typeof item.label === 'string' && Array.isArray(item.cwds)
                        ? item.cwds.map((cwd: unknown) => profileKey(item.label as string, cwd))
                        : []),
                ];
                for (const name of named) {
                    if (typeof name === 'string') {
                        const set = listed.get(name) ?? new Set<string>();
                        set.add(item.machine);
                        listed.set(name, set);
                    }
                }
            }
        }
        placed.set(view, { ...fresh, items: listed });
        for (const name of new Set([...listed.keys(), ...(before?.items.keys() ?? [])])) {
            settle(name);
        }
        return true;
    };

    /**
     * `send` to the machine a task's id names, if the current run's views list it; else why there is none to ask.
     * With no list yet (none read, or a new plugin run cleared it), a view is read first, and a read that fails is
     * the answer: an id kept from before is never sent on the strength of a list that is gone. The list is checked
     * and `send` called with nothing asynchronous between, so a restart heard meanwhile can't slip in.
     */
    const onTaskMachine = async (
        id: string,
        signal: AbortSignal | undefined,
        send: (machine: string) => Promise<Response>,
    ): Promise<Response> => {
        const machine = taskMachine(id);
        if (machine === null) {
            return json(404, { error: NOT_PLACED });
        }
        // A list cleared again while the first read was out (another restart) is read once more.
        for (let tries = 0; tries < 2; tries++) {
            if (machines === null) {
                const answer = await readView('work', signal);
                if (!answer.ok) {
                    return answer;
                }
                await answer.body?.cancel();
            }
            const listed = machines as PluginMachine[] | null;
            if (listed !== null) {
                return listed.some((each) => each.machine === machine)
                    ? send(machine)
                    : json(404, { error: NOT_PLACED });
            }
        }
        return json(503, { error: 'Factory restarted. Pull to refresh.' });
    };

    /** The machine that holds a session or a profile's folder, or why there is none to ask: the owner map's. */
    const machineOf = (item: string, write = false): string | Response => {
        const kept = new Set((machines ?? []).map((each) => each.machine));
        const found = [...(owners.get(item)?.machines ?? [])].filter(
            (machine) => machines === null || kept.has(machine),
        );
        if (found.length === 1) {
            return found[0]!;
        }
        // A read may go to the only machine there is; a write goes only where a view placed what it acts on.
        if (found.length === 0 && !write && machines?.length === 1) {
            return machines[0]!.machine;
        }
        return json(404, {
            error: found.length === 0 ? NOT_PLACED : 'More than one of your machines has that. Pull to refresh.',
        });
    };

    /**
     * One call to a machine, its pending answer followed. A write that gets no answer, at its post or while its result
     * is asked for, may still have been done: it says to look, never to try again blindly.
     */
    const callOn = async (machine: string, op: string, query: URLSearchParams, signal?: AbortSignal, body?: Json) => {
        if (body === undefined) {
            return exchangeCall(machine, op, query, signal);
        }
        try {
            return await exchangeCall(machine, op, query, signal, body);
        } catch (error) {
            if (error instanceof NetworkError) {
                return json(504, {
                    error: `${machine}’s answer didn’t arrive. Pull to refresh to see whether it went through.`,
                });
            }
            throw error;
        }
    };

    const exchangeCall = async (
        machine: string,
        op: string,
        query: URLSearchParams,
        signal?: AbortSignal,
        body?: Json,
    ) => {
        const ask = new URLSearchParams({ machine });
        for (const [name, value] of query) {
            ask.append(name, value);
        }
        const accept = { accept: 'application/json' };
        const timedOut = body === undefined ? readTimedOut : writeTimedOut;
        let answer = await session.fetch(
            `/api/app/${op}?${ask}`,
            body === undefined
                ? { headers: accept, signal }
                : {
                      method: 'POST',
                      headers: { ...accept, 'content-type': 'application/json' },
                      body: JSON.stringify(body),
                      signal,
                  },
        );
        for (let tries = 0; answer.status === 202 && tries < PENDING_TRIES; tries++) {
            const pending = await readJson(answer, signal).catch(rethrowAbortElse(null));
            const id = isRecord(pending) && typeof pending.pending === 'string' ? pending.pending : null;
            if (id === null) {
                return unreadable('Factory’s answer wasn’t one the app reads.');
            }
            answer = await session.fetch(`/api/app/call?id=${encodeURIComponent(id)}`, { headers: accept, signal });
            if (answer.status === 404) {
                // The plugin let the call go unanswered (CALL_TTL_MS): the machine never answered it.
                const gone = await readJson(answer, signal).catch(rethrowAbortElse(null));
                if (isRecord(gone) && gone.error === 'no_call') {
                    return timedOut(machine);
                }
                return relay(404, gone);
            }
        }
        return answer.status === 202 ? timedOut(machine) : answer;
    };

    /** An answer's JSON object, or null for a refusal or anything else. */
    const objectOf = async (answer: Response, signal?: AbortSignal) => {
        if (!answer.ok) {
            return null;
        }
        const body = await readJson(answer, signal).catch(rethrowAbortElse(null));
        return isRecord(body) ? body : null;
    };

    /** Every detail read on the connection, at most DETAIL_READS_AT_ONCE exchanges at once, whichever view asked. */
    let reading = 0;
    const queued: (() => void)[] = [];
    const limited = async <T>(run: () => Promise<T>): Promise<T> => {
        if (reading >= DETAIL_READS_AT_ONCE) {
            await new Promise<void>((resolve) => queued.push(resolve));
        }
        reading += 1;
        try {
            return await run();
        } finally {
            reading -= 1;
            queued.shift()?.();
        }
    };

    /** An approval's whole request from its machine, read once while it waits; null when it can't be read. */
    const requestOf = (machine: string, id: number, signal?: AbortSignal) => {
        const key = `${machine}\n${id}`;
        let read = requests.get(key);
        if (read === undefined) {
            // Shared by every view that shows it: read on the scope's signal, each caller waiting on its own.
            read = limited(async () =>
                readRequest(
                    await objectOf(
                        await callOn(machine, 'approval', new URLSearchParams({ id: String(id) }), scope),
                        scope,
                    ),
                ),
            );
            requests.set(key, read);
            // A failed read is asked again on the next view.
            read.then(
                (value) => value === null && requests.get(key) === read && requests.delete(key),
                () => requests.get(key) === read && requests.delete(key),
            );
        }
        return waitOn(read, signal).catch(rethrowAbortElse(null));
    };

    /** An open sign-in's page from its machine, read once while it is listed; null when it can't be read. */
    const signinOf = (machine: string, account: string, at: unknown, signal?: AbortSignal) => {
        const key = signinAttempt(machine, account, at);
        let read = signins.get(key);
        if (read === undefined) {
            read = limited(async () => {
                const body = await objectOf(
                    await callOn(machine, 'signin', new URLSearchParams({ account }), scope),
                    scope,
                );
                return typeof body?.url === 'string' && typeof body.expires_in === 'number'
                    ? { url: body.url, until: steadyNow() + Math.max(0, body.expires_in) * 1000 }
                    : null;
            });
            signins.set(key, read);
            read.then(
                (value) => value === null && signins.get(key) === read && signins.delete(key),
                () => signins.get(key) === read && signins.delete(key),
            );
        }
        return waitOn(read, signal).catch(rethrowAbortElse(null));
    };

    /** A session's last reply from its machine, clipped, read once per state it is in; null when it can't be read. */
    const replyOf = (machine: string, id: string, state: string, signal?: AbortSignal): Promise<Reply | null> => {
        const key = `${machine}\n${id}`;
        const entry = replies.get(key);
        if (entry !== undefined && entry.state === state) {
            // A question this phone can answer is read again on every view read, its state and time unchanged too
            // (socio-231): the hook giving up moves it to the computer, and nothing in the list says so. What the last
            // read said shows meanwhile, so a slow machine's detail never goes missing; a change reads every view again.
            // One on the computer ends with a new state (answered there), which reads anew.
            if (entry.settled && entry.asks && entry.value) {
                readReply(key, machine, id, state, entry.value);
                return Promise.resolve(entry.value);
            }
            if (!entry.settled && entry.shown !== undefined) {
                return Promise.resolve(entry.shown);
            }
            return entry.settled && entry.value !== undefined
                ? Promise.resolve(entry.value)
                : waitOn(entry.read, signal).catch(rethrowAbortElse(null));
        }
        return waitOn(readReply(key, machine, id, state).read, signal).catch(rethrowAbortElse(null));
    };

    const readReply = (key: string, machine: string, id: string, state: string, shown?: Reply) => {
        const read = limited(async (): Promise<Reply | null> => {
            const body = await objectOf(await callOn(machine, 'session', new URLSearchParams({ id }), scope), scope);
            // Its ask too (socio-231): what a waiting session asks and where, which the push never carries.
            return typeof body?.text === 'string'
                ? {
                      ...clip(body.text, 300),
                      ...(body.ask === undefined ? {} : { ask: isRecord(body.ask) ? body.ask : null }),
                  }
                : null;
        });
        const made: NonNullable<ReturnType<typeof replies.get>> = {
            state,
            read,
            settled: false,
            asks: false,
            ...(shown === undefined ? {} : { shown }),
        };
        replies.set(key, made);
        read.then(
            (value) => {
                made.settled = true;
                made.value = value;
                made.asks = isRecord(value?.ask) && value.ask.where === 'phone';
                const listed = [...replyUsers.values()].some((users) => users.has(key));
                // A read again that fails keeps what it showed, and tries again on the next view read.
                if (value === null && shown !== undefined) {
                    made.value = shown;
                    made.asks = true;
                    return;
                }
                // A failed read goes, and so does a reply no view lists any more (it left while being read).
                if ((value === null || !listed) && replies.get(key) === made) {
                    replies.delete(key);
                }
                // A reply read again that says something new: every view shows it.
                if (shown !== undefined && value !== null && JSON.stringify(value) !== JSON.stringify(shown)) {
                    if (!scope.aborted) {
                        readAllAgain();
                    }
                }
            },
            () => {
                if (shown !== undefined) {
                    made.settled = true;
                    made.value = shown;
                    made.asks = true;
                } else if (replies.get(key) === made) {
                    replies.delete(key);
                }
            },
        );
        return made;
    };

    /**
     * Keeps the replies of the sessions some view lists, `view`'s now being `listed` (said before it reads them).
     * A reply whose session no view lists goes, a read still out included: whoever waits on it still gets it, and a
     * view that lists the session again reads anew.
     */
    const keepReplies = (view: View, listed: Set<string>) => {
        replyUsers.set(view, listed);
        for (const key of replies.keys()) {
            if (![...replyUsers.values()].some((users) => users.has(key))) {
                replies.delete(key);
            }
        }
    };

    /**
     * A view's details within its deadline: `fill` waits on each through `inTime`, which gives null for one still out
     * past it. That one keeps reading, and each that comes in with a detail reads every view again (the rereads of
     * one turn coalesced), so one slow machine never holds the others' items back. One that fails or reads nothing
     * asks for no reread: the next view's read tries again.
     */
    const withDeadline = async <T>(fill: (inTime: <V>(read: Promise<V | null>) => Promise<V | null>) => Promise<T>) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const due = new Promise<'late'>((resolve) => {
            timer = setTimeout(() => resolve('late'), detailWaitMs);
        });
        try {
            return await fill(async <V>(read: Promise<V | null>) => {
                const first = await Promise.race([read, due]);
                if (first !== 'late') {
                    return first;
                }
                read.then(
                    (value) => value !== null && !scope.aborted && readAllAgain(),
                    () => {},
                );
                return null;
            });
        } finally {
            clearTimeout(timer);
        }
    };

    /** The waiting list as the broker's own: each approval's request, id and kind, each session's reply. */
    const fillWaiting = async (body: Json, signal?: AbortSignal) => {
        const items = Array.isArray(body.items) ? body.items : [];
        keepReplies('waiting', listedSessions(items, 'session'));
        const filled = await withDeadline((inTime) =>
            Promise.all(
                items.map(async (item: unknown) => {
                    if (!isRecord(item) || typeof item.machine !== 'string') {
                        return item;
                    }
                    if (item.type === 'approval' && typeof item.id === 'number') {
                        const request =
                            item.more === true ? await inTime(requestOf(item.machine, item.id, signal)) : null;
                        const id = approvalId(item.machine, item.id);
                        if (request === null) {
                            // Its tool is its text: a question or a form that can't be read stays out of the list, counted.
                            const asks = item.text === 'AskUserQuestion' || item.text === 'Elicitation';
                            return asks ? { type: 'approval', interactive: item.interactive, id } : { ...item, id };
                        }
                        const { text, more } = requestText(request);
                        // The broker's own questions and form when its read sends them (socio-plugins#288), else
                        // made from the tool's input the same way.
                        const questions = request.questions !== undefined ? request.questions : askedQuestions(request);
                        const form = request.form !== undefined ? request.form : askedForm(request);
                        return item.interactive === true
                            ? { ...item, id, text, more, questions, form }
                            : { ...item, id, text, more };
                    }
                    if (item.type === 'signin' && typeof item.account === 'string') {
                        // The page to open, read from its machine: a push carries only that a sign-in is open.
                        const page = await inTime(signinOf(item.machine, item.account, item.at, signal));
                        return page === null
                            ? item
                            : {
                                  ...item,
                                  url: page.url,
                                  expires_in: Math.max(0, Math.round((page.until - steadyNow()) / 1000)),
                              };
                    }
                    if (item.type === 'session' && typeof item.session === 'string' && item.more === true) {
                        const reply = await inTime(
                            replyOf(item.machine, item.session, `${item.state}\n${item.rev}`, signal),
                        );
                        return reply === null ? item : { ...item, ...reply };
                    }
                    return item;
                }),
            ),
        );
        sweep(requests, filled, (item) => (item.type === 'approval' ? approvalOf.get(Number(item.id)) : undefined));
        const open = new Set(
            items.flatMap((item: unknown) =>
                isRecord(item) && item.type === 'signin' && typeof item.machine === 'string'
                    ? [signinAttempt(item.machine, String(item.account), item.at)]
                    : [],
            ),
        );
        for (const key of signins.keys()) {
            if (!open.has(key)) {
                signins.delete(key);
            }
        }
        return { ...body, items: filled };
    };

    /** The sessions list as the broker's own: each session's last reply. */
    const fillSessions = async (body: Json, signal?: AbortSignal) => {
        const sessions = Array.isArray(body.sessions) ? body.sessions : [];
        keepReplies('sessions', listedSessions(sessions, 'id'));
        const filled = await withDeadline((inTime) =>
            Promise.all(
                sessions.map(async (item: unknown) => {
                    if (!isRecord(item) || typeof item.machine !== 'string' || typeof item.id !== 'string') {
                        return item;
                    }
                    if (item.more !== true) {
                        return item;
                    }
                    // The state's time, as the waiting list's `rev` names it.
                    const reply = await inTime(replyOf(item.machine, item.id, `${item.state}\n${item.since}`, signal));
                    return reply === null ? item : { ...item, ...reply };
                }),
            ),
        );
        return { ...body, sessions: filled };
    };

    const readView = async (view: View, signal?: AbortSignal, again = true): Promise<Response> => {
        const order = ++asked;
        const answer = await session.fetch(`/api/app/${view}`, { headers: { accept: 'application/json' }, signal });
        if (!answer.ok) {
            return answer;
        }
        const body = await readJson(answer, signal).catch(rethrowAbortElse(null));
        if (!isRecord(body)) {
            return unreadable('Factory’s answer wasn’t a view.');
        }
        let counted: boolean;
        try {
            counted = await learn(view, body, order, signal);
        } catch (error) {
            if (error instanceof AbortedError || error instanceof NetworkError) {
                throw error;
            }
            return json(502, { error: 'Factory couldn’t say which of its runs is current. Pull to refresh.' });
        }
        if (!counted) {
            // An answer of a run that isn't current: the view is read again, never shown out of step with the map.
            return again ? readView(view, signal, false) : json(503, { error: 'Factory restarted. Pull to refresh.' });
        }
        const flat = withTaskIds(view, flatten(view, body));
        const filled =
            view === 'waiting'
                ? await fillWaiting(flat, signal)
                : view === 'sessions'
                  ? await fillSessions(flat, signal)
                  : flat;
        return json(200, filled);
    };

    /** An approval's whole request, by this connection's id, with that id. */
    const readApproval = async (query: URLSearchParams, signal?: AbortSignal) => {
        const mine = Number(query.get('id'));
        const held = approvalOf.get(mine);
        if (held === undefined) {
            return json(404, { error: NOT_PLACED });
        }
        const answer = await callOn(held.machine, 'approval', new URLSearchParams({ id: String(held.id) }), signal);
        const body = await objectOf(answer.clone(), signal);
        return body === null ? answer : relay(answer.status, { ...withTaskId(held.machine, body), id: mine });
    };

    /** One item's read on its machine: a task's by its id's, with the broker's own id; a chat as the screens hold it. */
    const readItem = async (op: string, query: URLSearchParams, key: 'task' | 'id', signal?: AbortSignal) => {
        const named = query.get(key) ?? '';
        if (key === 'task') {
            const ask = new URLSearchParams(query);
            ask.set('task', brokerTaskId(named));
            return onTaskMachine(named, signal, (machine) => readOn(machine, op, ask, signal));
        }
        const machine = machineOf(named);
        return machine instanceof Response ? machine : readOn(machine, op, query, signal);
    };

    /** One item's read on `machine`, asked at once; a chat as the screens hold it. */
    const readOn = async (machine: string, op: string, ask: URLSearchParams, signal?: AbortSignal) => {
        const answer = await callOn(machine, op, ask, signal);
        if (op !== 'chat') {
            return answer;
        }
        const body = await objectOf(answer.clone(), signal);
        if (body === null) {
            return answer;
        }
        const approvals = Array.isArray(body.approvals)
            ? body.approvals.map((each: unknown) =>
                  isRecord(each) && typeof each.id === 'number' ? { ...each, id: approvalId(machine, each.id) } : each,
              )
            : body.approvals;
        return relay(answer.status, { ...withTaskId(machine, body), approvals });
    };

    /** One action on the machine that holds what it acts on, sent once. */
    const act = async (pathname: string, raw: unknown, signal?: AbortSignal) => {
        const action = ACTIONS[pathname];
        let body: unknown = null;
        try {
            body = typeof raw === 'string' ? JSON.parse(raw) : null;
        } catch {
            body = null;
        }
        if (action === undefined || !isRecord(body)) {
            return json(404, { error: 'not found' });
        }
        /** The action sent once to `machine`; a started task's id answered as the screens hold it. */
        const send = async (machine: string, payload: Json) => {
            const answer = await callOn(machine, action.op, new URLSearchParams(), signal, payload);
            if (action.op === 'start' && answer.ok) {
                // The new task's id with its machine, so its chat opens there before Work is read.
                const started = await objectOf(answer.clone(), signal);
                if (started !== null) {
                    return relay(answer.status, withTaskId(machine, started));
                }
            }
            return answer;
        };
        if (action.by === 'task' || action.by === 'to') {
            // A task's machine is its id's; the machine is told its broker's own id.
            const id = String(body[action.by] ?? '');
            const payload = { ...body, [action.by]: brokerTaskId(id) };
            return onTaskMachine(id, signal, (machine) => send(machine, payload));
        }
        if (action.by === 'id') {
            const held = approvalOf.get(Number(body.id));
            return held === undefined ? json(404, { error: NOT_PLACED }) : send(held.machine, { ...body, id: held.id });
        }
        const machine =
            action.by === 'profile'
                ? machineOf(profileKey(String(body.profile), body.cwd), true)
                : action.by === 'account'
                  ? machineOf(signinKey(String(body.account)), true)
                  : machineOf(String(body[action.by] ?? ''), true);
        return machine instanceof Response ? machine : send(machine, body);
    };

    const route = async (url: string, init: { method?: string; body?: unknown; signal?: AbortSignal | null }) => {
        const signal = init.signal ?? undefined;
        const { pathname, searchParams } = new URL(url);
        if ((init.method ?? 'GET') !== 'GET') {
            if (pathname === '/api/notify-ready') {
                // This phone can get notices now: the plugin sends it the needs-you items still open (notify-ready.ts).
                return session.fetch('/api/app/notify-ready', {
                    method: 'POST',
                    headers: { accept: 'application/json' },
                    signal,
                });
            }
            return act(pathname, init.body, signal);
        }
        const view = pathname.startsWith('/api/') ? pathname.slice('/api/'.length) : '';
        if (Object.hasOwn(PLUGIN_VIEWS, view)) {
            return readView(view as View, signal);
        }
        if (pathname === '/api/approval') {
            return readApproval(searchParams, signal);
        }
        const item = ITEM_READS[pathname];
        if (item !== undefined) {
            return readItem(item.op, searchParams, item.key, signal);
        }
        if (pathname === '/api/backlog') {
            // The factory's backlog (backlog.ts): the plugin's own data, not a machine's, so no machine to pick. Only
            // the read's own query goes on: a page (`offset`), the closed items too (`closed`), or one item (`task`).
            const query = new URLSearchParams();
            for (const key of ['task', 'closed', 'offset']) {
                const value = searchParams.get(key);
                if (value !== null) {
                    query.set(key, value);
                }
            }
            const rest = query.toString();
            return session.fetch(rest === '' ? '/api/app/backlog' : `/api/app/backlog?${rest}`, {
                headers: { accept: 'application/json' },
                signal,
            });
        }
        if (pathname === '/api/machines') {
            // Capacity's machines from the plugin's own records (machines.ts `readAppMachines`): every machine this
            // person keeps, online or not. An older plugin answers 404, and machines.ts reads Live instead.
            return session.fetch('/api/app/machines', { headers: { accept: 'application/json' }, signal });
        }
        if (pathname === '/api/live') {
            // Capacity's live status: the plugin's own board, every linked machine's latest reading, as the plugin
            // answers it (machines.ts `readMachines` reads either that or a broker's Live snapshot).
            return session.fetch('/api/live', { headers: { accept: 'application/json' }, signal });
        }
        return json(404, { error: 'not found' });
    };

    let polling: AbortController | null = null;

    /** Whether an answer of `rev` and `epoch` is newer than some view read: the oldest view read is the baseline. */
    const newerThanViews = (rev: number, epoch: string) => {
        const read = [...placed.values()];
        return read.length > 0 && (run !== epoch || read.some((mark) => mark.rev < rev));
    };

    const poll = async (signal: AbortSignal) => {
        let since: number | null = null;
        let epoch: string | null = null;
        let failures = 0;
        while (!signal.aborted) {
            const began = Date.now();
            const first = since === null;
            try {
                const query = new URLSearchParams({
                    since: String(since ?? 0),
                    wait: first ? '0' : String(CHANGES_WAIT_S),
                    ...(epoch === null ? {} : { epoch }),
                });
                const at = ++tick;
                const answer = await session.fetch(`/api/app/changes?${query}`, {
                    signal,
                    timeoutMs: (CHANGES_WAIT_S + 15) * 1000,
                });
                const body = await readJson(answer, signal);
                if (!answer.ok || !isRecord(body) || typeof body.rev !== 'number' || typeof body.epoch !== 'string') {
                    throw new Error('changes');
                }
                // The first answer is held against the views read (a push between a view and it is a change); then
                // a change, a new epoch, or a gap after failed polls reads all.
                const heard = first
                    ? newerThanViews(body.rev, body.epoch)
                    : body.changed === true || body.epoch !== epoch || failures > 0;
                since = body.rev;
                epoch = body.epoch;
                polled = { rev: body.rev, epoch: body.epoch };
                // The poll's answer is the plugin's own: its run is the current one.
                adopt(body.epoch, at);
                failures = 0;
                if (heard) {
                    tell();
                } else if (!first && Date.now() - began < CHANGES_MIN_HOLD_MS) {
                    // Nothing changed, yet the poll wasn't held (a proxy that doesn't hold): never ask in a loop.
                    await sleep(CHANGES_RETRY_MS[0], signal).catch(() => {});
                }
            } catch {
                if (signal.aborted) {
                    return;
                }
                failures += 1;
                const [least, most] = CHANGES_RETRY_MS;
                await sleep(Math.min(most, least * 2 ** (failures - 1)), signal).catch(() => {});
            }
        }
    };

    return {
        origin: PLUGIN_ROUTE_ORIGIN,
        headers: () => ({}),
        fetch: (url, init) => route(url, init),
        machines: () => machines,
        changes(listener) {
            listeners.add(listener);
            if (polling === null && !scope.aborted) {
                const stop = new AbortController();
                const bound = bind([scope, stop.signal], null);
                polling = stop;
                void poll(bound.signal).finally(bound.release);
            }
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0) {
                    polling?.abort();
                    polling = null;
                    polled = null;
                }
            };
        },
    };
}

/** How fresh a view read is within one plugin run: its revision, and the order it was asked in. */
interface Fresh {
    readonly rev: number;
    readonly order: number;
}

/** Whether `a` is fresher than `b`, both of one plugin run: by revision, then by when it was asked (a total order). */
function fresher(a: Fresh, b: Fresh): boolean {
    return a.rev !== b.rev ? a.rev > b.rev : a.order > b.order;
}

/** A joined view as the broker's own: each machine's other fields at the top (the first's; plain lists joined). */
export function flatten(view: View, body: Json): Json {
    const out: Json = { ...body };
    for (const list of PLUGIN_VIEWS[view]) {
        out[list] ??= [];
    }
    const byMachine = isRecord(body.byMachine) ? body.byMachine : {};
    for (const host of Object.keys(byMachine).sort()) {
        const fields = byMachine[host];
        if (!isRecord(fields)) {
            continue;
        }
        for (const [field, value] of Object.entries(fields)) {
            const held = out[field];
            if (Array.isArray(value) && Array.isArray(held)) {
                out[field] = [...new Set([...held, ...value])];
            } else if (!(field in out)) {
                out[field] = value;
            }
        }
    }
    return out;
}

/** A task id of `machine`'s as the screens hold it; anything that isn't one (null for no task) as it is. */
const taskIdOf = (machine: string, value: unknown) =>
    typeof value === 'string' ? qualifiedTaskId(machine, value) : value;

/** An answer of `machine`'s with its `task` as the screens hold it. */
const withTaskId = (machine: string, body: Json): Json =>
    'task' in body ? { ...body, task: taskIdOf(machine, body.task) } : body;

/** Each of a list's items that names its machine, through `change`; anything else as it is. */
function eachPlaced(list: unknown, change: (item: Json, machine: string) => Json): unknown {
    return Array.isArray(list)
        ? list.map((item: unknown) =>
              isRecord(item) && typeof item.machine === 'string' ? change(item, item.machine) : item,
          )
        : list;
}

/**
 * A view with every task id as the screens hold it (task-ids.ts): a waiting item's task, a task's own id and its
 * parent's, a parked session's task and a goal's tasks, each with the machine of the item that lists it.
 */
export function withTaskIds(view: View, body: Json): Json {
    switch (view) {
        case 'waiting':
            return { ...body, items: eachPlaced(body.items, (item, machine) => withTaskId(machine, item)) };
        case 'work':
            return {
                ...body,
                tasks: eachPlaced(body.tasks, (task, machine) => ({
                    ...task,
                    id: taskIdOf(machine, task.id),
                    parent: taskIdOf(machine, task.parent),
                })),
            };
        case 'accounts':
            return {
                ...body,
                accounts: eachPlaced(body.accounts, (account, machine) =>
                    Array.isArray(account.parked)
                        ? {
                              ...account,
                              parked: account.parked.map((parked: unknown) =>
                                  isRecord(parked) ? withTaskId(machine, parked) : parked,
                              ),
                          }
                        : account,
                ),
            };
        case 'projects':
            return {
                ...body,
                projects: eachPlaced(body.projects, (project, machine) =>
                    Array.isArray(project.goals)
                        ? {
                              ...project,
                              goals: project.goals.map((goal: unknown) =>
                                  isRecord(goal) && Array.isArray(goal.task_ids)
                                      ? { ...goal, task_ids: goal.task_ids.map((id: unknown) => taskIdOf(machine, id)) }
                                      : goal,
                              ),
                          }
                        : project,
                ),
            };
        case 'sessions':
            return body;
    }
}

/** The machine-and-session keys of a list's items, the session named by `field`. */
function listedSessions(items: readonly unknown[], field: 'session' | 'id'): Set<string> {
    const keys = new Set<string>();
    for (const item of items) {
        if (isRecord(item) && typeof item.machine === 'string' && typeof item[field] === 'string') {
            keys.add(`${item.machine}\n${String(item[field])}`);
        }
    }
    return keys;
}

const readTimedOut = (machine: string) => json(504, { error: `${machine} didn’t answer in time. Try again.` });
/** A write the machine didn't answer may still have been done: never "try again" blindly. */
const writeTimedOut = (machine: string) =>
    json(504, { error: `${machine} didn’t answer in time. Pull to refresh to see whether it went through.` });

/** The owner map's name for a profile's folder, where a new task of it starts. */
/** One sign-in attempt's key in the page cache: its machine, its account and when it opened. */
function signinAttempt(machine: string, account: string, at: unknown): string {
    return `${machine}\n${account}\n${String(at)}`;
}

/** An open sign-in's name in the owner map, by its account's label: where its code goes. */
function signinKey(account: string): string {
    return `signin\n${account}`;
}

function profileKey(label: string, cwd: unknown): string {
    return `profile\n${label}\n${String(cwd)}`;
}

/** Keeps only the requests of the approvals still waiting. */
function sweep(
    requests: Map<string, unknown>,
    items: readonly unknown[],
    placed: (item: Json) => { machine: string; id: number } | undefined,
) {
    const waiting = new Set<string>();
    for (const item of items) {
        const at = isRecord(item) ? placed(item) : undefined;
        if (at !== undefined) {
            waiting.add(`${at.machine}\n${at.id}`);
        }
    }
    for (const key of requests.keys()) {
        if (!waiting.has(key)) {
            requests.delete(key);
        }
    }
}

const rethrowAbortElse =
    <T>(fallback: T) =>
    (error: unknown): T => {
        if (error instanceof AbortedError) {
            throw error;
        }
        return fallback;
    };

function wait(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(new AbortedError('changes', signal.reason));
            return;
        }
        const stop = () => {
            clearTimeout(timer);
            reject(new AbortedError('changes', signal.reason));
        };
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', stop);
            resolve();
        }, ms);
        signal.addEventListener('abort', stop, { once: true });
    });
}

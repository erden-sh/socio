import { AbortedError } from '../errors';
import { readJson, readText } from '../read-body';

import type { PluginSession } from './plugin-session';
import type { BrokerConnection } from './waiting';

// The Factory app's reads through the Factory plugin on the workspace (socio-78 PR 6), in place of the broker's own
// phone API behind Cloudflare Access. Every screen's client (waiting.ts, work.ts, …) still asks for the broker's
// paths through `call`; this transport answers them from the plugin (socio-plugins factory/plugin/src/server/phone.ts
// and app-call.ts), so the clients and their tests stay as they are:
//
// - **Views** (`/api/waiting`, `/api/work`, `/api/sessions`, `/api/accounts`, `/api/projects`) read
//   `GET /api/app/<view>`: what every machine this person keeps last pushed, joined. Each list's items come with
//   their `machine`; anything else a machine sent is under `byMachine`, and is put back at the top here (the first
//   machine's, and a list of plain values joined), so a view reads as the broker's would. With no machine, each
//   view's lists are empty. The `machines` it lists (when each last pushed, and whether that is stale) are kept
//   for the screens (`machines()`).
// - **One item's reads** (a task's chat, an approval's whole request, a session, its transcript and one picture of
//   it) go to the one machine that holds the item, `GET /api/app/<op>?machine=<m>&…`, run there by its broker and
//   answered through the plugin. The machine is the one whose view listed the item (by its task, session or id);
//   with only one machine, that one. The plugin answers 202 `{ pending }` when the broker takes longer than its
//   wait, and `GET /api/app/call?id=` reads it later.
// - **Changes** are the plugin's held poll, `GET /api/app/changes?since=&epoch=&wait=`: each answer that says
//   something changed, or a new epoch (the plugin restarted), is heard as `reconnected`, which reads every view.
// - **Actions** come in the next change (6b): until then a write is refused here, before anything is sent.
//
// Node-only, like the rest of src/net.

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
const ITEM_READS: Readonly<Record<string, { op: string; key: string }>> = {
    '/api/chat': { op: 'chat', key: 'task' },
    '/api/approval': { op: 'approval', key: 'id' },
    '/api/session': { op: 'session', key: 'id' },
    '/api/session/transcript': { op: 'session/transcript', key: 'id' },
    '/api/session/image': { op: 'session/image', key: 'id' },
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
    /** Waits between failed change polls (tests pass 0). */
    readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function createPluginConnection({ session, sleep = wait }: PluginTransportOptions): PluginConnection {
    /** Which machines listed each item, by the values of its `task`, `session` and `id`. */
    const holders = new Map<string, Set<string>>();
    let machines: PluginMachine[] | null = null;

    const learn = (body: Json) => {
        if (Array.isArray(body.machines)) {
            machines = body.machines.filter(isRecord).map((row) => ({
                machine: String(row.machine),
                ageMs: typeof row.ageMs === 'number' ? row.ageMs : 0,
                stale: row.stale === true,
            }));
        }
        for (const value of Object.values(body)) {
            if (!Array.isArray(value)) {
                continue;
            }
            for (const item of value) {
                if (!isRecord(item) || typeof item.machine !== 'string') {
                    continue;
                }
                for (const field of ['task', 'session', 'id']) {
                    const named = item[field];
                    if (typeof named === 'string' || typeof named === 'number') {
                        const set = holders.get(String(named)) ?? new Set<string>();
                        set.add(item.machine);
                        holders.set(String(named), set);
                    }
                }
            }
        }
    };

    /** The machine that holds `item`, or why there is none to ask. */
    const machineOf = (item: string): string | Response => {
        const found = holders.get(item);
        if (found?.size === 1) {
            return [...found][0]!;
        }
        if (found === undefined && machines?.length === 1) {
            return machines[0]!.machine;
        }
        return json(404, {
            error:
                found === undefined
                    ? 'That isn’t on a machine you keep in Factory. Pull to refresh.'
                    : 'More than one of your machines has that. Pull to refresh.',
        });
    };

    const readView = async (view: View, signal?: AbortSignal) => {
        const answer = await session.fetch(`/api/app/${view}`, { headers: { accept: 'application/json' }, signal });
        if (!answer.ok) {
            return answer;
        }
        const body = await readJson(answer, signal).catch(rethrowAbortElse(null));
        if (!isRecord(body)) {
            return json(502, { error: 'Factory’s answer wasn’t a view.' });
        }
        learn(body);
        return json(200, flatten(view, body));
    };

    const readItem = async (op: string, query: URLSearchParams, key: string, signal?: AbortSignal) => {
        const machine = machineOf(query.get(key) ?? '');
        if (machine instanceof Response) {
            return machine;
        }
        const ask = new URLSearchParams({ machine });
        for (const [name, value] of query) {
            ask.append(name, value);
        }
        let answer = await session.fetch(`/api/app/${op}?${ask}`, { headers: { accept: 'application/json' }, signal });
        for (let tries = 0; answer.status === 202 && tries < PENDING_TRIES; tries++) {
            const pending = await readJson(answer, signal).catch(rethrowAbortElse(null));
            const id = isRecord(pending) && typeof pending.pending === 'string' ? pending.pending : null;
            if (id === null) {
                return json(502, { error: 'Factory’s answer wasn’t one the app reads.' });
            }
            answer = await session.fetch(`/api/app/call?id=${encodeURIComponent(id)}`, {
                headers: { accept: 'application/json' },
                signal,
            });
        }
        if (answer.status === 202) {
            await readText(answer, signal).catch(rethrowAbortElse(''));
            return json(504, { error: `${machine} didn’t answer in time. Try again.` });
        }
        return answer;
    };

    const route = async (url: string, init: { method?: string; signal?: AbortSignal | null }) => {
        const signal = init.signal ?? undefined;
        const { pathname, searchParams } = new URL(url);
        if ((init.method ?? 'GET') !== 'GET') {
            return json(501, { error: 'Factory takes actions from the phone in the next update.' });
        }
        const view = pathname.startsWith('/api/') ? pathname.slice('/api/'.length) : '';
        if (Object.hasOwn(PLUGIN_VIEWS, view)) {
            return readView(view as View, signal);
        }
        const item = ITEM_READS[pathname];
        if (item !== undefined) {
            return readItem(item.op, searchParams, item.key, signal);
        }
        // Live's machines aren't served to the phone by the plugin yet: as a broker with Live off answers.
        return json(404, { error: 'not found' });
    };

    const listeners = new Set<(change: { type: string; task: string | null }) => void>();
    let polling: AbortController | null = null;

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
                    wait: since === null ? '0' : String(CHANGES_WAIT_S),
                    ...(epoch === null ? {} : { epoch }),
                });
                const answer = await session.fetch(`/api/app/changes?${query}`, { signal });
                const body = await readJson(answer, signal);
                if (!answer.ok || !isRecord(body) || typeof body.rev !== 'number' || typeof body.epoch !== 'string') {
                    throw new Error('changes');
                }
                // The first answer only sets where to wait from; after it, a change or a new epoch reads all.
                const heard = since !== null && (body.changed === true || body.epoch !== epoch || failures > 0);
                since = body.rev;
                epoch = body.epoch;
                failures = 0;
                if (heard) {
                    for (const listener of [...listeners]) {
                        listener({ type: 'reconnected', task: null });
                    }
                } else if (!first && Date.now() - began < CHANGES_MIN_HOLD_MS) {
                    // Nothing changed, yet the poll wasn't held (a proxy that doesn't hold): never ask in a loop.
                    await sleep(CHANGES_RETRY_MS[0], signal).catch(() => {});
                }
            } catch {
                if (signal.aborted) {
                    return;
                }
                failures += 1;
                const [first, most] = CHANGES_RETRY_MS;
                await sleep(Math.min(most, first * 2 ** (failures - 1)), signal).catch(() => {});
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
            if (polling === null) {
                polling = new AbortController();
                void poll(polling.signal);
            }
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0) {
                    polling?.abort();
                    polling = null;
                }
            };
        },
    };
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
        const timer = setTimeout(resolve, ms);
        signal.addEventListener(
            'abort',
            () => {
                clearTimeout(timer);
                reject(new AbortedError('changes', signal.reason));
            },
            { once: true },
        );
    });
}

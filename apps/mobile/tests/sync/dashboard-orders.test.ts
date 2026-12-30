import { describe, expect, it } from 'vitest';

import {
    DASHBOARD_ROUTE_CODES,
    type DashboardListResponse,
    type DashboardResponse,
    type DashboardSummary,
} from '@socio/shared/dashboards/api';
import { salesDashboard, salesRun } from '@socio/shared/dashboards/definition-fixtures';

import type { AuthedFetch } from '../../src/net/authed-fetch';
import { createDashboardCopies, DASHBOARD_COPIES_KIND, type StoredDashboard } from '../../src/sync/dashboard-copies';
import {
    createDashboardReader,
    type DashboardListState,
    type DashboardReader,
    mayAct,
    NO_DASHBOARD_LIST,
    readDashboardList,
    shownList,
} from '../../src/sync/dashboard-reader';
import { type DashboardAction, type DashboardSource, DashboardSourceError } from '../../src/sync/dashboard-source';

import { syncSetup } from './helpers';

// Two screens of one dashboard, the list and the stored copies, through many
// orders of what can happen at once: reads, runs, actions, saved choices, a
// screen closed and opened, changes made elsewhere, the Space lost and given
// back, answers late, lost or refused. The server answers each request at one
// moment and the phone hears it at another, in an order the seed picks. Halfway
// and at the end, once every answer is in, all four say what the server says;
// and at no moment does a screen or the list go back to an older version than
// it showed. A failure names its seed; `trace` has the steps.

const SEEDS = 150;
const STEPS = 40;
const ID = 'db1';
const SPACES = ['everyday', 'sales'];
const ACTIONS: readonly DashboardAction[] = ['publish', 'draft', 'unshare', 'share'];

/** mulberry32: the same numbers for the same seed, everywhere. */
function numbers(seed: number) {
    let a = seed;
    const next = () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    return {
        chance: (of: number) => next() < of,
        pick: <T>(from: readonly T[]) => from[Math.floor(next() * from.length)]!,
    };
}

interface Request {
    readonly name: string;
    /** Answers as the server is at that moment. */
    readonly serve: () => unknown;
    readonly settle: (error: unknown, value?: unknown) => void;
    served: { readonly error: unknown; readonly value: unknown } | null;
}

const OFFLINE = new DashboardSourceError('offline', 'No answer.');
const refused = (status: number, code: DashboardSourceError['code']) => {
    throw new DashboardSourceError('refused', 'x', status, code);
};

/** The server's one dashboard, whose owner is the person with the phone. */
function server() {
    let now = { version: 1, status: 'published' as DashboardSummary['status'], spaceId: 'everyday' as string | null };
    /** Whether the person is in the Space (they edit it when they are). */
    let inSpace = true;
    const summary = (): DashboardSummary => ({
        id: ID,
        title: `Acme sales ${now.version}`,
        ownerUserId: 'u1',
        updatedAt: now.version,
        ...now,
        canEdit: true,
        canPublish: now.status === 'draft',
        ...(now.status === 'published' ? { canReturnToDraft: true as const } : {}),
        ...(now.spaceId === null ? { canShare: true as const } : { canUnshare: true as const }),
    });
    const readable = () => now.spaceId === null || inSpace;
    const response = (): DashboardResponse => ({
        schema: 1,
        dashboard: { ...summary(), definition: salesDashboard },
        state: null,
    });
    const see = () => readable() || refused(404, DASHBOARD_ROUTE_CODES.notFound);
    const change = (next: Partial<typeof now>) => {
        now = { ...now, ...next, version: now.version + 1 };
    };
    return {
        summary,
        readable,
        spaceId: () => now.spaceId,
        change,
        setInSpace: (next: boolean) => {
            inSpace = next;
        },
        list: (): DashboardListResponse => ({ schema: 1, dashboards: readable() ? [summary()] : [] }),
        read(tag: string | null) {
            see();
            const current = `v${now.version}`;
            return tag === current
                ? { status: 'unchanged' as const }
                : { status: 'fresh' as const, response: response(), tag: current };
        },
        run(params: object) {
            see();
            return { ...salesRun, version: now.version, params: { ...salesRun.params, ...params } };
        },
        see,
        act(action: DashboardAction, baseVersion: number, to: string | undefined) {
            see();
            const done =
                action === 'publish'
                    ? now.status === 'published'
                    : action === 'draft'
                      ? now.status === 'draft'
                      : now.spaceId === (to ?? null);
            if (!done) {
                // Only to a Space the person edits.
                if (!mayAct(summary(), action) || (action === 'share' && !inSpace)) {
                    refused(403, DASHBOARD_ROUTE_CODES.forbidden);
                }
                if (baseVersion !== now.version) {
                    refused(409, DASHBOARD_ROUTE_CODES.conflict);
                }
                if (action === 'publish' || action === 'draft') {
                    change({ status: action === 'publish' ? 'published' : 'draft' });
                } else {
                    change({ spaceId: to ?? null });
                }
            }
            return response();
        },
    };
}

/** One seed's story, up to its end. `last`: what the person does last, while older answers are still out. */
async function story(seed: number, last: 'action' | 'refresh') {
    const { chance, pick } = numbers(seed);
    const s = await syncSetup();
    const trace: string[] = [];
    const real = server();
    const requests: Request[] = [];
    const timers = new Set<() => void>();
    let healthy = false;
    let clock = 0;
    const ask = <T>(name: string, serve: () => T) =>
        new Promise<T>((resolve, reject) => {
            requests.push({
                name,
                serve,
                served: null,
                settle: (error, value) => (error === null ? resolve(value as T) : reject(error as Error)),
            });
        });
    const source: DashboardSource = {
        explain: () => Promise.reject(new Error('Not asked.')),
        names: async () => ({}),
        list: () => ask('list', real.list),
        read: (_id, tag) => ask('read', () => real.read(tag)),
        run: (_id, body) => ask('run', () => real.run(body.params ?? {})),
        detail: () => Promise.reject(OFFLINE),
        saveState: () => ask('save', () => void real.see()),
        audience: () =>
            ask('audience', () => {
                real.see();
                return { schema: 1 as const, people: 3, withoutData: 0 };
            }),
        act: (_id, action, baseVersion, to) => ask(`${action} ${baseVersion}`, () => real.act(action, baseVersion, to)),
    };
    const noFetch: AuthedFetch = () => Promise.reject(new Error('Nothing reads by itself.'));
    const copies = createDashboardCopies({ db: s.db, fetch: noFetch, now: () => (clock += 1) });
    /** Lets everything that waits on nothing but the phone itself finish. */
    const quiet = async () => {
        for (let i = 0; i < 3; i += 1) {
            await copies.flush();
            await new Promise((resolve) => setImmediate(resolve));
        }
    };
    const going = new Set<Promise<unknown>>();
    const start = (work: Promise<unknown>) => {
        going.add(work);
        void work.finally(() => going.delete(work));
    };

    /** Each time a screen or the list went back to an older version. */
    const backward: string[] = [];
    const watch = (what: string) => {
        let newest = 0;
        return (shown: DashboardSummary | undefined) => {
            if (shown !== undefined && shown.version < newest) {
                backward.push(`${what}: v${shown.version} after v${newest}, at step ${trace.length}`);
                trace.push(`!! ${what} back to v${shown.version}`);
            }
            newest = Math.max(newest, shown?.version ?? 0);
        };
    };
    const readers: (DashboardReader | null)[] = [null, null];
    const open = (at: number) => {
        readers[at]?.close();
        const made = createDashboardReader({
            source,
            copies,
            id: ID,
            now: () => (clock += 1),
            setTimer: (run) => {
                timers.add(run);
                return run;
            },
            clearTimer: (timer) => timers.delete(timer as () => void),
        });
        readers[at] = made;
        const see = watch(`screen ${at}`);
        made.subscribe(() => see(made.state().dashboard?.dashboard));
        start(made.open());
    };
    // The Dashboards list as its screen holds it (screens/dashboards.tsx).
    let list: DashboardListState = NO_DASHBOARD_LIST;
    const seeList = watch('list');
    const showList = (next: DashboardListState) => {
        list = next;
        seeList(next.list?.dashboards.find((item) => item.id === ID));
    };
    copies.onChange(() => showList(shownList(copies, list)));
    const readList = () => start(readDashboardList(source, copies, showList, { now: () => (clock += 1) }));
    const act = (reader: DashboardReader) => {
        const shown = reader.state().dashboard?.dashboard;
        const may = shown === undefined ? [] : ACTIONS.filter((action) => mayAct(shown, action));
        if (may.length === 0) {
            return false;
        }
        const action = pick(may);
        trace.push(`person: ${action}`);
        start(
            reader
                .ask(action)
                .then((asked): PromiseLike<{ status: string }> | { status: string } =>
                    asked.status === 'ready'
                        ? reader.act(action, asked.dashboard.version, action === 'share' ? pick(SPACES) : undefined)
                        : asked,
                )
                .then((outcome) => trace.push(`${action}: ${outcome.status}`)),
        );
        return true;
    };

    /** Moves one request on: the server answers it, or the phone hears the answer. */
    const step = (request: Request) => {
        const drops = !healthy && chance(0.12);
        if (request.served === null && !drops) {
            try {
                request.served = { error: null, value: request.serve() };
            } catch (error) {
                request.served = { error, value: null };
            }
            trace.push(`server: ${request.name} at v${real.summary().version}`);
            return;
        }
        requests.splice(requests.indexOf(request), 1);
        trace.push(`phone: ${request.name} ${drops ? 'no answer' : request.served!.error === null ? 'ok' : 'refused'}`);
        request.settle(drops ? OFFLINE : request.served!.error, drops ? undefined : request.served!.value);
    };
    const drain = async () => {
        await quiet();
        while (requests.length > 0 || timers.size > 0) {
            for (const run of [...timers]) {
                timers.delete(run);
                run();
            }
            // Sometimes several are heard before the phone has dealt with the first.
            do {
                if (requests.length > 0) {
                    step(pick(requests));
                }
            } while (requests.length > 0 && chance(0.4));
            await quiet();
        }
    };
    const setInSpace = async (next: boolean) => {
        real.setInSpace(next);
        trace.push(next ? 'the Space is back' : 'the Space is lost');
        if (!next) {
            // The shell says so: its dashboards go from the phone (page-store.ts).
            for (const spaceId of SPACES) {
                await copies.dropSpace(spaceId);
            }
        }
    };

    const facts = (of: DashboardSummary | undefined | null) =>
        of == null ? null : { version: of.version, status: of.status, spaceId: of.spaceId };
    const row = (from: DashboardListResponse | null | undefined) =>
        facts(from?.dashboards.find((item) => item.id === ID));
    /** What differs from the server once nothing is out: the screens, the copies wherever they are, and the list. */
    const differences = async (when: string) => {
        await quiet();
        const truth = real.readable() ? facts(real.summary()) : null;
        const disk = (
            await s.db.all<{ key: string; json: string }>('SELECT key, json FROM rows WHERE collection = ?', [
                DASHBOARD_COPIES_KIND,
            ])
        ).map(({ key, json }) => ({
            key,
            body: JSON.parse(json) as StoredDashboard & { list?: DashboardListResponse },
        }));
        const phone = {
            screens: readers.map((reader) => facts(reader!.state().dashboard?.dashboard)),
            copies: disk
                .filter(({ key }) => key !== 'list')
                .map(({ key, body }) => ({ key, copy: facts(body.dashboard.dashboard) })),
            list: row(list.list),
            storedList: row(disk.find(({ key }) => key === 'list')?.body.list),
        };
        const right = {
            screens: [truth, truth],
            copies:
                truth === null
                    ? []
                    : [{ key: truth.spaceId === null ? `p/${ID}/` : `s/${truth.spaceId}/${ID}/`, copy: truth }],
            list: truth,
            storedList: truth,
        };
        return JSON.stringify(phone) === JSON.stringify(right) ? [] : [{ when, truth, phone }];
    };
    const refreshAll = async () => {
        await drain();
        for (const reader of readers) {
            start(reader!.refresh());
        }
        readList();
        await drain();
    };

    const wrong: unknown[] = [];
    try {
        open(0);
        open(1);
        readList();
        let member = true;
        for (let i = 0; i < STEPS; i += 1) {
            if (i === STEPS / 2) {
                trace.push('-- halfway');
                healthy = true;
                await refreshAll();
                wrong.push(...(await differences('halfway')));
                healthy = false;
            }
            if (chance(0.6)) {
                await quiet();
            } else if (chance(0.5)) {
                await Promise.resolve();
            }
            if (requests.length > 0 && chance(0.6)) {
                step(pick(requests));
                continue;
            }
            const at = pick([0, 1]);
            const reader = readers[at]!;
            switch (
                pick(['act', 'act', 'refresh', 'list', 'elsewhere', 'space', 'reopen', 'choose', 'timers'] as const)
            ) {
                case 'act':
                    act(reader);
                    break;
                case 'refresh':
                    trace.push(`person: refresh ${at}`);
                    start(reader.refresh());
                    break;
                case 'list':
                    trace.push('person: list');
                    readList();
                    break;
                case 'elsewhere':
                    real.change(pick([{}, { status: 'draft' }, { status: 'published' }, { spaceId: null }] as const));
                    trace.push(`elsewhere: v${real.summary().version}`);
                    break;
                case 'space':
                    if (chance(0.5)) {
                        member = !member;
                        await setInSpace(member);
                    }
                    break;
                case 'reopen':
                    trace.push(`person: reopen ${at}`);
                    open(at);
                    break;
                case 'choose':
                    reader.choose('basis', pick(['cash', 'accrual']));
                    break;
                case 'timers':
                    for (const run of [...timers]) {
                        timers.delete(run);
                        run();
                    }
                    break;
            }
        }
        // The end: everything answers from here on, in any order.
        healthy = true;
        trace.push(`-- end: ${last}`);
        if (last === 'action') {
            // Screens and a list that hold the dashboard, with what was asked before still out.
            await quiet();
            // Answered already, and heard only during the action.
            for (const request of requests.filter((waiting) => waiting.served === null)) {
                step(request);
            }
            const older = requests.splice(0);
            for (const at of [0, 1]) {
                open(at);
            }
            readList();
            await drain();
            requests.push(...older);
            act(readers[0]!);
            await drain();
        } else {
            await refreshAll();
        }
        await Promise.all(going);
        wrong.push(...(await differences('the end')));
        return { trace, wrong: [...wrong, ...backward] };
    } finally {
        for (const reader of readers) {
            reader?.close();
        }
        for (const request of requests.splice(0)) {
            request.settle(OFFLINE);
        }
        await quiet();
        await copies.close();
        await s.close().catch(() => {});
    }
}

describe('any order of reads, actions, losses and answers', () => {
    it.each(['action', 'refresh'] as const)(
        'shows and keeps what the server has, and never an older version again, with a last %s',
        async (last) => {
            const wrong: unknown[] = [];
            for (let seed = 1; seed <= SEEDS; seed += 1) {
                const { trace, wrong: found } = await story(seed, last);
                if (found.length > 0) {
                    wrong.push({ seed, found, trace });
                }
            }
            expect(wrong.slice(0, 1), `${wrong.length} of ${SEEDS} orders`).toEqual([]);
        },
        120_000,
    );
});

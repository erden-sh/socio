import { describe, expect, it, vi } from 'vitest';

import {
    DASHBOARD_ROUTE_CODES,
    DASHBOARD_RUN_CODES,
    type DashboardDetailBody,
    type DashboardListResponse,
    type DashboardResponse,
    type DashboardRunBody,
    type DashboardRunResponse,
    type DashboardStateBody,
} from '@socio/shared/dashboards/api';
import { salesDashboard, salesDetail, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import { standIn } from '@socio/shared/dashboards/stand-in';

import { createDashboardCopies, rowOf, type StoredDashboard } from '../../src/sync/dashboard-copies';
import {
    createDashboardReader,
    detailKey,
    readDashboardList,
    RUN_REUSE_MS,
    STATE_DEBOUNCE_MS,
} from '../../src/sync/dashboard-reader';
import { type DashboardRead, type DashboardSource, DashboardSourceError } from '../../src/sync/dashboard-source';

import { syncSetup } from './helpers';

// One dashboard while a screen shows it (CB-452): the stored copy first, the
// definition read with its ETag (a 304 keeps it), a run unless one with the
// same choices ran just now, the stored run only against its version, pull
// to refresh with `fresh`, offline with the last run, choices and open rows
// saved after they settle and only what the person keeps, and a dashboard the
// person can't read any more dropped.

const dashboard = (version = 3, state: DashboardResponse['state'] = null): DashboardResponse =>
    ({
        schema: 1,
        dashboard: {
            id: 'db1',
            title: 'Acme sales',
            spaceId: 'everyday',
            ownerUserId: 'u1',
            status: 'published',
            version,
            updatedAt: 1,
            access: { edit: false, publish: false, delete: false },
            definition: salesDashboard,
        },
        state,
    }) as unknown as DashboardResponse;

/** The copies in memory; `rows` puts one there as if from the disk, and looks one up where it is kept. */
function memoryCopies() {
    const copies = createDashboardCopies();
    const key = (spaceId: string | null, id: string) => `${spaceId ?? '-'}/${id}`;
    const get = (at: string) => {
        const copy = copies.held(at.slice(at.indexOf('/') + 1));
        return copy !== null && key(copy.dashboard.dashboard.spaceId, copy.dashboard.dashboard.id) === at
            ? copy
            : undefined;
    };
    const rows = {
        get,
        has: (at: string) => get(at) !== undefined,
        set: (_at: string, copy: StoredDashboard) =>
            copies.hear({ kind: 'stored', row: rowOf(copy.dashboard.dashboard) }, copies.ask(), { copy }),
    };
    /** The list as if from the disk, and as it is kept. */
    const putList = (dashboards: DashboardListResponse['dashboards'], readAt: number) =>
        copies.hear({ kind: 'stored-list', rows: dashboards, readAt }, 0);
    const list = () => copies.known().list;
    return { copies, rows, key, putList, list };
}

function fakeSource(options: { version?: number } = {}) {
    const calls = {
        read: [] as (string | null)[],
        run: [] as DashboardRunBody[],
        /** Each run's request, to see which were canceled. */
        signals: [] as (AbortSignal | undefined)[],
        detail: [] as DashboardDetailBody[],
        state: [] as DashboardStateBody[],
        list: 0,
    };
    let version = options.version ?? 3;
    let offline = false;
    let refuse: DashboardSourceError | null = null;
    let runVersion: number | null = null;
    let detailDown = false;
    /** Holds details until let go. */
    let holdDetail: Promise<void> | null = null;
    /** Holds definition reads until let go. */
    let holdRead: Promise<void> | null = null;
    let detailVersion: number | null = null;
    /** Holds the next run's answer until it is let go. */
    let holdRun: Promise<void> | null = null;
    /** Holds state saves until let go. */
    let holdSave: Promise<void> | null = null;
    const source: DashboardSource = {
        explain: () => Promise.reject(new Error('Not asked.')),
        names: async () => ({}),
        async list() {
            calls.list += 1;
            if (offline) {
                throw new DashboardSourceError('offline', 'no answer');
            }
            return { schema: 1, dashboards: [dashboard(version).dashboard] } as DashboardListResponse;
        },
        async read(_id, tag): Promise<DashboardRead> {
            calls.read.push(tag);
            if (holdRead !== null) {
                await holdRead;
            }
            if (offline) {
                throw new DashboardSourceError('offline', 'no answer');
            }
            if (refuse !== null) {
                throw refuse;
            }
            return tag === `W/"${version}"`
                ? { status: 'unchanged' }
                : { status: 'fresh', response: dashboard(version), tag: `W/"${version}"` };
        },
        async run(_id, body, signal) {
            calls.run.push(body);
            calls.signals.push(signal);
            if (holdRun !== null) {
                await holdRun;
            }
            if (offline) {
                throw new DashboardSourceError('offline', 'no answer');
            }
            return {
                ...salesRun,
                version: runVersion ?? version,
                params: body.params ?? {},
                at: 5_000 + calls.run.length,
            };
        },
        async detail(_id, body) {
            calls.detail.push(body);
            if (holdDetail !== null) {
                await holdDetail;
            }
            if (offline || detailDown) {
                throw new DashboardSourceError('offline', 'no answer');
            }
            return { ...salesDetail, version: detailVersion ?? version };
        },
        async saveState(_id, body) {
            calls.state.push(body);
            if (holdSave !== null) {
                await holdSave;
            }
        },
        audience: () => Promise.reject(new Error('Not asked here.')),
        act: () => Promise.reject(new Error('Not asked here.')),
    };
    return {
        source,
        calls,
        setVersion: (next: number) => {
            version = next;
        },
        setRunVersion: (next: number | null) => {
            runVersion = next;
        },
        setDetailVersion: (next: number | null) => {
            detailVersion = next;
        },
        /** Holds state saves until the returned function is called. */
        holdSaves: () => {
            let release = () => {};
            holdSave = new Promise<void>((resolve) => {
                release = () => {
                    holdSave = null;
                    resolve();
                };
            });
            return release;
        },
        /** Holds runs until the returned function is called. */
        holdRuns: () => {
            let release = () => {};
            holdRun = new Promise<void>((resolve) => {
                release = () => {
                    holdRun = null;
                    resolve();
                };
            });
            return release;
        },
        /** Holds details until the returned function is called. */
        holdDetails: () => {
            let release = () => {};
            holdDetail = new Promise<void>((resolve) => {
                release = () => {
                    holdDetail = null;
                    resolve();
                };
            });
            return release;
        },
        detailDown: (on: boolean) => {
            detailDown = on;
        },
        /** Holds definition reads until the returned function is called. */
        holdReads: () => {
            let release = () => {};
            holdRead = new Promise<void>((resolve) => {
                release = () => {
                    holdRead = null;
                    resolve();
                };
            });
            return release;
        },
        offline: (on: boolean) => {
            offline = on;
        },
        refuse: (error: DashboardSourceError | null) => {
            refuse = error;
        },
    };
}

/** Timers the test runs by hand: the state save's debounce. */
function manualTimers() {
    const timers = new Set<() => void>();
    return {
        setTimer: (run: () => void) => {
            timers.add(run);
            return run;
        },
        clearTimer: (timer: unknown) => {
            timers.delete(timer as () => void);
        },
        fire: () => {
            const due = [...timers];
            timers.clear();
            for (const run of due) {
                run();
            }
        },
        size: () => timers.size,
    };
}

const storedCopy = (over: Partial<StoredDashboard> = {}): StoredDashboard => ({
    v: 1,
    kind: 'dashboard',
    dashboard: dashboard(3),
    tag: 'W/"3"',
    run: salesRun,
    asked: { basis: 'cash', period: 'trailing_12_months', channel: 'online' },
    ranAt: 0,
    storedAt: 0,
    ...over,
});

describe('opening a dashboard', () => {
    it('reads the definition, runs with the parameters’ defaults, and keeps both', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        const reader = createDashboardReader({
            source: fake.source,
            copies,
            id: 'db1',
            now: () => 10,
        });
        await reader.open();
        expect(fake.calls.read).toEqual([null]);
        expect(fake.calls.run).toEqual([
            { params: { basis: 'cash', period: 'trailing_12_months', channel: 'online' } },
        ]);
        const state = reader.state();
        expect(state).toMatchObject({ from: 'server', opening: false, running: false, error: null });
        expect(state.run?.version).toBe(3);
        expect(state.definition?.title).toBe('Acme sales');
        const kept = rows.get(key('everyday', 'db1'))!;
        expect(kept.tag).toBe('W/"3"');
        expect(kept.run?.version).toBe(3);
        expect(kept.ranAt).toBe(10);
    });

    it('shows the stored copy at once, a 304 keeps it, and a run of the same choices just now isn’t asked again', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        rows.set(key('everyday', 'db1'), storedCopy({ ranAt: 1_000 }));
        const seen: string[] = [];
        const reader = createDashboardReader({
            source: fake.source,
            copies,
            id: 'db1',
            now: () => 1_000 + RUN_REUSE_MS - 1,
        });
        reader.subscribe(() => seen.push(reader.state().from));
        await reader.open();
        expect(seen[0]).toBe('stored');
        expect(fake.calls.read).toEqual(['W/"3"']);
        expect(fake.calls.run).toEqual([]);
        expect(reader.state().run).toBe(salesRun);
    });

    it('runs again once the stored run is older than the reuse window', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        rows.set(key('everyday', 'db1'), storedCopy({ ranAt: 1_000 }));
        const reader = createDashboardReader({
            source: fake.source,
            copies,
            id: 'db1',
            now: () => 1_000 + RUN_REUSE_MS,
        });
        await reader.open();
        expect(fake.calls.run).toHaveLength(1);
    });

    it('draws no stored run against a newer definition until it runs', async () => {
        const fake = fakeSource({ version: 4 });
        fake.offline(true);
        const { copies, rows, key } = memoryCopies();
        rows.set(key('everyday', 'db1'), storedCopy({ dashboard: dashboard(4) }));
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        expect(reader.state().dashboard?.dashboard.version).toBe(4);
        expect(reader.state().run).toBeNull();
    });

    it('asks about a stored figure as of when it was read, one kept from before the run included', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        const run = { ...salesRun, at: 900, kept: { blocks: { by_region: 700 }, checks: {} } };
        rows.set(key('everyday', 'db1'), storedCopy({ run, ranAt: 900 }));
        const asked: unknown[] = [];
        Object.assign(fake.source, {
            // The figures shown stay the stored ones.
            run: () => new Promise(() => {}),
            explain: (_id: string, { block, at }: { block: string; at?: number }) => {
                asked.push([block, at]);
                return Promise.reject(new DashboardSourceError('offline', 'x'));
            },
        });
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1', now: () => 1_000 });
        void reader.open();
        await vi.waitFor(() => expect(reader.state().run).not.toBeNull());
        const { signal } = new AbortController();
        await reader.explain('kpis', 'collected', signal);
        await reader.explain('by_region', 'collected', signal);
        expect(asked).toEqual([
            ['kpis', 900],
            ['by_region', 700],
        ]);
        reader.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(fake.calls.detail.at(-1)).toMatchObject({ row: 'West', at: 700 }));
        reader.close();
    });

    it('shows the last run offline with the offline error, and runs nothing', async () => {
        const fake = fakeSource();
        fake.offline(true);
        const { copies, rows, key } = memoryCopies();
        rows.set(key('everyday', 'db1'), storedCopy());
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        expect(reader.state()).toMatchObject({ from: 'stored', opening: false });
        expect(reader.state().run).toBe(salesRun);
        expect(reader.state().error?.kind).toBe('offline');
        expect(fake.calls.run).toEqual([]);
    });

    it('finds a dashboard’s copy by its id alone, as a link gives it', async () => {
        const fake = fakeSource();
        fake.offline(true);
        const { copies, rows, key } = memoryCopies();
        rows.set(key('everyday', 'db1'), storedCopy());
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        expect(reader.state().run).toBe(salesRun);
    });

    it('drops the copy and shows the refusal when the dashboard is gone or the flag is off', async () => {
        for (const code of [DASHBOARD_ROUTE_CODES.notFound, DASHBOARD_ROUTE_CODES.flagsUnavailable]) {
            const fake = fakeSource();
            fake.refuse(new DashboardSourceError('refused', 'x', 404, code));
            const { copies, rows, key } = memoryCopies();
            rows.set(key('everyday', 'db1'), storedCopy());
            const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
            await reader.open();
            expect(reader.state().refused?.code).toBe(code);
            expect(reader.state().dashboard).toBeNull();
            expect(rows.has(key('everyday', 'db1'))).toBe(false);
        }
    });

    it('reads the definition again when a run answers another version, and shows the run once they agree', async () => {
        const fake = fakeSource();
        // The first read answers version 3; it was saved before the run, which ran version 4.
        let reads = 0;
        fake.source.read = async () => {
            reads += 1;
            const version = reads === 1 ? 3 : 4;
            return { status: 'fresh', response: dashboard(version), tag: `W/"${version}"` };
        };
        fake.setVersion(4);
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        await reader.open();
        expect(reads).toBe(2);
        expect(reader.state().dashboard?.dashboard.version).toBe(4);
        expect(reader.state().run?.version).toBe(4);
    });

    it('shows no run while the definition and the run still disagree', async () => {
        const fake = fakeSource();
        fake.setRunVersion(9);
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        await reader.open();
        expect(reader.state().run).toBeNull();
        expect(reader.state().running).toBe(false);
    });
});

describe('refreshing and choosing', () => {
    it('pulls to refresh with `fresh: true`', async () => {
        const fake = fakeSource();
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        await reader.open();
        await reader.refresh();
        expect(fake.calls.run.at(-1)).toMatchObject({ fresh: true });
        // The refresh sends the ETag it holds: an unchanged definition is a 304.
        expect(fake.calls.read).toEqual([null, 'W/"3"']);
    });

    it('keeps every figure through a refresh refused whole for now, and says no more than that one failed for another setting', async () => {
        const fake = fakeSource();
        const { copies } = memoryCopies();
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        const before = reader.state().run!;
        const answer = fake.source.run;
        Object.assign(fake.source, {
            run: () => Promise.reject(new DashboardSourceError('failed', 'Too many.', 429)),
        });
        await reader.refresh();
        expect(reader.state()).toMatchObject({ running: false, error: null, run: { ...before, kept: {} } });
        const answered = Object.entries(before.blocks).filter(([, { status }]) => status === 'ok');
        expect(reader.state().run!.kept!.blocks).toEqual(
            Object.fromEntries(answered.map(([name]) => [name, before.at])),
        );
        // Another setting refused: the ones shown stay, and the line says the last run is shown.
        reader.choose('basis', 'accrual');
        await vi.waitFor(() => expect(reader.state().error).toMatchObject({ status: 429 }));
        expect(reader.state().params).toMatchObject({ basis: 'cash' });
        Object.assign(fake.source, { run: answer });
        await reader.refresh();
        expect(reader.state().error).toBeNull();
        expect(reader.state().run).not.toHaveProperty('kept');
        reader.close();
    });

    it('keeps a refused refresh in the copy, so opening again soon says the same and asks again', async () => {
        const fake = fakeSource();
        const { copies } = memoryCopies();
        const open = () => createDashboardReader({ source: fake.source, copies, id: 'db1', now: () => 1_000 });
        const reader = open();
        await reader.open();
        const answer = fake.source.run;
        Object.assign(fake.source, { run: () => Promise.reject(new DashboardSourceError('failed', 'Too many.', 429)) });
        await reader.refresh();
        await reader.refresh();
        expect(reader.state().pulls).toBe(2);
        const { kept } = reader.state().run!;
        expect(kept).toBeDefined();
        reader.close();
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        Object.assign(fake.source, {
            run: async (...asked: Parameters<typeof answer>) => {
                await held;
                return answer(...asked);
            },
        });
        const again = open();
        const opened = again.open();
        await vi.waitFor(() => expect(again.state().running).toBe(true));
        expect(again.state().run?.kept).toEqual(kept);
        release();
        await opened;
        expect(again.state().run).not.toHaveProperty('kept');
        // Opening is no pull.
        expect(again.state().pulls).toBe(0);
        again.close();
    });

    it('keeps figures through a busy refresh, in the stored copy too, and asks again on the next opening', async () => {
        const fake = fakeSource();
        const { copies } = memoryCopies();
        let now = 1_000;
        const open = () => createDashboardReader({ source: fake.source, copies, id: 'db1', now: () => now });
        const reader = open();
        await reader.open();
        const before = reader.state().run!;
        const [name] = Object.entries(before.blocks).find(([, answer]) => answer.status === 'ok')!;
        const answer = fake.source.run;
        const next = (block: DashboardRunResponse['blocks'][string]) => {
            Object.assign(fake.source, {
                run: async (...asked: Parameters<typeof answer>) => {
                    const ran = await answer(...asked);
                    return { ...ran, blocks: { ...ran.blocks, [name]: block } };
                },
            });
        };
        next({ status: 'error', code: 'dataspace.analytics_busy' });
        await reader.refresh();
        expect(reader.state().run).toMatchObject({
            kept: { blocks: { [name]: before.at } },
            blocks: { [name]: before.blocks[name] },
        });
        reader.close();
        now += 1;
        const runs = fake.calls.run.length;
        const again = open();
        void again.open();
        await vi.waitFor(() => expect(again.state().run?.kept?.blocks).toEqual({ [name]: before.at }));
        await vi.waitFor(() => expect(fake.calls.run).toHaveLength(runs + 1));
        next({ status: 'no_access', source: 'orders' });
        await again.refresh();
        expect(again.state().run!.blocks[name]).toEqual({ status: 'no_access', source: 'orders' });
        expect(again.state().run).not.toHaveProperty('kept');
        again.close();
    });

    it('reads the dashboard again, once, when the person may read a block’s data by now', async () => {
        for (const opens of [true, false]) {
            const fake = fakeSource();
            const { copies } = memoryCopies();
            const [name] = Object.keys(salesRun.blocks);
            let reads = 0;
            const { read } = fake.source;
            Object.assign(fake.source, {
                // Locked as it was when it was read; in one case still so when it is read again.
                read: async (...asked: Parameters<typeof read>) => {
                    reads += 1;
                    const answer = await read(asked[0], null);
                    if (answer.status !== 'fresh' || (opens && reads > 1)) {
                        return answer;
                    }
                    const { response } = answer;
                    return {
                        status: 'fresh' as const,
                        tag: `locked-${reads}`,
                        response: { ...response, dashboard: { ...response.dashboard, locked: [name!] } },
                    };
                },
            });
            const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
            await reader.open();
            expect(reads).toBe(2);
            expect(fake.calls.run).toHaveLength(2);
            expect(reader.state().running).toBe(false);
            // Figures never show under headings that say nothing of them.
            expect(reader.state().run === null).toBe(!opens);
            reader.close();
        }
    });

    it('never leaves a figure under another setting, nor under another version, when the answer is busy', async () => {
        const fake = fakeSource();
        const { copies } = memoryCopies();
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        const [name] = Object.entries(reader.state().run!.blocks).find(([, answer]) => answer.status === 'ok')!;
        const answer = fake.source.run;
        const busy = { status: 'error', code: 'dataspace.analytics_busy' } as const;
        const only = (when: (body: DashboardRunBody) => boolean) =>
            Object.assign(fake.source, {
                run: async (...asked: Parameters<typeof answer>) => {
                    const ran = await answer(...asked);
                    return when(asked[1]) ? { ...ran, blocks: { ...ran.blocks, [name]: busy } } : ran;
                },
            });
        only((body) => body.params?.basis === 'accrual');
        reader.choose('basis', 'accrual');
        await vi.waitFor(() => expect(reader.state().run?.params).toMatchObject({ basis: 'accrual' }));
        expect(reader.state().params).toMatchObject({ basis: 'accrual' });
        expect(reader.state().run!.blocks[name]).toEqual(busy);
        expect(reader.state().run).not.toHaveProperty('kept');
        // A newer definition: its busy answer brings back nothing of the one before.
        reader.choose('basis', 'cash');
        await vi.waitFor(() => expect(reader.state().run!.blocks[name]!.status).toBe('ok'));
        only(() => true);
        fake.setVersion(4);
        await reader.refresh();
        await vi.waitFor(() => expect(reader.state().run?.version).toBe(4));
        expect(reader.state().run!.blocks[name]).toEqual(busy);
        reader.close();
    });

    it('cancels a run’s request once a newer one is asked for, or the screen closes', async () => {
        const fake = fakeSource();
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        await reader.open();
        const release = fake.holdRuns();
        const canceled = () => fake.calls.signals.map((signal) => signal?.aborted);
        const first = reader.refresh();
        await vi.waitFor(() => expect(canceled()).toHaveLength(2));
        const second = reader.refresh();
        await vi.waitFor(() => expect(canceled()).toHaveLength(3));
        expect(canceled().slice(1)).toEqual([true, false]);
        reader.close();
        expect(canceled().slice(1)).toEqual([true, true]);
        release();
        await Promise.all([first, second]);
    });

    it('runs again on a choice, and saves only the parameters kept for the person once they settle', async () => {
        const fake = fakeSource();
        const timers = manualTimers();
        const reader = createDashboardReader({
            source: fake.source,
            copies: null,
            id: 'db1',
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });
        await reader.open();
        reader.choose('basis', 'accrual');
        reader.choose('period', 'ytd');
        reader.choose('basis', 'not-a-choice');
        reader.choose('nothing', 'x');
        await vi.waitFor(() => expect(reader.state().running).toBe(false));
        expect(reader.state().params).toMatchObject({ basis: 'accrual', period: 'ytd' });
        expect(fake.calls.run.at(-1)?.params).toMatchObject({ basis: 'accrual', period: 'ytd' });
        expect(fake.calls.state).toEqual([]);
        expect(timers.size()).toBe(1);
        timers.fire();
        await vi.waitFor(() => expect(fake.calls.state).toHaveLength(1));
        // `period` is remembered in the address (`url`), never for the person.
        expect(fake.calls.state[0]).toEqual({ params: { basis: 'accrual', channel: 'online' } });
        expect(STATE_DEBOUNCE_MS).toBeGreaterThan(0);
    });

    it('opens a row and reads its detail with the run’s values, and saves the open rows', async () => {
        const fake = fakeSource();
        const timers = manualTimers();
        const reader = createDashboardReader({
            source: fake.source,
            copies: null,
            id: 'db1',
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });
        await reader.open();
        reader.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(reader.state().details[detailKey('by_region', 'West')]?.status).toBe('ready'));
        expect(fake.calls.detail).toEqual([
            {
                block: 'by_region',
                row: 'West',
                params: { basis: 'cash', period: 'trailing_12_months', channel: 'online' },
                at: 5_001,
            },
        ]);
        expect(reader.state().open).toEqual({ by_region: ['West'] });
        timers.fire();
        await vi.waitFor(() => expect(fake.calls.state).toEqual([{ open: { by_region: ['West'] } }]));
        reader.toggleRow('by_region', 'West');
        expect(reader.state().open).toEqual({ by_region: [] });
        expect(reader.state().details).toEqual({});
    });

    it('opens the rows the person’s state keeps open, and reads their details after the run', async () => {
        const fake = fakeSource();
        const read = fake.source.read;
        fake.source.read = async (id, tag) => {
            const answer = await read(id, tag);
            return answer.status === 'fresh'
                ? { ...answer, response: { ...answer.response, state: { params: {}, open: { by_region: ['West'] } } } }
                : answer;
        };
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        await reader.open();
        await vi.waitFor(() => expect(fake.calls.detail).toHaveLength(1));
        expect(reader.state().open).toEqual({ by_region: ['West'] });
    });

    it('reads figures too old to open a row of again, once for every row, and then the rows open', async () => {
        const fake = fakeSource();
        const { detail, run } = fake.source;
        const old = new DashboardSourceError('refused', 'old', 409, DASHBOARD_ROUTE_CODES.drawnTooLongAgo);
        Object.assign(fake.source, {
            detail: (id: string, body: DashboardDetailBody) =>
                detail(id, body).then((answer) => (body.at === 5_001 ? Promise.reject(old) : answer)),
        });
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        await reader.open();
        reader.toggleRow('by_region', 'West');
        reader.toggleRow('by_region', 'Northeast');
        const of = (row: string) => reader.state().details[detailKey('by_region', row)]?.status;
        await vi.waitFor(() => expect([of('West'), of('Northeast')]).toEqual(['ready', 'ready']));
        expect(fake.calls.run).toHaveLength(2);
        expect(fake.calls.run[1]).not.toHaveProperty('fresh');
        reader.close();
        // Without new figures, the row says so and nothing is asked in a loop.
        const again = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        Object.assign(fake.source, {
            run: (...asked: Parameters<typeof run>) => run(...asked).then((answer) => ({ ...answer, at: 5_001 })),
        });
        await again.open();
        Object.assign(fake.source, { run: () => Promise.reject(new DashboardSourceError('failed', 'busy', 429)) });
        again.toggleRow('by_region', 'West');
        await vi.waitFor(() =>
            expect(again.state().details[detailKey('by_region', 'West')]).toEqual({ status: 'failed', error: old }),
        );
        expect(again.state().running).toBe(false);
        again.close();
    });

    it('saves what waits as it closes, and takes no answer after', async () => {
        const fake = fakeSource();
        const timers = manualTimers();
        const reader = createDashboardReader({
            source: fake.source,
            copies: null,
            id: 'db1',
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });
        await reader.open();
        reader.choose('channel', 'in_store');
        reader.close();
        await vi.waitFor(() => expect(fake.calls.state).toEqual([{ params: { basis: 'cash', channel: 'in_store' } }]));
        expect(timers.size()).toBe(0);
    });
});

describe('catching up after no answer', () => {
    const offlineReader = async (over: Partial<StoredDashboard> = {}) => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        rows.set(key('everyday', 'db1'), storedCopy(over));
        let at = RUN_REUSE_MS * 10;
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1', now: () => at });
        fake.offline(true);
        await reader.open();
        return { fake, reader, later: (ms: number) => (at += ms) };
    };

    it('reads and runs again as opening does, and the offline note goes', async () => {
        const { fake, reader } = await offlineReader();
        expect(reader.state().error?.kind).toBe('offline');
        expect(reader.behind()).toBe(true);
        expect(await reader.catchUp()).toBe(true);
        expect(fake.calls.run).toHaveLength(0);
        fake.offline(false);
        expect(await reader.catchUp()).toBe(false);
        expect(reader.state()).toMatchObject({ error: null, running: false, from: 'server' });
        expect(fake.calls.run).toHaveLength(1);
        expect(fake.calls.run[0]).not.toHaveProperty('fresh');
        // Nothing to catch up on: nothing is asked.
        const reads = fake.calls.read.length;
        expect(await reader.catchUp()).toBe(false);
        expect(fake.calls.read).toHaveLength(reads);
        reader.close();
    });

    it('does not run again when the last run is under a minute old', async () => {
        const { fake, reader, later } = await offlineReader();
        fake.offline(false);
        await reader.catchUp();
        fake.offline(true);
        await reader.refresh();
        expect(reader.behind()).toBe(true);
        fake.offline(false);
        later(RUN_REUSE_MS - 1);
        const ran = fake.calls.run.length;
        expect(await reader.catchUp()).toBe(false);
        expect(fake.calls.run).toHaveLength(ran);
        expect(reader.state().error).toBeNull();
        reader.close();
    });

    it('leaves a row kept open alone while it isn’t among those shown', async () => {
        const { fake, reader } = await offlineReader({
            dashboard: dashboard(3, { params: {}, open: { by_region: ['West', 'Nowhere'] } }),
        });
        fake.offline(false);
        await reader.catchUp();
        await vi.waitFor(() => expect(reader.state().details[detailKey('by_region', 'West')]?.status).toBe('ready'));
        expect(fake.calls.detail.map(({ row }) => row)).not.toContain('Nowhere');
        expect(reader.state().details[detailKey('by_region', 'Nowhere')]).toBeUndefined();
        expect(reader.state()).toMatchObject({ error: null, open: { by_region: ['West', 'Nowhere'] } });
        reader.close();
    });

    it('reads an open row that failed offline again, with no new run', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        rows.set(
            key('everyday', 'db1'),
            storedCopy({
                dashboard: dashboard(3, { params: {}, open: { by_region: ['West'] } }),
                ranAt: 1_000,
            }),
        );
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1', now: () => 2_000 });
        fake.offline(true);
        await reader.open();
        const at = detailKey('by_region', 'West');
        await vi.waitFor(() => expect(reader.state().details[at]?.status).toBe('failed'));
        fake.offline(false);
        expect(await reader.catchUp()).toBe(false);
        expect(fake.calls.run).toHaveLength(0);
        await vi.waitFor(() => expect(reader.state().details[at]?.status).toBe('ready'));
        reader.close();
    });

    it('shows a row opened before again offline, until a new run shows', async () => {
        const fake = fakeSource();
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        await reader.open();
        const west = () => reader.state().details[detailKey('by_region', 'West')]?.status;
        reader.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(west()).toBe('ready'));
        fake.offline(true);
        reader.toggleRow('by_region', 'West');
        expect(west()).toBeUndefined();
        reader.toggleRow('by_region', 'West');
        expect(west()).toBe('ready');
        expect(fake.calls.detail).toHaveLength(1);
        // One not opened before says why.
        reader.toggleRow('by_region', 'Northeast');
        await vi.waitFor(() =>
            expect(reader.state().details[detailKey('by_region', 'Northeast')]).toMatchObject({
                status: 'failed',
                error: { kind: 'offline' },
            }),
        );
        // Another run's figures: what it opened to is read again.
        fake.offline(false);
        await reader.refresh();
        await vi.waitFor(() => expect(west()).toBe('ready'));
        expect(fake.calls.detail.filter(({ row }) => row === 'West')).toHaveLength(2);
        reader.close();
    });

    it('keeps rows opened offline over a restart, and sends them once the server answers', async () => {
        const fake = fakeSource();
        const { copies } = memoryCopies();
        const timers = manualTimers();
        const { setTimer, clearTimer } = timers;
        const { saveState } = fake.source;
        let down = false;
        fake.source.saveState = async (...asked) => {
            await saveState(...asked);
            if (down) {
                throw new DashboardSourceError('offline', 'no answer');
            }
        };
        const open = () => createDashboardReader({ source: fake.source, copies, id: 'db1', setTimer, clearTimer });
        const first = open();
        await first.open();
        fake.offline(true);
        down = true;
        first.toggleRow('by_region', 'West');
        first.close();
        await vi.waitFor(() => expect(fake.calls.state).toHaveLength(1));
        expect(copies.held('db1')?.unsaved).toEqual({ by_region: ['West'] });
        // The server is back, with no open row, and another version of the dashboard, so its answer is whole.
        fake.offline(false);
        down = false;
        fake.setVersion(4);
        const again = open();
        await again.open();
        expect(again.state()).toMatchObject({ from: 'server', open: { by_region: ['West'] } });
        timers.fire();
        await vi.waitFor(() => expect(copies.held('db1')?.unsaved).toBeUndefined());
        expect(fake.calls.state[1]).toEqual({ open: { by_region: ['West'] } });
        // Sent, they are the server's again: closed elsewhere, they are closed here.
        again.close();
        fake.setVersion(5);
        const last = open();
        await last.open();
        expect(last.state().open).toEqual({});
        expect(timers.size()).toBe(0);
        last.close();
    });

    describe.each(['over a restart', 'on the screen'])(
        'rows opened offline before the dashboard changed, %s',
        (when) => {
            /** Opens West offline on version 3; version 4 is `definition`. What shows then, and what each save sends. */
            const changed = async (definition: object, before: object = salesDashboard) => {
                const fake = fakeSource();
                const kept = when === 'over a restart' ? await syncSetup() : null;
                // As the app closes and starts: another store, over the same cache.db.
                const store = () => (kept === null ? memoryCopies().copies : createDashboardCopies({ db: kept.db }));
                let copies = store();
                const { setTimer, clearTimer, fire, size } = manualTimers();
                const { read, saveState } = fake.source;
                const saves: Array<[open: unknown, version: number]> = [];
                let down = false;
                fake.source.saveState = async (id, body, version) => {
                    await saveState(id, body, version);
                    if (down) {
                        throw new DashboardSourceError('offline', 'no answer');
                    }
                    saves.push([body.open, version]);
                };
                fake.source.read = async (id, tag) => {
                    const answer = await read(id, tag);
                    if (answer.status !== 'fresh') {
                        return answer;
                    }
                    const { dashboard: is } = answer.response;
                    const next = { ...is, definition: is.version < 4 ? before : definition } as typeof is;
                    return { ...answer, response: { ...answer.response, dashboard: next } };
                };
                const open = () =>
                    createDashboardReader({ source: fake.source, copies, id: 'db1', setTimer, clearTimer });
                let reader = open();
                await reader.open();
                fake.offline(true);
                down = true;
                reader.toggleRow('by_region', 'West');
                fire();
                await vi.waitFor(() => expect(fake.calls.state).toHaveLength(1));
                await new Promise((resolve) => setImmediate(resolve));
                fake.offline(false);
                down = false;
                fake.setVersion(4);
                if (kept !== null) {
                    reader.close();
                    await copies.flush();
                    await copies.close();
                    copies = store();
                    reader = open();
                    await reader.open();
                } else {
                    await reader.refresh();
                }
                expect(reader.state().dashboard?.dashboard.version).toBe(4);
                if (size() > 0) {
                    fire();
                }
                await vi.waitFor(() => expect(copies.held('db1')?.unsaved).toBeUndefined());
                const shown = reader.state().open;
                // Nothing is left to catch up with.
                await reader.refresh();
                expect([size(), reader.state().open]).toEqual([0, shown]);
                reader.close();
                await copies.close();
                await kept?.close();
                return { shown, saves };
            };
            const { by_region } = salesDashboard.blocks;
            const withTable = (more: object) => ({
                ...salesDashboard,
                blocks: { ...salesDashboard.blocks, by_region: { ...by_region, ...more } },
            });

            it('stay and are sent as of the new version, when the table is the same', async () => {
                const renamed = { ...withTable({ title: 'Regions' }), title: 'Acme, renamed' };
                expect(await changed(renamed)).toEqual({
                    shown: { by_region: ['West'] },
                    saves: [[{ by_region: ['West'] }, 4]],
                });
            });

            it('go when the table has other rows, and are never sent for it', async () => {
                const query = { ...by_region.query, groupBy: [{ field: 'channel' }] };
                expect(await changed(withTable({ query }))).toEqual({ shown: {}, saves: [] });
            });

            it('go when the table is over metrics, whose own tables the phone isn’t told', async () => {
                const query = { ...by_region.query, measures: [standIn('orders'), standIn('net')] };
                const metrics = withTable({ query });
                expect(await changed({ ...metrics, title: 'Acme, renamed' }, metrics)).toEqual({
                    shown: {},
                    saves: [],
                });
            });
        },
    );

    it.each([
        ['the same table', false],
        ['a table with other rows', true],
    ])('keeps a row open in a newer version of %s when an older save is answered after it', async (_, regrouped) => {
        const fake = fakeSource();
        const { copies } = memoryCopies();
        const { setTimer, clearTimer, fire } = manualTimers();
        const { saveState } = fake.source;
        const sent: Array<[open: unknown, version: number]> = [];
        fake.source.saveState = async (id, body, version) => {
            sent.push([body.open, version]);
            await saveState(id, body, version);
        };
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1', setTimer, clearTimer });
        await reader.open();
        const release = fake.holdSaves();
        reader.toggleRow('by_region', 'West');
        fire();
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        // Another reader hears version 4 while that save is out.
        const { by_region } = salesDashboard.blocks;
        const query = { ...by_region.query, groupBy: [{ field: 'channel' }] };
        const blocks = { ...salesDashboard.blocks, by_region: { ...by_region, ...(regrouped ? { query } : {}) } };
        fake.setVersion(4);
        const next = dashboard(4);
        Object.assign(next.dashboard, { definition: { ...salesDashboard, blocks } });
        copies.hearDashboard({ ...copies.held('db1')!, tag: 'W/"4"', dashboard: next }, copies.ask());
        expect(reader.state().dashboard?.dashboard.version).toBe(4);
        if (regrouped) {
            // The person opens the row there too.
            expect(reader.state().open).toEqual({});
            reader.toggleRow('by_region', 'West');
        }
        release();
        await vi.waitFor(() => {
            fire();
            expect(sent).toHaveLength(2);
        });
        const open = { by_region: ['West'] };
        expect(sent).toEqual([
            [open, 3],
            [open, 4],
        ]);
        await vi.waitFor(() => expect(copies.held('db1')?.unsaved).toBeUndefined());
        expect(reader.state().open).toEqual(open);
        reader.close();
    });

    it('sends open rows a server refuses only once', async () => {
        const fake = fakeSource();
        const { copies } = memoryCopies();
        const timers = manualTimers();
        fake.source.saveState = () => Promise.reject(new DashboardSourceError('failed', 'Bad request.', 400));
        const reader = createDashboardReader({
            source: fake.source,
            copies,
            id: 'db1',
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
            onError: () => {},
        });
        await reader.open();
        reader.toggleRow('by_region', 'West');
        timers.fire();
        await vi.waitFor(() => expect(copies.held('db1')?.unsaved).toBeUndefined());
        await reader.refresh();
        expect(timers.size()).toBe(0);
        expect(reader.state().open).toEqual({ by_region: ['West'] });
        reader.close();
    });

    describe('open rows whose save got no answer', () => {
        const refusal = () => new DashboardSourceError('failed', 'Bad request.', 400);
        /** Two readers of one dashboard, as in two tabs; `saves` fails each save with what it gives. */
        const twoReaders = async () => {
            const fake = fakeSource();
            const { copies } = memoryCopies();
            const timers = manualTimers();
            const { saveState } = fake.source;
            let failure: DashboardSourceError | null = null;
            fake.source.saveState = async (...asked) => {
                await saveState(...asked);
                if (failure !== null) {
                    throw failure;
                }
            };
            const { setTimer, clearTimer } = timers;
            const options = { source: fake.source, copies, id: 'db1', setTimer, clearTimer, onError: () => {} };
            const [one, two] = [createDashboardReader(options), createDashboardReader(options)];
            await one.open();
            await two.open();
            const saves = (error: DashboardSourceError | null) => {
                failure = error;
            };
            const lose = async () => {
                saves(new DashboardSourceError('offline', 'no answer'));
                one.toggleRow('by_region', 'West');
                timers.fire();
                await vi.waitFor(() => expect(one.behind()).toBe(true));
                expect(fake.calls.state).toHaveLength(1);
            };
            const close = () => [one, two].forEach((reader) => reader.close());
            return { fake, timers, one, two, saves, lose, close, unsaved: () => copies.held('db1')?.unsaved, copies };
        };

        it('are sent by another reader as they were left, and its runs keep them', async () => {
            const { fake, timers, two, saves, lose, close, unsaved, copies } = await twoReaders();
            await lose();
            saves(null);
            await two.refresh();
            expect(unsaved()).toEqual({ by_region: ['West'] });
            expect(copies.held('db1')?.dashboard.state?.open).toEqual({ by_region: ['West'] });
            timers.fire();
            await vi.waitFor(() => expect(unsaved()).toBeUndefined());
            expect(fake.calls.state[1]).toEqual({ open: { by_region: ['West'] } });
            close();
        });

        it('stay settled when another reader that saw them unsaved runs again', async () => {
            const { fake, timers, one, two, saves, close, unsaved } = await twoReaders();
            saves(refusal());
            const release = fake.holdSaves();
            one.toggleRow('by_region', 'West');
            timers.fire();
            await vi.waitFor(() => expect(fake.calls.state).toHaveLength(1));
            const refreshed = two.refresh();
            release();
            await refreshed;
            await two.refresh();
            expect(unsaved()).toBeUndefined();
            timers.fire();
            await two.refresh();
            expect(fake.calls.state).toHaveLength(1);
            close();
        });

        it('are caught up on by themselves, until a save of them is answered', async () => {
            const { fake, one, saves, lose, close, unsaved } = await twoReaders();
            await vi.waitFor(() => expect(one.behind()).toBe(false));
            await lose();
            const reads = fake.calls.read.length;
            const outages = one.outage();
            expect(await one.catchUp()).toBe(true);
            expect(one.outage()).toBe(outages);
            saves(null);
            expect(await one.catchUp()).toBe(false);
            expect(one.behind()).toBe(false);
            expect(one.outage()).toBe(outages + 1);
            expect(unsaved()).toBeUndefined();
            expect(fake.calls.state).toHaveLength(3);
            expect(fake.calls.read).toHaveLength(reads);
            close();
        });

        it('aren’t sent again by a retry that waited while they were refused', async () => {
            const { fake, timers, one, two, saves, close, unsaved } = await twoReaders();
            await vi.waitFor(() => expect(two.state().run).not.toBeNull());
            saves(refusal());
            const release = fake.holdSaves();
            one.toggleRow('by_region', 'West');
            timers.fire();
            await vi.waitFor(() => expect(fake.calls.state).toHaveLength(1));
            // Closed and opened again meanwhile: the same rows wait to be sent.
            one.toggleRow('by_region', 'West');
            one.toggleRow('by_region', 'West');
            timers.fire();
            release();
            await vi.waitFor(() => expect(unsaved()).toBeUndefined());
            await one.refresh();
            expect(fake.calls.state).toHaveLength(1);
            // One changed since is.
            one.toggleRow('by_region', 'Northeast');
            timers.fire();
            await vi.waitFor(() => expect(fake.calls.state).toHaveLength(2));
            expect(fake.calls.state[1]).toEqual({ open: { by_region: ['West', 'Northeast'] } });
            close();
        });
    });

    it('keeps what a row opened to while a refresh keeps its table’s figures', async () => {
        const fake = fakeSource();
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        await reader.open();
        const west = () => reader.state().details[detailKey('by_region', 'West')]?.status;
        reader.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(west()).toBe('ready'));
        const { run } = fake.source;
        fake.source.run = async (...asked) => {
            const answer = await run(...asked);
            const busy = { status: 'error', code: DASHBOARD_RUN_CODES.rateLimited, message: 'Not now.' } as const;
            return { ...answer, blocks: { ...answer.blocks, by_region: busy } };
        };
        fake.detailDown(true);
        await reader.refresh();
        expect(reader.state().run?.kept?.blocks).toHaveProperty('by_region');
        expect(west()).toBe('ready');
        expect(fake.calls.detail).toHaveLength(1);
        reader.close();
    });

    it('is behind while an open row is, and reads only the row again', async () => {
        const { fake, reader, later } = await offlineReader({
            dashboard: dashboard(3, { params: {}, open: { by_region: ['West'] } }),
        });
        const status = () => reader.state().details[detailKey('by_region', 'West')]?.status;
        await vi.waitFor(() => expect(status()).toBe('failed'));
        fake.offline(false);
        fake.detailDown(true);
        expect(await reader.catchUp()).toBe(true);
        expect(reader.state().error).toBeNull();
        expect(reader.behind()).toBe(true);
        expect(reader.outage()).toBe(0);
        const { read, run } = fake.calls;
        const asked = [read.length, run.length];
        later(RUN_REUSE_MS * 2);
        fake.detailDown(false);
        expect(await reader.catchUp()).toBe(false);
        expect(status()).toBe('ready');
        expect([read.length, run.length]).toEqual(asked);
        expect(reader.outage()).toBe(1);
        reader.close();
    });

    it('takes over a pull to refresh made while it reads: one run, and that one fresh', async () => {
        const { fake, reader } = await offlineReader();
        fake.offline(false);
        const reads = fake.calls.read.length;
        const release = fake.holdReads();
        const catching = reader.catchUp();
        await vi.waitFor(() => expect(fake.calls.read).toHaveLength(reads + 1));
        const pulled = reader.refresh();
        release();
        await Promise.all([catching, pulled]);
        expect(fake.calls.read).toHaveLength(reads + 1);
        expect(fake.calls.run).toEqual([expect.objectContaining({ fresh: true })]);
        reader.close();
    });

    it('runs a pull made while its own run is out after it, so the fresh run is the one shown', async () => {
        const { fake, reader } = await offlineReader();
        fake.offline(false);
        const release = fake.holdRuns();
        const catching = reader.catchUp();
        await vi.waitFor(() => expect(fake.calls.run).toHaveLength(1));
        const pulled = reader.refresh();
        release();
        await Promise.all([catching, pulled]);
        expect(fake.calls.run).toHaveLength(2);
        expect(fake.calls.run[1]).toMatchObject({ fresh: true });
        expect(reader.state().run?.at).toBe(5_002);
        reader.close();
    });

    it.each(['with the definition', 'alone'])(
        'runs a pull made while an open row is read again, %s, after it and after the run its newer version asks for',
        async (phase) => {
            const { fake, reader, later } = await offlineReader({
                dashboard: dashboard(3, { params: {}, open: { by_region: ['West'] } }),
            });
            fake.offline(false);
            if (phase === 'alone') {
                fake.detailDown(true);
                await reader.catchUp();
                fake.detailDown(false);
                expect(reader.state().error).toBeNull();
            }
            const details = fake.calls.detail.length;
            const release = fake.holdDetails();
            const catching = reader.catchUp();
            await vi.waitFor(() => expect(fake.calls.detail).toHaveLength(details + 1));
            const reads = fake.calls.read.length;
            const pulled = reader.refresh();
            await new Promise((resolve) => setImmediate(resolve));
            expect(fake.calls.read).toHaveLength(reads);
            later(RUN_REUSE_MS);
            fake.setVersion(4);
            release();
            await Promise.all([catching, pulled]);
            expect(fake.calls.run.at(-1)).toMatchObject({ fresh: true });
            expect(fake.calls.run.filter((body) => body.fresh === true)).toHaveLength(1);
            expect(reader.state().run?.at).toBe(5_000 + fake.calls.run.length);
            reader.close();
        },
    );

    it('keeps a pull it took over fresh when a row then answers with a newer version', async () => {
        const { fake, reader } = await offlineReader({
            dashboard: dashboard(3, { params: {}, open: { by_region: ['West'] } }),
        });
        fake.offline(false);
        const [read, detail] = [fake.calls.read.length, fake.calls.detail.length];
        const reads = fake.holdReads();
        const details = fake.holdDetails();
        const catching = reader.catchUp();
        await vi.waitFor(() => expect(fake.calls.read).toHaveLength(read + 1));
        const pulled = reader.refresh();
        reads();
        await vi.waitFor(() => expect(fake.calls.detail).toHaveLength(detail + 1));
        fake.setVersion(4);
        details();
        await Promise.all([catching, pulled]);
        expect(fake.calls.run.map((body) => body.fresh)).toEqual([true, true]);
        expect(reader.state().run?.version).toBe(4);
        reader.close();
    });

    it('counts no outage as over while its rows are cleared to be read again and fail once more', async () => {
        const { fake, reader } = await offlineReader({
            dashboard: dashboard(3, { params: {}, open: { by_region: ['West'] } }),
        });
        const failed = () =>
            vi.waitFor(() => expect(reader.state().details[detailKey('by_region', 'West')]?.status).toBe('failed'));
        await failed();
        // Opened again by hand, so it stays open over a newer definition.
        reader.toggleRow('by_region', 'West');
        reader.toggleRow('by_region', 'West');
        await failed();
        fake.offline(false);
        fake.detailDown(true);
        expect(await reader.catchUp()).toBe(true);
        // A choice's run clears the rows, then reads them.
        const runs = fake.calls.run.length;
        reader.choose('channel', 'in_store');
        await vi.waitFor(() => expect(fake.calls.run).toHaveLength(runs + 1));
        await vi.waitFor(() => expect(reader.behind()).toBe(true));
        expect(reader.outage()).toBe(0);
        // So does a newer definition, read by a pull.
        fake.setVersion(4);
        await reader.refresh();
        await vi.waitFor(() => expect(reader.behind()).toBe(true));
        expect(reader.outage()).toBe(0);
        // And a row's answer of a newer version, whose read again fails.
        fake.detailDown(false);
        fake.setDetailVersion(5);
        const release = fake.holdDetails();
        const catching = reader.catchUp();
        await new Promise((resolve) => setImmediate(resolve));
        fake.refuse(new DashboardSourceError('offline', 'no answer'));
        release();
        expect(await catching).toBe(true);
        expect(reader.outage()).toBe(0);
        // All of it answered: over, once.
        fake.refuse(null);
        fake.setDetailVersion(null);
        expect(await reader.catchUp()).toBe(false);
        expect(reader.outage()).toBe(1);
        reader.close();
    });

    it('waits for a choice’s run and for a row’s own read', async () => {
        const { fake, reader } = await offlineReader({
            dashboard: dashboard(3, { params: {}, open: { by_region: ['West'] } }),
        });
        await vi.waitFor(() => expect(reader.behind()).toBe(true));
        const runs = fake.holdRuns();
        reader.choose('channel', 'in_store');
        expect(reader.behind()).toBe(false);
        runs();
        await vi.waitFor(() => expect(reader.behind()).toBe(true));
        const details = fake.holdDetails();
        reader.retryRow('by_region', 'West');
        expect(reader.behind()).toBe(false);
        details();
        await vi.waitFor(() => expect(reader.behind()).toBe(true));
        reader.close();
    });

    it('counts an outage a pull to refresh ended', async () => {
        const { fake, reader } = await offlineReader();
        expect(await reader.catchUp()).toBe(true);
        expect(reader.outage()).toBe(0);
        fake.offline(false);
        await reader.refresh();
        expect(reader.outage()).toBe(1);
        reader.close();
    });

    it('is not behind while a read or a run is out, nor after an answer that would not change', async () => {
        const { fake, reader } = await offlineReader();
        fake.offline(false);
        const release = fake.holdRuns();
        const catching = reader.catchUp();
        expect(reader.behind()).toBe(false);
        await vi.waitFor(() => expect(fake.calls.run).toHaveLength(1));
        expect(reader.behind()).toBe(false);
        expect(reader.state().reading).toBe(true);
        release();
        await catching;
        expect(reader.state().reading).toBe(false);
        fake.refuse(new DashboardSourceError('failed', 'busy', 429));
        await reader.refresh();
        expect(reader.state().error?.status).toBe(429);
        expect(reader.behind()).toBe(false);
        fake.refuse(new DashboardSourceError('failed', 'down', 503));
        await reader.refresh();
        expect(reader.behind()).toBe(true);
        reader.close();
        expect(reader.behind()).toBe(false);
    });

    it('clears a dashboard lost during the outage', async () => {
        const { fake, reader } = await offlineReader();
        fake.offline(false);
        fake.refuse(new DashboardSourceError('refused', 'x', 404, DASHBOARD_ROUTE_CODES.notFound));
        expect(await reader.catchUp()).toBe(false);
        expect(reader.state()).toMatchObject({ dashboard: null, run: null });
        expect(reader.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.notFound);
        reader.close();
    });
});

describe('the list', () => {
    it('stays offline while it is read again, until an answer', async () => {
        const fake = fakeSource();
        const { copies, putList } = memoryCopies();
        putList([], 7);
        fake.offline(true);
        const { error } = await readDashboardList(fake.source, copies, () => {});
        fake.offline(false);
        const kinds: (string | undefined)[] = [];
        await readDashboardList(fake.source, copies, (state) => kinds.push(state.error?.kind), { last: error });
        expect(kinds).toEqual(['offline', undefined]);
    });

    it('shows the stored list at once, then the server’s, which it keeps', async () => {
        const fake = fakeSource();
        const { copies, putList, list } = memoryCopies();
        putList([], 7);
        const states: string[] = [];
        const last = await readDashboardList(fake.source, copies, (state) => states.push(state.from), { now: () => 9 });
        expect(states).toEqual(['stored', 'server']);
        expect(last.list?.dashboards.map((row) => row.id)).toEqual(['db1']);
        expect(list()).toMatchObject({ readAt: 9 });
    });

    it('keeps what shows offline, with its time, and drops it on a refusal', async () => {
        const fake = fakeSource();
        const { copies, putList } = memoryCopies();
        putList([], 7);
        fake.offline(true);
        const offline = await readDashboardList(fake.source, copies, () => {});
        expect(offline).toMatchObject({ from: 'stored', storedAt: 7, loading: false });
        expect(offline.error?.kind).toBe('offline');
        fake.offline(false);
        fake.source.list = async () => {
            throw new DashboardSourceError('refused', 'x', 404, DASHBOARD_ROUTE_CODES.flagsUnavailable);
        };
        const refused = await readDashboardList(fake.source, copies, () => {});
        expect(refused.list).toBeNull();
        expect(refused.error?.code).toBe(DASHBOARD_ROUTE_CODES.flagsUnavailable);
    });
});

describe('review fixes (CB-452)', () => {
    it('clears a lost Space’s dashboard at once, and neither keeps nor shows a run begun before the drop', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        rows.set(key('everyday', 'db1'), storedCopy({ ranAt: -RUN_REUSE_MS }));
        const release = fake.holdRuns();
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        const opening = reader.open();
        await vi.waitFor(() => expect(fake.calls.run).toHaveLength(1));
        fake.refuse(new DashboardSourceError('refused', 'gone', 404, DASHBOARD_ROUTE_CODES.notFound));
        await copies.dropSpace('everyday');
        expect(reader.state().dashboard).toBeNull();
        expect(reader.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.forbidden);
        release();
        await opening;
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        expect(reader.state().run).toBeNull();
        expect(reader.state().dashboard).toBeNull();
        reader.close();
    });

    it('reopens offline with the settings the stored run ran with', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        const first = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await first.open();
        first.choose('basis', 'accrual');
        await vi.waitFor(() => expect(first.state().run?.params).toMatchObject({ basis: 'accrual' }));
        await vi.waitFor(() =>
            expect(rows.get(key('everyday', 'db1'))?.run?.params).toMatchObject({ basis: 'accrual' }),
        );
        first.close();
        expect(rows.get(key('everyday', 'db1'))?.dashboard.state?.params).toMatchObject({ basis: 'accrual' });

        fake.offline(true);
        const again = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await again.open();
        expect(again.state().run?.params).toMatchObject({ basis: 'accrual' });
        expect(again.state().params).toMatchObject({ basis: 'accrual' });
        again.close();
    });

    it('shows the settings of a stored run even when the remembered state says otherwise', async () => {
        const fake = fakeSource();
        fake.offline(true);
        const { copies, rows, key } = memoryCopies();
        const accrual = { ...salesRun, params: { ...salesRun.params, basis: 'accrual' } };
        rows.set(key('everyday', 'db1'), storedCopy({ run: accrual }));
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        expect(reader.state().params).toMatchObject({ basis: 'accrual' });
        reader.close();
    });

    it('drops a row’s detail of another version, then reads the definition and runs again', async () => {
        const fake = fakeSource();
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        await reader.open();
        expect(reader.state().run?.version).toBe(3);
        // Saved as version 4 after the phone read version 3: the detail answers 4.
        fake.setVersion(4);
        reader.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(reader.state().run?.version).toBe(4));
        expect(reader.state().dashboard?.dashboard.version).toBe(4);
        // The open row's detail is read again under version 4, and only that one shows.
        await vi.waitFor(() => expect(reader.state().details[detailKey('by_region', 'West')]?.status).toBe('ready'));
        expect(fake.calls.detail).toHaveLength(2);
        reader.close();
    });

    it('reads again only once for a detail that keeps answering another version', async () => {
        const fake = fakeSource();
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        await reader.open();
        fake.setDetailVersion(9);
        reader.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(reader.state().details[detailKey('by_region', 'West')]?.status).toBe('failed'));
        expect(fake.calls.run).toHaveLength(2);
        reader.close();
    });

    it('reads again once for each table whose rows open by now, and no more while they stay locked', async () => {
        const fake = fakeSource();
        const { read } = fake.source;
        let locked = ['by_region.detail', 'other.detail'];
        Object.assign(fake.source, {
            read: async (...asked: Parameters<typeof read>) => {
                const answer = await read(asked[0], null);
                if (answer.status !== 'fresh') {
                    return answer;
                }
                const { response } = answer;
                const dashboard = { ...response.dashboard, locked };
                return { status: 'fresh', tag: JSON.stringify(locked), response: { ...response, dashboard } };
            },
        });
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        const status = (block: string) => reader.state().details[detailKey(block, 'West')]?.status;
        await reader.open();
        const reads = fake.calls.read.length;
        // The first one is readable by now; the other one follows, with no save between them.
        locked = ['other.detail'];
        reader.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(status('by_region')).toBe('ready'));
        expect(fake.calls.read).toHaveLength(reads + 1);
        reader.toggleRow('other', 'West');
        await vi.waitFor(() => expect(fake.calls.read).toHaveLength(reads + 2));
        // One that stays locked, whatever its rows answer, settles with a failure.
        locked = ['by_region.detail'];
        await reader.refresh();
        await vi.waitFor(() => expect(status('by_region')).toBe('failed'));
        const settled = fake.calls.read.length;
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(fake.calls.read).toHaveLength(settled);
        expect(settled).toBe(reads + 4);
        reader.close();
    });

    it('keeps the shown run’s settings on its figures while a choice runs, then shows the choice with its run', async () => {
        const fake = fakeSource();
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        await reader.open();
        const release = fake.holdRuns();
        reader.choose('basis', 'accrual');
        expect(reader.state().running).toBe(true);
        expect(reader.state().params).toMatchObject({ basis: 'cash' });
        expect(reader.state().asked).toMatchObject({ basis: 'accrual' });
        release();
        await vi.waitFor(() => expect(reader.state().running).toBe(false));
        expect(reader.state().params).toMatchObject({ basis: 'accrual' });
        expect(reader.state().run?.params).toMatchObject({ basis: 'accrual' });
        expect(reader.state().asked).toBeNull();
        reader.close();
    });

    it('puts a choice back when its run fails, and saves the settings shown', async () => {
        const fake = fakeSource();
        const timers = manualTimers();
        const reader = createDashboardReader({
            source: fake.source,
            copies: null,
            id: 'db1',
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });
        await reader.open();
        fake.offline(true);
        reader.choose('basis', 'accrual');
        await vi.waitFor(() => expect(reader.state().running).toBe(false));
        expect(reader.state().error?.kind).toBe('offline');
        expect(reader.state().run?.params).toMatchObject({ basis: 'cash' });
        expect(reader.state().params).toMatchObject({ basis: 'cash' });
        expect(reader.state().asked).toBeNull();
        timers.fire();
        await vi.waitFor(() => expect(fake.calls.state).toHaveLength(1));
        expect(fake.calls.state[0]?.params).toMatchObject({ basis: 'cash' });
        // Back online, the next run asks with the settings shown, not the choice that failed.
        fake.offline(false);
        await reader.refresh();
        expect(fake.calls.run.at(-1)?.params).toMatchObject({ basis: 'cash' });
        reader.close();
    });

    it('saves the settings shown again when a choice’s save went before its run failed', async () => {
        const fake = fakeSource();
        const timers = manualTimers();
        const reader = createDashboardReader({
            source: fake.source,
            copies: null,
            id: 'db1',
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });
        await reader.open();
        const release = fake.holdRuns();
        reader.choose('basis', 'accrual');
        // The debounce fires while the run waits: the choice is saved.
        timers.fire();
        await vi.waitFor(() => expect(fake.calls.state).toHaveLength(1));
        expect(fake.calls.state[0]?.params).toMatchObject({ basis: 'accrual' });
        fake.offline(true);
        release();
        await vi.waitFor(() => expect(reader.state().running).toBe(false));
        expect(reader.state().params).toMatchObject({ basis: 'cash' });
        // The rollback is saved too.
        expect(timers.size()).toBe(1);
        timers.fire();
        await vi.waitFor(() => expect(fake.calls.state).toHaveLength(2));
        expect(fake.calls.state[1]?.params).toMatchObject({ basis: 'cash' });
        reader.close();
    });

    it('shows nothing of a stored copy whose Space was dropped while it was read', async () => {
        const fake = fakeSource();
        fake.offline(true);
        const { copies, rows, key } = memoryCopies();
        rows.set(key('everyday', 'db1'), storedCopy());
        const load = copies.load;
        copies.load = async (id) => {
            const copy = await load(id);
            // The Space goes after the copy was read, before the reader shows it.
            await copies.dropSpace('everyday');
            return copy;
        };
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        expect(reader.state().dashboard).toBeNull();
        expect(reader.state().run).toBeNull();
        expect(reader.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.forbidden);
        expect(fake.calls.read).toEqual([]);
        reader.close();
    });

    it('leaves a Space dropped while the list is read out of the list shown and kept', async () => {
        const fake = fakeSource();
        const { copies, list: kept } = memoryCopies();
        const list = fake.source.list;
        fake.source.list = async () => {
            const answer = await list();
            await copies.dropSpace('everyday');
            return answer;
        };
        const state = await readDashboardList(fake.source, copies, () => {});
        expect(state.list?.dashboards).toEqual([]);
        expect(kept()?.rows).toEqual([]);
    });

    it('changes one setting from the ones shown, never resetting another to its default', async () => {
        const fake = fakeSource();
        fake.offline(true);
        const { copies, rows, key } = memoryCopies();
        const ytd = { ...salesRun, params: { ...salesRun.params, period: 'ytd' } };
        rows.set(key('everyday', 'db1'), storedCopy({ run: ytd, asked: ytd.params }));
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        expect(reader.state().params).toMatchObject({ period: 'ytd' });
        fake.offline(false);
        reader.choose('basis', 'accrual');
        await vi.waitFor(() => expect(reader.state().running).toBe(false));
        expect(fake.calls.run.at(-1)?.params).toMatchObject({ basis: 'accrual', period: 'ytd' });
        expect(reader.state().params).toMatchObject({ basis: 'accrual', period: 'ytd' });
        reader.close();
    });

    it('puts back every setting as shown when a choice’s run fails', async () => {
        const fake = fakeSource();
        fake.offline(true);
        const { copies, rows, key } = memoryCopies();
        const ytd = { ...salesRun, params: { ...salesRun.params, period: 'ytd' } };
        rows.set(key('everyday', 'db1'), storedCopy({ run: ytd, asked: ytd.params }));
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        reader.choose('basis', 'accrual');
        await vi.waitFor(() => expect(reader.state().running).toBe(false));
        expect(reader.state().params).toMatchObject({ basis: 'cash', period: 'ytd' });
        fake.offline(false);
        await reader.refresh();
        expect(fake.calls.run.at(-1)?.params).toMatchObject({ basis: 'cash', period: 'ytd' });
        reader.close();
    });

    it('takes the server’s open rows over the copy’s, except for tables toggled this visit', async () => {
        const fake = fakeSource();
        const read = fake.source.read;
        fake.source.read = async (id, tag) => {
            const answer = await read(id, tag);
            return answer.status === 'fresh'
                ? { ...answer, response: { ...answer.response, state: { params: {}, open: {} } } }
                : answer;
        };
        const { copies, rows, key } = memoryCopies();
        rows.set(
            key('everyday', 'db1'),
            storedCopy({ tag: 'W/"old"', dashboard: dashboard(3, { params: {}, open: { by_region: ['West'] } }) }),
        );
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        // Collapsed on the web: the server's empty list wins over the copy's.
        expect(reader.state().open.by_region ?? []).toEqual([]);
        reader.toggleRow('by_region', 'East');
        fake.setVersion(4);
        await reader.refresh();
        // Toggled this visit: the person's rows stay.
        expect(reader.state().open.by_region).toEqual(['East']);
        reader.close();
    });

    it('sends one state save at a time, the changes made meanwhile after it, in order', async () => {
        const fake = fakeSource();
        const timers = manualTimers();
        const reader = createDashboardReader({
            source: fake.source,
            copies: null,
            id: 'db1',
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });
        await reader.open();
        reader.choose('basis', 'accrual');
        await vi.waitFor(() => expect(reader.state().running).toBe(false));
        const release = fake.holdSaves();
        timers.fire();
        await vi.waitFor(() => expect(fake.calls.state).toHaveLength(1));
        reader.choose('basis', 'cash');
        await vi.waitFor(() => expect(reader.state().running).toBe(false));
        timers.fire();
        // The second waits for the first.
        await Promise.resolve();
        expect(fake.calls.state).toHaveLength(1);
        release();
        await vi.waitFor(() => expect(fake.calls.state).toHaveLength(2));
        expect(fake.calls.state.map((body) => body.params?.basis)).toEqual(['accrual', 'cash']);
        reader.close();
    });

    it('settles the details of the rows a stored copy keeps open when it opens offline', async () => {
        const fake = fakeSource();
        fake.offline(true);
        const { copies, rows, key } = memoryCopies();
        rows.set(
            key('everyday', 'db1'),
            storedCopy({ dashboard: dashboard(3, { params: {}, open: { by_region: ['West'] } }) }),
        );
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        expect(reader.state().open).toEqual({ by_region: ['West'] });
        await vi.waitFor(() => expect(reader.state().details[detailKey('by_region', 'West')]?.status).toBe('failed'));
        const detail = reader.state().details[detailKey('by_region', 'West')];
        expect(detail?.status === 'failed' && detail.error.kind).toBe('offline');
        reader.close();
    });

    it('keeps saves in order across a reopen while one is still out', async () => {
        const fake = fakeSource();
        const timers = manualTimers();
        const { copies } = memoryCopies();
        const open = () =>
            createDashboardReader({
                source: fake.source,
                copies,
                id: 'db1',
                setTimer: timers.setTimer,
                clearTimer: timers.clearTimer,
            });
        const first = open();
        await first.open();
        first.choose('basis', 'accrual');
        await vi.waitFor(() => expect(first.state().running).toBe(false));
        const release = fake.holdSaves();
        timers.fire();
        await vi.waitFor(() => expect(fake.calls.state).toHaveLength(1));
        first.close();

        const again = open();
        const opening = again.open();
        // The stored copy shows; the read waits for the save still out.
        await vi.waitFor(() => expect(again.state().dashboard).not.toBeNull());
        again.choose('basis', 'cash');
        timers.fire();
        // The reopened screen's save waits for the one the closed screen left out.
        await Promise.resolve();
        expect(fake.calls.state).toHaveLength(1);
        release();
        await opening;
        await vi.waitFor(() => expect(again.state().running).toBe(false));
        timers.fire();
        await vi.waitFor(() => expect(fake.calls.state).toHaveLength(2));
        expect(fake.calls.state.map((body) => body.params?.basis)).toEqual(['accrual', 'cash']);
        again.close();
    });

    it('reads the server’s state on a reopen only once a save the closed screen left out has landed', async () => {
        const fake = fakeSource();
        const timers = manualTimers();
        const { copies, rows, key } = memoryCopies();
        // The server answers with the state last saved, under a new tag after each save.
        fake.source.read = async () => {
            fake.calls.read.push(null);
            const params = fake.calls.state.at(-1)?.params;
            const saved = fake.calls.state.length;
            return {
                status: 'fresh',
                response: dashboard(3, params === undefined ? null : { params, open: {} }),
                tag: `W/"3-${saved}"`,
            };
        };
        const open = () =>
            createDashboardReader({
                source: fake.source,
                copies,
                id: 'db1',
                setTimer: timers.setTimer,
                clearTimer: timers.clearTimer,
            });
        const first = open();
        await first.open();
        first.choose('basis', 'accrual');
        await vi.waitFor(() => expect(first.state().running).toBe(false));
        const release = fake.holdSaves();
        first.close();
        await vi.waitFor(() => expect(fake.calls.state).toHaveLength(1));

        const reads = fake.calls.read.length;
        const again = open();
        const opening = again.open();
        await vi.waitFor(() => expect(again.state().dashboard).not.toBeNull());
        expect(again.state().params.basis).toBe('accrual');
        await Promise.resolve();
        expect(fake.calls.read).toHaveLength(reads);
        release();
        await opening;
        expect(fake.calls.read).toHaveLength(reads + 1);
        expect(again.state().params.basis).toBe('accrual');
        expect(rows.get(key('everyday', 'db1'))?.dashboard.state?.params.basis).toBe('accrual');
        again.close();
    });

    it('keeps opened and closed rows in the copy, so a reopen offline shows them as left', async () => {
        const fake = fakeSource();
        const { copies } = memoryCopies();
        const open = async () => {
            const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
            await reader.open();
            return reader;
        };
        const first = await open();
        first.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(first.state().details[detailKey('by_region', 'West')]?.status).toBe('ready'));
        first.close();

        fake.offline(true);
        const offline = await open();
        expect(offline.state().open).toEqual({ by_region: ['West'] });
        offline.toggleRow('by_region', 'West');
        offline.close();

        const last = await open();
        expect(last.state().open).toEqual({ by_region: [] });
        last.close();
    });

    it('finds a link’s copy kept without the list, and a refusal drops it', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        const first = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await first.open();
        first.close();
        expect(rows.has(key('everyday', 'db1'))).toBe(true);

        fake.offline(true);
        const offline = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await offline.open();
        expect(offline.state().dashboard?.dashboard.spaceId).toBe('everyday');
        offline.close();

        fake.offline(false);
        fake.source.read = async () => {
            throw new DashboardSourceError('refused', 'gone', 404, DASHBOARD_ROUTE_CODES.notFound);
        };
        const refused = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await refused.open();
        expect(refused.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.notFound);
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        refused.close();
    });

    it('drops what shows and the copy when a row’s detail is refused for the dashboard', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        expect(rows.has(key('everyday', 'db1'))).toBe(true);
        fake.source.detail = async () => {
            throw new DashboardSourceError('refused', 'gone', 404, DASHBOARD_ROUTE_CODES.notFound);
        };
        reader.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(reader.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.notFound));
        expect(reader.state().dashboard).toBeNull();
        expect(reader.state().run).toBeNull();
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        reader.close();
    });

    it('drops what shows and the copy when a run is refused, with no read first', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        const reads = fake.calls.read.length;
        fake.source.run = async () => {
            throw new DashboardSourceError('refused', 'no', 403, DASHBOARD_ROUTE_CODES.forbidden);
        };
        reader.choose('basis', 'accrual');
        await vi.waitFor(() => expect(reader.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.forbidden));
        expect(reader.state().dashboard).toBeNull();
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        expect(fake.calls.read).toHaveLength(reads);
        reader.close();
    });

    it('takes no failure of a run after its reader closed: nothing is put back or saved', async () => {
        const fake = fakeSource();
        const timers = manualTimers();
        const reader = createDashboardReader({
            source: fake.source,
            copies: null,
            id: 'db1',
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });
        await reader.open();
        const release = fake.holdRuns();
        reader.choose('basis', 'accrual');
        // Leaving saves the choice that waits.
        reader.close();
        await vi.waitFor(() => expect(fake.calls.state).toHaveLength(1));
        fake.offline(true);
        release();
        await vi.waitFor(() => expect(fake.calls.run).toHaveLength(2));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(timers.size()).toBe(0);
        expect(fake.calls.state).toHaveLength(1);
        expect(fake.calls.state[0]?.params).toMatchObject({ basis: 'accrual' });
    });

    it('keeps this visit’s toggled rows in the copy over a fresh read', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        reader.toggleRow('by_region', 'East');
        fake.setVersion(4);
        await reader.refresh();
        expect(rows.get(key('everyday', 'db1'))?.dashboard.dashboard.version).toBe(4);
        expect(rows.get(key('everyday', 'db1'))?.dashboard.state?.open).toEqual({ by_region: ['East'] });
        reader.close();
    });

    it('applies nothing of a definition read begun before a refusal cleared the dashboard', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        // A refresh's read waits; meanwhile a row's detail is refused for the dashboard.
        let answerRead = () => {};
        const read = fake.source.read;
        fake.source.read = async (id, _tag) => {
            await new Promise<void>((resolve) => {
                answerRead = resolve;
            });
            return read(id, null);
        };
        fake.source.detail = async () => {
            throw new DashboardSourceError('refused', 'no', 403, DASHBOARD_ROUTE_CODES.forbidden);
        };
        const refreshing = reader.refresh();
        reader.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(reader.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.forbidden));
        fake.offline(true);
        answerRead();
        await refreshing;
        expect(reader.state().dashboard).toBeNull();
        expect(reader.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.forbidden);
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        reader.close();
    });

    it('drops the dashboard when a closed row’s detail comes back refused for it', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        let refuse = () => {};
        fake.source.detail = () =>
            new Promise((_, reject) => {
                refuse = () => reject(new DashboardSourceError('refused', 'gone', 404, DASHBOARD_ROUTE_CODES.notFound));
            });
        reader.toggleRow('by_region', 'West');
        reader.toggleRow('by_region', 'West');
        refuse();
        await vi.waitFor(() => expect(reader.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.notFound));
        expect(reader.state().dashboard).toBeNull();
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        reader.close();
    });

    it.each([
        ['drops the dashboard when a superseded run is refused and so is the read after it', true],
        ['keeps the dashboard when a superseded run is refused and the read after it isn’t', false],
    ])('%s', async (_name, gone) => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        const run = fake.source.run;
        let refuse = () => {};
        let calls = 0;
        fake.source.run = (id, body) => {
            calls += 1;
            return calls === 1
                ? new Promise((_, reject) => {
                      refuse = () =>
                          reject(new DashboardSourceError('refused', 'no', 403, DASHBOARD_ROUTE_CODES.forbidden));
                  })
                : run(id, body);
        };
        reader.choose('basis', 'accrual');
        reader.choose('basis', 'cash');
        await vi.waitFor(() => expect(reader.state().running).toBe(false));
        expect(reader.state().dashboard).not.toBeNull();
        // The newer run was answered after this one was asked, so the refusal may be old: a read says.
        const read = vi.fn(fake.source.read);
        fake.source.read = gone
            ? read.mockRejectedValue(new DashboardSourceError('refused', 'no', 403, DASHBOARD_ROUTE_CODES.forbidden))
            : read;
        refuse();
        await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
        if (!gone) {
            await new Promise((resolve) => setImmediate(resolve));
            expect(reader.state()).toMatchObject({ refused: null, running: false });
            expect(reader.state().dashboard).not.toBeNull();
            expect(rows.has(key('everyday', 'db1'))).toBe(true);
            reader.close();
            return;
        }
        await vi.waitFor(() => expect(reader.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.forbidden));
        expect(reader.state().dashboard).toBeNull();
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        reader.close();
    });

    it('drops the dashboard when a state save is refused for it', async () => {
        const fake = fakeSource();
        const timers = manualTimers();
        const { copies, rows, key } = memoryCopies();
        const reader = createDashboardReader({
            source: fake.source,
            copies,
            id: 'db1',
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });
        await reader.open();
        fake.source.saveState = async () => {
            throw new DashboardSourceError('refused', 'no', 403, DASHBOARD_ROUTE_CODES.forbidden);
        };
        reader.toggleRow('by_region', 'West');
        timers.fire();
        await vi.waitFor(() => expect(reader.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.forbidden));
        expect(reader.state().dashboard).toBeNull();
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        reader.close();
    });

    it('settles the kept-open rows’ details when the run fails after a fresh read', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        rows.set(
            key('everyday', 'db1'),
            storedCopy({
                ranAt: -RUN_REUSE_MS,
                dashboard: dashboard(3, { params: {}, open: { by_region: ['West'] } }),
            }),
        );
        fake.source.run = async () => {
            throw new DashboardSourceError('refused', 'slow down', 429);
        };
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        expect(reader.state()).toMatchObject({ error: null, run: { kept: {} } });
        await vi.waitFor(() =>
            expect(['ready', 'failed']).toContain(reader.state().details[detailKey('by_region', 'West')]?.status),
        );
        reader.close();
    });

    it('drops the stored list on a refusal, so reopening offline shows none, and with the flag off every copy', async () => {
        const fake = fakeSource();
        const { copies, rows, key, list } = memoryCopies();
        rows.set(key('everyday', 'db1'), storedCopy());
        expect((await readDashboardList(fake.source, copies, () => {})).list).not.toBeNull();
        expect(list()?.rows).toHaveLength(1);
        fake.source.list = async () => {
            throw new DashboardSourceError('refused', 'off', 404, DASHBOARD_ROUTE_CODES.flagsUnavailable);
        };
        expect((await readDashboardList(fake.source, copies, () => {})).list).toBeNull();
        expect(list()?.rows).toBeNull();
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        fake.offline(true);
        fake.source.list = async () => {
            throw new DashboardSourceError('offline', 'no answer');
        };
        const shown: (unknown | null)[] = [];
        const reopened = await readDashboardList(fake.source, copies, (next) => shown.push(next.list));
        expect(reopened.list).toBeNull();
        expect(shown.every((list) => list === null)).toBe(true);
    });

    it('keeps the settings shown on a pull to refresh, those remembered for this visit only too', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        // The stored run ran with `period` (remembered in the link only, never in the person's state).
        rows.set(
            key('everyday', 'db1'),
            storedCopy({ ranAt: -RUN_REUSE_MS, run: { ...salesRun, params: { ...salesRun.params, period: 'ytd' } } }),
        );
        fake.offline(true);
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        expect(reader.state().params).toMatchObject({ period: 'ytd' });
        fake.offline(false);
        await reader.refresh();
        expect(fake.calls.run.at(-1)).toMatchObject({ params: { period: 'ytd' }, fresh: true });
        expect(reader.state().params).toMatchObject({ period: 'ytd' });
        reader.close();
    });

    it('shows and keeps nothing of a list read begun before a refusal', async () => {
        const fake = fakeSource();
        const { copies, list: kept } = memoryCopies();
        const list = fake.source.list;
        let release: (() => void) | null = null;
        fake.source.list = async () => {
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            return list();
        };
        const shown: { list: unknown; error: DashboardSourceError | null }[] = [];
        const first = readDashboardList(fake.source, copies, (next) => shown.push(next));
        await vi.waitFor(() => expect(release).not.toBeNull());
        fake.source.list = async () => {
            throw new DashboardSourceError('refused', 'off', 404, DASHBOARD_ROUTE_CODES.flagsUnavailable);
        };
        const refused = await readDashboardList(fake.source, copies, (next) => shown.push(next));
        expect(refused.list).toBeNull();
        release!();
        await first;
        expect(shown.at(-1)?.list).toBeNull();
        expect(shown.at(-1)?.error?.code).toBe(DASHBOARD_ROUTE_CODES.flagsUnavailable);
        expect(kept()?.rows).toBeNull();
    });

    it('keeps the settings shown on a pull to refresh that reads a newer definition', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        rows.set(
            key('everyday', 'db1'),
            storedCopy({ ranAt: -RUN_REUSE_MS, run: { ...salesRun, params: { ...salesRun.params, period: 'ytd' } } }),
        );
        fake.offline(true);
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        expect(reader.state().params).toMatchObject({ period: 'ytd' });
        fake.offline(false);
        fake.setVersion(4);
        await reader.refresh();
        expect(fake.calls.run.at(-1)).toMatchObject({ params: { period: 'ytd' }, fresh: true });
        expect(reader.state().dashboard?.dashboard.version).toBe(4);
        expect(reader.state().params).toMatchObject({ period: 'ytd' });
        reader.close();
    });

    it('clears an open dashboard and keeps none of its run when the list says dashboards are off', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        // The dashboard's first run waits while the list is refused.
        const release = fake.holdRuns();
        const opening = reader.open();
        await vi.waitFor(() => expect(fake.calls.run).toHaveLength(1));
        fake.source.list = async () => {
            throw new DashboardSourceError('refused', 'off', 404, DASHBOARD_ROUTE_CODES.flagsUnavailable);
        };
        fake.refuse(new DashboardSourceError('refused', 'off', 404, DASHBOARD_ROUTE_CODES.flagsUnavailable));
        await readDashboardList(fake.source, copies, () => {});
        expect(reader.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.flagsUnavailable);
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        release();
        await opening;
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        expect(reader.state().dashboard).toBeNull();
        expect(reader.state().run).toBeNull();
        reader.close();
    });

    it('reads a dashboard again when a run asked for before it was refused is answered after', async () => {
        const fake = fakeSource();
        const { copies } = memoryCopies();
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        const release = fake.holdRuns();
        const opening = reader.open();
        await vi.waitFor(() => expect(fake.calls.run).toHaveLength(1));
        // Refused for a moment, then the person's again: only the run, sent before, says so.
        const refused = new DashboardSourceError('refused', 'gone', 404, DASHBOARD_ROUTE_CODES.notFound);
        copies.hear({ kind: 'refused', id: 'db1' }, copies.ask(), { refused });
        expect(reader.state()).toMatchObject({ dashboard: null, refused });
        release();
        await opening;
        await vi.waitFor(() => expect(reader.state().run).not.toBeNull());
        expect(reader.state()).toMatchObject({ refused: null, dashboard: { dashboard: { version: 3 } } });
        // The figures are a new run's, not the one from before the refusal.
        expect(fake.calls.run).toHaveLength(2);
        reader.close();
    });

    it('keeps the settings shown when a row’s detail of a newer version runs the dashboard again', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        rows.set(
            key('everyday', 'db1'),
            storedCopy({ ranAt: -RUN_REUSE_MS, run: { ...salesRun, params: { ...salesRun.params, period: 'ytd' } } }),
        );
        fake.offline(true);
        const reader = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await reader.open();
        expect(reader.state().params).toMatchObject({ period: 'ytd' });
        fake.offline(false);
        fake.setDetailVersion(4);
        fake.setVersion(4);
        const runs = fake.calls.run.length;
        reader.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(fake.calls.run.length).toBeGreaterThan(runs));
        await vi.waitFor(() => expect(reader.state().running).toBe(false));
        expect(fake.calls.run.at(-1)?.params).toMatchObject({ period: 'ytd' });
        expect(reader.state().params).toMatchObject({ period: 'ytd' });
        reader.close();
    });

    it('clears every reader of a dashboard one of them lost, and keeps none of their runs', async () => {
        const fake = fakeSource();
        const { copies, rows, key } = memoryCopies();
        const first = createDashboardReader({ source: fake.source, copies, id: 'db1' });
        await first.open();
        // A second screen of it (another tab) runs, held, while the first is refused.
        const release = fake.holdRuns();
        const second = createDashboardReader({
            source: fake.source,
            copies,
            id: 'db1',
            // Later than the first's run is reused for: it runs again.
            now: () => Date.now() + 10 * RUN_REUSE_MS,
        });
        const opening = second.open();
        await vi.waitFor(() => expect(fake.calls.run.length).toBeGreaterThanOrEqual(2));
        fake.source.detail = async () => {
            throw new DashboardSourceError('refused', 'gone', 404, DASHBOARD_ROUTE_CODES.notFound);
        };
        fake.refuse(new DashboardSourceError('refused', 'gone', 404, DASHBOARD_ROUTE_CODES.notFound));
        first.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(first.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.notFound));
        expect(second.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.notFound);
        expect(second.state().dashboard).toBeNull();
        release();
        await opening;
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        expect(second.state().run).toBeNull();
        first.close();
        second.close();
    });

    it('takes a state save’s refusal after the screen closed: the copy and every other reader of it go', async () => {
        const fake = fakeSource();
        const timers = manualTimers();
        const { copies, rows, key } = memoryCopies();
        const options = {
            source: fake.source,
            copies,
            id: 'db1',
            spaceId: 'everyday',
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        };
        const leaving = createDashboardReader(options);
        await leaving.open();
        const other = createDashboardReader({ ...options, now: () => Date.now() + 10 * RUN_REUSE_MS });
        await other.open();
        let refuse: (() => void) | null = null;
        fake.source.saveState = () =>
            new Promise((_, reject) => {
                refuse = () => reject(new DashboardSourceError('refused', 'no', 403, DASHBOARD_ROUTE_CODES.forbidden));
            });
        leaving.toggleRow('by_region', 'West');
        // Leaving flushes the save; its refusal comes after.
        leaving.close();
        await vi.waitFor(() => expect(refuse).not.toBeNull());
        refuse!();
        await vi.waitFor(() => expect(other.state().refused?.code).toBe(DASHBOARD_ROUTE_CODES.forbidden));
        expect(other.state().dashboard).toBeNull();
        expect(rows.has(key('everyday', 'db1'))).toBe(false);
        other.close();
    });

    it('settles a row with Retry when the read again a newer detail asks for fails', async () => {
        const fake = fakeSource();
        const reader = createDashboardReader({ source: fake.source, copies: null, id: 'db1' });
        await reader.open();
        fake.setDetailVersion(4);
        // The detail answers; the definition's read again gets no answer.
        fake.source.read = async () => {
            throw new DashboardSourceError('offline', 'no answer');
        };
        reader.toggleRow('by_region', 'West');
        await vi.waitFor(() => expect(reader.state().details[detailKey('by_region', 'West')]?.status).toBe('failed'));
        reader.close();
    });
});

// A computer that keeps failing to start (CB-644): a failed answer's cause
// in plain words with codes of their own (a missing computer image, a 503),
// each failed start counted, scheduled or by hand, and one notice to every
// admin once the failures in a row reach the limit in force, never again
// until a start works. Refusals neither count nor end the run.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { DEFAULT_COMPUTER_START_FAILURES_ALERT } from '@socio/shared/computers/computer-types';
import { LIMIT_SPECS, validLimit } from '@socio/shared/limits';

import { adminNotices } from '../src/server/composition/app/notices.js';
import { computerLimitsFromEnv } from '../src/server/composition/config.js';
import { serverText } from '../src/server/composition/i18n.js';
import {
    COMPUTER_IMAGE_MISSING,
    COMPUTER_SERVICE_NOT_AVAILABLE,
    ComputerService,
    serviceFailureOf,
} from '../src/server/computers/computer-service.js';
import { makeComputers } from '../src/server/computers/layer.js';
import {
    NOTICE_CLAIM_LEASE_MS,
    StartFailureAlerts,
    startFailureCause,
    startFailureNotice,
    type ComputerAdminNotice,
    type NoticeDelivery,
    type StartFailureAlertDeps,
} from '../src/server/computers/start-failures.js';
import { makeNotificationService } from '../src/server/notifications/layer.js';
import { limitDefaults } from '../src/server/settings/limits.js';

import { WorkspaceStore } from './helpers/stores.js';
import { testDatabase, testDatabaseFile } from './helpers/test-database.js';

const stores: WorkspaceStore[] = [];
const dirs: string[] = [];
afterEach(() => {
    for (const store of stores.splice(0)) {
        store.close();
    }
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});
/** A database file, for a restart (close and open again) or a second connection. */
function databaseFile() {
    const dir = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'computer-start-failures-'));
    dirs.push(dir);
    return testDatabaseFile(join(dir, 'db'));
}

const CONFIG = {
    computerSupervisorUrl: 'http://127.0.0.1:4312',
    computerSupervisorToken: 'supervisor-secret',
    computerToken: 'master-secret',
};
const T0 = Date.UTC(2026, 10, 7, 6, 0);
const running = (id: string) =>
    Response.json({
        botId: id,
        container: `company-brain-computer-${id}`,
        status: 'running',
        url: `http://company-brain-computer-${id}:4100`,
    });
const imageMissing = () =>
    Response.json(
        { error: 'Computer image openbot-agent-computer:latest is missing.', code: 'computer_image_missing' },
        { status: 503 },
    );

/** Failed starts, each awaited: the alerts' work is otherwise fire-and-forget. */
class Tracked extends StartFailureAlerts {
    pending: Promise<unknown>[] = [];
    override failed(dotId: string, error: unknown) {
        const done = super.failed(dotId, error);
        this.pending.push(done);
        return done;
    }
    settle() {
        return Promise.all(this.pending.splice(0));
    }
}

async function fixture(
    options: {
        threshold?: () => number;
        workspace?: WorkspaceStore;
        deliver?: (notice: ComputerAdminNotice) => Promise<NoticeDelivery>;
        start?: number;
    } = {},
) {
    const workspace = options.workspace ?? new WorkspaceStore(testDatabase());
    if (!options.workspace) {
        stores.push(workspace);
    }
    const dot = workspace.dots()[0];
    let answer: (url: string) => Response | Promise<Response> = () => running(dot.id);
    let listed = false;
    const transport: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith('/computers')) {
            return listed
                ? Response.json({ computers: [await running(dot.id).json()] })
                : Response.json({ computers: [] });
        }
        return answer(url);
    };
    const notices: ComputerAdminNotice[] = [];
    let now = options.start ?? T0;
    const deps: StartFailureAlertDeps = {
        threshold: options.threshold ?? (() => DEFAULT_COMPUTER_START_FAILURES_ALERT),
        dotName: (id) => workspace.dot(id)?.name,
        notifyAdmins:
            options.deliver ??
            (async (notice) => {
                notices.push(notice);
                return { sent: 2, failed: 0, reached: 2 };
            }),
        now: () => now,
    };
    const alerts = new Tracked(workspace.computers, deps);
    const service = new ComputerService(workspace, CONFIG, () => false, transport, 1000, {}, 1000, alerts);
    await workspace.computers.patch(dot.id, { enabled: true, browser: true, files: true, shell: true });
    /** A start by hand; its failure (or none). */
    const start = async () => {
        const error = await service.start(dot.id, 'user-1').then(
            () => undefined,
            (failure: unknown) => failure,
        );
        await alerts.settle();
        now += 60 * 60_000;
        return error;
    };
    /** A scheduled job's start; its failure (or none). */
    const scheduled = async (waitMs = 50) => {
        const error = await service.ensureRunning(dot.id, { waitMs }).then(
            () => undefined,
            (failure: unknown) => failure,
        );
        await alerts.settle();
        now += 24 * 60 * 60_000;
        return error;
    };
    return {
        workspace,
        dot,
        service,
        notices,
        start,
        scheduled,
        answer: (next: typeof answer) => (answer = next),
        list: (on: boolean) => (listed = on),
        /** The alerts' clock now. */
        clock: () => now,
        alerts,
    };
}

it('says a missing computer image plainly, with a code of its own, and keeps what the supervisor said apart', async () => {
    const f = await fixture();
    f.answer(imageMissing);
    const error = (await f.start()) as Error & { code?: string };
    expect(error.message).toBe(COMPUTER_IMAGE_MISSING);
    expect(error.code).toBe('computers.image_missing');
    expect(JSON.stringify(error)).not.toMatch(/openbot-agent-computer/);
    expect(serviceFailureOf(error)).toEqual({
        status: 503,
        code: 'computer_image_missing',
        message: 'Computer image openbot-agent-computer:latest is missing.',
    });
    expect(startFailureCause(error)).toBe(
        `${COMPUTER_IMAGE_MISSING} The computer service said: Computer image openbot-agent-computer:latest is missing., code computer_image_missing (HTTP 503).`,
    );
});

it('says a 503 plainly, and leaves other statuses as they were', async () => {
    const f = await fixture();
    f.answer(() => Response.json({ error: 'Computer service unavailable.' }, { status: 503 }));
    const down = (await f.start()) as Error & { code?: string };
    expect(down.message).toBe(COMPUTER_SERVICE_NOT_AVAILABLE);
    expect(down.code).toBe('computers.service_not_available');
    expect(serviceFailureOf(down)).toEqual({ status: 503, message: 'Computer service unavailable.' });

    // A body that isn't JSON says nothing more.
    f.answer(() => new Response('<html>bad gateway</html>', { status: 503 }));
    const html = (await f.start()) as Error & { code?: string };
    expect(html.code).toBe('computers.service_not_available');
    expect(serviceFailureOf(html)).toEqual({ status: 503 });

    f.answer(() => Response.json({ error: 'boom' }, { status: 500 }));
    const other = (await f.start()) as Error & { code?: string };
    expect(other.message).toBe('Computer service returned HTTP 500.');
    expect(other.code).toBe('computers.service_http_error');
});

it.each([400, 401, 409, 500, 503])(
    'says a missing image plainly at HTTP %i, and fails a scheduled start at once',
    async (status) => {
        const f = await fixture();
        f.answer(() => Response.json({ error: 'Image unavailable', code: 'computer_image_missing' }, { status }));
        const manual = (await f.start()) as Error & { code?: string };
        expect(manual.code).toBe('computers.image_missing');
        expect(serviceFailureOf(manual)).toEqual({
            status,
            code: 'computer_image_missing',
            message: 'Image unavailable',
        });
        const begun = Date.now();
        const scheduled = (await f.scheduled(30_000)) as Error & { code?: string };
        expect(scheduled.code).toBe('computers.image_missing');
        expect(Date.now() - begun).toBeLessThan(5_000);
    },
);

it('keeps a conflict and a refused credential as they were', async () => {
    const f = await fixture();
    f.answer(() => Response.json({ humanHasControl: true }, { status: 409 }));
    expect(((await f.start()) as { code?: string }).code).toBe('computers.conflict_control');
    f.answer(() => Response.json({ stale: true }, { status: 409 }));
    expect(((await f.start()) as { code?: string }).code).toBe('computers.conflict_snapshot');
    f.answer(() => new Response('nope', { status: 409 }));
    expect(((await f.start()) as { code?: string }).code).toBe('computers.conflict_state');
    f.answer(() => Response.json({ error: 'Unauthorized.' }, { status: 401 }));
    const refused = (await f.start()) as Error & { code?: string };
    expect(refused.code).toBe('computers.service_http_error');
    expect(refused.message).toBe('Computer service returned HTTP 401.');
    expect(serviceFailureOf(refused)).toEqual({ status: 401, message: 'Unauthorized.' });

    // What the service said goes with them, for the admins' notice.
    f.answer(() =>
        Response.json({ error: 'A container of that name exists.', code: 'name_conflict' }, { status: 409 }),
    );
    const conflicted = (await f.start()) as Error & { code?: string };
    expect(conflicted.code).toBe('computers.conflict_state');
    expect(serviceFailureOf(conflicted)).toEqual({
        status: 409,
        code: 'name_conflict',
        message: 'A container of that name exists.',
    });
    expect(startFailureCause(conflicted)).toMatch(
        /The computer service said: A container of that name exists\., code name_conflict \(HTTP 409\)\.$/,
    );
});

it('redacts the infrastructure tokens from what the supervisor said', async () => {
    const f = await fixture();
    f.answer(() =>
        Response.json(
            { error: { code: 'computer_image_missing', message: 'token supervisor-secret refused' } },
            { status: 503 },
        ),
    );
    const error = await f.start();
    expect(serviceFailureOf(error)).toEqual({
        status: 503,
        code: 'computer_image_missing',
        message: 'token [redacted] refused',
    });
});

it('tells every admin once after 3 failed starts in a row, scheduled or by hand, until a start works', async () => {
    const f = await fixture();
    f.answer(imageMissing);
    await f.scheduled();
    await f.start();
    expect(f.notices).toEqual([]);
    await f.scheduled();
    expect(f.notices).toEqual([
        {
            trigger: 'computer_start_failures',
            title: `Computers: ${f.dot.name}’s computer keeps failing to start`,
            message: `${f.dot.name}’s computer failed to start 3 times in a row, scheduled or by hand, the first at 2026-11-07 06:00 UTC. Cause: ${COMPUTER_IMAGE_MISSING} The computer service said: Computer image openbot-agent-computer:latest is missing., code computer_image_missing (HTTP 503). You won’t hear about it again until it starts.`,
            words: {
                title: { key: 'notifications:app.computers.startFailures.title', values: { name: f.dot.name } },
                message: {
                    key: 'notifications:app.computers.startFailures.message',
                    values: {
                        name: f.dot.name,
                        count: 3,
                        first: '2026-11-07 06:00 UTC',
                        cause: `${COMPUTER_IMAGE_MISSING} The computer service said: Computer image openbot-agent-computer:latest is missing., code computer_image_missing (HTTP 503).`,
                    },
                },
            },
            path: `/admin/dots/${encodeURIComponent(f.dot.id)}`,
        },
    ]);
    // More failures: no more notices.
    for (let i = 0; i < 5; i++) {
        await f.scheduled();
    }
    await f.start();
    expect(f.notices).toHaveLength(1);

    // A start that works ends the run; the next run is told again, with its own count and first time.
    f.answer(() => running(f.dot.id));
    expect(await f.start()).toBeUndefined();
    f.answer(() => Response.json({ error: 'Docker unavailable.' }, { status: 503 }));
    // Seven scheduled starts (a day each) and three by hand (an hour each) later.
    const firstAgain = new Date(T0 + 7 * 24 * 60 * 60_000 + 3 * 60 * 60_000);
    await f.start();
    await f.start();
    expect(f.notices).toHaveLength(1);
    await f.start();
    expect(f.notices).toHaveLength(2);
    expect(f.notices[1].message).toBe(
        `${f.dot.name}’s computer failed to start 3 times in a row, scheduled or by hand, the first at ${firstAgain.toISOString().slice(0, 16).replace('T', ' ')} UTC. Cause: ${COMPUTER_SERVICE_NOT_AVAILABLE} The computer service said: Docker unavailable. (HTTP 503). You won’t hear about it again until it starts.`,
    );
});

it('ends the run when a scheduled start finds the computer running', async () => {
    const f = await fixture();
    f.answer(imageMissing);
    await f.start();
    await f.start();
    f.list(true);
    expect(await f.scheduled()).toBeUndefined();
    f.list(false);
    await f.start();
    await f.start();
    expect(f.notices).toEqual([]);
});

it('fails a scheduled start at once when the image is missing, and names another failure as the timeout’s cause', async () => {
    const f = await fixture();
    f.answer(imageMissing);
    const begun = Date.now();
    const missing = (await f.scheduled(30_000)) as Error & { code?: string };
    expect(missing.code).toBe('computers.image_missing');
    expect(Date.now() - begun).toBeLessThan(5_000);

    // The supervisor's ensure failed some other way: the job waits out its
    // start time, as before, and the timeout carries why.
    f.answer((url) =>
        url.endsWith('/ensure')
            ? Response.json({ error: 'Docker unavailable.' }, { status: 503 })
            : Response.json({ error: 'not found' }, { status: 404 }),
    );
    const late = (await f.scheduled(1000)) as Error & { code?: string };
    expect(late.code).toBe('computers.start_timed_out');
    expect(startFailureCause(late)).toBe(
        'The computer did not start within 1 s. The computer service said: Docker unavailable. (HTTP 503).',
    );
});

it('neither counts nor ends a run on a refusal', async () => {
    const f = await fixture();
    f.answer(imageMissing);
    await f.start();
    await f.start();
    await f.workspace.computers.patch(f.dot.id, { enabled: false });
    for (let i = 0; i < 4; i++) {
        expect(((await f.start()) as { code?: string }).code).toBe('computers.permission_disabled');
    }
    expect(f.notices).toEqual([]);
    await f.workspace.computers.patch(f.dot.id, { enabled: true });
    await f.start();
    expect(f.notices).toHaveLength(1);
    expect(f.notices[0].message).toMatch(/failed to start 3 times in a row/);
});

it('reads the limit at each failure', async () => {
    let threshold = 5;
    const f = await fixture({ threshold: () => threshold });
    f.answer(imageMissing);
    for (let i = 0; i < 3; i++) {
        await f.start();
    }
    expect(f.notices).toEqual([]);
    threshold = 3;
    await f.start();
    expect(f.notices).toHaveLength(1);
    expect(f.notices[0].message).toMatch(/failed to start 4 times in a row/);
});

it('keeps the count and the notice across a restart of the database', async () => {
    const path = databaseFile();
    const first = new WorkspaceStore(path);
    const f = await fixture({ workspace: first });
    f.answer(imageMissing);
    await f.start();
    await f.start();
    first.close();

    // Opened again: the run goes on from 2, and is told at 3.
    const again = new WorkspaceStore(path);
    stores.push(again);
    const g = await fixture({ workspace: again, start: T0 + 3 * 60 * 60_000 });
    g.answer(imageMissing);
    await g.start();
    expect(g.notices).toHaveLength(1);
    expect(g.notices[0].message).toMatch(
        /failed to start 3 times in a row, scheduled or by hand, the first at 2026-11-07 06:00 UTC/,
    );
    again.close();
    stores.splice(stores.indexOf(again), 1);

    // And again: it was told, so it isn't told again.
    const third = new WorkspaceStore(path);
    stores.push(third);
    const h = await fixture({ workspace: third, start: T0 + 6 * 60 * 60_000 });
    h.answer(imageMissing);
    await h.start();
    await h.start();
    expect(h.notices).toEqual([]);
});

it('counts every failure and claims one notice across connections failing at once', async () => {
    const path = databaseFile();
    const a = new WorkspaceStore(path);
    const b = new WorkspaceStore(path);
    stores.push(a, b);
    const dotId = a.dots()[0].id;
    const at = T0;
    const fails = Array.from({ length: 10 }, (_, i) =>
        (i % 2 ? a : b).computers.startFailed(dotId, { at: at + i, cause: 'down' }, 3, NOTICE_CLAIM_LEASE_MS),
    );
    const streaks = await Promise.all(fails);
    expect(streaks.map((streak) => streak.failures).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(streaks.filter((streak) => streak.claim !== null)).toHaveLength(1);
});

it('tells the admins on a later failure when the notice reached nobody', async () => {
    let reach: () => Promise<NoticeDelivery> = () => Promise.reject(new Error('push down'));
    const delivered: ComputerAdminNotice[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const f = await fixture({
        deliver: async (notice) => {
            const delivery = await reach();
            if (delivery.reached) {
                delivered.push(notice);
            }
            return delivery;
        },
    });
    f.answer(imageMissing);
    for (let i = 0; i < 3; i++) {
        await f.start();
    }
    expect(delivered).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/reached no admin/));

    // Handed to every admin, but it reached none (away, every channel failed): still not told.
    reach = async () => ({ sent: 2, failed: 0, reached: 0 });
    await f.start();
    expect(delivered).toEqual([]);

    // Delivery is back: the next failure tells them, once, with the count so far.
    reach = async () => ({ sent: 2, failed: 0, reached: 2 });
    await f.start();
    expect(delivered).toHaveLength(1);
    expect(delivered[0].message).toMatch(/failed to start 5 times in a row/);
    for (let i = 0; i < 4; i++) {
        await f.start();
    }
    expect(delivered).toHaveLength(1);
});

it('counts only an admin the notice reached, through the real notices and notifications', async () => {
    const db = testDatabase();
    const workspace = new WorkspaceStore(db);
    stores.push(workspace);
    workspace.recordUser({ id: 'ada', name: 'Ada', role: 'admin' });
    const notifications = makeNotificationService({
        db,
        secret: { legacy: 'computer-start-failures-test-secret-0123456789' },
        web: {
            read: async () => {
                throw new Error('No reads here.');
            },
        },
        log: () => {},
        text: serverText((userId) => workspace.preferences(userId).locale),
        workspace: {
            preferences: (userId) => workspace.preferences(userId),
            isDeactivated: () => false,
            dot: (id) => workspace.dot(id),
        },
        config: { appOrigin: 'https://brain.example', push: { hosts: ['127.0.0.1'], allowHttp: true } },
    });
    // Ada is away, and her one channel is down.
    let down = true;
    const sent: string[] = [];
    notifications.register({
        id: 'fake',
        label: 'Fake',
        targets: () => [{ id: 'device', label: 'Device' }],
        send: async (_userId, _target, notification) => {
            if (down) {
                return { outcome: 'failed', error: 'unreachable' };
            }
            sent.push(notification.title);
            return { outcome: 'sent' };
        },
    });
    for (const user of workspace.users()) {
        workspace.setPreferences(user.id, {
            notifications: Object.fromEntries(
                ['push', 'telegram', 'fake'].map((id) => [id, { enabled: id === 'fake', content: 'message' }]),
            ),
        });
    }
    const notices = adminNotices({ workspace, notifications });
    const deliveries: NoticeDelivery[] = [];
    const dot = workspace.dots()[0];
    await workspace.computers.patch(dot.id, { enabled: true });
    vi.stubGlobal('fetch', async () => imageMissing());
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const service = makeComputers({
        socios: workspace,
        records: workspace.computers,
        config: CONFIG,
        paused: () => false,
        deliverToAdmins: async (notice) => {
            const delivery = await notices.deliverToAdmins!(notice);
            deliveries.push(delivery);
            return delivery;
        },
        startFailureThreshold: () => 1,
    });
    const admins = workspace.users().filter((user) => user.role === 'admin').length;
    const fail = async () => {
        await expect(service.start(dot.id)).rejects.toThrow(COMPUTER_IMAGE_MISSING);
    };
    // Handed to every admin, reached none: tried again on the next failure.
    await fail();
    await vi.waitFor(() => expect(deliveries).toEqual([{ sent: admins, failed: 0, reached: 0 }]));
    await fail();
    await vi.waitFor(() => expect(deliveries).toHaveLength(2));
    expect(deliveries[1].reached).toBe(0);
    expect(sent).toEqual([]);
    // Her channel is back: the next failure reaches her, and that's the last.
    down = false;
    await fail();
    await vi.waitFor(() => expect(deliveries).toHaveLength(3));
    expect(deliveries[2]).toEqual({ sent: admins, failed: 0, reached: admins });
    expect(sent.every((title) => title.includes('keeps failing to start'))).toBe(true);
    expect(sent).toHaveLength(admins);
    await fail();
    await fail();
    // Two more failures, settled (their writes queue behind the notice's): no more deliveries.
    await workspace.computers.noticeFailed(dot.id, -1);
    expect(deliveries).toHaveLength(3);
});

it('counts an admin who sees it in the app as reached', async () => {
    const db = testDatabase();
    const workspace = new WorkspaceStore(db);
    stores.push(workspace);
    const notifications = makeNotificationService({
        db,
        secret: { legacy: 'computer-start-failures-test-secret-0123456789' },
        web: {
            read: async () => {
                throw new Error('No reads here.');
            },
        },
        log: () => {},
        text: serverText((userId) => workspace.preferences(userId).locale),
        workspace: {
            preferences: (userId) => workspace.preferences(userId),
            isDeactivated: () => false,
            dot: (id) => workspace.dot(id),
        },
        config: { appOrigin: 'https://brain.example', push: { hosts: ['127.0.0.1'], allowHttp: true } },
    });
    workspace.recordUser({ id: 'ada', name: 'Ada', role: 'admin' });
    const admins = workspace.users().filter((user) => user.role === 'admin');
    expect(admins.length).toBeGreaterThan(0);
    for (const admin of admins) {
        notifications.presence.tab(admin.id, `tab-${admin.id}-0000`, '/spaces', Date.now());
    }
    const notices = adminNotices({ workspace, notifications });
    const notice = startFailureNotice('dot-1', 'Ada', { failures: 3, firstFailedAt: T0, cause: 'x', claim: T0 });
    expect(await notices.deliverToAdmins!(notice)).toEqual({ sent: admins.length, failed: 0, reached: admins.length });
});

it('takes over a claim whose sender stopped before it settled, after the lease', async () => {
    const f = await fixture();
    f.answer(imageMissing);
    await f.start();
    await f.start();
    // A sender claims the notice and stops (a restart mid-send).
    const claimed = await f.workspace.computers.startFailed(
        f.dot.id,
        { at: f.clock() - 60_000, cause: 'down' },
        3,
        NOTICE_CLAIM_LEASE_MS,
    );
    expect(claimed.claim).not.toBeNull();
    // A minute later, within the lease: nobody else sends it.
    await f.start();
    expect(f.notices).toEqual([]);
    // An hour on, past it: the next failure sends it.
    expect(60 * 60_000).toBeGreaterThan(NOTICE_CLAIM_LEASE_MS);
    await f.start();
    expect(f.notices).toHaveLength(1);
    expect(f.notices[0].message).toMatch(/failed to start 5 times in a row/);
});

it('never lets a failed notice fail the start', async () => {
    const workspace = new WorkspaceStore(testDatabase());
    stores.push(workspace);
    const dot = workspace.dots()[0];
    await workspace.computers.patch(dot.id, { enabled: true });
    const alerts = new Tracked(workspace.computers, {
        threshold: () => 1,
        dotName: () => dot.name,
        notifyAdmins: () => Promise.reject(new Error('nobody home')),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const service = new ComputerService(
        workspace,
        CONFIG,
        () => false,
        async () => imageMissing(),
        1000,
        {},
        1000,
        alerts,
    );
    await expect(service.start(dot.id)).rejects.toThrow(COMPUTER_IMAGE_MISSING);
    await expect(alerts.settle()).resolves.toEqual([expect.objectContaining({ failures: 1 })]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/reached no admin/));
});

it('makes the platform’s service tell the admins through the boot step’s notices', async () => {
    const workspace = new WorkspaceStore(testDatabase());
    stores.push(workspace);
    const dot = workspace.dots()[0];
    await workspace.computers.patch(dot.id, { enabled: true });
    vi.stubGlobal('fetch', async () => imageMissing());
    const notices: ComputerAdminNotice[] = [];
    const service = makeComputers({
        socios: workspace,
        records: workspace.computers,
        config: CONFIG,
        paused: () => false,
        deliverToAdmins: async (notice) => {
            notices.push(notice);
            return { sent: 1, failed: 0, reached: 1 };
        },
        startFailureThreshold: () => 1,
    });
    await expect(service.start(dot.id)).rejects.toThrow(COMPUTER_IMAGE_MISSING);
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(notices[0].message).toMatch(/computer failed to start at \d{4}-\d{2}-\d{2} /);
});

it('is a limit an admin tunes: 3 by default, COMPUTER_START_FAILURES_ALERT in 1 to 100', () => {
    expect(limitDefaults({}).computerStartFailuresAlert).toBe(3);
    expect(limitDefaults({ computerStartFailuresAlert: 7 }).computerStartFailuresAlert).toBe(7);
    expect(LIMIT_SPECS.computerStartFailuresAlert.env).toBe('COMPUTER_START_FAILURES_ALERT');
    expect(computerLimitsFromEnv({})).toEqual({});
    expect(computerLimitsFromEnv({ COMPUTER_START_FAILURES_ALERT: '5' })).toEqual({ computerStartFailuresAlert: 5 });
    expect(() => computerLimitsFromEnv({ COMPUTER_START_FAILURES_ALERT: '0' })).toThrow(
        /COMPUTER_START_FAILURES_ALERT/,
    );
    expect(validLimit('computerStartFailuresAlert', 100)).toBe(true);
    expect(validLimit('computerStartFailuresAlert', 101)).toBe(false);
});

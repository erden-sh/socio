// A computer that keeps failing to start (CB-644): a failed answer's cause
// in plain words with codes of their own (a missing computer image, a 503),
// each failed start counted, scheduled or by hand, and one notice to every
// admin once the failures in a row reach the limit in force, never again
// until a start works. Refusals neither count nor end the run.
import { afterEach, expect, it, vi } from 'vitest';

import { DEFAULT_COMPUTER_START_FAILURES_ALERT } from '@socio/shared/computers/computer-types';
import { LIMIT_SPECS, validLimit } from '@socio/shared/limits';

import { computerLimitsFromEnv } from '../src/server/composition/config.js';
import {
    COMPUTER_IMAGE_MISSING,
    COMPUTER_SERVICE_NOT_AVAILABLE,
    ComputerService,
    serviceFailureOf,
} from '../src/server/computers/computer-service.js';
import { makeComputers } from '../src/server/computers/layer.js';
import {
    StartFailureAlerts,
    startFailureCause,
    type ComputerAdminNotice,
    type StartFailureAlertDeps,
} from '../src/server/computers/start-failures.js';
import { limitDefaults } from '../src/server/settings/limits.js';

import { WorkspaceStore } from './helpers/stores.js';
import { testDatabase } from './helpers/test-database.js';

const stores: WorkspaceStore[] = [];
afterEach(() => {
    for (const store of stores.splice(0)) {
        store.close();
    }
    vi.unstubAllGlobals();
});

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

async function fixture(options: { threshold?: () => number; workspace?: WorkspaceStore } = {}) {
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
    let now = T0;
    const deps: StartFailureAlertDeps = {
        threshold: options.threshold ?? (() => DEFAULT_COMPUTER_START_FAILURES_ALERT),
        dotName: (id) => workspace.dot(id)?.name,
        notifyAdmins: async (notice) => void notices.push(notice),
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

it('reads the limit at each failure, and keeps the count and the notice across services and restarts', async () => {
    let threshold = 5;
    const f = await fixture({ threshold: () => threshold });
    f.answer(imageMissing);
    await f.start();
    await f.start();
    // A fresh service on the same workspace (a restart): the run goes on.
    const g = await fixture({ threshold: () => threshold, workspace: f.workspace });
    g.answer(imageMissing);
    await g.start();
    expect([...f.notices, ...g.notices]).toEqual([]);
    threshold = 3;
    await g.start();
    expect(g.notices).toHaveLength(1);
    expect(g.notices[0].message).toMatch(/failed to start 4 times in a row/);
    await f.start();
    await g.start();
    expect(f.notices.length + g.notices.length).toBe(1);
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
    await expect(alerts.settle()).resolves.toEqual([undefined]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/recording a failed start/));
    warn.mockRestore();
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
        notifyAdmins: async (notice) => void notices.push(notice),
        startFailureThreshold: () => 1,
    });
    await expect(service.start(dot.id)).rejects.toThrow(COMPUTER_IMAGE_MISSING);
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(notices[0].message).toMatch(/computer failed to start at 2026-/);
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

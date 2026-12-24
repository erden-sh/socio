// Plugin job health (socio-157), the routes: a plugin's own
// `socio.jobs.report` and `retire` reach `POST /api/plugins/<id>/jobs/<job>/report`
// and `DELETE /api/plugins/<id>/jobs/<job>` with its own identity token
// and proof only, for its own jobs only; bodies are checked, reasons
// masked, reports rate-limited; admins read a plugin's jobs on its page.
// The SDK goes quiet on a Socio without the routes.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { socioApp } from '../packages/app-sdk/src/index.js';
import { JOB_REPORT_TIMEOUT_MS, jobsClient } from '../packages/app-sdk/src/jobs.js';

import { SHARED, cleanup, world } from './helpers/plugin-world.js';

afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const API = 'http://company-brain-app:4310/api';

async function jobsWorld() {
    const w = await world();
    await w.platform.plugins.install('plain');
    await w.platform.plugins.install('reports');
    const identity = w.delivered('plain')!;
    const own = { authorization: `Bearer ${identity}`, 'x-cb-plugin-proof': w.proof('plain') };
    const send = (
        headers: Record<string, string>,
        body: unknown = { ok: true, everySeconds: 900 },
        { id = 'plain', job = 'nightly-sync' } = {},
    ) =>
        w.http.request(`${API}/plugins/${id}/jobs/${job}/report`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: typeof body === 'string' ? body : JSON.stringify(body),
        });
    const socio = socioApp({
        appId: 'plugin:plain',
        key: Buffer.alloc(32).toString('base64url'),
        env: {},
        apiUrl: API,
        serviceToken: () => identity,
        pluginProof: w.proof('plain'),
        fetch: ((url: string, init: RequestInit) => w.http.request(url, init)) as never,
    });
    const views = (id = 'plain') => w.platform.plugins.jobs.views(id);
    return { ...w, identity, own, send, socio, views };
}

describe('socio.jobs: the plugin’s own identity and proof only', () => {
    it('records the plugin’s own reports through the SDK, and retires a job', async () => {
        const w = await jobsWorld();
        expect(await w.socio.jobs.report('nightly-sync', { ok: true }, { everySeconds: 900 })).toEqual({
            recorded: true,
        });
        expect(
            await w.socio.jobs.report(
                'nightly-sync',
                { ok: false, code: 'unauthorized', reason: 'GET https://api.example.com/v1?key=abc said 401' },
                { everySeconds: 900 },
            ),
        ).toEqual({ recorded: true });
        expect(w.views()).toMatchObject([
            {
                job: 'nightly-sync',
                state: 'pending',
                streak: 1,
                code: 'unauthorized',
                reason: 'GET api.example.com said 401',
            },
        ]);
        expect(await w.socio.jobs.retire('nightly-sync')).toEqual({ recorded: true });
        expect(w.views()).toEqual([]);
    });

    it('runs work and reports how it went, rethrowing a failure', async () => {
        const w = await jobsWorld();
        expect(await w.socio.jobs.run('daily', { everySeconds: 86_400 }, async () => 42)).toBe(42);
        class SyncError extends Error {
            override name = 'SyncError';
        }
        await expect(
            w.socio.jobs.run('daily', { everySeconds: 86_400 }, () => {
                throw new SyncError('/srv/secret/path');
            }),
        ).rejects.toThrow(SyncError);
        expect(w.views()).toMatchObject([{ job: 'daily', streak: 1, code: 'error', reason: 'SyncError' }]);
    });

    it('refuses the shared token, a missing or wrong proof, another plugin’s job and a person', async () => {
        const w = await jobsWorld();
        const refused = async (answer: Response, code = 'plugins.identity_refused') => {
            expect(answer.status).toBe(401);
            expect(((await answer.json()) as { code: string }).code).toBe(code);
        };
        await refused(await w.send({ authorization: `Bearer ${SHARED}`, 'x-cb-plugin-proof': w.proof('plain') }));
        await refused(await w.send({ authorization: `Bearer ${w.identity}` }));
        await refused(await w.send({ authorization: `Bearer ${w.identity}`, 'x-cb-plugin-proof': w.proof('reports') }));
        // Its own identity on another plugin's job.
        await refused(await w.send(w.own, undefined, { id: 'reports' }));
        // Another plugin's identity on this plugin's job.
        const theirs = { authorization: `Bearer ${w.delivered('reports')!}`, 'x-cb-plugin-proof': w.proof('reports') };
        await refused(await w.send(theirs, undefined, { id: 'plain' }));
        const retire = await w.http.request(`${API}/plugins/reports/jobs/nightly-sync`, {
            method: 'DELETE',
            headers: w.own,
        });
        expect(retire.status).toBe(401);
        // A signed-in admin can't report or retire one either.
        const admin = await w.as('alice');
        expect(
            (await admin('/plugins/plain/jobs/nightly-sync/report', 'POST', { ok: true, everySeconds: 900 })).status,
        ).toBe(401);
        expect((await admin('/plugins/plain/jobs/nightly-sync', 'DELETE')).status).toBe(401);
        expect(w.views()).toEqual([]);
        expect(w.views('reports')).toEqual([]);
    });

    it('checks the job id and the body, as JSON of at most 2 KB', async () => {
        const w = await jobsWorld();
        const status = async (body: unknown, job?: string) => (await w.send(w.own, body, job ? { job } : {})).status;
        expect(await status({ ok: true, everySeconds: 900 }, 'Bad_Id')).toBe(400);
        expect(await status({ ok: true, everySeconds: 900 }, 'x'.repeat(41))).toBe(400);
        expect(await status({ ok: true })).toBe(400);
        expect(await status({ ok: true, everySeconds: 59 })).toBe(400);
        expect(await status({ ok: true, everySeconds: 604_801 })).toBe(400);
        expect(await status({ ok: true, everySeconds: 90.5 })).toBe(400);
        expect(await status({ ok: false, everySeconds: 900 })).toBe(400);
        expect(await status({ ok: false, code: 'Not A Code', everySeconds: 900 })).toBe(400);
        expect(await status({ ok: false, code: 'x', reason: 12, everySeconds: 900 })).toBe(400);
        expect(await status({ ok: 'yes', everySeconds: 900 })).toBe(400);
        expect(await status([])).toBe(400);
        expect(await status('not json')).toBe(400);
        expect(await status({ ok: false, code: 'x', reason: 'r'.repeat(3000), everySeconds: 900 })).toBe(400);
        // 2 KB counts bytes: 1,000 CJK characters are about 3,000 of them.
        expect(await status({ ok: false, code: 'x', reason: '字'.repeat(1000), everySeconds: 900 })).toBe(400);
        // A streamed body with no length is cut at 2 KB too.
        const streamed = await w.http.request(`${API}/plugins/plain/jobs/nightly-sync/report`, {
            method: 'POST',
            headers: { ...w.own, 'content-type': 'application/json' },
            body: new ReadableStream({
                start(controller) {
                    controller.enqueue(
                        new TextEncoder().encode(`{"ok":true,"everySeconds":900,"pad":"${'x'.repeat(4096)}"}`),
                    );
                    controller.close();
                },
            }),
            duplex: 'half',
        } as RequestInit);
        expect(streamed.status).toBe(400);
        const text = await w.http.request(`${API}/plugins/plain/jobs/nightly-sync/report`, {
            method: 'POST',
            headers: { ...w.own, 'content-type': 'text/plain' },
            body: 'ok',
        });
        expect(text.status).toBe(415);
        expect(w.views()).toEqual([]);
        expect(await status({ ok: false, code: 'timeout', everySeconds: 900 })).toBe(202);
    });

    it('answers 429 with Retry-After past 60 reports a minute, and 409 past 16 jobs', async () => {
        const w = await jobsWorld();
        for (let i = 0; i < 16; i++) {
            expect((await w.send(w.own, undefined, { job: `job-${i}` })).status).toBe(202);
        }
        const capped = await w.send(w.own, undefined, { job: 'job-16' });
        expect(capped.status).toBe(409);
        expect(await capped.json()).toEqual({
            error: 'A plugin reports on at most 16 jobs; retire one first.',
            code: 'plugins.jobs_limit',
            params: { max: 16 },
        });
        for (let i = 17; i < 60; i++) {
            await w.send(w.own, undefined, { job: 'job-0' });
        }
        const limited = await w.send(w.own, undefined, { job: 'job-0' });
        expect(limited.status).toBe(429);
        expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
        expect(await limited.json()).toEqual({
            error: 'Too many job reports: at most 60 a minute.',
            code: 'plugins.job_reports_limited',
            params: { max: 60 },
        });
        expect(await w.socio.jobs.report('job-0', { ok: true }, { everySeconds: 900 })).toMatchObject({
            recorded: false,
            status: 429,
            retryAfterSeconds: expect.any(Number),
        });
    });

    it('shows admins a plugin’s jobs, with the masked reason; members get 403', async () => {
        const w = await jobsWorld();
        await w.send(w.own, {
            ok: false,
            code: 'unauthorized',
            reason: 'token=abc123 for ada@example.com',
            everySeconds: 900,
        });
        const admin = await w.as('alice');
        const answer = await admin('/plugins/plain/jobs');
        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({
            jobs: [
                { job: 'nightly-sync', state: 'pending', code: 'unauthorized', reason: 'token=[redacted] for [email]' },
            ],
        });
        expect((await admin('/plugins/missing/jobs')).status).toBe(404);
        const member = await w.as('bob');
        expect((await member('/plugins/plain/jobs')).status).toBe(403);
    });

    it('forgets a plugin’s jobs when it is uninstalled', async () => {
        const w = await jobsWorld();
        await w.send(w.own);
        expect(w.views()).toHaveLength(1);
        await w.platform.plugins.uninstall('plain', 'alice');
        expect(w.views()).toEqual([]);
    });
});

describe('the SDK on a Socio without job reports', () => {
    const client = (answers: Array<() => Response>) => {
        const calls: string[] = [];
        const clock = { now: 1_000_000 };
        const jobs = jobsClient({
            apiUrl: API,
            credentials: () => ({ authorization: 'Bearer cbpi_test', 'x-cb-plugin-proof': 'proof' }),
            fetch: (async (url: string) => {
                calls.push(url);
                return answers.shift()!();
            }) as never,
            now: () => clock.now,
            pluginId: 'plain',
        });
        return { jobs, calls, clock };
    };
    const json = (status: number, body: unknown) => () =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    it('reads an older Socio’s 404 or session 401 as unsupported, and stays quiet for an hour', async () => {
        for (const answer of [json(404, { code: 'api.not_found' }), json(401, { code: 'sign_in' })]) {
            const c = client([answer, json(202, { recorded: true })]);
            expect(await c.jobs.report('sync', { ok: true }, { everySeconds: 900 })).toMatchObject({
                recorded: false,
                unsupported: true,
            });
            expect(await c.jobs.report('sync', { ok: true }, { everySeconds: 900 })).toMatchObject({
                unsupported: true,
            });
            expect(c.calls).toHaveLength(1);
            c.clock.now += 3_600_000;
            expect(await c.jobs.report('sync', { ok: true }, { everySeconds: 900 })).toEqual({ recorded: true });
            expect(c.calls).toHaveLength(2);
        }
    });

    it('never throws for the network or a refusal, and tells the identity’s own 401 apart', async () => {
        const c = client([
            () => {
                throw new TypeError('fetch failed');
            },
            json(401, { code: 'plugins.identity_refused' }),
            json(503, { code: 'plugins.jobs_not_ready' }),
        ]);
        expect(await c.jobs.report('sync', { ok: true }, { everySeconds: 900 })).toEqual({
            recorded: false,
            status: 0,
        });
        expect(await c.jobs.report('sync', { ok: true }, { everySeconds: 900 })).toEqual({
            recorded: false,
            status: 401,
        });
        expect(await c.jobs.report('sync', { ok: true }, { everySeconds: 900 })).toEqual({
            recorded: false,
            status: 503,
        });
    });

    it('never rejects for an odd body: JSON null, an array, or one that errors', async () => {
        const broken = () =>
            new Response(
                new ReadableStream({
                    start(controller) {
                        controller.error(new Error('reset'));
                    },
                }),
                { status: 503 },
            );
        const c = client([json(503, null), json(500, []), broken, json(202, null), json(503, null)]);
        expect(await c.jobs.report('sync', { ok: true }, { everySeconds: 900 })).toEqual({
            recorded: false,
            status: 503,
        });
        expect(await c.jobs.report('sync', { ok: true }, { everySeconds: 900 })).toEqual({
            recorded: false,
            status: 500,
        });
        expect(await c.jobs.report('sync', { ok: true }, { everySeconds: 900 })).toEqual({
            recorded: false,
            status: 503,
        });
        // run() resolves with the work's value whatever Socio answered.
        expect(await c.jobs.run('sync', { everySeconds: 900 }, () => 42)).toBe(42);
        expect(await c.jobs.retire('sync')).toEqual({ recorded: false, status: 503 });
    });

    describe('a Socio that hangs', () => {
        afterEach(() => {
            vi.useRealTimers();
        });
        /** A fetch that never answers, and records the signal it was given. */
        const hanging = (signals: AbortSignal[]) =>
            (async (_url: string, init?: RequestInit) => {
                signals.push(init!.signal!);
                return new Promise<Response>(() => undefined);
            }) as never;
        /** An answer whose body never ends. */
        const endless = () =>
            new Response(new ReadableStream({ pull: () => new Promise<void>(() => undefined) }), { status: 503 });
        const options = {
            apiUrl: API,
            credentials: () => ({ authorization: 'Bearer cbpi_test' }),
            now: () => 1,
            pluginId: 'plain',
        };

        it('gives up on a fetch that never answers at the deadline, and aborts it', async () => {
            vi.useFakeTimers();
            const signals: AbortSignal[] = [];
            const jobs = jobsClient({ ...options, fetch: hanging(signals) });
            const settled = vi.fn();
            const report = jobs.report('sync', { ok: true }, { everySeconds: 900 }).then(settled);
            await vi.advanceTimersByTimeAsync(JOB_REPORT_TIMEOUT_MS - 1);
            expect(settled).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            await report;
            expect(settled).toHaveBeenCalledWith({ recorded: false, status: 0 });
            expect(signals[0]!.aborted).toBe(true);
            expect(vi.getTimerCount()).toBe(0);
        });

        it('gives up on a body that never ends, and retire too', async () => {
            vi.useFakeTimers();
            const jobs = jobsClient({ ...options, fetch: (async () => endless()) as never });
            const report = jobs.report('sync', { ok: false, code: 'unauthorized' }, { everySeconds: 900 });
            const retire = jobs.retire('sync');
            await vi.advanceTimersByTimeAsync(JOB_REPORT_TIMEOUT_MS);
            expect(await report).toEqual({ recorded: false, status: 0 });
            expect(await retire).toEqual({ recorded: false, status: 0 });
            expect(vi.getTimerCount()).toBe(0);
        });

        it('run() returns the work’s value, or rethrows its error, by the deadline', async () => {
            vi.useFakeTimers();
            const jobs = jobsClient({ ...options, fetch: hanging([]) });
            const value = jobs.run('sync', { everySeconds: 900 }, async () => 42);
            await vi.advanceTimersByTimeAsync(JOB_REPORT_TIMEOUT_MS);
            expect(await value).toBe(42);
            const failure = jobs.run('sync', { everySeconds: 900 }, () => {
                throw new RangeError('nope');
            });
            const caught = failure.catch((error: unknown) => error);
            await vi.advanceTimersByTimeAsync(JOB_REPORT_TIMEOUT_MS);
            expect(await caught).toBeInstanceOf(RangeError);
            expect(vi.getTimerCount()).toBe(0);
        });

        it('stays ready after a 401 whose body stalls past the deadline, or a refusal that comes late', async () => {
            vi.useFakeTimers();
            const calls: string[] = [];
            /** 401 headers at once, then a body that ends only in an error once the call is aborted. */
            const stalled401 = (signal: AbortSignal) =>
                new Response(
                    new ReadableStream({
                        start(controller) {
                            signal.addEventListener('abort', () => controller.error(signal.reason));
                        },
                    }),
                    { status: 401, headers: { 'content-type': 'application/json' } },
                );
            /** An older Socio's refusal, sent after the deadline, by a fetch that ignores the abort. */
            const late404 = () =>
                new Promise<Response>((resolve) =>
                    setTimeout(() => resolve(json(404, { code: 'api.not_found' })()), JOB_REPORT_TIMEOUT_MS + 1_000),
                );
            const answers: Array<(signal: AbortSignal) => Response | Promise<Response>> = [
                stalled401,
                late404,
                () => json(202, { recorded: true })(),
            ];
            const jobs = jobsClient({
                ...options,
                fetch: (async (url: string, init?: RequestInit) => {
                    calls.push(url);
                    return answers.shift()!(init!.signal!);
                }) as never,
            });
            const first = jobs.report('sync', { ok: true }, { everySeconds: 900 });
            await vi.advanceTimersByTimeAsync(JOB_REPORT_TIMEOUT_MS);
            expect(await first).toEqual({ recorded: false, status: 0 });
            const second = jobs.report('sync', { ok: true }, { everySeconds: 900 });
            await vi.advanceTimersByTimeAsync(JOB_REPORT_TIMEOUT_MS);
            expect(await second).toEqual({ recorded: false, status: 0 });
            // The late 404 lands now: too late to count.
            await vi.advanceTimersByTimeAsync(2_000);
            // Neither silenced the client: the next report reaches Socio.
            expect(await jobs.report('sync', { ok: true }, { everySeconds: 900 })).toEqual({ recorded: true });
            expect(calls).toHaveLength(3);
        });

        it('clears its timer once Socio answers, and never holds the process open', async () => {
            vi.useFakeTimers();
            const jobs = jobsClient({ ...options, fetch: (async () => json(202, { recorded: true })()) as never });
            expect(await jobs.report('sync', { ok: true }, { everySeconds: 900 })).toEqual({ recorded: true });
            expect(vi.getTimerCount()).toBe(0);
            vi.useRealTimers();
            // A real timer, while a call hangs: unref'd, so Node may exit.
            const real = vi.spyOn(globalThis, 'setTimeout');
            const pending = jobsClient({ ...options, fetch: hanging([]) }).report(
                'sync',
                { ok: true },
                { everySeconds: 900 },
            );
            const timer = real.mock.results.at(-1)!.value as NodeJS.Timeout;
            real.mockRestore();
            expect(timer.hasRef()).toBe(false);
            clearTimeout(timer);
            void pending;
        });
    });

    it('throws for a call that could never be right', async () => {
        const c = client([]);
        expect(() => c.jobs.report('Bad', { ok: true }, { everySeconds: 900 })).toThrow(/job id/);
        expect(() => c.jobs.report('sync', { ok: true }, { everySeconds: 10 })).toThrow(/everySeconds/);
        expect(() => c.jobs.report('sync', { ok: false, code: 'no spaces' }, { everySeconds: 900 })).toThrow(/code/);
        const app = jobsClient({ apiUrl: API, credentials: () => undefined, fetch: fetch, now: Date.now });
        await expect(app.report('sync', { ok: true }, { everySeconds: 900 })).rejects.toThrow(/service plugins/);
        expect(c.calls).toEqual([]);
    });
});

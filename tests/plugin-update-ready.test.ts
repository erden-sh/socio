// socio-194: an update or rollback of a service plugin is logged as done
// only once its new version runs healthy, within a bounded wait; past it, a
// line says it isn't running yet instead.
import { afterEach, expect, it, vi } from 'vitest';

import type { RuntimeServiceStatus } from '@socio/shared/apps/apps-runtime-types';
import type { PluginManifest } from '@socio/shared/plugins/plugins';

import { parseManifest } from '../src/server/plugins/catalog.js';
import { untilRunning } from '../src/server/plugins/service.js';

import { cleanup, manifest, world } from './helpers/plugin-world.js';

afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const REVISION = 'a'.repeat(64);
const WAIT = { timeoutMs: 200, intervalMs: 5 };
const status = (patch: Partial<RuntimeServiceStatus> = {}): RuntimeServiceStatus => ({
    id: 'plain',
    service: 'socio-plugin-plain',
    image: 'company-brain-plugin-plain',
    replicas: 1,
    running: 1,
    state: 'running',
    revision: REVISION,
    runningCurrent: 1,
    ...patch,
});

it('waits for the installed revision to run healthy on every replica', async () => {
    // Starting (the healthcheck hasn't passed), then an old task mid-rollout, then a runtime error.
    const answers = [
        status({ running: 0, runningCurrent: 0, state: 'starting' }),
        status({ runningCurrent: 0 }),
        status({ replicas: 2, running: 2, runningCurrent: 1 }),
    ];
    let calls = 0;
    const read = async () => {
        calls++;
        if (calls === 4) {
            throw new Error('runtime down');
        }
        return answers.shift() ?? status({ replicas: 2, running: 2, runningCurrent: 2 });
    };
    expect(await untilRunning(read, REVISION, WAIT)).toBe(true);
    expect(calls).toBe(5);
});

it('gives up after the timeout, and never counts another revision or no task evidence', async () => {
    const started = Date.now();
    expect(await untilRunning(async () => status({ revision: 'b'.repeat(64) }), REVISION, WAIT)).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    expect(await untilRunning(async () => status({ runningCurrent: undefined }), REVISION, WAIT)).toBe(false);
    expect(await untilRunning(async () => undefined, REVISION, WAIT)).toBe(false);
});

it('logs an update as done only once the new version runs, and says so when it doesn’t in time', async () => {
    const base = manifest('plain');
    const f = await world();
    const plugins = f.platform.plugins as unknown as {
        catalog: Map<string, PluginManifest>;
        options: {
            log: (line: string) => void;
            readyWait: typeof WAIT;
            runtime: { serviceStatus: (id: string) => Promise<RuntimeServiceStatus | undefined> };
        };
    };
    const offer = (entry: Record<string, unknown>) => plugins.catalog.set('plain', parseManifest(entry, 'catalog'));
    const lines: string[] = [];
    plugins.options.log = (line) => void lines.push(line);
    plugins.options.readyWait = { timeoutMs: 500, intervalMs: 5 };
    const admin = await f.as('alice');
    offer(base);
    expect((await admin('/plugins/plain/install', 'POST', {})).status).toBe(200);
    const runtime = plugins.options.runtime;
    const real = runtime.serviceStatus.bind(runtime);
    let healthy = false;
    runtime.serviceStatus = async (id) => {
        const answer = await real(id);
        return answer && !healthy ? { ...answer, running: 0, runningCurrent: 0, state: 'starting' } : answer;
    };
    const update = async (target: string) => {
        offer({ ...base, version: target });
        const review = (
            (await admin('/plugins')).body as { installed: Array<{ id: string; update: never }> }
        ).installed!.find((row) => row.id === 'plain')!.update as { from: string; to: string };
        const answer = await admin('/plugins/plain/update', 'POST', {
            acknowledged: { from: review.from, to: review.to, additions: [] },
        });
        expect(answer.status).toBe(200);
    };

    await update('1.1.0');
    // Answered at once; the log waits for the task.
    expect(lines.filter((line) => line.includes('updated plain'))).toEqual([]);
    healthy = true;
    await vi.waitFor(() => expect(lines).toContain('Plugins: updated plain from 1.0.0 to 1.1.0 from the catalog.'));

    healthy = false;
    await update('1.2.0');
    await vi.waitFor(() =>
        expect(lines).toContain(
            'Plugins: plain 1.2.0 isn’t running and healthy 1 s after its update from 1.1.0; its rollout may still be starting or paused on a failing task; Roll back returns to the version before.',
        ),
    );
    expect(lines.join('\n')).not.toContain('updated plain from 1.1.0');
});

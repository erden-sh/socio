// Plugin rollback (socio-173): each install's adopted manifests are kept,
// add-only; an admin's Roll back goes to the manifest it ran before its last
// update through the same review and step as Update, refused with a coded
// reason when that isn't safe; and the plugins tick rolls back an update
// Install updates automatically installed when it isn't running at the
// first full check 10 minutes later, never twice and never installing that
// version on its own again. A second automatic rollback within 7 days turns
// the setting off. Also the v9 baseline and the `/metrics` lines.
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it, vi } from 'vitest';

import { migrate } from '@socio/data/migrate';
import type { RuntimeServiceStatus } from '@socio/shared/apps/apps-runtime-types';
import type { PluginRollbackReview, PluginUpdateReview } from '@socio/shared/plugins/plugin-update';
import type { PluginManifest } from '@socio/shared/plugins/plugins';

import { renderMetrics } from '../src/server/composition/http/metrics.js';
import { runApprovedUpdates } from '../src/server/plugins/approved-updates.js';
import { parseManifest } from '../src/server/plugins/catalog.js';
import { AUTO_ROLLBACK_STOP_WINDOW_MS } from '../src/server/plugins/infra/history.js';
import { pluginsSchema } from '../src/server/plugins/migrations.js';
import { runAutoRollbacks, sampleRollbackWindows } from '../src/server/plugins/rollbacks.js';
import { manifestRevision } from '../src/server/plugins/service.js';
import type { FileUpdateApproval, PluginAdminNotice } from '../src/server/plugins/update-approvals.js';

import { cleanup, manifest, world } from './helpers/plugin-world.js';

afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

type World = Awaited<ReturnType<typeof world>>;
type Admin = Awaited<ReturnType<World['as']>>;

const MINUTE = 60_000;
const IMAGE = (hex: string) => `company-brain-plugin-plain@sha256:${hex.repeat(64)}`;
const base = { ...manifest('plain'), config: { REGION: { description: 'Region' } } };
const version = (target: string, hex: string, patch: Record<string, unknown> = {}) => ({
    ...base,
    version: target,
    service: { ...base.service, image: IMAGE(hex) },
    ...patch,
});

const service = (f: World) =>
    f.platform.plugins as unknown as {
        catalog: Map<string, PluginManifest>;
        approvals: Map<string, FileUpdateApproval[]>;
        options: {
            socioVersion?: string;
            runtime: { serviceStatus: (id: string) => Promise<RuntimeServiceStatus | undefined> };
        };
    };
const db = (f: World) => (f.platform.plugins as unknown as { db: DatabaseSync }).db;
/** Rewrites the manifest stored for the version a Roll back goes to. */
function rewriteTarget(f: World, patch: (stored: PluginManifest) => PluginManifest) {
    const target = f.platform.plugins.history.row(latest(f).fromSeq!)!;
    db(f)
        .prepare('UPDATE plugin_manifest_history SET manifest=? WHERE seq=?')
        .run(JSON.stringify(patch(target.manifest)), target.seq);
}
const offer = (f: World, entry: Record<string, unknown>) =>
    service(f).catalog.set('plain', parseManifest(entry, 'catalog'));
const lines = (f: World) => f.workspace.auditOf('plugin', 'plain');
const installedVersion = (f: World) => f.platform.plugins.get('plain')?.version;
const latest = (f: World) => {
    const row = f.platform.plugins.get('plain')!;
    return f.platform.plugins.history.latest('plain', row.installedAt ?? 0)!;
};

interface Row {
    id: string;
    version: string;
    autoUpdate?: { enabled: boolean; stoppedAt?: number };
    update?: PluginUpdateReview;
    rollback?: { version: string; review: PluginRollbackReview } | { unavailable: string };
    history?: Array<{ version: string; how: string; by: string; at: number }>;
}
const row = async (admin: Admin) =>
    ((await admin('/plugins')).body as { installed: Row[] }).installed.find((item) => item.id === 'plain')!;

/** `plain` 1.0.0 installed, the admins' notices collected, and the runtime's answer for it switchable to "no task runs". */
async function installed() {
    const f = await world();
    offer(f, base);
    const admin = await f.as('alice');
    expect((await admin('/plugins/plain/install', 'POST', {})).status).toBe(200);
    const notices: PluginAdminNotice[] = [];
    f.platform.plugins.useAdminNotices(async (notice) => void notices.push(notice));
    const runtime = service(f).options.runtime;
    const status = runtime.serviceStatus.bind(runtime);
    const state = { down: false, unlabeled: false, wrongRevision: false };
    runtime.serviceStatus = async (id) => {
        const answer = await status(id);
        if (!answer) {
            return answer;
        }
        const { revision, ...rest } = answer;
        return {
            ...(state.unlabeled ? rest : answer),
            ...(state.down ? { running: 0, state: 'starting' as const, tasks: [], runningCurrent: 0 } : {}),
            ...(state.unlabeled || revision === undefined
                ? {}
                : { revision: state.wrongRevision ? 'f'.repeat(64) : revision }),
        };
    };
    return { f, admin, notices, state, beforeProvision: hookProvision(f) };
}

/** Lets a test act while a provision is on its way (another runtime's save meanwhile): set `.next`. */
function hookProvision(f: World) {
    const runtime = (
        f.platform.plugins as unknown as {
            options: { runtime: { provisionService: (...args: unknown[]) => Promise<unknown> } };
        }
    ).options.runtime;
    const provision = runtime.provisionService.bind(runtime);
    const hook: { next?: () => Promise<unknown> } = {};
    runtime.provisionService = async (...args) => {
        const step = hook.next;
        hook.next = undefined;
        await step?.();
        return provision(...args);
    };
    return hook;
}

/** Updates through an admin's Update, acknowledging what the review lists. */
async function update(admin: Admin) {
    const review = (await row(admin)).update!;
    const answer = await admin('/plugins/plain/update', 'POST', {
        acknowledged: { from: review.from, to: review.to, additions: review.additions.map((a) => a.key) },
    });
    expect(answer.status).toBe(200);
}

const ackOf = (review: PluginRollbackReview) => ({ from: review.from, to: review.to, keys: review.keys });
const reviewOf = async (admin: Admin) => {
    const rollback = (await row(admin)).rollback!;
    expect(rollback).toHaveProperty('review');
    return (rollback as { review: PluginRollbackReview }).review;
};

it('records each install’s baseline in the v9 migration, with the same revision as an update’s', () => {
    const db = new DatabaseSync(':memory:');
    cleanup.push(() => db.close());
    migrate(db, [{ ...pluginsSchema, migrations: (pluginsSchema.migrations ?? []).filter((m) => m.version <= 8) }]);
    const stored = parseManifest(version('1.0.0', 'a'), 'catalog');
    db.prepare(
        "INSERT INTO plugin_installs(id, version, display, manifest, installedAt, updatedAt) VALUES ('plain', '1.0.0', 'tab', ?, 5, 7)",
    ).run(JSON.stringify(stored));
    migrate(db, [pluginsSchema]);
    const rows = db
        .prepare(
            'SELECT pluginId, installedAt, version, image, revision, how, fromSeq, adoptedAt FROM plugin_manifest_history',
        )
        .all();
    expect(rows.map((r) => ({ ...r }))).toEqual([
        {
            pluginId: 'plain',
            installedAt: 5,
            version: '1.0.0',
            image: IMAGE('a'),
            revision: manifestRevision(stored),
            how: 'baseline',
            fromSeq: null,
            adoptedAt: 7,
        },
    ]);
});

it('rolls back an admin’s update through the same review, audited and told, and never rolls back a rollback', async () => {
    const { f, admin, notices } = await installed();
    // Nothing earlier is known yet.
    expect((await row(admin)).rollback).toEqual({ unavailable: 'none' });
    offer(
        f,
        version('1.1.0', 'c', {
            permissions: ['person:read'],
            config: { ...base.config, NEW: { description: 'New' } },
        }),
    );
    await update(admin);
    expect((await admin('/plugins/plain/config', 'PUT', { config: { REGION: 'eu', NEW: 'x' } })).status).toBe(200);

    const review = await reviewOf(admin);
    expect(review).toMatchObject({
        version: '1.0.0',
        additions: [],
        removals: [expect.objectContaining({ key: 'permission:person:read' })],
        removedSettings: ['NEW'],
        invalidSettings: [],
        lostSettings: [],
        privateData: false,
        keys: ['setting-removed:NEW'],
    });
    // No acknowledgment, or one that leaves out the deleted setting: refused with the review, nothing changes.
    for (const acknowledged of [undefined, { ...ackOf(review), keys: [] }]) {
        const refused = await admin('/plugins/plain/rollback', 'POST', acknowledged ? { acknowledged } : {});
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ code: 'plugins.rollback_unacknowledged', rollback: { to: review.to } });
    }
    expect((await (await f.as('bob'))('/plugins/plain/rollback', 'POST', { acknowledged: ackOf(review) })).status).toBe(
        403,
    );
    expect(installedVersion(f)).toBe('1.1.0');

    notices.length = 0;
    const done = await admin('/plugins/plain/rollback', 'POST', { acknowledged: ackOf(review) });
    expect(done).toEqual({ status: 200, body: { changed: true, from: '1.1.0', version: '1.0.0' } });
    const plugin = f.platform.plugins.get('plain')!;
    expect(plugin.manifest.service?.image).toBe(base.service.image);
    expect(plugin.permissions).toEqual([]);
    expect(plugin.config).toEqual({ REGION: 'eu' });
    const line = lines(f).findLast((entry) => entry.action === 'rollback')!;
    expect(line.actor).toBe('alice');
    expect(line.detail).toBe(
        `rolled back from 1.1.0 (${IMAGE('c')}) to 1.0.0 (${base.service.image}); why: an admin’s rollback; acknowledged nothing (it adds nothing); settings deleted NEW; settings kept with errors none; revision ${review.from} -> ${review.to}`,
    );
    expect(notices).toEqual([
        expect.objectContaining({
            trigger: 'plugin_rolled_back',
            title: 'Reports rolled back to 1.0.0',
            message: 'Alice rolled Reports back from 1.1.0 to 1.0.0.',
        }),
    ]);
    const after = await row(admin);
    expect(after.rollback).toEqual({ unavailable: 'of_rollback' });
    expect(after.history?.map((entry) => [entry.version, entry.how, entry.by])).toEqual([
        ['1.0.0', 'rollback', 'Alice'],
        ['1.1.0', 'update', 'Alice'],
        ['1.0.0', 'install', 'Alice'],
    ]);
    const again = await admin('/plugins/plain/rollback', 'POST', { acknowledged: ackOf(review) });
    expect(again.body).toMatchObject({ code: 'plugins.rollback_of_rollback' });
    // Update still goes forward.
    expect(after.update?.version).toBe('1.1.0');
});

it('refuses a rollback the runtime no longer has pinned, a newer data schema, or an image not pinned by digest', async () => {
    const { f, admin } = await installed();
    offer(f, version('1.1.0', 'c'));
    await update(admin);
    const review = await reviewOf(admin);
    const runtime = (f.platform.plugins as unknown as { options: { runtime: { provisionService: unknown } } }).options
        .runtime;
    const provision = runtime.provisionService;
    runtime.provisionService = async () => {
        throw new Error(
            `The plugin image digest does not match APPS_RUNTIME_IMAGE_PINS (${base.service.image} is not pinned for plain).`,
        );
    };
    const refused = await admin('/plugins/plain/rollback', 'POST', { acknowledged: ackOf(review) });
    expect(refused).toMatchObject({ status: 409, body: { code: 'plugins.rollback_not_pinned' } });
    expect(installedVersion(f)).toBe('1.1.0');
    runtime.provisionService = provision;

    // Stored history is read again: an image that isn't a digest is refused.
    const target = f.platform.plugins.history.row(latest(f).fromSeq!)!;
    rewriteTarget(f, (stored) => ({
        ...stored,
        service: { ...stored.service!, image: 'company-brain-plugin-plain:1.0.0' },
    }));
    expect((await row(admin)).rollback).toEqual({ unavailable: 'not_digest' });
    rewriteTarget(f, () => target.manifest);

    // A version that declares a newer schema for its own data.
    offer(
        f,
        version('1.2.0', 'd', {
            service: {
                ...base.service,
                image: IMAGE('d'),
                volumes: [{ name: 'data', mount: '/data' }],
                backup: { protocol: 1, schema: 2 },
            },
        }),
    );
    await update(admin);
    expect((await row(admin)).rollback).toEqual({ unavailable: 'data_schema' });
    const answer = await admin('/plugins/plain/rollback', 'POST', {});
    expect(answer.body).toMatchObject({ code: 'plugins.rollback_data_schema' });
});

it('refuses a rollback to a version that needs a newer Socio than this build, or any minSocio when the build’s version is unknown', async () => {
    const { f, admin } = await installed();
    offer(f, version('1.1.0', 'c'));
    await update(admin);
    rewriteTarget(f, (stored) => ({ ...stored, minSocio: '999.0.0' }));
    service(f).options.socioVersion = '1.0.0';
    expect((await row(admin)).rollback).toEqual({ unavailable: 'unsupported' });
    expect((await admin('/plugins/plain/rollback', 'POST', {})).body).toMatchObject({
        code: 'plugins.rollback_unsupported',
    });
    rewriteTarget(f, (stored) => ({ ...stored, minSocio: '0.1.0' }));
    expect((await row(admin)).rollback).toMatchObject({ version: '1.0.0' });
    service(f).options.socioVersion = 'dev';
    expect((await row(admin)).rollback).toEqual({ unavailable: 'unsupported' });
});

it('reviews a rollback again in its transaction: a setting saved while it provisions that the earlier version rejects refuses it', async () => {
    const { f, admin, beforeProvision } = await installed();
    offer(f, version('1.1.0', 'c'));
    await update(admin);
    expect((await admin('/plugins/plain/config', 'PUT', { config: { REGION: 'eu' } })).status).toBe(200);
    rewriteTarget(f, (stored) => ({
        ...stored,
        config: { REGION: { description: 'Region', type: 'enum', options: ['eu'] } },
    }));
    const review = await reviewOf(admin);
    expect(review.keys).toEqual([]);
    beforeProvision.next = async () =>
        expect((await admin('/plugins/plain/config', 'PUT', { config: { REGION: 'us' } })).status).toBe(200);
    const refused = await admin('/plugins/plain/rollback', 'POST', { acknowledged: ackOf(review) });
    expect(refused).toMatchObject({
        status: 409,
        body: { code: 'plugins.changed_while_updating', rollback: { keys: ['setting-invalid:REGION'] } },
    });
    expect(installedVersion(f)).toBe('1.1.0');
    expect(f.platform.plugins.get('plain')?.config).toEqual({ REGION: 'us' });
    // Acknowledged again, it goes through, and the audit names what was acknowledged.
    const again = (refused.body as { rollback: PluginRollbackReview }).rollback;
    expect((await admin('/plugins/plain/rollback', 'POST', { acknowledged: ackOf(again) })).status).toBe(200);
    expect(installedVersion(f)).toBe('1.0.0');
    expect(lines(f).findLast((entry) => entry.action === 'rollback')?.detail).toContain(
        'settings kept with errors REGION;',
    );
});

it('records the settings an update actually deleted, saved after its review, as what a rollback can’t bring back', async () => {
    const { f, admin, beforeProvision } = await installed();
    offer(f, version('1.1.0', 'c', { config: { NEW: { description: 'New' } } }));
    expect((await row(admin)).update?.removedSettings).toEqual([]);
    beforeProvision.next = async () =>
        expect((await admin('/plugins/plain/config', 'PUT', { config: { REGION: 'eu' } })).status).toBe(200);
    await update(admin);
    expect(f.platform.plugins.get('plain')?.config).toEqual({});
    expect(latest(f).removedSettings).toEqual(['REGION']);
    expect((await reviewOf(admin)).lostSettings).toEqual(['REGION']);
});

/** An update the setting installs, then the runtime reports no task running from 5 minutes on. */
async function autoInstalled(hex = 'c', target = '1.1.0') {
    const world = await installed();
    const { f, admin } = world;
    expect((await admin('/plugins/plain/auto-update', 'PUT', { enabled: true })).status).toBe(200);
    offer(f, version(target, hex));
    expect(await runApprovedUpdates(f.platform.plugins, f.workspace)).toEqual([{ id: 'plain', outcome: 'installed' }]);
    return world;
}

/** Minute samples from 5 minutes after the update, then the full check at `at` minutes. */
async function check(f: World, at: number, samples = [5, 6, 7]) {
    const adopted = latest(f).adoptedAt;
    for (const minute of samples) {
        await sampleRollbackWindows(f.platform.plugins, adopted + minute * MINUTE);
    }
    return runAutoRollbacks(f.platform.plugins, f.workspace, adopted + at * MINUTE);
}

it('rolls back an update the setting installed that isn’t running at the check 10 minutes on, and never installs it again on its own', async () => {
    const { f, admin, notices, state } = await autoInstalled();
    expect(latest(f)).toMatchObject({ how: 'auto', priorRunning: 1 });
    state.down = true;
    // Before 10 minutes, nothing is decided.
    expect(await check(f, 9)).toEqual([]);
    notices.length = 0;
    expect(await check(f, 10, [])).toEqual([{ id: 'plain', outcome: 'rolled_back' }]);
    expect(installedVersion(f)).toBe('1.0.0');
    const line = lines(f).findLast((entry) => entry.action === 'rollback')!;
    expect(line.actor).toBe('system:plugin-auto-rollback');
    expect(line.detail).toMatch(
        /^rolled back from 1\.1\.0 .* why: not running at the full check at \S+: 0 of 1 tasks, none seen since \S+;/,
    );
    expect(notices.map((notice) => [notice.trigger, notice.message])).toEqual([
        [
            'plugin_rolled_back',
            'Reports 1.1.0 wasn’t running after it was installed automatically, so it was rolled back to 1.0.0. 1.1.0 won’t be installed on its own again; an admin can press Update on its page.',
        ],
    ]);
    expect(latest(f)).toMatchObject({ how: 'auto-rollback', version: '1.0.0' });

    // The setting stays on, but this version is held, told by the rollback's own notice only.
    state.down = false;
    expect(await runApprovedUpdates(f.platform.plugins, f.workspace)).toEqual([
        { id: 'plain', outcome: 'held', reason: 'rolled_back' },
    ]);
    expect(await runApprovedUpdates(f.platform.plugins, f.workspace)).toEqual([]);
    expect(notices).toHaveLength(1);
    expect((await row(admin)).update?.approval).toMatchObject({ state: 'held', reason: 'rolled_back' });
    expect((await row(admin)).autoUpdate).toMatchObject({ enabled: true });
    // The same image under another version is held too; a newer one installs.
    offer(f, version('1.1.1', 'c'));
    expect(await runApprovedUpdates(f.platform.plugins, f.workspace)).toEqual([
        { id: 'plain', outcome: 'held', reason: 'rolled_back' },
    ]);
    offer(f, version('1.2.0', 'd'));
    expect(await runApprovedUpdates(f.platform.plugins, f.workspace)).toEqual([{ id: 'plain', outcome: 'installed' }]);
    expect(installedVersion(f)).toBe('1.2.0');
});

it('waits while a sample saw a task, while samples are missing, or while the service isn’t on the installed revision yet', async () => {
    const { f, state } = await autoInstalled();
    state.down = true;
    // A leader that didn't sample: no decision.
    expect(await runAutoRollbacks(f.platform.plugins, f.workspace, latest(f).adoptedAt + 10 * MINUTE)).toEqual([]);
    // One sample saw it running.
    state.down = false;
    await sampleRollbackWindows(f.platform.plugins, latest(f).adoptedAt + 5 * MINUTE);
    state.down = true;
    expect(await check(f, 10, [6, 7])).toEqual([]);
    expect(installedVersion(f)).toBe('1.1.0');
    // Enough samples that saw nothing running, but the service isn't on the installed revision yet: wait, untold.
    f.platform.plugins.rollbackWatch.clear();
    state.wrongRevision = true;
    expect(await check(f, 20, [12, 13, 14])).toEqual([]);
    expect(lines(f).some((line) => line.detail?.startsWith('not rolled back'))).toBe(false);
    // On the installed revision at the next check: rolled back.
    state.wrongRevision = false;
    expect(await check(f, 30, [])).toEqual([{ id: 'plain', outcome: 'rolled_back' }]);
});

it('stops watching an update past its window', async () => {
    const { f, state } = await autoInstalled();
    state.down = true;
    // Past the window, it is no longer watched.
    f.platform.plugins.rollbackWatch.clear();
    expect(await check(f, 41, [36, 37, 38])).toEqual([]);
    expect(installedVersion(f)).toBe('1.1.0');
});

it('tells the admins once, without rolling back, for a site-file update, an unlabeled runtime, a version that didn’t run before, or a changed install', async () => {
    // The site file approved it: notice only.
    {
        const { f, notices, state } = await installed();
        offer(f, version('1.1.0', 'c'));
        service(f).approvals.set('plain', [
            {
                id: 'plain',
                version: '1.1.0',
                image: IMAGE('c'),
                acknowledged: [],
                approvedBy: 'owner in chat 2026-12-24',
                catalogId: 'env-1',
                catalog: '/run/catalog.json',
                entry: 1,
            },
        ]);
        await runApprovedUpdates(f.platform.plugins, f.workspace);
        state.down = true;
        notices.length = 0;
        expect(await check(f, 10)).toEqual([{ id: 'plain', outcome: 'told', reason: 'site_file' }]);
        expect(await check(f, 20, [])).toEqual([]);
        expect(installedVersion(f)).toBe('1.1.0');
        expect(notices.map((notice) => [notice.trigger, notice.message])).toEqual([
            [
                'plugin_update_not_running',
                'Reports 1.1.0, approved in the site file, isn’t running. An admin can check it and press Roll back on its page.',
            ],
        ]);
    }
    // A runtime that keeps no revision label.
    {
        const { f, state } = await autoInstalled();
        state.down = true;
        state.unlabeled = true;
        expect(await check(f, 10)).toEqual([{ id: 'plain', outcome: 'told', reason: 'unlabeled' }]);
    }
    // The version before wasn't running either.
    {
        const world = await installed();
        const { f, admin, state } = world;
        await admin('/plugins/plain/auto-update', 'PUT', { enabled: true });
        state.down = true;
        offer(f, version('1.1.0', 'c'));
        await runApprovedUpdates(f.platform.plugins, f.workspace);
        expect(latest(f).priorRunning).toBe(0);
        expect(await check(f, 10)).toEqual([{ id: 'plain', outcome: 'told', reason: 'prior_not_running' }]);
    }
    // The runtime ran another revision than the installed one when the update came: unknown.
    {
        const { f, admin, state } = await installed();
        await admin('/plugins/plain/auto-update', 'PUT', { enabled: true });
        state.wrongRevision = true;
        offer(f, version('1.1.0', 'c'));
        await runApprovedUpdates(f.platform.plugins, f.workspace);
        expect(latest(f).priorRunning).toBeNull();
        state.wrongRevision = false;
        state.down = true;
        expect(await check(f, 10)).toEqual([{ id: 'plain', outcome: 'told', reason: 'prior_unknown' }]);
    }
    // Mid-rollout: the service carries the installed revision's label, but only an older task runs.
    {
        const { f, admin, state } = await installed();
        await admin('/plugins/plain/auto-update', 'PUT', { enabled: true });
        f.engine.taskRevisions = ['0'.repeat(64)];
        offer(f, version('1.1.0', 'c'));
        await runApprovedUpdates(f.platform.plugins, f.workspace);
        expect(latest(f).priorRunning).toBeNull();
        f.engine.taskRevisions = undefined;
        state.down = true;
        expect(await check(f, 10)).toEqual([{ id: 'plain', outcome: 'told', reason: 'prior_unknown' }]);
        expect(installedVersion(f)).toBe('1.1.0');
    }
    // A setting saved while the rollback provisions: checked again in its transaction.
    {
        const { f, admin, state, beforeProvision } = await autoInstalled();
        state.down = true;
        beforeProvision.next = async () =>
            expect((await admin('/plugins/plain/config', 'PUT', { config: { REGION: 'eu' } })).status).toBe(200);
        expect(await check(f, 10)).toEqual([{ id: 'plain', outcome: 'told', reason: 'changed' }]);
        expect(installedVersion(f)).toBe('1.1.0');
        expect(f.platform.plugins.get('plain')?.manifest.service?.image).toBe(IMAGE('c'));
    }
    // A setting saved since the update.
    {
        const { f, admin, notices, state } = await autoInstalled();
        expect((await admin('/plugins/plain/config', 'PUT', { config: { REGION: 'eu' } })).status).toBe(200);
        expect((await admin('/plugins/plain/apply', 'POST')).status).toBe(200);
        state.down = true;
        notices.length = 0;
        expect(await check(f, 10)).toEqual([{ id: 'plain', outcome: 'told', reason: 'changed' }]);
        expect(installedVersion(f)).toBe('1.1.0');
        expect(notices[0]?.message).toBe(
            'Reports 1.1.0 was installed automatically but isn’t running, and it wasn’t rolled back on its own: its settings or state changed since it was installed. An admin can check it on its page.',
        );
    }
});

/**
 * Two automatic rollbacks of the same install, the second `gap` after the first:
 * the clock is fixed for the second, and the first's time set back.
 */
async function twoAutoRollbacks(gap: number) {
    const world = await autoInstalled();
    const { f, state } = world;
    state.down = true;
    expect(await check(f, 10)).toEqual([{ id: 'plain', outcome: 'rolled_back' }]);
    state.down = false;
    offer(f, version('1.2.0', 'd'));
    expect(await runApprovedUpdates(f.platform.plugins, f.workspace)).toEqual([{ id: 'plain', outcome: 'installed' }]);
    state.down = true;
    const now = latest(f).adoptedAt + 10 * MINUTE;
    const first = f.platform.plugins.history.autoRollbacks('plain', f.platform.plugins.get('plain')!.installedAt ?? 0);
    db(f)
        .prepare("UPDATE plugin_manifest_history SET adoptedAt=? WHERE how='auto-rollback' AND adoptedAt=?")
        .run(now - gap, first[0]!);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    expect(await check(f, 10)).toEqual([{ id: 'plain', outcome: 'rolled_back' }]);
    vi.restoreAllMocks();
    return world;
}

it('turns Install updates automatically off at a second automatic rollback exactly 7 days after the first, audited, told and on /metrics', async () => {
    const { f, admin, notices } = await twoAutoRollbacks(AUTO_ROLLBACK_STOP_WINDOW_MS);
    expect(f.platform.plugins.autoUpdatePolicy('plain')).toBeUndefined();
    expect((await row(admin)).autoUpdate).toEqual({ enabled: false, stoppedAt: expect.any(Number) });
    expect(f.workspace.auditOf('plugin_update_policy', 'plain').at(-1)).toMatchObject({
        actor: 'system:plugin-auto-rollback',
        detail: expect.stringMatching(
            /^install updates automatically off: rolled back automatically twice within 7 days \(/,
        ),
    });
    expect(notices.at(-1)).toMatchObject({
        trigger: 'plugin_auto_update_stopped',
        message:
            'Reports was rolled back automatically twice within 7 days, so Install updates automatically was turned off. An admin can turn it on again on its page.',
    });
    const metrics = renderMetrics({ metrics: () => [] }, '1.0.0', Date.now(), f.platform.plugins);
    expect(metrics).toMatch(/^socio_plugin_auto_rollback_last_timestamp_seconds\{plugin="plain"\} \d+$/m);
    expect(metrics).toContain('socio_plugin_auto_update_disabled{plugin="plain"} 1');
    // An admin turns it on again: the stop ends.
    expect((await admin('/plugins/plain/auto-update', 'PUT', { enabled: true })).status).toBe(200);
    expect(renderMetrics({ metrics: () => [] }, '1.0.0', Date.now(), f.platform.plugins)).toContain(
        'socio_plugin_auto_update_disabled{plugin="plain"} 0',
    );
});

it('ends a stop of the 7-day guard when an admin turns the setting on, also when it was on already', async () => {
    const { f, admin } = await installed();
    expect((await admin('/plugins/plain/auto-update', 'PUT', { enabled: true })).status).toBe(200);
    db(f)
        .prepare("INSERT INTO plugin_auto_update_stops(pluginId, stoppedAt, reason) VALUES ('plain', 1, 'test')")
        .run();
    expect((await admin('/plugins/plain/auto-update', 'PUT', { enabled: true })).status).toBe(200);
    expect(f.platform.plugins.history.stop('plain')).toBeUndefined();
    expect(renderMetrics({ metrics: () => [] }, '1.0.0', Date.now(), f.platform.plugins)).toContain(
        'socio_plugin_auto_update_disabled{plugin="plain"} 0',
    );
});

it('keeps Install updates automatically on when the second automatic rollback is a millisecond past 7 days', async () => {
    const { f, admin } = await twoAutoRollbacks(AUTO_ROLLBACK_STOP_WINDOW_MS + 1);
    expect((await row(admin)).autoUpdate).toMatchObject({ enabled: true });
    expect(f.platform.plugins.history.stop('plain')).toBeUndefined();
});

it('shows no automatic rollback on /metrics for a plugin that never had one', async () => {
    const { f } = await installed();
    const metrics = renderMetrics({ metrics: () => [] }, '1.0.0', Date.now(), f.platform.plugins);
    expect(metrics).not.toMatch(/^socio_plugin_auto_rollback_last_timestamp_seconds\{/m);
    expect(metrics).toContain('socio_plugin_auto_update_disabled{plugin="plain"} 0');
});

// A plugin's Install updates automatically (socio-62): any admin may turn
// it on or off, audited and told to every admin. While it is on, the
// plugins tick installs catalog updates that add nothing, from an image
// pinned by digest, through the same review and audit line as Update
// (socio-146); anything that adds access, deletes stored settings or adds
// openAnyHttps waits for a tap. A site-file approval is checked first.
import { afterEach, expect, it } from 'vitest';

import type { PluginUpdateReview } from '@socio/shared/plugins/plugin-update';
import type { PluginManifest } from '@socio/shared/plugins/plugins';

import { runApprovedUpdates } from '../src/server/plugins/approved-updates.js';
import { parseManifest } from '../src/server/plugins/catalog.js';
import type { FileUpdateApproval, PluginAdminNotice } from '../src/server/plugins/update-approvals.js';

import { cleanup, manifest, world } from './helpers/plugin-world.js';

afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

type World = Awaited<ReturnType<typeof world>>;
type Admin = Awaited<ReturnType<World['as']>>;

const digest = (hex: string) => `@sha256:${hex.repeat(64)}`;
const IMAGE = (hex: string) => `company-brain-plugin-plain${digest(hex)}`;
const base = { ...manifest('plain'), config: { REGION: { description: 'Region' }, OLD: { description: 'Old' } } };

/** `plain` installed and enabled, with the admins' notices collected. */
async function installed() {
    const f = await world();
    offer(f, base);
    const admin = await f.as('alice');
    expect((await admin('/plugins/plain/install', 'POST', {})).status).toBe(200);
    const notices: PluginAdminNotice[] = [];
    f.platform.plugins.useAdminNotices(async (notice) => void notices.push(notice));
    return { f, admin, notices };
}

const service = (f: World) =>
    f.platform.plugins as unknown as {
        catalog: Map<string, PluginManifest>;
        approvals: Map<string, FileUpdateApproval[]>;
    };

/** The catalog's entry for `plain`, as a catalog refresh would offer it. */
const offer = (f: World, entry: Record<string, unknown>) =>
    service(f).catalog.set('plain', parseManifest(entry, 'catalog'));

const next = (patch: Record<string, unknown> = {}) => ({
    ...base,
    version: '1.1.0',
    service: { ...base.service, image: IMAGE('c') },
    ...patch,
});

const run = (f: World) => runApprovedUpdates(f.platform.plugins, f.workspace);
const version = (f: World) => f.platform.plugins.get('plain')?.version;
const policyLines = (f: World) => f.workspace.auditOf('plugin_update_policy', 'plain');
const lines = (f: World) => f.workspace.auditOf('plugin', 'plain');
const row = async (admin: Admin) =>
    (
        (await admin('/plugins')).body as {
            installed: Array<{ id: string; autoUpdate?: unknown; update?: PluginUpdateReview }>;
        }
    ).installed.find((item) => item.id === 'plain')!;
const setAuto = (admin: Admin, enabled: unknown) => admin('/plugins/plain/auto-update', 'PUT', { enabled });

it('is off by default; any admin turns it on or off, audited and told to every admin', async () => {
    const { f, admin, notices } = await installed();
    expect((await row(admin)).autoUpdate).toEqual({ enabled: false });

    expect(await setAuto(admin, true)).toEqual({ status: 200, body: { changed: true, enabled: true } });
    const on = await row(admin);
    expect(on.autoUpdate).toEqual({ enabled: true, setBy: 'Alice', setAt: expect.any(Number) });
    expect(policyLines(f)).toEqual([
        expect.objectContaining({ actor: 'alice', action: 'update', detail: 'install updates automatically on' }),
    ]);
    expect(notices).toEqual([
        expect.objectContaining({
            trigger: 'plugin_auto_update_changed',
            title: 'Reports: Install updates automatically is on',
            path: '/settings/plugins/plain',
            words: {
                title: { key: 'notifications:app.plugin.autoUpdate.on.title', values: { plugin: 'Reports' } },
                message: {
                    key: 'notifications:app.plugin.autoUpdate.on.message',
                    values: { plugin: 'Reports', person: 'Alice' },
                },
            },
        }),
    ]);
    // Again: nothing changes, nothing is audited or told.
    expect((await setAuto(admin, true)).body).toEqual({ changed: false, enabled: true });
    expect(policyLines(f)).toHaveLength(1);
    expect(notices).toHaveLength(1);

    expect((await setAuto(admin, false)).body).toEqual({ changed: true, enabled: false });
    expect((await row(admin)).autoUpdate).toEqual({ enabled: false });
    expect(policyLines(f).at(-1)).toMatchObject({ actor: 'alice', detail: 'install updates automatically off' });
    expect(notices.at(-1)).toMatchObject({
        title: 'Reports: Install updates automatically is off',
        message:
            'Alice turned off Install updates automatically for Reports. Its updates wait for Update again, unless the site file approves them.',
    });

    // Not a boolean: refused. A member: refused.
    expect((await setAuto(admin, 'yes')).status).toBe(400);
    expect((await setAuto(await f.as('bob'), true)).status).toBe(403);
    expect(policyLines(f)).toHaveLength(2);
});

it('installs an update that adds nothing while it is on, naming the setting and who set it', async () => {
    const { f, admin, notices } = await installed();
    offer(f, next());
    // Off: the update waits for a tap.
    expect(await run(f)).toEqual([]);
    expect(version(f)).toBe('1.0.0');

    await setAuto(admin, true);
    expect((await row(admin)).update?.approval).toEqual({ source: 'setting', approvedBy: 'Alice', state: 'pending' });
    notices.length = 0;
    expect(await run(f)).toEqual([{ id: 'plain', outcome: 'installed' }]);
    expect(version(f)).toBe('1.1.0');
    const update = lines(f).findLast((line) => line.action === 'update')!;
    expect(update.actor).toBe('system:plugin-auto-update:alice');
    expect(update.detail).toContain('from 1.0.0 to 1.1.0;');
    expect(update.detail).toContain('acknowledged nothing (it adds nothing)');
    expect(update.detail).toMatch(
        /approved by the setting Install updates automatically, turned on by alice at \d{4}-/,
    );
    expect(notices).toEqual([
        expect.objectContaining({
            trigger: 'plugin_update_installed',
            message:
                'Reports was updated from 1.0.0 to 1.1.0 on its own: Alice set it to install updates automatically.',
        }),
    ]);
    expect(await run(f)).toEqual([]);
});

it('holds what adds access, deletes settings or adds openAnyHttps, and an image not pinned by digest, once each', async () => {
    const { f, admin, notices } = await installed();
    await setAuto(admin, true);
    notices.length = 0;
    const cases: Array<[Record<string, unknown>, string]> = [
        [{ permissions: ['person:read'] }, 'adds_access'],
        [{ display: 'embed', bridge: { openAnyHttps: true } }, 'open_any_https'],
        // Catalogs refuse a tag already; the setting checks the pin itself too.
        [{ service: { ...base.service, image: 'company-brain-plugin-plain:1.1.0' } }, 'not_digest'],
    ];
    for (const [patch, reason] of cases) {
        if (reason === 'not_digest') {
            service(f).catalog.set('plain', { ...parseManifest(next(), 'catalog'), ...patch } as PluginManifest);
        } else {
            offer(f, next(patch));
        }
        expect(await run(f)).toEqual([{ id: 'plain', outcome: 'held', reason }]);
        expect(await run(f)).toEqual([]);
        expect(version(f)).toBe('1.0.0');
        expect((await row(admin)).update?.approval).toMatchObject({ source: 'setting', state: 'held', reason });
    }
    // Deleting a stored setting: never on its own.
    expect((await admin('/plugins/plain/config', 'PUT', { config: { OLD: 'x' } })).status).toBe(200);
    offer(f, next({ config: { REGION: base.config.REGION } }));
    expect(await run(f)).toEqual([{ id: 'plain', outcome: 'held', reason: 'removes_settings' }]);
    expect(version(f)).toBe('1.0.0');
    expect(notices.map((notice) => notice.words?.message.key)).toEqual([
        'notifications:app.plugin.updateHeld.messageAuto',
        'notifications:app.plugin.updateHeld.messageAuto',
        'notifications:app.plugin.updateHeld.messageAuto',
        'notifications:app.plugin.updateHeld.messageAuto',
    ]);
    expect(lines(f).filter((line) => line.action === 'hold')).toHaveLength(4);
    expect(lines(f).find((line) => line.action === 'hold')!.actor).toBe('system:plugin-auto-update:alice');
});

it('checks a site-file approval first, and starts off again after an uninstall', async () => {
    const { f, admin } = await installed();
    await setAuto(admin, true);
    offer(f, next());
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
    expect((await row(admin)).update?.approval).toMatchObject({
        source: 'site',
        approvedBy: 'owner in chat 2026-12-24',
    });
    expect(await run(f)).toEqual([{ id: 'plain', outcome: 'installed' }]);
    expect(lines(f).findLast((line) => line.action === 'update')!.actor).toBe('system:plugin-updates');

    expect((await admin('/plugins/plain', 'DELETE')).status).toBe(200);
    offer(f, base);
    expect((await admin('/plugins/plain/install', 'POST', {})).status).toBe(200);
    expect((await row(admin)).autoUpdate).toEqual({ enabled: false });
});

it('changes the setting once when two admins set it at once, and never outlives an uninstall racing it', async () => {
    const { f, admin, notices } = await installed();
    const both = await Promise.all([setAuto(admin, true), setAuto(admin, true)]);
    expect(both.map((answer) => answer.body.changed).sort()).toEqual([false, true]);
    expect(policyLines(f)).toHaveLength(1);
    expect(notices).toHaveLength(1);

    await setAuto(admin, false);
    // An uninstall and an enable at once: whichever lands first, a new install starts off.
    const [removed, enabled] = await Promise.all([admin('/plugins/plain', 'DELETE'), setAuto(admin, true)]);
    expect(removed.status).toBe(200);
    expect([200, 404]).toContain(enabled.status);
    offer(f, base);
    expect((await admin('/plugins/plain/install', 'POST', {})).status).toBe(200);
    expect((await row(admin)).autoUpdate).toEqual({ enabled: false });
    expect(f.platform.plugins.autoUpdatePolicy('plain')).toBeUndefined();
});

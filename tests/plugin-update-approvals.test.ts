// Plugin updates the site file approves (socio-146): a `file:` catalog's
// `approvedUpdates` lets the plugins tick install a reviewed version
// without an admin's tap, through the same review and audit as Update.
// Only for the plugin, version and digest it names; never a replayed or
// older version; a third-party plugin's additions, openAnyHttps and
// deleted settings always wait for a tap. URL catalogs never approve.
// Catalogs are files or a loopback server; no other network.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import type { PluginUpdateReview } from '@socio/shared/plugins/plugin-update';
import type { PluginManifest } from '@socio/shared/plugins/plugins';

import { runApprovedUpdates } from '../src/server/plugins/approved-updates.js';
import { parseCatalogDocument, parseManifest, readCatalogFile } from '../src/server/plugins/catalog.js';
import { PluginService } from '../src/server/plugins/service.js';
import {
    approvalDecision,
    isFirstPartyPluginImage,
    parseUpdateApprovals,
    siteFileMayApproveAdditions,
    type FileUpdateApproval,
    type PluginAdminNotice,
} from '../src/server/plugins/update-approvals.js';

import { cleanup as worldCleanup, IMAGE, manifest, world } from './helpers/plugin-world.js';
import { testDatabase } from './helpers/test-database.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of [...cleanup.splice(0), ...worldCleanup.splice(0)].reverse()) {
        await fn();
    }
});

const digest = (hex: string) => `@sha256:${hex.repeat(64 / hex.length)}`;
/** A first-party image: under erden-sh's GitHub packages. */
const OURS = (hex: string) => `ghcr.io/erden-sh/socio-reports${digest(hex)}`;
/** A third-party image the test runtime allows. */
const THEIRS = (hex: string) => `company-brain-plugin-plain${digest(hex)}`;
const BY = 'owner in chat 2026-12-24';

type World = Awaited<ReturnType<typeof world>>;

/** `plain` (third-party) and `ours` (first-party) installed and enabled. */
async function installed() {
    const ours = { ...manifest('ours'), name: 'Ours', service: { ...manifest('ours').service, image: OURS('a') } };
    const f = await world({}, [ours], {}, undefined, ['company-brain-plugin-', 'ghcr.io/erden-sh/']);
    const admin = await f.as('alice');
    for (const id of ['plain', 'ours']) {
        expect((await admin(`/plugins/${id}/install`, 'POST', {})).status).toBe(200);
    }
    const notices: PluginAdminNotice[] = [];
    f.platform.plugins.useAdminNotices(async (notice) => void notices.push(notice));
    return { f, admin, notices, base: { plain: manifest('plain'), ours } };
}

const service = (f: World) =>
    f.platform.plugins as unknown as {
        catalog: Map<string, PluginManifest>;
        approvals: Map<string, FileUpdateApproval[]>;
    };

/** The catalog's entry for `id`, as a catalog refresh would offer it. */
const offer = (f: World, entry: Record<string, unknown>) =>
    service(f).catalog.set(entry.id as string, parseManifest(entry, 'catalog'));

/** What the offering catalog file approves for `id`. */
const approve = (f: World, id: string, approvals: Array<Partial<FileUpdateApproval>>) =>
    service(f).approvals.set(
        id,
        approvals.map((approval, index) => ({
            id,
            version: '1.1.0',
            image: '',
            acknowledged: [],
            approvedBy: BY,
            catalogId: 'env-1',
            catalog: '/run/catalog.json',
            entry: index + 1,
            ...approval,
        })),
    );

const run = (f: World) => runApprovedUpdates(f.platform.plugins, f.workspace);
const lines = (f: World, id: string) => f.workspace.auditOf('plugin', id);
const version = (f: World, id: string) => f.platform.plugins.get(id)?.version;
const approvalOf = async (admin: Awaited<ReturnType<World['as']>>, id: string) =>
    (
        (await admin('/plugins')).body as { installed: Array<{ id: string; update?: PluginUpdateReview }> }
    ).installed.find((row) => row.id === id)?.update?.approval;

// ---- reading approvals --------------------------------------------------

it('reads a file catalog’s approved updates and refuses malformed ones, each as a problem', () => {
    const dir = mkdtempSync(join(tmpdir(), 'socio-approvals-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'catalog.json');
    writeFileSync(
        path,
        JSON.stringify({
            plugins: [manifest('plain')],
            approvedUpdates: [
                { id: 'plain', version: '1.1.0', image: THEIRS('c'), approvedBy: BY, note: 'Factory 0.18.0' },
                // No approvedBy: who approved it is required.
                { id: 'plain', version: '1.2.0', image: THEIRS('d') },
                // A tag, not a digest.
                { id: 'plain', version: '1.3.0', image: 'company-brain-plugin-plain:latest', approvedBy: BY },
                { id: 'plain', version: '1.4.0', image: THEIRS('e'), approvedBy: BY, autoApprove: true },
                // The same plugin and version again: the first counts.
                { id: 'plain', version: '1.1.0', image: THEIRS('f'), approvedBy: BY },
            ],
        }),
    );
    const read = readCatalogFile(path);
    expect(read.manifests.map((m) => m.id)).toEqual(['plain']);
    expect(read.approvals).toEqual([
        {
            id: 'plain',
            version: '1.1.0',
            image: THEIRS('c'),
            acknowledged: [],
            approvedBy: BY,
            note: 'Factory 0.18.0',
            entry: 1,
        },
    ]);
    expect(read.problems.map((p) => [p.kind, p.entry, p.reason])).toEqual([
        ['approval', 2, 'Approved update 2 (plain) needs approvedBy: who approved it.'],
        ['approval', 3, 'Approved update 3 (plain) needs its image pinned by digest (name@sha256:…).'],
        ['approval', 4, "Approved update 4 has fields this build doesn't know: autoApprove."],
        ['approval', 5, 'Approved update 5 repeats plain 1.1.0; the first one counts.'],
    ]);
    expect(parseUpdateApprovals({}).problems).toEqual([{ entry: 0, reason: 'approvedUpdates must be a list.' }]);
});

it('ignores a URL catalog’s approved updates with a problem, offering its plugins as usual', async () => {
    // What a URL catalog's copy is read with (catalog-fetch and PluginCatalogs): approvals ignored.
    const document = {
        plugins: [manifest('remote')],
        approvedUpdates: [{ id: 'remote', version: '1.1.0', image: THEIRS('c'), approvedBy: BY }],
    };
    const read = parseCatalogDocument(document, 'catalog.example.com', { shipped: 'skip' });
    expect(read.manifests.map((m) => m.id)).toEqual(['remote']);
    expect(read.approvals).toBeUndefined();
    expect(read.problems).toEqual([
        {
            catalog: 'catalog.example.com',
            entry: 0,
            kind: 'approval',
            reason: 'catalog.example.com lists approved updates, which only a catalog file on the server may; they are ignored.',
        },
    ]);

    // Through a pinned URL catalog: shown in its state and on the Plugins page, and nothing approved.
    const server: Server = createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(document));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));
    const db = testDatabase();
    cleanup.push(() => db.close());
    const plugins = new PluginService(db, {
        catalogs: [{ kind: 'url', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/catalog.json` }],
        socioVersion: '0.74.0',
        parentOrigin: 'https://brain.example.com',
        users: () => [],
        log: () => {},
        catalogEnv: {},
        catalogTimeoutMs: 2000,
    });
    await plugins.refreshCatalogs();
    expect(plugins.catalogEntries().map((m) => m.id)).toEqual(['remote']);
    expect(plugins.catalogProblems().map((p) => p.kind)).toEqual(['approval']);
    expect(plugins.catalogs.list()[0]!.problems.map((p) => p.kind)).toEqual(['approval']);
    expect(
        (plugins as unknown as { approvals: Map<string, unknown> }).approvals.size,
        'a URL catalog approves nothing',
    ).toBe(0);
});

it('counts an approval only for a plugin its own file offers, never another plugin’s entry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'socio-approvals-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const first = join(dir, 'first.json');
    const second = join(dir, 'second.json');
    writeFileSync(first, JSON.stringify({ plugins: [manifest('plain')] }));
    writeFileSync(
        second,
        JSON.stringify({
            plugins: [manifest('reports'), manifest('plain')],
            approvedUpdates: [
                // Malformed: skipped, and the next ones keep their places.
                { id: 'plain', version: '1.0.0', image: IMAGE('plain') },
                // `plain` is offered from first.json: this file can't approve it.
                { id: 'plain', version: '1.0.0', image: IMAGE('plain'), approvedBy: BY },
                // `reports` with plain's image: counts for reports only.
                { id: 'reports', version: '1.0.0', image: IMAGE('plain'), approvedBy: BY },
            ],
        }),
    );
    const db = testDatabase();
    cleanup.push(() => db.close());
    const plugins = new PluginService(db, {
        catalogs: [
            { kind: 'file', path: first },
            { kind: 'file', path: second },
        ],
        socioVersion: '0.74.0',
        parentOrigin: 'https://brain.example.com',
        users: () => [],
        log: () => {},
    });
    const approvals = (plugins as unknown as { approvals: Map<string, FileUpdateApproval[]> }).approvals;
    expect([...approvals.keys()]).toEqual(['reports']);
    expect(approvals.get('reports')!.map((a) => a.id)).toEqual(['reports']);
    expect(approvals.get('reports')![0]!.entry).toBe(3);
    expect(
        plugins
            .catalogProblems()
            .filter((p) => p.kind === 'approval')
            .map((p) => [p.entry, p.reason]),
    ).toEqual([
        [1, 'Approved update 1 (plain) needs approvedBy: who approved it.'],
        [2, `Approved update 2 (plain) is ignored: ${second} doesn't offer plain.`],
    ]);
    expect(
        plugins.catalogs
            .list()[1]!
            .problems.filter((p) => p.kind === 'approval')
            .map((p) => p.entry),
    ).toEqual([1, 2]);
});

// ---- first-party plugins ------------------------------------------------

it('knows our own plugins only by an exact, digest-pinned first-party registry prefix', () => {
    expect(isFirstPartyPluginImage(OURS('a'))).toBe(true);
    expect(isFirstPartyPluginImage(`dcr.erden.sh/socio-factory${digest('a')}`)).toBe(true);
    // A lookalike owner, a lookalike host, a tag, and another registry.
    expect(isFirstPartyPluginImage(`ghcr.io/erden-sh-evil/socio-reports${digest('a')}`)).toBe(false);
    expect(isFirstPartyPluginImage(`ghcr.io/erden-shx/socio-reports${digest('a')}`)).toBe(false);
    expect(isFirstPartyPluginImage(`dcr.erden.sh.example.com/socio-factory${digest('a')}`)).toBe(false);
    expect(isFirstPartyPluginImage(`evil.example/ghcr.io/erden-sh/x${digest('a')}`)).toBe(false);
    expect(isFirstPartyPluginImage('ghcr.io/erden-sh/socio-reports:latest')).toBe(false);
    expect(isFirstPartyPluginImage(THEIRS('a'))).toBe(false);
    // Both images must be ours: moving an install onto our registry, or off it, is not ours.
    const at = (image: string) => ({ service: { image } }) as unknown as PluginManifest;
    expect(siteFileMayApproveAdditions(at(OURS('a')), at(OURS('b')))).toBe(true);
    expect(siteFileMayApproveAdditions(at(THEIRS('a')), at(OURS('b')))).toBe(false);
    expect(siteFileMayApproveAdditions(at(OURS('a')), at(THEIRS('b')))).toBe(false);
});

it('never installs on its own what deletes settings or adds openAnyHttps, even for our plugin', () => {
    const installedOne = { version: '1.0.0', service: { image: OURS('a') } } as unknown as PluginManifest;
    const next = { version: '1.1.0', service: { image: OURS('b') } } as unknown as PluginManifest;
    const approval = { id: 'ours', version: '1.1.0', image: OURS('b'), approvedBy: BY };
    const review = (patch: Partial<PluginUpdateReview> = {}) => ({
        additions: [],
        removedSettings: [],
        addsOpenAnyHttps: false,
        ...patch,
    });
    expect(approvalDecision({ ...approval, acknowledged: [] }, installedOne, next, review())).toEqual({
        install: true,
    });
    expect(
        approvalDecision({ ...approval, acknowledged: [] }, installedOne, next, review({ removedSettings: ['OLD'] })),
    ).toEqual({ install: false, reason: 'removes_settings' });
    expect(
        approvalDecision(
            { ...approval, acknowledged: ['bridge.openAnyHttps'] },
            installedOne,
            next,
            review({
                additions: [{ key: 'bridge.openAnyHttps', kind: 'bridge-open-any-https' }],
                addsOpenAnyHttps: true,
            }),
        ),
    ).toEqual({ install: false, reason: 'open_any_https' });
    // A version that isn't ordered, or isn't newer, never installs on its own.
    expect(
        approvalDecision({ ...approval, acknowledged: [] }, installedOne, { ...next, version: '1.1.0-beta' }, review()),
    ).toEqual({ install: false, reason: 'not_newer' });
    expect(
        approvalDecision({ ...approval, acknowledged: [] }, installedOne, { ...next, version: '0.9.0' }, review()),
    ).toEqual({ install: false, reason: 'not_newer' });
});

// ---- the plugins tick ---------------------------------------------------

it('installs an approved update that adds nothing, audited with who approved it, and tells the admins', async () => {
    const { f, admin, notices, base } = await installed();
    const next = { ...base.plain, version: '1.1.0', service: { ...base.plain.service, image: THEIRS('c') } };
    offer(f, next);
    approve(f, 'plain', [{ image: THEIRS('c'), note: 'release 1.1.0' }]);
    expect(await approvalOf(admin, 'plain')).toEqual({ source: 'site', approvedBy: BY, state: 'pending' });

    expect(await run(f)).toEqual([{ id: 'plain', outcome: 'installed' }]);
    expect(version(f, 'plain')).toBe('1.1.0');
    expect(f.platform.plugins.get('plain')!.manifest.service!.image).toBe(THEIRS('c'));
    const update = lines(f, 'plain').findLast((line) => line.action === 'update')!;
    expect(update.actor).toBe('system:plugin-updates');
    expect(update.detail).toContain('from 1.0.0 to 1.1.0;');
    expect(update.detail).toContain('acknowledged nothing (it adds nothing)');
    expect(update.detail).toContain(`approved by site file /run/catalog.json: ${BY} (release 1.1.0)`);
    expect(notices).toEqual([
        expect.objectContaining({
            trigger: 'plugin_update_installed',
            title: 'Reports updated to 1.1.0',
            path: '/settings/plugins/plain',
            words: expect.objectContaining({
                title: {
                    key: 'notifications:app.plugin.updateInstalled.title',
                    values: { plugin: 'Reports', version: '1.1.0' },
                },
            }),
        }),
    ]);
    // Nothing left to do: no second update, no notice.
    expect(await run(f)).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(await approvalOf(admin, 'plain')).toBeUndefined();
});

it('holds a third-party plugin’s additions even when the approval lists them, and says so once', async () => {
    const { f, admin, notices, base } = await installed();
    offer(f, {
        ...base.plain,
        version: '1.1.0',
        permissions: ['person:read'],
        service: { ...base.plain.service, image: THEIRS('c') },
    });
    approve(f, 'plain', [{ image: THEIRS('c'), acknowledged: ['permission:person:read'] }]);

    expect(await run(f)).toEqual([{ id: 'plain', outcome: 'held', reason: 'third_party_additions' }]);
    expect(version(f, 'plain')).toBe('1.0.0');
    const hold = lines(f, 'plain').filter((line) => line.action === 'hold');
    expect(hold).toHaveLength(1);
    expect(hold[0]!.actor).toBe('system:plugin-updates');
    expect(hold[0]!.detail).toMatch(/^held \(third_party_additions\) 1\.1\.0: /);
    expect(hold[0]!.detail).toContain(`Approved by site file /run/catalog.json: ${BY}`);
    expect(notices).toEqual([
        expect.objectContaining({
            trigger: 'plugin_update_held',
            title: 'Reports 1.1.0 needs an admin',
            words: expect.objectContaining({
                message: {
                    key: 'notifications:app.plugin.updateHeld.message',
                    values: {
                        plugin: 'Reports',
                        version: '1.1.0',
                        reason: { key: 'notifications:app.plugin.updateHeld.reason.third_party_additions', values: {} },
                    },
                },
            }),
        }),
    ]);
    expect(await approvalOf(admin, 'plain')).toEqual({
        source: 'site',
        approvedBy: BY,
        state: 'held',
        reason: 'third_party_additions',
    });

    // The next ticks: no second hold line, no second notice.
    expect(await run(f)).toEqual([]);
    expect(await run(f)).toEqual([]);
    expect(lines(f, 'plain').filter((line) => line.action === 'hold')).toHaveLength(1);
    expect(notices).toHaveLength(1);
});

it('installs our plugin’s additions when the approval lists every one, and holds it when one is missing', async () => {
    const { f, admin, notices, base } = await installed();
    const next = {
        ...base.ours,
        version: '1.1.0',
        permissions: ['person:read'],
        service: { ...base.ours.service, image: OURS('b') },
    };
    offer(f, next);
    approve(f, 'ours', [{ image: OURS('b') }]);
    expect(await run(f)).toEqual([{ id: 'ours', outcome: 'held', reason: 'not_acknowledged' }]);
    expect(version(f, 'ours')).toBe('1.0.0');
    expect(await approvalOf(admin, 'ours')).toEqual({
        source: 'site',
        approvedBy: BY,
        state: 'held',
        reason: 'not_acknowledged',
        missing: ['permission:person:read'],
    });
    expect(notices[0]!.message).toContain('it adds what the approval doesn’t list: permission:person:read.');

    // A new approval that lists it (another fingerprint): installed, with the addition in the audit.
    approve(f, 'ours', [{ image: OURS('b'), acknowledged: ['permission:person:read'] }]);
    expect(await run(f)).toEqual([{ id: 'ours', outcome: 'installed' }]);
    expect(version(f, 'ours')).toBe('1.1.0');
    expect(f.platform.plugins.get('ours')!.permissions).toEqual(['person:read']);
    expect(lines(f, 'ours').findLast((line) => line.action === 'update')!.detail).toContain(
        'acknowledged permission:person:read (',
    );
});

it('holds an approval whose digest isn’t the catalog’s, and never replays an older version’s approval', async () => {
    const { f, notices, base } = await installed();
    const v11 = { ...base.plain, version: '1.1.0', service: { ...base.plain.service, image: THEIRS('c') } };
    offer(f, v11);
    // The right version, another digest: held.
    approve(f, 'plain', [{ image: THEIRS('d') }]);
    expect(await run(f)).toEqual([{ id: 'plain', outcome: 'held', reason: 'image_mismatch' }]);
    expect(version(f, 'plain')).toBe('1.0.0');

    // An approval for another version than the catalog's: nothing happens, nothing is said.
    approve(f, 'plain', [{ version: '1.0.5', image: THEIRS('c') }]);
    expect(await run(f)).toEqual([]);
    expect(version(f, 'plain')).toBe('1.0.0');

    // Installed 1.1.0 by its approval; the catalog then offers 1.0.0 again with its old approval.
    approve(f, 'plain', [{ image: THEIRS('c') }, { version: '1.0.0', image: IMAGE('plain') }]);
    expect(await run(f)).toEqual([{ id: 'plain', outcome: 'installed' }]);
    expect(version(f, 'plain')).toBe('1.1.0');
    offer(f, base.plain);
    expect(await run(f)).toEqual([{ id: 'plain', outcome: 'held', reason: 'not_newer' }]);
    expect(version(f, 'plain')).toBe('1.1.0');
    expect(notices.map((notice) => notice.trigger)).toEqual([
        'plugin_update_held',
        'plugin_update_installed',
        'plugin_update_held',
    ]);
});

it('holds an approved update the runtime refuses, once, and leaves the plugin as it was', async () => {
    const { f, notices, base } = await installed();
    // An image the runtime's allow list refuses.
    const refused = `ghcr.io/erden-sh-other/plain${digest('c')}`;
    offer(f, { ...base.plain, version: '1.1.0', service: { ...base.plain.service, image: refused } });
    approve(f, 'plain', [{ image: refused }]);
    expect(await run(f)).toEqual([{ id: 'plain', outcome: 'held', reason: 'refused' }]);
    expect(version(f, 'plain')).toBe('1.0.0');
    expect(notices[0]!.message).toContain('installing it failed: ');
    expect(await run(f)).toEqual([]);
    expect(notices).toHaveLength(1);
});

it('tells a hold once whatever the version label, even one with a space', async () => {
    const { f, notices, base } = await installed();
    offer(f, { ...base.plain, version: '1.1.0 beta', service: { ...base.plain.service, image: THEIRS('c') } });
    approve(f, 'plain', [{ version: '1.1.0 beta', image: THEIRS('c') }]);
    expect(await run(f)).toEqual([{ id: 'plain', outcome: 'held', reason: 'not_newer' }]);
    expect(await run(f)).toEqual([]);
    expect(lines(f, 'plain').filter((line) => line.action === 'hold')).toHaveLength(1);
    expect(notices).toHaveLength(1);
});

it('never deletes a setting saved while an approved update provisions; the next check holds it', async () => {
    const f = await world();
    const admin = await f.as('alice');
    const withOld = { ...manifest('plain'), config: { OLD: { description: 'Old' } } };
    offer(f, withOld);
    expect((await admin('/plugins/plain/install', 'POST', {})).status).toBe(200);
    // OLD is unset, so the update that drops it deletes nothing: approved.
    offer(f, { ...manifest('plain'), version: '1.1.0', service: { ...withOld.service, image: THEIRS('c') } });
    approve(f, 'plain', [{ image: THEIRS('c') }]);
    expect(f.platform.plugins.approvedUpdate('plain')!.decision).toEqual({ install: true });
    // An admin saves OLD while the new service is provisioned.
    const plugins = f.platform.plugins as unknown as { provision: (...args: unknown[]) => Promise<unknown> };
    const provision = plugins.provision.bind(plugins);
    let saved = false;
    plugins.provision = async (...args: unknown[]) => {
        if (!saved) {
            saved = true;
            expect((await admin('/plugins/plain/config', 'PUT', { config: { OLD: 'keep me' } })).status).toBe(200);
        }
        return provision(...args);
    };
    expect(await run(f)).toEqual([]);
    expect(version(f, 'plain')).toBe('1.0.0');
    expect(f.platform.plugins.get('plain')!.config).toEqual({ OLD: 'keep me' });
    // The next check sees the deletion and holds it for an admin.
    expect(await run(f)).toEqual([{ id: 'plain', outcome: 'held', reason: 'removes_settings' }]);
    expect(f.platform.plugins.get('plain')!.config).toEqual({ OLD: 'keep me' });
});

it('never undoes a newer update another runtime committed after the approval was checked', async () => {
    const { f, admin, base } = await installed();
    const v11 = { ...base.plain, version: '1.1.0', service: { ...base.plain.service, image: THEIRS('c') } };
    const v12 = { ...base.plain, version: '1.2.0', service: { ...base.plain.service, image: THEIRS('d') } };
    offer(f, v11);
    approve(f, 'plain', [{ image: THEIRS('c') }]);
    const plugins = f.platform.plugins as unknown as {
        updateFromCatalog: (...args: unknown[]) => Promise<unknown>;
    };
    const update = plugins.updateFromCatalog.bind(plugins);
    let raced = false;
    plugins.updateFromCatalog = async (...args: unknown[]) => {
        if (!raced) {
            raced = true;
            // Another runtime: an admin's update to 1.2.0 lands, and this one's catalog still offers 1.1.0.
            offer(f, v12);
            expect((await admin('/plugins/plain/update', 'POST', {})).status).toBe(200);
            offer(f, v11);
        }
        return update(...args);
    };
    expect(await run(f)).toEqual([]);
    expect(version(f, 'plain')).toBe('1.2.0');
    // Checked again over 1.2.0: the 1.1.0 approval is old now.
    expect(await run(f)).toEqual([{ id: 'plain', outcome: 'held', reason: 'not_newer' }]);
    expect(version(f, 'plain')).toBe('1.2.0');
});

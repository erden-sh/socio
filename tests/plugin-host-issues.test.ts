import { afterEach, describe, expect, it } from 'vitest';

import {
    pluginUpdateAck,
    pluginUpdateAdditionLabel,
    pluginUpdateDiff,
    type PluginUpdateReview,
} from '@socio/shared/plugins/plugin-update';
import type { PluginManifest } from '@socio/shared/plugins/plugins';

import { parseManifest } from '../src/server/plugins/catalog.js';
import { hostIssuesAllow } from '../src/server/plugins/host-access.js';

import { cleanup, manifest, world } from './helpers/plugin-world.js';

// A service plugin uses its host workspace's issues board as itself
// (`hostAccess.issues`): its own identity and proof over the internal
// address, its own actor as the author, each route held to its level.

afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

type World = Awaited<ReturnType<typeof world>>;

const board = (id: string, name: string, level?: string) => ({
    ...manifest(id),
    name,
    ...(level ? { hostAccess: { issues: level } } : {}),
});

const PLUGINS = [
    board('boardread', 'Board reader', 'read'),
    board('boardwrite', 'Board writer', 'write'),
    board('boardtriage', 'Factory', 'triage'),
];

/** A plugin's own call on the board, from its network (`app:4310`, not the public host). */
const caller =
    (f: World, id: string, options: { proof?: string; headers?: Record<string, string> } = {}) =>
    async (path: string, method = 'GET', body?: unknown) => {
        const response = await f.http.request(`http://company-brain-app:4310/api${path}`, {
            method,
            headers: {
                authorization: `Bearer ${f.delivered(id)}`,
                'x-cb-plugin-proof': options.proof ?? f.proof(id),
                ...(body === undefined ? {} : { 'content-type': 'application/json' }),
                ...options.headers,
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await response.text();
        // oxlint-disable-next-line typescript/no-explicit-any -- the board's answers, of several shapes, read field by field
        return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, any> };
    };

async function setup() {
    const f = await world({}, PLUGINS);
    const admin = await f.as('alice');
    for (const id of ['boardread', 'boardwrite', 'boardtriage', 'plain']) {
        expect((await admin(`/plugins/${id}/install`, 'POST', {})).status).toBe(200);
    }
    // Two issues a person filed, the first one open.
    const first = await admin('/issues', 'POST', { title: 'Dark mode', body: 'Please.', status: 'open' });
    expect(first.status).toBe(201);
    expect((await admin('/issues', 'POST', { title: 'Faster search', body: 'Yes.' })).status).toBe(201);
    return { f, admin };
}

describe('the manifest', () => {
    it('takes hostAccess.issues read, write or triage, and nothing else', () => {
        for (const level of ['read', 'write', 'triage']) {
            expect(parseManifest(board('x', 'X', level), 'catalog').hostAccess).toEqual({ issues: level });
        }
        expect(parseManifest(manifest('x'), 'catalog').hostAccess).toBeUndefined();
        expect(parseManifest({ ...manifest('x'), hostAccess: {} }, 'catalog').hostAccess).toBeUndefined();
        expect(() => parseManifest(board('x', 'X', 'admin'), 'catalog')).toThrow(/hostAccess.issues must be one of/);
        expect(() => parseManifest({ ...manifest('x'), hostAccess: { pages: 'read' } }, 'catalog')).toThrow(
            /hostAccess field pages is not allowed/,
        );
        expect(() => parseManifest({ ...manifest('x'), hostAccess: 'read' }, 'catalog')).toThrow(
            /hostAccess must be an object/,
        );
    });

    it('lists each level’s routes, each adding to the one before', () => {
        const cases: Array<[string, string, string | undefined]> = [
            ['GET', '/api/issues', 'read'],
            ['GET', '/api/issues/12', 'read'],
            ['GET', '/api/issues/CB-12', 'read'],
            ['POST', '/api/issues', 'write'],
            ['POST', '/api/issues/12/comments', 'write'],
            ['PATCH', '/api/issues/12/comments/c1', 'write'],
            ['PATCH', '/api/issues/12', 'write'],
            ['GET', '/api/issues/assignees', 'triage'],
        ];
        const ranks = ['read', 'write', 'triage'] as const;
        for (const [method, path, lowest] of cases) {
            for (const level of ranks) {
                expect(hostIssuesAllow(level, method, path), `${level} ${method} ${path}`).toBe(
                    ranks.indexOf(level) >= ranks.indexOf(lowest as (typeof ranks)[number]),
                );
            }
        }
        // Never, at any level.
        for (const [method, path] of [
            ['DELETE', '/api/issues/12'],
            ['POST', '/api/issues/import'],
            ['GET', '/api/issues/export.md'],
            ['GET', '/api/issues/search'],
            ['GET', '/api/issues/subscriptions'],
            ['POST', '/api/issues/12/vote'],
            ['POST', '/api/issues/12/blocked-by'],
            ['PUT', '/api/issues/12/links/13'],
            ['POST', '/api/issues/12/triage/apply'],
            ['POST', '/api/issues/12/attachments'],
            ['DELETE', '/api/issues/12/comments/c1'],
        ]) {
            expect(hostIssuesAllow('triage', method!, path!), `${method} ${path}`).toBe(false);
        }
        expect(hostIssuesAllow(undefined, 'GET', '/api/issues')).toBe(false);
    });
});

describe('the board, as the plugin itself', () => {
    it('read: lists a page and reads an issue, and refuses writes', async () => {
        const { f } = await setup();
        const call = caller(f, 'boardread');
        const all = await call('/issues');
        expect(all.status).toBe(200);
        expect(all.body.issues).toHaveLength(2);
        expect(all.body.total).toBeUndefined();
        const page = await call('/issues?sort=newest&limit=1');
        expect(page.status).toBe(200);
        expect(page.body.issues.map((issue: { title: string }) => issue.title)).toEqual(['Faster search']);
        expect(page.body).toMatchObject({ total: 2, offset: 0, next: 1 });
        const second = await call('/issues?sort=newest&limit=1&offset=1');
        expect(second.body.issues.map((issue: { title: string }) => issue.title)).toEqual(['Dark mode']);
        expect(second.body.next).toBeNull();
        expect((await call('/issues?limit=0')).status).toBe(400);
        expect((await call('/issues?sort=random')).status).toBe(400);
        const read = await call('/issues/CB-1');
        expect(read.status).toBe(200);
        expect(read.body.issue.title).toBe('Dark mode');
        const filed = await call('/issues', 'POST', { title: 'From the plugin', body: 'x' });
        expect(filed).toMatchObject({
            status: 403,
            body: { code: 'plugins.host_access_level', params: { needed: 'write', level: 'read' } },
        });
        expect((await call('/issues/1/comments', 'POST', { body: 'Hello' })).body.code).toBe(
            'plugins.host_access_level',
        );
        expect((await call('/issues/search?q=dark')).body.code).toBe('plugins.host_access_route');
        expect((await call('/issues/export.md')).body.code).toBe('plugins.host_access_route');
    });

    it('write: files into triage and comments as its own actor, as a member may', async () => {
        const { f, admin } = await setup();
        const call = caller(f, 'boardwrite');
        const filed = await call('/issues', 'POST', {
            title: 'Nightly build failed',
            body: 'See the log.',
            kind: 'chore',
        });
        expect(filed.status).toBe(201);
        expect(filed.body.issue).toMatchObject({ status: 'triage', reporterId: 'svc_plugin_boardwrite' });
        expect(filed.body.users.svc_plugin_boardwrite).toBe('Board writer');
        const number = filed.body.issue.number as number;
        const comment = await call(`/issues/${number}/comments`, 'POST', { body: 'It passed again.' });
        expect(comment.status).toBe(201);
        expect(comment.body.authorId).toBe('svc_plugin_boardwrite');
        // Its own comment, edited; its own issue's title while in triage.
        expect((await call(`/issues/${number}/comments/${comment.body.id}`, 'PATCH', { body: 'Passed.' })).status).toBe(
            200,
        );
        expect((await call(`/issues/${number}`, 'PATCH', { title: 'Nightly build failed once' })).status).toBe(200);
        // A member's limits: no other status, no triage fields, no one else's issue.
        expect((await call('/issues', 'POST', { title: 'Straight to todo', status: 'open' })).body.code).toBe(
            'issues.triage_first',
        );
        expect((await call(`/issues/${number}`, 'PATCH', { status: 'done' })).body.code).toBe('issues.admin_only');
        expect((await call('/issues/1', 'PATCH', { title: 'Not mine' })).status).toBe(403);
        expect((await call('/issues/assignees')).body).toMatchObject({
            code: 'plugins.host_access_level',
            params: { needed: 'triage', level: 'write' },
        });
        // A person sees the plugin as the author.
        const seen = await admin(`/issues/${number}`);
        expect(seen.body.issue).toMatchObject({ reporterId: 'svc_plugin_boardwrite' });
        expect((seen.body.users as Record<string, string>).svc_plugin_boardwrite).toBe('Board writer');
        // Each write is a workspace audit line, as the plugin's actor.
        const audit = f.workspace.db
            .prepare(
                `SELECT actor, action, targetId, detail FROM workspace_audit WHERE targetKind='plugin' AND actor=?`,
            )
            .all('svc_plugin_boardwrite') as Array<{ action: string; targetId: string; detail: string }>;
        expect(audit.map((line) => line.action)).toEqual(['create', 'create', 'update', 'update']);
        expect(audit.every((line) => line.targetId === 'boardwrite')).toBe(true);
        expect(audit[0]!.detail).toContain(
            'POST /api/issues on the issues board as the plugin (hostAccess.issues write)',
        );
    });

    it('triage: changes status and assignment, never deletes or votes', async () => {
        const { f } = await setup();
        const call = caller(f, 'boardtriage');
        const moved = await call('/issues/2', 'PATCH', { status: 'done', priority: 'high' });
        expect(moved.status).toBe(200);
        expect(moved.body.issue).toMatchObject({ status: 'done', priority: 'high' });
        expect(
            (moved.body.events as Array<{ actorId: string }>).some(
                (event) => event.actorId === 'svc_plugin_boardtriage',
            ),
        ).toBe(true);
        const assignees = await call('/issues/assignees');
        expect(assignees.status).toBe(200);
        expect((await call('/issues/2', 'PATCH', { assigneeId: 'bob' })).body.issue.assigneeId).toBe('bob');
        expect((await call('/issues', 'POST', { title: 'Already planned', status: 'open' })).status).toBe(201);
        // Components follow the stored role and options: a person's to set, at every level.
        expect(await call('/issues/2', 'PATCH', { components: [] })).toMatchObject({
            status: 403,
            body: { code: 'issues.plugin_components' },
        });
        expect((await call('/issues', 'POST', { title: 'Tagged one', components: ['plugins:*'] })).body.code).toBe(
            'issues.plugin_components',
        );
        expect(
            (await caller(f, 'boardwrite')('/issues', 'POST', { title: 'Tagged two', components: ['plugins:*'] })).body
                .code,
        ).toBe('issues.plugin_components');
        // A run is a person's: never linked from a plugin's filing, admin rights or not.
        expect((await call('/issues', 'POST', { title: 'From a run', runId: 'run-1' })).body.code).toBe(
            'issues.run_not_found',
        );
        expect((await call('/issues/2', 'DELETE')).body.code).toBe('plugins.host_access_route');
        expect((await call('/issues/2/vote', 'POST', {})).body.code).toBe('plugins.host_access_route');
        expect((await call('/issues/import', 'POST', { markdown: '# x' })).body.code).toBe('plugins.host_access_route');
        // The actor's row stays a member: the level's rights are the request's.
        const row = f.workspace.db.prepare('SELECT role FROM users WHERE id=?').get('svc_plugin_boardtriage') as {
            role: string;
        };
        expect(row.role).toBe('member');
    });

    it('refuses a plugin whose manifest declares no hostAccess', async () => {
        const { f } = await setup();
        const listed = await caller(f, 'plain')('/issues');
        expect(listed).toMatchObject({ status: 403, body: { code: 'plugins.host_access_undeclared' } });
        expect(f.workspace.db.prepare("SELECT 1 FROM service_accounts WHERE pluginId='plain'").get()).toBeUndefined();
    });

    it('refuses a wrong proof, another plugin’s proof, a person’s x-cb-obo and a non-JSON write', async () => {
        const { f } = await setup();
        expect(await caller(f, 'boardread', { proof: 'not-the-proof' })('/issues')).toMatchObject({
            status: 401,
            body: { code: 'plugins.identity_refused' },
        });
        expect((await caller(f, 'boardread', { proof: f.proof('boardtriage') })('/issues')).status).toBe(401);
        expect(
            await caller(f, 'boardtriage', { headers: { 'x-cb-obo': 'cbob_v2.something' } })('/issues'),
        ).toMatchObject({ status: 400, body: { code: 'plugins.host_obo_refused' } });
        const response = await f.http.request('http://company-brain-app:4310/api/issues', {
            method: 'POST',
            headers: {
                authorization: `Bearer ${f.delivered('boardwrite')}`,
                'x-cb-plugin-proof': f.proof('boardwrite'),
                'content-type': 'text/plain',
            },
            body: '{"title":"Hello there"}',
        });
        expect(response.status).toBe(415);
        // No proof at all, on the public host: never a session's way in either.
        const bare = await f.http.request('http://company-brain-app:4310/api/issues', {
            headers: { authorization: `Bearer ${f.delivered('boardread')}` },
        });
        expect(bare.status).toBe(401);
    });

    it('refuses a disabled plugin, and keeps a removed one’s actor as the author, unable to act', async () => {
        const { f, admin } = await setup();
        const call = caller(f, 'boardwrite');
        const filed = await call('/issues', 'POST', { title: 'From the writer', body: 'x' });
        expect(filed.status).toBe(201);
        const identity = f.delivered('boardwrite');
        expect((await admin('/plugins/boardwrite/disable', 'POST')).status).toBe(200);
        expect((await call('/issues')).body.code).toBe('plugins.identity_refused');
        expect((await admin('/plugins/boardwrite/enable', 'POST')).status).toBe(200);
        expect((await caller(f, 'boardwrite')('/issues')).status).toBe(200);
        expect((await admin('/plugins/boardwrite', 'DELETE')).status).toBe(200);
        const after = await f.http.request('http://company-brain-app:4310/api/issues', {
            headers: { authorization: `Bearer ${identity}`, 'x-cb-plugin-proof': f.proof('boardwrite') },
        });
        expect(after.status).toBe(401);
        const actor = f.workspace.db
            .prepare("SELECT userId, disabledAt FROM service_accounts WHERE pluginId='boardwrite'")
            .get() as { userId: string; disabledAt: number | null };
        expect(actor.userId).toBe('svc_plugin_boardwrite');
        expect(actor.disabledAt).not.toBeNull();
        const seen = await admin(`/issues/${filed.body.issue.number}`);
        expect((seen.body.users as Record<string, string>).svc_plugin_boardwrite).toBe('Board writer');
        // Installed again: the same actor, live again.
        expect((await admin('/plugins/boardwrite/install', 'POST', {})).status).toBe(200);
        expect(
            f.workspace.db.prepare("SELECT disabledAt FROM service_accounts WHERE pluginId='boardwrite'").get(),
        ).toEqual({ disabledAt: null });
        expect((await caller(f, 'boardwrite')(`/issues/${filed.body.issue.number}`)).status).toBe(200);
    });

    it('keeps plugin actors off the admins’ service accounts, where no key can be made for one', async () => {
        const { admin } = await setup();
        const accounts = await admin('/service-accounts');
        expect(accounts.status).toBe(200);
        expect((accounts.body as unknown as Array<{ id: string }>).map((row) => row.id)).not.toContain(
            'svc_plugin_boardtriage',
        );
        const key = await admin('/service-accounts/svc_plugin_boardtriage/keys', 'POST', {
            name: 'sneaky',
            scopes: ['issues:write'],
            days: 30,
        });
        expect(key.status).toBe(404);
    });

    it('shows the level on the install page and the installed plugin', async () => {
        const { admin } = await setup();
        const list = (await admin('/plugins')).body as {
            catalog: Array<{ id: string; hostAccess?: unknown }>;
            installed: Array<{ id: string; hostAccess?: unknown }>;
        };
        expect(list.catalog.find((row) => row.id === 'boardtriage')?.hostAccess).toEqual({ issues: 'triage' });
        expect(list.catalog.find((row) => row.id === 'plain')?.hostAccess).toBeUndefined();
        expect(list.installed.find((row) => row.id === 'boardread')?.hostAccess).toEqual({ issues: 'read' });
    });
});

describe('an update', () => {
    const at = (level?: string) => parseManifest(board('plain', 'Reports', level), 'catalog') as PluginManifest;

    it('adds a new or raised level, and nothing for a lower or the same one', () => {
        const keys = (from?: string, to?: string) =>
            pluginUpdateDiff(at(from), at(to), {}).additions.map((addition) => addition.key);
        expect(keys(undefined, 'read')).toEqual(['host-access:issues:read']);
        expect(keys('read', 'triage')).toEqual(['host-access:issues:triage']);
        expect(keys('write', 'write')).toEqual([]);
        expect(keys('triage', 'read')).toEqual([]);
        expect(keys('read', undefined)).toEqual([]);
        const [raised] = pluginUpdateDiff(at('read'), at('triage'), {}).additions;
        expect(raised).toMatchObject({ kind: 'host-issues', level: 'triage', from: 'read' });
        expect(pluginUpdateAdditionLabel(raised!)).toContain('from read to triage');
    });

    it('needs the admin’s acknowledgment before it widens the plugin’s board access', async () => {
        const f = await world();
        const admin = await f.as('alice');
        expect((await admin('/plugins/plain/install', 'POST', {})).status).toBe(200);
        expect((await caller(f, 'plain')('/issues')).body.code).toBe('plugins.host_access_undeclared');
        (f.platform.plugins as unknown as { catalog: Map<string, unknown> }).catalog.set('plain', {
            ...at('write'),
            version: '1.1.0',
        });
        const listed = (await admin('/plugins')).body as {
            installed: Array<{ id: string; update?: PluginUpdateReview }>;
        };
        const review = listed.installed.find((row) => row.id === 'plain')!.update!;
        expect(review.additions.map((addition) => addition.key)).toEqual(['host-access:issues:write']);
        const refused = await admin('/plugins/plain/update', 'POST', {});
        expect(refused.status).toBe(409);
        expect(refused.body.code).toBe('plugins.update_unacknowledged');
        expect((await caller(f, 'plain')('/issues')).body.code).toBe('plugins.host_access_undeclared');
        expect((await admin('/plugins/plain/update', 'POST', { acknowledged: pluginUpdateAck(review) })).status).toBe(
            200,
        );
        // Adopted: its actor is made, under the manifest's name, and it may file.
        const filed = await caller(f, 'plain')('/issues', 'POST', { title: 'After the update', body: 'x' });
        expect(filed.status).toBe(201);
        expect(filed.body.issue.reporterId).toBe('svc_plugin_plain');
        expect(filed.body.users.svc_plugin_plain).toBe('Reports');
        const audit = f.workspace.db
            .prepare(
                `SELECT detail FROM workspace_audit WHERE targetKind='plugin' AND action='update' AND actor='alice'`,
            )
            .get() as { detail: string };
        expect(audit.detail).toContain('host-access:issues:write');
    });
});

import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';

import { egressCredentialKey, verifyEgressCredential } from '@socio/foundation/actors/keys';
import type { AppEnv } from '@socio/foundation/http/app-env';

import { parseStartRequest } from '../deployment/computers/coding-sandbox.mjs';
import { sandboxProxyCredential } from '../src/server/coding/egress.js';
import { codingConfigFromEnv } from '../src/server/coding/sessions.js';
import {
    normalTunnels,
    profileKeyOf,
    subscriptionModel,
    TOKENS_NOT_TRACKED,
    tunnelsFit,
} from '../src/server/coding/subscription.js';

import { EGRESS_SECRET, REPO, codingWorld, eventually, type CodingWorldOptions } from './support/coding-fixture.js';

// Socio's side of subscription sandboxes (dark): Claude Code on the
// person's own Claude subscription. Off by default; a session names the
// person's profile volume by an opaque key, signs their network (closed by
// default) into its proxy credential, and its `cbgw_` reaches the Git
// gateway only, never the model gateway.

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

async function setup(options: CodingWorldOptions = {}) {
    const world = await codingWorld(options);
    cleanup.push(() => world.close());
    for (const turns of [world.turns]) {
        vi.spyOn(turns, 'turnOutcome').mockResolvedValue({ text: 'Noted.' } as never);
    }
    return world;
}

it('derives a 64-hex profile key per person, never their id', () => {
    const key = profileKeyOf('secret', 'seed-alice', 'default');
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(profileKeyOf('secret', 'seed-alice', 'default')).toBe(key);
    expect(profileKeyOf('secret', 'seed-bob', 'default')).not.toBe(key);
    expect(profileKeyOf('other', 'seed-alice', 'default')).not.toBe(key);
    expect(key).not.toContain('alice');
});

it('reads the subscription model key and the off-by-default setting', () => {
    expect(subscriptionModel(undefined)).toBeUndefined();
    expect(subscriptionModel('shared:orion')).toBeUndefined();
    expect(subscriptionModel('subscription:claude')).toBe('default');
    expect(subscriptionModel('subscription:claude:opus')).toBe('opus');
    expect(subscriptionModel('subscription:claude:gpt')).toBe('');
    expect(codingConfigFromEnv({}, {}).subscription).toBe(false);
    expect(codingConfigFromEnv({ CODING_CLAUDE_SUBSCRIPTION: 'yes' }, {}).subscription).toBe(false);
    expect(codingConfigFromEnv({ CODING_CLAUDE_SUBSCRIPTION: 'on' }, {}).subscription).toBe(true);
});

it('keeps network patterns the proxy takes, and refuses the rest', () => {
    expect(normalTunnels('')).toBe('');
    expect(normalTunnels(' Example.com, *.npmjs.org example.com ')).toBe('example.com *.npmjs.org');
    expect(normalTunnels('example.com *')).toBe('*');
    expect(() => normalTunnels('10.0.0.1')).toThrow(/Not a host name/);
    expect(() => normalTunnels('*.')).toThrow(/Not a host name/);
    expect(() => normalTunnels('a*.example.com')).toThrow(/Not a host name/);
    expect(() => normalTunnels(Array.from({ length: 51 }, (_, i) => `h${i}.example.com`).join(' '))).toThrow(
        /at most 50/,
    );
});

it('signs tunnels into the credential only when given', () => {
    const key = egressCredentialKey(EGRESS_SECRET);
    const claims = { sessionId: 'sess-1', subnet: '10.0.0.0/28', allow: [], expiresAt: Date.now() + 60_000 };
    const plain = sandboxProxyCredential(EGRESS_SECRET, claims);
    expect(verifyEgressCredential(key, plain.user, plain.password)?.tunnels).toBeUndefined();
    const closed = sandboxProxyCredential(EGRESS_SECRET, { ...claims, tunnels: [] });
    expect(verifyEgressCredential(key, closed.user, closed.password)?.tunnels).toEqual([]);
});

it('refuses a subscription session while the setting is off, before any card', async () => {
    const world = await setup();
    const answer = await world.tool('coding_start')({
        repository: REPO,
        task: 'Fix it',
        model: 'subscription:claude',
    });
    expect(answer).toMatchObject({ status: 'refused', error: expect.stringContaining('CODING_CLAUDE_SUBSCRIPTION') });
    expect(world.supervisor.requests.filter((request) => request.method !== 'GET')).toEqual([]);
});

it('refuses other agents and unknown models on a subscription', async () => {
    const world = await setup({ subscription: true });
    expect(
        await world.tool('coding_start')({
            repository: REPO,
            task: 'Fix it',
            model: 'subscription:claude',
            harness: 'codex',
        }),
    ).toMatchObject({ status: 'refused', error: expect.stringContaining('Only Claude Code') });
    expect(
        await world.tool('coding_start')({ repository: REPO, task: 'Fix it', model: 'subscription:claude:gpt' }),
    ).toMatchObject({ status: 'refused' });
});

it('starts Claude Code on the subscription: profile key, signed network, a Git-only token', async () => {
    const world = await setup({ subscription: true });
    // An admin opens two hosts for Alice; Bob stays closed.
    const network = await world.service.subscriptionNetwork.save(
        'alice',
        { tunnels: 'example.com *.example.org' },
        'admin',
    );
    expect(network).toMatchObject({ tunnels: ['example.com', '*.example.org'], saved: true });
    await expect(world.service.subscriptionNetwork.save('alice', { tunnels: '*.' }, 'admin')).rejects.toThrow();

    const { asked, approval, session } = await world.started({ model: 'subscription:claude:sonnet' });
    expect(asked).toMatchObject({ status: 'pending_approval' });
    expect(session).toMatchObject({ subscription: true, harness: 'claude-code', model: 'sonnet' });
    await eventually(() => world.service.sessions.get(session!.id)!.state === 'ready');

    const create = world.supervisor.requests.find(
        (request) => request.method === 'POST' && request.path === '/sandboxes',
    );
    const profileKey = (create!.body as { profileKey?: string }).profileKey;
    expect(profileKey).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(create!.body)).not.toContain('alice');
    // The proxy credential carries Alice's network.
    const sandbox = world.supervisor.sandboxes.get(session!.id)!;
    expect(sandbox.profileKey).toBe(profileKey);
    expect(sandbox.proxy?.tunnels).toEqual(['example.com', '*.example.org']);

    // The approval card and the views show tokens as not tracked.
    const view = await world.platform.approvals.get(approval, 'alice');
    expect(view.card).toMatchObject({ budgetTokens: null, harness: { route: 'subscription' } });
    expect(view.details?.join(' ')).toContain('Budget: not tracked');
    expect(world.service.view(world.service.sessions.get(session!.id)!).tokens).toBeNull();
    expect(await world.tool('coding_status')({})).toMatchObject({ tokens: TOKENS_NOT_TRACKED });
});

it('gives the session a live `cbgw_` that works for Git and is refused by the model gateway', async () => {
    const world = await setup({ subscription: true, waitMs: 50 });
    const { session } = await world.started({ model: 'subscription:claude:sonnet' });
    await eventually(() => world.service.sessions.get(session!.id)!.state === 'ready');
    let token: string | undefined;
    let run: { runId: string; params: Record<string, unknown> } | undefined;
    world.supervisor.behavior.onPrompt = (exec, written) => {
        token = written;
        run = exec;
    };
    // The run outlives the turn: its credential stays live while we try it.
    expect(await world.tool('coding_prompt')({ message: 'Fix the test' })).toMatchObject({ status: 'working' });
    expect(run!.params).toMatchObject({ harness: 'claude-code', model: 'sonnet' });
    expect(token).toMatch(/^cbgw_/);
    expect(world.platform.actors.credentials.holders.live('prompt-run', run!.runId)).toBe(true);
    const grant = world.platform.actors.grants.get(world.service.sessions.get(session!.id)!.grantId!)!;
    expect(grant.audiences).toEqual(['gateway:git']);
    expect(grant.scopes).toEqual(['git:read', 'git:push', 'git:pr']);
    expect(grant.resources).not.toHaveProperty('model');
    const check = (audience: 'gateway:git' | 'gateway:model', scope: 'git:read' | 'model:invoke') =>
        world.platform.actors.check(
            token,
            {
                kind: 'cbgw',
                audience,
                scope,
                ...(audience === 'gateway:git' ? { resource: { kind: 'repository', id: REPO.toLowerCase() } } : {}),
                correlationId: 'test',
            },
            (credential) => credential.contextId === session!.id,
        );
    // As the Git gateway checks it: allowed.
    expect(await check('gateway:git', 'git:read')).toMatchObject({ ok: true });
    // As the model gateway checks it: not its audience.
    expect(await check('gateway:model', 'model:invoke')).toEqual({
        ok: false,
        status: 401,
        reason: 'audience_mismatch',
    });
    const call = await world.modelCall(session!.id, token, 'sonnet');
    expect(call.status).toBe(401);
    expect(await call.json()).toMatchObject({ error: { type: 'authentication_error' } });
    world.supervisor.finish(run!.runId);
});

/** The coding routes as an admin (olga) reaches them. */
function adminRoutes(world: Awaited<ReturnType<typeof setup>>) {
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
        c.set('user', { id: 'olga', name: 'Test', role: 'admin' } as never);
        await next();
    });
    app.route('/gateway', world.routes());
    return (method: 'GET' | 'PUT', path: string, body?: unknown) =>
        app.request(`/gateway${path}`, {
            method,
            ...(body === undefined
                ? {}
                : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        });
}

it('keeps both network endpoints dark while the setting is off', async () => {
    const world = await setup();
    const call = adminRoutes(world);
    for (const answer of [
        await call('GET', '/subscription-network/alice'),
        await call('PUT', '/subscription-network/alice', { tunnels: '*' }),
    ]) {
        expect(answer.status).toBe(404);
        expect(await answer.json()).toMatchObject({ code: 'coding.subscription_off' });
    }
    // Nothing was saved.
    expect(world.service.subscriptionNetwork.view('alice')).toMatchObject({ tunnels: [], saved: false });
});

it('answers the network endpoints with the setting on', async () => {
    const world = await setup({ subscription: true });
    const call = adminRoutes(world);
    const saved = await call('PUT', '/subscription-network/alice', { tunnels: 'example.com' });
    expect(saved.status).toBe(200);
    expect(await (await call('GET', '/subscription-network/alice')).json()).toMatchObject({ tunnels: ['example.com'] });
    const wrong = await call('PUT', '/subscription-network/alice', { tunnels: '10.0.0.1' });
    expect(wrong.status).toBe(400);
});

it('refuses a network that wouldn’t fit the credential, at the exact boundary', async () => {
    const world = await setup({ subscription: true });
    const allow = world.service.settings.allowList();
    // Grow a list one host at a time until one more host stops fitting.
    const hosts: string[] = [];
    for (let i = 0; tunnelsFit([...hosts, `h${i}.${'a'.repeat(60)}.example.com`], allow); i++) {
        hosts.push(`h${i}.${'a'.repeat(60)}.example.com`);
    }
    expect(hosts.length).toBeGreaterThan(10);
    const longest = hosts.join(' ');
    const next = `h${hosts.length}.${'a'.repeat(60)}.example.com`;
    expect(hosts.length).toBeLessThan(50);
    await expect(
        world.service.subscriptionNetwork.save('alice', { tunnels: `${longest} ${next}` }, 'olga'),
    ).rejects.toThrow(/don’t fit/);
    await world.service.subscriptionNetwork.save('alice', { tunnels: longest }, 'olga');
    // The longest accepted list round-trips through the real supervisor's
    // and proxy's parsers in a started session.
    const { session } = await world.started({ model: 'subscription:claude' });
    await eventually(() => world.service.sessions.get(session!.id)!.state === 'ready');
    expect(world.supervisor.refusals).toEqual([]);
    expect(world.supervisor.sandboxes.get(session!.id)!.proxy?.tunnels).toEqual(hosts);
    // And a list just over the limit, signed directly, is what they refuse.
    const key = egressCredentialKey(EGRESS_SECRET);
    const big = sandboxProxyCredential(EGRESS_SECRET, {
        sessionId: session!.id,
        subnet: '255.255.255.255/32',
        allow,
        expiresAt: 9_999_999_999_999,
        tunnels: [...hosts, next],
    });
    expect(big.user.length).toBeGreaterThan(4096);
    expect(verifyEgressCredential(key, big.user, big.password)).toBeUndefined();
    expect(parseStartRequest({ proxyUser: big.user, proxyPassword: big.password }).ok).toBe(false);
});

it('closes the network by default', async () => {
    const world = await setup({ subscription: true });
    const { session } = await world.started({ model: 'subscription:claude' });
    await eventually(() => world.service.sessions.get(session!.id)!.state === 'ready');
    expect(world.supervisor.sandboxes.get(session!.id)!.proxy?.tunnels).toEqual([]);
    expect(world.service.subscriptionNetwork.view('alice')).toEqual({ personId: 'alice', tunnels: [], saved: false });
});

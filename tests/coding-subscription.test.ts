import { afterEach, expect, it, vi } from 'vitest';

import { egressCredentialKey, verifyEgressCredential } from '@socio/foundation/actors/keys';

import { sandboxProxyCredential } from '../src/server/coding/egress.js';
import { codingConfigFromEnv } from '../src/server/coding/sessions.js';
import { normalTunnels, profileKeyOf, subscriptionModel } from '../src/server/coding/subscription.js';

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
    const key = profileKeyOf('secret', 'seed-alice');
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(profileKeyOf('secret', 'seed-alice')).toBe(key);
    expect(profileKeyOf('secret', 'seed-bob')).not.toBe(key);
    expect(profileKeyOf('other', 'seed-alice')).not.toBe(key);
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

    const { asked, session } = await world.started({ model: 'subscription:claude:sonnet' });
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

    // The prompt runs claude-code with no gateway route; its `cbgw_` is for
    // Git only: the model gateway refuses it.
    let token: string | undefined;
    let params: Record<string, unknown> = {};
    world.supervisor.behavior.onPrompt = (exec, written) => {
        token = written;
        params = exec.params;
        world.supervisor.finish(exec.runId);
    };
    await world.tool('coding_prompt')({ message: 'Fix the test' });
    expect(params).toMatchObject({ harness: 'claude-code', model: 'sonnet' });
    expect(token).toMatch(/^cbgw_/);
    const grant = world.platform.actors.grants.get(world.service.sessions.get(session!.id)!.grantId!)!;
    expect(grant.audiences).toEqual(['gateway:git']);
    expect(grant.scopes).not.toContain('model:invoke');
    const call = await world.modelCall(session!.id, token);
    expect(call.status).toBeGreaterThanOrEqual(400);
});

it('closes the network by default', async () => {
    const world = await setup({ subscription: true });
    const { session } = await world.started({ model: 'subscription:claude' });
    await eventually(() => world.service.sessions.get(session!.id)!.state === 'ready');
    expect(world.supervisor.sandboxes.get(session!.id)!.proxy?.tunnels).toEqual([]);
    expect(world.service.subscriptionNetwork.view('alice')).toEqual({ personId: 'alice', tunnels: [], saved: false });
});

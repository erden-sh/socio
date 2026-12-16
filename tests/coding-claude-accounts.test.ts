import { createHmac } from 'node:crypto';

import { Context } from 'effect';
import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';

import { personSeedOf } from '@socio/data/person-seed';
import type { AppEnv } from '@socio/foundation/http/app-env';

import { rateLimitOf } from '../src/server/coding/claude-accounts.js';
import { profileKeyOf } from '../src/server/coding/subscription.js';
import { redactAnthropicCredentials } from '../src/server/coding/supervisor.js';
import { mountPluginPersonCalls } from '../src/server/composition/http/plugins.js';
import { LegacyPlugins } from '../src/server/composition/plugins.js';

import { RIGHT_CODE, SIGN_IN_URL, codingWorld, eventually, type CodingWorldOptions } from './support/coding-fixture.js';

// A person's Claude accounts for subscription sessions (dark;
// docs/CODING-CLAUDE-ACCOUNTS.md), against the fake supervisor: the
// accounts are each person's own, the web sign-in's states, the account a
// session runs on, and no Anthropic credential in any answer.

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
    vi.spyOn(world.turns, 'turnOutcome').mockResolvedValue({ text: 'Noted.' } as never);
    return world;
}

type World = Awaited<ReturnType<typeof setup>>;

/** The account routes as one person reaches them, every answer kept. */
function as(world: World, user: { id: string; role?: 'member' | 'admin' }, seen: string[] = []) {
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
        c.set('user', { id: user.id, name: user.id, role: user.role ?? 'member' } as never);
        await next();
    });
    app.route('/coding', world.accountRoutes());
    return async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) => {
        const response = await app.request(`/coding/claude-accounts${path}`, {
            method,
            ...(body === undefined
                ? {}
                : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        });
        const text = await response.text();
        seen.push(text);
        return {
            status: response.status,
            // oxlint-disable-next-line typescript/no-explicit-any -- the routes' JSON, read loosely in assertions
            body: text ? (JSON.parse(text) as Record<string, any>) : undefined,
        };
    };
}

const SECRET = 'coding-platform-secret-0123456789ab';

it('keeps the default account’s key exactly the per-person key from before accounts', () => {
    // The derivation earlier releases used, written out.
    const legacy = createHmac('sha256', SECRET).update('coding-claude-profile\u0000seed-alice').digest('hex');
    expect(profileKeyOf(SECRET, 'seed-alice', 'default')).toBe(legacy);
    const other = profileKeyOf(SECRET, 'seed-alice', 'ca_0123456789abcdef');
    expect(other).toMatch(/^[a-f0-9]{64}$/);
    expect(other).not.toBe(legacy);
    expect(profileKeyOf(SECRET, 'seed-bob', 'ca_0123456789abcdef')).not.toBe(other);
    expect(profileKeyOf('other', 'seed-alice', 'default')).not.toBe(legacy);
});

it('keeps every route dark while the setting is off, and behind the flag', async () => {
    const world = await setup();
    const alice = as(world, { id: 'alice' });
    for (const [method, path] of [
        ['GET', ''],
        ['POST', ''],
        ['PATCH', '/default'],
        ['DELETE', '/default'],
        ['POST', '/default/sign-in'],
        ['GET', '/default/sign-in/si_000000000000000000000000'],
        ['POST', '/default/sign-in/si_000000000000000000000000/code'],
        ['POST', '/default/check'],
    ] as const) {
        const answer = await alice(method, path, method === 'GET' || method === 'DELETE' ? undefined : { label: 'x' });
        expect(answer.status, `${method} ${path}`).toBe(404);
        expect(answer.body).toMatchObject({ code: 'coding.subscription_off' });
    }
    expect(world.connection.prepare('SELECT count(*) AS n FROM coding_claude_accounts').get()).toEqual({ n: 0 });

    const flagOff = await setup({ subscription: true, flags: { 'socio-actor-access': true } });
    const answer = await as(flagOff, { id: 'alice' })('GET', '');
    expect(answer.status).toBe(404);
    expect(answer.body).toMatchObject({ code: 'flags.unavailable' });
});

it('keeps each person’s accounts their own, admins included', async () => {
    const world = await setup({ subscription: true });
    const alice = as(world, { id: 'alice' });
    const bob = as(world, { id: 'bob' });
    const olga = as(world, { id: 'olga', role: 'admin' });

    const first = await alice('POST', '', { label: '  Work  ' });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
        id: 'default',
        label: 'Work',
        status: 'unknown',
        usage: null,
        lastSession: null,
    });
    const second = await alice('POST', '', { label: 'Personal' });
    expect(second.body).toMatchObject({ id: expect.stringMatching(/^ca_[a-f0-9]{16}$/), status: 'signed-out' });
    const id = second.body!.id as string;
    expect((await alice('GET', '')).body!.accounts.map((account: { id: string }) => account.id)).toEqual([
        'default',
        id,
    ]);
    // Bob's first account is his own `default`, a different volume.
    expect((await bob('POST', '', { label: 'Mine' })).body).toMatchObject({ id: 'default' });
    const seed = (person: string) => personSeedOf(world.connection, person);
    expect(world.service.claudeAccounts.profileKey('alice', 'default')).toBe(
        profileKeyOf(SECRET, seed('alice'), 'default'),
    );
    expect(world.service.claudeAccounts.profileKey('bob', 'default')).not.toBe(
        world.service.claudeAccounts.profileKey('alice', 'default'),
    );

    // Nobody else reaches Alice's accounts, an admin neither.
    for (const other of [bob, olga]) {
        expect((await other('GET', '')).body!.accounts.some((account: { id: string }) => account.id === id)).toBe(
            false,
        );
        for (const [method, path, body] of [
            ['PATCH', `/${id}`, { label: 'Mine now' }],
            ['DELETE', `/${id}`, undefined],
            ['POST', `/${id}/sign-in`, undefined],
            ['POST', `/${id}/check`, undefined],
        ] as const) {
            const answer = await other(method, path, body);
            expect(answer.status, `${method} ${path}`).toBe(404);
            expect(answer.body).toMatchObject({ code: 'coding.claude_account_not_found' });
        }
    }
    expect((await olga('GET', '')).body).toEqual({ accounts: [] });

    // Rename, a bad name, the limit.
    expect((await alice('PATCH', `/${id}`, { label: 'Home' })).body).toMatchObject({ label: 'Home' });
    for (const label of ['', ' ', 'x'.repeat(61), 'a\u0007b', 42]) {
        const answer = await alice('POST', '', { label });
        expect(answer.status).toBe(400);
        expect(answer.body).toMatchObject({ code: 'coding.claude_account_label_invalid', params: { max: 60 } });
    }
    for (let i = 2; i < 10; i++) {
        expect((await alice('POST', '', { label: `Account ${i}` })).status).toBe(201);
    }
    const over = await alice('POST', '', { label: 'Eleventh' });
    expect(over.status).toBe(409);
    expect(over.body).toMatchObject({ code: 'coding.claude_account_limit', params: { max: 10 } });
});

/** Polls a sign-in until it leaves `starting`. */
async function pollPast(call: ReturnType<typeof as>, path: string, state: string) {
    let answer = await call('GET', path);
    for (let i = 0; i < 50 && answer.body?.state === state; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        answer = await call('GET', path);
    }
    return answer;
}

it('signs an account in through the supervisor: URL, a wrong code, then the right one', async () => {
    const world = await setup({ subscription: true });
    const alice = as(world, { id: 'alice' });
    const { id } = (await alice('POST', '', { label: 'Work' })).body as { id: string };

    // A first attempt: the URL, then a wrong code ends it.
    const first = await alice('POST', `/${id}/sign-in`);
    expect(first.status).toBe(202);
    const attemptId = first.body!.attemptId as string;
    expect(attemptId).toMatch(/^si_[a-f0-9]{24}$/);
    const waiting = await pollPast(alice, `/${id}/sign-in/${attemptId}`, 'starting');
    expect(waiting.body).toMatchObject({ attemptId, state: 'awaiting-code', url: SIGN_IN_URL });
    // Its sandbox was asked for this account's key, with Anthropic's hosts only.
    const signIn = world.supervisor.signIns.get(attemptId)!;
    expect(signIn.profileKey).toBe(world.service.claudeAccounts.profileKey('alice', id));
    expect(signIn.proxy).toMatchObject({ sandboxId: attemptId, allow: [], tunnels: [] });
    expect(world.supervisor.refusals).toEqual([]);

    const malformed = await alice('POST', `/${id}/sign-in/${attemptId}/code`, { code: 'no spaces allowed here' });
    expect(malformed.status).toBe(400);
    expect(malformed.body).toMatchObject({ code: 'coding.claude_sign_in_code_invalid' });
    const wrong = await alice('POST', `/${id}/sign-in/${attemptId}/code`, { code: 'wrong-code-0000#state-abc' });
    expect(wrong.status).toBe(202);
    expect(wrong.body).toEqual({ state: 'verifying' });
    const failed = await alice('GET', `/${id}/sign-in/${attemptId}`);
    expect(failed.body).toMatchObject({ state: 'failed', error: { code: 'coding.claude_sign_in_code_rejected' } });
    expect(failed.body).not.toHaveProperty('url');
    // One code per attempt.
    const again = await alice('POST', `/${id}/sign-in/${attemptId}/code`, { code: RIGHT_CODE });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'coding.claude_sign_in_not_awaiting_code' });

    // A second attempt signs in.
    const second = (await alice('POST', `/${id}/sign-in`)).body!.attemptId as string;
    expect(second).not.toBe(attemptId);
    await pollPast(alice, `/${id}/sign-in/${second}`, 'starting');
    expect((await alice('POST', `/${id}/sign-in/${second}/code`, { code: RIGHT_CODE })).status).toBe(202);
    const done = await alice('GET', `/${id}/sign-in/${second}`);
    expect(done.body).toMatchObject({
        state: 'signed-in',
        account: { id, status: 'signed-in', email: 'ada@example.com', plan: 'max', checkedAt: expect.any(String) },
    });
    expect((await alice('GET', '')).body!.accounts[0]).toMatchObject({ status: 'signed-in', plan: 'max' });
    // The code went to the supervisor and nowhere into Socio's records.
    expect(world.supervisor.signIns.get(second)!.codes).toEqual([RIGHT_CODE]);
    const dump = world.connection
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map(({ name }) => JSON.stringify(world.connection.prepare(`SELECT * FROM "${String(name)}"`).all()))
        .join('\n');
    expect(dump).not.toContain('right-code-0123');
    expect(dump).not.toContain('client_id=test');

    // Another person can't read or answer Alice's attempt.
    const bob = as(world, { id: 'bob' });
    await bob('POST', '', { label: 'Bob' });
    expect((await bob('GET', `/${id}/sign-in/${second}`)).status).toBe(404);
    expect((await bob('GET', `/default/sign-in/${second}`)).body).toMatchObject({
        code: 'coding.claude_sign_in_not_found',
    });
});

it('cancels an earlier attempt, expires an old one, and reports a sandbox that didn’t start', async () => {
    const world = await setup({ subscription: true });
    const alice = as(world, { id: 'alice' });
    await alice('POST', '', { label: 'Work' });
    const first = (await alice('POST', '/default/sign-in')).body!.attemptId as string;
    await pollPast(alice, `/default/sign-in/${first}`, 'starting');
    const second = (await alice('POST', '/default/sign-in')).body!.attemptId as string;
    expect((await alice('GET', `/default/sign-in/${first}`)).body).toMatchObject({
        state: 'failed',
        error: { code: 'coding.claude_sign_in_canceled' },
    });
    expect(world.supervisor.signIns.get(first)!.state).toBe('failed');

    // Past its 10 minutes.
    world.connection
        .prepare('UPDATE coding_claude_sign_ins SET expiresAt=? WHERE id=?')
        .run(Date.now() - 60_000, second);
    expect((await alice('GET', `/default/sign-in/${second}`)).body).toMatchObject({ state: 'expired' });
    expect(world.supervisor.signIns.get(second)!.state).toBe('failed');

    // The supervisor away: the attempt fails, with its own code.
    world.supervisor.behavior.down = true;
    const blocked = await alice('POST', '/default/sign-in');
    expect(blocked.status).toBe(202);
    await eventually(
        () =>
            (
                world.connection
                    .prepare('SELECT state FROM coding_claude_sign_ins WHERE id=?')
                    .get(blocked.body!.attemptId) as { state: string }
            ).state === 'failed',
    );
    world.supervisor.behavior.down = false;
    expect((await alice('GET', `/default/sign-in/${blocked.body!.attemptId}`)).body).toMatchObject({
        state: 'failed',
        error: { code: 'coding.claude_sign_in_unavailable' },
    });

    // Canceled by the person.
    const third = (await alice('POST', '/default/sign-in')).body!.attemptId as string;
    expect((await alice('DELETE', `/default/sign-in/${third}`)).body).toEqual({ canceled: true });
    expect((await alice('GET', `/default/sign-in/${third}`)).body).toMatchObject({ state: 'failed' });
});

it('removes a sandbox that a canceled, replaced or removed attempt’s slow create made afterward', async () => {
    const world = await setup({ subscription: true });
    const alice = as(world, { id: 'alice' });
    await alice('POST', '', { label: 'Work' });
    const live = () =>
        [...world.supervisor.signIns.entries()]
            .filter(([, signIn]) => !['signed-in', 'failed', 'expired'].includes(signIn.state))
            .map(([id]) => id);
    const creates = () =>
        world.supervisor.requests.filter((request) => request.method === 'POST' && request.path === '/sign-ins').length;
    const hold = () => {
        let release!: () => void;
        world.supervisor.behavior.signInCreate = new Promise<void>((resolve) => (release = resolve));
        return () => {
            world.supervisor.behavior.signInCreate = undefined;
            release();
        };
    };

    // Canceled while its create is still pending: what it made is removed, and a retry isn't blocked.
    let release = hold();
    const before = creates();
    const first = (await alice('POST', '/default/sign-in')).body!.attemptId as string;
    await eventually(() => creates() === before + 1);
    expect((await alice('DELETE', `/default/sign-in/${first}`)).body).toEqual({ canceled: true });
    release();
    await eventually(() => world.supervisor.signIns.get(first)?.state === 'failed');
    expect((await alice('GET', `/default/sign-in/${first}`)).body).toMatchObject({ state: 'failed' });
    const retry = (await alice('POST', '/default/sign-in')).body!.attemptId as string;
    await pollPast(alice, `/default/sign-in/${retry}`, 'starting');
    expect((await alice('GET', `/default/sign-in/${retry}`)).body).toMatchObject({ state: 'awaiting-code' });
    expect(live()).toEqual([retry]);

    // Two starts at once: exactly one stays open, here and on the supervisor.
    release = hold();
    const [a, b] = await Promise.all([alice('POST', '/default/sign-in'), alice('POST', '/default/sign-in')]);
    release();
    const ids = [a.body!.attemptId as string, b.body!.attemptId as string];
    const open = () =>
        world.connection
            .prepare("SELECT id FROM coding_claude_sign_ins WHERE accountId='default' AND endedAt IS NULL")
            .all()
            .map((row) => row.id);
    expect(open()).toHaveLength(1);
    const kept = open()[0] as string;
    expect(ids).toContain(kept);
    await pollPast(alice, `/default/sign-in/${kept}`, 'starting');
    expect((await alice('GET', `/default/sign-in/${kept}`)).body).toMatchObject({ state: 'awaiting-code' });
    expect(live()).toEqual([kept]);

    // Removed while a create is pending: the removal waits, and nothing is left.
    release = hold();
    const last = (await alice('POST', '/default/sign-in')).body!.attemptId as string;
    const removing = alice('DELETE', '/default');
    release();
    expect((await removing).body).toEqual({ removed: true });
    expect(world.supervisor.signIns.get(last)?.state ?? 'failed').toBe('failed');
    expect(live()).toEqual([]);
});

it('checks an account’s status, and removes it with its volumes', async () => {
    const world = await setup({ subscription: true });
    const alice = as(world, { id: 'alice' });
    const { id } = (await alice('POST', '', { label: 'Work' })).body as { id: string };
    const key = world.service.claudeAccounts.profileKey('alice', id);
    expect((await alice('POST', `/${id}/check`)).body).toMatchObject({ status: 'signed-out' });
    world.supervisor.profiles.set(key, { loggedIn: true, email: 'ada@example.com', plan: 'pro' });
    expect((await alice('POST', `/${id}/check`)).body).toMatchObject({
        status: 'signed-in',
        email: 'ada@example.com',
        plan: 'pro',
    });
    world.supervisor.behavior.down = true;
    const down = await alice('POST', `/${id}/check`);
    expect(down.status).toBe(503);
    expect(down.body).toMatchObject({ code: 'coding.claude_account_supervisor_unavailable' });
    world.supervisor.behavior.down = false;

    expect((await alice('DELETE', `/${id}`)).body).toEqual({ removed: true });
    expect(world.supervisor.profilesRemoved).toEqual([key]);
    expect((await alice('GET', '')).body).toEqual({ accounts: [] });
});

it('refuses to remove an account a live session runs on', async () => {
    const world = await setup({ subscription: true });
    const alice = as(world, { id: 'alice' });
    await alice('POST', '', { label: 'Work' });
    const { session } = await world.started({ model: 'subscription:claude' });
    await eventually(() => world.service.sessions.get(session!.id)!.state === 'ready');
    const answer = await alice('DELETE', '/default');
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ code: 'coding.claude_account_in_use' });
    expect(world.supervisor.profilesRemoved).toEqual([]);
});

it('holds an account exclusively while it is removed: no sign-in, check or session starts on it', async () => {
    const world = await setup({ subscription: true });
    const alice = as(world, { id: 'alice' });
    await alice('POST', '', { label: 'Work' });
    const other = (await alice('POST', '', { label: 'Other' })).body!.id as string;
    const key = world.service.claudeAccounts.profileKey('alice', 'default');
    world.supervisor.profiles.set(key, { loggedIn: true, plan: 'max' });
    await alice('POST', '/default/check');
    // A session card asked for before the removal, decided during it.
    const asked = await world.tool('coding_start')({
        repository: 'erden-sh/socio',
        task: 'Fix it',
        model: 'subscription:claude',
        claudeAccount: 'default',
    });
    expect(asked).toMatchObject({ status: 'pending_approval' });

    let release!: () => void;
    world.supervisor.behavior.profileRemove = new Promise<void>((resolve) => (release = resolve));
    const removing = alice('DELETE', '/default');
    await eventually(() =>
        world.supervisor.requests.some((request) => request.method === 'DELETE' && request.path === `/profiles/${key}`),
    );
    // Sign-in and check: refused with their own code, and nothing reaches the supervisor.
    const signIns = world.supervisor.signIns.size;
    for (const path of ['/default/sign-in', '/default/check']) {
        const answer = await alice('POST', path);
        expect(answer.status, path).toBe(409);
        expect(answer.body, path).toMatchObject({ code: 'coding.claude_account_deleting' });
    }
    expect(world.supervisor.signIns.size).toBe(signIns);
    // A new session on it: refused at the card and at the start.
    expect(
        await world.tool('coding_start')({
            repository: 'erden-sh/socio',
            task: 'Fix it',
            model: 'subscription:claude',
            claudeAccount: 'default',
        }),
    ).toMatchObject({ status: 'refused', error: expect.stringContaining('being removed') });
    const approval = (asked.approval as { id: string }).id;
    await world.platform.approvals.decide(approval, 'alice', true);
    expect(world.service.sessions.ofPerson('alice', 5).filter((item) => item.approvalId === approval)).toEqual([]);
    // Left out, the choice skips it (the other one is signed out); another account still works meanwhile.
    await expect(world.service.claudeAccounts.choose('alice', 'x')).rejects.toMatchObject({
        code: 'coding.claude_account_signed_out',
    });
    expect((await alice('PATCH', `/${other}`, { label: 'Still mine' })).status).toBe(200);
    world.supervisor.behavior.profileRemove = undefined;
    release();
    expect((await removing).body).toEqual({ removed: true });
    expect(world.supervisor.profilesRemoved).toEqual([key]);
    expect(world.service.claudeAccounts.list('alice').map((account) => account.id)).toEqual([other]);
    expect(world.service.sessions.live().filter((session) => session.claudeAccountId === 'default')).toEqual([]);
});

it('runs a session without accounts on the person’s default, with the key from before', async () => {
    const world = await setup({ subscription: true });
    const { session } = await world.started({ model: 'subscription:claude' });
    await eventually(() => world.service.sessions.get(session!.id)!.state === 'ready');
    expect(world.service.sessions.get(session!.id)!.claudeAccountId).toBe('default');
    const legacy = createHmac('sha256', SECRET)
        .update(`coding-claude-profile\u0000${personSeedOf(world.connection, 'alice')}`)
        .digest('hex');
    expect(world.supervisor.sandboxes.get(session!.id)!.profileKey).toBe(legacy);
    expect(world.service.claudeAccounts.list('alice')).toMatchObject([
        { id: 'default', label: 'Claude', status: 'unknown', lastSession: { sessionId: session!.id } },
    ]);
});

it('chooses the account: named, the conversation’s warm one, else the least recently used', async () => {
    const world = await setup({ subscription: true });
    const accounts = world.service.claudeAccounts;
    const alice = as(world, { id: 'alice' });
    const a = (await alice('POST', '', { label: 'A' })).body!.id as string;
    const b = (await alice('POST', '', { label: 'B' })).body!.id as string;
    const c = (await alice('POST', '', { label: 'C' })).body!.id as string;
    for (const id of [a, b]) {
        world.supervisor.profiles.set(accounts.profileKey('alice', id), { loggedIn: true, plan: 'max' });
        await alice('POST', `/${id}/check`);
    }
    // C stays signed out.
    await alice('POST', `/${c}/check`);

    const refused = await world.tool('coding_start')({
        repository: 'erden-sh/socio',
        task: 'Fix it',
        model: 'subscription:claude',
        claudeAccount: 'ca_00000000deadbeef',
    });
    expect(refused).toMatchObject({ status: 'refused', error: expect.stringContaining('No Claude account') });
    expect(
        await world.tool('coding_start')({
            repository: 'erden-sh/socio',
            task: 'Fix it',
            model: 'subscription:claude',
            claudeAccount: c,
        }),
    ).toMatchObject({ status: 'refused', error: expect.stringContaining('isn’t signed in') });
    expect(
        await world.tool('coding_start')({
            repository: 'erden-sh/socio',
            task: 'Fix it',
            model: 'shared:orion',
            claudeAccount: a,
        }),
    ).toMatchObject({ status: 'refused' });

    // Named: that one.
    const named = await world.started({ model: 'subscription:claude', claudeAccount: b });
    await eventually(() => world.service.sessions.get(named.session!.id)!.state === 'ready');
    expect(world.service.sessions.get(named.session!.id)!.claudeAccountId).toBe(b);
    expect(world.supervisor.sandboxes.get(named.session!.id)!.profileKey).toBe(accounts.profileKey('alice', b));
    await world.tool('coding_stop')({});
    await eventually(() => world.service.sessions.get(named.session!.id)!.state === 'ended');

    // Left out, in the same conversation: B, whose cache is warm.
    expect(await accounts.choose('alice', named.session!.threadId)).toBe(b);
    // In another conversation: A, used least recently (never).
    expect(await accounts.choose('alice', 'another-conversation')).toBe(a);
    // B signed out since: the warm one no longer counts.
    world.supervisor.profiles.set(accounts.profileKey('alice', b), { loggedIn: false });
    await alice('POST', `/${b}/check`);
    expect(await accounts.choose('alice', named.session!.threadId)).toBe(a);
    // None signed in: refused with words for the socio.
    world.supervisor.profiles.set(accounts.profileKey('alice', a), { loggedIn: false });
    await alice('POST', `/${a}/check`);
    await expect(accounts.choose('alice', 'x')).rejects.toMatchObject({ code: 'coding.claude_account_signed_out' });
});

it('keeps the last rate-limit reading of a prompt’s output on its account', async () => {
    const world = await setup({ subscription: true, waitMs: 50 });
    const { session } = await world.started({ model: 'subscription:claude' });
    await eventually(() => world.service.sessions.get(session!.id)!.state === 'ready');
    let runId: string | undefined;
    world.supervisor.behavior.onPrompt = (exec) => {
        runId = exec.runId;
    };
    await world.tool('coding_prompt')({ message: 'Fix the test' });
    const event = (info: Record<string, unknown>) =>
        JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info, uuid: 'u', session_id: 's' });
    world.supervisor.finish(runId!, {
        stdout: [
            event({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.2, resetsAt: 1_900_000_000 }),
            event({
                status: 'allowed_warning',
                rateLimitType: 'seven_day',
                utilization: 0.912345,
                resetsAt: 1_900_003_600,
                overageStatus: 'rejected',
                unifiedRateLimitFallbackAvailable: false,
            }),
            JSON.stringify({ type: 'result', subtype: 'success', result: 'Done.', session_id: 's' }),
        ].join('\n'),
    });
    await eventually(() => world.service.claudeAccounts.list('alice')[0]!.usage !== null);
    expect(world.service.claudeAccounts.list('alice')[0]!.usage).toEqual({
        observedAt: expect.any(String),
        status: 'allowed_warning',
        rateLimitType: 'seven_day',
        utilization: 0.9123,
        resetsAt: new Date(1_900_003_600_000).toISOString(),
        overageStatus: 'rejected',
    });
    expect(rateLimitOf('{"type":"result"}\nnot json')).toBeUndefined();
    expect(rateLimitOf(event({ status: 'bad status!' }))).toBeUndefined();
});

it('returns and logs no Anthropic credential, whatever the supervisor answers', async () => {
    const world = await setup({ subscription: true });
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => void logs.push(args.join(' ')));
    vi.spyOn(console, 'error').mockImplementation((...args) => void logs.push(args.join(' ')));
    vi.spyOn(console, 'warn').mockImplementation((...args) => void logs.push(args.join(' ')));
    const seen: string[] = [];
    const alice = as(world, { id: 'alice' }, seen);
    await alice('POST', '', { label: 'Work' });
    const token = `sk-ant-oat01-${'Z'.repeat(80)}`;
    const key = world.service.claudeAccounts.profileKey('alice', 'default');
    // A supervisor that leaked one everywhere it could.
    world.supervisor.profiles.set(key, { loggedIn: true, email: `${token}@example.com`, plan: 'max' });
    await alice('POST', '/default/check');
    const attempt = (await alice('POST', '/default/sign-in')).body!.attemptId as string;
    await pollPast(alice, `/default/sign-in/${attempt}`, 'starting');
    const signIn = world.supervisor.signIns.get(attempt)!;
    signIn.error = { reason: token, message: token };
    await alice('POST', `/default/sign-in/${attempt}/code`, { code: 'wrong-code-0000#state-abc' });
    await alice('GET', `/default/sign-in/${attempt}`);
    await alice('GET', '');
    expect(seen.join('\n')).not.toContain('ZZZZZZZZ');
    expect(logs.join('\n')).not.toContain('ZZZZZZZZ');
    expect(JSON.stringify(world.connection.prepare('SELECT * FROM coding_claude_accounts').all())).not.toContain(
        'ZZZZZZZZ',
    );
    expect(redactAnthropicCredentials(`a ${token} b sk-ant-api03-x_y-z`)).toBe(
        'a sk-ant-[redacted] b sk-ant-[redacted]',
    );
});

it('a service plugin reaches a person’s accounts with its identity, proof and their x-cb-obo, and nothing less', async () => {
    const world = await setup({ subscription: true });
    // The plugin service's edge, stubbed: one identity, one person's obo, one socio's grant.
    const plugins = {
        workloadIdentity: (token: string | undefined, proof: string | undefined) =>
            token === 'cbpi_factory' && proof === 'proof-factory' ? { pluginId: 'factory', version: 1 } : undefined,
        serviceCaller: async (_id: string, obo: string | undefined) =>
            obo === 'cbob_bob'
                ? { ok: true as const, user: { id: 'bob', name: 'Bob', role: 'member' } }
                : obo === 'cbob_grant'
                  ? { ok: true as const, user: { id: 'bob', name: 'Bob', role: 'member' }, grantId: 'g1' }
                  : {
                        ok: false as const,
                        status: 403 as const,
                        error: 'This access was revoked.',
                        code: 'plugins.access_revoked',
                    },
    };
    const app = new Hono<AppEnv>();
    mountPluginPersonCalls(app, { services: Context.make(LegacyPlugins, plugins as never) } as never);
    // What the session step does for a call no earlier step claimed.
    app.use('/api/*', async (c, next) => {
        if (!c.get('pluginService')) {
            return c.json({ error: 'Sign in to continue.', code: 'sign_in' }, 401);
        }
        await next();
    });
    app.route('/api/coding', world.accountRoutes());
    const call = (headers: Record<string, string>, method = 'GET', body?: unknown) =>
        app.request('/api/coding/claude-accounts', {
            method,
            headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    const good = { authorization: 'Bearer cbpi_factory', 'x-cb-plugin-proof': 'proof-factory', 'x-cb-obo': 'cbob_bob' };
    const created = await call(good, 'POST', { label: 'Work' });
    expect(created.status).toBe(201);
    expect(
        world.connection
            .prepare('SELECT personId FROM coding_claude_accounts')
            .all()
            .map((row) => ({ ...row })),
    ).toEqual([{ personId: 'bob' }]);
    expect((await call(good)).status).toBe(200);
    const codes = async (headers: Record<string, string>) => {
        const response = await call(headers);
        return [response.status, ((await response.json()) as { code: string }).code];
    };
    expect(await codes({ ...good, 'x-cb-plugin-proof': 'proof-other' })).toEqual([401, 'plugins.identity_refused']);
    expect(await codes({ authorization: good.authorization, 'x-cb-plugin-proof': 'proof-factory' })).toEqual([
        403,
        'plugins.obo_required',
    ]);
    expect(await codes({ ...good, 'x-cb-obo': 'cbob_grant' })).toEqual([403, 'plugins.access_revoked']);
    expect(await codes({ ...good, 'x-cb-obo': 'cbob_ended' })).toEqual([403, 'plugins.access_revoked']);
    // Not a plugin identity: on to the session, which knows no one here.
    expect(await codes({ authorization: 'Bearer shared-service-token' })).toEqual([401, 'sign_in']);
});

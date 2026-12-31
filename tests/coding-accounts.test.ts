import { Context } from 'effect';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AppEnv } from '@socio/foundation/http/app-env';

import { mountPluginPersonCalls } from '../src/server/composition/http/plugins.js';
import { LegacyPlugins } from '../src/server/composition/plugins.js';
import { modelGateway } from '../src/server/gateway/model.js';
import { CHATGPT_KIND, chatGptKind } from '../src/server/inference/chatgpt-kind.js';
import { resetRefreshState } from '../src/server/inference/chatgpt/refresh.js';

import { FAKE_ACCOUNT, FAKE_EMAIL, FAKE_NAME, startFakeChatGpt } from './fixtures/fake-chatgpt.js';
import { REPO, codingWorld, eventually, type CodingWorldOptions } from './support/coding-fixture.js';
import { tokenIn } from './support/token-leaks.js';

// A person's coding accounts of every provider in one list
// (`/api/coding/accounts`, memos/CODEX-ACCOUNTS-DESIGN.md rev. 2): Claude
// accounts as `/claude-accounts` has them, and Codex accounts, the person's
// ChatGPT connections held by Socio's server, against a loopback fake of
// ChatGPT. Each person's own; no email, account id or token in any answer;
// `coding_start` taking `account`.

const realFetch = globalThis.fetch.bind(globalThis);
type Fake = Awaited<ReturnType<typeof startFakeChatGpt>>;
let fake: Fake;
const cleanup: Array<() => unknown> = [];
beforeEach(async () => {
    resetRefreshState();
    fake = await startFakeChatGpt();
});
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
    await fake.close();
});

/** A coding world with the ChatGPT kind on the fake; `codex` turns Personal plans on and allows the kind. */
async function setup(options: CodingWorldOptions & { codex?: boolean } = {}) {
    const { codex = true, ...rest } = options;
    const world = await codingWorld(rest);
    cleanup.push(() => world.close());
    vi.spyOn(world.turns, 'turnOutcome').mockResolvedValue({ text: 'Noted.' } as never);
    world.platform.inference.register(chatGptKind({ endpoints: fake.endpoints, fetch: realFetch }));
    if (codex) {
        await world.platform.inference.updateSettings({ allowedByoKinds: [CHATGPT_KIND] });
        await modelGateway(world.platform).options.save({ personalPlans: true }, 'olga');
    }
    return world;
}
type World = Awaited<ReturnType<typeof setup>>;

/** The account routes as one person reaches them, every answer's text kept. */
function as(world: World, userId: string, seen: string[] = []) {
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
        c.set('user', { id: userId, name: userId, role: 'member' } as never);
        await next();
    });
    app.route('/coding', world.accountRoutes());
    return async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) => {
        const response = await app.request(`/coding/accounts${path}`, {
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

/** Signs a Codex account in through the routes: the device code, then ChatGPT approving it. */
async function signIn(call: ReturnType<typeof as>, id: string) {
    fake.state.device = 'pending';
    const started = await call('POST', `/${id}/sign-in`);
    expect(started.status).toBe(202);
    fake.state.device = 'approved';
    let view = await call('GET', `/${id}/sign-in/${started.body!.attemptId}`);
    for (let n = 0; n < 5 && view.body!.state === 'awaiting-code'; n++) {
        await new Promise((resolve) => setTimeout(resolve, 1_100));
        view = await call('GET', `/${id}/sign-in/${started.body!.attemptId}`);
    }
    return view;
}

it('answers 404 naming the switch while no provider is on, and each provider’s own switch', async () => {
    // Neither Claude subscriptions nor Personal plans.
    const off = await setup({ codex: false });
    const answer = await as(off, 'alice')('GET', '');
    expect(answer).toMatchObject({ status: 404, body: { code: 'coding.personal_plans_off' } });
    // Personal plans on, the kind not allowed.
    await modelGateway(off.platform).options.save({ personalPlans: true }, 'olga');
    expect(await as(off, 'alice')('GET', '')).toMatchObject({
        status: 404,
        body: { code: 'inference.kind_not_allowed' },
    });
    // Codex on, Claude off: Codex accounts only; a Claude account's routes say so.
    await off.platform.inference.updateSettings({ allowedByoKinds: [CHATGPT_KIND] });
    const alice = as(off, 'alice');
    expect(await alice('GET', '')).toMatchObject({ status: 200, body: { accounts: [] } });
    expect(await alice('POST', '', { provider: 'claude', label: 'Work' })).toMatchObject({
        status: 404,
        body: { code: 'coding.subscription_off' },
    });
    expect(await alice('POST', '/default/sign-in')).toMatchObject({
        status: 404,
        body: { code: 'coding.subscription_off' },
    });
    // Claude on, Codex off: a Codex account's routes say which switch.
    const claudeOnly = await setup({ subscription: true, codex: false });
    const bob = as(claudeOnly, 'bob');
    expect(await bob('GET', '')).toMatchObject({ status: 200, body: { accounts: [] } });
    expect(await bob('POST', '', { provider: 'codex', label: 'Work' })).toMatchObject({
        status: 404,
        body: { code: 'coding.personal_plans_off' },
    });
    expect(await bob('POST', '', { provider: 'other', label: 'Work' })).toMatchObject({
        status: 400,
        body: { code: 'coding.account_provider_invalid' },
    });
    // Behind the flag, like every coding route.
    const flagOff = await setup({ subscription: true, flags: { 'socio-actor-access': true } });
    expect(await as(flagOff, 'alice')('GET', '')).toMatchObject({ status: 404, body: { code: 'flags.unavailable' } });
});

it('lists Claude and Codex accounts together, and signs a Codex account in with ChatGPT’s device code', async () => {
    const world = await setup({ subscription: true });
    const seen: string[] = [];
    const alice = as(world, 'alice', seen);
    const claude = await alice('POST', '', { provider: 'claude', label: 'Claude work' });
    expect(claude).toMatchObject({ status: 201, body: { id: 'default', provider: 'claude', status: 'unknown' } });
    const codex = await alice('POST', '', { provider: 'codex', label: '  Codex work ' });
    expect(codex).toMatchObject({
        status: 201,
        body: { provider: 'codex', label: 'Codex work', status: 'signed-out', usage: null, lastSession: null },
    });
    const id = codex.body!.id as string;
    expect(id).toMatch(/^codex:[A-Za-z0-9_-]+$/);
    expect(await alice('POST', '', { provider: 'codex', label: '' })).toMatchObject({
        status: 400,
        body: { code: 'inference.connection_label_invalid' },
    });
    // A Codex sign-in: the code and ChatGPT's page at once, polled until ChatGPT approves.
    fake.state.device = 'pending';
    const started = await alice('POST', `/${id}/sign-in`);
    expect(started).toMatchObject({
        status: 202,
        body: {
            provider: 'codex',
            state: 'awaiting-code',
            userCode: 'ABCD-1234',
            url: expect.stringContaining('/codex/device'),
        },
    });
    const attempt = started.body!.attemptId as string;
    expect(await alice('GET', `/${id}/sign-in/${attempt}`)).toMatchObject({ body: { state: 'awaiting-code' } });
    // Its code is entered at ChatGPT, never here.
    expect(await alice('POST', `/${id}/sign-in/${attempt}/code`, { code: 'ABCD-1234' })).toMatchObject({
        status: 409,
        body: { code: 'coding.account_sign_in_no_code' },
    });
    const done = await signIn(alice, id);
    expect(done.body).toMatchObject({ state: 'signed-in', account: { id, status: 'signed-in', plan: 'Plus' } });
    // Renamed, and listed with the Claude account.
    expect(await alice('PATCH', `/${id}`, { label: 'Codex main' })).toMatchObject({ body: { label: 'Codex main' } });
    const listed = await alice('GET', '');
    expect(listed.body!.accounts).toEqual([
        expect.objectContaining({ id: 'default', provider: 'claude', label: 'Claude work' }),
        expect.objectContaining({ id, provider: 'codex', label: 'Codex main', status: 'signed-in', plan: 'Plus' }),
    ]);
    // The live usage read, once a minute per account.
    fake.state.usage = { status: 200, body: { rate_limit: { primary_window: { used_percent: 25 } } } };
    expect(await alice('POST', `/${id}/usage`)).toMatchObject({
        status: 200,
        body: { usage: { status: 'ok', windows: [{ kind: 'primary', usedFraction: 0.25 }], source: 'live' } },
    });
    expect(await alice('POST', `/${id}/check`)).toMatchObject({
        body: { id, usage: { windows: [{ usedFraction: 0.25 }] } },
    });
    // Claude's usage is its sessions' last reading (none yet).
    expect(await alice('POST', '/default/usage')).toMatchObject({ status: 200, body: { usage: null } });
    // ChatGPT's identity never reaches an answer: no email, name, account id or token.
    for (const secret of [FAKE_EMAIL, FAKE_NAME, FAKE_ACCOUNT]) {
        expect(seen.join('\n')).not.toContain(secret);
    }
    expect(fake.state.issued.length).toBeGreaterThan(0);
    expect(tokenIn(seen.join('\n'), fake.state.issued)).toBeUndefined();
    // Removing it revokes its refresh token, then deletes it.
    const revoked = fake.state.revoked.length;
    expect(await alice('DELETE', `/${id}`)).toMatchObject({ status: 200, body: { deleted: true } });
    expect(fake.state.revoked).toHaveLength(revoked + 1);
    expect(await alice('GET', `/${id}`)).toMatchObject({ status: 404, body: { code: 'coding.account_not_found' } });
});

it('keeps each person’s accounts their own', async () => {
    const world = await setup({ subscription: true });
    const alice = as(world, 'alice');
    const bob = as(world, 'bob');
    const id = (await alice('POST', '', { provider: 'codex', label: 'Mine' })).body!.id as string;
    fake.state.device = 'pending';
    const attempt = (await alice('POST', `/${id}/sign-in`)).body!.attemptId as string;
    expect((await bob('GET', '')).body!.accounts).toEqual([]);
    for (const [method, path] of [
        ['GET', `/${id}`],
        ['PATCH', `/${id}`],
        ['DELETE', `/${id}`],
        ['POST', `/${id}/usage`],
        ['POST', `/${id}/sign-in`],
    ] as const) {
        const answer = await bob(method, path, method === 'PATCH' ? { label: 'Theirs' } : undefined);
        expect(answer, `${method} ${path}`).toMatchObject({ status: 404, body: { code: 'coding.account_not_found' } });
    }
    expect(await bob('GET', `/${id}/sign-in/${attempt}`)).toMatchObject({
        status: 404,
        body: { code: 'coding.account_sign_in_not_found' },
    });
    // Alice's sign-in is still waiting, untouched.
    expect(await alice('GET', `/${id}/sign-in/${attempt}`)).toMatchObject({ body: { state: 'awaiting-code' } });
    expect(await alice('DELETE', `/${id}/sign-in/${attempt}`)).toMatchObject({ body: { canceled: true } });
    expect(await alice('GET', `/${id}/sign-in/${attempt}`)).toMatchObject({ status: 404 });
    // The Claude routes are unchanged beside them.
    expect((await world.accountRoutes().request('/claude-accounts')).status).toBe(401);
});

it('a service plugin reaches a person’s accounts with its identity, proof and their x-cb-obo, and nothing less', async () => {
    const world = await setup({ subscription: true });
    const plugins = {
        workloadIdentity: (token: string | undefined, proof: string | undefined) =>
            token === 'cbpi_factory' && proof === 'proof-factory' ? { pluginId: 'factory', version: 1 } : undefined,
        serviceCaller: async (_id: string, obo: string | undefined) =>
            obo === 'cbob_bob'
                ? { ok: true as const, user: { id: 'bob', name: 'Bob', role: 'member' } }
                : obo === 'cbob_grant'
                  ? { ok: true as const, user: { id: 'bob', name: 'Bob', role: 'member' }, grantId: 'g1' }
                  : { ok: false as const, status: 403 as const, error: 'Revoked.', code: 'plugins.access_revoked' },
    };
    const app = new Hono<AppEnv>();
    mountPluginPersonCalls(app, { services: Context.make(LegacyPlugins, plugins as never) } as never);
    app.use('/api/*', async (c, next) => {
        if (!c.get('pluginService')) {
            return c.json({ error: 'Sign in to continue.', code: 'sign_in' }, 401);
        }
        await next();
    });
    app.route('/api/coding', world.accountRoutes());
    const call = (headers: Record<string, string>, method = 'GET', body?: unknown, path = '') =>
        app.request(`/api/coding/accounts${path}`, {
            method,
            headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    const good = { authorization: 'Bearer cbpi_factory', 'x-cb-plugin-proof': 'proof-factory', 'x-cb-obo': 'cbob_bob' };
    const created = await call(good, 'POST', { provider: 'codex', label: 'Factory' });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect((await world.platform.inference.connections('bob', CHATGPT_KIND)).map((view) => view.label)).toEqual([
        'Factory',
    ]);
    fake.state.device = 'pending';
    expect((await call(good, 'POST', {}, `/${id}/sign-in`)).status).toBe(202);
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
    expect(await codes({ authorization: 'Bearer shared-service-token' })).toEqual([401, 'sign_in']);
});

it('coding_start takes an account: a Codex account runs Codex on that ChatGPT connection', async () => {
    const world = await setup({ subscription: true });
    const alice = as(world, 'alice');
    const work = (await alice('POST', '', { provider: 'codex', label: 'Work' })).body!.id as string;
    const home = (await alice('POST', '', { provider: 'codex', label: 'Home' })).body!.id as string;
    const start = (input: Record<string, unknown>, turn = world.turnOf()) =>
        world.tool('coding_start', turn)({ repository: REPO, task: 'Fix it', ...input });
    // Not signed in yet.
    expect(await start({ account: work })).toMatchObject({ status: 'refused', code: 'coding.account_signed_out' });
    await signIn(alice, work);
    // A model that says otherwise, or two accounts.
    expect(await start({ account: work, model: 'shared:other' })).toMatchObject({
        status: 'refused',
        code: 'coding.account_conflict',
    });
    expect(await start({ account: work, claudeAccount: 'default' })).toMatchObject({
        status: 'refused',
        code: 'coding.account_conflict',
    });
    expect(await start({ account: 'codex:nobody' })).toMatchObject({
        status: 'refused',
        code: 'coding.account_not_found',
    });
    const asked = await start({ account: work });
    expect(asked).toMatchObject({ status: 'pending_approval' });
    const approval = (asked.approval as { id: string }).id;
    const view = await world.platform.approvals.get(approval, 'alice');
    expect(view.card).toMatchObject({ kind: 'coding_session', plan: { label: 'ChatGPT' } });
    await world.platform.approvals.decide(approval, 'alice', true);
    const session = world.service.sessions.ofPerson('alice', 5).find((item) => item.approvalId === approval)!;
    expect(session).toMatchObject({
        plan: CHATGPT_KIND,
        planConnection: work.slice('codex:'.length),
        harness: 'codex',
    });
    // The account's last session, and no removing it while that runs.
    expect((await alice('GET', `/${work}`)).body).toMatchObject({ lastSession: { sessionId: session.id } });
    expect(await alice('DELETE', `/${work}`)).toMatchObject({ status: 409, body: { code: 'coding.account_in_use' } });
    // Without an account: the signed-in one that served the conversation, else the least recently used.
    await signIn(alice, home);
    const accounts = world.service.accounts;
    expect(await accounts.chooseCodex('alice', session.threadId)).toBe(work.slice('codex:'.length));
    expect(await accounts.chooseCodex('alice', 'another-conversation')).toBe(home.slice('codex:'.length));
    // A signed-out account isn't chosen; with none signed in, the first one's plan check says what is missing.
    await alice('DELETE', `/${home}`);
    expect(await accounts.chooseCodex('bob', 'any')).toBe('default');
});

it('coding_start takes an account: a Claude account runs Claude Code on that subscription', async () => {
    const world = await setup({ subscription: true });
    const alice = as(world, 'alice');
    await alice('POST', '', { provider: 'claude', label: 'Claude' });
    const start = (input: Record<string, unknown>) =>
        world.tool('coding_start')({ repository: REPO, task: 'Fix it', ...input });
    expect(await start({ account: 'default', model: 'byo:byo-chatgpt' })).toMatchObject({
        status: 'refused',
        code: 'coding.account_conflict',
    });
    expect(await start({ account: 'default', claudeAccount: 'ca_0000000000000000' })).toMatchObject({
        status: 'refused',
        code: 'coding.account_conflict',
    });
    const started = await world.started({ account: 'default' });
    const session = world.service.sessions.get(started.session!.id)!;
    expect(session).toMatchObject({ subscription: true, claudeAccountId: 'default', harness: 'claude-code' });
});

it('reuses a pending start only on the same account: shared models, each Codex and Claude account apart, a legacy record meaning default', async () => {
    const world = await setup({ subscription: true });
    const alice = as(world, 'alice');
    const work = (await alice('POST', '', { provider: 'codex', label: 'Work' })).body!.id as string;
    const home = (await alice('POST', '', { provider: 'codex', label: 'Home' })).body!.id as string;
    await signIn(alice, work);
    await signIn(alice, home);
    await alice('POST', '', { provider: 'claude', label: 'Claude' });
    const other = (await alice('POST', '', { provider: 'claude', label: 'Claude two' })).body!.id as string;
    // As if Claude Code had checked it signed in (its sign-in runs in the sandbox).
    world.connection
        .prepare("UPDATE coding_claude_accounts SET status='unknown' WHERE personId=? AND id=?")
        .run('alice', other);
    const ask = async (input: Record<string, unknown>) => {
        const asked = await world.tool('coding_start')({ repository: REPO, task: 'Fix it', ...input });
        expect(asked, JSON.stringify({ input, asked })).toMatchObject({ status: 'pending_approval' });
        return (asked.approval as { id: string }).id;
    };
    const payloadOf = (id: string) =>
        JSON.parse(
            (
                world.workspace.db.prepare('SELECT payload FROM approval_requests WHERE id=?').get(id) as {
                    payload: string;
                }
            ).payload,
        ) as Record<string, unknown>;
    const drop = (id: string, field: string) =>
        world.workspace.db
            .prepare('UPDATE approval_requests SET payload=json_remove(payload, ?) WHERE id=?')
            .run(`$.${field}`, id);
    // At most 3 starts wait at once: each step denies what it asked.
    const deny = async (...ids: string[]) => {
        for (const id of ids) {
            await world.platform.approvals.decide(id, 'alice', false);
        }
    };
    // One harness throughout: only the account tells these apart.
    const shared = await ask({ harness: 'opencode' });
    const onWork = await ask({ harness: 'opencode', account: work });
    expect(onWork).not.toBe(shared);
    expect(payloadOf(onWork)).toMatchObject({ plan: CHATGPT_KIND, planConnection: work.slice('codex:'.length) });
    expect(await ask({ harness: 'opencode', account: work })).toBe(onWork);
    const onHome = await ask({ harness: 'opencode', account: home });
    expect(new Set([shared, onWork, onHome]).size).toBe(3);
    expect(await ask({ harness: 'opencode' })).toBe(shared);
    await deny(shared, onWork, onHome);
    // The other way round: a pending plan start isn't a shared one.
    const planFirst = await ask({ harness: 'opencode', account: home });
    const sharedAfter = await ask({ harness: 'opencode' });
    expect(sharedAfter).not.toBe(planFirst);
    await deny(planFirst, sharedAfter);
    // A legacy plan record names no connection: it is `default`, not Work.
    const legacy = await ask({ harness: 'opencode', account: work });
    drop(legacy, 'planConnection');
    const onWorkAgain = await ask({ harness: 'opencode', account: work });
    expect(onWorkAgain).not.toBe(legacy);
    await deny(legacy, onWorkAgain);
    // Claude: each account its own; a legacy record naming none is `default`.
    const onDefault = await ask({ account: 'default' });
    drop(onDefault, 'claudeAccount');
    expect(payloadOf(onDefault).claudeAccount).toBeUndefined();
    expect(await ask({ account: other })).not.toBe(onDefault);
    expect(await ask({ account: 'default' })).toBe(onDefault);
});

it('refuses a start on an account whose removal is under way, and the removal finishes', async () => {
    const world = await setup();
    const alice = as(world, 'alice');
    const work = (await alice('POST', '', { provider: 'codex', label: 'Work' })).body!.id as string;
    await signIn(alice, work);
    const asked = await world.tool('coding_start')({ repository: REPO, task: 'Fix it', account: work });
    expect(asked).toMatchObject({ status: 'pending_approval' });
    // The removal passes its in-use check, then waits on ChatGPT's revocation.
    fake.state.revokeDelayMs = 400;
    const removal = alice('DELETE', `/${work}`);
    await eventually(() => fake.requests.some((request) => request.path === '/oauth/revoke'));
    // Meanwhile the person approves the start on that account.
    await world.platform.approvals.decide((asked.approval as { id: string }).id, 'alice', true).catch(() => undefined);
    expect(await removal).toMatchObject({ status: 200, body: { deleted: true } });
    // No session runs on the removed account.
    expect(world.service.sessions.ofPerson('alice', 5).filter((session) => session.state !== 'ended')).toEqual([]);
    expect(await alice('GET', `/${work}`)).toMatchObject({ status: 404 });
});

it('refuses a start whose account was removed, all the way through, between its plan check and its session', async () => {
    const world = await setup();
    const alice = as(world, 'alice');
    const work = (await alice('POST', '', { provider: 'codex', label: 'Work' })).body!.id as string;
    await signIn(alice, work);
    const asked = await world.tool('coding_start')({ repository: REPO, task: 'Fix it', account: work });
    expect(asked).toMatchObject({ status: 'pending_approval' });
    // The approval's plan check passes; then the whole removal runs (its
    // in-use check finds no session yet) before the session's row is made.
    const inference = world.platform.inference;
    const planFor = inference.personalCodingPlanFor.bind(inference);
    let removal: Awaited<ReturnType<typeof alice>> | undefined;
    vi.spyOn(inference, 'personalCodingPlanFor').mockImplementationOnce(async (...args) => {
        const plan = await planFor(...args);
        removal = await alice('DELETE', `/${work}`);
        return plan;
    });
    const approval = (asked.approval as { id: string }).id;
    const decided = await world.platform.approvals.decide(approval, 'alice', true).catch((error: unknown) => error);
    expect(removal).toMatchObject({ status: 200, body: { deleted: true } });
    expect(await alice('GET', `/${work}`)).toMatchObject({ status: 404 });
    // No sandbox, grant or live session on the removed account.
    const sessions = world.service.sessions.ofPerson('alice', 5).filter((session) => session.approvalId === approval);
    expect(sessions.filter((session) => session.state !== 'ended')).toEqual([]);
    expect(sessions.every((session) => session.grantId === null)).toBe(true);
    expect(JSON.stringify(decided ?? null) + String(decided)).not.toContain('started on');
});

it('keeps nothing of a sign-in that finishes on another runtime after its account was removed, default included', async () => {
    const world = await setup({ runtimes: 2 });
    const other = world.other!;
    other.inference.register(chatGptKind({ endpoints: fake.endpoints, fetch: realFetch }));
    const alice = as(world, 'alice');
    const inference = world.platform.inference;
    const poll = async (platform: typeof inference) => {
        let step = await platform.connect('alice', CHATGPT_KIND, {});
        for (let n = 0; n < 5 && step.state === 'pending'; n++) {
            await new Promise((resolve) => setTimeout(resolve, 1_100));
            step = await platform.connect('alice', CHATGPT_KIND, {});
        }
        return step;
    };
    // The person's first ChatGPT connection, `default`, signed in on this runtime.
    fake.state.device = 'pending';
    expect(await inference.connect('alice', CHATGPT_KIND, {})).toMatchObject({ state: 'pending' });
    fake.state.device = 'approved';
    expect(await poll(inference)).toEqual({ state: 'connected' });
    expect(await alice('GET', '/codex:default')).toMatchObject({ status: 200, body: { status: 'signed-in' } });
    // It signs in again on the other runtime; ChatGPT is slow to answer the approved code.
    fake.state.device = 'pending';
    expect(await other.inference.connect('alice', CHATGPT_KIND, {})).toMatchObject({ state: 'pending' });
    fake.state.device = 'approved';
    fake.state.deviceDelayMs = 500;
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const since = Date.now();
    const late = other.inference.connect('alice', CHATGPT_KIND, {});
    await eventually(() =>
        fake.requests.some((request) => request.path === '/api/accounts/deviceauth/token' && request.at >= since),
    );
    // Removed here while that answer is on its way.
    expect(await alice('DELETE', '/codex:default')).toMatchObject({ status: 200, body: { deleted: true } });
    expect(await late).toMatchObject({ state: 'error' });
    // Nothing came back: no connection, and every refresh token ChatGPT issued is revoked.
    expect(await alice('GET', '/codex:default')).toMatchObject({ status: 404 });
    expect(await inference.store.connection('alice', CHATGPT_KIND, 'default')).toBeUndefined();
    expect(fake.state.refreshTokens.size).toBe(0);
    expect(fake.state.revoked).toHaveLength(2);
});

import { createECDH, randomBytes, type ECDH } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import ece from 'http_ece';
import { afterEach, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';
import { applyConnectionPragmas } from '@socio/data/sqlite-pragmas';
import type { ApprovalStatus } from '@socio/shared/approvals';
import { APP_POLICY_DEFAULTS } from '@socio/shared/device-sign-in';
import { dotAvatarPath } from '@socio/shared/mascot';
import type { PushPayload } from '@socio/shared/notifications';
import type { User } from '@socio/shared/types';

import type { PendingListener, ResolvedListener } from '../src/server/approvals/contract.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';
import type { PlatformConfig } from '../src/server/composition/config.js';
import { approvalPush, approvalPushes, approvalResolvedPush } from '../src/server/notifications/approval-pushes.js';
import { render } from '../src/server/notifications/channel.js';
import type { PersonNotice } from '../src/server/notifications/contract.js';
import { sqliteNotificationRepositories } from '../src/server/notifications/infra/sqlite/index.js';

import { englishT } from './helpers/server-text.js';
import { testDatabase, testDatabaseFile } from './helpers/test-database.js';
import { makeTestRuntime } from './helpers/test-runtime.js';

const SECRET = 'approval-pushes-test-secret-0123456789abcdef';
const ORIGIN = 'https://brain.example';
const USERS: User[] = [
    { id: 'alice', name: 'Alice', role: 'admin' },
    { id: 'bob', name: 'Bob', role: 'member' },
];
const SUMMARY = 'Create dataset “Prices”';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
    for (const step of cleanup.splice(0).reverse()) {
        await step();
    }
    vi.restoreAllMocks();
});

/** A push service on loopback: records each push, answers `status`. */
async function fakePushService() {
    const pushes: { path: string; headers: IncomingHttpHeaders; body: Buffer }[] = [];
    let status = 201;
    const server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
            pushes.push({ path: request.url ?? '', headers: request.headers, body: Buffer.concat(chunks) });
            response.writeHead(status).end();
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));
    const { port } = server.address() as AddressInfo;
    return { base: `http://127.0.0.1:${port}`, pushes, answer: (next: number) => (status = next) };
}

/** A device's subscription: its own key pair and auth secret. */
function deviceKeys() {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const auth = randomBytes(16);
    return {
        ecdh,
        auth,
        keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
    };
}

const decrypt = (body: Buffer, ecdh: ECDH, auth: Buffer) =>
    JSON.parse(
        ece
            .decrypt(body, { version: 'aes128gcm', privateKey: ecdh, authSecret: auth.toString('base64url') })
            .toString('utf8'),
    ) as PushPayload;

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

async function setup(config: Partial<PlatformConfig> = {}) {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const push = await fakePushService();
    const { store, workspace, platform, app, dispose } = await makeTestRuntime({
        config: {
            apiKey: '',
            model: '',
            sessionSecret: SECRET,
            appOrigin: ORIGIN,
            push: { hosts: ['127.0.0.1'], allowHttp: true },
            ...config,
        },
        app: { auth: { provider: new MockAuthProvider(USERS, SECRET), secureCookies: false } },
    });
    cleanup.push(dispose);
    for (const user of USERS) {
        workspace.recordUser(user);
    }
    const dot = workspace.dots()[0]!;
    const thread = workspace.bindThread('origin', dot.id, 'Chat', 'alice');
    platform.approvals.register({
        capability: 'test.dataset',
        label: 'Create a dataset',
        description: 'Creates a dataset for its person.',
        execute: () => 'Created.',
    });
    const phones = new Map<string, ReturnType<typeof deviceKeys>>();
    for (const user of USERS) {
        const keys = deviceKeys();
        phones.set(user.id, keys);
        await platform.notifications.push.subscribe(user.id, {
            endpoint: `${push.base}/push/${user.id}`,
            ...keys.keys,
            device: 'Socio app on iOS',
        });
    }
    /** The pushes one person's phone got, decrypted. */
    const received = (userId: string) => {
        const keys = phones.get(userId)!;
        return push.pushes
            .filter((sent) => sent.path === `/push/${userId}`)
            .map((sent) => decrypt(sent.body, keys.ecdh, keys.auth));
    };
    const ask = (overrides: { userId?: string; summary?: string } = {}) =>
        platform.approvals.request({
            userId: 'alice',
            dotId: dot.id,
            capability: 'test.dataset',
            summary: SUMMARY,
            details: ['Columns: item, price'],
            payload: { name: 'Prices' },
            threadId: thread.id,
            ...overrides,
        });
    const as = async (userId: string) => {
        const login = await app.request('/api/auth/mock/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId }),
        });
        const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
        return (path: string, init: RequestInit = {}) =>
            app.request(path, { ...init, headers: { cookie, ...(init.headers as Record<string, string>) } });
    };
    return { store, workspace, platform, push, dot, thread, received, ask, as };
}

it('pushes a waiting approval to its person only, tagged and linked to the approval', async () => {
    const f = await setup();
    const outcome = await f.ask();
    expect(outcome.status).toBe('pending_approval');
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(1));
    expect(f.received('alice')[0]).toEqual({
        kind: 'message',
        title: `${f.dot.name} needs your approval`,
        body: SUMMARY,
        link: `/approvals/${outcome.id}`,
        icon: `${ORIGIN}${dotAvatarPath(f.dot)}`,
        tag: `approval:${outcome.id}`,
    });
    // One topic per approval: a push still waiting for an offline device is replaced, not added.
    expect(f.push.pushes[0]!.headers.topic).toMatch(/^[A-Za-z0-9_-]{32}$/);
    // Nobody else decides it, so nobody else hears of it.
    await settle();
    expect(f.received('bob')).toEqual([]);
    expect(f.push.pushes).toHaveLength(1);
    const recorded = f.workspace.db
        .prepare('SELECT userId, dotId, trigger, causeId, link FROM notifications')
        .all() as Record<string, unknown>[];
    expect(recorded).toEqual([
        {
            userId: 'alice',
            dotId: f.dot.id,
            trigger: 'approval_requested',
            causeId: outcome.id,
            link: `/approvals/${outcome.id}`,
        },
    ]);
    // Denying it replaces the push: the same tag and link, saying so.
    await f.platform.approvals.decide(outcome.id, 'alice', false);
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(2));
    expect(f.received('alice')[1]).toEqual({
        kind: 'message',
        title: `You denied ${f.dot.name}’s request`,
        body: SUMMARY,
        link: `/approvals/${outcome.id}`,
        icon: `${ORIGIN}${dotAvatarPath(f.dot)}`,
        tag: `approval:${outcome.id}`,
    });
    expect(f.push.pushes[1]!.headers.topic).toBe(f.push.pushes[0]!.headers.topic);
    await settle();
    expect(f.push.pushes).toHaveLength(2);
    expect(f.received('bob')).toEqual([]);
});

it('replaces the push when the request is approved, even from the chat that asked', async () => {
    const f = await setup();
    const outcome = await f.ask();
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(1));
    // The person opens the chat on the computer and approves there: the
    // phone's push is replaced all the same.
    const alice = await f.as('alice');
    await alice('/api/state', { headers: { 'X-CB-Presence': `tab-aaaaaaaa /chats/${f.thread.id}` } });
    expect((await f.platform.approvals.decide(outcome.id, 'alice', true)).status).toBe('approved');
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(2));
    expect(f.received('alice')[1]).toMatchObject({
        title: `You approved ${f.dot.name}’s request`,
        body: SUMMARY,
        link: `/approvals/${outcome.id}`,
        tag: `approval:${outcome.id}`,
    });
    // Not a toast in the app: it only replaces the push.
    const toasts = f.workspace.db.prepare('SELECT COUNT(*) AS n FROM notification_in_app').get() as { n: number };
    expect(toasts.n).toBe(0);
    // Deciding again is refused and sends nothing more.
    await expect(f.platform.approvals.decide(outcome.id, 'alice', false)).rejects.toThrow();
    await settle();
    expect(f.push.pushes).toHaveLength(2);
});

it('replaces the push when the request expires, and when its socio is deleted', async () => {
    const f = await setup();
    const first = await f.ask();
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(1));
    expect(await f.platform.approvals.expire(Date.now() + 8 * 86_400_000)).toBe(1);
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(2));
    expect(f.received('alice')[1]).toMatchObject({
        title: `${f.dot.name}’s request expired`,
        body: SUMMARY,
        tag: `approval:${first.id}`,
    });
    // A later sweep finds nothing to expire, and sends nothing.
    expect(await f.platform.approvals.expire(Date.now() + 9 * 86_400_000)).toBe(0);
    await settle();
    expect(f.push.pushes).toHaveLength(2);

    // Its socio deleted: its waiting requests expire, and each push is replaced.
    const second = await f.ask({ summary: 'Create dataset “Costs”' });
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(3));
    await f.platform.approvals.forgetDot(f.dot.id);
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(4));
    expect(f.received('alice')[3]).toMatchObject({
        title: `${f.dot.name}’s request expired`,
        body: 'Create dataset “Costs”',
        link: `/approvals/${second.id}`,
        tag: `approval:${second.id}`,
    });
    await settle();
    expect(f.push.pushes).toHaveLength(4);
});

it('sends no settled push when the waiting one never went out', async () => {
    const f = await setup();
    // Looking at the chat that asked: its card is there, no push.
    const alice = await f.as('alice');
    await alice('/api/state', { headers: { 'X-CB-Presence': `tab-aaaaaaaa /chats/${f.thread.id}` } });
    const seen = await f.ask();
    await settle();
    await f.platform.approvals.decide(seen.id, 'alice', true);
    await settle();
    expect(f.push.pushes).toHaveLength(0);
    // Decided by a bypass: it never waited.
    await f.platform.approvals.setPolicy('alice', f.dot.id, 'test.dataset', 'bypass');
    expect((await f.ask({ summary: 'Create dataset “Costs”' })).status).toBe('approved');
    await settle();
    expect(f.push.pushes).toHaveLength(0);
});

it('sends each push once with a second listener on the same service and connection', async () => {
    const f = await setup();
    // The same listeners again over the same tables, as a second runtime
    // sharing the database would register them.
    approvalPushes({
        approvals: f.platform.approvals,
        notifier: f.platform.notifications,
        workspace: { isDeactivated: () => false, dot: (id) => f.workspace.dot(id) },
        ledger: f.platform.notifications.approvalPushes,
        textShown: () => true,
        log: () => {},
    });
    const outcome = await f.ask();
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(1));
    await settle();
    expect(f.received('alice')).toHaveLength(1);
    await f.platform.approvals.decide(outcome.id, 'alice', true);
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(2));
    await settle();
    expect(f.received('alice').map((payload) => payload.title)).toEqual([
        `${f.dot.name} needs your approval`,
        `You approved ${f.dot.name}’s request`,
    ]);
});

it('sends one push per approval: none for a bypass, none for a request answered with the waiting one', async () => {
    const f = await setup();
    await f.platform.approvals.setPolicy('alice', f.dot.id, 'test.dataset', 'bypass');
    expect((await f.ask()).status).toBe('approved');
    await settle();
    expect(f.push.pushes).toHaveLength(0);

    f.platform.approvals.register({
        capability: 'test.use',
        label: 'Use once',
        description: 'Used once by its binding.',
        consumable: true,
    });
    const bound = {
        userId: 'alice',
        dotId: f.dot.id,
        capability: 'test.use',
        summary: 'Send the invoice',
        payload: {},
        binding: { digest: 'digest-1', bindingId: 'binding-1' },
    };
    const first = await f.platform.approvals.requestBound(bound);
    const again = await f.platform.approvals.requestBound(bound);
    expect(again).toMatchObject({ status: 'bound', id: first.id });
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(1));
    await settle();
    expect(f.received('alice')).toMatchObject([{ tag: `approval:${first.id}`, body: 'Send the invoice' }]);
});

it('keeps the request’s words out when the person chose private notifications', async () => {
    const f = await setup();
    f.workspace.setPreferences('alice', { notifications: { push: { enabled: true, content: 'private' } } });
    const outcome = await f.ask();
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(1));
    const [payload] = f.received('alice');
    expect(payload).toMatchObject({
        title: `${f.dot.name} needs you`,
        link: `/approvals/${outcome.id}`,
        tag: `approval:${outcome.id}`,
    });
    expect(JSON.stringify(payload)).not.toMatch(/Prices|dataset|approval needed|needs your approval/i);
    // The settled push says only how: no request text.
    await f.platform.approvals.decide(outcome.id, 'alice', false);
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(2));
    expect(f.received('alice')[1]).toMatchObject({
        title: `You denied ${f.dot.name}’s request`,
        body: '',
        tag: `approval:${outcome.id}`,
    });
    expect(JSON.stringify(f.received('alice')[1])).not.toMatch(/Prices|dataset/i);
});

it('follows the workspace’s notification text policy: the admin’s choice over the server’s', async () => {
    // The server's policy keeps text out.
    const f = await setup({ appPolicy: { ...APP_POLICY_DEFAULTS, notificationText: false } });
    const hidden = await f.ask();
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(1));
    const [quiet] = f.received('alice');
    expect(quiet).toMatchObject({ title: `${f.dot.name} needs you`, tag: `approval:${hidden.id}` });
    expect(JSON.stringify(quiet)).not.toMatch(/Prices|dataset|needs your approval/i);

    // An admin turns text on: it shows, read at the next send.
    await f.store.updateSettings({ appPolicy: { notificationText: true } });
    await f.ask({ summary: 'Create dataset “Costs”' });
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(2));
    expect(f.received('alice')[1]).toMatchObject({
        title: `${f.dot.name} needs your approval`,
        body: 'Create dataset “Costs”',
    });

    // And off again.
    await f.store.updateSettings({ appPolicy: { notificationText: false } });
    await f.ask({ summary: 'Create dataset “Taxes”' });
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(3));
    expect(JSON.stringify(f.received('alice')[2])).not.toMatch(/Taxes|dataset|needs your approval/i);
});

it('sends nothing while the person looks at the chat that asked: its card is there', async () => {
    const f = await setup();
    const alice = await f.as('alice');
    await alice('/api/state', { headers: { 'X-CB-Presence': `tab-aaaaaaaa /chats/${f.thread.id}` } });
    await f.ask();
    await settle();
    expect(f.push.pushes).toHaveLength(0);
});

it('never fails or holds up the request when the push fails', async () => {
    const f = await setup();
    f.push.answer(500);
    const outcome = await f.ask();
    expect(outcome.status).toBe('pending_approval');
    await vi.waitFor(() => expect(f.push.pushes.length).toBeGreaterThan(0));
    await settle();
    // Still waiting for the person, and decided as usual.
    expect((await f.platform.approvals.get(outcome.id, 'alice')).status).toBe('pending');
    const tried = f.push.pushes.length;
    expect((await f.platform.approvals.decide(outcome.id, 'alice', true)).status).toBe('approved');
    // The waiting push never arrived: nothing to replace.
    await settle();
    expect(f.push.pushes).toHaveLength(tried);
});

// ── The listener alone ──────────────────────────────────────────────────

const VIEW = { id: 'ap-1', dotId: 'dot-1', dotName: 'Sebas', summary: SUMMARY };

function listener(
    options: {
        deactivated?: boolean;
        textShown?: boolean;
        fail?: boolean;
        /** Holds each send until released. */
        hold?: boolean;
        /** Its own connection to this database file (a runtime of its own); else a private one. */
        file?: string;
    } = {},
) {
    /** The approval's status as the approvals read it: settled as `settle` is called. */
    let status: ApprovalStatus = 'pending';
    let pending: PendingListener | undefined;
    let resolved: ResolvedListener | undefined;
    const sent: PersonNotice[] = [];
    const held: Array<() => void> = [];
    let failing = options.fail ?? false;
    const log = vi.fn();
    const db = options.file ? new DatabaseSync(options.file) : testDatabase();
    if (options.file) {
        applyConnectionPragmas(db, {});
    }
    cleanup.push(() => db.close());
    approvalPushes({
        approvals: {
            onPending: (next) => (pending = next),
            onResolved: (next) => (resolved = next),
            get: async (id) => ({ ...VIEW, id, status }) as never,
        },
        notifier: {
            notifyPerson: async (notice) => {
                if (failing) {
                    throw new Error('push relay down');
                }
                if (options.hold) {
                    await new Promise<void>((resolve) => held.push(resolve));
                }
                sent.push(notice);
                return { presence: 'away', channels: [{ channel: 'push', sent: 1, failed: 0 }] };
            },
        },
        workspace: { isDeactivated: () => options.deactivated ?? false, dot: () => undefined },
        ledger: sqliteNotificationRepositories(sqliteData(db)).approvalPushes,
        textShown: () => options.textShown ?? true,
        log,
    });
    return {
        fire: (view = VIEW) => pending!(view as never, { userId: 'alice', threadId: 'chat-1' }),
        settle: (settled: 'approved' | 'denied' | 'expired', view = VIEW) => {
            // The decision has committed before its listeners hear of it.
            status = settled;
            resolved!(
                { id: view.id, userId: 'alice', dotId: view.dotId, summary: view.summary, threadId: 'chat-1' },
                { status: settled, by: settled === 'expired' ? 'platform' : 'alice', at: 1 },
            );
        },
        release: () => held.splice(0).forEach((go) => go()),
        breakIt: () => (failing = true),
        held,
        sent,
        log,
    };
}

it('sends on a later turn, never inside the request, and only logs a failure', async () => {
    const quiet = listener();
    quiet.fire();
    // Nothing yet: the request returns first.
    expect(quiet.sent).toEqual([]);
    await vi.waitFor(() => expect(quiet.sent).toHaveLength(1));

    const failing = listener({ fail: true });
    expect(() => failing.fire()).not.toThrow();
    await vi.waitFor(() => expect(failing.log).toHaveBeenCalledTimes(1));
    // The line names neither the person nor the request.
    expect(failing.log.mock.calls[0]![0]).not.toMatch(/alice|ap-1|Prices/);
});

it('tells only the person the request waits for, and nobody who was deactivated', async () => {
    const live = listener();
    live.fire();
    await vi.waitFor(() => expect(live.sent).toHaveLength(1));
    expect(live.sent[0]).toMatchObject({
        userId: 'alice',
        threadId: 'chat-1',
        dotId: 'dot-1',
        trigger: 'approval_requested',
        causeId: 'ap-1',
        from: 'Sebas',
        message: SUMMARY,
        path: '/approvals/ap-1',
        tag: 'approval:ap-1',
        channels: ['push'],
        titleOnly: true,
    });
    expect(live.sent[0]!.hideText).toBeUndefined();

    const gone = listener({ deactivated: true });
    gone.fire();
    await settle();
    expect(gone.sent).toEqual([]);
});

it('replaces a push that was on its way when its request was settled, once it went out', async () => {
    const slow = listener({ hold: true });
    slow.fire();
    await vi.waitFor(() => expect(slow.held).toHaveLength(1));
    // Denied on the computer while the phone's push is still being sent.
    slow.settle('denied');
    await settle();
    expect(slow.sent).toEqual([]);
    slow.release();
    await vi.waitFor(() => expect(slow.held).toHaveLength(1));
    slow.release();
    await vi.waitFor(() => expect(slow.sent).toHaveLength(2));
    expect(slow.sent.map((notice) => [notice.trigger, notice.tag, notice.path])).toEqual([
        ['approval_requested', 'approval:ap-1', '/approvals/ap-1'],
        ['approval_resolved', 'approval:ap-1', '/approvals/ap-1'],
    ]);
    expect(slow.sent[1]).toMatchObject({ replaces: true, safeTitle: true, titleOnly: true, channels: ['push'] });
    const title = slow.sent[1]!.title;
    expect(typeof title === 'string' ? title : title(englishT)).toBe('You denied Sebas’s request');
});

it('sends no waiting push for a request settled before its push was claimed', async () => {
    const late = listener();
    // Both heard in one turn: the settling claims first.
    late.settle('expired');
    late.fire();
    await settle();
    expect(late.sent).toEqual([]);
});

it('sends nothing for a request settled in the turn it was asked', async () => {
    const quick = listener();
    // Reported waiting, then settled, before either listener ran.
    quick.fire();
    quick.settle('denied');
    await settle();
    expect(quick.sent).toEqual([]);
});

it('sends each push once across runtimes on one database, and after a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'approval-pushes-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = testDatabaseFile(join(dir, 'socio.db'));
    // Two runtimes during a deploy, each with its connection, both hear the request.
    const one = listener({ file });
    const two = listener({ file });
    one.fire();
    two.fire();
    await vi.waitFor(() => expect(one.sent.length + two.sent.length).toBe(1));
    await settle();
    expect(one.sent.length + two.sent.length).toBe(1);

    // Restarted: a new runtime on the file hears the settling, and replaces the push once.
    const restarted = listener({ file });
    const again = listener({ file });
    restarted.settle('approved');
    again.settle('approved');
    await vi.waitFor(() => expect(restarted.sent.length + again.sent.length).toBe(1));
    await settle();
    expect([...restarted.sent, ...again.sent].map((notice) => notice.trigger)).toEqual(['approval_resolved']);
    expect(one.sent.length + two.sent.length).toBe(1);
});

it('only logs a settled push that fails, naming nobody', async () => {
    const breaking = listener();
    breaking.fire();
    await vi.waitFor(() => expect(breaking.sent).toHaveLength(1));
    breaking.breakIt();
    expect(() => breaking.settle('approved')).not.toThrow();
    await vi.waitFor(() => expect(breaking.log).toHaveBeenCalledTimes(1));
    expect(breaking.log.mock.calls[0]![0]).toBe('Approvals: the push for a settled request could not be sent.');
    // Settled once: a second report of it sends nothing.
    breaking.settle('approved');
    await settle();
    expect(breaking.log).toHaveBeenCalledTimes(1);
    expect(breaking.sent).toHaveLength(1);
});

it('names a socio that is gone "The socio" in its settled push', () => {
    const notice = approvalResolvedPush({ id: 'ap-1', dotId: 'gone', summary: SUMMARY }, 'alice', 'expired', {
        workspace: { isDeactivated: () => false, dot: () => undefined },
        textShown: () => true,
    });
    const title = typeof notice.title === 'string' ? notice.title : notice.title(englishT);
    expect(title).toBe('The socio’s request expired');
    expect(notice).toMatchObject({ tag: 'approval:ap-1', path: '/approvals/ap-1', message: SUMMARY });
});

it('renders an approval push with its text, or only "<socio> needs you" under the policy or the person’s choice', () => {
    const notice = approvalPush(
        { ...VIEW, id: 'a/b' },
        { userId: 'alice', threadId: null },
        {
            workspace: { isDeactivated: () => false, dot: () => undefined },
            textShown: () => false,
        },
    );
    expect(notice).toMatchObject({ path: '/approvals/a%2Fb', tag: 'approval:a/b', hideText: true });
    expect(notice.threadId).toBeUndefined();
    const title = typeof notice.title === 'string' ? notice.title : notice.title(englishT);
    const input = {
        from: notice.from,
        title,
        message: SUMMARY,
        path: notice.path,
        tag: notice.tag,
        titleOnly: true,
    };
    expect(render(input, 'message', ORIGIN, englishT)).toMatchObject({
        title: 'Sebas needs your approval',
        body: SUMMARY,
        url: `${ORIGIN}/approvals/a%2Fb`,
        tag: 'approval:a/b',
    });
    for (const rendered of [
        render({ ...input, hideText: true }, 'message', ORIGIN, englishT),
        render(input, 'private', ORIGIN, englishT),
    ]) {
        expect(rendered.title).toBe('Sebas needs you');
        expect(`${rendered.title} ${rendered.body}`).not.toMatch(/Prices|dataset|approval/i);
    }
});

it('pushes a request without working out what it would touch: only its card shows that', async () => {
    const f = await setup();
    const affects = vi.fn(async () => ({ link: '/data/datasets/d1', dashboards: [], more: 0 }));
    f.platform.approvals.register({
        capability: 'test.touch',
        label: 'Touch it',
        description: 'Touches something.',
        execute: () => 'Touched.',
        affects,
    });
    const { id } = await f.platform.approvals.request({
        userId: 'alice',
        dotId: f.dot.id,
        capability: 'test.touch',
        summary: 'Touch it',
        payload: {},
    });
    await vi.waitFor(() => expect(f.received('alice')).toHaveLength(1));
    await settle();
    expect(affects).not.toHaveBeenCalled();
    await f.platform.approvals.get(id, 'alice', { onCard: true });
    expect(affects).toHaveBeenCalledTimes(1);
});

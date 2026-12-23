// Comments' @mentions of workspace members (CB-542): what a comment keeps
// (the picker's picks its text still names, by id), who may be mentioned
// (never a non-member, a deactivated person, a service account or the
// author), one notice per person per comment across edits, the board API
// with a service key, and the picker's list.
import { afterEach, expect, it, vi } from 'vitest';

import type { IssueComment, IssueDetail, IssueMentionPeople } from '@socio/shared/issues/issue-types';
import type { User } from '@socio/shared/types';

import { MockAuthProvider } from '../src/server/auth/mock.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
    vi.restoreAllMocks();
});

const USERS: User[] = [
    { id: 'alice', name: 'Alice', role: 'admin' },
    { id: 'bob', name: 'Bob', role: 'member' },
];
/** Members who never sign in here; Dana is deactivated. */
const OTHERS: User[] = [
    { id: 'carol', name: 'Carol Lima', role: 'member' },
    { id: 'dana', name: 'Dana', role: 'member' },
];

async function fixture() {
    const { app, workspace, platform, dispose } = await makeTestRuntime({
        config: { baseUrl: '', apiKey: '', model: '', runtimeUrl: '' },
        app: { auth: { provider: new MockAuthProvider(USERS, 'secret-0123456789abcdef-xyz'), secureCookies: false } },
    });
    cleanup.push(dispose);
    for (const user of [...USERS, ...OTHERS]) {
        workspace.recordUser(user);
    }
    workspace.useDeactivated(() => ['dana']);
    const send = vi.fn(async () => ({ outcome: 'sent' as const }));
    platform.notifications.register({
        id: 'fixture',
        label: 'Fixture',
        targets: (userId) => [{ id: `target-${userId}`, label: 'Fixture' }],
        send,
    });
    for (const user of [...USERS, ...OTHERS]) {
        workspace.setPreferences(user.id, { notifications: { fixture: { enabled: true, content: 'message' } } });
    }
    const request =
        (headers: Record<string, string>) =>
        (path: string, method = 'GET', body?: unknown) =>
            app.request(`/api${path}`, {
                method,
                headers: { ...headers, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
    const as = async (userId: string) => {
        const login = await app.request('/api/auth/mock/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId }),
        });
        return request({ cookie: login.headers.get('set-cookie')!.split(';')[0]! });
    };
    const issue = await platform.board.issues.create({ title: 'Login page is slow' }, 'alice');
    const deliver = async () => {
        await platform.board.mentions.flush(platform.notifications);
        expect(await platform.notifications.waitForAppDeliveries()).toBe(true);
    };
    /** Who was sent a notice, in order. */
    const told = () => send.mock.calls.map((call) => (call as unknown[])[0] as string);
    const count = (table: string) =>
        Number(Object.values(workspace.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get()!)[0]);
    return {
        app,
        workspace,
        platform,
        request,
        issue,
        send,
        told,
        count,
        deliver,
        alice: await as('alice'),
        bob: await as('bob'),
    };
}
const json = async <T>(response: Response | Promise<Response>) => (await (await response).json()) as T;
const bob = { userId: 'bob', label: 'Bob' };
const carol = { userId: 'carol', label: 'Carol Lima' };

it('keeps a pick its text names, by id, and shows it on the comment with the member’s name', async () => {
    const f = await fixture();
    const response = await f.alice(`/issues/${f.issue.number}/comments`, 'POST', {
        body: 'Thanks @Bob, and @Carol Lima for the trace.',
        mentions: [bob, carol],
    });
    expect(response.status).toBe(201);
    const comment = await json<IssueComment>(response);
    expect(comment.mentions).toEqual([bob, carol]);
    const detail = await json<IssueDetail>(f.bob(`/issues/${f.issue.number}`));
    expect(detail.comments[0]!.mentions).toEqual([bob, carol]);
    expect(detail.users).toMatchObject({ bob: 'Bob', carol: 'Carol Lima' });
});

it('mentions nobody for text alone, a label that is not the name, an email address or a pick the text lost', async () => {
    const f = await fixture();
    const post = (body: string, mentions?: unknown) =>
        json<IssueComment>(f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body, mentions }));
    // Typed, never picked.
    expect((await post('Hi @Bob')).mentions).toBeUndefined();
    // Picked under another name.
    expect((await post('Hi @Robert', [{ userId: 'bob', label: 'Robert' }])).mentions).toBeUndefined();
    // Inside an email address.
    expect((await post('Write to ops@Bob', [bob])).mentions).toBeUndefined();
    // Picked, then deleted from the text.
    expect((await post('Never mind', [bob])).mentions).toBeUndefined();
    // `@Carol` is not `@Carol Lima`.
    expect((await post('Hi @Carol', [carol])).mentions).toBeUndefined();
    await f.deliver();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.count('issue_comment_mentions')).toBe(0);
    // Malformed picks are refused as any bad input is.
    expect(
        (await f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: 'x', mentions: [{ userId: 'bob' }] }))
            .status,
    ).toBe(400);
});

it('never mentions a non-member, a deactivated person, a service account, a socio or the author, and says nothing of why', async () => {
    const f = await fixture();
    const account = f.platform.serviceAccounts.create({ name: 'Deploy Bot', role: 'member' }, 'alice');
    f.workspace.recordUser({ id: account.id, name: 'Deploy Bot', role: 'member' });
    f.workspace.setPreferences(account.id, { notifications: { fixture: { enabled: true, content: 'message' } } });
    const picks = [
        { userId: 'zed', label: 'Zed' },
        { userId: 'dana', label: 'Dana' },
        { userId: account.id, label: 'Deploy Bot' },
        { userId: 'dot:helper', label: 'Helper' },
        { userId: 'alice', label: 'Alice' },
    ];
    const response = await f.alice(`/issues/${f.issue.number}/comments`, 'POST', {
        body: '@Zed @Dana @Deploy Bot @Helper @Alice please look',
        mentions: picks,
    });
    expect(response.status).toBe(201);
    const comment = await json<IssueComment>(response);
    expect(comment.mentions).toBeUndefined();
    // The answer is a comment like any other: nothing tells who is a member.
    expect(Object.keys(comment).sort()).toEqual([
        'authorId',
        'authorKind',
        'body',
        'createdAt',
        'editedAt',
        'id',
        'issueId',
    ]);
    await f.deliver();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.count('issue_mention_outbox')).toBe(0);
    // Nor are they offered by the picker.
    const people = await json<IssueMentionPeople>(f.alice('/issues/people'));
    expect(people.people).toEqual([
        { userId: 'bob', name: 'Bob' },
        { userId: 'carol', name: 'Carol Lima' },
    ]);
});

it('tells each person once per comment: an edit tells only those it adds, and taking a mention out and back tells nobody again', async () => {
    const f = await fixture();
    const created = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: 'Ping @Bob', mentions: [bob] }),
    );
    await f.deliver();
    expect(f.told()).toEqual(['bob']);
    const edit = (body: string, mentions?: unknown) =>
        f.alice(`/issues/${f.issue.number}/comments/${created.id}`, 'PATCH', { body, mentions });
    // Saved again with the same mention, the picks resent or not.
    expect((await json<IssueComment>(edit('Ping @Bob again', [bob]))).mentions).toEqual([bob]);
    expect((await json<IssueComment>(edit('Ping @Bob once more'))).mentions).toEqual([bob]);
    await f.deliver();
    expect(f.told()).toEqual(['bob']);
    // Carol added: only she hears.
    expect((await json<IssueComment>(edit('Ping @Bob and @Carol Lima', [carol]))).mentions).toEqual([bob, carol]);
    await f.deliver();
    expect(f.told()).toEqual(['bob', 'carol']);
    // Bob taken out, then picked again.
    expect((await json<IssueComment>(edit('Ping @Carol Lima'))).mentions).toEqual([carol]);
    expect((await json<IssueDetail>(f.bob(`/issues/${f.issue.number}`))).comments[0]!.mentions).toEqual([carol]);
    expect((await json<IssueComment>(edit('Ping @Carol Lima and @Bob', [bob]))).mentions).toEqual([carol, bob]);
    await f.deliver();
    expect(f.told()).toEqual(['bob', 'carol']);
    expect(f.count('notifications')).toBe(2);
});

it('keeps a mention through a rename, and a new pick is held to the name the person has now', async () => {
    const f = await fixture();
    const created = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: 'Ping @Bob', mentions: [bob] }),
    );
    f.workspace.recordUser({ id: 'bob', name: 'Robert', role: 'member' });
    const edited = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments/${created.id}`, 'PATCH', { body: 'Ping @Bob, fixed a typo' }),
    );
    expect(edited.mentions).toEqual([bob]);
    const stale = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: 'Hi @Bob', mentions: [bob] }),
    );
    expect(stale.mentions).toBeUndefined();
});

it('sends nothing for a mention the comment, the issue or the person lost before it went', async () => {
    const f = await fixture();
    const post = (body: string, mentions: unknown) =>
        json<IssueComment>(f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body, mentions }));
    const gone = await post('For @Bob', [bob]);
    await f.alice(`/issues/${f.issue.number}/comments/${gone.id}`, 'DELETE');
    await post('For @Carol Lima', [carol]);
    f.workspace.useDeactivated(() => ['dana', 'carol']);
    await f.deliver();
    expect(f.send).not.toHaveBeenCalled();
    // Claimed and dropped: a later pass sends nothing either.
    f.workspace.useDeactivated(() => ['dana']);
    await f.deliver();
    expect(f.send).not.toHaveBeenCalled();
    // A deleted issue's mentions go nowhere.
    const other = await f.platform.board.issues.create({ title: 'Second' }, 'alice');
    await json(f.alice(`/issues/${other.number}/comments`, 'POST', { body: 'Hey @Bob', mentions: [bob] }));
    await f.platform.board.issues.remove(other.number, 'alice');
    await f.deliver();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.count('issue_mention_outbox')).toBe(3);
});

it('takes mentions in the same encoding through the board API (a service key), and keeps the picker for people', async () => {
    const f = await fixture();
    const account = f.platform.serviceAccounts.create({ name: 'CI', role: 'member' }, 'alice');
    const { token } = f.platform.serviceAccounts.createKey(
        account.id,
        { name: 'k', scopes: ['issues:read', 'issues:write'], days: 30 },
        'alice',
    );
    const key = f.request({ Authorization: `Bearer ${token}` });
    const created = await key(`/issues/${f.issue.number}/comments`, 'POST', {
        body: 'Build failed, @Bob',
        mentions: [bob],
    });
    expect(created.status).toBe(201);
    const comment = await json<IssueComment>(created);
    expect(comment.mentions).toEqual([bob]);
    const edited = await key(`/issues/${f.issue.number}/comments/${comment.id}`, 'PATCH', {
        body: 'Build failed, @Bob and @Carol Lima',
        mentions: [carol],
    });
    expect((await json<IssueComment>(edited)).mentions).toEqual([bob, carol]);
    await f.deliver();
    expect(f.told().sort()).toEqual(['bob', 'carol']);
    // The picker's list is a signed-in person's.
    const refused = await key('/issues/people');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'issues.people_sign_in' });
    expect((await json<IssueMentionPeople>(f.bob('/issues/people'))).people.map((p) => p.userId)).toEqual([
        'alice',
        'carol',
    ]);
});

it('writes the notice by key with its values, links the issue and never names the author when they mention themselves', async () => {
    const f = await fixture();
    await json(f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: '@Alice and @Bob', mentions: [bob] }));
    const row = f.workspace.db
        .prepare('SELECT userId, title, message, words, path FROM issue_mention_outbox')
        .get() as Record<string, string>;
    expect({ ...row, words: JSON.parse(row.words!) }).toEqual({
        userId: 'bob',
        title: 'Alice mentioned you',
        message: `On CB-${f.issue.number}: Login page is slow`,
        path: `/issues/CB-${f.issue.number}`,
        words: {
            title: { key: 'notifications:app.issues.mention.title', values: { person: 'Alice' } },
            message: {
                key: 'notifications:app.issues.mention.message',
                values: { issue: `CB-${f.issue.number}`, title: 'Login page is slow' },
            },
        },
    });
    await f.deliver();
    expect(f.told()).toEqual(['bob']);
    const recorded = f.workspace.db.prepare('SELECT userId, trigger, title FROM notifications').all();
    expect(recorded.map((r) => ({ ...r }))).toEqual([
        { userId: 'bob', trigger: 'issue_mention', title: 'Alice mentioned you' },
    ]);
});

// ── Sol's first review (PR #417) ──────────────────────────────────────────

it('lets a longer name win its @: `@Bob Reyes` is never Bob’s, picked or after an edit', async () => {
    const f = await fixture();
    f.workspace.recordUser({ id: 'bob-reyes', name: 'Bob Reyes', role: 'member' });
    const post = (body: string, mentions: unknown) =>
        json<IssueComment>(f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body, mentions }));
    expect((await post('Ask @Bob Reyes', [bob])).mentions).toBeUndefined();
    const both = await post('Ask @Bob', [bob]);
    expect(both.mentions).toEqual([bob]);
    const edited = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments/${both.id}`, 'PATCH', { body: 'Ask @Bob Reyes instead' }),
    );
    expect(edited.mentions).toBeUndefined();
});

it('checks the text before the limit: an edit down to one new pick keeps it and tells them', async () => {
    const f = await fixture();
    const many = Array.from({ length: 20 }, (_, i) => ({
        userId: `m${i}`,
        label: `Member ${String.fromCharCode(65 + i)}`,
    }));
    for (const one of many) {
        f.workspace.recordUser({ id: one.userId, name: one.label, role: 'member' });
        f.workspace.setPreferences(one.userId, { notifications: { fixture: { enabled: true, content: 'message' } } });
    }
    const created = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', {
            body: many.map((one) => `@${one.label}`).join(' '),
            mentions: many,
        }),
    );
    expect(created.mentions).toHaveLength(20);
    await f.deliver();
    expect(f.send).toHaveBeenCalledTimes(20);
    f.send.mockClear();
    const edited = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments/${created.id}`, 'PATCH', {
            body: 'Only @Carol Lima now',
            mentions: [carol],
        }),
    );
    expect(edited.mentions).toEqual([carol]);
    await f.deliver();
    expect(f.told()).toEqual(['carol']);
});

it('keeps two members with one name apart: picking the other replaces the first, and both stay in order', async () => {
    const f = await fixture();
    f.workspace.recordUser({ id: 'bob-2', name: 'Bob', role: 'member' });
    f.workspace.setPreferences('bob-2', { notifications: { fixture: { enabled: true, content: 'message' } } });
    const bob2 = { userId: 'bob-2', label: 'Bob' };
    const created = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: 'Hi @Bob', mentions: [bob] }),
    );
    // The other Bob picked over the same one `@Bob`: he replaces the first.
    const swapped = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments/${created.id}`, 'PATCH', { body: 'Hi @Bob', mentions: [bob2] }),
    );
    expect(swapped.mentions).toEqual([bob2]);
    // The first Bob's notice, not sent yet, goes with his mention.
    await f.deliver();
    expect(f.told()).toEqual(['bob-2']);
    // Both, each with an `@`, in the order mentioned.
    const both = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: '@Bob and @Bob', mentions: [bob2, bob] }),
    );
    expect(both.mentions).toEqual([bob2, bob]);
    const detail = await json<IssueDetail>(f.bob(`/issues/${f.issue.number}`));
    expect(detail.comments.find((c) => c.id === both.id)!.mentions).toEqual([bob2, bob]);
});

it('renews a mention picked again under the person’s new name, without telling them again', async () => {
    const f = await fixture();
    const created = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: 'Ping @Bob', mentions: [bob] }),
    );
    await f.deliver();
    f.workspace.recordUser({ id: 'bob', name: 'Robert', role: 'member' });
    const renewed = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments/${created.id}`, 'PATCH', {
            body: 'Ping @Robert',
            mentions: [{ userId: 'bob', label: 'Robert' }],
        }),
    );
    expect(renewed.mentions).toEqual([{ userId: 'bob', label: 'Robert' }]);
    await f.deliver();
    expect(f.told()).toEqual(['bob']);
    expect(f.count('issue_mention_outbox')).toBe(1);
});

it('sends nothing once the text no longer names them, even when an older build edited it without the rows', async () => {
    const f = await fixture();
    const created = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: 'Ping @Bob', mentions: [bob] }),
    );
    // The previous release's edit handler: the text only.
    await f.platform.board.issues.editComment(f.issue.number, created.id, 'Never mind', 'alice');
    await f.deliver();
    expect(f.send).not.toHaveBeenCalled();
});

// ── Sol's second review (PR #417) ─────────────────────────────────────────

it('gives an explicit pick its name’s @ even when they are already mentioned', async () => {
    const f = await fixture();
    f.workspace.recordUser({ id: 'bob-2', name: 'Bob', role: 'member' });
    const bob2 = { userId: 'bob-2', label: 'Bob' };
    const created = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: '@Bob and @Bob', mentions: [bob, bob2] }),
    );
    expect(created.mentions).toEqual([bob, bob2]);
    const edited = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments/${created.id}`, 'PATCH', { body: 'Just @Bob', mentions: [bob2] }),
    );
    expect(edited.mentions).toEqual([bob2]);
});

it('keeps a valid stored mention when a pick for them is stale', async () => {
    const f = await fixture();
    const created = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: 'Hi @Bob', mentions: [bob] }),
    );
    const edited = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments/${created.id}`, 'PATCH', {
            body: 'Hi @Bob and @Robert',
            mentions: [{ userId: 'bob', label: 'Robert' }],
        }),
    );
    expect(edited.mentions).toEqual([bob]);
});

it('delivers by the rules it saved by: one @ left for two same-name members tells only the first', async () => {
    const f = await fixture();
    f.workspace.recordUser({ id: 'bob-2', name: 'Bob', role: 'member' });
    f.workspace.setPreferences('bob-2', { notifications: { fixture: { enabled: true, content: 'message' } } });
    const created = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', {
            body: '@Bob and @Bob',
            mentions: [bob, { userId: 'bob-2', label: 'Bob' }],
        }),
    );
    await f.platform.board.issues.editComment(f.issue.number, created.id, 'Only @Bob', 'alice');
    await f.deliver();
    expect(f.told()).toEqual(['bob']);
});

it('ignores a deactivated member’s longer name when saving and when delivering', async () => {
    const f = await fixture();
    f.workspace.recordUser({ id: 'bob-reyes', name: 'Bob Reyes', role: 'member' });
    f.workspace.useDeactivated(() => ['dana', 'bob-reyes']);
    const created = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: 'Ask @Bob Reyes', mentions: [bob] }),
    );
    expect(created.mentions).toEqual([bob]);
    await f.deliver();
    expect(f.told()).toEqual(['bob']);
});

// ── Sol's third review (PR #417) ──────────────────────────────────────────

it('keeps a stored mention when the text doesn’t keep a renamed pick for them', async () => {
    const f = await fixture();
    const created = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', { body: 'Hi @Bob', mentions: [bob] }),
    );
    f.workspace.recordUser({ id: 'bob', name: 'Robert', role: 'member' });
    const edited = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments/${created.id}`, 'PATCH', {
            body: 'Hi @Bob',
            mentions: [{ userId: 'bob', label: 'Robert' }],
        }),
    );
    expect(edited.mentions).toEqual([bob]);
});

it('lets each displaced pick fall back to its stored mention until none is lost', async () => {
    const f = await fixture();
    f.workspace.recordUser({ id: 'bob', name: 'Bob Reyes', role: 'member' });
    const created = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments`, 'POST', {
            body: '@Bob Reyes @Carol Lima',
            mentions: [
                { userId: 'bob', label: 'Bob Reyes' },
                { userId: 'carol', label: 'Carol Lima' },
            ],
        }),
    );
    expect(created.mentions).toHaveLength(2);
    f.workspace.recordUser({ id: 'bob', name: 'Alice New', role: 'member' });
    f.workspace.recordUser({ id: 'carol', name: 'Bob', role: 'member' });
    const edited = await json<IssueComment>(
        f.alice(`/issues/${f.issue.number}/comments/${created.id}`, 'PATCH', {
            body: '@Bob Reyes @Carol Lima',
            mentions: [
                { userId: 'bob', label: 'Alice New' },
                { userId: 'carol', label: 'Bob' },
            ],
        }),
    );
    expect(edited.mentions).toEqual([
        { userId: 'bob', label: 'Bob Reyes' },
        { userId: 'carol', label: 'Carol Lima' },
    ]);
});

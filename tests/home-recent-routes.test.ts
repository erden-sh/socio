import { afterEach, expect, it, vi } from 'vitest';

import type { Page, RecentPage } from '@socio/shared/pages/page-library';
import type { Space } from '@socio/shared/types';

import { latestRunsView } from '../src/server/runs/views.js';

import { closeHomeApps, homeApp, json } from './helpers/home-app.js';
import { LocalAgentRunner } from './helpers/runners.js';
import { testDatabase } from './helpers/test-database.js';

// Home's own lists (socio-196): GET /api/pages/recent and /api/runs/latest.
afterEach(closeHomeApps);

it('lists only the pages the person worked on in the app, in Spaces they can read', async () => {
    const { workspace, db, as } = await homeApp();
    const alice = await as('alice');
    const bob = await as('bob');
    const everyday = workspace.spaces()[0]!;
    const secret = await json<Space>(alice('/spaces', 'POST', { name: 'Secret', private: true }));
    const create = (who: typeof alice, space: string, title: string) =>
        json<Page>(who(`/spaces/${space}/pages`, 'POST', { title, content: 'x' }));
    const mine = await create(bob, everyday.id, 'Bob wrote this');
    const shared = await create(alice, everyday.id, 'Alice wrote this');
    await create(alice, secret.id, 'Alice keeps this');
    const titles = async (who: typeof alice) =>
        (await json<RecentPage[]>(who('/pages/recent'))).map((page) => page.title);

    expect(await titles(bob)).toEqual(['Bob wrote this']);
    expect((await titles(alice)).toSorted()).toEqual(['Alice keeps this', 'Alice wrote this']);

    // What a socio or a schedule writes as Bob (createdBy names him), what a connected agent
    // saves as him (the revision's author is him) and what a socio reads for him are not his work.
    const theirs = await workspace.pages.create(everyday.id, { title: 'A schedule wrote this' }, null, 'bob');
    await workspace.pages.update(
        everyday.id,
        theirs.id,
        { content: 'agent', expectedRevision: theirs.revision },
        { by: 'bob' },
    );
    await workspace.pages.noteUse(everyday.id, shared.id, 'bob');
    expect(await titles(bob)).toEqual(['Bob wrote this']);
    // Opening it himself counts, even though freshness already counted it today.
    expect((await bob(`/spaces/${everyday.id}/pages/${shared.id}/used`, 'POST')).status).toBe(204);
    expect((await titles(bob)).toSorted()).toEqual(['Alice wrote this', 'Bob wrote this']);

    // A save of his own in the app, or opening it from a search, puts a page on his list, newest first.
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now() + 1000; // near now: the sign-in still holds
    vi.setSystemTime(start);
    await bob(`/spaces/${everyday.id}/pages/${shared.id}`, 'PATCH', {
        content: 'y',
        expectedRevision: shared.revision,
    });
    vi.setSystemTime(start + 1000);
    expect((await bob(`/spaces/${everyday.id}/pages/${theirs.id}/used`, 'POST')).status).toBe(204);
    expect((await titles(bob)).slice(0, 2)).toEqual(['A schedule wrote this', 'Alice wrote this']);
    // Opening one again the same day brings it back to the front.
    vi.setSystemTime(start + 2000);
    await bob(`/spaces/${everyday.id}/pages/${shared.id}/used`, 'POST');
    expect((await titles(bob))[0]).toBe('Alice wrote this');
    vi.useRealTimers();

    // A page of a Space he can't read is left out, whatever was once noted.
    const hidden = (await json<Page[]>(alice(`/spaces/${secret.id}/pages`)))[0]!;
    db.prepare('INSERT INTO page_touches(pageId, userId, at) VALUES (?, ?, ?)').run(hidden.id, 'bob', start);
    expect(await titles(bob)).not.toContain('Alice keeps this');

    // A deleted page leaves it.
    await bob(`/spaces/${everyday.id}/pages/${mine.id}`, 'DELETE');
    expect(await titles(bob)).not.toContain('Bob wrote this');
});

it('loses a page with the access to its Space', async () => {
    const { as } = await homeApp();
    const alice = await as('alice');
    const bob = await as('bob');
    const secret = await json<Space>(alice('/spaces', 'POST', { name: 'Secret', private: true }));
    expect((await alice(`/spaces/${secret.id}/people/bob`, 'PUT', { role: 'editor' })).status).toBe(200);
    await bob(`/spaces/${secret.id}/pages`, 'POST', { title: 'Bob’s, for a while', content: 'x' });
    const titles = async () => (await json<RecentPage[]>(bob('/pages/recent'))).map((page) => page.title);
    expect(await titles()).toEqual(['Bob’s, for a while']);
    expect((await alice(`/spaces/${secret.id}/people/bob`, 'DELETE')).status).toBe(200);
    expect(await titles()).toEqual([]);
});

it('tells each person the latest turns of their own live chats only', async () => {
    const { app, as, runs, platform, workspace } = await homeApp();
    const alice = await as('alice');
    const bob = await as('bob');
    const chat = async (userId: string) =>
        (await platform.createConversation(workspace.dots()[0]!.id, 'A chat', userId)).id;
    const mine = await chat('bob');
    const archived = await chat('bob');
    const deleted = await chat('bob');
    const hers = await chat('alice');
    [mine, archived, deleted, hers].forEach((threadId, index) =>
        runs
            .prepare(
                "INSERT INTO agent_runs(runId, threadId, status, source, startedAt, events) VALUES (?, ?, 'completed', 'chat', ?, '[]')",
            )
            .run(`run-${index}`, threadId, 100 + index),
    );
    expect((await bob(`/conversations/${archived}`, 'PATCH', { archived: true })).status).toBe(200);
    expect((await bob(`/conversations/${deleted}`, 'DELETE')).status).toBe(200);
    expect(await json(bob('/runs/latest'))).toEqual({ [mine]: 100 });
    expect(await json(alice('/runs/latest'))).toEqual({ [hers]: 103 });
    expect((await app.request('/api/runs/latest')).status).toBe(401);
});

it('gives each of the viewer’s chats its own latest turn, whatever ran elsewhere since', async () => {
    const db = testDatabase();
    const runner = new LocalAgentRunner(db);
    const run = db.prepare(
        "INSERT INTO agent_runs(runId, threadId, status, source, startedAt, events) VALUES (?, ?, 'completed', ?, ?, '[]')",
    );
    let next = 0;
    const turn = (threadId: string, startedAt: number, source = 'chat') =>
        run.run(`run-${(next += 1)}`, threadId, source, startedAt);
    turn('mine', 100);
    for (let index = 0; index < 250; index += 1) {
        turn('mine', 1000 + index, 'scheduled');
        turn('elsewhere', 5000 + index);
    }
    turn('digest', 80, 'scheduled');
    const source = (ids: string[]) =>
        ({
            runner,
            workspace: { conversations: async () => ids.map((id) => ({ id })) },
        }) as unknown as Parameters<typeof latestRunsView>[0];

    expect(await latestRunsView(source(['mine', 'digest', 'quiet']), 'bob')).toEqual({ mine: 100, digest: 0 });
    // No chats: nothing, not every chat.
    expect(await latestRunsView(source([]), 'bob')).toEqual({});
});

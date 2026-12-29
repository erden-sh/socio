import { afterEach, expect, it, vi } from 'vitest';

import type { Page, RecentPage } from '@socio/shared/pages/page-library';
import type { Space } from '@socio/shared/types';

import { latestRunsView } from '../src/server/runs/views.js';

import { closeHomeApps, homeApp, json } from './helpers/home-app.js';
import { LocalAgentRunner } from './helpers/runners.js';
import { testDatabase } from './helpers/test-database.js';

// Home's own lists (socio-196): GET /api/pages/recent and /api/runs/latest.
afterEach(closeHomeApps);

it('lists only the pages the person worked on, in Spaces they can still read', async () => {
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

    // An edit puts someone else's page on the editor's list.
    await bob(`/spaces/${everyday.id}/pages/${shared.id}`, 'PATCH', {
        content: 'y',
        expectedRevision: shared.revision,
    });
    expect((await titles(bob)).toSorted()).toEqual(['Alice wrote this', 'Bob wrote this']);
    expect(mine.title).toBe('Bob wrote this');

    // Saves close together share a revision; the page still moves up with the latest.
    vi.useFakeTimers({ toFake: ['Date'] });
    const edit = async (page: Page, content: string, at: number) => {
        vi.setSystemTime(at);
        const current = await json<Page>(bob(`/spaces/${everyday.id}/pages/${page.id}`));
        await bob(`/spaces/${everyday.id}/pages/${page.id}`, 'PATCH', { content, expectedRevision: current.revision });
    };
    const start = Date.now() + 1000; // near now: the sign-in still holds
    await edit(mine, 'one', start);
    await edit(shared, 'two', start + 1000);
    await edit(mine, 'three', start + 2000);
    vi.useRealTimers();
    const recent = await json<RecentPage[]>(bob('/pages/recent'));
    expect(recent.map((page) => [page.title, page.at])).toEqual([
        ['Bob wrote this', start + 2000],
        ['Alice wrote this', start + 1000],
    ]);

    // Someone else edits it, moves nothing of Bob's back: his time stays his last save.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start + 3000);
    const shown = await json<Page>(alice(`/spaces/${everyday.id}/pages/${mine.id}`));
    await alice(`/spaces/${everyday.id}/pages/${mine.id}`, 'PATCH', {
        content: 'Alice was here',
        expectedRevision: shown.revision,
    });
    // A change that is no edit of the text is nobody's visit.
    vi.setSystemTime(start + 4000);
    const current = await json<Page>(alice(`/spaces/${everyday.id}/pages/${mine.id}`));
    await alice(`/spaces/${everyday.id}/pages/${mine.id}`, 'PATCH', {
        folder: true,
        expectedRevision: current.revision,
    });
    vi.useRealTimers();
    const after = await json<RecentPage[]>(bob('/pages/recent'));
    expect(after.map((page) => [page.title, page.at])).toEqual([['Alice wrote this', start + 1000]]);
    await alice(`/spaces/${everyday.id}/pages/${mine.id}`, 'PATCH', {
        folder: false,
        expectedRevision: current.revision + 1,
    });
    expect((await json<RecentPage[]>(bob('/pages/recent')))[0]).toMatchObject({ id: mine.id, at: start + 2000 });
    // Nor do they move the last editor's: hers is still her edit.
    const hers = await json<RecentPage[]>(alice('/pages/recent'));
    expect(hers.find((page) => page.id === mine.id)!.at).toBe(start + 3000);

    // A page of a Space they can't read now is left out, though they worked on it when they could.
    const hidden = (await json<Page[]>(alice(`/spaces/${secret.id}/pages`)))[0]!;
    db.prepare('INSERT INTO page_use_days(pageId, userId, day) VALUES (?, ?, ?)').run(hidden.id, 'bob', 50_000);
    expect(await titles(bob)).not.toContain('Alice keeps this');

    // A deleted page leaves it.
    await bob(`/spaces/${everyday.id}/pages/${mine.id}`, 'DELETE');
    expect(await titles(bob)).toEqual(['Alice wrote this']);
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

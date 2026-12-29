import { afterEach, expect, it, vi } from 'vitest';

import type { Page, RecentPage } from '@socio/shared/pages/page-library';
import type { Space } from '@socio/shared/types';

import { latestRunsView } from '../src/server/runs/views.js';

import { closeHomeApps, homeApp, json } from './helpers/home-app.js';

// Home's own lists (socio-196): GET /api/pages/recent and /api/runs/latest.
afterEach(closeHomeApps);

it('lists only the pages the person worked on, in Spaces they can still read', async () => {
    const { workspace, as } = await homeApp();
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

    // A deleted page leaves it.
    await bob(`/spaces/${everyday.id}/pages/${mine.id}`, 'DELETE');
    expect(await titles(bob)).toEqual(['Alice wrote this']);
});

it('gives the latest turn of the chats on the viewer’s own list, and asks the runner about no others', async () => {
    const recentRuns = vi.fn(() => [
        { threadId: 'mine', startedAt: 20 },
        { threadId: 'mine', startedAt: 10 },
        { threadId: 'mine', startedAt: 90, source: 'scheduled' },
        { threadId: 'digest', startedAt: 80, source: 'scheduled' },
    ]);
    const source = (ids: string[]) =>
        ({
            runner: { recentRuns },
            workspace: { conversations: async () => ids.map((id) => ({ id })) },
        }) as unknown as Parameters<typeof latestRunsView>[0];

    expect(await latestRunsView(source(['mine', 'quiet']), 'bob')).toEqual({ mine: 20, digest: 0 });
    expect(recentRuns).toHaveBeenCalledWith({ only: ['mine', 'quiet'], limit: 200 });
    // No chats: an empty `only` must not be read as "every chat".
    recentRuns.mockClear();
    expect(await latestRunsView(source([]), 'bob')).toEqual({});
    expect(recentRuns).not.toHaveBeenCalled();
});

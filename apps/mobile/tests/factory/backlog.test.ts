import { describe, expect, it } from 'vitest';

import { itemsByCategory, loadBacklog, MAX_PAGES, readBacklogPage } from '../../src/net/factory/backlog';
import type { BrokerConnection } from '../../src/net/factory/waiting';

import { BACKLOG_PAGE, BACKLOG_TASKS } from './fixtures/backlog-page';

// The factory's backlog as the app reads it through the plugin (`GET /api/app/backlog`): its projects (the
// streams) and work items, paged, an item it can't read left out and counted, and none on the Access path.

/** A connection answering each `/api/backlog` path from `pages`, recording what it asked. */
function connectionOf(pages: Record<string, { status: number; body: unknown }>) {
    const asked: string[] = [];
    const connection: BrokerConnection = {
        origin: 'https://factory.example',
        headers: () => ({}),
        fetch: (input) => {
            const url = new URL(input);
            const key = url.pathname + url.search;
            asked.push(key);
            const page = pages[key] ?? { status: 404, body: { error: 'not found' } };
            return Promise.resolve(Response.json(page.body, { status: page.status }));
        },
        changes: () => () => {},
    };
    return { connection, asked };
}

describe("a page of the plugin's backlog", () => {
    it('reads the projects and every field a work item shows', () => {
        const page = readBacklogPage(BACKLOG_PAGE);
        expect(page.streams).toEqual([
            { id: 'erden', name: 'Erden' },
            { id: 'factory', name: 'Factory' },
            { id: 'socio', name: 'Socio' },
        ]);
        expect(page.items[0]).toEqual({
            id: 'factory-231',
            stream: 'factory',
            title: 'Rulo icon',
            statement: 'Render Rulo at rest pose on charcoal, check it at 60 px, and wire it into the app config.',
            kind: 'feature',
            priority: 'P1',
            state: 'doing',
            category: 'in_progress',
            rank: 10,
            holder: 'Factory Mobile',
            pullRequests: ['https://github.com/example/socio/pull/231'],
            needsOwner: false,
            updatedAt: Date.UTC(2026, 11, 25, 20),
        });
        expect(page.items[1]?.pullRequests).toEqual([
            'https://github.com/example/socio/pull/227',
            'https://github.com/example/socio/pull/229',
        ]);
        expect(page.items[3]?.needsOwner).toBe(true);
        expect(page.unreadable).toBe(0);
        expect(page.nextOffset).toBe(null);
    });

    it("leaves out and counts an item it can't read, and keeps values it doesn't know", () => {
        const page = readBacklogPage({
            items: [
                {
                    id: 'x-1',
                    stream: 'x',
                    title: 'Later',
                    category: 'archived',
                    priority: 'P9',
                    links: ['ftp://no', 'https://ok.example/1'],
                },
                { id: 'x-2', stream: 'x' },
                { title: 'No id', stream: 'x' },
                null,
            ],
        });
        expect(page.items.map((item) => [item.id, item.category, item.priority, item.pullRequests])).toEqual([
            ['x-1', 'archived', 'P9', ['https://ok.example/1']],
        ]);
        expect(page.unreadable).toBe(3);
        expect(page.streams).toEqual([]);
    });

    it('refuses an answer with no list of items', () => {
        expect(() => readBacklogPage({ streams: [] })).toThrow(TypeError);
        expect(() => readBacklogPage([])).toThrow(TypeError);
    });

    it("groups one project's items by what their state means, each in rank order", () => {
        const groups = itemsByCategory(readBacklogPage(BACKLOG_PAGE).items, 'factory');
        expect(groups.inProgress.map((item) => item.id)).toEqual(['factory-231']);
        expect(groups.notStarted.map((item) => item.id)).toEqual(['factory-240']);
        expect(groups.closed.map((item) => item.id)).toEqual(['factory-227']);
    });

    it('orders a group by rank, ties by id, and an item with no rank last', () => {
        const items = readBacklogPage({
            items: [
                { id: 'f-9', stream: 'f', title: 'No rank' },
                { id: 'f-3', stream: 'f', title: 'Rank 30', rank: 30 },
                { id: 'f-2', stream: 'f', title: 'Rank 10, tie', rank: 10 },
                { id: 'f-1', stream: 'f', title: 'Rank 10, tie', rank: 10 },
                { id: 'f-5', stream: 'f', title: 'Rank 20', rank: 20 },
            ],
        }).items;
        expect(itemsByCategory(items, 'f').notStarted.map((item) => item.id)).toEqual([
            'f-1',
            'f-2',
            'f-5',
            'f-3',
            'f-9',
        ]);
    });
});

describe('the whole backlog', () => {
    it('reads page after page and joins them', async () => {
        const { connection, asked } = connectionOf({
            '/api/backlog': { status: 200, body: { ...BACKLOG_PAGE, tasks: BACKLOG_TASKS.slice(0, 3), nextOffset: 3 } },
            '/api/backlog?offset=3': { status: 200, body: { tasks: BACKLOG_TASKS.slice(3), nextOffset: null } },
        });
        const answer = await loadBacklog(connection);
        expect(asked).toEqual(['/api/backlog', '/api/backlog?offset=3']);
        expect(answer.available && answer.items.map((item) => item.id)).toEqual(BACKLOG_TASKS.map((task) => task.id));
        expect(answer.available && answer.streams.map((stream) => stream.name)).toEqual(['Erden', 'Factory', 'Socio']);
    });

    it('is not there on a broker that has no such read (the Access path)', async () => {
        const { connection } = connectionOf({});
        await expect(loadBacklog(connection)).resolves.toEqual({ available: false });
    });

    it('stops at a page that does not move on, and after MAX_PAGES', async () => {
        const stuck = connectionOf({
            '/api/backlog': { status: 200, body: { tasks: [], nextOffset: 5 } },
            '/api/backlog?offset=5': { status: 200, body: { tasks: [], nextOffset: 5 } },
        });
        await loadBacklog(stuck.connection);
        expect(stuck.asked).toEqual(['/api/backlog', '/api/backlog?offset=5']);
        const pages: Record<string, { status: number; body: unknown }> = {
            '/api/backlog': { status: 200, body: { tasks: [], nextOffset: 1 } },
        };
        for (let n = 1; n <= MAX_PAGES + 5; n += 1) {
            pages[`/api/backlog?offset=${n}`] = { status: 200, body: { tasks: [], nextOffset: n + 1 } };
        }
        const endless = connectionOf(pages);
        await loadBacklog(endless.connection);
        expect(endless.asked).toHaveLength(MAX_PAGES);
    });

    it('fails on a later page as on the first, never as an empty backlog', async () => {
        const { connection } = connectionOf({
            '/api/backlog': { status: 200, body: { tasks: [], nextOffset: 2 } },
            '/api/backlog?offset=2': { status: 500, body: { error: 'down' } },
        });
        await expect(loadBacklog(connection)).rejects.toThrow();
    });
});

import { describe, expect, it } from 'vitest';

import {
    itemsByCategory,
    loadBacklog,
    loadBacklogItem,
    MAX_PAGES,
    readBacklogPage,
} from '../../src/net/factory/backlog';
import type { BrokerConnection } from '../../src/net/factory/waiting';

import { BACKLOG_PAGE, BACKLOG_TASKS } from './fixtures/backlog-page';

// The factory's backlog as the app reads it through the plugin (`GET /api/app/backlog`, socio-plugins#296): its
// projects and work items, paged, closed ones too, an item it can't read left out and counted, one item whole, and
// `available: false` with the reason for an older plugin (404) and for a member it is kept from (403).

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
    it('reads the projects and every field the plugin sends for a work item', () => {
        const page = readBacklogPage(BACKLOG_PAGE);
        expect(page.streams).toEqual([
            { id: 'erden', name: 'Erden' },
            { id: 'factory', name: 'Factory' },
            { id: 'socio', name: 'Socio' },
        ]);
        expect(page.items[1]).toEqual({
            id: 'factory-231',
            stream: 'factory',
            title: 'Rulo icon',
            statement: 'Render Rulo at rest pose on charcoal, check it at 60 px, and wire it into the app config.',
            statementMore: false,
            priority: 'P1',
            state: 'doing',
            category: 'in_progress',
            holder: 'factory-app',
            pullRequests: ['https://github.com/example/socio/pull/231'],
            pullRequestsRead: [
                {
                    url: 'https://github.com/example/socio/pull/231',
                    number: 231,
                    title: 'Rulo icon',
                    state: 'draft',
                    checks: 'pending',
                },
            ],
            updatedAt: Date.UTC(2026, 11, 25, 20),
        });
        // A pending one isn't read yet: only the merged one is, its checks unknown (null).
        expect(page.items[2]?.pullRequestsRead.map((pr) => [pr.number, pr.state, pr.checks])).toEqual([
            [227, 'merged', null],
        ]);
        expect(page.items[2]?.pullRequests).toEqual([
            'https://github.com/example/socio/pull/227',
            'https://github.com/example/socio/pull/229',
        ]);
        expect(page.unreadable).toBe(0);
        expect(page.projectsMore).toBe(false);
        expect(page.nextOffset).toBe(null);
    });

    it('reads only whole pull requests that are links of the task, and drops checks it does not know', () => {
        const link = (n: number) => `https://github.com/erden-sh/socio/pull/${n}`;
        const read = (prs: unknown, links: unknown = [link(1), link(2)]) =>
            readBacklogPage({ tasks: [{ id: 't-1', stream: 's', title: 'T', links, prs }] }).items[0]?.pullRequestsRead;
        const pr = (n: number, extra: Record<string, unknown> = {}) => ({
            url: link(n),
            number: n,
            title: `PR ${n}`,
            state: 'open',
            merged_at: null,
            checks: 'failing',
            ...extra,
        });
        expect(read(undefined)).toEqual([]);
        expect(read('nope')).toEqual([]);
        expect(read([pr(1), { url: link(2), pending: true }])).toEqual([
            { url: link(1), number: 1, title: 'PR 1', state: 'open', checks: 'failing' },
        ]);
        // Not one of its links, no title, no number, or no state: left out, so the address shows.
        expect(read([pr(3), pr(1, { title: '' }), pr(2, { number: 0 }), pr(2, { state: null })])).toEqual([]);
        // A newer state is kept; checks this app doesn't know, or none, are unknown.
        expect(read([pr(1, { state: 'queued', checks: 'skipped' }), pr(2, { checks: undefined })])).toEqual([
            { url: link(1), number: 1, title: 'PR 1', state: 'queued', checks: null },
            { url: link(2), number: 2, title: 'PR 2', state: 'open', checks: null },
        ]);
    });

    it("leaves out and counts an item it can't read, and keeps values it doesn't know", () => {
        const page = readBacklogPage({
            projects: [{ id: 'x' }, { name: 'no id' }],
            projectsMore: true,
            tasks: [
                {
                    id: 'x-1',
                    stream: 'x',
                    title: 'Later',
                    statement: 'Cut here…',
                    more: true,
                    category: 'archived',
                    priority: 'P9',
                    links: ['ftp://no', 'https://ok.example/1'],
                    updated_at: null,
                },
                { id: 'x-2', stream: 'x' },
                { title: 'No id', stream: 'x' },
                null,
            ],
        });
        expect(
            page.items.map((item) => [item.id, item.category, item.priority, item.pullRequests, item.statementMore]),
        ).toEqual([['x-1', 'archived', 'P9', ['https://ok.example/1'], true]]);
        expect(page.items[0]?.updatedAt).toBe(null);
        expect(page.unreadable).toBe(3);
        expect(page.streams).toEqual([{ id: 'x', name: 'x' }]);
        expect(page.projectsMore).toBe(true);
    });

    it('refuses an answer with no list of tasks', () => {
        expect(() => readBacklogPage({ projects: [] })).toThrow(TypeError);
        expect(() => readBacklogPage([])).toThrow(TypeError);
    });

    it("groups one project's items by what their state means, in the plugin's order", () => {
        const groups = itemsByCategory(readBacklogPage(BACKLOG_PAGE).items, 'factory');
        expect(groups.inProgress.map((item) => item.id)).toEqual(['factory-231']);
        expect(groups.notStarted.map((item) => item.id)).toEqual(['factory-240']);
        expect(groups.closed.map((item) => item.id)).toEqual(['factory-227']);
    });
});

describe('the whole backlog', () => {
    it('reads page after page, closed items too, and joins them', async () => {
        const { connection, asked } = connectionOf({
            '/api/backlog?closed=1': {
                status: 200,
                body: { ...BACKLOG_PAGE, tasks: BACKLOG_TASKS.slice(0, 3), nextOffset: 3 },
            },
            '/api/backlog?closed=1&offset=3': {
                status: 200,
                body: { projects: BACKLOG_PAGE.projects, tasks: BACKLOG_TASKS.slice(3), nextOffset: null },
            },
        });
        const answer = await loadBacklog(connection);
        expect(asked).toEqual(['/api/backlog?closed=1', '/api/backlog?closed=1&offset=3']);
        expect(answer.available && answer.items.map((item) => item.id)).toEqual(BACKLOG_TASKS.map((task) => task.id));
        expect(answer.available && answer.streams.map((stream) => stream.name)).toEqual(['Erden', 'Factory', 'Socio']);
        expect(answer.available && answer.cut).toBe(false);
    });

    it('is not shown on an older plugin (404) or to a member it is kept from (403), and fails on anything else', async () => {
        await expect(loadBacklog(connectionOf({}).connection)).resolves.toEqual({ available: false, why: 'missing' });
        const refused = connectionOf({
            '/api/backlog?closed=1': { status: 403, body: { error: 'backlog_admins_only', message: 'Admins only.' } },
        });
        await expect(loadBacklog(refused.connection)).resolves.toEqual({ available: false, why: 'refused' });
        const down = connectionOf({ '/api/backlog?closed=1': { status: 500, body: { error: 'down' } } });
        await expect(loadBacklog(down.connection)).rejects.toThrow();
    });

    it('says it was cut when the plugin named only some projects', async () => {
        const { connection } = connectionOf({
            '/api/backlog?closed=1': { status: 200, body: { ...BACKLOG_PAGE, projectsMore: true } },
        });
        const answer = await loadBacklog(connection);
        expect(answer.available && answer.cut).toBe(true);
    });

    it('stops at a page that does not move on, and after MAX_PAGES, saying it was cut', async () => {
        const stuck = connectionOf({
            '/api/backlog?closed=1': { status: 200, body: { tasks: [], nextOffset: 5 } },
            '/api/backlog?closed=1&offset=5': { status: 200, body: { tasks: [], nextOffset: 5 } },
        });
        await loadBacklog(stuck.connection);
        expect(stuck.asked).toEqual(['/api/backlog?closed=1', '/api/backlog?closed=1&offset=5']);
        const pages: Record<string, { status: number; body: unknown }> = {
            '/api/backlog?closed=1': { status: 200, body: { tasks: [], nextOffset: 1 } },
        };
        for (let n = 1; n <= MAX_PAGES + 5; n += 1) {
            pages[`/api/backlog?closed=1&offset=${n}`] = { status: 200, body: { tasks: [], nextOffset: n + 1 } };
        }
        const endless = connectionOf(pages);
        const answer = await loadBacklog(endless.connection);
        expect(endless.asked).toHaveLength(MAX_PAGES);
        expect(answer.available && answer.cut).toBe(true);
    });

    it('fails on a later page as on the first, never as an empty or missing backlog', async () => {
        for (const status of [500, 404, 403]) {
            const { connection } = connectionOf({
                '/api/backlog?closed=1': { status: 200, body: { tasks: [], nextOffset: 2 } },
                '/api/backlog?closed=1&offset=2': { status, body: { error: 'down' } },
            });
            await expect(loadBacklog(connection)).rejects.toThrow();
        }
    });
});

describe('one item whole', () => {
    it('reads the item alone, its statement uncut, and null when the backlog has no such item', async () => {
        const whole = 'Draw each row with its project letter. '.repeat(20).trim();
        const { connection, asked } = connectionOf({
            '/api/backlog?task=factory-231': {
                status: 200,
                body: { projects: BACKLOG_PAGE.projects, tasks: [{ ...BACKLOG_TASKS[1], statement: whole }] },
            },
            '/api/backlog?task=factory-999': { status: 404, body: { error: 'no_task', message: 'No such task.' } },
        });
        expect((await loadBacklogItem(connection, 'factory-231'))?.statement).toBe(whole);
        expect(await loadBacklogItem(connection, 'factory-999')).toBe(null);
        expect(asked).toEqual(['/api/backlog?task=factory-231', '/api/backlog?task=factory-999']);
    });
});

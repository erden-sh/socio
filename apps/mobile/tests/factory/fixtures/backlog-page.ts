// One page of the factory's backlog as the Factory plugin answers `GET /api/app/backlog` (socio-plugins#296,
// factory/plugin/src/server/api.ts `backlogTask`, at bb119523): every project as `{ id, name }`, and a page of
// tasks with exactly the fields the plugin sends, `links` as a list, the statement cut at 300 characters with
// `more`. Titles are the board's own examples; no real ids or names. `prs` as plugin 0.26.3 adds it (socio-plugins
// pr-info.ts `PrInfo`, api.ts at 3b1f85ce): a read pull request whole, or `{ url, pending: true }` until GitHub is read.

export const BACKLOG_PROJECTS = [
    { id: 'erden', name: 'Erden' },
    { id: 'factory', name: 'Factory' },
    { id: 'socio', name: 'Socio' },
];

const item = (over: { id: string; stream: string; title: string } & Record<string, unknown>) => ({
    statement: '',
    more: false,
    state: 'inbox',
    category: 'not_started',
    priority: 'P2',
    holder: null,
    links: [] as string[],
    prs: [] as unknown[],
    updated_at: '2026-12-25T20:00:00.000Z',
    ...over,
});

export const BACKLOG_TASKS = [
    item({ id: 'erden-12', stream: 'erden', title: 'Keep the v1 tags on the old registry' }),
    item({
        id: 'factory-231',
        stream: 'factory',
        title: 'Rulo icon',
        statement: 'Render Rulo at rest pose on charcoal, check it at 60 px, and wire it into the app config.',
        state: 'doing',
        category: 'in_progress',
        priority: 'P1',
        holder: 'factory-app',
        links: ['https://github.com/example/socio/pull/231'],
        prs: [
            {
                url: 'https://github.com/example/socio/pull/231',
                number: 231,
                title: 'Rulo icon',
                state: 'draft',
                merged_at: null,
                checks: 'pending',
            },
        ],
    }),
    item({
        id: 'factory-227',
        stream: 'factory',
        title: 'Sign-in screen',
        state: 'done',
        category: 'closed',
        links: ['https://github.com/example/socio/pull/227', 'https://github.com/example/socio/pull/229'],
        prs: [
            // Merged, with no checks GitHub would give (a token without checks:read): nothing said of them.
            {
                url: 'https://github.com/example/socio/pull/227',
                number: 227,
                title: 'Sign-in screen',
                state: 'merged',
                merged_at: '2026-12-25T19:00:00.000Z',
                checks: null,
            },
            { url: 'https://github.com/example/socio/pull/229', pending: true },
        ],
    }),
    item({ id: 'factory-240', stream: 'factory', title: 'Native tabs' }),
    item({
        id: 'socio-78',
        stream: 'socio',
        title: 'Factory app reads through the plugin',
        priority: 'P0',
        state: 'review',
        category: 'in_progress',
    }),
];

export const BACKLOG_PAGE = { projects: BACKLOG_PROJECTS, tasks: BACKLOG_TASKS, remaining: 0, nextOffset: null };

// One page of the factory's backlog as the Factory plugin's work list answers it (the shape `factory work list
// --json` prints, 2026-12-25: tasks with their stream, state, category, holder and `links`, one URL per line,
// and `nextOffset`), with the streams beside them. Titles are the board's own examples; no real ids or names.

export const BACKLOG_STREAMS = [
    { id: 'erden', name: 'Erden', workflow: 'backlog-2', created_at: '2026-12-09T10:00:00.000Z', created_by: 'admin' },
    {
        id: 'factory',
        name: 'Factory',
        workflow: 'backlog-2',
        created_at: '2026-12-09T10:00:00.000Z',
        created_by: 'admin',
    },
    { id: 'socio', name: 'Socio', workflow: 'backlog-2', created_at: '2026-12-09T10:00:00.000Z', created_by: 'admin' },
];

const item = (over: { id: string; stream: string; title: string } & Record<string, unknown>) => ({
    kind: 'feature',
    priority: 'P2',
    rank: 100,
    workflow: 'backlog-2',
    state: 'inbox',
    category: 'not_started',
    last_change: 'sc_0001',
    handed_out_at: null,
    handed_out_by: null,
    assigned_to: null,
    on_behalf_of: 'admin',
    filed_by: 'seat:lead',
    holder: null,
    needs_owner: 0,
    ranked_by: null,
    updated_at: '2026-12-25T20:00:00.000Z',
    links: null,
    statement: '',
    ...over,
});

export const BACKLOG_TASKS = [
    item({
        id: 'factory-231',
        stream: 'factory',
        number: 231,
        title: 'Rulo icon',
        statement: 'Render Rulo at rest pose on charcoal, check it at 60 px, and wire it into the app config.',
        state: 'doing',
        category: 'in_progress',
        rank: 10,
        priority: 'P1',
        holder: 'Factory Mobile',
        links: 'https://github.com/example/socio/pull/231',
    }),
    item({
        id: 'factory-227',
        stream: 'factory',
        number: 227,
        title: 'Sign-in screen',
        state: 'done',
        category: 'closed',
        rank: 5,
        links: 'https://github.com/example/socio/pull/227\nhttps://github.com/example/socio/pull/229',
    }),
    item({ id: 'factory-240', stream: 'factory', number: 240, title: 'Native tabs', rank: 20 }),
    item({
        id: 'socio-78',
        stream: 'socio',
        number: 78,
        title: 'Factory app reads through the plugin',
        rank: 1,
        priority: 'P0',
        state: 'review',
        category: 'in_progress',
        needs_owner: 1,
    }),
    item({
        id: 'erden-12',
        stream: 'erden',
        number: 12,
        title: 'Keep the v1 tags on the old registry',
        kind: 'decision',
        rank: 3,
    }),
];

export const BACKLOG_PAGE = { streams: BACKLOG_STREAMS, tasks: BACKLOG_TASKS, remaining: 0, nextOffset: null };

/**
 * Data views end to end (CB-451, flag `dataset-views`): a workspace as two
 * people live in it, through the app's HTTP surface only. A shared view and
 * personal drafts, filters, sorts and grouping, each layout, editing in
 * place, CSV export, and the refusals across people and Spaces. The route
 * details are pinned in `dataset-views-*.test.ts`; these read as stories.
 */
import { afterEach, expect, it } from 'vitest';

import {
    viewRoutes,
    type ViewListResponse,
    type ViewRowsPage,
    type ViewSaved,
} from '@socio/shared/dataset-views/contract';
import type { RowWritten } from '@socio/shared/dataset-views/contract';

import { BOTH_FLAGS, json, makeWorld, type World } from './helpers/dv-e2e.js';

const worlds: World[] = [];
afterEach(async () => {
    for (const w of worlds.splice(0).reverse()) {
        await w.dispose();
    }
});

const STATUS = [
    { id: 'st_todo', label: 'To do', color: 'gray' },
    { id: 'st_doing', label: 'Doing', color: 'blue' },
    { id: 'st_done', label: 'Done', color: 'green' },
];
const TASKS = [
    {
        id: 't01',
        title: 'Draft the Acme brief',
        status: 'st_todo',
        owner: 'alice',
        amount: 10,
        due: '2026-03-02T10:00:00Z',
    },
    { id: 't02', title: 'Review pricing', status: 'st_doing', owner: 'bob', amount: 40, due: '2026-03-03T10:00:00Z' },
    {
        id: 't03',
        title: 'Ship the release',
        status: 'st_done',
        owner: 'alice',
        amount: 25,
        due: '2026-03-03T15:00:00Z',
    },
    { id: 't04', title: 'Plan the week', status: 'st_todo', owner: 'bob', amount: 5, due: '2026-03-10T10:00:00Z' },
    { id: 't05', title: 'Write the notes', status: 'st_doing', owner: null, amount: 15, due: null },
];

/** The world with a `tasks` table, its fields typed, and the dataset shared with the workspace's Space. */
async function tasksWorld(flags: Record<string, boolean> = BOTH_FLAGS) {
    const w = await makeWorld({ flags });
    worlds.push(w);
    await w.table(
        'tasks',
        [
            { name: 'id', type: 'TEXT', primaryKey: true },
            { name: 'title', type: 'TEXT' },
            { name: 'status', type: 'TEXT' },
            { name: 'owner', type: 'TEXT' },
            { name: 'amount', type: 'REAL' },
            { name: 'due', type: 'DATETIME' },
        ],
        TASKS,
    );
    const dataset = await w.dataset();
    const routes = viewRoutes(dataset.id, 'tasks');
    if (flags['dataset-views']) {
        const field = async (name: string, kind: string, settings: Record<string, unknown> = {}) =>
            expect(
                (await w.alice(routes.field(name), 'PUT', { schema: 1, kind, settings, baseVersion: 0 })).status,
            ).toBe(200);
        await field('status', 'select', { options: STATUS });
        await field('owner', 'person');
        await field('due', 'datetime');
    }
    return { w, dataset, routes };
}

const definition = (datasetId: string, extra: Record<string, unknown> = {}) => ({
    schema: 1,
    dataset: datasetId,
    table: 'tasks',
    name: 'All tasks',
    layout: 'table',
    query: {},
    fields: [{ field: 'title' }, { field: 'status' }, { field: 'amount' }],
    options: {},
    visibility: 'dataset',
    ...extra,
});

/** Every row key of a view, paging with `limit` and following `next`. */
async function keysOf(as: World['alice'], path: string, limit: number, body: Record<string, unknown> = {}) {
    const keys: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
        const page = await json<ViewRowsPage>(
            as(path, 'POST', { schema: 1, limit, ...body, ...(cursor ? { cursor } : {}) }),
        );
        keys.push(...page.rows.map((r) => r.key));
        if (!page.next) {
            return keys;
        }
        cursor = page.next;
    }
    throw new Error('Too many pages.');
}

it('shares a view, keeps a reader’s draft and personal views apart, and reads each in its own order', async () => {
    const { w, dataset, routes } = await tasksWorld();
    // Before it is shared with a Space, only its owner reads the dataset.
    expect((await w.bob(routes.views)).status).toBe(404);
    await w.share(dataset.id);

    // Alice saves a shared view: money first.
    const shared = await json<ViewSaved>(
        w.alice(routes.views, 'POST', {
            schema: 1,
            definition: definition(dataset.id, {
                name: 'By amount',
                query: { sort: [{ field: 'amount', dir: 'desc' }] },
            }),
        }),
        201,
    );
    const id = shared.view.id;
    const bobsList = await json<ViewListResponse>(w.bob(routes.views));
    expect(bobsList.rights).toMatchObject({ read: true, saveShared: false });
    expect(bobsList.views.map((v) => v.id)).toEqual(['default', id]);
    expect(await keysOf(w.bob, routes.rowsPage(id), 2)).toEqual(['"t02"', '"t03"', '"t05"', '"t01"', '"t04"']);

    // Bob can't change what everyone sees, but keeps his own draft of it, and reads with it.
    expect(
        (
            await json<{ code: string }>(
                w.bob(routes.view(id), 'PUT', { schema: 1, definition: shared.view, baseVersion: 1 }),
                403,
            )
        ).code,
    ).toBe('read_only');
    await json(
        w.bob(routes.draft(id), 'PUT', {
            schema: 1,
            baseVersion: 1,
            definition: {
                ...shared.view,
                query: { filter: { field: 'owner', op: 'is', value: 'bob' }, sort: [{ field: 'amount', dir: 'asc' }] },
            },
        }),
    );
    const bobsRows = await json<ViewRowsPage>(w.bob(routes.rowsPage(id), 'POST', { schema: 1 }));
    expect([bobsRows.draftUsed, bobsRows.rows.map((r) => r.key)]).toEqual([true, ['"t04"', '"t02"']]);
    const aliceRows = await json<ViewRowsPage>(w.alice(routes.rowsPage(id), 'POST', { schema: 1 }));
    expect([aliceRows.draftUsed, aliceRows.rows.length]).toEqual([false, 5]);
    expect((await json<ViewListResponse>(w.alice(routes.views))).views.find((v) => v.id === id)?.hasDraft).toBe(false);

    // Bob's personal view is his alone, down to a read by its id.
    const mine = await json<ViewSaved>(
        w.bob(routes.views, 'POST', {
            schema: 1,
            definition: definition(dataset.id, { name: 'Mine', visibility: 'personal' }),
        }),
        201,
    );
    expect((await json<ViewListResponse>(w.alice(routes.views))).views.map((v) => v.id)).toEqual(['default', id]);
    expect((await w.alice(routes.view(mine.view.id))).status).toBe(404);
    expect((await w.alice(routes.rowsPage(mine.view.id), 'POST', { schema: 1 })).status).toBe(404);
    // Dropping the draft puts Bob back on the shared view.
    await json(w.bob(routes.draft(id), 'DELETE'));
    expect((await json<ViewRowsPage>(w.bob(routes.rowsPage(id), 'POST', { schema: 1 }))).draftUsed).toBe(false);
});

it('filters, sorts and groups a table, with totals over every matching row', async () => {
    const { w, dataset, routes } = await tasksWorld();
    const make = async (extra: Record<string, unknown>) =>
        (
            await json<ViewSaved>(
                w.alice(routes.views, 'POST', {
                    schema: 1,
                    definition: definition(dataset.id, { visibility: 'personal', ...extra }),
                }),
                201,
            )
        ).view.id;

    const some = await make({
        query: {
            filter: {
                all: [
                    { field: 'amount', op: 'gt', value: 9 },
                    { field: 'status', op: 'is_not', value: 'st_done' },
                ],
            },
            sort: [{ field: 'title', dir: 'asc' }],
        },
        totals: { amount: 'sum', id: 'count' },
    });
    const page = await json<ViewRowsPage>(w.alice(routes.rowsPage(some), 'POST', { schema: 1, limit: 2 }));
    expect(page.rows.map((r) => r.key)).toEqual(['"t01"', '"t02"']);
    expect(page.totals).toMatchObject({ amount: 65 });
    expect(page.total).toBe(3);
    expect(await keysOf(w.alice, routes.rowsPage(some), 1)).toEqual(['"t01"', '"t02"', '"t05"']);

    const grouped = await make({
        query: { groupBy: [{ field: 'status' }], sort: [{ field: 'amount', dir: 'desc' }] },
        totals: { amount: 'sum' },
    });
    const groups = await json<ViewRowsPage>(w.alice(routes.rowsPage(grouped), 'POST', { schema: 1, limit: 2 }));
    expect(Object.fromEntries(groups.groups!.map((g) => [g.key, g.count]))).toEqual({
        st_todo: 2,
        st_doing: 2,
        st_done: 1,
    });
    expect(groups.totals).toEqual({ amount: 95 });
    const all = await keysOf(w.alice, routes.rowsPage(grouped), 2);
    expect(all).toHaveLength(5);
    expect(new Set(all).size).toBe(5);
});

it('reads a board, a calendar, a list and a gallery of one table', async () => {
    const { w, dataset, routes } = await tasksWorld();
    const make = async (extra: Record<string, unknown>) =>
        (
            await json<ViewSaved>(
                w.alice(routes.views, 'POST', {
                    schema: 1,
                    definition: definition(dataset.id, { visibility: 'personal', ...extra }),
                }),
                201,
            )
        ).view.id;

    // Board: a column per status, each with its count and its own cards.
    const board = await make({
        layout: 'board',
        query: { sort: [{ field: 'amount', dir: 'desc' }] },
        options: { groupField: 'status', titleField: 'title' },
        totals: { amount: 'sum' },
    });
    const boardPage = await json<ViewRowsPage>(w.alice(routes.rowsPage(board), 'POST', { schema: 1 }));
    expect(Object.fromEntries(boardPage.groups!.map((g) => [String(g.key), [g.count, g.totals?.amount]]))).toEqual({
        null: [0, null],
        st_todo: [2, 15],
        st_doing: [2, 55],
        st_done: [1, 25],
    });
    expect(boardPage.rows.filter((r) => r.group === 'st_doing').map((r) => r.key)).toEqual(['"t02"', '"t05"']);
    // A column pages on alone.
    const column = await json<ViewRowsPage>(w.alice(routes.rowsPage(board), 'POST', { schema: 1, group: 'st_todo' }));
    expect(column.rows.map((r) => r.key)).toEqual(['"t01"', '"t04"']);
    // A card moves with a cell edit, and a stale move is a conflict.
    const moved = await json<RowWritten>(
        w.alice(routes.row('"t04"'), 'PATCH', { schema: 1, field: 'status', from: 'st_todo', to: 'st_done' }),
    );
    expect(moved.row.values.status).toBe('st_done');
    const stale = await json<{ code: string; current: unknown }>(
        w.alice(routes.row('"t04"'), 'PATCH', { schema: 1, field: 'status', from: 'st_todo', to: 'st_doing' }),
        409,
    );
    expect(stale.current).toBe('st_done');
    const after = await json<ViewRowsPage>(w.alice(routes.rowsPage(board), 'POST', { schema: 1 }));
    expect(after.groups!.find((g) => g.key === 'st_done')!.count).toBe(2);

    // Calendar: the entries that meet a range, and a range is required.
    const calendar = await make({
        layout: 'calendar',
        fields: [{ field: 'title' }, { field: 'due' }],
        options: { dateField: 'due' },
    });
    expect((await w.alice(routes.rowsPage(calendar), 'POST', { schema: 1 })).status).toBe(400);
    const march = await json<ViewRowsPage>(
        w.alice(routes.rowsPage(calendar), 'POST', {
            schema: 1,
            range: { from: '2026-03-02', to: '2026-03-04' },
            limit: 100,
        }),
    );
    expect(march.rows.map((r) => r.key).sort()).toEqual(['"t01"', '"t02"', '"t03"']);
    expect(march.range).toMatchObject({ from: '2026-03-02', to: '2026-03-04', dateField: 'due' });
    const empty = await json<ViewRowsPage>(
        w.alice(routes.rowsPage(calendar), 'POST', { schema: 1, range: { from: '2026-04-01', to: '2026-04-30' } }),
    );
    expect(empty.rows).toEqual([]);

    // List and gallery: rows in the view's order, with the layout's own options.
    const list = await make({
        layout: 'list',
        query: { sort: [{ field: 'due', dir: 'asc' }] },
        fields: [{ field: 'title' }, { field: 'due' }],
    });
    expect((await keysOf(w.alice, routes.rowsPage(list), 2)).slice(0, 3)).toEqual(['"t01"', '"t02"', '"t03"']);
    const gallery = await make({
        layout: 'gallery',
        query: { sort: [{ field: 'amount', dir: 'asc' }] },
        options: { titleField: 'title' },
    });
    expect(await keysOf(w.alice, routes.rowsPage(gallery), 3)).toEqual(['"t04"', '"t01"', '"t05"', '"t03"', '"t02"']);
    // Bob reads none of them.
    for (const id of [board, calendar, list, gallery]) {
        expect((await w.bob(routes.rowsPage(id), 'POST', { schema: 1 })).status).toBe(404);
    }
});

it('edits in place, as a compare-and-set that shows up in the changes and in a reader’s next read', async () => {
    const { w, dataset, routes } = await tasksWorld();
    await w.share(dataset.id);
    const since = (await json<{ token: string }>(w.bob(`${routes.changes}?since=start.0`))).token;
    // Bob reads but can't write.
    expect((await w.bob(routes.row('"t01"'), 'PATCH', { schema: 1, field: 'amount', from: 10, to: 11 })).status).toBe(
        403,
    );

    const edited = await json<RowWritten>(
        w.alice(routes.row('"t01"'), 'PATCH', { schema: 1, field: 'amount', from: 10, to: 12 }),
    );
    expect(edited.row.values.amount).toBe(12);
    // A second edit from the old value is a conflict: nothing is overwritten.
    const conflict = await json<{ current: unknown }>(
        w.alice(routes.row('"t01"'), 'PATCH', { schema: 1, field: 'amount', from: 10, to: 99 }),
        409,
    );
    expect(conflict.current).toBe(12);

    // A new row as a person: the title is required by nothing, the key is given.
    const made = await json<RowWritten>(
        w.alice(routes.rows, 'POST', {
            schema: 1,
            values: { id: 't06', title: 'Call Ada', amount: 1 },
            createId: 'create-0001',
        }),
        201,
    );
    expect(made.row.key).toBe('"t06"');

    // What Bob's cache sees since it last read: both rows, with stamps.
    const changes = await json<{ upserts: Array<{ key: string; values: Record<string, unknown> }> }>(
        w.bob(`${routes.changes}?since=${since}`),
    );
    expect(changes.upserts.map((u) => u.key).sort()).toEqual(['"t01"', '"t06"']);
    const seen = await json<ViewRowsPage>(w.bob(routes.rowsPage('default'), 'POST', { schema: 1, limit: 50 }));
    expect(seen.rows.find((r) => r.key === '"t01"')!.values.amount).toBe(12);
    expect(seen.rows).toHaveLength(6);
});

it('exports a view as CSV for the people who read it, and for no one else', async () => {
    const { w, dataset, routes } = await tasksWorld();
    const saved = await json<ViewSaved>(
        w.alice(routes.views, 'POST', {
            schema: 1,
            definition: definition(dataset.id, {
                name: 'Open work',
                visibility: 'dataset',
                query: {
                    filter: { field: 'status', op: 'is_not', value: 'st_done' },
                    sort: [{ field: 'amount', dir: 'asc' }],
                },
                fields: [{ field: 'title' }, { field: 'status' }, { field: 'amount' }],
            }),
        }),
        201,
    );
    const answer = await w.alice(`${routes.exportCsv(saved.view.id)}?schema=1`);
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(answer.headers.get('content-disposition')).toBe('attachment; filename="Open-work.csv"');
    const text = new TextDecoder().decode(new Uint8Array(await answer.arrayBuffer()).slice(3));
    expect(text.split('\r\n')).toEqual([
        'title,status,amount',
        'Plan the week,To do,5',
        'Draft the Acme brief,To do,10',
        'Write the notes,Doing,15',
        'Review pricing,Doing,40',
        '',
    ]);
    // Not shared yet: Bob can't tell the dataset exists.
    expect((await w.bob(`${routes.exportCsv(saved.view.id)}?schema=1`)).status).toBe(404);
    await w.share(dataset.id);
    expect((await w.bob(`${routes.exportCsv(saved.view.id)}?schema=1`)).status).toBe(200);
});

it('refuses people outside a Space and views of a table that isn’t theirs', async () => {
    const { w, dataset, routes } = await tasksWorld();
    // A Space only some members belong to: a dataset shared there is theirs alone.
    const closed = w.workspace.createSpace('Deals', 'Private deals');
    await w.workspace.spaceAccess.setMembersOnly(closed.id, 'alice', true);
    await w.share(dataset.id, closed.id);
    const saved = await json<ViewSaved>(
        w.alice(routes.views, 'POST', { schema: 1, definition: definition(dataset.id) }),
        201,
    );
    for (const [path, method, body] of [
        [routes.views, 'GET'],
        [routes.view(saved.view.id), 'GET'],
        [routes.rowsPage(saved.view.id), 'POST', { schema: 1 }],
        [routes.index(saved.view.id), 'POST', { schema: 1 }],
        [routes.lookup, 'POST', { schema: 1, keys: ['"t01"'] }],
        [`${routes.exportCsv(saved.view.id)}?schema=1`, 'GET'],
        [`${routes.changes}?since=start.0`, 'GET'],
        [routes.views, 'POST', { schema: 1, definition: definition(dataset.id, { visibility: 'personal' }) }],
        [routes.draft(saved.view.id), 'PUT', { schema: 1, definition: saved.view, baseVersion: 1 }],
        [routes.row('"t01"'), 'PATCH', { schema: 1, field: 'amount', from: 10, to: 1 }],
    ] as const) {
        expect((await w.bob(path, method, body)).status, `${method} ${path}`).toBe(404);
    }
    // Let Bob into the Space and he reads (a member may read, not save for everyone).
    await w.workspace.spaceAccess.setRole(closed.id, 'alice', 'bob', 'member');
    expect((await w.bob(routes.views)).status).toBe(200);
    expect((await w.bob(routes.views, 'POST', { schema: 1, definition: definition(dataset.id) })).status).toBe(403);
    // A view of one table is never read through another's route.
    await w.table('notes', [{ name: 'id', type: 'TEXT', primaryKey: true }], [{ id: 'n1' }]);
    const other = viewRoutes(dataset.id, 'notes');
    expect((await w.alice(other.view(saved.view.id))).status).toBe(404);
});

it('answers every view route as absent while the flag is off, and leaves the dataset alone', async () => {
    const { w, dataset, routes } = await tasksWorld({ dashboards: true, 'dataset-views': false });
    for (const [path, method, body] of [
        [routes.views, 'GET'],
        [routes.views, 'POST', { schema: 1, definition: definition(dataset.id) }],
        [routes.view('default'), 'GET'],
        [routes.rowsPage('default'), 'POST', { schema: 1 }],
        [`${routes.exportCsv('default')}?schema=1`, 'GET'],
        [routes.row('"t01"'), 'PATCH', { schema: 1, field: 'amount', from: 10, to: 1 }],
    ] as const) {
        expect((await w.alice(path, method, body)).status, `${method} ${path}`).toBe(404);
    }
    expect((await w.alice(`/data/datasets/${dataset.id}`)).status).toBe(200);
});

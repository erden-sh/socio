import { afterEach, describe, expect, it } from 'vitest';

import { PLUGIN_PAGE_PROBLEMS, pluginPageProblem } from '@socio/shared/plugins/plugin-pages';
import { pluginUpdateAdditionLabel, pluginUpdateDiff } from '@socio/shared/plugins/plugin-update';
import type { PluginDataset, PluginManifest } from '@socio/shared/plugins/plugins';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { parseManifest } from '../src/server/plugins/catalog.js';

import { cleanup, manifest, world } from './helpers/plugin-world.js';

// A plugin's pages that show one of its own dataset views (factory-292):
// `pages` is read when the manifest is, a bad reference makes only that
// page invalid, and the page's view resolves for each person to the real
// view its key became, or the table's default view once that is gone.

afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const COLUMNS = [
    { name: 'id', type: 'TEXT', primaryKey: true },
    { name: 'title', type: 'TEXT' },
    {
        name: 'status',
        type: 'TEXT',
        field: {
            kind: 'select',
            options: [
                { id: 'open', label: 'Open', color: 'blue' },
                { id: 'done', label: 'Done', color: 'green' },
            ],
        },
    },
];
const BOARD = { key: 'board', name: 'Board', layout: 'board', options: { groupField: 'status', titleField: 'title' } };
const ITEMS = { name: 'items', tables: [{ table: 'items', columns: COLUMNS, views: [BOARD] }] };
const PAGE = {
    path: '/board',
    title: 'Board',
    view: {
        dataset: 'items',
        table: 'items',
        view: 'board',
        empty: { title: 'No items yet', body: 'Add one with the example CLI.' },
    },
};

/** An Example plugin: an embed with deep links, its `items` dataset and pages. */
const example = (pages: unknown[] = [PAGE], extra: Record<string, unknown> = {}) => ({
    ...manifest('example', [ITEMS]),
    name: 'Example plugin',
    display: 'embed',
    bridge: { routes: true },
    audience: 'members',
    pages,
    ...extra,
});

describe('a manifest’s pages', () => {
    const parse = (value: unknown, warn: (line: string) => void = () => {}) =>
        parseManifest(value, 'catalog', warn) as PluginManifest;

    it('are read with their view, and its empty state as written', () => {
        expect(parse(example()).pages).toEqual([PAGE]);
        const plain = { path: '/', title: 'Home', view: { dataset: 'items', table: 'items', view: 'board' } };
        // `/` needs no deep links.
        expect(parse(example([plain], { bridge: {} })).pages).toEqual([plain]);
    });

    it('read each name by its own declaration’s rule: a table may start with _', () => {
        const warned: string[] = [];
        const tasks = { name: 'items', tables: [{ table: '_tasks', columns: COLUMNS, views: [BOARD] }] };
        const page = { ...PAGE, view: { ...PAGE.view, table: '_tasks' } };
        const parsed = parse({ ...example([page]), datasets: [tasks] }, (line) => warned.push(line));
        expect(parsed.pages).toEqual([page]);
        expect(warned).toEqual([]);
        expect(pluginPageProblem(parsed.datasets, parsed.pages![0]!)).toBeUndefined();
        // A table's name has no . or -, though a dataset's and a view key's may.
        expect(() => parse(example([{ ...PAGE, view: { ...PAGE.view, table: 'items.v2' } }]))).toThrow(
            /view.table must name/,
        );
    });

    it('refuse the manifest when their shape is wrong', () => {
        const refuses = (pages: unknown, extra: Record<string, unknown> = {}) =>
            expect(() => parse(example(pages as unknown[], extra)));
        refuses([PAGE], { display: 'tab' }).toThrow(/pages are for an embed/);
        refuses([]).toThrow(/pages must be a list of 1 to 16/);
        refuses([PAGE], { bridge: {} }).toThrow(/path \/board needs bridge.routes/);
        refuses([{ ...PAGE, path: '/board/' }]).toThrow(/path must be \//);
        refuses([{ ...PAGE, path: '/a/../b' }]).toThrow(/path must be \//);
        refuses([{ ...PAGE, path: '/__cb/x' }]).toThrow(/path must be \//);
        refuses([PAGE, PAGE]).toThrow(/\/board is listed twice/);
        refuses([{ ...PAGE, title: 'Two\nlines' }]).toThrow(/title must be 1 to 80 characters of plain text/);
        refuses([{ ...PAGE, title: 'x'.repeat(81) }]).toThrow(/title must be 1 to 80/);
        refuses([{ ...PAGE, icon: 'list' }]).toThrow(/field icon is not allowed/);
        refuses([{ ...PAGE, view: { ...PAGE.view, view: 'no spaces' } }]).toThrow(/view.view must name/);
        refuses([{ ...PAGE, view: { ...PAGE.view, filter: {} } }]).toThrow(/view field filter is not allowed/);
        refuses([{ ...PAGE, view: { ...PAGE.view, empty: { body: 'Only a body' } } }]).toThrow(
            /view.empty.title must be/,
        );
        refuses([{ ...PAGE, view: { ...PAGE.view, empty: { title: 'Hi', body: 'x'.repeat(301) } } }]).toThrow(
            /view.empty.body must be 1 to 300/,
        );
        refuses([PAGE], { webhooks: [{ path: '/board' }] }).toThrow(/\/board is a webhook/);
    });

    it('keep the plugin when a page names a view it doesn’t declare, and only that page is invalid', () => {
        const warned: string[] = [];
        const bad = { ...PAGE, path: '/gone', view: { ...PAGE.view, view: 'nope' } };
        const parsed = parse(example([PAGE, bad]), (line) => warned.push(line));
        expect(parsed.pages).toHaveLength(2);
        expect(warned).toEqual([expect.stringContaining(PLUGIN_PAGE_PROBLEMS.viewUndeclared)]);
        expect(pluginPageProblem(parsed.datasets, parsed.pages![0]!)).toBeUndefined();
    });

    it('name their problem by code: an undeclared or read dataset, table or view key', () => {
        const datasets = [ITEMS] as unknown as PluginDataset[];
        const code = (view: Partial<typeof PAGE.view>, from = datasets) =>
            pluginPageProblem(from, { path: '/board', view: { ...PAGE.view, ...view } })?.code;
        expect(code({})).toBeUndefined();
        // Names compare as the data space's do, without regard to case.
        expect(code({ dataset: 'ITEMS', table: 'Items', view: 'BOARD' })).toBeUndefined();
        expect(code({ dataset: 'other' })).toBe(PLUGIN_PAGE_PROBLEMS.datasetUndeclared);
        expect(code({}, [{ name: 'items', access: 'read' }])).toBe(PLUGIN_PAGE_PROBLEMS.datasetUndeclared);
        expect(code({}, [])).toBe(PLUGIN_PAGE_PROBLEMS.datasetUndeclared);
        expect(code({ table: 'other' })).toBe(PLUGIN_PAGE_PROBLEMS.tableUndeclared);
        expect(code({ view: 'other' })).toBe(PLUGIN_PAGE_PROBLEMS.viewUndeclared);
    });
});

describe('a page in an update’s review', () => {
    const parse = (value: unknown) => parseManifest(value, 'catalog') as PluginManifest;
    const LIST = { key: 'list', name: 'List', layout: 'list' };
    const TWO = { name: 'items', tables: [{ table: 'items', columns: COLUMNS, views: [BOARD, LIST] }] };
    const RECENT = { path: '/recent', title: 'Recent', view: { dataset: 'items', table: 'items', view: 'list' } };
    const version = (pages: unknown[], to = '1.0.0') => parse({ ...example(pages), datasets: [TWO], version: to });

    it('lists a new page that shows a view, in plain words', () => {
        const { additions } = pluginUpdateDiff(version([PAGE]), version([PAGE, RECENT], '2.0.0'), {});
        expect(additions).toEqual([
            {
                key: 'page-view:/recent:items/items/list',
                kind: 'page-view',
                path: '/recent',
                title: 'Recent',
                dataset: 'items',
            },
        ]);
        expect(pluginUpdateAdditionLabel(additions[0]!)).toBe(
            'Shows Recent as a Socio view of its items data. People see it only if that data is shared with them.',
        );
        // A page that now shows another view is listed again.
        const moved = { ...PAGE, view: { ...PAGE.view, view: 'list' } };
        expect(pluginUpdateDiff(version([PAGE]), version([moved], '2.0.0'), {}).additions.map((a) => a.key)).toEqual([
            'page-view:/board:items/items/list',
        ]);
    });

    it('adds nothing for an unchanged page, a new title or empty state, or a page dropped', () => {
        expect(pluginUpdateDiff(version([PAGE]), version([PAGE], '2.0.0'), {}).additions).toEqual([]);
        const retitled = { ...PAGE, title: 'Items', view: { ...PAGE.view, empty: { title: 'Nothing here' } } };
        expect(pluginUpdateDiff(version([PAGE]), version([retitled], '2.0.0'), {}).additions).toEqual([]);
        expect(pluginUpdateDiff(version([PAGE, RECENT]), version([PAGE], '2.0.0'), {}).additions).toEqual([]);
        // A reference respelled in another case is the same view; the path is matched exactly.
        const shouted = { ...PAGE, view: { ...PAGE.view, dataset: 'ITEMS', table: 'Items', view: 'BOARD' } };
        expect(pluginUpdateDiff(version([PAGE]), version([shouted], '2.0.0'), {}).additions).toEqual([]);
        const moved = { ...PAGE, path: '/Board' };
        expect(pluginUpdateDiff(version([PAGE]), version([moved], '2.0.0'), {}).additions.map((a) => a.key)).toEqual([
            'page-view:/Board:items/items/board',
        ]);
    });
});

describe('a page’s view for each person', () => {
    const setup = async (pages: unknown[] = [PAGE]) => {
        const f = await world({}, [example(pages)]);
        await f.platform.plugins.install('example');
        const [dataset] = f.datasetRows('plugin:example');
        const alice = await f.as('alice');
        const bob = await f.as('bob');
        const page = (as: typeof alice, path = '/board') =>
            as(`/plugins/example/page-view?path=${encodeURIComponent(path)}`);
        const declared = f.workspace.db
            .prepare('SELECT viewId FROM data_plugin_views WHERE pluginId = ? AND viewKey = ?')
            .get('example', 'board') as { viewId: string };
        return { f, dataset: dataset!, alice, bob, page, viewId: declared.viewId };
    };

    it('opens the real view the key became, with the page’s empty state', async () => {
        const { f, dataset, alice, page, viewId } = await setup();
        const answer = await page(alice);
        expect(answer).toEqual({
            status: 200,
            body: {
                state: 'view',
                datasetId: dataset.id,
                datasetName: dataset.name,
                table: 'items',
                viewId,
                fallback: false,
                // The resolved view's layout, for the page's words ("board" or "view").
                layout: 'board',
                empty: PAGE.view.empty,
                // The admin manages it, and no Space reads it yet.
                unshared: true,
            },
        });
        // The shell lists the page with its title.
        const alicePerson = DEFAULT_MOCK_USERS.find((user) => user.id === 'alice')!;
        const entry = f.platform.plugins.launcher(alicePerson).find((item) => item.id === 'example');
        expect(entry?.pages).toEqual([{ path: '/board', title: 'Board' }]);
    });

    it('tells a member who can’t read the dataset, and opens it once it is shared with their Space', async () => {
        const { f, dataset, alice, bob, page, viewId } = await setup();
        // No dataset id for a member: only an admin is offered its sharing.
        expect(await page(bob)).toEqual({
            status: 200,
            body: { state: 'not_shared', code: 'plugins.page_view_not_shared', dataset: 'items', layout: 'board' },
        });
        const space = f.workspace.dots()[0]!.spaceId;
        expect((await alice(`/data/datasets/${dataset.id}`, 'PATCH', { sharedSpaceId: space })).status).toBe(200);
        expect((await page(bob)).body).toMatchObject({ state: 'view', viewId, fallback: false });
        expect((await page(bob)).body.unshared).toBeUndefined();
        // Once shared, the admin's note is gone too.
        expect((await page(alice)).body.unshared).toBeUndefined();
    });

    it('falls back to the table’s default view when the declared view is gone', async () => {
        const { f, alice, page, viewId } = await setup();
        f.workspace.db.prepare('UPDATE data_views SET deletedAt = 1, deletedBy = ? WHERE id = ?').run('alice', viewId);
        // The default view is a table, so the page's words say "view".
        expect((await page(alice)).body).toMatchObject({
            state: 'view',
            viewId: 'default',
            fallback: true,
            layout: 'table',
        });
        expect((await page(await f.as('bob'))).body).toMatchObject({ state: 'not_shared', layout: 'table' });
    });

    it('keeps the view when an admin renames it', async () => {
        const { f, alice, page, viewId } = await setup();
        const row = f.workspace.db.prepare('SELECT definition FROM data_views WHERE id = ?').get(viewId) as {
            definition: string;
        };
        f.workspace.db
            .prepare('UPDATE data_views SET definition = ? WHERE id = ?')
            .run(JSON.stringify({ ...JSON.parse(row.definition), name: 'Renamed' }), viewId);
        expect((await page(alice)).body).toMatchObject({ viewId, fallback: false });
    });

    it('answers a bad reference by its code, and an unknown page or plugin with a 404', async () => {
        const bad = { ...PAGE, path: '/gone', view: { ...PAGE.view, table: 'nope' } };
        const { f, alice, page } = await setup([PAGE, bad]);
        expect((await page(alice, '/gone')).body).toEqual({
            state: 'unavailable',
            code: PLUGIN_PAGE_PROBLEMS.tableUndeclared,
        });
        const alicePerson = DEFAULT_MOCK_USERS.find((user) => user.id === 'alice')!;
        expect(f.platform.plugins.launcher(alicePerson).find((item) => item.id === 'example')?.pages).toEqual([
            { path: '/board', title: 'Board' },
            { path: '/gone', title: 'Board', problem: PLUGIN_PAGE_PROBLEMS.tableUndeclared },
        ]);
        expect(await page(alice, '/elsewhere')).toMatchObject({
            status: 404,
            body: { code: 'plugins.page_not_found' },
        });
        expect((await alice('/plugins/nobody/page-view?path=/board')).status).toBe(404);
    });

    it('is unavailable while the need is unbound', async () => {
        const { f, alice, page } = await setup();
        f.workspace.db.prepare('UPDATE data_plugin_bindings SET unboundAt = 1 WHERE pluginId = ?').run('example');
        expect((await page(alice)).body).toEqual({ state: 'unavailable', code: 'plugins.page_view_unbound' });
    });
});

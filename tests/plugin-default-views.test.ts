import { afterEach, describe, expect, it } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';
import { pluginUpdateDiff } from '@socio/shared/plugins/plugin-update';
import { parsePluginTableViews } from '@socio/shared/plugins/plugin-views';
import type { PluginDataset, PluginManifest } from '@socio/shared/plugins/plugins';

import type { TableViews } from '../src/server/dataspace/table-views.js';
import { parseManifest } from '../src/server/plugins/catalog.js';

import { updateAcked } from './helpers/plugin-update.js';
import { cleanup, manifest, world } from './helpers/plugin-world.js';

// Default views (CB-451 follow-up): shared views a plugin's manifest
// declares on the tables it writes, checked when the manifest is read and
// created once at install, enable and update; after that they are the
// workspace's.

afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

type World = Awaited<ReturnType<typeof world>>;

const STAGES = [
    { id: 'open', label: 'Open', color: 'blue' },
    { id: 'booked', label: 'Booked', color: 'green' },
];
const COLUMNS = [
    { name: 'id', type: 'TEXT', primaryKey: true },
    { name: 'title', type: 'TEXT' },
    { name: 'status', type: 'TEXT', field: { kind: 'select', label: 'Status', options: STAGES } },
    { name: 'total', type: 'INTEGER', field: { kind: 'currency', currency: 'USD', minorUnits: true } },
];
const BOARD = {
    key: 'by-status',
    name: 'By status',
    layout: 'board',
    options: { groupField: 'status', titleField: 'title' },
};
const OPEN = {
    key: 'open',
    name: 'Open events',
    layout: 'table',
    query: { filter: { field: 'status', op: 'is', value: 'open' }, sort: [{ field: 'total', dir: 'desc' }] },
    fields: [{ field: 'title' }, { field: 'total' }],
};

const need = (views: unknown[], extra: Record<string, unknown> = {}) => ({
    name: 'events',
    tables: [{ table: 'events', columns: COLUMNS, views }],
    ...extra,
});
const acme = (views: unknown[] = [BOARD, OPEN], version = '1.0.0') => ({
    ...manifest('acme-events', [need(views)]),
    name: 'Acme events',
    version,
});

describe('a manifest’s default views', () => {
    const parse = (views: unknown) => () =>
        parsePluginTableViews(views, { table: 'events', columns: COLUMNS as never }, 'catalog dataset events');

    it('are read in the view contract’s shape, shared, with their key', () => {
        const parsed = parseManifest(acme(), 'catalog').datasets![0]!.tables![0]!.views;
        expect(parsed).toEqual([
            {
                key: 'by-status',
                name: 'By status',
                layout: 'board',
                query: {},
                options: { groupField: 'status', titleField: 'title' },
            },
            { ...OPEN, query: { ...OPEN.query, sort: [{ field: 'total', dir: 'desc' }] }, options: {} },
        ]);
        // `visibility: "dataset"` and the current schema may be said.
        expect(parse([{ ...BOARD, visibility: 'dataset', schema: 1 }])()).toHaveLength(1);
    });

    it('are refused when they don’t fit the contract or the declared table', () => {
        expect(parse({})).toThrow(/views must be a list of at most 20/);
        expect(parse([BOARD, { ...OPEN, key: 'BY-STATUS' }])).toThrow(/BY-STATUS is listed twice/);
        expect(parse([{ ...BOARD, key: 'no spaces' }])).toThrow(/a key is 1 to 63 letters/);
        expect(parse([{ ...BOARD, visibility: 'personal' }])).toThrow(/visibility is "dataset" or absent/);
        expect(parse([{ ...BOARD, id: 'v1' }])).toThrow(/id is not declared; Socio sets it/);
        expect(parse([{ ...BOARD, layout: 'timeline' }])).toThrow(/view by-status layout:/);
        expect(parse([{ ...BOARD, colour: 'red' }])).toThrow(/view by-status: .*colour/);
        expect(parse([{ ...BOARD, options: {} }])).toThrow(/options.groupField: A board needs a group field/);
        expect(parse([{ ...OPEN, fields: [{ field: 'nope' }] }])).toThrow(
            /view open fields\[0\].field: the table declares no column nope/,
        );
        expect(parse([{ ...OPEN, query: { filter: { any: [{ field: 'gone', op: 'eq', value: 1 }] } } }])).toThrow(
            /query.filter.any\[0\].field: the table declares no column gone/,
        );
        expect(parse([{ ...BOARD, options: { groupField: 'total' } }])).toThrow(
            /options.groupField: total is a currency field; a board takes select, person, checkbox/,
        );
        // The server's rules against the declared columns' kinds and options.
        expect(parse([{ ...BOARD, query: { groupBy: [{ field: 'status' }] } }])).toThrow(
            /query.groupBy: a board isn't grouped by the query/,
        );
        expect(parse([{ ...BOARD, options: { ...BOARD.options, columns: [{ value: 'lost' }] } }])).toThrow(
            /options.columns\[0\].value: "lost" is not a column of a select board/,
        );
        expect(parse([{ ...OPEN, totals: { status: 'sum' } }])).toThrow(
            /totals.status: a sum totals a number field; status is a select field/,
        );
        expect(parse([{ ...OPEN, query: { filter: { field: 'status', op: 'gt', value: 1 } } }])).toThrow(
            /query.filter.op: gt doesn't fit the select field status/,
        );
        expect(parse([{ ...BOARD, options: { groupField: 'title' } }])).toThrow(
            /options.groupField: title is a text field; a board takes select, person, checkbox/,
        );
        expect(
            parse([{ ...BOARD, options: { ...BOARD.options, columns: [{ value: 'booked' }, { value: null }] } }])(),
        ).toHaveLength(1);
        // Only a writer declares views.
        expect(() =>
            parseManifest(
                { ...manifest('acme-events', [need([BOARD], { access: 'read' })]), name: 'Acme events' },
                'catalog',
            ),
        ).toThrow(/table events: a read need declares no views/);
    });

    it('are no addition in an update’s review: they grant no access', () => {
        const before = parseManifest(acme([]), 'catalog') as PluginManifest;
        const after = parseManifest(acme([BOARD, OPEN], '2.0.0'), 'catalog') as PluginManifest;
        expect(pluginUpdateDiff(before, after, {}).additions).toEqual([]);
    });
});

/** The live shared views of the plugin's dataset, oldest first. */
const stored = (f: World, datasetId: string) =>
    f.workspace.db
        .prepare(
            "SELECT id, ownerUserId, updatedBy, version, definition FROM data_views WHERE datasetId = ? AND deletedAt IS NULL AND visibility = 'dataset' ORDER BY createdAt, rowid",
        )
        .all(datasetId)
        .map((row) => {
            const { definition, ...rest } = row as {
                id: string;
                ownerUserId: string;
                updatedBy: string;
                version: number;
                definition: string;
            };
            return { ...rest, definition: JSON.parse(definition) as ViewDefinition };
        });

/** Puts a manifest for `acme-events` in the catalog, as a catalog refresh would. */
const offer = (f: World, value: unknown) =>
    (f.platform.plugins as unknown as { catalog: Map<string, unknown> }).catalog.set(
        'acme-events',
        parseManifest(value, 'catalog'),
    );

describe('default views at install, enable and update', () => {
    it('are created once, and stay the workspace’s', async () => {
        const f = await world({}, [acme()]);
        await f.platform.plugins.install('acme-events');
        const [dataset] = f.datasetRows('plugin:acme-events');
        const views = (f.platform.data as unknown as { tableViews: TableViews }).tableViews;

        // Made at install, shared, by the plugin, whatever the dataset-views flag says (off here).
        const made = stored(f, dataset!.id);
        expect(made.map((view) => [view.definition.name, view.ownerUserId, view.updatedBy, view.version])).toEqual([
            ['By status', 'plugin:acme-events', 'plugin:acme-events', 1],
            ['Open events', 'plugin:acme-events', 'plugin:acme-events', 1],
        ]);
        // No fields declared: every field, in column order.
        expect(made[0]!.definition.fields.map((field) => field.field)).toEqual(['id', 'title', 'status', 'total']);
        expect(made[1]!.definition).toMatchObject({ visibility: 'dataset', fields: OPEN.fields, query: OPEN.query });

        // An admin sees them and edits one.
        const list = views.list('alice', dataset!.id, 'events', '1');
        expect(list.views.map((view) => view.name)).toEqual(['All rows', 'By status', 'Open events']);
        const open = made[1]!;
        views.save('alice', dataset!.id, 'events', open.id, {
            schema: 1,
            definition: { ...open.definition, name: 'Open, by total' },
            baseVersion: 1,
        });
        // An admin deletes the board (no route does yet; a soft delete as a later one would).
        f.workspace.db
            .prepare('UPDATE data_views SET deletedAt = 1, deletedBy = ? WHERE id = ?')
            .run('alice', made[0]!.id);

        // Disable and enable: nothing is made again or overwritten.
        await f.platform.plugins.setEnabled('acme-events', false);
        await f.platform.plugins.setEnabled('acme-events', true);
        expect(stored(f, dataset!.id).map((view) => [view.definition.name, view.version])).toEqual([
            ['Open, by total', 2],
        ]);

        // An update drops `open` and adds `recent`: `open`'s view stays, `recent` is made, `by-status` isn't.
        const recent = { key: 'recent', name: 'Recent', layout: 'list', options: { titleField: 'title' } };
        offer(f, acme([BOARD, recent], '2.0.0'));
        // Views add nothing to review: the update needs no acknowledgment.
        expect(f.platform.plugins.updateReview('acme-events')?.additions ?? []).toEqual([]);
        await updateAcked(f.platform.plugins, 'acme-events');
        expect(f.platform.plugins.current('acme-events')?.version).toBe('2.0.0');
        expect(stored(f, dataset!.id).map((view) => [view.definition.name, view.ownerUserId])).toEqual([
            ['Open, by total', 'plugin:acme-events'],
            ['Recent', 'plugin:acme-events'],
        ]);

        const audit = f.workspace.db
            .prepare(
                "SELECT actorKind, actorId, target, detail FROM data_audit WHERE action = 'view_create' ORDER BY createdAt, rowid",
            )
            .all()
            .map((row) => ({ ...row }));
        expect(audit).toEqual([
            {
                actorKind: 'plugin',
                actorId: 'acme-events',
                target: expect.stringMatching(/\.events: By status$/),
                detail: 'shared, as the manifest declares (by-status)',
            },
            {
                actorKind: 'plugin',
                actorId: 'acme-events',
                target: expect.stringMatching(/\.events: Open events$/),
                detail: 'shared, as the manifest declares (open)',
            },
            {
                actorKind: 'plugin',
                actorId: 'acme-events',
                target: expect.stringMatching(/\.events: Recent$/),
                detail: 'shared, as the manifest declares (recent)',
            },
        ]);
    });

    it('store a view, its record and its audit line together, or none of them', async () => {
        const f = await world({}, [acme([OPEN])]);
        const audit = (f.platform.data as unknown as { repos: { audit: { record: (entry: unknown) => void } } }).repos
            .audit;
        const record = audit.record.bind(audit);
        // The audit line fails during the install: the view and its record roll back with it.
        let fail = true;
        audit.record = (entry) => {
            if (fail && (entry as { action: string }).action === 'view_create') {
                throw new Error('The audit is down.');
            }
            record(entry);
        };
        const lines: string[] = [];
        const log = console.log;
        console.log = (line: string) => lines.push(line);
        try {
            await f.platform.plugins.install('acme-events');
        } finally {
            console.log = log;
            fail = false;
        }
        expect(lines).toContainEqual(
            expect.stringMatching(/making plugin acme-events's view open on .* failed \(The audit is down/),
        );
        const [dataset] = f.datasetRows('plugin:acme-events');
        const records = () =>
            f.workspace.db.prepare('SELECT viewKey, viewId FROM data_plugin_views').all() as Array<{
                viewKey: string;
                viewId: string;
            }>;
        expect(stored(f, dataset!.id)).toEqual([]);
        expect(records()).toEqual([]);
        // The next enable makes it, once.
        await f.platform.plugins.setEnabled('acme-events', false);
        await f.platform.plugins.setEnabled('acme-events', true);
        const made = stored(f, dataset!.id);
        expect(made.map((view) => view.definition.name)).toEqual(['Open events']);
        expect(records()).toEqual([{ viewKey: 'open', viewId: made[0]!.id }]);
    });

    it('wait for another unit of work, then make each view once', async () => {
        const f = await world({}, [acme([OPEN])]);
        await f.platform.plugins.install('acme-events');
        const [dataset] = f.datasetRows('plugin:acme-events');
        const { uow } = sqliteData(f.workspace.db);
        let release!: () => void;
        const unit = uow.run(() => new Promise<void>((resolve) => (release = resolve)), { label: 'held unit' });
        while (!uow.foreignUnit) {
            await Promise.resolve();
        }
        const update = parseManifest(acme([OPEN, BOARD]), 'catalog').datasets as PluginDataset[];
        // Twice while the unit is open: both queue behind it.
        f.platform.data.ensurePluginDatasets('acme-events', update);
        f.platform.data.ensurePluginDatasets('acme-events', update);
        expect(stored(f, dataset!.id).map((view) => view.definition.name)).toEqual(['Open events']);
        release();
        await unit;
        await uow.run(async () => {}, { label: 'after the queue' });
        expect(stored(f, dataset!.id).map((view) => view.definition.name)).toEqual(['Open events', 'By status']);
    });

    it('refuse an install or update whose view a save would refuse against the declared table', async () => {
        const blob = [...COLUMNS, { name: 'scan', type: 'BLOB' }];
        const refused = [
            { ...OPEN, query: { filter: { field: 'status', op: 'is', value: 'lost' } } },
            { ...OPEN, query: { filter: { field: 'total', op: 'gt', value: 'many' } } },
            { ...OPEN, query: { filter: { field: 'total', op: 'gt' } } },
            { ...OPEN, query: { sort: [{ field: 'total' }, { field: 'total', dir: 'desc' }] } },
            { ...OPEN, query: { groupBy: [{ field: 'status', bucket: 'month' }] } },
            { ...OPEN, query: { filter: { field: 'title', op: 'contains', value: { $param: 'q' } } } },
            { ...OPEN, fields: [{ field: 'scan' }] },
        ];
        const f = await world({}, [acme([OPEN])]);
        for (const view of refused) {
            offer(f, {
                ...acme([view]),
                datasets: [{ name: 'events', tables: [{ table: 'events', columns: blob, views: [view] }] }],
            });
            await expect(
                f.platform.plugins.install('acme-events'),
                JSON.stringify(view.query ?? view.fields),
            ).rejects.toMatchObject({
                code: 'dataspace.manifest_view_invalid',
                message: expect.stringMatching(/the manifest's view "open" doesn't fit the table it declares/),
            });
        }
        // Nothing was made, and the valid declaration installs.
        expect(f.datasetRows('plugin:acme-events')).toEqual([]);
        offer(f, acme([OPEN]));
        await f.platform.plugins.install('acme-events');
        const [dataset] = f.datasetRows('plugin:acme-events');
        expect(stored(f, dataset!.id).map((view) => view.definition.name)).toEqual(['Open events']);
        // An update that adds a bad view is refused too, and changes nothing.
        offer(
            f,
            acme(
                [OPEN, { ...OPEN, key: 'lost', query: { filter: { field: 'status', op: 'is', value: 'lost' } } }],
                '2.0.0',
            ),
        );
        await expect(updateAcked(f.platform.plugins, 'acme-events')).rejects.toMatchObject({
            code: 'dataspace.manifest_view_invalid',
        });
        expect(f.platform.plugins.current('acme-events')?.version).toBe('1.0.0');
    });

    it('skip a view that no longer fits the table, and make it once it does', async () => {
        const f = await world({}, [acme([OPEN])]);
        await f.platform.plugins.install('acme-events');
        const [dataset] = f.datasetRows('plugin:acme-events');
        const alice = await f.as('alice');
        // An admin makes `status` plain text: a board can't group by it.
        const fields = `/data/datasets/${dataset!.id}/tables/events/fields/status`;
        expect((await alice(fields, 'PUT', { schema: 1, kind: 'text', settings: {}, baseVersion: 1 })).status).toBe(
            200,
        );
        const lines: string[] = [];
        const log = console.log;
        console.log = (line: string) => lines.push(line);
        try {
            offer(f, acme([OPEN, BOARD], '2.0.0'));
            await updateAcked(f.platform.plugins, 'acme-events');
        } finally {
            console.log = log;
        }
        // The update still lands; the board is skipped and logged.
        expect(f.platform.plugins.current('acme-events')?.version).toBe('2.0.0');
        expect(stored(f, dataset!.id).map((view) => view.definition.name)).toEqual(['Open events']);
        expect(lines.filter((line) => line.includes('by-status'))).toEqual([
            expect.stringMatching(/plugin acme-events's view by-status on .*\.events doesn't fit the table, skipped/),
        ]);

        // The admin makes it a select again: the next enable makes the board.
        expect(
            (
                await alice(fields, 'PUT', {
                    schema: 1,
                    kind: 'select',
                    settings: { options: STAGES },
                    baseVersion: 2,
                })
            ).status,
        ).toBe(200);
        await f.platform.plugins.setEnabled('acme-events', false);
        await f.platform.plugins.setEnabled('acme-events', true);
        expect(stored(f, dataset!.id).map((view) => view.definition.name)).toEqual(['Open events', 'By status']);
    });
});

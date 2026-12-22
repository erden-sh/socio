/**
 * The upgrade path end to end: a workspace that already has datasets, from
 * before row stamps (their files have no stamp tables) and before views and
 * dashboards, opened with both flags on for the first time. Nothing is
 * migrated at boot: each file gets its stamps on its first write or its
 * first changes read, and what people already had stays readable.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it } from 'vitest';

import type { DashboardResponse, DashboardRunResponse } from '@socio/shared/dashboards/api';
import {
    viewRoutes,
    type ViewListResponse,
    type ViewRowsPage,
    type ViewSaved,
    type RowWritten,
} from '@socio/shared/dataset-views/contract';

import { BOTH_FLAGS, json, makeWorld, type World } from './helpers/dv-e2e.js';

// The old build: neither feature is there yet.
const OFF = { 'dataset-views': false, dashboards: false };

const worlds: World[] = [];
const dirs: string[] = [];
afterEach(async () => {
    for (const w of worlds.splice(0).reverse()) {
        await w.dispose();
    }
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

/** Every `.sqlite` file under `dir`: the datasets' files among them. */
function sqliteFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true, recursive: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.sqlite'))
        .map((entry) => join(entry.parentPath, entry.name));
}

/** Makes a dataset file what a build before row stamps left: no stamp tables or triggers, `user_version` 1. */
function unstamp(path: string) {
    const db = new DatabaseSync(path);
    try {
        const names = (type: string) =>
            (db.prepare('SELECT name FROM sqlite_master WHERE type=?').all(type) as Array<{ name: string }>).map(
                (row) => row.name,
            );
        for (const name of names('trigger').filter((n) => n.startsWith('_keep_stamp_'))) {
            db.exec(`DROP TRIGGER "${name}"`);
        }
        for (const name of names('table').filter((n) => n.startsWith('_stamps_') || n.startsWith('_stamp_'))) {
            db.exec(`DROP TABLE "${name}"`);
        }
        // The column the stamps added to the writer's table goes too, so the upgrade adds it again.
        db.exec('ALTER TABLE _writer DROP COLUMN stampFloor');
        db.exec('PRAGMA user_version=1');
    } finally {
        db.close();
    }
}
const hasFloorColumn = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
        return (db.prepare('PRAGMA table_info(_writer)').all() as Array<{ name: string }>).some(
            (c) => c.name.toLowerCase() === 'stampfloor',
        );
    } finally {
        db.close();
    }
};
const hasStamps = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
        return !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='_stamp_seq'").get();
    } finally {
        db.close();
    }
};

/**
 * Sends a request until the dataset's row stamps are built in the background:
 * the first answers of an upgraded file may be `dataspace.stamps_preparing`.
 */
async function whenPrepared(send: () => Promise<Response> | Response) {
    for (let i = 0; i < 200; i++) {
        const answer = await send();
        if (answer.status !== 503 || !(await answer.clone().text()).includes('dataspace.stamps_preparing')) {
            return answer;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('The dataset was never prepared.');
}

it('opens datasets from before stamps with both flags on, and keeps every row, view and dashboard working', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cb-dv-upgrade-'));
    dirs.push(root);
    const dataDir = join(root, 'data');
    mkdirSync(dataDir);
    const database = join(root, 'app.sqlite');

    // The old workspace: no flags, a dataset with rows people have used for a while.
    const old = await makeWorld({ flags: OFF, dataDir, database });
    await old.table(
        'orders',
        [
            { name: 'id', type: 'TEXT', primaryKey: true },
            { name: 'amount', type: 'REAL' },
            { name: 'kind', type: 'TEXT' },
        ],
        [
            { id: 'o1', amount: 10, kind: 'card' },
            { id: 'o2', amount: 20, kind: 'cash' },
            { id: 'o3', amount: 30, kind: 'card' },
        ],
    );
    const datasetId = (await old.dataset()).id;
    // Views and dashboards aren't there yet.
    expect((await old.alice(`/data/datasets/${datasetId}/tables/orders/views`)).status).toBe(404);
    expect((await old.alice('/dashboards')).status).toBe(404);
    await old.dispose();
    const files = sqliteFiles(dataDir);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
        unstamp(file);
        expect(hasStamps(file)).toBe(false);
        expect(hasFloorColumn(file)).toBe(false);
    }

    // The same database and files, restarted with both flags on for the first time.
    const w = await makeWorld({ flags: BOTH_FLAGS, dataDir, database });
    worlds.push(w);
    const routes = viewRoutes(datasetId, 'orders');
    // Reading a view needs no stamps, and sends every row that was there.
    const list = await json<ViewListResponse>(w.alice(routes.views));
    expect(list.table).toMatchObject({ name: 'orders', hasKey: true });
    const all = await json<ViewRowsPage>(
        whenPrepared(() => w.alice(routes.rowsPage('default'), 'POST', { schema: 1 })),
    );
    expect(all.rows.map((r) => r.key).sort()).toEqual(['"o1"', '"o2"', '"o3"']);
    // A shared view and a CSV export of the old rows.
    await w.share(datasetId);
    const saved = await json<ViewSaved>(
        w.alice(routes.views, 'POST', {
            schema: 1,
            definition: {
                schema: 1,
                dataset: datasetId,
                table: 'orders',
                name: 'Card orders',
                layout: 'table',
                query: { filter: { field: 'kind', op: 'is', value: 'card' }, sort: [{ field: 'amount', dir: 'desc' }] },
                fields: [{ field: 'id' }, { field: 'amount' }],
                options: {},
                visibility: 'dataset',
            },
        }),
        201,
    );
    expect(
        (await json<ViewRowsPage>(w.bob(routes.rowsPage(saved.view.id), 'POST', { schema: 1 }))).rows.map((r) => r.key),
    ).toEqual(['"o3"', '"o1"']);
    expect((await w.alice(`${routes.exportCsv(saved.view.id)}?schema=1`)).status).toBe(200);

    // A cache that has nothing yet is told to reconcile; the first read gave it a token to start from.
    const reconcile = await json<{ reconcile?: boolean; token: string }>(w.alice(`${routes.changes}?since=start.0`));
    expect(reconcile.reconcile).toBe(true);
    const first = await json<ViewRowsPage>(w.alice(routes.rowsPage('default'), 'POST', { schema: 1 }));
    expect(first.datasetToken).toMatch(/^[\w-]+\.\d+$/);
    expect(first.rows.every((r) => typeof r.stamp === 'string')).toBe(true);
    expect(files.some(hasStamps)).toBe(true);
    expect(files.some(hasFloorColumn)).toBe(true);
    // An edit after the upgrade moves one row's stamp; the others stay.
    const edited = await json<RowWritten>(
        w.alice(routes.row('"o2"'), 'PATCH', { schema: 1, field: 'amount', from: 20, to: 25 }),
    );
    expect(edited.row.values.amount).toBe(25);
    const later = await json<{ upserts: Array<{ key: string }>; reconcile?: boolean }>(
        w.alice(`${routes.changes}?since=${first.datasetToken}`),
    );
    expect([later.reconcile, later.upserts.map((u) => u.key)]).toEqual([undefined, ['"o2"']]);

    // A dashboard over the old rows, run as each person.
    const made = await json<DashboardResponse>(
        w.alice('/dashboards', 'POST', {
            spaceId: w.spaceId,
            definition: {
                schema: 1,
                title: 'Orders',
                sources: { orders: { dataset: datasetId, table: 'orders' } },
                layout: { rows: [{ blocks: ['kpis'] }] },
                blocks: {
                    kpis: {
                        type: 'tiles',
                        title: 'Totals',
                        query: { source: 'orders', measures: [{ name: 'total', op: 'sum', field: 'amount' }] },
                        tiles: [{ measure: 'total', label: 'Total' }],
                    },
                },
            },
        }),
        201,
    );
    await json(w.alice(`/dashboards/${made.dashboard.id}/publish`, 'POST'));
    for (const person of [w.alice, w.bob]) {
        const run = await json<DashboardRunResponse>(person(`/dashboards/${made.dashboard.id}/run`, 'POST', {}));
        const kpis = run.blocks.kpis;
        expect(kpis?.status === 'ok' ? kpis.result.rows.map((r) => r.values) : kpis).toEqual([{ total: 65 }]);
    }
});

it('turns the flags on for a database that never had a dataset: nothing to migrate, everything empty', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cb-dv-upgrade-'));
    dirs.push(root);
    const dataDir = join(root, 'data');
    mkdirSync(dataDir);
    const database = join(root, 'app.sqlite');
    const before = await makeWorld({ flags: OFF, dataDir, database });
    await before.dispose();
    const w = await makeWorld({ flags: BOTH_FLAGS, dataDir, database });
    worlds.push(w);
    expect((await json<{ dashboards: unknown[] }>(w.alice('/dashboards'))).dashboards).toEqual([]);
    // The first table is made as it always was, and views read it.
    await w.table('t', [{ name: 'id', type: 'TEXT', primaryKey: true }], [{ id: 'a' }]);
    const dataset = await w.dataset();
    const page = await json<ViewRowsPage>(
        w.alice(viewRoutes(dataset.id, 't').rowsPage('default'), 'POST', { schema: 1 }),
    );
    expect(page.rows.map((r) => r.key)).toEqual(['"a"']);
});

it('stamps an old file on a person’s first edit too, when nothing read it first', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cb-dv-upgrade-'));
    dirs.push(root);
    const dataDir = join(root, 'data');
    mkdirSync(dataDir);
    const database = join(root, 'app.sqlite');
    const old = await makeWorld({ flags: OFF, dataDir, database });
    await old.table(
        'orders',
        [
            { name: 'id', type: 'TEXT', primaryKey: true },
            { name: 'amount', type: 'REAL' },
        ],
        [
            { id: 'o1', amount: 10 },
            { id: 'o2', amount: 20 },
        ],
    );
    const datasetId = (await old.dataset()).id;
    await old.dispose();
    const files = sqliteFiles(dataDir);
    for (const file of files) {
        unstamp(file);
        expect(hasFloorColumn(file)).toBe(false);
    }

    const w = await makeWorld({ flags: BOTH_FLAGS, dataDir, database });
    worlds.push(w);
    const routes = viewRoutes(datasetId, 'orders');
    // The first thing anyone does is edit a cell: it is never held back by the backfill.
    const edited = await json<RowWritten>(
        w.alice(routes.row('"o1"'), 'PATCH', { schema: 1, field: 'amount', from: 10, to: 11 }),
    );
    expect(edited.row.values.amount).toBe(11);
    expect(files.some(hasStamps)).toBe(true);
    const page = await json<ViewRowsPage>(
        whenPrepared(() => w.alice(routes.rowsPage('default'), 'POST', { schema: 1 })),
    );
    expect(page.rows.map((r) => [r.key, r.values.amount])).toEqual([
        ['"o1"', 11],
        ['"o2"', 20],
    ]);
    const stamps = new Map(page.rows.map((r) => [r.key, r.stamp]));
    expect(stamps.get('"o1"')).not.toBe(stamps.get('"o2"'));
    // And a second edit of the same cell from the old value conflicts, as anywhere.
    expect((await w.alice(routes.row('"o1"'), 'PATCH', { schema: 1, field: 'amount', from: 10, to: 12 })).status).toBe(
        409,
    );
});

/**
 * A metric whose dataset was deleted: who is told that it exists, how it is taken
 * out of use or over, and how it is removed for good so that its name is free.
 */
import { afterEach, expect, it } from 'vitest';

import type { DataReader } from '../src/server/dataspace/contract.js';
import { metricOwnership } from '../src/server/metrics/infra/sqlite/ownership.js';

import {
    flowMetric as flow,
    make,
    metricsWorld,
    NOT_FOUND,
    published,
    ratioMetric as rate,
    refundsMetric as refunds,
} from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});
const fixture = async () => {
    const f = await metricsWorld(cleanup);
    f.admins.add('carol');
    return f;
};
type World = Awaited<ReturnType<typeof fixture>>;
const names = async (f: World, userId: string) =>
    (await f.service.withoutData(userId)).metrics.map(({ metric }) => metric);
/** What an admin's change of someone else's says: which metric of the name it means. */
const idOf = async (f: World, name: string) => {
    const { ownerUserId } = (await f.repo.get(name))!;
    return (await f.service.openGone(ownerUserId, name))!.dataGone.id!;
};
const NOT_REMOVABLE = { status: 409, code: 'metrics.not_removable' };

it('tells only its owner and admins of a metric whose dataset was deleted, and an admin nothing of what it counts', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await make(f, refunds(f.sales));
    // Carol is an admin who never read the data: as long as it is there, she isn't told.
    expect(await f.service.openGone('carol', 'gross_sales')).toBeUndefined();
    expect(await names(f, 'carol')).toEqual([]);
    await expect(f.service.archive('carol', 'gross_sales', { baseRevision: 2 })).rejects.toMatchObject(NOT_FOUND);
    expect(await names(f, 'alice')).toEqual([]);
    f.data.deleteDataset('alice', f.sales);

    const id = await idOf(f, 'gross_sales');
    const told = { metric: 'gross_sales', ownerUserId: 'alice', revision: 2, id, version: 1, status: 'published' };
    const admins = await f.service.openGone('carol', 'gross_sales');
    // All of it: no label, meaning, table or column.
    expect(admins).toEqual({
        schema: 1,
        dataGone: { ...told, canArchive: true, canTakeOver: true },
    });
    expect(await f.service.openGone('alice', 'gross_sales')).toEqual({
        schema: 1,
        dataGone: { ...told, canArchive: true, definition: flow(f.sales) },
    });
    // A draft stays its owner's secret, from admins too.
    expect(await names(f, 'alice')).toEqual(['gross_sales', 'refunds']);
    expect(await names(f, 'carol')).toEqual(['gross_sales']);
    expect(await f.service.openGone('carol', 'refunds')).toBeUndefined();

    // Bob read it while it was there. To him, and to who acts for its owner, it is as absent as a name never used.
    expect(await names(f, 'bob')).toEqual([]);
    for (const [name, body] of [
        ['gross_sales', { baseRevision: 2 }],
        ['never_was', { baseRevision: 1 }],
    ] as const) {
        expect(await f.service.openGone('bob', name)).toBeUndefined();
        await expect(f.service.open('bob', name)).rejects.toMatchObject(NOT_FOUND);
        await expect(f.service.open(f.socio, name)).rejects.toMatchObject(NOT_FOUND);
        await expect(f.service.archive('bob', name, body)).rejects.toMatchObject(NOT_FOUND);
        await expect(f.service.takeOver('bob', name)).rejects.toMatchObject(NOT_FOUND);
        await expect(f.service.remove('bob', name, body)).rejects.toMatchObject(NOT_FOUND);
    }
});

it('removes an archived one for good, and only once its dataset is deleted', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    const id = (await f.repo.get('gross_sales'))!.versions[0]!.id!;
    f.pinned.push(id);
    await expect(f.service.remove('alice', 'gross_sales', { baseRevision: 2 })).rejects.toMatchObject(NOT_REMOVABLE);
    // Archived, and unshared from everyone else: its dataset is still there.
    await f.service.archive('alice', 'gross_sales', { baseRevision: 2 });
    await f.share(f.sales, false);
    await expect(f.service.remove('alice', 'gross_sales', { baseRevision: 3 })).rejects.toMatchObject(NOT_REMOVABLE);
    await expect(f.service.remove('bob', 'gross_sales', { baseRevision: 3 })).rejects.toMatchObject(NOT_FOUND);
    await expect(f.service.remove('carol', 'gross_sales', { baseRevision: 3 })).rejects.toMatchObject(NOT_FOUND);
    await f.service.archive('alice', 'gross_sales', { baseRevision: 3 }, false);

    f.data.deleteDataset('alice', f.sales);
    const which = await idOf(f, 'gross_sales');
    // In use still: archived first, by an admin here, and never brought back.
    await expect(f.service.remove('carol', 'gross_sales', { baseRevision: 4, id: which })).rejects.toMatchObject(
        NOT_REMOVABLE,
    );
    expect(await f.service.archive('carol', 'gross_sales', { baseRevision: 4, id: which })).toMatchObject({
        // The page says before that dashboards lose it.
        dataGone: { archivedAt: expect.any(Number), onDashboards: true, canRemove: true },
    });
    await expect(
        f.service.archive('carol', 'gross_sales', { baseRevision: 5, id: which }, false),
    ).rejects.toMatchObject({
        code: 'metrics.data_gone',
    });
    await expect(f.service.remove('carol', 'gross_sales', { baseRevision: 4, id: which })).rejects.toMatchObject({
        code: 'metrics.conflict',
    });
    f.db
        .prepare(
            `INSERT INTO metric_samples (versionId, day, split, datasetId, takenAt, timeZone, state)
         VALUES (?, '2026-11-30', '', ?, 1, 'UTC', 'timeout')`,
        )
        .run(id, f.sales);
    expect(await f.service.remove('carol', 'gross_sales', { baseRevision: 5, id: which })).toEqual({
        schema: 1,
        removed: 'gross_sales',
    });
    expect(f.audited).toMatchObject([
        {
            actor: 'carol',
            action: 'delete',
            targetKind: 'metric',
            targetId: 'gross_sales',
            detail: expect.stringContaining('alice'),
        },
    ]);
    for (const table of ['metrics', 'metric_versions', 'metric_revisions', 'metric_samples', 'metric_lost_access']) {
        expect(f.db.prepare(`SELECT count(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    }
    // Free for anyone. Its last owner's next one goes on past every revision a late request could name.
    await make(f, flow(f.ledger));
    expect((await f.service.read('alice', 'gross_sales')).metric.revision).toBe(7);
    // What used the one before means that one, not this.
    expect(await f.service.used('alice', [{ metric: 'gross_sales', version: 1, versionId: id }], 'dashboard')).toEqual([
        undefined,
    ]);
});

it('removes one that was never published at once, and one whose dataset was purged', async () => {
    const f = await fixture();
    await make(f, refunds(f.sales));
    f.data.deleteDataset('alice', f.sales);
    f.db.prepare('DELETE FROM data_datasets WHERE id = ?').run(f.sales);
    expect(await f.service.openGone('alice', 'refunds')).toMatchObject({
        dataGone: { status: 'draft', canRemove: true },
    });
    await f.service.remove('alice', 'refunds', { baseRevision: 1 });
    expect(await f.repo.get('refunds')).toBeUndefined();
});

it('counts a metric as gone only when every version’s data is, and a ratio when a part’s is', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.ledger));
    await published(f, rate());
    // The next version of one counts another dataset.
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: flow(f.ledger) });
    f.data.deleteDataset('alice', f.sales);
    expect(await names(f, 'alice')).toEqual(['refund_rate']);
    expect((await f.service.read('alice', 'gross_sales')).metric.version).toBe(2);
    // The ratio stays gone once that part is removed too.
    f.data.deleteDataset('alice', f.ledger);
    expect(await names(f, 'alice')).toEqual(['gross_sales', 'refund_rate', 'refunds']);
    await f.service.archive('alice', 'refunds', { baseRevision: 2 });
    await f.service.remove('alice', 'refunds', { baseRevision: 3 });
    expect(await names(f, 'carol')).toEqual(['gross_sales', 'refund_rate']);
    expect(await f.service.openGone('carol', 'refund_rate')).toBeDefined();
});

it('lets an admin take one over and count other data, without reading what it was', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    f.data.deleteDataset('alice', f.sales);
    f.admins.clear();
    await expect(f.service.takeOver('bob', 'gross_sales')).rejects.toMatchObject(NOT_FOUND);
    f.admins.add('bob');
    const { dataGone } = (await f.service.takeOver('bob', 'gross_sales', {
        id: await idOf(f, 'gross_sales'),
    })) as { dataGone: { revision: number } };
    expect(dataGone).toMatchObject({ ownerUserId: 'bob', canArchive: true });
    expect(dataGone).not.toHaveProperty('canTakeOver');
    expect(dataGone).not.toHaveProperty('definition');
    expect(f.audited).toMatchObject([
        { actor: 'bob', action: 'transfer', detail: 'taken over from alice, as its data was deleted' },
    ]);
    await f.share(f.ledger);
    const next = flow(f.ledger, 'gross_sales', { label: 'Sales now' });
    const saved = await f.service.save('bob', 'gross_sales', {
        version: 1,
        baseRevision: dataGone.revision,
        definition: next,
    });
    // It has data again, so all is as with any metric, but for the version he never saw.
    expect(saved.metric).toMatchObject({ version: 2, status: 'draft' });
    expect(saved.versions.map(({ version }) => version)).toEqual([2]);
    expect(await f.service.openGone('bob', 'gross_sales')).toBeUndefined();
    await expect(f.service.read('bob', 'gross_sales', 1)).rejects.toMatchObject(NOT_FOUND);
    await f.service.publish('bob', 'gross_sales', { version: 2, baseRevision: dataGone.revision + 1 });
    expect((await f.service.read('bob', 'gross_sales')).metric).toMatchObject({ version: 2, label: 'Sales now' });
});

it('still knows a ratio as gone once the part it lost is removed, a draft of it too', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await published(f, rate());
    await published(f, flow(f.sales, 'net_sales', { exclude: [] }));
    // Its next version, and a ratio never published.
    await f.service.save('alice', 'refund_rate', {
        version: 1,
        baseRevision: 2,
        definition: rate(1, {
            numerator: { metric: 'gross_sales', version: 1 },
            denominator: { metric: 'refunds', version: 1 },
        }),
    });
    await make(
        f,
        rate(1, {
            metric: 'draft_rate',
            denominator: { metric: 'net_sales', version: 1 },
        }),
    );
    f.data.deleteDataset('alice', f.sales);
    for (const name of ['refunds', 'gross_sales', 'net_sales']) {
        await f.service.archive('alice', name, { baseRevision: 2 });
        await f.service.remove('alice', name, { baseRevision: 3 });
    }
    expect(await names(f, 'alice')).toEqual(['draft_rate', 'refund_rate']);
    expect(await names(f, 'carol')).toEqual(['refund_rate']);
    // Who acts for its owner gets nothing of it, as before its parts were removed.
    for (const who of [f.agent, f.socio] as DataReader[]) {
        for (const name of ['draft_rate', 'refund_rate']) {
            await expect(f.service.open(who, name)).rejects.toMatchObject(NOT_FOUND);
            await expect(f.service.read(who, name)).rejects.toMatchObject(NOT_FOUND);
        }
    }
    await f.service.remove('alice', 'draft_rate', { baseRevision: 1 });
    const id = await idOf(f, 'refund_rate');
    await f.service.archive('carol', 'refund_rate', { baseRevision: 3, id });
    await f.service.remove('carol', 'refund_rate', { baseRevision: 4, id });
});

it('keeps a ratio whose part was a draft someone discarded: nothing of its data was deleted', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    await make(f, rate());
    await f.service.discard('alice', 'refunds', { version: 1, baseRevision: 1 });
    expect(await names(f, 'alice')).toEqual([]);
    expect((await f.service.read('alice', 'refund_rate')).metric.status).toBe('draft');
});

it('lets no late request for one that was removed through to another of its name, whoever had it', async () => {
    const f = await fixture();
    const late = async (by: string, name: string, to: number) => {
        for (let baseRevision = 1; baseRevision < to; baseRevision++) {
            await expect(f.service.archive(by, name, { baseRevision })).rejects.toMatchObject({
                code: 'metrics.conflict',
            });
        }
    };
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    f.data.deleteDataset('alice', f.sales);
    await f.service.takeOver('carol', 'gross_sales', { id: await idOf(f, 'gross_sales') });
    await f.service.archive('carol', 'gross_sales', { baseRevision: 3 });
    await f.service.remove('carol', 'gross_sales', { baseRevision: 4 });
    await make(f, flow(f.ledger));
    const { revision } = (await f.service.read('alice', 'gross_sales')).metric;
    expect(revision).toBe(6);
    await late('alice', 'gross_sales', revision!);
    // The same after her data went to someone else.
    metricOwnership(f.db).transfer({ from: 'alice', to: 'bob', fromName: 'Alice', toName: 'Bob' });
    await f.service.archive('bob', 'refunds', { baseRevision: 3 });
    await f.service.remove('bob', 'refunds', { baseRevision: 4 });
    await make(f, refunds(f.ledger));
    await late('alice', 'refunds', (await f.service.read('alice', 'refunds')).metric.revision!);
});

it('lets an admin’s late request do nothing to another person’s metric of the name', async () => {
    const f = await fixture();
    f.admins.add('alice');
    await f.share(f.ledger);
    const gone = { code: 'metrics.conflict' };
    await published(f, flow(f.sales));
    f.data.deleteDataset('alice', f.sales);
    const old = await idOf(f, 'gross_sales');
    await f.service.archive('alice', 'gross_sales', { baseRevision: 2 });
    await f.service.remove('alice', 'gross_sales', { baseRevision: 3 });
    // Bob's of that name has the same revisions, and its data is deleted too.
    await f.service.create('bob', { definition: flow(f.ledger) });
    await f.service.publish('bob', 'gross_sales', { version: 1, baseRevision: 1 });
    f.data.deleteDataset('alice', f.ledger);
    const id = await idOf(f, 'gross_sales');
    for (const admin of ['alice', 'carol']) {
        // With the one before's id, or with none, as from an app that can't say which.
        for (const which of [{ id: old }, {}]) {
            await expect(f.service.archive(admin, 'gross_sales', { baseRevision: 2, ...which })).rejects.toMatchObject(
                gone,
            );
            await expect(f.service.takeOver(admin, 'gross_sales', which)).rejects.toMatchObject(gone);
        }
    }
    await f.service.archive('bob', 'gross_sales', { baseRevision: 2 });
    for (const which of [{ id: old }, {}]) {
        await expect(f.service.remove('alice', 'gross_sales', { baseRevision: 3, ...which })).rejects.toMatchObject(
            gone,
        );
    }
    expect((await f.repo.get('gross_sales'))!.ownerUserId).toBe('bob');
    await f.service.remove('alice', 'gross_sales', { baseRevision: 3, id });
});

it.each(['taken over', 'transferred', 'discarded'])(
    'still knows a ratio as gone whose part was a draft that was %s, once that data is deleted',
    async (how) => {
        const f = await fixture();
        await published(f, flow(f.sales));
        await published(f, refunds(f.sales));
        const exclude = [{ label: 'North', when: { field: 'region', op: 'is', value: 'north' } }];
        const next = flow(f.sales, 'gross_sales', { exclude });
        await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: next });
        await make(f, rate(1, { denominator: { metric: 'gross_sales', version: 2 } }));
        const acts = [f.agent, f.socio] as DataReader[];
        if (how === 'discarded') {
            await f.service.discard('alice', 'gross_sales', { version: 2, baseRevision: 3 });
            // Only a draft less: its data is there.
            expect(await names(f, 'alice')).toEqual([]);
        }
        f.data.deleteDataset('alice', f.sales);
        const id = await idOf(f, 'gross_sales');
        if (how === 'taken over') {
            await f.service.takeOver('carol', 'gross_sales', { id });
        } else if (how === 'transferred') {
            f.db
                .prepare("UPDATE metrics SET ownerUserId = 'carol', revision = revision + 1 WHERE name = 'gross_sales'")
                .run();
        }
        const { ownerUserId, revision } = (await f.repo.get('gross_sales'))!;
        await f.service.archive(ownerUserId, 'gross_sales', { baseRevision: revision });
        for (const removed of [false, true]) {
            if (removed) {
                await f.service.remove(ownerUserId, 'gross_sales', { baseRevision: revision + 1 });
            }
            expect((await f.service.openGone('alice', 'refund_rate'))!.dataGone).toMatchObject({ canRemove: true });
            for (const who of acts) {
                await expect(f.service.read(who, 'refund_rate')).rejects.toMatchObject(NOT_FOUND);
            }
        }
    },
);

it('never shows who took one over what the owner before wrote, a draft they never published least of all', async () => {
    const f = await fixture();
    f.admins.add('bob');
    await published(f, flow(f.sales, 'gross_sales', { label: 'Hers' }));
    const secret = flow(f.sales, 'gross_sales', { label: 'Secret', meaning: 'Not for him.', exclude: [] });
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: secret });
    f.data.deleteDataset('alice', f.sales);
    await f.share(f.ledger);
    const taken = await f.service.takeOver('bob', 'gross_sales', { id: await idOf(f, 'gross_sales') });
    const { version, revision } = (taken as { dataGone: { version: number; revision: number } }).dataGone;
    // Her draft is what a save goes over: he is told its number, and no more.
    expect([version, JSON.stringify(taken)]).toEqual([2, expect.not.stringContaining('Secret')]);
    const definition = flow(f.ledger, 'gross_sales', { label: 'His' });
    const saved = await f.service.save('bob', 'gross_sales', { version, baseRevision: revision, definition });
    await f.service.publish('bob', 'gross_sales', { version, baseRevision: revision + 1 });
    const later = await f.service.read('bob', 'gross_sales');
    for (const { wordings, versions, metric } of [saved, later]) {
        expect(metric.label).toBe('His');
        expect(wordings.map(({ label }) => label)).toEqual(['His']);
        expect(versions.map((one) => one.version)).toEqual([2]);
    }
});

it('says nothing after an ordinary takeover of a draft over data its new owner never read, also once that is deleted', async () => {
    const f = await fixture();
    f.admins.add('bob');
    await published(f, flow(f.sales, 'gross_sales', { label: 'Everyone’s' }));
    const secret = flow(f.ledger, 'gross_sales', { label: 'Secret', meaning: 'Not for him.', exclude: [] });
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: secret });
    f.left.add('alice');
    const said: unknown[] = [await f.service.takeOver('bob', 'gross_sales')];
    const look = async () => {
        said.push(await f.service.read('bob', 'gross_sales'), await f.service.list('bob'));
        await expect(f.service.read('bob', 'gross_sales', 2)).rejects.toMatchObject(NOT_FOUND);
        await expect(f.service.open('bob', 'gross_sales', 2)).rejects.toMatchObject(NOT_FOUND);
        expect((await f.service.read('bob', 'gross_sales')).metric).not.toHaveProperty('draftVersion');
    };
    await look();
    f.data.deleteDataset('alice', f.ledger);
    await look();
    // It stands in his way no more, and what he saves over it brings none of her words along.
    const definition = flow(f.sales, 'gross_sales', { label: 'His', exclude: [] });
    const { revision: baseRevision } = (await f.repo.get('gross_sales'))!;
    said.push(await f.service.save('bob', 'gross_sales', { version: 2, baseRevision, definition }));
    said.push(await f.service.read('bob', 'gross_sales', 2));
    expect(JSON.stringify(said)).not.toMatch(/Secret|Not for him/);
});

it('lets its owner go on past a draft whose data was deleted', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: flow(f.ledger) });
    f.data.deleteDataset('alice', f.ledger);
    await f.service.discard('alice', 'gross_sales', { version: 2, baseRevision: 3 });
    const next = flow(f.sales, 'gross_sales', { exclude: [] });
    const saved = await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 4, definition: next });
    expect(saved.metric.version).toBe(2);
});

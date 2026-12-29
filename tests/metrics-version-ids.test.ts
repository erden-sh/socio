/**
 * What a ratio means by a part: the version it was saved over, not whatever has
 * that name and number since. A discarded part stays gone until the person saves
 * the ratio again, whoever took its name or number, and however they came to it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it } from 'vitest';

import { migrateDatabase } from '@socio/data/migrate';

import { metricOwnership } from '../src/server/metrics/infra/sqlite/ownership.js';
import { schemas } from '../src/server/modules/index.js';

import {
    flowMetric as flow,
    make,
    metricsWorld,
    NOT_FOUND,
    problems,
    published,
    publishMetric as publish,
    ratioMetric as rate,
    refundsMetric as refunds,
    type MetricsWorld,
} from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});
const fixture = () => metricsWorld(cleanup);
/** The same figure without its exclusion: another meaning. */
const other = (definition: ReturnType<typeof flow>) => ({ ...definition, exclude: [] });

/** Alice's draft ratio over `gross_sales@2`, a draft she then discarded. */
async function overDiscardedVersion(f: MetricsWorld) {
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: other(flow(f.sales)) });
    await make(f, rate(1, { denominator: { metric: 'gross_sales', version: 2 } }));
    await f.service.discard('alice', 'gross_sales', { version: 2, baseRevision: 3 });
}
/** Another `gross_sales@2`, published by whoever has the metric now. */
async function anotherVersion(f: MetricsWorld, by: string) {
    const { revision } = (await f.service.read(by, 'gross_sales')).metric;
    const definition = flow(f.sales, 'gross_sales', { dimensions: ['kind'], exclude: [] });
    const made = await f.service.save(by, 'gross_sales', { version: 1, baseRevision: revision!, definition });
    expect(made.metric.version).toBe(2);
    await f.service.publish(by, 'gross_sales', { version: 2, baseRevision: revision! + 1 });
}

it('publishes no ratio over someone else’s metric that took the name of its discarded part', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await make(f, refunds(f.sales));
    await make(f, rate());
    await f.service.discard('alice', 'refunds', { version: 1, baseRevision: 1 });
    // What it says while there is none, and what it says of Bob's: the same.
    const gone = await f.service.publish('alice', 'refund_rate', { version: 1, baseRevision: 1 }).catch((e) => e.extra);
    expect(gone.problems).toMatchObject([{ path: '$.numerator', code: 'no_metric' }]);
    await make(f, other(refunds(f.sales)), 'bob');
    await f.service.publish('bob', 'refunds', { version: 1, baseRevision: 1 });
    const taken = await f.service
        .publish('alice', 'refund_rate', { version: 1, baseRevision: 1 })
        .catch((e) => e.extra);
    expect(taken).toEqual(gone);
    const { metric } = await f.service.read('alice', 'refund_rate');
    expect(metric).toMatchObject({ status: 'draft', definition: rate() });
    expect(metric).not.toHaveProperty('unitChanged');
    // Saved again, it is over Bob's on purpose.
    await f.service.save('alice', 'refund_rate', { version: 1, baseRevision: 1, definition: rate() });
    await publish(f, 'refund_rate', 1, 2);
    expect((await f.service.read('bob', 'refund_rate')).metric.status).toBe('published');
});

it('publishes no ratio over another version with the number of its discarded part, after a transfer', async () => {
    const f = await fixture();
    await overDiscardedVersion(f);
    metricOwnership(f.db).transfer({ from: 'alice', to: 'bob', fromName: 'Alice', toName: 'Bob' });
    await anotherVersion(f, 'bob');
    expect(await problems(publish(f, 'refund_rate', 1, 1))).toEqual(['$.denominator no_metric']);
});

it('nor after an admin took the metric over', async () => {
    const f = await fixture();
    await overDiscardedVersion(f);
    f.admins.add('bob');
    f.left.add('alice');
    await f.service.takeOver('bob', 'gross_sales');
    f.left.delete('alice');
    await anotherVersion(f, 'bob');
    expect(await problems(publish(f, 'refund_rate', 1, 1))).toEqual(['$.denominator no_metric']);
});

it('keeps a ratio off a draft that changed hands, which may come to mean something else', async () => {
    for (const how of ['transfer', 'take-over']) {
        const f = await fixture();
        await published(f, flow(f.sales));
        await published(f, refunds(f.sales));
        await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: other(flow(f.sales)) });
        await make(f, rate(1, { denominator: { metric: 'gross_sales', version: 2 } }));
        if (how === 'transfer') {
            metricOwnership(f.db).transfer({ from: 'alice', to: 'bob', fromName: 'Alice', toName: 'Bob' });
        } else {
            f.admins.add('bob');
            f.left.add('alice');
            await f.service.takeOver('bob', 'gross_sales');
            f.left.delete('alice');
        }
        const { revision } = (await f.service.read('bob', 'gross_sales')).metric;
        const definition = flow(f.sales, 'gross_sales', { dimensions: ['kind'], exclude: [], meaning: 'Bob’s.' });
        await f.service.save('bob', 'gross_sales', { version: 2, baseRevision: revision!, definition });
        await f.service.publish('bob', 'gross_sales', { version: 2, baseRevision: revision! + 1 });
        expect(await problems(publish(f, 'refund_rate', 1, 1)), how).toEqual(['$.denominator no_metric']);
        // What was published before stays the same part for everyone.
        const again = rate(1, { denominator: { metric: 'gross_sales', version: 1 } });
        await f.service.save('alice', 'refund_rate', { version: 1, baseRevision: 1, definition: again });
        await publish(f, 'refund_rate', 1, 2);
    }
});

it('lets only the person take a new part, not an agent that changes something else', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await make(f, refunds(f.sales));
    await make(f, rate());
    await f.service.discard('alice', 'refunds', { version: 1, baseRevision: 1 });
    await make(f, other(refunds(f.sales)), 'bob');
    await f.service.publish('bob', 'refunds', { version: 1, baseRevision: 1 });
    const change = { version: 1, baseRevision: 1, definition: rate(1, { label: 'Refunds, as a share' }) };
    expect(await problems(f.service.save(f.agent, 'refund_rate', change))).toEqual(['$.numerator no_metric']);
    const checked = await f.service.validate(f.agent, change.definition);
    expect(checked.problems.map((p) => p.code)).toEqual(['no_metric']);
    expect((await f.service.validate('alice', change.definition)).ok).toBe(true);
    expect((await f.service.save('alice', 'refund_rate', change)).metric.unit).toEqual({ unit: 'percent' });
    // Over what the person chose, the agent goes on.
    await f.service.save(f.agent, 'refund_rate', { ...change, baseRevision: 2, definition: rate() });
});

it('keeps a published ratio over its parts, also when publishing records another unit', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    await make(f, rate());
    const before = (await f.repo.get('refund_rate'))!.versions[0]!.parts;
    f.db.prepare(`UPDATE metric_revisions SET unit = '{"unit":"count"}' WHERE metric = 'refund_rate'`).run();
    const pins = ['refund_rate', 'refunds', 'gross_sales'].map((metric) => ({ metric, version: 1 }));
    await (await f.service.preparePublish('alice', pins)).commit();
    const now = (await f.repo.get('refund_rate'))!.versions[0]!;
    expect(now).toMatchObject({ unit: { unit: 'percent' }, parts: before });
    expect(Object.values(before!).every(Boolean)).toBe(true);
    expect((await f.service.read('bob', 'refund_rate')).metric.kind).toBe('ratio');
});

it('gives a dashboard the id of what it pins, and takes back no other version', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const pin = { metric: 'gross_sales', version: 1 };
    const versionId = await f.service.versionId('alice', pin);
    await expect(f.service.versionId('bob', pin)).rejects.toMatchObject(NOT_FOUND);
    expect((await f.service.preparePublish('alice', [{ ...pin, versionId }])).drafts).toEqual([pin]);
    await f.service.discard('alice', 'gross_sales', { version: 1, baseRevision: 1 });
    await make(f, other(flow(f.sales)));
    await expect(f.service.preparePublish('alice', [{ ...pin, versionId }])).rejects.toMatchObject(NOT_FOUND);
    expect(await f.service.versionId('alice', pin)).not.toBe(versionId);
});

it('answers no id, and takes none', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    const made = await f.service.create('alice', { definition: rate() });
    const ids = f.db
        .prepare('SELECT id FROM metric_versions')
        .all()
        .map((row) => String(row.id));
    expect(new Set(ids).size).toBe(3);
    const answers = [
        made,
        await f.service.read('alice', 'refund_rate'),
        await f.service.list('alice'),
        await f.service.validate('alice', rate()),
        await f.service
            .save('alice', 'refund_rate', { version: 1, baseRevision: 1, definition: rate() })
            .catch((e) => e),
        await f.service
            .save('alice', 'refund_rate', { version: 1, baseRevision: 1, definition: rate() })
            .catch((e) => e.extra),
        await f.service.publish('alice', 'refund_rate', { version: 1, baseRevision: 2 }).catch((e) => e.extra),
        await f.service.discard('alice', 'refunds', { version: 1, baseRevision: 1 }),
    ];
    for (const answer of answers) {
        const text = JSON.stringify(answer);
        expect(ids.filter((id) => text.includes(id))).toEqual([]);
        expect(text).not.toContain('"parts"');
    }
    const forged = rate(1, { denominator: { metric: 'gross_sales', version: 1, id: ids[0] } });
    expect((await f.service.validate('alice', forged)).ok).toBe(false);
});

/** A save as the release before this one writes it, which knows of no parts. */
const olderSave = (f: MetricsWorld, metric: string, version: number, definition: object) => {
    f.db.prepare('UPDATE metrics SET revision = revision + 1 WHERE name = ?').run(metric);
    f.db
        .prepare(
            `INSERT INTO metric_revisions(metric, revision, version, definition, formula, unit, savedBy, savedAt)
             SELECT name, revision, ?, ?, 'f', '{"unit":"percent"}', 'alice', 9 FROM metrics WHERE name = ?`,
        )
        .run(version, JSON.stringify(definition), metric);
};
const partsOf = async (f: MetricsWorld, metric: string) => (await f.repo.get(metric))!.versions[0]!.parts;

it('keeps a ratio’s parts when the release before this one saves it, and takes no other for them', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    const id = (metric: string, version = 1) => f.service.versionId('alice', { metric, version });
    // Made there: its parts are what they are then.
    f.db
        .prepare(
            "INSERT INTO metrics(name, ownerUserId, revision, createdAt, updatedAt) VALUES ('refund_rate', 'alice', 1, 1, 1)",
        )
        .run();
    f.db.prepare("INSERT INTO metric_versions(metric, version) VALUES ('refund_rate', 1)").run();
    olderSave(f, 'refund_rate', 1, rate());
    const parts = { numerator: await id('refunds'), denominator: await id('gross_sales') };
    expect(await partsOf(f, 'refund_rate')).toEqual(parts);
    // Published, then reworded or saved with another unit there: still over them, for everyone.
    await publish(f, 'refund_rate', 1, 2);
    olderSave(f, 'refund_rate', 1, rate(1, { label: 'Refunds, as a share' }));
    expect(await partsOf(f, 'refund_rate')).toEqual(parts);
    expect((await f.service.read('bob', 'refund_rate')).metric.label).toBe('Refunds, as a share');
    // A draft over a part discarded and made again: what it leaves as it was stays gone, what it changes is there.
    await f.service.save('alice', 'refunds', { version: 1, baseRevision: 2, definition: other(refunds(f.sales)) });
    await make(f, rate(2, { metric: 'other_rate', comparedBecause: 'x' }));
    await f.service.discard('alice', 'refunds', { version: 2, baseRevision: 3 });
    await f.service.save('alice', 'refunds', { version: 1, baseRevision: 4, definition: other(refunds(f.sales)) });
    const over = (label: string, numerator: number) => rate(numerator, { metric: 'other_rate', label });
    olderSave(f, 'other_rate', 1, over('Again', 2));
    expect((await partsOf(f, 'other_rate'))!.numerator).not.toBe(await id('refunds', 2));
    expect(await problems(publish(f, 'other_rate', 1, 2))).toContain('$.numerator no_metric');
    olderSave(f, 'other_rate', 1, over('Over the published one', 1));
    expect(await partsOf(f, 'other_rate')).toEqual(parts);
});

it('gives a draft a new id when the release before this one hands it over', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await f.service.save('alice', 'gross_sales', { version: 1, baseRevision: 2, definition: other(flow(f.sales)) });
    const ids = () =>
        f.db
            .prepare('SELECT version, id FROM metric_versions ORDER BY version')
            .all()
            .map((row) => row.id);
    const before = ids();
    f.db.prepare("UPDATE metrics SET revision = revision + 1 WHERE name = 'gross_sales'").run();
    expect(ids()).toEqual(before);
    f.db.prepare("UPDATE metrics SET ownerUserId = 'bob', revision = revision + 1 WHERE ownerUserId = 'alice'").run();
    const after = ids();
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
});

it('leaves a published ratio that lost a part to its owner, never over another one', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await published(f, rate());
    // As the release before this one could publish it, over a part that was replaced.
    f.db
        .prepare(
            "UPDATE metric_revisions SET parts = json_set(parts, '$.numerator', 'gone') WHERE metric = 'refund_rate'",
        )
        .run();
    await expect(f.service.read('bob', 'refund_rate')).rejects.toMatchObject(NOT_FOUND);
    expect((await f.service.read('alice', 'refund_rate')).metric).toMatchObject({ status: 'published', canEdit: true });
    expect((await f.service.list('alice')).metrics.map((m) => m.metric)).toContain('refund_rate');
    // Saved again, it is a new version over what is there now; the published one is not changed.
    const again = { version: 1, baseRevision: 2, definition: rate() };
    expect((await f.service.save('alice', 'refund_rate', again)).metric).toMatchObject({ version: 2, status: 'draft' });
    await expect(f.service.read('bob', 'refund_rate')).rejects.toMatchObject(NOT_FOUND);
    await publish(f, 'refund_rate', 2, 3);
    expect((await f.service.read('bob', 'refund_rate')).metric.version).toBe(2);
    await f.service.archive('alice', 'refund_rate', { baseRevision: 4 });
});

it('gives the versions of a database at migrations 1 and 2 their ids, and a ratio its parts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'metric-ids-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'app.sqlite');
    const run = (sets: typeof schemas) => migrateDatabase(path, sets, { backupDirectory: join(dir, 'backups') });
    const upTo = (last: number) =>
        schemas.map((set) =>
            set.id === 'metrics' ? { ...set, migrations: set.migrations?.filter((m) => m.version <= last) } : set,
        );
    run(upTo(2));
    const before = new DatabaseSync(path);
    const save = (metric: string, revision: number, version: number, definition: object, savedAt: number) =>
        before
            .prepare(`INSERT INTO metric_revisions VALUES (?, ?, ?, ?, 'f', '{"unit":"percent"}', 'alice', ?, NULL)`)
            .run(metric, revision, version, JSON.stringify(definition), savedAt);
    const add = (metric: string, version: number, definition: object, savedAt: number, publishedAt: number | null) => {
        before
            .prepare("INSERT OR IGNORE INTO metrics VALUES (?, 'alice', NULL, ?, 1, 1, NULL, NULL)")
            .run(metric, version);
        before.prepare('INSERT INTO metric_versions VALUES (?, ?, ?, NULL, NULL)').run(metric, version, publishedAt);
        save(metric, version, version, definition, savedAt);
    };
    add('gross_sales', 1, { kind: 'flow' }, 1, 2);
    add('refunds', 1, { kind: 'flow' }, 1, 2);
    add('refund_rate', 1, rate(), 3, 4);
    // Its draft was saved over a `refunds@2` discarded since: the one there now came after it. No gross_sales@7.
    add('refund_rate', 2, rate(2, { denominator: { metric: 'gross_sales', version: 7 } }), 5, null);
    add('refunds', 2, { kind: 'flow' }, 6, null);
    const rows = (db: DatabaseSync) =>
        ['metrics', 'metric_versions', 'metric_revisions', 'metric_freed_names'].map((table) =>
            db
                .prepare(`SELECT * FROM ${table} ORDER BY 1, 2`)
                .all()
                .map(({ id: _id, parts: _parts, ...row }) => row),
        );
    const was = rows(before);
    before.close();

    run(schemas);
    const db = new DatabaseSync(path);
    cleanup.push(() => db.close());
    expect(rows(db)).toEqual(was);
    const id = (metric: string, version: number) =>
        db.prepare('SELECT id FROM metric_versions WHERE metric = ? AND version = ?').get(metric, version)?.id;
    const ids = db.prepare('SELECT id FROM metric_versions').all();
    expect(new Set(ids.map((row) => row.id)).size).toBe(5);
    const parts = db
        .prepare('SELECT metric, version, parts FROM metric_revisions ORDER BY metric, version')
        .all()
        .map((row) => [`${row.metric}@${row.version}`, JSON.parse(String(row.parts))]);
    expect(Object.fromEntries(parts)).toEqual({
        'gross_sales@1': null,
        'refund_rate@1': { numerator: id('refunds', 1), denominator: id('gross_sales', 1) },
        'refund_rate@2': { numerator: null, denominator: null },
        'refunds@1': null,
        'refunds@2': null,
    });
    // The release before this one writes no id, while both run.
    db.exec("INSERT INTO metric_versions(metric, version) VALUES ('older', 1)");
    expect(id('older', 1)).toMatch(/^[0-9a-f]{32}$/);
});

/**
 * Metrics' storage: the tables, a save and a publish that only happen at the
 * revision they started from, saves never overwritten, what a formula and an
 * agent's draft count, and what goes when a person is purged.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, onTestFinished } from 'vitest';

import { schemaDrift } from '@socio/data/drift';
import { sqliteData } from '@socio/data/open';

import { MetricMoved } from '../src/server/metrics/domain/repositories.js';
import { SqliteMetrics } from '../src/server/metrics/infra/sqlite/metrics.js';
import { metricTables } from '../src/server/metrics/infra/sqlite/schema.js';
import { applyPurgeRows, planPurge } from '../src/server/purge/purge.js';

import { testDatabase } from './helpers/test-database.js';

function store() {
    const db = testDatabase();
    const data = sqliteData(db);
    return { db, uow: data.uow, repo: new SqliteMetrics(data) };
}
const USD = { unit: 'money' as const, basis: 'collected' as const, currency: 'USD', minorUnits: true };
const save = (formula: string, extra: Record<string, unknown> = {}) => ({
    definition: { label: formula },
    formula,
    unit: USD,
    savedBy: 'alice',
    savedAt: 1,
    savedVia: null,
    ...extra,
});
const mine = (name: string) => ({ name, ownerUserId: 'alice', createdFor: null });

it('keeps its tables as the Drizzle mirror says', () => {
    expect(schemaDrift(store().db, metricTables)).toEqual([]);
});

it('gives a name to one metric, whatever its case', async () => {
    const { repo } = store();
    const both = await Promise.all([
        repo.insert(mine('Net_Sales'), save('a')),
        repo.insert(mine('net_sales'), save('b')),
    ]);
    expect(both.sort()).toEqual(['made', 'taken']);
    expect(await repo.taken('NET_SALES')).toBe(true);
    // Found by its own spelling alone: a pin names it exactly.
    expect(await repo.get('Net_Sales')).toMatchObject({ revision: 1, versions: [{ version: 1, formula: 'a' }] });
    expect(await repo.get('net_sales')).toBeUndefined();
});

it('saves only at the revision it started from, and overwrites nothing', async () => {
    const { db, repo } = store();
    await repo.insert(mine('net_sales'), save('a'));
    expect(await repo.save('net_sales', 1, save('b'), 2)).toBe(false);
    expect(
        await Promise.all([repo.save('net_sales', 1, save('b'), 1), repo.save('net_sales', 1, save('c'), 1)]),
    ).toEqual([true, false]);
    expect((await repo.get('net_sales'))!.versions).toMatchObject([{ version: 1, revision: 2, formula: 'b' }]);
    expect(db.prepare('SELECT count(*) AS n FROM metric_revisions').get()).toEqual({ n: 2 });
    await repo.archive('net_sales', true, 'alice', 5, 2);
    expect(await repo.save('net_sales', 1, save('d'), 3)).toBe(false);
});

it('publishes every draft or none, in the caller’s transaction too', async () => {
    const { repo, uow } = store();
    await repo.insert(mine('charges'), save('a'));
    await repo.insert(mine('refunds'), save('b'));
    const drafts = [
        { metric: 'charges', version: 1, revision: 1, formula: 'a', unit: USD },
        { metric: 'refunds', version: 1, revision: 1, formula: 'b', unit: USD },
    ];
    const status = async () =>
        Promise.all(['charges', 'refunds'].map(async (n) => (await repo.get(n))!.versions[0]!.publishedAt));
    await repo.save('refunds', 1, save('b'), 1);
    await expect(repo.publish(drafts, 'alice', 9)).rejects.toMatchObject({ why: 'revision', metric: 'refunds' });
    await expect(uow.run(() => repo.publish(drafts, 'alice', 9))).rejects.toBeInstanceOf(MetricMoved);
    expect(await status()).toEqual([null, null]);
    drafts[1]!.revision = 2;
    await repo.publish(drafts, 'alice', 9);
    expect(await status()).toEqual([9, 9]);
    // It names the save that went live, and is published once.
    expect((await repo.get('refunds'))!).toMatchObject({ revision: 3, versions: [{ publishedRevision: 2 }] });
    await expect(repo.publish([{ ...drafts[0]!, revision: 2 }], 'alice', 10)).rejects.toMatchObject({
        why: 'revision',
    });
});

it('keeps a formula to one published metric, its version now', async () => {
    const { repo } = store();
    await repo.insert(mine('charges'), save('a'));
    await repo.insert(mine('money_in'), save('a'));
    expect(await repo.withFormula('a', 'charges')).toEqual([{ metric: 'money_in', version: 1, published: false }]);
    const draft = (metric: string, version = 1, revision = 1) => ({
        metric,
        version,
        revision,
        formula: 'a',
        unit: USD,
    });
    await repo.publish([draft('charges')], 'alice', 2);
    await expect(repo.publish([draft('money_in')], 'alice', 3)).rejects.toMatchObject({
        why: 'formula',
        other: 'charges',
    });
    // A later version with another formula lets the first go, and so does archiving.
    await repo.save('charges', 2, save('b'), 2);
    expect(await repo.withFormula('a', 'money_in')).toHaveLength(1);
    await repo.publish([{ ...draft('charges', 2, 3), formula: 'b', unit: USD }], 'alice', 4);
    expect(await repo.withFormula('a', 'money_in')).toEqual([]);
    await repo.archive('charges', true, 'alice', 5, 4);
    expect(await repo.withFormula('b', 'money_in')).toEqual([]);
});

it('counts only never-published live metrics against an agent’s limit', async () => {
    const { repo } = store();
    const made = { ownerUserId: 'alice', createdFor: 'alice' };
    const insert = (name: string) => repo.insert({ ...made, name }, save(name), { agentDraftLimit: 2 });
    expect([await insert('a'), await insert('b'), await insert('c')]).toEqual(['made', 'made', 'draft_limit']);
    await repo.publish([{ metric: 'a', version: 1, revision: 1, formula: 'a', unit: USD }], 'alice', 2);
    await repo.archive('b', true, 'alice', 2, 1);
    expect([await insert('c'), await insert('d'), await insert('e')]).toEqual(['made', 'made', 'draft_limit']);
    expect(await repo.insert(mine('e'), save('e'))).toBe('made');
});

it('records the unit a version was published with, and who confirmed it', async () => {
    const { repo } = store();
    await repo.insert(mine('net_sales'), save('a', { savedVia: 'agent:grant-1' }));
    const draft = { metric: 'net_sales', version: 1, revision: 1, formula: 'a' };
    // The column was in cents when it was saved, and isn't when it is published.
    const whole = { ...USD, minorUnits: false };
    await repo.publish([{ ...draft, unit: whole }], 'alice', 7);
    expect((await repo.get('net_sales'))!).toMatchObject({
        revision: 2,
        versions: [
            { revision: 2, publishedRevision: 2, unit: whole, definition: { label: 'a' }, savedAt: 7, savedVia: null },
        ],
    });
});

it('never changes what a published version counts, and restores one only while nothing else counts it', async () => {
    const { repo } = store();
    await repo.insert(mine('net_sales'), save('a'));
    await repo.publish([{ metric: 'net_sales', version: 1, revision: 1, formula: 'a', unit: USD }], 'alice', 2);
    await expect(repo.save('net_sales', 1, save('b'), 2)).rejects.toThrow('is published');
    expect(await repo.save('net_sales', 1, save('a', { definition: { label: 'Reworded' } }), 2)).toBe(true);
    await repo.archive('net_sales', true, 'alice', 3, 3);
    await repo.insert(mine('money_in'), save('a'));
    await repo.publish([{ metric: 'money_in', version: 1, revision: 1, formula: 'a', unit: USD }], 'alice', 4);
    await expect(repo.archive('net_sales', false, 'alice', 5, 4)).rejects.toMatchObject({
        why: 'formula',
        other: 'money_in',
    });
    expect(await repo.get('net_sales')).toMatchObject({ archivedAt: 3, revision: 4 });
});

it('changes a metric only under its own spelling', async () => {
    const { db, repo } = store();
    const publish = (metric: string, at: number) =>
        repo.publish([{ metric, version: 1, revision: 1, formula: 'a', unit: USD }], 'alice', at);
    await repo.insert(mine('Net_Sales'), save('a'));
    expect(await repo.save('net_sales', 1, save('a'), 1)).toBe(false);
    await expect(publish('net_sales', 2)).rejects.toMatchObject({ why: 'revision' });
    await publish('Net_Sales', 2);
    expect(await repo.archive('net_sales', true, 'alice', 3, 2)).toBe(false);
    expect(await repo.archive('Net_Sales', true, 'alice', 3, 2)).toBe(true);
    await repo.insert(mine('money_in'), save('a'));
    await publish('money_in', 4);
    // Restored under another spelling, it would have skipped the check of its formula.
    expect(await repo.archive('net_sales', false, 'alice', 5, 3)).toBe(false);
    await expect(repo.archive('Net_Sales', false, 'alice', 5, 3)).rejects.toMatchObject({ why: 'formula' });
    expect(await repo.get('Net_Sales')).toMatchObject({ archivedAt: 3, revision: 3 });
    expect(db.prepare("SELECT count(*) AS n FROM metric_revisions WHERE metric = 'net_sales'").get()).toEqual({ n: 1 });
});

it('purges a person’s unpublished metrics whole, and leaves a published one with every save', async () => {
    const { db, repo } = store();
    const run = (sql: string) => db.exec(sql);
    run("INSERT INTO users (id, name, role, createdAt, lastSeenAt) VALUES ('alice', 'Alice', 'member', 1, 1)");
    await repo.insert(mine('idea'), save('a'));
    await repo.insert(mine('net_sales'), save('b'));
    await repo.publish([{ metric: 'net_sales', version: 1, revision: 1, formula: 'b', unit: USD }], 'alice', 2);
    // A draft of its next version, saved by two people: going back to the first save would publish what nobody checked.
    await repo.save('net_sales', 2, save('c', { savedBy: 'bob' }), 2);
    await repo.save('net_sales', 2, save('d'), 3);
    const before = await repo.get('net_sales');
    const list = { users: ['alice'] };
    const userDataDir = mkdtempSync(join(tmpdir(), 'metrics-purge-'));
    onTestFinished(() => rmSync(userDataDir, { recursive: true, force: true }));
    const options = { userDataDir, tenantId: 'main' };
    const plan = planPurge(db, list, options);
    expect(plan.refusals).toEqual([]);
    applyPurgeRows(db, list, plan, options);
    expect(await repo.get('idea')).toBeUndefined();
    expect(await repo.taken('idea')).toBe(false);
    expect(db.prepare("SELECT count(*) AS n FROM metric_revisions WHERE metric = 'idea'").get()).toEqual({ n: 0 });
    expect(await repo.get('net_sales')).toEqual(before);
});

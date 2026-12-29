/**
 * Nightly samples' storage: a day's value is kept once and never changes, a
 * reason why there is none gives way to one, and a sample goes with the dataset
 * it was read from. And the definition: it is sampled once a day, or refused.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it, onTestFinished } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { EmptyReason } from '@socio/shared/dataset-query/result';

import type { StoredSample } from '../src/server/metrics/domain/samples.js';
import { SqliteMetrics } from '../src/server/metrics/infra/sqlite/metrics.js';
import { SqliteMetricSamples } from '../src/server/metrics/infra/sqlite/samples.js';
import { applyPurgeRows, planPurge, type PurgeList } from '../src/server/purge/purge.js';

import {
    flowMetric,
    make,
    metricsWorld,
    problems,
    publishAsIs,
    publishMetric,
    stored,
} from './helpers/metrics-world.js';
import { testDatabase } from './helpers/test-database.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

function store() {
    const db = testDatabase();
    const data = sqliteData(db);
    return { db, metrics: new SqliteMetrics(data), samples: new SqliteMetricSamples(data) };
}
const read = { versionId: 'v1', day: '2026-11-30', datasetId: 'ds_acme', takenAt: 5, timeZone: 'America/New_York' };
const whole = (value: number | string | null, extra: Partial<typeof read> = {}, why?: EmptyReason): StoredSample => ({
    ...read,
    split: '',
    ...extra,
    state: 'taken',
    figure: { value, ...(why ? { why } : {}) },
    groups: null,
});
const without = (state: Exclude<StoredSample['state'], 'taken'>, extra: Partial<typeof read> = {}): StoredSample => ({
    ...read,
    split: '',
    ...extra,
    state,
    figure: null,
    groups: null,
});

it('keeps the first value of a day, whoever comes second', async () => {
    const { samples } = store();
    expect(await Promise.all([samples.record(whole(42)), samples.record(whole(43))])).toEqual([true, false]);
    expect(await samples.record(without('failed'))).toBe(false);
    expect(await samples.ofDay('2026-11-30')).toEqual([whole(42)]);
});

it('gives up a reason for a value, or for a newer reason', async () => {
    const { samples } = store();
    expect(await samples.record(without('failed'))).toBe(true);
    expect(await samples.record(without('owner_left', { takenAt: 6 }))).toBe(true);
    expect(await samples.ofDay('2026-11-30')).toEqual([without('owner_left', { takenAt: 6 })]);
    expect(await samples.record(whole(42, { takenAt: 7 }))).toBe(true);
    expect(await samples.ofDay('2026-11-30')).toEqual([whole(42, { takenAt: 7 })]);
});

it('reads a version’s days in order, whole or by a split, and leaves a missed one out', async () => {
    const { samples } = store();
    const byRegion: StoredSample = {
        ...read,
        split: 'region',
        state: 'taken',
        figure: null,
        groups: [
            { group: 'north', value: 40 },
            { group: null, value: null, why: 'no_amounts', missing: [{ metric: 'open', measure: 'sum', rows: 2 }] },
        ],
    };
    // Past 2^53 a figure is its digits, and an empty one says why.
    const large = whole('9007199254740993', { day: '2026-11-28' });
    const empty = whole(null, { day: '2026-12-01' }, 'no_level');
    for (const sample of [empty, byRegion, whole(42), large, whole(1, { versionId: 'v2' })]) {
        await samples.record(sample);
    }
    expect(await samples.between({ versionId: 'v1', split: '' }, '2026-11-28', '2026-12-01')).toEqual([
        large,
        whole(42),
        empty,
    ]);
    expect(await samples.between({ versionId: 'v1', split: '' }, '2026-11-29', '2026-11-30')).toEqual([whole(42)]);
    expect(await samples.between({ versionId: 'v1', split: 'region' }, '2026-11-01', '2026-12-31')).toEqual([byRegion]);
});

it('refuses a value without its figure, and a figure beside a reason', async () => {
    const { samples } = store();
    await expect(samples.record({ ...whole(1), figure: null } as unknown as StoredSample)).rejects.toThrow();
    await expect(samples.record({ ...without('failed'), figure: { value: 1 } } as never)).rejects.toThrow();
    await expect(samples.record(whole(1, { day: 'today' }))).rejects.toThrow();
    expect(await samples.ofDay('2026-11-30')).toEqual([]);
});

it('purges samples with the dataset they were read from, and keeps them when their metric’s owner goes', async () => {
    const { db, metrics, samples } = store();
    db.exec(`INSERT INTO users (id, name, role, createdAt, lastSeenAt) VALUES ('alice', 'Alice', 'member', 1, 1);
        INSERT INTO data_datasets (id, ownerUserId, name, createdAt, updatedAt) VALUES ('ds_acme', 'bob', 'Acme', 1, 1)`);
    const unit = { unit: 'number' as const };
    const save = { definition: {}, formula: 'a', unit, savedBy: 'alice', savedAt: 1, savedVia: null };
    await metrics.insert({ name: 'open_orders', ownerUserId: 'alice', createdFor: null }, save);
    await metrics.publish([{ metric: 'open_orders', version: 1, revision: 1, formula: 'a', unit }], 'alice', 2);
    const versionId = (await metrics.get('open_orders'))!.versions[0]!.id!;
    const mine = whole(42, { versionId });
    const theirs = whole(7, { datasetId: 'ds_other' });
    await samples.record(mine);
    await samples.record(theirs);
    const userDataDir = mkdtempSync(join(tmpdir(), 'metric-samples-'));
    onTestFinished(() => rmSync(userDataDir, { recursive: true, force: true }));
    const purge = (list: PurgeList) => {
        const options = { userDataDir, tenantId: 'main' };
        const plan = planPurge(db, list, options);
        expect(plan.refusals).toEqual([]);
        applyPurgeRows(db, list, plan, options);
    };
    purge({ users: ['alice'] });
    expect(await samples.ofDay('2026-11-30')).toHaveLength(2);
    purge({ datasets: ['ds_acme'] });
    expect(await samples.ofDay('2026-11-30')).toEqual([theirs]);
});

it('refuses to save or publish a level sampled every hour, and still reads one stored that way', async () => {
    const f = await metricsWorld(cleanup, [{ id: 'a', amount_cents: 500, kind: 'charge' }]);
    const { time: _, ...level } = flowMetric(f.sales, 'open_orders', { kind: 'balance', sample: 'hourly' });
    const refused = ['$.sample sample_daily'];
    expect(await problems(make(f, level))).toEqual(refused);
    // One stored that way, its draft can't go live, nor be saved again as it is.
    await stored(f, level);
    expect(await problems(publishMetric(f, 'open_orders', 1, 1))).toEqual(refused);
    const again = { version: 1, baseRevision: 1, definition: level };
    expect(await problems(f.service.save('alice', 'open_orders', again))).toEqual(refused);
    await publishAsIs(f, 'open_orders');
    expect((await f.service.read('bob', 'open_orders')).metric).toMatchObject({ kind: 'balance', definition: level });
    expect(await f.service.query('bob', 'open_orders')).toMatchObject({ value: 500 });
});

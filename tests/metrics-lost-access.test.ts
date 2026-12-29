/**
 * What an owner is told when their metrics stop being recorded because they
 * can't read the data any more: the morning after, once, for all of them.
 */
import { afterEach, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';

import { SqliteLostAccess } from '../src/server/metrics/infra/sqlite/lost-access.js';
import { LostAccess, lostAccessNotice } from '../src/server/metrics/lost-access.js';
import type { AppNotice } from '../src/server/notifications/contract.js';

import { flowMetric, metricsWorld, publishAsIs, stored } from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

type State = 'taken' | 'owner_no_access' | 'failed' | 'owner_left';

async function world() {
    const f = await metricsWorld(cleanup);
    const clock = { now: 0 };
    const sent: AppNotice[] = [];
    const notify = vi.fn(async (notice: AppNotice) => {
        sent.push(notice);
        return [];
    });
    const telling = () =>
        new LostAccess({
            metrics: f.service,
            repo: f.repo,
            samples: f.samples,
            told: new SqliteLostAccess(sqliteData(f.db)),
            specs: f.specs,
            enabled: () => true,
            notify,
            workspaceTimeZone: () => 'America/New_York',
            log: () => {},
            now: () => clock.now,
        });
    let n = 0;
    const metric = async (name: string, label: string) => {
        const { time: _, exclude: _e, ...rest } = flowMetric(f.sales, name, { kind: 'balance', label });
        const value = { mul: ['open', (n += 1)] };
        await stored(f, { ...rest, measures: [{ name: 'open', op: 'sum', field: 'amount_cents' }], value }, 'bob');
        await publishAsIs(f, name);
        return f.service.versionId('alice', { metric: name, version: 1 });
    };
    const night = async (day: string, states: Record<string, State>) => {
        for (const [versionId, state] of Object.entries(states)) {
            await f.samples.record({
                versionId,
                day,
                split: '',
                datasetId: f.sales,
                takenAt: 1,
                timeZone: 'America/New_York',
                groups: null,
                ...(state === 'taken' ? { state, figure: { value: 1 } } : { state, figure: null }),
            });
        }
    };
    /** What is sent at a time of a day in New York. */
    const at = async (time: string, by = telling()) => {
        clock.now = Date.parse(`${time}-05:00`);
        sent.length = 0;
        await by.tick();
        return sent.map(({ userId, title }) => [userId, title]);
    };
    return { ...f, sent, notify, telling, metric, night, at };
}

it('tells the owner once, the morning after, of all their metrics together', async () => {
    const f = await world();
    const [orders, stock] = [await f.metric('open_orders', 'Open orders'), await f.metric('stock', 'Stock')];
    await f.night('2026-12-01', { [orders]: 'owner_no_access', [stock]: 'owner_no_access' });
    f.share(f.sales, false);
    expect(await f.at('2026-12-02T07:59:00')).toEqual([]);
    const telling = f.telling();
    expect(await f.at('2026-12-02T08:01:00', telling)).toEqual([['bob', '2 of your metrics are no longer recorded']]);
    expect(f.sent[0]!.message).toBe(
        'Open orders, Stock: not saved each night any more, because you can’t read their data.',
    );
    expect(JSON.stringify(f.sent)).not.toMatch(/Acme|payments/);
    // Not again that day, after a restart, nor after another night.
    expect(await f.at('2026-12-02T08:02:00', telling)).toEqual([]);
    expect(await f.at('2026-12-02T09:00:00')).toEqual([]);
    await f.night('2026-12-02', { [orders]: 'owner_no_access', [stock]: 'owner_no_access' });
    expect(await f.at('2026-12-03T09:00:00')).toEqual([]);
    // Recorded again, and lost again.
    await f.night('2026-12-03', { [orders]: 'taken', [stock]: 'owner_no_access' });
    expect(await f.at('2026-12-04T09:00:00')).toEqual([]);
    await f.night('2026-12-04', { [orders]: 'owner_no_access', [stock]: 'owner_no_access' });
    expect(await f.at('2026-12-05T09:00:00')).toEqual([['bob', 'Open orders is no longer recorded']]);
});

it('says nothing of a night that failed, of access that is back, or to someone who left', async () => {
    const f = await world();
    const orders = await f.metric('open_orders', 'Open orders');
    f.share(f.sales, false);
    for (const [day, state] of [
        ['2026-12-01', 'failed'],
        ['2026-12-02', 'owner_left'],
    ] as const) {
        await f.night(day, { [orders]: state });
    }
    expect(await f.at('2026-12-02T09:00:00')).toEqual([]);
    expect(await f.at('2026-12-03T09:00:00')).toEqual([]);
    await f.night('2026-12-03', { [orders]: 'owner_no_access' });
    f.share(f.sales);
    expect(await f.at('2026-12-04T09:00:00')).toEqual([]);
    f.share(f.sales, false);
    f.left.add('bob');
    expect(await f.at('2026-12-04T10:00:00')).toEqual([]);
    // None of that counted as having told them; one that can't be sent does.
    f.left.delete('bob');
    f.notify.mockRejectedValueOnce(new Error('offline'));
    expect(await f.at('2026-12-04T11:00:00')).toEqual([]);
    expect(f.notify).toHaveBeenCalledTimes(1);
    expect(await f.at('2026-12-04T12:00:00')).toEqual([]);
});

it('tells of a loss after nights nobody looked at, by the last value there is', async () => {
    const f = await world();
    const orders = await f.metric('open_orders', 'Open orders');
    f.share(f.sales, false);
    await f.night('2026-12-01', { [orders]: 'owner_no_access' });
    expect(await f.at('2026-12-02T09:00:00')).toHaveLength(1);
    // Recorded once more, and then the server is down all the next day.
    await f.night('2026-12-02', { [orders]: 'taken' });
    await f.night('2026-12-04', { [orders]: 'owner_no_access' });
    expect(await f.at('2026-12-05T09:00:00')).toEqual([['bob', 'Open orders is no longer recorded']]);
    await f.night('2026-12-05', { [orders]: 'owner_no_access' });
    expect(await f.at('2026-12-06T09:00:00')).toEqual([]);
});

it('looks at each version by itself, and names their metric once', async () => {
    const f = await world();
    const first = await f.metric('open_orders', 'Open orders');
    // Bob reads the first version's data, and not the others', which is Alice's ledger.
    const later = (version: number) => {
        const versionId = `ledger-${version}`;
        const { time: _, exclude: _e, ...rest } = flowMetric(f.ledger, 'open_orders', { kind: 'balance' });
        const definition = { ...rest, label: 'Open orders', measures: [{ name: 'n', op: 'count' }], value: 'n' };
        f.db
            .prepare(
                `INSERT INTO metric_versions (metric, version, publishedAt, publishedBy, publishedRevision, id)
            VALUES ('open_orders', ?, 1, 'bob', ?, ?)`,
            )
            .run(version, 10 + version, versionId);
        f.db
            .prepare(
                `INSERT INTO metric_revisions (metric, revision, version, definition, formula, unit, savedBy, savedAt)
            VALUES ('open_orders', ?, ?, ?, ?, '{"unit":"number"}', 'bob', 1)`,
            )
            .run(10 + version, version, JSON.stringify(definition), `formula ${version}`);
        return versionId;
    };
    const [second, third] = [later(2), later(3)];
    await f.night('2026-12-01', { [first]: 'taken', [second]: 'owner_no_access' });
    expect(await f.at('2026-12-02T09:00:00')).toEqual([['bob', 'Open orders is no longer recorded']]);
    // The first is readable again by morning; the third, which isn't, is news, and the second isn't.
    await f.night('2026-12-02', {
        [first]: 'owner_no_access',
        [second]: 'owner_no_access',
        [third]: 'owner_no_access',
    });
    expect(await f.at('2026-12-03T09:00:00')).toEqual([['bob', 'Open orders is no longer recorded']]);
    await f.night('2026-12-03', { [first]: 'taken', [second]: 'owner_no_access', [third]: 'owner_no_access' });
    expect(await f.at('2026-12-04T09:00:00')).toEqual([]);
});

it('names ten at most', () => {
    const labels = Array.from({ length: 12 }, (_, i) => `Level ${i + 1}`);
    const { message, words } = lostAccessNotice('bob', labels);
    expect(message).toContain('Level 10 and 2 more');
    expect(words!.message).toMatchObject({ key: expect.stringMatching(/message-more$/), values: { more: 2 } });
});

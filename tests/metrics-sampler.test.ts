/**
 * The nightly samples, on a made-up clock: which day a value counts for across
 * clock and zone changes, what a stop or a second server leaves behind, which
 * versions and splits are sampled, and why one isn't.
 */
import { afterEach, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';
import { DataError } from '@socio/foundation/dataspace/data-error';
import { addedUp } from '@socio/shared/metrics/samples';

import { metricOwnership } from '../src/server/metrics/infra/sqlite/ownership.js';
import { SqliteMetricSamples } from '../src/server/metrics/infra/sqlite/samples.js';
import { metricsModule } from '../src/server/metrics/module.js';
import { MetricSampler } from '../src/server/metrics/sampler.js';

import { flowMetric, metricsWorld, published, publishAsIs, ratioMetric, stored } from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const MINUTE = 60_000;
const at = (iso: string) => Date.parse(iso);
/** A minute into the last hour of November 30, 2026 in UTC. */
const NIGHT = at('2026-11-30T23:01:00Z');
const ROWS = [
    { id: 'a', amount_cents: 500, region: 'north' },
    { id: 'b', amount_cents: 200, region: null },
];

async function world(rows: Array<Record<string, unknown>> = ROWS) {
    const f = await metricsWorld(cleanup, rows);
    const samples = new SqliteMetricSamples(sqliteData(f.db));
    const clock = { now: NIGHT, zone: 'UTC' };
    const pins: string[] = [];
    const log: string[] = [];
    const run = vi.fn(f.specs.run);
    /** What a read is counted with, for a test with few of them; and what happens while the minute's reads are used up. */
    const set: { paceMs?: number; paused?: () => void } = {};
    const sampler = () =>
        new MetricSampler({
            metrics: f.service,
            repo: f.repo,
            samples,
            specs: { ...f.specs, run, longestReadMs: () => 30_000 },
            pinnedVersions: async () => pins,
            workspaceTimeZone: () => clock.zone,
            log: (line) => log.push(line),
            now: () => clock.now,
            pause: async (ms) => {
                clock.now += ms;
                set.paused?.();
            },
            ...(set.paceMs ? { paceMs: set.paceMs } : {}),
        });
    const level = (extra: Record<string, unknown> = {}) => {
        const { time: _, exclude: _e, ...rest } = flowMetric(f.sales, 'open_orders', { kind: 'balance' });
        return { ...rest, measures: [{ name: 'open', op: 'sum', field: 'amount_cents' }], value: 'open', ...extra };
    };
    /** What is kept of a day: each split's state, or its value. */
    const day = async (of = '2026-11-30') =>
        (await samples.ofDay(of)).map(({ split, state, figure, groups }) => [
            split,
            figure ? figure.value : (groups?.map(({ group, value }) => [group, value]) ?? state),
        ]);
    const id = (metric: string) => f.service.versionId('alice', { metric, version: 1 });
    return { ...f, samples, clock, pins, log, run, sampler, level, day, id, set };
}

it.each([
    ['clocks go forward in it', 'America/New_York', '2026-03-08', '2026-03-09T04:00:00Z'],
    ['clocks go back in it', 'America/New_York', '2026-11-01', '2026-11-02T05:00:00Z'],
    ['the next one has no midnight', 'America/Santiago', '2026-09-05', '2026-09-06T04:00:00Z'],
    ['it has the hour before midnight twice', 'America/Santiago', '2026-04-04', '2026-04-05T04:00:00Z'],
])('takes a day’s sample in its last hour when %s', async (_, zone, day, end) => {
    const f = await world();
    await published(f, f.level({ dimensions: [] }));
    const sampler = f.sampler();
    f.clock.zone = zone;
    f.clock.now = at(end) - 61 * MINUTE;
    await sampler.tick();
    expect(await f.day(day)).toEqual([]);
    f.clock.now = at(end) - 59 * MINUTE;
    await sampler.tick();
    expect(await f.samples.ofDay(day)).toMatchObject([
        { timeZone: zone, takenAt: f.clock.now, figure: { value: 700 } },
    ]);
    // Later that night, and once it is over, there is nothing left to do.
    for (const later of [at(end) - MINUTE, at(end) + MINUTE]) {
        f.clock.now = later;
        await sampler.tick();
    }
    expect(f.run).toHaveBeenCalledTimes(1);
});

it('gives a day one value when the workspace moves zones in the evening, and none to a day it skips', async () => {
    const f = await world();
    await published(f, f.level({ dimensions: [] }));
    const sampler = f.sampler();
    f.clock.zone = 'America/New_York';
    f.clock.now = at('2026-12-01T04:10:00Z');
    await sampler.tick();
    const first = await f.samples.ofDay('2026-11-30');
    expect(first).toMatchObject([{ timeZone: 'America/New_York' }]);
    // Three hours later it is that day's last hour again, further west.
    f.clock.zone = 'America/Los_Angeles';
    f.clock.now = at('2026-12-01T07:10:00Z');
    await sampler.tick();
    expect(await f.samples.ofDay('2026-11-30')).toEqual(first);
    // The next evening it moves east just before that day's last hour: there it is December 2 already.
    f.clock.now = at('2026-12-02T06:50:00Z');
    await sampler.tick();
    f.clock.zone = 'America/New_York';
    f.clock.now += MINUTE;
    await sampler.tick();
    f.clock.now = at('2026-12-03T04:10:00Z');
    await sampler.tick();
    expect(await f.day('2026-12-01')).toEqual([]);
    expect(await f.day('2026-12-02')).toEqual([['', 700]]);
});

it('keeps no value read past the day’s end, and starts no read it couldn’t finish', async () => {
    const f = await world();
    await published(f, f.level({ dimensions: [] }));
    f.run.mockImplementationOnce(async (...asked) => {
        const answer = await f.specs.run(...asked);
        f.clock.now = at('2026-12-01T00:00:01Z');
        return answer;
    });
    await f.sampler().tick();
    f.clock.now = at('2026-11-30T23:59:31Z');
    const late = f.sampler();
    await late.tick();
    await late.tick();
    expect(f.run).toHaveBeenCalledTimes(1);
    expect(f.log).toEqual([expect.stringContaining('2026-11-30 ends before every sample')]);
    expect([...(await f.day()), ...(await f.day('2026-12-01'))]).toEqual([]);
});

it('leaves nothing behind when it stops leading, and starts no read beside the one it left', async () => {
    const f = await world();
    await published(f, f.level({ dimensions: [] }));
    let reading = () => {};
    const started = new Promise<void>((resolve) => (reading = resolve));
    f.run.mockImplementationOnce((...asked) => {
        reading();
        return new Promise((_, reject) => asked[6]!.addEventListener('abort', () => reject(new Error('canceled'))));
    });
    const before = f.sampler();
    const tick = before.tick();
    await started;
    await before.stop();
    await tick;
    await before.tick();
    expect(await f.day()).toEqual([]);
    // It leads again at once: what it told to stop may run until its limit.
    before.start();
    f.clock.now += 29_000;
    await before.tick();
    expect(f.run).toHaveBeenCalledTimes(1);
    f.clock.now += 1_000;
    await before.tick();
    expect(await f.day()).toEqual([['', 700]]);
});

it('keeps nothing when it stops leading while it waits to write, not even if it leads again by then', async () => {
    for (const again of [false, true]) {
        const f = await world();
        await published(f, f.level({ dimensions: [] }));
        const sampler = f.sampler();
        const together = f.repo.together.bind(f.repo);
        vi.spyOn(f.repo, 'together').mockImplementationOnce((work) => {
            void sampler.stop();
            if (again) {
                sampler.start();
            }
            return together(work);
        });
        await sampler.tick();
        expect(f.run).toHaveBeenCalledTimes(1);
        expect(await f.day()).toEqual([]);
    }
});

it('starts no read when storing its audit entry took the time it had, and says when a read began', async () => {
    const f = await world();
    await published(f, f.level({ dimensions: [] }));
    const store = f.specs.scheduledReads;
    const slowly = (until: string) =>
        vi.spyOn(f.specs, 'scheduledReads').mockImplementationOnce(async (asked) => {
            const reads = await store(asked);
            f.clock.now = at(until);
            return reads;
        });
    slowly('2026-11-30T23:20:00Z');
    await f.sampler().tick();
    expect(await f.samples.ofDay('2026-11-30')).toMatchObject([
        { state: 'taken', takenAt: at('2026-11-30T23:20:00Z') },
    ]);
    f.clock.now = at('2026-12-01T23:59:00Z');
    slowly('2026-12-01T23:59:59Z');
    await f.sampler().tick();
    expect(f.run).toHaveBeenCalledTimes(1);
    expect(await f.day('2026-12-01')).toEqual([]);
});

it('keeps no split whose field stopped being a choice, before its read or during it', async () => {
    const choice = { kind: 'select', settings: { options: [{ id: 'north', label: 'North', color: 'green' }] } };
    for (const during of [false, true]) {
        const f = await world();
        await published(f, f.level());
        await f.declare(f.sales, 'region', choice);
        const sampler = f.sampler();
        const isText = () => f.declare(f.sales, 'region', { kind: 'text', settings: {} }, 1);
        const reads: unknown[] = [];
        const grouped = (asked: Parameters<typeof f.run>) => !!(asked[1].spec as { groupBy?: unknown }).groupBy;
        f.run.mockImplementation(async (...asked) => {
            reads.push(grouped(asked) ? 'split' : 'whole');
            const answer = await f.specs.run(...asked);
            if (during && grouped(asked)) {
                await isText();
            }
            return answer;
        });
        if (!during) {
            // After the splits were chosen, as the split's history is read.
            const before = f.samples.statesBefore.bind(f.samples);
            vi.spyOn(f.samples, 'statesBefore').mockImplementationOnce(async (of) => {
                await isText();
                return before(of);
            });
        }
        await sampler.tick();
        await sampler.tick();
        expect(reads).toEqual(during ? ['whole', 'split'] : ['whole']);
        expect(await f.day()).toEqual([['', 700]]);
    }
});

it('keeps no split with a value that isn’t one of its choices, whatever the column holds', async () => {
    const f = await world([...ROWS, { id: 'c', amount_cents: 1, region: 'ada@example.com' }]);
    // Of an average, nothing can be said of them together.
    await published(f, f.level({ measures: [{ name: 'open', op: 'avg', field: 'amount_cents' }] }));
    const north = { id: 'north', label: 'North', color: 'green' };
    const choices = (...more: Array<typeof north>) => ({ kind: 'select', settings: { options: [north, ...more] } });
    await f.declare(f.sales, 'region', choices());
    const sampler = f.sampler();
    await sampler.tick();
    await sampler.tick();
    expect((await f.day())[1]).toEqual(['region', 'other_values']);
    expect(f.run).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(f.db.prepare('SELECT * FROM metric_samples').all())).not.toContain('ada@');
    // The next night it is one of them; the night after, it stops being one while it is read.
    const ada = { ...north, id: 'ada@example.com', label: 'Other' };
    await f.declare(f.sales, 'region', choices(ada), 1);
    f.clock.now = at('2026-12-01T23:01:00Z');
    await sampler.tick();
    expect((await f.day('2026-12-01'))[1]![1]).toHaveLength(3);
    f.run.mockImplementation(async (...asked) => {
        const answer = await f.specs.run(...asked);
        if ((asked[1].spec as { groupBy?: unknown }).groupBy) {
            // Its rows keep the value, as an option nobody knows any more.
            await f.declare(f.sales, 'region', { ...choices(), confirmRemovedOptions: true }, 2);
        }
        return answer;
    });
    f.clock.now = at('2026-12-02T23:01:00Z');
    await sampler.tick();
    expect((await f.day('2026-12-02'))[1]).toEqual(['region', 'other_values']);
});

it('keeps one value when two servers sample at once, and only what is missing after a cut', async () => {
    const f = await world();
    await published(f, f.level());
    await f.declare(f.sales, 'region', {
        kind: 'select',
        settings: { options: [{ id: 'north', label: 'North', color: 'green' }] },
    });
    await Promise.all([f.sampler().tick(), f.sampler().tick()]);
    const both = await f.samples.ofDay('2026-11-30');
    expect(both.map(({ split }) => split)).toEqual(['', 'region']);
    f.db.exec("DELETE FROM metric_samples WHERE split = 'region'");
    f.run.mockClear();
    await f.sampler().tick();
    expect(f.run).toHaveBeenCalledTimes(1);
    expect(await f.day()).toEqual([
        ['', 700],
        [
            'region',
            expect.arrayContaining([
                [null, 200],
                ['north', 500],
            ]),
        ],
    ]);
});

it('samples by choice fields alone, and says when one has too many groups', async () => {
    const rows = Array.from({ length: 51 }, (_, i) => ({
        id: `r${i}`,
        amount_cents: 1,
        region: `g${i}`,
        is_test: false,
    }));
    const f = await world(rows);
    await published(f, f.level({ dimensions: ['kind', 'is_test', 'region'] }));
    const options = rows.map(({ region }) => ({ id: region, label: region, color: 'green' }));
    await f.declare(f.sales, 'region', { kind: 'select', settings: { options } });
    await f.sampler().tick();
    expect(await f.day()).toEqual([
        ['', 51],
        ['is_test', [[false, 51]]],
        ['region', 'too_many_groups'],
    ]);
});

it('tries what ran out of time once a night, and gives a split up after three nights until its version changes', async () => {
    const f = await world();
    await published(f, f.level({ dimensions: ['is_test'] }));
    const sampler = f.sampler();
    const slow = { whole: false, split: true };
    f.run.mockImplementation(async (...asked) => {
        if ((asked[1].spec as { groupBy?: unknown }).groupBy ? slow.split : slow.whole) {
            throw new DataError('Too long.', 504, 'dataspace.analytics_job_timeout');
        }
        return f.specs.run(...asked);
    });
    /** A night's hour, a tick a minute; what is kept, and how many reads it took. */
    const night = async (day: string) => {
        f.run.mockClear();
        for (let minute = 1; minute < 40; minute++) {
            f.clock.now = at(`${day}T23:00:00Z`) + minute * MINUTE;
            await sampler.tick();
        }
        return [...(await f.day(day)), f.run.mock.calls.length];
    };
    expect(await night('2026-11-30')).toEqual([['', 700], ['is_test', 'timed_out'], 2]);
    // Where the whole figure does, its splits aren't tried: that night isn't one of theirs.
    slow.whole = true;
    expect(await night('2026-12-01')).toEqual([['', 'timed_out'], 1]);
    slow.whole = false;
    expect(await night('2026-12-02')).toEqual([['', 700], ['is_test', 'timed_out'], 2]);
    expect(await night('2026-12-04')).toEqual([['', 700], ['is_test', 'timed_out'], 2]);
    // Given up, fast or not, while the whole figure goes on.
    slow.split = false;
    for (const day of ['2026-12-05', '2026-12-06']) {
        expect(await night(day)).toEqual([['', 700], ['is_test', 'too_slow'], 1]);
    }
    const next = f.level({ dimensions: ['is_test'], value: { mul: ['open', 2] } });
    await f.service.save('alice', 'open_orders', { version: 1, baseRevision: 2, definition: next });
    await f.service.publish('alice', 'open_orders', { version: 2, baseRevision: 3 });
    expect(await night('2026-12-07')).toEqual([['', 1400], ['is_test', [[false, 1400]]], 2]);
});

it('samples what is published and in use: the newest version, what dashboards pin, and a ratio’s levels', async () => {
    const f = await world();
    await published(f, f.level({ dimensions: [] }));
    await published(f, f.level({ metric: 'stock', dimensions: [], value: { mul: ['open', 2] } }));
    await stored(f, f.level({ metric: 'idea', dimensions: [], value: { mul: ['open', 3] } }));
    await published(f, flowMetric(f.sales));
    const ids = async () => {
        await f.sampler().tick();
        const taken = (await f.samples.ofDay('2026-11-30')).map(({ versionId }) => versionId).sort();
        f.db.exec('DELETE FROM metric_samples');
        return taken;
    };
    const [orders, stock] = [await f.id('open_orders'), await f.id('stock')];
    expect(await ids()).toEqual([orders, stock].sort());
    await f.repo.archive('stock', true, 'alice', 3, 2);
    expect(await ids()).toEqual([orders]);
    f.pins.push(stock);
    expect(await ids()).toEqual([orders, stock].sort());
    f.pins.pop();
    const pin = (metric: string) => ({ metric, version: 1 });
    await stored(f, ratioMetric(1, { metric: 'turnover', numerator: pin('gross_sales'), denominator: pin('stock') }));
    await publishAsIs(f, 'turnover');
    expect(await ids()).toEqual([orders, stock].sort());
});

it('says why a level has no value, reads it as nobody but its owner, and tries again later', async () => {
    const f = await world();
    await stored(f, f.level({ dimensions: [] }), 'bob');
    await publishAsIs(f, 'open_orders');
    const sampler = f.sampler();
    const next = async () => {
        f.clock.now += 10 * MINUTE;
        await sampler.tick();
        return f.day();
    };
    f.left.add('bob');
    await sampler.tick();
    expect(await f.day()).toEqual([['', 'owner_left']]);
    f.left.delete('bob');
    await sampler.tick();
    expect(await f.day()).toEqual([['', 'owner_left']]);
    f.share(f.sales, false);
    expect(await next()).toEqual([['', 'owner_no_access']]);
    f.share(f.sales);
    // Lost while it was read: what was read isn't kept.
    f.run.mockImplementationOnce(async (...asked) => {
        const answer = await f.specs.run(...asked);
        f.share(f.sales, false);
        return answer;
    });
    expect(await next()).toEqual([['', 'owner_no_access']]);
    f.share(f.sales);
    f.run.mockRejectedValueOnce(new Error('stopped'));
    expect(await next()).toEqual([['', 'failed']]);
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } }, 1);
    expect(await next()).toEqual([['', 'unit_changed']]);
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'USD', minorUnits: true } }, 2);
    expect(await next()).toEqual([['', 700]]);
    for (const [reader] of f.run.mock.calls) {
        expect(reader).toEqual({ kind: 'user', userId: 'bob', scheduled: { id: expect.any(String) } });
    }
});

it('stores one audit entry a night for an owner’s dataset before it reads, and a new leader its own for the rest', async () => {
    const f = await world();
    await published(f, f.level({ dimensions: ['is_test'] }));
    await published(f, f.level({ metric: 'stock', dimensions: [], value: { mul: ['open', 2] } }));
    const entries = () =>
        f.data
            .auditFor('alice', { datasetId: f.sales })
            .filter(({ action, detail }) => action === 'scheduled_reads' || detail?.includes('on a schedule'))
            .map(({ detail }) => detail)
            .reverse();
    const all = 'Nightly samples of November 30: up to 3 figures, with Alice’s access';
    const seen: unknown[] = [];
    f.run.mockImplementation(async (...asked) => {
        seen.push(entries());
        return seen.length === 2
            ? Promise.reject(new DataError('Wait.', 429, 'dataspace.query_rate_limited'))
            : f.specs.run(...asked);
    });
    // The second read has to wait: the next tick goes on under the same entry.
    const sampler = f.sampler();
    await sampler.tick();
    await sampler.tick();
    expect(seen).toEqual([[all], [all], [all], [all]]);
    expect(entries()).toEqual([all]);
    await sampler.tick();
    expect(entries()).toEqual([all]);
    // Another leader finds one split missing.
    f.db.exec("DELETE FROM metric_samples WHERE split = 'is_test'");
    await f.sampler().tick();
    expect(entries()).toEqual([all, 'Nightly samples of November 30: up to 1 figure, with Alice’s access']);
});

it('leaves one audit entry however often it finds the engine busy or fails the same way, and goes on with the rest', async () => {
    const f = await world();
    await published(f, f.level({ dimensions: [] }));
    await published(f, f.level({ metric: 'stock', dimensions: [], value: { mul: ['open', 2] } }));
    const lines = () =>
        f.data
            .auditFor('alice', { datasetId: f.sales })
            .filter(({ actorKind }) => actorKind === 'system')
            .map(({ action, outcome }) => [action, outcome])
            .reverse();
    const ask = f.engine.query.bind(f.engine);
    let error: Error | undefined = new DataError('Busy.', 429, 'dataspace.analytics_busy');
    // Whichever is asked first, and the same one after that.
    let first: string | undefined;
    vi.spyOn(f.engine, 'query').mockImplementation((path, sql, params, options) => {
        first ??= JSON.stringify([sql, params]);
        return error && JSON.stringify([sql, params]) === first
            ? Promise.reject(error)
            : ask(path, sql, params, options);
    });
    const sampler = f.sampler();
    const ticks = async (count: number) => {
        for (let i = 0; i < count; i++) {
            await sampler.tick();
            f.clock.now += MINUTE;
        }
    };
    await ticks(20);
    const leave = ['scheduled_reads', 'ok'];
    expect(lines()).toEqual([leave]);
    expect(f.log).toEqual([expect.stringContaining('no room for samples of 2026-11-30')]);
    expect(await f.day()).toHaveLength(1);
    // A real failure is tried every ten minutes, and said once.
    error = new Error('disk trouble');
    await ticks(25);
    expect((await f.day()).filter(([, value]) => value === 'failed')).toHaveLength(1);
    expect(lines()).toEqual([leave, ['query', 'error']]);
    error = undefined;
    await ticks(10);
    expect((await f.day()).map(([, value]) => typeof value)).toEqual(['number', 'number']);
    expect(lines()).toHaveLength(2);
});

it('looks at each level once to know what is left, however many owners and datasets, and asks a spent allowance once a table', async () => {
    const f = await world();
    await f.share(f.ledger);
    const levels = 12;
    for (let i = 0; i < levels; i++) {
        const source = { dataset: [f.sales, f.ledger][i % 2], table: 'payments' };
        const own = { metric: `level_${i}`, source, dimensions: [], value: { mul: ['open', i + 1] } };
        await stored(f, f.level(own), i % 4 < 2 ? 'alice' : 'bob');
        await publishAsIs(f, `level_${i}`);
    }
    const looks = vi.spyOn(f.service, 'used');
    const sampler = f.sampler();
    f.run.mockRejectedValue(new DataError('Wait.', 429, 'dataspace.query_rate_limited'));
    f.set.paused = () => {
        // One table of each dataset is asked, and looked at before that; the rest wait.
        expect(f.run).toHaveBeenCalledTimes(2);
        expect(looks).toHaveBeenCalledTimes(levels + 2);
        f.run.mockImplementation(f.specs.run);
    };
    await sampler.tick();
    expect(await f.day()).toHaveLength(levels);
    const entries = ['alice', 'bob'].flatMap((id) =>
        f.data
            .auditFor(id)
            .filter(({ action }) => action === 'scheduled_reads')
            .map(({ detail }) => detail),
    );
    expect(entries).toHaveLength(4);
    expect(entries.every((detail) => detail!.includes('up to 3 figures'))).toBe(true);
});

/** Twelve levels with a split each, and an engine that takes `perMinute` reads in any 60 seconds. */
async function busy(perMinute: number) {
    const f = await world();
    const publish = async (from: number, to: number) => {
        for (let i = from; i < to; i++) {
            await stored(
                f,
                f.level({ metric: `level_${i}`, dimensions: ['is_test'], value: { mul: ['open', i + 1] } }),
                'alice',
            );
            await publishAsIs(f, `level_${i}`);
        }
    };
    await publish(0, 12);
    const began: Array<{ at: number; split: boolean }> = [];
    f.specs.scheduledRoomIn = () => Math.max(0, (began.at(-perMinute)?.at ?? -Infinity) + MINUTE - f.clock.now);
    f.run.mockImplementation((...asked) => {
        if (f.specs.scheduledRoomIn() > 0) {
            throw new DataError('Wait.', 429, 'dataspace.query_rate_limited');
        }
        began.push({ at: f.clock.now, split: !!(asked[1] as { spec: { groupBy?: unknown } }).spec.groupBy });
        f.clock.now += 300;
        return f.specs.run(...asked);
    });
    return { ...f, began, publish };
}

it('goes on as soon as the minute’s reads have room again, all in one tick', async () => {
    const f = await busy(5);
    await f.sampler().tick();
    expect(await f.day()).toHaveLength(24);
    // Five a minute for 24 reads: the last of them in the fifth minute.
    expect(f.clock.now - NIGHT).toBeLessThan(5 * MINUTE);
    expect(f.began.map(({ split }) => split)).toEqual([...Array(12).fill(false), ...Array(12).fill(true)]);
});

it('stops waiting for room when it leads no more', async () => {
    const f = await busy(5);
    const sampler = new MetricSampler({
        ...{ metrics: f.service, repo: f.repo, samples: f.samples, pinnedVersions: async () => [] },
        specs: { ...f.specs, run: f.run },
        ...{ workspaceTimeZone: () => 'UTC', log: () => {}, now: () => f.clock.now },
    });
    const ticking = sampler.tick();
    await vi.waitFor(() => expect(f.began).toHaveLength(5));
    await sampler.stop();
    await ticking;
    expect(f.began).toHaveLength(5);
});

it('starts before the last hour where there is more than fits in it: the last splits, and the whole figures in it', async () => {
    // Counted with four minutes a read, 24 take 96; they take a little less.
    const f = await busy(1);
    f.specs.scheduledRoomIn = () => Math.max(0, (f.began.at(-1)?.at ?? -Infinity) + 3.5 * MINUTE - f.clock.now);
    f.set.paceMs = 4 * MINUTE;
    const sampler = f.sampler();
    const end = at('2026-12-01T00:00:00Z');
    /** A tick for each read there may be: the ones between them find no room, and each looks at all there is. */
    const until = async (time: number, step = 3.5 * MINUTE) => {
        while (f.clock.now < time) {
            await sampler.tick();
            f.clock.now += step;
        }
    };
    f.clock.now = end - 7 * 60 * MINUTE;
    await until(end - 120 * MINUTE, 100 * MINUTE);
    f.clock.now = end - 98 * MINUTE;
    await sampler.tick();
    f.clock.now = end - 97 * MINUTE;
    expect(f.began).toEqual([]);
    await until(end - 60 * MINUTE);
    const early = f.began.length;
    expect(early).toBeGreaterThanOrEqual(9);
    expect(early).toBeLessThan(12);
    expect(f.began.every(({ split }) => split)).toBe(true);
    // Of the day it is still, and the last ones first.
    expect((await f.samples.ofDay('2026-11-30')).map(({ versionId }) => versionId)).toContain(await f.id('level_11'));
    await until(end - MINUTE);
    expect(f.began.slice(early, early + 12).every(({ split }) => !split)).toBe(true);
    expect(await f.day()).toHaveLength(24);
    expect(f.log).toEqual([]);
});

it.each<[string, number, (f: Awaited<ReturnType<typeof busy>>) => unknown]>([
    ['more levels are published', 110, (f) => f.publish(12, 16)],
    ['the workspace moves to a zone where the day ends sooner', 150, (f) => (f.clock.zone = 'Etc/GMT-1')],
])('starts at the next tick once there is too much for the time left, when %s', async (_, minutes, happens) => {
    // Counted with four minutes a read, the first twelve levels take 96.
    const f = await busy(100);
    f.set.paceMs = 4 * MINUTE;
    f.clock.now = at('2026-12-01T00:00:00Z') - minutes * MINUTE;
    const sampler = f.sampler();
    await sampler.tick();
    expect(f.began).toEqual([]);
    await happens(f);
    f.clock.now += MINUTE;
    await sampler.tick();
    expect(f.began.length).toBeGreaterThan(0);
    expect(f.began.every(({ split }) => split)).toBe(true);
});

it('goes over to the whole figures as the last hour begins, however many splits are left', async () => {
    const f = await busy(100);
    f.set.paceMs = 30 * MINUTE;
    f.clock.now = at('2026-11-30T22:59:59Z');
    await f.sampler().tick();
    const early = f.began.findIndex(({ split }) => !split);
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(6);
    expect(f.began.slice(early, early + 12).every(({ split }) => !split)).toBe(true);
    expect(await f.day()).toHaveLength(24);
});

it('adds up the values that aren’t choices as one group, with nothing of what or how many they were', async () => {
    const f = await world([
        ...ROWS,
        { id: 'c', amount_cents: 40, tax_cents: 5, region: 'ada@example.com' },
        { id: 'd', amount_cents: 2, region: 'bob@example.com' },
        { id: 'e', region: 'bob@example.com' },
    ]);
    const measures = [
        { name: 'open', op: 'sum', field: 'amount_cents' },
        { name: 'held', op: 'count', where: { field: 'region', op: 'is_not_empty' } },
    ];
    await published(f, f.level({ measures, value: { sub: [{ mul: ['open', 2] }, 'open'] } }));
    const options = [{ id: 'north', label: 'North', color: 'green' }];
    await f.declare(f.sales, 'region', { kind: 'select', settings: { options } });
    await f.sampler().tick();
    const [whole, split] = await f.samples.ofDay('2026-11-30');
    expect(whole!.figure).toMatchObject({ value: 742, missing: [{ rows: 1 }] });
    expect(split!.groups).toHaveLength(3);
    expect(split!.groups).toEqual(
        expect.arrayContaining([
            { group: 'north', value: 500 },
            { group: null, value: 200 },
            { group: null, other: true, value: 42, missing: [{ metric: 'open_orders', measure: 'open', rows: 1 }] },
        ]),
    );
    expect(JSON.stringify(f.db.prepare('SELECT * FROM metric_samples').all())).not.toContain('@example');
});

it('adds the other values up as the query would, or not at all', async () => {
    const amounts = async (values: number[], value: unknown) => {
        const rows = values.map((amount_cents, i) => ({ id: `r${i}`, amount_cents, region: `stray ${i}` }));
        const f = await world(rows);
        await published(f, f.level({ value }));
        const options = [{ id: 'north', label: 'North', color: 'green' }];
        await f.declare(f.sales, 'region', { kind: 'select', settings: { options } });
        await f.sampler().tick();
        return f.day();
    };
    // From the sums, as the whole is: a tenth of each, added up, would be 0.30000000000000004.
    expect(await amounts([1, 2], { div: ['open', 10] })).toEqual([
        ['', 0.3],
        ['region', [[null, 0.3]]],
    ]);
    // A small sum whose parts were too large on the way isn't exact.
    const huge = Number.MAX_SAFE_INTEGER;
    expect(await amounts([huge, 2, -huge], 'open')).toEqual([
        ['', 2],
        ['region', 'other_values'],
    ]);
    // Nor is one whose parts are exact, but not what they come to on the way to it.
    const [a, b, c] = ['a', 'b', 'c'].map((name) => ({ name, op: 'sum' as const, field: name }));
    const steps = { name: 'm', expr: { sub: [{ add: ['a', 'b'] }, 'c'] } };
    expect(addedUp([{ a: huge, b: 2, c: huge, m: 2 }], [a!, b!, c!, steps])).toBeUndefined();
    expect(
        addedUp(
            [
                { a: 7, b: 2 },
                { c: 9, m: -9 },
            ],
            [a!, b!, c!, steps],
        ),
    ).toMatchObject({ m: 0 });
    // Decimals: what rounding takes from one step is added back, and nothing is kept that it may have changed.
    expect(await amounts([1e10, 1e-7, -1e10], 'open')).toEqual([
        ['', 1e-7],
        ['region', 'other_values'],
    ]);
    expect(await amounts([1e8, 0.25, -1e8, 0.1], 'open')).toEqual([
        ['', 0.35],
        ['region', [[null, 0.35]]],
    ]);
    expect(await amounts([0.1, 0.2, -0.3, 5], 'open')).toEqual([
        ['', 5],
        ['region', [[null, 5]]],
    ]);
    const sum = { name: 'n', op: 'sum' as const, field: 'n' };
    expect(addedUp([{ n: '90071992547409930' }, { n: 1 }], [sum])).toBeUndefined();
    expect(addedUp([{ n: null }, {}], [sum])).toEqual({ n: null });
    const scaled = { name: 'm', expr: { mul: ['n', 1000] } };
    expect(addedUp([{ n: huge, m: 1 }], [sum, scaled])).toBeUndefined();
    expect(addedUp([{ n: null, m: null }], [sum, scaled])).toEqual({ n: null, m: null });
});

it('counts whose metrics it records, which is what stops when they leave', async () => {
    const f = await world();
    const recorded = (who = 'alice') => f.sampler().recorded(who);
    expect(await recorded()).toBe(0);
    // From the day it is published, before its first night.
    await published(f, f.level());
    await published(f, flowMetric(f.sales));
    expect([await recorded(), await recorded('bob')]).toEqual([1, 0]);
    const { revision } = (await f.service.read('alice', 'open_orders')).metric;
    await f.service.archive('alice', 'open_orders', { baseRevision: revision! });
    expect(await recorded()).toBe(0);
    // Out of use, it still is for a published dashboard that shows it.
    f.pins.push(await f.id('open_orders'));
    expect(await recorded()).toBe(1);
    // Handed over with the rest, it goes on with the new owner's access, if they have any.
    metricOwnership(f.db).transfer({ from: 'alice', to: 'bob', fromName: 'Alice', toName: 'Bob' });
    expect([await recorded(), await recorded('bob')]).toEqual([0, 1]);
    await f.share(f.sales, false);
    expect(await recorded('bob')).toBe(0);
});

it('covers all that is left with one audit entry, also when the first try to store it failed', async () => {
    const f = await world();
    for (const [i, metric] of ['a', 'b', 'c'].entries()) {
        await published(f, f.level({ metric: `level_${metric}`, dimensions: [], value: { mul: ['open', i + 1] } }));
    }
    vi.spyOn(f.data['repos'].audit, 'recordNow').mockRejectedValueOnce(new Error('disk full'));
    const sampler = f.sampler();
    await sampler.tick();
    f.clock.now += 10 * MINUTE;
    await sampler.tick();
    expect((await f.day()).map(([, value]) => value).sort()).toEqual([1400, 2100, 700]);
    const entries = f.data.auditFor('alice').filter(({ action }) => action === 'scheduled_reads');
    expect(entries.map(({ detail }) => detail)).toEqual([expect.stringContaining('up to 3 figures')]);
});

it('reads nothing when the audit entry can’t be stored, and tries again later', async () => {
    const f = await world();
    await published(f, f.level({ dimensions: [] }));
    const sampler = f.sampler();
    const store = vi.spyOn(f.data['repos'].audit, 'recordNow').mockRejectedValue(new Error('disk full'));
    await sampler.tick();
    expect(f.run).not.toHaveBeenCalled();
    expect(await f.day()).toEqual([['', 'failed']]);
    store.mockRestore();
    f.clock.now += 10 * MINUTE;
    await sampler.tick();
    expect(await f.day()).toEqual([['', 700]]);
});

it('asks the flag, and nothing else, while metrics are off for everybody', () => {
    const asked: string[] = [];
    const get = (tag: { key: string }) => {
        asked.push(tag.key);
        return { anyone: (flag: string) => asked.push(flag) < 0 };
    };
    expect(metricsModule.tick!.run({ services: { get } } as never)).toBeUndefined();
    expect(asked).toEqual(['socio/flags/Flags', 'metrics']);
});

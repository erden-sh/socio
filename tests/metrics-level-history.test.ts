/**
 * What a level was: the sample that stands for a period's end, what is said where
 * there is none, a ratio over it, who may ask, and whether it is still recorded.
 */
import { afterEach, expect, it } from 'vitest';

import { addDays } from '@socio/shared/dataset-query/dates';
import { sampleAtEnd } from '@socio/shared/metrics/samples';

import type { DataReader } from '../src/server/dataspace/contract.js';
import { metricReads } from '../src/server/metrics/agent-read.js';
import { Metrics } from '../src/server/metrics/service.js';

import { flowMetric, metricsWorld, published, publishAsIs, ratioMetric, stored } from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});
const NOW = Date.parse('2026-12-10T12:00:00Z');
const ALICE: DataReader = { kind: 'user', userId: 'alice' };
const between = (from: string, to: string) => ({ between: [from, to] as [string, string] });

async function world() {
    /** Who has metrics. */
    const recording = { on: true };
    const paid = (id: string, amount_cents: number, paid_on: string) => ({ id, amount_cents, kind: 'charge', paid_on });
    const f = await metricsWorld(cleanup, [
        paid('a', 500, '2026-11-20T10:00:00Z'),
        paid('b', 200, '2026-12-02T10:00:00Z'),
    ]);
    const service = new Metrics({
        repo: f.repo,
        samples: f.samples,
        pinnedVersions: async () => f.pinned,
        specs: f.specs,
        records: () => recording.on,
        isAdmin: (id) => f.admins.has(id),
        audit: () => {},
        workspaceTimeZone: () => 'UTC',
        now: () => NOW,
        onDashboard: async (reader, { metric, version }) =>
            reader.userId === 'bob' && f.onBobsDashboard.some((p) => p.metric === metric && p.version === version),
    });
    const { time: _, exclude: _e, ...rest } = flowMetric(f.sales, 'open_orders', { kind: 'balance', dimensions: [] });
    await published(f, { ...rest, measures: [{ name: 'open', op: 'sum', field: 'amount_cents' }], value: 'open' });
    const versionId = await f.service.versionId('alice', { metric: 'open_orders', version: 1 });
    const keep = (
        day: string,
        value: number | 'failed' | 'owner_left',
        of: { datasetId?: string; versionId?: string } = {},
    ) =>
        f.samples.record({
            versionId,
            day,
            split: '',
            datasetId: f.sales,
            takenAt: 1,
            timeZone: 'UTC',
            groups: null,
            ...(typeof value === 'number'
                ? { state: 'taken' as const, figure: { value } }
                : { state: value, figure: null }),
            ...of,
        });
    const ask = (range: ReturnType<typeof between>, bucket?: 'day' | 'month', metric = 'open_orders', who = 'alice') =>
        service.query(who, metric, { range, ...(bucket ? { bucket } : {}) });
    return {
        recording,
        ...f,
        service,
        keep,
        ask,
    };
}

it('stands for a period by its last sampled day, if that is in its last seven', () => {
    const period = { from: '2026-11-01', to: '2026-11-30' };
    const taken = (...days: string[]) => days.map((day) => ({ day, state: 'taken' as const }));
    const note = (samples: Parameters<typeof sampleAtEnd>[0], first?: string) =>
        sampleAtEnd(samples, period, first).note;
    expect(note(taken('2026-11-03', '2026-11-30', '2026-12-01'))).toEqual({ sampledOn: '2026-11-30' });
    expect(note(taken('2026-11-24'))).toEqual({ sampledOn: '2026-11-24' });
    expect(note(taken('2026-11-23'))).toEqual({ notSampled: { last: '2026-11-23' } });
    // A failed last night doesn't blank the month; long before its end, it says why.
    expect(note([...taken('2026-11-29'), { day: '2026-11-30', state: 'failed' }])).toEqual({ sampledOn: '2026-11-29' });
    expect(note([...taken('2026-11-03'), { day: '2026-11-30', state: 'failed' }])).toEqual({
        notSampled: { why: 'failed', last: '2026-11-03' },
    });
    expect(note([], '2026-12-05')).toEqual({ notSampled: { since: '2026-12-05' } });
    // A day needs exactly that day.
    const day = { from: '2026-11-30', to: '2026-11-30' };
    expect(sampleAtEnd(taken('2026-11-29'), day, '2026-11-29')).toEqual({ note: { notSampled: {} } });
});

it('gives a published level’s past from its samples, and today’s from its data', async () => {
    const f = await world();
    await f.keep('2026-10-20', 90);
    await f.keep('2026-11-28', 100);
    await f.keep('2026-11-30', 'failed');
    await f.keep('2026-12-09', 120);
    const november = await f.ask(between('2026-11-01', '2026-11-30'));
    expect(november).toMatchObject({
        value: 100,
        sample: { sampledOn: '2026-11-28' },
        range: { from: '2026-11-01', to: '2026-11-30' },
    });
    expect(november).not.toHaveProperty('asOf');
    expect(await f.ask(between('2026-10-01', '2026-10-31'))).toMatchObject({
        value: null,
        empty: 'not_sampled',
        sample: { notSampled: { last: '2026-10-20' } },
    });
    const months = await f.ask(between('2026-09-01', '2026-12-31'), 'month');
    expect(months).toMatchObject({ value: 700, asOf: '2026-12-10', range: { partial: true } });
    expect(months).not.toHaveProperty('sample');
    expect(months.series).toEqual([
        { from: '2026-09-01', value: null, empty: 'not_sampled', sample: { notSampled: { since: '2026-10-20' } } },
        { from: '2026-10-01', value: null, empty: 'not_sampled', sample: { notSampled: { last: '2026-10-20' } } },
        { from: '2026-11-01', value: 100, sample: { sampledOn: '2026-11-28' } },
        { from: '2026-12-01', value: 700 },
    ]);
    // A month cut short is what it was on the last day asked for, and tomorrow is nothing yet.
    const cut = await f.ask(between('2026-11-15', '2026-11-28'), 'month');
    expect(cut.series).toEqual([{ from: '2026-11-01', value: 100, sample: { sampledOn: '2026-11-28' } }]);
    const days = await f.ask(between('2026-12-09', '2026-12-11'), 'day');
    expect(days.series!.map(({ value, empty }) => empty ?? value)).toEqual([120, 700, 'no_dates']);
});

it('says of a past figure too that the amounts it lacks couldn’t be counted', async () => {
    const f = await world();
    const { time: _, exclude: _e, ...rest } = flowMetric(f.sales, 'open_by_kind', { kind: 'balance', dimensions: [] });
    const kinds = ['charge', 'b', 'c', 'd', 'e', 'f', 'g'];
    const measures = kinds.map((value, i) => ({
        name: `m${i}`,
        op: 'sum',
        field: 'amount_cents',
        where: { field: 'kind', op: 'is', value },
    }));
    await published(f, { ...rest, measures, value: { add: measures.map(({ name }) => name) } });
    const versionId = await f.service.versionId('alice', { metric: 'open_by_kind', version: 1 });
    await f.keep('2026-11-30', 100, { versionId });
    const now = await f.ask(between('2026-12-01', '2026-12-10'), undefined, 'open_by_kind');
    expect(now).toMatchObject({ value: 700, amountsUnchecked: true });
    const november = between('2026-11-01', '2026-11-30');
    expect(await f.ask(november, 'month', 'open_by_kind')).toMatchObject({ value: 100, amountsUnchecked: true });
    // One whose amounts are counted says nothing of it.
    await f.keep('2026-11-30', 100);
    expect(await f.ask(november)).not.toHaveProperty('amountsUnchecked');
    const pin = (metric: string) => ({ metric, version: 1 });
    await published(f, flowMetric(f.sales));
    await stored(f, {
        ...ratioMetric(1, { metric: 'turnover', numerator: pin('gross_sales'), denominator: pin('open_by_kind') }),
        comparedBecause: 'How much of what is open was paid.',
    });
    await publishAsIs(f, 'turnover');
    expect(await f.ask(november, undefined, 'turnover')).toMatchObject({ value: 5, amountsUnchecked: true });
});

it('divides by what the level was at the end of each step, and says the day', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const pin = (metric: string) => ({ metric, version: 1 });
    await stored(f, {
        ...ratioMetric(1, { metric: 'turnover', numerator: pin('gross_sales'), denominator: pin('open_orders') }),
        comparedBecause: 'How much of what is open was paid.',
    });
    await publishAsIs(f, 'turnover');
    await f.keep('2026-11-29', 1_000);
    const { series } = await f.ask(between('2026-10-01', '2026-12-31'), 'month', 'turnover');
    expect(series).toMatchObject([
        { value: null, empty: 'not_sampled', sample: { notSampled: { since: '2026-11-29' } } },
        { value: 0.5, sample: { sampledOn: '2026-11-29' } },
        { value: 200 / 700 },
    ]);
    expect(series![2]).not.toHaveProperty('sample');
});

it('tells nobody a past figure of data they can’t read now, or of another dataset', async () => {
    const f = await world();
    await f.keep('2026-11-30', 100);
    const november = between('2026-11-01', '2026-11-30');
    expect(await f.ask(november, undefined, 'open_orders', 'bob')).toMatchObject({ value: 100 });
    await f.share(f.sales, false);
    await expect(f.ask(november, undefined, 'open_orders', 'bob')).rejects.toMatchObject({ status: 404 });
    f.onBobsDashboard.push({ metric: 'open_orders', version: 1 });
    // A dashboard shows him the metric, never its figures, past ones included.
    await expect(f.ask(november, undefined, 'open_orders', 'bob')).rejects.toMatchObject({
        status: 403,
        code: 'metrics.no_data',
    });
    await f.keep('2026-10-31', 90, { datasetId: f.ledger });
    expect(await f.ask(between('2026-10-01', '2026-10-31'))).toMatchObject({ value: null, empty: 'not_sampled' });
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } }, 1);
    await expect(f.ask(november)).rejects.toMatchObject({ code: 'metrics.unit_changed' });
});

it('tells its owner and admins since when a level is recorded, and since when and why it isn’t', async () => {
    const f = await world();
    const recording = async (who = 'alice') => (await f.service.read(who, 'open_orders')).metric.recording;
    expect(await recording()).toEqual({});
    await f.keep('2026-12-07', 'failed');
    expect(await recording()).toEqual({ stopped: { since: '2026-12-07', why: 'failed' } });
    await f.keep('2026-12-08', 100);
    expect(await recording()).toEqual({ since: '2026-12-08', stopped: { since: '2026-12-09' } });
    await f.keep('2026-12-09', 'owner_left');
    expect(await recording()).toEqual({ since: '2026-12-08', stopped: { since: '2026-12-09', why: 'owner_left' } });
    // Bob reads the metric, and isn't told until he is an admin.
    expect(await recording('bob')).toBeUndefined();
    f.admins.add('bob');
    expect(await recording('bob')).toMatchObject({ stopped: { why: 'owner_left' } });
    // Tonight isn't over: last night is what counts.
    await f.keep('2026-12-10', 100);
    expect(await recording()).toEqual({ since: '2026-12-08' });
});

it('says on a dashboard which levels stopped, but not of one night that went wrong, nor of a version left behind', async () => {
    const f = await world();
    const versionId = await f.service.versionId('alice', { metric: 'open_orders', version: 1 });
    const of = { metric: 'open_orders', version: 1, versionId, ownerUserId: 'alice', published: true };
    const told = (who = 'alice') => f.service.unrecorded(who, [of, of]);
    const stopped = (since: string, why?: string) => [
        { metric: 'open_orders', label: 'Gross sales', since, ...(why ? { why } : {}) },
    ];
    expect(await told()).toEqual([]);
    await f.keep('2026-12-08', 100);
    expect(await told()).toEqual([]);
    await f.keep('2026-12-09', 'failed');
    expect(await told()).toEqual([]);
    // It doesn't pass by itself.
    await f.keep('2026-12-09', 'owner_left');
    expect(await told()).toEqual(stopped('2026-12-09', 'owner_left'));
    expect(await told('bob')).toEqual([]);
    f.admins.add('bob');
    expect(await told('bob')).toEqual(stopped('2026-12-09', 'owner_left'));
    // Out of use, it is only recorded for the published dashboards that show it.
    const { revision } = (await f.service.read('alice', 'open_orders')).metric;
    await f.service.archive('alice', 'open_orders', { baseRevision: revision! });
    expect(await told()).toEqual([]);
    f.pinned.push(versionId);
    expect(await told()).toEqual(stopped('2026-12-09', 'owner_left'));
});

it('says it of an archived level that a ratio in use keeps recorded, and names a metric once', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const numerator = { metric: 'open_orders', version: 1 };
    await published(f, ratioMetric(1, { metric: 'open_rate', numerator }));
    const versions = [1, 2].map((version) => ({
        metric: 'open_orders',
        version,
        ownerUserId: 'alice',
        published: true,
    }));
    const { metric } = await f.service.read('alice', 'open_orders');
    const { definition } = (await f.repo.get('open_orders'))!.versions[0]! as { definition: Record<string, unknown> };
    const [measure] = definition.measures as Array<Record<string, unknown>>;
    await f.service.save('alice', 'open_orders', {
        version: 1,
        baseRevision: metric.revision!,
        definition: { ...definition, measures: [{ ...measure, where: { field: 'kind', op: 'is', value: 'charge' } }] },
    });
    await publishAsIs(f, 'open_orders');
    const of = await Promise.all(
        versions.map(async (v) => ({ ...v, versionId: await f.service.versionId('alice', v) })),
    );
    await f.keep('2026-12-07', 'owner_left');
    await f.keep('2026-12-08', 'owner_left', { versionId: of[1]!.versionId });
    const first = [{ metric: 'open_orders', label: 'Gross sales', since: '2026-12-07', why: 'owner_left' }];
    expect(await f.service.unrecorded('alice', of.toReversed())).toEqual(first);
    const { revision } = (await f.service.read('alice', 'open_orders')).metric;
    await f.service.archive('alice', 'open_orders', { baseRevision: revision! });
    // The app's own says the same, with the dashboards' own list of what they use.
    expect(await f.uses.unrecorded('alice', of)).toMatchObject([{ metric: 'open_orders', why: 'owner_left' }]);
    // Its second version isn't recorded any more, by anyone's choice.
    expect(await f.service.unrecorded('alice', [of[1]!])).toEqual([]);
    expect(await f.service.unrecorded('alice', of)).toEqual(first);
});

it('says two nights that went wrong', async () => {
    const f = await world();
    const versionId = await f.service.versionId('alice', { metric: 'open_orders', version: 1 });
    await f.keep('2026-12-08', 'failed');
    await f.keep('2026-12-09', 'failed');
    const of = { metric: 'open_orders', version: 1, versionId, ownerUserId: 'alice', published: true };
    expect(await f.service.unrecorded('alice', [of])).toMatchObject([{ since: '2026-12-08', why: 'failed' }]);
});

it('gives an agent the day, or the reason in words', async () => {
    const f = await world();
    await f.keep('2026-11-29', 100);
    await f.keep('2026-10-05', 90);
    await f.keep('2026-10-31', 'owner_left');
    const { query, read } = metricReads(f.service);
    const ask = (range: string, by?: 'month') =>
        query(ALICE, { metric: 'open_orders', range, ...(by ? { by } : {}) }) as Promise<Record<string, unknown>>;
    expect(await ask('2026-11-01..2026-11-30')).toMatchObject({ value: 1, recordedOn: '2026-11-29' });
    expect(await ask('2026-10-01..2026-10-31')).toMatchObject({
        value: null,
        noValue: expect.stringContaining('wasn’t recorded'),
        whyNotRecorded: 'Its owner had left.',
        lastRecordedOn: '2026-10-05',
    });
    expect(await ask('2026-10-01..2026-11-30', 'month')).toMatchObject({
        recordedInSteps: { '2026-10-01': { lastRecordedOn: '2026-10-05' }, '2026-11-01': { recordedOn: '2026-11-29' } },
    });
    expect(await read(ALICE, { metric: 'open_orders' })).toMatchObject({
        recording: { since: addDays('2026-10-04', 1), stopped: { since: '2026-11-30' } },
    });
});

it('says before its first night whether a level is recorded from now on, by what the nightly recording goes by', async () => {
    const f = await world();
    const versionId = await f.service.versionId('alice', { metric: 'open_orders', version: 1 });
    const use = { metric: 'open_orders', version: 1, versionId };
    const [from, to] = between('2026-11-01', '2026-11-30').between;
    const untried = async (of = use) =>
        (await f.service.kept('alice', { use: of, range: { from, to }, splits: [] }))?.whole.untried;
    expect(await untried()).toBe('starts');
    // An agent hears it in words.
    const { query } = metricReads(f.service);
    expect(await query(ALICE, { metric: 'open_orders', range: '2026-11-01..2026-11-30' })).toMatchObject({
        value: null,
        whyNotRecorded: 'It is recorded each night from now on. Earlier dates stay empty.',
    });
    // Nobody has metrics any more, or its owner has left: it isn't, and nothing is promised.
    f.recording.on = false;
    expect(await untried()).toBeUndefined();
    f.recording.on = true;
    f.left.add('alice');
    expect(await untried()).toBeUndefined();
    f.left.clear();

    const { metric } = await f.service.read('alice', 'open_orders');
    const { definition } = (await f.repo.get('open_orders'))!.versions[0]! as { definition: Record<string, unknown> };
    const [measure] = definition.measures as Array<Record<string, unknown>>;
    await f.service.save('alice', 'open_orders', {
        version: 1,
        baseRevision: metric.revision!,
        definition: { ...definition, measures: [{ ...measure, where: { field: 'kind', op: 'is', value: 'charge' } }] },
    });
    const second = { ...use, version: 2, versionId: await f.service.versionId('alice', { ...use, version: 2 }) };
    expect([await untried(), await untried(second)]).toEqual(['starts', 'draft']);
    await publishAsIs(f, 'open_orders');
    expect([await untried(), await untried(second)]).toEqual(['old_version', 'starts']);
    // A published dashboard uses the first: that one goes on as well.
    f.pinned.push(versionId);
    expect(await untried()).toBe('starts');
    // Once a night was tried, what came of it is said instead.
    await f.keep('2026-12-09', 'failed');
    expect(await untried()).toBeUndefined();
});

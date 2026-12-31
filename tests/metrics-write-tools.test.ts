/**
 * `try_metric` and `define_metric`: an agent can write a metric that looks
 * right and isn't, so both show real figures and what is left out, and what is
 * saved is a draft that says only its person can publish it.
 */
import { afterEach, expect, it, vi } from 'vitest';

import blocks from '@socio/i18n/locales/en-US/blocks.json' with { type: 'json' };
import { METRIC_FORMAT, METRIC_UNTRUSTED } from '@socio/shared/metrics/agent-tools';
import { checkMetricDefinition, MONEY_BASES } from '@socio/shared/metrics/definition';

import type { DataWriter } from '../src/server/dataspace/contract.js';
import { metricReads } from '../src/server/metrics/agent-read.js';
import { metricWrites } from '../src/server/metrics/agent-write.js';
import { MetricError } from '../src/server/metrics/service.js';

import { flowMetric, make, metricsWorld, published, ratioMetric, refundsMetric } from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const NOVEMBER = '2025-11-01..2025-11-30';
const today = new Date().toISOString().slice(0, 10);
const row = (id: string, kind: string, amount_cents: number, day: string, extra: Record<string, unknown> = {}) => ({
    id,
    kind,
    amount_cents,
    paid_on: `${day}T00:00:00Z`,
    region: 'north',
    is_test: false,
    ...extra,
});
// oxlint-disable-next-line typescript/no-explicit-any -- a tool's JSON answer, read field by field
type Answer = Record<string, any>;

async function world() {
    const f = await metricsWorld(cleanup, [
        row('p1', 'charge', 100_000, '2025-11-01', { region: 'x'.repeat(300), raw: 50 }),
        row('p2', 'charge', 50_050, '2025-11-02'),
        row('p3', 'refund', 25_000, '2025-11-03'),
        row('p4', 'charge', 999_900, '2025-11-02', { is_test: true }),
        row('p5', 'charge', 700, today),
    ]);
    const tools = metricWrites(f.service);
    const tried = async (definition?: object, input = {}, who: DataWriter = f.agent): Promise<Answer> =>
        tools.try(who, { ...(definition ? { definition: definition as Answer } : {}), ...input });
    const define = async (definition: object, input = {}, who: DataWriter = f.agent): Promise<Answer> =>
        tools.define(who, { definition: definition as Answer, ...input });
    const read = async (userId: string, metric: string): Promise<Answer> =>
        metricReads(f.service).read({ kind: 'user', userId, agent: true }, { metric });
    return { ...f, tried, define, read };
}
const net = (dataset: string, extra = {}) =>
    flowMetric(dataset, 'net_sales', {
        label: 'Net sales',
        meaning: 'Payments minus refunds.',
        measures: [flowMetric(dataset).measures[0], refundsMetric(dataset).measures[0]],
        value: { sub: ['charges', 'refunded'] },
        ...extra,
    });

it('gives the format when there is no definition, with examples that pass', async () => {
    const f = await world();
    expect(await f.tried()).toEqual({ format: METRIC_FORMAT, untrusted: METRIC_UNTRUSTED });
    const { flow, ratio } = METRIC_FORMAT;
    expect(checkMetricDefinition({ schema: 1, ...flow }).problems).toEqual([]);
    const pinned = {
        numerator: { ...ratio.numerator, version: 1 },
        denominator: { ...ratio.denominator, version: 1 },
    };
    expect(checkMetricDefinition({ schema: 1, ...ratio, ...pinned }).problems).toEqual([]);
    // A person is asked about each kind of money, and about the date, in words they know.
    const rules = METRIC_FORMAT.rules.join('\n');
    for (const basis of MONEY_BASES) {
        // The same as they read beside a figure of it: "Collected: what was actually paid, …".
        const said = blocks.meaning.kind[basis].replace(/^[^:]+: (.*)\.$/, '$1');
        expect(rules).toContain(`${basis} (${said})`);
    }
    expect(rules).toContain('If the table has several and the person didn’t say which, ask');
    expect(rules).toContain('which way is good. Without it, a change has no color. Ask if it isn’t plain');
    expect(checkMetricDefinition({ schema: 1, ...flow, better: 'none' }).problems).toEqual([]);
});

it('shows a try’s figure, its parts, some rows, and what the exclusions change, and saves nothing', async () => {
    const f = await world();
    const { schema: _, ...definition } = net(f.sales);
    const answer = await f.tried(definition, { range: NOVEMBER });
    expect(answer).toEqual({
        value: 1_250.5,
        unit: 'USD',
        shown: '$1,250.50',
        from: '2025-11-01',
        to: '2025-11-30',
        timeZone: 'UTC',
        parts: { charges: '$1,500.50', refunded: '$250.00' },
        leavesOut: ['Test orders'],
        ifNothingWereLeftOut: '$11,249.50',
        rows: [
            expect.objectContaining({ amount_cents: '$250.00', kind: 'refund' }),
            expect.objectContaining({ amount_cents: '$500.50', kind: 'charge' }),
            expect.objectContaining({ amount_cents: '$1,000.00', region: `${'x'.repeat(80)}…` }),
        ],
        saved: expect.stringMatching(/^Nothing is saved/),
        untrusted: METRIC_UNTRUSTED,
    });
    // Only the columns it reads.
    expect(Object.keys(answer.rows[0]).sort()).toEqual(['amount_cents', 'is_test', 'kind', 'paid_on', 'region']);
    expect((await f.service.list('alice')).metrics).toEqual([]);
});

it('says with the figure when a definition can’t be saved as it is', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    const same = await f.tried(flowMetric(f.sales, 'my_sales'));
    expect(same).toMatchObject({ value: 7, defaultRange: true, wontSave: [{ message: /same as "gross_sales"/ }] });
    // Someone else's name is taken, and nothing says whose or what it is.
    await make(f, flowMetric(f.ledger, 'secret_sales', { label: 'Secret' }));
    const taken = await f.tried(
        net(f.sales, { metric: 'secret_sales' }),
        {},
        {
            kind: 'user',
            userId: 'bob',
            agent: { grantId: 'grant-2' },
        },
    );
    expect(taken.wontSave).toEqual([{ path: '$.metric', message: 'This name can’t be used: choose another.' }]);
    expect(JSON.stringify(taken)).not.toContain('Secret');
});

it('lists what is wrong by its place, and who settles what an agent can’t', async () => {
    const f = await world();
    const wrong = await f.tried(net(f.sales, { basis: undefined, value: { sub: ['charges', 'nothing'] } }));
    expect(wrong).toMatchObject({
        outcome: 'error',
        code: 'metrics.invalid',
        problems: [{ path: '$.value.sub[1]', message: expect.stringContaining('nothing') }],
        help: 'Call try_metric without a definition for the format.',
    });
    expect(wrong).not.toHaveProperty('value');
    const raw = net(f.sales, { measures: [{ name: 'charges', op: 'sum', field: 'raw' }], value: 'charges' });
    for (const answer of [await f.tried(raw), await f.define(raw)]) {
        expect(answer.problems[0].message).toContain('Say what "raw" holds');
        expect(answer.hint).toMatch(/Ask the person what it is; don’t guess it\. Then ask for it with propose_unit/);
    }
    const many = Array.from({ length: 10 }, (_, i) => ({ name: `m${i}`, op: 'median', field: 'raw' }));
    const lots = await f.tried(net(f.sales, { measures: many, nonsense: 1, basis: 'cash' }));
    expect(lots.problems).toHaveLength(10);
    expect(lots.moreProblems).toBeGreaterThan(0);
    expect(await f.tried(net(f.sales), { range: 'lately' })).toMatchObject({ code: 'metrics.bad_request' });
});

it('saves a draft for the person alone, with its figure, and says who publishes it', async () => {
    const f = await world();
    const saved = await f.define(net(f.sales, { time: { field: 'paid_on' } }), {}, f.socio);
    expect(saved).toMatchObject({
        metric: 'net_sales',
        version: 1,
        revision: 1,
        status: 'draft',
        meaning: 'Payments minus refunds.',
        basis: 'collected',
        datedBy: 'paid_on',
        leavesOut: ['Test orders'],
        shown: '$7.00',
        defaultRange: true,
        partial: true,
        ifNothingWereLeftOut: '$7.00',
        note: expect.stringMatching(
            /only they can publish it, on the metric’s own page or with a dashboard.*by which date.*ask whether that is right/,
        ),
    });
    expect(await f.read('alice', 'net_sales')).toMatchObject({ status: 'draft' });
    expect(await f.read('bob', 'net_sales')).toMatchObject({ outcome: 'not_found' });
});

it('changes the person’s metric only from what the agent read, and only as a draft', async () => {
    const f = await world();
    await published(f, net(f.sales));
    const again = await f.define(net(f.sales, { exclude: undefined }));
    expect(again).toMatchObject({ outcome: 'conflict', message: expect.stringContaining('already has “net_sales”') });
    expect(await f.define(net(f.sales), { version: 1 })).toMatchObject({ code: 'metrics.bad_request' });
    const { revision } = await f.read('alice', 'net_sales');
    const words = await f.define(net(f.sales, { label: 'Sales' }), { version: 1, baseRevision: revision });
    expect(words).toMatchObject({ outcome: 'error', code: 'metrics.drafts_only' });
    // A try of the change first: the metric's own name isn't in its way, published or as a draft.
    const change = net(f.sales, { exclude: undefined });
    expect(await f.tried(change)).toMatchObject({ value: 7 });
    expect(await f.tried(change)).not.toHaveProperty('wontSave');
    const next = await f.define(net(f.sales, { exclude: undefined }), { version: 1, baseRevision: revision });
    expect(next).toMatchObject({ version: 2, status: 'draft' });
    expect(next).not.toHaveProperty('leavesOut');
    expect(next).not.toHaveProperty('ifNothingWereLeftOut');
    expect(await f.tried(net(f.sales, { exclude: undefined, label: 'Sales' }))).not.toHaveProperty('wontSave');
    const stale = await f.define(net(f.sales), { version: 2, baseRevision: revision });
    expect(stale).toMatchObject({ outcome: 'conflict', code: 'metrics.conflict' });
    expect(stale).not.toHaveProperty('current');
    expect(await f.read('bob', 'net_sales')).toMatchObject({ version: 1, status: 'published' });
});

it('takes the current version of a ratio’s parts, and sends a replaced part to the person', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    await make(f, refundsMetric(f.sales), f.agent);
    const { schema: _, ...rate } = ratioMetric();
    const ratio = { ...rate, numerator: { metric: 'refunds' }, denominator: { metric: 'gross_sales' } };
    const saved = await f.define(ratio);
    expect(saved).toMatchObject({ version: 1, unit: 'percent', status: 'draft' });
    expect(saved).not.toHaveProperty('datedBy');
    // What a ratio leaves out is what its parts do.
    expect(saved.parts).toEqual({
        'refunds v1': { shown: null, leavesOut: ['Test orders'] },
        'gross_sales v1': { shown: '$7.00', leavesOut: ['Test orders'] },
    });
    const tried = await f.tried(ratio, { range: NOVEMBER });
    expect(tried).toMatchObject({
        shown: '16.7%',
        parts: {
            'refunds v1': { shown: '$250.00', leavesOut: ['Test orders'] },
            'gross_sales v1': { shown: '$1,500.50', leavesOut: ['Test orders'] },
        },
    });
    expect(tried).not.toHaveProperty('rows');

    // Something else has the part's name and number now.
    const { revision } = (await f.service.read('alice', 'refunds')).metric;
    await f.service.discard('alice', 'refunds', { version: 1, baseRevision: revision! });
    await make(f, refundsMetric(f.sales));
    const change = { version: 1, baseRevision: saved.revision };
    const refused = await f.define({ ...ratio, label: 'Refunded share' }, change);
    expect(refused).toMatchObject({
        outcome: 'error',
        problems: [{ path: '$.numerator' }],
        hint: expect.stringMatching(/“refunds” isn’t the metric.*Ask the person to save the ratio themselves/),
    });
    const missing = await f.tried({ ...ratio, numerator: { metric: 'never_was' } });
    expect(missing.problems).toHaveLength(1);
    expect(missing).not.toHaveProperty('hint');
});

it('tells a check that wasn’t made, or a part that couldn’t be read, from a problem of the definition', async () => {
    const f = await world();
    const limit = new MetricError('Too many metric checks.', 429, 'metrics.check_limit');
    const validate = vi.spyOn(f.service, 'validate').mockRejectedValue(limit);
    const tried = await f.tried(net(f.sales));
    expect(tried).toMatchObject({ value: 7, notChecked: expect.stringContaining('Too many metric checks') });
    expect(tried).not.toHaveProperty('wontSave');
    validate.mockRestore();
    await published(f, flowMetric(f.sales));
    await published(f, refundsMetric(f.sales));
    vi.spyOn(f.service, 'read').mockRejectedValue(new Error('the database is busy'));
    const { schema: _, ...rate } = ratioMetric();
    const ratio = { ...rate, numerator: { metric: 'refunds' }, denominator: { metric: 'gross_sales' } };
    await expect(f.define(ratio)).rejects.toThrow('the database is busy');
    vi.restoreAllMocks();
    expect(await f.read('alice', 'refund_rate')).toMatchObject({ outcome: 'not_found' });
});

it('writes each part in its own unit, as its column is declared now', async () => {
    const f = await world();
    await f.declare(f.sales, 'raw', { kind: 'number', settings: {} });
    const gross = flowMetric(f.sales);
    const units = { name: 'units', op: 'sum', field: 'raw' };
    // A plain number beside money: 50 of them, never $0.50. One that the value doesn't use is a part too.
    const mixed = { ...gross, measures: [...gross.measures, units] };
    expect((await f.define(mixed)).parts).toEqual({ charges: '$7.00', units: null });
    expect((await f.tried(mixed, { range: NOVEMBER })).parts).toEqual({ charges: '$1,500.50', units: '50' });

    // One measure that the value changes is worth saying; one that is the value isn't.
    const commission = { ...gross, metric: 'commission', value: { mul: ['charges', 0.1] } };
    expect(await f.tried(commission, { range: NOVEMBER })).toMatchObject({
        shown: '$150.05',
        parts: { charges: '$1,500.50' },
    });
    expect(await f.tried({ ...gross, metric: 'plain' }, { range: NOVEMBER })).not.toHaveProperty('parts');

    // A draft's column that now holds dollars, not cents: the part is counted, and written, as dollars.
    await make(f, refundsMetric(f.sales));
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'USD' } }, 1);
    const { schema: _, ...rate } = ratioMetric();
    const ratio = { ...rate, numerator: { metric: 'refunds' }, denominator: { metric: 'gross_sales' } };
    const tried = await f.tried(ratio, { range: NOVEMBER });
    expect(tried.parts, JSON.stringify(tried)).toMatchObject({
        'refunds v1': { shown: '$25,000.00' },
        'gross_sales v1': { shown: '$150,050.00' },
    });
});

it('says that there is nothing to count, never zero, when the service has no figure', async () => {
    const f = await world();
    const nothing = { value: null, noValue: expect.stringMatching(/nothing to count.*not zero/) };
    // A year with no rows, then a ratio with nothing below it.
    const none = await f.tried(net(f.sales), { range: '2020-01-01..2020-12-31' });
    expect(none).toMatchObject({ ...nothing, parts: { charges: null, refunded: null }, ifNothingWereLeftOut: null });
    await make(f, flowMetric(f.sales));
    await make(f, refundsMetric(f.sales));
    const { schema: _, ...rate } = ratioMetric();
    const ratio = { ...rate, numerator: { metric: 'refunds' }, denominator: { metric: 'gross_sales' } };
    const ratioNone = await f.tried(ratio, { range: '2020-01-01..2020-12-31' });
    expect(ratioNone).toMatchObject(nothing);
    const run = f.service.try.bind(f.service);
    vi.spyOn(f.service, 'try').mockImplementation(async (...args) => ({
        ...(await run(...args)),
        value: null,
        empty: 'no_rows',
    }));
    const saved = await f.define(net(f.sales));
    expect(saved).toMatchObject({ status: 'draft', ...nothing });
    for (const answer of [none, ratioNone, saved]) {
        expect(answer).not.toHaveProperty('shown');
    }
});

it('answers that a draft is saved when a lookup fails after it', async () => {
    const f = await world();
    await published(f, flowMetric(f.sales));
    await published(f, refundsMetric(f.sales));
    const { schema: _, ...rate } = ratioMetric();
    const ratio = { ...rate, numerator: { metric: 'refunds' }, denominator: { metric: 'gross_sales' } };
    const create = f.service.create.bind(f.service);
    vi.spyOn(f.service, 'create').mockImplementation(async (...args) => {
        const saved = await create(...args);
        vi.spyOn(f.service, 'read').mockRejectedValue(new Error('the database is busy'));
        return saved;
    });
    // What it leaves out comes with the figure: nothing is looked up once it is saved.
    expect(await f.define(ratio)).toMatchObject({
        version: 1,
        revision: 1,
        status: 'draft',
        parts: { 'gross_sales v1': { leavesOut: ['Test orders'] } },
    });
});

it('keeps a draft whose figure can’t be worked out, and says so', async () => {
    const f = await world();
    vi.spyOn(f.service, 'try').mockRejectedValue(new Error('the engine stopped'));
    const saved = await f.define(net(f.sales));
    expect(saved).toMatchObject({ status: 'draft', figure: expect.stringMatching(/^Not worked out/) });
    expect(saved).not.toHaveProperty('value');
    expect(await f.read('alice', 'net_sales')).toMatchObject({ status: 'draft' });
});

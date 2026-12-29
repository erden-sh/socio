/**
 * Defining a metric: every problem of a definition at once, ratios, a formula
 * defined twice, what agents make, and that no refusal says a word about a
 * metric the person can't see. Who reads one is tests/metrics-read.test.ts's.
 */
import { afterEach, expect, it } from 'vitest';

import { METRIC_API_LIMITS } from '@socio/shared/metrics/api';

import {
    flowMetric as flow,
    make,
    metricsWorld,
    problems,
    publishAsIs,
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
const fixture = () => metricsWorld(cleanup);

it('makes a draft at version 1, of the person who made it', async () => {
    const f = await fixture();
    expect(await make(f, flow(f.sales))).toMatchObject({
        metric: 'gross_sales',
        version: 1,
        status: 'draft',
        revision: 1,
        ownerUserId: 'alice',
        canEdit: true,
        unit: { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true },
    });
    expect((await f.repo.get('gross_sales'))!.createdFor).toBeNull();
});

it('says the same of a dataset they can’t read and of one that isn’t there', async () => {
    const f = await fixture();
    const hidden = await f.service.validate('bob', flow(f.ledger));
    expect(hidden.problems).toMatchObject([{ path: '$.source', code: 'source_unreadable' }]);
    expect(await f.service.validate('bob', flow('ds_none'))).toEqual(hidden);
});

it('checks a ratio’s parts as its author sees them', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    // Bob can't tell Alice's drafts from metrics that don't exist.
    const bobs = await f.service.validate('bob', rate());
    expect(bobs.problems.map((p) => `${p.path} ${p.code}`)).toEqual([
        '$.numerator no_metric',
        '$.denominator no_metric',
    ]);
    expect(await f.service.validate('alice', rate())).toEqual({ ok: true, problems: [], unit: { unit: 'percent' } });
    await make(f, rate());
    const nested = { ...rate(), metric: 'rate_of_rate', numerator: { metric: 'refund_rate', version: 1 } };
    expect(await problems(make(f, nested))).toEqual(['$.numerator ratio_of_ratio']);
});

it('refuses a second metric with the same formula, naming only one the person sees', async () => {
    const f = await fixture();
    // The same figure under other names, wording and order.
    const twin = flow(f.sales, 'money_in', {
        label: 'Money in',
        basis: 'billed',
        measures: [{ ...flow(f.sales).measures[0], name: 'received' }],
        value: 'received',
        dimensions: [],
    });
    await make(f, flow(f.sales));
    expect(await problems(make(f, twin))).toEqual(['$ same_formula']);
    // Bob isn't told of Alice's draft, only of what he can read.
    expect((await f.service.validate('bob', twin)).ok).toBe(true);
    await publishAsIs(f, 'gross_sales');
    expect((await f.service.validate('bob', twin)).problems).toMatchObject([
        { code: 'same_formula', params: { name: 'gross_sales' } },
    ]);
});

it('saves one of two metrics with the same formula made at the same moment', async () => {
    const f = await fixture();
    const twins = ['gross_sales', 'money_in', 'takings'].map((name) => flow(f.sales, name));
    const done = await Promise.allSettled(twins.map((twin) => make(f, twin)));
    expect(done.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
    for (const one of done) {
        if (one.status === 'rejected') {
            expect(one.reason).toMatchObject({
                code: 'metrics.invalid',
                extra: { problems: [{ code: 'same_formula' }] },
            });
        }
    }
});

it('checks a ratio again when a part changes between its check and its save', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    await make(f, refunds(f.sales));
    /** Once, just before the store takes a new metric. */
    const justBefore = (change: () => Promise<unknown>) => {
        const insert = f.repo.insert.bind(f.repo);
        f.repo.insert = async (...args) => {
            f.repo.insert = insert;
            await change();
            return insert(...args);
        };
    };
    justBefore(() => f.repo.archive('refunds', true, 'alice', 2, 1));
    expect(await problems(make(f, rate()))).toEqual(['$.numerator part_archived']);
    expect(await f.repo.get('refund_rate')).toBeUndefined();
    // A change that leaves the part fit is no reason to refuse.
    await f.repo.archive('refunds', false, 'alice', 3, 2);
    justBefore(async () => {
        const { revision, versions } = (await f.repo.get('refunds'))!;
        await f.repo.save('refunds', 1, { ...versions[0]!, savedAt: 4 }, revision);
    });
    expect(await make(f, rate())).toMatchObject({ metric: 'refund_rate', unit: { unit: 'percent' } });
});

it('refuses a taken name in the same words, whether or not the person sees who has it', async () => {
    const f = await fixture();
    await make(f, flow(f.sales));
    const draft = await f.service.validate('bob', { ...refunds(f.sales), metric: 'Gross_Sales' });
    expect(draft.problems).toEqual([
        { path: '$.metric', code: 'name_taken', message: 'This name can’t be used: choose another.' },
    ]);
    await publishAsIs(f, 'gross_sales');
    expect(await f.service.validate('bob', { ...refunds(f.sales), metric: 'gross_sales' })).toEqual(draft);
    // Its owner checks a change of it.
    expect((await f.service.validate('alice', flow(f.sales))).ok).toBe(true);
});

it('makes what agents and socios write a draft for the person, within their reach and up to a limit', async () => {
    const f = await fixture();
    const made = await f.service.create(f.agent, { definition: flow(f.sales) });
    expect(made.metric).toMatchObject({ ownerUserId: 'alice', status: 'draft' });
    expect(made.versions[0]).toMatchObject({ savedBy: 'alice', via: { kind: 'agent', id: 'grant-1' } });
    // A socio writes only over the datasets it reaches; its person reads both.
    expect(await problems(f.service.create(f.socio, { definition: refunds(f.ledger) }))).toEqual([
        '$.source source_unreadable',
    ]);
    for (let i = 0; i < METRIC_API_LIMITS.agentDrafts; i++) {
        const save = {
            definition: {},
            formula: `f${i}`,
            unit: { unit: 'count' as const },
            savedBy: 'alice',
            savedAt: 1,
            savedVia: 'agent:grant-1',
        };
        await f.repo.insert({ name: `m${i}`, ownerUserId: 'alice', createdFor: 'alice' }, save);
    }
    await expect(make(f, refunds(f.sales), f.agent)).rejects.toMatchObject({
        status: 429,
        code: 'metrics.draft_limit',
    });
    await make(f, refunds(f.sales));
});

it('builds no ratio on a part the person sees only on a dashboard', async () => {
    const f = await fixture();
    await published(f, flow(f.ledger));
    f.onBobsDashboard.push({ metric: 'gross_sales', version: 1 });
    expect((await f.service.read('bob', 'gross_sales')).metric.version).toBe(1);
    const over = await f.service.validate('bob', rate());
    expect(over.problems.map((p) => p.code)).toEqual(['no_metric', 'no_metric']);
});

it('builds no ratio on a part whose columns no longer mean what it was published in', async () => {
    const f = await fixture();
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    expect((await f.service.validate('alice', rate())).ok).toBe(true);
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'USD' } }, 1);
    const { problems: found } = await f.service.validate('alice', rate());
    expect(found.map((p) => `${p.path} ${p.code}`)).toEqual(['$.numerator part_unfit', '$.denominator part_unfit']);
});

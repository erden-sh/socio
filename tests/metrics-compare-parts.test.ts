/**
 * A ratio beside itself over the newer versions of its parts: figures for this
 * month, last month and the last 12, for its owner alone, and of one moment.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { DataError } from '@socio/foundation/dataspace/data-error';
import type { PartsComparison } from '@socio/shared/metrics/compare-parts';

import { metricOwnership } from '../src/server/metrics/infra/sqlite/ownership.js';

import {
    flowMetric as flow,
    metricsWorld,
    NOT_FOUND,
    publishAsIs,
    published,
    ratioMetric as rate,
    refundsMetric as refunds,
    stored,
    type MetricsWorld,
} from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2025, 11, 15, 12) });
});
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
    vi.useRealTimers();
});

const row = (id: string, kind: string, amount_cents: number, region: string, paid_on: string) => ({
    ...{ id, kind, amount_cents, tax_cents: amount_cents, region, paid_on, is_test: false },
});
const ROWS = [
    row('1', 'charge', 1_000, 'north', '2025-11-03'),
    row('2', 'charge', 500, 'south', '2025-11-04'),
    row('3', 'refund', 150, 'north', '2025-11-05'),
    row('4', 'charge', 400, 'north', '2025-12-02'),
    row('5', 'refund', 40, 'south', '2025-12-03'),
];
const SOUTH = { exclude: [{ label: 'South', when: { field: 'region', op: 'is', value: 'south' } }] };

async function world(owner = 'alice') {
    const f = await metricsWorld(cleanup, ROWS);
    await published(f, flow(f.sales));
    await published(f, refunds(f.sales));
    await stored(f, rate(), owner);
    await publishAsIs(f, 'refund_rate');
    return f;
}
async function next(f: MetricsWorld, definition: Record<string, unknown>) {
    const name = String(definition.metric);
    const { revision, versions } = (await f.repo.get(name))!;
    const { version } = versions[0]!;
    await f.service.save('alice', name, { version, baseRevision: revision, definition });
    await f.service.publish('alice', name, { version: version + 1, baseRevision: revision + 1 });
}
const compare = async (f: MetricsWorld, who = 'alice') => (await f.service.compareParts(who, 'refund_rate')).comparison;
const values = (comparison: PartsComparison | null) =>
    comparison!.ways.map(({ take, figures }) => [
        take.join(' + '),
        figures?.map((one) => ('failed' in one ? 'failed' : one.value === null ? one.empty : +one.value.toFixed(4))),
    ]);
/** Does this once the figures are in, each time or so many times. A comparison of one newer part reads nine. */
const afterReads = (f: MetricsWorld, act: () => unknown, times = Infinity, reads = 9) => {
    const { run } = f.specs;
    let n = 0;
    return vi.spyOn(f.specs, 'run').mockImplementation(async (...asked) => {
        const answer = await run(...asked);
        if (++n % reads === 0 && n / reads <= times) {
            await act();
        }
        return answer;
    });
};

it('works out the ratio as it is, with each newer part, and with both, reading nothing twice', async () => {
    const f = await world();
    expect(await compare(f)).toBeNull();
    await next(f, flow(f.sales, 'gross_sales', SOUTH));
    expect(values(await compare(f))).toEqual([
        ['', [0.1, 0.1, 0.1]],
        ['gross_sales', [0.1, 0.15, 0.1357]],
    ]);
    await next(f, { ...refunds(f.sales), ...SOUTH });
    const run = vi.spyOn(f.specs, 'run');
    const both = await compare(f);
    expect(run).toHaveBeenCalledTimes(12);
    expect(values(both)).toEqual([
        ['', [0.1, 0.1, 0.1]],
        ['refunds', [0, 0.1, 0.0789]],
        ['gross_sales', [0.1, 0.15, 0.1357]],
        ['refunds + gross_sales', [0, 0.15, 0.1071]],
    ]);
    expect(both).toMatchObject({
        ...{ metric: 'refund_rate', label: 'Refund rate', version: 1 },
        parts: [
            { metric: 'refunds', version: 1, newer: 2 },
            {
                ...{ metric: 'gross_sales', version: 1, newer: 2, label: 'Gross sales' },
                changes: [{ what: 'leaves_out', added: ['South'], removed: ['Test orders'], changed: [] }],
            },
        ],
        periods: [
            { period: 'this_month', from: '2025-12-01', to: '2025-12-15' },
            { period: 'previous_month', from: '2025-11-01', to: '2025-11-30' },
            { period: 'trailing_12_months', from: '2025-01-01', to: '2025-12-15' },
        ],
    });
    expect(both!.ways.map(({ unit, problems }) => [unit, problems])).toEqual(
        Array.from({ length: 4 }, () => [{ unit: 'percent' }, []]),
    );
    expect(both).not.toHaveProperty('unsteady');
    // Nothing of it is saved.
    expect((await f.repo.get('refund_rate'))!.versions).toHaveLength(1);
});

it('is its owner’s alone, and says when they have a draft already', async () => {
    const f = await world();
    await next(f, flow(f.sales, 'gross_sales', SOUTH));
    await expect(compare(f, 'bob')).rejects.toMatchObject({ status: 403, code: 'metrics.forbidden' });
    await expect(f.service.compareParts('bob', 'no_such')).rejects.toMatchObject(NOT_FOUND);
    expect(await compare(f)).not.toHaveProperty('draftVersion');
    const definition = rate(1, { denominator: { metric: 'gross_sales', version: 2 } });
    await f.service.save('alice', 'refund_rate', { version: 1, baseRevision: 2, definition });
    expect(await compare(f)).toMatchObject({ version: 1, draftVersion: 2 });
});

it('says why a way can’t be published, and gives it no figures where they’d be of something else', async () => {
    const f = await world();
    const taxes = flow(f.sales, 'gross_sales').measures.map((one) => ({ ...one, field: 'tax_cents' }));
    await next(f, flow(f.sales, 'gross_sales', { measures: taxes }));
    const euros = await compare(f);
    expect(euros!.ways.map(({ problems }) => problems.map(({ code }) => code))).toEqual([[], ['ratio_currencies']]);
    expect(values(euros)).toEqual([
        ['', [0.1, 0.1, 0.1]],
        ['gross_sales', undefined],
    ]);
});

it('says the same of the ratio as it is: a part out of use, or in another unit since', async () => {
    const f = await world();
    await next(f, flow(f.sales, 'gross_sales', SOUTH));
    const archive = async (archived: boolean) => {
        const { revision } = (await f.repo.get('refunds'))!;
        await f.service.archive('alice', 'refunds', { baseRevision: revision }, archived);
    };
    const codes = (comparison: PartsComparison | null) =>
        comparison!.ways.map(({ problems }) => problems.map(({ code }) => code));
    await archive(true);
    const without = await compare(f);
    expect(codes(without)).toEqual([['part_archived'], ['part_archived']]);
    // Out of use, it still counts what it did.
    expect(values(without)[0]).toEqual(['', [0.1, 0.1, 0.1]]);
    await archive(false);
    await f.declare(f.sales, 'amount_cents', { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } }, 1);
    const moved = await compare(f);
    expect(codes(moved)[0]).toEqual(['part_unfit', 'part_unfit']);
    expect(values(moved)[0]).toEqual(['', undefined]);
});

it('gives a level as it is now, and last month’s only where it was recorded', async () => {
    const f = await metricsWorld(cleanup, ROWS);
    const { time: _, exclude: __, basis: ___, ...level } = flow(f.sales, 'open_orders');
    const open = { ...level, kind: 'balance', basis: 'booked', label: 'Open orders' };
    await published(f, open);
    await published(f, refunds(f.sales));
    const comparedBecause = 'Refunds against what is open.';
    await published(f, rate(1, { denominator: { metric: 'open_orders', version: 1 }, comparedBecause }));
    await next(f, { ...open, ...SOUTH });
    const got = await compare(f);
    expect(values(got)).toEqual([
        ['', [0.0211, 'not_sampled', 0.1]],
        ['open_orders', [0.0286, 'not_sampled', 0.1357]],
    ]);
    expect(got!.ways[1]!.figures).toMatchObject([{ asOf: '2025-12-15' }, {}, { asOf: '2025-12-15' }]);
});

it('compares figures of one state of the data, or says that it couldn’t', async () => {
    const f = await world();
    await next(f, flow(f.sales, 'gross_sales', SOUTH));
    // A socio's write of data others read waits for approval.
    await f.share(f.sales, false);
    let id = 10;
    const more = () =>
        f.data.write(f.socio, f.sales, {
            ...{ op: 'insert', table: 'payments' },
            rows: [row(String(++id), 'refund', 10, 'north', '2025-12-04')],
        });
    const once = afterReads(f, more, 1);
    const again = await compare(f);
    expect(values(again)[0]).toEqual(['', [0.125, 0.1, 0.1053]]);
    expect(again).not.toHaveProperty('unsteady');
    once.mockRestore();
    afterReads(f, more);
    expect(await compare(f)).toMatchObject({ unsteady: true });
});

it('never answers with a version that was replaced, or a part that went, while it read', async () => {
    const f = await world();
    await next(f, flow(f.sales, 'gross_sales', SOUTH));
    let label = 0;
    const publish = () =>
        next(
            f,
            flow(f.sales, 'gross_sales', {
                exclude: [{ ...SOUTH.exclude[0], when: { field: 'region', op: 'is', value: `r${++label}` } }],
            }),
        );
    const once = afterReads(f, publish, 1);
    expect(await compare(f)).toMatchObject({ parts: [{ metric: 'gross_sales', newer: 3 }] });
    once.mockRestore();
    const always = afterReads(f, publish);
    await expect(compare(f)).rejects.toMatchObject({ status: 409, code: 'metrics.conflict' });
    always.mockRestore();
    afterReads(
        f,
        async () => {
            const { revision } = (await f.repo.get('gross_sales'))!;
            await f.service.archive('alice', 'gross_sales', { baseRevision: revision });
        },
        1,
    );
    expect(await compare(f)).toBeNull();
});

it('looks again when a table went between the check and the read, and keeps what can still be read', async () => {
    const f = await world();
    await next(f, flow(f.ledger, 'gross_sales', SOUTH));
    // As the runner refuses it: an answer with problems, and not an error.
    const { run } = f.specs;
    const problems = [{ path: '$.source.table', message: 'There is no such table.', code: 'no_table' }];
    let meanwhile: (() => Promise<unknown>) | undefined;
    vi.spyOn(f.specs, 'run').mockImplementation(async (...asked) => {
        const { source } = (asked[1] as { spec: { source: { dataset: string } } }).spec;
        if (source.dataset !== f.ledger) {
            return run(...asked);
        }
        const act = meanwhile;
        meanwhile = undefined;
        await act?.();
        return { ok: false, problems };
    });
    expect(values(await compare(f))).toEqual([
        ['', [0.1, 0.1, 0.1]],
        ['gross_sales', ['failed', 'failed', 'failed']],
    ]);
    meanwhile = () => next(f, flow(f.sales, 'gross_sales', SOUTH));
    expect(values(await compare(f))[1]).toEqual(['gross_sales', [0.1, 0.15, 0.1357]]);
});

it('leaves out a figure that can’t be read and keeps the others, but not once there were too many reads', async () => {
    const f = await world();
    await next(f, flow(f.sales, 'gross_sales', SOUTH));
    const { run } = f.specs;
    const failing = (status: 429 | 503) =>
        vi.spyOn(f.specs, 'run').mockImplementation((...asked) => {
            const { window } = (asked[1] as { spec: { window?: unknown } }).spec;
            return window === 'trailing_12_months'
                ? Promise.reject(new DataError('Not now.', status as never))
                : run(...asked);
        });
    const slow = failing(503);
    expect(values(await compare(f))).toEqual([
        ['', [0.1, 0.1, 'failed']],
        ['gross_sales', [0.1, 0.15, 'failed']],
    ]);
    slow.mockRestore();
    failing(429);
    await expect(compare(f)).rejects.toMatchObject({ status: 429 });
});

const use = async (f: MetricsWorld, name: string, archived: boolean) => {
    const { revision } = (await f.repo.get(name))!;
    await f.service.archive('alice', name, { baseRevision: revision }, archived);
};
/** Other words for a published version, which everybody sees at once. */
const reword = async (f: MetricsWorld, definition: Record<string, unknown>, version = 1) => {
    const name = String(definition.metric);
    const { revision } = (await f.repo.get(name))!;
    await f.service.save('alice', name, { version, baseRevision: revision, definition });
};
const EUR = { kind: 'currency', settings: { currency: 'EUR', minorUnits: true } };
/** Everything that can change under an open comparison, and what somebody who then decides by it is told. */
it.each<[string, (f: MetricsWorld) => unknown, number]>([
    [
        'the ratio is published over the other part’s next version',
        async (f) => {
            await next(f, { ...refunds(f.sales), ...SOUTH });
            await next(f, rate(2));
        },
        409,
    ],
    [
        'the ratio gets other words',
        async (f) => {
            const definition = rate(1, { label: 'Money back' });
            await f.service.save('alice', 'refund_rate', { version: 1, baseRevision: 2, definition });
        },
        409,
    ],
    ['the ratio is described otherwise', (f) => reword(f, rate(1, { meaning: 'What came back.' })), 409],
    ['the part in use gets other words', (f) => reword(f, flow(f.sales, 'gross_sales', { meaning: 'Paid.' }), 1), 409],
    [
        'the newer version gets other words',
        (f) => reword(f, flow(f.sales, 'gross_sales', { ...SOUTH, meaning: 'Paid.' }), 2),
        409,
    ],
    ['the other part gets other words', (f) => reword(f, { ...refunds(f.sales), meaning: 'Paid back.' }), 409],
    ['the part is taken over', (f) => f.repo.handOver('gross_sales', 'alice', 'bob', 3), 409],
    ['the other part is taken over', (f) => f.repo.handOver('refunds', 'alice', 'bob', 3), 409],
    ['the ratio is put out of use', (f) => use(f, 'refund_rate', true), 409],
    ['the ratio is taken over', (f) => metricOwnership(f.db).transfer({ from: 'alice', to: 'bob' } as never), 403],
    ['the part gets a still newer version', (f) => next(f, flow(f.sales, 'gross_sales', { exclude: [] })), 409],
    ['the other part gets a newer version', (f) => next(f, { ...refunds(f.sales), ...SOUTH }), 409],
    ['the part is put out of use', (f) => use(f, 'gross_sales', true), 409],
    ['the other part is put out of use', (f) => use(f, 'refunds', true), 409],
    ['a column holds something else', (f) => f.declare(f.sales, 'amount_cents', EUR, 1), 409],
    ['the month turns over', () => vi.setSystemTime(Date.UTC(2026, 0, 1, 12)), 409],
])('keeps nothing by a comparison once %s', async (_what, act, status) => {
    const f = await world();
    await next(f, flow(f.sales, 'gross_sales', SOUTH));
    const { of } = (await compare(f))!;
    await act(f);
    const keep = f.service.keepParts('alice', 'refund_rate', { keep: { gross_sales: 2 }, of });
    await expect(keep).rejects.toMatchObject({ status });
    expect(await f.repo.keptParts('alice')).toEqual([]);
});

it('keeps nothing by a comparison of data its owner can’t read any more', async () => {
    const f = await world('bob');
    await next(f, flow(f.sales, 'gross_sales', SOUTH));
    const { of } = (await compare(f, 'bob'))!;
    await f.share(f.sales, false);
    await expect(f.service.keepParts('bob', 'refund_rate', { keep: { gross_sales: 2 }, of })).rejects.toMatchObject(
        NOT_FOUND,
    );
    expect(await f.repo.keptParts('bob')).toEqual([]);
});

it('goes by a comparison still where rows came since, a draft was made, or something was kept', async () => {
    const f = await world();
    await next(f, flow(f.sales, 'gross_sales', SOUTH));
    const { of } = (await compare(f))!;
    await f.share(f.sales, false);
    await f.data.write(f.socio, f.sales, {
        ...{ op: 'insert', table: 'payments' },
        rows: [row('9', 'charge', 10, 'north', '2025-12-04')],
    });
    await f.service.save('alice', 'refund_rate', {
        ...{ version: 1, baseRevision: 2 },
        definition: rate(1, { denominator: { metric: 'gross_sales', version: 2 } }),
    });
    for (const version of [2, null]) {
        await f.service.keepParts('alice', 'refund_rate', { keep: { gross_sales: version }, of });
    }
    const again = (await compare(f))!;
    expect([again.of, again.draftVersion]).toEqual([of, 2]);
    // The figures are of the rows there are now.
    expect(values(again)[0]).toEqual(['', [0.0976, 0.1, 0.0995]]);
});

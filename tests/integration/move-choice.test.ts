/**
 * What the page that moves a dashboard to newer versions of its metrics says before anything is chosen: that it can't
 * be saved whatever is. Here the server checks every selection there is, and the page may say so only if none passes.
 */
import { afterEach, expect, it } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';

import { certainOf, movedTo, type Written } from '../../packages/client/src/modules/dashboards/move-choice.js';
import { SqliteDashboards } from '../../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../../src/server/dashboards/service.js';
import { flowMetric, metricsWorld, stored } from '../helpers/metrics-world.js';

type Json = Record<string, unknown>;
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const window = 'this_month';
/** What the versions of a metric differ in: each may clash with the version another metric is at. */
const VERSIONS: Json[] = [
    {},
    { basis: 'booked' },
    { field: 'tax_cents' },
    { dimensions: [] },
    { kind: 'balance', time: undefined },
    // Its date is a text column by the time it is moved.
    { time: { field: 'id' } },
];
/** A ratio's: of amounts, of amounts in another currency, and of levels. */
const PARTS = [1, 3, 5];

const tiles = (metrics: string[], query: Json = {}) => ({
    ...{ type: 'tiles', title: 'Tiles', query: { metrics, window, ...query } },
    tiles: metrics.map((measure) => ({ measure })),
});
const bar = (query: Json, metrics: string[], more: Json = {}) => ({
    ...{ type: 'bar', title: 'Bars', x: 'region', xLabel: 'Region', query },
    series: metrics.map((column) => ({ column, label: column })),
    ...more,
});
const table = (metrics: string[], detail: string) => ({
    ...{ type: 'table', title: 'By region', query: { metrics, window, groupBy: ['region'] } },
    label: { column: 'region', label: 'Region' },
    columns: metrics.map((column) => ({ column })),
    detail: { query: { metric: detail, window, bucket: 'month' } },
});
const byRegion = (...metrics: string[]) => ({ metrics, window, groupBy: ['region'] });
const note = { type: 'text', title: 'Note', markdown: 'It is {{ tile.one.a }}.' };
const withCheck = (dataset: string, field: string) => {
    const side = { source: 'pay', measure: { op: 'sum', field }, time: { field: 'paid_on' }, window };
    return {
        sources: { pay: { dataset, table: 'payments' } },
        checks: [{ name: 'same', label: 'The same', compare: { left: side, right: side, tolerance: { abs: 0 } } }],
    };
};
const BROKEN = 'a check that can’t run';
const BOARDS: Record<string, { metrics: string[]; blocks: Json; more?: (sales: string) => Json }> = {
    'two in one block': { metrics: ['a', 'b'], blocks: { one: tiles(['a', 'b']) } },
    'each in its own block': { metrics: ['a', 'b'], blocks: { one: tiles(['a']), two: tiles(['b']) } },
    'one chart of two, and one that shows its query': {
        metrics: ['a', 'b'],
        blocks: { one: bar(byRegion('a', 'b'), ['a', 'b']), two: bar({ block: 'one' }, ['a', 'b'], { stacked: true }) },
    },
    'a shared query of one, beside another': {
        metrics: ['a', 'b'],
        blocks: { one: bar(byRegion('a'), ['a']), two: bar({ block: 'one' }, ['a']), three: tiles(['b']) },
    },
    'a table and its detail': { metrics: ['a', 'b'], blocks: { one: table(['a'], 'b') } },
    'a table of two, whose detail is one of them': { metrics: ['a', 'b'], blocks: { one: table(['a', 'b'], 'a') } },
    'a text about a figure': { metrics: ['a', 'b'], blocks: { one: tiles(['a']), two: tiles(['b']), note } },
    'a ratio beside a metric': { metrics: ['a', 'r'], blocks: { one: tiles(['r', 'a']) } },
    'a ratio in a chart that is shown twice': {
        metrics: ['a', 'r'],
        blocks: { one: bar(byRegion('r'), ['r']), two: bar({ block: 'one' }, ['r']), three: bar(byRegion('a'), ['a']) },
    },
    'a check of its own, and what shows it': {
        metrics: ['a', 'b'],
        blocks: { one: tiles(['a', 'b']), health: { type: 'status', title: 'Checks', checks: ['same'] } },
        more: (dataset) => withCheck(dataset, 'raw'),
    },
    [BROKEN]: {
        metrics: ['a', 'b'],
        blocks: { one: tiles(['a']), two: tiles(['b']) },
        more: (dataset) => withCheck(dataset, 'gone'),
    },
    'three in one block': { metrics: ['a', 'b', 'c'], blocks: { one: tiles(['a', 'b', 'c']) } },
    'three over three blocks': {
        metrics: ['a', 'b', 'c'],
        blocks: {
            one: bar(byRegion('a', 'b'), ['a', 'b']),
            two: bar({ block: 'one' }, ['b']),
            three: table(['c'], 'a'),
        },
    },
};

async function world() {
    const f = await metricsWorld(cleanup);
    await f.declare(f.sales, 'id', { kind: 'date', settings: {} });
    let revision = 1;
    /** All versions of a metric, one published after the other. */
    const publishAll = async (metric: string, definitions: Json[]) => {
        for (const [i, definition] of definitions.entries()) {
            const version = i + 1;
            if (i === 0) {
                await stored(f, { ...definition, metric });
                revision = 1;
            } else {
                await f.service.save('alice', metric, {
                    version: i,
                    baseRevision: revision++,
                    definition: { ...definition, metric },
                });
            }
            await f.service.publish('alice', metric, { version, baseRevision: revision++ });
        }
    };
    for (const metric of ['a', 'b', 'c']) {
        await publishAll(
            metric,
            VERSIONS.map(({ field = 'amount_cents', ...more }) =>
                flowMetric(f.sales, metric, {
                    label: metric.toUpperCase(),
                    // Each of its own rows: no two metrics count the same.
                    measures: [{ name: 'sum', op: 'sum', field, where: { field: 'kind', op: 'is', value: metric } }],
                    ...{ value: 'sum', ...more },
                }),
            ),
        );
    }
    await publishAll(
        'r',
        PARTS.map((version) => ({
            ...{ schema: 1, label: 'R', meaning: 'B of C.', kind: 'ratio' },
            ...{ numerator: { metric: 'b', version }, denominator: { metric: 'c', version } },
        })),
    );
    await f.declare(f.sales, 'id', { kind: 'text', settings: {} }, 1);
    /** The check of a definition as the page asks for it; a person may ask for only so many a minute. */
    const service = () =>
        new Dashboards({
            repo: new SqliteDashboards(sqliteData(f.db)),
            spaces: { spaces: () => [], readsSpace: () => true, editsSpace: () => true },
            specs: f.specs,
            metrics: {
                on: () => true,
                used: (...asked) => f.service.used(...asked),
                unrecorded: (...asked) => f.service.unrecorded(...asked),
                newerParts: (...asked) => f.service.newerParts(...asked),
                kept: (...asked) => f.service.kept(...asked),
                publishWith: (...asked) => f.service.publishWith(...asked),
                publishProblems: (...asked) => f.service.publishProblems(...asked),
            },
            workspaceTimeZone: () => 'UTC',
        });
    let [checks, asked] = [service(), 0];
    return {
        sales: f.sales,
        check: async (definition: unknown): Promise<SpecProblem[]> => {
            if (++asked % 25 === 0) {
                checks = service();
            }
            return (await checks.validate('alice', definition)).problems;
        },
    };
}

/** Every way to take one of each list. */
const every = <T>(lists: T[][]): T[][] =>
    lists.reduce<T[][]>((all, list) => all.flatMap((one) => list.map((item) => [...one, item])), [[]]);

it('says that a dashboard can’t be changed as it is only if the server lets no selection of its metrics pass', async () => {
    const { sales, check } = await world();
    const seen = { moves: 0, said: 0, open: 0, passes: 0 };
    for (const [name, { metrics, blocks, more }] of Object.entries(BOARDS)) {
        // Of three metrics, four versions each: another currency, a level and a lost date are among them.
        const all = metrics.length > 2 ? [1, 3, 5, 6] : VERSIONS.map((_, i) => i + 1);
        const versionsOf = (metric: string) => (metric === 'r' ? PARTS.map((_, i) => i + 1) : all);
        const definition = {
            ...{ schema: 1, title: 'Acme', sources: {}, blocks },
            layout: { rows: Object.keys(blocks).map((block) => ({ blocks: [block] })) },
            metrics: Object.fromEntries(metrics.map((metric) => [metric, { version: 1 }])),
            ...more?.(sales),
        } as unknown as Written;
        const at = (versions: number[]) =>
            movedTo(definition, Object.fromEntries(metrics.map((metric, i) => [metric, versions[i]!])));
        // The server's answer for each state the dashboard can be in.
        const answers = new Map<string, SpecProblem[]>();
        for (const versions of every(metrics.map(versionsOf))) {
            answers.set(versions.join(), await check(at(versions)));
        }
        // A board that is wrong in itself would prove nothing.
        expect(
            [...answers.values()].some((found) => !found.length),
            name,
        ).toBe(name !== BROKEN);
        // Each move from any versions to any others; one that stays where it is can't be moved.
        for (const from of every(metrics.map(versionsOf))) {
            const asIs = answers.get(from.join())!;
            for (const to of asIs.length ? every(metrics.map(versionsOf)) : []) {
                const movable = metrics.filter((_, i) => from[i] !== to[i]);
                if (!movable.length) {
                    continue;
                }
                const said = certainOf(at(from), asIs, answers.get(to.join())!, movable);
                const passing = every(from.map((version, i) => [...new Set([version, to[i]!])])).filter(
                    (choice) => !answers.get(choice.join())!.length,
                );
                seen.moves++;
                seen[said.length ? 'said' : 'open']++;
                seen.passes += passing.length ? 1 : 0;
                if (said.length && passing.length) {
                    expect.fail(
                        `${name}: from ${from.join()} to ${to.join()} the page says ${JSON.stringify(said)}, and ${passing.join(' and ')} passes`,
                    );
                }
            }
        }
    }
    // It isn't true for want of trying.
    expect(seen.said).toBeGreaterThan(1000);
    expect(seen.passes).toBeGreaterThan(1000);
}, 120_000);

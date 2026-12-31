/**
 * The rule of a question about an answer that was drawn earlier (`at`): what was shown at a moment is
 * what is said of it later, or that nothing was recorded; never a third thing. Each kind of block is
 * drawn, with figures, a 0 or nothing; that night is recorded with the same figures, without a region
 * or not at all; today's table and the nights after change; and then each part of it is asked about.
 *
 * Left out, since there is no such block: sales, or a ratio of them, without dates; bars without dates.
 * A bar of a balance opens to nothing without dates, the day it is drawn or later.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';
import { tableRowKey } from '@socio/shared/dashboards/blocks';
import { addDays, containsDay, todayIn, windowRange } from '@socio/shared/dataset-query/dates';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';
import type { SampleGroup } from '@socio/shared/metrics/samples';

import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';

import { flowMetric, metricsWorld, published, ratioMetric } from './helpers/metrics-world.js';

type Json = Record<string, unknown>;
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.useRealTimers();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const paid = (id: string, day: string, amount_cents: number, region: string, kind = 'charge') => ({
    id,
    amount_cents,
    region,
    kind,
    paid_on: `${day}T12:00:00Z`,
});
const PAYMENTS = [
    paid('a', '2026-10-20', 1000, 'n'),
    paid('b', '2026-11-02', 300, 'n'),
    paid('c', '2026-11-16', 70, 's'),
    paid('d', '2026-11-29', 40, 'n'),
    paid('e', '2026-11-30', 5, 's'),
    paid('f', '2026-11-30', 2, 'n'),
];
/** What there is to show, and each region's balance with it. */
const DATA: Record<string, { rows: typeof PAYMENTS; open: Record<string, number> }> = {
    'a value': { rows: PAYMENTS, open: { n: 1342, s: 75 } },
    // Sales long ago: none in the dates shown, beside a balance; and a balance of 0.
    'a 0': { rows: [paid('a', '2026-10-05', 1000, 'n'), paid('b', '2026-10-05', 0, 's')], open: { n: 1000, s: 0 } },
    nothing: { rows: [], open: {} },
};
/** That night's record: of what was shown, without the first region, or none. */
const NIGHTS = ['the same', 'without a region', 'missing'] as const;
const names = ['gross_sales', 'open_orders', 'sold_rate'];

async function world(zone: string, rows: typeof PAYMENTS) {
    const f = await metricsWorld(cleanup, rows);
    const options = ['n', 's'].map((id) => ({ id, label: id, color: 'blue' }));
    await f.declare(f.sales, 'region', { kind: 'select', settings: { options } });
    const dimensions = ['region', 'paid_on'];
    await published(f, flowMetric(f.sales, 'gross_sales', { dimensions }));
    const { time: _, exclude: _e, ...level } = flowMetric(f.sales, 'open_orders', { kind: 'balance', dimensions });
    await published(f, { ...level, measures: [{ name: 'open', op: 'sum', field: 'amount_cents' }], value: 'open' });
    const parts = {
        numerator: { metric: 'gross_sales', version: 1 },
        denominator: { metric: 'open_orders', version: 1 },
    };
    await published(f, ratioMetric(1, { metric: 'sold_rate', ...parts }));
    const dashboards = new Dashboards({
        repo: new SqliteDashboards(sqliteData(f.db)),
        spaces: { spaces: () => [], readsSpace: () => true, editsSpace: () => true },
        specs: f.specs,
        metrics: {
            on: () => true,
            used: (...asked) => f.service.used(...asked),
            unrecorded: async () => [],
            newerParts: async () => ({}),
            kept: (...asked) => f.service.kept(...asked),
            publishWith: (...asked) => f.service.publishWith(...asked),
            publishProblems: (...asked) => f.service.publishProblems(...asked),
        },
        workspaceTimeZone: () => zone,
    });
    const versionId = await f.service.versionId('alice', { metric: 'open_orders', version: 1 });
    /** What was open at the end of `day`, by region and in all: read apart, so the one may lack what the other has. */
    const keep = async (day: string, regions: Record<string, number>, without?: string) => {
        const night = { versionId, day, datasetId: f.sales, takenAt: 1, timeZone: zone, state: 'taken' as const };
        const all = Object.entries(regions);
        const groups: SampleGroup[] = all.flatMap(([group, value]) => (group === without ? [] : [{ group, value }]));
        const value = all.length ? all.reduce((sum, [, one]) => sum + one, 0) : null;
        await f.samples.record({ ...night, split: '', figure: { value }, groups: null });
        await f.samples.record({ ...night, split: 'region', figure: null, groups });
    };
    const plain = {
        type: 'tiles',
        title: 'T',
        query: { metrics: ['open_orders'] },
        tiles: [{ measure: 'open_orders', label: 'Open' }],
    };
    const make = async (timeZone: string, blocks: Json) => {
        const definition = (of: Json, used: string[]) => ({
            schema: 1,
            title: 'Acme',
            timeZone,
            sources: {},
            metrics: Object.fromEntries(used.map((name) => [name, { version: 1 }])),
            layout: { rows: Object.keys(of).map((name) => ({ blocks: [name] })) },
            blocks: of,
        });
        const { dashboard } = await dashboards.create('alice', {
            definition: definition({ plain }, ['open_orders']),
        } as never);
        // Saves refuse some of these still.
        for (const metric of names.filter((name) => name !== 'open_orders')) {
            const id = await f.service.versionId('alice', { metric, version: 1 });
            f.db
                .prepare('INSERT INTO dashboard_metrics (dashboardId, metric, version, versionId) VALUES (?, ?, 1, ?)')
                .run(dashboard.id, metric, id);
        }
        f.db
            .prepare('UPDATE dashboards SET definition = ? WHERE id = ?')
            .run(JSON.stringify(definition(blocks, names)), dashboard.id);
        return dashboard.id;
    };
    return { ...f, dashboards, keep, make };
}

/** Of many bars the first, one in the middle and the last two, where the day changes. */
const some = <T>(rows: readonly T[]) =>
    rows.filter((_, i) => rows.length < 5 || i === 0 || i === rows.length >> 1 || i > rows.length - 3);
/** A minute on: a person's queries are counted by the minute. */
const minute = () => vi.setSystemTime(Date.now() + 61_000);

/** When a page is drawn, and asked about once the day has changed: the month does with it. */
const DAYS = [
    {
        changed: 'both days',
        block: 'UTC',
        recorded: 'UTC',
        drawn: '2026-11-30T14:00:00Z',
        asked: '2026-12-01T14:00:00Z',
    },
    {
        changed: 'the block’s day',
        ...{ block: 'Asia/Tokyo', recorded: 'America/New_York' },
        ...{ drawn: '2026-11-30T14:00:00Z', asked: '2026-11-30T16:00:00Z' },
    },
    {
        changed: 'the workspace’s day',
        ...{ block: 'UTC', recorded: 'America/New_York' },
        ...{ drawn: '2026-12-01T03:00:00Z', asked: '2026-12-01T06:00:00Z' },
    },
    // A few days on, with nights recorded in between.
    {
        changed: 'several days',
        block: 'UTC',
        recorded: 'UTC',
        drawn: '2026-11-30T14:00:00Z',
        asked: '2026-12-04T14:00:00Z',
    },
];
const RANGES: Record<string, QueryWindow | undefined> = {
    'no dates': undefined,
    'the last 30 days': { last_n: { count: 30, unit: 'day' } },
    'this month': 'this_month',
    'the month before': 'previous_month',
    'dates past today': { between: ['2026-11-20', '2026-12-12'] },
};
const FILTERS: Record<string, Json | undefined> = {
    'no filter': undefined,
    'the past 3 days': { field: 'paid_on', op: 'within', value: { relative: 'past', count: 3, unit: 'day' } },
};
const SHOWN: Record<string, string[]> = {
    'a sum': ['gross_sales'],
    'a balance': ['open_orders'],
    both: ['gross_sales', 'open_orders'],
    'a ratio': ['sold_rate'],
};

/**
 * Every combination takes many minutes (`DRAWN_MOMENT=all`, or a part of them: `1/3`). A usual run has
 * 16, in which every two of the five things vary together in each way (an orthogonal array over GF(4)).
 */
const [part, parts] = (/^\d+\/\d+$/.exec(process.env.DRAWN_MOMENT ?? '')?.[0] ?? '1/1').split('/').map(Number);
const all = !!process.env.DRAWN_MOMENT;
const ARRAY = [
    [0, 1, 2, 3],
    [0, 2, 3, 1],
    [0, 3, 1, 2],
];
const pick = <T>(list: readonly T[], i: number, turn: number, column: number) =>
    list[(i ^ ARRAY[column]![turn]!) % list.length]!;
const CASES = DAYS.map((_, turn) =>
    Object.keys(SHOWN).flatMap((shown, i) =>
        all
            ? Object.keys(FILTERS).flatMap((filter) =>
                  Object.keys(DATA).flatMap((data) => NIGHTS.map((night) => ({ shown, filter, data, night }))),
              )
            : [
                  {
                      shown,
                      filter: pick(Object.keys(FILTERS), i, turn, 0),
                      data: pick(Object.keys(DATA), i, turn, 1),
                      night: pick(NIGHTS, i, turn, 2),
                  },
              ],
    ),
);

it('has every two things together in each way', () => {
    const cases = CASES.flatMap((some, day) => some.map((one) => Object.values({ day, ...one })));
    const kinds = [DAYS, Object.keys(SHOWN), Object.keys(FILTERS), Object.keys(DATA), NIGHTS].map(
        ({ length }) => length,
    );
    for (const [a, some] of kinds.entries()) {
        for (const [b, others] of kinds.entries()) {
            if (a < b) {
                expect(new Set(cases.map((one) => `${one[a]} ${one[b]}`)).size).toBe(some * others);
            }
        }
    }
});

describe.each(DAYS.map((day, turn) => ({ ...day, turn })))('once $changed changed', (day) => {
    const { block: timeZone, recorded: zone, drawn, asked, turn } = day;
    it.each(CASES[turn]!.filter((_, one) => one % parts! === part! - 1))(
        'says of $shown with $filter what was on the screen: $data (that night’s record: $night)',
        async ({ shown, filter, data, night }) => {
            vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(drawn) });
            const { rows, open: regions } = DATA[data]!;
            const f = await world(zone, rows);
            await f.keep('2026-10-31', { n: 900, s: 33 });
            const metrics = SHOWN[shown]!;
            const when = FILTERS[filter];
            const blocks: Json = {};
            const kinds = new Map<string, { window: QueryWindow | undefined; filtered: boolean; detail?: string }>();
            for (const [range, window] of Object.entries(RANGES)) {
                {
                    // Sales, and what divides them, always have dates.
                    if (!window && shown !== 'a balance') {
                        continue;
                    }
                    const query = { metrics, ...(window ? { window } : {}), ...(when ? { filter: when } : {}) };
                    const columns = metrics.map((column) => ({ column, label: column }));
                    const add = (part: string, block: Json, detail?: string) => {
                        const name = `b${kinds.size}`;
                        blocks[name] = { title: `${range}, ${filter}, ${part}`, ...block };
                        kinds.set(name, { window, filtered: !!when, ...(detail ? { detail } : {}) });
                    };
                    add('whole', {
                        type: 'tiles',
                        query,
                        tiles: metrics.map((measure) => ({ measure, label: measure })),
                    });
                    const parts: Array<[string, Json]> = [
                        ['region', { groupBy: ['region'] }],
                        // A bar is a stretch of the dates.
                        ...(window ? [['time', { bucket: 'auto' }] as [string, Json]] : []),
                    ];
                    for (const [column, by] of parts) {
                        const details: Array<[string, Json]> = [
                            ['this month', { metrics, window: 'this_month', ...(when ? { filter: when } : {}) }],
                            ...(shown === 'a balance'
                                ? ([
                                      ['no dates', { metrics }],
                                      // Of another clock than its table's, where that has no dates.
                                      ['sales this month', { metrics: ['gross_sales'], window: 'this_month' }],
                                  ] as Array<[string, Json]>)
                                : []),
                        ];
                        for (const [name, detail] of details) {
                            add(
                                `by ${column}, opened to ${name}`,
                                {
                                    type: 'table',
                                    query: { ...query, ...by },
                                    label: { column, label: 'Which' },
                                    columns,
                                    detail: { query: detail },
                                },
                                name,
                            );
                        }
                    }
                }
            }
            const id = await f.make(timeZone, blocks);
            const { at, blocks: answers } = await f.dashboards.run('alice', id, {}, undefined, true);
            const today = todayIn(timeZone, at);
            const tonight = todayIn(zone, at);
            const resultOf = (answer: unknown, name: string) => {
                expect(answer, String((blocks[name] as Json).title)).toMatchObject({ status: 'ok' });
                return (answer as { result: SpecResult }).result;
            };
            const open = async (block: string, row: string, more: Json = {}) =>
                (await f.dashboards.detail('alice', id, { block, row, ...more }, undefined, true)).answer;
            /** How a metric of a table's opened rows is worked out, over all of them. */
            const allOpened = async (block: string, metric: string, more: Json = {}) =>
                (await f.dashboards.explain('alice', id, { block, metric, detail: true, ...more }, undefined, true))
                    .answer as unknown as Json;
            const metricsOf = (detail: string | undefined) =>
                detail === 'sales this month' ? ['gross_sales'] : metrics;
            const label = (name: string) => (blocks[name] as { label?: { column: string } }).label?.column ?? '';
            const before = new Map<string, unknown>();
            for (const [name, { detail }] of kinds) {
                const result = resultOf(answers[name], name);
                minute();
                for (const metric of detail ? metricsOf(detail) : []) {
                    before.set(`${name} all ${metric}`, await allOpened(name, metric));
                }
                for (const row of detail ? some(result.rows) : []) {
                    const key = tableRowKey(result, row, label(name));
                    // A balance's bar has no detail without dates, on any day: a refusal is to be the same.
                    before.set(`${name} ${key}`, await open(name, key).catch(String));
                }
            }

            // That night, the nights since, and today's table.
            if (night !== 'missing') {
                await f.keep(tonight, regions, night === 'the same' ? undefined : 'n');
            }
            vi.setSystemTime(Date.parse(asked));
            for (let day = addDays(tonight, 1); day <= '2026-12-12'; day = addDays(day, 1)) {
                await f.keep(day, { n: 99_000, s: 99_000 });
            }
            const later = paid('later', '2026-11-30', 7000, 'n', 'opened');
            await f.data.write(f.socio, f.sales, { op: 'insert', table: 'payments', rows: [later] } as never);

            const rowsNow = async (name: string) => {
                const { blocks: now } = await f.dashboards.run('alice', id, { blocks: [name] }, undefined, true);
                const result = resultOf(now[name], name);
                return result.rows.map((one) => tableRowKey(result, one, label(name)));
            };
            const wrong: unknown[] = [];
            for (const [name, { window, filtered, detail }] of kinds) {
                const { title } = blocks[name] as { title: string };
                const result = resultOf(answers[name], name);
                /** Whether that night's record is of the level as it was shown. */
                const recorded =
                    night !== 'missing' && !filtered && !!window && containsDay(windowRange(window, today), tonight);
                minute();
                for (const metric of detail ? metricsOf(detail) : []) {
                    const was = before.get(`${name} all ${metric}`) as Json;
                    const is = await allOpened(name, metric, { at });
                    const right =
                        detail === 'no dates'
                            ? is.asOf === todayIn(timeZone, Date.now())
                            : is.status === 'ok' && (is.value === was.value || is.empty === 'not_sampled');
                    if (!right) {
                        wrong.push([`${title}: all opened`, metric, was.value, is.status, is.value, is.empty]);
                    }
                }
                for (const shownRow of detail ? some(result.rows) : [undefined]) {
                    const row = shownRow && tableRowKey(result, shownRow, label(name));
                    const kept = recorded && !(night === 'without a region' && shownRow?.values.region === 'n');
                    if (row !== undefined && !window && !(await rowsNow(name)).includes(row)) {
                        // Read as of now, it is gone: a relative filter has none of it any more.
                        for (const answer of [
                            f.dashboards.explain(
                                'alice',
                                id,
                                { block: name, metric: metrics[0]!, row, at },
                                undefined,
                                true,
                            ),
                            open(name, row, { at }),
                        ]) {
                            await expect(answer).rejects.toMatchObject({ code: 'dashboards.row_not_found' });
                        }
                        continue;
                    }
                    for (const metric of metrics) {
                        const was = shownRow ? shownRow.values[metric] : result.totals?.[metric];
                        const body = { block: name, metric, ...(row === undefined ? {} : { row }), at };
                        const said = await f.dashboards
                            .explain('alice', id, body, undefined, true)
                            .then(({ answer }) => answer as unknown as Json)
                            .catch((error: Error) => ({ status: error.message }) as Json);
                        const reads = (said.reads ?? []) as Json[];
                        // Sales that weren't there were 0 beside a balance, and nothing beside none: which, no record says.
                        const either = metric === 'gross_sales' && metrics.length > 1 && !was;
                        const unrecorded =
                            (either && said.empty === 'not_sampled') ||
                            reads.some(({ recorded }) => !!(recorded as Json | undefined)?.notSampled);
                        const same = said.status === 'ok' && said.value === (was ?? null);
                        const none = said.status === 'ok' && said.value === null && unrecorded;
                        // A level without dates is what it is now, and says so.
                        const now = !window && said.status === 'ok' && said.asOf === todayIn(timeZone, Date.now());
                        if (!(window ? same || (none && (either || !kept)) : now)) {
                            wrong.push([title, row, metric, { was, kept }, said.status, said.value, said.empty]);
                        }
                    }
                    if (row === undefined) {
                        continue;
                    }
                    const was = before.get(`${name} ${row}`) as Json | string;
                    const is = (await open(name, row, { at }).catch(String)) as Json | string;
                    if (typeof was === 'string' || typeof is === 'string') {
                        if (was !== is) {
                            wrong.push([`${title}: opened`, row, was, is]);
                        }
                        continue;
                    }
                    const [then, now] = [was.result, is.result] as Array<SpecResult | undefined>;
                    for (const metric of was.status === 'ok' ? metricsOf(detail) : []) {
                        const [a, b] = [then!.totals?.[metric] ?? null, now?.totals?.[metric] ?? null];
                        const unsaid = b === null && !!now?.totalsEmpty?.[metric];
                        const undated = detail === 'no dates';
                        const right = undated
                            ? now?.today === todayIn(timeZone, Date.now())
                            : (a === b || ((metric !== 'gross_sales' || (metrics.length > 1 && !a)) && unsaid)) &&
                              // Today's balance on its own names no dates.
                              (!then!.window ||
                                  (now?.window?.from === then!.window.from && now?.window?.to === then!.window.to));
                        if (!right) {
                            wrong.push([`${title}: opened`, row, metric, a, b, now?.window ?? is, now?.today]);
                        }
                    }
                    if (was.status !== 'ok' && was.status !== is.status) {
                        wrong.push([`${title}: opened`, row, was.status, is]);
                    }
                }
            }
            expect(wrong).toEqual([]);
        },
        60_000,
    );
});

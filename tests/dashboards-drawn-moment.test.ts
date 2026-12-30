/**
 * The rule of a question about an answer that was drawn earlier (`at`): what was shown at a moment is
 * what is said of it later, or that nothing was recorded; never a third thing. Each kind of block is
 * drawn, that night is recorded with the same figures, today's table and the nights after change, and
 * then each part of it is asked about.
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
const names = ['gross_sales', 'open_orders', 'sold_rate'];

async function world(zone: string) {
    const f = await metricsWorld(cleanup, PAYMENTS);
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
            kept: (...asked) => f.service.kept(...asked),
            publishWith: (...asked) => f.service.publishWith(...asked),
            publishProblems: (...asked) => f.service.publishProblems(...asked),
        },
        workspaceTimeZone: () => zone,
    });
    const versionId = await f.service.versionId('alice', { metric: 'open_orders', version: 1 });
    /** What was open at the end of `day`, by region and in all. */
    const keep = async (day: string, regions: Record<string, number>) => {
        const night = { versionId, day, datasetId: f.sales, takenAt: 1, timeZone: zone, state: 'taken' as const };
        const groups: SampleGroup[] = Object.entries(regions).map(([group, value]) => ({ group, value }));
        const value = Object.values(regions).reduce((sum, one) => sum + one, 0);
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
 * Every combination takes minutes (`DRAWN_MOMENT=all`). A usual run has each day change with each kind
 * of figure once, and with it, in turn, a filter or none and that night recorded or not.
 */
const all = process.env.DRAWN_MOMENT === 'all';

describe.each(DAYS.map((day, turn) => ({ ...day, turn })))('once $changed changed', (day) => {
    const { block: timeZone, recorded: zone, drawn, asked, turn } = day;
    it.each(
        Object.keys(SHOWN).flatMap((shown, i) =>
            Object.keys(FILTERS)
                .flatMap((filter) => [true, false].map((night) => ({ shown, filter, night })))
                .filter((_, one) => all || one === (i + turn) % 4),
        ),
    )(
        'says of $shown with $filter what was on the screen (that night recorded: $night)',
        async ({ shown, filter, night }) => {
            vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(drawn) });
            const f = await world(zone);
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
            const label = (name: string) => (blocks[name] as { label?: { column: string } }).label?.column ?? '';
            const before = new Map<string, unknown>();
            for (const [name, { detail }] of kinds) {
                const result = resultOf(answers[name], name);
                minute();
                for (const row of detail ? some(result.rows) : []) {
                    const key = tableRowKey(result, row, label(name));
                    // A balance's bar has no detail without dates, on any day: a refusal is to be the same.
                    before.set(`${name} ${key}`, await open(name, key).catch(String));
                }
            }

            // That night, the nights since, and today's table.
            if (night) {
                await f.keep(tonight, { n: 1342, s: 75 });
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
                const kept = night && !filtered && !!window && containsDay(windowRange(window, today), tonight);
                minute();
                for (const shownRow of detail ? some(result.rows) : [undefined]) {
                    const row = shownRow && tableRowKey(result, shownRow, label(name));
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
                        const unrecorded = reads.some(({ recorded }) => !!(recorded as Json | undefined)?.notSampled);
                        const same = said.status === 'ok' && said.value === (was ?? null);
                        const none = said.status === 'ok' && said.value === null && unrecorded;
                        // A level without dates is what it is now, and says so.
                        const now = !window && said.status === 'ok' && said.asOf === todayIn(timeZone, Date.now());
                        if (!(window ? same || (none && !kept) : now)) {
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
                    for (const metric of was.status === 'ok'
                        ? detail === 'sales this month'
                            ? ['gross_sales']
                            : metrics
                        : []) {
                        const [a, b] = [then!.totals?.[metric] ?? null, now?.totals?.[metric] ?? null];
                        const unsaid = b === null && !!now?.totalsEmpty?.[metric];
                        const undated = detail === 'no dates';
                        const right = undated
                            ? now?.today === todayIn(timeZone, Date.now())
                            : (a === b || (metric !== 'gross_sales' && unsaid)) &&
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

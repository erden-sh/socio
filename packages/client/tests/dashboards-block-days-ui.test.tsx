// @vitest-environment jsdom
/** The days under a block, in the words of a tile, on a page that shows no date range. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { DashboardBlocks } from '@socio/plugin-ui/blocks';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import { windowLabel, windowRange } from '@socio/shared/dataset-query/dates';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';

let root: Root | undefined;
afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.replaceChildren();
});

const TODAY = '2026-12-10';
const NAMES = ['tile', 'table', 'bars', 'line', 'months', 'words'] as const;

/** Every line of dates on a page of one of each block over `window`, by block. `level`: a figure of now is there too. */
function days(window: QueryWindow | undefined, { level, dates }: { level?: boolean; dates?: boolean } = {}) {
    const measures = [{ name: 'orders', op: 'count' }];
    const query = (by?: string) => ({
        source: 'orders',
        measures,
        ...(window ? { time: { field: 'ordered_on' }, window } : {}),
        ...(by === 'region' ? { groupBy: [{ field: 'region' }] } : {}),
        ...(by === 'month' ? { time: { field: 'ordered_on', bucket: 'month' } } : {}),
    });
    const series = [{ column: 'orders', label: 'Orders' }];
    const def = readDashboardDefinition({
        schema: 1,
        title: 'Acme',
        sources: { orders: { dataset: 'ds', table: 'orders' } },
        ...(dates ? { parameters: [{ name: 'range', kind: 'window', label: 'Dates', default: 'ytd' }] } : {}),
        layout: { rows: [...NAMES, ...(level ? ['open'] : [])].map((name) => ({ blocks: [name] })) },
        blocks: {
            tile: { type: 'tiles', title: 'Tile', query: query(), tiles: [{ label: 'Orders', measure: 'orders' }] },
            table: {
                ...{ type: 'table', title: 'Table', query: query('region') },
                ...{ label: { column: 'region', label: 'Region' }, columns: series },
            },
            bars: { type: 'bar', title: 'Bars', query: query('region'), x: 'region', xLabel: 'Region', series },
            line: { type: 'line', title: 'Line', query: query('month'), x: 'ordered_on', xLabel: 'Month', series },
            months: {
                ...{ type: 'table', title: 'Months', query: query('month') },
                ...{ label: { column: 'ordered_on', label: 'Month' }, columns: series },
            },
            words: { type: 'text', title: 'Words', markdown: 'There are {{tile.tile.orders}} orders.' },
            ...(level
                ? {
                      open: {
                          ...{ type: 'tiles', title: 'Open', query: { source: 'orders', measures } },
                          tiles: [{ label: 'Open', measure: 'orders' }],
                      },
                  }
                : {}),
        },
    })!;
    expect(Object.values(def.blocks).map(({ type }) => type)).not.toContain('unsupported');
    const range = window && windowRange(window, TODAY);
    const answer = (by?: string) => ({
        status: 'ok',
        result: {
            columns: [
                ...(by === 'region' ? [{ name: 'region', kind: 'text', role: 'group' }] : []),
                ...(by === 'month' ? [{ name: 'ordered_on', kind: 'date', role: 'time' }] : []),
                { name: 'orders', kind: 'number', role: 'measure' },
            ],
            rows: [
                {
                    values: {
                        ...(by === 'region' ? { region: 'North' } : by === 'month' ? { ordered_on: '2026-12-01' } : {}),
                        orders: 84,
                    },
                },
            ],
            totals: { orders: 84 },
            ...(range && by !== 'now'
                ? {
                      window: {
                          label: windowLabel(window),
                          ...range,
                          partial: range.from <= TODAY && TODAY <= range.to,
                      },
                  }
                : {}),
            today: TODAY,
            warnings: [],
        },
    });
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const blocks = {
        ...{ tile: answer(), table: answer('region'), bars: answer('region') },
        ...{ line: answer('month'), months: answer('month') },
        ...(level ? { open: answer('now') } : {}),
    };
    const run = { schema: 1, version: 1, params: dates ? { range: 'ytd' } : {}, timeZone: 'UTC', blocks, checks: [] };
    act(() =>
        root!.render(
            <DashboardBlocks
                def={def}
                run={{ ...run, at: Date.parse(`${TODAY}T12:00:00Z`) } as never}
                {...(dates ? { dates } : {})}
                {...(level ? { dateless: ['open'] } : {})}
                open={{}}
                onOpen={() => undefined}
                loadDetail={() => Promise.reject(new Error('No rows open here.'))}
            />,
        ),
    );
    return Object.fromEntries(
        [...NAMES, ...(level ? ['open'] : [])].map((name) => [
            name,
            [
                ...host.querySelectorAll(
                    `[data-block="${name}"] :is([data-slot="block-dates"], [data-slot="tile-recorded"])`,
                ),
            ].map((line) => line.textContent!.replaceAll(/\s/g, ' ')),
        ]),
    );
}

const all = (line: string) => ({ tile: [line], table: [line], bars: [line], line: [], months: [], words: [line] });

describe('a page without a date range', () => {
    it.each<[string, QueryWindow, string]>([
        ['a month that isn’t over', 'this_month', 'December 1 – 10, so far.'],
        ['a month that is', 'previous_month', 'November 1 – 30.'],
        ['the last 90 days', { last_n: { count: 90, unit: 'day' } }, 'September 12 – December 10.'],
        ['chosen days', { between: ['2026-02-10', '2026-04-30'] }, 'February 10 – April 30.'],
    ])('says %s once under each block, and not where its rows or axis are dates', (_, window, line) => {
        expect(days(window)).toEqual(all(line));
        // A figure of now beside them changes nothing.
        expect(days(window, { level: true })).toEqual({ ...all(line), open: ['Now'] });
    });

    it('says nothing of figures without dates', () => {
        expect(days(undefined)).toEqual({ tile: [], table: [], bars: [], line: [], months: [], words: [] });
    });
});

describe('by the figures that a block shows', () => {
    const series = (...columns: string[]) => columns.map((column) => ({ column, label: column }));
    const query = (window: QueryWindow, by?: object) => ({
        ...{ source: 'orders', measures: [{ name: 'orders', op: 'count' }], time: { field: 'ordered_on' }, window },
        ...(by ? { groupBy: [by] } : {}),
    });
    const tiles = (window: QueryWindow) => ({
        ...{ type: 'tiles', title: 'Orders', query: query(window) },
        tiles: [{ label: 'Orders', measure: 'orders' }],
    });
    const text = (markdown: string) => ({ type: 'text', title: 'Words', markdown });
    const table = (by: object, label: string, ...columns: string[]) => ({
        ...{ type: 'table', title: 'Table', query: query('this_month', by) },
        ...{ label: { column: label, label }, columns: series(...columns) },
    });
    const region = { field: 'region' };
    const month = (field: string) => ({ field, bucket: 'month' });
    const shown = {
        ...{ now: tiles('this_month'), same: tiles('this_month'), earlier: tiles('previous_month') },
        one: text('{{tile.now.orders}} and {{tile.same.orders}}'),
        several: text('{{tile.now.orders}} after {{tile.earlier.orders}}'),
        compared: text('{{tile.now.orders:previous_month}} before'),
        beside: table(region, 'region', 'orders', 'orders:previous_month'),
        comparedOnly: table(region, 'region', 'orders:previous_month'),
        // This month's costs beside last month's orders.
        unrelated: table(region, 'region', 'costs', 'orders:previous_month'),
        // Fewer days than its period has.
        narrowed: {
            ...table(region, 'region', 'orders', 'orders:previous_month'),
            query: {
                ...query('this_month', region),
                filter: { field: 'ordered_on', op: 'on_or_after', value: '2026-12-05' },
            },
        },
        // A level beside a count, in one answer.
        count: text('{{tile.earlier.orders}} orders'),
        level: text('{{tile.earlier.open}} open'),
        months: table(month('ordered_on'), 'ordered_on', 'orders'),
        line: {
            ...{ type: 'line', title: 'Line', query: query('this_month', month('ordered_on')) },
            ...{ x: 'ordered_on', xLabel: 'Month', series: series('orders') },
        },
        // Dates, and not those of the period.
        signups: table(month('signed_up_on'), 'signed_up_on', 'orders'),
    };

    /** The line under each block. */
    function under() {
        const def = readDashboardDefinition({
            schema: 1,
            title: 'Acme',
            sources: { orders: { dataset: 'ds', table: 'orders' } },
            layout: { rows: Object.keys(shown).map((name) => ({ blocks: [name] })) },
            blocks: shown,
        })!;
        expect(Object.values(def.blocks).map(({ type }) => type)).not.toContain('unsupported');
        const dated = (window: QueryWindow) => {
            const range = windowRange(window, TODAY);
            return { label: windowLabel(window), ...range, partial: TODAY <= range.to };
        };
        const answer = (window: QueryWindow, by?: string) => {
            const figures = { orders: 84, 'orders:previous_month': 80, costs: 9, open: 7 };
            const measure = { kind: 'number', role: 'measure' };
            return {
                status: 'ok',
                result: {
                    columns: [
                        ...(by
                            ? [{ name: by, field: by, kind: by === 'region' ? 'text' : 'date', role: 'group' }]
                            : []),
                        { ...measure, name: 'orders' },
                        { ...measure, name: 'orders:previous_month', window: 'previous_month' },
                        { ...measure, name: 'costs' },
                        { ...measure, name: 'open', ofDay: true },
                    ],
                    rows: by ? [{ values: { [by]: by === 'region' ? 'North' : '2026-12-01', ...figures } }] : [],
                    totals: figures,
                    window: dated(window),
                    windows: [dated('previous_month')],
                    sampled: true,
                    today: TODAY,
                    warnings: [],
                },
            };
        };
        const blocks = {
            ...{ now: answer('this_month'), same: answer('this_month'), earlier: answer('previous_month') },
            ...{ beside: answer('this_month', 'region'), comparedOnly: answer('this_month', 'region') },
            ...{ unrelated: answer('this_month', 'region'), narrowed: answer('this_month', 'region') },
            ...{ months: answer('this_month', 'ordered_on'), line: answer('this_month', 'ordered_on') },
            signups: answer('this_month', 'signed_up_on'),
        };
        const at = Date.parse(`${TODAY}T12:00:00Z`);
        const host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
        act(() =>
            root!.render(
                <DashboardBlocks
                    def={def}
                    run={{ schema: 1, version: 1, params: {}, timeZone: 'UTC', at, blocks, checks: [] } as never}
                    open={{}}
                    onOpen={() => undefined}
                    loadDetail={() => Promise.reject(new Error('No rows open here.'))}
                />,
            ),
        );
        const line = (name: string, slot: string) =>
            host.querySelector(`[data-block="${name}"] ${slot}`)?.textContent?.replaceAll(/\s/g, ' ');
        expect(host.querySelector('[data-block="several"]')!.textContent).toContain('84 after 84');
        // A tile's days are in its card, not under it.
        expect(line('earlier', '.data-tile [data-slot="tile-recorded"]')).toBe('November 1 – 30.');
        return Object.fromEntries(Object.keys(shown).map((name) => [name, line(name, '[data-slot="block-dates"]')]));
    }

    it('says their days where those are of one period, and nothing where the rows are its dates', () => {
        const [now, before] = ['December 1 – 10, so far.', 'November 1 – 30.'];
        expect(under()).toEqual({
            ...{ now: undefined, same: undefined, earlier: undefined },
            ...{ one: now, several: undefined, compared: before, beside: now, comparedOnly: before },
            ...{ unrelated: undefined, narrowed: undefined },
            ...{ count: before, level: undefined, months: undefined, line: undefined, signups: now },
        });
    });
});

it('keeps “Its own dates” for a page with a range that the block doesn’t follow', () => {
    const said = days('this_month', { dates: true });
    expect([said.table, said.bars, said.words]).toEqual(Array(3).fill(['Its own dates: this month']));
});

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

it('says nothing under a text that quotes figures of several periods, and the days under one that quotes them of one', () => {
    const tiles = (window: QueryWindow) => ({
        type: 'tiles',
        title: 'Orders',
        query: { source: 'orders', measures: [{ name: 'orders', op: 'count' }], time: { field: 'ordered_on' }, window },
        tiles: [{ label: 'Orders', measure: 'orders' }],
    });
    const text = (markdown: string) => ({ type: 'text', title: 'Words', markdown });
    const def = readDashboardDefinition({
        schema: 1,
        title: 'Acme',
        sources: { orders: { dataset: 'ds', table: 'orders' } },
        layout: { rows: [{ blocks: ['now', 'same', 'earlier'] }, { blocks: ['one', 'several'] }] },
        blocks: {
            ...{ now: tiles('this_month'), same: tiles('this_month'), earlier: tiles('previous_month') },
            one: text('{{tile.now.orders}} and {{tile.same.orders}}'),
            several: text('{{tile.now.orders}} after {{tile.earlier.orders}}'),
        },
    })!;
    const answer = (window: QueryWindow) => {
        const range = windowRange(window, TODAY);
        return {
            status: 'ok',
            result: {
                columns: [{ name: 'orders', kind: 'number', role: 'measure' }],
                rows: [],
                totals: { orders: 84 },
                window: { label: windowLabel(window), ...range, partial: TODAY <= range.to },
                today: TODAY,
                warnings: [],
            },
        };
    };
    const blocks = { now: answer('this_month'), same: answer('this_month'), earlier: answer('previous_month') };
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
    const under = (name: string) =>
        [...host.querySelectorAll(`[data-block="${name}"] [data-slot="block-dates"]`)].map((line) =>
            line.textContent!.replaceAll(/\s/g, ' '),
        );
    expect(host.querySelector('[data-block="several"]')!.textContent).toContain('84 after 84');
    expect([under('one'), under('several')]).toEqual([['December 1 – 10, so far.'], []]);
    // A tile's days are in its card, not under it.
    const line = host.querySelector('[data-block="earlier"] .data-tile [data-slot="tile-recorded"]');
    expect(line!.textContent!.replaceAll(/\s/g, ' ')).toBe('November 1 – 30.');
    expect(under('earlier')).toEqual([]);
});

it('keeps “Its own dates” for a page with a range that the block doesn’t follow', () => {
    const said = days('this_month', { dates: true });
    expect([said.table, said.bars, said.words]).toEqual(Array(3).fill(['Its own dates: this month']));
});

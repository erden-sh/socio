// @vitest-environment jsdom
/** A level on a dashboard: it says that it is as it is now, whatever dates the page shows. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';

import { DashboardBlocks } from '@socio/plugin-ui/blocks';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';

let root: Root | undefined;
afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.replaceChildren();
});

const source = { orders: { dataset: 'ds', table: 'orders' } };
const count = { source: 'orders', measures: [{ name: 'orders', op: 'count' }] };
const def = readDashboardDefinition({
    schema: 1,
    title: 'Acme',
    sources: source,
    parameters: [{ name: 'range', kind: 'window', label: 'Dates', default: 'ytd', remember: 'url' }],
    layout: { rows: [{ blocks: ['open'] }, { blocks: ['words'] }] },
    blocks: {
        open: {
            type: 'tiles',
            title: 'Open orders',
            query: count,
            tiles: [{ label: 'Open orders', measure: 'orders' }],
        },
        words: { type: 'text', title: 'Words', markdown: 'There are {{tile.open.orders}} open orders.' },
    },
})!;
const result = {
    columns: [{ name: 'orders', kind: 'number', role: 'measure' }],
    rows: [{ values: { orders: 224 } }],
    totals: { orders: 224 },
    warnings: [],
};

const lines = (range: unknown, dateless?: string[], answer: object = { status: 'ok', result }) => {
    const host = document.createElement('div');
    document.body.append(host);
    act(() => root?.unmount());
    root = createRoot(host);
    act(() =>
        root!.render(
            <DashboardBlocks
                def={def}
                run={
                    {
                        schema: 1,
                        version: 1,
                        params: { range },
                        // Still the last day of the year there.
                        timeZone: 'America/New_York',
                        at: Date.parse('2027-01-01T03:00:00Z'),
                        blocks: { open: answer },
                        checks: [],
                    } as never
                }
                dates
                {...(dateless ? { dateless } : {})}
                open={{}}
                onOpen={() => undefined}
                loadDetail={() => Promise.reject(new Error('No rows open here.'))}
            />,
        ),
    );
    return [...host.querySelectorAll('[data-slot="block-dates"]')].map((line) => line.textContent);
};

it('says so under its figure and under a text that quotes it, and more where the dates leave today out', () => {
    expect(lines('ytd', ['open'])).toEqual(['Now', 'Now']);
    expect(lines('previous_month', ['open'])).toEqual(['Now, not for the dates above', 'Now, not for the dates above']);
    // December 31 is today there, and no longer in UTC.
    expect(lines({ between: ['2026-12-01', '2026-12-31'] }, ['open'])).toEqual(['Now', 'Now']);
    // Nothing to say it of.
    expect(lines('previous_month', ['open'], { status: 'no_access', source: 'open_orders' })).toEqual([]);
});

it('calls no dates a block’s own on a dashboard without a range, whether or not a level is beside it', () => {
    const month = { ...count, time: { field: 'placed_on' }, window: 'this_month' };
    const tiles = (query: object) => ({
        ...{ type: 'tiles', title: 'Orders', query, tiles: [{ label: 'Orders', measure: 'orders' }] },
    });
    const without = readDashboardDefinition({
        ...{ schema: 1, title: 'Acme', sources: source },
        layout: { rows: [{ blocks: ['open', 'month', 'words'] }] },
        blocks: {
            open: tiles(count),
            month: tiles(month),
            words: { type: 'text', title: 'Words', markdown: '{{tile.month.orders}} this month.' },
        },
    })!;
    const answer = { status: 'ok', result };
    const host = document.createElement('div');
    root = createRoot(host);
    act(() =>
        root!.render(
            <DashboardBlocks
                def={without}
                run={
                    {
                        ...{
                            schema: 1,
                            version: 1,
                            params: {},
                            timeZone: 'UTC',
                            at: Date.parse('2026-12-10T12:00:00Z'),
                        },
                        ...{ blocks: { open: answer, month: answer }, checks: [] },
                    } as never
                }
                dateless={['open']}
                open={{}}
                onOpen={() => undefined}
                loadDetail={() => Promise.reject(new Error('No rows open here.'))}
            />,
        ),
    );
    expect([...host.querySelectorAll('[data-slot="block-dates"]')].map((one) => one.textContent)).toEqual(['Now']);
});

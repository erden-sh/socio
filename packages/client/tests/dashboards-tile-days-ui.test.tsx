// @vitest-environment jsdom
/** The days under a tile's figure: said where they aren't just those that the page says over it. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';

import { DashboardBlocks } from '@socio/plugin-ui/blocks';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import { type ClosedRange, windowLabel, windowRange } from '@socio/shared/dataset-query/dates';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';

let root: Root | undefined;
afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.replaceChildren();
});

const TODAY = '2026-12-10';
const LAST_90: QueryWindow = { last_n: { count: 90, unit: 'day' } };

/** What a tile says beside its name, and under its figure. `own`: its own dates, for one that doesn't follow the page's. */
function tile(range: QueryWindow, { own, above }: { own?: QueryWindow; above?: ClosedRange | undefined }) {
    const def = readDashboardDefinition({
        schema: 1,
        title: 'Acme',
        sources: { orders: { dataset: 'ds', table: 'orders' } },
        parameters: [{ name: 'range', kind: 'window', label: 'Dates', default: 'ytd', remember: 'url' }],
        layout: { rows: [{ blocks: ['orders'] }] },
        blocks: {
            orders: {
                type: 'tiles',
                title: 'Orders',
                query: {
                    source: 'orders',
                    measures: [{ name: 'orders', op: 'count' }],
                    time: { field: 'ordered_on' },
                    window: own ?? { $param: 'range' },
                },
                tiles: [{ label: 'Orders', measure: 'orders' }],
            },
        },
    })!;
    const of = own ?? range;
    const days = windowRange(of, TODAY);
    const window = { label: windowLabel(of), ...days, partial: days.from <= TODAY && TODAY <= days.to };
    const result = {
        columns: [{ name: 'orders', kind: 'number', role: 'measure' }],
        rows: [],
        totals: { orders: 84 },
        window,
        today: TODAY,
        warnings: [],
    };
    const host = document.createElement('div');
    document.body.append(host);
    act(() => root?.unmount());
    root = createRoot(host);
    const at = Date.parse(`${TODAY}T12:00:00Z`);
    const run = { params: { range }, timeZone: 'UTC', at, blocks: { orders: { status: 'ok', result } }, checks: [] };
    act(() =>
        root!.render(
            <DashboardBlocks
                def={def}
                run={{ schema: 1, version: 1, ...run } as never}
                dates
                {...(above ? { rangeDays: above } : {})}
                open={{}}
                onOpen={() => undefined}
                loadDetail={() => Promise.reject(new Error('No rows open here.'))}
            />,
        ),
    );
    return [
        host.querySelector('.tile-label')!.textContent!.replace('Orders', ''),
        host.querySelector('[data-slot="tile-recorded"]')?.textContent?.replaceAll(/\s/g, ' '),
    ];
}

const page = (range: QueryWindow, today = TODAY) => ({ above: windowRange(range, today) });

it.each<[string, QueryWindow, Parameters<typeof tile>[1], [string, string | undefined]]>([
    ['the page’s last 90 days', LAST_90, page(LAST_90), ['', undefined]],
    ['the page’s month, which isn’t over', 'this_month', page('this_month'), ['Partial', undefined]],
    [
        'fewer days than the page says, whose dates end later',
        { between: ['2026-12-01', '2027-01-31'] },
        page({ between: ['2026-12-01', '2027-01-31'] }),
        ['Partial', 'December 1 – 10, so far.'],
    ],
    ['dates of its own', LAST_90, { own: 'this_month', ...page(LAST_90) }, ['Partial', 'December 1 – 10, so far.']],
    [
        'dates of its own that happen to be the page’s',
        LAST_90,
        { own: LAST_90, ...page(LAST_90) },
        ['', 'September 12 – December 10.'],
    ],
    // A page left open: it says today's 90 days over yesterday's figures.
    ['the day before', LAST_90, page(LAST_90, '2026-12-11'), ['', 'September 12 – December 10.']],
    // Another range was asked for, and its figures are on their way.
    ['the range before', LAST_90, page('this_month'), ['', 'September 12 – December 10.']],
    ['a page that says no dates, as a preview', LAST_90, {}, ['', 'September 12 – December 10.']],
])('of %s', (_, range, more, said) => {
    expect(tile(range, more)).toEqual(said);
});

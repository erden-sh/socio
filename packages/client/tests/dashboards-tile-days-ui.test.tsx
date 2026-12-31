// @vitest-environment jsdom
/** The days under a tile's figure: said where they aren't just those that the page says over it. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';

import { DashboardBlocks } from '@socio/plugin-ui/blocks';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import { comparedRange } from '@socio/shared/dashboards/metric-compare';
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

/** What the figure is compared with: the column's name after it, its window's label, and what else the answer says. */
interface Against {
    as: string;
    label: string;
    days?: ClosedRange;
    ofDay?: true;
    called?: string;
}

/** What a tile says beside its name, and under its figure. `own`: its own dates, for one that doesn't follow the page's. */
function tile(
    range: QueryWindow,
    { own, above, against }: { own?: QueryWindow; above?: ClosedRange | undefined; against?: Against },
) {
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
                tiles: [
                    {
                        ...{ label: 'Orders', measure: 'orders' },
                        ...(against ? { comparison: `orders:${against.as}`, showPrevious: true } : {}),
                        ...(against?.called ? { comparisonLabel: against.called } : {}),
                    },
                ],
            },
        },
    })!;
    const of = own ?? range;
    const days = windowRange(of, TODAY);
    const window = { label: windowLabel(of), ...days, partial: days.from <= TODAY && TODAY <= days.to };
    const result = {
        columns: [
            { name: 'orders', kind: 'number', role: 'measure' },
            ...(against
                ? [
                      {
                          ...{ name: `orders:${against.as}`, kind: 'number', role: 'measure', window: against.label },
                          ...(against.ofDay ? { ofDay: true } : {}),
                      },
                  ]
                : []),
        ],
        rows: [],
        totals: { orders: 84, ...(against ? { [`orders:${against.as}`]: 80 } : {}) },
        window,
        ...(against?.days ? { windows: [{ label: against.label, ...against.days, partial: false }] } : {}),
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
        ...(against ? [host.querySelector('.tile-line')!.textContent!.replaceAll(/\s/g, ' ')] : []),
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

const previous = (window: QueryWindow, compare: 'previous' | 'previous_year' = 'previous'): Against => ({
    ...{ as: compare, label: compare === 'previous' ? 'previous_period' : compare },
    days: comparedRange(window, compare, TODAY)!,
});
const november = { as: 'previous_month', label: 'previous_month', days: { from: '2026-11-01', to: '2026-11-30' } };
const winter: QueryWindow = { between: ['2026-02-10', '2026-04-30'] };

it.each<[string, QueryWindow, Against, string]>([
    [
        'as many days of the month before, for a month that isn’t over',
        'this_month',
        previous('this_month'),
        'Nov 1 – 10',
    ],
    // The author named both periods: the figure's own ten days stand beside these thirty.
    ['all of the month before, where its author named that', 'this_month', november, 'Nov 1 – 30'],
    ['the 90 days before', LAST_90, previous(LAST_90), 'Jun 14 – Sep 11'],
    ['the same days a year earlier', LAST_90, previous(LAST_90, 'previous_year'), 'Sep 12 – Dec 10, 2025'],
    ['days in two years', winter, previous(winter), 'Nov 22, 2025 – Feb 9, 2026'],
    ['as its author calls it', 'this_month', { ...november, called: 'than in November' }, 'than in November'],
    [
        'by name, where the answer has no days',
        'this_month',
        { ...november, days: undefined } as never,
        'previous month',
    ],
    // A level is of the last night alone, not of all these days.
    ['by name, for a level', LAST_90, { ...previous(LAST_90), ofDay: true }, 'previous'],
])('says what a figure is compared with: %s', (_, range, against, days) => {
    const [, , line] = tile(range, { against, ...page(range) });
    expect(line).toBe(`Up5.0%${against.called ? '' : 'vs '}${days}(80)`);
});

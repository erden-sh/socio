// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { DashboardBlocks, StatTile } from '@socio/plugin-ui/blocks';
import type { ReadDefinition } from '@socio/shared/dashboards/definition';
import type { SpecColumn, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import type { NotSampled } from '@socio/shared/metrics/samples';

// A level's past figures on a dashboard: the day one is from when that isn't its
// period's last, or why there is none, on every kind of block that shows one.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let root: Root | undefined;
let host: HTMLDivElement;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
});
afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    host.remove();
});
function render(node: ReactNode) {
    root ??= createRoot(host);
    act(() => root!.render(<main>{node}</main>));
    return host;
}

const usd = { kind: 'currency', currency: 'USD', role: 'measure' } as const;
const OPEN: SpecColumn = { name: 'open', measure: 'open', ...usd };
const BEFORE: SpecColumn = { ...OPEN, name: 'open:previous_month', window: 'previous_month' };
const NOVEMBER = { label: 'between', from: '2026-11-01', to: '2026-11-30', partial: false };

const answer = (columns: SpecColumn[], rows: SpecRow[], more: Partial<SpecResult> = {}): SpecResult => ({
    ...{ engine: 'sqlite', columns, rows, totals: null, truncated: false, timeZone: 'UTC', today: '2026-12-10' },
    ...{ sourceRange: { from: '2026-11-01', to: '2026-11-30' }, at: 1, cached: false, window: NOVEMBER },
    ...more,
});
const on = (sampledOn: string) => ({ open: { sampledOn } });
const none = (notSampled: NotSampled = {}) => ({ open: { notSampled } });

const tile = (total: number | null, more: Partial<SpecResult> = {}, comparison?: string) =>
    render(
        <StatTile
            label="Open orders"
            measure="open"
            result={answer([OPEN, BEFORE], [], { totals: { open: total, 'open:previous_month': 70_000 }, ...more })}
            {...(comparison ? { comparison, comparisonLabel: 'vs previous month' } : {})}
        />,
    ).querySelector('.data-tile')!;

it('says on a tile which day its figure is from, or why there is none', () => {
    expect(tile(81_200).textContent).toBe('Open orders$81,200');
    expect(tile(81_200, { totalsRecorded: on('2026-11-28') }).textContent).toBe(
        'Open orders$81,200Recorded on November 28.',
    );
    // A ratio is of all its dates, and only uses a figure of that day.
    expect(tile(81_200, { totalsRecorded: { open: { sampledOn: '2026-11-28', ofPart: true } } }).textContent).toBe(
        'Open orders$81,200Uses a figure recorded on November 28.',
    );
    const why = (note: NotSampled, more: Partial<SpecResult> = {}) =>
        tile(null, { totalsRecorded: none(note), ...more }).querySelector('.block-state')!.textContent;
    expect(why({ last: '2026-11-03' })).toBe('Not recorded at the end of November. Last recorded November 3.');
    expect(why({ since: '2026-12-01' })).toBe('Kept since December 1.');
    expect(why({}, { window: { ...NOVEMBER, from: '2026-11-30' } })).toBe('Not recorded that day.');
    expect(why({}, { window: { ...NOVEMBER, from: '2026-11-20' } })).toBe('Not recorded at the end of this period.');
    expect(why({}, { window: { ...NOVEMBER, from: '2025-01-01', to: '2025-12-31' } })).toBe(
        'Not recorded at the end of 2025.',
    );
    expect(why({ why: 'timed_out' })).toBe('Not recorded: reading it took too long.');
    expect(why({ why: 'unit_changed' })).toBe('Not recorded: its unit changed and its owner hasn’t confirmed it.');
    expect(why({ why: 'owner_left' })).toBe('Not recorded: its owner had left.');
    expect(why({ why: 'owner_no_access' })).toBe('Not recorded: its owner could no longer read the data.');
    expect(why({ never: 'filtered' })).toBe('Not recorded for a part of the rows: only for all of them.');
});

it('says on a tile when the figure it is compared with is of another day, or missing', () => {
    const windows = [{ label: 'previous_month', from: '2026-10-01', to: '2026-10-31', partial: false }];
    const before = (note: object, value: number | null) =>
        [
            ...tile(
                77_000,
                {
                    windows,
                    totals: { open: 77_000, 'open:previous_month': value },
                    totalsRecorded: { 'open:previous_month': note } as SpecResult['totalsRecorded'],
                },
                'open:previous_month',
            ).querySelectorAll('.tile-line'),
        ].map((line) => line.textContent);
    expect(before({ sampledOn: '2026-10-29' }, 70_000)).toEqual([
        'Up10.0%vs previous month',
        'Compared with the figure recorded on October 29.',
    ]);
    expect(before({ notSampled: {} }, null)).toEqual(['Nothing to compare with. Not recorded at the end of October.']);
});

it('says whose days they are only where the dashboard has another zone, and binds a figure with its day', () => {
    const def = {
        ...{ schema: 1, title: 'Acme', sources: {} },
        layout: { rows: [{ blocks: ['open'] }, { blocks: ['words'] }] },
        blocks: {
            open: { type: 'tiles', title: 'Now', query: {}, tiles: [{ label: 'Open orders', measure: 'open' }] },
            words: { type: 'text', title: 'Words', markdown: 'There were {{ tile.open.open }} open.' },
        },
    } as unknown as ReadDefinition;
    const draw = (more: Partial<SpecResult>) =>
        render(
            <DashboardBlocks
                def={def}
                run={
                    {
                        ...{ params: {}, timeZone: 'UTC', checks: [], at: 1 },
                        blocks: {
                            open: {
                                status: 'ok',
                                result: answer([OPEN], [], {
                                    totals: { open: 81_200 },
                                    totalsRecorded: on('2026-11-28'),
                                    ...more,
                                }),
                            },
                        },
                    } as never
                }
                loadDetail={() => Promise.reject(new Error('none'))}
                open={{}}
                onOpen={() => undefined}
            />,
        );
    draw({});
    expect(host.querySelector('.block-prose')!.textContent).toBe('There were $81,200 (Nov 28) open.');
    expect(host.querySelector('[data-slot="block-recorded-zone"]')).toBeNull();
    draw({ recordedZone: 'America/New_York' });
    expect(host.querySelector('[data-slot="block-recorded-zone"]')!.textContent).toBe(
        'Days are in the workspace’s time zone, Eastern Time.',
    );
    // Zones whose rules have changed: named by the ones they have now.
    for (const [recordedZone, name] of [
        ['Europe/Kyiv', 'Eastern European Time'],
        ['Europe/Lisbon', 'Western European Time'],
    ] as const) {
        draw({ recordedZone });
        expect(host.querySelector('[data-slot="block-recorded-zone"]')!.textContent).toBe(
            `Days are in the workspace’s time zone, ${name}.`,
        );
    }
    draw({ recordedZone: 'UTC' });
    expect(host.querySelector('[data-slot="block-recorded-zone"]')!.textContent).toBe(
        'Days are in the workspace’s time zone, UTC.',
    );
});

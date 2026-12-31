import { createElement as h, type ReactNode } from 'react';
import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import type { DashboardNotes, DashboardResponse } from '@socio/shared/dashboards/api';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import type { ShownRun } from '@socio/shared/dashboards/kept';

import { UnrecordedMetrics } from '../../src/screens/dashboard-unrecorded';
import { unrecordedLines } from '../../src/shell/dashboard-unrecorded';
import type { DashboardReadState } from '../../src/sync/dashboard-reader';
import { en } from '../helpers/words';

// Above a dashboard's figures: its metrics that aren't recorded each night any more, whether or not the person has
// metrics, and whether what the screen shows is up to date.

vi.mock('react-native', () => ({
    View: ({ children }: { children: ReactNode }) => h('View', null, children),
}));
vi.mock('../../src/ui', () => ({ Banner: 'Banner', Button: 'Button', Text: 'Text' }));
vi.mock('../../src/i18n/use-t', async () => {
    const words = await import('../helpers/words');
    return { useSay: () => (line: Parameters<typeof words.en>[0]) => words.en(line) };
});

const definition = readDashboardDefinition({
    schema: 1,
    title: 'Acme',
    sources: { s: { dataset: 'd1', table: 'orders' } },
    layout: { rows: [{ blocks: ['now'] }] },
    blocks: {
        now: {
            type: 'tiles',
            title: 'Now',
            query: { source: 's', measures: [{ name: 'open', op: 'count' }] },
            tiles: [{ measure: 'open', label: 'Open' }],
        },
    },
} as never)!;
const OPEN = { label: 'Open orders', since: '2020-11-30', why: 'owner_left' as const, blocks: ['now'] };
const STOCK = { label: 'Stock', since: '2020-12-02', blocks: ['now'] };
const CREDIT = { label: 'Credit', since: '2020-12-05', why: 'failed' as const, blocks: ['now'] };
const run = { at: 1, checks: [], blocks: { now: { status: 'ok', result: { rows: [] } } } } as unknown as ShownRun;
const state = (unrecorded: DashboardNotes['unrecorded'], more: Partial<DashboardReadState> = {}, metrics?: object) =>
    ({
        ...{ run, running: false, error: null },
        dashboard: {
            schema: 1,
            dashboard: metrics ? { metrics } : { notes: { unrecorded } },
        } as unknown as DashboardResponse,
        ...more,
    }) as DashboardReadState;
const said = (of: DashboardReadState) => unrecordedLines(of, definition).map(en);

const CURRENT =
    'Open orders is up to date, but its nightly history stopped on November 30, 2020, because the owner left.';
const STOPPED = 'The nightly history of Open orders stopped on November 30, 2020, because the owner left.';

it('says since when and why, and that the figure is up to date only where it is', () => {
    expect(said(state([OPEN]))).toEqual([CURRENT]);
    // Offline, being read again, a block that kept its older figures, or none for the person.
    const error = { kind: 'offline' } as DashboardReadState['error'];
    const kept = { ...run, kept: { blocks: { now: 0 }, checks: {} } } as unknown as ShownRun;
    const refused = { ...run, blocks: { now: { status: 'no_access', source: 'orders' } } } as unknown as ShownRun;
    for (const more of [{ error }, { running: true }, { run: kept }, { run: refused }, { run: null, error }]) {
        expect(said(state([OPEN], more))).toEqual([STOPPED]);
    }
    // Not before the first figures, nor of a dashboard whose metrics are all recorded.
    expect([said(state([OPEN], { run: null })), said(state([])), said(state(undefined))]).toEqual([[], [], []]);
});

it('reads an older server’s, which says it in `metrics` alone', () => {
    const { blocks: _, ...told } = OPEN;
    const metrics = { names: {}, blocks: { now: ['open'] }, unrecorded: [{ metric: 'open', ...told }] };
    expect(said(state(undefined, {}, metrics))).toEqual([CURRENT]);
});

it('says several in a line for each day and reason, more than two of them once asked', () => {
    const lines = [
        'The figures below are up to date, but the nightly history of 4 metrics has stopped.',
        'Open orders and Open quotes: since November 30, 2020, the owner left',
        'Stock: since December 2, 2020',
        'Credit: since December 5, 2020, the data couldn’t be read',
    ];
    const four = state([OPEN, { ...OPEN, label: 'Open quotes' }, STOCK, CREDIT]);
    expect(said(four)).toEqual(lines);
    let shown!: ReturnType<typeof create>;
    act(() => {
        shown = create(h(UnrecordedMetrics, { state: four, definition }));
    });
    const text = () =>
        shown.root
            .findAll(({ type }) => type === ('Banner' as never) || type === ('Text' as never))
            .map(({ props }) => props.children as string);
    const more = () => shown.root.findByType('Button' as never).props as { label: string; onPress: () => void };
    expect([text(), more().label]).toEqual([lines.slice(0, 1), 'Show details']);
    act(() => more().onPress());
    expect([text(), more().label]).toEqual([lines, 'Hide details']);
});

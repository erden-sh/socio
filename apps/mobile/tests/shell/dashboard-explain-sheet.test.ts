import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
    DASHBOARD_ROUTE_CODES,
    type DashboardMetricInfo,
    type DashboardResponse,
    type DashboardRunResponse,
} from '@socio/shared/dashboards/api';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import type { DashboardExplainResponse, ExplainedFigure, ExplainedRead } from '@socio/shared/dashboards/explain';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { MetricUnit } from '@socio/shared/metrics/units';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { type Line, say, type Translate } from '../../src/i18n/words';
import { DashboardBlock } from '../../src/screens/dashboard-blocks';
import { useExplainSheet } from '../../src/screens/dashboard-explain';
import { dashboardBlocks } from '../../src/shell/dashboards';
import type { DashboardExplained, DashboardReader, DashboardReadState } from '../../src/sync/dashboard-reader';
import { DashboardSourceError } from '../../src/sync/dashboard-source';

// "How it's worked out" on the phone, from the tap on a tile to the sheet: what a person reads, in order.

interface Host {
    children?: ReactNode;
}
vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        ...Object.fromEntries(['View', 'Pressable', 'ActivityIndicator', 'ScrollView'].map((n) => [n, host(n)])),
        Platform: { OS: 'ios' },
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    };
});
vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Defs: 'Defs',
    LinearGradient: 'LinearGradient',
    Rect: 'Rect',
    Stop: 'Stop',
}));
vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return { AppSymbol: host('AppSymbol'), Button: host('Button'), Text: host('Text') };
});
vi.mock('../../src/ui/use-announcement', () => ({ useAnnouncement: () => {} }));
vi.mock('../../src/theme/scheme', () => ({
    useScheme: () => 'light',
    useColors: () => new Proxy({}, { get: () => '#000' }),
}));
vi.mock('../../src/i18n/use-t', () => ({ useSay: () => en }));
vi.mock('../../src/screens/chat-markdown', () => ({ MarkdownBlock: () => null }));
vi.mock('../../src/screens/dashboard-chart', () => ({ DashboardChart: () => null, Sparkline: () => null }));
/** The sheet the screen shows, and what a swipe down does. */
let sheet: { title: string; body: ReactNode } | null = null;
let swipe = () => {};
vi.mock('../../src/screens/route-sheet', () => ({
    useRouteSheet: (content: typeof sheet, onDismiss: () => void) => {
        sheet = content;
        swipe = onDismiss;
    },
}));

const { i18n } = createAppI18n('en-US', BUNDLED);
const t: Translate = (key, options) => i18n.t(key, options as never) as unknown as string;
function en(line: Line) {
    return typeof line === 'string' ? line : say(t, line);
}

const USD: MetricUnit = { unit: 'money', currency: 'USD', minorUnits: true, basis: 'collected' };
const COUNT: MetricUnit = { unit: 'number' };
const info = (label: string, more: Partial<DashboardMetricInfo> = {}): DashboardMetricInfo => ({
    ...{ version: 2, label, meaning: `What ${label} means.`, unit: COUNT, ownerUserId: 'ada', reads: true },
    ...more,
});
const NOVEMBER = { from: '2026-11-01', to: '2026-11-30', partial: false };
const DAYS = 'Nov 1\u2009–\u2009Nov 30, 2026';

let names: Record<string, DashboardMetricInfo | { version: number; gone: true }>;
let answer: DashboardExplained | null;
let asked: string[];
let state: DashboardReadState;

/** A dashboard with one block of tiles, one per metric, and its run's answer. */
function show(metrics: string[], result: Partial<SpecResult> | 'no_access', more: Partial<DashboardReadState> = {}) {
    const definition = readDashboardDefinition({
        ...{ schema: 1, title: 'Acme', layout: { rows: [{ blocks: ['kpis'] }] } },
        sources: { s: { dataset: 'd1', table: 'orders' } },
        blocks: {
            kpis: {
                ...{ type: 'tiles', title: 'Figures' },
                query: { source: 's', measures: [{ name: 'n', op: 'count' }], window: 'previous_month' },
                tiles: metrics.map((measure) => ({ measure, label: measure === 'net' ? 'Net sales' : measure })),
            },
        },
    });
    const columns = metrics.map((name) => ({
        ...{ name, role: 'measure' as const },
        ...(name === 'net' ? { kind: 'currency' as const, currency: 'USD', minorUnits: true } : { kind: 'number' }),
    }));
    const block =
        result === 'no_access'
            ? { status: 'no_access', source: '' }
            : { status: 'ok', result: { columns, rows: [], today: '2026-12-10', window: NOVEMBER, ...result } };
    const run = { schema: 1, version: 1, params: {}, timeZone: 'UTC', checks: [], at: 1, blocks: { kpis: block } };
    state = {
        dashboard: { dashboard: { metrics: { names, blocks: { kpis: metrics } } } } as unknown as DashboardResponse,
        definition,
        run: run as unknown as DashboardRunResponse,
        ...{ params: {}, asked: null, running: false, error: null, open: {}, details: {} },
        ...more,
    } as DashboardReadState;
}

/** `asked`: one per question, to be settled by `settle` where `answer` is null. */
const reader = {
    explain: (block: string, metric: string, signal: AbortSignal) => {
        asked.push(`${block}.${metric}`);
        signals.push(signal);
        return answer === null ? new Promise((settled) => (settleLast = settled)) : Promise.resolve(answer);
    },
    names: async () => people,
    refresh: async () => void (refreshes += 1),
} as unknown as DashboardReader;
let signals: AbortSignal[];
let settleLast: (answer: DashboardExplained) => void;
let people: Record<string, string>;
let refreshes: number;
const settle = (with_: DashboardExplained) => act(async () => settleLast(with_));

let explainNow: ReturnType<typeof useExplainSheet>;
function Page(): ReactNode {
    const explain = useExplainSheet(reader, state);
    explainNow = explain;
    const views = dashboardBlocks({
        definition: state.definition!,
        run: state.run,
        ...{ failed: null, now: 1, open: {}, details: {} },
        metrics: state.dashboard?.dashboard.metrics,
    });
    const actions = { toggleRow: () => {}, retryRow: () => {}, openWeb: () => {}, explain };
    // The sheet's body stays mounted while it is open, as the sheet's route keeps it.
    return [
        ...views.map((view) => h(DashboardBlock, { key: view.name, view, actions })),
        h(Sheet, { key: 'sheet' }, sheet?.body),
    ];
}
const Sheet = ({ children }: Host) => children;

let page: ReactTestRenderer;
async function open() {
    await act(async () => {
        page = create(h(Page));
    });
}
/** The dashboard changed under the open sheet. */
const update = () => act(async () => page.update(h(Page)));
const find = (root: ReactTestInstance, id: string) =>
    root.findAll((node) => typeof node.type === 'string' && node.props.testID === id)[0];
async function tap(id: string) {
    await act(async () => find(page.root, id)!.props.onPress());
}
/** What the open sheet says, from top to bottom. */
const read = () =>
    page.root
        .findByType(Sheet)
        .findAll((node) => ['Text', 'Button'].includes(node.type as unknown as string))
        .map((node): string => node.props.label ?? [node.props.children].flat().join(''));
const tryAgain = () =>
    act(async () => page.root.findAll(({ props }) => props.label === 'Try again')[0]!.props.onPress());

const readOf = (more: Partial<ExplainedRead> = {}): ExplainedRead => ({
    ...{ metric: 'net', version: 2, label: 'Net sales', meaning: '', unit: USD, ownerUserId: 'ada', kind: 'flow' },
    ...{ value: 125_050, arithmetic: { sub: ['payments', 'refunds'] } },
    measures: [
        { name: 'payments', op: 'sum', value: 150_050, unit: USD, rows: 126 },
        { name: 'refunds', op: 'sum', value: 25_000, unit: USD, rows: 12 },
    ],
    data: { dataset: 'd1', name: 'Acme shop', table: 'payments' },
    datedBy: ['paid_on'],
    leftOut: [{ label: 'Test orders', rows: 3, value: 4_200 }],
    definition: {} as never,
    ...more,
});
const figure = (reads: ExplainedRead[], more: Partial<ExplainedFigure> = {}): ExplainedFigure => ({
    status: 'ok',
    value: reads[0]!.value,
    range: { from: NOVEMBER.from, to: NOVEMBER.to },
    timeZone: 'UTC',
    reads,
    at: Date.parse('2026-12-10T12:00:00Z'),
    ...more,
});
function ready(metric: string, of: DashboardExplainResponse['answer'], changed = false): DashboardExplained {
    const { version, label, meaning, unit, ownerUserId } = names[metric] as DashboardMetricInfo;
    const words = { metric, version, label, meaning, ownerUserId, ...(unit ? { unit } : {}) };
    return { status: 'ready', changed, response: { schema: 1, version: 1, metric: words, answer: of } };
}

beforeEach(() => {
    names = { net: info('Net sales', { unit: USD }), open: info('Open orders') };
    [answer, asked, signals, sheet, refreshes] = [null, [], [], null, 0];
    people = { ada: 'Ada', bob: 'Bob' };
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(() => act(() => page.unmount()));

const offline: DashboardExplained = { status: 'failed', error: new DashboardSourceError('offline', 'no answer') };
const OFFLINE = ['Couldn’t reach the server. Showing how this is worked out needs a connection.', 'Try again'];
const WORKED_OUT = [
    ...['Net sales · Collected', '$1,251', DAYS, 'What Net sales means.'],
    ...['Payments (126 rows)', '$1,500.50', 'Refunds (12 rows)', '-$250.00', 'Net sales', '$1,250.50'],
    ...['Data', 'Acme shop, table payments', 'Dated by', 'paid_on'],
    ...['Left out', 'Test orders (3 rows, $42.00)', 'Owned by', 'Ada'],
];
const NO_ACCESS = [
    ...['Net sales'],
    'The data behind this figure is no longer available, or you don’t have access to it, so the figure and its formula aren’t shown. Ada defined it.',
    ...['What Net sales means.', 'Owned by', 'Ada', 'Version', '2'],
];

it('opens from a tile, which is a button that says what a tap does, and asks only then', async () => {
    show(['net'], { totals: { net: 125_050 } });
    await open();
    const tile = find(page.root, 'dashboard-tile-kpis-0')!.props;
    expect([tile.accessibilityRole, tile.accessibilityLabel, tile.accessibilityHint]).toEqual([
        ...['button', 'Net sales, $1,251', 'Shows how it’s worked out.'],
    ]);
    expect([sheet, asked]).toEqual([null, []]);
    await tap('dashboard-tile-kpis-0');
    expect(sheet!.title).toBe('How it’s worked out');
    await settle(ready('net', figure([readOf()])));
    expect(read()).toEqual(WORKED_OUT);
    expect(asked).toEqual(['kpis.net']);
});

it('says a row’s name whole, however long, which its table may cut', async () => {
    const who = 'Acme Distribution of Garden Goods, East and the Islands beyond it';
    show(['net'], {
        columns: [
            { name: 'who', role: 'group', kind: 'text' },
            { name: 'net', role: 'measure', kind: 'currency', currency: 'USD', minorUnits: true },
        ],
        rows: [{ values: { who, net: 125_050 } }],
    });
    await open();
    await act(async () => explainNow('kpis', 'net', { key: JSON.stringify([who]), column: 'who', title: who }));
    expect(asked).toEqual(['kpis.net']);
    const [heading] = page.root
        .findByType(Sheet)
        .findAll((node) => (node.type as unknown) === 'Text' && node.props.accessibilityRole === 'header');
    expect([heading!.props.children].flat().join('')).toContain(who);
    expect(heading!.props.numberOfLines).toBeUndefined();
});

it('takes its question back when it is swiped down', async () => {
    show(['net'], { totals: { net: 125_050 } });
    await open();
    await tap('dashboard-tile-kpis-0');
    expect(signals.map(({ aborted }) => aborted)).toEqual([false]);
    act(() => swipe());
    expect([sheet, read()]).toEqual([null, []]);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
});

it('leaves a tile without a metric, or on a server without metrics, as it was', async () => {
    show(['net'], { totals: { net: 1 } });
    names.net = { version: 2, gone: true };
    await open();
    const tile = find(page.root, 'dashboard-tile-kpis-0')!;
    expect([tile.type, tile.props.onPress]).toEqual(['View', undefined]);
});

it('gives someone without access the name, meaning, owner and version alone, from the block’s own line', async () => {
    names.net = info('Net sales', { reads: false, unit: undefined as never });
    show(['net'], 'no_access');
    await open();
    await tap('dashboard-block-kpis-explain');
    // The same before the server answers, and offline.
    expect(read()).toEqual(NO_ACCESS);
    await settle(offline);
    expect(read()).toEqual(NO_ACCESS);
    await update();
    expect(read()).toEqual(NO_ACCESS);
});

it.each([
    ['a run', () => show(['net'], 'no_access')],
    ['the metric’s own words', () => (names.net = info('Net sales', { unit: USD, reads: false }))],
])('takes the figure and its calculation away once %s says that access is lost', async (_, lose) => {
    show(['net'], { totals: { net: 125_050 } });
    await open();
    await tap('dashboard-tile-kpis-0');
    await settle(ready('net', figure([readOf()])));
    expect(read()).toEqual(WORKED_OUT);
    lose();
    await update();
    expect(read()).toEqual(NO_ACCESS);
    // Asked again, since the figure from before is no answer any more; what this says stands.
    expect(asked).toHaveLength(2);
    await settle(ready('net', { status: 'no_access', source: 'd1' }));
    expect(read()).toEqual(NO_ACCESS);
});

it('drops an answer still out when access is lost', async () => {
    show(['net'], { totals: { net: 125_050 } });
    await open();
    await tap('dashboard-tile-kpis-0');
    const late = settleLast;
    show(['net'], 'no_access');
    await update();
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, false]);
    await act(async () => late(ready('net', figure([readOf()]))));
    expect(read()).toEqual(NO_ACCESS);
});

it('waits for the server where the block can’t be read for another of its metrics', async () => {
    names.open = info('Open orders', { reads: false });
    show(['net', 'open'], 'no_access');
    await open();
    await tap('dashboard-block-kpis-explain');
    expect(read()).toContain('Working it out…');
    expect(read().join()).not.toContain('You don’t have access');
});

it('shows what the phone has while it waits, and offline says that the rest takes a connection', async () => {
    show(['open', 'net'], { totals: { open: 412, net: 1 }, totalsRecorded: { open: { sampledOn: '2026-11-28' } } });
    people = {};
    await open();
    await tap('dashboard-tile-kpis-0');
    const kept = ['Open orders', '412', DAYS, 'Recorded on November 28.', 'What Open orders means.'];
    // Several metrics: which one is a choice.
    expect(read()).toEqual(['Open orders', 'Net sales', ...kept, 'Working it out…']);
    await settle(offline);
    expect(read()).toEqual(['Open orders', 'Net sales', ...kept, ...OFFLINE]);
    // Back online, Try again brings the calculation, and the name that couldn't be read either.
    people = { ada: 'Ada' };
    await tryAgain();
    expect(read()).toEqual(['Open orders', 'Net sales', ...kept, 'Working it out…', 'Owned by', 'Ada']);
    expect([asked, refreshes]).toEqual([['kpis.open', 'kpis.open'], 0]);
    // Another metric of the block: its own question, in place of this one.
    await tap('dashboard-explain-choice-net');
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, true, false]);
    await settle(ready('net', figure([readOf()])));
    expect(read()).toEqual(['Open orders', 'Net sales', ...WORKED_OUT]);
});

it('reads the dashboard again first where it has no figures to ask about', async () => {
    show(['net'], { totals: { net: 125_050 } });
    await open();
    await tap('dashboard-tile-kpis-0');
    await settle(ready('net', figure([readOf()])));
    // Saved anew meanwhile, and its run got no answer.
    const { run } = state;
    state = { ...state, run: null, error: new DashboardSourceError('offline', 'no answer') };
    await update();
    expect(read()).toEqual(['Net sales · Collected', 'What Net sales means.', ...OFFLINE, 'Owned by', 'Ada']);
    await tryAgain();
    expect([refreshes, asked.length]).toEqual([1, 1]);
    state = { ...state, reading: true };
    await update();
    expect(read()).toContain('Working it out…');
    state = { ...state, run: { ...run!, version: 2 }, error: null, reading: false };
    await update();
    expect(asked).toHaveLength(2);
    await settle(ready('net', figure([readOf()])));
    expect(read()).toEqual(WORKED_OUT);
});

it('says so when the figure is another by now, and closes when the dashboard shows it no more', async () => {
    show(['net'], { totals: { net: 100 } });
    await open();
    await tap('dashboard-tile-kpis-0');
    await settle(ready('net', figure([readOf()]), true));
    expect(read()).toContain('This is now $1,251.');
    show(['net'], { totals: { net: 125_050 } });
    await update();
    expect(read()).toContain('This is now $1,251. The dashboard shows it too.');
    expect(asked).toHaveLength(1);
    names.net = { version: 2, gone: true };
    await update();
    expect(sheet).toBeNull();
});

it('says that figures too old take a reload, without a button, and asks again once they are read again', async () => {
    show(['net'], { totals: { net: 125_050 } });
    await open();
    await tap('dashboard-tile-kpis-0');
    const error = new DashboardSourceError('refused', 'x', 409, DASHBOARD_ROUTE_CODES.drawnTooLongAgo);
    await settle({ status: 'failed', error, at: 1 });
    expect(read()).toContain('Reload the dashboard to see how it’s worked out.');
    expect(read()).not.toContain('Try again');
    expect(asked).toHaveLength(1);
    state = { ...state, run: { ...state.run!, at: 2 } };
    await update();
    expect(asked).toHaveLength(2);
    await settle(ready('net', figure([readOf()])));
    expect(read()).toEqual(WORKED_OUT);
});

import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';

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
                ...{ type: 'tiles', title: 'Figures', query: { source: 's', measures: [{ name: 'n', op: 'count' }] } },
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

const reader = {
    explain: (block: string, metric: string) => {
        asked.push(`${block}.${metric}`);
        return answer === null ? new Promise(() => {}) : Promise.resolve(answer);
    },
    names: async () => ({ ada: 'Ada', bob: 'Bob' }),
} as unknown as DashboardReader;

function Page(): ReactNode {
    const explain = useExplainSheet(reader, state);
    const views = dashboardBlocks({
        definition: state.definition!,
        run: state.run,
        ...{ failed: null, now: 1, open: {}, details: {} },
        metrics: state.dashboard?.dashboard.metrics,
    });
    const actions = { toggleRow: () => {}, retryRow: () => {}, openWeb: () => {}, explain };
    return views.map((view) => h(DashboardBlock, { key: view.name, view, actions }));
}
const Sheet = ({ children }: Host) => children;

let page: ReactTestRenderer;
async function open() {
    await act(async () => {
        page = create(h(Page));
    });
}
const find = (root: ReactTestInstance, id: string) =>
    root.findAll((node) => typeof node.type === 'string' && node.props.testID === id)[0];
async function tap(id: string) {
    await act(async () => find(page.root, id)!.props.onPress());
}
/** What the sheet says, from top to bottom. */
async function read() {
    let drawn!: ReactTestRenderer;
    await act(async () => {
        drawn = create(h(Sheet, null, sheet!.body));
    });
    const texts = drawn.root
        .findAll((node) => ['Text', 'Button'].includes(node.type as unknown as string))
        .map((node) => node.props.label ?? [node.props.children].flat().join(''));
    act(() => drawn.unmount());
    return texts as string[];
}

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
    [answer, asked, sheet] = [null, [], null];
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

it('opens from a tile, which is a button that says what a tap does, and asks only then', async () => {
    show(['net'], { totals: { net: 125_050 } });
    answer = ready('net', figure([readOf()]));
    await open();
    const tile = find(page.root, 'dashboard-tile-kpis-0')!.props;
    expect([tile.accessibilityRole, tile.accessibilityLabel, tile.accessibilityHint]).toEqual([
        ...['button', 'Net sales, $1,251', 'Shows how it’s worked out.'],
    ]);
    expect([sheet, asked]).toEqual([null, []]);
    await tap('dashboard-tile-kpis-0');
    expect(sheet!.title).toBe('How it’s worked out');
    expect(await read()).toEqual([
        ...['Net sales · Collected', '$1,251', DAYS, 'What Net sales means.'],
        ...['Payments (126 rows)', '$1,500.50', 'Refunds (12 rows)', '-$250.00', 'Net sales', '$1,250.50'],
        ...['Data', 'Acme shop, table payments', 'Dated by', 'paid_on'],
        ...['Left out', 'Test orders (3 rows, $42.00)', 'Defined by', 'Ada'],
    ]);
    expect(asked).toEqual(['kpis.net']);
    act(() => swipe());
    expect(sheet).toBeNull();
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
    answer = ready('net', { status: 'no_access', source: 'd1' });
    await open();
    await tap('dashboard-block-kpis-explain');
    const said = [
        ...['Net sales'],
        'You don’t have access to the data behind this figure, so the figure and its formula aren’t shown. Ada defined it; ask them about access.',
        ...['What Net sales means.', 'Defined by', 'Ada', 'Version', '2'],
    ];
    expect(await read()).toEqual(said);
    // The same before the server answers, and offline.
    answer = null;
    expect(await read()).toEqual(said);
});

it('shows what the phone has while it waits, and offline says that the rest takes a connection', async () => {
    show(['open', 'net'], { totals: { open: 412, net: 1 }, totalsRecorded: { open: { sampledOn: '2026-11-28' } } });
    await open();
    await tap('dashboard-tile-kpis-0');
    const kept = ['Open orders', '412', DAYS, 'Recorded on November 28.', 'What Open orders means.'];
    // Several metrics: which one is a choice.
    expect(await read()).toEqual(['Open orders', 'Net sales', ...kept, 'Working it out…', 'Defined by', 'Ada']);
    answer = { status: 'failed', error: new DashboardSourceError('offline', 'no answer') };
    expect(await read()).toEqual([
        ...['Open orders', 'Net sales', ...kept],
        ...['Couldn’t reach the server. Showing how this is worked out needs a connection.', 'Try again'],
        ...['Defined by', 'Ada'],
    ]);
});

it('says so when the figure is another by now, and closes when the dashboard shows it no more', async () => {
    show(['net'], { totals: { net: 100 } });
    answer = ready('net', figure([readOf()]), true);
    await open();
    await tap('dashboard-tile-kpis-0');
    expect(await read()).toContain('This is now $1,251.');
    show(['net'], { totals: { net: 125_050 } });
    await act(async () => page.update(h(Page)));
    expect(await read()).toContain('This is now $1,251. The dashboard shows it too.');
    names.net = { version: 2, gone: true };
    await act(async () => page.update(h(Page)));
    expect(sheet).toBeNull();
});

it('says that figures too old take a reload, without a button, and asks again once they are read again', async () => {
    show(['net'], { totals: { net: 125_050 } });
    await open();
    await tap('dashboard-tile-kpis-0');
    const error = new DashboardSourceError('refused', 'x', 409, DASHBOARD_ROUTE_CODES.drawnTooLongAgo);
    answer = { status: 'failed', error, at: 1 };
    const texts = await read();
    expect(texts).toContain('Reload the dashboard to see how it’s worked out.');
    expect(texts).not.toContain('Try again');
    expect(asked).toHaveLength(1);
    let drawn!: ReactTestRenderer;
    await act(async () => {
        drawn = create(h(Sheet, null, sheet!.body));
    });
    answer = ready('net', figure([readOf()]));
    state = { ...state, run: { ...state.run!, at: 2 } };
    await act(async () => page.update(h(Page)));
    await act(async () => drawn.update(h(Sheet, null, sheet!.body)));
    expect(asked).toHaveLength(3);
    expect(drawn.root.findAll((node) => node.props.testID === 'dashboard-explain-failed')).toEqual([]);
    act(() => drawn.unmount());
});

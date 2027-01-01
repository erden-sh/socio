import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import type { DashboardRunResponse } from '@socio/shared/dashboards/api';
import { readDashboardDefinition, type ReadDefinition } from '@socio/shared/dashboards/definition';
import type { SpecColumn, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { type Line, say, type Translate, type Words } from '../../src/i18n/words';
import { DashboardBlock } from '../../src/screens/dashboard-blocks';
import { type BlockView, dashboardBlocks } from '../../src/shell/dashboards';
import { detailKey } from '../../src/sync/dashboard-reader';
import { createLiveDashboardSource } from '../../src/sync/dashboard-source';

// A balance's past figures on the phone (open quotes at the end of November): each says its day where
// that isn't its period's last, and an empty one why. What is asserted is the text a person reads, in order.

const phone = vi.hoisted(() => ({ fontScale: 1 }));
vi.mock('react-native', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        ...Object.fromEntries(['View', 'Pressable', 'ActivityIndicator', 'ScrollView'].map((n) => [n, host(n)])),
        Animated: { View: host('View'), ScrollView: host('ScrollView'), Value: class {}, event: () => () => {} },
        Platform: { OS: 'ios' },
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: phone.fontScale }),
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
vi.mock('../../src/theme/scheme', () => ({
    useScheme: () => 'light',
    useColors: () => new Proxy({}, { get: () => '#000' }),
}));
vi.mock('../../src/i18n/use-t', () => ({ useSay: () => en }));
vi.mock('../../src/screens/chat-markdown', () => ({ MarkdownBlock: () => null }));
vi.mock('../../src/screens/dashboard-chart', () => ({ DashboardChart: () => null, Sparkline: () => null }));

const { i18n } = createAppI18n('en-US', BUNDLED);
const t: Translate = (key, options) => i18n.t(key, options as never) as unknown as string;
function en(line: Line) {
    return typeof line === 'string' ? line : say(t, line);
}

const NOVEMBER = { label: 'november', from: '2026-11-01', to: '2026-11-30', partial: false };
const OCTOBER = { label: 'previous_period', from: '2026-10-01', to: '2026-10-31', partial: false };
const REGION: SpecColumn = { name: 'region', role: 'group', kind: 'text' };
const MONTH: SpecColumn = { name: 'month', role: 'time', kind: 'date' };
const OPEN: SpecColumn = { name: 'open', role: 'measure', kind: 'number' };
const BEFORE: SpecColumn = { ...OPEN, name: 'open:previous', window: 'previous_period', ofDay: true };
const RATE: SpecColumn = { ...OPEN, name: 'rate' };
const answer = (columns: SpecColumn[], rows: SpecRow[], more: Partial<SpecResult> = {}): SpecResult => ({
    ...{ engine: 'sqlite', columns, rows, totals: null, truncated: false, timeZone: 'UTC', today: '2026-12-10' },
    ...{ window: NOVEMBER, windows: [OCTOBER], sourceRange: { from: null, to: null }, at: 1, cached: false },
    ...more,
});
const on = (sampledOn: string) => ({ sampledOn });

const query = { source: 's', measures: [{ name: 'open', op: 'count' }] };
const columns = [
    { column: 'open', label: 'Open' },
    { column: 'rate', label: 'Sold' },
];
const BLOCKS = {
    tile: {
        type: 'tiles',
        title: 'Open',
        query,
        tiles: [{ measure: 'open', label: 'Open', comparison: 'open:previous' }],
    },
    line: {
        ...{ type: 'line', title: 'By month', query, x: 'month', xLabel: 'Month', bucket: 'month' },
        series: [{ column: 'open', label: 'Open' }],
    },
    compared: {
        ...{ type: 'bar', title: 'By month', query, x: 'month', xLabel: 'Month', bucket: 'month' },
        series: [{ column: 'open', label: 'Open' }],
        comparison: { column: 'open:previous', label: 'Before' },
    },
    table: {
        ...{ type: 'table', title: 'By region', query, label: { column: 'region', label: 'Region' }, columns },
        detail: { query, label: { column: 'region', label: 'Region' } },
    },
    months: {
        ...{ type: 'table', title: 'By month', query, columns: columns.slice(0, 1) },
        label: { column: 'month', label: 'Month', bucket: 'month' },
        detail: { query, label: { column: 'region', label: 'Region' } },
    },
};
const definition = readDashboardDefinition({
    ...{ schema: 1, title: 'Acme', sources: { s: { dataset: 'd1', table: 'orders' } } },
    layout: { rows: Object.keys(BLOCKS).map((name) => ({ blocks: [name] })) },
    blocks: BLOCKS,
}) as ReadDefinition;

const WORDS = { none: 'No value', other: 'Other values', total: 'Total' };
const VALUE_WORDS = { ...WORDS, checked: 'Checked', unchecked: 'Not checked', yes: 'Yes', no: 'No' };

function draw(
    name: keyof typeof BLOCKS,
    result: SpecResult,
    detail?: { row: string; result: SpecResult },
    def = definition,
) {
    const run = {
        ...{ schema: 1, version: 1, params: {}, timeZone: 'UTC', checks: [], at: 1 },
        blocks: { [name]: { status: 'ok', result } },
    } as unknown as DashboardRunResponse;
    const view = dashboardBlocks({
        ...{ definition: def, run, failed: null, now: 1 },
        open: detail ? { [name]: [detail.row] } : {},
        details: detail
            ? { [detailKey(name, detail.row)]: { status: 'ready', answer: { status: 'ok', result: detail.result } } }
            : {},
        words: VALUE_WORDS,
    }).find((one) => one.name === name) as BlockView;
    let renderer!: ReturnType<typeof create>;
    const actions = { toggleRow: () => {}, retryRow: () => {}, openWeb: () => {}, explain: () => {} };
    act(() => {
        renderer = create(h(DashboardBlock, { view, actions }));
    });
    return { view, renderer };
}
/** What a person reads on one block, from top to bottom. */
function read(...asked: Parameters<typeof draw>) {
    const { renderer } = draw(...asked);
    const texts = renderer.root
        .findAll((node: ReactTestInstance) => (node.type as unknown) === 'Text')
        .map((node) => [node.props.children].flat().join(''));
    act(() => renderer.unmount());
    return texts.slice(1);
}

it('says which days a tile’s figure is compared with, and the period’s name where the answer doesn’t', () => {
    const before = { ...BEFORE, ofDay: undefined } as unknown as SpecColumn;
    const row = { values: { open: 40, 'open:previous': 32 } };
    const said = (more: Partial<SpecResult>) => read('tile', answer([OPEN, before], [row], more))[3];
    expect(said({})!.replaceAll(/\s/g, ' ')).toBe('vs Oct 1 – 31');
    // On two lines they part after the dash, not within a date.
    expect(said({})!.match(/ /g)).toHaveLength(1);
    expect(said({ windows: [] })).toBe('vs previous period');
});

it('names a week by all its days, and says how many of them count', () => {
    const rows = [
        { values: { month: '2026-11-30', open: 7 } },
        { values: { month: '2026-12-07', open: 4 }, partial: true as const, cut: [{ days: 4, of: 7 }] },
    ];
    const weeks = (name: 'line' | 'months') => {
        const block = definition.blocks[name]!;
        const week =
            name === 'line'
                ? { ...block, bucket: 'week' }
                : { ...block, label: { column: 'month', label: 'Week', bucket: 'week' } };
        const blocks = { ...definition.blocks, [name]: week } as unknown as ReadDefinition['blocks'];
        return draw(name, answer([MONTH, OPEN], rows), undefined, { ...definition, blocks }).view;
    };
    const plain = (line: Line | undefined) => line && en(line).replaceAll(/\s/g, ' ');
    // As Hermes has them, without `formatRange`.
    const days = ['Nov 30 – Dec 6, 2026', 'Dec 7 – Dec 13, 2026'];
    const table = weeks('months') as Extract<BlockView, { kind: 'table' }>;
    const chart = weeks('line') as Extract<BlockView, { kind: 'chart' }>;
    expect(table.table!.rows.map(({ label }) => plain(label))).toEqual(days);
    for (const shown of [table.table!.rows, chart.chart!.columns]) {
        expect(shown.map(({ asks }) => plain(asks!.title))).toEqual(days);
        expect(shown.map(({ cut }) => plain(cut))).toEqual([undefined, 'Partial, 4 of 7 days']);
    }
    expect(chart.chart!.columns.map(({ title }) => plain(title))).toEqual(days);
    // Under the axis a week stays short.
    expect(chart.chart!.model.labels).toEqual(['Nov 30', 'Dec 7']);
});

it('says a tile’s day and that of what it is compared with, or why there is no figure', () => {
    const row = { values: { open: 40, 'open:previous': 32 } };
    expect(
        read(
            'tile',
            answer(
                [OPEN, BEFORE],
                [{ ...row, recorded: { open: on('2026-11-28'), 'open:previous': on('2026-10-30') } }],
            ),
        ),
    ).toEqual([
        ...['Open', '40', '25.0%', 'vs previous period'],
        ...['Recorded on November 28.', 'Compared with the figure recorded on October 30.'],
    ]);
    const none = { values: { open: null }, recorded: { open: { notSampled: { last: '2026-11-03' } } } };
    expect(read('tile', answer([OPEN], [none]))).toEqual([
        ...['Open', '—', 'Not recorded at the end of November. Last recorded November 3.'],
    ]);
    // Of a period that isn't over: which days it is of.
    const window = { label: 'this_month', from: '2026-12-01', to: '2026-12-31', partial: true };
    expect(
        read('tile', answer([OPEN], [{ values: { open: 40 } }], { window, windows: [] })).map((line) =>
            line.replaceAll(/\s/g, ' '),
        ),
    ).toEqual(['Open', '40', 'December 1 – 10, so far.', 'Partial']);
    // One that always ends today has all its days.
    const rolling = { label: 'last_10_day', from: '2026-12-01', to: '2026-12-10', partial: true };
    expect(
        read('tile', answer([OPEN], [{ values: { open: 40 } }], { window: rolling, windows: [] })).map((line) =>
            line.replaceAll(/\s/g, ' '),
        ),
    ).toEqual(['Open', '40', 'December 1 – 10.']);
    // Of its last day, or no balance at all: as ever.
    expect(read('tile', answer([OPEN], [{ values: { open: 40 } }]))).toEqual(['Open', '40']);
    expect(read('tile', answer([OPEN], [{ values: { open: null } }]))).toEqual([
        'Open',
        '—',
        'No figures in this period',
    ]);
});

it('says why the other values have no figure where theirs don’t add up: under a table, and of a tapped bar', () => {
    const line = 'There’s no figure for Other values, because these figures can’t be added up.';
    const region = { name: 'region', kind: 'select', role: 'group' } as SpecColumn;
    const result = (open: number | null, told = true) =>
        answer(
            [region, OPEN],
            [
                { values: { region: 'North', open: 32 } },
                {
                    values: { region: null, open },
                    other: true,
                    ...(told && open === null ? { cannotAdd: ['open'] } : {}),
                },
            ],
            {
                sampled: true,
            },
        );
    // Beside another figure it says of which.
    const ofOpen = line.replace('Other values', 'Other values under Open');
    expect(read('table', result(null)).filter((text) => text.includes('added up'))).toEqual([ofOpen]);
    expect(read('table', result(8)).join()).not.toContain('added up');
    const bars = { ...BLOCKS.compared, x: 'region', xLabel: 'Region', bucket: undefined, comparison: undefined };
    const chartOf = (open: number | null, told = true) => {
        const { bucket: _, comparison: _before, ...block } = bars;
        const view = dashboardBlocks({
            definition: { ...definition, blocks: { b: block }, layout: { rows: [{ blocks: ['b'] }] } } as never,
            run: {
                ...{ schema: 1, version: 1, params: {}, timeZone: 'UTC', checks: [], at: 1 },
                blocks: { b: { status: 'ok', result: result(open, told) } },
            } as never,
            ...{ failed: null, now: 1, open: {}, details: {}, words: VALUE_WORDS },
        })[0] as BlockView & { chart: { recorded: Words[]; summary: Words; columns: { reasons: Words[] }[] } };
        const { recorded, summary, columns } = view.chart;
        return { under: recorded.map(en), tapped: columns.map(({ reasons }) => reasons.map(en)), summary: summary.key };
    };
    expect(chartOf(null)).toEqual({ under: [line], tapped: [[], [line]], summary: 'app.dashboards:chart.summary' });
    expect(chartOf(8)).toMatchObject({ under: [], tapped: [[], []] });
    // Where the server doesn't tell that this is why, nothing is said but that a figure is missing.
    const untold = chartOf(null, false);
    expect(untold).toMatchObject({ under: [], tapped: [[], []] });
    expect(untold.summary).not.toBe('app.dashboards:chart.summary');
});

it('lists the days of a chart’s points and the months without one, and says why where there is none', () => {
    const month = (start: string, open: number | null, recorded?: SpecRow['recorded']) => ({
        values: { month: start, open },
        ...(recorded ? { recorded } : {}),
    });
    const late = { open: { notSampled: { why: 'timed_out' as const } } };
    const rows = [
        month('2026-09-01', null, late),
        month('2026-10-01', 32),
        month('2026-11-01', 40, { open: on('2026-11-28') }),
    ];
    const window = { ...NOVEMBER, from: '2026-09-01' };
    expect(read('line', answer([MONTH, OPEN], rows, { window, recordedZone: 'America/New_York' }))).toEqual([
        'Recorded before the period’s last day: Nov 2026 (November 28).',
        'Not recorded in September 2026: reading it took too long.',
        'Days are in the workspace’s time zone, Eastern Time.',
    ]);
    const twice = ['America/Chicago', 'America/Los_Angeles', 'America/New_York'];
    const moved = { timeZone: 'America/New_York', recordedIn: twice };
    expect(read('line', answer([MONTH, OPEN], rows.slice(1, 2), { window, ...moved }))).toEqual([
        'Some figures were recorded in Central Time and Pacific Time, the workspace’s time zones at the time.',
    ]);
    const zones = { timeZone: 'America/New_York', recordedIn: ['America/Los_Angeles', 'America/New_York'] };
    expect(read('line', answer([MONTH, OPEN], rows.slice(1, 2), { window, ...zones }))).toEqual([
        'Some figures were recorded in Pacific Time, the workspace’s time zone at the time.',
    ]);
    const recordedEarly = [
        { day: '2026-11-30', takenAt: Date.parse('2026-11-30T23:42:00Z'), timeZone: 'America/New_York' },
    ];
    const early = { window, timeZone: 'America/New_York', recordedEarly };
    expect(
        read('line', answer([MONTH, OPEN], rows.slice(1, 2), early)).map((line) => line.replace(/\s/g, ' ')),
    ).toEqual([
        'The figures by group were recorded on November 30 at 6:42 PM, before the day ended, so they may not add up to the total.',
    ]);
    // The first few days are listed, as on the web: a tap says any point's.
    const year = Array.from({ length: 11 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`);
    const all = year.map((one) => month(`${one}-01`, 9, { open: on(`${one}-${10 + Number(one.slice(5))}`) }));
    const [list] = read('line', answer([MONTH, OPEN], all, { window: { ...NOVEMBER, from: '2026-01-01' } }));
    expect(list!.match(/2026 \(\w+ \d+\)/g)).toHaveLength(3);
    expect(list).toContain('8 more');
    // Without any point, its total says why.
    const why = { totals: { open: null }, totalsRecorded: { open: { notSampled: { last: '2026-11-03' } } } };
    expect(read('line', answer([MONTH, OPEN], [], why))).toEqual([
        'Not recorded at the end of November. Last recorded November 3.',
    ]);
    const ungrouped = { open: { notSampled: { never: 'not_a_choice' as const } } };
    expect(read('line', answer([MONTH, OPEN], [], { ungrouped }))).toEqual([
        'Not recorded by this field: only fields with a list of choices are.',
    ]);
});

it('says of a tapped point its day, one its figure uses, or why it has none', () => {
    const line = {
        ...BLOCKS.line,
        series: [
            { column: 'open', label: 'Open' },
            { column: 'rate', label: 'Sold' },
        ],
    };
    const tapped = (result: SpecResult, block: object = line) => {
        const run = {
            ...{ schema: 1, version: 1, params: {}, timeZone: 'UTC', checks: [], at: 1 },
            blocks: { line: { status: 'ok', result } },
        } as unknown as DashboardRunResponse;
        const changed = { ...definition, blocks: { ...definition.blocks, line: block } } as ReadDefinition;
        const views = dashboardBlocks({
            ...{ definition: changed, run, failed: null, now: 1, open: {}, details: {}, words: VALUE_WORDS },
        });
        const view = views.find(({ name }) => name === 'line') as Extract<BlockView, { kind: 'chart' }>;
        return view.chart!.columns.map(({ title, figures, reasons }) => [
            title,
            ...figures.map(({ label, value, day }) => `${en(label)} ${value}${day ? ` (${en(day)})` : ''}`),
            ...reasons.map(en),
        ]);
    };
    const late = { notSampled: { why: 'timed_out' as const } };
    const window = { ...NOVEMBER, from: '2026-08-01' };
    const month = (start: string, open: number | null, rate: number | null, recorded?: SpecRow['recorded']) => ({
        values: { month: start, open, rate },
        ...(recorded ? { recorded } : {}),
    });
    const rows = [
        month('2026-08-01', null, null, { open: late, rate: late }),
        month('2026-09-01', null, 3, { open: { notSampled: { last: '2026-09-03' } } }),
        month('2026-10-01', 32, 2),
        month('2026-11-01', 40, 5, { open: on('2026-11-28'), rate: { ...on('2026-11-27'), ofPart: true } }),
    ];
    expect(tapped(answer([MONTH, OPEN, RATE], rows, { window }))).toEqual([
        ['Aug 2026', 'Open —', 'Sold —', 'Not recorded: reading it took too long.'],
        // Of one series alone, by its name.
        ['Sep 2026', 'Open —', 'Sold 3', 'Total 3', 'Not recorded for Open. Last recorded September 3.'],
        ['Oct 2026', 'Open 32', 'Sold 2', 'Total 34'],
        ['Nov 2026', 'Open 40 (Nov 28)', 'Sold 5 (uses Nov 27)', 'Total 45'],
    ]);
    // Any metric's reason, of the month that was tapped.
    const why: SpecRow[] = [
        { ...month('2026-10-01', null, null), empty: { open: 'no_rows', rate: 'no_rows' } },
        { ...month('2026-11-01', null, 5), empty: { open: 'no_amounts' } },
    ];
    expect(tapped(answer([MONTH, OPEN, RATE], why, { window }))).toEqual([
        ['Oct 2026', 'Open —', 'Sold —', 'No rows in these dates.'],
        ['Nov 2026', 'Open —', 'Sold 5', 'Total 5', 'No figure for Open: the rows have no amounts.'],
    ]);
    // By group, one without a figure is said to lack it, not the field.
    const byRegion = { ...BLOCKS.line, type: 'bar', x: 'region', xLabel: 'Region', bucket: undefined };
    const groups = [
        { values: { region: 'North', open: 7 }, recorded: { open: on('2026-11-28') } },
        { values: { region: 'South', open: null }, recorded: { open: late } },
    ];
    expect(tapped(answer([REGION, OPEN], groups, { totals: { open: 9 } }), byRegion)).toEqual([
        ['North', 'Open 7 (Nov 28)'],
        ['South', 'Open —', 'Not recorded: reading it took too long.'],
    ]);
});

it('puts the day under a table’s figures where they differ, with what the small dates are', () => {
    // A night keeps the regions as one sample and the whole as another: the regions share a day, the total has its own.
    const of = (day: string) => ({ open: on(day), rate: { ...on(day), ofPart: true as const } });
    const recorded = of('2026-11-28');
    const rows: SpecRow[] = [
        { values: { region: 'North', open: 40, rate: 2 }, recorded },
        { values: { region: 'South', open: 30, rate: 3 }, recorded },
        { values: { region: null, open: 5, rate: null }, recorded, other: true },
    ];
    const more = { totals: { open: 80, rate: 2.5 }, totalsRecorded: of('2026-11-29') };
    expect(read('table', answer([REGION, { ...OPEN, adds: true }, RATE], rows, more))).toEqual([
        ...['Region', 'Open', 'Sold'],
        ...['North', '40', 'Nov 28', '2', 'uses Nov 28'],
        ...['South', '30', 'Nov 28', '3', 'uses Nov 28'],
        ...['Other values', '5', 'Nov 28', '—'],
        ...['Total', '80', 'Nov 29', '2.5', 'uses Nov 29'],
        'A small date is the day a figure was recorded, when that isn’t its period’s last day.',
        '“Uses” and a date: worked out with a figure recorded on that day, not on its period’s last day.',
        'The total of Open was recorded on a different day than the rows, so they don’t add up to it.',
    ]);
    // One day for all is said once, under the table.
    const same = rows
        .slice(0, 1)
        .map(({ values }) => ({ values: { ...values, rate: null }, recorded: { open: on('2026-11-28') } }));
    const one = answer([REGION, OPEN], same, { totals: { open: 40 }, totalsRecorded: { open: on('2026-11-28') } });
    expect(read('table', one).at(-1)).toBe('Recorded on November 28.');
    expect(read('table', one)).not.toContain('Nov 28');
});

it('says to a screen reader whose day it is, and which months a chart has no figure for', () => {
    const recorded = { open: on('2026-11-27'), rate: { ...on('2026-11-27'), ofPart: true as const } };
    const table = answer([REGION, OPEN, RATE], [{ values: { region: 'North', open: 168, rate: 2 }, recorded }], {
        totals: { open: 412, rate: 2.5 },
    });
    // Beside the row's name, and at large text under it.
    for (const fontScale of [1, 3.1]) {
        phone.fontScale = fontScale;
        const { renderer } = draw('table', table);
        phone.fontScale = 1;
        const spoken = renderer.root
            .findAll(({ type, props }: ReactTestInstance) => typeof type === 'string' && 'accessibilityLabel' in props)
            .map((node) => node.props.accessibilityLabel);
        act(() => renderer.unmount());
        expect(spoken).toEqual([
            'Region, Open, Sold',
            'North, 168, recorded November 27, 2, uses a figure recorded November 27',
            'Total, 412, 2.5',
        ]);
    }
    const summary = (open: (number | null)[], before?: (number | null)[]) => {
        const rows = open.map((value, i) => ({
            values: {
                ...{ month: `2026-${String(i + 1).padStart(2, '0')}-01`, open: value },
                ...(before ? { 'open:previous': before[i]! } : {}),
            },
        }));
        const { view, renderer } = draw(before ? 'compared' : 'line', answer([MONTH, OPEN, BEFORE], rows));
        act(() => renderer.unmount());
        return view.kind === 'chart' ? en(view.chart!.summary) : '';
    };
    expect(summary([1, 2])).toBe('By month: Open by Month, 2 points');
    expect(summary([1, null, 0])).toBe('By month: Open by Month, 2 points. No figure for Feb 2026');
    expect(summary([1, null, null, null, null, null])).toBe(
        'By month: Open by Month, 1 point. No figure for Feb 2026, Mar 2026, Apr 2026, and 2 more',
    );
    // February draws the figure it is compared with; March draws nothing.
    expect(summary([1, null, null], [5, 25, null])).toBe('By month: Open by Month, 2 points. No figure for Mar 2026');
    // One the line under the chart gives a reason for is said there alone.
    const late = { open: { notSampled: { why: 'timed_out' as const } } };
    const months: SpecRow[] = [
        { values: { month: '2026-08-01', open: null } },
        { values: { month: '2026-09-01', open: null }, recorded: late },
        { values: { month: '2026-10-01', open: null }, empty: { open: 'no_amounts' } },
        { values: { month: '2026-11-01', open: 32 } },
    ];
    const window = { ...NOVEMBER, from: '2026-08-01' };
    const { view, renderer: chart } = draw('line', answer([MONTH, OPEN], months, { window }));
    act(() => chart.unmount());
    const { summary: said, recorded: under } = (view as Extract<BlockView, { kind: 'chart' }>).chart!;
    expect([en(said), ...under.map(en)]).toEqual([
        'By month: Open by Month, 1 point. No figure for Aug 2026',
        'Not recorded in September 2026: reading it took too long.',
        'No figure for Oct 2026: the rows have no amounts.',
    ]);
    // The reason of what a month is compared with is of the earlier month, so the month itself is named.
    const before: SpecRow = {
        values: { month: '2026-11-01', open: null, 'open:previous': null },
        recorded: { 'open:previous': late.open },
    };
    const { view: compared, renderer: bars } = draw('compared', answer([MONTH, OPEN, BEFORE], [before]));
    act(() => bars.unmount());
    const { summary: heard, recorded: why } = (compared as Extract<BlockView, { kind: 'chart' }>).chart!;
    expect(en(heard)).toBe('By month: Open by Month, 0 points. No figure for Nov 2026');
    expect(why.map(en).join(' ')).toContain('Before');
    expect(why.map(en).join(' ')).not.toContain('November');
});

it('says why an opened row has no past figure: none is kept for a part of the rows', () => {
    const recorded = { open: on('2026-11-28') };
    const table = answer(
        [MONTH, OPEN],
        [{ values: { month: '2026-10-01', open: 32 } }, { values: { month: '2026-11-01', open: 40 }, recorded }],
        { window: { ...NOVEMBER, from: '2026-10-01' } },
    );
    const why = { open: { notSampled: { never: 'filtered' as const } } };
    const inside = answer([REGION, OPEN], [], { totals: { open: null }, totalsRecorded: why, ungrouped: why });
    expect(read('months', table, { row: '["2026-11-01"]', result: inside })).toEqual([
        ...['Month', 'Open', 'Oct 2026', '32', 'Nov 2026', '40', 'Nov 28'],
        'Not recorded for a part of the rows: only for all of them.',
        'A small date is the day a figure was recorded, when that isn’t its period’s last day.',
    ]);
});

it('asks for past figures with their days, for the blocks and for an opened row', async () => {
    const asked: string[] = [];
    const fetch = (path: string) => {
        asked.push(path);
        return Promise.reject(new Error('offline'));
    };
    const source = createLiveDashboardSource({ fetch: fetch as never });
    await source.run('db 1', {}).catch(() => {});
    await source.detail('db 1', { block: 'b', row: '["North"]' }).catch(() => {});
    expect(asked).toEqual(['/api/dashboards/db%201/run?levels=dated', '/api/dashboards/db%201/detail?levels=dated']);
});

it('says why any metric has no figure, and once per block that rows without an amount aren’t counted', () => {
    const newest = 'No rows in these dates. The newest row is from Oct 28.';
    const none = { totals: { open: null }, totalsEmpty: { open: 'no_rows' as const }, newest: { open: '2026-10-28' } };
    expect(read('tile', answer([OPEN], [], none))).toEqual(['Open', '—', newest]);
    expect(read('line', answer([MONTH, OPEN], [], none))).toEqual([newest]);
    // Nor is a chart drawn of months that are all empty.
    const bare: SpecRow = { values: { month: '2026-11-01', open: null }, empty: { open: 'no_rows' } };
    expect(read('line', answer([MONTH, OPEN], [bare], none))).toEqual([newest]);
    expect(read('months', answer([MONTH, OPEN], [], none))).toEqual([newest]);
    const lacks = { totalsMissing: { open: [{ metric: 'open', measure: 'all', rows: 3 }] } };
    const three = '3 rows have no amount, so they aren’t counted.';
    const totals = { open: 0 };
    // A zero is a figure.
    expect(read('tile', answer([OPEN], [], { totals, ...lacks }))).toEqual(['Open', '0', three]);
    const rows: SpecRow[] = [
        { values: { month: '2026-10-01', open: null }, empty: { open: 'no_amounts' } },
        { values: { month: '2026-11-01', open: 0 } },
    ];
    const why = 'No figure for Oct 2026: the rows have no amounts.';
    expect(read('line', answer([MONTH, OPEN], rows, { totals, ...lacks }))).toEqual([why, three]);
    expect(read('months', answer([MONTH, OPEN], rows, { totals, ...lacks })).slice(-2)).toEqual([why, three]);
});

it('says of a new level that it is recorded from now on, and that its last figure is today’s, not a part of the month', () => {
    const untried = { recorded: { open: { notSampled: { untried: 'starts' as const } } } };
    const rows = [
        { values: { month: '2026-10-01', open: null }, ...untried },
        { values: { month: '2026-11-01', open: null }, ...untried },
        { values: { month: '2026-12-01', open: 5 }, now: true as const },
    ];
    const window = { ...NOVEMBER, from: '2026-10-01', to: '2026-12-31' };
    for (const name of ['line', 'months'] as const) {
        const said = read(name, answer([MONTH, OPEN], rows, { window }));
        expect(said).toContain('Dec 2026 shows today’s figure.');
        expect(said).toContain('Recorded each night from now on, so earlier dates stay empty.');
        expect(JSON.stringify(said)).not.toMatch(/partial|in progress|\*/);
    }
});

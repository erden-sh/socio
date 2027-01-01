import { expect, it } from 'vitest';

import { DASHBOARD_ROUTE_CODES, type DashboardMetricInfo } from '@socio/shared/dashboards/api';
import type { DashboardExplainResponse, ExplainedFigure, ExplainedRead } from '@socio/shared/dashboards/explain';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { AmountUnit, MetricUnit } from '@socio/shared/metrics/units';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { type Line, say, type Translate } from '../../src/i18n/words';
import { explainPeople, explainView } from '../../src/shell/dashboard-explain';
import type { DashboardExplained, DashboardReadState } from '../../src/sync/dashboard-reader';
import { DashboardSourceError } from '../../src/sync/dashboard-source';

// What "How it's worked out" says on the phone, from the dashboard's own answer and the server's, in order.

const { i18n } = createAppI18n('en-US', BUNDLED);
const t: Translate = (key, options) => i18n.t(key, options as never) as unknown as string;
const en = (line: Line) => (typeof line === 'string' ? line : say(t, line));

const USD: MetricUnit = { unit: 'money', currency: 'USD', minorUnits: true, basis: 'collected' };
const COUNT: MetricUnit = { unit: 'number' };
const NOVEMBER = { from: '2026-11-01', to: '2026-11-30' };
const DAYS = 'Nov 1\u2009–\u2009Nov 30, 2026';
const names = { ada: 'Ada', bob: 'Bob' };
const info = (label: string, more: Partial<DashboardMetricInfo> = {}): DashboardMetricInfo => ({
    ...{ version: 2, label, meaning: `What ${label} means.`, unit: COUNT, ownerUserId: 'ada', reads: true },
    ...more,
});

/** A dashboard whose block shows these metrics, with its run's answer; null for no access. */
function shows(
    metrics: Record<string, DashboardMetricInfo>,
    result: Partial<SpecResult> | null,
    more: Partial<DashboardReadState> = {},
) {
    const columns = Object.keys(metrics).map((name) => ({ name, role: 'measure', kind: 'number' }));
    const answer = { columns, rows: [], today: '2026-12-10', window: { ...NOVEMBER, label: 'n', partial: false } };
    const kpis = result === null ? { status: 'no_access' } : { status: 'ok', result: { ...answer, ...result } };
    return {
        dashboard: { dashboard: { metrics: { names: metrics, blocks: { kpis: Object.keys(metrics) } } } },
        run: { version: 1, params: {}, blocks: { kpis } },
        ...{ running: false, error: null },
        ...more,
    } as unknown as DashboardReadState;
}

/** The sheet's lines from top to bottom. */
function read(
    state: DashboardReadState,
    metric: string,
    answer: DashboardExplained | null,
    known = names as object,
    now = '2026-11-30T12:00:00Z',
    comparison?: string,
) {
    const said = (line: Line) => (typeof line === 'string' ? line : say(t, line));
    const people = known as Record<string, string>;
    const view = explainView(
        state,
        { block: 'kpis', metric, ...(comparison ? { comparison } : {}) },
        answer,
        people,
        said,
        Date.parse(now),
    );
    if (view === null) {
        return null;
    }
    const lines: (Line | null)[] = [
        ...[view.name, view.basis, view.value, view.none, ...view.under, view.noAccess, view.meaning],
        typeof view.state === 'object' ? view.state.failed : view.state === 'loading' ? 'loading' : null,
        ...view.sections.flatMap(({ title, meaning, lines, total, notes, facts }) => [
            ...[title, meaning],
            ...lines.map(({ label, value }) => `${en(label)}: ${value}`),
            total && `= ${en(total.label)}${total.formula ? ` (${total.formula})` : ''}: ${total.value}`,
            ...notes,
            ...facts.map(({ label, lines }) => `${en(label)}: ${lines.map(en).join('; ')}`),
        ]),
    ];
    return lines.flatMap((line) => (line ? [en(line)] : []));
}

const sum = (name: string, value: number, unit: AmountUnit, rows: number) => ({
    ...{ name, op: 'sum' as const },
    ...{ value, unit, rows },
});
const readOf = (more: Partial<ExplainedRead> = {}): ExplainedRead => ({
    ...{ metric: 'net', version: 2, label: 'Net sales', meaning: '', unit: USD, ownerUserId: 'ada', kind: 'flow' },
    ...{ value: 125_050, arithmetic: { sub: ['payments', 'refunds'] } },
    measures: [sum('payments', 150_050, USD, 126), sum('refunds', 25_000, USD, 12)],
    data: { dataset: 'd1', name: 'Acme shop', table: 'payments' },
    datedBy: ['paid_on', 'made_on'],
    leftOut: [
        { label: 'Test orders', rows: 3, value: 4_200 },
        { label: 'Staff', rows: null, value: null },
    ],
    definition: {} as never,
    ...more,
});
const figure = (reads: ExplainedRead[], more: Partial<ExplainedFigure> = {}): ExplainedFigure => ({
    status: 'ok',
    value: reads[0]!.value,
    range: NOVEMBER,
    timeZone: 'UTC',
    reads,
    at: Date.parse('2026-12-10T12:00:00Z'),
    ...more,
});
const ready = (of: DashboardExplainResponse['answer'], changed = false): DashboardExplained => ({
    ...{ status: 'ready', changed },
    response: { schema: 1, version: 1, metric: null, answer: of },
});
const net = { net: info('Net sales', { unit: USD }) };
const open = { open: info('Open orders') };
const DATA = 'Data: Acme shop, table payments';

it('adds the figure up, and says where it reads, what it leaves out and who defined it', () => {
    const state = shows(net, { totals: { net: 125_050 } });
    const about = [DATA, 'Dated by: paid_on, made_on; the first that has a date'];
    const called = readOf({ dateLabels: { paid_on: 'Paid' } });
    expect(read(state, 'net', ready(figure([called])))).toContain('Dated by: Paid, made_on; the first that has a date');
    const left = 'Left out: Test orders (3 rows, $42.00); Staff (not counted)';
    expect(read(state, 'net', ready(figure([readOf()])))).toEqual([
        ...['Net sales', 'Collected', '$1,251', DAYS, 'What Net sales means.'],
        ...['Payments (126 rows): $1,500.50', 'Refunds (12 rows): -$250.00', '= Net sales: $1,250.50'],
        ...[...about, left, 'Owned by: Ada'],
    ]);
    // Narrowed by its block, over days that aren't over, and with another arithmetic than a sum.
    const filter = { all: [{ field: 'region', op: 'is', value: 'North' }] } as never;
    const average = readOf({ value: 300, arithmetic: { div: ['payments', 'refunds'] }, leftOut: [], datedBy: [] });
    const partly = figure([average], { filter, range: { ...NOVEMBER, partial: true } });
    const said = read(state, 'net', ready(partly))!;
    expect(said).toContain(`${DAYS}, so far`);
    expect(said).toContain('= Net sales (Payments ÷ Refunds): $3.00');
    expect(said).toContain('Narrowed to: region is North');
});

it('says when a balance was recorded, or why it wasn’t, and never works one out', () => {
    const state = shows(open, { totals: { open: 412 } });
    const taken = { day: '2026-11-28', takenAt: Date.parse('2026-11-29T04:12:00Z'), timeZone: 'America/New_York' };
    const level = readOf({
        ...{ metric: 'open', label: 'Open orders', unit: COUNT, kind: 'balance', value: 412, arithmetic: 'open' },
        ...{ measures: [], leftOut: [], datedBy: [], recorded: taken },
    });
    expect(read(state, 'open', ready(figure([level], { recordedZone: 'America/New_York' })))).toEqual([
        ...['Open orders', '412', DAYS],
        'Recorded on November 28 at 11:12 PM, with version 2 of this metric.',
        'November 29 and 30 weren’t recorded, so this is the last figure before them.',
        'Days are in the workspace’s time zone, Eastern Time.',
        ...['What Open orders means.', DATA, 'Owned by: Ada'],
    ]);
    // The workspace has changed its zone since.
    const moved = figure([level], { timeZone: 'America/Los_Angeles', recordedZone: 'America/Los_Angeles' });
    expect(read(state, 'open', ready(moved))).toContain('Recorded in Eastern Time.');
    const none = { ...level, value: null, recorded: { notSampled: { last: '2026-11-03' } } };
    expect(read(state, 'open', ready(figure([none], { empty: 'not_sampled' })))!.slice(1, 3)).toEqual([
        ...['No figure: not recorded at the end of November. Last recorded November 3.', DAYS],
    ]);
});

it('works a ratio out from its two parts, one of them recorded, and says who defined another’s', () => {
    const rate = { net: info('Refund rate', { unit: { unit: 'percent' } }) };
    const state = shows(rate, { totals: { net: 0.5 } });
    const part = (label: string, value: number, more: Partial<ExplainedRead> = {}) =>
        readOf({
            ...{ label, value, arithmetic: 'total', leftOut: [], datedBy: [] },
            ...{ measures: [sum('total', value, USD, 4)], ...more },
        });
    const missing = [{ metric: 'payments', measure: 'total', rows: 1 }];
    const parts = [
        part('Refunds', 5_000),
        part('Payments', 10_000, { metric: 'payments', ownerUserId: 'bob', missing }),
    ];
    expect(read(state, 'net', ready(figure(parts, { value: 0.5, missing })))!.slice(4)).toEqual([
        ...['Refunds (4 rows): $50.00', 'Divided by Payments (3 rows): $100.00', '= Refund rate: 50%'],
        'Payments: 1 row has no amount, so it isn’t counted there.',
        ...['Refunds', DATA, 'Payments', DATA, 'Owned by: Bob', 'Owned by: Ada'],
    ]);
    const recorded = { day: '2026-11-28', takenAt: Date.parse('2026-11-28T23:12:00Z'), timeZone: 'UTC' };
    const over = [part('Refunds', 5_000), part('Stock', 10_000, { recorded, measures: [] })];
    expect(read(state, 'net', ready(figure(over, { value: 0.5 })))).toContain(
        '$100, recorded on November 28 at 11:12 PM.',
    );
});

it('gives someone without access the name, meaning, owner and version alone, before the server answers too', () => {
    const parts = [
        { metric: 'r', version: 1, label: 'Refunds', meaning: 'Money given back.', ownerUserId: 'ada' },
        { metric: 'p', version: 3, label: 'Payments', meaning: 'Money received.', ownerUserId: 'bob' },
    ];
    const { unit: _, ...hidden } = info('Refund rate', { reads: false, parts });
    const state = shows({ net: hidden }, null);
    const said = [
        ...['Refund rate'],
        'The data behind this figure is no longer available, or you don’t have access to it, so the figure and its formula aren’t shown. Ada defined it.',
        ...['What Refund rate means.', 'Owned by: Ada', 'Version: 2'],
        ...['Refunds', 'Money given back.', 'Owned by: Ada', 'Version: 1'],
        ...['Divided by Payments', 'Money received.', 'Owned by: Bob', 'Version: 3'],
    ];
    expect(read(state, 'net', ready({ status: 'no_access', source: 'd1' }))).toEqual(said);
    expect(read(state, 'net', null)).toEqual(said);
    expect(explainPeople(state.dashboard!.dashboard.metrics, 'net')).toEqual(['ada', 'ada', 'bob']);
    // A ratio's parts only where the server names them, and not those from before access was lost.
    const refused = ready({ status: 'no_access', source: 'd1' });
    const { parts: _parts, ...bare } = hidden;
    expect(read(shows({ net: bare }, null), 'net', refused)).toEqual(said.slice(0, 5));
    const before = shows({ net: info('Refund rate', { parts }) }, { totals: { net: 0.5 } });
    expect(read(before, 'net', refused)).toEqual(said.slice(0, 5));
    // Someone who lost access since sees no figure either, whatever the phone still has.
    const lost = shows(net, { totals: { net: 1 } });
    expect(read(lost, 'net', ready({ status: 'no_access', source: 'd1' }), {})).toEqual([
        'Net sales',
        'The data behind this figure is no longer available, or you don’t have access to it, so the figure and its formula aren’t shown.',
        ...['What Net sales means.', 'Version: 2'],
    ]);
});

it('shows what the phone has while it waits, and says why the rest isn’t there', () => {
    const state = shows(open, { totals: { open: 412 }, totalsRecorded: { open: { sampledOn: '2026-11-28' } } });
    const kept = ['Open orders', '412', DAYS, 'Recorded on November 28.', 'What Open orders means.'];
    expect(read(state, 'open', null, {})).toEqual([...kept, 'loading']);
    const failed = (error: DashboardSourceError) => read(state, 'open', { status: 'failed', error }, {})!.at(-1);
    expect(failed(new DashboardSourceError('offline', 'x'))).toBe(
        'Couldn’t reach the server. Showing how this is worked out needs a connection.',
    );
    expect(failed(new DashboardSourceError('failed', 'x', 429))).toContain('Too many figures asked for at once.');
    // An older server has no such route: never that dashboards are off.
    expect(failed(new DashboardSourceError('refused', 'x', 404, 'flags.unavailable'))).toBe('Couldn’t work this out.');
});

it('gives a whole figure too large for a number by its digits, before and after the server answers', () => {
    const digits = '9007199254740993';
    const said = '9,007,199,254,740,993';
    const state = shows(open, { totals: { open: digits } });
    expect(read(state, 'open', null, {})!.slice(0, 2)).toEqual(['Open orders', said]);
    const count = readOf({
        ...{ metric: 'open', label: 'Open orders', unit: COUNT, value: digits, arithmetic: 'open', leftOut: [] },
        measures: [{ ...sum('open', 0, COUNT, 1), value: digits }],
    });
    const missing = [{ metric: 'open', measure: 'open', rows: 1 }];
    const lines = read(state, 'open', ready(figure([count], { missing })), {})!;
    expect(lines.slice(0, 2)).toEqual(['Open orders', said]);
    expect(lines.join(' ')).not.toContain('No figure');
    expect(lines.join(' ')).toContain('1 row has no amount');
    // Two that are the same as numbers and differ by a digit are two figures.
    const now = (before: string) =>
        read(shows(open, { totals: { open: before } }), 'open', ready(figure([count]), true), {})!;
    expect(now('9007199254740992')).toContain(`This is now ${said}.`);
    expect(now(digits)).toContain(`This is now ${said}. The dashboard shows it too.`);
});

it('offers no metric that only the rows a table opens show', () => {
    const both = shows({ ...net, ...open }, { totals: { net: 1, open: 2 } });
    const { metrics } = both.dashboard!.dashboard;
    const state = {
        ...both,
        dashboard: { dashboard: { metrics: { ...metrics!, details: { kpis: ['open'] } } } },
    } as unknown as DashboardReadState;
    const asked = (metric: string) => explainView(state, { block: 'kpis', metric }, null, {}, (line) => say(t, line));
    expect(asked('net')!.choices).toEqual([]);
    expect(asked('open')).toBeNull();
});

it('says what the figure tapped is compared with, before and after the server answers, unless it changed', () => {
    const column = { role: 'measure', kind: 'currency', currency: 'USD', minorUnits: true };
    const of = (previous: number | null) =>
        shows(net, {
            columns: [
                { ...column, name: 'net' },
                { ...column, name: 'net:previous_year', window: 'previous_year' },
            ] as never,
            totals: { net: 125_050, 'net:previous_year': previous },
            windows: [{ label: 'previous_year', from: '2025-11-01', to: '2025-11-30', partial: false }],
        });
    const said = (answer: DashboardExplained | null, previous: number | null = 100_000, by = 'net:previous_year') =>
        read(of(previous), 'net', answer, names, undefined, by)!.filter((line) => /compare/i.test(line));
    const line = 'Compared with Nov 1\u2009–\u2009Nov 30, 2025: $1,000';
    expect(said(null)).toEqual([line]);
    expect(said(ready(figure([readOf()])))).toEqual([line]);
    expect(said(null, null)).toEqual(['Nothing to compare with in Nov 1\u2009–\u2009Nov 30, 2025.']);
    expect(said(ready(figure([readOf()]), true))).toEqual([]);
    // Another of the block's metrics was chosen since.
    expect(said(null, 100_000, 'orders:previous_year')).toEqual([]);
});

it('says when the figure is another by now, and has nothing to say of one that is gone', () => {
    const answer = ready(figure([readOf()]), true);
    expect(read(shows(net, { totals: { net: 1 } }), 'net', answer)).toContain('This is now $1,251.');
    expect(read(shows(net, { totals: { net: 125_050 } }), 'net', answer)).toContain(
        'This is now $1,251. The dashboard shows it too.',
    );
    expect(read(shows({ net: { version: 2, gone: true } as never }, {}), 'net', answer)).toBeNull();
    expect(read(shows(net, {}), 'other', answer)).toBeNull();
});

it('says one row’s figure under the row’s name, without the block’s dates or total, and that it is gone', () => {
    const columns = [
        { name: 'region', role: 'group', kind: 'text' },
        { name: 'open', role: 'measure', kind: 'number' },
    ];
    const rows = [{ values: { region: 'East', open: 12 } }, { values: { region: 'West', open: 400 } }];
    const state = shows(open, { columns, rows, totals: { open: 412 } } as never);
    const said = (answer: DashboardExplained | null, key = '["West"]') => {
        const row = { key, column: 'region', title: 'West', split: 'Region' };
        const view = explainView(state, { block: 'kpis', metric: 'open', row }, answer, names, (line) => say(t, line))!;
        const { state: at } = view;
        return [view.name, view.value, view.under.length, typeof at === 'object' ? en(at.failed) : at];
    };
    expect(said(null)).toEqual(['Open orders, West', '400', 0, 'loading']);
    const gone = new DashboardSourceError('refused', 'x', 404, DASHBOARD_ROUTE_CODES.rowNotFound);
    expect(said({ status: 'failed', error: gone }, '["North"]')).toEqual([
        ...['Open orders, West', null, 0],
        'West isn’t shown here any more.',
    ]);
    // Without access not even which row it was: its name is of the data.
    expect(said(ready({ status: 'no_access', source: 'd1' }))).toEqual(['Open orders', null, 0, 'done']);
});

it('says why a figure recorded that night isn’t the one that showed', () => {
    const range = { ...NOVEMBER, partial: true as const };
    const taken = { day: '2026-11-30', takenAt: Date.parse('2026-12-01T04:12:00Z'), timeZone: 'UTC' };
    const level = readOf({
        ...{ metric: 'open', label: 'Open orders', unit: COUNT, kind: 'balance', value: 412, arithmetic: 'open' },
        ...{ measures: [], leftOut: [], datedBy: [], recorded: taken },
    });
    const state = shows(open, { totals: { open: 409 } });
    const that = 'The dashboard showed the figure from when it last loaded. ';
    const said = read(state, 'open', ready(figure([level], { range }), true))!;
    expect(said).toContain(`${that}This is the one recorded that night.`);
    expect(said.join()).not.toContain('This is now');
    const none = figure([{ ...level, value: null, recorded: { notSampled: {} } }], { range, empty: 'not_sampled' });
    const gone = `${that}Nothing was recorded that night, so it can’t be worked out any more.`;
    expect(read(state, 'open', ready(none, true))![1]).toBe(gone);
    // The dashboard had a dash too: today's reason.
    expect(read(state, 'open', ready(none))![1]).not.toBe(gone);
});

it('stops saying that dates go on once they are over, of the figure saved on the phone too', () => {
    const range = { ...NOVEMBER, partial: true as const };
    const window = { ...range, label: 'n' } as never;
    const state = shows(net, { totals: { net: 125_050 }, window });
    const answers = [null, ready(figure([readOf()], { range }))];
    const days = (now: string) => answers.map((answer) => read(state, 'net', answer, names, now)![3]);
    expect(days('2026-11-30T23:59:00Z')).toEqual([`${DAYS}, so far`, `${DAYS}, so far`]);
    expect(days('2026-12-01T00:01:00Z')).toEqual([DAYS, DAYS]);
});

it('doesn’t say that dates go on that always end today', () => {
    const range = { ...NOVEMBER, partial: true as const };
    const state = shows(net, { totals: { net: 125_050 }, window: { ...range, label: 'last_30_day' } as never });
    const answers = [null, ready(figure([readOf()], { range: { ...range, rolling: true } }))];
    expect(answers.map((answer) => read(state, 'net', answer, names, '2026-11-30T12:00:00Z')![3])).toEqual([
        DAYS,
        DAYS,
    ]);
});

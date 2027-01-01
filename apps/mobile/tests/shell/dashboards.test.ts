import { describe, expect, it } from 'vitest';

import {
    DASHBOARD_ROUTE_CODES,
    DASHBOARD_RUN_CODES,
    type DashboardRunResponse,
    type DashboardSummary,
} from '@socio/shared/dashboards/api';
import { formatFigure } from '@socio/shared/dashboards/blocks';
import {
    checkDashboardDefinition,
    readDashboardDefinition,
    readerForm,
    type ReadDefinition,
} from '@socio/shared/dashboards/definition';
import {
    futureBlockDashboard,
    salesDashboard,
    salesDetail,
    salesRun,
} from '@socio/shared/dashboards/definition-fixtures';
import { result, salesByMonth } from '@socio/shared/dashboards/fixtures';
import { keepAll, keptTime, type ShownRun } from '@socio/shared/dashboards/kept';
import type { Space } from '@socio/shared/types';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { dashboards, say, type Line, type Translate } from '../../src/i18n/words';
import { editedSpaces } from '../../src/shell/dashboard-actions';
import {
    answerState,
    boundMarkdown,
    cellChange,
    checkedLine,
    checkLine,
    columnOrTime,
    dashboardBlocks,
    dashboardGroups,
    dashboardsOn,
    legendRoom,
    paramRows,
    pillLine,
    ROUTE_COPY,
    RUN_COPY,
    runCodeLine,
    runLine,
    staleNotice,
    sourceErrorLine,
    TABLE_FIGURE_MIN,
    TABLE_GAP,
    TABLE_LABEL_MIN,
    TABLE_WORD_MAX,
    TABLE_SHADE,
    tableLayout,
    tileChange,
    type BlockView,
    windowLine,
    WINDOW_DATES,
    WINDOW_LAST,
    windowPick,
} from '../../src/shell/dashboards';
import { nameLines, textWidth } from '../../src/shell/figure-widths';
import { detailKey } from '../../src/sync/dashboard-reader';
import { DashboardSourceError, sourceErrorOf } from '../../src/sync/dashboard-source';
import { HttpError } from '../../src/sync/errors';

// Every dashboard block's view model (CB-452) from shared's sales fixtures:
// the layout's order, each block kind's lines, the conditions, the time
// axis's fallback, a percent's change in points, and every code worded.

const { i18n } = createAppI18n('en-US', BUNDLED);
const t: Translate = (key, options) => i18n.t(key, options as never) as unknown as string;
const en = (line: Line) => (typeof line === 'string' ? line : say(t, line));

const definition = readDashboardDefinition(salesDashboard) as ReadDefinition;
const NOW = salesRun.at + 12 * 60_000;

const blocks = (run: DashboardRunResponse | null, extra: Partial<Parameters<typeof dashboardBlocks>[0]> = {}) =>
    dashboardBlocks({ definition, run, failed: null, open: {}, details: {}, now: NOW, ...extra });

const byName = (views: BlockView[], name: string) => views.find((view) => view.name === name)!;

describe('dashboards’ flag', () => {
    it('shows only with the workspace’s `dashboards` flag on', () => {
        expect(dashboardsOn({ flags: { on: ['dashboards'] } } as never)).toBe(true);
        expect(dashboardsOn({ flags: { on: ['datasets'] } } as never)).toBe(false);
        expect(dashboardsOn(null)).toBe(false);
        expect(dashboardsOn({} as never)).toBe(false);
    });
});

describe('the list', () => {
    const summary = (id: string, spaceId: string | null, status: 'draft' | 'published' = 'published') =>
        ({ id, title: id.toUpperCase(), spaceId, status }) as DashboardSummary;

    it('puts personal dashboards first, then each Space in the Spaces list’s order, a draft marked', () => {
        const groups = dashboardGroups(
            [summary('s2', 'beta'), summary('p1', null, 'draft'), summary('s1', 'alpha'), summary('lost', 'gone')],
            [
                { id: 'alpha', name: 'Alpha' },
                { id: 'beta', name: 'Beta' },
                { id: 'empty', name: 'Empty' },
            ],
        );
        expect(groups.map((group) => [group.key, en(group.title), group.rows.map((row) => row.id)])).toEqual([
            ['personal', 'Personal', ['p1']],
            ['alpha', 'Alpha', ['s1']],
            ['beta', 'Beta', ['s2']],
        ]);
        expect(groups[0]!.rows[0]!.draft).toBe(true);
        expect(en(groups[0]!.rows[0]!.subtitle!)).toBe('Draft');
        expect(groups[1]!.rows[0]!.subtitle).toBeNull();
    });
});

describe('the blocks', () => {
    it('stacks them in the layout’s row order, a callout only once its condition holds', () => {
        expect(blocks(salesRun).map((view) => view.name)).toEqual([
            'kpis',
            'health',
            'by_month',
            'by_region',
            'trend',
            'checks',
            'summary',
            'notes',
        ]);
        // No run yet: the callout waits for one.
        expect(blocks(null).some((view) => view.name === 'gap_note')).toBe(false);
        const failing: DashboardRunResponse = {
            ...salesRun,
            checks: salesRun.checks.map((check) =>
                check.name === 'payouts_match'
                    ? { ...check, status: 'fail', left: 10, right: 400, difference: 390 }
                    : check,
            ),
        };
        const callout = byName(blocks(failing), 'gap_note');
        expect(callout).toMatchObject({ kind: 'callout', tone: 'warning', lead: "Payouts don't match orders yet." });
    });

    it('shows a tile’s whole number past 2^53, which comes as its digits', () => {
        const kpis = salesRun.blocks.kpis;
        if (kpis?.status !== 'ok') {
            throw new Error('No tiles.');
        }
        const totals = { ...kpis.result.totals, orders: '9007199254740993' };
        const run = {
            ...salesRun,
            blocks: { ...salesRun.blocks, kpis: { ...kpis, result: { ...kpis.result, totals } } },
        };
        const view = byName(blocks(run), 'kpis');
        expect(view.kind === 'tiles' && view.tiles[1]).toMatchObject({ value: '9010T', empty: false });
    });

    it('draws the tiles: figure in its currency, change, comparison, highlight, sparkline and warnings', () => {
        const kpis = byName(blocks(salesRun), 'kpis');
        expect(kpis.kind).toBe('tiles');
        if (kpis.kind !== 'tiles') {
            return;
        }
        const [net, orders, average] = kpis.tiles;
        expect(net!.value).toBe('$1,418,240');
        expect(net!.highlight).toBe(true);
        expect(net!.change).toMatchObject({ direction: 'up', tone: 'good' });
        expect(en(net!.change!.text)).toBe('8.6%');
        expect(en(net!.versus!)).toBe('vs previous year');
        expect(net!.spark).toHaveLength(12);
        // The sparkline reads the block and measure its tile names (`net` of by_month since #198's fixture).
        const byMonth = salesRun.blocks.by_month;
        const months = byMonth?.status === 'ok' ? byMonth.result.rows : [];
        expect(net!.spark).toEqual(months.map((row) => (typeof row.values.net === 'number' ? row.values.net : null)));
        expect(orders!.value).toBe('18,204');
        expect(average!.warning).toBe(false);
        // The tiles say they include figures not yet checked while `payouts_match` can't run.
        expect(net!.unverified).toBe(true);
    });

    it('warns when `warnWhen` holds', () => {
        const cheap: DashboardRunResponse = {
            ...salesRun,
            blocks: {
                ...salesRun.blocks,
                kpis: {
                    status: 'ok',
                    result: {
                        ...(salesRun.blocks.kpis as { result: ReturnType<typeof result> }).result,
                        totals: {
                            net: 100,
                            'net:previous_year': 120,
                            orders: 4,
                            average: 25,
                            'average:previous_year': 30,
                        },
                    },
                },
            },
        };
        const view = byName(blocks(cheap), 'kpis');
        expect(view.kind === 'tiles' && view.tiles[2]!.warning).toBe(true);
        expect(view.kind === 'tiles' && view.tiles[0]!.change?.tone).toBe('bad');
    });

    it('draws a stacked bar chart and a line chart from shared’s chart model, December partial', () => {
        const bar = byName(blocks(salesRun), 'by_month');
        expect(bar.kind).toBe('chart');
        if (bar.kind !== 'chart' || bar.chart === null) {
            throw new Error('no chart');
        }
        expect(bar.type).toBe('bar');
        expect(bar.chart.stacked).toBe(true);
        expect(bar.chart.model.series.map((series) => series.label)).toEqual(['Online', 'In store']);
        expect(bar.chart.model.labels).toHaveLength(12);
        expect(bar.chart.legend.map((entry) => entry.slot)).toEqual([0, 1]);
        expect(en(bar.chart.partialNote!)).toBe('* Dec 2026 is partial (2 of 31 days)');
        // No bucket holds unverified figures here.
        expect(bar.chart.unverifiedNote).toBeNull();
        expect(en(bar.chart.summary)).toBe('Net sales by month: Online and In store by Month, 12 points');
        // Each month's figures, and what they add up to, as the web's tooltip has them.
        const [online, inStore] = bar.chart.model.series.map(({ values }) => values);
        const { columns } = bar.chart;
        expect(columns).toHaveLength(12);
        expect(columns.at(-1)).toMatchObject({ title: 'Dec 2026', partial: true, unverified: false });
        for (const [i, { figures }] of columns.entries()) {
            const said = figures.map(({ slot, label, value }) => [slot, en(label), value]);
            const text = (value: number) => formatFigure(value, bar.chart!.model.column);
            expect(said).toEqual([
                [0, 'Online', text(online![i]!)],
                [1, 'In store', text(inStore![i]!)],
                ['total', 'Total', text(online![i]! + inStore![i]!)],
            ]);
        }
        const line = byName(blocks(salesRun), 'trend');
        expect(line.kind === 'chart' && line.type).toBe('line');
        expect(line.kind === 'chart' && line.chart?.stacked).toBe(false);
    });

    it('keeps room for every column’s name and figures but those only their digits tell apart', () => {
        const figures = (...values: string[]) => values.map((value, slot) => ({ slot, label: `s${slot}`, value }));
        const column = { partial: false, unverified: false, reasons: [], asks: null };
        const jan = { ...column, title: 'Jan 2026', figures: figures('$1', '$2,222') };
        // As many letters as January's, but wider: only the phone can tell.
        const may = { ...column, title: 'May 2026', figures: figures('$1.10', '—') };
        const nextJan = { ...jan, title: 'Jan 2027', figures: figures('$3', '$4,444') };
        const partial = { ...jan, partial: true };
        const unverified = { ...jan, unverified: true };
        const { titles, figures: said } = legendRoom([jan, may, partial, unverified, nextJan]);
        expect(titles).toEqual([nextJan, may, partial, unverified]);
        expect(said).toEqual([nextJan, may]);
        const dated = { ...jan, figures: jan.figures.map((entry) => ({ ...entry, day: 'Nov 3' })) };
        const missing = { ...jan, reasons: [dashboards('block.empty')] };
        expect(legendRoom([jan, dated, missing]).figures).toEqual([jan, dated, missing]);
        expect(legendRoom([])).toEqual({ titles: [], figures: [] });
    });

    it('draws a chart that names no x on the result’s time column, as designed (#200)', () => {
        const block = salesDashboard.blocks.by_month as { x?: string };
        expect(block.x).toBeUndefined();
        const views = dashboardBlocks({
            definition: readDashboardDefinition(salesDashboard)!,
            run: salesRun,
            failed: null,
            open: {},
            details: {},
            now: Date.now(),
        });
        const chart = views.find((view) => view.name === 'by_month');
        expect(chart?.kind === 'chart' && chart.chart?.model.labels.length).toBeGreaterThan(0);
        expect(chart?.kind === 'chart' && chart.state).toBeNull();
    });

    it('falls back to the result’s time column when the block names a column the result lacks', () => {
        const renamed = result(
            [{ name: 'paid_on', kind: 'date', role: 'time' }, ...salesByMonth.columns.slice(1)],
            salesByMonth.rows.map((row) => {
                const { month, ...rest } = row.values;
                return { ...row, values: { paid_on: month!, ...rest } };
            }),
        );
        expect(columnOrTime(renamed, 'month')).toEqual({ name: 'paid_on', fellBack: true });
        expect(columnOrTime(renamed, 'online')).toEqual({ name: 'online', fellBack: false });
        expect(columnOrTime({ columns: [] }, 'month')).toEqual({ name: 'month', fellBack: false });
        // A chart that names no x reads the time column by design: no fallback (CB-452, #200).
        expect(columnOrTime(renamed, undefined)).toEqual({ name: 'paid_on', fellBack: false });
        expect(columnOrTime({ columns: [] }, undefined)).toEqual({ name: '', fellBack: false });
        const run = {
            ...salesRun,
            blocks: { ...salesRun.blocks, by_month: { status: 'ok' as const, result: renamed } },
        };
        const bar = byName(blocks(run), 'by_month');
        expect(bar.kind === 'chart' && bar.chart?.model.labels).toEqual(
            byName(blocks(salesRun), 'by_month').kind === 'chart'
                ? (byName(blocks(salesRun), 'by_month') as Extract<BlockView, { kind: 'chart' }>).chart!.model.labels
                : null,
        );
    });

    it('says a choice’s label, a person’s name and "No value" in tables and charts, and opens rows by their ids', () => {
        const net = { name: 'net', measure: 'net', kind: 'number', role: 'measure' } as const;
        const options = [{ id: 'north', label: 'North' }];
        const by = (name: string, kind: 'select' | 'person') =>
            result(
                [{ name, kind, role: 'group', ...(kind === 'select' ? { options } : {}) }, net],
                [
                    { values: { [name]: kind === 'select' ? 'north' : 'u1', net: 3 } },
                    { values: { [name]: null, net: 1 } },
                ],
                { users: { u1: { name: 'Ada' } } },
            );
        const answers = { by_month: by('month', 'person'), by_region: by('region', 'select') };
        const run: DashboardRunResponse = {
            ...salesRun,
            blocks: {
                ...salesRun.blocks,
                by_month: { status: 'ok', result: answers.by_month },
                by_region: { status: 'ok', result: answers.by_region },
            },
        };
        const chart = {
            ...definition,
            blocks: {
                ...definition.blocks,
                by_month: { ...definition.blocks.by_month!, x: 'month', bucket: undefined },
            },
        } as ReadDefinition;
        const word = (key: string) => en(dashboards(`value.${key}`));
        const words = {
            ...{ none: word('none'), checked: word('checked'), unchecked: word('unchecked') },
            ...{ yes: word('yes'), no: word('no') },
        };
        const table = byName(blocks(run, { words }), 'by_region');
        expect(table.kind === 'table' && table.table?.rows.map(({ key, label }) => [key, label])).toEqual([
            ['["north"]', 'North'],
            ['[null]', 'No value'],
        ]);
        const drawn = byName(blocks(run, { definition: chart, words }), 'by_month');
        expect(drawn.kind === 'chart' && drawn.chart?.model.titles).toEqual(['Ada', 'No value']);
        // A yes or no: a row of it as a group, a cell of it as a cell.
        const paid = result(
            [
                { name: 'region', kind: 'checkbox', role: 'group' },
                { ...net, kind: 'checkbox', role: 'field' },
            ],
            [{ values: { region: true, net: false } }, { values: { region: false, net: true } }],
        );
        const checked = byName(
            blocks({ ...run, blocks: { ...run.blocks, by_region: { status: 'ok', result: paid } } }, { words }),
            'by_region',
        );
        const rows = checked.kind === 'table' ? checked.table!.rows : [];
        expect(rows.map(({ label }) => label)).toEqual(['Checked', 'Not checked']);
        expect(rows.map(({ cells }) => en(cells[1]!.text))).toEqual(['No', 'Yes']);
    });

    it('marks the chart buckets and table rows that hold unverified figures, without a check naming them', () => {
        type Ok = { result: ReturnType<typeof result> };
        const months = (salesRun.blocks.by_month as Ok).result;
        const regions = (salesRun.blocks.by_region as Ok).result;
        const run: DashboardRunResponse = {
            ...salesRun,
            blocks: {
                ...salesRun.blocks,
                by_month: {
                    status: 'ok',
                    result: {
                        ...months,
                        rows: months.rows.map((row, i) => (i === 2 || i === 3 ? { ...row, unverified: true } : row)),
                    },
                },
                by_region: {
                    status: 'ok',
                    result: {
                        ...regions,
                        rows: regions.rows.map((row, i) => (i === 0 ? { ...row, unverified: true } : row)),
                    },
                },
            },
        };
        const chart = byName(blocks(run), 'by_month');
        if (chart.kind !== 'chart' || chart.chart === null) {
            throw new Error('no chart');
        }
        const titles = chart.chart.model.titles;
        expect(en(chart.chart.unverifiedNote!)).toBe(
            `${titles[2]} and ${titles[3]}: includes figures that aren’t checked yet`,
        );
        const table = byName(blocks(run), 'by_region');
        expect(table.kind === 'table' && table.table?.rows.map((row) => row.unverified)).toEqual(
            regions.rows.map((_, i) => i === 0),
        );
    });

    it('draws the table: value, change and total columns, the excluded row, and rows that open', () => {
        const runWithExcluded: DashboardRunResponse = {
            ...salesRun,
            blocks: {
                ...salesRun.blocks,
                by_region: {
                    status: 'ok',
                    result: {
                        ...(salesRun.blocks.by_region as { result: ReturnType<typeof result> }).result,
                        excluded: { rows: 2, value: { orders: 3, net: 410 } },
                    },
                },
            },
        };
        const table = byName(
            blocks(runWithExcluded, {
                open: { by_region: ['West'] },
                details: { [detailKey('by_region', 'West')]: { status: 'ready', answer: salesDetail.answer } },
            }),
            'by_region',
        );
        if (table.kind !== 'table' || table.table === null) {
            throw new Error('no table');
        }
        expect(table.table.columns).toEqual(['Orders', 'Net', 'Change']);
        const northeast = table.table.rows[0]!;
        expect(northeast.label).toBe('Northeast');
        expect(northeast.cells.map((cell) => en(cell.text))).toEqual(['5,412', '$431,060', '+11.2%']);
        expect(northeast.cells[2]!.tone).toBe('good');
        expect(table.table.rows.find((row) => row.label === 'Midwest')!.cells[2]!.tone).toBe('bad');
        expect(table.table.total!.map((cell) => en(cell.text))).toEqual(['18,204', '$1,418,240', '+7.8%']);
        expect(table.table.excluded!.map((cell) => en(cell.text))).toEqual(['3', '$410', '—']);
        expect(table.table.opens).toBe(true);
        const west = table.table.rows.find((row) => row.key === 'West')!;
        expect(west.open).toBe(true);
        expect(west.detail).toMatchObject({ kind: 'rows' });
        expect(west.detail?.kind === 'rows' && west.detail.rows.map((row) => row.label)).toEqual([
            'Furniture',
            'Lighting',
            'Textiles',
        ]);
        expect(table.table.rows.find((row) => row.key === 'Northeast')!.detail).toBeNull();
    });

    it('leaves the excluded row out unless the block asks for it (`showExcluded`)', () => {
        const hidden = readDashboardDefinition({
            ...salesDashboard,
            blocks: {
                ...salesDashboard.blocks,
                by_region: { ...salesDashboard.blocks.by_region, showExcluded: false },
            },
        }) as ReadDefinition;
        const run: DashboardRunResponse = {
            ...salesRun,
            blocks: {
                ...salesRun.blocks,
                by_region: {
                    status: 'ok',
                    result: {
                        ...(salesRun.blocks.by_region as { result: ReturnType<typeof result> }).result,
                        excluded: { rows: 2, value: { orders: 3, net: 410 } },
                    },
                },
            },
        };
        const table = byName(
            dashboardBlocks({ definition: hidden, run, failed: null, open: {}, details: {}, now: NOW }),
            'by_region',
        );
        expect(table.kind === 'table' && table.table?.excluded).toBeNull();
    });

    it('says a detail that is loading, failed or refused by its code', () => {
        const view = (detail: Parameters<typeof dashboardBlocks>[0]['details'][string]) => {
            const table = byName(
                blocks(salesRun, {
                    open: { by_region: ['West'] },
                    details: { [detailKey('by_region', 'West')]: detail },
                }),
                'by_region',
            );
            return table.kind === 'table' ? table.table!.rows.find((row) => row.key === 'West')!.detail : null;
        };
        expect(view({ status: 'loading' })).toEqual({ kind: 'loading' });
        const refused = view({
            status: 'failed',
            error: new DashboardSourceError('refused', 'x', 404, DASHBOARD_ROUTE_CODES.rowNotFound),
        });
        expect(refused?.kind === 'failed' && en(refused.line)).toBe(
            'This row isn’t in the latest figures. Pull to read them again.',
        );
        const noAccess = view({ status: 'ready', answer: { status: 'no_access', source: 'orders' } });
        expect(noAccess?.kind === 'failed' && en(noAccess.line)).toBe(
            'This data is no longer available, or you don’t have access to it.',
        );
    });

    it('draws the checks with Known gaps, and the status pill by the worst check', () => {
        const views = blocks(salesRun);
        const checks = byName(views, 'checks');
        if (checks.kind !== 'checks') {
            throw new Error('no checks');
        }
        expect(en(checks.checked!)).toBe('Checked 12 minutes ago');
        expect(checks.checks.map((check) => [check.name, check.status, en(check.line)])).toEqual([
            ['payouts_match', 'unknown', 'This check couldn’t run.'],
            ['every_region', 'pass', '18,204 rows checked, 0 unmatched.'],
        ]);
        expect(checks.gaps.map(en)).toEqual(['Orders without a paid date: 12 rows']);
        const health = byName(views, 'health');
        expect(health.kind === 'status' && health.status).toBe('unknown');
        expect(health.kind === 'status' && en(health.pill)).toBe('1 check can’t run');
    });

    it('words a share or a newest date with its limit, or why it has none', () => {
        const base = { name: 'a', label: 'Payments have a region', at: 0 };
        const share = { ...base, status: 'fail' as const, share: 14 / 124, max: 0.02, rows: 124, unmatched: 14 };
        expect(en(checkLine(share))).toBe('11.3% of 124 rows don’t meet this. The limit is 2%.');
        expect(en(checkLine({ ...share, whole: { value: 500 } }))).toBe(
            '11.3% of 500 doesn’t meet this. The limit is 2%.',
        );
        const unknown = (reasonCode: 'nothing_to_check' | 'mixed_signs' | 'no_dates') =>
            en(checkLine({ ...base, status: 'unknown', reasonCode }));
        expect(unknown('nothing_to_check')).toBe('There are no rows or amounts to check.');
        expect(unknown('mixed_signs')).toContain('negative');
        expect(unknown('no_dates')).toBe('No row it checks has a date up to today.');
        const fresh = { ...base, status: 'fail' as const, newest: '2026-12-26', limit: '2026-12-27', unmatched: 1 };
        expect(en(checkLine(fresh))).toBe(
            'The newest row is from Dec 26, 2026. It must be from Dec 27, 2026 or later.',
        );
        const gaps = byName(
            blocks({ ...salesRun, checks: salesRun.checks.map((c) => ({ ...share, name: c.name, label: 'Gap' })) }),
            'checks',
        );
        expect(gaps.kind === 'checks' && gaps.gaps.map(en)).toEqual(['Gap: 11.3%']);
    });

    it('binds figures into text as bold, escaped, a dash for one it lacks', () => {
        const summary = byName(blocks(salesRun), 'summary');
        expect(summary.kind === 'text' && summary.markdown).toBe(
            'Net sales were ****\\$1\\,418\\,240****; payouts differ by **—**.',
        );
        expect(boundMarkdown('{{ a }} and {{b}}', { a: '*x* [y](z)' })).toBe('**\\*x\\* \\[y\\]\\(z\\)** and **—**');
        const notes = byName(blocks(salesRun), 'notes');
        expect(notes.kind === 'notes' && notes.markdown).toBe('Net is the order total less refunds.');
    });

    it('says under a block that its figures are from before a refresh, and when', () => {
        const kept = (blocksKept: object, checks: object) =>
            blocks({ ...salesRun, kept: { blocks: blocksKept, checks } } as DashboardRunResponse)
                .filter((view) => view.kept !== null)
                .map(({ name, kept: line }) => [name, line!]);
        const line = dashboards('block.from', { time: keptTime(NOW, NOW) });
        expect(kept({ by_region: NOW }, {})).toEqual([['by_region', line]]);
        // The text quotes the tiles, and a check; the list and the status show the checks.
        expect(kept({ kpis: NOW }, {}).map(([name]) => name)).toEqual(['kpis', 'summary']);
        expect(
            kept({}, { payouts_match: NOW })
                .map(([name]) => name)
                .sort(),
        ).toEqual(['checks', 'health', 'summary']);
        // The tiles draw a small line from the months: that one is older, their figures aren't.
        const months = salesRun.blocks.by_month!;
        const withLine = JSON.parse(JSON.stringify(months)) as typeof months;
        if (withLine.status === 'ok') {
            withLine.result.rows.forEach((row, i) => (row.values.net = i));
        }
        const small = blocks({
            ...salesRun,
            blocks: { ...salesRun.blocks, by_month: withLine },
            kept: { blocks: { by_month: NOW }, checks: {} },
        } as DashboardRunResponse);
        expect(byName(small, 'kpis').kept).toEqual(dashboards('block.line-from', { time: keptTime(NOW, NOW) }));
        expect(byName(small, 'by_month').kept).toEqual(line);
        expect(kept({ by_month: NOW }, {})).toEqual([['by_month', line]]);
        // Only when: why stands once, over the blocks.
        expect(en(line)).toMatch(/^From \d+:\d\d\s[AP]M$/);
    });

    it('shows a block of a kind this build doesn’t know by its title, to open on the web', () => {
        const future = readDashboardDefinition(futureBlockDashboard) as ReadDefinition;
        const views = dashboardBlocks({
            definition: future,
            run: salesRun,
            failed: null,
            open: {},
            details: {},
            now: NOW,
        });
        expect(byName(views, 'map')).toEqual({
            name: 'map',
            title: 'Orders on a map',
            kept: null,
            dates: null,
            zones: [],
            explains: [],
            description: null,
            kind: 'unsupported',
        });
    });

    it('says a block the person can’t read, one that failed by its code, and one with no answer', () => {
        const run: DashboardRunResponse = {
            ...salesRun,
            blocks: {
                ...salesRun.blocks,
                by_month: { status: 'no_access', source: 'payouts' },
                by_region: { status: 'error', code: DASHBOARD_RUN_CODES.queryTimeout, message: 'internal words' },
            },
        };
        const views = blocks(run);
        const bar = byName(views, 'by_month');
        expect(bar.kind === 'chart' && bar.state?.kind).toBe('no-access');
        expect(bar.kind === 'chart' && bar.state?.kind === 'no-access' && en(bar.state.line)).toBe(
            'This data is no longer available, or you don’t have access to it.',
        );
        const table = byName(views, 'by_region');
        expect(table.kind === 'table' && table.state?.kind === 'error' && en(table.state.line)).toBe(
            'This block took too long to read. Pull to try again.',
        );
        expect(answerState(undefined, false)).toEqual({ kind: 'loading' });
        expect(answerState(undefined, true)?.kind).toBe('error');
        // No run and a failure: every data block says it.
        const failed = blocks(null, { failed: sourceErrorLine(null) });
        const kpis = byName(failed, 'kpis');
        expect(kpis.kind === 'tiles' && kpis.state?.kind === 'error' && en(kpis.state.line)).toBe(
            'Couldn’t reach the server. Pull to try again.',
        );
    });
});

describe('a step the server chose', () => {
    const block = salesRun.blocks.by_month as Extract<(typeof salesRun.blocks)[string], { status: 'ok' }>;
    const { bucket: _, ...chart } = definition.blocks.by_month as Extract<
        ReadDefinition['blocks'][string],
        { type: 'bar' }
    >;
    const table = {
        ...{
            type: 'table' as const,
            title: 'By month',
            query: chart.query,
            label: { column: chart.x!, label: 'Date' },
        },
        columns: chart.series,
    };
    const shown = (of: object, step: 'month' | 'day') =>
        byName(
            blocks(
                {
                    ...salesRun,
                    blocks: { ...salesRun.blocks, by_month: { ...block, result: { ...block.result, step } } },
                },
                { definition: { ...definition, blocks: { ...definition.blocks, by_month: of as never } } },
            ),
            'by_month',
        ) as unknown as { chart: { model: { labels: string[] } } };

    it('names the dates in a chart and a table', () => {
        expect(shown(chart, 'month').chart.model.labels.at(-1)).toBe('Dec');
        expect(shown(chart, 'day').chart.model.labels.at(-1)).toBe('Dec 1');
        expect(JSON.stringify(shown(table, 'month'))).toContain('"Dec 2026"');
        expect(JSON.stringify(shown(table, 'day'))).toContain('"Dec 1, 2026"');
    });
});

describe('changes', () => {
    it('moves a percent in points, never a percent of a percent', () => {
        const percent = { kind: 'percent' as const };
        expect(en(tileChange(0.42, 0.38, percent, 'up')!.text)).toBe('4 pts');
        expect(en(tileChange(0.381, 0.42, percent, 'up')!.text)).toBe('3.9 pts');
        expect(en(cellChange(0.42, 0.38, percent, 'up')!.text)).toBe('+4 pts');
        expect(en(cellChange(0.38, 0.42, percent, 'down')!.text)).toBe('−4 pts');
        expect(cellChange(0.38, 0.42, percent, 'down')!.tone).toBe('good');
        // What a metric that says no way is good comes with.
        expect(tileChange(3, 2, undefined, 'none')).toMatchObject({ direction: 'up', tone: 'flat' });
    });

    it('moves anything else as a share of the previous figure, and shows the difference over 0', () => {
        const usd = { kind: 'currency' as const, currency: 'USD' };
        expect(en(tileChange(110, 100, usd, 'up')!.text)).toBe('10.0%');
        expect(en(tileChange(50, 0, usd, 'up')!.text)).toBe('$50');
        expect(cellChange(50, 0, usd, 'up')).toBeNull();
        expect(tileChange(null, 100, usd, 'up')).toBeNull();
    });
});

describe('words for codes', () => {
    it('words every route code and every run code (a Record over each list), never the server’s text', () => {
        for (const code of Object.values(DASHBOARD_ROUTE_CODES)) {
            expect(en(ROUTE_COPY[code]), code).not.toMatch(/^app\.dashboards:/);
        }
        for (const code of Object.values(DASHBOARD_RUN_CODES)) {
            expect(en(RUN_COPY[code]), code).not.toMatch(/^app\.dashboards:/);
        }
        expect(Object.keys(ROUTE_COPY).sort()).toEqual(Object.values(DASHBOARD_ROUTE_CODES).sort());
        expect(Object.keys(RUN_COPY).sort()).toEqual(Object.values(DASHBOARD_RUN_CODES).sort());
        // A code the list doesn't have reads as query_failed.
        expect(runCodeLine('something.new')).toEqual(RUN_COPY[DASHBOARD_RUN_CODES.queryFailed]);
    });

    it('sends the person to the web to publish what has to be looked over first', () => {
        const refusal = (more: object) =>
            sourceErrorOf(new HttpError('/x', 409, 'x', DASHBOARD_ROUTE_CODES.reloadToEdit, { error: 'x', ...more }));
        expect(en(sourceErrorLine(refusal({ reviewFirst: true })))).toBe('Publish this one on the web.');
        // What an app from before it says to the same answer.
        expect(en(sourceErrorLine(refusal({})))).toBe('Open this dashboard on the web to edit it.');
    });

    it('says why a read failed: the route’s code, no answer, the rate limit, anything else', () => {
        const refused = new DashboardSourceError('refused', 'x', 404, DASHBOARD_ROUTE_CODES.notFound);
        expect(sourceErrorLine(refused)).toEqual(ROUTE_COPY[DASHBOARD_ROUTE_CODES.notFound]);
        expect(en(sourceErrorLine(new DashboardSourceError('offline', 'x')))).toBe(
            'Couldn’t reach the server. Pull to try again.',
        );
        expect(sourceErrorLine(new DashboardSourceError('failed', 'x', 429))).toEqual(
            RUN_COPY[DASHBOARD_RUN_CODES.rateLimited],
        );
        expect(en(sourceErrorLine(new DashboardSourceError('failed', 'x', 500)))).toBe(
            'Couldn’t load this dashboard. Pull to try again.',
        );
    });
});

describe('the run’s line', () => {
    const offline = new DashboardSourceError('offline', 'x');
    const failed = new DashboardSourceError('failed', 'x', 500);
    const settledRun = { run: salesRun as ShownRun, definition, error: null, running: false, now: NOW, pulls: 0 };

    it('says when the run shown ran, and that it is the last one offline', () => {
        expect(runLine({ ...settledRun, run: null })).toBeNull();
        expect(runLine(settledRun)?.key).toBe('app.dashboards:page.updated');
        expect(runLine({ ...settledRun, error: offline })?.key).toBe('app.dashboards:page.offline');
        expect(runLine({ ...settledRun, error: failed })?.key).toBe('app.dashboards:page.stale');
    });

    it('says once, over the blocks, which figures are from before a refresh, and why', () => {
        const line = (run: ShownRun, more: object = {}) =>
            en(runLine({ ...settledRun, run, ...more })!).replace(/\u202f/g, ' ');
        const at = (minute: number) => new Date(2026, 11, 26, 12, minute).getTime();
        const now = at(40);
        const kept = (blocks: Record<string, number>): ShownRun => ({
            ...salesRun,
            at: at(38),
            kept: { blocks, checks: {} },
        });
        // The tiles, and the text that quotes them.
        expect(line(kept({ kpis: at(37) }), { now })).toBe(
            'Updated 12:38 PM, 2 blocks from 12:37 PM. Too much was asked for at once.',
        );
        expect(line(kept({ by_region: at(37) }), { now })).toContain('PM, 1 block from 12:37 PM.');
        expect(line(kept({ kpis: at(37), by_region: at(15) }), { now })).toBe(
            'Updated 12:38 PM, 3 blocks from 12:15 PM or later. Too much was asked for at once.',
        );
        const whole = keepAll({
            ...salesRun,
            at: at(37),
            checks: salesRun.checks.map((one) => ({ ...one, at: at(37) })),
        });
        expect(line(whole, { now })).toBe('Figures from 12:37 PM. Too much was asked for at once.');
        // The next day, with its date.
        expect(line(whole, { now: now + 86_400_000 })).toContain('Figures from Dec 26, 12:37 PM.');
        // Offline after a refresh that read nothing: the figures' own time, not that refresh's.
        const later = { ...whole, at: at(38) };
        expect(runLine({ ...settledRun, run: later, error: offline })).toEqual(
            dashboards('page.offline', { time: at(37) }),
        );
    });

    it('tells a screen reader of older figures once per refresh', () => {
        const run = keepAll({ ...salesRun, at: 60_000 });
        const said = staleNotice(null, { ...settledRun, run, reading: false })!;
        expect(said.line).toEqual(runLine({ ...settledRun, run }));
        for (const state of [
            { ...settledRun, run, reading: false },
            // The next day, nothing new to say; nor while the next refresh is out.
            { ...settledRun, run, now: NOW + 86_400_000, reading: false },
            { ...settledRun, run, running: true, reading: true },
        ]) {
            expect(staleNotice(said, state)).toBe(said);
        }
        // Not before the refresh is over.
        expect(staleNotice(null, { ...settledRun, run, reading: true })).toBeNull();
        const next = staleNotice(said, { ...settledRun, run: { ...run, at: 120_000 }, reading: false });
        expect(next).not.toBe(said);
        // Pulled again and refused again: the same words, for another pull.
        expect(staleNotice(said, { ...settledRun, run, pulls: 1, reading: true })).toBe(said);
        expect(staleNotice(said, { ...settledRun, run, pulls: 1, reading: false })).toMatchObject({
            line: said.line,
            pulls: 1,
        });
        expect(staleNotice(next, { ...settledRun, reading: false })).toBeNull();
    });

    it('tells a screen reader once that the figures are no longer current', () => {
        const run = salesRun;
        const settled = { ...settledRun, reading: false };
        expect(staleNotice(null, settled)).toBeNull();
        const said = staleNotice(null, { ...settled, error: offline });
        expect(said).toEqual({ of: `${run.at}`, line: runLine({ ...settled, error: offline }), pulls: 0 });
        // The definition is answered and the run is out, or fails again, one way or the other: nothing new.
        for (const state of [
            { ...settled, error: offline, reading: true },
            { ...settled, reading: true },
            { ...settled, running: true, reading: true },
            { ...settled, error: failed },
        ]) {
            expect(staleNotice(said, state)).toBe(said);
        }
        // Current again: the next outage is said, though no newer run came.
        expect(staleNotice(said, settled)).toBeNull();
        // Lost, it leaves nothing to say.
        expect(staleNotice(said, { ...settled, run: null, error: failed })).toBeNull();
    });

    it('says how long ago checks ran', () => {
        expect(en(checkedLine(0, 10_000))).toBe('Checked just now');
        expect(en(checkedLine(0, 60_000))).toBe('Checked 1 minute ago');
        expect(en(checkedLine(0, 3 * 3_600_000))).toBe('Checked 3 hours ago');
        expect(en(checkedLine(0, 3 * 86_400_000))).toBe('Checked 3 days ago');
        expect(pillLine([]).status).toBeNull();
        expect(en(pillLine([{ status: 'pass' }, { status: 'fail' }, { status: 'fail' }]).pill)).toBe(
            '2 checks failing',
        );
    });
});

describe('settings', () => {
    it('lists each parameter with its choices, the one that holds checked', () => {
        const rows = paramRows(definition.parameters ?? [], { basis: 'accrual', period: 'ytd', channel: 'online' });
        expect(rows.map((row) => [row.name, row.kind, en(row.value)])).toEqual([
            ['basis', 'choice', 'Accrual'],
            ['period', 'window', 'Year to date'],
            ['channel', 'choice', 'Online'],
        ]);
        const period = rows[1]!;
        expect(
            period.kind === 'window' &&
                period.options.map((option) => [option.value, en(option.label), option.checked]),
        ).toEqual([
            ['trailing_12_months', 'Trailing 12 months', false],
            ['ytd', 'Year to date', true],
            ['previous_year', 'Previous year', false],
        ]);
        const basis = rows[0]!;
        expect(basis.kind === 'choice' && basis.help).toBe('Counts orders in the month they were placed.');
    });

    it('says a date range and a last-n window', () => {
        const rows = paramRows(
            [{ name: 'range', label: 'Range', kind: 'date_range', default: ['2026-01-01', '2026-03-31'] }],
            {},
        );
        expect(rows[0]).toMatchObject({ kind: 'date_range', from: '2026-01-01', to: '2026-03-31' });
        expect(en(rows[0]!.value)).toBe('Jan 1, 2026 to Mar 31, 2026');
        expect(en(windowLine({ last_n: { count: 3, unit: 'month' } }))).toBe('Last 3 months');
        expect(en(windowLine({ last_n: { count: 1, unit: 'day' } }))).toBe('Last 1 day');
        expect(en(windowLine('ytd'))).toBe('Year to date');
    });
});

describe('a window setting with no choices', () => {
    const span = {
        name: 'span',
        label: 'Span',
        kind: 'window',
        default: { last_n: { count: 30, unit: 'day' } },
    } as const;
    const options = (row: ReturnType<typeof paramRows>[number]) =>
        row.kind === 'window' ? row.options.map((option) => [option.value, en(option.label), option.checked]) : [];

    it('offers the named windows, then Dates and Last, as the web does', () => {
        const [row] = paramRows([span as never], {});
        expect(options(row!)).toEqual([
            ['ytd', 'Year to date', false],
            ['previous_year', 'Previous year', false],
            ['trailing_12_months', 'Trailing 12 months', false],
            ['this_month', 'This month', false],
            ['previous_month', 'Previous month', false],
            [WINDOW_DATES, 'Dates', false],
            [WINDOW_LAST, 'Last', true],
        ]);
    });

    it('shows a last-30-days default as Last, with its count and unit, and the chip in words', () => {
        const [row] = paramRows([span as never], {});
        expect(row).toMatchObject({ kind: 'window', custom: { kind: 'last', count: 30, unit: 'day' } });
        expect(en(row!.value)).toBe('Last 30 days');
    });

    it('shows two dates as Dates, with the dates to adjust', () => {
        const [row] = paramRows([span as never], { span: { between: ['2026-01-01', '2026-01-31'] } });
        expect(row).toMatchObject({ kind: 'window', custom: { kind: 'dates', from: '2026-01-01', to: '2026-01-31' } });
        expect(options(row!).filter(([, , checked]) => checked)).toEqual([[WINDOW_DATES, 'Dates', true]]);
    });

    it('marks a named window and holds no custom window then', () => {
        const [row] = paramRows([span as never], { span: 'ytd' });
        expect(row).toMatchObject({ custom: null });
        expect(options(row!).filter(([, , checked]) => checked)).toEqual([['ytd', 'Year to date', true]]);
    });

    it('starts Dates at the last 30 days and Last at 30 days, as the web does', () => {
        const now = new Date(2026, 11, 22, 15, 0);
        expect(windowPick(WINDOW_DATES, now)).toEqual({ between: ['2026-11-23', '2026-12-22'] });
        expect(windowPick(WINDOW_DATES, new Date(2026, 0, 10))).toEqual({ between: ['2025-12-12', '2026-01-10'] });
        expect(windowPick(WINDOW_LAST, now)).toEqual({ last_n: { count: 30, unit: 'day' } });
        expect(windowPick('ytd', now)).toBe('ytd');
    });

    it('offers only its own choices when it has some', () => {
        const [row] = paramRows([{ ...span, default: 'ytd', choices: ['ytd', 'previous_year'] } as never], {});
        expect(options(row!).map(([value]) => value)).toEqual(['ytd', 'previous_year']);
        expect(row).toMatchObject({ custom: null });
    });
});

describe('a table’s columns on a phone (CB-452)', () => {
    const short = { label: 80, figure: 60, fontScale: 1 };

    it('counts the lines a name takes, broken between words, and widens a little for a long word', () => {
        const size = 15;
        const width = textWidth('Acme Garden', size);
        expect(
            ['Acme', 'Acme Garden', 'Acme Garden Goods', 'Acme Garden Goods for Bob'].map((n) =>
                nameLines(n, size, width),
            ),
        ).toEqual([1, 1, 2, 3]);
        // A word wider than the column breaks inside.
        expect(nameLines('Gardensupplies', size, textWidth('Garden', size))).toBeGreaterThan(1);
        expect(nameLines('', size, width)).toBe(1);
        const label = (word: number) => tableLayout(326, 5, { label: 400, word, figure: 72, fontScale: 1 }).label;
        expect([90, 130, 300].map(label)).toEqual([TABLE_LABEL_MIN, 130, TABLE_WORD_MAX]);
    });

    it('shares out the space when every column fits, with no scroll', () => {
        const layout = tableLayout(400, 2, short);
        expect(layout.scrolls).toBe(false);
        expect(layout.width).toBe(400);
        expect(layout.label).toBeGreaterThanOrEqual(TABLE_LABEL_MIN);
        expect(layout.figure).toBeGreaterThanOrEqual(TABLE_FIGURE_MIN);
        expect(layout.label + 2 * (layout.figure + TABLE_GAP)).toBeCloseTo(400);
    });

    it('fits two figure columns in a 390-point phone’s card, with no scroll (#349)', () => {
        // 390 points less the screen's and the card's padding.
        expect(tableLayout(323, 2, short).scrolls).toBe(false);
    });

    it.each([
        ['at the default size', 309, 1, short, false],
        ['with a longer figure', 309, 1, { ...short, figure: 130 }, false],
        ['at larger text', 324, 1.3, { label: 140, figure: 110 }, false],
        ['with a figure too long to stand beside a name', 309, 1.3, { label: 140, figure: 190 }, true],
        ['at the largest text', 309, 3.1, { label: 230, figure: 280 }, true],
        ['with a figure wider than the card', 309, 3.1, { label: 230, figure: 700 }, true],
    ])('cuts no figure wherever a scroll comes to rest, %s', (_, available, fontScale, need, stacked) => {
        for (const columns of [4, 6, 20]) {
            const layout = tableLayout(available, columns, { ...need, fontScale });
            expect(layout).toMatchObject({ scrolls: true, stacked });
            const { figure, stops, width } = layout;
            const start = stacked ? 0 : layout.label + TABLE_GAP;
            expect(figure).toBeGreaterThanOrEqual(Math.min(need.figure, available - TABLE_SHADE));
            // The last stop is the end, and each has whole columns between the names and the shade.
            expect(stops.at(-1)! + available).toBeCloseTo(width);
            for (const stop of stops) {
                const edges = Array.from({ length: columns }, (__, i) => start + i * (figure + TABLE_GAP) - stop);
                const seen = edges.filter((left) => left + figure > start + 0.01 && left < available - TABLE_SHADE);
                expect(seen.length).toBeGreaterThan(0);
                for (const left of seen) {
                    expect(left).toBeGreaterThan(start - 0.01);
                    expect(left + figure).toBeLessThan(available - TABLE_SHADE + 0.01);
                }
            }
        }
    });

    it('puts the names over the figures at large text, without a scroll when those fit', () => {
        const layout = tableLayout(326, 2, { label: 200, figure: 150, fontScale: 2 });
        expect(layout).toMatchObject({ stacked: true, label: 326, width: 326, scrolls: false });
        expect(2 * layout.figure + TABLE_GAP).toBeCloseTo(326);
    });
});

it('shows a share a text binds, on the definition a reader gets', () => {
    // Both read the dashboard without `?form=edit`, where the check is a stand-in count.
    const stored = {
        ...salesDashboard,
        blocks: {
            ...salesDashboard.blocks,
            summary: { type: 'text', title: 'Summary', markdown: 'Without a region: {{ check.has_region.share }}.' },
        },
        checks: [
            ...salesDashboard.checks!,
            {
                name: 'has_region',
                label: 'Orders have a region',
                share: { source: 'orders', where: { field: 'region', op: 'is_empty' }, of: { op: 'count' }, max: 0.02 },
            },
        ],
    };
    expect(checkDashboardDefinition(stored).ok).toBe(true);
    const def = readDashboardDefinition(readerForm(stored))!;
    expect(def.checks!.at(-1)).toHaveProperty('count');
    const figures = { status: 'fail' as const, share: 14 / 124, max: 0.02, rows: 124, unmatched: 14 };
    const share = { name: 'has_region', label: 'Orders have a region', at: 0, ...figures };
    const run = { ...salesRun, checks: [...salesRun.checks, share] };
    const summary = byName(blocks(run, { definition: def }), 'summary');
    expect(summary.kind === 'text' && summary.markdown).toBe('Without a region: **11\\.3\\%**.');
});

describe('the Spaces a dashboard can be shared to', () => {
    it('are the ones the person edits, oldest first as on the web, whatever order the phone keeps them in', () => {
        const space = (id: string, createdAt: number, access: Space['access'] = 'editor') =>
            ({ id, name: id, createdAt, access }) as Space;
        const kept = [space('b', 3), space('a', 3), space('zed', 1), space('read', 2, 'reader'), space('mid', 2)];
        expect(editedSpaces(kept).map(({ id }) => id)).toEqual(['zed', 'mid', 'a', 'b']);
    });
});

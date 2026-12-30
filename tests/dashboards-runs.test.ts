/**
 * Running a dashboard (CB-452, build step 12c), over a stand-in spec
 * runner: what each failure answers, which queries run (a shared one
 * once, only what the asked blocks need), and how a window's answer and
 * its comparisons' become one result.
 */
import { expect, it } from 'vitest';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { checkDashboardDefinition, type DashboardDefinition } from '@socio/shared/dashboards/definition';
import type { SpecResult, SpecRunBody } from '@socio/shared/dataset-query/result';

import { DashboardRuns, detailProbes, mergeResults, needed, rowConditions } from '../src/server/dashboards/runs.js';

const ctx = { workspaceTimeZone: 'UTC' };
const how = { fresh: false, at: 1_000 };

const result = (columns: Array<[string, SpecResult['columns'][number]['role']]>, rows: object[]): SpecResult => ({
    engine: 'sqlite',
    columns: columns.map(([name, role]) => ({ name, role, kind: role === 'measure' ? 'number' : 'text' })),
    rows: rows.map((values) => ({ values: values as SpecResult['rows'][number]['values'] })),
    totals: null,
    truncated: false,
    timeZone: 'UTC',
    today: '2026-12-05',
    sourceRange: { from: '2026-01-01', to: '2026-12-05' },
    at: 5,
    cached: false,
});

const definition = (extra: Record<string, unknown> = {}): DashboardDefinition => {
    const def = {
        schema: 1,
        title: 'Sales',
        sources: {
            orders: { dataset: 'ds_1', table: 'orders' },
            ledger: { plugin: 'acme', source: 'ledger' },
        },
        layout: { rows: [{ blocks: ['kpis', 'by_region', 'chart'] }, { blocks: ['ledger', 'note'] }] },
        blocks: {
            kpis: {
                type: 'tiles',
                title: 'Totals',
                query: { source: 'orders', measures: [{ name: 'net', op: 'sum', field: 'amount' }] },
                tiles: [{ measure: 'net', label: 'Net' }],
            },
            by_region: {
                type: 'table',
                title: 'By region',
                query: {
                    source: 'orders',
                    groupBy: [{ field: 'region' }],
                    measures: [{ name: 'net', op: 'sum', field: 'amount' }],
                },
                label: { column: 'region', label: 'Region' },
                columns: [{ column: 'net', label: 'Net' }],
            },
            chart: {
                type: 'bar',
                title: 'By region',
                query: { block: 'by_region' },
                x: 'region',
                xLabel: 'Region',
                series: [{ column: 'net', label: 'Net' }],
            },
            ledger: {
                type: 'tiles',
                title: 'Ledger',
                query: { source: 'ledger', measures: [{ name: 'net', op: 'sum', field: 'amount' }] },
                tiles: [{ measure: 'net', label: 'Net' }],
            },
            note: { type: 'text', title: 'Note', markdown: 'Net is {{ tile.kpis.net }}; {{ check.matches.left }}.' },
        },
        checks: [
            {
                name: 'matches',
                label: 'Matches',
                compare: {
                    left: { source: 'orders', measure: { op: 'sum', field: 'amount' } },
                    right: { source: 'ledger', measure: { op: 'sum', field: 'amount' } },
                },
            },
        ],
        ...extra,
    };
    const checked = checkDashboardDefinition(def);
    expect(checked.problems).toEqual([]);
    if (!checked.ok) {
        throw new Error('The definition has problems.');
    }
    return checked.definition;
};

/** A runner answering by the spec's first measure's name, recording each spec it ran. */
const runner = (answer: (body: SpecRunBody) => Promise<SpecResult | { ok: false; problems: [] }>) => {
    const ran: SpecRunBody[] = [];
    return {
        ran,
        runs: new DashboardRuns({
            specs: {
                run: (_userId, body, surface, at) => {
                    expect([surface, at]).toEqual(['dashboard', how.at]);
                    ran.push(body);
                    return answer(body);
                },
            },
        }),
    };
};

it('runs a shared query once, and answers a plugin source as unavailable without running it', async () => {
    const { ran, runs } = runner(async (body) => {
        const spec = body.spec as { groupBy?: unknown[]; measures: Array<{ name: string }> };
        return spec.groupBy
            ? result(
                  [
                      ['region', 'group'],
                      ['net', 'measure'],
                  ],
                  [{ region: 'West', net: 3 }],
              )
            : result([[spec.measures[0]!.name, 'measure']], [{ [spec.measures[0]!.name]: 7 }]);
    });
    const answer = await runs.run('ada', definition(), {}, ctx, how);
    expect(Object.keys(answer.blocks).sort()).toEqual(['by_region', 'chart', 'kpis', 'ledger']);
    expect(answer.blocks.chart).toBe(answer.blocks.by_region);
    expect(answer.blocks.ledger).toMatchObject({ status: 'error', code: 'dashboards.source_unavailable' });
    // kpis, by_region (once for the chart too) and the check's readable side.
    expect(ran).toHaveLength(3);
    expect(answer.checks).toEqual([
        expect.objectContaining({ name: 'matches', status: 'unknown', left: 7, right: null, at: how.at }),
    ]);
    expect(answer.checks[0]!.reason).toBe('Plugin data sources aren’t available yet.');
});

it('answers each failure with its code, and a source the viewer can’t read as no_access', async () => {
    const failures: Array<[unknown, unknown]> = [
        [
            new DataError('No such dataset.', 404, 'dataspace.dataset_not_found'),
            { status: 'no_access', source: 'orders' },
        ],
        [new DataError('Not yours.', 403, 'dataspace.forbidden'), { status: 'no_access', source: 'orders' }],
        [
            new DataError('Too many.', 429, 'dataspace.query_rate_limited'),
            { status: 'error', code: 'dataspace.query_rate_limited', message: 'Too many.' },
        ],
        [
            new DataError('Slow.', 504, 'dataspace.query_timeout'),
            { status: 'error', code: 'dataspace.query_timeout', message: 'Slow.' },
        ],
        // A data space code a dashboard doesn't list is a failed query, its text never passed on.
        [new DataError('Odd.', 400, 'dataspace.something_else'), { status: 'error', code: 'dashboards.query_failed' }],
        [new Error('boom: /secret/path'), { status: 'error', code: 'dashboards.query_failed' }],
    ];
    for (const [error, expected] of failures) {
        const { runs } = runner(() => Promise.reject(error));
        const answer = await runs.run('ada', definition(), {}, ctx, { ...how, only: ['kpis'] });
        expect(answer.blocks.kpis, String(error)).toEqual(expected);
    }
    // A check says when waiting is all it takes, and only then: not with a side that is never there.
    const limited = runner(() => Promise.reject(new DataError('Too many.', 429, 'dataspace.query_rate_limited')));
    const readable = definition();
    const check = readable.checks![0] as { compare: { left: { source: string }; right: { source: string } } };
    check.compare.right = check.compare.left;
    for (const [def, reasonCode] of [
        [definition(), 'source_unavailable'],
        [readable, 'rate_limited'],
    ] as const) {
        const { checks } = await limited.runs.run('ada', def, {}, ctx, how);
        expect(checks[0]).toMatchObject({ status: 'unknown', reasonCode });
    }
    const { runs } = runner(async () => ({ ok: false, problems: [] }));
    expect((await runs.run('ada', definition(), {}, ctx, { ...how, only: ['kpis'] })).blocks.kpis).toEqual({
        status: 'error',
        code: 'dataspace.spec_problems',
    });
});

it('runs only the asked blocks, the blocks they read and the checks they show', () => {
    const def = definition();
    expect(needed(def, ['chart'])).toEqual({ blocks: new Set(['chart', 'by_region']), checks: new Set() });
    expect(needed(def, ['note'])).toEqual({ blocks: new Set(['note', 'kpis']), checks: new Set(['matches']) });
});

it('narrows to a row by its groups, buckets, time bucket and segments', () => {
    const grouped = result(
        [
            ['region', 'group'],
            ['net', 'measure'],
        ],
        [],
    );
    grouped.columns[0]!.field = 'region';
    const byRegion = { groupBy: [{ field: 'region' }] };
    expect(rowConditions(grouped, { values: { region: 'West', net: 1 } }, byRegion)).toEqual([
        { field: 'region', value: 'West' },
    ]);
    expect(rowConditions(grouped, { values: { region: null, net: 1 } }, byRegion)).toEqual([
        { field: 'region', value: null },
    ]);
    // A field grouped in buckets narrows to its bucket.
    expect(
        rowConditions(
            grouped,
            { values: { region: '2026-01-01', net: 1 } },
            { groupBy: [{ field: 'region', bucket: 'month' }] },
        ),
    ).toEqual([{ field: 'region', value: '2026-01-01', bucket: 'month' }]);
    // A grouping by element narrows to the rows holding the element.
    expect(
        rowConditions(grouped, { values: { region: 'West', net: 1 } }, { groupBy: [{ field: 'region', each: true }] }),
    ).toEqual([{ field: 'region', value: 'West', each: true }]);
    // A column the spec doesn't explain places the row by nothing the detail can read.
    expect(
        rowConditions(grouped, { values: { region: 'West', net: 1 } }, { groupBy: [{ field: 'other' }] }),
    ).toBeNull();
    const bucketed = result(
        [
            ['paid_on', 'time'],
            ['net', 'measure'],
        ],
        [],
    );
    const time = { field: 'paid_on', bucket: 'month' as const };
    expect(rowConditions(bucketed, { values: { paid_on: '2026-01-01', net: 1 } }, { time })).toEqual([
        { time: ['paid_on'], bucket: 'month', value: '2026-01-01' },
    ]);
    expect(rowConditions(bucketed, { values: { paid_on: '2026-01-01', net: 1 } })).toBeNull();
    const segmented = result(
        [
            ['size', 'segment'],
            ['net', 'measure'],
        ],
        [],
    );
    const size = {
        name: 'size',
        rules: [{ label: 'Large', when: { field: 'net', op: 'gt' as const, value: 5 } }],
        other: 'Small',
    };
    expect(
        rowConditions(
            segmented,
            { values: { size: 'Small', net: 1 } },
            { groupBy: [{ segment: 'size' }], segments: size },
        ),
    ).toEqual([{ segment: size, places: [1] }]);
});

it('merges a window’s answer and its comparisons’ by group, totals and subtotals too', () => {
    const main = {
        ...result(
            [
                ['region', 'group'],
                ['net', 'measure'],
            ],
            [
                { region: 'West', net: 3 },
                { region: null, net: 1 },
            ],
        ),
        totals: { net: 4 },
        cached: true,
    };
    const comparisons = {
        ...result(
            [
                ['region', 'group'],
                ['net:previous_year', 'measure'],
            ],
            [
                { region: null, 'net:previous_year': 2 },
                { region: 'East', 'net:previous_year': 5 },
            ],
        ),
        totals: { 'net:previous_year': 7 },
        windows: [{ label: 'previous_year', from: '2025-01-01', to: '2025-12-31', partial: false }],
        sourceRange: { from: '2025-01-01', to: '2025-12-31' },
    };
    const merged = mergeResults(main, comparisons);
    expect(merged.columns.map((c) => c.name)).toEqual(['region', 'net', 'net:previous_year']);
    expect(merged.rows.map((r) => r.values)).toEqual([
        { region: 'West', net: 3, 'net:previous_year': null },
        { region: null, net: 1, 'net:previous_year': 2 },
        { region: 'East', net: null, 'net:previous_year': 5 },
    ]);
    expect(merged.totals).toEqual({ net: 4, 'net:previous_year': 7 });
    expect(merged.windows).toEqual(comparisons.windows);
    expect(merged.sourceRange).toEqual({ from: '2025-01-01', to: '2026-12-05' });
    expect(merged.cached).toBe(false);
});

it('tells how many days count of each window’s bucket once their answers are one', () => {
    const at = (columns: Parameters<typeof result>[0], rows: Parameters<typeof result>[1]) => ({
        ...result(columns, rows),
        today: '2026-12-29',
    });
    const main = {
        ...at(
            [
                ['month', 'time'],
                ['net', 'measure'],
            ],
            [
                { month: '2026-11-01', net: 3 },
                { month: '2026-12-01', net: 1 },
            ],
        ),
        window: { label: 'between', from: '2026-11-01', to: '2026-12-29', partial: true },
    };
    const earlier = at(
        [
            ['period', 'period'],
            ['month:previous_year', 'time'],
            ['net:previous_year', 'measure'],
        ],
        [
            { period: 1, 'month:previous_year': '2025-11-01', 'net:previous_year': 4 },
            { period: 2, 'month:previous_year': '2025-12-01', 'net:previous_year': 5 },
        ],
    );
    const comparisons = {
        ...earlier,
        columns: earlier.columns.map((column) =>
            column.role === 'period' ? column : { ...column, window: 'previous_year' },
        ),
        windows: [{ label: 'previous_year', from: '2025-11-01', to: '2025-12-31', partial: false }],
    };
    expect(mergeResults(main, comparisons, 'month').rows.map(({ cut }) => cut)).toEqual([
        undefined,
        [
            { days: 29, of: 31 },
            { window: 'previous_year', days: 31, of: 31 },
        ],
    ]);
});

const sizeSegment = {
    name: 'size',
    rules: [{ label: 'Early', when: { field: 'paid_on', op: 'lt' as const, value: '01:00' } }],
    other: 'Late',
};

it('has no detail for a segment row when the detail reads in another zone', async () => {
    const block = (detailZone?: string) => ({
        name: 'by_size',
        query: {
            source: 'orders',
            groupBy: [{ segment: 'size' }],
            segments: sizeSegment,
            measures: [{ name: 'net', op: 'sum', field: 'amount' }],
            timeZone: 'UTC',
        },
        detail: { source: 'orders', groupBy: [{ field: 'id' }], ...(detailZone ? { timeZone: detailZone } : {}) },
        label: 'size',
    });
    const parent = result(
        [
            ['size', 'segment'],
            ['net', 'measure'],
        ],
        [{ size: 'Early', net: 1 }],
    );
    const run = async (zone?: string) => {
        const { runs, ran } = runner(async () => parent);
        const b = block(zone);
        const opened = { table: { query: b.query }, detail: { query: b.detail }, label: b.label };
        const answer = await runs.detail('ada', definition(), opened as never, '["Early"]', {}, ctx, how);
        return { answer, ran: ran.length };
    };
    // The segment's rules read days in the table's zone: another zone's detail would miss rows.
    expect((await run('America/New_York')).answer).toBe('no_detail');
    expect((await run('UTC')).answer).not.toBe('no_detail');
});

it('keeps every period of a detail that counts on another date than its table', async () => {
    const by = (field: string) => ({
        source: 'orders',
        time: { field, bucket: 'month' },
        measures: [{ name: 'net', op: 'sum', field: 'amount' }],
    });
    const months = ['2026-10-01', '2026-11-01', '2026-12-01'];
    const shown = async (field: string) => {
        const { runs } = runner(async (body) => {
            const { time } = body.spec as { time: { field: string } };
            const rows = months.map((month) => ({ [time.field]: month, net: 1 }));
            return result(
                [
                    [time.field, 'time'],
                    ['net', 'measure'],
                ],
                rows,
            );
        });
        const opened = { table: { query: by('paid_on') }, detail: { query: by(field) }, label: 'paid_on' };
        const answer = await runs.detail('ada', definition(), opened as never, '["2026-11-01"]', {}, ctx, how);
        return (answer as { result: SpecResult }).result.rows.map(({ values }) => values[field]);
    };
    expect(await shown('paid_on')).toEqual(['2026-11-01']);
    // Paid in November, shipped in any month.
    expect(await shown('shipped_on')).toEqual(months);
});

it('probes the detail with only what narrowing reads, and a measure name nothing shares', () => {
    const base = { source: { dataset: 'ds_1', table: 'orders' } };
    const parent = {
        ...base,
        groupBy: [{ field: 'rows' }, { segment: 'size' }],
        time: { field: 'probe_rows', bucket: 'month' as const },
        segments: [sizeSegment, { ...sizeSegment, name: 'unused', field: 'ghost' }],
        measures: [{ name: 'total', op: 'count' as const }],
    };
    const probes = detailProbes(parent, base as never);
    expect(probes).toHaveLength(2);
    const [fields, rule] = probes;
    expect(fields).toMatchObject({ groupBy: [{ field: 'rows' }], time: parent.time });
    // No segments are copied, and the measure collides with neither the field nor the time field.
    expect(fields).not.toHaveProperty('segments');
    expect(fields!.measures!.map((m) => m.name)).toEqual(['probe_rows_2']);
    // Only the grouped segment's rules, as filters.
    expect(rule).toMatchObject({ filter: sizeSegment.rules[0]!.when });
});

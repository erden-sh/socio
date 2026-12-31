/**
 * Dashboards (CB-452, build step 12b): `/api/dashboards` behind the
 * `dashboards` flag. Personal and Space dashboards, drafts and
 * publishing, saves by version with `409 dashboards.conflict`, the
 * history, each person's state, the ETag refresh, and every save checked
 * against the sources' live fields as the person saving; and (12c)
 * running it as the viewer, a table row's detail included.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it, vi, onTestFinished } from 'vitest';
import { z } from 'zod';

import { schemaDrift } from '@socio/data/drift';
import {
    showsUnread,
    type DashboardListResponse,
    type DashboardResponse,
    type DashboardReview,
    type DashboardState,
    type DashboardValidation,
    type DashboardVersionsResponse,
} from '@socio/shared/dashboards/api';
import {
    compareCheck,
    dashboardDefinition,
    readDashboardDefinition,
    countCheck,
    DASHBOARD_LIMITS,
    DASHBOARD_SCHEMA_PATH as SCHEMA_PATH,
} from '@socio/shared/dashboards/definition';
import type { DatasetView } from '@socio/shared/data-types';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';
import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { dashboardTables } from '../src/server/dashboards/infra/sqlite/schema.js';
import { DashboardRuns } from '../src/server/dashboards/runs.js';
import { SpecRunner } from '../src/server/dataspace/query-spec/run.js';

import { unreadIn0780, V0_78_0 } from './helpers/dashboard-releases.js';
import { makeTestRuntime } from './helpers/test-runtime.js';
import { hasFigure } from './support/figures.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const SECRET = 'secret-0123456789abcdef-dashboards';

async function fixture(flags: Record<string, boolean> = { dashboards: true }) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-dashboards-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { app, workspace, platform, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: SECRET,
            data: { userDataDir: dir },
            // A flag in development: only an internal deployment has it (CB-503).
            deploymentKind: 'internal',
            featureFlags: flags,
        },
        app: {
            config: { mode: 'live', baseUrl: '' },
            auth: { provider: new MockAuthProvider(DEFAULT_MOCK_USERS, SECRET), secureCookies: false },
        },
    });
    cleanup.push(dispose);
    for (const user of DEFAULT_MOCK_USERS) {
        workspace.recordUser(user);
    }
    const as = async (userId: string) => {
        const login = await app.request('/api/auth/mock/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId }),
        });
        const cookie = login.headers.get('set-cookie')!.split(';')[0];
        return (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) =>
            app.request(`/api${path}`, {
                method,
                headers: { cookie, ...headers, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
                ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
            });
    };
    const dot = workspace.dots()[0]!;
    const token = (await platform.data.tokens.forCommand('alice', dot.id, 60_000, 'person')).token;
    const made = await app.request('http://company-brain-app:4310/api/data/datasets/scratch/tables', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            table: 'payments',
            columns: [
                { name: 'id', type: 'TEXT', primaryKey: true },
                { name: 'amount', type: 'REAL' },
                { name: 'kind', type: 'TEXT' },
                { name: 'paid_on', type: 'DATETIME' },
                { name: 'booked_on', type: 'TEXT' },
            ],
        }),
    });
    expect(made.status).toBe(200);
    /** Rows into `payments`, as the socio. */
    const seed = async (rows: Array<Record<string, unknown>>) => {
        const answer = await app.request(
            'http://company-brain-app:4310/api/data/datasets/scratch/tables/payments/rows',
            {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ rows }),
            },
        );
        expect(answer.status).toBe(200);
    };
    const alice = await as('alice');
    const datasets = (await (await alice('/data/datasets')).json()) as DatasetView[];
    const dataset = datasets.find((d) => d.kind === 'scratch')!;
    return { alice, bob: await as('bob'), dataset, spaceId: dot.spaceId!, db: workspace.db, workspace, seed };
}

const json = async <T>(response: Response | Promise<Response>, status = 200): Promise<T> => {
    const answer = await response;
    const text = await answer.text();
    expect([answer.status, text.slice(0, 600)]).toEqual([status, expect.any(String)]);
    return JSON.parse(text) as T;
};

/** A small dashboard over `payments`: tiles by kind, with a switch between two fields. */
const definitionOf = (datasetId: string, extra: Record<string, unknown> = {}) => ({
    schema: 1,
    title: 'Payments',
    sources: { payments: { dataset: datasetId, table: 'payments' } },
    parameters: [
        {
            name: 'measure',
            label: 'Measure',
            kind: 'choice',
            choices: [
                { value: 'amount', label: 'Amount' },
                { value: 'id', label: 'Count' },
            ],
            default: 'amount',
        },
    ],
    layout: { rows: [{ blocks: ['kpis', 'by_kind'] }] },
    blocks: {
        kpis: {
            type: 'tiles',
            title: 'Totals',
            query: {
                source: 'payments',
                measures: [
                    {
                        name: 'total',
                        op: 'count_distinct',
                        field: { $switch: 'measure', cases: { amount: 'amount', id: 'id' } },
                    },
                ],
            },
            tiles: [{ measure: 'total', label: 'Total' }],
        },
        by_kind: {
            type: 'table',
            title: 'By kind',
            query: {
                source: 'payments',
                groupBy: [{ field: 'kind' }],
                measures: [{ name: 'total', op: 'sum', field: 'amount' }],
            },
            label: { column: 'kind', label: 'Kind' },
            columns: [{ column: 'total', label: 'Total' }],
            detail: {
                query: {
                    source: 'payments',
                    groupBy: [{ field: 'id' }],
                    measures: [{ name: 'total', op: 'sum', field: 'amount' }],
                },
            },
        },
    },
    ...extra,
});

it('keeps its tables as the Drizzle mirror says', async () => {
    const f = await fixture();
    expect(schemaDrift(f.db, dashboardTables)).toEqual([]);
});

it('answers as absent while the dashboards flag is off', async () => {
    const f = await fixture({ dashboards: false });
    for (const [path, method, body] of [
        ['/dashboards', 'GET'],
        ['/dashboards', 'POST', { definition: definitionOf(f.dataset.id) }],
        ['/dashboards/validate', 'POST', { definition: {} }],
        ['/dashboards/db_x', 'GET'],
        ['/dashboards/db_x', 'PUT', { baseVersion: 1, definition: {} }],
        ['/dashboards/db_x/state', 'PUT', {}],
    ] as const) {
        const answer = await json<{ code: string }>(f.alice(path, method, body), 404);
        expect(answer.code, `${method} ${path}`).toBe('flags.unavailable');
    }
});

it('makes a personal draft its owner alone sees, edits, publishes and deletes', async () => {
    const f = await fixture();
    const made = await json<DashboardResponse>(
        f.alice('/dashboards', 'POST', { definition: definitionOf(f.dataset.id) }),
        201,
    );
    expect(made.dashboard).toMatchObject({
        title: 'Payments',
        spaceId: null,
        ownerUserId: 'alice',
        status: 'draft',
        version: 1,
        canEdit: true,
        canPublish: true,
    });
    expect(made.state).toBeNull();
    const id = made.dashboard.id;
    expect((await json<DashboardListResponse>(f.alice('/dashboards'))).dashboards.map((d) => d.id)).toEqual([id]);
    expect((await json<DashboardListResponse>(f.alice('/dashboards?space=none'))).dashboards.map((d) => d.id)).toEqual([
        id,
    ]);
    expect((await json<DashboardListResponse>(f.alice(`/dashboards?space=${f.spaceId}`))).dashboards).toEqual([]);
    // Bob can't tell it exists.
    expect((await json<DashboardListResponse>(f.bob('/dashboards'))).dashboards).toEqual([]);
    for (const [path, method, body] of [
        [`/dashboards/${id}`, 'GET'],
        [`/dashboards/${id}`, 'PUT', { baseVersion: 1, definition: definitionOf(f.dataset.id) }],
        [`/dashboards/${id}/publish`, 'POST'],
        [`/dashboards/${id}/versions`, 'GET'],
        [`/dashboards/${id}/state`, 'PUT', { params: { measure: 'id' } }],
        [`/dashboards/${id}`, 'DELETE'],
    ] as const) {
        expect((await json<{ code: string }>(f.bob(path, method, body), 404)).code, `${method} ${path}`).toBe(
            'dashboards.not_found',
        );
    }
    const published = await json<DashboardResponse>(f.alice(`/dashboards/${id}/publish`, 'POST'));
    expect(published.dashboard).toMatchObject({ status: 'published', version: 2, canPublish: false });
    expect((await f.bob(`/dashboards/${id}`)).status).toBe(404);
    expect(await json(f.alice(`/dashboards/${id}`, 'DELETE'))).toEqual({ ok: true });
    expect((await f.alice(`/dashboards/${id}`)).status).toBe(404);
    expect((await json<DashboardListResponse>(f.alice('/dashboards'))).dashboards).toEqual([]);
});

it('lists each dashboard with its description, layout outline and datasets, never its definition', async () => {
    const f = await fixture();
    const base = definitionOf(f.dataset.id);
    const made = await json<DashboardResponse>(
        f.alice('/dashboards', 'POST', {
            definition: {
                ...base,
                description: 'What came in, by kind.',
                // Two sources on one dataset: listed once.
                sources: { ...base.sources, again: { dataset: f.dataset.id, table: 'payments' } },
                layout: { rows: [{ blocks: ['kpis', 'by_kind'], widths: [4, 8] }, { blocks: ['note'] }] },
                blocks: { ...base.blocks, note: { type: 'text', title: 'Note', markdown: 'Secret words' } },
            },
        }),
        201,
    );
    const plain = await json<DashboardResponse>(
        f.alice('/dashboards', 'POST', { definition: { ...base, title: 'Plain' } }),
        201,
    );
    const listed = (await json<DashboardListResponse>(f.alice('/dashboards'))).dashboards;
    expect(listed.find((d) => d.id === made.dashboard.id)).toEqual({
        ...made.dashboard,
        definition: undefined,
        description: 'What came in, by kind.',
        outline: [{ blocks: ['tiles', 'table'], widths: [4, 8] }, { blocks: ['text'] }],
        datasets: [f.dataset.id],
    });
    expect(listed.find((d) => d.id === plain.dashboard.id)).toMatchObject({
        outline: [{ blocks: ['tiles', 'table'] }],
        datasets: [f.dataset.id],
    });
    expect(listed.find((d) => d.id === plain.dashboard.id)).not.toHaveProperty('description');
    // No block's text, query or title reaches the list.
    expect(JSON.stringify(listed)).not.toMatch(/Secret words|Totals|count_distinct/);
});

it('lists a stored definition it can’t fully read with what it can, never failing the list', async () => {
    const f = await fixture();
    const made = await json<DashboardResponse>(
        f.alice('/dashboards', 'POST', { definition: definitionOf(f.dataset.id) }),
        201,
    );
    // As a newer server might have saved it: a block type this one doesn't know, odd widths, a plugin source.
    const stored = definitionOf(f.dataset.id, {
        description: '   ',
        // Scalar entries too: json_each answers them as raw values, not JSON text.
        sources: {
            payments: { dataset: f.dataset.id, table: 'payments' },
            crm: { plugin: 'crm', source: 'deals' },
            old: 'external',
            count: 3,
            none: null,
        },
        layout: { rows: [{ blocks: ['kpis', 'map'], widths: [3] }, { blocks: ['note', 'n'] }, { blocks: [] }, 'row'] },
        blocks: { ...definitionOf(f.dataset.id).blocks, map: { type: 'map', title: 'Map' }, note: 'text', n: 7 },
    });
    f.db.prepare('UPDATE dashboards SET definition = ? WHERE id = ?').run(JSON.stringify(stored), made.dashboard.id);
    const [listed] = (await json<DashboardListResponse>(f.alice('/dashboards'))).dashboards;
    expect(listed).toMatchObject({
        outline: [{ blocks: ['tiles', 'unsupported'] }, { blocks: ['unsupported', 'unsupported'] }],
        datasets: [f.dataset.id],
    });
    expect(listed).not.toHaveProperty('description');
    expect(listed!.outline![0]).not.toHaveProperty('widths');
    // A definition without blocks or sources objects at all.
    f.db
        .prepare('UPDATE dashboards SET definition = ? WHERE id = ?')
        .run(
            JSON.stringify({ schema: 1, title: 'Odd', blocks: [], sources: 'x', layout: { rows: 'x' } }),
            made.dashboard.id,
        );
    const [odd] = (await json<DashboardListResponse>(f.alice('/dashboards'))).dashboards;
    expect(odd).toMatchObject({ id: made.dashboard.id, title: 'Payments' });
    expect(odd).not.toHaveProperty('outline');
    expect(odd).not.toHaveProperty('datasets');
});

it('shows a published Space dashboard to its readers, and lets only its editors change it', async () => {
    const f = await fixture();
    const made = await json<DashboardResponse>(
        f.alice('/dashboards', 'POST', { spaceId: f.spaceId, definition: definitionOf(f.dataset.id) }),
        201,
    );
    const id = made.dashboard.id;
    // A draft in a Space is still its maker's alone.
    expect((await f.bob(`/dashboards/${id}`)).status).toBe(404);
    await json(f.alice(`/dashboards/${id}/publish`, 'POST'));
    const bobs = await json<DashboardResponse>(f.bob(`/dashboards/${id}`));
    expect(bobs.dashboard).toMatchObject({
        spaceId: f.spaceId,
        status: 'published',
        canEdit: false,
        canPublish: false,
    });
    expect(
        (await json<DashboardListResponse>(f.bob(`/dashboards?space=${f.spaceId}`))).dashboards.map((d) => d.id),
    ).toEqual([id]);
    expect((await json<DashboardListResponse>(f.bob('/dashboards?space=none'))).dashboards).toEqual([]);
    expect(
        (
            await json<{ code: string }>(
                f.bob(`/dashboards/${id}`, 'PUT', { baseVersion: 1, definition: definitionOf(f.dataset.id) }),
                403,
            )
        ).code,
    ).toBe('dashboards.forbidden');
    expect((await json<{ code: string }>(f.bob(`/dashboards/${id}`, 'DELETE'), 403)).code).toBe('dashboards.forbidden');
    // Nor may a reader add one to the Space.
    expect(
        (
            await json<{ code: string }>(
                f.bob('/dashboards', 'POST', { spaceId: f.spaceId, definition: definitionOf(f.dataset.id) }),
                403,
            )
        ).code,
    ).toBe('dashboards.forbidden');
});

it('saves by version, answers a stale save with the current one, and keeps every version', async () => {
    const f = await fixture();
    const id = (
        await json<DashboardResponse>(f.alice('/dashboards', 'POST', { definition: definitionOf(f.dataset.id) }), 201)
    ).dashboard.id;
    const saved = await json<DashboardResponse>(
        f.alice(`/dashboards/${id}`, 'PUT', {
            baseVersion: 1,
            definition: definitionOf(f.dataset.id, { title: 'Payments, v2' }),
        }),
    );
    expect(saved.dashboard).toMatchObject({ version: 2, title: 'Payments, v2' });
    const stale = await json<{ code: string; current: DashboardResponse['dashboard'] }>(
        f.alice(`/dashboards/${id}`, 'PUT', {
            baseVersion: 1,
            definition: definitionOf(f.dataset.id, { title: 'Mine' }),
        }),
        409,
    );
    expect(stale.code).toBe('dashboards.conflict');
    expect(stale.current).toMatchObject({ id, version: 2, title: 'Payments, v2' });
    const versions = await json<DashboardVersionsResponse>(f.alice(`/dashboards/${id}/versions`));
    expect(versions.versions.map((v) => [v.version, v.title, v.savedBy])).toEqual([
        [2, 'Payments, v2', 'alice'],
        [1, 'Payments', 'alice'],
    ]);
    expect((await json<{ code: string }>(f.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 2 }), 400)).code).toBe(
        'dashboards.bad_request',
    );
    expect(
        (await json<{ code: string }>(f.alice(`/dashboards/${id}`, 'PUT', 'x'.repeat(300 * 1024), {}), 413)).code,
    ).toBe('dashboards.too_large');
});

it('checks every query against the live table, for every switch value, as the person saving', async () => {
    const f = await fixture();
    const broken = definitionOf(f.dataset.id);
    broken.blocks.kpis.query.measures[0]!.field = { $switch: 'measure', cases: { amount: 'amount', id: 'nope' } };
    broken.blocks.by_kind.detail.query.groupBy = [{ field: 'missing' }];
    const answer = await json<DashboardValidation>(f.alice('/dashboards/validate', 'POST', { definition: broken }));
    expect(answer.ok).toBe(false);
    expect(answer.problems.map((p) => p.path)).toEqual([
        '$.blocks.kpis.query.measures[0].field',
        '$.blocks.by_kind.detail.query.groupBy[0].field',
    ]);
    const refused = await json<{ code: string; problems: unknown[] }>(
        f.alice('/dashboards', 'POST', { definition: broken }),
        400,
    );
    expect(refused).toMatchObject({ code: 'dashboards.invalid', problems: answer.problems });
    // Shape problems come first, with their paths, and nothing is checked live.
    const shape = await json<DashboardValidation>(
        f.alice('/dashboards/validate', 'POST', {
            definition: { ...definitionOf(f.dataset.id), layout: { rows: [] } },
        }),
    );
    expect(shape.problems.map((p) => p.path)).toEqual(['$.layout.rows']);
    // Bob can't read Alice's scratch dataset: his save can't check it, so it is refused.
    const bobs = await json<DashboardValidation>(
        f.bob('/dashboards/validate', 'POST', { definition: definitionOf(f.dataset.id) }),
    );
    expect(bobs.problems.map(({ path, message }) => ({ path, message }))).toEqual([
        {
            path: '$.blocks.kpis.query.source',
            message: 'You can’t read the source "payments", so this query can’t be checked.',
        },
        {
            path: '$.blocks.by_kind.query.source',
            message: 'You can’t read the source "payments", so this query can’t be checked.',
        },
        {
            path: '$.blocks.by_kind.detail.query.source',
            message: 'You can’t read the source "payments", so this query can’t be checked.',
        },
    ]);
    // A plugin source isn't read yet: it isn't checked, and its blocks will say so when run.
    const plugin = definitionOf(f.dataset.id, { sources: { payments: { plugin: 'finance-sync', source: 'payouts' } } });
    expect(await json<DashboardValidation>(f.alice('/dashboards/validate', 'POST', { definition: plugin }))).toEqual({
        ok: true,
        problems: [],
    });
});

it('checks every column a block names against its query’s answer, for every switch value', async () => {
    const f = await fixture();
    const check = async (d: unknown) =>
        (await json<DashboardValidation>(f.alice('/dashboards/validate', 'POST', { definition: d }))).problems;
    const withChart = (
        chart: Record<string, unknown>,
        extra: (d: ReturnType<typeof definitionOf>) => void = () => {},
    ) => {
        const d = definitionOf(f.dataset.id, {
            layout: { rows: [{ blocks: ['kpis', 'by_kind'] }, { blocks: ['by_month', 'trend'] }] },
        });
        Object.assign(d.blocks, {
            by_month: {
                type: 'bar',
                title: 'By month',
                query: {
                    source: 'payments',
                    time: { field: 'paid_on', bucket: 'month' },
                    window: 'trailing_12_months',
                    measures: [{ name: 'total', op: 'sum', field: 'amount' }],
                },
                xLabel: 'Month',
                bucket: 'month',
                series: [{ column: 'total', label: 'Total' }],
                ...chart,
            },
            // A chart reading another block's answer is checked against that answer.
            trend: {
                type: 'line',
                title: 'Trend',
                query: { block: 'by_month' },
                xLabel: 'Month',
                bucket: 'month',
                series: [{ column: 'total', label: 'Total' }],
            },
        });
        extra(d);
        return d;
    };
    // The time column is named after its field: no `x` reads it, and `x: "paid_on"` names it.
    expect(await check(withChart({}))).toEqual([]);
    expect(await check(withChart({ x: 'paid_on' }))).toEqual([]);
    expect(await check(withChart({ x: 'month' }))).toEqual([
        {
            path: '$.blocks.by_month.x',
            message: 'The query doesn\'t answer a column "month". It has "paid_on" and "total".',
        },
    ]);
    // Without a time bucket there is no time column to default to.
    const untimed = withChart({ query: { source: 'payments', groupBy: [{ field: 'kind' }], measures: [] } });
    (untimed.blocks as Record<string, { query: { measures: unknown[] } }>).by_month!.query.measures = [
        { name: 'total', op: 'count' },
    ];
    expect((await check(untimed)).map((p) => p.path)).toEqual(['$.blocks.by_month.x', '$.blocks.trend.x']);
    // Comparison windows alone: every time column is a window's, so `x` must name one.
    const compared = { windows: ['ytd', 'previous_year'], window: undefined };
    const thisYear = [{ column: 'total:ytd', label: 'This year' }];
    const comparedOnly = (chart: Record<string, unknown>) =>
        withChart({ series: thisYear, ...chart }, (d) => {
            const by = d.blocks as unknown as Record<string, { query: Record<string, unknown> }>;
            Object.assign(by.by_month!.query, compared);
            delete by.by_month!.query.window;
            Object.assign((d.blocks as unknown as Record<string, object>).trend!, {
                x: 'paid_on:ytd',
                series: thisYear,
            });
        });
    expect(await check(comparedOnly({}))).toEqual([
        {
            path: '$.blocks.by_month.x',
            message: 'Name the x column: the query has no time bucket outside its comparison windows.',
        },
    ]);
    expect(await check(comparedOnly({ x: 'paid_on:ytd' }))).toEqual([]);
    // A spec the compiler refuses (past the bucket cap) is a problem at its path, not an error.
    const capped = withChart({
        query: {
            source: 'payments',
            time: { field: 'paid_on', bucket: 'day' },
            window: { between: ['2000-01-01', '2026-01-01'] },
            measures: [{ name: 'total', op: 'sum', field: 'amount' }],
        },
        bucket: 'day',
    });
    expect(await check(capped)).toEqual([
        { path: '$.blocks.by_month.query.time.bucket', message: expect.stringContaining('5,000 day buckets') },
    ]);
    // Series, comparisons, tiles, sparklines, a table's label and columns and its detail's label.
    const named = withChart({ series: [{ column: 'nope', label: 'Nope' }] }, (d) => {
        d.blocks.kpis.tiles = [
            { measure: 'total', label: 'Total' },
            { measure: 'gone', label: 'Gone' },
            { measure: 'total', label: 'Spark', spark: { block: 'by_month', measure: 'missing' } },
        ] as typeof d.blocks.kpis.tiles;
        d.blocks.by_kind.columns = [
            { column: 'total', label: 'Total' },
            { column: 'total', label: 'Change', comparison: 'total:previous_year' },
        ] as typeof d.blocks.by_kind.columns;
        Object.assign(d.blocks.by_kind.detail, { label: { column: 'kind', label: 'Kind' } });
    });
    expect((await check(named)).map((p) => p.path)).toEqual([
        '$.blocks.kpis.tiles[1].measure',
        '$.blocks.kpis.tiles[2].spark.measure',
        '$.blocks.by_kind.columns[1].comparison',
        '$.blocks.by_kind.detail.label.column',
        '$.blocks.by_month.series[0].column',
    ]);
    // A grouping a switch renames: every value of the switch must answer the label's column.
    const switched = definitionOf(f.dataset.id);
    switched.blocks.by_kind.query.groupBy = [
        { field: { $switch: 'measure', cases: { amount: 'kind', id: 'id' } } as unknown as string },
    ];
    expect(await check(switched)).toEqual([
        {
            path: '$.blocks.by_kind.label.column',
            message: 'The query doesn\'t answer a column "kind" when measure is "id". It has "id" and "total".',
        },
    ]);
});

it('checks the figures a condition compares and a Markdown binds against their block’s answer', async () => {
    const f = await fixture();
    const check = async (d: unknown) =>
        (await json<DashboardValidation>(f.alice('/dashboards/validate', 'POST', { definition: d }))).problems;
    const withTexts = (texts: Record<string, unknown>, warnWhen?: unknown) => {
        const d = definitionOf(f.dataset.id, {
            layout: { rows: [{ blocks: ['kpis', 'by_kind'] }, { blocks: Object.keys(texts) }] },
        });
        Object.assign(d.blocks, texts);
        if (warnWhen) {
            Object.assign(d.blocks.kpis.tiles[0]!, { warnWhen });
        }
        return d;
    };
    const fine = withTexts(
        {
            note: { type: 'text', title: 'Note', markdown: 'Total {{ tile.kpis.total }} for {{ tile.by_kind.kind }}.' },
            alert: {
                type: 'callout',
                title: 'Alert',
                tone: 'warning',
                lead: 'Low',
                markdown: '{{ tile.by_kind.total }}',
                visibleWhen: { measure: 'kpis.total', lt: 10 },
            },
            about: { type: 'notes', title: 'About', markdown: '{{ tile.kpis.total }}' },
        },
        { any: [{ measure: 'by_kind.total', gt: 0 }] },
    );
    expect(await check(fine)).toEqual([]);

    const wrong = withTexts(
        {
            note: { type: 'text', title: 'Note', markdown: '{{ tile.kpis.net }}' },
            alert: {
                type: 'callout',
                title: 'Alert',
                tone: 'warning',
                lead: 'Low',
                markdown: '{{ tile.by_kind.gone }}',
                visibleWhen: {
                    all: [
                        { measure: 'kpis.total', lt: 10 },
                        { measure: 'kpis.missing', lt: 10 },
                    ],
                },
            },
            about: { type: 'notes', title: 'About', markdown: '{{ tile.kpis.nothing }}' },
        },
        { measure: 'by_kind.lost', gt: 0 },
    );
    expect(await check(wrong)).toEqual([
        {
            path: '$.blocks.kpis.tiles[0].warnWhen.measure',
            message: '"by_kind": The query doesn\'t answer a column "lost". It has "kind" and "total".',
        },
        {
            path: '$.blocks.note.markdown',
            message:
                '"{{ tile.kpis.net }}": The query doesn\'t answer a column "net" when measure is "amount". It has "total".',
        },
        {
            path: '$.blocks.alert.visibleWhen.all[1].measure',
            message: '"kpis": The query doesn\'t answer a column "missing" when measure is "amount". It has "total".',
        },
        {
            path: '$.blocks.alert.markdown',
            message: '"{{ tile.by_kind.gone }}": The query doesn\'t answer a column "gone". It has "kind" and "total".',
        },
        {
            path: '$.blocks.about.markdown',
            message:
                '"{{ tile.kpis.nothing }}": The query doesn\'t answer a column "nothing" when measure is "amount". It has "total".',
        },
    ]);

    // A grouping a switch renames: the binding and the condition must hold for every value.
    fine.blocks.by_kind.query.groupBy = [
        { field: { $switch: 'measure', cases: { amount: 'kind', id: 'id' } } as unknown as string },
    ];
    fine.blocks.by_kind.label = { column: 'total', label: 'Total' };
    (fine.blocks as unknown as Record<string, { visibleWhen?: unknown }>).alert!.visibleWhen = {
        measure: 'by_kind.kind',
        gt: 0,
    };
    expect(await check(fine)).toEqual([
        {
            path: '$.blocks.note.markdown',
            message:
                '"{{ tile.by_kind.kind }}": The query doesn\'t answer a column "kind" when measure is "id". It has "id" and "total".',
        },
        {
            path: '$.blocks.alert.visibleWhen.measure',
            message:
                '"by_kind": The query doesn\'t answer a column "kind" when measure is "id". It has "id" and "total".',
        },
    ]);
    // A save is refused the same way.
    const refused = await json<{ code: string; problems: Array<{ path: string }> }>(
        f.alice('/dashboards', 'POST', { definition: wrong }),
        400,
    );
    expect(refused.code).toBe('dashboards.invalid');
    expect(refused.problems.map((p) => p.path)).toContain('$.blocks.alert.visibleWhen.all[1].measure');
});

it('checks a window and its comparison windows as the two specs they run as', async () => {
    const f = await fixture();
    const withWindows = (windows: unknown[], window?: unknown) => {
        const d = definitionOf(f.dataset.id);
        (d.parameters as unknown[]).push({
            name: 'period',
            label: 'Period',
            kind: 'window',
            choices: ['ytd', 'previous_year'],
            default: 'ytd',
        });
        Object.assign(d.blocks.by_kind.query, { time: { field: 'paid_on' }, windows, ...(window ? { window } : {}) });
        return d;
    };
    expect(
        await json<DashboardValidation>(
            f.alice('/dashboards/validate', 'POST', {
                definition: withWindows(['previous_year'], { $param: 'period' }),
            }),
        ),
    ).toEqual({ ok: true, problems: [] });
    // In a list, every window the parameter offers is checked: "previous_year" would be there twice.
    const twice = await json<DashboardValidation>(
        f.alice('/dashboards/validate', 'POST', { definition: withWindows([{ $param: 'period' }, 'previous_year']) }),
    );
    expect(twice.problems).toEqual([
        {
            path: '$.blocks.by_kind.query.windows[1]',
            code: 'window_twice',
            message: 'This window is listed twice.',
        },
    ]);
});

it('runs a quarter as the date range, says which windows it knows, and saves none', async () => {
    const f = await fixture();
    const withRange = (range: string) => {
        const d = definitionOf(f.dataset.id);
        (d.parameters as unknown[]).push({
            name: 'range',
            label: 'Dates',
            kind: 'window',
            default: range,
            remember: 'url',
        });
        Object.assign(d.blocks.by_kind.query, { time: { field: 'paid_on' }, window: { $param: 'range' } });
        return d;
    };
    const problem = {
        path: '$.parameters[1].default',
        code: 'window_not_saved',
        message: `A dashboard can't be saved with "this_quarter" yet: a reader can choose it as the date range.`,
        params: { window: 'this_quarter' },
    };
    const definition = withRange('this_quarter');
    expect(await json(f.alice('/dashboards/validate', 'POST', { definition }))).toEqual({
        ok: false,
        problems: [problem],
    });
    const refused = await json<{ problems: unknown[] }>(f.alice('/dashboards', 'POST', { definition }), 400);
    expect(refused.problems).toEqual([problem]);

    const made = await json<{ dashboard: { id: string } }>(
        f.alice('/dashboards', 'POST', { definition: withRange('ytd') }),
        201,
    );
    const run = await json<{ params: object; windows: string[]; blocks: Record<string, { status: string }> }>(
        f.alice(`/dashboards/${made.dashboard.id}/run`, 'POST', { params: { range: 'previous_quarter' } }),
    );
    expect(run.params).toMatchObject({ range: 'previous_quarter' });
    expect(run.windows).toEqual(expect.arrayContaining(['this_quarter', 'previous_quarter', 'ytd']));
    expect(run.blocks.by_kind!.status).toBe('ok');
});

it('checks every value a filter value’s choice parameter offers, not just its default', async () => {
    const f = await fixture();
    const d = definitionOf(f.dataset.id);
    (d.parameters as unknown[]).push({
        name: 'start',
        label: 'Start',
        kind: 'choice',
        choices: [
            { value: '2026-01-01', label: 'January' },
            { value: '2026-12-01', label: 'December' },
        ],
        default: '2026-01-01',
    });
    Object.assign(d.blocks.by_kind.query, {
        filter: { field: 'paid_on', op: 'between', value: [{ $param: 'start' }, '2026-06-01'] },
    });
    // The default passes; December would run from after its end.
    const answer = await json<DashboardValidation>(f.alice('/dashboards/validate', 'POST', { definition: d }));
    expect(answer.ok).toBe(false);
    expect(answer.problems.map((p) => p.path)).toEqual([expect.stringMatching(/^\$\.blocks\.by_kind\.query\.filter/)]);
});

it('answers an unchanged dashboard 304 to its ETag, and a changed one in full', async () => {
    const f = await fixture();
    const id = (
        await json<DashboardResponse>(f.alice('/dashboards', 'POST', { definition: definitionOf(f.dataset.id) }), 201)
    ).dashboard.id;
    const first = await f.alice(`/dashboards/${id}`);
    const etag = first.headers.get('etag')!;
    expect(etag).toMatch(/^W\/".+"$/);
    expect((await f.alice(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': etag })).status).toBe(304);
    // The person's state is part of the answer, so it changes the tag.
    await json(f.alice(`/dashboards/${id}/state`, 'PUT', { params: { measure: 'id' } }));
    const changed = await f.alice(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': etag });
    expect(changed.status).toBe(200);
    const next = changed.headers.get('etag')!;
    expect(next).not.toBe(etag);
    await json(f.alice(`/dashboards/${id}/publish`, 'POST'));
    expect((await f.alice(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': next })).status).toBe(200);
});

it('keeps both of a person’s concurrent partial state saves', async () => {
    const f = await fixture();
    const id = (
        await json<DashboardResponse>(f.alice('/dashboards', 'POST', { definition: definitionOf(f.dataset.id) }), 201)
    ).dashboard.id;
    const [a, b] = await Promise.all([
        f.alice(`/dashboards/${id}/state`, 'PUT', { open: { by_kind: ['["card"]'] } }),
        f.alice(`/dashboards/${id}/state`, 'PUT', { params: { measure: 'id' } }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await json<DashboardResponse>(f.alice(`/dashboards/${id}`))).state).toEqual({
        params: { measure: 'id' },
        open: { by_kind: ['["card"]'] },
    });
});

it('tells two state saves in one millisecond apart by their ETags', async () => {
    const f = await fixture();
    const id = (
        await json<DashboardResponse>(f.alice('/dashboards', 'POST', { definition: definitionOf(f.dataset.id) }), 201)
    ).dashboard.id;
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 5));
    cleanup.push(() => now.mockRestore());
    await json(f.alice(`/dashboards/${id}/state`, 'PUT', { params: { measure: 'id' } }));
    const first = (await f.alice(`/dashboards/${id}`)).headers.get('etag')!;
    await json(f.alice(`/dashboards/${id}/state`, 'PUT', { params: { measure: 'amount' } }));
    expect((await f.alice(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': first })).status).toBe(200);
});

it('remembers each person’s parameters and open rows, keeping only what the dashboard takes', async () => {
    const f = await fixture();
    const id = (
        await json<DashboardResponse>(f.alice('/dashboards', 'POST', { definition: definitionOf(f.dataset.id) }), 201)
    ).dashboard.id;
    const state = await json<DashboardState>(
        f.alice(`/dashboards/${id}/state`, 'PUT', {
            params: { measure: 'id' },
            open: { by_kind: ['["card"]', '["card"]'], kpis: ['["x"]'] },
        }),
    );
    expect(state).toEqual({ params: { measure: 'id' }, open: { by_kind: ['["card"]'] } });
    // A value the parameter doesn't take keeps the last one; leaving `open` out keeps it.
    expect(
        await json<DashboardState>(f.alice(`/dashboards/${id}/state`, 'PUT', { params: { measure: 'nope' } })),
    ).toEqual(state);
    expect((await json<DashboardResponse>(f.alice(`/dashboards/${id}`))).state).toEqual(state);
});

it('keeps the open rows of the tables a state save doesn’t name, and closes them on an empty list', async () => {
    const f = await fixture();
    const d = definitionOf(f.dataset.id);
    const second = { ...d.blocks.by_kind, title: 'By kind, again' };
    const definition = {
        ...d,
        layout: { rows: [{ blocks: ['kpis', 'by_kind', 'again'] }] },
        blocks: { ...d.blocks, again: second },
    };
    const id = (await json<DashboardResponse>(f.alice('/dashboards', 'POST', { definition }), 201)).dashboard.id;
    const put = (open: Record<string, string[]>) =>
        json<DashboardState>(f.alice(`/dashboards/${id}/state`, 'PUT', { open }));
    await put({ by_kind: ['["a"]'] });
    expect((await put({ again: ['["b"]'] })).open).toEqual({ by_kind: ['["a"]'], again: ['["b"]'] });
    expect((await put({ by_kind: [] })).open).toEqual({ again: ['["b"]'] });
});

it('forgets everyone’s open rows of a table once a save gives it other rows, and keeps them otherwise', async () => {
    const f = await fixture();
    f.db.prepare('UPDATE data_datasets SET sharedSpaceId=? WHERE id=?').run(f.spaceId, f.dataset.id);
    const first = definitionOf(f.dataset.id);
    const { by_kind } = first.blocks;
    const withTable = (query: object = {}, more: object = {}) => ({
        ...first,
        layout: { rows: [{ blocks: ['kpis', 'by_kind', 'again'] }] },
        blocks: {
            ...first.blocks,
            again: by_kind,
            by_kind: { ...by_kind, query: { ...by_kind.query, ...query }, ...more },
        },
    });
    const at = (
        await json<DashboardResponse>(
            f.alice('/dashboards', 'POST', { definition: withTable(), spaceId: f.spaceId }),
            201,
        )
    ).dashboard.id;
    let version = (await json<DashboardResponse>(f.alice(`/dashboards/${at}/publish`, 'POST'))).dashboard.version;
    const open = { by_kind: ['["card"]'], again: ['["card"]'] };
    const keep = async (as: typeof f.alice, of?: number) =>
        (await json<DashboardState>(as(`/dashboards/${at}/state${of ? `?version=${of}` : ''}`, 'PUT', { open }))).open;
    const kept = async (as: typeof f.alice) => (await json<DashboardResponse>(as(`/dashboards/${at}`))).state?.open;
    const save = async (definition: object) => {
        const saved = await json<DashboardResponse>(
            f.alice(`/dashboards/${at}?form=edit`, 'PUT', { baseVersion: version, definition }),
        );
        version = saved.dashboard.version;
    };
    for (const as of [f.alice, f.bob]) {
        expect(await keep(as, version)).toEqual(open);
    }
    // Another title, order and figures: the same rows.
    const sums = [{ name: 'total', op: 'max', field: 'amount' }];
    await save(withTable({ sort: [{ field: 'total' }], measures: sums }, { title: 'Largest' }));
    expect([await kept(f.alice), await kept(f.bob)]).toEqual([open, open]);
    const old = version;
    const grouped = withTable({ groupBy: [{ field: 'id' }] }, { label: { column: 'id', label: 'Id' } });
    await save(grouped);
    const { again } = open;
    expect([await kept(f.alice), await kept(f.bob)]).toEqual([{ again }, { again }]);
    // A page still on the version before says so, and its rows aren't taken for the new table's.
    expect(await keep(f.bob, old)).toEqual({ again });
    expect(await keep(f.bob, version)).toEqual(open);
    // Taken out and put back, it is a new table.
    await save({
        ...first,
        blocks: { kpis: first.blocks.kpis, again: by_kind },
        layout: { rows: [{ blocks: ['kpis', 'again'] }] },
    });
    await save(grouped);
    expect(await kept(f.bob)).toEqual({ again });
});

// Runs (build step 12c) -------------------------------------------------------

/** A table block as these tests edit it. */
interface TableBlock {
    query: Record<string, unknown>;
    label: unknown;
    detail: { query: unknown };
}
const YEAR = new Date().getUTCFullYear();
const PAYMENTS = [
    { id: 'p1', amount: 10, kind: 'card', paid_on: `${YEAR}-01-10` },
    { id: 'p2', amount: 20, kind: 'card', paid_on: `${YEAR}-01-11` },
    { id: 'p3', amount: 5, kind: 'cash', paid_on: `${YEAR}-01-12` },
    { id: 'p4', amount: 7, kind: 'card', paid_on: `${YEAR - 1}-01-10` },
    { id: 'p5', amount: 3, kind: 'check', paid_on: `${YEAR - 1}-01-10` },
    { id: 'p6', amount: 4, kind: null, paid_on: `${YEAR}-01-13` },
];

/** The payments dashboard with a chart sharing the table's query, and two checks. */
const runnable = (datasetId: string) => {
    const d = definitionOf(datasetId, {
        checks: [
            {
                name: 'sums_match',
                label: 'Sums match',
                compare: {
                    left: { source: 'payments', measure: { op: 'sum', field: 'amount' } },
                    right: {
                        source: 'payments',
                        measure: { op: 'sum', field: 'amount' },
                        filter: { field: 'amount', op: 'gt', value: 4 },
                    },
                    tolerance: { abs: 1 },
                },
            },
            {
                name: 'every_kind',
                label: 'Every payment has a kind',
                count: { source: 'payments', where: { field: 'kind', op: 'is_empty' }, expect: 'zero' },
            },
        ],
    });
    d.layout.rows.push({ blocks: ['chart', 'status'] });
    Object.assign(d.blocks, {
        chart: {
            type: 'bar',
            title: 'By kind',
            query: { block: 'by_kind' },
            x: 'kind',
            xLabel: 'Kind',
            series: [{ column: 'total', label: 'Total' }],
        },
        status: { type: 'status', title: 'Checks', checks: ['every_kind'] },
    });
    return d;
};

type Run = import('@socio/shared/dashboards/api').DashboardRunResponse;
type Detail = import('@socio/shared/dashboards/api').DashboardDetailResponse;
const valuesOf = (answer: Run['blocks'][string] | undefined) =>
    answer?.status === 'ok' ? answer.result.rows.map((r) => r.values) : answer;

it('runs each block and check as the viewer, a shared query once', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    const made = await json<DashboardResponse>(
        f.alice('/dashboards', 'POST', { definition: runnable(f.dataset.id) }),
        201,
    );
    const id = made.dashboard.id;
    const run = await json<Run>(f.alice(`/dashboards/${id}/run`, 'POST', {}));
    expect(run).toMatchObject({ schema: 1, version: 1, params: { measure: 'amount' } });
    expect(typeof run.timeZone).toBe('string');
    expect(valuesOf(run.blocks.kpis)).toEqual([{ total: 6 }]);
    const byKind = valuesOf(run.blocks.by_kind) as Array<Record<string, unknown>>;
    expect(byKind).toEqual(
        expect.arrayContaining([
            { kind: 'card', total: 37 },
            { kind: 'cash', total: 5 },
            { kind: 'check', total: 3 },
            { kind: null, total: 4 },
        ]),
    );
    // The chart reads the table's query: the same answer.
    expect(run.blocks.chart).toEqual(run.blocks.by_kind);
    // Blocks without a query have no answer.
    expect(run.blocks.status).toBeUndefined();
    expect(run.checks.map((c) => [c.name, c.status])).toEqual([
        ['sums_match', 'fail'],
        ['every_kind', 'fail'],
    ]);
    expect(run.checks[0]).toMatchObject({ left: 49, right: 42, difference: 7, tolerance: 1 });
    expect(run.checks[1]).toMatchObject({ rows: 6, unmatched: 1 });

    // A switch's value from the request, then remembered values under it.
    const counted = await json<Run>(f.alice(`/dashboards/${id}/run`, 'POST', { params: { measure: 'id' } }));
    expect(counted.params).toEqual({ measure: 'id' });
    await json(f.alice(`/dashboards/${id}/state`, 'PUT', { params: { measure: 'id' } }));
    expect((await json<Run>(f.alice(`/dashboards/${id}/run`, 'POST', {}))).params).toEqual({ measure: 'id' });

    // Only some blocks: those, what they read, and the checks they show.
    const some = await json<Run>(f.alice(`/dashboards/${id}/run`, 'POST', { blocks: ['chart', 'status'] }));
    expect(Object.keys(some.blocks).sort()).toEqual(['by_kind', 'chart']);
    expect(some.checks.map((c) => c.name)).toEqual(['every_kind']);
    expect(
        (await json<{ code: string }>(f.alice(`/dashboards/${id}/run`, 'POST', { blocks: ['nope'] }), 400)).code,
    ).toBe('dashboards.unknown_block');
    expect((await json<{ code: string }>(f.alice(`/dashboards/${id}/run`, 'POST', { at: 1 }), 400)).code).toBe(
        'dashboards.bad_request',
    );
    // Bob can't see Alice's personal dashboard, so can't run it.
    expect((await json<{ code: string }>(f.bob(`/dashboards/${id}/run`, 'POST', {}), 404)).code).toBe(
        'dashboards.not_found',
    );
});

it('answers no_access for a source the viewer can’t read, and leaves its checks unknown', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    const made = await json<DashboardResponse>(
        f.alice('/dashboards', 'POST', { spaceId: f.spaceId, definition: runnable(f.dataset.id) }),
        201,
    );
    const id = made.dashboard.id;
    await json(f.alice(`/dashboards/${id}/publish`, 'POST'));
    // Bob reads the Space but not Alice's scratch: seeing the dashboard never grants its data.
    const run = await json<Run>(f.bob(`/dashboards/${id}/run`, 'POST', {}));
    expect(run.blocks.kpis).toEqual({ status: 'no_access', source: 'Totals' });
    expect(run.blocks.by_kind).toEqual({ status: 'no_access', source: 'By kind' });
    expect(run.checks.map((c) => [c.name, c.status])).toEqual([
        ['sums_match', 'unknown'],
        ['every_kind', 'unknown'],
    ]);
    expect(run.checks[0]!.reason).toBe(
        'The data this check reads is no longer available, or you don’t have access to it.',
    );
    expect(JSON.stringify(run)).not.toContain('payments');
    const detail = await json<Detail>(f.bob(`/dashboards/${id}/detail`, 'POST', { block: 'by_kind', row: '["card"]' }));
    expect(detail.answer).toEqual({ status: 'no_access', source: 'By kind' });
});

it('sends someone who can’t read the data none of how its blocks are worked out, and lets who may change it save it whole', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    const own = f.workspace.db
        .prepare("SELECT id FROM data_datasets WHERE ownerUserId = 'bob' AND deletedAt IS NULL")
        .get() as { id: string } | undefined;
    const theirs = own?.id ?? (await json<DatasetView>(f.bob('/data/datasets', 'POST', { name: 'Bob’s' }), 201)).id;
    const kind = { field: 'kind', op: 'is', value: 'card' };
    const query = {
        source: 'payments',
        measures: [
            { name: 'amount', op: 'sum', field: 'amount', where: kind },
            { name: 'share', op: 'count' },
        ],
        groupBy: [{ field: 'kind' }],
        filter: { all: [kind, { field: 'amount', op: 'gt', value: 12345 }] },
        sort: [{ field: 'amount', dir: 'desc' }],
        limit: 7,
    };
    const table = {
        ...{ type: 'table', title: 'By kind of payment', description: 'What came in.', query },
        label: { column: 'kind', label: 'Kind' },
        columns: [{ column: 'amount', label: 'Received', show: 'share' }],
        detail: {
            query: { ...query, groupBy: [{ field: 'booked_on' }] },
            label: { column: 'booked_on', label: 'Day' },
        },
    };
    const definition = {
        schema: 1,
        title: 'Payments',
        sources: { payments: { dataset: f.dataset.id, table: 'payments' }, notes: { dataset: theirs, table: 'notes' } },
        layout: {
            rows: [
                { blocks: ['kinds', 'chart'] },
                { blocks: ['again', 'total', 'low', 'text'] },
                { blocks: ['checks', 'mine'] },
            ],
        },
        checks: [
            {
                name: 'match',
                label: 'Both sides match',
                onFail: 'mark',
                compare: {
                    left: { source: 'payments', measure: { op: 'sum', field: 'amount' }, filter: kind },
                    right: { source: 'payments', measure: { op: 'count' } },
                },
            },
            {
                name: 'few',
                label: 'Few without a day',
                share: { source: 'payments', of: { op: 'count' }, where: kind, max: 0.25 },
            },
        ],
        blocks: {
            kinds: table,
            chart: {
                type: 'bar',
                title: 'In a chart',
                xLabel: 'Kind',
                x: 'kind',
                query,
                series: [{ column: 'amount', label: 'Received' }],
            },
            again: { ...table, title: 'The same again', query: { block: 'kinds' }, detail: undefined },
            total: {
                type: 'tiles',
                title: 'Total',
                query: { ...query, groupBy: undefined, sort: undefined, limit: undefined },
                tiles: [
                    {
                        measure: 'amount',
                        label: 'All of it',
                        warnWhen: {
                            any: [
                                { measure: 'total.amount', lt: 98765 },
                                { check: 'match', is: 'fail' },
                            ],
                        },
                    },
                    { measure: 'share', label: 'Beside his', warnWhen: { measure: 'mine.n', gt: 55555 } },
                ],
            },
            low: {
                type: 'callout',
                title: 'Low',
                tone: 'warning',
                lead: 'This is low.',
                visibleWhen: { measure: 'total.amount', lt: 98765 },
            },
            text: {
                type: 'text',
                title: 'About',
                markdown: 'Checked every Monday: {{ tile.total.amount }}, {{ tile.mine.n }}.',
            },
            checks: { type: 'checks', title: 'Checks', checks: ['match', 'few'] },
            // One he reads, with a line and a warning from ones he can't, and a warning of its own.
            mine: {
                type: 'tiles',
                title: 'His own',
                query: { source: 'notes', measures: [{ name: 'n', op: 'count' }] },
                tiles: [
                    {
                        ...{ measure: 'n', label: 'Notes', spark: { block: 'chart', measure: 'amount' } },
                        warnWhen: {
                            any: [
                                { measure: 'total.amount', gt: 98765 },
                                { measure: 'mine.n', gt: 3 },
                            ],
                        },
                    },
                ],
            },
        },
    };
    const saved = JSON.parse(JSON.stringify(definition)) as typeof definition;
    // Placed in the store: what a save checks isn't what this is about.
    const id = await shared(f);
    f.db.prepare('UPDATE dashboards SET definition=? WHERE id=?').run(JSON.stringify(saved), id);

    const read = (who: typeof f.bob, form = '') => json<DashboardResponse>(who(`/dashboards/${id}${form}`));
    const alices = await read(f.alice);
    expect(alices.dashboard.definition).toMatchObject({ sources: saved.sources, blocks: saved.blocks });
    expect(alices.dashboard).not.toHaveProperty('locked');

    const bobs = await read(f.bob);
    expect(bobs.dashboard.locked).toEqual(['kinds', 'chart', 'again', 'total']);
    const run = await json<Run>(f.bob(`/dashboards/${id}/run`, 'POST', {}));
    const list = await json<DashboardListResponse>(f.bob('/dashboards'));
    expect(list.dashboards.find((d) => d.id === id)?.datasets).toEqual([theirs]);
    const told = JSON.stringify([
        bobs,
        await read(f.bob, '?form=edit'),
        run,
        list,
        await json(f.bob(`/dashboards/${id}/versions`)),
    ]);
    for (const word of [f.dataset.id, '"payments"', '"kind"', '"amount"', 'card', 'total.amount', 'booked_on']) {
        expect(told, word).not.toContain(word);
    }
    const hers = JSON.stringify([alices, await read(f.alice, '?form=edit')]);
    for (const figure of [12345, 98765, 55555, 0.25]) {
        expect([figure, hasFigure(hers, figure)]).toEqual([figure, true]);
        expect([figure, hasFigure(told, figure)]).toEqual([figure, false]);
    }
    // Its author's words, its layout and what it holds of data he reads are as they were.
    const shown = bobs.dashboard.definition as typeof definition;
    expect(shown.layout).toEqual(saved.layout);
    expect(shown.sources).toEqual({ notes: saved.sources.notes, hidden: { dataset: 'hidden', table: 'hidden' } });
    expect(shown.blocks.text.markdown).toBe('Checked every Monday: {{ tile.total.c1 }}, {{ tile.mine.n }}.');
    const [his] = saved.blocks.mine.tiles;
    expect(shown.blocks.mine).toEqual({
        ...saved.blocks.mine,
        tiles: [
            {
                ...his,
                spark: { block: 'chart', measure: 'c1' },
                warnWhen: { any: [{ measure: 'total.c1', eq: 0 }, his!.warnWhen.any[1]] },
            },
        ],
    });
    expect(shown.blocks.kinds).toMatchObject({
        ...{ type: 'table', title: 'By kind of payment', description: 'What came in.' },
        label: { label: 'Kind' },
        columns: [{ label: 'Received' }],
    });
    // Every client reads it: whole by today's rules for a block and a check, and by an older release's.
    const drawn = readDashboardDefinition(shown)!;
    expect(Object.values(drawn.blocks).map(({ type }) => type)).toEqual([
        'table',
        'bar',
        'table',
        'tiles',
        'callout',
        'text',
        'checks',
        'tiles',
    ]);
    expect(drawn.checks?.map(({ name, label }) => [name, label])).toEqual([
        ['match', 'Both sides match'],
        ['few', 'Few without a day'],
    ]);
    expect(dashboardDefinition.safeParse(shown).error?.issues).toBeUndefined();
    expect(V0_78_0.safeParse(shown).success).toBe(true);
    expect(unreadIn0780(shown)).toEqual([]);

    // Once she shares the data, he gets it all, whatever his browser kept.
    const tag = (await f.bob(`/dashboards/${id}`)).headers.get('etag')!;
    expect((await f.bob(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': tag })).status).toBe(304);
    f.db.prepare('UPDATE data_datasets SET sharedSpaceId=? WHERE id=?').run(f.spaceId, f.dataset.id);
    const after = await f.bob(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': tag });
    expect((await json<DashboardResponse>(after)).dashboard.definition).toMatchObject({ blocks: saved.blocks });
    f.db.prepare('UPDATE data_datasets SET sharedSpaceId=NULL WHERE id=?').run(f.dataset.id);

    // Someone who may change it gets it whole, in both forms: a save of anything less would lose the rest.
    await f.workspace.spaceAccess.setRole(f.spaceId, 'alice', 'bob', 'editor');
    for (const form of ['', '?form=edit']) {
        const { dashboard } = await read(f.bob, form);
        expect(dashboard.definition).toMatchObject({ sources: saved.sources, blocks: saved.blocks });
        expect(dashboard).not.toHaveProperty('locked');
    }
    // And what others get can't be saved over it.
    const save = (form: string) => f.bob(`/dashboards/${id}${form}`, 'PUT', { baseVersion: 2, definition: shown });
    expect(await codeOf(save('?form=edit'), 400)).toBe('dashboards.invalid');
    expect(await codeOf(save(''), 409)).toBe('dashboards.reload_to_edit');
});

it('sends none of the controls that only blocks and checks over such data use, nor their values', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    const theirs = (await json<DatasetView>(f.bob('/data/datasets', 'POST', { name: 'Bob’s' }), 201)).id;
    const choice = (name: string, value: string, more: object = {}) => ({
        ...{ name, label: `The ${name}`, kind: 'choice', default: value },
        choices: [
            { value, label: 'One' },
            { value: `${value}_2`, label: 'Two' },
        ],
        ...more,
    });
    const is = (name: string) => ({ field: 'kind', op: 'is', value: { $param: name } });
    const count = [{ name: 'n', op: 'count' }];
    const tiles = [{ measure: 'n', label: 'Rows' }];
    const definition = {
        schema: 1,
        title: 'Payments',
        sources: { payments: { dataset: f.dataset.id, table: 'payments' }, notes: { dataset: theirs, table: 'notes' } },
        parameters: [
            choice('area', 'internal_west_code'),
            choice('rows', 'internal_rows_code', { remember: 'url' }),
            choice('checked', 'internal_check_code'),
            choice('both', 'known_code'),
            choice('step', 'internal_step_code'),
            { name: 'dates', label: 'Dates', kind: 'window', default: 'previous_month' },
            { name: 'between', label: 'Booked', kind: 'date_range', default: ['2025-01-01', '2025-01-31'] },
        ],
        layout: { rows: [{ blocks: ['theirs', 'steps', 'own'] }] },
        checks: [
            {
                ...{ name: 'some', label: 'There are some', onFail: 'mark' },
                count: { source: 'payments', where: is('checked'), expect: 'zero' },
            },
        ],
        blocks: {
            theirs: {
                ...{ type: 'table', title: 'By kind', label: { column: 'kind', label: 'Kind' } },
                query: {
                    ...{ source: 'payments', measures: count, groupBy: [{ field: 'kind' }] },
                    filter: {
                        all: [
                            is('area'),
                            is('both'),
                            { field: 'booked_on', op: 'between', value: { $param: 'between' } },
                        ],
                    },
                },
                columns: [{ column: 'n', label: 'Rows' }],
                detail: {
                    query: { source: 'payments', measures: count, groupBy: [{ field: 'kind' }], filter: is('rows') },
                    label: { column: 'kind', label: 'Kind' },
                },
            },
            steps: {
                ...{
                    type: 'bar',
                    title: 'Over time',
                    xLabel: 'Day',
                    x: 'booked_on',
                    series: [{ column: 'n', label: 'Rows' }],
                },
                query: {
                    ...{ source: 'payments', measures: count, window: { $param: 'dates' } },
                    time: {
                        field: 'booked_on',
                        bucket: { $switch: 'step', cases: { internal_step_code: 'day', internal_step_code_2: 'week' } },
                    },
                },
            },
            own: {
                type: 'tiles',
                title: 'Mine',
                query: { source: 'notes', measures: count, filter: is('both') },
                tiles,
            },
        },
    };
    const id = await shared(f);
    f.db.prepare('UPDATE dashboards SET definition=? WHERE id=?').run(JSON.stringify(definition), id);
    const read = (who: typeof f.bob, form = '') => json<DashboardResponse>(who(`/dashboards/${id}${form}`));
    const names = ({ dashboard }: DashboardResponse) =>
        (dashboard.definition as typeof definition).parameters.map(({ name }) => name);
    const run = (params = {}) => json<Run>(f.bob(`/dashboards/${id}/run`, 'POST', { params }));
    const choose = (params: object) => json<DashboardState>(f.bob(`/dashboards/${id}/state`, 'PUT', { params }));

    // Nothing saved yet: choosing a control he doesn't get is choosing one that isn't there.
    const untouched = (await f.bob(`/dashboards/${id}`)).headers.get('etag');
    for (const params of [{ area: 'internal_west_code_2' }, { nothing: 'internal_west_code_2' }]) {
        expect(await choose(params)).toEqual({ params: {}, open: {} });
        expect((await read(f.bob)).state).toBeNull();
        expect((await f.bob(`/dashboards/${id}`)).headers.get('etag')).toBe(untouched);
    }

    // What Bob chose while he could read it all is kept for him.
    const share = (spaceId: string | null) =>
        f.db.prepare('UPDATE data_datasets SET sharedSpaceId=? WHERE id=?').run(spaceId, f.dataset.id);
    share(f.spaceId);
    expect(names(await read(f.bob))).toEqual(['area', 'rows', 'checked', 'both', 'step', 'dates', 'between']);
    expect((await choose({ area: 'internal_west_code_2' })).params).toMatchObject({ area: 'internal_west_code_2' });
    share(null);

    const seen = await read(f.bob);
    const left = ['both', 'dates', 'between'];
    expect(names(seen)).toEqual(left);
    expect(Object.keys(seen.state!.params)).toEqual(left);
    expect(Object.keys((await run()).params).sort()).toEqual([...left].sort());
    // A guess isn't confirmed, neither by the answers nor by the tag, and changes nothing.
    const tag = async () => (await f.bob(`/dashboards/${id}`)).headers.get('etag');
    const before = await tag();
    const guess = { area: 'internal_west_code', step: 'internal_step_code_2' };
    const guessed = await choose({ ...guess, both: 'known_code' });
    expect(await tag()).toBe(before);
    const told = JSON.stringify([
        ...[seen, await read(f.bob, '?form=edit'), guessed, await run(guess), await read(f.bob)],
        await json(f.bob(`/dashboards/${id}/detail`, 'POST', { block: 'theirs', row: '["card"]', params: guess })),
    ]);
    expect(told).not.toContain('internal_');
    expect(told).not.toContain('The area');
    // Every client reads what is left: no block or check names a control that isn't there.
    const shown = seen.dashboard.definition as typeof definition;
    expect(dashboardDefinition.safeParse(shown).error?.issues).toBeUndefined();
    expect(V0_78_0.safeParse(shown).success).toBe(true);
    expect(unreadIn0780(shown)).toEqual([]);
    expect(Object.values(readDashboardDefinition(shown)!.blocks).map(({ type }) => type)).toEqual([
        'table',
        'bar',
        'tiles',
    ]);
    expect(shown.blocks.own).toEqual(definition.blocks.own);

    // Once he can read it again, they are back, with what he had chosen.
    share(f.spaceId);
    expect(await read(f.bob)).toMatchObject({
        dashboard: { definition: { parameters: definition.parameters } },
        state: { params: { area: 'internal_west_code_2' } },
    });
    share(null);
    // Nor is a choice sent of a control that is gone, or that has other choices by now, whoever reads the data.
    const store = (parameters: unknown[]) =>
        f.db
            .prepare('UPDATE dashboards SET definition=? WHERE id=?')
            .run(JSON.stringify({ ...definition, parameters, blocks: { own: definition.blocks.own }, checks: [] }), id);
    const [, , , both, , ...dated] = definition.parameters;
    for (const parameters of [
        [both, ...dated],
        [choice('area', 'other_code'), both, ...dated],
    ]) {
        store(parameters);
        const { state } = await read(f.bob);
        expect(Object.keys(state!.params)).toEqual(left);
        expect(JSON.stringify(state)).not.toContain('internal_');
    }
    f.db.prepare('UPDATE dashboards SET definition=? WHERE id=?').run(JSON.stringify(definition), id);
    // Who may change the dashboard gets them all.
    await f.workspace.spaceAccess.setRole(f.spaceId, 'alice', 'bob', 'editor');
    expect(names(await read(f.bob))).toHaveLength(7);
    expect(Object.keys((await run()).params)).toHaveLength(7);
});

it('says nothing of the side of a check someone reads when they can’t read the other', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    const other = (await json<DatasetView>(f.alice('/data/datasets', 'POST', { name: 'Hers' }), 201)).id;
    f.db.prepare('UPDATE data_datasets SET sharedSpaceId=? WHERE id=?').run(f.spaceId, f.dataset.id);
    const side = (source: string) => ({ source, measure: { op: 'sum', field: 'amount' } });
    const definition = {
        ...definitionOf(f.dataset.id),
        sources: {
            payments: { dataset: f.dataset.id, table: 'payments' },
            closed: { dataset: other, table: 'payments' },
        },
        checks: [
            ['open', 'payments', 'payments'],
            ['right', 'payments', 'closed'],
            ['left', 'closed', 'payments'],
        ].map(([name, left, right]) => ({
            ...{ name, label: `Sums match, ${name}` },
            compare: { left: side(left!), right: side(right!), tolerance: { abs: 1 } },
        })),
    };
    const id = await shared(f);
    f.db.prepare('UPDATE dashboards SET definition=? WHERE id=?').run(JSON.stringify(definition), id);
    const { checks } = await json<Run>(f.bob(`/dashboards/${id}/run`, 'POST', {}));
    const [open, ...closed] = checks;
    expect(closed).toHaveLength(2);
    // He reads that side: its figure is there when nothing else is in the check.
    expect(open).toMatchObject({ status: 'pass', left: expect.any(Number) });
    for (const check of closed) {
        expect(check).toEqual({
            ...{ name: check.name, label: check.label, at: expect.any(Number) },
            ...{ status: 'unknown', left: null, right: null },
            reason: 'The data this check reads is no longer available, or you don’t have access to it.',
            reasonCode: 'no_access',
            reasonParams: { source: check.label },
        });
    }
});

it('answers anew to a copy kept from before a server left out what someone can’t read', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    // One an older server sent as it is stored, and one it sent in the form for readers.
    const marked = definitionOf(f.dataset.id, {
        checks: [
            {
                ...{ name: 'some', label: 'There are some', onFail: 'mark' },
                count: { source: 'payments', where: { field: 'kind', op: 'is_empty' }, expect: 'zero' },
            },
        ],
    });
    for (const [definition, form] of [
        [definitionOf(f.dataset.id), ''],
        [marked, '.read'],
    ] as const) {
        const id = await shared(f, definition);
        const { version } = (await json<DashboardResponse>(f.bob(`/dashboards/${id}`))).dashboard;
        let kept = '';
        for (const saves of [false, true]) {
            if (saves) {
                await json(f.bob(`/dashboards/${id}/state`, 'PUT', { open: { by_kind: ['["card"]'] } }));
            }
            // Its tag as that server wrote it: the dashboard, the version, the status, the state and his rights.
            const { params, open: rows } = JSON.parse(
                JSON.stringify(
                    f.db
                        .prepare(
                            'SELECT parameters AS params, open FROM dashboard_state WHERE dashboardId=? AND userId=?',
                        )
                        .get(id, 'bob') ?? {},
                ),
            ) as { params?: string; open?: string };
            const state = params
                ? createHash('sha256')
                      .update(JSON.stringify([JSON.parse(params), JSON.parse(rows!)]))
                      .digest('base64url')
                      .slice(0, 16)
                : '-';
            kept = `W/"${id}.${version}.published.${state}.0000${form}"`;
            const answer = await f.bob(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': kept });
            const { dashboard } = await json<DashboardResponse>(answer);
            expect(dashboard.locked).toContain('kpis');
            expect(JSON.stringify(dashboard)).not.toContain(f.dataset.id);
        }
        // It is that server's tag: to who reads the data, a copy sent as it is stored is still the same.
        f.db.prepare('UPDATE data_datasets SET sharedSpaceId=? WHERE id=?').run(f.spaceId, f.dataset.id);
        const again = await f.bob(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': kept });
        expect(again.status).toBe(form ? 200 : 304);
        expect(again.headers.get('etag')!.startsWith(kept.replace(/(\.read)?"$/, ''))).toBe(true);
        f.db.prepare('UPDATE data_datasets SET sharedSpaceId=NULL WHERE id=?').run(f.dataset.id);
    }
});

it('keeps the rows someone had open in a table they can’t read now, and doesn’t send their keys', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    const id = await shared(f);
    const share = (spaceId: string | null) =>
        f.db.prepare('UPDATE data_datasets SET sharedSpaceId=? WHERE id=?').run(spaceId, f.dataset.id);
    const save = (body: object) => json<DashboardState>(f.bob(`/dashboards/${id}/state`, 'PUT', body));
    const read = async () => (await json<DashboardResponse>(f.bob(`/dashboards/${id}`))).state;
    share(f.spaceId);
    expect(await save({ open: { by_kind: ['["card"]'] } })).toMatchObject({ open: { by_kind: ['["card"]'] } });
    share(null);
    expect((await read())!.open).toEqual({});
    expect((await save({ params: { measure: 'id' } })).open).toEqual({});
    // Nor once the table is gone, or something else has its name; it may be back.
    const store = (definition: object) =>
        f.db.prepare('UPDATE dashboards SET definition=? WHERE id=?').run(JSON.stringify(definition), id);
    const whole = definitionOf(f.dataset.id);
    const { by_kind: _, ...others } = whole.blocks;
    const layout = { rows: [{ blocks: ['kpis'] }] };
    for (const blocks of [others, { ...others, by_kind: { type: 'text', title: 'Kinds', markdown: 'None.' } }]) {
        for (const space of [null, f.spaceId]) {
            share(space);
            store({ ...whole, layout, blocks });
            expect((await read())!.open).toEqual({});
        }
    }
    store(whole);
    expect((await read())!.open).toEqual({ by_kind: ['["card"]'] });
});

it('shows who may publish a dashboard what it checks and who will see it, and publishes only that', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    const id = await makeDraft(f, gated(f.dataset.id, 'block'), f.spaceId);
    const review = () => json<DashboardReview>(f.alice(`/dashboards/${id}/review`));
    const seen = await review();
    expect(seen).toEqual({
        ...{ schema: 1, version: 1, spaceId: f.spaceId, review: expect.stringMatching(/^[\w-]{43}$/) },
        checks: expect.arrayContaining([expect.objectContaining({ label: expect.any(String), status: 'fail' })]),
        mustPass: expect.any(Array),
        audience: await json(f.alice(`/dashboards/${id}/audience?as=published`)),
    });
    const failing = seen.checks.filter(({ status }) => status !== 'pass').map(({ name }) => name);
    expect(seen.mustPass.some((name) => failing.includes(name))).toBe(true);
    const publish = (body: object) => f.alice(`/dashboards/${id}/publish`, 'POST', body);
    expect(await codeOf(publish({ baseVersion: 1, review: seen.review }), 409)).toBe('dashboards.checks_failing');
    expect(await codeOf(publish({ review: 'something else' }), 409)).toBe('dashboards.review_changed');
    // Only for who may change it: others don't know of a draft.
    expect(await codeOf(f.bob(`/dashboards/${id}/review`), 404)).toBe('dashboards.not_found');
    // Without metrics it goes live without a review too, as older clients publish it.
    const plain = await makeDraft(f, definitionOf(f.dataset.id));
    expect(await json(f.alice(`/dashboards/${plain}/publish`, 'POST', { baseVersion: 1 }))).toMatchObject({
        dashboard: { status: 'published' },
    });
    expect(await codeOf(f.bob(`/dashboards/${plain}/review`), 404)).toBe('dashboards.not_found');
});

it('sends a check’s own form again once someone may read its data, whatever copy they kept', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    const few = { source: 'payments', of: { op: 'count' }, where: { field: 'kind', op: 'is_empty' }, max: 0.25 };
    const id = await shared(f);
    // Only a check reads the data: no block is locked.
    const definition = {
        ...{ schema: 1, title: 'Checks', sources: { payments: { dataset: f.dataset.id, table: 'payments' } } },
        layout: { rows: [{ blocks: ['checks'] }] },
        checks: [{ name: 'few', label: 'Few without a kind', share: few }],
        blocks: { checks: { type: 'checks', title: 'Checks', checks: ['few'] } },
    };
    f.db.prepare('UPDATE dashboards SET definition=? WHERE id=?').run(JSON.stringify(definition), id);
    const kept = (await f.bob(`/dashboards/${id}`)).headers.get('etag')!;
    const again = () => f.bob(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': kept });
    expect((await again()).status).toBe(304);
    f.db.prepare('UPDATE data_datasets SET sharedSpaceId=? WHERE id=?').run(f.spaceId, f.dataset.id);
    expect((await again()).status).toBe(200);
});

it('says what someone can’t read any more, whatever copy they kept, also to who may change it, and runs nothing for it', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    const sources = { payments: { dataset: f.dataset.id, table: 'payments' } };
    const few = { source: 'payments', of: { op: 'count' }, where: { field: 'kind', op: 'is_empty' }, max: 0.25 };
    const sum = { source: 'payments', measures: [{ name: 'sum', op: 'sum', field: 'amount' }] };
    const definition = {
        ...{ schema: 1, title: 'Checks', sources },
        layout: { rows: [{ blocks: ['total', 'checks'] }] },
        checks: [{ name: 'few', label: 'Few without a kind', share: few }],
        blocks: {
            total: { type: 'tiles', title: 'Total', query: sum, tiles: [{ measure: 'sum', label: 'Sum' }] },
            checks: { type: 'checks', title: 'Checks', checks: ['few'] },
        },
    };
    const share = (spaceId: string | null) =>
        f.db.prepare('UPDATE data_datasets SET sharedSpaceId=? WHERE id=?').run(spaceId, f.dataset.id);
    share(f.spaceId);
    const id = await shared(f);
    f.db.prepare('UPDATE dashboards SET definition=? WHERE id=?').run(JSON.stringify(definition), id);
    const run = () => json<Run>(f.bob(`/dashboards/${id}/run`, 'POST', { fresh: true }));
    const shown = await run();
    const ran = vi.spyOn(SpecRunner.prototype, 'run');
    onTestFinished(() => ran.mockRestore());
    const first = await f.bob(`/dashboards/${id}`);
    const before = ((await first.json()) as DashboardResponse).dashboard;
    expect(before).not.toHaveProperty('unread');
    const kept = { 'If-None-Match': first.headers.get('etag')! };
    expect((await f.bob(`/dashboards/${id}`, 'GET', undefined, kept)).status).toBe(304);

    share(null);
    const now = ((await (await f.bob(`/dashboards/${id}`, 'GET', undefined, kept)).json()) as DashboardResponse)
        .dashboard;
    expect(now).toMatchObject({ canEdit: false, locked: ['total'], unread: ['total', 'check.few'] });
    expect(showsUnread(now, shown)).toBe(true);
    // Each of them alone is reason enough: a block's, a check's, or the rows a table opened to.
    expect([showsUnread(now, { blocks: shown.blocks }), showsUnread(now, { checks: shown.checks })]).toEqual([
        true,
        true,
    ]);
    expect(showsUnread({ unread: ['total.detail'] }, { rows: new Set(['total']) })).toBe(true);
    expect(showsUnread(before, shown)).toBe(false);
    // Alice reads it still. Someone who may change the dashboard has it whole, and is told the same.
    expect((await json<DashboardResponse>(f.alice(`/dashboards/${id}`))).dashboard).not.toHaveProperty('unread');
    f.db.prepare('UPDATE dashboards SET ownerUserId=?, spaceId=NULL WHERE id=?').run('bob', id);
    const own = (await json<DashboardResponse>(f.bob(`/dashboards/${id}`))).dashboard;
    expect(own).toMatchObject({ canEdit: true, definition: { sources }, unread: ['total', 'check.few'] });
    expect(own).not.toHaveProperty('locked');
    expect(ran).not.toHaveBeenCalled();
    // What they get by now shows none of it: a page that asks again has nothing to drop.
    expect(showsUnread(own, await run())).toBe(false);
});

it('runs a window with its comparison windows as two specs, merged into one result', async () => {
    // Its rows are of January: in the first days of a year they'd be ahead of today, and not in the year to date.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(YEAR, 5, 15, 12) });
    onTestFinished(() => void vi.useRealTimers());
    const f = await fixture();
    await f.seed(PAYMENTS);
    const d = runnable(f.dataset.id);
    Object.assign(d.blocks.by_kind.query, {
        time: { field: 'paid_on' },
        window: 'ytd',
        windows: ['previous_year'],
    });
    const made = await json<DashboardResponse>(f.alice('/dashboards', 'POST', { definition: d }), 201);
    const run = await json<Run>(f.alice(`/dashboards/${made.dashboard.id}/run`, 'POST', {}));
    const answer = run.blocks.by_kind;
    expect(answer?.status).toBe('ok');
    if (answer?.status !== 'ok') {
        return;
    }
    expect(answer.result.columns.map((c) => c.name)).toEqual(['kind', 'total', 'total:previous_year']);
    expect(answer.result.window?.label).toBeDefined();
    expect(answer.result.windows?.map((w) => w.label)).toEqual(['previous_year']);
    const byKind = Object.fromEntries(answer.result.rows.map((r) => [String(r.values.kind), r.values]));
    expect(byKind.card).toEqual({ kind: 'card', total: 30, 'total:previous_year': 7 });
    expect(byKind.cash).toEqual({ kind: 'cash', total: 5, 'total:previous_year': null });
    // A group only the comparison has is kept, its window's figure empty.
    expect(byKind.check).toEqual({ kind: 'check', total: null, 'total:previous_year': 3 });
});

it('answers a table row’s detail: its detail query narrowed to the row', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    const made = await json<DashboardResponse>(
        f.alice('/dashboards', 'POST', { definition: runnable(f.dataset.id) }),
        201,
    );
    const id = made.dashboard.id;
    const detail = await json<Detail>(
        f.alice(`/dashboards/${id}/detail`, 'POST', { block: 'by_kind', row: '["card"]' }),
    );
    expect(detail.version).toBe(1);
    expect(valuesOf(detail.answer)).toEqual(
        expect.arrayContaining([
            { id: 'p1', total: 10 },
            { id: 'p2', total: 20 },
            { id: 'p4', total: 7 },
        ]),
    );
    expect((valuesOf(detail.answer) as unknown[]).length).toBe(3);
    // The row with no kind narrows to an empty kind.
    const none = await json<Detail>(f.alice(`/dashboards/${id}/detail`, 'POST', { block: 'by_kind', row: '[null]' }));
    expect(valuesOf(none.answer)).toEqual([{ id: 'p6', total: 4 }]);
    const refused = async (body: unknown, status: number) =>
        (await json<{ code: string }>(f.alice(`/dashboards/${id}/detail`, 'POST', body), status)).code;
    expect(await refused({ block: 'by_kind', row: '["gold"]' }, 404)).toBe('dashboards.row_not_found');
    expect(await refused({ block: 'kpis', row: '["card"]' }, 400)).toBe('dashboards.no_detail');
    expect(await refused({ block: 'nope', row: '["card"]' }, 400)).toBe('dashboards.unknown_block');
    expect(await refused({ block: 'by_kind' }, 400)).toBe('dashboards.bad_request');
});

it('matches a bucketed window’s rows to its comparisons by their place in the window', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(YEAR, 5, 15, 12) });
    onTestFinished(() => void vi.useRealTimers());
    const f = await fixture();
    await f.seed(PAYMENTS);
    const d = runnable(f.dataset.id);
    Object.assign(d.blocks.by_kind.query, {
        groupBy: [],
        time: { field: 'paid_on', bucket: 'month' },
        window: 'ytd',
        windows: ['previous_year'],
    });
    d.blocks.by_kind.label = { column: 'paid_on', label: 'Month' };
    // The chart reading it names its new column too, or the save is refused.
    Object.assign((d.blocks as Record<string, object>).chart!, { x: 'paid_on' });
    // Rows placed by a time bucket in two windows have no one row to open: a save refuses the detail.
    const withDetail = await json<{ code: string; problems: Array<{ path: string }> }>(
        f.alice('/dashboards', 'POST', { definition: d }),
        400,
    );
    expect(withDetail.problems.map((p) => p.path)).toEqual(['$.blocks.by_kind.detail.query']);
    delete (d.blocks.by_kind as { detail?: unknown }).detail;
    const made = await json<DashboardResponse>(f.alice('/dashboards', 'POST', { definition: d }), 201);
    const run = await json<Run>(f.alice(`/dashboards/${made.dashboard.id}/run`, 'POST', { blocks: ['by_kind'] }));
    const answer = run.blocks.by_kind;
    expect(answer?.status).toBe('ok');
    if (answer?.status !== 'ok') {
        return;
    }
    expect(answer.result.columns.map((c) => [c.name, c.role])).toEqual([
        ['paid_on', 'time'],
        ['total', 'measure'],
        ['period', 'period'],
        ['paid_on:previous_year', 'time'],
        ['total:previous_year', 'measure'],
    ]);
    const january = answer.result.rows.find((r) => r.values.paid_on === `${YEAR}-01-01`);
    expect(january?.values).toEqual({
        paid_on: `${YEAR}-01-01`,
        total: 39,
        period: 1,
        'paid_on:previous_year': `${YEAR - 1}-01-01`,
        'total:previous_year': 10,
    });
    // Every month of either window, once.
    expect(answer.result.rows).toHaveLength(12);
    const february = answer.result.rows.find((r) => r.values.paid_on === `${YEAR}-02-01`);
    expect(february?.values).toMatchObject({ period: 2, 'paid_on:previous_year': `${YEAR - 1}-02-01` });
});

it('narrows a detail to exactly its row’s group: case apart, numbers and empty text', async () => {
    const f = await fixture();
    await f.seed([
        { id: 'a1', amount: 10, kind: 'card', paid_on: `${YEAR}-01-10` },
        { id: 'a2', amount: 10, kind: 'Card', paid_on: `${YEAR}-01-11` },
        { id: 'a3', amount: 2.5, kind: '', paid_on: `${YEAR}-01-12` },
        { id: 'a4', amount: 2.5, kind: 'card', paid_on: `${YEAR}-01-13` },
    ]);
    const d = runnable(f.dataset.id);
    const byAmount = structuredClone(d.blocks.by_kind);
    Object.assign(byAmount, {
        title: 'By amount',
        query: { ...byAmount.query, groupBy: [{ field: 'amount' }], measures: [{ name: 'n', op: 'count' }] },
        label: { column: 'amount', label: 'Amount' },
        columns: [{ column: 'n', label: 'Payments' }],
    });
    Object.assign(d.blocks, { by_amount: byAmount });
    d.layout.rows.push({ blocks: ['by_amount'] });
    const made = await json<DashboardResponse>(f.alice('/dashboards', 'POST', { definition: d }), 201);
    const id = made.dashboard.id;
    const detail = async (block: string, row: string) =>
        (
            (valuesOf(
                (await json<Detail>(f.alice(`/dashboards/${id}/detail`, 'POST', { block, row }))).answer,
            ) as Array<{ id: string }>) ?? []
        )
            .map((r) => r.id)
            .sort();
    const run = await json<Run>(f.alice(`/dashboards/${id}/run`, 'POST', { blocks: ['by_kind'] }));
    // Text groups keep case, and so does their detail.
    expect((valuesOf(run.blocks.by_kind) as Array<{ kind: unknown }>).map((r) => r.kind).sort()).toEqual(
        expect.arrayContaining(['Card', 'card']),
    );
    expect(await detail('by_kind', '["card"]')).toEqual(['a1', 'a4']);
    expect(await detail('by_kind', '["Card"]')).toEqual(['a2']);
    expect(await detail('by_kind', '[null]')).toEqual(['a3']);
    // A number group narrows by the number.
    expect(await detail('by_amount', '[10]')).toEqual(['a1', 'a2']);
    expect(await detail('by_amount', '[2.5]')).toEqual(['a3', 'a4']);
});

it('checks a side over its whole window, whatever bucket it names', async () => {
    const f = await fixture();
    await f.seed([
        { id: 'b1', amount: 1, kind: 'card', paid_on: `${YEAR}-01-10` },
        { id: 'b2', amount: 2, kind: null, paid_on: `${YEAR}-02-10` },
    ]);
    const d = runnable(f.dataset.id);
    const window = { $param: 'span' };
    (d.parameters as unknown[]).push({
        name: 'span',
        label: 'Span',
        kind: 'date_range',
        default: [`${YEAR}-01-01`, `${YEAR}-02-28`],
    });
    Object.assign(d, {
        checks: [
            {
                name: 'every_kind',
                label: 'Every payment has a kind',
                count: {
                    source: 'payments',
                    where: { field: 'kind', op: 'is_empty' },
                    time: { field: 'paid_on', bucket: 'month' },
                    window,
                    expect: 'zero',
                },
            },
            {
                name: 'sums_match',
                label: 'Sums match',
                compare: {
                    left: {
                        source: 'payments',
                        measure: { op: 'sum', field: 'amount' },
                        time: { field: 'paid_on', bucket: 'month' },
                        window,
                    },
                    right: {
                        source: 'payments',
                        measure: { op: 'sum', field: 'amount' },
                        filter: { field: 'amount', op: 'lt', value: 2 },
                    },
                },
            },
        ],
    });
    const made = await json<DashboardResponse>(f.alice('/dashboards', 'POST', { definition: d }), 201);
    const run = await json<Run>(f.alice(`/dashboards/${made.dashboard.id}/run`, 'POST', { blocks: ['status'] }));
    // February's row without a kind counts, not only January's bucket.
    expect(run.checks.find((c) => c.name === 'every_kind')).toMatchObject({ status: 'fail', rows: 2, unmatched: 1 });

    // Checked as it runs: a day bucket over 26 years is one figure, not 9,000 buckets past the cap.
    const long = { between: ['2000-01-01', '2026-01-01'] };
    const sides = (d as unknown as { checks: Array<{ count?: object; compare?: { left: object } }> }).checks;
    Object.assign(sides[0]!.count!, { time: { field: 'paid_on', bucket: 'day' }, window: long });
    Object.assign(sides[1]!.compare!.left, { time: { field: 'paid_on', bucket: 'day' }, window: long });
    expect(await json<DashboardValidation>(f.alice('/dashboards/validate', 'POST', { definition: d }))).toEqual({
        ok: true,
        problems: [],
    });
});

it('refuses a day group whose detail reads days in another zone, and narrows it in the same zone', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    const d = runnable(f.dataset.id);
    Object.assign(d.blocks.by_kind.query, { groupBy: [{ field: 'paid_on' }], timeZone: 'America/New_York' });
    d.blocks.by_kind.label = { column: 'paid_on', label: 'Day' };
    Object.assign((d.blocks as Record<string, object>).chart!, { x: 'paid_on' });
    // A save refuses it: the detail's days aren't the table's.
    const refused = await json<{ code: string; problems: Array<{ path: string }> }>(
        f.alice('/dashboards', 'POST', { definition: d }),
        400,
    );
    expect(refused.problems.map((p) => p.path)).toEqual(['$.blocks.by_kind.detail.query']);
    // In the same zone it narrows to that day.
    Object.assign(d.blocks.by_kind.detail.query, { timeZone: 'America/New_York' });
    const made = await json<DashboardResponse>(f.alice('/dashboards', 'POST', { definition: d }), 201);
    const id = made.dashboard.id;
    const detail = await json<Detail>(
        f.alice(`/dashboards/${id}/detail`, 'POST', { block: 'by_kind', row: `["${YEAR}-01-10"]` }),
    );
    // p2 (midnight UTC on the 11th) is the 10th in New York; p1 is the 9th there.
    expect(valuesOf(detail.answer)).toEqual([{ id: 'p2', total: 20 }]);
});

it('opens monthly rows to their detail, and bucketed and segment groups to theirs', async () => {
    const f = await fixture();
    await f.seed([
        ...PAYMENTS,
        { id: 'p7', amount: 8, kind: 'cash', paid_on: `${YEAR}-02-03` },
        { id: 'p8', amount: 1, kind: 'card', paid_on: `${YEAR}-02-28` },
        { id: 'p9', amount: 2, kind: 'cash', paid_on: null },
    ]);
    const d = runnable(f.dataset.id);
    const table = d.blocks.by_kind as unknown as TableBlock;
    // Months: the table's rows are by time bucket, each opening to its payments by kind.
    Object.assign(table.query, {
        groupBy: [],
        time: { field: 'paid_on', bucket: 'month' },
        window: { between: [`${YEAR}-01-01`, `${YEAR}-02-28`] },
    });
    table.label = { column: 'paid_on', label: 'Month' };
    table.detail.query = {
        source: 'payments',
        groupBy: [{ field: 'kind' }],
        measures: [{ name: 'total', op: 'sum', field: 'amount' }],
    };
    Object.assign((d.blocks as Record<string, object>).chart!, { x: 'paid_on' });
    const made = await json<DashboardResponse>(f.alice('/dashboards', 'POST', { definition: d }), 201);
    const id = made.dashboard.id;
    const open = async (row: string) =>
        (
            (valuesOf(
                (await json<Detail>(f.alice(`/dashboards/${id}/detail`, 'POST', { block: 'by_kind', row }))).answer,
            ) as Array<{ kind: string | null; total: number }>) ?? []
        ).sort((a, b) => String(a.kind).localeCompare(String(b.kind)));
    expect(await open(`["${YEAR}-01-01"]`)).toEqual([
        { kind: 'card', total: 30 },
        { kind: 'cash', total: 5 },
        { kind: null, total: 4 },
    ]);
    expect(await open(`["${YEAR}-02-01"]`)).toEqual([
        { kind: 'card', total: 1 },
        { kind: 'cash', total: 8 },
    ]);

    // A field grouped in buckets opens to the rows of its bucket.
    Object.assign(table.query, {
        time: undefined,
        window: undefined,
        groupBy: [{ field: 'paid_on', bucket: 'month' }],
    });
    delete table.query.time;
    delete table.query.window;
    table.label = { column: 'paid_on', label: 'Month' };
    const bucketed = await json<DashboardResponse>(
        f.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 1, definition: d }),
    );
    expect(bucketed.dashboard.version).toBe(2);
    expect(await open(`["${YEAR}-02-01"]`)).toEqual([
        { kind: 'card', total: 1 },
        { kind: 'cash', total: 8 },
    ]);

    // A segment opens to the rows its rules put in it.
    Object.assign(table.query, {
        groupBy: [{ segment: 'size' }],
        segments: {
            name: 'size',
            rules: [{ label: 'Large', when: { field: 'amount', op: 'gte', value: 10 } }],
            other: 'Small',
        },
    });
    table.label = { column: 'size', label: 'Size' };
    Object.assign((d.blocks as Record<string, object>).chart!, { x: 'size' });
    const segmented = await json<DashboardResponse>(
        f.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 2, definition: d }),
    );
    expect(segmented.dashboard.version).toBe(3);
    expect(await open('["Large"]')).toEqual([{ kind: 'card', total: 30 }]);
    expect(await open('["Small"]')).toEqual([
        { kind: 'card', total: 8 },
        { kind: 'cash', total: 15 },
        { kind: 'check', total: 3 },
        { kind: null, total: 4 },
    ]);
});

it('refuses a detail for a table without groups, and accepts one grouped by a segment', async () => {
    const f = await fixture();
    const d = runnable(f.dataset.id);
    const table = d.blocks.by_kind as unknown as TableBlock;
    // A table without groups has no one row to open.
    Object.assign(table.query, { groupBy: [] });
    const none = await json<{ problems: Array<{ path: string }> }>(
        f.alice('/dashboards', 'POST', { definition: d }),
        400,
    );
    expect(none.problems.map((p) => p.path)).toContain('$.blocks.by_kind.detail.query');
    // A group the detail's table can't narrow by.
    Object.assign(table.query, {
        groupBy: [{ segment: 'size' }],
        segments: {
            name: 'size',
            rules: [{ label: 'Large', when: { field: 'amount', op: 'gte', value: 10 } }],
            other: 'Small',
        },
    });
    table.label = { column: 'size', label: 'Size' };
    Object.assign((d.blocks as Record<string, object>).chart!, { x: 'size' });
    const ok = await json<DashboardValidation>(f.alice('/dashboards/validate', 'POST', { definition: d }));
    expect(ok).toEqual({ ok: true, problems: [] });
});

it('checks the detail of a table sharing another block’s query, as it will run', async () => {
    const f = await fixture();
    const d = runnable(f.dataset.id);
    const blocks = d.blocks as unknown as Record<string, Record<string, unknown>>;
    blocks.totals = {
        type: 'table',
        title: 'Totals',
        query: { source: 'payments', measures: [{ name: 'total', op: 'sum', field: 'amount' }] },
        label: { column: 'total', label: 'Total' },
        columns: [{ column: 'total', label: 'Total' }],
    };
    blocks.shared = {
        ...blocks.totals,
        title: 'Shared',
        query: { block: 'totals' },
        detail: { query: { source: 'payments', groupBy: [{ field: 'id' }] } },
    };
    d.layout.rows.push({ blocks: ['totals', 'shared'] });
    // The shared table groups by nothing: its row has no detail to open.
    const refused = await json<{ problems: Array<{ path: string }> }>(
        f.alice('/dashboards', 'POST', { definition: d }),
        400,
    );
    expect(refused.problems.map((p) => p.path)).toEqual(['$.blocks.shared.detail.query']);
});

it('says so when a table and its detail make too many switch combinations to check', async () => {
    const f = await fixture();
    const d = runnable(f.dataset.id);
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    for (const name of names) {
        (d.parameters as unknown[]).push({
            name,
            label: name,
            kind: 'choice',
            choices: [
                { value: 'card', label: 'Card' },
                { value: 'cash', label: 'Cash' },
            ],
            default: 'card',
        });
    }
    const is = (name: string) => ({ field: 'kind', op: 'is', value: { $param: name } });
    const table = d.blocks.by_kind as unknown as TableBlock;
    Object.assign(table.query, { filter: { all: names.slice(0, 6).map(is) } });
    Object.assign(table.detail.query as object, { filter: is('g') });
    const refused = await json<{ problems: Array<{ path: string; message: string }> }>(
        f.alice('/dashboards', 'POST', { definition: d }),
        400,
    );
    expect(refused.problems.map((p) => p.path)).toEqual(['$.blocks.by_kind.detail.query']);
    expect(refused.problems[0]!.message).toContain('more than 64 queries');
});

it('serves the definition’s JSON Schema from its own address', async () => {
    const f = await fixture();
    const served = await f.alice('/dashboards/schema/1.json');
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toContain('application/schema+json');
    expect(await served.json()).toMatchObject({ $id: '/api/dashboards/schema/1.json', type: 'object' });
    expect((await f.alice('/dashboards/schema/2.json')).status).toBe(404);
});

it('takes a definition at the size limit, a $schema beside it not counted', async () => {
    const f = await fixture();
    /** `definitionOf`, filled with notes to exactly `bytes` of JSON. */
    const sized = (bytes: number) => {
        const base = definitionOf(f.dataset.id);
        const notes = Array.from({ length: 14 }, (_, i) => `note_${i}`);
        const filled = (left: number) => ({
            ...base,
            layout: { rows: [...base.layout.rows, ...notes.map((name) => ({ blocks: [name] }))] },
            blocks: {
                ...base.blocks,
                ...Object.fromEntries(
                    notes.map((name, i) => [
                        name,
                        {
                            type: 'notes',
                            title: 'Note',
                            markdown: 'x'.repeat(Math.max(0, Math.min(20_000, left - i * 20_000))),
                        },
                    ]),
                ),
            },
        });
        const definition = filled(bytes - Buffer.byteLength(JSON.stringify(filled(0))));
        expect(Buffer.byteLength(JSON.stringify(definition))).toBe(bytes);
        return definition;
    };
    const limit = DASHBOARD_LIMITS.bytes;
    const refused = await json<{ problems: Array<{ code: string }> }>(
        f.alice('/dashboards', 'POST', { definition: sized(limit + 1) }),
        400,
    );
    expect(refused.problems.map((p) => p.code)).toEqual(['dashboard_too_large']);

    const { dashboard } = await json<DashboardResponse>(
        f.alice('/dashboards', 'POST', { definition: { $schema: SCHEMA_PATH, ...sized(limit) } }),
        201,
    );
    expect(Buffer.byteLength(JSON.stringify(dashboard.definition))).toBe(limit);
    const saved = await json<DashboardResponse>(
        f.alice(`/dashboards/${dashboard.id}`, 'PUT', { baseVersion: 1, definition: dashboard.definition }),
    );
    expect(saved.dashboard).toEqual(dashboard);
    await json<DashboardResponse>(f.alice(`/dashboards/${dashboard.id}/publish`, 'POST', {}));
});

/** The runnable dashboard with `every_kind` (one payment has no kind) set to `onFail`. */
const gated = (datasetId: string, onFail?: string) => {
    const d = runnable(datasetId) as ReturnType<typeof runnable> & { checks: Array<Record<string, unknown>> };
    if (onFail) {
        d.checks[1]!.onFail = onFail;
    }
    return d;
};
type Refusal = import('@socio/shared/dashboards/api').DashboardRefusal;
const makeDraft = async (f: Awaited<ReturnType<typeof fixture>>, definition: unknown, spaceId?: string) =>
    (
        await json<DashboardResponse>(
            f.alice('/dashboards', 'POST', { definition, ...(spaceId ? { spaceId } : {}) }),
            201,
        )
    ).dashboard.id;

it('publishes with failing checks that only mark, and refuses while a blocking one fails', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    for (const onFail of [undefined, 'mark']) {
        const id = await makeDraft(f, gated(f.dataset.id, onFail));
        await json(f.alice(`/dashboards/${id}/publish`, 'POST'));
    }
    // A draft saves whatever its checks say.
    const id = await makeDraft(f, gated(f.dataset.id));
    await json(f.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 1, definition: gated(f.dataset.id, 'block') }));
    const refused = await json<Refusal>(f.alice(`/dashboards/${id}/publish`, 'POST'), 409);
    expect(refused).toMatchObject({
        code: 'dashboards.checks_failing',
        error: 'These checks must pass first: Every payment has a kind.',
        params: { checks: 'Every payment has a kind' },
        // `sums_match` fails too, but only marks.
        checks: [{ name: 'every_kind', status: 'fail', rows: 6, unmatched: 1 }],
    });
    expect(refused.checks).toHaveLength(1);
    const now = await json<DashboardResponse>(f.alice(`/dashboards/${id}`));
    expect(now.dashboard).toMatchObject({ status: 'draft', version: 2 });
    const { versions } = await json<DashboardVersionsResponse>(f.alice(`/dashboards/${id}/versions`));
    expect(versions).toHaveLength(2);
    // Someone who can't see it learns nothing of its checks.
    expect((await json<Refusal>(f.bob(`/dashboards/${id}/publish`, 'POST'), 404)).checks).toBeUndefined();
});

it('counts a blocking check that can’t run as failing', async () => {
    const f = await fixture();
    const d = gated(f.dataset.id, 'block');
    Object.assign(d.sources, { payouts: { plugin: 'finance-sync', source: 'payouts' } });
    (d.checks[1]!.count as { source: string }).source = 'payouts';
    const id = await makeDraft(f, d);
    const refused = await json<Refusal>(f.alice(`/dashboards/${id}/publish`, 'POST'), 409);
    expect(refused.checks).toMatchObject([{ name: 'every_kind', status: 'unknown', reasonCode: 'source_unavailable' }]);
    expect(refused.checks![0]).not.toHaveProperty('unmatched');
});

it('runs blocking checks on the data as it is now, with the defaults, not what the person last chose', async () => {
    const f = await fixture();
    await f.seed([{ id: 'p1', amount: 10, kind: 'card', paid_on: `${YEAR}-01-10` }]);
    const d = gated(f.dataset.id, 'block');
    (d.parameters as unknown[]).push({
        name: 'kind',
        label: 'Kind',
        kind: 'choice',
        choices: [
            { value: 'card', label: 'Card' },
            { value: 'cash', label: 'Cash' },
        ],
        default: 'cash',
    });
    // Passes when there is a payment of the chosen kind: with "card", not with the default.
    d.checks[1]!.count = {
        source: 'payments',
        where: { field: 'kind', op: 'is', value: { $param: 'kind' } },
        expect: 'nonzero',
    };
    const id = await makeDraft(f, d);
    await json(f.alice(`/dashboards/${id}/state`, 'PUT', { params: { kind: 'card' } }));
    const run = await json<Run>(f.alice(`/dashboards/${id}/run`, 'POST', {}));
    expect(run.checks[1]).toMatchObject({ status: 'pass' });
    await json(f.alice(`/dashboards/${id}/publish`, 'POST'), 409);
    await f.seed([{ id: 'p2', amount: 5, kind: 'cash', paid_on: `${YEAR}-01-10` }]);
    await json(f.alice(`/dashboards/${id}/publish`, 'POST'));
});

it('refuses a save of a published dashboard whose blocking checks fail, leaving it as it was', async () => {
    const f = await fixture();
    await f.seed(PAYMENTS);
    const id = await makeDraft(f, gated(f.dataset.id), f.spaceId);
    await json(f.alice(`/dashboards/${id}/publish`, 'POST'));
    const before = await json<DashboardResponse>(f.alice(`/dashboards/${id}?form=edit`));
    const put = (definition: unknown, status: number, baseVersion = 2) =>
        json<Refusal>(f.alice(`/dashboards/${id}?form=edit`, 'PUT', { baseVersion, definition }), status);
    const refused = await put({ ...gated(f.dataset.id, 'block'), title: 'Changed' }, 409);
    expect(refused).toMatchObject({ code: 'dashboards.checks_failing', checks: [{ name: 'every_kind' }] });
    expect(await json(f.alice(`/dashboards/${id}?form=edit`))).toEqual(before);
    // A change whose own blocking checks pass is saved.
    const passing = gated(f.dataset.id, 'block');
    (passing.checks[1]!.count as { expect: unknown }).expect = { lte: 1 };
    await put(passing, 200);
});

it('publishes only the version its checks ran for', async () => {
    const f = await fixture();
    await f.seed([PAYMENTS[0]!]);
    const id = await makeDraft(f, gated(f.dataset.id, 'block'));
    const real = DashboardRuns.prototype.run;
    const during = vi.spyOn(DashboardRuns.prototype, 'run').mockImplementationOnce(async function (
        this: DashboardRuns,
        ...args
    ) {
        const answer = await real.apply(this, args);
        await json(
            f.alice(`/dashboards/${id}?form=edit`, 'PUT', {
                baseVersion: 1,
                definition: { ...gated(f.dataset.id, 'block'), title: 'Saved meanwhile' },
            }),
        );
        return answer;
    });
    cleanup.push(() => during.mockRestore());
    expect(await json<Refusal>(f.alice(`/dashboards/${id}/publish`, 'POST'), 409)).toMatchObject({
        code: 'dashboards.conflict',
        current: { status: 'draft', version: 2, title: 'Saved meanwhile' },
    });
});

it('sends clients from before onFail every check, and refuses the save that would remove it', async () => {
    const f = await fixture();
    const definition = gated(f.dataset.id, 'block');
    const id = await makeDraft(f, definition);
    const plain = await f.alice(`/dashboards/${id}`);
    const read = await json<DashboardResponse>(plain.clone());
    const checksOf = (d: unknown) => (d as { checks: Array<Record<string, unknown>> }).checks;
    // The check schema of an older client: strict, without the key.
    const older = z.union([compareCheck.omit({ onFail: true }), countCheck.omit({ onFail: true })]);
    expect(older.safeParse(definition.checks[1]).success).toBe(false);
    expect(checksOf(read.dashboard.definition).map((c) => older.safeParse(c).success)).toEqual([true, true]);
    const whole = await f.alice(`/dashboards/${id}?form=edit`);
    expect((await json<DashboardResponse>(whole.clone())).dashboard.definition).toMatchObject(definition);
    expect(whole.headers.get('etag')).not.toBe(plain.headers.get('etag'));
    const again = { 'If-None-Match': plain.headers.get('etag')! };
    expect((await f.alice(`/dashboards/${id}`, 'GET', undefined, again)).status).toBe(304);

    const body = { baseVersion: 1, definition: read.dashboard.definition };
    expect((await json<Refusal>(f.alice(`/dashboards/${id}`, 'PUT', body), 409)).code).toBe(
        'dashboards.reload_to_edit',
    );
    // An editor that was sent it may remove it; every other answer has the reader's form too.
    const stale = await json<{ current: DashboardResponse['dashboard'] }>(
        f.alice(`/dashboards/${id}?form=edit`, 'PUT', { ...body, baseVersion: 9 }),
        409,
    );
    expect(checksOf(stale.current.definition)[1]).toHaveProperty('onFail', 'block');
    const published = await json<DashboardResponse>(f.alice(`/dashboards/${id}/publish`, 'POST'));
    expect(checksOf(published.dashboard.definition)[1]).not.toHaveProperty('onFail');
    await json(f.alice(`/dashboards/${id}?form=edit`, 'PUT', { ...body, baseVersion: 2 }));
});

/** The runnable dashboard with a share check in place of `every_kind`. */
const sharing = (datasetId: string, share: Record<string, unknown>, onFail?: string) => {
    const d = gated(datasetId);
    d.checks[1] = {
        name: 'every_kind',
        label: 'Every payment has a kind',
        ...(onFail ? { onFail } : {}),
        share: { source: 'payments', where: { field: 'kind', op: 'is_empty' }, ...share },
    };
    return d;
};

it('works out a share of rows or of a sum, and blocks publishing on it', async () => {
    const f = await fixture();
    const id = await makeDraft(f, sharing(f.dataset.id, { of: { op: 'count' }, max: 0.1 }, 'block'));
    const refused = async () => (await json<Refusal>(f.alice(`/dashboards/${id}/publish`, 'POST'), 409)).checks;
    // Nothing to check isn't a pass.
    expect(await refused()).toMatchObject([{ status: 'unknown', reasonCode: 'nothing_to_check' }]);
    await f.seed(PAYMENTS);
    expect(await refused()).toMatchObject([{ status: 'fail', share: 1 / 6, max: 0.1, rows: 6, unmatched: 1 }]);
    const preview = async (share: Record<string, unknown>) => {
        const draft = await makeDraft(f, sharing(f.dataset.id, share));
        return (await json<Run>(f.alice(`/dashboards/${draft}/run`, 'POST', {}))).checks[1];
    };
    const sum = { of: { op: 'sum', field: 'amount' }, max: 0.1 };
    expect(await preview(sum)).toMatchObject({ status: 'pass', share: 4 / 49, whole: { value: 49 }, unmatched: 1 });
    const thisYear = { time: { field: 'paid_on' }, window: { between: [`${YEAR}-01-01`, `${YEAR}-12-31`] } };
    expect(await preview({ ...sum, ...thisYear })).toMatchObject({ status: 'fail', share: 4 / 39 });
    await f.seed([{ id: 'p7', amount: -4, kind: null, paid_on: `${YEAR}-01-14` }]);
    expect(await preview(sum)).toMatchObject({ status: 'unknown', reasonCode: 'mixed_signs' });
    const charges = { filter: { field: 'amount', op: 'gt', value: 0 } };
    expect(await preview({ ...sum, ...charges })).toMatchObject({ status: 'pass', share: 4 / 49 });
    // One amount no division shows beside another still stops a limit of none.
    const only = { filter: { field: 'id', op: 'starts_with', value: 'z' } };
    await f.seed([
        { id: 'z1', amount: 1e308, kind: 'card', paid_on: `${YEAR}-01-14` },
        { id: 'z2', amount: 1e-100, kind: null, paid_on: `${YEAR}-01-14` },
    ]);
    const strict = await makeDraft(f, sharing(f.dataset.id, { ...sum, ...only, max: 0 }, 'block'));
    await json(f.alice(`/dashboards/${strict}/publish`, 'POST'), 409);
    // A sum of text is refused once, at the field's place.
    const text = sharing(f.dataset.id, { of: { op: 'sum', field: 'kind' }, max: 0.1 });
    const checked = await json<DashboardValidation>(f.alice('/dashboards/validate', 'POST', { definition: text }));
    expect(checked.problems.map((p) => p.path)).toEqual(['$.checks[1].share.of.op']);
});

it('sends a share as a count to clients that don’t ask for the whole definition, and refuses their save', async () => {
    const f = await fixture();
    // Without `onFail`, so only the kind differs.
    const id = await makeDraft(f, sharing(f.dataset.id, { of: { op: 'count' }, max: 0.1 }));
    const read = await json<DashboardResponse>(f.alice(`/dashboards/${id}`));
    const { checks } = read.dashboard.definition as { checks: unknown[] };
    expect(countCheck.safeParse(checks[1]).data).toMatchObject({ name: 'every_kind', count: { source: 'payments' } });
    const body = { baseVersion: 1, definition: read.dashboard.definition };
    expect((await json<Refusal>(f.alice(`/dashboards/${id}`, 'PUT', body), 409)).code).toBe(
        'dashboards.reload_to_edit',
    );
    const whole = await json<DashboardResponse>(f.alice(`/dashboards/${id}?form=edit`));
    expect((whole.dashboard.definition as { checks: unknown[] }).checks[1]).toHaveProperty('share.max', 0.1);
    await json(
        f.alice(`/dashboards/${id}?form=edit`, 'PUT', { baseVersion: 1, definition: whole.dashboard.definition }),
    );
});

it('finds the newest date up to today, blocks publishing on it, and takes only a date field', async () => {
    const f = await fixture();
    const fresh = (field: string, unit: string) => {
        const d = gated(f.dataset.id);
        d.checks[1] = {
            name: 'every_kind',
            label: 'Payments are up to date',
            onFail: 'block',
            fresh: { source: 'payments', field, within: { count: 1, unit } },
        };
        return d;
    };
    // `paid_on` holds a date and time, `booked_on` a date.
    const settings = `/data/datasets/${f.dataset.id}/tables/payments/fields/booked_on`;
    await json(f.alice(settings, 'PUT', { schema: 1, baseVersion: 0, kind: 'date', settings: {} }));
    const publish = (id: string, status: number) =>
        json<Refusal>(f.alice(`/dashboards/${id}/publish`, 'POST'), status).then((answer) => answer.checks);
    const row = (id: string, day: string) => ({ id, amount: 1, kind: 'card', paid_on: day, booked_on: day });
    const ids = await Promise.all(['paid_on', 'booked_on'].map((field) => makeDraft(f, fresh(field, 'week'))));
    for (const id of ids) {
        expect(await publish(id, 409)).toMatchObject([{ status: 'unknown', reasonCode: 'no_dates' }]);
    }
    // A date far ahead doesn't make old data new.
    await f.seed([row('p1', '2020-01-10'), row('p2', '2999-01-10')]);
    const failing = { status: 'fail', rows: 1, unmatched: 1 };
    expect(await publish(ids[0]!, 409)).toMatchObject([{ ...failing, newest: '2020-01-10T00:00:00+00:00' }]);
    expect(await publish(ids[1]!, 409)).toMatchObject([{ ...failing, newest: '2020-01-10' }]);
    await f.seed([row('p3', new Date().toISOString().slice(0, 10))]);
    for (const id of ids) {
        await publish(id, 200);
    }
    for (const field of ['amount', 'nope']) {
        const checked = await json<DashboardValidation>(
            f.alice('/dashboards/validate', 'POST', { definition: fresh(field, 'day') }),
        );
        expect(checked.ok).toBe(false);
        expect(new Set(checked.problems.map((p) => p.path))).toEqual(new Set(['$.checks[1].fresh.field']));
    }
});

/** A dashboard of Alice's (an admin, so an editor) in the Space, published at version 2. */
async function shared(f: Awaited<ReturnType<typeof fixture>>, definition: unknown = definitionOf(f.dataset.id)) {
    const id = await makeDraft(f, definition, f.spaceId);
    await json(f.alice(`/dashboards/${id}/publish`, 'POST'));
    return id;
}
const codeOf = async (answer: Response | Promise<Response>, status: number) =>
    (await json<{ code: string }>(answer, status)).code;

it('counts nobody who has no dashboards at all', async () => {
    const f = await fixture();
    const id = await shared(f);
    const people = async () => (await json<{ people: number }>(f.alice(`/dashboards/${id}/audience`))).people;
    expect(await people()).toBe(2);
    await json(f.alice('/flags/dashboards/workspace', 'PUT', { enabled: false, roles: [], people: ['alice'] }));
    expect(await codeOf(f.bob(`/dashboards/${id}`), 404)).toBe('flags.unavailable');
    expect(await people()).toBe(1);
});

it('returns a published dashboard to its owner’s draft, keeping its history, state and checks', async () => {
    const f = await fixture();
    await f.seed([PAYMENTS[0]!]);
    const id = await shared(f, gated(f.dataset.id, 'block'));
    await json(f.bob(`/dashboards/${id}/state`, 'PUT', { params: { period: 'ytd' } }));
    const state = (await json<DashboardResponse>(f.bob(`/dashboards/${id}`))).state;
    const before = await json<DashboardResponse>(f.alice(`/dashboards/${id}`));
    expect(before.dashboard).toMatchObject({ canReturnToDraft: true, canUnshare: true });
    expect(await json(f.alice(`/dashboards/${id}/audience`))).toMatchObject({ people: 2 });

    const draft = await json<DashboardResponse>(f.alice(`/dashboards/${id}/draft`, 'POST', { baseVersion: 2 }));
    expect(draft.dashboard).toMatchObject({ status: 'draft', spaceId: f.spaceId, version: 3, canPublish: true });
    expect(draft.dashboard.canReturnToDraft).toBeUndefined();
    expect(draft.dashboard.definition).toEqual(before.dashboard.definition);
    expect(await json(f.alice(`/dashboards/${id}/audience`))).toEqual({ schema: 1, people: 1, withoutData: 0 });
    // Bob: as any dashboard he can't see, by its link and in the list.
    for (const [path, method, body] of [
        ['', 'GET'],
        ['/run', 'POST', {}],
        ['/versions', 'GET'],
        ['/audience', 'GET'],
        ['/draft', 'POST', { baseVersion: 3 }],
    ] as const) {
        expect(await codeOf(f.bob(`/dashboards/${id}${path}`, method, body), 404), path).toBe('dashboards.not_found');
    }
    expect((await json<DashboardListResponse>(f.bob('/dashboards'))).dashboards).toEqual([]);
    // A second click changes nothing.
    const again = await json<DashboardResponse>(f.alice(`/dashboards/${id}/draft`, 'POST', { baseVersion: 2 }));
    expect(again.dashboard.version).toBe(3);

    // Publishing it again runs its blocking checks, on the data as it is now.
    await f.seed([PAYMENTS[1]!, PAYMENTS[2]!, PAYMENTS[3]!].map((row) => ({ ...row, kind: null })));
    expect(await codeOf(f.alice(`/dashboards/${id}/publish`, 'POST'), 409)).toBe('dashboards.checks_failing');
    f.db.exec(`UPDATE dashboards SET definition = json_remove(definition, '$.checks[1].onFail')`);
    await json(f.alice(`/dashboards/${id}/publish`, 'POST'));
    expect((await json<DashboardResponse>(f.bob(`/dashboards/${id}`))).state).toEqual(state);
    const { versions } = await json<DashboardVersionsResponse>(f.alice(`/dashboards/${id}/versions`));
    expect(versions.map((v) => [v.version, v.event])).toEqual([
        [4, 'published'],
        [3, 'returned_to_draft'],
        [2, 'published'],
        [1, undefined],
    ]);
});

it('answers who may not see one that was unshared, returned to draft, deleted or never there with the same words', async () => {
    const f = await fixture();
    const answers: unknown[] = [];
    const asked = async (id: string) => {
        const answer = await f.bob(`/dashboards/${id}`);
        answers.push([answer.status, answer.headers.get('ETag'), await answer.json()]);
    };
    for (const [path, method] of [
        ['/unshare', 'POST'],
        ['/draft', 'POST'],
        ['', 'DELETE'],
    ] as const) {
        const id = await shared(f);
        expect((await json<DashboardResponse>(f.bob(`/dashboards/${id}`))).dashboard.version).toBe(2);
        expect((await f.alice(`/dashboards/${id}${path}`, method, { baseVersion: 2 })).status).toBe(200);
        await asked(id);
    }
    await asked('db_never');
    const error = 'This dashboard isn’t available. It may have been deleted, or it isn’t shared with you.';
    expect(answers).toEqual(Array(4).fill([404, null, { error, code: 'dashboards.not_found' }]));
});

it('unshares a dashboard into its owner’s own list, a draft or published as it was', async () => {
    const f = await fixture();
    const id = await shared(f);
    const own = await json<DashboardResponse>(f.alice(`/dashboards/${id}/unshare`, 'POST', { baseVersion: 2 }));
    expect(own.dashboard).toMatchObject({ status: 'published', spaceId: null, version: 3, canEdit: true });
    expect(own.dashboard).toMatchObject({ canReturnToDraft: true });
    expect(own.dashboard.canUnshare).toBeUndefined();
    expect(await codeOf(f.bob(`/dashboards/${id}`), 404)).toBe('dashboards.not_found');
    expect((await json<DashboardListResponse>(f.alice('/dashboards?space=none'))).dashboards).toHaveLength(1);
    const { versions } = await json<DashboardVersionsResponse>(f.alice(`/dashboards/${id}/versions`));
    expect(versions[0]).toMatchObject({ version: 3, event: 'unshared', savedBy: 'alice' });

    const draft = await makeDraft(f, definitionOf(f.dataset.id), f.spaceId);
    const moved = await json<DashboardResponse>(f.alice(`/dashboards/${draft}/unshare`, 'POST', { baseVersion: 1 }));
    expect(moved.dashboard).toMatchObject({ status: 'draft', spaceId: null, version: 2, canPublish: true });
});

it('moves only the version the person saw, and a save begun before a move never lands after it', async () => {
    const f = await fixture();
    const id = await shared(f);
    await f.workspace.spaceAccess.setRole(f.spaceId, 'alice', 'bob', 'editor');
    const definition = definitionOf(f.dataset.id, { title: 'Saved meanwhile' });
    await json(f.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 2, definition }));
    for (const move of ['draft', 'unshare']) {
        expect(await json(f.alice(`/dashboards/${id}/${move}`, 'POST', { baseVersion: 2 }), 409)).toMatchObject({
            code: 'dashboards.conflict',
            current: { version: 3, status: 'published' },
        });
        expect(await codeOf(f.alice(`/dashboards/${id}/${move}`, 'POST', {}), 400)).toBe('dashboards.bad_request');
    }
    await json(f.alice(`/dashboards/${id}/draft`, 'POST', { baseVersion: 3 }));
    expect(await codeOf(f.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 3, definition }), 409)).toBe(
        'dashboards.conflict',
    );
    expect(await codeOf(f.bob(`/dashboards/${id}`, 'PUT', { baseVersion: 3, definition }), 404)).toBe(
        'dashboards.not_found',
    );
});

it('lets only its owner do either, and an owner who no longer edits the Space only take back a draft', async () => {
    const f = await fixture();
    const id = await shared(f);
    expect(await codeOf(f.bob(`/dashboards/${id}/audience`), 403)).toBe('dashboards.forbidden');
    await f.workspace.spaceAccess.setRole(f.spaceId, 'alice', 'bob', 'editor');
    const bobs = await json<DashboardResponse>(f.bob(`/dashboards/${id}`));
    expect(bobs.dashboard.canEdit).toBe(true);
    expect(bobs.dashboard).not.toHaveProperty('canReturnToDraft');
    expect(bobs.dashboard).not.toHaveProperty('canUnshare');
    // An editor may ask who sees it: both of them. Bob can't read Alice's dataset, so he isn't told who else can.
    expect(await json(f.bob(`/dashboards/${id}/audience`))).toEqual({ schema: 1, people: 2, unknown: 'no_access' });
    expect(await json(f.alice(`/dashboards/${id}/audience`))).toEqual({ schema: 1, people: 2, withoutData: 1 });
    for (const move of ['draft', 'unshare']) {
        expect(await codeOf(f.bob(`/dashboards/${id}/${move}`, 'POST', { baseVersion: 2 }), 403)).toBe(
            'dashboards.forbidden',
        );
    }

    // Bob's own, published, then as a reader of the Space: the Space keeps it.
    f.db.prepare(`UPDATE dashboards SET ownerUserId='bob', createdFor='bob' WHERE id=?`).run(id);
    const tag = (await f.bob(`/dashboards/${id}`)).headers.get('etag')!;
    await f.workspace.spaceAccess.setRole(f.spaceId, 'alice', 'bob', 'member');
    // What he may do is in the validator: a kept copy never offers it still.
    expect((await f.bob(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': tag })).status).toBe(200);
    for (const move of ['draft', 'unshare']) {
        expect(await codeOf(f.bob(`/dashboards/${id}/${move}`, 'POST', { baseVersion: 2 }), 403)).toBe(
            'dashboards.forbidden',
        );
    }
    // His draft, which nobody else sees and he can't publish there, he may still take back.
    f.db.prepare(`UPDATE dashboards SET status='draft' WHERE id=?`).run(id);
    const back = await json<DashboardResponse>(f.bob(`/dashboards/${id}/unshare`, 'POST', { baseVersion: 2 }));
    expect(back.dashboard).toMatchObject({ spaceId: null, status: 'draft', canEdit: true });
});

it('shares an unshared dashboard to a Space again, keeping its versions, definition and everyone’s settings', async () => {
    const f = await fixture();
    const id = await shared(f);
    // He has the control while he can read the data its block shows.
    const reads = (spaceId: string | null) =>
        f.db.prepare('UPDATE data_datasets SET sharedSpaceId=? WHERE id=?').run(spaceId, f.dataset.id);
    reads(f.spaceId);
    await json(f.bob(`/dashboards/${id}/state`, 'PUT', { params: { measure: 'id' } }));
    reads(null);
    const own = await json<DashboardResponse>(f.alice(`/dashboards/${id}/unshare`, 'POST', { baseVersion: 2 }));
    expect(own.dashboard).toMatchObject({ canShare: true });
    const ask = `/dashboards/${id}/audience?space=${f.spaceId}`;
    expect(await json(f.alice(ask))).toEqual({ schema: 1, people: 2, withoutData: 1 });
    expect(await json(f.alice(`/dashboards/${id}/audience`))).toMatchObject({ people: 1 });
    expect(await codeOf(f.bob(ask), 404)).toBe('dashboards.not_found');

    const share = (baseVersion: number, spaceId = f.spaceId) =>
        f.alice(`/dashboards/${id}/share`, 'POST', { baseVersion, spaceId });
    expect(await json(share(2), 409)).toMatchObject({ code: 'dashboards.conflict', current: { version: 3 } });
    expect(await codeOf(f.alice(`/dashboards/${id}/share`, 'POST', { baseVersion: 3 }), 400)).toBe(
        'dashboards.bad_request',
    );
    const back = await json<DashboardResponse>(share(3));
    expect(back.dashboard).toMatchObject({ spaceId: f.spaceId, status: 'published', version: 4, canUnshare: true });
    expect(back.dashboard).not.toHaveProperty('canShare');
    expect(back.dashboard.definition).toEqual(own.dashboard.definition);
    reads(f.spaceId);
    const bobs = await json<DashboardResponse>(f.bob(`/dashboards/${id}`));
    expect(bobs.state?.params).toEqual({ measure: 'id' });
    // A second click changes nothing; another Space is refused, saying to unshare first.
    expect((await json<DashboardResponse>(share(3))).dashboard.version).toBe(4);
    const other = f.workspace.createSpace('Other', '').id;
    expect(await json(share(4, other), 409)).toMatchObject({
        code: 'dashboards.in_another_space',
        error: expect.stringContaining('Unshare it first'),
    });
    expect(await codeOf(f.alice(`/dashboards/${id}/audience?space=${other}`), 409)).toBe('dashboards.in_another_space');
    // Bob reads it; it isn't his to share.
    expect(await codeOf(f.bob(`/dashboards/${id}/share`, 'POST', { baseVersion: 4, spaceId: other }), 403)).toBe(
        'dashboards.forbidden',
    );
    const { versions } = await json<DashboardVersionsResponse>(f.alice(`/dashboards/${id}/versions`));
    expect(versions.map((v) => v.event)).toEqual(['shared', 'unshared', 'published', undefined]);
});

it('shares only to a Space the owner edits, and a draft stays theirs alone until they publish it', async () => {
    const f = await fixture();
    const id = await makeDraft(f, definitionOf(f.dataset.id));
    f.db.prepare(`UPDATE dashboards SET ownerUserId='bob' WHERE id=?`).run(id);
    const share = (spaceId: string) => f.bob(`/dashboards/${id}/share`, 'POST', { baseVersion: 1, spaceId });
    // One he only reads and one that isn't there answer alike, for the count too.
    for (const spaceId of [f.spaceId, 'no-such-space']) {
        const refused = await json(share(spaceId), 403);
        expect(refused).toMatchObject({ code: 'dashboards.forbidden' });
        expect(await json(f.bob(`/dashboards/${id}/audience?space=${spaceId}`), 403)).toEqual(refused);
    }
    await f.workspace.spaceAccess.setRole(f.spaceId, 'alice', 'bob', 'editor');
    expect(await json(f.bob(`/dashboards/${id}/audience?space=${f.spaceId}`))).toMatchObject({ people: 1 });
    // A draft may have problems (Bob can't read its dataset): publishing is what checks it.
    expect((await json<DashboardResponse>(share(f.spaceId))).dashboard).toMatchObject({
        spaceId: f.spaceId,
        status: 'draft',
        canPublish: true,
    });
    expect(await codeOf(f.alice(`/dashboards/${id}`), 404)).toBe('dashboards.not_found');
});

it('shares a published dashboard only while it is valid for its owner and its blocking checks pass', async () => {
    const f = await fixture();
    await f.seed([PAYMENTS[0]!]);
    const id = await makeDraft(f, gated(f.dataset.id, 'block'));
    await json(f.alice(`/dashboards/${id}/publish`, 'POST'));
    const share = (baseVersion: number) =>
        f.alice(`/dashboards/${id}/share`, 'POST', { baseVersion, spaceId: f.spaceId });
    await f.seed([PAYMENTS[1]!, PAYMENTS[2]!, PAYMENTS[3]!].map((row) => ({ ...row, kind: null })));
    const refused = await json<Refusal>(share(2), 409);
    expect(refused.code).toBe('dashboards.checks_failing');
    expect(refused.checks).toHaveLength(1);
    expect(await codeOf(f.bob(`/dashboards/${id}`), 404)).toBe('dashboards.not_found');
    f.db.exec(`UPDATE dashboards SET definition = json_remove(definition, '$.checks[1].onFail')`);

    // Not a source its owner can't read any more.
    f.db.exec(`UPDATE dashboards SET definition = json_set(definition, '$.sources.payments.dataset', 'gone')`);
    expect(await codeOf(share(2), 400)).toBe('dashboards.invalid');
    f.db
        .prepare(`UPDATE dashboards SET definition = json_set(definition, '$.sources.payments.dataset', ?)`)
        .run(f.dataset.id);
    await json(share(2));
    await json(f.bob(`/dashboards/${id}`));
});

it('refuses a share whose owner stopped editing the Space, or whose dashboard was saved, while its checks ran', async () => {
    const f = await fixture();
    await f.seed([PAYMENTS[0]!]);
    const id = await makeDraft(f, gated(f.dataset.id, 'block'));
    await json(f.alice(`/dashboards/${id}/publish`, 'POST'));
    const share = (baseVersion: number) =>
        f.alice(`/dashboards/${id}/share`, 'POST', { baseVersion, spaceId: f.spaceId });
    const real = DashboardRuns.prototype.run;
    const during = (work: () => Promise<unknown>) => {
        const spy = vi.spyOn(DashboardRuns.prototype, 'run').mockImplementationOnce(async function (
            this: DashboardRuns,
            ...args
        ) {
            const answer = await real.apply(this, args);
            await work();
            return answer;
        });
        cleanup.push(() => spy.mockRestore());
    };
    const edits = vi.spyOn(f.workspace.spaceAccess, 'canEdit');
    cleanup.push(() => edits.mockRestore());
    during(async () => edits.mockReturnValue(false));
    expect(await codeOf(share(2), 403)).toBe('dashboards.forbidden');
    edits.mockRestore();
    during(async () => {
        f.db.prepare('UPDATE dashboards SET version=3 WHERE id=?').run(id);
    });
    expect(await codeOf(share(2), 409)).toBe('dashboards.conflict');
    expect((await json<DashboardResponse>(f.alice(`/dashboards/${id}`))).dashboard.spaceId).toBeNull();
});

it('publishes only the version the person saw, before any check runs, and as saved when none is named', async () => {
    const f = await fixture();
    const id = await makeDraft(f, gated(f.dataset.id, 'block'), f.spaceId);
    await json(
        f.alice(`/dashboards/${id}?form=edit`, 'PUT', {
            baseVersion: 1,
            definition: { ...gated(f.dataset.id, 'block'), title: 'Changed' },
        }),
    );
    const ran = vi.spyOn(DashboardRuns.prototype, 'run');
    cleanup.push(() => ran.mockRestore());
    const publish = (body?: unknown) => f.alice(`/dashboards/${id}/publish`, 'POST', body);
    const behind = await json<{ current: DashboardResponse['dashboard'] }>(publish({ baseVersion: 1 }), 409);
    expect(behind).toMatchObject({
        code: 'dashboards.conflict',
        current: { version: 2, status: 'draft', title: 'Changed' },
    });
    // In the form this client reads.
    expect(JSON.stringify(behind.current.definition)).not.toContain('onFail');
    for (const wrong of [{ baseVersion: 0 }, { baseVersion: '2' }, { baseVersion: null }, '{"baseVersion": 2', ' \n']) {
        expect(await codeOf(publish(wrong), 400)).toBe('dashboards.bad_request');
    }
    expect(ran).not.toHaveBeenCalled();
    expect((await json<DashboardResponse>(f.alice(`/dashboards/${id}`))).dashboard.status).toBe('draft');

    await f.seed([PAYMENTS[0]!]);
    const published = await json<DashboardResponse>(publish({ baseVersion: 2 }));
    expect(published.dashboard).toMatchObject({ status: 'published', version: 3 });
    // A retry whose answer was lost: already published, as for the other moves.
    expect((await json<DashboardResponse>(publish({ baseVersion: 2 }))).dashboard.version).toBe(3);
    // Without a version: no body, an empty one, or one with something else in it.
    for (const body of [undefined, {}, { note: 'x' }]) {
        const draft = await makeDraft(f, definitionOf(f.dataset.id));
        const answer = await json<DashboardResponse>(f.alice(`/dashboards/${draft}/publish`, 'POST', body));
        expect(answer.dashboard).toMatchObject({ status: 'published', version: 2 });
    }
});

it('counts who would see a draft once published where it is, for the person who may publish it', async () => {
    const f = await fixture();
    const id = await makeDraft(f, definitionOf(f.dataset.id), f.spaceId);
    const ask = (query: string, dashboard = id) => `/dashboards/${dashboard}/audience${query}`;
    expect(await json(f.alice(ask('')))).toEqual({ schema: 1, people: 1, withoutData: 0 });
    expect(await json(f.alice(ask('?as=published')))).toEqual({ schema: 1, people: 2, withoutData: 1 });
    expect(await codeOf(f.bob(ask('?as=published')), 404)).toBe('dashboards.not_found');
    for (const query of [
        `?as=published&space=${f.spaceId}`,
        '?as=published&space=',
        '?as=published&space',
        '?as=draft',
        '?as=',
    ]) {
        expect(await codeOf(f.alice(ask(query)), 400), query).toBe('dashboards.bad_request');
    }
    // In no Space, publishing shows it to nobody else.
    const own = await makeDraft(f, definitionOf(f.dataset.id));
    expect(await json(f.alice(ask('?as=published', own)))).toEqual({ schema: 1, people: 1, withoutData: 0 });
    // Its owner, once they only read the Space, can't publish it there.
    f.db.prepare(`UPDATE dashboards SET ownerUserId='bob' WHERE id=?`).run(id);
    expect(await json(f.bob(ask('')))).toMatchObject({ people: 1 });
    expect(await codeOf(f.bob(ask('?as=published')), 403)).toBe('dashboards.forbidden');
    // Once published: the same as without it, and still not for someone who only reads it.
    const live = await shared(f);
    expect(await json(f.alice(ask('?as=published', live)))).toEqual(await json(f.alice(ask('', live))));
    expect(await codeOf(f.bob(ask('?as=published', live)), 403)).toBe('dashboards.forbidden');
});

it('says how many can’t read the data only to someone who can', async () => {
    const f = await fixture();
    await f.workspace.spaceAccess.setRole(f.spaceId, 'alice', 'bob', 'editor');
    f.workspace.recordUser({ id: 'carol', name: 'Carol', role: 'member' });
    // The blocks over Alice's dataset were removed and its source was left: Bob, who can't read it, may still
    // publish and share his dashboard, but isn't told how many others lack it, nor that none do.
    const id = await makeDraft(f, {
        schema: 1,
        title: 'Notes',
        sources: { payments: { dataset: f.dataset.id, table: 'payments' } },
        layout: { rows: [{ blocks: ['note'] }] },
        blocks: { note: { type: 'text', title: 'Note', markdown: 'Nothing here reads it.' } },
    });
    f.db.prepare(`UPDATE dashboards SET ownerUserId='bob' WHERE id=?`).run(id);
    const others = { schema: 1, people: 3, unknown: 'no_access' };
    const alone = { schema: 1, people: 1, withoutData: 0 };
    const ask = (query = '') => json(f.bob(`/dashboards/${id}/audience${query}`));
    expect(await ask()).toEqual(alone);
    await json(f.bob(`/dashboards/${id}/publish`, 'POST', { baseVersion: 1 }));
    expect(await ask(`?space=${f.spaceId}`)).toEqual(others);
    await json(f.bob(`/dashboards/${id}/share`, 'POST', { baseVersion: 2, spaceId: f.spaceId }));
    expect(await ask()).toEqual(others);
    await json(f.bob(`/dashboards/${id}/draft`, 'POST', { baseVersion: 3 }));
    expect(await ask()).toEqual(alone);
    expect(await ask('?as=published')).toEqual(others);
    // Alice reads it: she is told that Bob and Carol don't.
    f.db.prepare(`UPDATE dashboards SET ownerUserId='alice' WHERE id=?`).run(id);
    const alices = await json(f.alice(`/dashboards/${id}/audience?as=published`));
    expect(alices).toEqual({ schema: 1, people: 3, withoutData: 2 });
});

it('never says how many can’t read a socio’s shared area, whoever asks', async () => {
    const f = await fixture();
    const id = await shared(f);
    const ask = (query = '') => json(f.alice(`/dashboards/${id}/audience${query}`));
    expect(await ask()).toEqual({ schema: 1, people: 2, withoutData: 1 });
    const owner = `socio:${f.workspace.dots()[0]!.id}`;
    f.db.prepare('UPDATE data_datasets SET ownerUserId=? WHERE id=?').run(owner, f.dataset.id);
    // Alice reads it, as an admin (`no_access` otherwise), but nobody can look up who else used the socio.
    expect(await ask()).toEqual({ schema: 1, people: 2, unknown: 'shared_area' });
    // With nobody else to speak of, there is nothing to hold back.
    await json(f.alice(`/dashboards/${id}/draft`, 'POST', { baseVersion: 2 }));
    expect(await ask()).toEqual({ schema: 1, people: 1, withoutData: 0 });
});

/** Every definition stored of a dashboard: the current one, then its versions, newest first. */
const storedOf = (f: Awaited<ReturnType<typeof fixture>>, id: string) =>
    [
        ...f.db.prepare('SELECT definition FROM dashboards WHERE id=?').all(id),
        ...f.db.prepare('SELECT definition FROM dashboard_versions WHERE dashboardId=? ORDER BY version DESC').all(id),
    ].map((row) => JSON.parse(String(row.definition)) as unknown);

it('stores a definition exactly as sent, its $schema aside, so the release before can still save it', async () => {
    const f = await fixture();
    // Uses only what v0.78.0 has. Anything a save adds by itself fails here, whatever it is and however deep.
    const sent = runnable(f.dataset.id);
    const changed = { ...sent, title: 'Changed' };
    const id = await makeDraft(f, { $schema: SCHEMA_PATH, ...sent });
    await json(
        f.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 1, definition: { ...changed, $schema: SCHEMA_PATH } }),
    );
    await json(f.alice(`/dashboards/${id}/publish`, 'POST'));
    const last = await json<DashboardResponse>(
        f.alice(`/dashboards/${id}/share`, 'POST', { baseVersion: 3, spaceId: f.spaceId }),
    );
    expect(last.dashboard.definition).toEqual(changed);
    const stored = storedOf(f, id);
    expect(stored).toEqual([changed, changed, changed, changed, sent]);
    stored.forEach((definition) => V0_78_0.parse(definition));
    expect(V0_78_0.safeParse({ $schema: SCHEMA_PATH, ...sent }).success).toBe(false);
});

it('makes no version of a save that changes nothing but $schema', async () => {
    const f = await fixture();
    const definition = definitionOf(f.dataset.id);
    const id = await makeDraft(f, definition);
    const before = await json<DashboardResponse>(f.alice(`/dashboards/${id}`));
    for (const same of [definition, { $schema: SCHEMA_PATH, ...definition }]) {
        expect(await json(f.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 1, definition: same }))).toEqual(before);
    }
    expect((await json<DashboardVersionsResponse>(f.alice(`/dashboards/${id}/versions`))).versions).toHaveLength(1);
    // A real change still does, and an unchanged save of a version behind is still a conflict.
    await json(f.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 1, definition: { ...definition, title: 'New' } }));
    expect(await codeOf(f.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 1, definition }), 409)).toBe(
        'dashboards.conflict',
    );
});

it('leaves a stored $schema out of every answer, and drops it at the next save or publish', async () => {
    const f = await fixture();
    const definition = definitionOf(f.dataset.id);
    const id = await makeDraft(f, definition);
    const stamp = () =>
        f.db
            .prepare(`UPDATE dashboards SET definition=json_set(definition, '$."$schema"', ?) WHERE id=?`)
            .run(SCHEMA_PATH, id);
    const save = (baseVersion: number, title: string) =>
        f.alice(`/dashboards/${id}`, 'PUT', { baseVersion, definition: { ...definition, title } });
    stamp();
    expect((await json<DashboardResponse>(f.alice(`/dashboards/${id}`))).dashboard.definition).toEqual(definition);
    const behind = await json<{ current: DashboardResponse['dashboard'] }>(save(9, 'New'), 409);
    expect(behind.current.definition).toEqual(definition);
    // Unchanged: no version, but the line goes.
    expect((await json<DashboardResponse>(save(1, definition.title))).dashboard.version).toBe(1);
    expect(storedOf(f, id)).toEqual([definition, definition]);
    stamp();
    await json(save(1, 'New'));
    stamp();
    await json(f.alice(`/dashboards/${id}/publish`, 'POST'));
    const changed = { ...definition, title: 'New' };
    expect(storedOf(f, id)).toEqual([changed, changed, changed, definition]);
});

it('answers a save that changes nothing with a conflict when someone else saved meanwhile', async () => {
    const f = await fixture();
    const definition = definitionOf(f.dataset.id);
    /** Another save of version 1 lands just before this one's write, or just after it. */
    for (const when of ['before', 'after']) {
        const id = await makeDraft(f, definition);
        const save = (title: string) =>
            f.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 1, definition: { ...definition, title } });
        const real = SqliteDashboards.prototype.save;
        const during = vi.spyOn(SqliteDashboards.prototype, 'save').mockImplementationOnce(async function (
            this: SqliteDashboards,
            ...args
        ) {
            const mine = when === 'after' && (await real.apply(this, args));
            await json(save('Theirs'));
            return mine || real.apply(this, args);
        });
        const refused = await json<{ code: string; current: DashboardResponse['dashboard'] }>(
            save(definition.title),
            409,
        );
        during.mockRestore();
        expect(refused, when).toMatchObject({
            code: 'dashboards.conflict',
            current: { version: 2, title: 'Theirs' },
        });
    }
});

it('says nothing of metrics without their flag, and gives who has it the fields a save then takes', async () => {
    const path = '/dashboards/schema/1.json';
    const off = await fixture();
    const without = await off.alice(path);
    expect(without.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(await without.text()).not.toMatch(/metric|comparedBecause/i);
    const on = await fixture({ dashboards: true, metrics: true });
    const withMetrics = await on.alice(path);
    // Not kept past the flag, unlike the one everybody may have.
    expect(withMetrics.headers.get('cache-control')).toBe('private, no-cache');
    const schema = (await withMetrics.json()) as { properties: Record<string, unknown>; required: string[] };
    expect(schema.properties.metrics).toMatchObject({ description: expect.stringContaining('version') });
    expect(schema.required).not.toContain('metrics');
    // `repick` is a field of a save only there; everyone may say which dashboard a check is of.
    for (const [f, code] of [
        [off, 'dashboards.bad_request'],
        [on, 'dashboards.invalid'],
    ] as const) {
        const definition = definitionOf(f.dataset.id);
        const id = await makeDraft(f, definition);
        const body = { baseVersion: 1, definition, repick: ['net_sales'] };
        expect(await codeOf(f.alice(`/dashboards/${id}`, 'PUT', body), 400)).toBe(code);
        const check = await f.alice('/dashboards/validate', 'POST', { definition, dashboard: id });
        expect([check.status, await check.json()]).toEqual([200, { ok: true, problems: [] }]);
        if (f === on) {
            // The limit counts these checks like any other, and is answered as one.
            for (let i = 1; i < DASHBOARD_LIMITS.validationsPerMinute; i++) {
                await f.alice('/dashboards/validate', 'POST', { definition, dashboard: id });
            }
            const over = f.alice('/dashboards/validate', 'POST', { definition, dashboard: id });
            expect(await codeOf(over, 429)).toBe('dataspace.query_rate_limited');
        }
    }
});

it('says to who edits a dashboard that a check may be of it, and finds nothing then that a save would take', async () => {
    const f = await fixture();
    const share = { source: 'payments', where: { field: 'kind', op: 'is_empty' }, of: { op: 'count' }, max: 0.5 };
    const range = { name: 'range', label: 'Dates', kind: 'window', default: 'this_month', remember: 'url' };
    const dated = definitionOf(f.dataset.id);
    (dated.parameters as unknown[]).push(range);
    Object.assign(dated.blocks.by_kind, { unverifiedWhen: ['named'] });
    Object.assign(dated.blocks.by_kind.query, { time: { field: 'paid_on' }, window: { $param: 'range' } });
    const checked = (more: object = {}) => ({
        ...dated,
        checks: [{ name: 'named', label: 'Payments have a kind', share: { ...share, ...more } }],
    });
    const old = checked();
    const id = await makeDraft(f, checked({ time: { field: 'paid_on' }, window: { $param: 'range' } }));
    // Saved before a save asked for dates.
    f.db.prepare('UPDATE dashboards SET definition = ? WHERE id = ?').run(JSON.stringify(old), id);
    const read = await f.alice(`/dashboards/${id}?form=edit`);
    const { dashboard } = await json<DashboardResponse>(read);
    expect(dashboard).toMatchObject({ checkedAsSaved: true, definition: old });
    const reader = await f.alice(`/dashboards/${id}`);
    expect((await json<DashboardResponse>(reader)).dashboard).not.toHaveProperty('checkedAsSaved');
    // A copy an older server gave, which doesn't say so, isn't this one.
    expect(read.headers.get('etag')).not.toBe(reader.headers.get('etag'));

    const check = (body: object) => json<DashboardValidation>(f.alice('/dashboards/validate', 'POST', body));
    expect(await check({ definition: old, dashboard: id })).toEqual({ ok: true, problems: [] });
    const body = { baseVersion: 1, definition: old };
    await json(f.alice(`/dashboards/${id}?form=edit`, 'PUT', body));
    // As a new one it is asked, by a check and by a save alike.
    const asked = [{ path: '$.checks[0].share', code: 'check_dates', params: { check: 'named', block: 'by_kind' } }];
    expect((await check({ definition: old })).problems).toMatchObject(asked);
    const refused = await json<{ problems: unknown[] }>(f.alice('/dashboards', 'POST', { definition: old }), 400);
    expect(refused.problems).toMatchObject(asked);
});

it('answers what loses its figures without a dataset, to who can delete it', async () => {
    const f = await fixture({ dashboards: true, metrics: true });
    const orders = {
        schema: 1,
        metric: 'orders',
        label: 'Orders',
        meaning: 'Orders paid.',
        kind: 'flow',
        source: { dataset: f.dataset.id, table: 'payments' },
        time: { field: 'paid_on' },
        measures: [{ name: 'n', op: 'count' }],
        value: 'n',
    };
    await json(f.alice('/metrics', 'POST', { definition: orders }), 201);
    const id = await makeDraft(f, definitionOf(f.dataset.id));
    expect(await json(f.alice(`/dashboards/over/${f.dataset.id}`))).toEqual({
        schema: 1,
        dashboards: [{ id, title: 'Payments', status: 'draft', spaceId: null }],
        metrics: [{ metric: 'orders', label: 'Orders' }],
    });
    const refused = async (dataset: string) => json(f.bob(`/dashboards/over/${dataset}`), 404);
    expect(await refused(f.dataset.id)).toEqual(await refused('none'));
});

it('answers a dashboard anew when a metric it names changes, though the dashboard didn’t', async () => {
    const f = await fixture({ dashboards: true, metrics: true });
    const orders = {
        schema: 1,
        metric: 'orders',
        label: 'Orders',
        meaning: 'Orders paid.',
        kind: 'flow',
        source: { dataset: f.dataset.id, table: 'payments' },
        time: { field: 'paid_on' },
        measures: [{ name: 'n', op: 'count' }],
        value: 'n',
    };
    await json(f.alice('/metrics', 'POST', { definition: orders }), 201);
    const id = await makeDraft(f, {
        schema: 1,
        title: 'Orders',
        sources: {},
        metrics: { orders: { version: 1 } },
        layout: { rows: [{ blocks: ['orders'] }] },
        blocks: {
            orders: {
                type: 'tiles',
                title: 'Orders',
                query: { metric: 'orders', window: 'this_month' },
                tiles: [{ measure: 'orders' }],
            },
        },
    });
    const read = async (form = '', tag?: string) => {
        const answer = await f.alice(`/dashboards/${id}${form}`, 'GET', undefined, tag ? { 'If-None-Match': tag } : {});
        return { status: answer.status, tag: answer.headers.get('etag')!, text: await answer.text() };
    };
    const [plain, whole] = [await read(), await read('?form=edit')];
    expect(plain.tag).not.toBe(whole.tag);
    expect(plain.text).toContain('orders:figure');
    expect(whole.text).toContain('"query":{"metric":"orders"');
    expect((await read('', plain.tag)).status).toBe(304);
    expect((await read('?form=edit', whole.tag)).status).toBe(304);
    await json(f.alice('/metrics/orders/discard', 'POST', { version: 1, baseRevision: 1 }));
    for (const [form, tag] of [
        ['', plain.tag],
        ['?form=edit', whole.tag],
    ] as const) {
        const after = await read(form, tag);
        expect([after.status, after.text]).toEqual([200, expect.stringContaining('"gone":true')]);
    }
});

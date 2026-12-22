/**
 * Dashboards end to end (CB-452, flag `dashboards`): made the way the
 * JSON editor makes them (validate, then save), run as each viewer, with
 * parameters, a row's detail, shared in a Space, saved by version, and
 * refreshed by ETag. All through the app's HTTP surface.
 */
import { afterEach, expect, it } from 'vitest';

import type {
    DashboardDetailResponse,
    DashboardListResponse,
    DashboardResponse,
    DashboardRunResponse,
    DashboardValidation,
    DashboardVersionsResponse,
} from '@socio/shared/dashboards/api';

import { BOTH_FLAGS, json, makeWorld, type World } from './helpers/dv-e2e.js';

const worlds: World[] = [];
afterEach(async () => {
    for (const w of worlds.splice(0).reverse()) {
        await w.dispose();
    }
});

const PAYMENTS = [
    { id: 'p1', amount: 10, qty: 1, kind: 'card' },
    { id: 'p2', amount: 20, qty: 2, kind: 'card' },
    { id: 'p3', amount: 5, qty: 1, kind: 'cash' },
    { id: 'p4', amount: 7, qty: 3, kind: 'card' },
    { id: 'p5', amount: 4, qty: 1, kind: null },
];

async function paymentsWorld(flags: Record<string, boolean> = BOTH_FLAGS) {
    const w = await makeWorld({ flags });
    worlds.push(w);
    await w.table(
        'payments',
        [
            { name: 'id', type: 'TEXT', primaryKey: true },
            { name: 'amount', type: 'REAL' },
            { name: 'qty', type: 'REAL' },
            { name: 'kind', type: 'TEXT' },
        ],
        PAYMENTS,
    );
    return { w, dataset: await w.dataset() };
}

/** The definition a person pastes into the JSON editor: tiles with a parameter, and a table with a detail. */
const definitionOf = (dataset: string, title = 'Payments') => ({
    schema: 1,
    title,
    sources: { payments: { dataset, table: 'payments' } },
    parameters: [
        {
            name: 'measure',
            label: 'Measure',
            kind: 'choice',
            choices: [
                { value: 'amount', label: 'Amount' },
                { value: 'qty', label: 'Quantity' },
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
                        op: 'sum',
                        field: { $switch: 'measure', cases: { amount: 'amount', qty: 'qty' } },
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
});

const rowsOf = (answer: DashboardRunResponse['blocks'][string] | undefined) =>
    answer?.status === 'ok' ? answer.result.rows.map((r) => r.values) : answer;

it('validates as the editor does, saves, runs with a parameter, and opens a row’s detail', async () => {
    const { w, dataset } = await paymentsWorld();
    const draft = definitionOf(dataset.id);

    // The editor checks while typing: a mistake answers its path, and nothing is saved.
    const broken = structuredClone(draft);
    broken.blocks.by_kind.query.groupBy = [{ field: 'nope' }];
    const checked = await json<DashboardValidation>(w.alice('/dashboards/validate', 'POST', { definition: broken }));
    expect(checked.ok).toBe(false);
    expect(checked.problems.map((p) => p.path)).toContain('$.blocks.by_kind.query.groupBy[0].field');
    expect((await json<DashboardListResponse>(w.alice('/dashboards'))).dashboards).toEqual([]);
    expect((await json<DashboardValidation>(w.alice('/dashboards/validate', 'POST', { definition: draft }))).ok).toBe(
        true,
    );

    const made = await json<DashboardResponse>(w.alice('/dashboards', 'POST', { definition: draft }), 201);
    const id = made.dashboard.id;
    expect(made.dashboard).toMatchObject({ status: 'draft', version: 1, ownerUserId: 'alice', canEdit: true });

    const run = await json<DashboardRunResponse>(w.alice(`/dashboards/${id}/run`, 'POST', {}));
    expect(run.params).toEqual({ measure: 'amount' });
    expect(rowsOf(run.blocks.kpis)).toEqual([{ total: 46 }]);
    expect(rowsOf(run.blocks.by_kind)).toEqual(
        expect.arrayContaining([
            { kind: 'card', total: 37 },
            { kind: 'cash', total: 5 },
            { kind: null, total: 4 },
        ]),
    );
    // The parameter changes the figure: from the request, then remembered for the person.
    const counted = await json<DashboardRunResponse>(
        w.alice(`/dashboards/${id}/run`, 'POST', { params: { measure: 'qty' } }),
    );
    expect(rowsOf(counted.blocks.kpis)).toEqual([{ total: 8 }]);
    await json(w.alice(`/dashboards/${id}/state`, 'PUT', { params: { measure: 'qty' } }));
    expect((await json<DashboardRunResponse>(w.alice(`/dashboards/${id}/run`, 'POST', {}))).params).toEqual({
        measure: 'qty',
    });
    // A value the parameter doesn't take keeps the last one saved, and a run with it falls back to the saved one, never run with it.
    const kept = await json<{ params: Record<string, string> }>(
        w.alice(`/dashboards/${id}/state`, 'PUT', { params: { measure: 'nope' } }),
    );
    expect(kept.params).toEqual({ measure: 'qty' });
    const state = await json<DashboardResponse>(w.alice(`/dashboards/${id}`));
    expect(state.state).toMatchObject({ params: { measure: 'qty' } });
    const fallback = await json<DashboardRunResponse>(
        w.alice(`/dashboards/${id}/run`, 'POST', { params: { measure: 'nope' } }),
    );
    expect(fallback.params).toEqual({ measure: 'qty' });
    expect(rowsOf(fallback.blocks.kpis)).toEqual([{ total: 8 }]);

    // A row's detail: the detail query narrowed to that row.
    const detail = await json<DashboardDetailResponse>(
        w.alice(`/dashboards/${id}/detail`, 'POST', { block: 'by_kind', row: '["card"]' }),
    );
    const detailRows = detail.answer.status === 'ok' ? detail.answer.result.rows.map((r) => r.values) : detail.answer;
    expect(detailRows).toEqual(
        expect.arrayContaining([
            { id: 'p1', total: 10 },
            { id: 'p2', total: 20 },
            { id: 'p4', total: 7 },
        ]),
    );
    expect((detailRows as unknown[]).length).toBe(3);
    expect(
        (
            await json<{ code: string }>(
                w.alice(`/dashboards/${id}/detail`, 'POST', { block: 'by_kind', row: '["gold"]' }),
                404,
            )
        ).code,
    ).toBe('dashboards.row_not_found');
});

it('shares a published dashboard in a Space: readers run it as themselves, and never see data they can’t read', async () => {
    const { w, dataset } = await paymentsWorld();
    const made = await json<DashboardResponse>(
        w.alice('/dashboards', 'POST', { spaceId: w.spaceId, definition: definitionOf(dataset.id) }),
        201,
    );
    const id = made.dashboard.id;
    // A draft in a Space is its maker's alone.
    expect((await w.bob(`/dashboards/${id}`)).status).toBe(404);
    expect((await json<DashboardListResponse>(w.bob(`/dashboards?space=${w.spaceId}`))).dashboards).toEqual([]);
    await json(w.alice(`/dashboards/${id}/publish`, 'POST'));

    const bobs = await json<DashboardResponse>(w.bob(`/dashboards/${id}`));
    expect(bobs.dashboard).toMatchObject({
        status: 'published',
        spaceId: w.spaceId,
        canEdit: false,
        canPublish: false,
    });
    expect(
        (await json<DashboardListResponse>(w.bob(`/dashboards?space=${w.spaceId}`))).dashboards.map((d) => d.id),
    ).toEqual([id]);
    expect(
        (
            await json<{ code: string }>(
                w.bob(`/dashboards/${id}`, 'PUT', { baseVersion: 1, definition: definitionOf(dataset.id) }),
                403,
            )
        ).code,
    ).toBe('dashboards.forbidden');
    expect((await json<{ code: string }>(w.bob(`/dashboards/${id}`, 'DELETE'), 403)).code).toBe('dashboards.forbidden');

    // Seeing the dashboard doesn't grant its data: Alice's scratch dataset isn't shared yet.
    const blind = await json<DashboardRunResponse>(w.bob(`/dashboards/${id}/run`, 'POST', {}));
    expect(blind.blocks.kpis).toEqual({ status: 'no_access', source: 'payments' });
    expect(blind.blocks.by_kind).toEqual({ status: 'no_access', source: 'payments' });
    const blindDetail = await json<DashboardDetailResponse>(
        w.bob(`/dashboards/${id}/detail`, 'POST', { block: 'by_kind', row: '["card"]' }),
    );
    expect(blindDetail.answer).toEqual({ status: 'no_access', source: 'payments' });
    // Once the dataset is shared with the Space, Bob's own run reads it.
    await w.share(dataset.id);
    const sighted = await json<DashboardRunResponse>(w.bob(`/dashboards/${id}/run`, 'POST', {}));
    expect(rowsOf(sighted.blocks.kpis)).toEqual([{ total: 46 }]);
    // His parameters are his: Alice's run is unchanged by them.
    await json(w.bob(`/dashboards/${id}/state`, 'PUT', { params: { measure: 'qty' } }));
    expect((await json<DashboardRunResponse>(w.bob(`/dashboards/${id}/run`, 'POST', {}))).params).toEqual({
        measure: 'qty',
    });
    expect((await json<DashboardRunResponse>(w.alice(`/dashboards/${id}/run`, 'POST', {}))).params).toEqual({
        measure: 'amount',
    });
    // Un-sharing takes the data away again, whatever the dashboard says.
    await w.share(dataset.id, null);
    expect((await json<DashboardRunResponse>(w.bob(`/dashboards/${id}/run`, 'POST', {}))).blocks.kpis).toEqual({
        status: 'no_access',
        source: 'payments',
    });
});

it('saves by version, answers a stale save with the current one, and refreshes by ETag', async () => {
    const { w, dataset } = await paymentsWorld();
    const id = (
        await json<DashboardResponse>(w.alice('/dashboards', 'POST', { definition: definitionOf(dataset.id) }), 201)
    ).dashboard.id;

    const first = await w.alice(`/dashboards/${id}`);
    const etag = first.headers.get('etag')!;
    expect(etag).toMatch(/^W\/".+"$/);
    expect((await w.alice(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': etag })).status).toBe(304);

    const saved = await json<DashboardResponse>(
        w.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 1, definition: definitionOf(dataset.id, 'Payments, v2') }),
    );
    expect(saved.dashboard).toMatchObject({ version: 2, title: 'Payments, v2' });
    // The saved version changes the tag, so the page refreshes.
    const changed = await w.alice(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': etag });
    expect(changed.status).toBe(200);
    const next = changed.headers.get('etag')!;
    expect(next).not.toBe(etag);
    expect((await w.alice(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': next })).status).toBe(304);

    // A save from version 1 is a conflict that carries the current dashboard; nothing is merged.
    const stale = await json<{ code: string; current: DashboardResponse['dashboard'] }>(
        w.alice(`/dashboards/${id}`, 'PUT', { baseVersion: 1, definition: definitionOf(dataset.id, 'Mine') }),
        409,
    );
    expect(stale).toMatchObject({ code: 'dashboards.conflict', current: { version: 2, title: 'Payments, v2' } });
    const versions = await json<DashboardVersionsResponse>(w.alice(`/dashboards/${id}/versions`));
    expect(versions.versions.map((v) => [v.version, v.title])).toEqual([
        [2, 'Payments, v2'],
        [1, 'Payments'],
    ]);
    // Her own state changes the tag too, without a new version.
    await json(w.alice(`/dashboards/${id}/state`, 'PUT', { params: { measure: 'qty' } }));
    const afterState = await w.alice(`/dashboards/${id}`, 'GET', undefined, { 'If-None-Match': next });
    expect(afterState.status).toBe(200);
    expect(afterState.headers.get('etag')).not.toBe(next);
    expect((await json<DashboardResponse>(afterState)).dashboard.version).toBe(2);
});

it('answers 404 for dashboards while the flag is off, and for views while theirs is off', async () => {
    const off = await paymentsWorld({ 'dataset-views': true, dashboards: false });
    for (const [path, method, body] of [
        ['/dashboards', 'GET'],
        ['/dashboards', 'POST', { definition: {} }],
        ['/dashboards/validate', 'POST', { definition: {} }],
        ['/dashboards/db_x', 'GET'],
        ['/dashboards/db_x/run', 'POST', {}],
        ['/dashboards/db_x/detail', 'POST', { block: 'b', row: '[]' }],
        ['/dashboards/plugins/any/query', 'POST', { kind: 'spec' }],
    ] as const) {
        const answer = await off.w.alice(path, method, body);
        expect(answer.status, `${method} ${path}`).toBe(404);
    }
    // The datasets' own routes, and views, are untouched by the dashboards flag.
    expect((await off.w.alice(`/data/datasets/${off.dataset.id}`)).status).toBe(200);

    const none = await paymentsWorld({ 'dataset-views': false, dashboards: false });
    expect((await none.w.alice('/dashboards')).status).toBe(404);
    expect((await none.w.alice(`/data/datasets/${none.dataset.id}/tables/payments/views`)).status).toBe(404);
});

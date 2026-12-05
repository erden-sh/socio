/**
 * Dashboards (CB-452, build step 12b): `/api/dashboards` behind the
 * `dashboards` flag. Personal and Space dashboards, drafts and
 * publishing, saves by version with `409 dashboards.conflict`, the
 * history, each person's state, the ETag refresh, and every save checked
 * against the sources' live fields as the person saving.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { schemaDrift } from '@socio/data/drift';
import type {
    DashboardListResponse,
    DashboardResponse,
    DashboardState,
    DashboardValidation,
    DashboardVersionsResponse,
} from '@socio/shared/dashboards/api';
import type { DatasetView } from '@socio/shared/data-types';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';
import { dashboardTables } from '../src/server/dashboards/infra/sqlite/schema.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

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
    const token = platform.data.tokens.forCommand('alice', dot.id, 60_000, 'person').token;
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
            ],
        }),
    });
    expect(made.status).toBe(200);
    const alice = await as('alice');
    const datasets = (await (await alice('/data/datasets')).json()) as DatasetView[];
    const dataset = datasets.find((d) => d.kind === 'scratch')!;
    return { alice, bob: await as('bob'), dataset, spaceId: dot.spaceId!, db: workspace.db };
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
    const f = await fixture({});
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
    expect(published.dashboard).toMatchObject({ status: 'published', version: 1, canPublish: false });
    expect((await f.bob(`/dashboards/${id}`)).status).toBe(404);
    expect(await json(f.alice(`/dashboards/${id}`, 'DELETE'))).toEqual({ ok: true });
    expect((await f.alice(`/dashboards/${id}`)).status).toBe(404);
    expect((await json<DashboardListResponse>(f.alice('/dashboards'))).dashboards).toEqual([]);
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
    expect(bobs.problems).toEqual([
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
        { path: '$.blocks.by_kind.query.windows[1]', message: 'This window is listed twice.' },
    ]);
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

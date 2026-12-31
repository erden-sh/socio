/**
 * `/api/metrics` behind the `metrics` flag: the life of a metric over HTTP,
 * the list with its filters and pages, what each person's answers leave out,
 * and the refusals' shapes.
 */
import { afterEach, expect, it, vi } from 'vitest';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { readApiErrorBody } from '@socio/shared/api-error';
import type { DashboardResponse, DashboardReview } from '@socio/shared/dashboards/api';
import { DASHBOARD_LIMITS } from '@socio/shared/dashboards/definition';
import { addMetricBlock, type WrittenDashboard } from '@socio/shared/dashboards/metric-block';
import {
    METRIC_API_LIMITS,
    type MetricChoicesResponse,
    type MetricDashboardsResponse,
    type MetricGone,
    type MetricListResponse,
    type MetricResponse,
} from '@socio/shared/metrics/api';
import type { ComparePartsResponse } from '@socio/shared/metrics/compare-parts';
import { SERVICE_SCOPES } from '@socio/shared/service-accounts';

import { Dashboards } from '../src/server/dashboards/service.js';
import { Metrics } from '../src/server/metrics/service.js';

import { json, makeWorld } from './helpers/dv-e2e.js';
import {
    flowMetric as flow,
    METRIC_COLUMNS,
    ratioMetric as rate,
    refundsMetric as refunds,
} from './helpers/metrics-world.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

/** What a column of payments holds: dollars, in cents. */
const declareAmounts = async (w: Awaited<ReturnType<typeof makeWorld>>, dataset: string) => {
    const declared = await w.platform.data.saveFieldSetting('alice', dataset, 'payments', 'amount_cents', {
        schema: 1,
        kind: 'currency',
        settings: { currency: 'USD', minorUnits: true },
        baseVersion: 0,
    });
    expect(declared.ok).toBe(true);
};

async function world(flags: boolean | Record<string, boolean> = true) {
    const w = await makeWorld({ flags: typeof flags === 'boolean' ? { metrics: flags } : flags });
    cleanup.push(w.dispose);
    await w.table('payments', METRIC_COLUMNS as Parameters<typeof w.table>[1]);
    const { id } = await w.dataset();
    await w.share(id);
    await declareAmounts(w, id);
    const make = async (definition: unknown, by = w.alice) =>
        (await json<MetricResponse>(by('/metrics', 'POST', { definition }), 201)).metric;
    const publish = async (definition: { metric: string }) => {
        await make(definition);
        await json(w.alice(`/metrics/${definition.metric}/publish`, 'POST', { version: 1, baseRevision: 1 }));
    };
    const list = async (query = '', as = w.alice) => {
        const { metrics, next } = await json<MetricListResponse>(as(`/metrics${query}`));
        return { names: metrics.map((m) => m.metric), next, metrics };
    };
    return { ...w, id, make, publish, list };
}
const code = async (response: Response | Promise<Response>, status: number) =>
    (await json<{ code: string }>(response, status)).code;

/** Every route with a request it takes, over a metric of Alice's (`gross_sales`, published, with a draft version 2). */
const everyRoute = (id: string) => {
    const at = '/metrics/gross_sales';
    const definition = flow(id);
    return [
        ['/metrics', 'GET'],
        ['/metrics', 'POST', { definition }],
        ['/metrics/validate', 'POST', { definition }],
        ['/metrics/try', 'POST', { definition }],
        [at, 'GET'],
        [`${at}/choices`, 'GET'],
        [`${at}/dashboards`, 'GET'],
        [`${at}/query`, 'POST', {}],
        [at, 'PUT', { version: 1, baseRevision: 3, definition }],
        [`${at}/publish`, 'POST', { version: 2, baseRevision: 3 }],
        [`${at}/discard`, 'POST', { version: 2, baseRevision: 3 }],
        [`${at}/archive`, 'POST', { baseRevision: 3 }],
        [`${at}/restore`, 'POST', { baseRevision: 3 }],
        [`${at}/draft/compare`, 'POST'],
        [`${at}/versions/compare`, 'POST', { from: 1, to: 2 }],
        [`/dashboards${at}/explain`, 'POST', { version: 1 }],
        [`/dashboards${at}/explain/rows`, 'POST', { version: 1 }],
        [`/dashboards${at}/explain/query`, 'POST', { version: 1 }],
        [`${at}/newer-parts`, 'PUT', { keep: {} }],
        [`${at}/newer-parts/compare`, 'POST'],
        [`${at}/newer-parts/publish`, 'POST', { of: 'x', take: { refunds: 2 } }],
        [`${at}/take-over`, 'POST'],
        ['/metrics/data-gone', 'GET'],
        [`${at}/remove`, 'POST', { baseRevision: 3 }],
    ] as const;
};
const withDraft = async (metrics = true) => {
    const w = await world(metrics);
    if (metrics) {
        await w.publish(flow(w.id));
        const next = { ...flow(w.id), exclude: [] };
        await json(w.alice('/metrics/gross_sales', 'PUT', { version: 1, baseRevision: 2, definition: next }));
    }
    return w;
};
type Call = Awaited<ReturnType<typeof world>>['alice'];
const answers = async (call: Call, id: string) => {
    const seen: Record<string, string> = {};
    for (const [path, method, body] of everyRoute(id)) {
        const response = await call(path, method, body);
        const { code = 'ok' } = (await response.json()) as { code?: string };
        seen[`${method} ${path}`] = `${response.status} ${code}`;
    }
    return seen;
};
const all = (answer: string) =>
    Object.fromEntries(everyRoute('').map(([path, method]) => [`${method} ${path}`, answer]));

it('shows a metric through a dashboard only to who has dashboards', async () => {
    for (const dashboards of [true, false]) {
        const w = await world({ metrics: true, dashboards });
        await w.publish(flow(w.id));
        const { definition } = (await json<MetricResponse>(w.alice('/metrics/gross_sales'))).metric;
        expect(definition).toMatchObject({ metric: 'gross_sales' });
        const { id: versionId } = w.db.prepare('SELECT id FROM metric_versions').get() as { id: string };
        w.db
            .exec(`INSERT INTO dashboards (id, ownerUserId, spaceId, title, definition, version, status, createdAt, updatedAt, updatedBy)
            VALUES ('d1', 'alice', '${w.spaceId}', 'Sales', '{"metrics":{"gross_sales":{"version":1}}}', 1, 'published', 1, 1, 'alice')`);
        w.db
            .prepare('INSERT INTO dashboard_metrics (dashboardId, metric, version, versionId) VALUES (?, ?, 1, ?)')
            .run('d1', 'gross_sales', versionId);
        await w.platform.data.updateDataset('alice', w.id, { sharedSpaceId: null });
        const bobs = await w.bob('/metrics/gross_sales');
        expect([dashboards, bobs.status]).toEqual([dashboards, dashboards ? 200 : 404]);
        const said = await bobs.json();
        expect(said).toEqual(
            dashboards
                ? {
                      schema: 1,
                      outline: {
                          ...{ metric: 'gross_sales', version: 1, ownerUserId: 'alice' },
                          ...{ label: 'Gross sales', meaning: 'Payments received.' },
                      },
                  }
                : expect.objectContaining({ code: 'metrics.not_found' }),
        );
    }
});

it('answers as absent on every route while the metrics flag is off', async () => {
    const w = await withDraft(false);
    expect(await answers(w.alice, w.id)).toEqual(all('404 flags.unavailable'));
});

const calls =
    (w: Awaited<ReturnType<typeof world>>, headers: Record<string, string>, origin = ''): Call =>
    async (path, method, body) =>
        w.app.request(`${origin}/api${path}`, {
            method,
            headers: { ...headers, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });

it('takes no one but a signed-in person: not a visitor, nor a socio’s data token', async () => {
    const w = await withDraft();
    expect(await answers(calls(w, {}), w.id)).toEqual(all('401 sign_in'));
    // Alice's own socio's token, good for the data API, is nobody here.
    const { token } = await w.platform.data.tokens.forCommand('alice', w.dot.id, 60_000, 'person');
    const bearer = calls(w, { Authorization: `Bearer ${token}` });
    expect((await bearer('/data/datasets', 'GET')).status).toBe(200);
    expect(await answers(bearer, w.id)).toEqual(all('401 sign_in'));
    // From a socio's computer, nothing but the data API is even there.
    const computer = calls(w, { Authorization: `Bearer ${token}` }, 'http://company-brain-app:4310');
    expect((await computer('/data/datasets', 'GET')).status).toBe(200);
    expect(await answers(computer, w.id)).toEqual(all('403 http.unknown_host'));
    // Nothing of it happened.
    expect((await json<MetricResponse>(w.alice('/metrics/gross_sales'))).metric).toMatchObject({
        revision: 3,
        draftVersion: 2,
    });
});

it('refuses a service account’s key with every scope there is, on every route', async () => {
    const w = await withDraft();
    // Its account is an admin, so nothing but its scopes keeps it out; a scope added later is tried here too.
    const { id } = await json<{ id: string }>(
        w.alice('/service-accounts', 'POST', { name: 'Reports', role: 'admin', description: 'Reads the board' }),
        201,
    );
    const { token } = await json<{ token: string }>(
        w.alice(`/service-accounts/${id}/keys`, 'POST', { name: 'All', scopes: [...SERVICE_SCOPES], days: 30 }),
        201,
    );
    const service = calls(w, { Authorization: `Bearer ${token}` });
    expect((await service('/service/whoami', 'GET')).status).toBe(200);
    expect(await answers(service, w.id)).toEqual(all('403 scope'));
});

it('says to someone without its data what it says of a metric that isn’t there', async () => {
    const w = await withDraft();
    // Bob reads the data: he reads the metric, and changes nothing.
    const reader = await answers(w.bob, w.id);
    expect(reader).toEqual({
        'GET /metrics': '200 ok',
        'POST /metrics': '400 metrics.invalid',
        'POST /metrics/validate': '200 ok',
        'POST /metrics/try': '200 ok',
        'GET /metrics/gross_sales': '200 ok',
        'GET /metrics/gross_sales/choices': '200 ok',
        'GET /metrics/gross_sales/dashboards': '200 ok',
        'POST /metrics/gross_sales/query': '200 ok',
        'PUT /metrics/gross_sales': '403 metrics.forbidden',
        // Not even that there is a draft to publish.
        'POST /metrics/gross_sales/publish': '404 metrics.not_found',
        'POST /metrics/gross_sales/discard': '403 metrics.forbidden',
        'POST /metrics/gross_sales/archive': '403 metrics.forbidden',
        'POST /metrics/gross_sales/restore': '403 metrics.forbidden',
        'POST /metrics/gross_sales/draft/compare': '403 metrics.forbidden',
        // Nor what a draft says.
        'POST /metrics/gross_sales/versions/compare': '404 metrics.not_found',
        'POST /dashboards/metrics/gross_sales/explain': '200 ok',
        'POST /dashboards/metrics/gross_sales/explain/rows': '200 ok',
        'POST /dashboards/metrics/gross_sales/explain/query': '200 ok',
        'PUT /metrics/gross_sales/newer-parts': '403 metrics.forbidden',
        'POST /metrics/gross_sales/newer-parts/compare': '403 metrics.forbidden',
        'POST /metrics/gross_sales/newer-parts/publish': '403 metrics.forbidden',
        'POST /metrics/gross_sales/take-over': '403 metrics.not_yours',
        'GET /metrics/data-gone': '200 ok',
        'POST /metrics/gross_sales/remove': '403 metrics.forbidden',
    });
    await w.share(w.id, null);
    expect((await w.list('', w.bob)).names).toEqual([]);
    const own = everyRoute(w.id).filter(([path]) => path.includes('/metrics/gross_sales'));
    // The same once its dataset is deleted, which only its owner and admins are told.
    for (const deleted of [false, true]) {
        if (deleted) {
            w.platform.data.deleteDataset('alice', w.id);
            expect(await json(w.bob('/metrics/data-gone'))).toEqual({ schema: 1, metrics: [] });
        }
        for (const [path, method, body] of own) {
            const hidden = await w.bob(path, method, body);
            const absent = await w.bob(path.replace('gross_sales', 'nothing_here'), method, body);
            expect(hidden.status, `${method} ${path}`).toBe(404);
            expect(await hidden.json()).toEqual(await absent.json());
            expect(absent.status).toBe(404);
        }
    }
});

/** A dashboard with a figure of a metric's newest published version, as `by` may make it now. */
const boardOver = async (by: Call, metric: string, title: string) => {
    const { choices } = await json<MetricChoicesResponse>(by(`/metrics/${metric}/choices`));
    const words = { range: 'Dates', time: 'Time', share: 'Share', overTime: String, splitBy: String };
    const empty: WrittenDashboard = { schema: 1, title, sources: {}, layout: { rows: [] }, blocks: {} };
    const made = addMetricBlock(empty, choices, 'figure', words, { timeZone: 'UTC' });
    return (made as Extract<typeof made, { ok: true }>).definition;
};

it('names each dashboard the person can open, whichever version of the metric it shows', async () => {
    const w = await world({ metrics: true, dashboards: true });
    const at = '/metrics/gross_sales';
    await w.publish(flow(w.id));
    const bobs = await json<DashboardResponse>(
        w.bob('/dashboards', 'POST', { definition: await boardOver(w.bob, 'gross_sales', 'Bob’s draft') }),
        201,
    );
    await json(w.alice(at, 'PUT', { version: 1, baseRevision: 2, definition: { ...flow(w.id), exclude: [] } }));
    await json(w.alice(`${at}/publish`, 'POST', { version: 2, baseRevision: 3 }));
    const definition = await boardOver(w.alice, 'gross_sales', 'For everyone');
    const { dashboard } = await json<DashboardResponse>(
        w.alice('/dashboards', 'POST', { spaceId: w.spaceId, definition }),
        201,
    );
    const { review } = await json<DashboardReview>(w.alice(`/dashboards/${dashboard.id}/review`));
    await json(w.alice(`/dashboards/${dashboard.id}/publish`, 'POST', { review }));
    // He knows version 2 from that one alone, and still has his own over version 1.
    await w.share(w.id, null);
    expect(await json(w.bob(at))).toMatchObject({ outline: { version: 2 } });
    expect((await json<MetricDashboardsResponse>(w.bob(`${at}/dashboards`))).dashboards).toEqual([
        { id: bobs.dashboard.id, title: 'Bob’s draft', status: 'draft', version: 1 },
        { id: dashboard.id, title: 'For everyone', status: 'published', spaceId: w.spaceId, version: 2 },
    ]);
    // Alice isn't told of his.
    expect(
        (await json<MetricDashboardsResponse>(w.alice(`${at}/dashboards`))).dashboards.map(({ title }) => title),
    ).toEqual(['For everyone']);
});

it('names the dashboards of a metric whose data was deleted to its owner and admins, those each can open', async () => {
    const w = await world({ metrics: true, dashboards: true });
    const at = '/metrics/bobs_sales';
    const listed = async (by: Call) =>
        (await json<MetricDashboardsResponse>(by(`${at}/dashboards`))).dashboards.map(({ title }) => title);
    const publishOver = async (dataset: string) => {
        const { metric } = await json<MetricResponse>(
            w.bob('/metrics', 'POST', { definition: flow(dataset, 'bobs_sales') }),
            201,
        );
        const pin = { version: metric.version, baseRevision: metric.revision };
        return json<MetricResponse>(w.bob(`${at}/publish`, 'POST', pin));
    };
    await publishOver(w.id);
    await json(w.bob('/dashboards', 'POST', { definition: await boardOver(w.bob, 'bobs_sales', 'Bob’s own') }), 201);
    const definition = await boardOver(w.alice, 'bobs_sales', 'For everyone');
    const { dashboard } = await json<DashboardResponse>(
        w.alice('/dashboards', 'POST', { spaceId: w.spaceId, definition }),
        201,
    );
    const { review } = await json<DashboardReview>(w.alice(`/dashboards/${dashboard.id}/review`));
    await json(w.alice(`/dashboards/${dashboard.id}/publish`, 'POST', { review }));
    // One that is only on a dashboard of his own.
    const quiet = { ...flow(w.id, 'quiet'), exclude: [] };
    await json(w.bob('/metrics', 'POST', { definition: quiet }), 201);
    await json(w.bob('/metrics/quiet/publish', 'POST', { version: 1, baseRevision: 1 }));
    await json(w.bob('/dashboards', 'POST', { definition: await boardOver(w.bob, 'quiet', 'Quiet') }), 201);
    w.platform.data.deleteDataset('alice', w.id);
    expect(await json(w.alice('/metrics/quiet'))).toHaveProperty('dataGone');
    expect(await json(w.alice('/metrics/quiet/dashboards'))).toEqual({ schema: 1, dashboards: [] });
    // Alice is an admin. That Bob has another, she isn't told.
    const { dataGone } = await json<MetricGone>(w.alice(at));
    expect(dataGone).toMatchObject({ ownerUserId: 'bob', onDashboards: true });
    expect([await listed(w.bob), await listed(w.alice)]).toEqual([['Bob’s own', 'For everyone'], ['For everyone']]);
    // Nor once it is hers, with versions she never saw; and he knows it from that one alone.
    const { id } = dataGone;
    await json(w.alice(`${at}/take-over`, 'POST', { id }));
    expect([await listed(w.bob), await listed(w.alice)]).toEqual([['Bob’s own', 'For everyone'], ['For everyone']]);
    // Removed for good, its name is anyone's: what used it isn't over the next of that name.
    await json(w.alice(`${at}/archive`, 'POST', { baseRevision: 3, id }));
    await json(w.alice(`${at}/remove`, 'POST', { baseRevision: 4, id }));
    expect(await code(w.bob(`${at}/dashboards`), 404)).toBe('metrics.not_found');
    await w.table('payments', METRIC_COLUMNS as Parameters<typeof w.table>[1]);
    const { id: next } = await w.dataset();
    await w.share(next);
    await declareAmounts(w, next);
    await publishOver(next);
    expect([await listed(w.bob), await listed(w.alice)]).toEqual([[], []]);
});

it('says what a metric means only while a published dashboard they can open shows it', async () => {
    const w = await world({ metrics: true, dashboards: true });
    await w.publish(flow(w.id, 'severance_pay', { label: 'Severance pay' }));
    const definition = await boardOver(w.alice, 'severance_pay', 'Costs');
    await w.share(w.id, null);
    const { dashboard } = await json<DashboardResponse>(
        w.alice('/dashboards', 'POST', { spaceId: w.spaceId, definition }),
        201,
    );
    const at = `/dashboards/${dashboard.id}`;
    const shows = async (as: Call) =>
        (await json<MetricDashboardsResponse>(as('/metrics/severance_pay/dashboards'))).dashboards;
    const move = async (to: 'draft' | 'unshare') => {
        const { version: baseVersion } = (await json<DashboardResponse>(w.alice(at))).dashboard;
        await json(w.alice(`${at}/${to}`, 'POST', { baseVersion }));
    };
    /** What Bob is told, and that it is all he is told: else the same as of a name nobody has. */
    const told = async () => {
        const [page, absent] = [await w.bob('/metrics/severance_pay'), await w.bob('/metrics/nobody_has_it')];
        const [answer, none] = [await page.text(), await absent.text()];
        if (page.status === 200) {
            return JSON.parse(answer) as unknown;
        }
        expect([page.status, answer]).toEqual([absent.status, none]);
        return page.status;
    };
    const publish = async () => {
        const { review } = await json<DashboardReview>(w.alice(`${at}/review`));
        await json(w.alice(`${at}/publish`, 'POST', { review }));
    };
    // Shared with him, but still a draft.
    expect(await told()).toBe(404);
    await publish();
    const { label, meaning } = flow(w.id, 'severance_pay', { label: 'Severance pay' }) as Record<string, unknown>;
    expect(await told()).toEqual({
        schema: 1,
        outline: { metric: 'severance_pay', version: 1, label, meaning, ownerUserId: 'alice' },
    });
    // And which dashboards that is: never that Alice has another, which he can't open.
    const own = { ...definition, title: 'Another of hers' };
    const { dashboard: hers } = await json<DashboardResponse>(w.alice('/dashboards', 'POST', { definition: own }), 201);
    const shared = { id: dashboard.id, title: 'Costs', status: 'published', spaceId: w.spaceId, version: 1 };
    expect(await shows(w.bob)).toEqual([shared]);
    expect(await shows(w.alice)).toEqual([
        { id: hers.id, title: 'Another of hers', status: 'draft', version: 1 },
        shared,
    ]);
    await move('draft');
    expect(await told()).toBe(404);
    await publish();
    expect(await told()).toHaveProperty('outline');
    await move('unshare');
    expect(await told()).toBe(404);
});

it('takes a metric from a check to a published version, reworded, changed and archived', async () => {
    const w = await world();
    const checked = await json(w.alice('/metrics/validate', 'POST', { definition: flow(w.id) }));
    const unit = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true };
    expect(checked).toEqual({ ok: true, problems: [], unit });
    await w.make(flow(w.id));
    const at = '/metrics/gross_sales';
    expect(await code(w.bob(at), 404)).toBe('metrics.not_found');
    // The words of the draft stay its owner's once it is published.
    const draft = { ...flow(w.id), label: 'Sales, to be decided' };
    await json(w.alice(at, 'PUT', { version: 1, baseRevision: 1, definition: draft }));
    await json(w.alice(at, 'PUT', { version: 1, baseRevision: 2, definition: flow(w.id) }));
    await json(w.alice(`${at}/publish`, 'POST', { version: 1, baseRevision: 3 }));
    await json(w.alice(at, 'PUT', { version: 1, baseRevision: 4, definition: { ...flow(w.id), label: 'Sales' } }));
    const bobs = await json<MetricResponse>(w.bob(at));
    expect(bobs.metric).toMatchObject({ label: 'Sales', unit, canEdit: false });
    expect(bobs.wordings.map((x) => x.label)).toEqual(['Sales', 'Gross sales']);
    const mine = await json<MetricResponse>(w.alice(at));
    expect(mine.wordings.map((x) => x.label)).toEqual(['Sales', 'Gross sales', 'Sales, to be decided', 'Gross sales']);
    const conflict = await json<{ code: string; current: { revision: number } }>(
        w.alice(at, 'PUT', { version: 1, baseRevision: 4, definition: flow(w.id) }),
        409,
    );
    expect(conflict).toMatchObject({ code: 'metrics.conflict', current: { revision: 5 } });
    const next = { ...flow(w.id), exclude: [] };
    const second = await json<MetricResponse>(w.alice(at, 'PUT', { version: 1, baseRevision: 5, definition: next }));
    expect(second.metric).toMatchObject({ version: 2, status: 'draft' });
    expect(await code(w.bob(`${at}?version=2`), 404)).toBe('metrics.not_found');
    expect((await json<MetricResponse>(w.alice(`${at}?version=2`))).metric.definition).toEqual(next);
    await json(w.alice(`${at}/archive`, 'POST', { baseRevision: 6 }));
    expect((await json<MetricResponse>(w.bob(at))).metric.archivedAt).toEqual(expect.any(Number));
    await json(w.alice(`${at}/restore`, 'POST', { baseRevision: 7 }));
    expect((await json<MetricResponse>(w.bob(at))).metric).not.toHaveProperty('archivedAt');
    // The draft it still has is thrown away; the published version stays.
    const discarded = await json(w.alice(`${at}/discard`, 'POST', { version: 2, baseRevision: 8 }));
    expect(discarded).toMatchObject({ metric: { version: 1, status: 'published' }, usedBy: [] });
    expect(await code(w.bob(`${at}/take-over`, 'POST'), 403)).toBe('metrics.not_yours');
});

it('answers a dashboard anew when a part of its ratio is published, and when the ratio’s owner keeps theirs', async () => {
    const w = await world({ metrics: true, dashboards: true });
    await w.publish(flow(w.id));
    await w.publish(refunds(w.id));
    await w.publish(rate());
    const query = { metric: 'refund_rate', window: 'this_month' };
    const definition = {
        ...{ schema: 1, title: 'Acme', sources: {}, metrics: { refund_rate: { version: 1 } } },
        layout: { rows: [{ blocks: ['b'] }] },
        blocks: { b: { type: 'tiles', title: 'B', query, tiles: [{ measure: 'refund_rate' }] } },
    };
    const { dashboard } = await json<{ dashboard: { id: string } }>(
        w.alice('/dashboards', 'POST', { definition }),
        201,
    );
    const etag = async () => (await w.alice(`/dashboards/${dashboard.id}`)).headers.get('etag');
    const first = await etag();
    expect(await etag()).toBe(first);
    const at = '/metrics/gross_sales';
    await json(w.alice(at, 'PUT', { version: 1, baseRevision: 2, definition: { ...flow(w.id), exclude: [] } }));
    await json(w.alice(`${at}/publish`, 'POST', { version: 2, baseRevision: 3 }));
    const told = await etag();
    expect(told).not.toBe(first);
    const parts = '/metrics/refund_rate/newer-parts';
    const newer = { metric: 'gross_sales', version: 1, label: 'Gross sales', newer: 2 };
    expect(await json(w.alice(parts, 'PUT', { keep: { gross_sales: 2 } }))).toMatchObject({
        newerParts: [{ ...newer, kept: true }],
    });
    expect([first, told]).not.toContain(await etag());
    for (const keep of [{ gross_sales: 0 }, { a: 1, b: 1, c: 1 }, undefined]) {
        expect(await code(w.alice(parts, 'PUT', { keep }), 400)).toBe('metrics.bad_request');
    }
    for (const take of [{}, { gross_sales: 0 }, { a: 1, b: 1, c: 1 }]) {
        expect(await code(w.alice(`${parts}/publish`, 'POST', { of: 'x', take }), 400)).toBe('metrics.bad_request');
    }
    const { comparison } = await json<ComparePartsResponse>(w.alice(`${parts}/compare`, 'POST'));
    await json(w.alice(`${parts}/publish`, 'POST', { of: comparison!.of, take: { gross_sales: 2 } }));
});

it('lists what the person sees by words, dataset, kind and basis, a page at a time', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    await w.publish(refunds(w.id));
    await w.publish(rate());
    await w.make(flow(w.id, 'All_payments', { measures: [{ name: 'n', op: 'count' }], value: 'n', basis: undefined }));
    expect((await w.list()).names).toEqual(['All_payments', 'gross_sales', 'refund_rate', 'refunds']);
    // Alice's draft shows to her alone, in the list, a search, a page's end and its `next`.
    expect(await w.list('?limit=3', w.bob)).toMatchObject({ names: ['gross_sales', 'refund_rate', 'refunds'] });
    expect((await w.list('?limit=3', w.bob)).next).toBeUndefined();
    expect((await w.list('?q=payments', w.bob)).names).toEqual(['gross_sales', 'refunds']);
    const first = await w.list('?limit=3');
    expect(first).toMatchObject({ names: ['All_payments', 'gross_sales', 'refund_rate'], next: 'refund_rate' });
    expect(await w.list(`?limit=3&after=${first.next}`)).toMatchObject({ names: ['refunds'], next: undefined });
    expect((await w.list('?q=SHARE%20gross')).names).toEqual(['refund_rate']);
    expect((await w.list('?kind=ratio')).names).toEqual(['refund_rate']);
    expect((await w.list('?basis=collected')).names).toEqual(['gross_sales', 'refunds']);
    expect((await w.list(`?dataset=${w.id}`)).names).toHaveLength(4);
    expect((await w.list('?dataset=ds_other')).names).toEqual([]);
    expect((await w.list('?archived=true')).names).toEqual([]);
    // A draft of the next version leaves everyone's entry as it was; no definition is listed.
    const before = await w.list('', w.bob);
    await json(
        w.alice('/metrics/refunds', 'PUT', {
            version: 1,
            baseRevision: 2,
            definition: { ...refunds(w.id), exclude: [] },
        }),
    );
    expect(await w.list('', w.bob)).toEqual(before);
    expect(JSON.stringify(before)).not.toMatch(/amount_cents|definition|revision/);
    expect((await json<MetricResponse>(w.bob('/metrics/refund_rate'))).metric.unit).toEqual({ unit: 'percent' });
    // Without the data, nothing is left of it, the ratio over it included.
    await w.share(w.id, null);
    expect((await w.list('', w.bob)).names).toEqual([]);
    expect(await code(w.bob('/metrics/refund_rate'), 404)).toBe('metrics.not_found');
});

it('still lists a draft ratio whose part was discarded, for its owner', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    await w.make(refunds(w.id));
    await w.make(rate());
    await json(w.alice('/metrics/refunds/discard', 'POST', { version: 1, baseRevision: 1 }));
    // Someone else's draft under the freed name changes nothing, and says nothing of what it reads.
    await w.make(refunds(w.id), w.bob);
    expect((await w.list()).names).toEqual(['gross_sales', 'refund_rate']);
    expect((await w.list('', w.bob)).names).toEqual(['gross_sales', 'refunds']);
});

it('refuses a request of the wrong shape or size', async () => {
    const w = await world();
    for (const [path, method, body] of [
        ['/metrics?limit=1000', 'GET'],
        ['/metrics?kind=average', 'GET'],
        ['/metrics?page=2', 'GET'],
        ['/metrics/net_sales?version=latest', 'GET'],
        ['/metrics', 'POST', 'not json'],
        ['/metrics', 'POST', { definition: {}, owner: 'bob' }],
        ['/metrics/net_sales', 'PUT', { definition: {} }],
        ['/metrics/net_sales/publish', 'POST', {}],
        ['/metrics/net_sales/choices?version=0', 'GET'],
        ['/metrics/net_sales/query', 'POST', { range: 'someday' }],
    ] as const) {
        expect(await code(w.alice(path, method, body), 400), `${method} ${path}`).toBe('metrics.bad_request');
    }
    const big = { definition: { ...flow(w.id), meaning: 'x'.repeat(90_000) } };
    expect(await code(w.alice('/metrics', 'POST', big), 413)).toBe('metrics.too_large');
    const refused = await json<{ code: string; problems: Array<{ path: string; code: string }> }>(
        w.alice('/metrics', 'POST', { definition: { ...flow(w.id), value: 'nothing' } }),
        400,
    );
    expect(refused).toMatchObject({ code: 'metrics.invalid', problems: [{ path: '$.value', code: 'no_measure' }] });
});

it('answers too many checks as a limit, with its number where the app reads it', async () => {
    const w = await world();
    for (const [path, max, of] of [
        ['/metrics/validate', METRIC_API_LIMITS.validationsPerMinute, 'metrics.check_limit'],
        ['/dashboards/validate', DASHBOARD_LIMITS.validationsPerMinute, 'dataspace.query_rate_limited'],
    ] as const) {
        const statuses = new Set<number>();
        for (let i = 0; i < max; i++) {
            statuses.add((await w.bob(path, 'POST', { definition: {} })).status);
        }
        expect([...statuses], path).toEqual([200]);
        const refused = await json(w.bob(path, 'POST', { definition: {} }), 429);
        expect(readApiErrorBody(refused)).toEqual({
            error: expect.stringContaining(`at most ${max} a minute`),
            code: of,
            params: { max },
        });
        // One person's limit is no one else's.
        expect((await w.alice(path, 'POST', { definition: {} })).status, path).toBe(200);
    }
});

it('answers any error of the data space with its own status, code and values', async () => {
    const w = await world();
    const errors = [
        new DataError('The database is busy.', 503, 'dataspace.database_busy'),
        new DataError('You can’t read this dataset.', 403, 'dataspace.no_access', { name: 'Sales' }),
        new DataError('It took too long.', 504),
    ];
    for (const error of errors) {
        vi.spyOn(Metrics.prototype, 'list').mockRejectedValueOnce(error);
        vi.spyOn(Dashboards.prototype, 'list').mockRejectedValueOnce(error);
        for (const path of ['/metrics', '/dashboards']) {
            const response = await w.alice(path);
            expect(response.status, path).toBe(error.status);
            const params = error.code === 'dataspace.no_access' ? { params: { name: 'Sales' } } : {};
            expect(await response.json(), path).toEqual({
                error: error.message,
                ...(error.code ? { code: error.code } : {}),
                ...params,
            });
        }
    }
});

it('names the draft that waits where the app reads it', async () => {
    const w = await withDraft();
    const definition = flow(w.id, 'gross_sales', { dimensions: [] });
    const { revision } = (await json<MetricResponse>(w.alice('/metrics/gross_sales'))).metric;
    const change = w.alice('/metrics/gross_sales', 'PUT', { version: 1, baseRevision: revision, definition });
    expect(readApiErrorBody(await json(change, 409))).toMatchObject({
        code: 'metrics.draft_exists',
        params: { version: 2 },
    });
});

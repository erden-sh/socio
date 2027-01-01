/**
 * What a person who picks a metric for a dashboard asks: its figure, how it may
 * be shown, and the block as it would be, all as them and before anything is saved.
 */
import { afterEach, expect, it, vi } from 'vitest';

import type { DashboardResponse, DashboardRunResponse, UnsavedRunResponse } from '@socio/shared/dashboards/api';
import { DASHBOARD_LIMITS, readDashboardDefinition } from '@socio/shared/dashboards/definition';
import {
    addMetricBlock,
    onlyBlock,
    type MetricBlockWords,
    type MetricShow,
    type WrittenDashboard,
} from '@socio/shared/dashboards/metric-block';
import type {
    MetricChoicesResponse,
    MetricFigure,
    MetricListResponse,
    MetricResponse,
} from '@socio/shared/metrics/api';
import { SERVICE_SCOPES } from '@socio/shared/service-accounts';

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

const row = (id: string, amount_cents: number, region: string, paid_on: string, kind = 'charge') => ({
    ...{ id, amount_cents, region, paid_on, kind },
    is_test: false,
});
const november = { between: ['2026-11-01', '2026-11-30'] as [string, string] };

async function world(flags: Record<string, boolean> = { metrics: true, dashboards: true }) {
    const w = await makeWorld({ flags });
    cleanup.push(w.dispose);
    const columns = [...METRIC_COLUMNS, { name: 'entered_at', type: 'DATETIME' }];
    await w.table('payments', columns as Parameters<typeof w.table>[1], [
        row('1', 500, 'East', '2026-11-03'),
        row('2', 1500, 'West', '2026-11-20'),
        row('3', 200, 'West', '2026-11-21', 'refund'),
        // Entered on December 1 in UTC, and still on November 30 in New York.
        { ...row('4', 900, 'West', '2026-10-05'), entered_at: '2026-12-01T02:00:00Z' },
    ]);
    const { id } = await w.dataset();
    await w.share(id);
    const declare = async (column: string, setting: object) => {
        const body = { schema: 1, settings: {}, ...setting, baseVersion: 0 };
        expect((await w.platform.data.saveFieldSetting('alice', id, 'payments', column, body)).ok).toBe(true);
    };
    await declare('amount_cents', { kind: 'currency', settings: { currency: 'USD', minorUnits: true } });
    await declare('region', { kind: 'text', label: 'Sales region' });
    const make = (definition: unknown) => json(w.alice('/metrics', 'POST', { definition }), 201);
    const publish = async (definition: { metric: string }) => {
        await make(definition);
        await json(w.alice(`/metrics/${definition.metric}/publish`, 'POST', { version: 1, baseRevision: 1 }));
    };
    return { ...w, id, make, publish };
}
type World = Awaited<ReturnType<typeof world>>;
const code = async (response: Response | Promise<Response>, status: number) =>
    (await json<{ code: string }>(response, status)).code;
const choicesOf = async (w: World, metric: string, query = '') =>
    (await json<MetricChoicesResponse>(w.bob(`/metrics/${metric}/choices${query}`))).choices;

const words: MetricBlockWords = {
    range: 'Date range',
    time: 'Date',
    share: 'Share',
    overTime: (metric, step) => `${metric} by ${step}`,
    splitBy: (metric, field) => `${metric} by ${field}`,
};
const empty = (): WrittenDashboard => ({
    schema: 1,
    title: 'Acme',
    sources: {},
    layout: { rows: [{ blocks: ['intro'] }] },
    blocks: { intro: { type: 'text', title: 'About', markdown: 'Sales.' } },
});

it('answers a metric’s figure over the dashboard’s dates, for who reads its data', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const ask = (as: World['alice'], body: object = {}) => as('/metrics/gross_sales/query', 'POST', body);
    const found = await json<MetricFigure>(ask(w.bob, { range: november, version: 1 }));
    expect(found).toMatchObject({
        value: 2000,
        range: { from: '2026-11-01', to: '2026-11-30' },
        metric: { metric: 'gross_sales', version: 1 },
    });
    expect(await json(ask(w.bob, { range: { between: ['2020-01-01', '2020-01-31'] } }))).toMatchObject({
        value: null,
        empty: 'no_rows',
    });
    expect(await code(ask(w.bob, { version: 2 }), 404)).toBe('metrics.not_found');
    await w.share(w.id, null);
    expect(await code(ask(w.bob), 404)).toBe('metrics.not_found');
});

it('counts the days of a dashboard with a time zone of its own', async () => {
    const w = await world();
    await w.publish(flow(w.id, 'evening_sales', { time: { field: 'entered_at' } }));
    const ask = (body: object) => w.bob('/metrics/evening_sales/query', 'POST', { range: november, ...body });
    expect(await json(ask({}))).toMatchObject({ value: null, timeZone: 'UTC' });
    expect(await json(ask({ timeZone: 'America/New_York' }))).toMatchObject({
        value: 900,
        timeZone: 'America/New_York',
    });
    // As the time zone database spells it, however it was sent.
    expect(await json(ask({ timeZone: ' america/new_york ' }))).toMatchObject({
        value: 900,
        timeZone: 'America/New_York',
    });
    expect(await code(ask({ timeZone: 'Nowhere/Else' }), 400)).toBe('metrics.bad_request');
    // A level's day is in it too.
    const level = { kind: 'balance', time: undefined, value: { mul: ['charges', 2] } };
    await w.publish(flow(w.id, 'open_sales', level));
    const now = w.bob('/metrics/open_sales/query', 'POST', { timeZone: ' UTC ' });
    expect(await json(now)).toMatchObject({ timeZone: 'UTC', asOf: expect.any(String) });
});

it('says whose data it can’t read to who sees the metric only through a dashboard', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const added = addMetricBlock(empty(), await choicesOf(w, 'gross_sales'), 'figure', words, { timeZone: 'UTC' });
    const { dashboard } = await json<DashboardResponse>(
        w.alice('/dashboards', 'POST', {
            spaceId: w.workspace.dots()[0]!.spaceId,
            definition: added.ok && added.definition,
        }),
        201,
    );
    await json(w.alice(`/dashboards/${dashboard.id}/publish`, 'POST', {}));
    await w.share(w.id, null);
    expect(await code(w.bob('/metrics/gross_sales/query', 'POST', {}), 403)).toBe('metrics.no_data');
});

it('stops reading a figure nobody waits for any more', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const login = await w.app.request('/api/auth/mock/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'bob' }),
    });
    const left = new AbortController();
    const real = w.platform.data.query.bind(w.platform.data);
    const stopped: boolean[] = [];
    // The read is under way when the person goes: it goes on only once their leaving got to it.
    const reading = vi.spyOn(w.platform.data, 'query').mockImplementation(async (...args) => {
        const signal = args[5]!;
        await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
            setImmediate(() => left.abort());
        });
        return real(...args).catch((error: unknown) => {
            stopped.push((error as { code?: string }).code === 'dataspace.query_canceled');
            throw error;
        });
    });
    const answered = await w.app.request('/api/metrics/gross_sales/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: login.headers.get('set-cookie')!.split(';')[0]! },
        body: JSON.stringify({ range: november }),
        signal: left.signal,
    });
    expect(answered.ok).toBe(false);
    expect(stopped).toEqual([true]);
    reading.mockRestore();
    expect(await json(w.bob('/metrics/gross_sales/query', 'POST', { range: november }))).toMatchObject({ value: 2000 });
});

it('lists metrics to pick from by what people call them, and last the ones a dashboard can’t take', async () => {
    const w = await world();
    const fees = { measures: [{ name: 'fees', op: 'sum', field: 'tax_cents' }], value: 'fees' };
    const usd = { schema: 1, kind: 'currency', settings: { currency: 'USD', minorUnits: true } };
    const declareFees = (setting: object, baseVersion: number) =>
        w.platform.data.saveFieldSetting('alice', w.id, 'payments', 'tax_cents', { ...setting, baseVersion });
    expect((await declareFees(usd, 0)).ok).toBe(true);
    await w.publish(flow(w.id, 'a_fees', { label: 'Card fees', ...fees }));
    await w.publish(flow(w.id, 'z_sales', { label: 'average order' }));
    await w.publish(flow(w.id, 'b_sales', { label: 'Net sales', value: { mul: ['charges', 2] } }));
    await w.publish(flow(w.id, 'c_sales', { label: 'Net sales', value: { mul: ['charges', 3] } }));
    await w.make(flow(w.id, 'd_sales', { label: 'Buyers', value: { mul: ['charges', 4] } }));
    expect((await declareFees({ schema: 1, kind: 'number', settings: {} }, 1)).ok).toBe(true);

    /** Every page of so many, one after the other. */
    const all = async (order: Record<string, string>, limit: number) => {
        const found: Array<[string, string?]> = [];
        let next: string | undefined;
        do {
            const query = new URLSearchParams({ ...order, limit: String(limit), ...(next ? { after: next } : {}) });
            const page = await json<MetricListResponse>(w.alice(`/metrics?${query.toString()}`));
            expect(page.metrics.length).toBeLessThanOrEqual(limit);
            found.push(
                ...page.metrics.map((m): [string, string?] => (m.cannotAdd ? [m.metric, m.cannotAdd] : [m.metric])),
            );
            next = page.next;
        } while (next);
        return found;
    };
    const usable = [['z_sales'], ['b_sales'], ['c_sales']];
    for (const limit of [1, 2, 20]) {
        expect(await all({ pick: 'published' }, limit)).toEqual([
            ...usable,
            ['d_sales', 'draft'],
            ['a_fees', 'unit_changed'],
        ]);
        // A draft goes on a draft.
        expect(await all({ pick: 'draft' }, limit)).toEqual([
            ...[['z_sales'], ['d_sales'], ['b_sales'], ['c_sales']],
            ['a_fees', 'unit_changed'],
        ]);
        // As a list to read: by label alone, with nothing said of dashboards.
        expect(await all({ sort: 'label' }, limit)).toEqual([
            ['z_sales'],
            ['d_sales'],
            ['a_fees'],
            ['b_sales'],
            ['c_sales'],
        ]);
    }
    // A page starts after a place, whether or not the metric that was there still is.
    const { revision } = (await json<MetricResponse>(w.alice('/metrics/z_sales'))).metric;
    await json(w.alice('/metrics/z_sales/archive', 'POST', { baseRevision: revision }));
    const after = encodeURIComponent('0:z_sales:average order');
    const rest = await json<MetricListResponse>(w.alice(`/metrics?pick=published&limit=1&after=${after}`));
    expect(rest.metrics.map(({ metric }) => metric)).toEqual(['b_sales']);
    // Without it, the list is as it was: by name, and nothing said of dashboards.
    const plain = await json<MetricListResponse>(w.alice('/metrics'));
    expect(plain.metrics.map(({ metric }) => metric)).toEqual(['a_fees', 'b_sales', 'c_sales', 'd_sales']);
    expect(plain.metrics[0]).not.toHaveProperty('cannotAdd');
});

it('says how a dashboard may show a metric, by the names its fields have', async () => {
    const w = await world();
    await w.publish(flow(w.id, 'gross_sales', { dimensions: ['region', 'kind', 'made_on'] }));
    await w.publish(refunds(w.id));
    await w.publish(rate());
    const region = { field: 'region', label: 'Sales region' };
    expect(await choicesOf(w, 'gross_sales')).toEqual({
        ...{
            metric: 'gross_sales',
            version: 1,
            kind: 'flow',
            label: 'Gross sales',
            dates: 'any',
            overTime: true,
            addsUp: true,
        },
        splits: [region, { field: 'kind', label: 'kind' }],
    });
    expect((await choicesOf(w, 'refund_rate', '?version=1')).splits).toEqual([region]);
    expect(await code(w.bob('/metrics/gross_sales/choices?version=2'), 404)).toBe('metrics.not_found');
});

it('runs a block before it is added, and shows then what the dashboard shows after', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const { dashboard } = await json<DashboardResponse>(w.alice('/dashboards', 'POST', { definition: empty() }), 201);
    let [version, definition] = [dashboard.version, empty()];
    const metric = await choicesOf(w, 'gross_sales');
    const params = { range: november };
    for (const show of ['figure', 'compared', 'time', { split: 'region' }] satisfies MetricShow[]) {
        const added = addMetricBlock(definition, metric, show, words, { timeZone: 'UTC' });
        if (!added.ok) {
            throw new Error(added.full);
        }
        const alone = onlyBlock(added.definition, added.block, 'gross_sales');
        const preview = await json<UnsavedRunResponse>(
            w.alice('/dashboards/preview', 'POST', { definition: alone, params }),
        );
        const saved = await json<DashboardResponse>(
            w.alice(`/dashboards/${dashboard.id}?form=edit`, 'PUT', {
                baseVersion: version,
                definition: added.definition,
            }),
        );
        [version, definition] = [saved.dashboard.version, added.definition];
        const run = await json<DashboardRunResponse>(w.alice(`/dashboards/${dashboard.id}/run`, 'POST', { params }));
        const [before, after] = [preview.blocks[added.block]!, run.blocks[added.block]!];
        if (before.status !== 'ok' || after.status !== 'ok') {
            throw new Error('no figures');
        }
        expect(before.result.totals).toMatchObject({ gross_sales: 2000 });
        expect([before.result.columns, before.result.rows]).toEqual([after.result.columns, after.result.rows]);
        // What it draws it by is what the page draws the saved one by.
        const page = await json<DashboardResponse>(w.alice(`/dashboards/${dashboard.id}`));
        expect(readDashboardDefinition(preview.definition)!.blocks[added.block]).toEqual(
            readDashboardDefinition(page.dashboard.definition)!.blocks[added.block],
        );
    }
});

it('compares a month that isn’t over with as many days of the one before', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-10T12:00:00Z') });
    cleanup.push(() => vi.useRealTimers());
    const w = await world();
    await w.publish(flow(w.id));
    const metric = await choicesOf(w, 'gross_sales');
    const added = addMetricBlock(empty(), metric, 'compared', words, { timeZone: 'UTC' });
    const definition = added.ok ? onlyBlock(added.definition, added.block, 'gross_sales') : {};
    const { blocks } = await json<UnsavedRunResponse>(
        w.alice('/dashboards/preview', 'POST', { definition, params: { range: 'this_month' } }),
    );
    const answer = blocks.gross_sales!;
    // The sale of October 5 is among them.
    expect(answer.status === 'ok' && [answer.result.windows, answer.result.totals]).toMatchObject([
        [{ from: '2026-10-01', to: '2026-10-10' }],
        { gross_sales: 500, 'gross_sales:previous': 900 },
    ]);
});

it('previews one block, of what the person reads, only with metrics on', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const metric = await choicesOf(w, 'gross_sales');
    const added = addMetricBlock(empty(), metric, 'figure', words, { timeZone: 'UTC' });
    const definition = added.ok ? onlyBlock(added.definition, added.block, 'gross_sales') : {};
    const preview = (as: World['alice'], body: object) => as('/dashboards/preview', 'POST', body);
    expect(await code(preview(w.alice, { definition: added.ok && added.definition }), 400)).toBe(
        'dashboards.bad_request',
    );
    const source = { payments: { dataset: w.id, table: 'payments' } };
    const count = { source: 'payments', measures: [{ name: 'n', op: 'count' }] };
    const tiles = { type: 'tiles', title: 'Count', query: count, tiles: [{ measure: 'n' }] };
    for (const other of [
        { checks: [] },
        { sources: source },
        { sources: source, blocks: { gross_sales: tiles } },
        { blocks: { gross_sales: { type: 'text', title: 'About', markdown: 'Sales.' } } },
    ]) {
        expect(await code(preview(w.alice, { definition: { ...definition, ...other } }), 400)).toBe(
            'dashboards.bad_request',
        );
    }
    await w.share(w.id, null);
    expect(await code(preview(w.bob, { definition }), 400)).toBe('dashboards.invalid');
    const off = await world({ metrics: false, dashboards: true });
    expect(await code(preview(off.alice, { definition }), 404)).toBe('flags.unavailable');
});

it('says of the finished dashboard, before it is saved, what only the server knows: its tables and its full size', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    await w.table('visits', [{ name: 'id', type: 'TEXT', primaryKey: true }]);
    const metric = await choicesOf(w, 'gross_sales');
    /** What the page is told of `def` with the block, and what a save of it then says. */
    const told = async (def: WrittenDashboard) => {
        const codes = async (path: string, status: number, body: object) =>
            (await json<{ problems: Array<{ code: string }> }>(w.alice(path, 'POST', body), status)).problems.map(
                (problem) => problem.code,
            );
        // As it is, it can be saved.
        expect(await codes('/dashboards/validate', 200, { definition: def })).toEqual([]);
        const added = addMetricBlock(def, metric, 'figure', words, { timeZone: 'UTC' });
        if (!added.ok) {
            throw new Error(added.full);
        }
        const before = await codes('/dashboards/validate', 200, { definition: added.definition });
        expect(await codes('/dashboards', 400, { definition: added.definition })).toEqual(before);
        return before;
    };
    const names = (n: number, of: string) => Array.from({ length: n }, (_, i) => `${of}${i}`);
    const visits = { dataset: w.id, table: 'visits' };
    const sources = Object.fromEntries(names(DASHBOARD_LIMITS.sources, 's').map((name) => [name, visits]));
    expect(await told({ ...empty(), sources })).toEqual(['sources_max']);

    const notes = names(30, 't');
    const filled = (markdown: string): WrittenDashboard => ({
        ...empty(),
        layout: { rows: notes.map((name) => ({ blocks: [name] })) },
        blocks: Object.fromEntries(notes.map((name) => [name, { type: 'text', title: 'Note', markdown }])),
    });
    const room = DASHBOARD_LIMITS.bytes - 400 - JSON.stringify(filled('')).length;
    expect(await told(filled('x'.repeat(Math.floor(room / notes.length))))).toEqual(['dashboard_too_large']);
});

it('keeps a dashboard’s metric versions for who may change it, only with metrics on', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const added = addMetricBlock(empty(), await choicesOf(w, 'gross_sales'), 'figure', words, { timeZone: 'UTC' });
    const definition = added.ok && added.definition;
    const { dashboard } = await json<DashboardResponse>(w.alice('/dashboards', 'POST', { definition }), 201);
    const at = `/dashboards/${dashboard.id}/newer`;
    const answer = await json<DashboardResponse>(w.alice(at, 'PUT', { keep: { gross_sales: 2 } }));
    // There is no such version, so nothing is kept, and the answer is the dashboard as it is read.
    expect(answer).toEqual(await json(w.alice(`/dashboards/${dashboard.id}`)));
    expect(answer.dashboard.metrics!.names.gross_sales).not.toHaveProperty('newer');
    for (const body of [{}, { keep: { gross_sales: 0 } }, { keep: { gross_sales: 2 }, all: true }]) {
        expect(await code(w.alice(at, 'PUT', body), 400)).toBe('dashboards.bad_request');
    }
    await json(w.bob(at, 'PUT', { keep: {} }), 404);
    const off = await world({ metrics: false, dashboards: true });
    expect(await code(off.alice(at, 'PUT', { keep: {} }), 404)).toBe('flags.unavailable');
});

it('answers what a figure comes to the newer way with metrics on or off, to who sees the dashboard', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const added = addMetricBlock(empty(), await choicesOf(w, 'gross_sales'), 'figure', words, { timeZone: 'UTC' });
    const definition = added.ok && added.definition;
    const { dashboard } = await json<DashboardResponse>(w.alice('/dashboards', 'POST', { definition }), 201);
    const at = `/dashboards/${dashboard.id}/newer/figure`;
    const asked = { block: 'total', metric: 'gross_sales' };
    expect(await json(w.alice(at, 'POST', asked))).toEqual({ schema: 1 });
    for (const body of [{}, { metric: 'gross_sales' }, { ...asked, version: 2 }, { ...asked, at: -1 }]) {
        expect(await code(w.alice(at, 'POST', body), 400)).toBe('dashboards.bad_request');
    }
    await json(w.bob(at, 'POST', asked), 404);
    const off = await world({ metrics: false, dashboards: true });
    expect(await code(off.alice(at, 'POST', asked), 404)).toBe('dashboards.not_found');
});

it('compares a dashboard’s metric with its newer version, only with metrics on', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const added = addMetricBlock(empty(), await choicesOf(w, 'gross_sales'), 'figure', words, { timeZone: 'UTC' });
    const definition = added.ok && added.definition;
    const { dashboard } = await json<DashboardResponse>(w.alice('/dashboards', 'POST', { definition }), 201);
    const at = `/dashboards/${dashboard.id}/newer/compare`;
    expect(await json(w.alice(at, 'POST', { metric: 'gross_sales' }))).toEqual({
        ...{ schema: 1, version: dashboard.version, comparison: null },
    });
    for (const body of [{}, { metric: 'gross sales' }, { metric: 'gross_sales', version: 2 }]) {
        expect(await code(w.alice(at, 'POST', body), 400)).toBe('dashboards.bad_request');
    }
    await json(w.bob(at, 'POST', { metric: 'gross_sales' }), 404);
    const off = await world({ metrics: false, dashboards: true });
    expect(await code(off.alice(at, 'POST', { metric: 'gross_sales' }), 404)).toBe('flags.unavailable');
});

it('says whose a dashboard is to no one but signed-in people who see it', async () => {
    const w = await world();
    await w.publish(flow(w.id));
    const added = addMetricBlock(empty(), await choicesOf(w, 'gross_sales'), 'figure', words, { timeZone: 'UTC' });
    const { dashboard } = await json<DashboardResponse>(
        w.alice('/dashboards', 'POST', { definition: added.ok && added.definition }),
        201,
    );
    const as =
        (headers: Record<string, string>) =>
        async (path: string, body?: unknown): Promise<[number, string]> => {
            const response = await w.app.request(`/api${path}`, {
                method: body ? 'POST' : 'GET',
                headers: { ...headers, 'Content-Type': 'application/json' },
                ...(body ? { body: JSON.stringify(body) } : {}),
            });
            return [response.status, await response.text()];
        };
    const computer = await w.platform.data.tokens.forCommand('alice', w.dot.id, 60_000, 'person');
    const account = await json<{ id: string }>(
        w.alice('/service-accounts', 'POST', { name: 'Reports', role: 'admin', description: 'Reads the board' }),
        201,
    );
    const key = await json<{ token: string }>(
        w.alice(`/service-accounts/${account.id}/keys`, 'POST', { name: 'All', scopes: [...SERVICE_SCOPES], days: 30 }),
        201,
    );
    const callers: Array<[ReturnType<typeof as>, number]> = [
        [as({}), 401],
        [as({ Authorization: `Bearer ${computer.token}` }), 401],
        [as({ Authorization: `Bearer ${key.token}` }), 403],
    ];
    for (const [ask, refused] of callers) {
        for (const answer of [
            await ask(`/dashboards/${dashboard.id}`),
            await ask('/dashboards'),
            await ask(`/dashboards/${dashboard.id}/run`, {}),
            await ask('/people/lookup', { schema: 1, ids: ['alice'] }),
        ]) {
            expect(answer[0]).toBe(refused);
            expect(answer[1]).not.toMatch(/alice|Gross sales/i);
        }
    }
    // A member who doesn't see it, and then one who does.
    expect(await (await w.bob(`/dashboards/${dashboard.id}`)).text()).not.toMatch(/alice/i);
    w.db.prepare("UPDATE dashboards SET status = 'published', spaceId = ? WHERE id = ?").run(w.spaceId, dashboard.id);
    expect((await json<DashboardResponse>(w.bob(`/dashboards/${dashboard.id}`))).dashboard.ownerUserId).toBe('alice');
});

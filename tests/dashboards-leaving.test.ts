/** Someone who closes a dashboard's page: over a real connection, its queries stop. */
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve, type ServerType } from '@hono/node-server';
import { afterEach, expect, it, vi } from 'vitest';

import type { DashboardResponse, DashboardRunResponse } from '@socio/shared/dashboards/api';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';
import { SpecRunner } from '../src/server/dataspace/query-spec/run.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

it('stops the queries of a run and of a row’s detail whose request is gone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-dashboards-leaving-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const secret = 'secret-0123456789abcdef-leaving';
    const { app, workspace, platform, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: secret,
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            featureFlags: { dashboards: true },
        },
        app: {
            config: { mode: 'live', baseUrl: '' },
            auth: { provider: new MockAuthProvider(DEFAULT_MOCK_USERS, secret), secureCookies: false },
        },
    });
    cleanup.push(dispose);
    DEFAULT_MOCK_USERS.forEach((user) => workspace.recordUser(user));
    const { data } = platform;
    const dot = workspace.dots()[0]!;
    const socio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    const { id: dataset } = data.createDataset('alice', { name: 'Acme sales' });
    data.setGrant('alice', { dotId: dot.id, datasetId: dataset, access: 'write' });
    const columns = [
        { name: 'id', type: 'TEXT' as const, primaryKey: true },
        { name: 'region', type: 'TEXT' as const },
    ];
    await data.write(socio, dataset, { op: 'create_table', input: { table: 'orders', columns } });
    await data.write(socio, dataset, { op: 'insert', table: 'orders', rows: [{ id: 'o1', region: 'West' }] });

    const server = await new Promise<ServerType>((resolve) => {
        const listening = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve(listening));
    });
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const login = await app.request('/api/auth/mock/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'alice' }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const post = (path: string, body: unknown, signal?: AbortSignal) =>
        fetch(`${origin}/api${path}`, {
            method: 'POST',
            headers: { cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            ...(signal ? { signal } : {}),
        });
    const query = { source: 'orders', measures: [{ name: 'n', op: 'count' }], groupBy: [{ field: 'region' }] };
    const definition = {
        schema: 1,
        title: 'Acme',
        sources: { orders: { dataset, table: 'orders' } },
        layout: { rows: [{ blocks: ['regions'] }] },
        blocks: {
            regions: {
                type: 'table',
                title: 'Regions',
                query,
                label: { column: 'region', label: 'Region' },
                columns: [{ column: 'n', label: 'Orders' }],
                detail: {
                    query: { source: 'orders', measures: query.measures, groupBy: [{ field: 'id' }] },
                    label: { column: 'id', label: 'Order' },
                },
            },
        },
    };
    const made = await post('/dashboards', { definition });
    expect(made.status, await made.clone().text()).toBe(201);
    const { dashboard } = (await made.json()) as DashboardResponse;
    const ran = (await (await post(`/dashboards/${dashboard.id}/run`, {})).json()) as DashboardRunResponse;
    expect(ran.blocks.regions).toMatchObject({ status: 'ok' });

    const run = vi.spyOn(SpecRunner.prototype, 'run');
    for (const [path, body] of [
        ['run', { fresh: true }],
        ['detail', { block: 'regions', row: 'West' }],
    ] as const) {
        let stopped: unknown;
        run.mockImplementation(
            (...asked) =>
                new Promise((_, reject) => {
                    const signal = asked[6]!;
                    signal.addEventListener('abort', () => {
                        stopped = path;
                        reject(signal.reason as Error);
                    });
                }),
        );
        run.mockClear();
        const leaves = new AbortController();
        const left = post(`/dashboards/${dashboard.id}/${path}`, body, leaves.signal);
        await vi.waitFor(() => expect(run).toHaveBeenCalled());
        leaves.abort();
        await expect(left).rejects.toThrow();
        await vi.waitFor(() => expect(stopped).toBe(path));
    }
});

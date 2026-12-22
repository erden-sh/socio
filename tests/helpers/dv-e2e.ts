import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Layer } from 'effect';
import { expect } from 'vitest';

import type { AgentActor } from '@socio/foundation/agents/actor';
import type { AgentScope } from '@socio/shared/agents/scopes';
import type { DatasetView } from '@socio/shared/data-types';

import { AgentTokens, type AgentTokenResolver } from '../../src/server/agents/contract.js';
import { DEFAULT_MOCK_USERS } from '../../src/server/auth/config.js';
import { MockAuthProvider } from '../../src/server/auth/mock.js';

import { makeTestRuntime } from './test-runtime.js';

// The world the data views and dashboards end-to-end tests (tests/dv-e2e-*)
// share: the real app over a real runtime, reached only through its HTTP
// surface: a person's session cookie, a socio's data token, and a connected
// agent's bearer token on `/mcp` with a real MCP client.

export const SECRET = 'secret-0123456789abcdef-dv-e2e';
export const BOTH_FLAGS = { 'dataset-views': true, dashboards: true };

export const json = async <T>(response: Response | Promise<Response>, status = 200): Promise<T> => {
    const answer = await response;
    const text = await answer.text();
    expect([answer.status, text.slice(0, 500)]).toEqual([status, expect.any(String)]);
    return JSON.parse(text) as T;
};

/** A person's request function: `/api` is added, JSON bodies are sent as given. */
export type As = (
    path: string,
    method?: string,
    body?: unknown,
    headers?: Record<string, string>,
) => Response | Promise<Response>;

export interface WorldOptions {
    flags?: Record<string, boolean>;
    /** The app's database on disk and the data directory: a restart over the same ones. */
    database?: string;
    dataDir?: string;
}

export async function makeWorld(options: WorldOptions = {}) {
    const flags = options.flags ?? BOTH_FLAGS;
    const disposers: Array<() => unknown> = [];
    const dir = options.dataDir ?? mkdtempSync(join(tmpdir(), 'cb-dv-e2e-'));
    if (!options.dataDir) {
        disposers.push(() => rmSync(dir, { recursive: true, force: true }));
    }
    // The fake authorization side: a token per actor.
    const tokens = new Map<string, AgentActor>();
    const resolver: AgentTokenResolver = async (token) => tokens.get(token) ?? null;
    const runtime = await makeTestRuntime({
        config: { sessionSecret: SECRET, data: { userDataDir: dir }, deploymentKind: 'internal', featureFlags: flags },
        ...(options.database ? { database: options.database } : {}),
        layers: Layer.succeed(AgentTokens, resolver),
        app: {
            config: { mode: 'live', baseUrl: '' },
            auth: { provider: new MockAuthProvider(DEFAULT_MOCK_USERS, SECRET), secureCookies: false },
        },
    });
    const { app, workspace, platform } = runtime;
    for (const user of DEFAULT_MOCK_USERS) {
        workspace.recordUser(user);
    }
    const as = async (userId: string): Promise<As> => {
        const login = await app.request('/api/auth/mock/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId }),
        });
        const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
        return (path, method = 'GET', body, headers = {}) =>
            app.request(path.startsWith('/api') ? path : `/api${path}`, {
                method,
                headers: { cookie, ...headers, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
                ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
            });
    };
    const dot = workspace.dots()[0]!;
    // The socio's data token, which makes tables and puts rows in (a person can't, before views edit).
    const token = (await platform.data.tokens.forCommand('alice', dot.id, 60_000, 'person')).token;
    const computer = (path: string, method = 'GET', body?: unknown) =>
        app.request(`http://company-brain-app:4310/api${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${token}`,
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    const alice = await as('alice');
    const bob = await as('bob');

    /** Alice's scratch dataset with a table and its rows, made as her socio. */
    const table = async (
        name: string,
        columns: Array<{ name: string; type: string; primaryKey?: boolean }>,
        rows: Array<Record<string, unknown>> = [],
    ) => {
        expect((await computer('/data/datasets/scratch/tables', 'POST', { table: name, columns })).status).toBe(200);
        if (rows.length) {
            expect((await computer(`/data/datasets/scratch/tables/${name}/rows`, 'POST', { rows })).status).toBe(200);
        }
    };
    const dataset = async () => {
        const all = await json<DatasetView[]>(alice('/data/datasets'));
        return all.find((d) => d.kind === 'scratch')!;
    };
    const share = async (datasetId: string, spaceId: string | null = dot.spaceId!) =>
        expect((await alice(`/data/datasets/${datasetId}`, 'PATCH', { sharedSpaceId: spaceId })).status).toBe(200);

    /** A real MCP client over Streamable HTTP into the app's `/mcp`, as a granted agent. */
    const agent = async (userId: string, scopes: AgentScope[], grantId = `grant-${userId}-${scopes.length}`) => {
        const actor: AgentActor = {
            grantId,
            clientId: 'https://agent.example/client.json',
            clientName: 'Test agent',
            clientDomain: 'agent.example',
            label: 'Test agent',
            userId,
            scopes,
        };
        const bearer = `agt_${grantId}_${scopes.join('+')}`;
        tokens.set(bearer, actor);
        const client = new Client({ name: 'dv-e2e', version: '0.1.0' });
        const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
            requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
            fetch: async (url, init) => app.request(String(url), init),
        });
        await client.connect(transport);
        disposers.push(() => client.close());
        const call = async (name: string, args: Record<string, unknown> = {}) => {
            const result = await client.callTool({ name, arguments: args });
            return {
                isError: !!result.isError,
                // oxlint-disable-next-line typescript/no-explicit-any -- a tool's JSON answer, read field by field
                value: (result.structuredContent ?? {}) as Record<string, any>,
            };
        };
        // A grant with no usable tool has no tools capability: the method is absent.
        const names = async () =>
            (
                await client
                    .listTools()
                    .catch((error: { code?: number }) =>
                        error.code === -32601 ? { tools: [] } : Promise.reject(error),
                    )
            ).tools.map((t) => t.name);
        /** A raw tools/call, for what the client library would hide: the HTTP status. */
        const raw = (name: string, args: Record<string, unknown> = {}) =>
            app.request('/mcp', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json, text/event-stream',
                    Authorization: `Bearer ${bearer}`,
                },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: { name, arguments: args },
                }),
            });
        return { client, call, names, raw };
    };

    const dispose = async () => {
        for (const fn of disposers.splice(0).reverse()) {
            await fn();
        }
        await runtime.dispose();
    };
    return {
        ...runtime,
        dot,
        dir,
        alice,
        bob,
        as,
        computer,
        table,
        dataset,
        share,
        agent,
        dispose,
        spaceId: dot.spaceId!,
    };
}
export type World = Awaited<ReturnType<typeof makeWorld>>;

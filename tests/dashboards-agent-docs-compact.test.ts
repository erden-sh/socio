/**
 * The short dashboard reference for agents and `agent-docs-compact`: the
 * article `/docs/dashboards-for-agents` arrives whole in one `read_docs`
 * result on a 32,768-token window, every JSON example in it validates and
 * runs, and with the flag on the socios' and connected agents' data tools
 * point to the short data reference (`/docs/data-for-agents-short`, see
 * `data-docs-short.test.ts`) instead of `/docs/data-for-agents`, and
 * `read_docs` serves articles without their tables' padding, the same
 * cells. Off (on a window this fixture doesn't name), nothing an agent
 * reads changes.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Context } from 'effect';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';

import { contextBudget, textTokens } from '@socio/foundation/context/budget';
import type { DotTurn } from '@socio/foundation/turns/turn';
import {
    DASHBOARD_DOCS_PATH,
    DATA_DOCS_PATH,
    DATA_SHORT_DOCS_PATH,
    FORMAT_HELP,
    FORMAT_HELP_COMPACT,
} from '@socio/shared/dashboards/agent-docs';
import { checkDashboardDefinition, dashboardDefinitionJsonSchema } from '@socio/shared/dashboards/definition';
import { compactMarkdownTables } from '@socio/shared/text/markdown-tables';

import { agentMcpServer, instructionsFor } from '../src/server/agents/mcp-tools.js';
import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { LegacyModuleContext } from '../src/server/composition/base.js';
import { loadDocs } from '../src/server/composition/lifecycle/docs.js';
import { DATA_CHARS } from '../src/server/context/budget.js';
import { levels } from '../src/server/context/compact.js';
import { dashboardDataReads, dashboardsModule } from '../src/server/dashboards/module.js';
import { parseSpec } from '../src/server/dataspace/query-spec/check.js';
import { helpDocsModule } from '../src/server/docs/module.js';

import { boardOf } from './helpers/board.js';
import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const DOCS = new URL('../content/docs/', import.meta.url);
const SHORT = readFileSync(new URL('user/dashboards-for-agents.md', DOCS), 'utf8');
const LONG = readFileSync(new URL('user/data-for-agents.md', DOCS), 'utf8');
const DATA_SHORT = readFileSync(new URL('user/data-for-agents-short.md', DOCS), 'utf8');
/** An article with a table, as people read it. */
const VIEWS = readFileSync(new URL('user/views.md', DOCS), 'utf8');

/** Every JSON block of the short reference, with the example dataset's id swapped for a real one. */
const jsonBlocks = (dataset: string) =>
    [...SHORT.matchAll(/```json\n([\s\S]*?)\n```/g)].map(
        (m) => JSON.parse(m[1]!.replaceAll('ds_example', dataset)) as Record<string, unknown>,
    );

const month = (offset: number, day: number) => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, day)).toISOString().slice(0, 10);
};

type Tool = {
    name: string;
    description: string;
    parameters: z.ZodType;
    // oxlint-disable-next-line typescript/no-explicit-any -- a tool's JSON answer, read field by field
    execute: (input: unknown) => Promise<Record<string, any>>;
};

async function fixture(compact: boolean) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-agent-docs-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, edge, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: 'secret-0123456789abcdef-agentdocs',
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            featureFlags: { dashboards: true, 'dataset-views': true, 'agent-docs-compact': compact },
        },
    });
    cleanup.push(dispose);
    for (const user of DEFAULT_MOCK_USERS) {
        workspace.recordUser(user);
    }
    await loadDocs(edge);
    const dot = workspace.dots()[0]!;
    const data = platform.data;
    const socio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    const made = data.createDataset('alice', { name: 'Shop' });
    data.setGrant('alice', { dotId: dot.id, datasetId: made.id, access: 'write' });
    await data.write(socio, made.id, {
        op: 'create_table',
        input: {
            table: 'orders',
            columns: [
                { name: 'id', type: 'INTEGER', primaryKey: true },
                { name: 'region', type: 'TEXT' },
                { name: 'status', type: 'TEXT' },
                { name: 'net', type: 'REAL' },
                { name: 'paid_on', type: 'DATETIME' },
            ],
        },
    });
    await data.write(socio, made.id, {
        op: 'insert',
        table: 'orders',
        rows: [
            { id: 1, region: 'North', status: 'settled', net: 10, paid_on: `${month(0, 1)}T09:00:00Z` },
            { id: 2, region: 'North', status: 'settled', net: 4, paid_on: `${month(0, 1)}T10:00:00Z` },
            { id: 3, region: 'South', status: 'settled', net: 5, paid_on: `${month(-1, 2)}T09:00:00Z` },
            { id: 4, region: 'East', status: 'open', net: 3, paid_on: `${month(-3, 15)}T09:00:00Z` },
        ],
    });
    const context = Context.get(edge.services, LegacyModuleContext);
    const turn = {
        dot,
        userId: 'alice',
        threadId: 'thread-without-spaces',
        channel: false,
        purpose: 'chat',
        check: () => {},
        signal: new AbortController().signal,
        toolNames: () => [],
    } as unknown as DotTurn;
    const toolsOf = (tools: unknown) => tools as Tool[];
    const dataTools = toolsOf(dashboardsModule.dotTools!(context, turn));
    const helpTools = toolsOf(helpDocsModule.dotTools!(context, turn));
    const callerOf =
        (tools: Tool[]) =>
        (name: string, input: Record<string, unknown> = {}) =>
            tools.find((tool) => tool.name === name)!.execute(input);
    const capability = (module: typeof dashboardsModule, id: string) =>
        module.capabilities!(context, {} as never).find((c) => c.id === id)!;
    const describe = (module: typeof dashboardsModule, id: string) => {
        const found = capability(module, id);
        return found.describe?.(turn) ?? found.description;
    };

    // A connected agent with data:read and docs:read, for the same person.
    const person = workspace.users().find((user) => user.id === 'alice')!;
    const server = agentMcpServer({
        workspace,
        board: boardOf(workspace),
        actor: {
            grantId: 'docs-grant',
            clientId: 'https://agent.example/client.json',
            clientName: 'Agent',
            clientDomain: 'agent.example',
            label: 'Data reader',
            userId: person.id,
            scopes: ['data:read', 'docs:read'],
        },
        person,
        origin: 'https://brain.example',
        docs: platform.docs!,
        data: dashboardDataReads(context),
        compactDocs: platform.flags.enabled('agent-docs-compact', person.id),
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'docs-test', version: '1' });
    await client.connect(clientSide);
    cleanup.push(() => client.close());
    const mcp = async (name: string, args: Record<string, unknown> = {}) =>
        // oxlint-disable-next-line typescript/no-explicit-any -- a tool's JSON answer, read field by field
        (await client.callTool({ name, arguments: args })).structuredContent as Record<string, any>;

    return {
        dataset: made.id,
        dataTools,
        call: callerOf(dataTools),
        help: callerOf(helpTools),
        describe,
        client,
        mcp,
    };
}

it('validates and runs every JSON example of the short reference', async () => {
    const f = await fixture(true);
    const blocks = jsonBlocks(f.dataset);
    const dashboards = blocks.filter((block) => block.schema === 1);
    const specs = blocks.filter((block) => block.schema === undefined);
    // Every example is a dashboard or a query spec: none goes unchecked.
    expect(dashboards.length + specs.length).toBe(blocks.length);
    expect(dashboards.map((d) => d.title)).toEqual(['Orders']);
    expect(specs.length).toBeGreaterThan(0);
    for (const definition of dashboards) {
        expect(checkDashboardDefinition(definition)).toMatchObject({ ok: true });
        expect(await f.call('validate_dashboard', { definition })).toMatchObject({ ok: true, problems: [] });
        const run = await f.call('preview_dashboard', { definition });
        const byName = Object.fromEntries(
            (run.blocks as Array<{ name: string; status: string; sample?: unknown[] }>).map((b) => [b.name, b]),
        );
        expect(Object.keys(byName).sort()).toEqual(['per_month', 'this_month', 'top_regions']);
        for (const block of Object.values(byName)) {
            expect(block.status, block.name).toBe('ok');
        }
        // The top list is biggest first: North has two orders.
        expect(byName.top_regions!.sample![0]).toMatchObject({ region: 'North', orders: 2 });
    }
    for (const spec of specs) {
        expect(parseSpec(spec).problems).toEqual([]);
        const answer = await f.call('preview_query', { spec });
        expect(answer).not.toMatchObject({ ok: false });
        expect(answer.rows.length).toBeGreaterThan(0);
    }
});

it('compares a period that isn’t over with as many days of the one before, in every guide and in the editor', () => {
    for (const guide of [SHORT, DATA_SHORT, LONG]) {
        const examples = [...guide.matchAll(/```json\n([\s\S]*?)\n```/g)].map(([, json]) => json!);
        const running = examples.filter((json) => /"window": "(this_month|ytd)"/.test(json));
        expect(running).not.toEqual([]);
        for (const json of running) {
            expect(json).toContain('"compare": "previous"');
            expect(json).not.toContain('"windows"');
        }
        expect(guide).toMatch(/Use it for `this_month` and `ytd`|compares a period that isn't over, use `compare`/);
    }
    expect(JSON.stringify(dashboardDefinitionJsonSchema())).toContain('add \\"compare\\": \\"previous\\"');
});

it('names a comparison’s column by what it compares with, as every guide says', async () => {
    const f = await fixture(true);
    const example = JSON.stringify(jsonBlocks(f.dataset).find((block) => block.schema === 1));
    const written = (compare: string, column: string) =>
        JSON.parse(
            example.replace('"compare":"previous"', `"compare":"${compare}"`).replace('"net:previous"', `"${column}"`),
        );
    for (const [compare, column, ok] of [
        ['previous', 'net:previous', true],
        ['previous_year', 'net:previous_year', true],
        ['previous_year', 'net:previous', false],
    ] as const) {
        const answer = await f.call('validate_dashboard', { definition: written(compare, column) });
        expect([compare, column, answer.ok]).toEqual([compare, column, ok]);
    }
    for (const guide of [SHORT, DATA_SHORT, LONG]) {
        expect(guide).toContain('`<measure>:<compare>`');
        expect(guide).not.toMatch(/`previous_year`[^.\n]*adds `<measure>:previous`:/);
    }
});

it('arrives whole in one read_docs result on a 32,768-token window, and links to the long reference', async () => {
    const f = await fixture(true);
    const read = await f.help('read_docs', { path: DASHBOARD_DOCS_PATH });
    expect(read).toMatchObject({ outcome: 'found', path: DASHBOARD_DOCS_PATH });
    // The worked example comes first, before the shapes.
    expect(read.markdown.indexOf('"schema": 1')).toBeLessThan(read.markdown.indexOf('## The definition'));
    expect(read.markdown).toContain(`(${DATA_DOCS_PATH})`);
    // Compaction cuts a tool result over the gentlest level's cap to an excerpt (`compactMessages`).
    const cap = levels(contextBudget({ contextWindow: 32_768 } as never).target)[0]!.capTokens;
    expect(textTokens(JSON.stringify(read), DATA_CHARS)).toBeLessThanOrEqual(cap);
    expect(SHORT.length).toBeLessThanOrEqual(10_000);
});

it('points socios to the short reference with the flag on, and to the long one with it off', async () => {
    const on = await fixture(true);
    const off = await fixture(false);
    const viewTools = new Set(['list_views', 'create_view', 'update_view']);
    const descriptions = (tools: Tool[], views: boolean) =>
        tools
            .filter((tool) => viewTools.has(tool.name) === views)
            // The description and the parameters' (a view's definition says where its format is).
            .map((tool) => `${tool.description} ${JSON.stringify(z.toJSONSchema(tool.parameters))}`)
            .join('\n');
    // On: the dashboard tools name the short reference first, the long one only
    // by its sections; the view tools its views section.
    expect(descriptions(on.dataTools, false)).toContain(`read_docs ${DATA_SHORT_DOCS_PATH}`);
    expect(descriptions(on.dataTools, false)).not.toContain(`read_docs ${DATA_DOCS_PATH} `);
    expect(descriptions(on.dataTools, true)).toContain(`read_docs ${DATA_DOCS_PATH}/views`);
    expect(on.describe(dashboardsModule, 'dashboards')).toContain(DATA_SHORT_DOCS_PATH);
    expect(on.describe(helpDocsModule, 'docs')).toContain(DATA_SHORT_DOCS_PATH);
    // Off: as before.
    expect(descriptions(off.dataTools, false)).toContain(DATA_DOCS_PATH);
    for (const short of [DASHBOARD_DOCS_PATH, DATA_SHORT_DOCS_PATH]) {
        expect(descriptions(off.dataTools, false)).not.toContain(short);
        expect(off.describe(dashboardsModule, 'dashboards')).not.toContain(short);
        expect(off.describe(helpDocsModule, 'docs')).not.toContain(short);
    }

    // A definition's problems say where to read the format: the short one with the flag on.
    const broken = { schema: 1, title: 'Broken', sources: {}, blocks: {} };
    expect((await on.call('validate_dashboard', { definition: broken })).help).toBe(FORMAT_HELP_COMPACT);
    expect((await off.call('validate_dashboard', { definition: broken })).help).toBe(FORMAT_HELP);
    const spec = { source: { dataset: on.dataset, table: 'orders' }, measures: ['count'] };
    expect((await on.call('preview_query', { spec })).help).toBe(FORMAT_HELP_COMPACT);
});

it('serves articles without their tables’ padding with the flag on, and as written with it off', async () => {
    const on = await fixture(true);
    const off = await fixture(false);
    const compacted = (await on.help('read_docs', { path: '/docs/views' })).markdown as string;
    expect(compacted).toBe(compactMarkdownTables(VIEWS));
    expect(compacted.length).toBeLessThan(VIEWS.length);
    expect((await off.help('read_docs', { path: '/docs/views' })).markdown).toBe(VIEWS);
    // The long reference: its short one with the flag on, as written with it off.
    expect(await on.help('read_docs', { path: DATA_DOCS_PATH })).toMatchObject({
        outcome: 'found',
        path: DATA_SHORT_DOCS_PATH,
        markdown: compactMarkdownTables(DATA_SHORT),
    });
    expect((await off.help('read_docs', { path: DATA_DOCS_PATH })).markdown).toBe(LONG);
});

it('lets a connected agent follow the flag: instructions, problems’ help and read_docs', async () => {
    expect(instructionsFor(['data:read', 'docs:read'])).toContain(DATA_DOCS_PATH);
    expect(instructionsFor(['data:read', 'docs:read'])).not.toContain(DATA_SHORT_DOCS_PATH);
    expect(instructionsFor(['data:read', 'docs:read'], true)).toContain(DATA_SHORT_DOCS_PATH);
    expect(instructionsFor(['data:read'], true)).not.toContain('/docs/');

    const on = await fixture(true);
    const off = await fixture(false);
    expect(on.client.getInstructions()).toContain(DATA_SHORT_DOCS_PATH);
    expect(off.client.getInstructions()).not.toContain(DATA_SHORT_DOCS_PATH);
    const broken = { definition: { schema: 1, title: 'Broken', sources: {}, blocks: {} } };
    expect((await on.mcp('validate_dashboard', broken)).help).toBe(FORMAT_HELP_COMPACT);
    expect((await off.mcp('validate_dashboard', broken)).help).toBe(FORMAT_HELP);
    expect((await on.mcp('read_docs', { path: DATA_DOCS_PATH })).markdown).toBe(compactMarkdownTables(DATA_SHORT));
    expect((await on.mcp('read_docs', { path: '/docs/views' })).markdown).toBe(compactMarkdownTables(VIEWS));
    expect((await off.mcp('read_docs', { path: DATA_DOCS_PATH })).markdown).toBe(LONG);
});

// ── compactMarkdownTables ────────────────────────────────────────────────

const parse = (markdown: string) => unified().use(remarkParse).use(remarkGfm).parse(markdown);
/** A Markdown tree without positions, which are all that padding moves. */
function withoutPositions(node: unknown): unknown {
    if (Array.isArray(node)) {
        return node.map(withoutPositions);
    }
    if (node && typeof node === 'object') {
        return Object.fromEntries(
            Object.entries(node)
                .filter(([key]) => key !== 'position')
                .map(([key, value]) => [key, withoutPositions(value)]),
        );
    }
    return node;
}
/** Every table of a tree: its alignment and each row's cells. */
function tables(node: unknown, found: unknown[] = []): unknown[] {
    if (node && typeof node === 'object') {
        if ((node as { type?: string }).type === 'table') {
            found.push(node);
        }
        for (const child of (node as { children?: unknown[] }).children ?? []) {
            tables(child, found);
        }
    }
    return found;
}

it('keeps every help article’s tables and everything else the same when it takes out their padding', () => {
    let tableCount = 0;
    for (const audience of ['user', 'admin', 'operate']) {
        for (const name of readdirSync(new URL(`${audience}/`, DOCS))) {
            const markdown = readFileSync(new URL(`${audience}/${name}`, DOCS), 'utf8');
            const before = withoutPositions(parse(markdown));
            const after = withoutPositions(parse(compactMarkdownTables(markdown)));
            expect(after, `${audience}/${name}`).toEqual(before);
            tableCount += tables(before).length;
        }
    }
    expect(tableCount).toBeGreaterThan(5);
    // The long reference's tables keep the same cells, in far fewer characters.
    expect(tables(withoutPositions(parse(compactMarkdownTables(LONG))))).toEqual(tables(withoutPositions(parse(LONG))));
});

it('takes out only cell padding and delimiter dashes, never inside code blocks or around an escaped pipe', () => {
    const markdown = [
        '| Key        | Holds              |',
        '| :--------- | -----------------: |',
        '| `a \\|  b`  | one  two           |',
        '| x  \\|      | `y`                |',
        '',
        'Text  with  spaces | and a pipe.',
        '',
        '```text',
        '| kept       | as is |',
        '| ---------- | ----- |',
        '```',
    ].join('\n');
    expect(compactMarkdownTables(markdown)).toBe(
        [
            '| Key | Holds |',
            '| :--- | ---: |',
            '| `a \\|  b` | one  two |',
            '| x  \\| | `y` |',
            '',
            'Text  with  spaces | and a pipe.',
            '',
            '```text',
            '| kept       | as is |',
            '| ---------- | ----- |',
            '```',
        ].join('\n'),
    );
    expect(withoutPositions(parse(compactMarkdownTables(markdown)))).toEqual(withoutPositions(parse(markdown)));
});

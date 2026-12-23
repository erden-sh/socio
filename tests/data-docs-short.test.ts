/**
 * The short data reference for agents (socio-135): `/docs/data-for-agents-short`
 * arrives whole in one `read_docs` result on a 32,768-token window and every
 * example in it runs; each named section of `/docs/data-for-agents` is one
 * read (`/docs/data-for-agents/<section>`) within the same cap, and together
 * they hold every heading of the long article; an unknown name lists the
 * names. A turn on a window of at most 64k tokens, or with
 * `agent-docs-compact` on whatever its window, is pointed to the short
 * reference; a larger window with the flag off reads the full one.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Context } from 'effect';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';

import { contextBudget, textTokens } from '@socio/foundation/context/budget';
import type { DotTurn } from '@socio/foundation/turns/turn';
import {
    compactAgentDocs,
    DATA_DOCS_PATH,
    DATA_DOCS_SECTION_NAMES,
    DATA_DOCS_SECTIONS,
    DATA_SHORT_DOCS_PATH,
    dataDocsSection,
    FORMAT_HELP,
    FORMAT_HELP_COMPACT,
    markdownHeadings,
    SMALL_CONTEXT_WINDOW,
} from '@socio/shared/dashboards/agent-docs';
import { compactMarkdownTables } from '@socio/shared/text/markdown-tables';

import { agentMcpServer } from '../src/server/agents/mcp-tools.js';
import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { LegacyModuleContext } from '../src/server/composition/base.js';
import { loadDocs } from '../src/server/composition/lifecycle/docs.js';
import { DATA_CHARS } from '../src/server/context/budget.js';
import { levels } from '../src/server/context/compact.js';
import { dashboardDataReads, dashboardsModule } from '../src/server/dashboards/module.js';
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
const SHORT = readFileSync(new URL('user/data-for-agents-short.md', DOCS), 'utf8');
const LONG = readFileSync(new URL('user/data-for-agents.md', DOCS), 'utf8');

/** A tool result's most tokens at the gentlest level on a 32,768-token window (`compactMessages`). */
const CAP_32K = levels(contextBudget({ contextWindow: 32_768 } as never).target)[0]!.capTokens;
/** A tool result's size as compaction counts it. */
const resultTokens = (result: unknown) => textTokens(JSON.stringify(result), DATA_CHARS);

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

/** A socio turn on `window` tokens (none: a turn that doesn't say), with the flag `flag`. */
async function fixture({ flag = false, window }: { flag?: boolean; window?: number } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-data-docs-short-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, edge, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: 'secret-0123456789abcdef-datadocs',
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            featureFlags: { dashboards: true, 'dataset-views': true, 'agent-docs-compact': flag },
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
            { id: 2, region: 'South', status: 'settled', net: 5, paid_on: `${month(-1, 2)}T09:00:00Z` },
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
        ...(window === undefined ? {} : { contextWindow: window }),
    } as unknown as DotTurn;
    const dataTools = dashboardsModule.dotTools!(context, turn) as unknown as Tool[];
    const helpTools = helpDocsModule.dotTools!(context, turn) as unknown as Tool[];
    const callerOf =
        (tools: Tool[]) =>
        (name: string, input: Record<string, unknown> = {}) =>
            tools.find((tool) => tool.name === name)!.execute(input);
    const describe = (module: typeof dashboardsModule, id: string) => {
        const found = module.capabilities!(context, {} as never).find((c) => c.id === id)!;
        return found.describe?.(turn) ?? found.description;
    };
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
    const client = new Client({ name: 'data-docs-test', version: '1' });
    await client.connect(clientSide);
    cleanup.push(() => client.close());
    const mcp = async (name: string, args: Record<string, unknown> = {}) =>
        // oxlint-disable-next-line typescript/no-explicit-any -- a tool's JSON answer, read field by field
        (await client.callTool({ name, arguments: args })).structuredContent as Record<string, any>;
    const toolText = dataTools
        .map((tool) => `${tool.description} ${JSON.stringify(z.toJSONSchema(tool.parameters))}`)
        .join('\n');
    return { dataset: made.id, call: callerOf(dataTools), help: callerOf(helpTools), describe, mcp, toolText };
}

it('fits the short reference in one tool result on a 32,768-token window, examples first', async () => {
    expect(SHORT.length).toBeLessThan(7_000);
    const f = await fixture({ window: 32_768 });
    const read = await f.help('read_docs', { path: DATA_SHORT_DOCS_PATH });
    expect(read).toMatchObject({ outcome: 'found', path: DATA_SHORT_DOCS_PATH });
    expect(resultTokens(read)).toBeLessThanOrEqual(CAP_32K);
    // What `read_docs /docs/data-for-agents` answers on a small window: the same, with a note.
    const instead = await f.help('read_docs', { path: DATA_DOCS_PATH });
    expect(instead).toMatchObject({ outcome: 'found', path: DATA_SHORT_DOCS_PATH, markdown: read.markdown });
    expect(instead.note).toContain(`${DATA_DOCS_PATH}/<section>`);
    expect(resultTokens(instead)).toBeLessThanOrEqual(CAP_32K);
    // A worked example comes before the rules, and every task has one.
    expect(SHORT.indexOf('```json')).toBeLessThan(SHORT.indexOf('## Rules'));
    for (const task of ['## Look at the data', '## Make a dashboard', '## Change a dashboard', '## Make a view']) {
        expect(SHORT.indexOf(task), task).toBeGreaterThan(-1);
        expect(SHORT.indexOf(task), task).toBeLessThan(SHORT.indexOf('## Rules'));
    }
    expect(SHORT).toContain('## Codes');
});

it('runs every example of the short reference: a query, a dashboard, a patch and a view', async () => {
    const f = await fixture({ window: 32_768 });
    const blocks = [...SHORT.matchAll(/```json\n([\s\S]*?)\n```/g)].map(
        (m) => JSON.parse(m[1]!.replaceAll('ds_example', f.dataset)) as Record<string, unknown>,
    );
    const [query, dashboard, patch, view] = blocks;
    expect(blocks).toHaveLength(4);

    const answer = await f.call('preview_query', query!);
    expect(answer).not.toMatchObject({ ok: false });
    expect(answer.rows).toEqual([expect.objectContaining({ region: 'North', net: 10 }), expect.anything()]);

    expect(await f.call('validate_dashboard', dashboard!)).toMatchObject({ ok: true, problems: [] });
    const run = await f.call('preview_dashboard', dashboard!);
    for (const block of run.blocks as Array<{ name: string; status: string }>) {
        expect(block.status, block.name).toBe('ok');
    }
    const created = await f.call('create_dashboard', dashboard!);
    expect(created.dashboard).toMatchObject({ status: 'draft', version: 1 });

    const changed = await f.call('update_dashboard', { ...patch!, id: created.dashboard.id });
    expect(changed.dashboard).toMatchObject({ version: 2 });
    const read = await f.call('read_dashboard', { id: created.dashboard.id });
    expect(read.definition.blocks.this_month.tiles[0].label).toBe('Net revenue');
    // The same patch again, at the old version: the conflict the reference names.
    expect(await f.call('update_dashboard', { ...patch!, id: created.dashboard.id })).toMatchObject({
        outcome: 'conflict',
        code: 'dashboards.conflict',
    });

    expect(await f.call('create_view', view!)).toMatchObject({
        view: { name: 'Biggest orders', visibility: 'personal', version: 1 },
    });
});

it('resolves every named section within one tool result, and together they hold the whole article', async () => {
    const f = await fixture({ window: 32_768 });
    // The short reference lists every name, and only those.
    const listed = SHORT.slice(SHORT.indexOf('## Sections'));
    for (const name of DATA_DOCS_SECTION_NAMES) {
        expect(listed, name).toContain(`\`${name}\``);
    }
    expect([...listed.matchAll(/`([a-z][a-z/-]*)`/g)].map((m) => m[1]).filter((n) => !n.startsWith('/'))).toEqual(
        DATA_DOCS_SECTION_NAMES,
    );
    for (const name of DATA_DOCS_SECTION_NAMES) {
        const path = `${DATA_DOCS_PATH}/${name}`;
        const read = await f.help('read_docs', { path });
        expect(read, name).toMatchObject({ outcome: 'found', path, section: name });
        expect(read.markdown).toBe(compactMarkdownTables(dataDocsSection(LONG, name)!));
        expect(resultTokens(read), name).toBeLessThanOrEqual(CAP_32K);
        // Each heading a section names is in the article.
        for (const title of DATA_DOCS_SECTIONS[name]) {
            expect(read.markdown, `${name}: ${title}`).toContain(` ${title}\n`);
        }
    }
    const covered = new Set(Object.values(DATA_DOCS_SECTIONS).flat());
    for (const { title } of markdownHeadings(LONG)) {
        expect(covered.has(title as never), title).toBe(true);
    }
    // A connected agent reads the same sections.
    expect(await f.mcp('read_docs', { path: `${DATA_DOCS_PATH}/codes` })).toMatchObject({
        outcome: 'found',
        section: 'codes',
        markdown: compactMarkdownTables(dataDocsSection(LONG, 'codes')!),
    });
});

it('answers an unknown section with the names there are', async () => {
    const f = await fixture();
    const answers = [
        await f.help('read_docs', { path: `${DATA_DOCS_PATH}/query` }),
        await f.mcp('read_docs', { path: `${DATA_DOCS_PATH}/query` }),
    ];
    for (const answer of answers) {
        expect(answer).toMatchObject({ outcome: 'not_found', sections: DATA_DOCS_SECTION_NAMES });
        expect(answer.message).toContain('no section "query"');
        for (const name of DATA_DOCS_SECTION_NAMES) {
            expect(answer.message).toContain(name);
        }
    }
    // Sections are a read on any window, and an article that isn't one is still not found.
    const big = await fixture({ window: 262_144 });
    expect(await big.help('read_docs', { path: `${DATA_DOCS_PATH}/patches` })).toMatchObject({ outcome: 'found' });
    expect(await big.help('read_docs', { path: '/docs/no-such-article' })).toMatchObject({ outcome: 'not_found' });
});

it('points a small window to the short reference and a large one to the full article', async () => {
    expect(compactAgentDocs(false, SMALL_CONTEXT_WINDOW)).toBe(true);
    expect(compactAgentDocs(false, SMALL_CONTEXT_WINDOW + 1)).toBe(false);
    expect(compactAgentDocs(false)).toBe(false);
    expect(compactAgentDocs(true, 1_000_000)).toBe(true);

    const short = async (f: Awaited<ReturnType<typeof fixture>>) => {
        const read = await f.help('read_docs', { path: DATA_DOCS_PATH });
        const broken = { definition: { schema: 1, title: 'Broken', sources: {}, blocks: {} } };
        return {
            read: read.path,
            tools: f.toolText.includes(`read_docs ${DATA_SHORT_DOCS_PATH}`),
            dashboards: f.describe(dashboardsModule, 'dashboards').includes(DATA_SHORT_DOCS_PATH),
            docs: f.describe(helpDocsModule, 'docs').includes(DATA_SHORT_DOCS_PATH),
            help: (await f.call('validate_dashboard', broken)).help,
        };
    };
    const SHORT_POINTERS = {
        read: DATA_SHORT_DOCS_PATH,
        tools: true,
        dashboards: true,
        docs: true,
        help: FORMAT_HELP_COMPACT,
    };
    const FULL_POINTERS = { read: DATA_DOCS_PATH, tools: false, dashboards: false, docs: false, help: FORMAT_HELP };
    // Small windows, flag off: the short reference.
    expect(await short(await fixture({ window: 32_768 }))).toEqual(SHORT_POINTERS);
    expect(await short(await fixture({ window: 65_536 }))).toEqual(SHORT_POINTERS);
    // Large windows, flag off: the full article, as before.
    const large = await fixture({ window: 131_072 });
    expect(await short(large)).toEqual(FULL_POINTERS);
    expect((await large.help('read_docs', { path: DATA_DOCS_PATH })).markdown).toBe(LONG);
    // The flag on is enough by itself: a small model that declares 262,144 tokens.
    const declared = await fixture({ flag: true, window: 262_144 });
    expect(await short(declared)).toEqual(SHORT_POINTERS);
    expect((await declared.help('read_docs', { path: DATA_DOCS_PATH })).markdown).toBe(compactMarkdownTables(SHORT));
});

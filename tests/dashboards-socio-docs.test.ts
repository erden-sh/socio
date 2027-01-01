/**
 * Socios read the help docs (CB-452): the format of a query spec, a
 * dashboard definition and a view is written in `/docs/data-for-agents`, and
 * a socio that has `read_docs` can build what a person asks for. Covers the
 * reference's examples (they validate and run), the role filter, a scripted
 * turn from request to draft, and problem texts that say what was expected.
 */
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EventType, type RunAgentInput } from '@ag-ui/core';
import { Context } from 'effect';
import { lastValueFrom, toArray } from 'rxjs';
import { afterEach, expect, it, vi } from 'vitest';

import type { DotTurn } from '@socio/foundation/turns/turn';
import { checkDashboardDefinition, readDashboardDefinition } from '@socio/shared/dashboards/definition';
import { blockDates, checksOtherDates, rangeParam } from '@socio/shared/dashboards/range';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { LegacyModuleContext } from '../src/server/composition/base.js';
import { loadDocs } from '../src/server/composition/lifecycle/docs.js';
import { dashboardsModule, dashboardsService } from '../src/server/dashboards/module.js';
import { parseSpec } from '../src/server/dataspace/query-spec/check.js';
import { HELP_DOCS_TOOL_NAMES, helpDocsModule } from '../src/server/docs/module.js';

import { completion } from './fixtures/model-stream.js';
import { DotAgent } from './helpers/dot-agent.js';
import { makeTestRuntime } from './helpers/test-runtime.js';
import { fixedDay } from './support/fixed-day.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const ARTICLE = readFileSync(new URL('../content/docs/user/data-for-agents.md', import.meta.url), 'utf8');
const PATH = '/docs/data-for-agents';

/** The JSON blocks of the article, with the example dataset's id swapped for a real one. */
const jsonBlocks = (dataset: string) =>
    [...ARTICLE.matchAll(/```json\n([\s\S]*?)\n```/g)].map(
        (m) => JSON.parse(m[1]!.replaceAll('ds_example', dataset)) as Record<string, unknown>,
    );
const dashboardExamples = (dataset: string) =>
    jsonBlocks(dataset).filter((block) => block.schema === 1 && typeof block.blocks === 'object');
const exampleTitled = (dataset: string, title: string) => dashboardExamples(dataset).find((d) => d.title === title)!;

const month = (offset: number, day: number) => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, day)).toISOString().slice(0, 10);
};

/**
 * A model of `contextWindow` tokens (`MODEL_CONTEXT_WINDOW`): large by
 * default, so a socio reads the full article; at 64k or less it reads the
 * short reference first (`data-docs-short.test.ts`).
 */
async function fixture({ contextWindow = 131_072 }: { contextWindow?: number } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-socio-docs-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { store, workspace, platform, edge, config, dispose } = await makeTestRuntime({
        config: {
            apiKey: 'fixture',
            model: 'custom-model',
            baseUrl: 'https://unused.invalid/v1',
            contextWindow,
            sessionSecret: 'secret-0123456789abcdef-sociodocs',
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            featureFlags: { dashboards: true, 'dataset-views': true },
        },
    });
    cleanup.push(dispose);
    for (const user of DEFAULT_MOCK_USERS) {
        workspace.recordUser(user);
    }
    await loadDocs(edge);
    const dot = workspace.dots()[0]!;
    workspace.bindThread('thread', dot.id, 'Data', 'alice');
    const data = platform.data;
    const socio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    const made = data.createDataset('alice', { name: 'Listings' });
    data.setGrant('alice', { dotId: dot.id, datasetId: made.id, access: 'write' });
    await data.write(socio, made.id, {
        op: 'create_table',
        input: {
            table: 'listing_changes',
            columns: [
                { name: 'id', type: 'INTEGER', primaryKey: true },
                { name: 'category', type: 'TEXT' },
                { name: 'changed_on', type: 'DATETIME' },
            ],
        },
    });
    await data.write(socio, made.id, {
        op: 'insert',
        table: 'listing_changes',
        rows: [
            { id: 1, category: 'Price', changed_on: `${month(0, 1)}T09:00:00Z` },
            { id: 2, category: 'Price', changed_on: `${month(0, 1)}T10:00:00Z` },
            { id: 3, category: 'Photos', changed_on: `${month(-1, 15)}T09:00:00Z` },
            { id: 4, category: 'Price', changed_on: `${month(-3, 15)}T09:00:00Z` },
            { id: 5, category: null, changed_on: `${month(-3, 16)}T09:00:00Z` },
        ],
    });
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
    await data.write(socio, made.id, {
        op: 'create_table',
        input: {
            table: 'listings',
            columns: [
                { name: 'id', type: 'INTEGER', primaryKey: true },
                { name: 'categories', type: 'JSON' },
            ],
        },
    });
    await data.write(socio, made.id, {
        op: 'insert',
        table: 'listings',
        rows: [
            { id: 1, categories: '["sports", "outdoor"]' },
            { id: 2, categories: '["outdoor"]' },
            { id: 3, categories: '[]' },
        ],
    });
    const context = Context.get(edge.services, LegacyModuleContext);
    const turnFor = (userId: string) =>
        ({
            dot,
            userId,
            threadId: 'thread-without-spaces',
            channel: false,
            purpose: 'chat',
            check: () => {},
            signal: new AbortController().signal,
            toolNames: () => [],
        }) as unknown as DotTurn;
    type Tool = {
        name: string;
        // oxlint-disable-next-line typescript/no-explicit-any -- a tool's JSON answer, read field by field
        execute: (input: unknown) => Promise<Record<string, any>>;
    };
    const callerOf =
        (tools: Tool[]) =>
        (name: string, input: Record<string, unknown> = {}) =>
            tools.find((tool) => tool.name === name)!.execute(input);
    const data_ = callerOf(dashboardsModule.dotTools!(context, turnFor('alice')) as unknown as Tool[]);
    const helpFor = (userId: string) =>
        callerOf(helpDocsModule.dotTools!(context, turnFor(userId)) as unknown as Tool[]);
    return {
        platform,
        store,
        workspace,
        config,
        dot,
        dataset: made.id,
        call: data_,
        help: helpFor,
        dashboards: dashboardsService(context),
    };
}

it('validates and runs every dashboard and query example of the reference', async () => {
    const f = await fixture();
    const dashboards = dashboardExamples(f.dataset);
    expect(dashboards.map((d) => d.title)).toEqual(['Net sales', 'Listing changes']);
    for (const definition of dashboards) {
        // Each starts with the dashboard's date range, in the shape the page takes as one.
        expect(rangeParam(readDashboardDefinition(definition)!), String(definition.title)).toBeDefined();
        expect(checkDashboardDefinition(definition), String(definition.title)).toMatchObject({ ok: true });
        expect(await f.call('validate_dashboard', { definition }), String(definition.title)).toMatchObject({
            ok: true,
            problems: [],
        });
        const run = await f.call('preview_dashboard', { definition });
        expect(run.blocks.length, String(definition.title)).toBeGreaterThan(0);
        for (const block of run.blocks as Array<{ name: string; status: string }>) {
            expect(block.status, `${definition.title}: ${block.name}`).toBe('ok');
        }
    }
    // The request of the example: this month against last, a monthly bar and the top categories.
    const run = await f.call('preview_dashboard', { definition: exampleTitled(f.dataset, 'Listing changes') });
    const byName = Object.fromEntries(
        (run.blocks as Array<{ name: string; sample?: unknown[] }>).map((b) => [b.name, b]),
    );
    expect(byName.this_month!).toMatchObject({ rows: 1 });
    expect(byName.top_categories!.sample![0]).toMatchObject({ category: 'Price' });

    // The query spec example is a well-formed spec; run against the table, its fields exist.
    const spec = jsonBlocks(f.dataset).find((b) => b.groupBy && b.source)!;
    expect(parseSpec(spec).problems).toEqual([]);

    // The grouping by element example counts a listing under each of its categories, top first.
    const byElement = jsonBlocks(f.dataset).find(
        (b) => (b.source as { table?: string } | undefined)?.table === 'listings',
    )!;
    const top = await f.call('preview_query', { spec: byElement });
    expect(top.rows.map((r: Record<string, unknown>) => [r.categories, r.listings])).toEqual([
        ['outdoor', 2],
        ['sports', 1],
        [null, 1],
    ]);
});

it('reads the help docs as the turn’s person: a member never reads an admin-only article', async () => {
    const f = await fixture();
    expect(HELP_DOCS_TOOL_NAMES).toEqual(['list_docs', 'search_docs', 'read_docs']);
    const capability = helpDocsModule.capabilities?.({} as never, {} as never) ?? [];
    expect(capability.map((c) => [c.id, c.label, c.tools])).toEqual([['docs', 'Help docs', HELP_DOCS_TOOL_NAMES]]);
    expect(f.platform.flags.toolsOff('bob').has('read_docs')).toBe(false);

    const member = f.help('bob');
    const read = await member('read_docs', { path: PATH });
    expect(read).toMatchObject({ outcome: 'found', path: PATH });
    expect(read.markdown).toContain('Make a monthly chart, a month against last month and a top list');
    expect((await member('list_docs')).articles.map((a: { url: string }) => a.url)).toContain(PATH);
    expect((await member('search_docs', { query: 'dashboard definition' })).results.length).toBeGreaterThan(0);

    // An admin-only article: in the admin's list, not the member's, and the member's read says not found.
    const adminOnly = f.platform
        .docs!.list('admin')
        .find((a) => !f.platform.docs!.list('member').some((m) => m.url === a.url))!;
    expect(adminOnly).toBeDefined();
    expect((await member('list_docs')).articles.map((a: { url: string }) => a.url)).not.toContain(adminOnly.url);
    expect(await member('read_docs', { path: adminOnly.url })).toMatchObject({ outcome: 'not_found' });
    expect(await f.help('alice')('read_docs', { path: adminOnly.url })).toMatchObject({ outcome: 'found' });
    // An unknown person reads as a member, never as an admin.
    expect(await f.help('nobody')('read_docs', { path: adminOnly.url })).toMatchObject({ outcome: 'not_found' });
});

const toolCall = (name: string, args: unknown, id: string) =>
    completion(
        {
            role: 'assistant',
            tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
        },
        'tool_calls',
    );

it('builds the dashboard of a request from the article’s example, and the person sees the draft', async () => {
    const f = await fixture();
    const definition = exampleTitled(f.dataset, 'Listing changes');
    const network = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(toolCall('list_data_sources', {}, 'sources'))
        .mockResolvedValueOnce(toolCall('read_docs', { path: PATH }, 'docs'))
        .mockResolvedValueOnce(toolCall('validate_dashboard', { definition }, 'validate'))
        .mockResolvedValueOnce(toolCall('create_dashboard', { definition }, 'create'))
        .mockResolvedValueOnce(
            completion({ role: 'assistant', content: 'I made a draft dashboard: Listing changes.' }),
        );
    const agent = new DotAgent(f.store, f.workspace, f.config, f.dot.id, false, undefined, {
        extensions: f.platform.dotExtensions,
    });
    const input: RunAgentInput = {
        threadId: 'thread',
        runId: 'run-docs',
        state: {},
        context: [],
        messages: [
            {
                id: 'user',
                role: 'user',
                content:
                    'Make me a dashboard over Listings: changes per month as a bar chart, a tile with this month’s total against last month, and a table of the top categories.',
            },
        ],
        tools: [],
        forwardedProps: {},
    };
    const events = await lastValueFrom(agent.run(input).pipe(toArray()));
    expect(events.map((e) => e.type)).not.toContain(EventType.RUN_ERROR);
    const first = JSON.parse(String(network.mock.calls[0]![1]?.body)) as {
        tools: Array<{ function: { name: string } }>;
    };
    expect(first.tools.map((t) => t.function.name)).toEqual(
        expect.arrayContaining(['read_docs', 'list_docs', 'search_docs', 'validate_dashboard', 'create_dashboard']),
    );
    const out = Object.fromEntries(
        events
            .filter((e) => e.type === EventType.TOOL_CALL_RESULT)
            .map((e) => {
                const r = e as unknown as { toolCallId: string; content: string };
                return [r.toolCallId, JSON.parse(r.content)];
            }),
    );
    expect(out.docs.markdown).toContain('"title": "Listing changes"');
    expect(out.validate).toMatchObject({ ok: true, problems: [] });
    expect(out.create.dashboard).toMatchObject({ title: 'Listing changes', status: 'draft', version: 1 });
    // The person sees the draft, and no one else does.
    const listed = (await f.dashboards.list('alice')).dashboards;
    expect(listed.map((d) => [d.id, d.title, d.status])).toEqual([
        [out.create.dashboard.id, 'Listing changes', 'draft'],
    ]);
    expect((await f.dashboards.list('bob')).dashboards).toEqual([]);
});

it('gives a dashboard a date range by the article’s recipe, and the person switches it', async () => {
    fixedDay();
    const f = await fixture();
    // The recipe's dashboard as it was: the same blocks over fixed dates, a check, no parameters.
    const before = structuredClone(exampleTitled(f.dataset, 'Listing changes')) as Record<string, any>; // oxlint-disable-line typescript/no-explicit-any -- edited by path
    delete before.parameters;
    before.blocks.per_month.query.window = 'trailing_12_months';
    before.blocks.top_categories.query.window = 'trailing_12_months';
    before.blocks.top_categories.unverifiedWhen = ['has_category'];
    before.checks = [
        {
            name: 'has_category',
            label: 'Every change has a category',
            count: {
                source: 'changes',
                where: { field: 'category', op: 'is_empty' },
                time: { field: 'changed_on' },
                window: 'trailing_12_months',
                expect: 'zero',
            },
        },
    ];
    const { dashboard } = await f.call('create_dashboard', { definition: before });
    // The patch as the article prints it, only the dashboard's id its own.
    const recipe = jsonBlocks(f.dataset).find((block) => JSON.stringify(block.patch)?.includes('"/parameters"'))!;
    const recipePath = `${PATH}/examples/date-range`;
    vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(toolCall('read_docs', { path: recipePath }, 'docs'))
        .mockResolvedValueOnce(toolCall('read_dashboard', { id: dashboard.id }, 'read'))
        .mockResolvedValueOnce(toolCall('preview_dashboard', { id: dashboard.id }, 'preview'))
        .mockResolvedValueOnce(toolCall('update_dashboard', { ...recipe, id: dashboard.id }, 'update'))
        .mockResolvedValueOnce(completion({ role: 'assistant', content: 'Listing changes has a date range now.' }));
    const agent = new DotAgent(f.store, f.workspace, f.config, f.dot.id, false, undefined, {
        extensions: f.platform.dotExtensions,
    });
    const was = await f.dashboards.run('alice', dashboard.id, {});
    const input: RunAgentInput = {
        threadId: 'thread',
        runId: 'run-range',
        state: {},
        context: [],
        messages: [{ id: 'user', role: 'user', content: 'Give this dashboard a date range.' }],
        tools: [],
        forwardedProps: {},
    };
    const events = await lastValueFrom(agent.run(input).pipe(toArray()));
    expect(events.map((e) => e.type)).not.toContain(EventType.RUN_ERROR);
    const out = Object.fromEntries(
        events
            .filter((e) => e.type === EventType.TOOL_CALL_RESULT)
            .map((e) => {
                const r = e as unknown as { toolCallId: string; content: string };
                return [r.toolCallId, JSON.parse(r.content)];
            }),
    );
    expect(out.docs).toMatchObject({ outcome: 'found', section: 'examples/date-range' });
    // One read has the rules the recipe sorts by, not only the steps.
    for (const rule of [
        "A comparison by `windows`, which can't follow",
        'Leave a check with `"onFail": "block"` on its own dates',
    ]) {
        expect(out.docs.markdown).toContain(rule);
    }
    expect(out.update.dashboard).toMatchObject({ id: dashboard.id, status: 'draft', version: 2 });

    // The person opens it: it has the control, and its default leaves every figure as it was.
    const saved = readDashboardDefinition(
        (await f.dashboards.read('alice', dashboard.id)).answer.dashboard.definition,
    )!;
    expect(rangeParam(saved)).toMatchObject({ default: 'trailing_12_months' });
    const rows = (run: typeof was, name: string) => {
        const answer = run.blocks[name]!;
        return answer.status === 'ok' ? answer.result.rows : answer.status;
    };
    const check = (run: typeof was) => run.checks.find((one) => one.name === 'has_category')!;
    const opened = await f.dashboards.run('alice', dashboard.id, {});
    for (const name of Object.keys(saved.blocks)) {
        expect(rows(opened, name), name).toEqual(rows(was, name));
    }
    expect(check(opened)).toMatchObject({ status: 'fail', unmatched: 1 });

    // They switch to last month, whose one change is in Photos: what follows moves, the comparison doesn't.
    const lastMonth = { between: [month(-1, 1), month(0, 0)] as [string, string] };
    const switched = await f.dashboards.run('alice', dashboard.id, { params: { range: lastMonth } });
    expect(rows(switched, 'top_categories')).toMatchObject([{ values: { category: 'Photos', changes: 1 } }]);
    expect(rows(switched, 'per_month')).toMatchObject([{ values: { changes: 1 } }]);
    expect(rows(switched, 'this_month')).toEqual(rows(was, 'this_month'));
    expect(check(switched)).toMatchObject({ status: 'pass', unmatched: 0 });
    // And the page says which one kept its dates.
    expect(blockDates(saved, 'this_month', switched.params)).toBe('this_month');
    expect(blockDates(saved, 'top_categories', switched.params)).toBe('range');
    expect(checksOtherDates(saved, ['has_category'], switched.params)).toBe(false);
});

it('sends a socio on a small window to the short reference, then a section of the long one', async () => {
    const f = await fixture({ contextWindow: 32_768 });
    const network = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(toolCall('read_docs', { path: PATH }, 'docs'))
        .mockResolvedValueOnce(toolCall('read_docs', { path: `${PATH}/examples/monthly-chart` }, 'section'))
        .mockResolvedValueOnce(completion({ role: 'assistant', content: 'I read the format.' }));
    const agent = new DotAgent(f.store, f.workspace, f.config, f.dot.id, false, undefined, {
        extensions: f.platform.dotExtensions,
    });
    const input: RunAgentInput = {
        threadId: 'thread',
        runId: 'run-small',
        state: {},
        context: [],
        messages: [{ id: 'user', role: 'user', content: 'Make me a dashboard over Listings.' }],
        tools: [],
        forwardedProps: {},
    };
    const events = await lastValueFrom(agent.run(input).pipe(toArray()));
    expect(events.map((e) => e.type)).not.toContain(EventType.RUN_ERROR);
    expect(network).toHaveBeenCalledTimes(3);
    const out = Object.fromEntries(
        events
            .filter((e) => e.type === EventType.TOOL_CALL_RESULT)
            .map((e) => {
                const r = e as unknown as { toolCallId: string; content: string };
                return [r.toolCallId, JSON.parse(r.content)];
            }),
    );
    expect(out.docs).toMatchObject({ outcome: 'found', path: '/docs/data-for-agents-short' });
    expect(out.docs.markdown).toContain('## Sections');
    expect(out.section).toMatchObject({ outcome: 'found', section: 'examples/monthly-chart' });
    expect(out.section.markdown).toContain('"title": "Listing changes"');
});

it('says what was expected at the path of each common shape mistake, and where to read the format', async () => {
    const f = await fixture();
    const source = { dataset: f.dataset, table: 'listing_changes' };
    const valid = () => structuredClone(exampleTitled(f.dataset, 'Listing changes')) as Record<string, any>; // oxlint-disable-line typescript/no-explicit-any -- edited by path
    const problemsOf = async (definition: unknown) => {
        const answer = await f.call('validate_dashboard', { definition });
        expect(answer.ok).toBe(false);
        expect(answer.help).toMatch(/read_docs \/docs\/data-for-agents/);
        return answer.problems as Array<{ path: string; message: string }>;
    };
    const at = (problems: Array<{ path: string; message: string }>, path: string) => {
        const found = problems.find((p) => p.path === path);
        expect(found, `${path} in ${JSON.stringify(problems)}`).toBeDefined();
        expect(found!.message).not.toMatch(/^Invalid input\.?$/);
        return found!.message;
    };

    const noLayout = valid();
    delete noLayout.layout;
    expect(at(await problemsOf(noLayout), '$.layout')).toMatch(/"rows"/);

    const noQuery = valid();
    delete noQuery.blocks.per_month.query;
    expect(at(await problemsOf(noQuery), '$.blocks.per_month.query')).toMatch(/query spec.*"source"/);

    const bareMeasure = valid();
    bareMeasure.blocks.per_month.query.measures = ['count'];
    const measure = at(await problemsOf(bareMeasure), '$.blocks.per_month.query.measures[0]');
    expect(measure).toMatch(/measure object/);
    expect(measure).toMatch(/"op"/);
    expect(measure).toMatch(/received string/);

    const wrongOp = valid();
    wrongOp.blocks.per_month.query.measures = [{ name: 'changes', op: 'total' }];
    expect(at(await problemsOf(wrongOp), '$.blocks.per_month.query.measures[0].op')).toMatch(
        /expected one of .*count_distinct/,
    );

    const unknownType = valid();
    unknownType.blocks.per_month.type = 'pie';
    expect(at(await problemsOf(unknownType), '$.blocks.per_month.type')).toMatch(/Expected 'tiles' \| 'bar'/);

    // A preview of the same mistakes, and a spec of preview_query, point to the reference too.
    const preview = await f.call('preview_dashboard', { definition: noQuery });
    expect(preview).toMatchObject({ outcome: 'error', help: expect.stringMatching(/read_docs/) });
    const created = await f.call('create_dashboard', { definition: noLayout });
    expect(created).toMatchObject({ outcome: 'error', help: expect.stringMatching(/read_docs/) });

    // A spec that fails the schema: its paths say what was expected, never a bare "Invalid input".
    const spec = await f.call('preview_query', { spec: { source, measures: ['count'], groupBy: ['category'] } });
    expect(spec).toMatchObject({ ok: false, help: expect.stringMatching(/read_docs \/docs\/data-for-agents/) });
    const specProblems = spec.problems as Array<{ path: string; message: string }>;
    expect(at(specProblems, '$.measures[0]')).toMatch(/measure object.*received string "count"/);
    expect(at(specProblems, '$.groupBy[0]')).toMatch(/grouping object/);
    const badSource = await f.call('preview_query', {
        spec: { source: 'listing_changes', measures: [{ name: 'n', op: 'count' }] },
    });
    expect(at(badSource.problems, '$.source')).toMatch(/"dataset".*"table"/);
    for (const problem of [...specProblems, ...badSource.problems]) {
        expect(problem.message).not.toBe('Invalid input');
    }
    // A key a spec doesn't have (the tool once advertised `limit`) is named.
    const limited = await f.call('preview_query', {
        spec: { source, measures: [{ name: 'n', op: 'count' }], limit: 5 },
    });
    expect(limited.problems[0]).toMatchObject({ code: 'unrecognized_keys', message: expect.stringContaining('limit') });
});

it('has hints whose suggested shapes validate, and a count with a field still counts non-empty values', async () => {
    const f = await fixture();
    const source = { dataset: f.dataset, table: 'listing_changes' };
    const spec = (measures: unknown[]) => ({ source, measures });
    // Each shape the measure hint offers is accepted.
    for (const measure of [
        { name: 'n', op: 'count' },
        { name: 'n', op: 'count', field: 'category' },
        { name: 'd', op: 'count_distinct', field: 'category' },
        { name: 'e', expr: { div: ['n', 'n'] } },
    ]) {
        const extra = 'expr' in measure ? [{ name: 'n', op: 'count' }] : [];
        expect(
            await f.call('preview_query', { spec: spec([...extra, measure]) }),
            JSON.stringify(measure),
        ).not.toMatchObject({
            ok: false,
        });
    }
    // The hint says count takes an optional field, and the source hint never offers a block there.
    const hints = (await f.call('preview_query', { spec: spec(['count']) })).problems[0].message as string;
    expect(hints).toContain('"field"?');
    expect(hints).toContain('count takes an optional "field"');
    const badSource = await f.call('preview_query', { spec: { source: 'x', measures: [{ name: 'n', op: 'count' }] } });
    expect(badSource.problems[0].message).toMatch(/at the "query" of the block, not here/);
    // A block's query may be { block }, as the hint says; { source: { block } } fails.
    const definition = structuredClone(exampleTitled(f.dataset, 'Listing changes')) as Record<string, any>; // oxlint-disable-line typescript/no-explicit-any -- edited by path
    definition.blocks.copy = { ...definition.blocks.per_month, title: 'Copy', query: { block: 'per_month' } };
    definition.layout.rows.push({ blocks: ['copy'] });
    expect(checkDashboardDefinition(definition)).toMatchObject({ ok: true });
    definition.blocks.copy.query = { source: { block: 'per_month' } };
    expect(checkDashboardDefinition(definition).ok).toBe(false);
    // Count with a field counts the rows where it is filled; without, every row.
    const rows = async (measure: object) =>
        (await f.call('preview_query', { spec: spec([{ name: 'n', ...measure }]) })).rows[0].n;
    expect(await rows({ op: 'count' })).toBe(5);
    expect(await rows({ op: 'count', field: 'category' })).toBe(4);
});

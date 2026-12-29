import { readFileSync } from 'node:fs';

import type { RunAgentInput } from '@ag-ui/client';
import { defineTool } from '@copilotkit/runtime/v2';
import { lastValueFrom, toArray } from 'rxjs';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { READ_ONLY_TEXT_CALL_TOOLS, textCallNotRun, textToolCalls } from '@socio/foundation/turns/text-tool-calls';
import { valueFromText } from '@socio/foundation/turns/text-values';

import { checkToolInput, toolInputRepair } from '../src/server/turns/tool-input-repair.js';

import { completion, completionStream } from './fixtures/model-stream.js';
import { DotAgent } from './helpers/dot-agent.js';
import { LocalAgentRunner } from './helpers/runners.js';
import { Store, WorkspaceStore } from './helpers/stores.js';
import { testDatabase } from './helpers/test-database.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const SECRET = 'the-merger-plan';

/** A data tool shaped like the socios' `data_query`: two optional fields. */
const query = z.object({
    dataset: z.string().min(1),
    sql: z.string().min(1),
    params: z
        .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
        .max(100)
        .optional(),
    maxRows: z.number().int().min(1).max(500).optional(),
});
const lookup = z.object({ ref: z.string().min(1), query: z.string().optional(), offset: z.number().int().optional() });

/** A socio with `query_rows`, `recall` (read-only) and `create_dashboard` (writes), and `tool-call-recovery` on or off for its person. */
function fixture(recovery: boolean) {
    const ran: Array<{ tool: string; args: unknown }> = [];
    const tools = [
        defineTool({
            name: 'query_rows',
            description: 'Run a read-only query.',
            parameters: query,
            execute: async (args) => {
                ran.push({ tool: 'query_rows', args });
                return { columns: ['n'], rows: [[1]] };
            },
        }),
        defineTool({
            name: 'recall',
            description: 'Look up an earlier result.',
            parameters: lookup,
            execute: async (args) => {
                ran.push({ tool: 'recall', args });
                return { text: 'found' };
            },
        }),
        defineTool({
            name: 'create_dashboard',
            description: 'Create a dashboard draft.',
            parameters: z.object({ title: z.string().min(1) }),
            execute: async (args) => {
                ran.push({ tool: 'create_dashboard', args });
                return { id: 'dash-1' };
            },
        }),
    ];
    const store = new Store(testDatabase());
    const workspace = new WorkspaceStore(testDatabase());
    const runner = new LocalAgentRunner(testDatabase());
    cleanup.push(
        () => runner.close(),
        () => workspace.close(),
        () => store.close(),
    );
    const dot = workspace.dots()[0];
    workspace.bindThread('thread', dot.id, 'Recovery', 'owner');
    const flagOn = vi.fn((key: string) => recovery && key === 'tool-call-recovery');
    const agent = new DotAgent(
        store,
        workspace,
        { apiKey: 'fixture', model: 'custom-model', baseUrl: 'https://unused.invalid/v1' },
        dot.id,
        false,
        undefined,
        { extensions: { tools: () => tools, flagOn } },
    );
    const input: RunAgentInput = {
        threadId: 'thread',
        runId: 'run',
        state: {},
        context: [],
        messages: [{ id: 'user', role: 'user', content: `Count ${SECRET}.` }],
        tools: [],
        forwardedProps: {},
    };
    agent.threadId = input.threadId;
    agent.setMessages(input.messages);
    const run = () => lastValueFrom(runner.run({ threadId: 'thread', agent, input }).pipe(toArray()));
    return { ran, runner, run, flagOn };
}

const call = (index: number, id: string, name: string, args: unknown) => ({
    index,
    id,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
});

const body = (fetch: { mock: { calls: unknown[][] } }, request: number) =>
    JSON.parse(String((fetch.mock.calls[request][1] as RequestInit | undefined)?.body)) as {
        tools?: Array<{ function: { name: string; parameters: Record<string, unknown>; strict?: boolean } }>;
        messages: Array<{ role: string; content?: string; tool_call_id?: string; tool_calls?: unknown[] }>;
    };

const toolResults = (request: ReturnType<typeof body>) =>
    Object.fromEntries(request.messages.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m.content]));

/** The text the person saw, from the run's events. */
const shownText = (events: Array<{ type: string; delta?: unknown }>) =>
    events
        .filter((event) => event.type === 'TEXT_MESSAGE_CONTENT' || event.type === 'TEXT_MESSAGE_CHUNK')
        .map((event) => (typeof event.delta === 'string' ? event.delta : ''))
        .join('');

it('sends optional fields as optional only with tool-call-recovery; the strict form lists every field as required', async () => {
    for (const recovery of [false, true]) {
        const f = fixture(recovery);
        const fetch = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(completion({ role: 'assistant', content: 'Nothing to do.' }));
        await f.run();
        const tool = body(fetch, 0).tools!.find((candidate) => candidate.function.name === 'query_rows')!;
        const { properties, required } = tool.function.parameters as {
            properties: Record<string, { type?: unknown }>;
            required: string[];
        };
        if (recovery) {
            expect(tool.function.strict).toBe(false);
            expect(required).toEqual(['dataset', 'sql']);
            expect(properties.params.type).toBe('array');
            expect(properties.maxRows.type).toBe('integer');
        } else {
            // What the library sends today: strict, every field required, the
            // optional ones nullable.
            expect(tool.function.strict).toBe(true);
            expect(required).toEqual(['dataset', 'sql', 'params', 'maxRows']);
            expect(properties.params.type).toEqual(['array', 'null']);
        }
        vi.restoreAllMocks();
    }
});

it('reads JSON text where the schema wants an array or object unless told not to', async () => {
    const sent = { dataset: 'sales', sql: 'SELECT 1', params: '[]', maxRows: '10' };
    // Turned off: the number is read, the array is not, so nothing is repaired.
    const plain = await checkToolInput(query, sent, { structured: false });
    expect(plain.valid).toBe(false);
    expect(plain).not.toHaveProperty('repaired');
    expect(await checkToolInput(query, sent)).toMatchObject({
        valid: false,
        repaired: {
            input: { dataset: 'sales', sql: 'SELECT 1', params: [], maxRows: 10 },
            repairs: [{ path: ['maxRows'], from: '10', to: 10 }],
            parsed: [['params']],
            structured: [{ path: ['params'], kind: 'array', value: [] }],
        },
    });
    const nested = z.object({ filter: z.object({ field: z.string() }).nullable() });
    expect(await checkToolInput(nested, { filter: '{"field":"a"}' }, { structured: true })).toMatchObject({
        repaired: { input: { filter: { field: 'a' } }, parsed: [['filter']] },
    });
    // Never JSON of the other kind, a cut-off text, or a field that takes text.
    for (const [schema, input] of [
        [query, { dataset: 'sales', sql: 'SELECT 1', params: '{}' }],
        [query, { dataset: 'sales', sql: 'SELECT 1', params: '[1,' }],
        [nested, { filter: '[]' }],
        [z.object({ value: z.union([z.string(), z.array(z.string())]) }), { value: 42 }],
    ] as const) {
        const check = await checkToolInput(schema as z.ZodType, input, { structured: true });
        expect(check.valid === false && check.repaired).toBeUndefined();
    }
});

it('words a failed input for the model, field by field, without its values', async () => {
    const check = await checkToolInput(
        query,
        { dataset: SECRET, params: `${SECRET} text`, maxRows: 'ten' },
        { structured: true, explain: 'query_rows' },
    );
    expect(check.valid === false && check.error).toBe(
        [
            'The input of this query_rows call did not match its schema, so the tool did not run. Fix these fields and call it again:',
            '- sql: required; send a string in quotes',
            '- params: send a JSON array such as [], not a string',
            '- maxRows: send a number without quotes, not a string',
        ].join('\n'),
    );
    expect(check.valid === false && check.error).not.toContain(SECRET);
    // Limits and options come from the schema's structured issue, never its message.
    const limited = z.object({
        mode: z.enum(['fast', 'full']),
        tags: z.array(z.string()).max(2),
        name: z.string().min(3),
    });
    const words = await checkToolInput(
        limited,
        { mode: SECRET, tags: ['a', 'b', 'c'], name: 'x' },
        { structured: true, explain: 'tag_rows' },
    );
    expect(words.valid === false && words.error).toContain('- mode: send one of "fast", "full"');
    expect(words.valid === false && words.error).toContain('- tags: send at most 2 items');
    expect(words.valid === false && words.error).toContain('- name: send at least 3 characters');
    expect(words.valid === false && words.error).not.toContain(SECRET);
    // Without it, the library's own error stands.
    const plain = await checkToolInput(query, { dataset: SECRET });
    expect(plain.valid === false && plain.error).toBeUndefined();
});

it('never words a custom check’s message, which may hold the rejected value', async () => {
    const dated = z.object({
        when: z.string().refine((value) => /^\d{4}-\d{2}-\d{2}$/.test(value), {
            error: (issue) => `Invalid date: ${String(issue.input)}`,
        }),
        code: z.string().superRefine((value, ctx) => {
            ctx.addIssue({ code: 'custom', message: `Unknown code ${value}` });
        }),
        id: z.string().regex(/^[a-z]+$/, { error: (issue) => `Bad id ${String(issue.input)}` }),
    });
    const check = await checkToolInput(
        dated,
        { when: `${SECRET}-date`, code: `${SECRET}-code`, id: `${SECRET}-ID` },
        { structured: true, explain: 'book_slot' },
    );
    const error = check.valid === false ? check.error : undefined;
    expect(error).toBe(
        [
            'The input of this book_slot call did not match its schema, so the tool did not run. Fix these fields and call it again:',
            "- when: not accepted; check the tool's description for its format",
            "- code: not accepted; check the tool's description for its format",
            "- id: not accepted; check the tool's description for its format",
        ].join('\n'),
    );
    expect(error).not.toContain(SECRET);
});

it('runs a call whose optional fields came as text, logging field names only (tool-call-recovery)', async () => {
    const f = fixture(true);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetch = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
            completionStream(
                [
                    {
                        role: 'assistant',
                        tool_calls: [
                            call(0, 'c1', 'query_rows', { dataset: 'sales', sql: SECRET, params: '[]', maxRows: '10' }),
                            call(1, 'c2', 'query_rows', { dataset: 'sales', sql: SECRET, params: 'none' }),
                        ],
                    },
                ],
                'tool_calls',
            ),
        )
        .mockResolvedValueOnce(completion({ role: 'assistant', content: 'One row.' }));
    await f.run();
    expect(f.ran).toEqual([{ tool: 'query_rows', args: { dataset: 'sales', sql: SECRET, params: [], maxRows: 10 } }]);
    const results = toolResults(body(fetch, 1));
    expect(results.c1).toContain('"rows"');
    expect(results.c2).toContain('params: send a JSON array such as [], not a string');
    const logged = errors.mock.calls.flat().map(String).join('\n');
    expect(logged).toContain(
        'Model tool call query_rows (c1): repaired input (values sent as text); maxRows: text read as a number; params: JSON text read as an array, now []',
    );
    expect(logged).not.toContain(SECRET);
    const trace = f.runner.runTrace('run')!.trace!;
    expect(trace.toolInputs).toEqual([
        expect.objectContaining({ callId: 'c1', repaired: true, parsed: [['params']] }),
        expect.objectContaining({ callId: 'c2', repaired: false }),
    ]);
    expect(JSON.stringify(trace)).not.toContain(SECRET);
});

it('reads inputs sent as text without tool-call-recovery, and leaves the library’s error for the rest', async () => {
    const f = fixture(false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetch = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
            completion(
                {
                    role: 'assistant',
                    tool_calls: [
                        call(0, 'c1', 'query_rows', { dataset: 'sales', sql: 'SELECT 1', params: '[]', maxRows: '10' }),
                        call(1, 'c2', 'query_rows', { dataset: 'sales', sql: 'SELECT 1', params: '[1,' }),
                    ],
                },
                'tool_calls',
            ),
        )
        .mockResolvedValueOnce(completion({ role: 'assistant', content: 'One row.' }));
    await f.run();
    expect(f.ran).toEqual([
        { tool: 'query_rows', args: { dataset: 'sales', sql: 'SELECT 1', params: [], maxRows: 10 } },
    ]);
    const results = toolResults(body(fetch, 1));
    expect(JSON.parse(results.c1!)).toMatchObject({
        rows: [[1]],
        coerced: ['maxRows: text read as a number', 'params: JSON text read as an array'],
    });
    expect(results.c2).toContain('Input validation failed for tool query_rows');
});

const xmlBlock = [
    '<tool_call>',
    '<function=recall>',
    '<parameter=ref>',
    'call_1',
    '</parameter>',
    '<parameter=offset>',
    '3208',
    '</parameter>',
    '</function>',
    '</tool_call>',
].join('\n');

it('reads complete tool_call blocks of known tools, in both forms, and leaves the rest as text', () => {
    const tools = [
        { name: 'recall', inputSchema: z.toJSONSchema(lookup) },
        { name: 'query_rows', inputSchema: z.toJSONSchema(query) },
    ];
    expect(textToolCalls(`Let me check.\n\n${xmlBlock}`, tools)).toEqual({
        calls: [{ name: 'recall', input: { ref: 'call_1', offset: 3208 } }],
        text: 'Let me check.\n\n',
    });
    const json = '<tool_call>{"name": "query_rows", "arguments": {"dataset": "sales", "sql": "SELECT 1"}}</tool_call>';
    // Blocks that end the reply, with only whitespace between them.
    expect(textToolCalls(`Two.\n${json}\n\n${json}\n`, tools)).toEqual({
        calls: [expect.objectContaining({ name: 'query_rows' }), expect.objectContaining({ name: 'query_rows' })],
        text: 'Two.\n\n\n\n',
    });
    // A block followed by more text is an example, and so is one ahead of it.
    expect(textToolCalls(`${json} and ${json}`, tools).calls).toEqual([]);
    expect(textToolCalls(`${json}\nThat is the format.`, tools).calls).toEqual([]);
    // Arguments as a JSON string are read too.
    expect(
        textToolCalls('<tool_call>{"name": "recall", "arguments": "{\\"ref\\": \\"x\\"}"}</tool_call>', tools).calls,
    ).toEqual([{ name: 'recall', input: { ref: 'x' } }]);
    for (const text of [
        // Cut off.
        xmlBlock.slice(0, -3),
        // A tool the round doesn't have.
        xmlBlock.replace('recall', 'drop_table'),
        // Text inside the function that is no parameter.
        xmlBlock.replace('</function>', 'and more\n</function>'),
        // The same parameter twice.
        xmlBlock.replace('<parameter=offset>', '<parameter=ref>'),
        // JSON with other keys, or not JSON.
        '<tool_call>{"name": "recall", "arguments": {}, "extra": 1}</tool_call>',
        '<tool_call>{"name": "recall", "arguments": {</tool_call>',
    ]) {
        expect(textToolCalls(text, tools)).toEqual({ calls: [], text });
    }
});

it('reads a written parameter as its schema wants it, only without doubt', () => {
    expect(valueFromText('42', { type: 'integer' })).toBe(42);
    expect(valueFromText('4.5', { type: 'integer' })).toBe('4.5');
    expect(valueFromText('true', { type: 'boolean' })).toBe(true);
    expect(valueFromText('[1, 2]', { type: ['array', 'null'] })).toEqual([1, 2]);
    expect(valueFromText('{"a": 1}', { type: 'object' })).toEqual({ a: 1 });
    expect(valueFromText('42', { type: 'string' })).toBe('42');
    expect(valueFromText('42', { type: ['string', 'number'] })).toBe('42');
    expect(valueFromText('42', { anyOf: [{ type: 'number' }, { type: 'string' }] })).toBe('42');
    expect(valueFromText('42', undefined)).toBe('42');
});

it('turns a tool call written as text into a real call, and the turn goes on (tool-call-recovery)', async () => {
    const f = fixture(true);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetch = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
            completionStream(
                [
                    { role: 'assistant', content: 'Let me look.\n\n<tool' },
                    { content: xmlBlock.slice(5, 40) },
                    { content: xmlBlock.slice(40) },
                ],
                'stop',
            ),
        )
        .mockResolvedValueOnce(completion({ role: 'assistant', content: 'Found it.' }));
    const events = await f.run();
    expect(f.ran).toEqual([{ tool: 'recall', args: { ref: 'call_1', offset: 3208 } }]);
    expect(fetch).toHaveBeenCalledTimes(2);
    const next = body(fetch, 1);
    const asked = next.messages.find((m) => m.role === 'assistant' && m.tool_calls?.length);
    expect(asked?.tool_calls).toEqual([
        expect.objectContaining({ function: { name: 'recall', arguments: '{"ref":"call_1","offset":3208}' } }),
    ]);
    expect(shownText(events as never)).toBe('Let me look.\n\nFound it.');
    expect(errors.mock.calls.flat().join('\n')).toMatch(
        /Model tool call recall \(call_text_\w+_1\): written as text; recovered as a tool call/,
    );
});

const jsonBlock = '<tool_call>{"name": "recall", "arguments": {"ref": "call_1"}}</tool_call>';

it('never runs a tool call a reply shows as an example: fenced, quoted, inline, in a comment or followed by text', () => {
    const tools = [{ name: 'recall', inputSchema: z.toJSONSchema(lookup) }];
    for (const text of [
        `Here is the format, do not run it:\n\n\`\`\`xml\n${xmlBlock}\n\`\`\``,
        `As JSON:\n~~~json\n${jsonBlock}\n~~~\n`,
        // A fence the reply never closed.
        `As XML:\n\`\`\`\n${xmlBlock}`,
        `> ${jsonBlock}`,
        `Quoted:\n> ${xmlBlock.split('\n').join('\n> ')}`,
        `Write it inline: \`${jsonBlock}\``,
        `An inline span over lines: \`\n${jsonBlock}\n\``,
        `<!-- an example\n${jsonBlock}\n-->`,
        `<!--\n${jsonBlock}`,
        `${xmlBlock}\n\nThat is how a call looks.`,
        `Like this ${jsonBlock}`,
        // Indented code blocks: four spaces or a tab, after a blank line.
        `Example, do not execute:\n\n    ${xmlBlock.split('\n').join('\n    ')}`,
        `Example, do not execute:\n\n\t${jsonBlock}\n`,
        `Indented a little:\n  ${jsonBlock}`,
    ]) {
        expect(textToolCalls(text, tools), text).toEqual({ calls: [], text });
    }
    // Text already shown can open the fence the block sits in.
    expect(textToolCalls(jsonBlock, tools, 'Example:\n```\n').calls).toEqual([]);
    expect(textToolCalls(jsonBlock, tools, 'Example:\n```\nold\n```\n').calls).toHaveLength(1);
});

it('runs none of the example blocks of a reply, streamed in parts (tool-call-recovery)', async () => {
    for (const text of [
        `Do not run it:\n\`\`\`xml\n${xmlBlock}\n\`\`\``,
        `Do not run it:\n\`\`\`json\n${jsonBlock}\n\`\`\``,
        `Quoted:\n> ${jsonBlock}`,
        `Inline: \`${jsonBlock}\``,
        `${xmlBlock}\n\nThat is the format; I won't call it.`,
        `Example, do not execute:\n\n    ${xmlBlock.split('\n').join('\n    ')}`,
        `Example, do not execute:\n\n    ${jsonBlock}`,
        `Example, do not execute:\n\n\t${jsonBlock}\n`,
    ]) {
        const f = fixture(true);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const fetch = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(
                completionStream(
                    [
                        { role: 'assistant', content: text.slice(0, 12) },
                        { content: text.slice(12, 40) },
                        { content: text.slice(40) },
                    ],
                    'stop',
                ),
            );
        const events = await f.run();
        expect(f.ran, text).toEqual([]);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(shownText(events as never)).toBe(text);
        vi.restoreAllMocks();
    }
});

const writeBlock = '<tool_call>{"name": "create_dashboard", "arguments": {"title": "Sales"}}</tool_call>';

it('never runs a write tool’s call written as text: an example, unindented, is sent back unrun', async () => {
    const f = fixture(true);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetch = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
            completionStream(
                [{ role: 'assistant', content: 'Example, do not execute:\n\n' }, { content: writeBlock }],
                'stop',
            ),
        )
        .mockResolvedValueOnce(completion({ role: 'assistant', content: 'That was only an example.' }));
    const events = await f.run();
    expect(f.ran).toEqual([]);
    // The model is told it did not run, once, and the turn goes on.
    expect(fetch).toHaveBeenCalledTimes(2);
    const next = body(fetch, 1);
    const asked = next.messages.find((m) => m.role === 'assistant' && m.tool_calls?.length);
    const sent = asked!.tool_calls![0] as { id: string; function: { name: string } };
    expect(sent.function.name).toBe('create_dashboard');
    expect(toolResults(next)[sent.id]).toContain(textCallNotRun('create_dashboard'));
    expect(shownText(events as never)).toBe('Example, do not execute:\n\nThat was only an example.');
    expect(errors.mock.calls.flat().join('\n')).toMatch(
        /Model tool call create_dashboard \(call_text_\w+_1\): written as text; not run \(not a read-only tool\)/,
    );
});

it('sends a write tool’s text call back once a turn; the next ends the turn with its text', async () => {
    const f = fixture(true);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetch = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(completion({ role: 'assistant', content: `Creating it.\n${writeBlock}` }, 'stop'))
        .mockResolvedValueOnce(completion({ role: 'assistant', content: `Again.\n${writeBlock}` }, 'stop'))
        .mockResolvedValue(completion({ role: 'assistant', content: 'Never requested.' }));
    const events = await f.run();
    expect(f.ran).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(shownText(events as never)).toBe(`Creating it.\nAgain.\n${writeBlock}`);
});

it('runs a read-only tool’s trailing text call, as a small model ended a turn with recall', async () => {
    const f = fixture(true);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetch = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
            completion({ role: 'assistant', content: `Let me peek at that dataset first.\n\n\n\n${xmlBlock}` }, 'stop'),
        )
        .mockResolvedValueOnce(completion({ role: 'assistant', content: 'Read it.' }));
    await f.run();
    expect(f.ran).toEqual([{ tool: 'recall', args: { ref: 'call_1', offset: 3208 } }]);
    expect(fetch).toHaveBeenCalledTimes(2);
});

it('lists only socio tools that read, never write, as runnable from text', () => {
    const where: Record<string, string> = {
        read_docs: 'src/server/docs/module.ts',
        search_docs: 'src/server/docs/module.ts',
        recall: 'src/server/context/recall.ts',
        list_data_sources: 'src/server/dashboards/socio-tools.ts',
        describe_source: 'src/server/dashboards/socio-tools.ts',
        preview_query: 'src/server/dashboards/socio-tools.ts',
        data_query: 'src/server/dataspace/tools.ts',
        list_dashboards: 'src/server/dashboards/socio-tools.ts',
        read_dashboard: 'src/server/dashboards/socio-tools.ts',
        validate_dashboard: 'src/server/dashboards/socio-tools.ts',
        preview_dashboard: 'src/server/dashboards/socio-tools.ts',
        list_views: 'src/server/dashboards/socio-tools.ts',
        list_metrics: 'src/server/metrics/socio-tools.ts',
        read_metric: 'src/server/metrics/socio-tools.ts',
        query_metric: 'src/server/metrics/socio-tools.ts',
        try_metric: 'src/server/metrics/socio-tools.ts',
    };
    expect([...READ_ONLY_TEXT_CALL_TOOLS].sort()).toEqual(Object.keys(where).sort());
    for (const [tool, file] of Object.entries(where)) {
        expect(readFileSync(file, 'utf8'), tool).toContain(`name: '${tool}'`);
    }
    // The writing tools beside them are not listed.
    for (const tool of [
        'create_dashboard',
        'update_dashboard',
        'create_view',
        'update_view',
        'define_metric',
        'data_insert',
        'data_upsert',
    ]) {
        expect(READ_ONLY_TEXT_CALL_TOOLS.has(tool)).toBe(false);
    }
    // data_query runs one SELECT on a dataset opened read-only.
    expect(readFileSync('src/server/dataspace/engine.ts', 'utf8')).toMatch(/const statement = singleQuery\(sql\);/);
    expect(readFileSync('src/server/dataspace/query-runner.ts', 'utf8')).toContain(
        'new DatabaseSync(job.path, { readOnly: true, allowExtension: false })',
    );
});

it('keeps tool calls written as text as text without tool-call-recovery, or when they don’t read', async () => {
    for (const [recovery, text] of [
        [false, `Let me look.\n\n${xmlBlock}`],
        [true, `Let me look.\n\n${xmlBlock.replace('recall', 'drop_table')}`],
        [true, `Let me look.\n\n${xmlBlock.slice(0, -4)}`],
    ] as const) {
        const f = fixture(recovery);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const fetch = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(completion({ role: 'assistant', content: text }, 'stop'));
        const events = await f.run();
        expect(f.ran).toEqual([]);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(shownText(events as never)).toBe(text);
        vi.restoreAllMocks();
    }
});

it('leaves the text alone when the round made a real call', async () => {
    const f = fixture(true);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetch = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
            completionStream(
                [
                    { role: 'assistant', content: `Both.\n${xmlBlock}` },
                    { tool_calls: [call(0, 'c1', 'recall', { ref: 'call_2' })] },
                ],
                'tool_calls',
            ),
        )
        .mockResolvedValueOnce(completion({ role: 'assistant', content: 'Done.' }));
    const events = await f.run();
    expect(f.ran).toEqual([{ tool: 'recall', args: { ref: 'call_2' } }]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(shownText(events as never)).toBe(`Both.\n${xmlBlock}Done.`);
});

it('reads JSON text without options, and leaves a failure to the library’s error', async () => {
    const middleware = toolInputRepair(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const call = (args: unknown) =>
        middleware.onBeforeToolCall!({} as never, {
            toolName: 'query_rows',
            toolCallId: 'c1',
            toolCall: {} as never,
            tool: { name: 'query_rows', description: '', inputSchema: query, execute: () => 'ok' } as never,
            args,
        });
    expect(await call({ dataset: 'sales', sql: 'SELECT 1', params: '[]' })).toEqual({
        type: 'transformArgs',
        args: { dataset: 'sales', sql: 'SELECT 1', params: [] },
    });
    // Not worded for the model without `recovery`: the library's error stands.
    expect(await call({ dataset: 'sales', sql: 'SELECT 1', params: '[' })).toBeUndefined();
});

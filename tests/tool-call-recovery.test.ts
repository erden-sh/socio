import type { RunAgentInput } from '@ag-ui/client';
import { defineTool } from '@copilotkit/runtime/v2';
import { lastValueFrom, toArray } from 'rxjs';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { textToolCalls } from '@socio/foundation/turns/text-tool-calls';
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

/** A socio with `query_rows` and `look_up`, and `tool-call-recovery` on or off for its person. */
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
            name: 'look_up',
            description: 'Look up an earlier result.',
            parameters: lookup,
            execute: async (args) => {
                ran.push({ tool: 'look_up', args });
                return { text: 'found' };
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

it('reads JSON text where the schema wants an array or object only when asked', async () => {
    const sent = { dataset: 'sales', sql: 'SELECT 1', params: '[]', maxRows: '10' };
    // Without it: the number is read, the array is not, so nothing is repaired.
    const plain = await checkToolInput(query, sent);
    expect(plain.valid).toBe(false);
    expect(plain).not.toHaveProperty('repaired');
    expect(await checkToolInput(query, sent, { structured: true })).toMatchObject({
        valid: false,
        repaired: {
            input: { dataset: 'sales', sql: 'SELECT 1', params: [], maxRows: 10 },
            repairs: [{ path: ['maxRows'], from: '10', to: 10 }],
            parsed: [['params']],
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
    // Without it, the library's own error stands.
    const plain = await checkToolInput(query, { dataset: SECRET });
    expect(plain.valid === false && plain.error).toBeUndefined();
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
        'Model tool call query_rows (c1): repaired input (values sent as text); maxRows: "10" to 10; JSON text read as an array or object: params',
    );
    expect(logged).not.toContain(SECRET);
    const trace = f.runner.runTrace('run')!.trace!;
    expect(trace.toolInputs).toEqual([
        expect.objectContaining({ callId: 'c1', repaired: true, parsed: [['params']] }),
        expect.objectContaining({ callId: 'c2', repaired: false }),
    ]);
    expect(JSON.stringify(trace)).not.toContain(SECRET);
});

it('leaves inputs and errors as they were without tool-call-recovery', async () => {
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
                    ],
                },
                'tool_calls',
            ),
        )
        .mockResolvedValueOnce(completion({ role: 'assistant', content: 'It failed.' }));
    await f.run();
    expect(f.ran).toEqual([]);
    expect(toolResults(body(fetch, 1)).c1).toContain('Input validation failed for tool query_rows');
});

const xmlBlock = [
    '<tool_call>',
    '<function=look_up>',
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
        { name: 'look_up', inputSchema: z.toJSONSchema(lookup) },
        { name: 'query_rows', inputSchema: z.toJSONSchema(query) },
    ];
    expect(textToolCalls(`Let me check.\n\n${xmlBlock}`, tools)).toEqual({
        calls: [{ name: 'look_up', input: { ref: 'call_1', offset: 3208 } }],
        text: 'Let me check.\n\n',
    });
    const json = '<tool_call>{"name": "query_rows", "arguments": {"dataset": "sales", "sql": "SELECT 1"}}</tool_call>';
    expect(textToolCalls(`${json} and ${json}`, tools).calls).toHaveLength(2);
    // Arguments as a JSON string are read too.
    expect(
        textToolCalls('<tool_call>{"name": "look_up", "arguments": "{\\"ref\\": \\"x\\"}"}</tool_call>', tools).calls,
    ).toEqual([{ name: 'look_up', input: { ref: 'x' } }]);
    for (const text of [
        // Cut off.
        xmlBlock.slice(0, -3),
        // A tool the round doesn't have.
        xmlBlock.replace('look_up', 'drop_table'),
        // Text inside the function that is no parameter.
        xmlBlock.replace('</function>', 'and more\n</function>'),
        // The same parameter twice.
        xmlBlock.replace('<parameter=offset>', '<parameter=ref>'),
        // JSON with other keys, or not JSON.
        '<tool_call>{"name": "look_up", "arguments": {}, "extra": 1}</tool_call>',
        '<tool_call>{"name": "look_up", "arguments": {</tool_call>',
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
    expect(f.ran).toEqual([{ tool: 'look_up', args: { ref: 'call_1', offset: 3208 } }]);
    expect(fetch).toHaveBeenCalledTimes(2);
    const next = body(fetch, 1);
    const asked = next.messages.find((m) => m.role === 'assistant' && m.tool_calls?.length);
    expect(asked?.tool_calls).toEqual([
        expect.objectContaining({ function: { name: 'look_up', arguments: '{"ref":"call_1","offset":3208}' } }),
    ]);
    expect(shownText(events as never)).toBe('Let me look.\n\nFound it.');
    expect(errors.mock.calls.flat().join('\n')).toMatch(
        /Model tool call look_up \(call_text_\w+_1\): written as text; recovered as a tool call/,
    );
});

it('keeps tool calls written as text as text without tool-call-recovery, or when they don’t read', async () => {
    for (const [recovery, text] of [
        [false, `Let me look.\n\n${xmlBlock}`],
        [true, `Let me look.\n\n${xmlBlock.replace('look_up', 'drop_table')}`],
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
                    { tool_calls: [call(0, 'c1', 'look_up', { ref: 'call_2' })] },
                ],
                'tool_calls',
            ),
        )
        .mockResolvedValueOnce(completion({ role: 'assistant', content: 'Done.' }));
    const events = await f.run();
    expect(f.ran).toEqual([{ tool: 'look_up', args: { ref: 'call_2' } }]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(shownText(events as never)).toBe(`Both.\n${xmlBlock}Done.`);
});

it('keeps the middleware’s old behavior when called without options', async () => {
    const middleware = toolInputRepair(() => {});
    const result = await middleware.onBeforeToolCall!({} as never, {
        toolName: 'query_rows',
        toolCallId: 'c1',
        toolCall: {} as never,
        tool: { name: 'query_rows', description: '', inputSchema: query, execute: () => 'ok' } as never,
        args: { dataset: 'sales', sql: 'SELECT 1', params: '[]' },
    });
    expect(result).toBeUndefined();
});

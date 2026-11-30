/**
 * Streamed Responses API answers, as an OpenAI-compatible server sends
 * them: vLLM's (readable reasoning as `reasoning_text`) and OpenAI's
 * (reasoning summaries and an encrypted reasoning item).
 */

type Json = Record<string, unknown>;

export const USAGE = {
    input_tokens: 120,
    input_tokens_details: { cached_tokens: 64 },
    output_tokens: 40,
    output_tokens_details: { reasoning_tokens: 25 },
    total_tokens: 160,
};

/** A Server-Sent Events body of these events, each with its `event:` line. */
export function sse(events: Json[], status = 200) {
    return new Response(
        events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
        { status, headers: { 'Content-Type': 'text/event-stream' } },
    );
}

/** A JSON error answer, as OpenAI and vLLM send one. */
export function errorReply(status: number, message: string, code?: string, headers: Record<string, string> = {}) {
    return new Response(
        JSON.stringify({ error: { message, type: 'invalid_request_error', ...(code ? { code } : {}) } }),
        { status, headers: { 'Content-Type': 'application/json', ...headers } },
    );
}

const started = (id: string, model: string): Json[] => [
    { type: 'response.created', sequence_number: 0, response: { id, model, status: 'in_progress', output: [] } },
    { type: 'response.in_progress', sequence_number: 1, response: { id, model, status: 'in_progress', output: [] } },
];

export type ReasoningStyle = 'vllm' | 'openai';

/** The reasoning item's events at `index`, and the item as done. */
function reasoningEvents(style: ReasoningStyle, index: number, thought: string) {
    const id = `rs_${style}_${index}`;
    if (style === 'vllm') {
        const item = { type: 'reasoning', id, summary: [], content: [{ type: 'reasoning_text', text: thought }] };
        return {
            item,
            events: [
                {
                    type: 'response.output_item.added',
                    output_index: index,
                    item: { type: 'reasoning', id, summary: [], content: [] },
                },
                {
                    type: 'response.reasoning_part.added',
                    item_id: id,
                    output_index: index,
                    content_index: 0,
                    part: { type: 'reasoning_text', text: '' },
                },
                {
                    type: 'response.reasoning_text.delta',
                    item_id: id,
                    output_index: index,
                    content_index: 0,
                    delta: thought,
                },
                {
                    type: 'response.reasoning_text.done',
                    item_id: id,
                    output_index: index,
                    content_index: 0,
                    text: thought,
                },
                { type: 'response.output_item.done', output_index: index, item },
            ] as Json[],
        };
    }
    const item = {
        type: 'reasoning',
        id,
        summary: [{ type: 'summary_text', text: thought }],
        encrypted_content: `ENCRYPTED-${index}-${thought.length}`,
    };
    return {
        item,
        events: [
            { type: 'response.output_item.added', output_index: index, item: { type: 'reasoning', id, summary: [] } },
            {
                type: 'response.reasoning_summary_part.added',
                item_id: id,
                output_index: index,
                summary_index: 0,
                part: { type: 'summary_text', text: '' },
            },
            {
                type: 'response.reasoning_summary_text.delta',
                item_id: id,
                output_index: index,
                summary_index: 0,
                delta: thought,
            },
            {
                type: 'response.reasoning_summary_text.done',
                item_id: id,
                output_index: index,
                summary_index: 0,
                text: thought,
            },
            { type: 'response.output_item.done', output_index: index, item },
        ] as Json[],
    };
}

/** A round that reasons, then calls `name` with `args`. */
export function toolCallTurn(
    style: ReasoningStyle,
    name: string,
    args: unknown,
    { callId = 'call_1', thought = 'Planning the page.', model = 'custom-model', usage = USAGE } = {},
) {
    const reasoning = reasoningEvents(style, 0, thought);
    const argText = JSON.stringify(args);
    const call = { type: 'function_call', id: 'fc_1', call_id: callId, name, arguments: argText, status: 'completed' };
    return sse([
        ...started('resp_call', model),
        ...reasoning.events,
        {
            type: 'response.output_item.added',
            output_index: 1,
            item: { ...call, arguments: '', status: 'in_progress' },
        },
        { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 1, delta: argText },
        { type: 'response.function_call_arguments.done', item_id: 'fc_1', output_index: 1, arguments: argText },
        { type: 'response.output_item.done', output_index: 1, item: call },
        {
            type: 'response.completed',
            response: { id: 'resp_call', model, status: 'completed', output: [reasoning.item, call], usage },
        },
    ]);
}

/** A round that answers `text`. */
export function textTurn(text: string, { model = 'custom-model', usage = USAGE as Json | undefined } = {}) {
    const message = {
        type: 'message',
        id: 'msg_1',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
    };
    return sse([
        ...started('resp_text', model),
        {
            type: 'response.output_item.added',
            output_index: 0,
            item: { ...message, status: 'in_progress', content: [] },
        },
        {
            type: 'response.content_part.added',
            item_id: 'msg_1',
            output_index: 0,
            content_index: 0,
            part: { type: 'output_text', text: '', annotations: [] },
        },
        { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta: text },
        { type: 'response.output_text.done', item_id: 'msg_1', output_index: 0, content_index: 0, text },
        {
            type: 'response.content_part.done',
            item_id: 'msg_1',
            output_index: 0,
            content_index: 0,
            part: message.content[0],
        },
        { type: 'response.output_item.done', output_index: 0, item: message },
        {
            type: 'response.completed',
            response: { id: 'resp_text', model, status: 'completed', output: [message], ...(usage ? { usage } : {}) },
        },
    ]);
}

/** A non-streamed Responses answer (one-shot requests). */
export function oneShotResponse(text: string, extra: Json[] = [], usage: Json = USAGE) {
    return new Response(
        JSON.stringify({
            id: 'resp_one',
            object: 'response',
            status: 'completed',
            output: [
                ...extra,
                {
                    type: 'message',
                    id: 'msg_one',
                    role: 'assistant',
                    status: 'completed',
                    content: [{ type: 'output_text', text, annotations: [] }],
                },
            ],
            usage,
        }),
        { headers: { 'Content-Type': 'application/json' } },
    );
}

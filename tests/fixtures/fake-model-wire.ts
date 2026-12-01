// Testing only: the two wire APIs of the scripted fake model
// (serve-fake-model.ts). Its scripts read a conversation as Chat Completions
// messages and write their replies through a `Wire`, so each script answers
// both `POST /v1/chat/completions` and `POST /v1/responses` (the server's
// default) the same way:
//
// - `conversationOf` reads either request body as `{ messages, stream }`:
//   a Responses body's `instructions` as a system message, its input
//   messages by role (developer as system), its `function_call_output`
//   items as tool messages and its `function_call` items as assistant calls.
// - `chatWire` and `responsesWire` write a reply's streamed parts (text,
//   reasoning, tool calls, usage, the end) and a non-streamed answer:
//   Chat Completions chunks and `[DONE]`, or the Responses events a server
//   such as vLLM streams (readable `reasoning_text`, `response.completed`
//   with the output and usage).

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

export type WireApi = 'chat' | 'responses';

/** A request's message, as Chat Completions sends it. */
export type Message = { role: string; content?: unknown };

/** Token usage, in Chat Completions' names (each wire writes its own). */
export interface Usage {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
}

/** The wire API a request's path is for: `/responses`, or Chat Completions. */
export const wireApiOf = (url: string | undefined): WireApi =>
    /\/responses\/?(\?|$)/.test(url ?? '') ? 'responses' : 'chat';

/** A Responses input part as a Chat Completions content part. */
function chatPart(part: unknown): unknown {
    if (!isObject(part)) {
        return part;
    }
    if (part.type === 'input_text' || part.type === 'output_text') {
        return { type: 'text', text: part.text };
    }
    if (part.type === 'input_image') {
        return { type: 'image_url', image_url: { url: part.image_url ?? part.file_id } };
    }
    return part;
}

/** A tool's output as Chat Completions' tool message content: text. */
function toolContent(output: unknown): unknown {
    if (!Array.isArray(output)) {
        return output;
    }
    return output.map((part) => (isObject(part) && typeof part.text === 'string' ? part.text : '')).join('');
}

/** A request body as Chat Completions messages, whichever wire it came on. */
export function conversationOf(body: Json, wire: WireApi): { messages: Message[]; stream: boolean } {
    const stream = body.stream === true;
    if (wire === 'chat') {
        return { messages: Array.isArray(body.messages) ? (body.messages as Message[]) : [], stream };
    }
    const messages: Message[] = [];
    if (typeof body.instructions === 'string' && body.instructions) {
        messages.push({ role: 'system', content: body.instructions });
    }
    const input = typeof body.input === 'string' ? [{ role: 'user', content: body.input }] : body.input;
    for (const item of Array.isArray(input) ? input : []) {
        if (!isObject(item)) {
            continue;
        }
        if (item.type === 'function_call_output') {
            messages.push({ role: 'tool', content: toolContent(item.output) });
        } else if (item.type === 'function_call') {
            messages.push({
                role: 'assistant',
                content: null,
                tool_calls: [
                    { id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } },
                ],
            } as Message);
        } else if (typeof item.role === 'string' && (item.type === undefined || item.type === 'message')) {
            const role = item.role === 'developer' ? 'system' : item.role;
            const content = Array.isArray(item.content) ? item.content.map(chatPart) : item.content;
            messages.push({ role, content });
        }
        // Reasoning items and the like: nothing a script reads.
    }
    return { messages, stream };
}

/**
 * One reply's writer on a wire. Streamed parts are strings to write to the
 * response; they keep the reply's state (the open item, the usage), so one
 * writer serves one response.
 */
export interface Wire {
    readonly api: WireApi;
    /** Part of the answer's text, more to come. */
    delta(content: string): string;
    /** Reasoning, before the answer or a call. */
    reasoning(content: string): string;
    /** The answer's text is complete; with usage on the finish (Chat Completions' finish chunk). */
    stop(usage?: Usage): string;
    /** A whole answer: `delta` then `stop`. */
    text(content: string): string;
    /** A function call (one per reply), complete. */
    toolCall(name: string, args: unknown, step: number): string;
    /** The stream's end; usage here comes after the finish (OpenAI's last chunk on Chat Completions). */
    end(usage?: Usage): string;
    /** A non-streamed answer's JSON body. */
    answer(content: string): Json;
    /** The JSON error body of a refused request. */
    error(message: string, code: string): Json;
}

const callId = (name: string, step: number) => `call-${step}-${name}`;

/** Chat Completions: `chat.completion.chunk`s, then `[DONE]`. */
export function chatWire(): Wire {
    const chunk = (delta: Json, finish: string | null, usage?: Usage) =>
        `data: ${JSON.stringify({
            id: 'fake',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'fake-model',
            choices: [{ index: 0, delta, finish_reason: finish }],
            ...(usage ? { usage } : {}),
        })}\n\n`;
    // Text and calls carry the role on every chunk; reasoning only on the
    // reply's first chunk, as the scripts always sent them.
    let role = false;
    const withRole = (delta: Json) => {
        role = true;
        return { role: 'assistant', ...delta };
    };
    const wire: Wire = {
        api: 'chat',
        delta: (content) => chunk(withRole({ content }), null),
        reasoning: (content) =>
            chunk(role ? { reasoning_content: content } : withRole({ reasoning_content: content }), null),
        stop: (usage) => chunk({}, 'stop', usage),
        text: (content) => wire.delta(content) + wire.stop(),
        toolCall: (name, args, step) =>
            chunk(
                withRole({
                    tool_calls: [
                        {
                            index: 0,
                            id: callId(name, step),
                            type: 'function',
                            function: { name, arguments: JSON.stringify(args) },
                        },
                    ],
                }),
                null,
            ) + chunk({}, 'tool_calls'),
        end: (usage) =>
            // Usage last, with no choices, as OpenAI streams it.
            (usage
                ? `data: ${JSON.stringify({
                      id: 'fake',
                      object: 'chat.completion.chunk',
                      created: 1,
                      model: 'fake-model',
                      choices: [],
                      usage,
                  })}\n\n`
                : '') + 'data: [DONE]\n\n',
        answer: (content) => ({
            id: 'fake',
            object: 'chat.completion',
            created: 1,
            model: 'fake-model',
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        }),
        error: (message, code) => ({ error: { message, type: 'invalid_request_error', param: 'messages', code } }),
    };
    return wire;
}

const responsesUsage = (usage: Usage) => ({
    input_tokens: usage.prompt_tokens,
    output_tokens: usage.completion_tokens,
    total_tokens: usage.total_tokens,
});

/**
 * The Responses API, streamed as a server such as vLLM streams it:
 * `response.created`, then each output item (reasoning as `reasoning_text`,
 * the answer as one `output_text` message, a `function_call`) from
 * `output_item.added` to `output_item.done`, then `response.completed`
 * with every item and the usage.
 */
export function responsesWire(): Wire {
    const id = 'resp_fake';
    let sequence = 0;
    const output: Json[] = [];
    let open: { item: Json; text: string } | undefined;
    let usage: Usage | undefined;
    const event = (fields: Json) => {
        const type = String(fields.type);
        return `event: ${type}\ndata: ${JSON.stringify({ ...fields, sequence_number: sequence++ })}\n\n`;
    };
    const started = () =>
        sequence === 0
            ? event({
                  type: 'response.created',
                  response: { id, object: 'response', model: 'fake-model', status: 'in_progress', output: [] },
              })
            : '';
    /** Closes the open reasoning or message item. */
    const close = () => {
        if (!open) {
            return '';
        }
        const { item, text } = open;
        open = undefined;
        const index = output.length;
        if (item.type === 'reasoning') {
            const done = { ...item, content: [{ type: 'reasoning_text', text }] };
            output.push(done);
            return (
                event({
                    type: 'response.reasoning_text.done',
                    item_id: item.id,
                    output_index: index,
                    content_index: 0,
                    text,
                }) + event({ type: 'response.output_item.done', output_index: index, item: done })
            );
        }
        const part = { type: 'output_text', text, annotations: [] };
        const done = { ...item, status: 'completed', content: [part] };
        output.push(done);
        return (
            event({
                type: 'response.output_text.done',
                item_id: item.id,
                output_index: index,
                content_index: 0,
                text,
            }) +
            event({
                type: 'response.content_part.done',
                item_id: item.id,
                output_index: index,
                content_index: 0,
                part,
            }) +
            event({ type: 'response.output_item.done', output_index: index, item: done })
        );
    };
    /** Opens a reasoning or message item, closing another kind first. */
    const opened = (kind: 'reasoning' | 'message') => {
        if (open?.item.type === kind) {
            return '';
        }
        const before = close();
        const index = output.length;
        if (kind === 'reasoning') {
            const item = { type: 'reasoning', id: `rs_fake_${index}`, summary: [], content: [] };
            open = { item, text: '' };
            return (
                before +
                event({ type: 'response.output_item.added', output_index: index, item }) +
                event({
                    type: 'response.reasoning_part.added',
                    item_id: item.id,
                    output_index: index,
                    content_index: 0,
                    part: { type: 'reasoning_text', text: '' },
                })
            );
        }
        const item = {
            type: 'message',
            id: `msg_fake_${index}`,
            role: 'assistant',
            status: 'in_progress',
            content: [],
        };
        open = { item, text: '' };
        return (
            before +
            event({ type: 'response.output_item.added', output_index: index, item }) +
            event({
                type: 'response.content_part.added',
                item_id: item.id,
                output_index: index,
                content_index: 0,
                part: { type: 'output_text', text: '', annotations: [] },
            })
        );
    };
    const wire: Wire = {
        api: 'responses',
        delta: (content) => {
            const head = started() + opened('message');
            open!.text += content;
            return (
                head +
                event({
                    type: 'response.output_text.delta',
                    item_id: open!.item.id,
                    output_index: output.length,
                    content_index: 0,
                    delta: content,
                })
            );
        },
        reasoning: (content) => {
            const head = started() + opened('reasoning');
            open!.text += content;
            return (
                head +
                event({
                    type: 'response.reasoning_text.delta',
                    item_id: open!.item.id,
                    output_index: output.length,
                    content_index: 0,
                    delta: content,
                })
            );
        },
        stop: (finish) => {
            usage = finish ?? usage;
            return started() + close();
        },
        text: (content) => wire.delta(content) + wire.stop(),
        toolCall: (name, args, step) => {
            const head = started() + close();
            const index = output.length;
            const argText = JSON.stringify(args);
            const call = {
                type: 'function_call',
                id: `fc_fake_${index}`,
                call_id: callId(name, step),
                name,
                arguments: argText,
                status: 'completed',
            };
            output.push(call);
            return (
                head +
                event({
                    type: 'response.output_item.added',
                    output_index: index,
                    item: { ...call, arguments: '', status: 'in_progress' },
                }) +
                event({
                    type: 'response.function_call_arguments.delta',
                    item_id: call.id,
                    output_index: index,
                    delta: argText,
                }) +
                event({
                    type: 'response.function_call_arguments.done',
                    item_id: call.id,
                    output_index: index,
                    arguments: argText,
                }) +
                event({ type: 'response.output_item.done', output_index: index, item: call })
            );
        },
        end: (last) => {
            const head = started() + close();
            const total = last ?? usage;
            return (
                head +
                event({
                    type: 'response.completed',
                    response: {
                        id,
                        object: 'response',
                        model: 'fake-model',
                        status: 'completed',
                        output,
                        ...(total ? { usage: responsesUsage(total) } : {}),
                    },
                })
            );
        },
        answer: (content) => ({
            id,
            object: 'response',
            created_at: 1,
            model: 'fake-model',
            status: 'completed',
            output: [
                {
                    type: 'message',
                    id: 'msg_fake_0',
                    role: 'assistant',
                    status: 'completed',
                    content: [{ type: 'output_text', text: content, annotations: [] }],
                },
            ],
        }),
        error: (message, code) => ({ error: { message, type: 'invalid_request_error', param: 'input', code } }),
    };
    return wire;
}

export const wireFor = (api: WireApi): Wire => (api === 'responses' ? responsesWire() : chatWire());

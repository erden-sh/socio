/**
 * One-shot model requests (titles, chat names, triage, classification,
 * Learning, research) on either wire API of an OpenAI-compatible endpoint.
 * Each caller builds its request as a Chat Completions body, as it always
 * has: on `chat` that body goes to `{baseUrl}/chat/completions` exactly as
 * built; on `responses` (the default) it is mapped to a stateless Responses
 * body for `{baseUrl}/responses`. The answer is read back the same way
 * from either. Server-only: an endpoint holds its API key.
 */
import { DEFAULT_WIRE_API, type WireApi } from '@socio/shared/inference';

/** What a one-shot request needs of an endpoint. */
export interface OneShotEndpoint {
    baseUrl: string;
    apiKey?: string;
    /** Responses when absent. */
    wireApi?: WireApi;
}

export const wireApiOf = (endpoint: { wireApi?: WireApi }): WireApi => endpoint.wireApi ?? DEFAULT_WIRE_API;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Chat Completions request fields with a different name on the Responses
 * API, renamed (anything else goes as it is): `max_completion_tokens` and
 * `max_tokens` become `max_output_tokens`, `reasoning_effort` becomes
 * `reasoning.effort`. For `TITLE_MODEL_OPTIONS` and the like, which an
 * operator may have written for Chat Completions. `chat_template_kwargs`
 * (vLLM's way to turn thinking off) is the same field on vLLM's Responses
 * endpoint, so it goes as it is.
 */
export function responsesOptions(options: Json): Json {
    const { max_completion_tokens, max_tokens, reasoning_effort, ...rest } = options;
    const cap = max_completion_tokens ?? max_tokens;
    const reasoning =
        reasoning_effort !== undefined
            ? { ...(isObject(rest.reasoning) ? rest.reasoning : {}), effort: reasoning_effort }
            : rest.reasoning;
    return {
        ...rest,
        ...(cap !== undefined && rest.max_output_tokens === undefined ? { max_output_tokens: cap } : {}),
        ...(reasoning !== undefined ? { reasoning } : {}),
    };
}

/** A Chat Completions tool (`{ type, function: {...} }`) as a Responses one (flat). */
function responsesTool(tool: unknown): unknown {
    if (!isObject(tool) || tool.type !== 'function' || !isObject(tool.function)) {
        return tool;
    }
    return { type: 'function', ...tool.function };
}

/** A Chat Completions `tool_choice` as a Responses one. */
function responsesToolChoice(choice: unknown): unknown {
    if (isObject(choice) && choice.type === 'function' && isObject(choice.function)) {
        return { type: 'function', name: choice.function.name };
    }
    return choice;
}

/**
 * A one-shot Chat Completions body as a stateless Responses body: system
 * messages as `instructions`, the others as `input` messages, tools flat,
 * the renamed fields renamed (`responsesOptions`), and `store: false`.
 */
export function responsesBody(chat: Json): Json {
    const { messages, tools, tool_choice, ...rest } = chat;
    const list = Array.isArray(messages) ? (messages as Json[]) : [];
    const instructions = list
        .filter((message) => message?.role === 'system' && typeof message.content === 'string')
        .map((message) => message.content as string)
        .join('\n\n');
    const input = list
        .filter((message) => message?.role !== 'system')
        .map((message) => ({ role: message.role, content: message.content }));
    return {
        ...responsesOptions(rest),
        ...(instructions ? { instructions } : {}),
        input,
        ...(Array.isArray(tools) ? { tools: tools.map(responsesTool) } : {}),
        ...(tool_choice !== undefined ? { tool_choice: responsesToolChoice(tool_choice) } : {}),
        store: false,
    };
}

/** Where a one-shot request goes on the endpoint's wire API. */
export const oneShotUrl = (endpoint: OneShotEndpoint) =>
    `${endpoint.baseUrl.replace(/\/$/, '')}${wireApiOf(endpoint) === 'chat' ? '/chat/completions' : '/responses'}`;

/**
 * POSTs a one-shot request. `chat` is the Chat Completions body: sent as
 * it is on `chat`, mapped by `responsesBody` on `responses`.
 */
export function postOneShot(
    endpoint: OneShotEndpoint,
    chat: Json,
    options: { fetchImpl?: typeof fetch; signal?: AbortSignal; redirect?: RequestRedirect } = {},
): Promise<Response> {
    const fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    return fetchImpl(oneShotUrl(endpoint), {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${endpoint.apiKey ?? ''}`,
        },
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.redirect ? { redirect: options.redirect } : {}),
        body: JSON.stringify(wireApiOf(endpoint) === 'chat' ? chat : responsesBody(chat)),
    });
}

/** A one-shot answer, the same from either wire API. Values as the server sent them: callers check them. */
export interface OneShotReply {
    /** The answer's text; undefined when it has none. */
    text: unknown;
    /** Its function calls, name and arguments (a JSON string, as sent). */
    toolCalls: Array<{ name?: unknown; arguments?: unknown }>;
    usage: {
        inputTokens: unknown;
        outputTokens: unknown;
        /** OpenRouter-style servers report the call's cost; others don't. */
        cost: unknown;
    };
}

/** Reads a one-shot answer's parsed JSON body on the endpoint's wire API. */
export function oneShotReply(body: unknown, wireApi: WireApi): OneShotReply {
    const value = isObject(body) ? body : {};
    const usage = isObject(value.usage) ? value.usage : {};
    if (wireApi === 'chat') {
        const message =
            Array.isArray(value.choices) && isObject(value.choices[0]) ? value.choices[0].message : undefined;
        const calls = isObject(message) && Array.isArray(message.tool_calls) ? message.tool_calls : [];
        return {
            text: isObject(message) ? message.content : undefined,
            toolCalls: calls.map((call) => (isObject(call) && isObject(call.function) ? call.function : {})),
            usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens, cost: usage.cost },
        };
    }
    const output = Array.isArray(value.output) ? value.output.filter(isObject) : [];
    const texts = output
        .filter((item) => item.type === 'message' && Array.isArray(item.content))
        .flatMap((item) => (item.content as unknown[]).filter(isObject))
        .filter((part) => part.type === 'output_text' && typeof part.text === 'string')
        .map((part) => part.text as string);
    return {
        text: texts.length ? texts.join('') : undefined,
        toolCalls: output
            .filter((item) => item.type === 'function_call')
            .map((item) => ({ name: item.name, arguments: item.arguments })),
        usage: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cost: usage.cost },
    };
}

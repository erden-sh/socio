import { openaiCompatibleText } from '@tanstack/ai-openai/compatible';

import { responsesOptions } from '@socio/foundation/inference/one-shot';
import { boundedExtra, type ToolCallExtrasStore } from '@socio/foundation/turns/tool-call-extras';

import {
    RefusedFields,
    STATELESS,
    statelessInput,
    summaryParagraphs,
    withoutInclude,
    withoutSummary,
} from './responses-wire.js';

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Fields a backend's server refused (an HTTP 400 naming them), by base URL
 * and model: `include` (a server that doesn't know
 * `reasoning.encrypted_content`) and the reasoning summary (a model
 * without reasoning). Its requests go without them from then on, for this
 * process.
 */
const refused = new RefusedFields();

type RefusableField = 'include' | 'summary';

/** The field a 400 refused, when the request had it and the error names it. */
function refusedField(error: unknown, params: Json): RefusableField | undefined {
    const failure = error as { status?: unknown; message?: unknown; error?: unknown } | undefined;
    if (failure?.status !== 400) {
        return undefined;
    }
    let text = typeof failure.message === 'string' ? failure.message : '';
    try {
        text += ` ${JSON.stringify(failure.error ?? '')}`;
    } catch {
        // The message alone.
    }
    if (params.include !== undefined && /\binclude\b|encrypted_content/i.test(text)) {
        return 'include';
    }
    if (isObject(params.reasoning) && params.reasoning.summary !== undefined && /summary|reasoning/i.test(text)) {
        return 'summary';
    }
    return undefined;
}

const without = (params: Json, field: RefusableField) =>
    field === 'include' ? withoutInclude(params) : withoutSummary(params);

/** The SDK's stream of events, each summary part on its own paragraph; closed when left early. */
async function* paragraphs(stream: AsyncIterable<unknown>) {
    let done = false;
    try {
        yield* summaryParagraphs(stream);
        done = true;
    } finally {
        if (!done) {
            (stream as { controller?: AbortController }).controller?.abort();
        }
    }
}

interface ResponsesApi {
    create(params: Json, options?: unknown): Promise<unknown>;
}

/**
 * The SDK client with `responses.create` tolerant of a refused `include`
 * or reasoning summary: sent once more without it, and never again to that
 * model. Everything else (errors, retries, the abort signal) is the SDK's,
 * as on Chat Completions, so failures map to the same codes.
 */
function tolerantClient<T extends object>(client: T, key: string, log: (line: string) => void): T {
    const responses = (api: ResponsesApi): ResponsesApi =>
        new Proxy(api, {
            get(target, prop, receiver) {
                if (prop !== 'create') {
                    return Reflect.get(target, prop, receiver);
                }
                return async (params: Json, options?: unknown) => {
                    let body = params;
                    for (const field of ['include', 'summary'] as const) {
                        if (refused.has(key, field)) {
                            body = without(body, field);
                        }
                    }
                    for (let attempt = 0; ; attempt++) {
                        try {
                            const result = await target.create(body, options);
                            return body.stream ? paragraphs(result as AsyncIterable<unknown>) : result;
                        } catch (error) {
                            const field = attempt < 2 ? refusedField(error, body) : undefined;
                            if (!field) {
                                throw error;
                            }
                            refused.add(key, field);
                            log(
                                `Inference: the Responses server refused ${field === 'include' ? '`include`' : 'reasoning summaries'} for ${String(body.model).slice(0, 40)}; sending none from now on.`,
                            );
                            body = without(body, field);
                        }
                    }
                };
            },
        });
    const wrap = (inner: T): T =>
        new Proxy(inner, {
            get(target, prop, receiver) {
                if (prop === 'responses') {
                    return responses(Reflect.get(target, prop, receiver) as ResponsesApi);
                }
                if (prop === 'withOptions') {
                    const withOptions = Reflect.get(target, prop, receiver) as (options: unknown) => T;
                    return (options: unknown) => wrap(withOptions.call(target, options));
                }
                return Reflect.get(target, prop, receiver);
            },
        });
    return wrap(client);
}

/**
 * The request TanStack built, made stateless (`STATELESS`: `store: false`
 * and encrypted reasoning included), with assistant text as `output_text`
 * parts (`statelessInput`), Chat Completions option names renamed
 * (`responsesOptions`: a `TITLE_MODEL_OPTIONS` written for Chat Completions
 * still applies) and reasoning summaries asked for, unless the options set
 * `reasoning` themselves or the model refused them.
 */
function statelessRequest(request: Json, key: string): Json {
    const shaped = responsesOptions(request);
    const reasoning =
        shaped.reasoning !== undefined
            ? shaped.reasoning
            : refused.has(key, 'summary')
              ? undefined
              : { summary: 'auto' };
    return {
        ...shaped,
        input: statelessInput(shaped.input),
        ...(reasoning !== undefined ? { reasoning } : {}),
        ...STATELESS,
        include: [...STATELESS.include],
    };
}

/** A reasoning item as the server returned it, without its stream status. */
function reasoningItem(item: Json): Json | undefined {
    const content = Array.isArray(item.content) ? item.content : [];
    const readable = content.some((part) => isObject(part) && typeof part.text === 'string' && part.text);
    if (typeof item.id !== 'string' || (typeof item.encrypted_content !== 'string' && !readable)) {
        // Neither encrypted nor readable: nothing a stateless request can send back.
        return undefined;
    }
    const kept: Json = { type: 'reasoning', id: item.id, summary: Array.isArray(item.summary) ? item.summary : [] };
    if (content.length) {
        kept.content = content;
    }
    if (typeof item.encrypted_content === 'string') {
        kept.encrypted_content = item.encrypted_content;
    }
    return kept;
}

/** Calls whose reasoning one adapter keeps in memory, the oldest dropped first. */
const KEPT_MAX = 512;

type Step = (this: unknown, stream: AsyncIterable<unknown>, ...rest: unknown[]) => AsyncIterable<unknown>;

/**
 * The reasoning items that came before each function call, kept by the
 * call's ID beyond the turn, as `withToolCallExtras` (#113) keeps Gemini's
 * signatures on Chat Completions: in memory, and with the run
 * (`ToolCallExtrasStore`, under its own source). A turn that continues in a
 * later run (a page review answered later) may get the conversation without
 * them; a request whose function call has no reasoning before it gets the
 * kept items put back in front of the call. Within one turn TanStack sends
 * them back itself, so nothing is added twice (by item ID). One adapter is
 * one turn's, so what it keeps in memory is that turn's; what the store
 * gives back is the run's own and earlier runs' for the same person only
 * (`runToolCallExtras`).
 */
function withReasoningCarry(target: { processStreamChunks: Step }, source: string, store?: ToolCallExtrasStore) {
    const kept = new Map<string, Json[]>();
    let stored: ReadonlyMap<string, unknown> | undefined;
    const storedItems = () => {
        if (!stored) {
            try {
                stored = store?.load(source) ?? new Map();
            } catch {
                stored = new Map();
            }
        }
        return stored;
    };
    const keep = (callId: string, name: unknown, items: Json[]) => {
        const bounded = boundedExtra({ reasoning: items }, { id: callId, name: typeof name === 'string' ? name : '' });
        if (bounded === undefined) {
            return;
        }
        kept.delete(callId);
        kept.set(callId, items);
        if (kept.size > KEPT_MAX) {
            kept.delete(kept.keys().next().value as string);
        }
        try {
            store?.save(callId, source, bounded);
        } catch {
            // Kept for this turn; a later one goes without it.
        }
    };
    const step = target.processStreamChunks;
    target.processStreamChunks = function (stream, ...rest) {
        async function* noted() {
            // The reasoning of this response so far, for the calls after it.
            const reasoning: Json[] = [];
            for await (const event of stream) {
                const fields = event as Json;
                if (fields?.type === 'response.output_item.done' && isObject(fields.item)) {
                    const item = fields.item;
                    if (item.type === 'reasoning') {
                        const kept = reasoningItem(item);
                        if (kept) {
                            reasoning.push(kept);
                        }
                    } else if (item.type === 'function_call' && typeof item.call_id === 'string' && reasoning.length) {
                        keep(item.call_id, item.name, [...reasoning]);
                    }
                }
                yield event;
            }
        }
        return step.call(this, noted(), ...rest);
    };
    /** `input` with each call's kept reasoning in front of it, where it has none. */
    return (input: unknown[]): unknown[] => {
        const present = new Set(
            input.filter((item) => isObject(item) && item.type === 'reasoning').map((item) => (item as Json).id),
        );
        const out: unknown[] = [];
        for (const item of input) {
            if (isObject(item) && item.type === 'function_call' && typeof item.call_id === 'string') {
                const previous = out[out.length - 1];
                const before =
                    isObject(previous) && (previous.type === 'reasoning' || previous.type === 'function_call');
                const found =
                    kept.get(item.call_id) ??
                    ((storedItems().get(item.call_id) as { reasoning?: unknown } | undefined)?.reasoning as
                        | Json[]
                        | undefined);
                if (!before && Array.isArray(found)) {
                    for (const reasoning of found) {
                        if (isObject(reasoning) && !present.has(reasoning.id)) {
                            present.add(reasoning.id);
                            out.push(reasoning);
                        }
                    }
                }
            }
            out.push(item);
        }
        return out;
    };
}

/**
 * An OpenAI-compatible backend's text adapter on the Responses API
 * (`POST {baseUrl}/responses`, `Authorization: Bearer <key>`): TanStack's
 * Responses adapter, as the ChatGPT plan's is, over the same SDK client
 * the Chat Completions path uses, so errors, retries and usage are read
 * the same way. Stateless (`statelessRequest`); reasoning carried across
 * rounds as the conversation's reasoning items, and across runs by
 * `withReasoningCarry`.
 */
export function openAIResponsesAdapter(options: {
    model: string;
    baseUrl: string;
    apiKey?: string;
    maxRetries: number;
    /** Where a turn's reasoning items outlast it: the run's (#113's store). */
    toolCallExtras?: ToolCallExtrasStore;
    log?: (line: string) => void;
}) {
    const adapter = openaiCompatibleText(options.model, {
        apiKey: options.apiKey || 'unused',
        baseURL: options.baseUrl,
        api: 'responses',
        maxRetries: options.maxRetries,
    });
    const base = options.baseUrl.replace(/\/+$/, '');
    const key = `${base}\n${options.model}`;
    const target = adapter as unknown as {
        client: object;
        mapOptionsToRequest(this: unknown, request: unknown): Json;
        processStreamChunks: Step;
    };
    // By URL and model: another model behind the same URL never gets this
    // one's reasoning items (encrypted for it, or not readable to it).
    const carry = withReasoningCarry(target, `responses:${key}`, options.toolCallExtras);
    const map = target.mapOptionsToRequest;
    target.mapOptionsToRequest = function (request) {
        const shaped = statelessRequest(map.call(this, request), key);
        return { ...shaped, input: carry(shaped.input as unknown[]) };
    };
    target.client = tolerantClient(target.client, key, options.log ?? ((line) => console.log(line)));
    return adapter;
}

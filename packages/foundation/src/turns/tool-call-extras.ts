import { reportFailure } from '../observability/failures.js';

/**
 * A provider's own data on each tool call it streams, sent back with that
 * call. Gemini's OpenAI-compatible endpoint puts a call's thought signature
 * in `extra_content` (`{ google: { thought_signature } }`) and answers 400
 * when a later request has the call without it. Here the adapter keeps each
 * call's `extra_content` as it came, an opaque JSON value it never reads,
 * and adds it to that call when the call goes back to the same endpoint.
 * Calls without it go out exactly as before. It is never logged, and never
 * reaches the chat's events: the turn keeps it by tool call ID, and the
 * runner with the run (`ToolCallExtrasStore`) for a turn that continues
 * later (a page review's answer).
 */

/** The most a call's `extra_content` may take, serialized; a larger one is dropped. */
export const TOOL_CALL_EXTRA_MAX_BYTES = 64 * 1024;

/** Calls whose extras one adapter keeps in memory, the oldest dropped first. */
const KEPT_MAX = 512;

/** Where a turn's calls' extras outlast the turn: the run's, by tool call ID. */
export interface ToolCallExtrasStore {
    /**
     * The thread's stored extras that came from `source`, by tool call ID:
     * this run's own, and those of earlier runs for the same person only.
     */
    load(source: string): ReadonlyMap<string, unknown>;
    /** Keeps a call's extra, from `source`, with the run. */
    save(toolCallId: string, source: string, value: unknown): void;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);

/** `next` over `before`: objects key by key, anything else replaced. */
export function mergeExtra(before: unknown, next: unknown): unknown {
    if (!isObject(before) || !isObject(next)) {
        return next;
    }
    const merged = new Map<string, unknown>(Object.entries(before));
    for (const [key, value] of Object.entries(next)) {
        merged.set(key, mergeExtra(merged.get(key), value));
    }
    return Object.fromEntries(merged);
}

/** The serialized size of `value` in bytes, or undefined when it can't be serialized. */
function sizeOf(value: unknown) {
    try {
        const text = JSON.stringify(value);
        return text === undefined ? undefined : Buffer.byteLength(text, 'utf8');
    } catch {
        return undefined;
    }
}

/**
 * `value` when it may be kept: serializable and within the limit. Otherwise
 * undefined, with a log line that names the call and the size, never the
 * value.
 */
export function boundedExtra(value: unknown, call: { id: string; name?: string }): unknown {
    const size = sizeOf(value);
    if (size !== undefined && size <= TOOL_CALL_EXTRA_MAX_BYTES) {
        return value;
    }
    const name = (call.name || 'unknown').slice(0, 64);
    reportFailure(`Model tool call ${name} (${call.id.slice(0, 64)})`, [
        size === undefined
            ? 'provider extra_content dropped: not serializable'
            : `provider extra_content dropped: ${size} bytes, over the ${TOOL_CALL_EXTRA_MAX_BYTES / 1024} KB limit`,
    ]);
    return undefined;
}

/** A streamed Chat Completions tool-call delta, as far as extras need it. */
interface CallDelta {
    index?: number;
    id?: string;
    extra_content?: unknown;
}

type Step = (stream: AsyncIterable<unknown>, ...rest: unknown[]) => AsyncIterable<unknown>;
type Convert = (message: unknown) => unknown;

/** An outgoing Chat Completions message, as far as extras need it. */
interface OutMessage {
    role?: string;
    tool_calls?: Array<{ id: string; [key: string]: unknown }>;
}

/**
 * The Chat Completions adapter keeping each tool call's `extra_content`
 * (see above) from `source`, the endpoint's URL. Patched in
 * `processStreamChunks`, as `withNumberedToolCalls`, and beneath it, so the
 * deltas' indexes are the numbered ones the adapter assembles calls by; and
 * in `convertMessage`, where an assistant message's calls go out.
 */
export function withToolCallExtras<T extends object>(adapter: T, source: string, store?: ToolCallExtrasStore): T {
    const target = adapter as unknown as { processStreamChunks: Step; convertMessage: Convert };
    // This adapter's calls' extras, by tool call ID.
    const kept = new Map<string, unknown>();
    let stored: ReadonlyMap<string, unknown> | undefined;
    const storedExtras = () => {
        if (!stored) {
            try {
                stored = store?.load(source) ?? new Map();
            } catch {
                stored = new Map();
            }
        }
        return stored;
    };
    const keep = (id: string, value: unknown) => {
        kept.delete(id);
        kept.set(id, value);
        if (kept.size > KEPT_MAX) {
            kept.delete(kept.keys().next().value as string);
        }
        try {
            store?.save(id, source, value);
        } catch {
            // Kept for this turn; a later one goes without it.
        }
    };
    const step = target.processStreamChunks;
    target.processStreamChunks = async function* (stream, ...rest) {
        // Each call's extra as its deltas brought it, by index.
        const byIndex = new Map<number, unknown>();
        const ids = new Map<string, number>();
        let last: number | undefined;
        async function* noted() {
            for await (const chunk of stream) {
                const calls = (chunk as { choices?: Array<{ delta?: { tool_calls?: unknown } }> })?.choices?.[0]?.delta
                    ?.tool_calls;
                if (Array.isArray(calls)) {
                    for (const call of calls as CallDelta[]) {
                        const index = typeof call?.index === 'number' ? call.index : call?.id ? ids.get(call.id) : last;
                        if (index === undefined) {
                            continue;
                        }
                        if (call.id) {
                            ids.set(call.id, index);
                        }
                        last = index;
                        if (call.extra_content !== undefined && call.extra_content !== null) {
                            byIndex.set(index, mergeExtra(byIndex.get(index), call.extra_content));
                        }
                    }
                }
                yield chunk;
            }
        }
        // The index each started call has, by its ID.
        const started = new Map<string, number>();
        for await (const event of step.call(this, noted(), ...rest)) {
            const fields = event as { type?: string; toolCallId?: string; toolCallName?: string; index?: number };
            if (fields.type === 'TOOL_CALL_START' && fields.toolCallId && typeof fields.index === 'number') {
                started.set(fields.toolCallId, fields.index);
            } else if (fields.type === 'TOOL_CALL_END' && fields.toolCallId) {
                const index = started.get(fields.toolCallId);
                const extra = index === undefined ? undefined : byIndex.get(index);
                if (extra !== undefined) {
                    const bounded = boundedExtra(extra, { id: fields.toolCallId, name: fields.toolCallName });
                    if (bounded !== undefined) {
                        keep(fields.toolCallId, bounded);
                    }
                }
            }
            yield event;
        }
    };
    const convert = target.convertMessage;
    target.convertMessage = function (message) {
        const out = convert.call(this, message) as OutMessage;
        if (out?.role !== 'assistant' || !Array.isArray(out.tool_calls) || !out.tool_calls.length) {
            return out;
        }
        let changed = false;
        const calls = out.tool_calls.map((call) => {
            const extra = kept.get(call.id) ?? storedExtras().get(call.id);
            if (extra === undefined) {
                return call;
            }
            changed = true;
            return { ...call, extra_content: extra };
        });
        return changed ? { ...out, tool_calls: calls } : out;
    };
    return adapter;
}

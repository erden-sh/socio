import type { AnyTextAdapter } from '@tanstack/ai';

import { reportFailure } from '../observability/failures.js';

import { valueFromText } from './text-values.js';

/**
 * Tool calls a model wrote in its reply instead of calling the tool
 * (`tool-call-recovery`). A small model on an OpenAI-compatible server
 * sometimes ends a round with its chat template's tool call as text, which
 * the server's parser missed: Qwen's
 *
 *     <tool_call>
 *     <function=recall>
 *     <parameter=ref>
 *     call_1
 *     </parameter>
 *     </function>
 *     </tool_call>
 *
 * or Hermes' `<tool_call>{"name": "recall", "arguments": {"ref": "call_1"}}</tool_call>`.
 * The turn then ends with that text as its answer, and no work done.
 *
 * Here, in one round's stream: text from a `<tool_call>` on is held back.
 * When the round ends with no real tool call and not at the output limit,
 * each complete block that names one of the round's tools and reads
 * cleanly becomes a real call (stripped from the text), and the round ends
 * as a tool round, so the turn goes on. A parameter is its text, unless the
 * tool's schema wants a number, boolean, array or object the text reads as
 * without doubt (`valueFromText`). A block that is cut off, names a tool the
 * round doesn't have, or doesn't read cleanly stays text, as does
 * everything when a real call came; nothing is guessed.
 */

const OPEN = '<tool_call>';
const CLOSE = '</tool_call>';
/** The most calls one round's text may become. */
const MAX_CALLS = 8;

interface RoundTool {
    name: string;
    inputSchema?: unknown;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);

/** The block's call, as Qwen's XML form writes it; undefined when it isn't one. */
function xmlCall(body: string, tools: readonly RoundTool[]) {
    const fn = /^\s*<function=([\w.-]{1,64})>([\s\S]*)<\/function>\s*$/.exec(body);
    if (!fn) {
        return undefined;
    }
    const [, name, inner] = fn;
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) {
        return undefined;
    }
    const properties =
        isObject(tool.inputSchema) && isObject(tool.inputSchema.properties) ? tool.inputSchema.properties : {};
    const input: Record<string, unknown> = {};
    const parameter = /<parameter=([\w.-]{1,64})>([\s\S]*?)<\/parameter>/g;
    let rest = inner;
    for (const [whole, key, raw] of inner.matchAll(parameter)) {
        if (Object.hasOwn(input, key) || key === '__proto__') {
            return undefined;
        }
        // The template puts each value on lines of its own.
        const text = raw.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
        input[key] = valueFromText(text, Object.hasOwn(properties, key) ? properties[key] : undefined);
        rest = rest.replace(whole, '');
    }
    // Anything else in the block is not a call this reads.
    return rest.trim() ? undefined : { name, input };
}

/** The block's call, as Hermes' JSON form writes it; undefined when it isn't one. */
function jsonCall(body: string, tools: readonly RoundTool[]) {
    let value: unknown;
    try {
        value = JSON.parse(body);
    } catch {
        return undefined;
    }
    if (
        !isObject(value) ||
        typeof value.name !== 'string' ||
        Object.keys(value).some((key) => key !== 'name' && key !== 'arguments')
    ) {
        return undefined;
    }
    const name = value.name;
    if (!tools.some((tool) => tool.name === name)) {
        return undefined;
    }
    let input: unknown = value.arguments ?? {};
    if (typeof input === 'string') {
        try {
            input = JSON.parse(input);
        } catch {
            return undefined;
        }
    }
    return isObject(input) ? { name, input } : undefined;
}

/** A complete block's call, in either form; undefined when it isn't one. */
export function textToolCall(body: string, tools: readonly RoundTool[]) {
    const trimmed = body.trim();
    return trimmed.startsWith('{') ? jsonCall(trimmed, tools) : xmlCall(body, tools);
}

/**
 * The text's complete `<tool_call>` blocks that are calls of `tools`, and
 * the text without them. Blocks that aren't stay in the text.
 */
export function textToolCalls(text: string, tools: readonly RoundTool[]) {
    const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
    let kept = '';
    let at = 0;
    while (at < text.length) {
        const open = text.indexOf(OPEN, at);
        const close = open < 0 ? -1 : text.indexOf(CLOSE, open + OPEN.length);
        if (open < 0 || close < 0) {
            break;
        }
        const call = calls.length < MAX_CALLS ? textToolCall(text.slice(open + OPEN.length, close), tools) : undefined;
        kept += text.slice(at, call ? open : close + CLOSE.length);
        if (call) {
            calls.push(call as { name: string; input: Record<string, unknown> });
        }
        at = close + CLOSE.length;
    }
    kept += text.slice(at);
    return { calls, text: kept };
}

/** How many characters at the end of `text` could start `<tool_call>`. */
function openingTail(text: string) {
    for (let length = Math.min(OPEN.length - 1, text.length); length > 0; length -= 1) {
        if (OPEN.startsWith(text.slice(-length))) {
            return length;
        }
    }
    return 0;
}

interface Chunk {
    type: string;
    messageId?: string;
    delta?: string;
    content?: string;
    model?: string;
    finishReason?: string | null;
    timestamp?: number;
}

/**
 * The adapter with tool calls written as text recovered, as above, for one
 * turn. Placed above the output limit's handling (so a round cut off there
 * is left alone) and beneath `checkedToolCalls`, which reads the recovered
 * calls' arguments like any other.
 */
export function textToolCallsRecovered(adapter: AnyTextAdapter): AnyTextAdapter {
    let recovered = 0;
    const wrapped = Object.create(adapter) as AnyTextAdapter;
    wrapped.chatStream = async function* (options) {
        const tools = ((options as { tools?: readonly RoundTool[] }).tools ?? []).filter(
            (tool) => typeof tool?.name === 'string',
        );
        if (!tools.length) {
            yield* adapter.chatStream(options);
            return;
        }
        // Text not passed on yet: a tail that may start a block, or all of
        // it from a block's start on (`holding`).
        let pending = '';
        let holding = false;
        // The text passed on, for a chunk's `content`.
        let shown = '';
        let message: Chunk | undefined;
        let ended: Chunk | undefined;
        let called = false;
        const content = (text: string): Chunk => {
            shown += text;
            return {
                type: 'TEXT_MESSAGE_CONTENT',
                messageId: message?.messageId,
                ...(message?.model ? { model: message.model } : {}),
                timestamp: Date.now(),
                delta: text,
                content: shown,
            };
        };
        // What was held back, as it came.
        const flush = () => {
            const out: Chunk[] = [];
            if (pending) {
                out.push(content(pending));
                pending = '';
            }
            holding = false;
            if (ended) {
                out.push(ended);
                ended = undefined;
            }
            return out as never[];
        };
        for await (const raw of adapter.chatStream(options)) {
            const chunk = raw as unknown as Chunk;
            if (chunk.type === 'TOOL_CALL_START') {
                // A real call: the text before it is only text.
                called = true;
                if (pending) {
                    yield content(pending) as never;
                    pending = '';
                }
                holding = false;
            }
            if (chunk.type === 'TEXT_MESSAGE_START') {
                message = chunk;
            }
            if (chunk.type === 'TEXT_MESSAGE_CONTENT' && typeof chunk.delta === 'string') {
                const text = pending + chunk.delta;
                if (holding) {
                    pending = text;
                    continue;
                }
                const open = text.indexOf(OPEN);
                const keep = open >= 0 ? text.length - open : openingTail(text);
                pending = text.slice(text.length - keep);
                holding = open >= 0;
                if (text.length > keep) {
                    yield content(text.slice(0, text.length - keep)) as never;
                }
                continue;
            }
            if (chunk.type === 'TEXT_MESSAGE_END' && pending) {
                ended = chunk;
                continue;
            }
            const last = chunk.type === 'RUN_FINISHED' || chunk.type === 'RUN_ERROR';
            if (!last) {
                yield raw;
                continue;
            }
            const found =
                holding && !called && chunk.type === 'RUN_FINISHED' && chunk.finishReason !== 'length'
                    ? textToolCalls(pending, tools)
                    : { calls: [], text: pending };
            if (!found.calls.length) {
                yield* flush();
                yield raw;
                continue;
            }
            pending = found.text.trim() ? found.text : '';
            yield* flush();
            for (const [index, call] of found.calls.entries()) {
                recovered += 1;
                const id = `call_text_${Date.now().toString(36)}_${recovered}`;
                const args = JSON.stringify(call.input);
                reportFailure(`Model tool call ${call.name.slice(0, 64)} (${id})`, [
                    'written as text; recovered as a tool call',
                ]);
                const base = { toolCallId: id, ...(chunk.model ? { model: chunk.model } : {}), timestamp: Date.now() };
                yield {
                    ...base,
                    type: 'TOOL_CALL_START',
                    toolCallName: call.name,
                    ...(message?.messageId ? { parentMessageId: message.messageId } : {}),
                    index,
                } as never;
                yield { ...base, type: 'TOOL_CALL_ARGS', delta: args } as never;
                yield { ...base, type: 'TOOL_CALL_END', toolCallName: call.name, args, input: call.input } as never;
            }
            yield { ...chunk, finishReason: 'tool_calls' } as never;
        }
        // A stream that ended without a finish keeps its text.
        yield* flush();
    };
    return wrapped;
}

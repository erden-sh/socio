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
 * each complete block that ends the reply (nothing but whitespace after it
 * or between such blocks), starts a line of its own prose (not in a code
 * fence, inline code, a quote or an HTML comment), names one of the round's
 * tools and reads cleanly becomes a real call (stripped from the text), and
 * the round ends as a tool round, so the turn goes on. A block a reply
 * shows as an example, anywhere else, stays text.
 *
 * Even so, a reply can end with an example no reading tells from a call
 * ("Example, do not run it:" and the block). So only a read-only tool's
 * call runs (`READ_ONLY_TEXT_CALL_TOOLS`). A call of another tool doesn't:
 * it leaves the reply as a call that failed before it ran, whose result
 * tells the model to make it as a real call (`textCallNotRun`), and the
 * turn goes on. That happens once a turn; after it, such a block stays
 * text and the turn ends on it. A parameter is its text, unless the
 * tool's schema wants a number, boolean, array or object the text reads as
 * without doubt (`valueFromText`). A block that is cut off, names a tool the
 * round doesn't have, or doesn't read cleanly stays text, as does
 * everything when a real call came; nothing is guessed.
 */

/**
 * The tools a call written as text may run as (read-only: none changes
 * saved data or anything outside the turn). A reply can show a call as an
 * example in ways no reading of its text tells apart from a call, so only
 * these run; a call of any other tool is sent back to the model to make
 * as a real call (`TEXT_CALL_NOT_RUN`). `data_query` runs one SELECT on a
 * dataset opened read-only. The recovery tests check each is a socio tool.
 */
export const READ_ONLY_TEXT_CALL_TOOLS: ReadonlySet<string> = new Set([
    'read_docs',
    'search_docs',
    'recall',
    'list_data_sources',
    'describe_source',
    'preview_query',
    'data_query',
    'list_dashboards',
    'read_dashboard',
    'validate_dashboard',
    'preview_dashboard',
    'list_views',
    'list_metrics',
    'read_metric',
    'query_metric',
    'try_metric',
]);

/** What the model gets for a call of another tool written as text: it did not run. */
export const textCallNotRun = (tool: string) =>
    `Your last reply contained a tool call written as text; it was not run. If you meant to call ${tool}, call it as a tool call.`;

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

/** A Markdown code fence's line: three backticks or tildes, indented by three spaces at most. */
const FENCE = /^ {0,3}(?:`{3,}|~{3,})/;

/**
 * Whether a block that starts right after `before` is the reply's own
 * prose: it starts a line at its first column, and isn't inside a code
 * fence, an inline code span or an HTML comment. A quoted line
 * (`> <tool_call>`), one in a list and an indented code block (four spaces
 * or a tab) don't start with the block at the first column, so they never
 * are.
 */
function inProse(before: string) {
    if (before.slice(before.lastIndexOf('\n') + 1) !== '') {
        return false;
    }
    let fenced = false;
    let ticks = 0;
    for (const text of before.split('\n')) {
        if (FENCE.test(text)) {
            fenced = !fenced;
        } else if (!fenced) {
            ticks += text.split('`').length - 1;
        }
    }
    return !fenced && ticks % 2 === 0 && before.lastIndexOf('<!--') <= before.lastIndexOf('-->');
}

/**
 * The complete `<tool_call>` blocks that end the text, with only whitespace
 * after and between them, each where it starts. A block followed by more
 * text is an example, not a call.
 */
function trailingBlocks(text: string) {
    const blocks: Array<{ open: number; close: number }> = [];
    let end = text.trimEnd().length;
    while (text.slice(0, end).endsWith(CLOSE)) {
        const close = end - CLOSE.length;
        const open = text.lastIndexOf(OPEN, close);
        // Another block's end inside it: not one block.
        if (open < 0 || text.slice(open + OPEN.length, close).includes(CLOSE)) {
            break;
        }
        blocks.unshift({ open, close });
        end = text.slice(0, open).trimEnd().length;
    }
    return blocks;
}

/**
 * The calls of `tools` in the complete `<tool_call>` blocks that end the
 * text (`trailingBlocks`) as the reply's own prose (`inProse`, with
 * `before`, the text already shown, ahead of it), and the text without
 * them. Every other block stays in the text: in a code fence, inline code,
 * a quote or a comment, followed by more text, or not a call of `tools`.
 */
export function textToolCalls(
    text: string,
    tools: readonly RoundTool[],
    before = '',
    /** Which tools' calls leave the text; the rest stay in it. All when unset. */
    accept: (tool: string) => boolean = () => true,
) {
    const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
    let kept = '';
    let at = 0;
    for (const { open, close } of trailingBlocks(text)) {
        const read =
            calls.length < MAX_CALLS && inProse(before + text.slice(0, open))
                ? textToolCall(text.slice(open + OPEN.length, close), tools)
                : undefined;
        const call = read && accept(read.name) ? read : undefined;
        if (call) {
            kept += text.slice(at, open);
            at = close + CLOSE.length;
            calls.push(call as { name: string; input: Record<string, unknown> });
        }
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
    // A call of another tool was sent back already: once a turn.
    let sentBack = false;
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
                    ? textToolCalls(pending, tools, shown, (tool) => READ_ONLY_TEXT_CALL_TOOLS.has(tool) || !sentBack)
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
                const runs = READ_ONLY_TEXT_CALL_TOOLS.has(call.name);
                const args = runs ? JSON.stringify(call.input) : '{}';
                reportFailure(`Model tool call ${call.name.slice(0, 64)} (${id})`, [
                    runs
                        ? 'written as text; recovered as a tool call'
                        : 'written as text; not run (not a read-only tool), the model was asked to call it',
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
                yield (
                    runs
                        ? { ...base, type: 'TOOL_CALL_END', toolCallName: call.name, args, input: call.input }
                        : {
                              // The library's own form of a call that failed before
                              // it ran: the tool is skipped, the model gets this.
                              ...base,
                              type: 'TOOL_CALL_END',
                              toolCallName: call.name,
                              args,
                              input: {},
                              state: 'output-error',
                              result: JSON.stringify({ error: textCallNotRun(call.name.slice(0, 64)) }),
                          }
                ) as never;
                sentBack ||= !runs;
            }
            yield { ...chunk, finishReason: 'tool_calls' } as never;
        }
        // A stream that ended without a finish keeps its text.
        yield* flush();
    };
    return wrapped;
}

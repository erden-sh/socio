/**
 * What both Responses adapters share: the ChatGPT plan's
 * (`chatgpt/adapter.ts`) and an OpenAI-compatible backend's
 * (`openai-responses.ts`). Both are TanStack's Responses adapter, which
 * maps messages, images, tool calls and results, streamed text and
 * reasoning (`reasoning_text` as vLLM streams it, `reasoning_summary_text`
 * as OpenAI does) and usage; here are the stateless request shaping,
 * the summary-paragraph fix on the event stream, the reasoning-summary
 * fallback and a bounded read of an error body.
 */

type Json = Record<string, unknown>;

/**
 * The conversation as stateless input: assistant text as `output_text`
 * parts, the shape a Responses server sends it in (the ChatGPT backend
 * refuses plain strings there). Everything else as TanStack built it.
 */
export function statelessInput(input: unknown): unknown[] {
    return Array.isArray(input)
        ? input.map((item: unknown) => {
              const entry = item as Json;
              return entry?.type === 'message' && entry.role === 'assistant' && typeof entry.content === 'string'
                  ? { ...entry, content: [{ type: 'output_text', text: entry.content }] }
                  : entry;
          })
        : [];
}

/** Only function tools: neither backend runs hosted tools for us. */
export const functionTools = (tools: unknown): unknown[] =>
    Array.isArray(tools)
        ? tools.filter((tool) => tool !== null && typeof tool === 'object' && (tool as Json).type === 'function')
        : [];

/**
 * Nothing is kept on the server between requests (`store: false`): the
 * reasoning a round needs again goes back in the next request as the
 * reasoning items the model returned, which TanStack keeps on the
 * conversation's reasoning messages (their encrypted value) and sends
 * back. `reasoning.encrypted_content` asks a server that encrypts its
 * reasoning (OpenAI) for that form; one that streams it readable (vLLM)
 * sends the text, which goes back as the item's summary.
 */
export const STATELESS = { store: false, include: ['reasoning.encrypted_content'] } as const;

/** `params` without the reasoning summary, once its server refused it. */
export function withoutSummary(params: Json): Json {
    const reasoning = { ...(params.reasoning as Json | undefined) };
    delete reasoning.summary;
    return Object.keys(reasoning).length ? { ...params, reasoning } : omit(params, 'reasoning');
}

/** `params` without `include`, once its server refused it. */
export const withoutInclude = (params: Json): Json => omit(params, 'include');

function omit(params: Json, key: string): Json {
    const next = { ...params };
    delete next[key];
    return next;
}

/**
 * Models (by key) whose server refused a request field (an HTTP 400 naming
 * it): their requests go without it from then on, for this process.
 */
export class RefusedFields {
    private refused = new Map<string, Set<string>>();
    has(key: string, field: string) {
        return this.refused.get(key)?.has(field) ?? false;
    }
    add(key: string, field: string) {
        const fields = this.refused.get(key) ?? new Set<string>();
        fields.add(field);
        this.refused.set(key, fields);
    }
}

/**
 * Responses events with each part of a reasoning summary after the first
 * starting on a new paragraph: a summary comes in parts, each opening with
 * a **heading**, and the adapter joins their deltas as they are ("…fetches**
 * Checking…" isn't Markdown).
 */
export async function* summaryParagraphs<T>(events: AsyncIterable<T>): AsyncGenerator<T> {
    for await (const event of events) {
        const part = event as Json;
        if (
            part?.type === 'response.reasoning_summary_part.added' &&
            typeof part.summary_index === 'number' &&
            part.summary_index > 0
        ) {
            yield {
                type: 'response.reasoning_summary_text.delta',
                item_id: part.item_id,
                output_index: part.output_index,
                summary_index: part.summary_index,
                delta: '\n\n',
            } as T;
        }
        yield event;
    }
}

const ERROR_BODY_LIMIT = 64 * 1024;

/** An error answer's body, 64 KB at most; never logged. */
export async function readLimited(response: Response) {
    if (!response.body) {
        return '';
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    try {
        while (text.length < ERROR_BODY_LIMIT) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            text += decoder.decode(value, { stream: true });
        }
    } catch {
        // A truncated error body still has its status.
    } finally {
        reader.cancel().catch(() => {});
    }
    return text.slice(0, ERROR_BODY_LIMIT);
}

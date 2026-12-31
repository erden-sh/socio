// What a model's answer says as it comes in, on either API, streamed or whole: how much
// text, reasoning and tool calls it has so far, the tokens the provider counted, and how it ended.

const text = (value) => (typeof value === 'string' ? value.length : 0);
const sum = (list, of) => (Array.isArray(list) ? list.reduce((all, one) => all + of(one ?? {}), 0) : 0);

/** The characters of output in one event, or in a whole answer. */
function outputIn(event) {
    // Responses: `response.output_text.delta` and its like. What ends an item repeats it.
    if (typeof event.type === 'string') {
        const called = event.type === 'response.output_item.added' && event.item?.type === 'function_call';
        return event.type.endsWith('.delta') ? text(event.delta) : called ? text(event.item.name) : 0;
    }
    const chat = sum(event.choices, ({ delta, message }) => {
        const said = delta ?? message ?? {};
        return (
            text(said.content) +
            text(said.refusal) +
            (text(said.reasoning_content) || text(said.reasoning)) +
            sum(said.tool_calls, (call) => text(call.function?.name) + text(call.function?.arguments))
        );
    });
    const parts = (list) => sum(list, (part) => text(part.text) + text(part.refusal));
    const calls = (item) => (item.type === 'function_call' ? text(item.name) + text(item.arguments) : 0);
    return chat + sum(event.output, (item) => parts(item.content) + parts(item.summary) + calls(item));
}

/** Whether an event, or a whole answer, says that it failed. */
const failsIn = (event) =>
    event.type === 'error' ||
    !!(event.error ?? event.response?.error) ||
    ['failed', 'cancelled'].includes(event.status ?? event.response?.status) ||
    event.type === 'response.failed';
/** Whether it is the last one: an answer that stops without any was broken off. */
const endsIn = (event) =>
    ['response.completed', 'response.incomplete'].includes(event.type) ||
    !!(Array.isArray(event.choices) && event.choices.some((choice) => choice?.finish_reason));

/** The tokens in and out, once an event has them. */
function tokensIn(event) {
    const usage = event.usage ?? event.response?.usage;
    const counts = [usage?.prompt_tokens ?? usage?.input_tokens, usage?.completion_tokens ?? usage?.output_tokens];
    return counts.every(Number.isFinite) ? counts[0] + counts[1] : undefined;
}

export function readAnswer() {
    const decoder = new TextDecoder();
    const state = { output: 0, tokens: undefined };
    let failed = false;
    let ended = false;
    let rest = '';
    let data = [];
    let streamed = false;
    const take = (json) => {
        if (json.trim() === '[DONE]') {
            ended = true;
            return;
        }
        let event;
        try {
            event = JSON.parse(json);
        } catch {
            return;
        }
        if (event && typeof event === 'object') {
            state.output += outputIn(event);
            // Some servers send it all with the last event only.
            state.output ||= event.response ? outputIn({ output: event.response.output }) : 0;
            failed ||= failsIn(event);
            ended ||= !streamed || endsIn(event);
            state.tokens = tokensIn(event) ?? state.tokens;
        }
    };
    const line = (one) => {
        if (one.startsWith('data:')) {
            streamed = true;
            data.push(one.slice(5));
        } else if (one === '' && data.length) {
            take(data.join('\n'));
            data = [];
        }
    };
    return {
        /**
         * Whether the model is well, once the answer is over: it said something and came to an end.
         * One cut off at the limit of its length did, too, even if it was still reasoning: that is
         * how a healthy model with a low limit answers. With nothing in it, it is a failure.
         */
        well: () => ended && !failed && state.output > 0,
        /** The next part of it, wherever it was cut. */
        part(bytes) {
            rest += decoder.decode(bytes, { stream: true });
            // A whole answer is one JSON text, read at its end.
            if (streamed || /^\s*(?:data|event|id|retry)?:/.test(rest)) {
                const lines = rest.split(/\r?\n/);
                rest = lines.pop();
                lines.forEach(line);
            }
            return state;
        },
        end() {
            const last = rest;
            rest = '';
            if (streamed) {
                line(last);
                line('');
            } else {
                take(last);
            }
            return state;
        },
    };
}

// What a model's answer says as it comes in, on either API, streamed or whole: how much
// text, reasoning and arguments it has so far, and the tokens the provider counted.

const text = (value) => (typeof value === 'string' ? value.length : 0);
const sum = (list, of) => (Array.isArray(list) ? list.reduce((all, one) => all + of(one ?? {}), 0) : 0);

/** The characters of output in one event, or in a whole answer. */
function outputIn(event) {
    // Responses: `response.output_text.delta` and its like. What ends an item repeats it.
    if (typeof event.type === 'string') {
        return event.type.endsWith('.delta') ? text(event.delta) : 0;
    }
    const chat = sum(event.choices, ({ delta, message }) => {
        const said = delta ?? message ?? {};
        return (
            text(said.content) +
            (text(said.reasoning_content) || text(said.reasoning)) +
            sum(said.tool_calls, (call) => text(call.function?.arguments))
        );
    });
    const whole = sum(event.output, (item) => sum(item.content, (part) => text(part.text)) + text(item.arguments));
    return chat + whole;
}

/** The tokens in and out, once an event has them. */
function tokensIn(event) {
    const usage = event.usage ?? event.response?.usage;
    const counts = [usage?.prompt_tokens ?? usage?.input_tokens, usage?.completion_tokens ?? usage?.output_tokens];
    return counts.every(Number.isFinite) ? counts[0] + counts[1] : undefined;
}

export function readAnswer() {
    const decoder = new TextDecoder();
    const state = { output: 0, tokens: undefined };
    let rest = '';
    let data = [];
    let streamed = false;
    const take = (json) => {
        let event;
        try {
            event = JSON.parse(json);
        } catch {
            return;
        }
        if (event && typeof event === 'object') {
            state.output += outputIn(event);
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

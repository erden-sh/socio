// What the socio evals share: JSON requests as the test person, and one chat
// turn read to its end. Nothing secret is printed: an error has a status and a
// code, never a body.
const TIMEOUT_MS = 20_000;
/** A turn with several tool calls takes a while. */
const TURN_TIMEOUT_MS = 300_000;

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param options `session`: the person's cookie as a Cookie header value; `fetchImpl` is injectable for tests */
export function chatClient({ site, session, fetchImpl = fetch }) {
    const base = new URL(site);
    const headers = (json) => ({
        Accept: 'application/json',
        'User-Agent': 'socio-site-eval/1',
        Cookie: session,
        Origin: base.origin,
        ...(json ? { 'Content-Type': 'application/json' } : {}),
    });
    /** One JSON request; throws a message with a status, never a body. */
    const api = async (method, path, body) => {
        const response = await fetchImpl(new URL(`/api${path}`, base), {
            method,
            redirect: 'manual',
            signal: AbortSignal.timeout(TIMEOUT_MS),
            headers: headers(body !== undefined),
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const json = await response.json().catch(() => undefined);
        if (!response.ok) {
            const code = isObject(json) && typeof json.code === 'string' ? ` ${json.code}` : '';
            throw new Error(`${method} ${path}: HTTP ${response.status}${code}`);
        }
        return json;
    };
    let turns = 0;
    /** One message to a socio in a chat, and every event of its turn. */
    const turn = async (socio, chat, content) => {
        const runId = `eval-${Date.now()}-${++turns}`;
        const response = await fetchImpl(new URL(`/api/copilotkit/agent/${socio}/run`, base), {
            method: 'POST',
            redirect: 'manual',
            signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
            headers: { ...headers(true), Accept: 'text/event-stream' },
            body: JSON.stringify({
                threadId: chat,
                runId,
                messages: [{ id: `${runId}-m`, role: 'user', content }],
                tools: [],
                context: [],
                state: {},
                forwardedProps: {},
            }),
        });
        if (!response.ok) {
            throw new Error(`the turn: HTTP ${response.status}`);
        }
        const events = [];
        const decoder = new TextDecoder();
        let buffer = '';
        for await (const chunk of response.body) {
            buffer += decoder.decode(chunk, { stream: true });
            let index;
            while ((index = buffer.indexOf('\n\n')) >= 0) {
                const frame = buffer.slice(0, index);
                buffer = buffer.slice(index + 2);
                for (const line of frame.split('\n')) {
                    if (line.startsWith('data:')) {
                        try {
                            events.push(JSON.parse(line.slice(5).trim()));
                        } catch {
                            // A frame that isn't JSON is no event.
                        }
                    }
                }
            }
        }
        return events;
    };
    return { api, turn };
}

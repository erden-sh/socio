// Eval: can a socio build a dashboard from a plain request on this site?
// It starts a chat with the given socio, asks for a dashboard over a dataset
// (a monthly bar chart, a tile with this month against last month, a table of
// the top categories), waits for the turn, and reports whether a draft
// dashboard was made, how many tool calls failed and the first line of the
// reply. Read-only except the chat and the draft the socio makes for the test
// person: it deletes neither (the person removes them in Settings and
// Dashboards).
//
//   node scripts/eval-socio-dashboard.mjs <site-url> --socio <socio-id> --dataset <dataset-id>
//
// The credential comes from a file, never the command line
// (docs/OPERATIONS-SITE-CHECK.md): SOCIO_CHECK_SESSION_FILE holds a test
// person's session cookie as a Cookie header value (name=value);
// SOCIO_CHECK_SESSION holds the same in the environment. Nothing secret is
// printed. The dataset must be one that socio may read.
//
// Exit 0 when a draft was made and every failed tool call was recovered from (a
// later call of the same tool worked; a validate or preview answer that found
// problems in the draft is a finding, not a failure), 1 when not, 2 for a usage
// error.
import console from 'node:console';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { secretFrom } from './check-site-dataviews.mjs';

const TIMEOUT_MS = 20_000;
/** A turn with several tool calls takes a while. */
const TURN_TIMEOUT_MS = 300_000;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The request a person would make, for one dataset. */
export const requestFor = (dataset) =>
    `Make me a dashboard over the dataset ${dataset}: listing changes per month as a bar chart, a tile with this month's total against last month, and a table of the top categories.`;

/** Whether a tool's JSON answer is a refusal or a failure. */
export function failedAnswer(content) {
    let answer;
    try {
        answer = JSON.parse(content);
    } catch {
        // A result that isn't JSON is a failure message of the harness.
        return /error|fail/i.test(String(content).slice(0, 200));
    }
    if (!isObject(answer)) {
        return false;
    }
    return (
        answer.ok === false ||
        ['error', 'not_found', 'conflict'].includes(answer.outcome) ||
        answer.status === 'error' ||
        (typeof answer.error === 'string' && answer.error !== '')
    );
}

/**
 * Tools whose `ok: false` is a finding, not a failure: they check a draft the socio wrote, and a
 * socio that reads their problems and fixes the draft is doing the job (validate, then create).
 */
const CHECK_TOOLS = new Set(['validate_dashboard', 'preview_dashboard']);

/** A check tool's answer that found problems in the draft (`ok: false`, or `dashboards.invalid`, with `problems`), as against a refusal. */
export function checkFinding(name, content) {
    if (!CHECK_TOOLS.has(name)) {
        return false;
    }
    try {
        const answer = JSON.parse(content);
        if (!isObject(answer) || !Array.isArray(answer.problems) || answer.error) {
            return false;
        }
        // validate_dashboard answers ok: false; preview_dashboard answers the invalid-definition
        // outcome. Any other refusal (a missing source, no access) stays a failure.
        return answer.ok === false || (answer.outcome === 'error' && answer.code === 'dashboards.invalid');
    } catch {
        return false;
    }
}

/** What a turn's events add up to: its tool calls, the failed ones, the checks that found problems, and the reply. */
export function summarize(events) {
    const names = new Map();
    const results = [];
    const created = [];
    let reply = '';
    let lastMessage;
    let error;
    for (const event of events) {
        if (event.type === 'TOOL_CALL_START') {
            names.set(event.toolCallId, event.toolCallName);
        } else if (event.type === 'TOOL_CALL_RESULT') {
            const name = names.get(event.toolCallId) ?? 'tool';
            const content = String(event.content ?? '');
            const finding = checkFinding(name, content);
            const failed = !finding && failedAnswer(content);
            results.push({ name, failed, finding });
            // A draft this turn made: the id its successful create_dashboard answered.
            if (name === 'create_dashboard' && !failed) {
                try {
                    const id = JSON.parse(String(event.content)).dashboard?.id;
                    if (typeof id === 'string') {
                        created.push(id);
                    }
                } catch {
                    // Not an answer with an id: nothing made.
                }
            }
        } else if (event.type === 'TEXT_MESSAGE_START') {
            lastMessage = event.messageId;
            reply = '';
        } else if (
            event.type === 'TEXT_MESSAGE_CONTENT' &&
            (lastMessage === undefined || event.messageId === lastMessage)
        ) {
            reply += event.delta ?? '';
        } else if (event.type === 'RUN_ERROR') {
            error = String(event.message ?? 'the run failed');
        }
    }
    const failed = results.filter((r) => r.failed);
    // A failed call the socio recovered from: a later call of the same tool worked.
    const unrecovered = failed.filter(
        (r) => !results.slice(results.indexOf(r) + 1).some((later) => later.name === r.name && !later.failed),
    );
    return {
        toolCalls: results.length,
        failedCalls: failed.length,
        unrecoveredCalls: unrecovered.length,
        checkFindings: results.filter((r) => r.finding).length,
        failedTools: [...new Set(failed.map((r) => r.name))],
        created,
        readDocs: results.some((r) => r.name === 'read_docs'),
        firstLine: reply.trim().split('\n', 1)[0].slice(0, 300),
        finished: events.some((e) => e.type === 'RUN_FINISHED'),
        error,
    };
}

/** Runs the eval against one site; `fetchImpl` is injectable for tests. Returns the findings. */
export async function runEval({ site, session, socio, dataset, fetchImpl = fetch }) {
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
    const drafts = async () =>
        new Map(
            ((await api('GET', '/dashboards'))?.dashboards ?? [])
                .filter((d) => d.status === 'draft')
                .map((d) => [d.id, d.title]),
        );

    const before = await drafts();
    const chat = await api('POST', '/conversations', { dotId: socio, title: 'Dashboard eval' });
    const events = [];
    const response = await fetchImpl(new URL(`/api/copilotkit/agent/${socio}/run`, base), {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
        headers: { ...headers(true), Accept: 'text/event-stream' },
        body: JSON.stringify({
            threadId: chat.id,
            runId: `eval-${Date.now()}`,
            messages: [{ id: `eval-${Date.now()}-m`, role: 'user', content: requestFor(dataset) }],
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
        }),
    });
    if (!response.ok) {
        throw new Error(`the turn: HTTP ${response.status}`);
    }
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
    const after = await drafts();
    const summary = summarize(events);
    // Only a draft this turn's own create_dashboard answered counts: another chat's is not proof.
    const made = [...after]
        .filter(([id]) => !before.has(id) && summary.created.includes(id))
        .map(([id, title]) => ({ id, title }));
    return { chat: chat.id, drafts: made, ...summary };
}

/** The report: one line per finding, then the verdict. */
export function report(site, found) {
    // A stream that ended before RUN_FINISHED proves nothing.
    // A failed call the socio recovered from (a later call of the same tool worked) doesn't fail the run.
    const ok = found.finished && found.drafts.length > 0 && found.unrecoveredCalls === 0 && !found.error;
    return {
        ok,
        text: [
            `socio dashboard eval: ${new URL(site).origin}`,
            `draft dashboard: ${found.drafts.length ? `yes (${found.drafts.map((d) => `${d.id} "${d.title}"`).join(', ')})` : 'no'}`,
            `tool calls: ${found.toolCalls}, failed: ${found.failedCalls}${found.failedTools.length ? ` (${found.failedTools.join(', ')})` : ''}${found.failedCalls ? `, not recovered: ${found.unrecoveredCalls}` : ''}`,
            ...(found.checkFindings
                ? [`checks that found problems: ${found.checkFindings} (validate or preview; not failures)`]
                : []),
            `read the docs: ${found.readDocs ? 'yes' : 'no'}`,
            ...(found.finished ? [] : ['run finished: no (the stream ended early)']),
            ...(found.error ? [`run error: ${found.error}`] : []),
            `reply: ${found.firstLine || '(none)'}`,
            `chat: ${found.chat} (left in place, with its draft)`,
            ok ? 'result: ok' : 'result: FAILED',
        ].join('\n'),
    };
}

/** Parses the arguments; throws a usage error. */
export function parseArgs(argv) {
    const out = {};
    const rest = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--socio' || arg === '--dataset') {
            const value = argv[++i];
            if (!value || value.startsWith('-')) {
                throw new Error(`${arg} needs a value`);
            }
            out[arg.slice(2)] = value;
        } else if (arg.startsWith('-')) {
            throw new Error(`unknown option ${arg}`);
        } else {
            rest.push(arg);
        }
    }
    if (rest.length !== 1) {
        throw new Error('give the site URL');
    }
    if (!out.socio || !out.dataset) {
        throw new Error('give --socio and --dataset');
    }
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(out.socio) || !/^[A-Za-z0-9_-]{1,100}$/.test(out.dataset)) {
        throw new Error('--socio and --dataset are ids');
    }
    let url;
    try {
        url = new URL(rest[0]);
    } catch {
        throw new Error('the site URL is not a URL');
    }
    // A cookie must never travel in clear text beyond this machine.
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
        throw new Error('the site URL must be https (http only on loopback)');
    }
    return { ...out, site: url.origin };
}

async function main() {
    let options;
    try {
        options = parseArgs(process.argv.slice(2));
    } catch (error) {
        console.error(
            `usage: eval-socio-dashboard.mjs <site-url> --socio <socio-id> --dataset <dataset-id>\n${error instanceof Error ? error.message : 'bad arguments'}`,
        );
        return 2;
    }
    let session;
    try {
        session = secretFrom(process.env, 'SOCIO_CHECK_SESSION');
    } catch {
        console.error('could not read the credential file');
        return 2;
    }
    if (!session) {
        console.error('set SOCIO_CHECK_SESSION_FILE to a file with the test person’s session cookie');
        return 2;
    }
    try {
        const outcome = report(options.site, await runEval({ ...options, session }));
        console.log(outcome.text);
        return outcome.ok ? 0 : 1;
    } catch (error) {
        console.error(`eval failed: ${error instanceof Error ? error.message : 'unknown error'}`);
        return 1;
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    process.exitCode = await main();
}

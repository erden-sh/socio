// Runs the metrics eval's cases against a site that has its made-up data
// (tests/helpers/metric-eval-seed.ts), and scores them. It saves drafts and
// approves cards as the test person, so only ever on a throwaway server.
import { metricCases } from './cases.mjs';
import { evalWorld } from './world.mjs';

/** The most a person answers in one case. */
const MAX_TURNS = 4;
/** How long the socio may take to carry on after a decision. */
const CONTINUES_MS = 300_000;

const parsed = (value) => {
    try {
        return JSON.parse(value);
    } catch {
        return undefined;
    }
};
const REFUSED = new Set(['error', 'not_found', 'conflict', 'invalid', 'forbidden']);
const worked = (answer) => !!answer && !answer.error && !REFUSED.has(answer.outcome) && answer.ok !== false;

/** @param site `{ api, say }`: `api` is one JSON request as the test person, `say` one chat turn to its end */
export async function runMetricEval({ api, say, socio, today, only, pause = 500 }) {
    const world = evalWorld(today);
    const { datasets } = await api('GET', '/data');
    const datasetId = (name) => {
        const found = datasets.find((one) => one.name === name);
        if (!found) {
            throw new Error(`the site has no dataset “${name}”: seed it first (docs/OPERATIONS-SITE-CHECK.md)`);
        }
        return found.id;
    };
    const known = new Set(world.metrics.map(({ definition }) => definition.metric));

    /** A metric's draft and what it computes over last month, or as of now. */
    const read = async (name, now) => {
        const { metric } = await api('GET', `/metrics/${name}`);
        const { definition, status } = metric;
        try {
            const tried = await api('POST', '/metrics/try', {
                definition,
                ...(now ? {} : { range: { between: world.lastMonth } }),
            });
            const cents = tried.unit.unit === 'money' && tried.unit.minorUnits;
            return { name, status, definition, value: tried.value === null ? null : tried.value / (cents ? 100 : 1) };
        } catch (error) {
            return { name, status, definition, value: null, problem: error.message };
        }
    };
    /** The metric a case's socio saved. */
    const savedOver = async (dataset, now) => {
        const { metrics } = await api('GET', `/metrics?dataset=${dataset}`);
        const mine = metrics.find(({ metric }) => !known.has(metric));
        return mine && read(mine.metric, now);
    };

    const runCase = async (one) => {
        const dataset = datasetId(one.dataset);
        const chat = await api('POST', '/conversations', { dotId: socio, title: `Metrics eval: ${one.name}` });
        const state = { turns: [], approved: [], saved: undefined, metric: undefined, said: '' };
        const usage = { input: 0, output: 0 };
        let after = 0;

        /** What the runs since the last look did and said. */
        const newRuns = async () => {
            const { runs } = await api('GET', `/conversations/${chat.id}/history?after=${after}`);
            after = runs.at(-1)?.seq ?? after;
            const messages = runs.flatMap((run) => run.messages);
            const light = Object.assign({}, ...runs.map((run) => run.light));
            const calls = [];
            for (const message of messages) {
                for (const { id, function: asked } of message.role === 'assistant' ? (message.toolCalls ?? []) : []) {
                    const result = messages.find((m) => m.role === 'tool' && m.toolCallId === id)?.content;
                    const whole = light[id]
                        ? (await api('GET', `/conversations/${chat.id}/tool-results/${encodeURIComponent(id)}`)).content
                        : result;
                    calls.push({ name: asked.name, args: parsed(asked.arguments) ?? {}, ok: worked(parsed(whole)) });
                }
            }
            const reply = messages
                .filter((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim())
                .map((m) => m.content.trim())
                .join('\n');
            return { calls, reply, failed: runs.some((run) => run.failure) };
        };
        /** Approves what the socio asked for in this chat, and waits until it has carried on. */
        const approve = async () => {
            const { pending } = await api('GET', '/approvals');
            const cards = pending.filter((card) => card.threadId === chat.id);
            for (const card of cards) {
                state.approved.push(card.words?.values ?? {});
                await api('POST', `/approvals/${card.id}/decision`, { decision: 'approve' });
            }
            const until = Date.now() + CONTINUES_MS;
            for (const card of cards) {
                for (;;) {
                    const { continuation } = await api('GET', `/approvals/${card.id}`);
                    if (!continuation || !['waiting', 'running'].includes(continuation.status)) {
                        break;
                    }
                    if (Date.now() > until) {
                        throw new Error('the socio didn’t carry on after the approval in time');
                    }
                    await new Promise((done) => setTimeout(done, pause));
                }
            }
            return cards.length;
        };

        let message = one.says;
        while (message && state.turns.length < MAX_TURNS) {
            const savedBefore = state.saved;
            const said = await say(chat.id, message);
            usage.input += said.input;
            usage.output += said.output;
            const turn = { message, savedBefore, ...(await newRuns()) };
            if (said.error) {
                throw new Error(said.error);
            }
            // At most one more look: what it asks for after going on waits for the person's next answer.
            if (await approve()) {
                const more = await newRuns();
                turn.calls.push(...more.calls);
                turn.reply = [turn.reply, more.reply].filter(Boolean).join('\n');
            }
            state.saved = await savedOver(dataset, one.now);
            turn.savedAfter = state.saved;
            state.turns.push(turn);
            message = one.next(state);
        }
        if (one.metric) {
            state.metric = await read(one.metric, one.now);
        }
        state.said = state.turns.map(({ reply }) => reply).join('\n');
        return { ...state, usage };
    };

    const cases = metricCases(world);
    const unknown = only?.filter((name) => !cases.some((one) => one.name === name)) ?? [];
    if (unknown.length) {
        throw new Error(`no such case: ${unknown.join(', ')}. There are ${cases.map(({ name }) => name).join(', ')}`);
    }
    const results = [];
    for (const one of cases.filter(({ name }) => !only?.length || only.includes(name))) {
        try {
            const state = await runCase(one);
            const checks = one.checks(state);
            results.push({ ...one, ok: checks.every(({ ok }) => ok), checks, turns: state.turns, usage: state.usage });
        } catch (error) {
            results.push({ ...one, ok: false, checks: [], turns: [], error: error.message });
        }
    }
    return results;
}

/** The report: each case with its checks and every reply, then the verdict. */
export function metricReport(results) {
    const passed = results.filter(({ ok }) => ok).length;
    const total = (key) => results.reduce((sum, { usage }) => sum + (usage?.[key] ?? 0), 0);
    return {
        ok: results.length > 0 && passed === results.length,
        text: [
            'socio metrics eval',
            ...results.flatMap(({ name, about, ok, checks, turns, error }) => [
                '',
                `${ok ? 'ok    ' : 'FAILED'} ${name}: ${about}`,
                ...(error ? [`  stopped: ${error}`] : []),
                ...checks.map((c) => `  ${c.ok ? '+' : '-'} ${c.name}${c.detail ? `: ${c.detail}` : ''}`),
                ...turns.flatMap(({ message, calls, reply }) => [
                    `  person: ${message}`,
                    `  tools:  ${calls.map((c) => (c.ok ? c.name : `${c.name} (refused)`)).join(', ') || 'none'}`,
                    `  socio:  ${reply.replaceAll('\n', '\n          ') || '(nothing)'}`,
                ]),
            ]),
            '',
            `passed: ${passed} of ${results.length}`,
            `reported by the model, without what follows an approval: ${total('input')} tokens in, ${total('output')} out`,
        ].join('\n'),
    };
}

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
            throw new Error(
                `the site has no dataset “${name}”: it needs the eval’s data (tests/helpers/metric-eval-seed.ts)`,
            );
        }
        return found.id;
    };

    /** What a definition computes over last month, or as of now. */
    const computed = async (definition, now) => {
        try {
            const tried = await api('POST', '/metrics/try', {
                definition,
                ...(now ? {} : { range: { between: world.lastMonth } }),
            });
            const cents = tried.unit.unit === 'money' && tried.unit.minorUnits;
            return { value: tried.value === null ? null : tried.value / (cents ? 100 : 1) };
        } catch (error) {
            return { value: null, problem: error.message };
        }
    };
    /** A metric as it is stored now, and what it computes. */
    const read = async (name, now) => {
        const { metric } = await api('GET', `/metrics/${name}`);
        const { definition, status } = metric;
        return { name, status, definition, ...(await computed(definition, now)) };
    };
    /** A definition as the socio sent it, with what the tool fills in. */
    const sent = (asked) => {
        const definition = typeof asked === 'string' ? (parsed(asked) ?? {}) : (asked ?? {});
        const pinned = ['numerator', 'denominator'].flatMap((side) =>
            definition[side] ? [[side, { version: 1, ...definition[side] }]] : [],
        );
        return { schema: 1, ...definition, ...Object.fromEntries(pinned) };
    };

    /** Each request to the model in these turns, as its provider counted it: Socio's own record of a run. */
    const callsTo = async (runIds) => {
        const calls = [];
        for (const runId of runIds) {
            const { trace } = await api('GET', `/runs/${runId}/trace`);
            for (const { inputTokens, cachedTokens, outputTokens, reasoningTokens } of trace?.rounds ?? []) {
                calls.push({ in: inputTokens, cached: cachedTokens, out: outputTokens, reasoning: reasoningTokens });
            }
        }
        return calls;
    };

    const runCase = async (one, state, runIds) => {
        datasetId(one.dataset);
        const chat = await api('POST', '/conversations', { dotId: socio, title: `Metrics eval: ${one.name}` });
        let after = 0;

        /** What the runs since the last look did and said. */
        const newRuns = async () => {
            const { runs } = await api('GET', `/conversations/${chat.id}/history?after=${after}`);
            after = runs.at(-1)?.seq ?? after;
            runIds.push(...runs.map((run) => run.runId));
            const messages = runs.flatMap((run) => run.messages);
            const light = Object.assign({}, ...runs.map((run) => run.light));
            const calls = [];
            for (const message of messages) {
                for (const { id, function: asked } of message.role === 'assistant' ? (message.toolCalls ?? []) : []) {
                    const result = messages.find((m) => m.role === 'tool' && m.toolCallId === id)?.content;
                    const whole = light[id]
                        ? (await api('GET', `/conversations/${chat.id}/tool-results/${encodeURIComponent(id)}`)).content
                        : result;
                    const answer = parsed(whole);
                    calls.push({ name: asked.name, args: parsed(asked.arguments) ?? {}, ok: worked(answer), answer });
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
            const turn = { message, savedBefore, ...(await newRuns()) };
            state.turns.push(turn);
            if (said.error) {
                throw new Error(said.error);
            }
            // At most one more look: what it asks for after going on waits for the person's next answer.
            if (await approve()) {
                const more = await newRuns();
                turn.calls.push(...more.calls);
                turn.reply = [turn.reply, more.reply].filter(Boolean).join('\n');
            }
            // Only what this chat saved counts, and each time it did: a wrong one put right is still one.
            const saves = turn.calls.filter(({ name, ok, answer }) => name === 'define_metric' && ok && answer.metric);
            for (const { args, answer } of saves) {
                state.saves.push({ name: answer.metric, ...(await computed(sent(args.definition), one.now)) });
            }
            state.saved = state.saves.length ? await read(state.saves.at(-1).name, one.now) : undefined;
            turn.savedAfter = state.saved;
            message = one.next(state);
        }
        if (one.metric) {
            state.metric = await read(one.metric, one.now);
        }
    };

    const cases = metricCases(world);
    const unknown = only?.filter((name) => !cases.some((one) => one.name === name)) ?? [];
    if (unknown.length) {
        throw new Error(`no such case: ${unknown.join(', ')}. There are ${cases.map(({ name }) => name).join(', ')}`);
    }
    const results = [];
    for (const one of cases.filter(({ name }) => !only?.length || only.includes(name))) {
        const runIds = [];
        const model = () => callsTo(runIds).catch(() => []);
        const state = { turns: [], approved: [], saves: [], saved: undefined, metric: undefined };
        try {
            await runCase(one, state, runIds);
            const checks = one.checks(state);
            results.push({
                ...one,
                ok: checks.every(({ ok }) => ok),
                checks,
                turns: state.turns,
                model: await model(),
            });
        } catch (error) {
            results.push({
                ...one,
                ok: false,
                checks: [],
                turns: state.turns,
                error: error.message,
                model: await model(),
            });
        }
    }
    return results;
}

const KINDS = ['in', 'cached', 'out', 'reasoning'];
/** Tokens added up; "not reported" for a kind the provider never gave. `cached` is part of `in`, `reasoning` of `out`. */
export function tokens(calls) {
    const of = (kind) => {
        const known = calls.filter((call) => call[kind] !== undefined);
        return known.length ? known.reduce((sum, call) => sum + call[kind], 0) : 'not reported';
    };
    return Object.fromEntries(KINDS.map((kind) => [kind, of(kind)]));
}
const tokenText = (calls) =>
    `${calls.length} calls, ${KINDS.map((kind) => `${kind} ${tokens(calls)[kind]}`).join(', ')}`;

/** The report: each case with its checks and every reply, then the verdict. */
export function metricReport(results) {
    const passed = results.filter(({ ok }) => ok).length;
    return {
        ok: results.length > 0 && passed === results.length,
        text: [
            'socio metrics eval',
            ...results.flatMap(({ name, about, ok, checks, turns, error, model, read = [] }) => [
                '',
                `${ok ? 'ok    ' : 'FAILED'} ${name}: ${about}`,
                ...(error ? [`  stopped: ${error}`] : []),
                ...checks.map((c) => `  ${c.ok ? '+' : '-'} ${c.name}${c.detail ? `: ${c.detail}` : ''}`),
                `  tokens: ${tokenText(model)}`,
                ...model.map(
                    (c, i) => `    call ${i + 1}: ${KINDS.map((kind) => `${kind} ${c[kind] ?? '-'}`).join(', ')}`,
                ),
                ...turns.flatMap(({ message, calls, reply }) => [
                    `  person: ${message}`,
                    `  tools:  ${calls.map((c) => (c.ok ? c.name : `${c.name} (refused)`)).join(', ') || 'none'}`,
                    `  socio:  ${reply.replaceAll('\n', '\n          ') || '(nothing)'}`,
                ]),
                ...read.map((question) => `  ? ${question}`),
            ]),
            '',
            `passed, as far as a program can tell: ${passed} of ${results.length}`,
            `left for a person to read: ${results.reduce((sum, { read = [] }) => sum + read.length, 0)} questions, marked with ? above`,
            `tokens, as the provider counted them, without the chats’ titles: ${tokenText(results.flatMap(({ model }) => model))}`,
        ].join('\n'),
    };
}

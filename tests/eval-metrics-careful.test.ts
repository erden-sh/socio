// What stands between the metrics eval and a model other people use too, against stand-in models: no network.
import { createServer, type RequestListener, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, expect, it, vi } from 'vitest';

// @ts-expect-error: a plain script, without types.
import { readAnswer } from '../scripts/eval-metrics/answer.mjs';
// @ts-expect-error: a plain script, without types.
import { carefulModel, timingText } from '../scripts/eval-metrics/careful.mjs';

import { wireFor } from './fixtures/fake-model-wire.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const event = (one: object) => `data: ${JSON.stringify(one)}\n\n`;
const chunk = (delta: object) => event({ choices: [{ delta }] });
const DONE = 'data: [DONE]\n\n';

async function behind(answer: RequestListener, limits: Record<string, unknown> = {}) {
    const model = createServer(answer);
    await new Promise<void>((ready) => model.listen(0, '127.0.0.1', ready));
    cleanup.push(() => (model.closeAllConnections(), new Promise((closed) => model.close(closed))));
    const onStop = vi.fn();
    const careful = await carefulModel({
        to: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
        ...{ pause: 0, start: 2_000, gap: 2_000, whole: 4_000, onStop, ...limits },
    });
    cleanup.push(careful.close);
    const ask = async (body = '{}') => {
        const response = await fetch(`${careful.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { authorization: 'Bearer made-up' },
            body,
        });
        return { status: response.status, text: await response.text().catch(() => 'cut off') };
    };
    return {
        ask,
        onStop,
        timings: careful.timings as unknown[],
        url: `${careful.baseUrl}/chat/completions`,
        stop: careful.stop,
    };
}

it('passes a request and its answer on unchanged, one at a time, with a pause between', async () => {
    let now = 0;
    let most = 0;
    const seen: Array<{ url?: string; auth?: string; body: string; at: number }> = [];
    const ends: number[] = [];
    const { ask, onStop, timings } = await behind(
        (request, response) => {
            most = Math.max(most, ++now);
            let body = '';
            const at = performance.now();
            request.on('data', (part) => (body += part));
            request.on('end', async () => {
                seen.push({ url: request.url, auth: request.headers.authorization, body, at });
                await wait(30);
                now--;
                ends.push(performance.now());
                response.end(chunk({ role: 'assistant', content: '' }) + chunk({ content: 'Yes.' }) + DONE);
            });
        },
        { pause: 60 },
    );
    const answers = await Promise.all(['{"a":1}', '{"a":2}', '{"a":3}'].map(ask));
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(answers[0]!.text).toBe(chunk({ role: 'assistant', content: '' }) + chunk({ content: 'Yes.' }) + DONE);
    expect(seen.map(({ body }) => body).sort()).toEqual(['{"a":1}', '{"a":2}', '{"a":3}']);
    expect(seen[0]).toMatchObject({ url: '/v1/chat/completions', auth: 'Bearer made-up' });
    expect(most).toBe(1);
    expect(seen[1]!.at - ends[0]!).toBeGreaterThan(50);
    expect(onStop).not.toHaveBeenCalled();
    expect(timingText(timings)).toMatch(/^answers: 3, started after /);
});

it.each([
    ['starts late', { start: 80 }, 'to start', (write: (text: string) => void) => write(chunk({ content: '' }))],
    ['goes silent', { gap: 80 }, 'silent', (write: (text: string) => void) => write(chunk({ content: 'Y' }))],
])('ends it all when an answer %s: nothing more is sent', async (_, limits, why, first) => {
    let asked = 0;
    let left = false;
    const { ask, onStop } = await behind((request, response) => {
        asked++;
        response.once('close', () => (left = true));
        response.writeHead(200);
        first((text) => response.write(text));
    }, limits);
    // The second already waits when the first is given up.
    const both = await Promise.all([ask(), ask()]);
    expect(both[1]!.status).toBe(503);
    expect((await ask()).status).toBe(503);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop.mock.calls[0]![0]).toContain(why);
    expect(asked).toBe(1);
    await vi.waitFor(() => expect(left).toBe(true));
});

it('ends it all when answers start much later than they did', async () => {
    let delay = 5;
    const { ask, onStop } = await behind(
        async (_, response) => {
            await wait(delay);
            // Written with spaces, as some servers do.
            response.end(`data: {"choices": [{"delta": {"content": "Yes."}}]}\n\ndata: [DONE]\n\n`);
        },
        { usual: { after: 3, times: 3, ms: 100 } },
    );
    await ask();
    await ask();
    await ask();
    expect(onStop).not.toHaveBeenCalled();
    delay = 250;
    expect((await ask()).status).toBe(200);
    expect(onStop.mock.calls[0]![0]).toContain('usually');
    expect((await ask()).status).toBe(503);
});

it('ends it all when a stream is kept open but says nothing new', async () => {
    const { ask, onStop } = await behind(
        (_, response) => {
            response.write(chunk({ content: 'Y' }));
            const more = setInterval(() => response.write(`: keep-alive\n\n${chunk({ content: '' })}`), 20);
            response.once('close', () => clearInterval(more));
        },
        { gap: 120 },
    );
    await ask();
    expect(onStop.mock.calls[0]![0]).toContain('silent');
    expect((await ask()).status).toBe(503);
});

it('gives up at once when it is told to, and asks nothing more', async () => {
    let asked = 0;
    let left = false;
    const { ask, onStop, stop } = await behind((_, response) => {
        asked++;
        response.once('close', () => (left = true));
        response.write(chunk({ content: 'Y' }));
    });
    // One is with the model, and one waits.
    const both = [ask(), ask()];
    await vi.waitFor(() => expect(asked).toBe(1));
    stop('interrupted');
    expect((await both[1]!).status).toBe(503);
    expect((await ask()).status).toBe(503);
    await vi.waitFor(() => expect(left).toBe(true));
    expect(asked).toBe(1);
    expect(onStop).toHaveBeenCalledExactlyOnceWith('interrupted');
});

it('leaves a model alone that fails three times in a row, answers or not', async () => {
    // 0: the connection breaks before an answer; 1: in the middle of one.
    const says = [500, 200, 429, 0, 1];
    let asked = 0;
    const { ask, onStop } = await behind((_, response) => {
        const status = says[asked++]!;
        if (!status) {
            response.destroy();
            return;
        }
        if (status === 1) {
            response.write(chunk({ content: 'Y' }));
            setTimeout(() => response.destroy(), 20);
            return;
        }
        response.writeHead(status);
        response.end(chunk({ content: 'Yes.' }) + DONE);
    });
    const got = [];
    for (let n = 0; n < 7; n++) {
        got.push((await ask()).status);
    }
    expect(got).toEqual([500, 200, 429, 502, 200, 503, 503]);
    expect(asked).toBe(5);
    expect(onStop.mock.calls).toEqual([['the model failed 3 times in a row']]);
});

const failed = { error: { message: 'made up' } };
const said = { type: 'response.output_text.delta', delta: 'Yes.' };
const thought = { type: 'response.reasoning_text.delta', delta: 'Hm' };
const called = { type: 'function_call', name: 'list', arguments: '' };
const response = (type: string, more: object = {}) =>
    event({ type: `response.${type}`, response: { status: type, output: [], error: null, ...more } });
const finish = (finish_reason: string, delta: object = {}) => event({ choices: [{ delta, finish_reason }] }) + DONE;
const message = (content: string, finish_reason = 'stop') =>
    JSON.stringify({ choices: [{ message: { content }, finish_reason }] });
const text = [{ type: 'message', content: [{ type: 'output_text', text: 'Yes.' }] }];
const whole = (status: string, output: object[] = [], error: object | null = null) =>
    JSON.stringify({ object: 'response', status, output, error });

// Every way an answer can end, on either API: whether the model is well, or it counts toward the three failures.
it.each([
    ['complete', 'well', chunk({ content: 'Yes.' }) + finish('stop'), event(said) + response('completed')],
    [
        'complete, without its last mark',
        'well',
        chunk({ content: 'Yes.' }) + DONE,
        response('completed', { output: text }),
    ],
    ['complete, whole', 'well', message('Yes.'), whole('completed', text)],
    [
        'a tool call without arguments',
        'well',
        chunk({ tool_calls: [{ function: { name: 'list', arguments: '' } }] }) + finish('tool_calls'),
        event({ type: 'response.output_item.added', item: called }) + response('completed'),
    ],
    [
        'the model declines',
        'well',
        chunk({ refusal: 'No.' }) + finish('stop'),
        event({ type: 'response.refusal.delta', delta: 'No.' }) + response('completed'),
    ],
    [
        'only reasoning',
        'well',
        chunk({ reasoning_content: 'Hm' }) + finish('stop'),
        event(thought) + response('completed'),
    ],
    ['cut off with text', 'well', chunk({ content: 'Yes' }) + finish('length'), event(said) + response('incomplete')],
    [
        'cut off while reasoning',
        'well',
        chunk({ reasoning: 'Hm' }) + finish('length'),
        event(thought) + response('incomplete'),
    ],
    ['cut off with nothing', 'a failure', finish('length'), response('incomplete')],
    ['cut off with nothing, whole', 'a failure', message('', 'length'), whole('incomplete')],
    ['empty', 'a failure', chunk({ role: 'assistant', content: '' }) + finish('stop'), response('completed')],
    ['empty, whole', 'a failure', message(''), whole('completed')],
    ['no body at all', 'a failure', '', ''],
    ['failed inside a 200', 'a failure', event(failed), response('failed', failed)],
    [
        'failed inside a 200 after text',
        'a failure',
        chunk({ content: 'Yes' }) + event(failed) + DONE,
        event(said) + event({ type: 'error', message: 'made up' }),
    ],
    ['failed inside a 200, whole', 'a failure', JSON.stringify(failed), whole('failed', [], failed.error)],
    ['broken off after text, the connection closed as usual', 'a failure', chunk({ content: 'Yes' }), event(said)],
    ['no JSON', 'a failure', '<html>Bad gateway</html>', '<html>Bad gateway</html>'],
])('takes an answer for what it is: %s, %s', async (_, how, ...apis) => {
    for (const body of apis) {
        let asked = 0;
        // The third in a row, unless it is a good one.
        const { ask, onStop } = await behind((_request, answer) => {
            answer.writeHead(++asked === 3 ? 200 : 500);
            answer.end(asked === 3 ? body : '{}');
        });
        for (let n = 0; n < 5; n++) {
            await ask();
        }
        expect(asked).toBe(how === 'well' ? 5 : 3);
        expect(onStop).toHaveBeenCalledTimes(how === 'well' ? 0 : 1);
    }
});

it('doesn’t count a request that whoever asked gave up', async () => {
    let asked = 0;
    const { ask, url, onStop } = await behind((_, answer) => {
        if (++asked === 3) {
            answer.write(chunk({ content: 'Y' }));
            return;
        }
        answer.writeHead(500).end();
    });
    await ask();
    await ask();
    const left = new AbortController();
    const third = fetch(url, { method: 'POST', body: '{}', signal: left.signal }).then((answer) => answer.text());
    await vi.waitFor(() => expect(asked).toBe(3));
    left.abort();
    await expect(third).rejects.toThrow();
    // Neither a failure nor a good answer: the next one is the third.
    expect(onStop).not.toHaveBeenCalled();
    expect((await ask()).status).toBe(500);
    expect(onStop).toHaveBeenCalledTimes(1);
});

it('refuses at once what waits for a pause to end when it is told to stop', async () => {
    let asked = 0;
    const { ask, stop } = await behind((_, answer) => (asked++, answer.end(chunk({ content: 'Yes.' }) + DONE)), {
        pause: 60_000,
    });
    await ask();
    const waiting = ask();
    await wait(50);
    stop('interrupted');
    expect((await waiting).status).toBe(503);
    expect(asked).toBe(1);
}, 5_000);

it('counts the tokens of every request, as the provider did or else by size, and stops over the limit', async () => {
    const usage = { prompt_tokens: 30, completion_tokens: 10 };
    const replies = [
        // Streamed; whole, as for a title; cut off without a count, as in a turn that fails.
        (response: ServerResponse) =>
            response.end(chunk({ content: 'Yes.' }) + `data: ${JSON.stringify({ usage })}\n\n`),
        (response: ServerResponse) =>
            response.end(JSON.stringify({ choices: [{ message: { content: 'Title' } }], usage })),
        (response: ServerResponse) => (
            response.write(chunk({ content: 'x'.repeat(80) })),
            setTimeout(() => response.destroy(), 20)
        ),
    ];
    let asked = 0;
    const { ask, onStop } = await behind((_, response) => void replies[asked++]!(response), { mostTokens: 90 });
    await ask();
    await ask();
    expect(onStop).not.toHaveBeenCalled();
    // 80 so far, and 20 for the text alone.
    await ask().catch(() => undefined);
    await vi.waitFor(() => expect(onStop).toHaveBeenCalledTimes(1));
    expect(onStop.mock.calls[0]![0]).toContain('more than 90 tokens');
    expect((await ask()).status).toBe(503);
    expect(asked).toBe(3);
});

it('reads output and tokens on either API, streamed or whole, however it is written and cut', () => {
    const usage = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 };
    const read = (all: string, size: number) => {
        const reading = readAnswer();
        const bytes = Buffer.from(all);
        const outputs = [];
        for (let at = 0; at < bytes.length; at += size) {
            outputs.push(reading.part(bytes.subarray(at, at + size)).output);
        }
        return { ...reading.end(), early: outputs.some((n: number) => n > 0) };
    };
    const spaced = (all: string) =>
        all.replace(
            /^data: (\{.*)$/gm,
            (_, json) => `data: ${JSON.stringify(JSON.parse(json), null, 1).replaceAll('\n', ' ')}`,
        );
    for (const api of ['chat', 'responses'] as const) {
        const said = wireFor(api).text('Déjà vu') + wireFor(api).end(usage);
        const called = wireFor(api).toolCall('query', { a: 1 }, 0) + wireFor(api).end(usage);
        for (const size of [1, 7, 100_000]) {
            for (const written of [(all: string) => all, spaced]) {
                expect(read(written(said), size), api).toMatchObject({ tokens: 10, output: 7, early: true });
                // Its name and its arguments.
                expect(read(written(called), size), api).toMatchObject({ output: 12, early: true });
            }
        }
        const whole = JSON.stringify(wireFor(api).answer('Déjà vu'), null, 2);
        expect(read(whole, 7), api).toMatchObject({ output: 7, early: false });
        // Nothing said yet.
        expect(read(': keep-alive\n\ndata: [DONE]\n\n', 5)).toMatchObject({ output: 0, tokens: undefined });
    }
});

it('ends it all when an answer takes too long in all, though it never goes silent', async () => {
    const { ask, onStop } = await behind(
        (_, response) => {
            const more = setInterval(() => response.write(chunk({ content: 'Y' })), 20);
            response.once('close', () => clearInterval(more));
        },
        { whole: 200 },
    );
    await ask();
    expect(onStop.mock.calls[0]![0]).toContain('an answer took more than');
    expect((await ask()).status).toBe(503);
});

it('follows no redirect: nothing goes to a machine nobody named', async () => {
    let elsewhere = 0;
    const other = createServer((_, response) => (elsewhere++, response.end()));
    await new Promise<void>((ready) => other.listen(0, '127.0.0.1', ready));
    cleanup.push(() => new Promise((closed) => other.close(closed)));
    const { ask, onStop } = await behind((_, response) => {
        response.writeHead(307, { Location: `http://127.0.0.1:${(other.address() as AddressInfo).port}/v1` });
        response.end();
    });
    expect((await ask()).status).toBe(502);
    expect(elsewhere).toBe(0);
    expect(onStop).not.toHaveBeenCalled();
});

it('sends nothing for a request nobody waits for any more', async () => {
    let asked = 0;
    let release = () => {};
    const { ask, url } = await behind((_, response) => {
        asked++;
        release = () => response.end(chunk({ content: 'Yes.' }));
    });
    const first = ask();
    await vi.waitFor(() => expect(asked).toBe(1));
    const left = new AbortController();
    const second = fetch(url, { method: 'POST', body: '{}', signal: left.signal }).catch(() => 'left');
    await wait(50);
    left.abort();
    expect(await second).toBe('left');
    await wait(50);
    release();
    expect((await first).status).toBe(200);
    await wait(50);
    expect(asked).toBe(1);
});

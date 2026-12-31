// What stands between the metrics eval and a model other people use too, against stand-in models: no network.
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, expect, it, vi } from 'vitest';

// @ts-expect-error: a plain script, without types.
import { carefulModel, timingText } from '../scripts/eval-metrics/careful.mjs';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const chunk = (delta: object) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;

async function behind(answer: RequestListener, limits: Record<string, unknown> = {}) {
    const model = createServer(answer);
    await new Promise<void>((ready) => model.listen(0, '127.0.0.1', ready));
    cleanup.push(() => (model.closeAllConnections(), new Promise((closed) => model.close(closed))));
    const onSlow = vi.fn();
    const careful = await carefulModel({
        to: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
        ...{ pause: 0, start: 2_000, gap: 2_000, whole: 4_000, onSlow, ...limits },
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
    return { ask, onSlow, timings: careful.timings as unknown[], url: `${careful.baseUrl}/chat/completions` };
}

it('passes a request and its answer on unchanged, one at a time, with a pause between', async () => {
    let now = 0;
    let most = 0;
    const seen: Array<{ url?: string; auth?: string; body: string; at: number }> = [];
    const ends: number[] = [];
    const { ask, onSlow, timings } = await behind(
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
                response.end(chunk({ role: 'assistant', content: '' }) + chunk({ content: 'Yes.' }));
            });
        },
        { pause: 60 },
    );
    const answers = await Promise.all(['{"a":1}', '{"a":2}', '{"a":3}'].map(ask));
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(answers[0]!.text).toBe(chunk({ role: 'assistant', content: '' }) + chunk({ content: 'Yes.' }));
    expect(seen.map(({ body }) => body).sort()).toEqual(['{"a":1}', '{"a":2}', '{"a":3}']);
    expect(seen[0]).toMatchObject({ url: '/v1/chat/completions', auth: 'Bearer made-up' });
    expect(most).toBe(1);
    expect(seen[1]!.at - ends[0]!).toBeGreaterThan(50);
    expect(onSlow).not.toHaveBeenCalled();
    expect(timingText(timings)).toMatch(/^answers: 3, started after /);
});

it.each([
    ['starts late', { start: 80 }, 'to start', (write: (text: string) => void) => write(chunk({ content: '' }))],
    ['goes silent', { gap: 80 }, 'silent', (write: (text: string) => void) => write(chunk({ content: 'Y' }))],
])('ends it all when an answer %s: nothing more is sent', async (_, limits, why, first) => {
    let asked = 0;
    let left = false;
    const { ask, onSlow } = await behind((request, response) => {
        asked++;
        response.once('close', () => (left = true));
        response.writeHead(200);
        first((text) => response.write(text));
    }, limits);
    // The second already waits when the first is given up.
    const both = await Promise.all([ask(), ask()]);
    expect(both[1]!.status).toBe(503);
    expect((await ask()).status).toBe(503);
    expect(onSlow).toHaveBeenCalledTimes(1);
    expect(onSlow.mock.calls[0]![0]).toContain(why);
    expect(asked).toBe(1);
    await vi.waitFor(() => expect(left).toBe(true));
});

it('ends it all when answers start much later than they did', async () => {
    let delay = 5;
    const { ask, onSlow } = await behind(
        async (_, response) => {
            await wait(delay);
            response.end(chunk({ content: 'Yes.' }));
        },
        { usual: { after: 3, times: 3, ms: 100 } },
    );
    await ask();
    await ask();
    await ask();
    expect(onSlow).not.toHaveBeenCalled();
    delay = 250;
    expect((await ask()).status).toBe(200);
    expect(onSlow.mock.calls[0]![0]).toContain('usually');
    expect((await ask()).status).toBe(503);
});

it('ends it all when an answer takes too long in all, though it never goes silent', async () => {
    const { ask, onSlow } = await behind(
        (_, response) => {
            const more = setInterval(() => response.write(chunk({ content: 'Y' })), 20);
            response.once('close', () => clearInterval(more));
        },
        { whole: 200 },
    );
    await ask();
    expect(onSlow.mock.calls[0]![0]).toContain('an answer took more than');
    expect((await ask()).status).toBe(503);
});

it('follows no redirect: nothing goes to a machine nobody named', async () => {
    let elsewhere = 0;
    const other = createServer((_, response) => (elsewhere++, response.end()));
    await new Promise<void>((ready) => other.listen(0, '127.0.0.1', ready));
    cleanup.push(() => new Promise((closed) => other.close(closed)));
    const { ask, onSlow } = await behind((_, response) => {
        response.writeHead(307, { Location: `http://127.0.0.1:${(other.address() as AddressInfo).port}/v1` });
        response.end();
    });
    expect((await ask()).status).toBe(502);
    expect(elsewhere).toBe(0);
    expect(onSlow).not.toHaveBeenCalled();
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

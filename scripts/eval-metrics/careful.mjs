// Stands between the eval's server and a model that other people use too: one
// request at a time, with a pause after each, and an end to all of it once
// answers get slow, fail again and again or have cost too many tokens. Requests and answers pass through unchanged. Loopback only.
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { Readable } from 'node:stream';

import { readAnswer } from './answer.mjs';

/** After this many answers, one that starts this many times later than usual is slow too, if it took this long. */
const USUAL = { after: 5, times: 3, ms: 10_000 };

/** After this many failures in a row the model is left alone: any request that brought no answer (`readAnswer`, `well`). */
const FAILURES = 3;

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

/**
 * @param options `to`: the model's base URL. In ms: `pause` after each request, `start` the longest wait
 * for an answer's first output, `gap` the longest wait for more of it, `whole` the longest answer.
 * `mostTokens`: in and out, over all requests, those of failed turns and for titles too.
 * `onStop`: told once, with why; every request from then on is refused.
 */
export async function carefulModel({ to, pause, start, gap, whole, mostTokens = Infinity, onStop, usual = USUAL }) {
    /** How long each answer took to start, and in all. */
    const timings = [];
    let tokens = 0;
    let failures = 0;
    let slow;
    /** Gives up the request that is with the model now. */
    let giveUp = () => {};
    /** Ends the pause there is now. */
    let wake = () => {};
    let last = Promise.resolve();
    const refuse = (response) => {
        if (!response.headersSent) {
            response.writeHead(503, { 'Content-Type': 'application/json' });
        }
        response.end(JSON.stringify({ error: { message: `The eval has stopped: ${slow}` } }));
    };
    const stop = (why) => {
        if (!slow) {
            slow = why;
            onStop(why);
            wake();
        }
    };

    const failed = () => {
        if (++failures === FAILURES) {
            stop(`the model failed ${FAILURES} times in a row`);
        }
    };

    const forward = async (request, body, response) => {
        const abort = new AbortController();
        giveUp = () => abort.abort();
        const began = performance.now();
        const reading = readAnswer();
        let output = 0;
        let sent = false;
        let started;
        let timer;
        const within = (ms, why) => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                stop(why);
                abort.abort();
            }, ms);
        };
        const longest = setTimeout(() => {
            stop(`an answer took more than ${whole / 1000} s`);
            abort.abort();
        }, whole);
        const left = () => abort.abort();
        response.once('close', left);
        try {
            within(start, `an answer took more than ${start / 1000} s to start`);
            const headers = { 'Content-Type': 'application/json', Accept: request.headers.accept ?? '*/*' };
            if (request.headers.authorization) {
                headers.Authorization = request.headers.authorization;
            }
            sent = true;
            const answer = await fetch(`${to.replace(/\/+$/, '')}${request.url}`, {
                method: request.method,
                redirect: 'error',
                signal: abort.signal,
                headers,
                ...(body.length ? { body } : {}),
            });
            response.writeHead(answer.status, {
                'Content-Type': answer.headers.get('content-type') ?? 'application/json',
            });
            sent = answer.ok;
            const heard = (now) => {
                // Only more output: a provider can keep a stream open that says nothing any more.
                if (now.output > output) {
                    output = now.output;
                    started ??= performance.now() - began;
                    within(gap, `an answer went silent for more than ${gap / 1000} s`);
                }
            };
            for await (const part of answer.body ? Readable.fromWeb(answer.body) : []) {
                response.write(part);
                heard(reading.part(part));
            }
            heard(reading.end());
            response.end();
            if (answer.ok && reading.well()) {
                failures = 0;
            } else {
                failed();
            }
            const before = timings.map((one) => one.start);
            if (started !== undefined) {
                timings.push({ start: started, whole: performance.now() - began });
                const normal = before.length >= usual.after ? median(before) : undefined;
                if (normal !== undefined && started > usual.ms && started > normal * usual.times) {
                    stop(
                        `an answer took ${Math.round(started / 1000)} s to start, usually ${Math.round(normal / 1000)} s`,
                    );
                }
            }
        } catch {
            // Not when whoever asked has left.
            if (!slow && !abort.signal.aborted) {
                failed();
            }
            if (slow) {
                refuse(response);
            } else if (!response.headersSent) {
                response.writeHead(502, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify({ error: { message: 'The model could not be reached.' } }));
            } else {
                response.destroy();
            }
        } finally {
            clearTimeout(timer);
            clearTimeout(longest);
            response.off('close', left);
            if (sent) {
                // One that was cut off, or doesn't say, is counted by its size.
                tokens += reading.end().tokens ?? Math.ceil((body.length + output) / 4);
                if (tokens > mostTokens) {
                    stop(`more than ${mostTokens} tokens (--most-tokens)`);
                }
            }
        }
    };

    const server = createServer((request, response) => {
        const parts = [];
        request.on('data', (part) => parts.push(part));
        request.on('end', () => {
            last = last.then(async () => {
                // One nobody waits for anymore isn't sent.
                if (slow || response.destroyed) {
                    refuse(response);
                    return;
                }
                await forward(request, Buffer.concat(parts), response);
                if (!slow) {
                    await new Promise((done) => {
                        const timer = setTimeout(done, pause);
                        wake = () => (clearTimeout(timer), done());
                    });
                }
            });
        });
    });
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
    return {
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        timings,
        /** From outside: the model gets nothing more, and what it is at is given up. */
        stop: (why) => {
            stop(why);
            giveUp();
        },
        close: () =>
            new Promise((closed) => {
                wake();
                server.close(closed);
                server.closeAllConnections();
            }),
    };
}

/** A line about how fast the answers were. */
export function timingText(timings) {
    if (!timings.length) {
        return 'answers: none';
    }
    const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
    const starts = timings.map((one) => one.start);
    return `answers: ${timings.length}, started after ${seconds(median(starts))} as a rule and ${seconds(Math.max(...starts))} at most, ${seconds(timings.reduce((sum, one) => sum + one.whole, 0))} in all`;
}

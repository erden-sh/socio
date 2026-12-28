import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NOTHING } from '../../src/factory/use-resource';
import { CHANGE_DELAY_MS, createResource, READ_TIMEOUT_MS } from '../../src/net/factory/resource';
import type { Change } from '../../src/net/factory/waiting';
import { BrokerError, BrokerUnreachableError, NOT_ANSWERED } from '../../src/net/factory/waiting';

const flush = () => vi.advanceTimersByTimeAsync(0);

function harness(relevant: ((change: Change) => boolean) | null = () => true) {
    const listeners = new Set<(change: Change) => void>();
    let answer: () => Promise<number> = () => Promise.resolve(1);
    const load = vi.fn((_signal: AbortSignal) => answer());
    const resource = createResource({
        load,
        refreshMs: 60_000,
        relevant,
        changes: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    });
    return {
        resource,
        load,
        listeners,
        answer: (next: () => Promise<number>) => {
            answer = next;
        },
        signal: (change: Change) => {
            for (const listener of listeners) {
                listener(change);
            }
        },
    };
}

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

describe('the resource before there is a connection', () => {
    it('is loading, reads nothing, and its refresh settles at once', async () => {
        const seen = vi.fn();
        const stop = NOTHING.subscribe(seen);
        expect(NOTHING.get()).toEqual({ kind: 'loading' });
        await expect(NOTHING.refresh()).resolves.toBeUndefined();
        stop();
        expect(seen).not.toHaveBeenCalled();
    });
});

describe('a factory resource', () => {
    it('reads nothing until watched, then loads and is ready', async () => {
        const h = harness();
        expect(h.resource.get()).toEqual({ kind: 'loading' });
        expect(h.load).not.toHaveBeenCalled();
        const seen = vi.fn();
        h.resource.subscribe(seen);
        await flush();
        expect(h.resource.get()).toEqual({ kind: 'ready', list: 1 });
        expect(seen).toHaveBeenCalled();
    });

    it('reads again every refreshMs while watched, and stops after the last watcher leaves', async () => {
        const h = harness();
        const stopA = h.resource.subscribe(() => {});
        const stopB = h.resource.subscribe(() => {});
        await flush();
        expect(h.load).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(h.load).toHaveBeenCalledTimes(2);
        stopA();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(h.load).toHaveBeenCalledTimes(3);
        stopB();
        expect(h.listeners.size).toBe(0);
        await vi.advanceTimersByTimeAsync(180_000);
        expect(h.load).toHaveBeenCalledTimes(3);
    });

    it('keeps the last good list when a read fails, with the error in words', async () => {
        const h = harness();
        h.resource.subscribe(() => {});
        await flush();
        h.answer(() => Promise.reject(new Error('The broker answered 502.')));
        await h.resource.refresh();
        expect(h.resource.get()).toMatchObject({
            kind: 'failed',
            message: 'The broker answered 502.',
            list: 1,
            unreachable: false,
        });
    });

    it('says when the copy it keeps was read, and whether no answer came at all (board X2)', async () => {
        const h = harness();
        h.resource.subscribe(() => {});
        await flush();
        const readAt = Date.now();
        vi.setSystemTime(readAt + 5 * 60_000);
        h.answer(() => Promise.reject(new BrokerUnreachableError()));
        await h.resource.refresh();
        expect(h.resource.get()).toMatchObject({ kind: 'failed', list: 1, readAt, unreachable: true });
    });

    // Owner, build 6023: a failure that may pass by itself (no answer, a 5xx, a timeout) is temporary, a Retry.
    it('marks a temporary failure as such, with a Retry that reads again', async () => {
        const h = harness();
        h.resource.subscribe(() => {});
        await flush();
        h.answer(() => Promise.reject(new BrokerError(503, NOT_ANSWERED)));
        await h.resource.refresh();
        const state = h.resource.get();
        expect(state).toMatchObject({ kind: 'failed', message: NOT_ANSWERED, list: 1, temporary: true });
        h.answer(() => Promise.resolve(3));
        await (state as { retry: () => Promise<void> }).retry();
        expect(h.resource.get()).toEqual({ kind: 'ready', list: 3 });
        h.answer(() => Promise.reject(new BrokerError(403, 'Not allowed.')));
        await h.resource.refresh();
        expect(h.resource.get()).toMatchObject({ kind: 'failed', message: 'Not allowed.', temporary: false });
    });

    it('gives up a read that never answers after READ_TIMEOUT_MS, as temporary, and drops its late answer', async () => {
        const h = harness();
        let late: (value: number) => void = () => {};
        const signals: AbortSignal[] = [];
        h.load.mockImplementationOnce((signal) => {
            signals.push(signal);
            return new Promise<number>((resolve) => {
                late = resolve;
            });
        });
        h.resource.subscribe(() => {});
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1);
        expect(h.resource.get()).toEqual({ kind: 'loading' });
        await vi.advanceTimersByTimeAsync(1);
        expect(signals[0]?.aborted).toBe(true);
        expect(h.resource.get()).toMatchObject({ kind: 'failed', message: NOT_ANSWERED, list: null, temporary: true });
        // The next read starts at once, and the one given up never shows.
        h.answer(() => Promise.resolve(2));
        await h.resource.refresh();
        expect(h.load).toHaveBeenCalledTimes(2);
        late(1);
        await flush();
        expect(h.resource.get()).toEqual({ kind: 'ready', list: 2 });
    });

    // Sol r1 on #524: a read stopped as its last watcher left must not publish its deadline over a newer read.
    it('leaves no deadline behind a read stopped as its watcher left, so a newer answer stays', async () => {
        const h = harness();
        h.load.mockImplementationOnce(() => new Promise<number>(() => {}));
        const stop = h.resource.subscribe(() => {});
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS / 2);
        stop();
        h.answer(() => Promise.resolve(7));
        h.resource.subscribe(() => {});
        await flush();
        expect(h.resource.get()).toEqual({ kind: 'ready', list: 7 });
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
        expect(h.resource.get()).toEqual({ kind: 'ready', list: 7 });
    });

    it('has no read time without a copy', async () => {
        const h = harness();
        h.answer(() => Promise.reject(new BrokerUnreachableError()));
        h.resource.subscribe(() => {});
        await flush();
        expect(h.resource.get()).toMatchObject({ kind: 'failed', list: null, readAt: null, unreachable: true });
    });

    it('reads once after a burst of relevant signals, and not on others', async () => {
        const h = harness((change) => change.type === 'usage');
        h.resource.subscribe(() => {});
        await flush();
        h.signal({ type: 'task-added', task: 't-1' });
        await vi.advanceTimersByTimeAsync(CHANGE_DELAY_MS * 2);
        expect(h.load).toHaveBeenCalledTimes(1);
        for (let i = 0; i < 5; i += 1) {
            h.signal({ type: 'usage', task: null });
        }
        await vi.advanceTimersByTimeAsync(CHANGE_DELAY_MS);
        expect(h.load).toHaveBeenCalledTimes(2);
    });

    it('never listens for signals when nothing is relevant', async () => {
        const h = harness(null);
        h.resource.subscribe(() => {});
        await flush();
        expect(h.listeners.size).toBe(0);
    });

    it('never cancels a slow read: a burst while it is out reads exactly once more, and that answer shows', async () => {
        const h = harness();
        let first: (value: number) => void = () => {};
        const signals: AbortSignal[] = [];
        h.load.mockImplementationOnce((signal) => {
            signals.push(signal);
            return new Promise<number>((resolve) => {
                first = resolve;
            });
        });
        h.resource.subscribe(() => {});
        h.answer(() => Promise.resolve(2));
        const asked = [h.resource.refresh(), h.resource.refresh(), h.resource.refresh()];
        expect(signals[0]?.aborted).toBe(false);
        expect(h.load).toHaveBeenCalledTimes(1);
        first(1);
        await Promise.all(asked);
        expect(h.load).toHaveBeenCalledTimes(2);
        expect(h.resource.get()).toEqual({ kind: 'ready', list: 2 });
    });

    it('drops the read out and the one queued after it when the last watcher leaves, even when both settle later', async () => {
        const h = harness();
        const reads: { signal: AbortSignal; settle: (value: number) => void }[] = [];
        h.load.mockImplementation(
            (signal) =>
                new Promise<number>((resolve) => {
                    reads.push({ signal, settle: resolve });
                }),
        );
        const stop = h.resource.subscribe(() => {});
        const queued = h.resource.refresh();
        stop();
        expect(reads[0]?.signal.aborted).toBe(true);
        // A loader that ignores the abort still answers: the answer isn't shown and the queued read doesn't go.
        reads[0]?.settle(1);
        await queued;
        await vi.advanceTimersByTimeAsync(120_000);
        expect(h.load).toHaveBeenCalledTimes(1);
        expect(h.resource.get()).toEqual({ kind: 'loading' });
    });

    it('reads afresh for a watcher that comes back while the old read and its queued one are out', async () => {
        const h = harness();
        const reads: { settle: (value: number) => void }[] = [];
        h.load.mockImplementation(
            () =>
                new Promise<number>((resolve) => {
                    reads.push({ settle: resolve });
                }),
        );
        const stop = h.resource.subscribe(() => {});
        void h.resource.refresh();
        stop();
        h.resource.subscribe(() => {});
        // The new watcher's own read starts at once, not after the old one.
        expect(h.load).toHaveBeenCalledTimes(2);
        reads[0]?.settle(1);
        reads[1]?.settle(2);
        await flush();
        expect(h.resource.get()).toEqual({ kind: 'ready', list: 2 });
        // The old queued read never goes.
        expect(h.load).toHaveBeenCalledTimes(2);
    });

    it('reads nothing on a refresh nobody watches, and settles at once', async () => {
        const h = harness();
        await h.resource.refresh();
        const stop = h.resource.subscribe(() => {});
        await flush();
        stop();
        await h.resource.refresh();
        expect(h.load).toHaveBeenCalledTimes(1);
    });

    it('keeps its last answer while unwatched, so a screen shown again draws at once', async () => {
        const h = harness();
        const stop = h.resource.subscribe(() => {});
        await flush();
        stop();
        expect(h.resource.get()).toEqual({ kind: 'ready', list: 1 });
    });
});

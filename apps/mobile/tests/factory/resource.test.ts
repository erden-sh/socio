import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Change } from '../../src/net/factory/bridge';
import { CHANGE_DELAY_MS, createResource } from '../../src/net/factory/resource';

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
        expect(h.resource.get()).toEqual({ kind: 'failed', message: 'The broker answered 502.', list: 1 });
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

    it('drops the read out and the one asked after it when the last watcher leaves', async () => {
        const h = harness();
        const signals: AbortSignal[] = [];
        h.load.mockImplementationOnce((signal) => {
            signals.push(signal);
            return new Promise<number>(() => {});
        });
        const stop = h.resource.subscribe(() => {});
        void h.resource.refresh();
        stop();
        expect(signals[0]?.aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(h.load).toHaveBeenCalledTimes(1);
        expect(h.resource.get()).toEqual({ kind: 'loading' });
    });

    it('keeps its last answer while unwatched, so a screen shown again draws at once', async () => {
        const h = harness();
        const stop = h.resource.subscribe(() => {});
        await flush();
        stop();
        expect(h.resource.get()).toEqual({ kind: 'ready', list: 1 });
    });
});

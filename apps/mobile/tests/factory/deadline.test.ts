import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { READ_TIMEOUT_MS, withDeadline } from '../../src/net/factory/deadline';
import { isTemporary, ReadTimeoutError } from '../../src/net/factory/waiting';

// One deadline for every read a screen waits on (owner, build 6023): past READ_TIMEOUT_MS the read is aborted and
// fails as temporary; a late answer is dropped; a read its caller cancels ends at once, with no timer left behind.

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

describe('a read with the app’s deadline', () => {
    it('answers what the read answers, in time', async () => {
        await expect(withDeadline(() => Promise.resolve(3))).resolves.toBe(3);
        await expect(withDeadline(() => Promise.reject(new TypeError('no')))).rejects.toThrow('no');
    });

    it('gives up a read still out after READ_TIMEOUT_MS as temporary, aborting it, and drops its answer', async () => {
        let late: (value: number) => void = () => {};
        let seen: AbortSignal | null = null;
        const read = withDeadline(
            (signal) =>
                new Promise<number>((resolve) => {
                    seen = signal;
                    late = resolve;
                }),
        );
        const outcome = read.then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
        );
        await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1);
        expect(seen!.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(seen!.aborted).toBe(true);
        late(9);
        const settled = (await outcome) as { error?: unknown };
        expect(settled.error).toBeInstanceOf(ReadTimeoutError);
        expect(isTemporary(settled.error)).toBe(true);
    });

    it('ends at once when its caller cancels, and leaves no timer to fire later', async () => {
        const caller = new AbortController();
        let seen: AbortSignal | null = null;
        const read = withDeadline((signal) => {
            seen = signal;
            return new Promise<number>(() => {});
        }, caller.signal);
        const outcome = read.catch((error: unknown) => error);
        caller.abort();
        expect(await outcome).not.toBeInstanceOf(ReadTimeoutError);
        expect(seen!.aborted).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('never starts a read its caller already canceled', async () => {
        const caller = new AbortController();
        caller.abort();
        const read = vi.fn(() => Promise.resolve(1));
        await expect(withDeadline(read, caller.signal)).rejects.toBeDefined();
        expect(read).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });
});

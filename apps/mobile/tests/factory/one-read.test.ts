import { describe, expect, it, vi } from 'vitest';

import { oneRead } from '../../src/net/factory/one-read';

// A chat's reads, one at a time (Sol r2 on #524): a poll while one is out joins it, so an older read can never land,
// or time out, over a newer answer.

describe('one read at a time', () => {
    it('joins a call made while a read is out, and starts a new read after it settles', async () => {
        const finish: ((value: number) => void)[] = [];
        const read = vi.fn(() => new Promise<number>((resolve) => finish.push(resolve)));
        const gate = oneRead<number>();
        const refresh = () => gate(read);
        const first = refresh();
        const second = refresh();
        expect(second).toBe(first);
        expect(read).toHaveBeenCalledTimes(1);
        finish[0]!(1);
        await expect(second).resolves.toBe(1);
        const third = refresh();
        expect(read).toHaveBeenCalledTimes(2);
        finish[1]!(2);
        await expect(third).resolves.toBe(2);
    });

    it('starts again after a read that failed', async () => {
        const read = vi.fn().mockRejectedValueOnce(new Error('timed out')).mockResolvedValueOnce(5);
        const gate = oneRead<number>();
        const refresh = () => gate(read as () => Promise<number>);
        await expect(refresh()).rejects.toThrow('timed out');
        await expect(refresh()).resolves.toBe(5);
    });
});

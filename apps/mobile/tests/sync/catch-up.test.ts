import { describe, expect, it, vi } from 'vitest';

import { CATCH_UP_GAP_MS, CATCH_UP_MAX_GAP_MS, createCatchUp, createSharedRead } from '../../src/sync/catch-up';

// A screen whose last read got no answer reads again as the server answers
// anything: one read at a time, only while behind, and less and less often
// while that read alone keeps failing.

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const source = (read: () => Promise<boolean>, behind = true, outage = 0) => ({
    behind: () => behind,
    outage: () => outage,
    read,
});

describe('catching up', () => {
    it('reads only while behind, one read at a time', async () => {
        const catchUp = createCatchUp({ now: () => 0 });
        let finish = (_still: boolean) => {};
        const read = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
        catchUp.answered(source(read, false));
        expect(read).not.toHaveBeenCalled();
        catchUp.answered(source(read));
        catchUp.answered(source(read));
        expect(read).toHaveBeenCalledTimes(1);
        finish(false);
        await settle();
        // Caught up, the next outage is read again at the first answer.
        catchUp.answered(source(read));
        expect(read).toHaveBeenCalledTimes(2);
    });

    it('waits longer each time its own read fails, up to a minute, and starts over once answered', async () => {
        let at = 0;
        let still = true;
        const catchUp = createCatchUp({ now: () => at });
        const read = vi.fn(() => (still ? Promise.reject(new Error('no answer')) : Promise.resolve(false)));
        const waits: number[] = [];
        for (let tries = 0; tries < 5; tries += 1) {
            const from = at;
            const before = read.mock.calls.length;
            while (read.mock.calls.length === before) {
                catchUp.answered(source(read));
                at += read.mock.calls.length === before ? 5_000 : 0;
            }
            waits.push(at - from);
            await settle();
        }
        expect(waits).toEqual([0, CATCH_UP_GAP_MS, 30_000, CATCH_UP_MAX_GAP_MS, CATCH_UP_MAX_GAP_MS]);
        still = false;
        at += CATCH_UP_MAX_GAP_MS;
        catchUp.answered(source(read));
        await settle();
        catchUp.answered(source(read));
        expect(read).toHaveBeenCalledTimes(7);
    });

    it('starts over in a new outage, when something else ended the last one', async () => {
        const catchUp = createCatchUp({ now: () => 0 });
        const read = vi.fn(() => Promise.resolve(true));
        catchUp.answered(source(read, true, 1));
        await settle();
        catchUp.answered(source(read, true, 1));
        expect(read).toHaveBeenCalledTimes(1);
        // A pull to refresh was answered, and then nothing was: read at the first sign.
        catchUp.answered(source(read, true, 2));
        expect(read).toHaveBeenCalledTimes(2);
    });
});

describe('a shared read', () => {
    it('gives the one out to whoever asks meanwhile, then reads anew, also after a failure', async () => {
        const shared = createSharedRead<number>();
        let finish = (_value: number) => {};
        const read = vi.fn(() => new Promise<number>((resolve) => (finish = resolve)));
        const both = [shared(read), shared(read)];
        expect(read).toHaveBeenCalledTimes(1);
        finish(1);
        expect(await Promise.all(both)).toEqual([1, 1]);
        await expect(shared(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
        expect(await shared(async () => 2)).toBe(2);
    });
});

import { describe, expect, it, vi } from 'vitest';

import { CATCH_UP_GAP_MS, CATCH_UP_MAX_GAP_MS, createCatchUp } from '../../src/sync/catch-up';

// A screen whose last read got no answer reads again as the server answers
// anything: one read at a time, only while behind, and less and less often
// while that read alone keeps failing.

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('catching up', () => {
    it('reads only while behind, one read at a time', async () => {
        const catchUp = createCatchUp({ now: () => 0 });
        let finish = (_still: boolean) => {};
        const read = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
        catchUp.answered(() => false, read);
        expect(read).not.toHaveBeenCalled();
        catchUp.answered(() => true, read);
        catchUp.answered(() => true, read);
        expect(read).toHaveBeenCalledTimes(1);
        finish(false);
        await settle();
        // Caught up, the next outage is read again at the first answer.
        catchUp.answered(() => true, read);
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
                catchUp.answered(() => true, read);
                at += read.mock.calls.length === before ? 5_000 : 0;
            }
            waits.push(at - from);
            await settle();
        }
        expect(waits).toEqual([0, CATCH_UP_GAP_MS, 30_000, CATCH_UP_MAX_GAP_MS, CATCH_UP_MAX_GAP_MS]);
        still = false;
        at += CATCH_UP_MAX_GAP_MS;
        catchUp.answered(() => true, read);
        await settle();
        catchUp.answered(() => true, read);
        expect(read).toHaveBeenCalledTimes(7);
    });
});

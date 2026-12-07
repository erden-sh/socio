import { afterEach, describe, expect, it, vi } from 'vitest';

import { debounced } from '../../src/net/factory/debounce';

afterEach(() => {
    vi.useRealTimers();
});

describe('debounced', () => {
    it('runs once after a burst, and not at all once canceled', () => {
        vi.useFakeTimers();
        const run = vi.fn();
        const later = debounced(run, 600);
        later.call();
        vi.advanceTimersByTime(300);
        later.call();
        vi.advanceTimersByTime(599);
        expect(run).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(run).toHaveBeenCalledTimes(1);
        later.call();
        later.cancel();
        vi.advanceTimersByTime(1000);
        expect(run).toHaveBeenCalledTimes(1);
    });
});

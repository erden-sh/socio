import { onTestFinished, vi } from 'vitest';

/**
 * Until the test ends it is the middle of a day and of a month, and stays
 * so: a test that says "today" twice, or "this month", means the same one each
 * time, also when it runs across midnight.
 */
export function fixedDay() {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 10, 18, 15) });
    onTestFinished(() => void vi.useRealTimers());
}

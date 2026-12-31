import { expect } from 'vitest';

/**
 * The name of the rows without an amount (`MissingAmounts.question`) stands on a block's total alone, and is 32
 * characters that show nothing. Every answer a test reads goes through this: it finds them wherever they are.
 */
export function namesOnlyInTotals<T>(result: T): T {
    const walk = (value: unknown, path: string) => {
        if (value && typeof value === 'object') {
            for (const [key, one] of Object.entries(value)) {
                if (key === 'question' || key === 'questions' || key === 'part') {
                    expect(path, 'where the rows are named').toMatch(/^\.totalsMissing\.[^.:]+\.\d+$/);
                }
                if (key === 'question') {
                    expect(one).toMatch(/^[0-9a-f]{32}$/);
                }
                walk(one, `${path}.${key}`);
            }
        }
    };
    walk(result, '');
    return result;
}

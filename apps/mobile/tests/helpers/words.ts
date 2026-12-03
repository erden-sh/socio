import { createAppI18n } from '../../src/i18n/instance';
import { say, type Translate, type Words } from '../../src/i18n/words';

// A copy table's or a view model's line (src/i18n/words.ts) in en-US words, as a screen says it, so
// tests keep checking the English the app shows. The instance is the app's own, with every bundled
// namespace.

const english = createAppI18n('en-US').i18n;
const t: Translate = (key, options) => english.t(key, options as never) as unknown as string;

/** `line` in en-US words; a string (shared's English, a test's own) as it is. */
export function en(line: Words | string): string;
export function en(line: Words | string | null): string | null;
export function en(line: Words | string | null | undefined): string | null | undefined;
export function en(line: Words | string | null | undefined): string | null | undefined {
    return line == null || typeof line === 'string' ? line : say(t, line);
}

/**
 * Matches a line whose en-US words are `text` (or match it), inside `toEqual` and `toMatchObject`:
 * `{ line: says('Use at least 10 characters.') }`.
 */
export function says(text: string | RegExp) {
    return {
        $$typeof: Symbol.for('jest.asymmetricMatcher'),
        asymmetricMatch: (other: unknown) => {
            if (typeof other !== 'object' || other === null || typeof (other as Words).key !== 'string') {
                return false;
            }
            const words = en(other as Words);
            return typeof text === 'string' ? words === text : text.test(words);
        },
        toString: () => `says(${String(text)})`,
        toAsymmetricMatcher: () => `says(${JSON.stringify(String(text))})`,
    };
}

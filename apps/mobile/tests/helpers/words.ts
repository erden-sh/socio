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

/** A label a view model gives as parts (`readonly Line[]`), in en-US words, joined as the screen joins them. */
export function enLabel(parts: readonly (Words | string)[], separator = ', '): string {
    return parts.map((part) => en(part)).join(separator);
}

const isWords = (value: unknown): value is Words =>
    typeof value === 'object' && value !== null && typeof (value as Words).key === 'string';

/**
 * A view model's row in en-US words: every line said, and a `label` of parts joined by ", " as the
 * screens join them, so a test can hold the whole row to the English it shows.
 */
export function enView<T>(view: T): unknown {
    if (isWords(view)) {
        return en(view);
    }
    if (Array.isArray(view)) {
        return view.map((item) => enView(item));
    }
    if (typeof view === 'object' && view !== null) {
        return Object.fromEntries(
            Object.entries(view).map(([key, value]) => [
                key,
                key === 'label' && Array.isArray(value) ? enLabel(value as (Words | string)[]) : enView(value),
            ]),
        );
    }
    return view;
}

/** A view model's type with every line said (a `Line` or `Words` as its en-US string), as `enSaid` gives it. */
export type Said<T> = T extends Words
    ? string
    : T extends string | number | boolean | null | undefined
      ? T
      : T extends readonly (infer Item)[]
        ? Said<Item>[]
        : { [Key in keyof T]: Said<T[Key]> };

/**
 * `enView`, typed: a view model's rows with every line said in en-US, so a test reads `row.what` as
 * the English it shows. A `label` of parts is joined (enView), so use it only on rows without one.
 */
export function enSaid<T>(view: T): Said<T> {
    return enView(view) as Said<T>;
}

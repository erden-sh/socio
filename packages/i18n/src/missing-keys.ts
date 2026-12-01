/**
 * Who hears about a key `t` found no words for. i18next then returns the
 * key itself ("offer.title"), and a person should never read one: the
 * browser's development build logs each loudly, and the client's tests
 * fail on one (packages/client/tests/setup/raw-key-guard.ts). Production
 * has no listener, and pays one undefined check a miss.
 */
export type MissingKeyListener = (key: string, details: { language: string | undefined }) => void;

let listener: MissingKeyListener | undefined;

/** Sets (or, with undefined, clears) the one listener; returns the previous one. */
export function setMissingKeyListener(next: MissingKeyListener | undefined): MissingKeyListener | undefined {
    const previous = listener;
    listener = next;
    return previous;
}

/**
 * i18next's `parseMissingKeyHandler`: called with the key `t` fell back to,
 * or with a `defaultValue` the caller gave (that one is meant, not a miss).
 * Returns what `t` would have returned anyway.
 */
export function parseMissingKey(key: string, defaultValue: unknown, options?: { lng?: string }): string {
    if (defaultValue !== undefined) {
        return defaultValue as string;
    }
    listener?.(key, { language: options?.lng });
    return key;
}

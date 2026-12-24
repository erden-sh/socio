/**
 * A notice's words by key (`NoticeWords`, `@socio/shared/notifications`),
 * written in one reader's language: `notifyFromApp` and `queueFromApp`
 * write them when they send, and a stored in-app notice is written when it
 * is shown. The English a notice carries beside them is what's shown when
 * they can't be written: none given, a stored value this build can't read,
 * or a key its dictionaries don't have.
 */
import type { AppNoticeWords, NoticeWords, NoticeWordsValue } from '@socio/shared/notifications';

import type { ServerKey, ServerT } from '../i18n/contract.js';

/** How deep words may nest (a status name inside a sentence inside a message). */
const MAX_DEPTH = 4;

/** `words` in `t`'s language: each variable that is words itself first; '' for a key `t` doesn't know. */
export function writeWords(words: NoticeWords, t: ServerT, depth = 0): string {
    const values: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(words.values ?? {})) {
        if (Array.isArray(value)) {
            // A list's items that are words are written first, in the same language (socio-157).
            const items = (value as readonly (string | NoticeWords)[]).map((item) =>
                typeof item === 'string' ? item : depth < MAX_DEPTH ? writeWords(item, t, depth + 1) : '',
            );
            if (items.some((item) => !item)) {
                return '';
            }
            values[name] = items;
        } else if (typeof value === 'object') {
            const nested = depth < MAX_DEPTH ? writeWords(value as NoticeWords, t, depth + 1) : '';
            if (!nested) {
                return '';
            }
            values[name] = nested;
        } else {
            values[name] = value;
        }
    }
    // Keys come from the features' builders, typed against en-US, or from a
    // stored row an older or newer build wrote: `t` gives '' for one it lacks.
    return t(words.key as ServerKey, values);
}

/**
 * A notice's title and message for one reader: its words in their
 * language, else its English. The words are checked first: a caller may
 * hand over what a stored row held (an outbox's JSON), so words of the
 * wrong shape fall back to the English rather than throw.
 */
export function noticeText(
    notice: { title: string; message: string; words?: AppNoticeWords | undefined },
    t: ServerT,
): { title: string; message: string } {
    const words = checkWords(notice.words);
    if (words) {
        const title = writeWords(words.title, t);
        const message = writeWords(words.message, t);
        if (title && message) {
            return { title, message };
        }
    }
    return { title: notice.title, message: notice.message };
}

const isValue = (value: unknown, depth: number): value is NoticeWordsValue =>
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    (Array.isArray(value) && value.every((item) => typeof item === 'string' || isWords(item, depth + 1))) ||
    isWords(value, depth + 1);

function isWords(value: unknown, depth = 0): value is NoticeWords {
    if (depth > MAX_DEPTH || typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const { key, values, ...rest } = value as Record<string, unknown>;
    if (typeof key !== 'string' || !key || Object.keys(rest).length) {
        return false;
    }
    if (values === undefined) {
        return true;
    }
    return (
        typeof values === 'object' &&
        values !== null &&
        !Array.isArray(values) &&
        Object.values(values).every((item) => isValue(item, depth))
    );
}

/** `value` when it is a notice's words of the right shape, all the way down; else undefined. */
export function checkWords(value: unknown): AppNoticeWords | undefined {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return undefined;
    }
    const { title, message } = value as Record<string, unknown>;
    return isWords(title) && isWords(message) ? { title, message } : undefined;
}

/** Stored words (a column's JSON), or undefined for none or a value this build can't read. */
export function parseWords(stored: string | null | undefined): AppNoticeWords | undefined {
    if (!stored) {
        return undefined;
    }
    try {
        return checkWords(JSON.parse(stored));
    } catch {
        return undefined;
    }
}

/** Words as a column stores them; null for none or words of the wrong shape (shown as their text instead). */
export const storedWords = (words: AppNoticeWords | undefined) => {
    const checked = checkWords(words);
    return checked ? JSON.stringify(checked) : null;
};

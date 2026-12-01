/**
 * Cutting text short without breaking what a reader sees as one character:
 * an emoji with its skin tone or ZWJ parts, a flag, a letter with its
 * combining marks.
 */

import { APP_LOCALE } from './locale.js';

const ELLIPSIS = '…';

type Segments = (text: string) => string[];

let split: Segments | undefined;

/**
 * The text's graphemes, by `Intl.Segmenter` where the engine has it. Hermes
 * (the native app) has none: there each code point is one, so a cut never
 * splits a surrogate pair, though it may split a longer sequence.
 */
export function graphemes(text: string): string[] {
    if (!split) {
        if (typeof Intl.Segmenter === 'function') {
            // Graphemes are the same in every locale (Unicode's UAX #29), so the source locale serves.
            // oxlint-disable-next-line socio/hermes -- guarded by the typeof check above; Hermes gets Array.from.
            const segmenter = new Intl.Segmenter(APP_LOCALE, { granularity: 'grapheme' });
            split = (value) => Array.from(segmenter.segment(value), (part) => part.segment);
        } else {
            split = (value) => Array.from(value);
        }
    }
    return split(text);
}

/**
 * `text` at most `max` UTF-16 code units long (as `String.length`, and
 * Telegram, count), cut at a grapheme boundary with "…" at the end, which
 * counts toward `max`. Whitespace before the "…" is dropped. `text` itself
 * when it fits; "…" alone when not even one grapheme does.
 */
export function cutText(text: string, max: number): string {
    if (text.length <= max) {
        return text;
    }
    let kept = '';
    for (const part of graphemes(text)) {
        if (kept.length + part.length > max - ELLIPSIS.length) {
            break;
        }
        kept += part;
    }
    return `${kept.trimEnd()}${ELLIPSIS}`;
}

import type { PushPayload } from '@socio/shared/notifications';

/**
 * The most a push's payload (its JSON, in UTF-8 bytes) may hold. Phones get
 * it through the push relay (apps/push-relay), which hands APNs and FCM the
 * encrypted payload in base64url inside a message of at most 4096 bytes
 * (`PROVIDER_LIMIT`); APNs' envelope around it is 173 bytes. Encryption adds
 * 103 bytes (RFC 8291 aes128gcm: an 86-byte header, a 16-byte tag, the
 * padding delimiter) and base64url a third: (4096 − 173) × 3 / 4 − 103 =
 * 2839. Past the limit the relay sends its generic "Open the app" instead.
 * Browsers' push services take up to 4096 encrypted bytes, more than this.
 */
export const PUSH_PAYLOAD_BYTES = 2800;

const ELLIPSIS = '…';
const bytesOf = (payload: PushPayload) => Buffer.byteLength(JSON.stringify(payload));

let segmenter: Intl.Segmenter | undefined;
/** The text's graphemes: an emoji, or a letter with its combining marks, is one. */
const graphemes = (text: string) =>
    Array.from(
        (segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })).segment(text),
        (part) => part.segment,
    );

/**
 * The longest start of `text`, whole graphemes with "…" after them, for
 * which `fits` holds; "…" alone when none does. `text` itself when it fits.
 * A cut never splits a surrogate pair or a combining sequence.
 */
export function clipGraphemes(text: string, fits: (candidate: string) => boolean) {
    if (fits(text)) {
        return text;
    }
    const parts = graphemes(text);
    const cut = (count: number) => `${parts.slice(0, count).join('').trimEnd()}${ELLIPSIS}`;
    let low = 0;
    let high = parts.length - 1;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (fits(cut(middle))) {
            low = middle;
        } else {
            high = middle - 1;
        }
    }
    return cut(low);
}

/**
 * The payload within `max` bytes: the body cut short first, then the title,
 * each by whole graphemes with "…". A translated title and body can be
 * much longer in bytes than the English (accents are two bytes, most
 * scripts three). What's left (the link, the icon's and image's addresses)
 * is the server's own and short.
 */
export function fitPushPayload(payload: PushPayload, max = PUSH_PAYLOAD_BYTES): PushPayload {
    if (bytesOf(payload) <= max) {
        return payload;
    }
    const body = clipGraphemes(payload.body, (candidate) => bytesOf({ ...payload, body: candidate }) <= max);
    const shorter = { ...payload, body };
    if (bytesOf(shorter) <= max) {
        return shorter;
    }
    return {
        ...shorter,
        title: clipGraphemes(payload.title, (candidate) => bytesOf({ ...shorter, title: candidate }) <= max),
    };
}

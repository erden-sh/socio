import { loadTranscriptImage } from '../net/factory/transcript';
import { BrokerError, type BrokerConnection } from '../net/factory/waiting';

// A session's pictures on the phone (socio-plugins#284): each read once it is needed, kept in memory
// only (never on disk), the most recently shown first to stay. Without React Native, so Node tests hold it.

/** How much picture data the app keeps, in base64 characters (about 18 MiB of pictures). */
export const KEPT_CHARS = 24 * 1024 * 1024;

const kept = new Map<string, string>();
let keptChars = 0;
const reading = new Map<string, Promise<string>>();

const keyOf = (session: string, image: string) => `${session}\n${image}`;

/** A picture already read, or null; reading it marks it the most recently shown. */
export function keptImage(session: string, image: string): string | null {
    const key = keyOf(session, image);
    const uri = kept.get(key);
    if (uri === undefined) {
        return null;
    }
    kept.delete(key);
    kept.set(key, uri);
    return uri;
}

function keep(key: string, uri: string) {
    const before = kept.get(key);
    if (before !== undefined) {
        keptChars -= before.length;
        kept.delete(key);
    }
    kept.set(key, uri);
    keptChars += uri.length;
    // The least recently shown go first; the newest stays even when it alone is over the budget.
    for (const [old, value] of kept) {
        if (keptChars <= KEPT_CHARS || old === key) {
            break;
        }
        kept.delete(old);
        keptChars -= value.length;
    }
}

/**
 * A picture's data URI: the one kept, else read from the broker (one read at a time per picture,
 * however many rows ask: a row scrolled away doesn't stop a read another row waits on).
 */
export function readImage(connection: BrokerConnection, session: string, image: string): Promise<string> {
    const shown = keptImage(session, image);
    if (shown !== null) {
        return Promise.resolve(shown);
    }
    const key = keyOf(session, image);
    const pending = reading.get(key);
    if (pending !== undefined) {
        return pending;
    }
    const read = loadTranscriptImage(connection, session, image)
        .then((uri) => {
            keep(key, uri);
            return uri;
        })
        .finally(() => reading.delete(key));
    reading.set(key, read);
    return read;
}

/** What a picture that couldn't be read says: too large (the broker's 413), or can't be shown. */
export function imageFailure(error: unknown): 'too-large' | 'failed' {
    return error instanceof BrokerError && error.status === 413 ? 'too-large' : 'failed';
}

/** For tests: forget every picture. */
export function forgetImages() {
    kept.clear();
    keptChars = 0;
    reading.clear();
}

/** For tests: how much is kept. */
export const keptSize = () => ({ count: kept.size, chars: keptChars });

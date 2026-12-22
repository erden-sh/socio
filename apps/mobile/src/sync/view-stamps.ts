import type { ViewSourceError } from './view-source';

// A view read the server refused while it builds the dataset's row stamps (once, after an
// upgrade): how far along it is, and when to read again. The web's TableView says the same
// (`dataspace.views:preparing`) and reads again shortly. No React Native: tests/sync runs it
// under Node.

/**
 * What a stamp refusal means for the screen: `preparing` (read again by itself, with the
 * progress when the server sent it), or `no-space` (no read again by itself: an admin frees space,
 * then a pull may succeed).
 */
export type StampWait =
    | { readonly state: 'preparing'; readonly percent: number | null }
    | { readonly state: 'no-space'; readonly percent: number | null };

/** The first wait before reading again; each one after doubles, up to `STAMP_RETRY_MAX_MS`. */
export const STAMP_RETRY_FIRST_MS = 2000;
export const STAMP_RETRY_MAX_MS = 30_000;
/** A server's `Retry-After` is followed between these. */
const RETRY_AFTER_MIN_MS = 1000;
const RETRY_AFTER_MAX_MS = 5 * 60_000;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * How far along the stamps are, 0 to 100, from a refusal's `params`: its `percent`, else
 * `done` of `total`; null when it sent neither (`dataspace.stamps_not_ready` sends none).
 */
export function stampPercent(params: Readonly<Record<string, unknown>> | null | undefined): number | null {
    const percent = params?.percent;
    if (finite(percent)) {
        return Math.max(0, Math.min(100, Math.round(percent)));
    }
    const { done, total } = params ?? {};
    if (finite(done) && finite(total) && total > 0) {
        // As the server counts it: never 100 while it is still preparing.
        return Math.max(0, Math.min(99, Math.floor((done / total) * 100)));
    }
    return null;
}

/** The stamp wait a read's failure is, or null for any other failure (or none). */
export function stampWaitOf(error: Pick<ViewSourceError, 'kind' | 'params'> | null | undefined): StampWait | null {
    if (error?.kind !== 'preparing' && error?.kind !== 'no-space') {
        return null;
    }
    return { state: error.kind, percent: stampPercent(error.params) };
}

/**
 * How long to wait before the `attempt`th read again (0 first): the server's `Retry-After` when it
 * sent one (kept between a second and five minutes), else 2 s doubling up to 30 s.
 */
export function stampRetryDelayMs(attempt: number, retryAfterSeconds?: number | null): number {
    if (finite(retryAfterSeconds) && retryAfterSeconds >= 0) {
        return Math.max(RETRY_AFTER_MIN_MS, Math.min(RETRY_AFTER_MAX_MS, retryAfterSeconds * 1000));
    }
    const step = Math.max(0, Math.floor(attempt));
    return Math.min(STAMP_RETRY_MAX_MS, STAMP_RETRY_FIRST_MS * 2 ** Math.min(step, 10));
}

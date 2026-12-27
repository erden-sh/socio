import type { ResourceState } from '../net/factory/resource';

import { ago } from './waiting-view';

// What a screen says when its reads fail (board X2; owner, build 6023):
// - A temporary failure (offline, a 5xx, a timeout) is one quiet note with Retry, never red: the copy still
//   shows with when it was read, or, with no copy yet, that it couldn't load just now.
// - A lasting refusal (403, a missing route, an answer the app can't read) is red, in the words it gave,
//   which the net layer keeps plain (waiting.ts refusalWords): never a server's words for its admins.

export const OFFLINE = 'Offline.';
/** A temporary failure with a copy shown, not offline. */
export const NOT_REFRESHED = "Couldn't refresh.";
/** A temporary failure with nothing to show yet, not offline. */
export const NOT_LOADED = "Couldn't load this just now.";
export const RETRY = 'Retry';

export interface FailureNote {
    readonly text: string;
    /** `retry`: temporary, a quiet info line with Retry; `error`: lasting, red. */
    readonly tone: 'retry' | 'error';
    /** Reads every temporary failure again (each resource's own refresh); absent where none can. */
    readonly retry?: () => Promise<void>;
}

const copyLine = (readAt: number, nowMs: number) => `Showing what was read ${ago(readAt, nowMs)}.`;

type Failed = Extract<ResourceState<unknown>, { kind: 'failed' }>;

const isTemporary = (state: Failed) => state.unreachable === true || state.temporary === true;

/** The notes for these reads, at `nowMs` on this device's clock: the temporary one first, then each lasting one. */
export function failureNotes(states: readonly ResourceState<unknown>[], nowMs: number): readonly FailureNote[] {
    const failed = states.flatMap((state) => (state.kind === 'failed' ? [state] : []));
    const notes: FailureNote[] = [];
    const temporary = failed.filter(isTemporary);
    if (temporary.length > 0) {
        // The oldest copy shown: what the person sees is no newer than that.
        const times = temporary.flatMap((state) =>
            state.list !== null && typeof state.readAt === 'number' ? [state.readAt] : [],
        );
        const allCopied = times.length === temporary.length;
        const offline = temporary.some((state) => state.unreachable === true);
        const lead = offline ? OFFLINE : NOT_REFRESHED;
        const text = allCopied
            ? `${lead} ${copyLine(Math.min(...times), nowMs)}`
            : offline
              ? `${OFFLINE} The factory could not be reached.`
              : NOT_LOADED;
        const retries = temporary.flatMap((state) => (state.retry === undefined ? [] : [state.retry]));
        notes.push({
            text,
            tone: 'retry',
            ...(retries.length === 0
                ? {}
                : { retry: () => Promise.all(retries.map((retry) => retry())).then(() => undefined) }),
        });
    }
    for (const state of failed) {
        if (isTemporary(state)) {
            continue;
        }
        const text =
            state.list !== null && typeof state.readAt === 'number'
                ? `${state.message} ${copyLine(state.readAt, nowMs)}`
                : state.message;
        if (!notes.some((note) => note.text === text)) {
            notes.push({ text, tone: 'error' });
        }
    }
    return notes;
}

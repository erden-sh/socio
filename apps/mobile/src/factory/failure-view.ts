import type { ResourceState } from '../net/factory/resource';

import { ago } from './waiting-view';

// What a screen says when its reads fail (board X2): offline only when no answer came at all, and the
// copy still shown with when it was read. One note for being offline, however many reads it stopped;
// each refusal the broker gave says its own words.

export const OFFLINE = 'Offline.';

export interface FailureNote {
    readonly text: string;
    /** A copy still shows: a warning, not an error. */
    readonly tone: 'warning' | 'error';
}

const copyLine = (readAt: number, nowMs: number) => `Showing what was read ${ago(readAt, nowMs)}.`;

/** The notes for these reads, at `nowMs` on this device's clock. */
export function failureNotes(states: readonly ResourceState<unknown>[], nowMs: number): readonly FailureNote[] {
    const failed = states.flatMap((state) => (state.kind === 'failed' ? [state] : []));
    const notes: FailureNote[] = [];
    const unreachable = failed.filter((state) => state.unreachable === true);
    if (unreachable.length > 0) {
        // The oldest copy shown: what the person sees is no newer than that.
        const times = unreachable.flatMap((state) =>
            state.list !== null && typeof state.readAt === 'number' ? [state.readAt] : [],
        );
        const allCopied = times.length === unreachable.length;
        notes.push(
            allCopied
                ? { text: `${OFFLINE} ${copyLine(Math.min(...times), nowMs)}`, tone: 'warning' }
                : { text: `${OFFLINE} The factory could not be reached.`, tone: 'error' },
        );
    }
    for (const state of failed) {
        if (state.unreachable === true) {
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

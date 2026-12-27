import { describe, expect, it, vi } from 'vitest';

import { parkedNote } from '../../src/factory/accounts-view';
import { failureNotes, NOT_LOADED } from '../../src/factory/failure-view';
import type { AccountsList } from '../../src/net/factory/accounts';
import type { ResourceState } from '../../src/net/factory/resource';
import { NOT_ANSWERED } from '../../src/net/factory/waiting';
import type { WorkTask } from '../../src/net/factory/work';

// The board's states (X2, X4): offline only when no answer came, with the copy's time; a parked task
// says why and when it resumes.

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const failed = (
    message: string,
    list: unknown,
    readAt: number | null,
    unreachable: boolean,
): ResourceState<unknown> => ({ kind: 'failed', message, list, readAt, unreachable });

describe('what a failed read says (X2; owner, build 6023)', () => {
    const notes = (states: readonly ResourceState<unknown>[]) =>
        failureNotes(states, NOW).map(({ text, tone }) => ({ text, tone }));

    it('says offline once, quietly with Retry, with the oldest copy shown', () => {
        expect(
            notes([
                failed('The factory could not be reached.', 1, NOW - 3 * MIN, true),
                failed('The factory could not be reached.', 1, NOW - 9 * MIN, true),
                { kind: 'ready', list: 1 },
            ]),
        ).toEqual([{ text: 'Offline. Showing what was read 9 min ago.', tone: 'retry' }]);
    });

    it('says offline quietly when there is no copy to show: it may pass by itself', () => {
        expect(notes([failed('The factory could not be reached.', null, null, true)])).toEqual([
            { text: 'Offline. The factory could not be reached.', tone: 'retry' },
        ]);
    });

    it("says a temporary failure (a 5xx, a timeout) without the server's words, never in red", () => {
        const temporary = (list: unknown, readAt: number | null): ResourceState<unknown> => ({
            kind: 'failed',
            message: NOT_ANSWERED,
            list,
            readAt,
            temporary: true,
        });
        expect(notes([temporary(1, NOW - 2 * MIN)])).toEqual([
            { text: "Couldn't refresh. Showing what was read 2 min ago.", tone: 'retry' },
        ]);
        expect(notes([temporary(null, null)])).toEqual([{ text: NOT_LOADED, tone: 'retry' }]);
        // With one offline among them, it says offline; with any copy missing, that nothing could be loaded.
        expect(notes([temporary(1, NOW - 2 * MIN), failed('x', null, null, true)])).toEqual([
            { text: 'Offline. The factory could not be reached.', tone: 'retry' },
        ]);
    });

    it('retries every temporary failure at once, and has no Retry where none can', async () => {
        const one = vi.fn(() => Promise.resolve());
        const two = vi.fn(() => Promise.resolve());
        const [note] = failureNotes(
            [
                { kind: 'failed', message: NOT_ANSWERED, list: null, temporary: true, retry: one },
                { kind: 'failed', message: 'x', list: null, unreachable: true, retry: two },
            ],
            NOW,
        );
        await note!.retry!();
        expect([one.mock.calls.length, two.mock.calls.length]).toEqual([1, 1]);
        expect(failureNotes([failed('x', null, null, true)], NOW)[0]!.retry).toBeUndefined();
    });

    it("keeps a lasting refusal red in the broker's words, with the copy's time", () => {
        expect(
            notes([
                failed('Not allowed here.', 1, NOW - 2 * MIN, false),
                failed('Not allowed here.', 1, NOW - 2 * MIN, false),
            ]),
        ).toEqual([{ text: 'Not allowed here. Showing what was read 2 min ago.', tone: 'error' }]);
        expect(notes([failed('Sign in again.', null, null, false)])).toEqual([
            { text: 'Sign in again.', tone: 'error' },
        ]);
    });

    it('puts the temporary note first, then each lasting one', () => {
        expect(notes([failed('Sign in again.', null, null, false), failed('x', 1, NOW - MIN, true)])).toEqual([
            { text: 'Offline. Showing what was read 1 min ago.', tone: 'retry' },
            { text: 'Sign in again.', tone: 'error' },
        ]);
    });

    it('says nothing when every read answered', () => {
        expect(failureNotes([{ kind: 'loading' }, { kind: 'ready', list: 1 }], NOW)).toEqual([]);
    });
});

const task = (state: string, parkReason: string | null = null) =>
    ({ id: 't-ada-5', state, parkReason }) as unknown as WorkTask;
const accounts = (parked: { task: string; reason: string; until: number | null }[]) =>
    ({ now: NOW, accounts: [{ account: 'Claude team', harness: 'claude', parked }] }) as unknown as AccountsList;

describe('what a parked chat says (X4)', () => {
    it('says why and when it resumes, from the account that holds it', () => {
        const until = (NOW + 47 * MIN) / 1000;
        expect(parkedNote(task('parked'), accounts([{ task: 't-ada-5', reason: 'five_hour_limit', until }]))).toBe(
            'Parked: five hour limit. It resumes in 47 min.',
        );
        // The task's own reason wins, as the bar says it.
        expect(
            parkedNote(task('parked', 'the 5-hour limit'), accounts([{ task: 't-ada-5', reason: 'limit', until }])),
        ).toBe('Parked: the 5-hour limit. It resumes in 47 min.');
    });

    it("falls back to the task's own reason, with no time it can't know", () => {
        expect(parkedNote(task('parked', 'limit'), accounts([]))).toBe('Parked: limit.');
        expect(parkedNote(task('parked', 'the 5-hour limit'), accounts([]))).toBe('Parked: the 5-hour limit.');
        expect(parkedNote(task('parked', 'limit'), null)).toBe('Parked: limit.');
        expect(parkedNote(task('parked'), null)).toBe('Parked.');
    });

    it('says nothing for a task that is not parked, or not listed', () => {
        expect(parkedNote(task('running'), accounts([]))).toBeNull();
        expect(parkedNote(undefined, accounts([]))).toBeNull();
    });
});

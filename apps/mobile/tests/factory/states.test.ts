import { describe, expect, it } from 'vitest';

import { parkedNote } from '../../src/factory/accounts-view';
import { failureNotes } from '../../src/factory/failure-view';
import type { AccountsList } from '../../src/net/factory/accounts';
import type { ResourceState } from '../../src/net/factory/resource';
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

describe('what a failed read says (X2)', () => {
    it('says offline once, with the oldest copy shown', () => {
        expect(
            failureNotes(
                [
                    failed('The factory could not be reached.', 1, NOW - 3 * MIN, true),
                    failed('The factory could not be reached.', 1, NOW - 9 * MIN, true),
                    { kind: 'ready', list: 1 },
                ],
                NOW,
            ),
        ).toEqual([{ text: 'Offline. Showing what was read 9 min ago.', tone: 'warning' }]);
    });

    it('says offline as an error when there is no copy to show', () => {
        expect(failureNotes([failed('The factory could not be reached.', null, null, true)], NOW)).toEqual([
            { text: 'Offline. The factory could not be reached.', tone: 'error' },
        ]);
    });

    it("keeps the broker's words for a refusal, never offline, with the copy's time", () => {
        expect(
            failureNotes(
                [failed('broker error', 1, NOW - 2 * MIN, false), failed('broker error', 1, NOW - 2 * MIN, false)],
                NOW,
            ),
        ).toEqual([{ text: 'broker error Showing what was read 2 min ago.', tone: 'error' }]);
        expect(failureNotes([failed('Sign in again.', null, null, false)], NOW)).toEqual([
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

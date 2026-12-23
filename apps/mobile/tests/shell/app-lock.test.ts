import { describe, expect, it } from 'vitest';

import {
    APP_LOCK_AFTER_MS,
    type AppLockAuth,
    type AppLockMethod,
    type AppLockOutcome,
    type AppLockStore,
    appLockMethod,
    appLockOutcome,
    appLockRow,
    createAppLock,
    createAppLockPolicy,
    NO_APP_LOCK,
    unmetCopy,
} from '../../src/shell/app-lock';
import { en } from '../helpers/words';

// The app lock's rules under Node (src/shell/app-lock.ts): what the phone can
// unlock with, how a prompt ended, when the lock is on, when it asks (a cold
// start, a return after more than a minute, never over a system prompt), the
// app switcher's cover, the unmet case, and Settings' row.

const PROMPT = 'Unlock Socio';

function fakes(options: { required?: string[]; chosen?: boolean; method?: AppLockMethod } = {}) {
    const rows = (options.required ?? []).map((name, index) => ({
        id: `w${index}`,
        origin: `https://${name.toLowerCase()}.example.com`,
        name,
    }));
    let chosen = options.chosen ?? false;
    let method: AppLockMethod = options.method ?? 'face-id';
    const prompts: string[] = [];
    const answers: AppLockOutcome[] = [];
    let release: ((outcome: AppLockOutcome) => void) | null = null;
    let current = 'active';
    const listeners = new Set<(state: string) => void>();
    let clock = 1_000_000;
    let unreadable = false;
    /** While set, capability reads wait for it: reads that overlap. */
    let held: Promise<void> | null = null;
    const auth: AppLockAuth = {
        method: async () => {
            await held;
            if (unreadable) {
                throw new Error('native read failed');
            }
            return method;
        },
        authenticate: (prompt) => {
            prompts.push(prompt);
            const next = answers.shift();
            return next === undefined
                ? new Promise((resolve) => {
                      release = resolve;
                  })
                : Promise.resolve(next);
        },
    };
    const store: AppLockStore = {
        appLockRequired: async () => rows,
        appLockChoice: async () => chosen,
        setAppLockChoice: async (on) => {
            chosen = on;
        },
    };
    const lock = createAppLock({
        auth,
        appState: {
            current: () => current,
            subscribe: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
        now: () => clock,
    });
    return {
        lock,
        store,
        rows,
        prompts,
        answers,
        answer: (outcome: AppLockOutcome) => {
            const settle = release;
            release = null;
            settle?.(outcome);
        },
        setMethod: (next: AppLockMethod) => {
            method = next;
        },
        /** Makes the capability read reject (a native error), or work again. */
        setUnreadable: (next: boolean) => {
            unreadable = next;
        },
        /** Holds every capability read until the returned function is called. */
        holdReads: () => {
            let free = () => {};
            held = new Promise((resolve) => {
                free = () => {
                    held = null;
                    resolve();
                };
            });
            return free;
        },
        isChosen: () => chosen,
        move: async (state: string, after = 0) => {
            clock += after;
            current = state;
            for (const listener of [...listeners]) {
                listener(state);
            }
            await settle();
        },
        listeners,
    };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('what the phone can unlock with', () => {
    it('names Face ID and Touch ID on iOS, by the enrolled level and the hardware', () => {
        expect(appLockMethod('ios', 3, [2])).toBe('face-id');
        expect(appLockMethod('ios', 3, [1])).toBe('touch-id');
        // Face ID hardware with no face enrolled: only the passcode.
        expect(appLockMethod('ios', 1, [2])).toBe('passcode');
        expect(appLockMethod('ios', 0, [2])).toBe('none');
    });

    it('names a fingerprint, face unlock or biometrics on Android, and the screen lock', () => {
        expect(appLockMethod('android', 3, [1])).toBe('fingerprint');
        expect(appLockMethod('android', 2, [2])).toBe('face');
        expect(appLockMethod('android', 3, [1, 2])).toBe('biometrics');
        expect(appLockMethod('android', 3, [3])).toBe('biometrics');
        expect(appLockMethod('android', 1, [1])).toBe('passcode');
        expect(appLockMethod('android', 0, [])).toBe('none');
    });
});

describe('how a prompt ended', () => {
    it('reads expo-local-authentication’s errors by what the screen does next', () => {
        expect(appLockOutcome({ success: true })).toBe('unlocked');
        for (const error of ['user_cancel', 'system_cancel', 'app_cancel', 'user_fallback']) {
            expect(appLockOutcome({ success: false, error })).toBe('canceled');
        }
        for (const error of ['not_enrolled', 'passcode_not_set', 'not_available']) {
            expect(appLockOutcome({ success: false, error })).toBe('unavailable');
        }
        for (const error of ['lockout', 'authentication_failed', 'timeout', 'unknown', 'something new']) {
            expect(appLockOutcome({ success: false, error })).toBe('failed');
        }
    });
});

describe('the cold start', () => {
    it('opens with the lock off: no workspace requires it and the person didn’t choose it', async () => {
        const { lock, store, prompts } = fakes();
        await lock.start(store);
        expect(lock.get()).toEqual({ kind: 'open' });
        expect(prompts).toEqual([]);
    });

    it('locks when a workspace requires it, and asks once as the screen appears', async () => {
        const { lock, store, prompts, answer } = fakes({ required: ['Acme'] });
        await lock.start(store);
        expect(lock.get()).toEqual({ kind: 'locked', episode: 1, asking: false, failed: false });
        expect(lock.settings().required).toEqual([{ id: 'w0', name: 'Acme' }]);
        lock.appeared(PROMPT);
        lock.appeared(PROMPT);
        expect(prompts).toEqual([PROMPT]);
        expect(lock.get()).toMatchObject({ kind: 'locked', asking: true });
        answer('unlocked');
        await settle();
        expect(lock.get()).toEqual({ kind: 'open' });
    });

    it('locks on the person’s own choice', async () => {
        const { lock, store } = fakes({ chosen: true, method: 'passcode' });
        await lock.start(store);
        expect(lock.get().kind).toBe('locked');
    });

    it('stays locked with Unlock after a cancel or a failure, and Unlock asks again', async () => {
        const { lock, store, prompts, answers } = fakes({ required: ['Acme'] });
        answers.push('canceled', 'failed', 'unlocked');
        await lock.start(store);
        lock.appeared(PROMPT);
        await settle();
        expect(lock.get()).toEqual({ kind: 'locked', episode: 1, asking: false, failed: true });
        await lock.unlock(PROMPT);
        expect(lock.get()).toMatchObject({ kind: 'locked', failed: true });
        await lock.unlock(PROMPT);
        expect(lock.get()).toEqual({ kind: 'open' });
        expect(prompts).toHaveLength(3);
    });

    it('never asks over a system prompt: it waits until the app is active', async () => {
        const { lock, store, prompts, move } = fakes({ required: ['Acme'] });
        await lock.start(store);
        await move('inactive');
        lock.appeared(PROMPT);
        expect(prompts).toEqual([]);
        await move('active');
        expect(prompts).toEqual([PROMPT]);
    });
});

describe('before the cold start’s first read', () => {
    it('covers until it is known whether a lock applies, then locks', async () => {
        const { lock, store, holdReads } = fakes({ required: ['Acme'] });
        const free = holdReads();
        const started = lock.start(store);
        expect(lock.get()).toEqual({ kind: 'covered' });
        free();
        await started;
        expect(lock.get()).toMatchObject({ kind: 'locked', episode: 1 });
    });

    it('covers until it is known that none applies, then opens', async () => {
        const { lock, store, holdReads } = fakes();
        const free = holdReads();
        const started = lock.start(store);
        expect(lock.get()).toEqual({ kind: 'covered' });
        free();
        await started;
        expect(lock.get()).toEqual({ kind: 'open' });
    });

    it('a start that finishes in the background, with the lock off, opens on the return', async () => {
        const { lock, store, move } = fakes();
        await move('background');
        await lock.start(store);
        expect(lock.get()).toEqual({ kind: 'open' });
        await move('active', 2_000);
        expect(lock.get()).toEqual({ kind: 'open' });
    });

    it('a start that finishes in the background, with the lock on, locks, and asks once active', async () => {
        const { lock, store, move, prompts, answers } = fakes({ required: ['Acme'] });
        await move('background');
        const started = lock.start(store);
        expect(lock.get()).toEqual({ kind: 'covered' });
        await started;
        expect(lock.get()).toMatchObject({ kind: 'locked', episode: 1 });
        lock.appeared(PROMPT);
        expect(prompts).toEqual([]);
        answers.push('unlocked');
        await move('active', 2_000);
        expect(prompts).toEqual([PROMPT]);
        expect(lock.get()).toEqual({ kind: 'open' });
    });

    it('a stay in the background from before the start counts: a long one relocks', async () => {
        const { lock, store, rows, move } = fakes();
        await move('background');
        await lock.start(store);
        expect(lock.get()).toEqual({ kind: 'open' });
        // The policy comes on while still away; the long return covers at once, then locks.
        rows.push({ id: 'w9', origin: 'https://acme.example.com', name: 'Acme' });
        await lock.refresh();
        expect(lock.get()).toEqual({ kind: 'covered' });
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get()).toMatchObject({ kind: 'locked' });
    });

    it('a failed start ends the lock: long and short returns after it cover nothing', async () => {
        const { lock, store, move, listeners, prompts } = fakes({ required: ['Acme'], method: 'none' });
        const broken = { ...store, appLockRequired: () => Promise.reject(new Error('registry closed')) };
        await expect(lock.start(broken)).rejects.toThrow('registry closed');
        expect(listeners.size).toBe(0);
        expect(lock.settings()).toEqual(NO_APP_LOCK);
        await move('background');
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get()).toEqual({ kind: 'open' });
        await move('background');
        await move('active', 1_000);
        expect(lock.get()).toEqual({ kind: 'open' });
        await lock.refresh();
        expect(lock.get()).toEqual({ kind: 'open' });
        expect(prompts).toEqual([]);
    });

    it('a launch that fails after the lock started (the language) disposes it: nothing covers, nothing follows', async () => {
        const { lock, store, move, listeners, answer, holdReads } = fakes({ required: ['Acme'] });
        await lock.start(store);
        expect(lock.get()).toMatchObject({ kind: 'locked' });
        lock.appeared(PROMPT);
        await settle();
        // A read and a prompt still out when the launch gives up.
        const free = holdReads();
        const refreshed = lock.refresh();
        lock.dispose();
        expect(lock.get()).toEqual({ kind: 'open' });
        expect(listeners.size).toBe(0);
        free();
        await refreshed;
        answer('canceled');
        await settle();
        expect(lock.get()).toEqual({ kind: 'open' });
        expect(lock.settings()).toEqual(NO_APP_LOCK);
        await move('background');
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get()).toEqual({ kind: 'open' });
    });

    it('Try again after a failure starts a fresh lock, which locks as a cold start does', async () => {
        const { lock, store, move, listeners, answers, prompts } = fakes({ required: ['Acme'] });
        const broken = { ...store, appLockRequired: () => Promise.reject(new Error('registry closed')) };
        await expect(lock.start(broken)).rejects.toThrow('registry closed');
        await move('background');
        await move('active', APP_LOCK_AFTER_MS + 1);
        const started = lock.start(store);
        expect(lock.get()).toEqual({ kind: 'covered' });
        await started;
        expect(listeners.size).toBe(1);
        expect(lock.get()).toMatchObject({ kind: 'locked' });
        answers.push('unlocked');
        lock.appeared(PROMPT);
        await settle();
        expect(lock.get()).toEqual({ kind: 'open' });
        expect(prompts).toEqual([PROMPT]);
        // It follows AppState once, as a first start does.
        await move('background');
        expect(lock.get()).toEqual({ kind: 'covered' });
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get()).toMatchObject({ kind: 'locked' });
    });

    it('a start after a start begins afresh, never two AppState listeners', async () => {
        const { lock, store, listeners } = fakes();
        await lock.start(store);
        await lock.start(store);
        expect(listeners.size).toBe(1);
    });

    it('a registry that can’t be read fails the start, leaving the launch’s failure screen in view', async () => {
        const { lock, store } = fakes({ required: ['Acme'] });
        const broken = { ...store, appLockRequired: () => Promise.reject(new Error('registry closed')) };
        await expect(lock.start(broken)).rejects.toThrow('registry closed');
        expect(lock.get()).toEqual({ kind: 'open' });
        // Try again starts it once more.
        await lock.start(store);
        expect(lock.get()).toMatchObject({ kind: 'locked' });
    });
});

describe('a return to the foreground', () => {
    it('covers the app as it goes to the background, for the app switcher’s picture', async () => {
        const { lock, store, answers, move } = fakes({ required: ['Acme'] });
        answers.push('unlocked');
        await lock.start(store);
        lock.appeared(PROMPT);
        await settle();
        await move('inactive');
        expect(lock.get()).toEqual({ kind: 'open' });
        await move('background');
        expect(lock.get()).toEqual({ kind: 'covered' });
    });

    it('opens again without asking after a short trip (a picker, a share sheet), up to the minute', async () => {
        const { lock, store, answers, prompts, move } = fakes({ required: ['Acme'] });
        answers.push('unlocked');
        await lock.start(store);
        lock.appeared(PROMPT);
        await settle();
        await move('background');
        await move('active', APP_LOCK_AFTER_MS);
        expect(lock.get()).toEqual({ kind: 'open' });
        expect(prompts).toHaveLength(1);
    });

    it('locks again after more than a minute away, and asks once more as the new lock appears', async () => {
        const { lock, store, answers, prompts, move } = fakes({ required: ['Acme'] });
        answers.push('unlocked', 'unlocked');
        await lock.start(store);
        lock.appeared(PROMPT);
        await settle();
        await move('background');
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get()).toEqual({ kind: 'locked', episode: 2, asking: false, failed: false });
        lock.appeared(PROMPT);
        await settle();
        expect(lock.get()).toEqual({ kind: 'open' });
        expect(prompts).toHaveLength(2);
    });

    it('counts a clock set back as a long trip', async () => {
        const { lock, store, answers, move } = fakes({ required: ['Acme'] });
        answers.push('unlocked');
        await lock.start(store);
        lock.appeared(PROMPT);
        await settle();
        await move('background');
        await move('active', -5_000);
        expect(lock.get().kind).toBe('locked');
    });

    it('keeps a prompt in flight through Android’s passcode screen, a trip to the background', async () => {
        const { lock, store, prompts, answer, move } = fakes({ required: ['Acme'] });
        await lock.start(store);
        lock.appeared(PROMPT);
        await move('background');
        expect(lock.get()).toMatchObject({ kind: 'locked', asking: true });
        // However long the passcode screen takes, the unlock counts.
        await move('background', APP_LOCK_AFTER_MS * 2);
        answer('unlocked');
        await settle();
        await move('active', 1_000);
        expect(lock.get()).toEqual({ kind: 'open' });
        expect(prompts).toHaveLength(1);
    });

    it('counts a stay in the background after an unlock there, from the unlock', async () => {
        const { lock, store, answer, move } = fakes({ required: ['Acme'] });
        await lock.start(store);
        lock.appeared(PROMPT);
        await move('background');
        answer('unlocked');
        await settle();
        expect(lock.get()).toEqual({ kind: 'covered' });
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get()).toMatchObject({ kind: 'locked', episode: 2 });
    });

    it('with the lock off, never covers going away, and opens after a long return’s read', async () => {
        const { lock, store, move } = fakes();
        await lock.start(store);
        await move('background');
        expect(lock.get()).toEqual({ kind: 'open' });
        await move('active', APP_LOCK_AFTER_MS * 10);
        expect(lock.get()).toEqual({ kind: 'open' });
    });
});

describe('reads that overlap, and refreshes', () => {
    /** Open after the cold start's unlock, with the person's own lock on. */
    async function unlocked() {
        const fake = fakes({ chosen: true });
        fake.answers.push('unlocked');
        await fake.lock.start(fake.store);
        fake.lock.appeared(PROMPT);
        await settle();
        expect(fake.lock.get()).toEqual({ kind: 'open' });
        return fake;
    }

    it('a refresh while in the background keeps the cover', async () => {
        const { lock, move } = await unlocked();
        await move('background');
        await lock.refresh();
        expect(lock.get()).toEqual({ kind: 'covered' });
    });

    it('a refresh begun before a long return can’t settle it open', async () => {
        const { lock, move, holdReads } = await unlocked();
        await move('background');
        const free = holdReads();
        const refreshed = lock.refresh();
        await move('active', APP_LOCK_AFTER_MS + 1);
        free();
        await refreshed;
        await settle();
        expect(lock.get()).toMatchObject({ kind: 'locked', episode: 2 });
    });

    it('a refresh begun during a long return’s read doesn’t drop the relock', async () => {
        const { lock, move, holdReads } = await unlocked();
        await move('background');
        const free = holdReads();
        await move('active', APP_LOCK_AFTER_MS + 1);
        const refreshed = lock.refresh();
        free();
        await refreshed;
        await settle();
        expect(lock.get()).toMatchObject({ kind: 'locked', episode: 2 });
    });

    it('two returns in a row: a short one keeps the cover while the long one’s relock waits on its read', async () => {
        const { lock, move, holdReads } = await unlocked();
        await move('background');
        const free = holdReads();
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get()).toEqual({ kind: 'covered' });
        await move('background');
        await move('active', 5_000);
        expect(lock.get()).toEqual({ kind: 'covered' });
        free();
        await settle();
        await settle();
        expect(lock.get()).toMatchObject({ kind: 'locked', episode: 2 });
    });

    it('a short return after the relock is decided opens nothing it shouldn’t: the lock stays', async () => {
        const { lock, move } = await unlocked();
        await move('background');
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get()).toMatchObject({ kind: 'locked', episode: 2 });
        await move('background');
        await move('active', 5_000);
        expect(lock.get()).toMatchObject({ kind: 'locked', episode: 2 });
    });

    it('a long return covers at once when a policy answer turned the lock on while away', async () => {
        const { lock, store, rows, move, holdReads } = fakes();
        await lock.start(store);
        expect(lock.get()).toEqual({ kind: 'open' });
        await move('background');
        expect(lock.get()).toEqual({ kind: 'open' });
        // The policy arrives while away, its refresh still reading.
        const free = holdReads();
        rows.push({ id: 'w9', origin: 'https://acme.example.com', name: 'Acme' });
        const refreshed = lock.refresh();
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get()).toEqual({ kind: 'covered' });
        free();
        await refreshed;
        await settle();
        expect(lock.get()).toMatchObject({ kind: 'locked' });
    });

    it('a long return covers at once when a passcode set while away makes the person’s choice count', async () => {
        const { lock, store, setMethod, move, holdReads } = fakes({ chosen: true, method: 'none' });
        await lock.start(store);
        expect(lock.get()).toEqual({ kind: 'open' });
        await move('background');
        setMethod('passcode');
        const free = holdReads();
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get()).toEqual({ kind: 'covered' });
        free();
        await settle();
        await settle();
        expect(lock.get()).toMatchObject({ kind: 'locked' });
    });

    it('a long return with the lock still off covers until its read, then opens', async () => {
        const { lock, store, move, holdReads } = fakes();
        await lock.start(store);
        await move('background');
        const free = holdReads();
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get()).toEqual({ kind: 'covered' });
        free();
        await settle();
        await settle();
        expect(lock.get()).toEqual({ kind: 'open' });
    });

    it('a refresh opens a lock only once no lock applies any more', async () => {
        const { lock, store, rows } = fakes({ required: ['Acme', 'Globex'] });
        await lock.start(store);
        rows.splice(0, 1);
        await lock.refresh();
        expect(lock.get()).toMatchObject({ kind: 'locked', episode: 1 });
        rows.length = 0;
        await lock.refresh();
        expect(lock.get()).toEqual({ kind: 'open' });
    });
});

describe('a workspace’s policy as answers say it', () => {
    function policyFakes(appLock: number | null) {
        const kept = { appLock };
        const writes: boolean[] = [];
        let refreshes = 0;
        let free: (() => void) | null = null;
        let holding = false;
        const policy = createAppLockPolicy(
            {
                get: async (id) => (id === 'w0' ? { ...kept } : null),
                setAppLockRequired: async (_id, required) => {
                    writes.push(required);
                    kept.appLock = required ? 1 : 0;
                },
            },
            async () => {
                refreshes += 1;
                if (holding) {
                    await new Promise<void>((resolve) => {
                        free = resolve;
                    });
                }
            },
        );
        return {
            policy,
            kept,
            writes,
            refreshes: () => refreshes,
            hold: (on: boolean) => {
                holding = on;
            },
            release: () => {
                const settle = free;
                free = null;
                settle?.();
            },
        };
    }

    it('false then true while the first refresh is still running ends required', async () => {
        const { policy, kept, writes, hold, release } = policyFakes(1);
        hold(true);
        const first = policy.keep('w0', false);
        await settle();
        const second = policy.keep('w0', true);
        await settle();
        // The second waits for the first, refresh included.
        expect(writes).toEqual([false]);
        hold(false);
        release();
        await Promise.all([first, second]);
        expect(writes).toEqual([false, true]);
        expect(kept.appLock).toBe(1);
    });

    it('writes only a change from the kept value, and reads again after each', async () => {
        const { policy, writes, refreshes } = policyFakes(null);
        await policy.keep('w0', true);
        await policy.keep('w0', true);
        await policy.keep('w0', true);
        expect(writes).toEqual([true]);
        expect(refreshes()).toBe(1);
        await policy.keep('w0', false);
        expect(writes).toEqual([true, false]);
        expect(refreshes()).toBe(2);
    });

    it('does nothing for a workspace no longer on the phone', async () => {
        const { policy, writes, refreshes } = policyFakes(1);
        await policy.keep('gone', false);
        expect(writes).toEqual([]);
        expect(refreshes()).toBe(0);
    });
});

describe('a capability read that fails', () => {
    it('isn’t taken as nothing to unlock with: the person’s lock stays on at the cold start', async () => {
        const { lock, store, setUnreadable } = fakes({ chosen: true });
        setUnreadable(true);
        await lock.start(store);
        expect(lock.get()).toMatchObject({ kind: 'locked' });
        expect(lock.settings().method).toBe('unknown');
    });

    it('keeps the lock through a refresh and a long return', async () => {
        const { lock, store, answers, move, setUnreadable } = fakes({ chosen: true });
        answers.push('unlocked');
        await lock.start(store);
        lock.appeared(PROMPT);
        await settle();
        setUnreadable(true);
        await move('background');
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get()).toMatchObject({ kind: 'locked', episode: 2 });
        await lock.refresh();
        expect(lock.get()).toMatchObject({ kind: 'locked', episode: 2 });
    });

    it('Unlock tries again, and reads the phone again after a failure', async () => {
        const { lock, store, answers, setUnreadable } = fakes({ chosen: true });
        setUnreadable(true);
        await lock.start(store);
        answers.push('failed');
        await lock.unlock(PROMPT);
        expect(lock.get()).toMatchObject({ kind: 'locked', failed: true });
        setUnreadable(false);
        answers.push('canceled');
        await lock.unlock(PROMPT);
        expect(lock.settings().method).toBe('face-id');
        answers.push('unlocked');
        await lock.unlock(PROMPT);
        expect(lock.get()).toEqual({ kind: 'open' });
    });

    it('turns Settings’ row off with a note, keeping the choice as it is', () => {
        const row = appLockRow({ required: [], chosen: true, method: 'unknown' }, 'ios');
        expect(row).toMatchObject({ on: true, disabled: true });
        expect(en(row.note)).toContain('couldn’t be read');
    });
});

describe('a short trip', () => {
    it('reads the phone again: a passcode set up meanwhile turns Settings’ row on', async () => {
        const { lock, store, setMethod, move } = fakes({ method: 'none' });
        await lock.start(store);
        expect(appLockRow(lock.settings(), 'ios').disabled).toBe(true);
        setMethod('passcode');
        await move('background');
        await move('active', 5_000);
        expect(lock.settings().method).toBe('passcode');
        expect(appLockRow(lock.settings(), 'ios').disabled).toBe(false);
        expect(lock.get()).toEqual({ kind: 'open' });
    });

    it('keeps a lock that hasn’t been unlocked, and its prompt in flight', async () => {
        const { lock, store, setMethod, move, prompts } = fakes({ required: ['Acme'] });
        await lock.start(store);
        lock.appeared(PROMPT);
        await settle();
        setMethod('touch-id');
        await move('background');
        await move('active', 5_000);
        expect(lock.settings().method).toBe('touch-id');
        expect(lock.get()).toMatchObject({ kind: 'locked', asking: true });
        expect(prompts).toHaveLength(1);
    });
});

describe('a phone with nothing to unlock with', () => {
    it('can’t meet a required lock: it says so, and opens once a passcode is set', async () => {
        const { lock, store, prompts, setMethod, move, answers } = fakes({ required: ['Acme'], method: 'none' });
        await lock.start(store);
        expect(lock.get()).toEqual({ kind: 'unmet', workspaces: [{ id: 'w0', name: 'Acme' }] });
        lock.appeared(PROMPT);
        expect(prompts).toEqual([]);
        // Off to Settings and back, briefly: the phone is read again.
        setMethod('passcode');
        answers.push('unlocked');
        await move('background');
        await move('active', 5_000);
        expect(lock.get().kind).toBe('locked');
    });

    it('opens once the requiring workspace is removed (refresh)', async () => {
        const { lock, store, rows } = fakes({ required: ['Acme'], method: 'none' });
        await lock.start(store);
        rows.length = 0;
        await lock.refresh();
        expect(lock.get()).toEqual({ kind: 'open' });
    });

    it('doesn’t keep to the person’s own choice', async () => {
        const { lock, store } = fakes({ chosen: true, method: 'none' });
        await lock.start(store);
        expect(lock.get()).toEqual({ kind: 'open' });
    });

    it('turns unmet when the prompt finds the passcode gone', async () => {
        const { lock, store, setMethod, answers } = fakes({ required: ['Acme'] });
        await lock.start(store);
        setMethod('none');
        answers.push('unavailable');
        lock.appeared(PROMPT);
        await settle();
        await settle();
        expect(lock.get()).toMatchObject({ kind: 'unmet' });
    });
});

describe('the person’s choice', () => {
    it('turning it on asks first, and keeps it only once unlocked', async () => {
        const { lock, store, answers, isChosen, prompts } = fakes({ method: 'touch-id' });
        await lock.start(store);
        answers.push('canceled');
        expect(await lock.setChoice(true, PROMPT)).toBe(false);
        expect(isChosen()).toBe(false);
        answers.push('unlocked');
        expect(await lock.setChoice(true, PROMPT)).toBe(true);
        expect(isChosen()).toBe(true);
        expect(lock.settings().chosen).toBe(true);
        // Kept, but it locks only at the next cold start or long trip.
        expect(lock.get()).toEqual({ kind: 'open' });
        expect(await lock.setChoice(false, PROMPT)).toBe(true);
        expect(isChosen()).toBe(false);
        expect(prompts).toHaveLength(2);
    });

    it('can’t be turned on with nothing to unlock with', async () => {
        const { lock, store, prompts } = fakes({ method: 'none' });
        await lock.start(store);
        expect(await lock.setChoice(true, PROMPT)).toBe(false);
        expect(prompts).toEqual([]);
    });

    it('a workspace’s policy turned on while the app is open locks it at the next long trip, not now', async () => {
        const { lock, store, rows, move } = fakes();
        await lock.start(store);
        rows.push({ id: 'w9', origin: 'https://acme.example.com', name: 'Acme' });
        await lock.refresh();
        expect(lock.get()).toEqual({ kind: 'open' });
        await move('background');
        expect(lock.get()).toEqual({ kind: 'covered' });
        await move('active', APP_LOCK_AFTER_MS + 1);
        expect(lock.get().kind).toBe('locked');
    });

    it('stops following AppState', async () => {
        const { lock, store, listeners } = fakes();
        await lock.start(store);
        expect(listeners.size).toBe(1);
        lock.dispose();
        expect(listeners.size).toBe(0);
    });
});

describe('the words', () => {
    it('words Settings’ row by the phone’s method and platform', () => {
        const row = (method: AppLockMethod, os: 'ios' | 'android') =>
            en(appLockRow({ ...NO_APP_LOCK, method }, os).title);
        expect(row('face-id', 'ios')).toBe('Lock Socio with Face ID');
        expect(row('touch-id', 'ios')).toBe('Lock Socio with Touch ID');
        expect(row('passcode', 'ios')).toBe('Lock Socio with your passcode');
        expect(row('fingerprint', 'android')).toBe('Lock Socio with your fingerprint');
        expect(row('face', 'android')).toBe('Lock Socio with face unlock');
        expect(row('biometrics', 'android')).toBe('Lock Socio with your fingerprint or face');
        expect(row('passcode', 'android')).toBe('Lock Socio with your screen lock');
    });

    it('shows a required lock on, unchangeable, naming the workspaces', () => {
        const row = appLockRow(
            {
                required: [
                    { id: 'a', name: 'Acme' },
                    { id: 'b', name: 'Globex' },
                ],
                chosen: false,
                method: 'face-id',
            },
            'ios',
        );
        expect(row).toMatchObject({ on: true, disabled: true });
        expect(en(row.note)).toBe('Required by Acme and Globex, so it can’t be turned off here.');
    });

    it('turns the row off and says what to set up with nothing to unlock with', () => {
        const ios = appLockRow({ ...NO_APP_LOCK, chosen: true }, 'ios');
        expect(ios).toMatchObject({ on: false, disabled: true });
        expect(en(ios.note)).toBe('Set up Face ID, Touch ID or a passcode on this iPhone to use the app lock.');
        expect(en(appLockRow(NO_APP_LOCK, 'android').note)).toBe(
            'Set a screen lock on this phone to use the app lock.',
        );
        const free = appLockRow({ ...NO_APP_LOCK, method: 'fingerprint', chosen: true }, 'android');
        expect(free).toMatchObject({ on: true, disabled: false });
        expect(en(free.note)).toBe('Socio asks when it opens, and when you come back after more than a minute away.');
    });

    it('says why the lock can’t be met, per platform and number of workspaces', () => {
        expect(en(unmetCopy('ios', [{ id: 'a', name: 'Acme' }]).body)).toBe(
            'Acme requires the app lock, and this iPhone has no passcode. Set a passcode in Settings, then tap Check again, or remove the workspace from this phone.',
        );
        expect(
            en(
                unmetCopy('android', [
                    { id: 'a', name: 'Acme' },
                    { id: 'b', name: 'Globex' },
                ]).body,
            ),
        ).toMatch(/^Acme and Globex require the app lock, and this phone has no screen lock\./);
        expect(en(unmetCopy('ios', []).title)).toBe('This phone can’t lock Socio');
    });
});

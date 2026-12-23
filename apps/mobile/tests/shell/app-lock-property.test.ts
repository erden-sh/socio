import { describe, expect, it } from 'vitest';

import {
    APP_LOCK_AFTER_MS,
    type AppLockMethod,
    type AppLockOutcome,
    type AppLockState,
    type AppLockStore,
    createAppLock,
} from '../../src/shell/app-lock';

// The app lock's state machine under random sequences (src/shell/app-lock.ts):
// starts (in the foreground or the background), trips of every length, policy
// changes, capability reads that hang, resolve or fail, and every prompt
// outcome, from a seeded generator so a failure replays. A model kept apart
// from the code says when the app may be open: after an unlock, or once a read
// begun since the lock was last asked for (the start, a long return) found no
// lock applying. After each step:
//
// - `open` only when the model says it may be;
// - no dead end: with the app active, reads finished and no prompt showing, no
//   bare cover is left (a lock offers Unlock, the unmet cover Check again), and
//   a lock's "asking" always has a prompt showing;
// - at the end, the person can always get in: reads finish, the phone gets a
//   passcode, and Unlock opens it.

const PROMPT = 'Unlock Socio';
const RUNS = 400;
const STEPS = 60;
const TRIPS = [500, 5_000, APP_LOCK_AFTER_MS - 1, APP_LOCK_AFTER_MS + 1, 5 * APP_LOCK_AFTER_MS, -5_000];
const OUTCOMES: readonly AppLockOutcome[] = ['unlocked', 'canceled', 'failed', 'unavailable'];
const METHODS: readonly AppLockMethod[] = ['face-id', 'passcode', 'none'];

/** mulberry32: a small seeded generator, so a failing run replays from its seed. */
function generator(seed: number) {
    let a = seed >>> 0;
    const next = () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    return { next, pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T };
}

/** Lets every promise chain run: the fakes answer at once unless held. */
const flush = async () => {
    for (let turn = 0; turn < 4; turn += 1) {
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
    }
};

interface ReadRecord {
    readonly round: number;
    readonly required: number;
    readonly chosen: boolean;
}

function world() {
    const rows: { id: string; origin: string; name: string }[] = [];
    let chosen = false;
    let method: AppLockMethod = 'face-id';
    let unreadable = false;
    let current = 'active';
    let clock = 1_000_000;
    const listeners = new Set<(state: string) => void>();
    let held: { promise: Promise<void>; free: () => void } | null = null;
    /** Prompts showing, oldest first. */
    const prompts: ((outcome: AppLockOutcome) => void)[] = [];
    /** Outcomes for the next prompts to take at once (Settings' switch). */
    const queued: AppLockOutcome[] = [];

    // The model: rounds of asking for the lock (the start, each long return), and whether the app may show.
    let round = 0;
    let mayShow = false;
    let backgroundedAt: number | null = null;
    const reads: ReadRecord[] = [];
    const asked = () => {
        round += 1;
        mayShow = false;
    };

    const store: AppLockStore = {
        appLockRequired: async () => {
            reads.push({ round, required: rows.length, chosen });
            return rows.map((row) => ({ ...row }));
        },
        appLockChoice: async () => chosen,
        setAppLockChoice: async (on) => {
            chosen = on;
        },
    };
    const lock = createAppLock({
        auth: {
            method: async () => {
                const record = reads.shift();
                await held?.promise;
                const read: AppLockMethod | 'unknown' = unreadable ? 'unknown' : method;
                if (record !== undefined) {
                    const on = record.required > 0 || (record.chosen && read !== 'none');
                    if (record.round === round && !on) {
                        mayShow = true;
                    }
                }
                if (unreadable) {
                    throw new Error('native read failed');
                }
                return method;
            },
            authenticate: (prompt) => {
                expect(prompt).toBe(PROMPT);
                const settled = (outcome: AppLockOutcome): AppLockOutcome => {
                    // A phone with nothing to unlock with can't unlock.
                    const real = outcome === 'unlocked' && method === 'none' ? 'unavailable' : outcome;
                    if (real === 'unlocked') {
                        mayShow = true;
                        backgroundedAt = current === 'background' ? clock : null;
                    }
                    return real;
                };
                const next = queued.shift();
                if (next !== undefined) {
                    return Promise.resolve(settled(next));
                }
                return new Promise((resolve) => {
                    prompts.push((outcome) => resolve(settled(outcome)));
                });
            },
        },
        appState: {
            current: () => current,
            subscribe: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
        now: () => clock,
    });

    const move = (next: string, after = 0) => {
        clock += after;
        current = next;
        if (next === 'background') {
            backgroundedAt ??= clock;
        } else if (backgroundedAt !== null) {
            const away = clock - backgroundedAt;
            backgroundedAt = null;
            if (away < 0 || away > APP_LOCK_AFTER_MS) {
                asked();
            }
        }
        for (const listener of [...listeners]) {
            listener(next);
        }
    };

    return {
        lock,
        store,
        rows,
        prompts,
        queued,
        move,
        get current() {
            return current;
        },
        get held() {
            return held !== null;
        },
        get mayShow() {
            return mayShow;
        },
        setMethod: (next: AppLockMethod) => {
            method = next;
        },
        setUnreadable: (next: boolean) => {
            unreadable = next;
        },
        hold: () => {
            if (held === null) {
                let free = () => {};
                const promise = new Promise<void>((resolve) => {
                    free = resolve;
                });
                held = { promise, free };
            }
        },
        free: () => {
            held?.free();
            held = null;
        },
        start: () => {
            if (current === 'background') {
                backgroundedAt ??= clock;
            }
            asked();
            return lock.start(store);
        },
    };
}

type World = ReturnType<typeof world>;

/** The two invariants, after a step. */
function check(w: World, log: readonly string[]) {
    const state: AppLockState = w.lock.get();
    const where = () => `${log.join(' → ')}: ${JSON.stringify(state)}`;
    if (state.kind === 'open') {
        expect(w.mayShow, `open with a lock applying and no unlock, ${where()}`).toBe(true);
    }
    if (state.kind === 'locked' && state.asking) {
        expect(w.prompts.length, `asking with no prompt showing, ${where()}`).toBeGreaterThan(0);
    }
    if (w.current === 'active' && !w.held && w.prompts.length === 0) {
        expect(state.kind, `a bare cover the person can't leave, ${where()}`).not.toBe('covered');
    }
}

async function run(seed: number) {
    const random = generator(seed);
    const w = world();
    const log: string[] = [`seed ${seed}`];
    if (random.next() < 0.3) {
        w.move('background');
        log.push('background');
    }
    if (random.next() < 0.3) {
        w.rows.push({ id: 'w0', origin: 'https://acme.example.com', name: 'Acme' });
        log.push('required');
    }
    w.setMethod(random.pick(METHODS));
    const started = w.start().catch(() => {});
    log.push('start');
    await flush();
    await started;
    check(w, log);

    for (let step = 0; step < STEPS; step += 1) {
        const action = Math.floor(random.next() * 13);
        switch (action) {
            case 0:
                w.move('background', random.pick([0, 1_000]));
                log.push('background');
                break;
            case 1: {
                const trip = random.pick(TRIPS);
                w.move('active', trip);
                log.push(`active +${trip}`);
                break;
            }
            case 2:
                w.move('inactive');
                log.push('inactive');
                break;
            case 3:
                if (w.rows.length === 0) {
                    w.rows.push({ id: 'w0', origin: 'https://acme.example.com', name: 'Acme' });
                    log.push('policy on');
                } else {
                    w.rows.length = 0;
                    log.push('policy off');
                }
                void w.lock.refresh();
                break;
            case 4: {
                const next = random.pick(METHODS);
                w.setMethod(next);
                log.push(`method ${next}`);
                break;
            }
            case 5: {
                const next = random.next() < 0.5;
                w.setUnreadable(next);
                log.push(next ? 'reads fail' : 'reads work');
                break;
            }
            case 6:
                w.hold();
                log.push('hold reads');
                break;
            case 7:
                w.free();
                log.push('free reads');
                break;
            case 8:
                w.lock.appeared(PROMPT);
                log.push('appeared');
                break;
            case 9:
                void w.lock.unlock(PROMPT);
                log.push('Unlock');
                break;
            case 10: {
                const answer = w.prompts.shift();
                if (answer !== undefined) {
                    const outcome = random.pick(OUTCOMES);
                    answer(outcome);
                    log.push(`prompt ${outcome}`);
                }
                break;
            }
            case 11:
                // Settings' switch is reachable only while the app is open.
                if (w.lock.get().kind === 'open') {
                    const on = random.next() < 0.5;
                    w.queued.push(random.pick(OUTCOMES));
                    void w.lock.setChoice(on, PROMPT);
                    log.push(`choice ${on ? 'on' : 'off'}`);
                }
                break;
            default:
                void w.lock.refresh();
                log.push('refresh');
        }
        await flush();
        check(w, log);
    }

    // The way in, from wherever the run ended: reads finish, the phone has a passcode, and the
    // person comes back and unlocks.
    w.free();
    w.setUnreadable(false);
    w.setMethod('passcode');
    for (const answer of w.prompts.splice(0)) {
        answer('canceled');
    }
    // Outcomes Settings' switch queued but never took (nothing to unlock with skips the prompt).
    w.queued.length = 0;
    await flush();
    w.move('active', 1_000);
    await w.lock.refresh();
    await flush();
    log.push('way in');
    // A prompt the return started (the lock appeared while inactive) is the one to answer.
    for (const answer of w.prompts.splice(0)) {
        answer('unlocked');
    }
    await flush();
    if (w.lock.get().kind === 'locked') {
        w.queued.push('unlocked');
        await w.lock.unlock(PROMPT);
        await flush();
    }
    expect(w.lock.get(), `no way in (${w.prompts.length} prompts showing), ${log.join(' → ')}`).toEqual({
        kind: 'open',
    });
}

describe('the app lock under random sequences', () => {
    it(`keeps its invariants over ${RUNS} seeded runs of ${STEPS} steps`, async () => {
        for (let seed = 1; seed <= RUNS; seed += 1) {
            await run(seed);
        }
    }, 120_000);
});

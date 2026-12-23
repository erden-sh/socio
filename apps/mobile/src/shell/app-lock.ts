import type { WorkspaceRow } from '../data/registry';
import { settings, shell, type Words } from '../i18n/words';
import type { AppStateSource } from '../sync/triggers';

import { workspaceTitle } from './session';

// The app lock: Face ID, Touch ID, a fingerprint or the phone's passcode
// before Socio shows anything. Not the session's lock screen (screens/lock.tsx,
// an Ended or Expired copy that needs a sign-in): this one only hides the app
// until the person proves it is them, and signs nothing out.
//
// - **When it is on:** while any workspace on the phone requires it (its
//   policy's `appLock`, packages/shared/src/device-sign-in.ts: the manifest at
//   sign-in, then the open workspace's `/api/state`, kept in the registry,
//   migration 13), or while the person turned it on in Settings. A required
//   lock can't be turned off; the person's own needs something to unlock with.
// - **When it asks:** at a cold start, and on coming back to the foreground
//   after more than APP_LOCK_AFTER_MS in the background. Shorter trips (a
//   picker, a share sheet, the passcode screen Android's prompt may open) don't
//   count, and 'inactive' (a system prompt, Control Center, Face ID's own
//   sheet) is never a trip. It asks by itself once each time the lock screen
//   appears, only while the app is active, so never over a system prompt; then
//   the Unlock button asks again. A cancel or a failure stays locked.
// - **The app switcher's picture:** going to the background while the lock is
//   on covers the app at once (`covered`), so the snapshot iOS takes then shows
//   the cover; a short trip takes it away again without asking.
// - **A phone with nothing to unlock with** (no biometrics, no passcode): a
//   required lock can't be met, so the app stays covered (`unmet`) and says so,
//   with each requiring workspace's Remove from this device; setting a passcode
//   and coming back opens it. The person's own choice can't be turned on there,
//   and one made before the passcode went is not kept to. A capability read that
//   fails is 'unknown', never 'none': the lock stays on, and Unlock tries again.
// - **Reads** run one after another. A cold start or a long return makes a
//   relock due, which the next read to settle decides; no read opens a lock or
//   takes the background cover away (only an unlock, and a short return with no
//   relock due, do). Otherwise the app opens without an unlock only when a fresh
//   read says the lock is off (nothing requires it, or nothing to unlock with).
//   A cold start and every long return put the cover up at once, whatever the
//   state, and the fresh read then locks or opens: nothing shows before it is
//   known that no lock applies.
//   Every return to the foreground reads the phone's capabilities again.
//
// No React Native: tests/shell runs it under Node with a fake prompt and AppState;
// src/platform/app-lock.ts binds expo-local-authentication and the registry.

/** Away longer than this, the app asks again on its return. */
export const APP_LOCK_AFTER_MS = 60_000;

/** What the phone can unlock with, as the app words it. */
export type AppLockMethod =
    /** iPhone: Face ID enrolled. */
    | 'face-id'
    /** iPhone: Touch ID enrolled. */
    | 'touch-id'
    /** Android: a fingerprint enrolled, and no other biometric. */
    | 'fingerprint'
    /** Android: face unlock enrolled, and no other biometric. */
    | 'face'
    /** Android: more than one biometric, or another kind (iris). */
    | 'biometrics'
    /** Only the phone's passcode (iOS) or screen lock (Android). */
    | 'passcode'
    /** Nothing: no biometrics enrolled and no passcode. */
    | 'none'
    /** The phone's answer couldn't be read (a native error): never taken as 'none', so the lock stays on. */
    | 'unknown';

/** expo-local-authentication's SecurityLevel and AuthenticationType, as numbers (no Expo here). */
const LEVEL_SECRET = 1;
const LEVEL_BIOMETRIC_WEAK = 2;
const TYPE_FINGERPRINT = 1;
const TYPE_FACE = 2;

/**
 * The method from expo-local-authentication's answers: `level` is getEnrolledLevelAsync's
 * (0 none, 1 passcode only, 2 weak biometrics, 3 strong), `types` supportedAuthenticationTypesAsync's
 * (1 fingerprint, 2 face, 3 iris), which name the hardware, not what is enrolled.
 */
export function appLockMethod(os: 'ios' | 'android', level: number, types: readonly number[]): AppLockMethod {
    if (level >= LEVEL_BIOMETRIC_WEAK) {
        const face = types.includes(TYPE_FACE);
        const finger = types.includes(TYPE_FINGERPRINT);
        if (os === 'ios') {
            return face ? 'face-id' : finger ? 'touch-id' : 'passcode';
        }
        if (types.length === 1 && finger) {
            return 'fingerprint';
        }
        if (types.length === 1 && face) {
            return 'face';
        }
        return 'biometrics';
    }
    return level >= LEVEL_SECRET ? 'passcode' : 'none';
}

/** How a prompt ended. */
export type AppLockOutcome =
    /** The person proved it is them. */
    | 'unlocked'
    /** They, the system or the app canceled the prompt. */
    | 'canceled'
    /** It didn't recognize them, they were locked out, or it failed. */
    | 'failed'
    /** The phone has nothing to unlock with (any more). */
    | 'unavailable';

/** expo-local-authentication's result as the outcome: its error codes, by what the screen does next. */
export function appLockOutcome(result: { readonly success: boolean; readonly error?: string }): AppLockOutcome {
    if (result.success) {
        return 'unlocked';
    }
    switch (result.error) {
        case 'not_enrolled':
        case 'passcode_not_set':
        case 'not_available':
            return 'unavailable';
        case 'user_cancel':
        case 'system_cancel':
        case 'app_cancel':
        case 'user_fallback':
            return 'canceled';
        default:
            return 'failed';
    }
}

/** The phone's prompt, as src/platform/local-authentication.ts binds it. */
export interface AppLockAuth {
    /** What the phone can unlock with now ('unknown' is the lock's own, for a read that rejected). */
    method(): Promise<AppLockMethod>;
    /** Shows the system's prompt with `prompt` as its title; the passcode is allowed. Never rejects. */
    authenticate(prompt: string): Promise<AppLockOutcome>;
}

/** Where the lock's settings are kept: the registry (migration 13). */
export interface AppLockStore {
    appLockRequired(): Promise<readonly Pick<WorkspaceRow, 'id' | 'origin' | 'name'>[]>;
    appLockChoice(): Promise<boolean>;
    setAppLockChoice(on: boolean): Promise<void>;
}

/** A workspace that requires the lock: its id and the name the app shows for it. */
export interface AppLockWorkspace {
    readonly id: string;
    readonly name: string;
}

/** The lock's settings as last read, for Settings' row. */
export interface AppLockSettings {
    /** The workspaces on the phone whose policy requires the lock, in the drawer's order. */
    readonly required: readonly AppLockWorkspace[];
    /** The person's own choice for the phone. */
    readonly chosen: boolean;
    readonly method: AppLockMethod;
}

export type AppLockState =
    /** Nothing covers the app. */
    | { readonly kind: 'open' }
    /** In the background with the lock on: the cover alone, for the app switcher's picture. */
    | { readonly kind: 'covered' }
    /**
     * The lock screen. `episode` counts the times it locked, so the screen asks once each time;
     * `asking` while the system's prompt is up; `failed` after a cancel or a failure.
     */
    | { readonly kind: 'locked'; readonly episode: number; readonly asking: boolean; readonly failed: boolean }
    /** The policy requires the lock and the phone has nothing to unlock with. */
    | { readonly kind: 'unmet'; readonly workspaces: readonly AppLockWorkspace[] };

/** Whether the lock is on with these settings: required by a workspace, or chosen with a way to unlock. */
export function appLockOn(lock: AppLockSettings): boolean {
    return lock.required.length > 0 || (lock.chosen && lock.method !== 'none');
}

/** Whether a required lock can't be met on this phone. */
export function appLockUnmet(lock: AppLockSettings): boolean {
    return lock.required.length > 0 && lock.method === 'none';
}

/** Whether the app may show a prompt in `state`: active, or not known yet at launch; never over a system prompt. */
const canAsk = (state: string) => state === 'active' || state === 'unknown';

export interface AppLockDeps {
    readonly auth: AppLockAuth;
    readonly appState: Pick<AppStateSource, 'current' | 'subscribe'>;
    readonly now?: () => number;
    readonly onError?: (error: unknown) => void;
}

export interface AppLock {
    /** What covers the app now. */
    get(): AppLockState;
    /** The settings as last read: NO_APP_LOCK until `start`. */
    settings(): AppLockSettings;
    /** Calls `listener` when either changes. Returns the unsubscribe. */
    subscribe(listener: () => void): () => void;
    /** The cold start: reads the settings from `store`, locks when the lock is on, and follows AppState. */
    start(store: AppLockStore): Promise<void>;
    /**
     * Reads the settings again (a workspace's policy changed, one was added or removed): a lock
     * that has just become possible, or unneeded, opens the unmet cover; nothing else locks now.
     */
    refresh(): Promise<void>;
    /**
     * The lock screen appeared: it asks once per lock, when the app is active. `prompt` is the
     * system prompt's title, in the app's language (APP_LOCK_COPY.prompt, said by the screen).
     */
    appeared(prompt: string): void;
    /** The Unlock button: asks again. */
    unlock(prompt: string): Promise<void>;
    /**
     * Settings' switch. Turning it on asks first and keeps the choice only once the person
     * unlocked; off is kept at once. Resolves whether the choice was kept.
     */
    setChoice(on: boolean, prompt: string): Promise<boolean>;
    /** Stops following AppState. */
    stop(): void;
}

/** The settings before launch read them: off. */
export const NO_APP_LOCK: AppLockSettings = { required: [], chosen: false, method: 'none' };

export function createAppLock(deps: AppLockDeps): AppLock {
    const now = deps.now ?? Date.now;
    const onError = deps.onError ?? (() => {});
    let state: AppLockState = { kind: 'open' };
    let lock: AppLockSettings = NO_APP_LOCK;
    let store: AppLockStore | null = null;
    let backgroundedAt: number | null = null;
    let episode = 0;
    let askedThisEpisode = false;
    /** The screen appeared while the app wasn't active: ask with this prompt once it is. */
    let askWhenActive: string | null = null;
    let asking = false;
    /**
     * A cold start or a long return asked for the lock: the reads queued before it can't decide it,
     * only one queued after (`relockAfter` is the last read queued then). Null when none is due.
     */
    let relockAfter: number | null = null;
    /** Reads run one after another, so each holds settings no older than the one before. */
    let reads: Promise<void> = Promise.resolve();
    let queued = 0;
    let unsubscribe: (() => void) | null = null;
    const listeners = new Set<() => void>();

    const emit = () => {
        for (const listener of [...listeners]) {
            listener();
        }
    };
    const set = (next: AppLockState) => {
        state = next;
        emit();
    };
    const lockNow = () => {
        if (state.kind === 'locked' && asking) {
            return;
        }
        episode += 1;
        askedThisEpisode = false;
        askWhenActive = null;
        set({ kind: 'locked', episode, asking: false, failed: false });
    };

    /** Reads the settings, after any read still running. A failed capability read is 'unknown', never 'none'. */
    const read = (): Promise<number> => {
        const mine = ++queued;
        const next = reads.then(async () => {
            if (store === null) {
                return;
            }
            const kept = store;
            const [rows, chosen, method] = await Promise.all([
                kept.appLockRequired(),
                kept.appLockChoice(),
                deps.auth.method().catch((error: unknown): AppLockMethod => {
                    onError(error);
                    return 'unknown';
                }),
            ]);
            lock = { required: rows.map((row) => ({ id: row.id, name: workspaceTitle(row) })), chosen, method };
            emit();
        });
        reads = next.catch(() => {});
        return next.then(() => mine);
    };
    const relockNow = () => {
        relockAfter = queued;
    };

    /**
     * Settles the state after a read. It never opens a lock (only an unlock does) and never takes the
     * background cover away (only a return does); it locks when a relock is due, and turns the unmet
     * cover into the lock, or away, once the phone or the policy changed.
     */
    const decide = (read: number) => {
        const due = relockAfter !== null && read > relockAfter;
        if (appLockUnmet(lock)) {
            if (!(state.kind === 'locked' && asking)) {
                if (due) {
                    relockAfter = null;
                }
                set({ kind: 'unmet', workspaces: lock.required });
            }
            return;
        }
        const on = appLockOn(lock);
        if (due) {
            relockAfter = null;
            if (on) {
                lockNow();
            } else if (state.kind === 'covered' && !inBackground()) {
                // A long return with the lock off now.
                set({ kind: 'open' });
            }
        }
        if (state.kind === 'unmet') {
            // Met now (a passcode set) or no longer required (the workspace removed).
            if (on) {
                lockNow();
            } else {
                set({ kind: 'open' });
            }
        }
    };

    const inBackground = () => deps.appState.current() === 'background';

    const readThenDecide = () => read().then(decide).catch(onError);

    const ask = async (prompt: string) => {
        if (state.kind !== 'locked' || asking) {
            return;
        }
        const mine = state.episode;
        asking = true;
        set({ kind: 'locked', episode: mine, asking: true, failed: false });
        const outcome = await deps.auth.authenticate(prompt).catch((error: unknown) => {
            onError(error);
            return 'failed' as const;
        });
        asking = false;
        if (state.kind !== 'locked' || state.episode !== mine) {
            return;
        }
        if (outcome === 'unlocked') {
            // Android's passcode screen is a trip to the background: it doesn't count.
            backgroundedAt = null;
            relockAfter = null;
            set({ kind: 'open' });
            return;
        }
        if (outcome === 'unavailable' || lock.method === 'unknown') {
            // The phone may have changed, or its capabilities couldn't be read: read them again.
            await read().catch(onError);
            if (outcome === 'unavailable') {
                if (appLockUnmet(lock)) {
                    set({ kind: 'unmet', workspaces: lock.required });
                    return;
                }
                if (!appLockOn(lock)) {
                    // Nothing requires it, and the phone has nothing to unlock with.
                    set({ kind: 'open' });
                    return;
                }
            }
        }
        set({ kind: 'locked', episode: mine, asking: false, failed: true });
    };

    const follow = (appState: string) => {
        if (appState === 'background') {
            backgroundedAt ??= now();
            if (state.kind === 'open' && appLockOn(lock)) {
                set({ kind: 'covered' });
            }
            return;
        }
        if (backgroundedAt !== null) {
            const away = now() - backgroundedAt;
            backgroundedAt = null;
            // A clock set back counts as a long trip.
            if (away < 0 || away > APP_LOCK_AFTER_MS) {
                relockNow();
                // At once, whatever the state was: the lock may have come on while away (a policy
                // answer, a passcode set for the person's choice). The fresh read locks or opens it.
                if (state.kind === 'open') {
                    set({ kind: 'covered' });
                }
            } else if (state.kind === 'covered' && relockAfter === null) {
                // A short trip (a picker, a share sheet): the cover goes, with no prompt. Not while an
                // earlier long trip's relock waits on its read: the cover stays until that read decides.
                set({ kind: 'open' });
            }
            // Every return reads the phone again (a passcode or Face ID set up meanwhile), keeping the
            // cover and any lock due.
            void readThenDecide();
        }
        if (appState === 'active' && askWhenActive !== null && state.kind === 'locked') {
            const prompt = askWhenActive;
            askWhenActive = null;
            void ask(prompt);
        }
    };

    return {
        get: () => state,
        settings: () => lock,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        start: async (next) => {
            store = next;
            unsubscribe ??= deps.appState.subscribe(follow);
            relockNow();
            // Covered until the first read says whether a lock applies.
            if (state.kind === 'open') {
                set({ kind: 'covered' });
            }
            let settled: number;
            try {
                settled = await read();
            } catch (error) {
                // The registry couldn't be read, so the launch fails (device-store.ts) and no workspace
                // opens: its failure screen, with Try again, must not be hidden. Try again starts here again.
                if (state.kind === 'covered') {
                    set({ kind: 'open' });
                }
                throw error;
            }
            decide(settled);
        },
        refresh: () => readThenDecide(),
        appeared: (prompt) => {
            if (state.kind !== 'locked' || askedThisEpisode) {
                return;
            }
            askedThisEpisode = true;
            if (canAsk(deps.appState.current())) {
                void ask(prompt);
            } else {
                askWhenActive = prompt;
            }
        },
        unlock: (prompt) => ask(prompt),
        setChoice: async (on, prompt) => {
            if (store === null) {
                return false;
            }
            const kept = store;
            if (on) {
                if (lock.method === 'none') {
                    return false;
                }
                const outcome = await deps.auth.authenticate(prompt).catch((error: unknown) => {
                    onError(error);
                    return 'failed' as const;
                });
                if (outcome !== 'unlocked') {
                    if (outcome === 'unavailable' || lock.method === 'unknown') {
                        await read().catch(onError);
                    }
                    return false;
                }
            }
            await kept.setAppLockChoice(on);
            await read();
            return true;
        },
        stop: () => {
            unsubscribe?.();
            unsubscribe = null;
        },
    };
}

/** Where a workspace's policy is kept (the registry). */
export interface AppLockPolicyStore {
    /** The row as kept now; its `appLock` is 1, 0, or null (not known). */
    get(id: string): Promise<{ readonly appLock?: number | null } | null>;
    setAppLockRequired(id: string, required: boolean): Promise<void>;
}

export interface AppLockPolicy {
    /**
     * Keeps a workspace's policy as a network answer says it. Each workspace's updates run one at a
     * time, in order, each compared with the value kept (not the lock's settings, which a read may
     * not have caught up with); a change is written, then the lock reads again.
     */
    keep(id: string, required: boolean): Promise<void>;
}

/** Keeps the policy that `/api/state` answers say, in order per workspace (platform/app-lock.ts). */
export function createAppLockPolicy(store: AppLockPolicyStore, refresh: () => Promise<void>): AppLockPolicy {
    const queues = new Map<string, Promise<void>>();
    return {
        keep: (id, required) => {
            const next = (queues.get(id) ?? Promise.resolve()).then(async () => {
                const row = await store.get(id);
                if (row === null) {
                    return;
                }
                const kept = row.appLock == null ? null : row.appLock !== 0;
                // /api/state answers every few seconds: write only a change.
                if (kept === required) {
                    return;
                }
                await store.setAppLockRequired(id, required);
                await refresh();
            });
            const settled = next.catch(() => {});
            queues.set(id, settled);
            void settled.then(() => {
                if (queues.get(id) === settled) {
                    queues.delete(id);
                }
            });
            return next;
        },
    };
}

// ---------------------------------------------------------------------------
// The words: the lock screen's (`app.shell`) and Settings' row (`app.settings`).

/** The lock screen's words. */
export const APP_LOCK_COPY = {
    /** The system prompt's title. */
    prompt: shell('app-lock.prompt'),
    title: shell('app-lock.title'),
    unlock: shell('app-lock.unlock'),
    failed: shell('app-lock.failed'),
} as const;

/** What the cover says when the policy requires the lock and the phone has nothing to unlock with. */
export function unmetCopy(os: 'ios' | 'android', workspaces: readonly AppLockWorkspace[]) {
    const names = workspaces.map((workspace) => workspace.name);
    return {
        title: shell('app-lock.unmet.title'),
        body: shell(os === 'ios' ? 'app-lock.unmet.body-ios' : 'app-lock.unmet.body-android', {
            names,
            count: names.length,
        }),
        check: shell('app-lock.unmet.check'),
    } as const;
}

/** Settings' app lock row: its title for the phone's method, its state and the note under it. */
export interface AppLockRow {
    readonly title: Words;
    readonly on: boolean;
    /** Required by a workspace (on, can't be turned off), or nothing to unlock with. */
    readonly disabled: boolean;
    readonly note: Words;
}

export const APP_LOCK_SECTION = settings('app-lock.title');

const ROW_TITLES: Readonly<Record<AppLockMethod, string>> = {
    'face-id': 'app-lock.row.face-id',
    'touch-id': 'app-lock.row.touch-id',
    fingerprint: 'app-lock.row.fingerprint',
    face: 'app-lock.row.face',
    biometrics: 'app-lock.row.biometrics',
    passcode: 'app-lock.row.passcode',
    none: 'app-lock.row.passcode',
    unknown: 'app-lock.row.unknown',
};

export function appLockRow(lock: AppLockSettings, os: 'ios' | 'android'): AppLockRow {
    const title = settings(
        lock.method === 'passcode' && os === 'android' ? 'app-lock.row.screen-lock' : ROW_TITLES[lock.method],
    );
    if (lock.required.length > 0) {
        const names = lock.required.map((workspace) => workspace.name);
        return { title, on: true, disabled: true, note: settings('app-lock.required', { names, count: names.length }) };
    }
    if (lock.method === 'none') {
        return {
            title,
            on: false,
            disabled: true,
            note: settings(os === 'ios' ? 'app-lock.unavailable-ios' : 'app-lock.unavailable-android'),
        };
    }
    if (lock.method === 'unknown') {
        // Couldn't be read: nothing to change until a return to the foreground reads it again.
        return { title, on: lock.chosen, disabled: true, note: settings('app-lock.unreadable') };
    }
    return { title, on: lock.chosen, disabled: false, note: settings('app-lock.note') };
}

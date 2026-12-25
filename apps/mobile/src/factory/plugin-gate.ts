import type { CommitGuard } from '../data';
import { AbortedError } from '../net/errors';
import {
    checkFactoryPlugin,
    type OpenPluginSession,
    type PluginCheck,
    type PluginCheckDeps,
} from '../net/factory/plugin';

// The factory app's check of a workspace, run once a sign-in is staged and before anything commits
// (data/sign-in-flow.ts `setCommitGuard`): the workspace must have the Factory plugin, and this person must be
// able to use it (net/factory/plugin.ts). While it asks,
// `status` says so (the plugin-check screen); when the answer is no, `status` holds why, the staged session is
// signed out by the sign-in itself, and nothing is kept on the phone. No React Native here, so it runs under Node.

export type PluginStatus =
    | { readonly kind: 'idle' }
    /** Asking: the workspace's name, for "Checking Ingenio for Factory". */
    | { readonly kind: 'checking'; readonly workspace: string }
    /** The stop, and why: no Factory open to this person, not a member, no members yet, or a plugin too old. */
    | { readonly kind: 'stopped'; readonly workspace: string; readonly reason: StopReason };

/** Why the check stopped the sign-in: the check's answers that turn the workspace away. */
export type StopReason = Exclude<PluginCheck, 'found' | 'failed'>;

const IDLE: PluginStatus = { kind: 'idle' };

/** The status, and how many times Switch workspace has cleared a stop (the sign-in screens start over by it). */
export interface PluginState {
    readonly status: PluginStatus;
    readonly resets: number;
}

/** A value others can read and hear changes of, in useSyncExternalStore's shape. */
export function createPluginState(): {
    get(): PluginState;
    subscribe(listener: () => void): () => void;
    set(status: PluginStatus): void;
    reset(): void;
} {
    let current: PluginState = { status: IDLE, resets: 0 };
    const listeners = new Set<() => void>();
    const change = (next: PluginState) => {
        current = next;
        for (const listener of [...listeners]) {
            listener();
        }
    };
    return {
        get: () => current,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        set: (status) => change({ ...current, status }),
        reset: () => change({ status: IDLE, resets: current.resets + 1 }),
    };
}

export const pluginState = createPluginState();

/** The stop screen's Switch workspace: forget the stop, and start Add a workspace over. */
export const clearPluginStop = () => pluginState.reset();

/**
 * The commit guard, with the way to open the plugin (`open`, natively: plugin-open.ts). `found` lets the sign-in go on; every other
 * answer but `failed` stops it, with the status set before
 * the refusal returns (the root shows the stop screen at once); `failed` refuses as `unreachable`, so the sign-in
 * screen says "couldn't be reached" with Try again: a stall never says the plugin is missing.
 */
export function pluginGuard(
    open: OpenPluginSession,
    check: typeof checkFactoryPlugin = checkFactoryPlugin,
): CommitGuard {
    // Each check owns the status only while it is the newest: one that a newer check replaced, or whose person went
    // back, publishes nothing.
    let newest = 0;
    return async (staged, signal) => {
        const mine = ++newest;
        const publish = (status: PluginStatus) => {
            if (mine === newest && signal?.aborted !== true) {
                pluginState.set(status);
            }
        };
        const settle = () => {
            if (mine === newest) {
                pluginState.set(IDLE);
            }
        };
        publish({ kind: 'checking', workspace: staged.workspaceName });
        let found: PluginCheck;
        try {
            found = await check({ request: staged.request, origin: staged.origin, open }, signal);
        } catch (error) {
            settle();
            throw error;
        }
        // The person went back after the answer came and before this resumed: nothing is published, nothing goes on.
        if (signal?.aborted === true) {
            settle();
            throw new AbortedError(staged.origin, signal.reason);
        }
        if (mine !== newest) {
            // A newer check runs: this one says nothing on screen, and this sign-in goes no further.
            return { kind: 'unreachable', status: null, code: null };
        }
        if (found === 'found' || found === 'failed') {
            settle();
            return found === 'found' ? null : { kind: 'unreachable', status: null, code: null };
        }
        publish({ kind: 'stopped', workspace: staged.workspaceName, reason: found });
        // Nobody is signed in: the sign-in signed the session out.
        return { kind: 'not-signed-in', status: null, code: null };
    };
}

/**
 * The same check for a workspace already on the phone, as its screens open (workspace-screens.tsx): one an
 * earlier build added (5806 and 5832 kept a Socio workspace their flag then left unread), or one this build did
 * whose plugin changed since. Its screens show at once, with no checking cover; a stop reason publishes the stop
 * screen over them, whose Switch workspace opens Add a workspace. `failed` publishes nothing: the screens say
 * themselves that the plugin can't be reached. A session the workspace ended answers the launch 401, which the
 * scope's authedFetch turns into the lock screen. Resolves with the check's answer, or null once `signal` aborts.
 */
export async function admitWorkspace(
    deps: PluginCheckDeps & { readonly workspace: string },
    signal: AbortSignal,
    check: typeof checkFactoryPlugin = checkFactoryPlugin,
): Promise<PluginCheck | null> {
    let found: PluginCheck;
    try {
        found = await check({ request: deps.request, origin: deps.origin, open: deps.open }, signal);
    } catch (error) {
        if (error instanceof AbortedError) {
            return null;
        }
        throw error;
    }
    if (signal.aborted) {
        return null;
    }
    if (found !== 'found' && found !== 'failed') {
        pluginState.set({ kind: 'stopped', workspace: deps.workspace, reason: found });
    }
    return found;
}

/** The stop screen's words for each reason (board frame O6), for `workspace`. */
export function stopCopy(reason: StopReason, workspace: string): { readonly title: string; readonly body: string } {
    switch (reason) {
        case 'missing':
            return {
                title: `${workspace} doesn’t have Factory`,
                body: 'This workspace hasn’t added the Factory plugin, or your account can’t open it. A workspace admin can add it in Socio, under Settings › Plugins.',
            };
        case 'not-member':
            return {
                title: `You’re not in ${workspace}’s Factory yet`,
                body: 'Open Factory in Socio on a computer and ask to join. A member approves it, then sign in here again.',
            };
        case 'not-set-up':
            return {
                title: `Factory isn’t set up in ${workspace} yet`,
                body: 'The plugin is added, but it has no members yet. The admin who set it up names the first one.',
            };
        case 'too-old':
            return {
                title: `${workspace}’s Factory needs an update`,
                body: 'This app needs a newer Factory plugin. A workspace admin can update it in Socio, under Settings › Plugins.',
            };
    }
}

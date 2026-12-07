import type { CommitGuard } from '../data';
import { checkFactoryPlugin, type PluginCheck } from '../net/factory/plugin';

// The factory app's check of a workspace, run once a sign-in is staged and before anything commits
// (data/sign-in-flow.ts `setCommitGuard`): the workspace must have the Factory plugin. While it asks,
// `status` says so (the plugin-check screen); when the answer is no, `status` holds why, the staged session is
// signed out by the sign-in itself, and nothing is kept on the phone. No React Native here, so it runs under Node.

export type PluginStatus =
    | { readonly kind: 'idle' }
    /** Asking: the workspace's name, for "Checking Ingenio for Factory". */
    | { readonly kind: 'checking'; readonly workspace: string }
    /** The stop: the workspace has no Factory, or this person may not use it. */
    | { readonly kind: 'stopped'; readonly why: 'missing' | 'forbidden'; readonly workspace: string };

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
 * The commit guard. `found` lets the sign-in go on; `missing` and `forbidden` stop it, with the status set before
 * the refusal returns (the root shows the stop screen at once); `failed` refuses as `unreachable`, so the sign-in
 * screen says "couldn't be reached" with Try again: a stall never says the plugin is missing.
 */
export function pluginGuard(check: typeof checkFactoryPlugin = checkFactoryPlugin): CommitGuard {
    return async (staged, signal) => {
        pluginState.set({ kind: 'checking', workspace: staged.workspaceName });
        const found: PluginCheck = await check(staged.request, signal).catch((error: unknown) => {
            pluginState.set(IDLE);
            throw error;
        });
        if (found === 'found') {
            pluginState.set(IDLE);
            return null;
        }
        if (found === 'failed') {
            pluginState.set(IDLE);
            return { kind: 'unreachable', status: null, code: null };
        }
        pluginState.set({ kind: 'stopped', why: found, workspace: staged.workspaceName });
        // Nobody is signed in: the sign-in signed the session out.
        return { kind: 'not-signed-in', status: null, code: null };
    };
}

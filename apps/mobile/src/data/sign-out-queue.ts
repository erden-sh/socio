// The phone's sign-outs, one at a time (bound in src/platform/sign-out.ts): every request for a
// workspace (the account sheet's Sign out, Remove from this device, Leave workspace, Sign out
// everywhere, the signing-out screen's Try again) joins one queue, and its promise settles once
// that workspace's sign-out has finished or failed. A request for a workspace already waiting or
// running joins that one, so nothing is skipped and nothing runs twice at once.
//
// The status is what src/app.tsx draws in place of the root stack: 'signing-out' while any runs,
// then, once the queue is empty, 'failed' while any workspace's sign-out failed and wasn't done
// since, else 'idle'. Failures are kept per workspace, in the order they failed: the screen shows
// the oldest, its Try again runs that one, and the next comes up until none is left. A marked wipe
// left behind is also finished by launch's `resumeWipes` on the next start.

export type SignOutStatus =
    | { readonly kind: 'idle' }
    | { readonly kind: 'signing-out'; readonly workspaceId: string }
    | { readonly kind: 'failed'; readonly workspaceId: string; readonly error: unknown };

export interface SignOutQueue {
    /** Queues workspace `id`'s sign-out, or joins it when it is waiting or running. Never rejects. */
    readonly signOut: (id: string) => Promise<void>;
}

/**
 * `run` signs workspace `id` out, rejecting when it didn't finish; `onStatus` hears each change.
 */
export function createSignOutQueue(
    run: (id: string) => Promise<void>,
    onStatus: (status: SignOutStatus) => void,
): SignOutQueue {
    const queued = new Map<string, Promise<void>>();
    let tail: Promise<void> = Promise.resolve();
    // Failed and not done since, by workspace, oldest first (a failure again keeps its place).
    const failures = new Map<string, unknown>();

    const turn = async (id: string) => {
        onStatus({ kind: 'signing-out', workspaceId: id });
        try {
            await run(id);
            failures.delete(id);
        } catch (error) {
            failures.set(id, error);
        } finally {
            queued.delete(id);
            if (queued.size === 0) {
                const oldest = failures.entries().next();
                onStatus(
                    oldest.done === true
                        ? { kind: 'idle' }
                        : { kind: 'failed', workspaceId: oldest.value[0], error: oldest.value[1] },
                );
            }
        }
    };

    return {
        signOut: (id) => {
            const joined = queued.get(id);
            if (joined !== undefined) {
                return joined;
            }
            const next = tail.then(() => turn(id));
            tail = next;
            queued.set(id, next);
            return next;
        },
    };
}

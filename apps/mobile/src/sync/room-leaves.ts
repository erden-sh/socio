import { CONVERSATIONS } from './shell';
import type { ConfirmedChange, SnapshotCache } from './snapshot-cache';

// The rooms the person left from this phone, the scope's `roomLeaves`:
// - **A generation per room**, bumped as the server takes a leave. A screen
//   notes it as it mounts and goes when it rises (a leave while it shows), so
//   a stale mark never closes a room opened again later; an admin change's
//   answer to a request sent before the leave stores nothing (room-actions.ts).
// - **Standing:** from the leave until an authoritative answer received after
//   it says the person is a member again (`member`): a view read begun after
//   the leave answering 200, a shell pull begun after it listing the room
//   (merge.ts holds the leave's delete against pulls begun before it), or an
//   accept from this phone. Joining again on another client counts the same.
// - **While standing, no confirmation writes the room's conversation row**
//   (`admits`, the snapshot cache's gate, checked as each confirmation
//   applies): a write's hand-off that captured the row before the leave (a read
//   mark's, a rename's answer) can't bring the room back. Deletes still apply.
// Memory only: a relaunch starts with none standing, and the next pull is the
// server's truth.
// No React Native: tests/sync runs it under Node.

export interface RoomLeaves {
    /** How many times the person left the room from this phone (0: never). */
    generation(roomId: string): number;
    /** Whether a leave stands: no authoritative answer since says they are a member. */
    standing(roomId: string): boolean;
    /** The server took a leave. */
    leave(roomId: string): void;
    /** An answer received after the leave says the person is a member: the leave no longer stands. */
    member(roomId: string): void;
    /** Whether the snapshot cache may apply a confirmation now: never a conversation row of a room left. */
    admits(change: ConfirmedChange): boolean;
    /** Calls `listener` after each leave and each `member` that ended one. Returns the unsubscribe. */
    subscribe(listener: () => void): () => void;
}

export function createRoomLeaves(): RoomLeaves {
    const generations = new Map<string, number>();
    const standing = new Set<string>();
    const listeners = new Set<() => void>();
    const tell = () => {
        for (const listener of [...listeners]) {
            listener();
        }
    };
    return {
        generation: (roomId) => generations.get(roomId) ?? 0,
        standing: (roomId) => standing.has(roomId),
        leave(roomId) {
            generations.set(roomId, (generations.get(roomId) ?? 0) + 1);
            standing.add(roomId);
            tell();
        },
        member(roomId) {
            if (standing.delete(roomId)) {
                tell();
            }
        },
        admits: (change) => 'deleted' in change || change.collection !== CONVERSATIONS || !standing.has(change.key),
        subscribe(listener) {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
    };
}

/**
 * Ends a leave as a pull lists the room again: that pull began after the leave
 * (merge.ts holds the leave's confirmed delete against the ones before), so the
 * person is a member again, joined on another client. Returns the unsubscribe.
 */
export function followMembership(leaves: Pick<RoomLeaves, 'member'>, cache: Pick<SnapshotCache, 'subscribe'>) {
    return cache.subscribe((change) => {
        if (change.confirmed) {
            return;
        }
        for (const { collection, key } of change.upserts) {
            if (collection === CONVERSATIONS) {
                leaves.member(key);
            }
        }
    });
}

// Whether the app lock covers the app (src/shell/app-lock.ts, bound in
// platform/app-lock.ts), as a small store that code outside the React tree reads
// too: the one announcement wrapper (ui/announce.ts), which says nothing while
// covered, and push's "chat on screen" (platform/push-taps.ts), since a chat
// behind the cover isn't on screen. No React Native: tests read it under Node.

export interface CoverState {
    /** Whether the lock covers the app now (locked, the background cover, the unmet cover). */
    covered(): boolean;
    set(covered: boolean): void;
    subscribe(listener: () => void): () => void;
}

export function createCoverState(): CoverState {
    let covered = false;
    const listeners = new Set<() => void>();
    return {
        covered: () => covered,
        set: (next) => {
            if (next === covered) {
                return;
            }
            covered = next;
            for (const listener of [...listeners]) {
                listener();
            }
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}

/** The app's: platform/app-lock.ts keeps it in step with the lock. */
export const appCover: CoverState = createCoverState();

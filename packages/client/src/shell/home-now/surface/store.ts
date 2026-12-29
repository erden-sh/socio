import { HOME_LAYOUT_VERSION, type HomeLayout, type StoredHomeLayout } from '@socio/shared/home/layout';
import { droppedBy, rebaseHome, type HomeChange } from '@socio/shared/home/rebase';

/** How often one change is replayed on a Home that keeps changing under it. */
const ATTEMPTS = 4;

export interface LayoutServer {
    /** Saves over the revision named; rejects with `code` when refused. */
    save: (expectedRevision: number, layout: HomeLayout | null) => Promise<StoredHomeLayout>;
    read: () => Promise<StoredHomeLayout | undefined>;
    /** Every change has been saved. */
    settled: () => void;
    /** Changes with every sign-out and change of person. */
    epoch?: () => number;
}

/** `newer`: saved by a later Socio, so never written here. `failed`: kept, to be tried again. */
export type SaveState = 'saved' | 'saving' | 'failed' | 'newer';

const codeOf = (error: unknown) => (error as { code?: string } | undefined)?.code;
const isNewer = (stored: StoredHomeLayout | undefined) =>
    ((stored?.layout?.version as number | undefined) ?? 0) > HOME_LAYOUT_VERSION;

/**
 * The person's layout as this page knows it: what the server has, and the
 * changes not yet saved. Changes are saved one at a time, each replayed on
 * the newest stored document, so another tab's work and this gesture both
 * stay.
 */
export class LayoutStore {
    private server: StoredHomeLayout;
    private pending: HomeChange[] = [];
    /** Who was signed in when the waiting changes were made (`shell/owner.ts`). */
    private epoch: number | undefined;
    private running = false;
    state: SaveState;
    /** The last change added a block the Home, changed elsewhere, had no room for. */
    dropped = false;

    constructor(
        stored: StoredHomeLayout | undefined,
        private readonly io: LayoutServer,
        private readonly changed: () => void,
    ) {
        this.server = stored ?? { revision: 0, layout: null };
        this.state = isNewer(stored) ? 'newer' : 'saved';
    }

    /** The document with everything done here; null: the default. */
    get layout(): HomeLayout | null {
        if (isNewer(this.server)) {
            return null;
        }
        return this.pending.reduce((latest, change) => rebaseHome(change, latest), this.server.layout);
    }

    /** A newer copy read elsewhere (the workspace poll). */
    adopt(stored: StoredHomeLayout | undefined) {
        if (stored && this.take(stored)) {
            this.settleNewer();
            this.changed();
        }
    }

    /** Keeps the newest revision seen: an answer that arrives late never replaces a later one. */
    private take(stored: StoredHomeLayout): boolean {
        if (stored.revision <= this.server.revision) {
            return false;
        }
        this.server = stored;
        return true;
    }

    /** Another person, or nobody, since these changes were made: none of them is sent. */
    private signedOver(): boolean {
        if (this.epoch === this.io.epoch?.()) {
            return false;
        }
        this.pending = [];
        this.state = 'saved';
        return true;
    }

    /** A Home from a later version is only read: nothing is left to save over it. */
    private settleNewer(): boolean {
        if (!isNewer(this.server)) {
            return false;
        }
        this.pending = [];
        this.state = 'newer';
        return true;
    }

    commit(change: HomeChange) {
        if (this.state === 'newer') {
            return;
        }
        this.dropped = false;
        if (this.epoch !== this.io.epoch?.()) {
            this.pending = [];
            this.epoch = this.io.epoch?.();
        }
        this.pending.push(change);
        this.changed();
        void this.flush();
    }

    async flush() {
        if (this.running || this.state === 'newer') {
            return;
        }
        this.running = true;
        this.state = 'saving';
        this.changed();
        let attempts = 0;
        // Read again after every wait: a newer copy may have arrived meanwhile.
        while (this.pending.length && !this.settleNewer() && !this.signedOver()) {
            const change = this.pending[0]!;
            try {
                const next = rebaseHome(change, this.server.layout);
                this.take(await this.io.save(this.server.revision, next));
                // Saved, whatever has been read since.
                this.pending = this.pending.filter((one) => one !== change);
                this.dropped ||= droppedBy(change, next).length > 0;
                attempts = 0;
            } catch (error) {
                if (this.settleNewer() || this.signedOver()) {
                    break;
                }
                attempts += 1;
                const code = codeOf(error);
                // Refused as it is: it can never be saved, and must not hold up what follows.
                if (code === 'workspace.home_layout_invalid') {
                    this.pending = this.pending.filter((one) => one !== change);
                    this.dropped = true;
                    attempts = 0;
                    continue;
                }
                if (code === 'workspace.home_layout_newer') {
                    this.pending = [];
                    this.state = 'newer';
                    break;
                }
                if (code === 'workspace.home_layout_conflict' && attempts < ATTEMPTS) {
                    const latest = await this.io.read().catch(() => undefined);
                    // A later version's Home may have been adopted while this was read.
                    if (this.settleNewer() || this.signedOver()) {
                        break;
                    }
                    if (latest) {
                        this.take(latest);
                        continue;
                    }
                }
                this.state = 'failed';
                break;
            }
        }
        this.running = false;
        if (this.state === 'saving') {
            this.state = 'saved';
            this.io.settled();
        }
        this.changed();
    }
}

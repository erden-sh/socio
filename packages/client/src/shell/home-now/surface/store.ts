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
        if (stored && stored.revision > this.server.revision) {
            this.server = stored;
            if (isNewer(stored)) {
                this.pending = [];
                this.state = 'newer';
            }
            this.changed();
        }
    }

    commit(change: HomeChange) {
        if (this.state === 'newer') {
            return;
        }
        this.dropped = false;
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
        while (this.pending.length) {
            try {
                const change = this.pending[0]!;
                const next = rebaseHome(change, this.server.layout);
                this.server = await this.io.save(this.server.revision, next);
                this.dropped ||= droppedBy(change, next).length > 0;
                this.pending.shift();
                attempts = 0;
            } catch (error) {
                attempts += 1;
                const code = codeOf(error);
                if (code === 'workspace.home_layout_newer') {
                    this.pending = [];
                    this.state = 'newer';
                    break;
                }
                if (code === 'workspace.home_layout_conflict' && attempts < ATTEMPTS) {
                    const latest = await this.io.read().catch(() => undefined);
                    if (latest) {
                        this.server = latest;
                        if (!isNewer(latest)) {
                            continue;
                        }
                        this.pending = [];
                        this.state = 'newer';
                        break;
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

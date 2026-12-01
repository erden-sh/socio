import {
    AUTOSAVE_DEBOUNCE_MS,
    pageDraftError,
    pageDraftOf as fields,
    sameDraft as equal,
    type PageDraft,
} from '@socio/shared/pages/page-draft';
import type { Page } from '@socio/shared/pages/page-library';

export type { PageDraft };
/**
 * Why the last save didn't go, in the page view's words (pages:
 * document.save-errors): the page changed elsewhere, a newer revision came
 * back, the save timed out, it failed with no reason given, or the draft
 * isn't one the server takes.
 */
export type SaveProblem = 'conflict' | 'newer' | 'timeout' | 'failed' | 'invalid';
export type SaveState = {
    page?: Page;
    draft?: PageDraft;
    remote?: Page;
    status: 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';
    /** The error a save failed with, when it gives a reason; the view words it (useErrorText). */
    error?: unknown;
    /** Or one of ours (`SaveProblem`), which the view words. */
    problem?: SaveProblem;
};
/** A save that took too long: the view says so in its words. */
class SaveTimeout extends Error {}
export type SavePage = (
    id: string,
    patch: PageDraft & { expectedRevision: number },
    signal: AbortSignal,
) => Promise<Page>;
export class PageAutosave {
    private state: SaveState = { status: 'saved' };
    private listeners = new Set<() => void>();
    private timer?: ReturnType<typeof setTimeout>;
    private controller?: AbortController;
    private pending?: Promise<boolean>;
    private generation = 0;
    constructor(private save: SavePage) {}
    getSnapshot = () => this.state;
    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };
    private publish(patch: Partial<SaveState>) {
        this.state = { ...this.state, ...patch };
        for (const listener of this.listeners) {
            listener();
        }
    }
    private get changed() {
        return !!(this.state.page && this.state.draft && !equal(fields(this.state.page), this.state.draft));
    }
    get dirty() {
        return !!this.pending || this.changed || ['error', 'conflict'].includes(this.state.status);
    }
    receive(page: Page) {
        if (this.state.page?.id !== page.id) {
            this.generation++;
            clearTimeout(this.timer);
            this.controller?.abort();
            this.pending = undefined;
            this.publish({
                page,
                draft: fields(page),
                remote: page,
                status: 'saved',
                error: undefined,
                problem: undefined,
            });
            return;
        }
        if (page.revision <= (this.state.remote?.revision ?? 0)) {
            return;
        }
        if (this.pending) {
            this.publish({ remote: page });
            return;
        }
        if (this.dirty) {
            clearTimeout(this.timer);
            this.publish({
                remote: page,
                status: 'conflict',
                error: undefined,
                problem: 'conflict',
            });
        } else {
            this.publish({
                page,
                remote: page,
                draft: fields(page),
                status: 'saved',
                error: undefined,
                problem: undefined,
            });
        }
    }
    edit(patch: Partial<PageDraft>) {
        if (!this.state.draft) {
            return;
        }
        this.publish({ draft: { ...this.state.draft, ...patch } });
        if (['error', 'conflict'].includes(this.state.status)) {
            return;
        }
        this.publish({
            status: this.pending ? 'saving' : this.changed ? 'dirty' : 'saved',
            error: undefined,
            problem: undefined,
        });
        this.schedule();
    }
    private schedule() {
        clearTimeout(this.timer);
        if (this.changed && !this.pending && !['error', 'conflict'].includes(this.state.status)) {
            this.timer = setTimeout(() => void this.flush(), AUTOSAVE_DEBOUNCE_MS);
        }
    }
    async flush(retry = false): Promise<boolean> {
        clearTimeout(this.timer);
        if (this.pending) {
            await this.pending;
            return this.changed ? this.flush(retry) : this.state.status === 'saved';
        }
        if (!this.state.page || !this.state.draft) {
            return false;
        }
        if (this.state.status === 'conflict' || (this.state.status === 'error' && !retry)) {
            return false;
        }
        if (!this.changed && this.state.status !== 'error') {
            this.publish({ status: 'saved', error: undefined, problem: undefined });
            return true;
        }
        const page = this.state.page,
            draft = { ...this.state.draft },
            generation = this.generation;
        if (pageDraftError(draft)) {
            this.publish({ status: 'error', error: undefined, problem: 'invalid' });
            return false;
        }
        this.controller = new AbortController();
        const controller = this.controller;
        this.publish({ status: 'saving', error: undefined, problem: undefined });
        const pending = (async () => {
            let deadline: ReturnType<typeof setTimeout> | undefined;
            try {
                const result = await Promise.race([
                    this.save(page.id, { ...draft, expectedRevision: page.revision }, controller.signal),
                    new Promise<never>((_, reject) => {
                        deadline = setTimeout(() => {
                            controller.abort();
                            reject(new SaveTimeout());
                        }, 10000);
                    }),
                ]);
                if (generation !== this.generation) {
                    return false;
                }
                const unchanged = equal(this.state.draft!, draft);
                const remote =
                    this.state.remote && this.state.remote.revision > result.revision ? this.state.remote : result;
                this.publish({
                    page: result,
                    remote,
                    draft: unchanged ? fields(result) : this.state.draft,
                });
                this.publish({
                    status: remote.revision > result.revision ? 'conflict' : this.changed ? 'dirty' : 'saved',
                    error: undefined,
                    problem: remote.revision > result.revision ? 'newer' : undefined,
                });
                return this.state.status !== 'conflict';
            } catch (error) {
                if (generation !== this.generation) {
                    return false;
                }
                const conflict = error && typeof error === 'object' && 'status' in error && error.status === 409;
                const reason = !conflict && !(error instanceof SaveTimeout) && error instanceof Error && error.message;
                this.publish({
                    status: conflict ? 'conflict' : 'error',
                    error: reason ? error : undefined,
                    problem: conflict
                        ? 'conflict'
                        : error instanceof SaveTimeout
                          ? 'timeout'
                          : reason
                            ? undefined
                            : 'failed',
                });
                return false;
            } finally {
                clearTimeout(deadline);
                if (generation === this.generation) {
                    this.pending = undefined;
                    this.publish({});
                    this.schedule();
                }
            }
        })();
        this.pending = pending;
        const success = await pending;
        if (success && generation === this.generation && this.changed) {
            return this.flush(retry);
        }
        return success;
    }
    useLatest() {
        const page = this.state.remote;
        if (!page) {
            return;
        }
        this.generation++;
        clearTimeout(this.timer);
        this.controller?.abort();
        this.pending = undefined;
        this.publish({
            page,
            draft: fields(page),
            remote: page,
            status: 'saved',
            error: undefined,
            problem: undefined,
        });
    }
    dispose() {
        this.generation++;
        clearTimeout(this.timer);
        this.controller?.abort();
        this.pending = undefined;
        this.listeners.clear();
    }
}

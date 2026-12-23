import { APPROVAL_TOPIC } from './inbox';

// Clearing an approval's notifications once it is settled, under Node. An
// approval's waiting push and its settled push share the tag `approval:<id>`;
// once the request is no longer pending (approved, denied, expired or gone),
// every delivered notification with that tag is cleared, so the tray never
// keeps a request nobody can act on. Bound in src/platform/push-taps.ts
// (src/platform/approval-notifications.ts lists and clears them natively).
//
// - **Its own workspace's scope.** Each notification names its workspace; it
//   is read through that workspace's open scope only, and skipped while
//   another (or none) is open: another workspace's id read through the open
//   scope would answer 404 and clear a request still waiting.
// - **Settled** is what the scope already holds (a decided row, a decision made
//   in the app, a 404 it heard), else a pass that reads asks the server
//   (`refresh`). A failed read (offline, a timeout), a failed list or a failed
//   clearing leaves the notification for the next pass. Nothing is kept
//   between passes: the delivered notifications are the record of the work,
//   which a restart keeps too.
// - **Every notification with the tag:** iOS shows no marker for the settled
//   push (its title is localized, and never read), so the waiting and the
//   settled push go together; Android keeps both under one key, the settled
//   replacing the waiting one (socio-push's PushNotifier.kt).
// - **One pass at a time.** A trigger while one runs queues one more after it
//   (it may be the push that just landed), never dropped; a queued pass reads
//   if any trigger it stands for asked to.
// - **Late answers:** a pass only ever clears, and a read that started before
//   a decision made in the app answers with that decision (approval-actions.ts),
//   so a pass that overlaps a decision never keeps or brings back its
//   notification; the decision's change queues a pass that clears it.

/** A delivered notification about an approval: its workspace and the request's id. */
export interface DeliveredApproval {
    readonly workspaceId: string;
    readonly approvalId: string;
}

/** The request's id in an approval's tag (`approval:<id>`), or null for any other tag. */
export function approvalIdOf(tag: string | null | undefined): string | null {
    if (typeof tag !== 'string' || !tag.startsWith(APPROVAL_TOPIC)) {
        return null;
    }
    const id = tag.slice(APPROVAL_TOPIC.length);
    return id === '' ? null : id;
}

/** The slice of a workspace's scope a pass reads requests through (the scope's `approvals`). */
export interface CleanupApprovals {
    /** The newest copy this device has, or undefined. */
    view(id: string): { readonly status: string } | undefined;
    /** Whether this scope's server last answered that the request isn't there. */
    gone(id: string): boolean;
    /** Reads it now: its view, null when it is gone, undefined when the read failed. */
    refresh(id: string): Promise<{ readonly status: string } | null | undefined>;
}

/** The open workspace's scope as a pass sees it. */
export interface CleanupScope {
    readonly workspaceId: string;
    readonly approvals: CleanupApprovals;
}

/** Whether the scope already knows the request is no longer pending (decided, expired or gone). */
export function knownSettled(approvals: Pick<CleanupApprovals, 'view' | 'gone'>, id: string): boolean {
    const view = approvals.view(id);
    return (view !== undefined && view.status !== 'pending') || approvals.gone(id);
}

export interface ApprovalCleanupDeps {
    /** The delivered approval notifications (any order, repeats allowed). */
    readonly list: () => Promise<readonly DeliveredApproval[]>;
    /** The open workspace's scope, or null. */
    readonly open: () => CleanupScope | null;
    /** Clears every delivered notification of that workspace's request. */
    readonly dismiss: (workspaceId: string, approvalId: string) => Promise<void>;
    readonly onError?: (error: unknown) => void;
}

export interface ApprovalCleanupRun {
    /**
     * Whether to ask the server about the requests the scope still holds as
     * waiting (true by default); false goes by what the scope holds, as after
     * a change the app made itself.
     */
    readonly read?: boolean;
}

export interface ApprovalCleanup {
    /**
     * A pass over the delivered notifications. One at a time: a call while one
     * runs queues one more, and the promise resolves once the queued one has
     * run too. Never rejects.
     */
    run(options?: ApprovalCleanupRun): Promise<void>;
}

/** Requests read at once in a pass. */
export const CLEANUP_CONCURRENCY = 4;

export function createApprovalCleanup(deps: ApprovalCleanupDeps): ApprovalCleanup {
    const { onError = () => {} } = deps;
    let running: Promise<void> | null = null;
    /** The pass queued behind the running one: whether it reads, or null for none. */
    let queued: boolean | null = null;

    const settle = async ({ workspaceId, approvalId }: DeliveredApproval, read: boolean) => {
        const scope = deps.open();
        if (scope === null || scope.workspaceId !== workspaceId) {
            return;
        }
        let settled = knownSettled(scope.approvals, approvalId);
        if (!settled && read) {
            const answer = await scope.approvals.refresh(approvalId).catch((error: unknown) => {
                onError(error);
                return undefined;
            });
            settled = answer === null || (answer !== undefined && answer.status !== 'pending');
        }
        if (settled) {
            await deps.dismiss(workspaceId, approvalId).catch(onError);
        }
    };

    const pass = async (read: boolean) => {
        const listed = await deps.list();
        const seen = new Set<string>();
        const queue = listed.filter(({ workspaceId, approvalId }) => {
            const key = `${workspaceId}\n${approvalId}`;
            if (seen.has(key)) {
                return false;
            }
            seen.add(key);
            return true;
        });
        const worker = async () => {
            for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
                await settle(item, read);
            }
        };
        await Promise.all(Array.from({ length: Math.min(CLEANUP_CONCURRENCY, queue.length) }, worker));
    };

    const loop = async (first: boolean) => {
        let next: boolean | null = first;
        while (next !== null) {
            await pass(next).catch(onError);
            next = queued;
            queued = null;
        }
        // Cleared in the same step as the last check, so a call after it starts a new loop.
        running = null;
    };

    return {
        run(options) {
            const read = options?.read ?? true;
            if (running !== null) {
                queued = (queued ?? false) || read;
                return running;
            }
            running = loop(read);
            return running;
        },
    };
}

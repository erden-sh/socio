import { useState } from 'react';

import { BrokerError, BrokerUnreachableError, type BrokerConnection } from '../net/factory/waiting';
import { type StartRequest, StartPendingError, startTask } from '../net/factory/work';

// Starting a task from the phone, for every form that does (New session's sheet, Android's Work form):
// one start at a time; a start that went through hands over at once, before the form clears or the
// list is read again (Sol r2 on #247: a sheet holding the form must not become dismissible between
// the answer and the hand-over); a failure keeps the draft and says why. A form that can wait for the task to show
// up (`pending`) hears a start still under way, or one whose answer didn't come back (it may have gone through), as
// pending rather than as a failure (socio-228: a new worktree can take longer than the plugin waits).

/** Whether a start's failure leaves it unknown whether it went through: still under way, or no answer came back. */
export function mayHaveStarted(error: unknown): boolean {
    return (
        error instanceof StartPendingError ||
        error instanceof BrokerUnreachableError ||
        (error instanceof BrokerError && error.temporary)
    );
}

export function useStart(
    connection: BrokerConnection,
    {
        started,
        done,
        pending,
    }: {
        /** The new task's id, as soon as the broker answers it. */
        readonly started?: (task: string) => void;
        /** Reads the list again, after a start, whether it went through or not. */
        readonly done: () => Promise<void>;
        /** The start may still go through (mayHaveStarted): the form looks for it rather than saying it failed. */
        readonly pending?: (request: StartRequest) => void;
    },
) {
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    /** Starts `request`; `clear` empties the form once it went through. */
    const start = async (request: StartRequest, clear: () => void) => {
        if (busy) {
            return;
        }
        setBusy(true);
        setProblem(null);
        const result = await startTask(connection, request).then(
            (task) => ({ task, failure: null, waits: false }),
            (error: unknown) => ({
                task: null,
                failure: error instanceof Error ? error.message : 'That did not go through.',
                waits: pending !== undefined && mayHaveStarted(error),
            }),
        );
        if (result.task !== null) {
            started?.(result.task);
        }
        if (result.waits) {
            pending?.(request);
        } else if (result.failure === null) {
            clear();
        } else {
            setProblem(result.failure);
        }
        setBusy(false);
        await done();
    };
    return { busy, problem, start };
}

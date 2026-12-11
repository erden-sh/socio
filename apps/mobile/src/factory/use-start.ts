import { useState } from 'react';

import type { BrokerConnection } from '../net/factory/waiting';
import { type StartRequest, startTask } from '../net/factory/work';

// Starting a task from the phone, for every form that does (New session's sheet, Android's Work form):
// one start at a time; a start that went through hands over at once, before the form clears or the
// list is read again (Sol r2 on #247: a sheet holding the form must not become dismissible between
// the answer and the hand-over); a failure keeps the draft and says why.

export function useStart(
    connection: BrokerConnection,
    {
        started,
        done,
    }: {
        /** The new task's id, as soon as the broker answers it. */
        readonly started?: (task: string) => void;
        /** Reads the list again, after a start, whether it went through or not. */
        readonly done: () => Promise<void>;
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
            (task) => ({ task, failure: null }),
            (error: unknown) => ({
                task: null,
                failure: error instanceof Error ? error.message : 'That did not go through.',
            }),
        );
        if (result.task !== null) {
            started?.(result.task);
        }
        if (result.failure === null) {
            clear();
        } else {
            setProblem(result.failure);
        }
        setBusy(false);
        await done();
    };
    return { busy, problem, start };
}

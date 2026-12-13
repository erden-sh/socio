import { describe, expect, it } from 'vitest';

import { createApprovalReconciler, type PresentedLike } from '../../src/push';

// Clearing a settled approval's notifications by reconciliation: the delivered
// notifications are the only record of the work, so a failed read, a failed
// dismissal and a restart all heal at the next run.

const shown = (identifier: string, tag: string): PresentedLike => ({
    date: 1,
    request: { identifier, trigger: { type: 'push', payload: { socio: { workspaceId: 'ws', link: `/${tag}`, tag } } } },
});

/** A phone: its tray, the approvals' answers, and what fails. */
function phone(answers: Record<string, { status: string } | null | undefined>) {
    const state = {
        tray: [shown('n1', 'approval:a1'), shown('n2', 'approval:a1'), shown('n3', 'room-1')],
        answers,
        failDismiss: false,
    };
    const reads: string[] = [];
    const dismissed: string[] = [];
    /** A new reconciler over the same tray, as after a restart. */
    const start = () =>
        createApprovalReconciler({
            list: async () => [...state.tray],
            read: async (id) => {
                reads.push(id);
                return state.answers[id];
            },
            dismiss: async (identifier) => {
                if (state.failDismiss) {
                    throw new Error('native failure');
                }
                dismissed.push(identifier);
                state.tray = state.tray.filter((item) => item.request.identifier !== identifier);
            },
            onError: () => {},
        });
    return { state, reads, dismissed, start };
}

describe('reconciling approval notifications', () => {
    it('dismisses every notification of a settled approval, and no other', async () => {
        const { start, dismissed, state } = phone({ a1: { status: 'approved' } });
        await start().run();
        expect(dismissed).toEqual(['n1', 'n2']);
        expect(state.tray.map((item) => item.request.identifier)).toEqual(['n3']);
    });

    it('dismisses those of a request that is gone (404)', async () => {
        const { start, dismissed } = phone({ a1: null });
        await start().run();
        expect(dismissed).toEqual(['n1', 'n2']);
    });

    it('leaves a still-pending approval alone', async () => {
        const { start, dismissed } = phone({ a1: { status: 'pending' } });
        await start().run();
        expect(dismissed).toEqual([]);
    });

    it('an offline read, then a later run online, dismisses exactly once', async () => {
        const { start, dismissed, state } = phone({ a1: undefined });
        const reconciler = start();
        await reconciler.run();
        expect(dismissed).toEqual([]);
        state.answers.a1 = { status: 'denied' };
        await reconciler.run();
        await reconciler.run();
        expect(dismissed).toEqual(['n1', 'n2']);
    });

    it('a native dismissal failure is tried again at the next run', async () => {
        const { start, dismissed, state } = phone({ a1: { status: 'approved' } });
        const reconciler = start();
        state.failDismiss = true;
        await reconciler.run();
        expect(dismissed).toEqual([]);
        state.failDismiss = false;
        await reconciler.run();
        expect(dismissed).toEqual(['n1', 'n2']);
    });

    it('after a restart (a new reconciler, no inbox file), the delivered notification is still cleared', async () => {
        const { start, dismissed, state } = phone({ a1: undefined });
        await start().run();
        expect(dismissed).toEqual([]);
        state.answers.a1 = { status: 'approved' };
        await start().run();
        expect(dismissed).toEqual(['n1', 'n2']);
    });

    it('shares a run asked while one runs', async () => {
        const { start, reads } = phone({ a1: { status: 'pending' } });
        const reconciler = start();
        await Promise.all([reconciler.run(), reconciler.run()]);
        expect(reads).toEqual(['a1']);
    });
});

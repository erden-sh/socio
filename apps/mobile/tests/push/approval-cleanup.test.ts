import { describe, expect, it } from 'vitest';

import {
    approvalIdOf,
    type CleanupScope,
    createApprovalCleanup,
    type DeliveredApproval,
    knownSettled,
} from '../../src/push';

// Clearing approvals' delivered notifications once they are settled
// (src/push/approval-cleanup.ts): each read through its own workspace's
// scope, a trigger during a pass queued, failures leaving the notification.

const ACME = 'ws-acme';
const BETA = 'ws-beta';

type Status = 'pending' | 'approved' | 'denied' | 'expired';

/** A workspace's server: each request's status, or absent for gone (404). */
function workspace(id: string, statuses: Record<string, Status>) {
    const held = new Map<string, { status: string }>();
    const gone = new Set<string>();
    const reads: string[] = [];
    let failing = false;
    let hold: Promise<void> | null = null;
    const approvals: CleanupScope['approvals'] = {
        view: (approvalId) => held.get(approvalId),
        gone: (approvalId) => gone.has(approvalId),
        refresh: async (approvalId) => {
            reads.push(approvalId);
            // The server answers as of the request; the answer may come later.
            const status = statuses[approvalId];
            if (hold !== null) {
                await hold;
            }
            if (failing) {
                return undefined;
            }
            if (status === undefined) {
                gone.add(approvalId);
                held.delete(approvalId);
                return null;
            }
            held.set(approvalId, { status });
            return { status };
        },
    };
    return {
        scope: { workspaceId: id, approvals } satisfies CleanupScope,
        statuses,
        held,
        reads,
        fail: (value: boolean) => {
            failing = value;
        },
        /** Holds every read until the returned release is called. */
        holdReads: () => {
            let release = () => {};
            hold = new Promise<void>((resolve) => {
                release = () => {
                    hold = null;
                    resolve();
                };
            });
            return release;
        },
    };
}

function tray(initial: DeliveredApproval[]) {
    const shown: DeliveredApproval[] = [...initial];
    const log: string[] = [];
    let listFails = false;
    let dismissFails = false;
    return {
        shown,
        log,
        failList: (value: boolean) => {
            listFails = value;
        },
        failDismiss: (value: boolean) => {
            dismissFails = value;
        },
        list: async () => {
            log.push('list');
            if (listFails) {
                throw new Error('no list');
            }
            return [...shown];
        },
        dismiss: async (workspaceId: string, approvalId: string) => {
            if (dismissFails) {
                throw new Error('no dismiss');
            }
            log.push(`dismiss ${workspaceId} ${approvalId}`);
            for (let index = shown.length - 1; index >= 0; index -= 1) {
                if (shown[index]!.workspaceId === workspaceId && shown[index]!.approvalId === approvalId) {
                    shown.splice(index, 1);
                }
            }
        },
    };
}

const at = (workspaceId: string, approvalId: string): DeliveredApproval => ({ workspaceId, approvalId });

function cleanup(phone: ReturnType<typeof tray>, open: () => CleanupScope | null) {
    const errors: unknown[] = [];
    return {
        errors,
        cleanup: createApprovalCleanup({
            list: phone.list,
            dismiss: phone.dismiss,
            open,
            onError: (error) => errors.push(error),
        }),
    };
}

describe("an approval's tag", () => {
    it('names the request after `approval:`, and nothing else', () => {
        expect(approvalIdOf('approval:ap-1')).toBe('ap-1');
        expect(approvalIdOf('approval:')).toBeNull();
        expect(approvalIdOf('room-1')).toBeNull();
        expect(approvalIdOf(null)).toBeNull();
        expect(approvalIdOf(undefined)).toBeNull();
    });

    it('is known settled by a decided view or a 404, never by a waiting one', () => {
        const views: Record<string, { status: string }> = { a: { status: 'pending' }, b: { status: 'denied' } };
        const approvals = { view: (id: string) => views[id], gone: (id: string) => id === 'c' };
        expect(knownSettled(approvals, 'a')).toBe(false);
        expect(knownSettled(approvals, 'b')).toBe(true);
        expect(knownSettled(approvals, 'c')).toBe(true);
        expect(knownSettled(approvals, 'd')).toBe(false);
    });
});

describe('a cleanup pass', () => {
    it('clears settled and gone requests of the open workspace and keeps those still waiting', async () => {
        const acme = workspace(ACME, { a: 'pending', b: 'approved', c: 'denied', d: 'expired' });
        const phone = tray([at(ACME, 'a'), at(ACME, 'b'), at(ACME, 'c'), at(ACME, 'd'), at(ACME, 'gone')]);
        const { cleanup: pass, errors } = cleanup(phone, () => acme.scope);
        await pass.run();
        expect(phone.shown).toEqual([at(ACME, 'a')]);
        expect(errors).toEqual([]);
    });

    it("skips another workspace's notifications, never reading their ids through the open scope", async () => {
        // Acme's server doesn't know Beta's request: a read through Acme's scope would answer 404.
        const acme = workspace(ACME, { a: 'approved' });
        const beta = workspace(BETA, { x: 'pending', y: 'approved' });
        const phone = tray([at(ACME, 'a'), at(BETA, 'x'), at(BETA, 'y')]);
        let open: CleanupScope | null = acme.scope;
        const { cleanup: pass } = cleanup(phone, () => open);
        await pass.run();
        expect(acme.reads).toEqual(['a']);
        expect(phone.shown).toEqual([at(BETA, 'x'), at(BETA, 'y')]);

        // Beta opens: its own scope reads its own requests.
        open = beta.scope;
        await pass.run();
        expect(beta.reads.sort()).toEqual(['x', 'y']);
        expect(phone.shown).toEqual([at(BETA, 'x')]);
    });

    it('does nothing with no scope open', async () => {
        const phone = tray([at(ACME, 'a')]);
        const { cleanup: pass } = cleanup(phone, () => null);
        await pass.run();
        expect(phone.shown).toEqual([at(ACME, 'a')]);
    });

    it('goes by what the scope holds without a read when asked, and clears a decision made here', async () => {
        const acme = workspace(ACME, { a: 'pending', b: 'pending' });
        const phone = tray([at(ACME, 'a'), at(ACME, 'b')]);
        const { cleanup: pass } = cleanup(phone, () => acme.scope);
        acme.held.set('a', { status: 'approved' });
        await pass.run({ read: false });
        expect(acme.reads).toEqual([]);
        expect(phone.shown).toEqual([at(ACME, 'b')]);
    });

    it('clears a request the scope already holds as decided without asking the server', async () => {
        const acme = workspace(ACME, { a: 'approved' });
        acme.held.set('a', { status: 'approved' });
        const phone = tray([at(ACME, 'a')]);
        await cleanup(phone, () => acme.scope).cleanup.run();
        expect(acme.reads).toEqual([]);
        expect(phone.shown).toEqual([]);
    });

    it('asks about each request once, however many of its notifications are shown (iOS: waiting and settled)', async () => {
        const acme = workspace(ACME, { a: 'approved' });
        const phone = tray([at(ACME, 'a'), at(ACME, 'a')]);
        await cleanup(phone, () => acme.scope).cleanup.run();
        expect(acme.reads).toEqual(['a']);
        expect(phone.log).toEqual(['list', `dismiss ${ACME} a`]);
        expect(phone.shown).toEqual([]);
    });
});

describe('failures', () => {
    it('leaves the notification when the read fails (offline, a timeout), and the next pass clears it', async () => {
        const acme = workspace(ACME, { a: 'approved' });
        const phone = tray([at(ACME, 'a')]);
        const { cleanup: pass } = cleanup(phone, () => acme.scope);
        acme.fail(true);
        await pass.run();
        expect(phone.shown).toEqual([at(ACME, 'a')]);
        acme.fail(false);
        await pass.run();
        expect(phone.shown).toEqual([]);
    });

    it('leaves the notification when a read throws, and says so', async () => {
        const acme = workspace(ACME, {});
        acme.scope.approvals.refresh = async () => {
            throw new Error('boom');
        };
        const phone = tray([at(ACME, 'a')]);
        const { cleanup: pass, errors } = cleanup(phone, () => acme.scope);
        await expect(pass.run()).resolves.toBeUndefined();
        expect(phone.shown).toEqual([at(ACME, 'a')]);
        expect(errors).toHaveLength(1);
    });

    it('leaves it when the clearing fails, with no state kept: the next pass tries again', async () => {
        const acme = workspace(ACME, { a: 'denied', b: 'denied' });
        const phone = tray([at(ACME, 'a'), at(ACME, 'b')]);
        const { cleanup: pass, errors } = cleanup(phone, () => acme.scope);
        phone.failDismiss(true);
        await pass.run();
        expect(phone.shown).toHaveLength(2);
        expect(errors).toHaveLength(2);
        phone.failDismiss(false);
        await pass.run();
        expect(phone.shown).toEqual([]);
    });

    it('survives a list that fails', async () => {
        const acme = workspace(ACME, { a: 'denied' });
        const phone = tray([at(ACME, 'a')]);
        const { cleanup: pass, errors } = cleanup(phone, () => acme.scope);
        phone.failList(true);
        await expect(pass.run()).resolves.toBeUndefined();
        expect(errors).toHaveLength(1);
        phone.failList(false);
        await pass.run();
        expect(phone.shown).toEqual([]);
    });
});

describe('triggers during a pass', () => {
    it('queue one more pass after it, never dropped, and resolve once that ran', async () => {
        const acme = workspace(ACME, { a: 'pending' });
        const phone = tray([at(ACME, 'a')]);
        const { cleanup: pass } = cleanup(phone, () => acme.scope);
        const release = acme.holdReads();
        const first = pass.run();
        await Promise.resolve();
        await Promise.resolve();
        // A settled push lands meanwhile: its request is now decided and a second one shows.
        acme.statuses.a = 'approved';
        phone.shown.push(at(ACME, 'b'));
        acme.statuses.b = 'denied';
        const second = pass.run();
        const third = pass.run();
        release();
        await Promise.all([first, second, third]);
        // The first pass read "pending" for a; the queued one, a single pass for both triggers, clears both.
        expect(phone.log.filter((line) => line === 'list')).toHaveLength(2);
        expect(phone.shown).toEqual([]);
    });

    it('reads in the queued pass when any trigger it stands for asked to', async () => {
        const acme = workspace(ACME, { a: 'pending' });
        const phone = tray([at(ACME, 'a')]);
        const { cleanup: pass } = cleanup(phone, () => acme.scope);
        const release = acme.holdReads();
        const first = pass.run();
        await Promise.resolve();
        await Promise.resolve();
        acme.statuses.a = 'expired';
        void pass.run({ read: false });
        const queued = pass.run();
        release();
        await Promise.all([first, queued]);
        expect(acme.reads).toEqual(['a', 'a']);
        expect(phone.shown).toEqual([]);
    });

    it('a pass after the last one ended starts anew', async () => {
        const acme = workspace(ACME, { a: 'pending' });
        const phone = tray([at(ACME, 'a')]);
        const { cleanup: pass } = cleanup(phone, () => acme.scope);
        await pass.run();
        acme.statuses.a = 'approved';
        await pass.run();
        expect(phone.shown).toEqual([]);
    });
});

import { describe, expect, it } from 'vitest';

import { createSignOutQueue, type SignOutStatus } from '../../src/data/sign-out-queue';

// The phone's sign-outs, one queue (src/data/sign-out-queue.ts): each request waits its turn and
// settles once its workspace's sign-out finished or failed; a request for a workspace waiting or
// running joins it; the status is 'signing-out' while any runs, then 'failed' for a failure not
// done since, else 'idle'.

function harness(fail: Set<string> = new Set()) {
    const statuses: SignOutStatus[] = [];
    const events: string[] = [];
    const releases = new Map<string, () => void>();
    const queue = createSignOutQueue(
        (id) =>
            new Promise<void>((resolve, reject) => {
                events.push(`start ${id}`);
                releases.set(id, () => {
                    events.push(`end ${id}`);
                    if (fail.has(id)) {
                        reject(new Error(`no ${id}`));
                    } else {
                        resolve();
                    }
                });
            }),
        (status) => statuses.push(status),
    );
    const release = async (id: string) => {
        await expect.poll(() => releases.has(id)).toBe(true);
        const go = releases.get(id)!;
        releases.delete(id);
        go();
    };
    return { queue, statuses, events, release };
}

describe('the sign-out queue', () => {
    it('runs one at a time, in order, each settling after its own sign-out', async () => {
        const { queue, events, statuses, release } = harness();
        const settled: string[] = [];
        const a = queue.signOut('a').then(() => settled.push('a'));
        const b = queue.signOut('b').then(() => settled.push('b'));
        await release('a');
        await a;
        expect(settled).toEqual(['a']);
        await expect.poll(() => events).toEqual(['start a', 'end a', 'start b']);
        await release('b');
        await b;
        expect(events).toEqual(['start a', 'end a', 'start b', 'end b']);
        expect(statuses).toEqual([
            { kind: 'signing-out', workspaceId: 'a' },
            { kind: 'signing-out', workspaceId: 'b' },
            { kind: 'idle' },
        ]);
    });

    it('joins a request for a workspace waiting or running', async () => {
        const { queue, events, release } = harness();
        const running = queue.signOut('a');
        const waiting = queue.signOut('b');
        expect(queue.signOut('a')).toBe(running);
        expect(queue.signOut('b')).toBe(waiting);
        await release('a');
        await release('b');
        await Promise.all([running, waiting]);
        expect(events).toEqual(['start a', 'end a', 'start b', 'end b']);
    });

    it('never rejects; a failure lets the next run and is the status once the queue is empty', async () => {
        const fail = new Set(['a']);
        const { queue, statuses, release } = harness(fail);
        const a = queue.signOut('a');
        const b = queue.signOut('b');
        await release('a');
        await expect(a).resolves.toBeUndefined();
        await release('b');
        await b;
        expect(statuses.at(-1)).toMatchObject({ kind: 'failed', workspaceId: 'a' });
        // Try again: a new request, which clears the failure once it finishes.
        fail.clear();
        const again = queue.signOut('a');
        await expect.poll(() => statuses.at(-1)).toEqual({ kind: 'signing-out', workspaceId: 'a' });
        await release('a');
        await again;
        expect(statuses.at(-1)).toEqual({ kind: 'idle' });
    });

    it('keeps every failure: retrying one leaves the others failed until each is done', async () => {
        const fail = new Set(['a', 'b']);
        const { queue, statuses, release } = harness(fail);
        const a = queue.signOut('a');
        const b = queue.signOut('b');
        await release('a');
        await release('b');
        await Promise.all([a, b]);
        // The oldest failure shows first.
        expect(statuses.at(-1)).toMatchObject({ kind: 'failed', workspaceId: 'a' });

        fail.delete('b');
        const retryB = queue.signOut('b');
        await release('b');
        await retryB;
        // B is done, A's copy is still on the phone: still failed, for A.
        expect(statuses.at(-1)).toMatchObject({ kind: 'failed', workspaceId: 'a' });

        fail.delete('a');
        const retryA = queue.signOut('a');
        await release('a');
        await retryA;
        expect(statuses.at(-1)).toEqual({ kind: 'idle' });
    });

    it('shows the next failure once the one shown is done', async () => {
        const fail = new Set(['a', 'b']);
        const { queue, statuses, release } = harness(fail);
        const both = [queue.signOut('a'), queue.signOut('b')];
        await release('a');
        await release('b');
        await Promise.all(both);
        fail.delete('a');
        const retryA = queue.signOut('a');
        await release('a');
        await retryA;
        expect(statuses.at(-1)).toMatchObject({ kind: 'failed', workspaceId: 'b' });
    });
});

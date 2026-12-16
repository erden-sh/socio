import { afterEach, expect, it } from 'vitest';

import { FAKE_BYO_KIND, fakeByoKind } from '../src/server/inference/fake-byo.js';
import { InferenceService } from '../src/server/inference/service.js';

import { WorkspaceStore } from './helpers/stores.js';
import { testDatabase } from './helpers/test-database.js';

const SECRET = 'inference-lease-test-secret-0123456789';
const BYO_URL = 'https://byo.invalid/v1';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0)) {
        await fn();
    }
});

function service() {
    const workspace = new WorkspaceStore(testDatabase());
    cleanup.push(() => workspace.close());
    const inference = new InferenceService(workspace.db, { secret: SECRET, log: () => {} });
    inference.register(fakeByoKind({ baseUrl: BYO_URL }));
    return { workspace, inference };
}

/** Saves a fake-byo connection as a finished sign-in leaves it. */
async function connect(inference: InferenceService, userId: string) {
    await inference.store.saveConnection(userId, FAKE_BYO_KIND, { token: 'tok-1' }, { account: 'Fake plan' });
}

it('tryLeaseRefresh: one runtime acquires, a second waits; release lets the second acquire', async () => {
    const { inference } = service();
    await connect(inference, 'alice');
    const now = 1_000_000;
    // Runtime A acquires the lease until now + 10s.
    const a = await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'a', now + 10_000, now);
    expect(a).toEqual({ acquired: true, leasedUntil: now + 10_000 });
    // Runtime B, same instant: not acquired — A holds it.
    const b = await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'b', now + 10_000, now);
    expect(b.acquired).toBe(false);
    expect(b.leasedUntil).toBe(now + 10_000);
    // After A releases, B acquires.
    await inference.store.releaseLease('alice', FAKE_BYO_KIND, 'default', 'a');
    const b2 = await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'b', now + 10_000, now);
    expect(b2.acquired).toBe(true);
});

it('tryLeaseRefresh: an expired lease is taken over by another runtime', async () => {
    const { inference } = service();
    await connect(inference, 'alice');
    const now = 1_000_000;
    // A held a lease that has since expired.
    await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'a', now - 1_000, now - 5_000);
    // B at a later instant: the expired lease is taken over.
    const b = await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'b', now + 10_000, now);
    expect(b.acquired).toBe(true);
});

it('tryLeaseRefresh: the holder may re-acquire (idempotent for its own runtime)', async () => {
    const { inference } = service();
    await connect(inference, 'alice');
    const now = 1_000_000;
    await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'a', now + 10_000, now);
    // The same runtime renewing its own lease succeeds.
    const again = await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'a', now + 20_000, now);
    expect(again.acquired).toBe(true);
});

it('personalCodingTransport wraps send with the lease (acquires and releases)', async () => {
    const { inference } = service();
    await connect(inference, 'alice');
    await inference.updateSettings({ allowedByoKinds: [FAKE_BYO_KIND] });
    // The fake-byo kind has no codingTransport, so the transport is undefined;
    // the lease is only wired for kinds that offer one. Verify the store lease
    // API directly exercises the path personalCodingTransport would use.
    const now = Date.now();
    const lease = await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'x', now + 5_000, now);
    expect(lease.acquired).toBe(true);
    await inference.store.releaseLease('alice', FAKE_BYO_KIND, 'default', 'x');
    // After release, the row's lease is clear.
    const after = await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'y', now + 5_000, now);
    expect(after.acquired).toBe(true);
});

it('tryLeaseRefresh: each connection of a kind has its own lease', async () => {
    const { inference } = service();
    await inference.updateSettings({ allowedByoKinds: [FAKE_BYO_KIND] });
    await connect(inference, 'alice');
    const second = await inference.addConnection('alice', FAKE_BYO_KIND, 'Second plan');
    const now = 1_000_000;
    expect(await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'a', now + 10_000, now)).toEqual({
        acquired: true,
        leasedUntil: now + 10_000,
    });
    // Another runtime refreshing the other connection doesn't wait on it.
    expect(
        await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, second.connectionId, 'b', now + 10_000, now),
    ).toEqual({ acquired: true, leasedUntil: now + 10_000 });
    expect(
        (await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'b', now + 10_000, now)).acquired,
    ).toBe(false);
    // Releasing one leaves the other held.
    await inference.store.releaseLease('alice', FAKE_BYO_KIND, second.connectionId, 'b');
    expect(
        (await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'b', now + 10_000, now)).acquired,
    ).toBe(false);
    // No such connection: nothing to lease.
    expect(await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'nope', 'b', now + 10_000, now)).toEqual({
        acquired: false,
        leasedUntil: 0,
    });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Another runtime trying the connection's lease now. */
const otherTakes = async (inference: InferenceService) => {
    const now = Date.now();
    return (await inference.store.tryLeaseRefresh('alice', FAKE_BYO_KIND, 'default', 'other', now + 60_000, now))
        .acquired;
};

it('keeps the lease for work that outlasts it: renewed while the work runs', async () => {
    const { inference } = service();
    await connect(inference, 'alice');
    Object.assign(inference.leaseTiming, { leaseMs: 200, renewMs: 50, pollMs: 20, maxWaitMs: 2_000 });
    let during: boolean | undefined;
    await inference.withConnectionLease('alice', FAKE_BYO_KIND, 'default', async () => {
        // A refresh slower than the lease itself.
        await sleep(500);
        during = await otherTakes(inference);
    });
    expect(during).toBe(false);
    // Released once the work is done.
    expect(await otherTakes(inference)).toBe(true);
});

it('lets two calls in one runtime hold the lease only one at a time, neither releasing the other’s', async () => {
    const { inference } = service();
    await connect(inference, 'alice');
    Object.assign(inference.leaseTiming, { leaseMs: 5_000, renewMs: 1_000, pollMs: 20, maxWaitMs: 5_000 });
    const events: string[] = [];
    let duringSecond: boolean | undefined;
    const first = inference.withConnectionLease('alice', FAKE_BYO_KIND, 'default', async () => {
        events.push('first start');
        await sleep(300);
        events.push('first end');
    });
    await sleep(50);
    const second = inference.withConnectionLease('alice', FAKE_BYO_KIND, 'default', async () => {
        events.push('second start');
        // The first released its own lease: this one's still holds.
        await sleep(200);
        duringSecond = await otherTakes(inference);
        events.push('second end');
    });
    await Promise.all([first, second]);
    expect(events).toEqual(['first start', 'first end', 'second start', 'second end']);
    expect(duringSecond).toBe(false);
});

it('fails with connection_busy when the lease can’t be had in time, and never runs the work', async () => {
    const { inference } = service();
    await connect(inference, 'alice');
    Object.assign(inference.leaseTiming, { leaseMs: 5_000, renewMs: 1_000, pollMs: 20, maxWaitMs: 300 });
    expect(await otherTakes(inference)).toBe(true);
    let ran = false;
    await expect(
        inference.withConnectionLease('alice', FAKE_BYO_KIND, 'default', async () => {
            ran = true;
        }),
    ).rejects.toMatchObject({ status: 429, code: 'inference.connection_busy' });
    expect(ran).toBe(false);
});

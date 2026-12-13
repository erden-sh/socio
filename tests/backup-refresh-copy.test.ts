// A refresh of the continuous copy's files (CB-318) reads them after it was
// asked. It used to join a read already under way, which could have listed
// the replica before a copy the caller had just seen land: `refreshCopy()`
// then answered, and `status()` served, the replica as it was before.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { BackupService, COPY_FACTS_REFRESH_MS } from '../src/server/backup/backup-service.js';

import { memoryTmpdir } from './helpers/memory-tmpdir.js';

/** Each read of the replica, and a hold on the next one once it has listed the files. */
const reads = vi.hoisted(() => ({
    count: 0,
    hold: undefined as { listed: () => void; release: Promise<void> } | undefined,
}));
vi.mock('../src/server/backup/litestream-status.js', async (original) => {
    const actual = await original<typeof import('../src/server/backup/litestream-status.js')>();
    return {
        ...actual,
        readCopyFacts: async (...args: Parameters<typeof actual.readCopyFacts>) => {
            reads.count++;
            const facts = await actual.readCopyFacts(...args);
            const hold = reads.hold;
            reads.hold = undefined;
            if (hold) {
                hold.listed();
                await hold.release;
            }
            return facts;
        },
    };
});

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const fn of cleanup.splice(0)) {
        fn();
    }
});

it('reads the replica again for a refresh asked while an older read is under way', async () => {
    const dir = mkdtempSync(join(memoryTmpdir(), 'cb-refresh-copy-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const replica = join(dir, 'replica');
    mkdirSync(join(replica, 'ltx', '0'), { recursive: true });
    const AT = Date.UTC(2026, 11, 13, 9, 0, 0);
    const copy = (n: number) => {
        const file = join(
            replica,
            'ltx',
            '0',
            `${n.toString(16).padStart(16, '0')}-${n.toString(16).padStart(16, '0')}.ltx`,
        );
        writeFileSync(file, '');
        utimesSync(file, (AT + n * 1000) / 1000, (AT + n * 1000) / 1000);
    };
    copy(1);
    let now = AT + 10_000;
    const service = new BackupService({
        databasePath: join(dir, 'app.db'),
        userDataDir: join(dir, 'userdata'),
        settings: { directory: join(dir, 'backups'), keep: 3, intervalHours: 0, continuous: replica },
        log: () => {},
        now: () => now,
    });
    expect((await service.refreshCopy())?.lastCopiedAt).toBe(AT + 1000);
    expect(reads.count).toBe(1);

    // `status()` starts a read once the last is old; it lists the replica
    // and is held there.
    let listed!: () => void;
    let release!: () => void;
    const hasListed = new Promise<void>((resolve) => (listed = resolve));
    reads.hold = { listed, release: new Promise<void>((resolve) => (release = resolve)) };
    now += COPY_FACTS_REFRESH_MS;
    service.status();
    await hasListed;
    expect(reads.count).toBe(2);
    // Litestream copies again; then a refresh is asked, twice.
    copy(2);
    const fresh = service.refreshCopy();
    expect(service.refreshCopy()).toBe(fresh);
    // `status()` itself doesn't start another meanwhile.
    service.status();
    release();
    // The second read follows the first and sees the new copy.
    expect((await fresh)?.lastCopiedAt).toBe(AT + 2000);
    expect(reads.count).toBe(3);
    expect(service.status().continuous?.lastCopiedAt).toBe(AT + 2000);
});

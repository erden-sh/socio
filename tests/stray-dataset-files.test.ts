import { existsSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const work of cleanup.splice(0).reverse()) {
        await work();
    }
});

it('counts the dataset files that no dataset names, and leaves them where they are', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-stray-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, dispose } = await makeTestRuntime({
        config: { sessionSecret: 'secret-0123456789abcdef-stray', data: { userDataDir: dir } },
    });
    cleanup.push(dispose);
    workspace.recordUser({ id: 'alice', name: 'Alice', role: 'admin' });
    const { data } = platform;
    const later = Date.now() + 2 * 3_600_000;
    // A new workspace has no folder yet.
    expect(await data.strayFiles(later)).toEqual({ files: 0, bytes: 0 });

    const [kept, deleted] = ['Kept', 'Deleted'].map((name) => data.createDataset('alice', { name }).id);
    data.deleteDataset('alice', deleted!);
    // Deleted ones stay on the disk, and are still theirs.
    expect(await data.strayFiles(later)).toEqual({ files: 0, bytes: 0 });

    const path = data.datasetPath({ id: kept!, ownerUserId: 'alice' });
    const stray = join(dirname(path), '00000000-0000-4000-8000-000000000000.sqlite');
    writeFileSync(stray, 'x'.repeat(5_000));
    // What isn't a dataset's file, and a dataset's own with another ending.
    writeFileSync(`${stray}-journal`, 'x');
    writeFileSync(join(dir, 'note.txt'), 'x');
    expect(await data.strayFiles(later)).toEqual({ files: 1, bytes: 5_000 });
    // Perhaps another server is only making it now.
    expect(await data.strayFiles()).toEqual({ files: 0, bytes: 0 });
    const old = Date.now() / 1000 - 2 * 3_600;
    utimesSync(stray, old, old);
    expect(await data.strayFiles()).toEqual({ files: 1, bytes: 5_000 });
    expect(existsSync(stray)).toBe(true);
    renameSync(stray, `${stray}.gone`);
    expect(await data.strayFiles()).toEqual({ files: 0, bytes: 0 });
});

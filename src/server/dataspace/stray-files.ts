/**
 * Dataset files that no dataset in the app's database names. None should be
 * there: one may hold tables a move took out of a dataset before it failed
 * (analytics-90). They are counted for the log. Nothing here removes one.
 */
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** Younger ones may belong to a dataset another server is making right now. */
const SETTLED_MS = 60 * 60_000;

/** How many there are under `userDataDir`, and their bytes. `known`: whether a dataset, deleted or not, has this id. */
export async function strayDatasetFiles(userDataDir: string, known: (id: string) => boolean, now = Date.now()) {
    const found = { files: 0, bytes: 0 };
    const names = (dir: string) => readdir(dir).catch(() => []);
    for (const owner of await names(userDataDir)) {
        const dir = join(userDataDir, owner, 'datasets');
        for (const name of await names(dir)) {
            if (!name.endsWith('.sqlite') || known(name.slice(0, -'.sqlite'.length))) {
                continue;
            }
            const file = await stat(join(dir, name)).catch(() => undefined);
            if (file?.isFile() && now - file.mtimeMs > SETTLED_MS) {
                found.files++;
                found.bytes += file.size;
            }
        }
    }
    return found;
}

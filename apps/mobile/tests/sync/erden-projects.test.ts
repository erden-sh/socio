import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ErdenProject } from '@socio/shared/erden/api';

import type { AuthedFetch } from '../../src/net/authed-fetch';
import { NetworkError } from '../../src/net/errors';
import type { BoundedItem } from '../../src/sync/bounded-kind';
import { createErdenProjectCopies, type ErdenProjectCopies } from '../../src/sync/erden-projects';

import { syncSetup } from './helpers';

// The Erden projects someone opened, a bounded kind against a real cache.db: what a
// screen read opens again offline, a save that can't change is read once, and what
// the server no longer has goes with all that belongs to it.

type Setup = Awaited<ReturnType<typeof syncSetup>>;
const open: { s: Setup; copies: ErdenProjectCopies }[] = [];
afterEach(async () => {
    for (const { s, copies } of open.splice(0)) {
        await copies.close().catch(() => {});
        await s.close().catch(() => {});
    }
});

const NEWEST = 3;
const project = (revision: number): ErdenProject => ({
    id: 'p1',
    name: 'Acme words',
    namespace: 'https://example.com/words#',
    revision,
    latestRevision: NEWEST,
    createdAt: 1,
    updatedAt: 2,
    archivedAt: null,
    canEdit: false,
    files: { 'words.ttl': `# ${revision}` },
});
const answers: Record<string, unknown> = {
    '/api/erden/projects': { projects: [project(NEWEST)] },
    '/api/erden/projects?archived=true': { projects: [] },
    '/api/erden/projects/p1': project(NEWEST),
    '/api/erden/projects/p1?revision=1': project(1),
    '/api/erden/projects/p1/saves': { saves: [{ revision: 3, savedByName: 'Ada', savedAt: 5 }] },
    '/api/erden/projects/p1/words?revision=3': {
        revision: 3,
        words: { words: [], rules: [], moreWords: 0, rest: false },
    },
};

async function setup(directory?: string) {
    const s = await syncSetup(directory === undefined ? {} : { directory });
    const server = {
        offline: false,
        requests: [] as string[],
        gone: (_path: string) => false,
        answers: { ...answers },
    };
    const errors: unknown[] = [];
    const fetch: AuthedFetch = async (path) => {
        server.requests.push(path);
        if (server.offline) {
            throw new NetworkError(path);
        }
        const body = server.gone(path) ? undefined : server.answers[path];
        return Response.json(body ?? { error: 'Not found.' }, { status: body ? 200 : 404 });
    };
    const copies = createErdenProjectCopies({
        db: s.db,
        fetch,
        now: s.clock.device,
        onError: (error) => errors.push(error),
    });
    open.push({ s, copies });
    return { s, copies, server, errors };
}

/** A screen opens it, waits for the read that starts, if one does, and closes. */
async function look<T>(item: BoundedItem<T>) {
    const release = item.use();
    await item.loaded;
    await new Promise((resolve) => setTimeout(resolve));
    await vi.waitFor(() => expect(item.state).toMatchObject({ settled: true, refreshing: false }));
    release();
    return item.state;
}
const all = (copies: ErdenProjectCopies): BoundedItem<unknown>[] => [
    copies.list(),
    copies.list(true),
    copies.project('p1'),
    copies.save('p1', 1),
    copies.saves('p1'),
    copies.words('p1', 3, 'en-US'),
];

describe('the Erden projects kept on the phone', () => {
    it('open again offline, each with what was read and when', async () => {
        const first = await setup();
        for (const item of all(first.copies)) {
            expect(await look(item)).toMatchObject({ failed: false, gone: false });
        }
        expect(first.server.requests).toEqual(Object.keys(answers));
        expect(first.errors).toEqual([]);
        await first.copies.close();
        await first.s.close({ remove: false });
        open.splice(0);

        const again = await setup(first.s.directory);
        again.server.offline = true;
        const [list, archived, now, save, saves, words] = all(again.copies);
        expect(await look(list!)).toMatchObject({ value: [{ name: 'Acme words' }], failed: true });
        expect((await look(archived!)).value).toEqual([]);
        expect(await look(now!)).toMatchObject({ value: project(3), failed: true, fetchedAt: expect.any(Number) });
        expect((await look(save!)).value).toEqual(project(1));
        expect((await look(saves!)).value).toMatchObject([{ savedByName: 'Ada' }]);
        expect((await look(words!)).value).toMatchObject({ revision: 3 });
        // Texts in another language were never read.
        expect(await look(again.copies.words('p1', 3, 'es-419'))).toMatchObject({ value: null, failed: true });
    });

    it('read a save once, and the project each time', async () => {
        const { copies, server } = await setup();
        for (let i = 0; i < 2; i++) {
            await look(copies.save('p1', 1));
            await look(copies.project('p1'));
        }
        expect(server.requests.filter((path) => path.endsWith('?revision=1'))).toHaveLength(1);
        expect(server.requests.filter((path) => path.endsWith('/p1'))).toHaveLength(2);
    });

    it('go with their project, and all of them with the flag', async () => {
        const { copies, server } = await setup();
        server.answers['/api/erden/projects/p10'] = { ...project(3), id: 'p10' };
        const other = () => copies.project('p10');
        for (const item of [...all(copies), other()]) {
            await look(item);
        }
        server.gone = (path) => path.endsWith('/p1');
        expect(await look(copies.project('p1'))).toMatchObject({ value: null, gone: true });
        await copies.flush();
        server.offline = true;
        expect((await look(copies.saves('p1'))).value).toBeNull();
        expect((await look(copies.save('p1', 1))).value).toBeNull();
        expect((await look(other())).value).not.toBeNull();
        expect((await look(copies.list())).value).toHaveLength(1);

        server.offline = false;
        server.gone = () => true;
        const list = copies.list();
        expect((await look(list)).gone).toBe(true);
        await copies.flush();
        server.offline = true;
        expect((await look(other())).value).toBeNull();
        // The list a screen holds takes the next answer, once the flag is back.
        server.offline = false;
        server.gone = () => false;
        await list.refresh();
        expect(list.state).toMatchObject({ gone: false, value: [{ id: 'p1' }] });
    });

    it('take no answer of another shape, and keep the copy', async () => {
        const { copies, server, errors } = await setup();
        for (const item of all(copies)) {
            await look(item);
        }
        for (const path of Object.keys(answers)) {
            server.answers[path] = { projects: [{}], saves: [{}], words: {}, id: 'p1', files: { a: 1 } };
        }
        for (const item of all(copies)) {
            expect((await look(item)).value).not.toBeNull();
        }
        // All but the save, which isn't read again.
        expect(errors).toHaveLength(5);
    });
});

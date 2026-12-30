import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ErdenProject } from '@socio/shared/erden/api';

import type { AuthedFetch } from '../../src/net/authed-fetch';
import { NetworkError } from '../../src/net/errors';
import { erdenScreen, keptErdenProject, LAST_SCREEN_KEY, preloadKeptErdenProject } from '../../src/shell/last-screen';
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

const AT = '/api/erden/projects';
const NEWEST = 3;
const project = (revision: number, id = 'p1'): ErdenProject => ({
    id,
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
const WORD = { kind: 'class', name: 'A', file: 'a.ttl', also: [], kindOf: [], rules: [], moreRules: 0 };
const wordsWith = (word: object | null) => ({
    revision: 3,
    words: { words: [word], rules: [], moreWords: 0, rest: false },
});
const answers: Record<string, unknown> = {
    [AT]: { projects: [project(NEWEST)] },
    [`${AT}?archived=true`]: { projects: [] },
    [`${AT}/p1`]: project(NEWEST),
    [`${AT}/p1?revision=1`]: project(1),
    [`${AT}/p1/saves`]: { saves: [{ revision: 3, savedByName: 'Ada', savedAt: 5 }] },
    [`${AT}/p1/words?revision=3`]: wordsWith(WORD),
};

async function setup(directory?: string) {
    const s = await syncSetup(directory === undefined ? {} : { directory });
    const server = {
        offline: false,
        requests: [] as string[],
        languages: [] as string[],
        gone: (_path: string) => false,
        answers: { ...answers, [`${AT}/p10`]: project(NEWEST, 'p10') } as Record<string, unknown>,
    };
    const errors: unknown[] = [];
    const fetch: AuthedFetch = async (path, init) => {
        server.requests.push(path);
        const language = (init?.headers as Record<string, string> | undefined)?.['accept-language'];
        if (language !== undefined) {
            server.languages.push(language);
        }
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
/** Every sort of copy, in the order of `answers`. */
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
        expect((await look(words!)).value).toEqual(wordsWith(WORD));
        // Texts in another language were never read.
        expect(await look(again.copies.words('p1', 3, 'es-419'))).toMatchObject({ value: null, failed: true });
    });

    it('start the app on the project left open from its copy, or on the list without one', async () => {
        const first = await setup();
        await look(first.copies.project('p1'));
        await first.copies.close();
        await first.s.close({ remove: false });
        open.splice(0);
        const again = await setup(first.s.directory);
        const start = async (kept: string) => {
            const values = new Map([[LAST_SCREEN_KEY, kept]]);
            const viewState = {
                get: (key: string) => values.get(key) ?? null,
                set: (key: string, value: string) => void values.set(key, value),
            };
            await preloadKeptErdenProject({ viewState, erdenProjects: again.copies });
            return values.get(LAST_SCREEN_KEY);
        };
        expect(await start(erdenScreen('p1'))).toBe('Erden/p1');
        expect(await start(erdenScreen('p2'))).toBe('Erden');
        expect(await start('Home')).toBe('Home');
        // From disk alone: the start waits for no answer.
        expect(again.server.requests).toEqual([]);
        expect(keptErdenProject('Erden')).toBeNull();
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

    it('ask for words in the language the app is read in, and name none for the rest', async () => {
        const { copies, server } = await setup();
        for (const item of [...all(copies), copies.words('p1', 3, 'es-419')]) {
            await look(item);
        }
        expect(server.languages).toEqual(['en-US', 'es-419']);
    });

    it.each([
        ['the project', 2],
        ['a save', 3],
        ['the saves', 4],
        ['the words', 5],
    ])('go with their project, also when %s says first that it is gone', async (_, asked) => {
        const { copies, server } = await setup();
        for (const item of [...all(copies), copies.project('p10')]) {
            await look(item);
        }
        server.gone = (path) => path.startsWith(`${AT}/p1`) && !path.startsWith(`${AT}/p10`);
        const now = copies.project('p1');
        expect(await all(copies)[asked]!.refresh()).toMatchObject({ outcome: 'gone' });
        await vi.waitFor(() => expect(now.state.gone).toBe(true));
        await copies.flush();
        server.offline = true;
        for (const item of all(copies).slice(2)) {
            expect((await look(item)).value).toBeNull();
        }
        expect((await look(copies.project('p10'))).value).not.toBeNull();
        expect((await look(copies.list())).value).toHaveLength(1);
    });

    it('lose only the save that isn’t there, when the project is', async () => {
        const { copies, server } = await setup();
        for (const item of all(copies)) {
            await look(item);
        }
        server.gone = (path) => path.includes('/words');
        expect(await copies.words('p1', 3, 'en-US').refresh()).toMatchObject({ outcome: 'gone' });
        await vi.waitFor(() => expect(server.requests.at(-1)).toBe(`${AT}/p1`));
        await copies.project('p1').refresh();
        await copies.flush();
        server.offline = true;
        for (const item of all(copies).slice(0, 5)) {
            expect((await look(item)).value).not.toBeNull();
        }
    });

    it('all go when the feature is off, whatever was asked, and come back with it', async () => {
        const { copies, server } = await setup();
        for (const item of [...all(copies), copies.project('p10')]) {
            await look(item);
        }
        const list = copies.list();
        const leave = list.use();
        server.gone = () => true;
        await copies.saves('p1').refresh();
        await vi.waitFor(() => expect(list.state.gone).toBe(true));
        await copies.flush();
        server.offline = true;
        for (const item of [...all(copies).slice(1), copies.project('p10')]) {
            expect((await look(item)).value).toBeNull();
        }
        // The list a screen holds takes the next answer.
        server.offline = false;
        server.gone = () => false;
        await list.refresh();
        expect(list.state).toMatchObject({ gone: false, value: [{ id: 'p1' }] });
        leave();
    });

    it.each([
        ['a project without its dates', 0, { projects: [{ id: 'p1', name: 'A', revision: 1 }] }],
        ['a project without files', 2, { ...project(3), files: undefined }],
        ['a file that is no text', 2, { ...project(3), files: { 'a.ttl': 1 } }],
        ['a save by nobody said', 4, { saves: [{ revision: 1, savedAt: 1 }] }],
        ['words of no save', 5, { words: null }],
        ['no word', 5, wordsWith(null)],
        ['a rule that isn’t there', 5, wordsWith({ ...WORD, rules: [{ rule: 0 }] })],
        ['a word that isn’t there', 5, wordsWith({ ...WORD, kindOf: [{ text: 'B', word: 1 }] })],
    ])('take no answer with %s, and keep the copy', async (_, which, body) => {
        const { copies, server, errors } = await setup();
        const item = all(copies)[which]!;
        const { value } = await look(item);
        expect(value).not.toBeNull();
        server.answers[Object.keys(answers)[which]!] = body;
        expect(await look(item)).toMatchObject({ value, failed: true });
        expect(errors).toHaveLength(1);
    });
});

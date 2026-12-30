/** One save of a project's changed files, on top of what others saved meanwhile (`save-project.ts`). */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ErdenProject, SaveErdenProjectBody } from '@socio/shared/erden/api';

import { closeChangeChannel } from '../src/lib/change-channel';
import { saveProject } from '../src/modules/erden/save-project';

const FIRST = { 'a.ttl': 'a', 'b.ttl': 'b' };
/** Each save's files: the server takes a new one on top of the newest only. */
let saves: Record<string, string>[];
let sent: SaveErdenProjectBody[];
/** What somebody else does as each save arrives. */
let meanwhile: () => void;
/** Who made each save, the newest first, as far back as it is listed; none: the list can't be read. */
let listed: { revision: number; savedByName: string | null }[] | undefined;

const project = () => ({ id: 'p1', revision: saves.length, files: saves.at(-1)! }) as unknown as ErdenProject;

beforeEach(() => {
    [saves, sent, meanwhile, listed] = [[FIRST], [], () => {}, undefined];
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        if (input.endsWith('/saves')) {
            return listed ? Response.json({ saves: listed }) : Response.json({ error: 'Down.' }, { status: 503 });
        }
        if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as SaveErdenProjectBody;
            sent.push(body);
            meanwhile();
            if (body.baseRevision !== saves.length) {
                return Response.json({ error: 'Changed.', code: 'erden.conflict' }, { status: 409 });
            }
            saves.push({ ...saves.at(-1), ...(body.files as Record<string, string>) });
        }
        return Response.json(project());
    });
});
afterEach(() => {
    closeChangeChannel();
    vi.unstubAllGlobals();
});

it('goes on top of a save of other files, though nobody can say whose it was', async () => {
    const from = project();
    saves.push({ ...FIRST, 'b.ttl': 'theirs' });
    const answer = await saveProject(from, { 'a.ttl': 'mine' });
    expect(answer).toMatchObject({ status: 'saved', theirs: { revision: 2, files: ['b.ttl'] } });
    expect(saves.at(-1)).toEqual({ 'a.ttl': 'mine', 'b.ttl': 'theirs' });
    expect(sent.map(({ baseRevision }) => baseRevision)).toEqual([1, 2]);
});

it('stops for a file that both changed, and never writes over it', async () => {
    const from = project();
    saves.push({ 'a.ttl': 'theirs', 'b.ttl': 'b' });
    const answer = await saveProject(from, { 'a.ttl': 'mine' });
    expect(answer).toMatchObject({
        status: 'both',
        both: ['a.ttl'],
        drafts: { 'a.ttl': 'mine' },
        project: { revision: 2 },
    });
    expect(saves).toHaveLength(2);
    // From there it is a choice, and goes over theirs.
    const chosen = answer.status === 'both' ? await saveProject(answer.project, answer.drafts) : undefined;
    expect(chosen).toEqual({ status: 'saved', project: project() });
    expect(saves.at(-1)!['a.ttl']).toBe('mine');
});

it.each([
    ['one person', ['Bob', 'Bob'], 'Bob'],
    ['two people', ['Alice', 'Bob'], undefined],
    ['someone who left', [null, null], undefined],
    ['one person, as far as the list goes back', ['Alice'], undefined],
])('names who saved meanwhile only when it was one person: %s', async (_, by, name) => {
    const from = project();
    saves.push({ ...FIRST, 'b.ttl': 'b2' }, { ...FIRST, 'b.ttl': 'b3' });
    listed = by.map((savedByName, i) => ({ revision: 3 - i, savedByName }));
    const answer = await saveProject(from, { 'a.ttl': 'mine' });
    expect(answer.status === 'saved' && answer.theirs?.name).toBe(name);
});

it('writes nothing when somebody saved the same', async () => {
    const from = project();
    saves.push({ ...FIRST, 'a.ttl': 'same' });
    expect(await saveProject(from, { 'a.ttl': 'same' })).toEqual({ status: 'saved', project: project() });
    expect(saves).toHaveLength(2);
});

it('gives up when others keep saving, and when nothing answers', async () => {
    const from = project();
    meanwhile = () => void saves.push({ ...saves.at(-1), 'b.ttl': `${saves.length}` });
    const answer = await saveProject(from, { 'a.ttl': 'mine' });
    expect(answer).toMatchObject({ status: 'refused', error: { code: 'erden.conflict' } });
    expect(sent).toHaveLength(4);
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    expect(await saveProject(from, { 'a.ttl': 'mine' })).toMatchObject({ status: 'refused' });
});

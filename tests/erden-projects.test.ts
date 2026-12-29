/**
 * Erden projects kept in the workspace: who changes them, saves and archives,
 * how much a project holds, and what a file may say.
 */
import { expect, it } from 'vitest';

import { sqliteData } from '@socio/data/open';
import {
    createErdenProjectBody,
    ERDEN_PROJECT_LIMITS,
    saveErdenProjectBody,
    type CreateErdenProjectBody,
    type SaveErdenProjectBody,
} from '@socio/shared/erden/api';

import { fileProblem } from '../src/server/erden/files.js';
import { SqliteErdenProjects } from '../src/server/erden/infra/sqlite/projects.js';
import { ErdenProjects } from '../src/server/erden/service.js';
import { ANALYTICS_SHAPES, ANALYTICS_VOCABULARY } from '../src/server/erden/vocabulary.js';

import { testDatabase } from './helpers/test-database.js';

const word = (name: string) => `@prefix : <https://example.com/words#> .\n:${name} a :Word .\n`;

function world() {
    const db = testDatabase();
    const admins = new Set(['alice', 'ada']);
    let now = 0;
    const service = new ErdenProjects({
        repo: new SqliteErdenProjects(sqliteData(db)),
        isAdmin: (userId) => admins.has(userId),
        now: () => ++now,
    });
    const create = (who = 'alice', body: Partial<CreateErdenProjectBody> = {}) =>
        service.create(
            who,
            createErdenProjectBody.parse({
                name: 'Products',
                namespace: 'https://example.com/words#',
                files: { 'a.ttl': word('a'), 'b.ttl': word('b') },
                ...body,
            }),
        );
    const save = (id: string, body: SaveErdenProjectBody, who = 'alice') =>
        service.save(who, id, saveErdenProjectBody.parse(body));
    return { service, create, save };
}
const refusal = (work: Promise<unknown>) =>
    work.then(
        () => 'done',
        (error: { status?: number; code?: string }) => `${error.status} ${error.code}`,
    );

it('reads a project now, and as each save left it', async () => {
    const { service, create, save } = world();
    const { id } = await create();
    await save(id, { baseRevision: 1, files: { 'a.ttl': word('changed'), 'b.ttl': word('b') } });
    await save(id, { baseRevision: 2, name: 'Goods', files: { 'b.ttl': null, 'c.shapes.ttl': word('c') } });
    expect(await service.read('bob', id)).toEqual({
        id,
        name: 'Goods',
        namespace: 'https://example.com/words#',
        revision: 3,
        createdAt: 1,
        updatedAt: 3,
        archivedAt: null,
        files: { 'a.ttl': word('changed'), 'c.shapes.ttl': word('c') },
        canEdit: false,
    });
    expect((await service.read('bob', id, 1)).files).toEqual({ 'a.ttl': word('a'), 'b.ttl': word('b') });
    expect((await service.read('bob', id, 2)).files).toEqual({ 'a.ttl': word('changed'), 'b.ttl': word('b') });
    expect(await refusal(service.read('bob', id, 4))).toBe('404 erden.not_found');
    expect((await service.saves(id)).map((s) => `${s.revision} ${s.savedBy}`)).toEqual([
        '3 alice',
        '2 alice',
        '1 alice',
    ]);
    // A save that changes nothing isn't one.
    expect((await save(id, { baseRevision: 3, name: 'Goods', files: { 'gone.ttl': null } })).revision).toBe(3);
});

it('saves only at the revision it started from', async () => {
    const { service, create, save } = world();
    const { id } = await create();
    const both = await Promise.all(
        ['x', 'y'].map((name) => refusal(save(id, { baseRevision: 1, files: { 'a.ttl': word(name) } }))),
    );
    expect(both.sort()).toEqual(['409 erden.conflict', 'done']);
    expect((await service.read('alice', id)).revision).toBe(2);
});

it('lets every admin change a project, and anyone read it', async () => {
    const { service, create, save } = world();
    expect(await refusal(create('bob'))).toBe('403 erden.forbidden');
    const { id } = await create();
    expect(await refusal(save(id, { baseRevision: 1, name: 'Mine' }, 'bob'))).toBe('403 erden.forbidden');
    expect(await refusal(service.archive('bob', id, 1))).toBe('403 erden.forbidden');
    expect(await refusal(save('nothing', { baseRevision: 1 }, 'bob'))).toBe('404 erden.not_found');
    expect(await save(id, { baseRevision: 1, name: 'Ours' }, 'ada')).toMatchObject({ name: 'Ours', canEdit: true });
    expect((await service.list()).map((project) => project.name)).toEqual(['Ours']);
});

it('archives a project whole, and brings it back', async () => {
    const { service, create, save } = world();
    const { id } = await create();
    expect(await service.archive('ada', id, 1)).toMatchObject({ revision: 2, archivedAt: 2 });
    expect(await service.list()).toEqual([]);
    expect((await service.list(true)).map((project) => project.id)).toEqual([id]);
    expect(await refusal(save(id, { baseRevision: 2, name: 'No' }))).toBe('409 erden.archived');
    const back = await service.archive('alice', id, 2, false);
    expect(back).toMatchObject({ archivedAt: null, files: { 'a.ttl': word('a') } });
});

it('takes only so much', async () => {
    const { create, save } = world();
    const { id } = await create();
    const big = `# ${'x'.repeat(ERDEN_PROJECT_LIMITS.fileBytes - 10)}\n`;
    expect(await refusal(save(id, { baseRevision: 1, files: { 'a.ttl': `${big}#########` } }))).toBe(
        '413 erden.too_large',
    );
    const four = Object.fromEntries(['c', 'd', 'e', 'f'].map((name) => [`${name}.ttl`, big]));
    expect(await refusal(save(id, { baseRevision: 1, files: four }))).toBe('413 erden.too_large');
    expect(await refusal(save(id, { baseRevision: 1, files: { ...four, 'a.ttl': null, 'b.ttl': null } }))).toBe('done');
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`f${i}.ttl`, '']));
    expect(await refusal(create('alice', { files: many }))).toBe('413 erden.too_large');
    for (let i = 1; i < ERDEN_PROJECT_LIMITS.projects; i++) {
        await create('alice', { files: {} });
    }
    expect(await refusal(create())).toBe('409 erden.too_many');
});

it.each(['erden.config.json', 'erden.lock', '../a.ttl', 'a/b.ttl', '.a.ttl', 'A.ttl', 'a.rq', 'a.ttl.sh'])(
    'takes no file named %s',
    (path) => {
        const files = JSON.parse(`{${JSON.stringify(path)}: "x"}`) as Record<string, string>;
        const body = { name: 'P', namespace: 'https://example.com/words#', files };
        expect(createErdenProjectBody.safeParse(body).success).toBe(false);
        expect(saveErdenProjectBody.safeParse({ baseRevision: 1, files }).success).toBe(false);
    },
);

it('takes a namespace of the workspace’s own', async () => {
    const { create } = world();
    for (const namespace of ['http://example.com/a#', 'https://example.com/a', 'https://a:b@example.com/#', 'x#']) {
        expect(createErdenProjectBody.safeParse({ name: 'P', namespace }).success, namespace).toBe(false);
    }
    for (const namespace of ['https://socio.sh/ontology/analytics#', 'https://erden.sh/o/x/']) {
        expect(await refusal(create('alice', { namespace }))).toBe('400 erden.bad_request');
    }
});

it('says which file can’t be read, and where', async () => {
    const { create } = world();
    const files = { 'a.ttl': word('a'), 'b.ttl': `${word('b')}:c a` };
    await expect(create('alice', { files })).rejects.toMatchObject({
        code: 'erden.invalid',
        extra: { problems: [{ file: 'b.ttl', line: 3, code: 'syntax' }] },
    });
});

const OWL = 'http://www.w3.org/2002/07/owl#';
it.each([
    ['an import', `<https://example.com/a> <${OWL}imports> <https://example.com/b> .`],
    ['an import by any prefix', `@prefix o: <${OWL}> . <https://example.com/a> o:imports <https://example.com/b> .`],
    ['an import by a base', `@base <${OWL}> . <https://example.com/a> <#imports> <https://example.com/b> .`],
    ['an import in escapes', `<https://example.com/a> <${OWL}\\u0069mports> <https://example.com/b> .`],
    ['another word for import', `@prefix o: <${OWL}> . <https://example.com/#i> o:equivalentProperty o:imports .`],
    [
        'another shapes graph',
        '<https://example.com/a> <http://www.w3.org/ns/shacl#shapesGraph> <https://example.com/b> .',
    ],
    ['a query', '@prefix sh: <http://www.w3.org/ns/shacl#> . [] sh:sparql [ sh:select "SELECT $this WHERE {}" ] .'],
    [
        'a script',
        '@prefix sh: <http://www.w3.org/ns/shacl#> . [] sh:jsLibrary [ sh:jsLibraryURL "https://example.com/a.js" ] .',
    ],
])('takes no file with %s', (_, text) => {
    expect(fileProblem('a.ttl', text)).toMatchObject({ file: 'a.ttl', code: 'outside' });
});

it('takes ordinary words and rules, and the name of an import in a sentence', () => {
    expect(fileProblem('a.ttl', ANALYTICS_VOCABULARY)).toBeUndefined();
    // Socio's own rules use queries, which it alone may write.
    expect(fileProblem('a.shapes.ttl', ANALYTICS_SHAPES)).toMatchObject({ code: 'outside' });
    const rule = `@prefix sh: <http://www.w3.org/ns/shacl#> . @prefix : <https://example.com/words#> .
        :Rule a sh:NodeShape ; sh:targetClass :Word ; sh:property [ sh:path :of ; sh:minCount 1 ; sh:pattern "[a-z]" ] .`;
    expect(fileProblem('a.shapes.ttl', rule)).toBeUndefined();
    expect(fileProblem('a.ttl', `# owl:imports\n${word('a')}:a :says "${OWL}imports" .`)).toBeUndefined();
});

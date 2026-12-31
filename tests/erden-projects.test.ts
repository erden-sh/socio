/**
 * Erden projects kept in the workspace: who changes them, saves and archives,
 * how much a project holds, and what a file may say.
 */
import { readFileSync } from 'node:fs';

import { expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';
import words from '@socio/i18n/locales/en-US/erden.json' with { type: 'json' };
import {
    createErdenProjectBody,
    ERDEN_PROJECT_LIMITS,
    saveErdenProjectBody,
    type CreateErdenProjectBody,
    type SaveErdenProjectBody,
} from '@socio/shared/erden/api';
import { suggestedNamespace } from '@socio/shared/erden/example';

import type { ErdenChecksShape } from '../src/server/erden/contract.js';
import { fileProblem } from '../src/server/erden/files.js';
import { SqliteErdenProjects } from '../src/server/erden/infra/sqlite/projects.js';
import { filesProblems, startReader } from '../src/server/erden/reader.js';
import { ErdenProjects } from '../src/server/erden/service.js';
import { ANALYTICS_SHAPES, ANALYTICS_VOCABULARY } from '../src/server/erden/vocabulary.js';

import { testDatabase } from './helpers/test-database.js';

const word = (name: string) => `@prefix : <https://example.com/words#> .\n:${name} a :Word .\n`;

function world() {
    const db = testDatabase();
    const admins = new Set(['alice', 'ada']);
    /** Who stops being an admin right after they are next asked about. */
    const leaving = new Set<string>();
    // Each look at the clock is a minute on, so only a test that stops it meets the limit of saves.
    const clock = { now: 0, step: 60_000 };
    const check = vi.fn<ErdenChecksShape['project']>(async () => ({ status: 'passed' }));
    const service = new ErdenProjects({
        repo: new SqliteErdenProjects(sqliteData(db)),
        isAdmin: (userId) => {
            const is = admins.has(userId);
            if (leaving.delete(userId)) {
                admins.delete(userId);
            }
            return is;
        },
        names: () => new Map([['alice', 'Alice']]),
        check,
        canCheck: () => true,
        now: () => (clock.now += clock.step),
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
    return { service, create, save, admins, leaving, clock, check };
}
const refusal = (work: Promise<unknown>) =>
    work.then(
        () => 'done',
        (error: { status?: number; code?: string }) => `${error.status} ${error.code}`,
    );

it('takes a few saves a minute from each person, refused ones and new projects included', async () => {
    const { service, create, save, clock } = world();
    const { id } = await create();
    clock.step = 0;
    clock.now += 60_000;
    const stale = () => refusal(save(id, { baseRevision: 9, name: 'x' }));
    for (let n = 0; n < ERDEN_PROJECT_LIMITS.savesPerMinute; n++) {
        expect(await stale()).toBe('409 erden.conflict');
    }
    expect(await stale()).toBe('429 erden.save_limit');
    expect(await refusal(create())).toBe('429 erden.save_limit');
    expect(await refusal(save(id, { baseRevision: 1, name: 'Goods' }, 'ada'))).toBe('done');
    // Nobody in the workspace goes by that id anymore.
    expect((await service.saves(id))[0]).toMatchObject({ revision: 2, savedByName: null });
    clock.now += 60_000;
    expect(await stale()).toBe('409 erden.conflict');
});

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
        latestRevision: 3,
        createdAt: 2 * 60_000,
        updatedAt: 6 * 60_000,
        archivedAt: null,
        files: { 'a.ttl': word('changed'), 'c.shapes.ttl': word('c') },
        canEdit: false,
    });
    expect((await service.read('bob', id, 1)).files).toEqual({ 'a.ttl': word('a'), 'b.ttl': word('b') });
    expect((await service.read('bob', id, 2)).files).toEqual({ 'a.ttl': word('changed'), 'b.ttl': word('b') });
    // What was read from an earlier save can't be saved over the newer ones unseen.
    const old = await service.read('alice', id, 1);
    expect(old).toMatchObject({ revision: 1, latestRevision: 3 });
    expect(await refusal(save(id, { baseRevision: old.revision, files: old.files }))).toBe('409 erden.conflict');
    expect(await refusal(service.read('bob', id, 4))).toBe('404 erden.not_found');
    expect((await service.saves(id)).map((s) => `${s.revision} ${s.savedByName}`)).toEqual([
        '3 Alice',
        '2 Alice',
        '1 Alice',
    ]);
    // A save that changes nothing isn't one.
    expect((await save(id, { baseRevision: 3, name: 'Goods', files: { 'gone.ttl': null } })).revision).toBe(3);
});

it('says what each save did: a few of its files, the removed ones first, or what it did without any', async () => {
    const { service, create, save } = world();
    const { id } = await create('alice', { files: { 'y.ttl': word('y'), 'z.ttl': word('z') } });
    const files = { 'a.ttl': word('a'), 'b.ttl': word('b'), 'y.ttl': word('new'), 'z.ttl': null };
    await save(id, { baseRevision: 1, name: 'Goods', files });
    await save(id, { baseRevision: 2, name: 'Products' });
    await service.archive('alice', id, 3);
    await service.archive('alice', id, 4, false);
    const nothing = { files: [], moreFiles: 0 };
    expect((await service.saves(id)).map(({ revision: _, savedAt: __, savedByName: ___, ...said }) => said)).toEqual([
        { ...nothing, did: 'restored' },
        { ...nothing, did: 'archived' },
        { ...nothing, did: 'renamed' },
        {
            files: [
                { name: 'z.ttl', change: 'removed' },
                { name: 'a.ttl', change: 'added' },
                { name: 'b.ttl', change: 'added' },
            ],
            moreFiles: 1,
        },
        {
            files: [
                { name: 'y.ttl', change: 'added' },
                { name: 'z.ttl', change: 'added' },
            ],
            moreFiles: 0,
        },
    ]);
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

it('makes and saves nothing for someone who stops being an admin while their files are read', async () => {
    const { service, create, save, admins, leaving } = world();
    const { id } = await create();
    // Each is asked about before the files are read, which goes well, and again before anything is written.
    leaving.add('ada');
    expect(await refusal(create('ada'))).toBe('403 erden.forbidden');
    admins.add('ada');
    leaving.add('ada');
    const late = save(id, { baseRevision: 1, files: { 'a.ttl': word('late') } }, 'ada');
    expect(await refusal(late)).toBe('403 erden.forbidden');
    expect(leaving.size).toBe(0);
    expect(await service.list()).toMatchObject([{ id, revision: 1 }]);
});

it('checks a project as a save left it, and says what came of it', async () => {
    const { service, create, save, check } = world();
    const { id } = await create();
    await save(id, { baseRevision: 1, files: { 'b.ttl': null } });
    expect(await service.check('alice', id)).toEqual({ revision: 2, status: 'passed', problems: [], notes: [] });
    expect(check).toHaveBeenLastCalledWith({ 'a.ttl': word('a') }, 'https://example.com/words#');
    const message = 'Line 2 of a.ttl isn’t Turtle that Erden can read.';
    check.mockResolvedValueOnce({
        status: 'failed',
        problems: [{ kind: 'not_turtle', file: 'a.ttl', line: 2, message }, { message: 'Erden’s x check failed.' }],
    });
    expect(await service.check('ada', id, 1)).toEqual({
        revision: 1,
        status: 'failed',
        problems: [
            { path: '$.files["a.ttl"]', code: 'not_turtle', message, params: { file: 'a.ttl', line: 2 } },
            { path: '$.files', code: 'check_failed', message: 'Erden’s x check failed.', params: {} },
        ],
        notes: [],
    });
    const note = { kind: 'property_undeclared' as const, about: 'https://example.com/words#x', file: 'a.ttl', line: 2 };
    check.mockResolvedValueOnce({ status: 'passed', notes: [{ ...note, message: 'Nothing says.' }] });
    expect(await service.check('ada', id)).toEqual({
        revision: 2,
        status: 'passed',
        problems: [],
        notes: [
            {
                path: '$.files["a.ttl"]',
                code: 'property_undeclared',
                message: 'Nothing says.',
                params: { about: 'https://example.com/words#x', name: 'x', file: 'a.ttl', line: 2 },
            },
        ],
    });
    // Too much to check, or nothing to check it with: neither is a fault, and neither comes with one.
    check.mockResolvedValueOnce({ status: 'failed', unfinished: true, problems: [{ message: 'It took too long.' }] });
    expect(await service.check('alice', id)).toEqual({ revision: 2, status: 'unfinished', problems: [], notes: [] });
    check.mockResolvedValueOnce({ status: 'unavailable', reason: 'missing' });
    expect(await service.check('alice', id)).toEqual({ revision: 2, status: 'not_checked', problems: [], notes: [] });
    expect(await refusal(service.check('bob', id))).toBe('403 erden.forbidden');
    expect(await refusal(service.check('alice', id, 3))).toBe('404 erden.not_found');
});

it('tells everyone of the last check, and what it found only with the save it was of', async () => {
    const { service, create, save, check } = world();
    const { id } = await create();
    const listed = async () => (await service.list())[0]!.lastCheck;
    check.mockResolvedValueOnce({ status: 'unavailable', reason: 'missing' });
    await service.check('alice', id);
    check.mockResolvedValueOnce({ status: 'busy' });
    expect(await refusal(service.check('alice', id))).toBe('429 erden.check_busy');
    expect(await listed()).toBeUndefined();
    expect(await service.read('bob', id)).not.toHaveProperty('lastCheck');

    check.mockResolvedValueOnce({ status: 'failed', problems: [{ message: 'Erden’s x check failed.' }] });
    const found = await service.check('alice', id);
    const last = {
        revision: 1,
        status: 'failed',
        problems: 1,
        savedAt: expect.any(Number),
        checkedAt: expect.any(Number),
    };
    expect(await listed()).toEqual(last);
    const read = await service.read('bob', id);
    expect(read).toMatchObject({ lastCheck: last, check: found });
    expect(read.check!.checkedAt).toBeGreaterThan(read.check!.savedAt);
    expect((await service.saves(id))[0]!.savedAt).toBe(read.check!.savedAt);

    // After any later save, a rename too, it is still of the one before.
    await save(id, { baseRevision: 1, name: 'Goods' });
    expect(await listed()).toEqual(last);
    const newest = await service.read('bob', id);
    expect(newest).toMatchObject({ latestRevision: 2, lastCheck: last });
    expect(newest).not.toHaveProperty('check');
    expect(await service.read('bob', id, 1)).toMatchObject({ latestRevision: 2, lastCheck: last, check: found });
});

it('says where in the files a problem’s word stands, and gives a rule’s own words', async () => {
    const { service, create, check } = world();
    const { id } = await create('alice', {
        files: {
            'a.ttl': `${word('a')}:b :madeOf :a .\n`,
            'a.shapes.ttl': `# :a\n@prefix : <https://example.com/words#> .\n:R <https://example.com/of> :Gone .\n`,
        },
    });
    const at = (name: string) => `https://example.com/words#${name}`;
    check.mockResolvedValueOnce({
        status: 'failed',
        problems: [
            { kind: 'rule_broken', about: at('a'), rule: at('R'), message: 'Say more.' },
            { kind: 'rule_untested', rule: at('R'), message: 'No example.' },
            { kind: 'term_unknown', about: 'https://other.example/x', message: 'Unknown.' },
        ],
        notes: [{ kind: 'class_undeclared', about: at('Gone'), rule: at('R'), message: 'Gone.' }],
    });
    const { problems, notes } = await service.check('alice', id);
    expect(problems).toEqual([
        {
            path: '$.files["a.ttl"]',
            code: 'rule_broken',
            message: 'Say more.',
            params: { about: at('a'), name: 'a', rule: at('R'), why: 'Say more.', file: 'a.ttl', line: 2 },
        },
        {
            path: '$.files["a.shapes.ttl"]',
            code: 'rule_untested',
            message: 'No example.',
            params: { name: 'R', rule: at('R'), file: 'a.shapes.ttl', line: 3 },
        },
        {
            path: '$.files',
            code: 'term_unknown',
            message: 'Unknown.',
            params: { about: 'https://other.example/x', name: 'x' },
        },
    ]);
    expect(notes[0]!.params).toMatchObject({ name: 'Gone', file: 'a.shapes.ttl', line: 3 });
});

it('gives the reason a rule can’t be read by itself, for a sentence in any language', async () => {
    const { service, create, check } = world();
    const { id } = await create();
    const problem = {
        kind: 'rule_invalid',
        why: 'minCount is no number.',
        message: 'A rule can’t be read: minCount is no number.',
    } as const;
    check.mockResolvedValueOnce({ status: 'failed', problems: [problem] });
    const [told] = (await service.check('alice', id)).problems;
    expect(told).toMatchObject({ message: problem.message, params: { why: problem.why } });
    expect(words.problems.rule_invalid.replace('{{why}}', String(told!.params!.why))).toBe(problem.message);
});

it('has words for every problem', () => {
    const runner = readFileSync('src/server/erden/contract.ts', 'utf8');
    const kinds = /ProblemKind =([^;]+);/
        .exec(runner)![1]!
        .match(/'(\w+)'/g)!
        .map((kind) => kind.slice(1, -1));
    const reading = ['files.ts', 'reader.ts'].flatMap((file) =>
        [...readFileSync(`src/server/erden/${file}`, 'utf8').matchAll(/'(turtle_\w+)'/g)].map((match) => match[1]!),
    );
    expect(Object.keys(words.problems).sort()).toEqual(
        [...new Set([...kinds, ...reading, 'check_failed', 'unknown'])].sort(),
    );
});

it('checks one project at a time for each person, and a few a minute', async () => {
    const { service, create, check, clock } = world();
    const { id } = await create();
    clock.step = 0;
    let done!: () => void;
    check.mockImplementationOnce(() => new Promise((resolve) => (done = () => resolve({ status: 'passed' }))));
    const first = service.check('alice', id);
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    expect(await refusal(service.check('alice', id))).toBe('429 erden.check_busy');
    expect(await refusal(service.check('ada', id))).toBe('done');
    done();
    await first;
    check.mockResolvedValueOnce({ status: 'busy' });
    expect(await refusal(service.check('alice', id))).toBe('429 erden.check_busy');
    for (let n = 2; n < ERDEN_PROJECT_LIMITS.checksPerMinute; n++) {
        expect(await refusal(service.check('alice', id))).toBe('done');
    }
    expect(await refusal(service.check('alice', id))).toBe('429 erden.check_limit');
    clock.now += 60_000;
    expect(await refusal(service.check('alice', id))).toBe('done');
});

it('archives a project whole, and brings it back', async () => {
    const { service, create, save } = world();
    const { id } = await create();
    expect(await service.archive('ada', id, 1)).toMatchObject({ revision: 2, archivedAt: 3 * 60_000 });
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
    expect(await refusal(create())).toBe('409 erden.project_limit');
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
    for (const namespace of [
        'https://socio.sh/ontology/analytics#',
        'https://www.socio.sh/x#',
        'https://erden.sh/o/x/',
        'https://a.erden.sh/x#',
    ]) {
        expect(await refusal(create('alice', { namespace }))).toBe('400 erden.namespace_taken');
    }
    // What the page suggests on a workspace that Socio hosts.
    const namespace = suggestedNamespace('acme.socio.sh', 'Acme words');
    expect(await create('alice', { namespace })).toMatchObject({
        namespace: 'https://acme.socio.sh/erden/acme-words#',
    });
});

it('says which file can’t be read, and where', async () => {
    const { create } = world();
    const files = { 'a.ttl': word('a'), 'b.ttl': `${word('b')}:c a` };
    await expect(create('alice', { files })).rejects.toMatchObject({
        code: 'erden.invalid',
        extra: {
            // One shape for every checker's problems: `SpecProblem`.
            problems: [
                {
                    path: '$.files["b.ttl"]',
                    code: 'turtle_syntax',
                    message: 'Line 3 of b.ttl isn’t Turtle that can be read.',
                    params: { file: 'b.ttl', line: 3 },
                },
            ],
        },
    });
});

const digits = (bytes: number) => `<a:> <a:> ${'1'.repeat(bytes)}`;

/** The longest this thread was held while `work` went on, in ms. */
async function held(work: () => Promise<unknown>) {
    let longest = 0;
    let before = performance.now();
    const beat = () => {
        longest = Math.max(longest, performance.now() - before);
        before = performance.now();
    };
    const timer = setInterval(beat, 10);
    await work();
    clearInterval(timer);
    beat();
    return longest;
}

it('stops reading a file that would take minutes, and the server carries on meanwhile', async () => {
    const { service, create, save } = world();
    const { id } = await create();
    const files = { 'b.ttl': word('b'), 'slow.ttl': digits(ERDEN_PROJECT_LIMITS.fileBytes - 10) };
    const longest = await held(() =>
        expect(save(id, { baseRevision: 1, files })).rejects.toMatchObject({
            code: 'erden.invalid',
            extra: { problems: [{ path: '$.files["slow.ttl"]', code: 'turtle_too_complex' }] },
        }),
    );
    expect(longest).toBeLessThan(1_000);
    // On this thread, a much smaller one already holds it: what is measured above would show.
    const small = digits(24_000);
    const here = await held(async () => fileProblem('a.ttl', small));
    expect(here).toBeGreaterThan(longest);
    expect((await service.read('alice', id)).revision).toBe(1);
    expect(await refusal(save(id, { baseRevision: 1, files: { 'b.ttl': word('c') } }))).toBe('done');
}, 40_000);

it('refuses a file that needs too much memory, and one that is too slow, each for its own reason', async () => {
    const up = `@base <http://a/${'b/'.repeat(64 * 1024)}> .\n<> <> <>${',<../a>'.repeat(15_000)}.`;
    const how: string[] = [];
    const ended = (end: string) => void how.push(end);
    const tooComplex = [{ code: 'turtle_too_complex' }];
    // With two minutes to spend, only its memory can stop it.
    expect(await filesProblems({ 'a.ttl': up }, { readMs: 120_000, ended })).toMatchObject(tooComplex);
    expect(await filesProblems({ 'a.ttl': up }, { readMs: 1, ended })).toMatchObject(tooComplex);
    expect(await filesProblems({ 'a.ttl': '' }, { ended })).toEqual([]);
    expect(how).toEqual(['died', 'slow', 'answered']);
    // The same process, and what it says as it ends: its own limit stopped it, not the machine's.
    const child = startReader('pipe');
    expect(child.spawnargs).toContain('--max-old-space-size=256');
    let said = '';
    child.stderr!.on('data', (chunk) => (said = (said + chunk).slice(-20_000)));
    child.send({ files: { 'a.ttl': up } });
    const signal = await new Promise((resolve) => child.once('close', (_, by) => resolve(by)));
    expect(signal).toBe('SIGABRT');
    expect(said).toContain('JavaScript heap out of memory');
}, 150_000);

it('reads one save at a time, lets eight wait and refuses the rest', async () => {
    const all = await Promise.all(Array.from({ length: 11 }, () => filesProblems({ 'a.ttl': '' }).catch(String)));
    expect(all.map(Array.isArray)).toEqual([...Array(9).fill(true), false, false]);
    expect(await filesProblems({ 'a.ttl': '' })).toEqual([]);
}, 60_000);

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
    expect(fileProblem('a.ttl', text)).toMatchObject({ path: '$.files["a.ttl"]', code: 'turtle_outside' });
});

it('takes ordinary words and rules, and the name of an import in a sentence', () => {
    expect(fileProblem('a.ttl', ANALYTICS_VOCABULARY)).toBeUndefined();
    // Socio's own rules use queries, which it alone may write.
    expect(fileProblem('a.shapes.ttl', ANALYTICS_SHAPES)).toMatchObject({ code: 'turtle_outside' });
    const rule = `@prefix sh: <http://www.w3.org/ns/shacl#> . @prefix : <https://example.com/words#> .
        :Rule a sh:NodeShape ; sh:targetClass :Word ; sh:property [ sh:path :of ; sh:minCount 1 ; sh:pattern "[a-z]" ] .`;
    expect(fileProblem('a.shapes.ttl', rule)).toBeUndefined();
    expect(fileProblem('a.ttl', `# owl:imports\n${word('a')}:a :says "${OWL}imports" .`)).toBeUndefined();
});

const PEN = '@prefix : <https://example.com/words#> .\n:Pen a <http://www.w3.org/2002/07/owl#Class> .\n';
const PENS = `@prefix : <https://example.com/words#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
:Pen rdfs:label "pen" ; rdfs:comment "Writes." . # Ada
:Ink rdfs:label "ink" ; rdfs:comment "Flows." .
`;
const meaning = (name: string, was: string, now: string, revision = 1) => ({
    revision,
    iri: `https://example.com/words#${name}`,
    meaning: { was: { text: was }, now },
});

it('saves a changed meaning on top of what others changed, unless they changed the same text', async () => {
    const { service, create, save } = world();
    const { id } = await create('alice', { files: { 'a.ttl': PENS, 'b.ttl': word('b') } });
    // At the same moment, in the same file: each is a save of its own.
    const both = [
        service.writeWord('alice', id, meaning('Pen', 'Writes.', 'Writes well.'), ['en']),
        service.writeWord('ada', id, meaning('Ink', 'Flows.', 'Flows fast.'), ['en']),
        save(id, { baseRevision: 1, files: { 'b.ttl': null } }).catch(() => undefined),
    ];
    await Promise.all(both);
    const { files, revision } = await service.read('alice', id);
    expect(files['a.ttl']).toBe(PENS.replace('Writes.', 'Writes well.').replace('Flows.', 'Flows fast.'));
    expect((await service.saves(id)).length).toBe(revision);
    expect(revision).toBeGreaterThanOrEqual(3);

    expect(await refusal(service.writeWord('ada', id, meaning('Pen', 'Writes.', 'Draws.'), ['en']))).toBe(
        '409 erden.word_changed',
    );
    // The same text again is no save.
    expect(
        (await service.writeWord('ada', id, meaning('Pen', 'Writes well.', 'Writes well.', revision), ['en'])).revision,
    ).toBe(revision);
    await save(id, { baseRevision: revision, files: { 'a.ttl': `${files['a.ttl']}:Pen rdfs:comment "Draws." .\n` } });
    const unsure = service.writeWord('ada', id, meaning('Pen', 'Writes well.', 'Writes.', revision), ['en']);
    await expect(unsure).rejects.toMatchObject({
        code: 'erden.word_in_files',
        extra: { params: { file: 'a.ttl', line: 3 } },
    });
});

it('changes a text only in the file it was in at the revision that was read', async () => {
    const { service, create, save } = world();
    const copies = { 'a.ttl': PENS, 'b.ttl': PENS };
    const { id } = await create('alice', { files: copies });
    await save(id, { baseRevision: 1, files: { 'a.ttl': null } });
    const change = (revision: number) =>
        service.writeWord('alice', id, meaning('Pen', 'Writes.', 'Draws.', revision), ['en']);
    expect(await refusal(change(1))).toBe('409 erden.word_changed');
    expect(await refusal(change(3))).toBe('404 erden.not_found');
    expect((await service.read('alice', id)).files).toEqual({ 'b.ttl': PENS });
    // Read again, it is the other file's that shows.
    expect((await change(2)).files).toEqual({ 'b.ttl': PENS.replace('Writes.', 'Draws.') });
});

it('adds a text only in the file the word was in at the revision that was read', async () => {
    const { service, create, save } = world();
    const { id } = await create('alice', { files: { 'a.ttl': PEN, 'b.ttl': PEN } });
    await save(id, { baseRevision: 1, files: { 'a.ttl': null } });
    const add = (part: 'label' | 'meaning', revision: number) => {
        const iri = 'https://example.com/words#Pen';
        return service.writeWord('alice', id, { revision, iri, [part]: { was: null, now: 'New.' } }, ['en']);
    };
    expect(await refusal(add('label', 1))).toBe('409 erden.word_changed');
    expect(await refusal(add('meaning', 1))).toBe('409 erden.word_changed');
    expect((await service.read('alice', id)).files).toEqual({ 'b.ttl': PEN });
    expect((await add('label', 2)).files['b.ttl']).toContain('"New."@en');
});

it('changes a word for admins, in a project in use, a few times a minute, and says when it goes on', async () => {
    const { service, create, clock } = world();
    const { id } = await create('alice', { files: { 'a.ttl': PENS } });
    const change = () => service.writeWord('alice', id, meaning('Pen', 'Writes.', 'Draws.'), ['en']);
    expect(await refusal(service.writeWord('bob', id, meaning('Pen', 'Writes.', 'Draws.'), ['en']))).toBe(
        '403 erden.forbidden',
    );
    expect(await refusal(service.writeWord('alice', 'none', meaning('Pen', 'Writes.', 'Draws.'), ['en']))).toBe(
        '404 erden.not_found',
    );
    await service.archive('alice', id, 1);
    expect(await refusal(change())).toBe('409 erden.archived');
    await service.archive('alice', id, 2, false);
    clock.now += 60_000;
    clock.step = 0;
    for (let i = 0; i < ERDEN_PROJECT_LIMITS.savesPerMinute; i++) {
        await change().catch(() => undefined);
    }
    clock.now += 20_500;
    await expect(change()).rejects.toMatchObject({ code: 'erden.save_limit', extra: { params: { seconds: 40 } } });
    clock.now += 39_500;
    expect(await refusal(change())).toBe('409 erden.word_changed');
});

it('adds words that two people write at once, each once', async () => {
    const { service, create } = world();
    const { id } = await create('alice', { files: {} });
    const add = (who: string, label: string) => service.addWord(who, id, { label, meaning: 'Means this.' }, ['en']);
    const answers = await Promise.all([
        refusal(add('alice', 'pen')),
        refusal(add('ada', 'ink')),
        refusal(add('ada', 'Pen')),
    ]);
    expect(answers.sort()).toEqual(['409 erden.word_taken', 'done', 'done']);
    const { files, revision } = await service.read('alice', id);
    expect(revision).toBe(3);
    expect(Object.keys(files)).toEqual(['words.ttl']);
    expect(files['words.ttl']!.match(/ a owl:Class/g)).toHaveLength(2);
    const { iri, project } = await add('alice', 'nib');
    expect([iri, project.revision]).toEqual(['https://example.com/words#Nib', 4]);
    await expect(add('alice', 'NIB')).rejects.toMatchObject({ extra: { params: { iri } } });
    expect(await refusal(add('bob', 'cap'))).toBe('403 erden.forbidden');
    await service.archive('alice', id, 4);
    expect(await refusal(add('alice', 'cap'))).toBe('409 erden.archived');
});

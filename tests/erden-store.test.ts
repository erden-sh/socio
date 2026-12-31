/**
 * Erden projects' storage: the tables, saves that overwrite nothing and only
 * happen at the revision they started from, and what stays when a person is purged.
 */
import { expect, it } from 'vitest';

import { schemaDrift } from '@socio/data/drift';
import { sqliteData } from '@socio/data/open';

import { SqliteErdenProjects } from '../src/server/erden/infra/sqlite/projects.js';
import { erdenTables } from '../src/server/erden/infra/sqlite/schema.js';
import { applyPurgeRows, planPurge } from '../src/server/purge/purge.js';

import { testDatabase } from './helpers/test-database.js';

function store() {
    const db = testDatabase();
    const data = sqliteData(db);
    return { db, data, repo: new SqliteErdenProjects(data) };
}
const file = (name: string, change: string) => ({ name, change });
const project = (id = 'p1') => ({
    id,
    name: 'Products',
    namespace: 'https://example.com/words#',
    files: { 'a.ttl': 'a', 'b.ttl': 'b' },
});

it('keeps its tables as the Drizzle mirror says', () => {
    expect(schemaDrift(store().db, erdenTables)).toEqual([]);
});

it('reads a project as it was at each save, and stores only what each one changed', async () => {
    const { db, repo } = store();
    await repo.insert(project('other'), 'bob', 1);
    await repo.insert(project(), 'alice', 1);
    expect(await repo.change('p1', 1, { files: { 'a.ttl': 'a2' } }, 'ada', 2)).toBe(true);
    expect(await repo.change('p1', 2, { name: 'Goods', files: { 'b.ttl': null, 'c.ttl': '' } }, 'alice', 3)).toBe(true);
    expect(await repo.files('p1', 1)).toEqual({ 'a.ttl': 'a', 'b.ttl': 'b' });
    expect(await repo.files('p1', 2)).toEqual({ 'a.ttl': 'a2', 'b.ttl': 'b' });
    expect(await repo.files('p1', 3)).toEqual({ 'a.ttl': 'a2', 'c.ttl': '' });
    expect(await repo.files('other', 3)).toEqual({ 'a.ttl': 'a', 'b.ttl': 'b' });
    expect(await repo.get('p1')).toMatchObject({ name: 'Goods', revision: 3, createdBy: 'alice', updatedAt: 3 });
    expect(await repo.saves('p1', 2)).toEqual([
        {
            revision: 3,
            savedBy: 'alice',
            savedAt: 3,
            did: null,
            files: [file('b.ttl', 'removed'), file('c.ttl', 'added')],
        },
        { revision: 2, savedBy: 'ada', savedAt: 2, did: null, files: [file('a.ttl', 'changed')] },
    ]);
    const count = db.prepare("SELECT count(*) AS n FROM erden_project_files WHERE project='p1'").get();
    expect({ ...count }).toEqual({ n: 5 });
    // One that came back after it was taken out.
    await repo.change('p1', 3, { files: { 'b.ttl': 'again' } }, 'alice', 4);
    expect((await repo.files('p1', 4))['b.ttl']).toBe('again');
    expect((await repo.saves('p1', 1))[0]!.files).toEqual([file('b.ttl', 'added')]);
    // A version that doesn't know the column notes nothing.
    db.exec("INSERT INTO erden_project_saves(project, revision, savedBy, savedAt) VALUES ('p1', 5, 'ada', 5)");
    expect((await repo.saves('p1', 1))[0]).toMatchObject({ revision: 5, did: null, files: [] });
});

it('changes a project only at the revision the change started from', async () => {
    const { repo } = store();
    await repo.insert(project(), 'alice', 1);
    const both = await Promise.all(
        ['x', 'y'].map((text) => repo.change('p1', 1, { files: { 'a.ttl': text } }, 'alice', 2)),
    );
    expect(both).toEqual([true, false]);
    expect((await repo.files('p1', 2))['a.ttl']).toBe('x');
    expect(await repo.saves('p1', 9)).toHaveLength(2);
    expect(await repo.change('nothing', 1, { name: 'x' }, 'alice', 2)).toBe(false);
});

it('keeps the last check of a project, never an older save’s or one that couldn’t finish in its place', async () => {
    const { db, repo } = store();
    await repo.insert(project('other'), 'bob', 1);
    await repo.insert(project(), 'alice', 10);
    await repo.change('p1', 1, { files: { 'a.ttl': 'a2' } }, 'ada', 20);
    const problem = { path: '$.files', code: 'check_failed', message: 'No.', params: {} };
    const keep = (revision: number, status: 'passed' | 'failed' | 'unfinished', checkedAt: number) =>
        repo.keepCheck('p1', {
            revision,
            status,
            checkedAt,
            problems: status === 'failed' ? [problem] : [],
            notes: [],
        });
    const kept = async () => (await repo.lastChecks()).get('p1');
    expect(await repo.lastChecks()).toEqual(new Map());
    await keep(1, 'passed', 30);
    expect(await kept()).toEqual({ revision: 1, savedAt: 10, checkedAt: 30, status: 'passed', problems: 0 });
    // A later save that couldn't be checked to the end is still the last one checked.
    await keep(2, 'unfinished', 40);
    expect(await kept()).toMatchObject({ revision: 2, savedAt: 20, status: 'unfinished' });
    await keep(2, 'failed', 50);
    expect(await kept()).toMatchObject({ checkedAt: 50, status: 'failed', problems: 1 });
    await keep(2, 'unfinished', 60);
    await keep(1, 'passed', 70);
    expect(await kept()).toMatchObject({ revision: 2, checkedAt: 50, status: 'failed' });
    expect(await repo.checkOf('p1', 2)).toMatchObject({ savedAt: 20, checkedAt: 50, problems: [problem], notes: [] });
    expect(await repo.checkOf('p1', 1)).toBeUndefined();
    expect(await repo.lastChecks('other')).toEqual(new Map());
    // A version that doesn't know the table saves as ever, and the check stays what it was: of the save before.
    await repo.change('p1', 2, { name: 'Goods' }, 'ada', 80);
    expect(await kept()).toMatchObject({ revision: 2 });
    expect({ ...db.prepare('SELECT count(*) AS n FROM erden_project_checks').get() }).toEqual({ n: 1 });
});

it('keeps a check that ends while something else is being written, whatever comes of that', async () => {
    const { data, repo } = store();
    await repo.insert(project(), 'alice', 1);
    let stop = () => {};
    let begun = () => {};
    const open = new Promise<void>((resolve) => (begun = resolve));
    const other = data.uow.run(
        async () => {
            begun();
            await new Promise<void>((_, reject) => (stop = () => reject(new Error('stop'))));
        },
        { label: 'other' },
    );
    await open;
    const kept = repo.keepCheck('p1', { revision: 1, status: 'passed', checkedAt: 2, problems: [], notes: [] });
    // Time to join the other one, if it would.
    await new Promise((resolve) => setImmediate(resolve));
    stop();
    await expect(other).rejects.toThrow('stop');
    await kept;
    expect(await repo.checkOf('p1', 1)).toMatchObject({ status: 'passed', checkedAt: 2 });
});

it('leaves nothing of a save that fails', async () => {
    const { data, repo } = store();
    await repo.insert(project(), 'alice', 1);
    const failed = repo.together(async () => {
        await repo.change('p1', 1, { files: { 'a.ttl': 'x' } }, 'alice', 2);
        throw new Error('stop');
    });
    await expect(failed).rejects.toThrow('stop');
    await data.uow.run(async () => undefined, { label: 'wait' });
    expect(await repo.get('p1')).toMatchObject({ revision: 1 });
    expect(await repo.files('p1', 9)).toEqual(project().files);
});

it('records who archived a project, and forgets it when it is brought back', async () => {
    const { repo } = store();
    await repo.insert(project(), 'alice', 1);
    await repo.change('p1', 1, { archivedAt: 2 }, 'ada', 2);
    expect(await repo.get('p1')).toMatchObject({ archivedAt: 2, archivedBy: 'ada', revision: 2 });
    await repo.change('p1', 2, { archivedAt: null }, 'alice', 3);
    expect(await repo.get('p1')).toMatchObject({ archivedAt: null, archivedBy: null, name: 'Products' });
    expect((await repo.all()).map((p) => p.id)).toEqual(['p1']);
});

it('stays whole for the workspace when who made it is purged', async () => {
    const { db, repo } = store();
    const person = db.prepare(
        "INSERT INTO users (id, name, role, createdAt, lastSeenAt) VALUES (?, ?, 'member', 1, 1)",
    );
    person.run('alice', 'Alice');
    person.run('ada', 'Ada');
    await repo.insert(project(), 'alice', 1);
    await repo.change('p1', 1, { archivedAt: 2 }, 'alice', 2);
    const before = await repo.get('p1');
    const list = { users: ['alice'] };
    const options = { userDataDir: '/nonexistent', tenantId: 'main', protect: ['ada'] };
    const plan = planPurge(db, list, options);
    expect(plan.refusals).toEqual([]);
    for (const [table, column, rows] of [
        ['erden_projects', 'createdBy', 1],
        ['erden_projects', 'archivedBy', 1],
        ['erden_project_saves', 'savedBy', 2],
    ] as const) {
        expect(plan.kept).toContainEqual({ table, column, rows });
    }
    applyPurgeRows(db, list, plan, options);
    expect(db.prepare('SELECT id FROM users').all()).toEqual([{ id: 'ada' }]);
    // Another admin goes on with it.
    expect(await repo.get('p1')).toEqual(before);
    expect(await repo.files('p1', 2)).toEqual(project().files);
    expect(await repo.change('p1', 2, { archivedAt: null, files: { 'a.ttl': 'ada' } }, 'ada', 3)).toBe(true);
});

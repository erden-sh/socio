import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CreatedDataApiToken } from '@socio/shared/dataspace/api-tokens';
import {
    INTAKE_ATTACHMENTS_PER_ROW,
    type CreatedIntakeToken,
    type IntakeTokenList,
} from '@socio/shared/dataspace/intake-tokens';
import { ISSUE_ATTACHMENT_MAX_BYTES } from '@socio/shared/issues/issue-types';
import type { User } from '@socio/shared/types';

import { cardBody, cardTitle, escapeMarkdown, plainValue } from '../src/server/dataspace/intake-cards.js';
import { CARD_RETRY_MS, type IntakeCardFiler } from '../src/server/dataspace/intake-tokens.js';

import { cleanup, world } from './helpers/plugin-world.js';

// Intake tokens: an admin's insert-only token for one table of one company
// dataset (a website form's), with no expiry unless given, its own
// rows-a-minute budget, and an optional board card for each new row.

afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const TABLE = {
    table: 'inquiries',
    columns: [
        { name: 'id', type: 'TEXT', primaryKey: true },
        { name: 'org_name', type: 'TEXT' },
        { name: 'person_name', type: 'TEXT' },
        { name: 'message', type: 'TEXT' },
        { name: 'status', type: 'TEXT' },
    ],
};
const CARD = { titleTemplate: 'Sponsor inquiry: {org_name} ({person_name})', labels: ['needs-decision'] };

async function setup() {
    const f = await world();
    const alice = await f.as('alice');
    const bob = await f.as('bob');
    // A company dataset with two tables, and a second dataset, made with an admin's data API token.
    const made = await alice('/data/api-tokens', 'POST', {
        name: 'Setup',
        scopes: ['data:read', 'data:write', 'data:admin'],
    });
    const admin = f.withToken((made.body as unknown as CreatedDataApiToken).token);
    const dataset = async (name: string) => {
        const created = await admin('/data/datasets', 'POST', { name });
        expect(created.status, JSON.stringify(created.body)).toBe(201);
        return String(created.body.id);
    };
    const sponsors = await dataset('Sponsors');
    const other = await dataset('Other');
    expect((await admin(`/data/datasets/${sponsors}/tables`, 'POST', TABLE)).status).toBe(200);
    expect(
        (
            await admin(`/data/datasets/${sponsors}/tables`, 'POST', {
                table: 'notes',
                columns: [{ name: 'id', type: 'TEXT', primaryKey: true }],
            })
        ).status,
    ).toBe(200);
    expect((await admin(`/data/datasets/${other}/tables`, 'POST', TABLE)).status).toBe(200);
    const make = async (body: Record<string, unknown> = {}) => {
        const response = await alice('/data/intake-tokens', 'POST', {
            name: 'Website form',
            datasetId: sponsors,
            table: 'inquiries',
            ...body,
        });
        expect(response.status, JSON.stringify(response.body)).toBe(201);
        const created = response.body as unknown as CreatedIntakeToken;
        return { ...created, api: f.withToken(created.token) };
    };
    const rowsPath = `/data/datasets/${sponsors}/tables/inquiries/rows`;
    const rows = async () =>
        (
            await admin(`/data/datasets/${sponsors}/query`, 'POST', {
                sql: 'SELECT id, org_name, status FROM inquiries ORDER BY id',
            })
        ).body.rows as Array<[string, string | null, string | null]>;
    const rowObjects = async () => (await rows()).map(([id, org_name, status]) => ({ id, org_name, status }));
    const lines = () =>
        f.workspace.db
            .prepare(
                "SELECT actor, action, targetId, detail FROM workspace_audit WHERE targetKind='intake_token' ORDER BY id",
            )
            .all() as Array<{ actor: string; action: string; targetId: string; detail: string }>;
    const issues = async () => {
        const list = (await alice('/issues')).body as unknown as { issues?: unknown[] } | unknown[];
        const items = (Array.isArray(list) ? list : (list.issues ?? [])) as Array<{
            number: number;
            title: string;
            body?: string;
            labels: string[];
            reporterId: string;
        }>;
        return items;
    };
    const issueBody = async (number: number) =>
        ((await alice(`/issues/${number}`)).body as { issue?: { body: string }; body?: string }).issue?.body ??
        ((await alice(`/issues/${number}`)).body as { body?: string }).body;
    return { f, alice, bob, admin, sponsors, other, make, rowsPath, rows: rowObjects, lines, issues, issueBody };
}

describe('making, listing and revoking', () => {
    it('lets admins alone make one for a company table, shown once, kept as a hash, with no expiry', async () => {
        const { f, alice, bob, make, sponsors, lines } = await setup();
        expect((await bob('/data/intake-tokens')).status).toBe(403);
        expect(
            (await bob('/data/intake-tokens', 'POST', { name: 'x', datasetId: sponsors, table: 'inquiries' })).status,
        ).toBe(403);
        const made = await make();
        expect(made.token).toMatch(/^cbdt_in_[A-Za-z0-9_-]{40,}$/);
        expect(made.intakeToken).toMatchObject({
            name: 'Website form',
            datasetId: sponsors,
            datasetName: 'Sponsors',
            table: 'inquiries',
            rowsPerMinute: 60,
            expiresAt: null,
            card: null,
            createdBy: 'alice',
        });
        const stored = JSON.stringify(f.workspace.db.prepare('SELECT * FROM data_intake_tokens').all());
        expect(stored).not.toContain(made.token.slice('cbdt_in_'.length));
        const list = (await alice('/data/intake-tokens')).body as unknown as IntakeTokenList;
        expect(list.tokens.map((token) => token.id)).toEqual([made.intakeToken.id]);
        expect(list.targets.map((target) => [target.name, target.tables])).toEqual([
            ['Other', ['inquiries']],
            ['Sponsors', ['inquiries', 'notes']],
        ]);
        expect(JSON.stringify(list)).not.toContain(made.token);
        // An optional expiry.
        const dated = await make({ name: 'Dated', days: 30 });
        expect(dated.intakeToken.expiresAt! - dated.intakeToken.createdAt).toBe(30 * 86_400_000);
        // Revoked: refused at once.
        expect(
            (await made.api(`/data/datasets/${sponsors}/tables/inquiries/rows`, 'POST', { rows: [{ id: 'a' }] }))
                .status,
        ).toBe(200);
        expect((await bob(`/data/intake-tokens/${made.intakeToken.id}`, 'DELETE')).status).toBe(403);
        const revoked = await alice(`/data/intake-tokens/${made.intakeToken.id}`, 'DELETE');
        expect(revoked.body).toMatchObject({ revokedBy: 'alice' });
        expect(
            (await made.api(`/data/datasets/${sponsors}/tables/inquiries/rows`, 'POST', { rows: [{ id: 'b' }] }))
                .status,
        ).toBe(401);
        expect(lines().map((line) => [line.actor, line.action, line.targetId])).toEqual([
            ['alice', 'create', made.intakeToken.id],
            ['alice', 'create', dated.intakeToken.id],
            [`token:${made.intakeToken.id}`, 'use', made.intakeToken.id],
            ['alice', 'revoke', made.intakeToken.id],
        ]);
        expect(lines()[0]!.detail).toBe('“Website form”: insert into Sponsors.inquiries; no expiry; 60 rows a minute');
        expect(lines()[2]!.detail).toContain('made by alice: 1 request(s)');
        expect(lines()[2]!.detail).toContain('1 row(s) added, 0 already there');
        expect(JSON.stringify(lines())).not.toContain(made.token);
    });

    it('refuses a dataset out of reach, a missing table, and a template naming no column', async () => {
        const { alice, sponsors } = await setup();
        const make = (body: Record<string, unknown>) =>
            alice('/data/intake-tokens', 'POST', { name: 'x', datasetId: sponsors, table: 'inquiries', ...body });
        expect((await make({ datasetId: 'nope' })).status).toBe(404);
        expect((await make({ table: 'missing' })).status).toBe(404);
        expect((await make({ card: { titleTemplate: 'Inquiry {nope}' } })).status).toBe(400);
        expect((await make({ days: 0 })).status).toBe(400);
        expect((await make({ rowsPerMinute: 0 })).status).toBe(400);
        expect((await make({ card: { titleTemplate: 'Inquiry {org_name}', labels: ['made-up'] } })).status).toBe(400);
        expect((await make({ card: CARD })).status).toBe(201);
    });

    it('stops once it expires, and for good once its maker is no longer an active admin', async () => {
        const { f, make, rowsPath, lines } = await setup();
        const dated = await make({ days: 1 });
        f.workspace.db
            .prepare('UPDATE data_intake_tokens SET expiresAt=? WHERE id=?')
            .run(Date.now() - 1, dated.intakeToken.id);
        expect((await dated.api(rowsPath, 'POST', { rows: [{ id: 'a' }] })).status).toBe(401);
        const demoted = await make({ name: 'Demoted' });
        const people: { list: User[] } = {
            list: [
                { id: 'alice', name: 'Alice', role: 'member' },
                { id: 'bob', name: 'Bob', role: 'member' },
            ],
        };
        f.platform.data.useActiveUsers(() => people.list);
        expect((await demoted.api(rowsPath, 'POST', { rows: [{ id: 'b' }] })).status).toBe(401);
        people.list = [{ id: 'alice', name: 'Alice', role: 'admin' }, people.list[1]!];
        expect((await demoted.api(rowsPath, 'POST', { rows: [{ id: 'c' }] })).status).toBe(401);
        expect(
            f.workspace.db.prepare('SELECT revokedBy FROM data_intake_tokens WHERE id=?').get(demoted.intakeToken.id),
        ).toEqual({ revokedBy: 'system' });
        // A deactivation revokes them at once, with the data API tokens.
        const third = await make({ name: 'Third' });
        expect(f.platform.data.revokeApiTokensMadeBy('alice', 'bob')).toContain('Third');
        expect((await third.api(rowsPath, 'POST', { rows: [{ id: 'd' }] })).status).toBe(401);
        expect(
            lines()
                .filter((line) => line.action === 'revoke')
                .map((line) => line.actor),
        ).toEqual([
            'system',
            // The expired one too: revoked for good, with the rest.
            'bob',
            'bob',
        ]);
    });
});

describe('insert only, into its one table', () => {
    it('names in a file field only files uploaded to its own dataset (CB-451)', async () => {
        const { f, admin, make, sponsors, other, rowsPath, rows } = await setup();
        expect(
            (
                await admin(`/data/datasets/${sponsors}/tables/inquiries/fields/message`, 'PUT', {
                    schema: 1,
                    kind: 'file',
                    settings: {},
                    baseVersion: 0,
                })
            ).status,
        ).toBe(200);
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
        const upload = (datasetId: string) =>
            f.platform.data.uploadDatasetFile('alice', datasetId, { fileName: 'a.png', body: async () => png });
        const foreign = (await upload(other)).file.id;
        const own = (await upload(sponsors)).file.id;
        const { api } = await make();
        for (const message of ['f_unknown', foreign, [own, foreign]]) {
            const refused = await api(rowsPath, 'POST', { rows: [{ id: 'f1', message }] });
            expect([refused.status, refused.body.code]).toEqual([400, 'dataspace.file_not_in_dataset']);
        }
        expect(await rows()).toEqual([]);
        expect((await api(rowsPath, 'POST', { rows: [{ id: 'f2', message: own }] })).status).toBe(200);
    });

    it('refuses reads, updates, deletes, schema, other tables, other datasets and every other route', async () => {
        const { make, sponsors, other, rowsPath, rows } = await setup();
        const { api } = await make();
        expect((await api(rowsPath, 'POST', { rows: [{ id: 'r1', org_name: 'Example Org' }] })).status).toBe(200);
        const refused: Array<[string, string, unknown?]> = [
            ['GET', '/data/datasets'],
            ['GET', `/data/datasets/${sponsors}`],
            ['GET', '/data/usage'],
            ['POST', `/data/datasets/${sponsors}/query`, { sql: 'SELECT * FROM inquiries' }],
            ['POST', `/data/datasets/${sponsors}/read-batch`, { statements: [{ sql: 'SELECT 1' }] }],
            ['POST', `/data/datasets/${sponsors}/batch`, { statements: [{ sql: "UPDATE inquiries SET status='x'" }] }],
            ['POST', `/data/datasets/${sponsors}/batch`, { statements: [{ sql: 'DELETE FROM inquiries' }] }],
            ['POST', `/data/datasets/${sponsors}/tables`, { table: 'x', columns: [{ name: 'a' }] }],
            ['POST', `/data/datasets/${sponsors}/tables/inquiries/columns`, { column: { name: 'extra' } }],
            ['POST', `/data/datasets/${sponsors}/tables/inquiries/indexes`, { name: 'i', columns: ['org_name'] }],
            ['DELETE', `/data/datasets/${sponsors}/tables/inquiries/rows`],
            ['DELETE', `/data/datasets/${sponsors}`],
            ['POST', '/data/datasets', { name: 'New' }],
            ['GET', rowsPath],
            ['PUT', rowsPath, { rows: [{ id: 'r9' }] }],
            ['POST', `/data/datasets/${sponsors}/tables/notes/rows`, { rows: [{ id: 'n1' }] }],
            ['POST', `/data/datasets/${other}/tables/inquiries/rows`, { rows: [{ id: 'o1' }] }],
            ['POST', `/data/datasets/Sponsors/tables/inquiries/rows`, { rows: [{ id: 's1' }] }],
            ['POST', `/data/datasets/${sponsors}/tables/inquiries/append`, { rows: [{ id: 'a1' }] }],
            ['GET', '/data/intake-tokens'],
            ['POST', '/data/api-tokens', { name: 'x', scopes: ['data:read'] }],
            ['GET', '/issues'],
            ['GET', '/workload/secrets'],
        ];
        for (const [method, path, body] of refused) {
            const status = (await api(path, method, body)).status;
            expect(status, `${method} ${path}`).toBeGreaterThanOrEqual(401);
            expect(status, `${method} ${path}`).toBeLessThan(500);
        }
        expect(await rows()).toEqual([{ id: 'r1', org_name: 'Example Org', status: null }]);
    });

    it('adds new rows and ignores ones whose key is there, never changing them', async () => {
        const { admin, sponsors, make, rowsPath, rows } = await setup();
        const { api } = await make();
        const first = await api(rowsPath, 'POST', {
            rows: [
                { id: 'r1', org_name: 'Example Org' },
                { id: 'r2', org_name: 'Another Org' },
            ],
            key: ['id'],
        });
        expect(first.body).toEqual({
            status: 'done',
            dataset: 'Sponsors',
            table: 'inquiries',
            inserted: [0, 1],
            existing: [],
        });
        // Someone triages r1, then the form retries it with other values.
        expect(
            (
                await admin(`/data/datasets/${sponsors}/batch`, 'POST', {
                    statements: [{ sql: "UPDATE inquiries SET status='contacted' WHERE id='r1'" }],
                })
            ).status,
        ).toBe(200);
        const retry = await api(rowsPath, 'POST', {
            rows: [
                { id: 'r1', org_name: 'Changed', status: null },
                { id: 'r3', org_name: 'Third Org' },
            ],
            key: ['id'],
        });
        expect(retry.body).toMatchObject({ inserted: [1], existing: [0] });
        expect(await rows()).toEqual([
            { id: 'r1', org_name: 'Example Org', status: 'contacted' },
            { id: 'r2', org_name: 'Another Org', status: null },
            { id: 'r3', org_name: 'Third Org', status: null },
        ]);
        // A key that isn't unique is refused; so is a row without its key, or an unknown column.
        expect((await api(rowsPath, 'POST', { rows: [{ id: 'r4' }], key: ['org_name'] })).status).toBe(400);
        expect((await api(rowsPath, 'POST', { rows: [{ org_name: 'x' }], key: ['id'] })).status).toBe(400);
        expect((await api(rowsPath, 'POST', { rows: [{ id: 'r5', nope: 1 }] })).status).toBe(400);
        // Without a key, a duplicate is an error, not an overwrite.
        expect((await api(rowsPath, 'POST', { rows: [{ id: 'r1', org_name: 'Again' }] })).status).toBe(400);
        expect((await rows())[0]).toEqual({ id: 'r1', org_name: 'Example Org', status: 'contacted' });
    });

    it('caps rows per request and per minute, its own budget', async () => {
        const { make, rowsPath } = await setup();
        const { api } = await make({ rowsPerMinute: 30 });
        const batch = (from: number, count: number) =>
            Array.from({ length: count }, (_, index) => ({ id: `r${from + index}` }));
        expect((await api(rowsPath, 'POST', { rows: batch(0, 26) })).status).toBe(413);
        expect((await api(rowsPath, 'POST', { rows: batch(0, 25) })).status).toBe(200);
        expect((await api(rowsPath, 'POST', { rows: batch(25, 5) })).status).toBe(200);
        const over = await api(rowsPath, 'POST', { rows: batch(30, 1) });
        expect(over.status).toBe(429);
        expect(String(over.body.error)).toContain('30 a minute');
        // Another token has its own budget.
        const { api: second } = await make({ name: 'Second' });
        expect((await second(rowsPath, 'POST', { rows: batch(40, 1) })).status).toBe(200);
    });

    it('stops when its dataset is bound to a plugin or deleted', async () => {
        const { f, make, sponsors, rowsPath } = await setup();
        const { api } = await make();
        f.workspace.db.prepare('UPDATE data_datasets SET deletedAt=? WHERE id=?').run(Date.now(), sponsors);
        expect((await api(rowsPath, 'POST', { rows: [{ id: 'r1' }] })).status).toBe(404);
    });
});

describe('a board card for each new row', () => {
    it('files one card per new row, as its maker, never for a row already there', async () => {
        const { f, alice, make, rowsPath, issues, issueBody } = await setup();
        const { api, intakeToken } = await make({ card: CARD });
        const before = (await issues()).length;
        const sent = await api(rowsPath, 'POST', {
            rows: [
                { id: 'r1', org_name: 'Example Org', person_name: 'Ada', message: 'Hello' },
                { id: 'r2', org_name: 'Another Org', person_name: 'Alice' },
            ],
            key: ['id'],
        });
        expect(sent.status).toBe(200);
        await f.platform.data.intakeTokens.drainCards();
        expect(
            await api(rowsPath, 'POST', { rows: [{ id: 'r1', org_name: 'Example Org' }], key: ['id'] }),
        ).toMatchObject({
            body: { inserted: [], existing: [0] },
        });
        await f.platform.data.intakeTokens.drainCards();
        const filed = (await issues()).slice(0, (await issues()).length - before);
        expect(filed.map((issue) => issue.title).sort()).toEqual([
            'Sponsor inquiry: Another Org (Alice)',
            'Sponsor inquiry: Example Org (Ada)',
        ]);
        expect(filed.every((issue) => issue.labels.includes('needs-decision'))).toBe(true);
        const detail = (await alice(`/issues/${filed.find((issue) => issue.title.includes('Example'))!.number}`))
            .body as unknown as { reporterId?: string; issue?: { reporterId: string } };
        expect(detail.issue?.reporterId ?? detail.reporterId).toBe('alice');
        const body = await issueBody(filed.find((issue) => issue.title.includes('Example'))!.number);
        expect(body).toContain('- `org_name`: Example Org');
        expect(body).toContain('- `message`: Hello');
        expect(body).toContain('Row id r1 in inquiries, dataset Sponsors.');
        expect(body).toContain('intake token Website form');
        expect(f.platform.data.intakeTokens.cards(intakeToken.id).map((card) => card.doneAt !== null)).toEqual([
            true,
            true,
        ]);
    });

    it('keeps the row when filing fails, tries again, then gives up and logs', async () => {
        const { f, make, rowsPath, rows } = await setup();
        const { api, intakeToken } = await make({ card: CARD });
        let fail = true;
        const filed: string[] = [];
        f.platform.data.useIntakeCards({
            file: async (card) => {
                if (fail) {
                    throw new Error('board unavailable');
                }
                filed.push(card.title);
                return { issueId: 'i1' };
            },
        });
        expect((await api(rowsPath, 'POST', { rows: [{ id: 'r1', org_name: 'Example Org' }] })).status).toBe(200);
        await f.platform.data.intakeTokens.drainCards();
        expect(await rows()).toEqual([{ id: 'r1', org_name: 'Example Org', status: null }]);
        const [card] = f.platform.data.intakeTokens.cards(intakeToken.id);
        expect(card).toMatchObject({ attempts: 1, doneAt: null, failedAt: null, lastError: 'board unavailable' });
        // Not before its retry is due; then filed.
        await f.platform.data.intakeTokens.drainCards(Date.now());
        expect(filed).toEqual([]);
        fail = false;
        await f.platform.data.intakeTokens.drainCards(Date.now() + CARD_RETRY_MS[0]! + 1);
        expect(filed).toEqual(['Sponsor inquiry: Example Org (—)']);
        // A card that keeps failing is given up after its last try.
        fail = true;
        expect((await api(rowsPath, 'POST', { rows: [{ id: 'r2' }] })).status).toBe(200);
        let at = Date.now();
        for (const wait of [0, ...CARD_RETRY_MS]) {
            at += wait + 1;
            await f.platform.data.intakeTokens.drainCards(at);
        }
        const last = f.platform.data.intakeTokens.cards(intakeToken.id).at(-1)!;
        expect(last).toMatchObject({ attempts: CARD_RETRY_MS.length + 1, doneAt: null });
        expect(last.failedAt).toEqual(expect.any(Number));
        expect((await rows()).map((row) => row.id)).toEqual(['r1', 'r2']);
    });

    it('keeps the card with the row, so a crash before the outbox loses neither', async () => {
        const { f, admin, sponsors, make, rowsPath, rows, issues } = await setup();
        const { api, intakeToken } = await make({ card: CARD });
        const tokens = f.platform.data.intakeTokens;
        const before = (await issues()).length;
        // The process stops after the rows commit, before their cards reach the outbox.
        const relay = vi.spyOn(tokens, 'acceptIntents').mockImplementationOnce(() => {
            throw new Error('stopped');
        });
        const sent = await api(rowsPath, 'POST', { rows: [{ id: 'r1', org_name: 'Example Org' }], key: ['id'] });
        expect(sent).toMatchObject({ status: 200, body: { inserted: [0] } });
        expect(tokens.cards(intakeToken.id)).toEqual([]);
        // A retry with the same key finds the row and adds no card itself.
        expect(
            await api(rowsPath, 'POST', { rows: [{ id: 'r1', org_name: 'Example Org' }], key: ['id'] }),
        ).toMatchObject({ body: { inserted: [], existing: [0] } });
        relay.mockRestore();
        // The kept card is the engine's: not a table, not readable, not writable.
        const tables = (await admin(`/data/datasets/${sponsors}`)).body as unknown as {
            tables?: Array<{ name: string }>;
        };
        expect((tables.tables ?? []).map((table) => table.name)).not.toContain('_intake_cards');
        for (const sql of ['SELECT * FROM _intake_cards', "DELETE FROM _intake_cards WHERE key <> ''"]) {
            const answer = await admin(`/data/datasets/${sponsors}/query`, 'POST', { sql });
            expect(answer.status, sql).not.toBe(200);
        }
        // Boot or the tick relays it, once however often it runs; then it is filed once.
        expect(f.platform.data.relayIntakeCards()).toBe(1);
        expect(f.platform.data.relayIntakeCards()).toBe(0);
        await tokens.drainCards();
        expect(tokens.cards(intakeToken.id)).toHaveLength(1);
        expect(tokens.cards(intakeToken.id)[0]).toMatchObject({ datasetId: sponsors, doneAt: expect.any(Number) });
        expect((await issues()).length - before).toBe(1);
        expect(await rows()).toEqual([{ id: 'r1', org_name: 'Example Org', status: null }]);
    });

    it('keeps no row whose card could not be kept', async () => {
        const { f, make, rowsPath, rows } = await setup();
        const { api, intakeToken } = await make({ card: CARD });
        vi.spyOn(f.platform.data.intakeTokens, 'cardIntent').mockReturnValueOnce(() => {
            throw new Error('disk full');
        });
        expect((await api(rowsPath, 'POST', { rows: [{ id: 'r1' }], key: ['id'] })).status).toBe(400);
        expect(await rows()).toEqual([]);
        expect(f.platform.data.intakeTokens.cards(intakeToken.id)).toEqual([]);
    });

    it('files a card once even when marking it filed fails, by its filing key', async () => {
        const { f, make, rowsPath, issues } = await setup();
        const { api, intakeToken } = await make({ card: CARD });
        const tokens = f.platform.data.intakeTokens;
        const repo = (tokens as unknown as { repo: { cardFiledNow: (...args: unknown[]) => void } }).repo;
        const mark = vi.spyOn(repo, 'cardFiledNow').mockImplementationOnce(() => {
            throw new Error('database is locked');
        });
        const before = (await issues()).length;
        expect((await api(rowsPath, 'POST', { rows: [{ id: 'r1', org_name: 'Example Org' }] })).status).toBe(200);
        await tokens.drainCards();
        // Filed, but not marked: tried again, as after a crash in that window.
        expect(tokens.cards(intakeToken.id)[0]).toMatchObject({ attempts: 1, doneAt: null });
        expect((await issues()).length - before).toBe(1);
        await tokens.drainCards(Date.now() + CARD_RETRY_MS[0]! + 1);
        const [card] = tokens.cards(intakeToken.id);
        expect(card).toMatchObject({ doneAt: expect.any(Number), filedIssueId: expect.any(String) });
        expect((await issues()).length - before).toBe(1);
        expect(mark).toHaveBeenCalledTimes(2);
    });

    it('tries again on its own at each retry, without the tick', async () => {
        const { f, make, rowsPath } = await setup();
        const { api, intakeToken } = await make({ card: CARD });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
            const tries: number[] = [];
            f.platform.data.useIntakeCards({
                file: async () => {
                    tries.push(Date.now());
                    throw new Error('board unavailable');
                },
            });
            expect((await api(rowsPath, 'POST', { rows: [{ id: 'r1' }] })).status).toBe(200);
            await vi.advanceTimersByTimeAsync(0);
            expect(tries).toHaveLength(1);
            for (const [index, wait] of CARD_RETRY_MS.entries()) {
                await vi.advanceTimersByTimeAsync(wait - 1);
                expect(tries, `retry ${index + 1} too early`).toHaveLength(index + 1);
                await vi.advanceTimersByTimeAsync(1);
                expect(tries, `retry ${index + 1}`).toHaveLength(index + 2);
            }
            expect(tries.slice(1).map((at, index) => at - tries[index]!)).toEqual(CARD_RETRY_MS);
            // Given up: no timer is left.
            await vi.advanceTimersByTimeAsync(10 * 60 * 60_000);
            expect(tries).toHaveLength(CARD_RETRY_MS.length + 1);
            expect(f.platform.data.intakeTokens.cards(intakeToken.id)[0]!.failedAt).toEqual(expect.any(Number));
        } finally {
            vi.useRealTimers();
        }
    });

    it('files nothing for a token without a card setting', async () => {
        const { f, make, rowsPath } = await setup();
        const { api, intakeToken } = await make();
        expect((await api(rowsPath, 'POST', { rows: [{ id: 'r1' }] })).status).toBe(200);
        expect(f.platform.data.intakeTokens.cards(intakeToken.id)).toEqual([]);
    });
});

describe('the card, from untrusted values', () => {
    it('renders the title with a dash for a missing column, and falls back when nothing is left', () => {
        expect(cardTitle('Sponsor inquiry: {org_name} ({person_name})', { org_name: 'Example Org' }, 'fallback')).toBe(
            'Sponsor inquiry: Example Org (—)',
        );
        expect(cardTitle('{org_name}', {}, 'New row in inquiries')).toBe('New row in inquiries');
        expect(cardTitle('{org_name}', { org_name: 'a\nb‮c\u0007' }, 'x')).toBe('a b c');
        expect(cardTitle('Inquiry {org_name}', { org_name: 'x'.repeat(500) }, 'x').length).toBeLessThanOrEqual(200);
    });

    it('escapes Markdown and HTML in every value and column, and caps lengths', () => {
        const body = cardBody({
            row: {
                org_name: '[click](https://evil.example.com) ![img](x) <script>alert(1)</script>',
                message: '# Heading\n- item\n**bold** `code` <b>tag</b> &amp;',
                long: 'y'.repeat(1000),
                empty: null,
            },
            dataset: 'Sponsors',
            table: 'inquiries',
            rowRef: 'id r1',
            token: 'Website form',
        });
        expect(body).not.toMatch(/(?<!\\)\[click\]/);
        expect(body).not.toContain('](https');
        expect(body).not.toMatch(/(?<!\\)<script/);
        expect(body).not.toMatch(/(?<!\\)<b>/);
        expect(body).not.toContain('\n# Heading');
        expect(body).toContain('\\# Heading \\- item \\*\\*bold\\*\\* \\`code\\`');
        expect(body).toContain('- `empty`: —');
        const long = body.split('\n').find((line) => line.startsWith('- `long`:'))!;
        expect(long.length).toBeLessThan(320);
        expect(escapeMarkdown('a_b*c')).toBe('a\\_b\\*c');
        expect(plainValue({ nested: true })).toBe('{"nested":true}');
    });
});

describe('images for a row’s card', () => {
    const MAX = ISSUE_ATTACHMENT_MAX_BYTES;
    const bytes = (head: number[], seed: string, size = 64) => {
        const data = new Uint8Array(size);
        data.set(head);
        data.set(new TextEncoder().encode(seed).slice(0, size - head.length - 4), head.length + 4);
        return data;
    };
    const png = (seed: string, size?: number) => bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], seed, size);
    const jpeg = (seed: string) => bytes([0xff, 0xd8, 0xff, 0xe0], seed);
    const webp = (seed: string) => {
        const data = bytes([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], seed);
        return data;
    };
    const gif = (seed: string) => bytes([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], seed);
    const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

    async function images(setting: typeof CARD | null = CARD, extra: Record<string, unknown> = {}) {
        const s = await setup();
        const made = await s.make({ ...(setting ? { card: setting } : {}), ...extra });
        /** `POST …/rows/:key/attachments` with raw bytes. */
        const send = async (
            key: string,
            body: Uint8Array | ReadableStream<Uint8Array> | string | undefined,
            headers: Record<string, string> = {},
            options: { token?: string; dataset?: string; table?: string; method?: string } = {},
        ) => {
            const response = await s.f.http.request(
                `http://company-brain-app:4310/api/data/datasets/${options.dataset ?? s.sponsors}/tables/${options.table ?? 'inquiries'}/rows/${encodeURIComponent(key)}/attachments`,
                {
                    method: options.method ?? 'POST',
                    headers: {
                        authorization: `Bearer ${options.token ?? made.token}`,
                        'content-type': 'image/png',
                        ...headers,
                    },
                    ...(body === undefined ? {} : { body }),
                    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
                } as RequestInit,
            );
            const text = await response.text();
            let json: Record<string, unknown> = {};
            try {
                json = JSON.parse(text) as Record<string, unknown>;
            } catch {
                json = { text };
            }
            return { status: response.status, body: json };
        };
        const add = async (...ids: string[]) => {
            const sent = await made.api(s.rowsPath, 'POST', {
                rows: ids.map((id) => ({ id, org_name: `Org ${id}` })),
                key: ['id'],
            });
            expect(sent.status, JSON.stringify(sent.body)).toBe(200);
        };
        const tokens = s.f.platform.data.intakeTokens;
        const stored = (key: string, table = 'inquiries') => tokens.attachmentsOf(s.sponsors, table, key);
        /** The board card filed for a row's title, with its attachments. */
        const card = async (org: string) => {
            const issue = (await s.issues()).find((entry) => entry.title.includes(`Org ${org}`));
            if (!issue) {
                return undefined;
            }
            const detail = (await s.alice(`/issues/${issue.number}`)).body as unknown as {
                attachments: Array<{
                    name: string;
                    mediaType: string;
                    size: number;
                    sha256: string;
                    uploaderId: string;
                }>;
            };
            return { number: issue.number, attachments: detail.attachments };
        };
        /** Holds the board's filing (the real filer behind it) until let go. */
        const holdFiling = () => {
            const real = (tokens as unknown as { filer: IntakeCardFiler }).filer;
            const state = { hold: true, attached: 0 };
            s.f.platform.data.useIntakeCards({
                file: (input) => (state.hold ? Promise.reject(new Error('board busy')) : real.file(input)),
                attach: (input) => {
                    state.attached++;
                    return real.attach!(input);
                },
            });
            return state;
        };
        return { ...s, ...made, send, add, tokens, stored, card, holdFiling };
    }

    it('puts an image on a filed card at once, and answers a repeat as it answered the first', async () => {
        const { add, send, tokens, card, stored } = await images();
        await add('r1');
        await tokens.drainCards();
        const image = png('first');
        const first = await send('r1', image);
        expect(first.status, JSON.stringify(first.body)).toBe(201);
        expect(first.body).toEqual({ id: expect.any(String), sha256: sha(image), card: 'attached' });
        const again = await send('r1', image);
        expect(again).toEqual({ status: 200, body: first.body });
        const on = await card('r1');
        expect(on?.attachments).toEqual([
            expect.objectContaining({
                name: 'screenshot-1.png',
                mediaType: 'image/png',
                size: image.byteLength,
                sha256: sha(image),
                uploaderId: 'alice',
            }),
        ]);
        // Its bytes live on the board alone, once there.
        expect(stored('r1')).toEqual([expect.objectContaining({ answer: 'attached', data: null })]);
        // JPEG and WebP too.
        expect((await send('r1', jpeg('second'), { 'content-type': 'image/jpeg' })).status).toBe(201);
        expect((await send('r1', webp('third'), { 'content-type': 'image/webp; charset=binary' })).status).toBe(201);
        expect((await card('r1'))?.attachments.map((file) => [file.name, file.mediaType])).toEqual([
            ['screenshot-1.png', 'image/png'],
            ['screenshot-2.jpg', 'image/jpeg'],
            ['screenshot-3.webp', 'image/webp'],
        ]);
    });

    it('names a file from X-File-Name: no folders, control or direction characters, its extension, 120 at most', async () => {
        const { add, send, tokens, card } = await images();
        await add('r1');
        await tokens.drainCards();
        const named = async (seed: string, name: string, type = 'image/png') => {
            const data = type === 'image/jpeg' ? jpeg(seed) : png(seed);
            const sent = await send('r1', data, { 'content-type': type, 'x-file-name': name });
            expect(sent.status, JSON.stringify(sent.body)).toBe(201);
        };
        await named('a', encodeURIComponent('../../folder/Screen\u202eshot\u0007  one.png'));
        await named('b', `${'a'.repeat(300)}.PNG`);
        await named('c', 'photo.gif');
        await named('d', encodeURIComponent('\u200f..\u2066'));
        await named('e', 'C:\\Users\\Ada\\café.JPEG', 'image/jpeg');
        expect((await card('r1'))?.attachments.map((file) => file.name)).toEqual([
            'Screen shot one.png',
            `${'a'.repeat(116)}.PNG`,
            'photo.gif.png',
            'screenshot-4.png',
            'café.JPEG',
        ]);
    });

    it('keeps an image pending until its row’s card is filed, then puts it on the card', async () => {
        const { add, send, tokens, card, stored, holdFiling } = await images();
        const board = holdFiling();
        await add('r1');
        await tokens.drainCards();
        expect(await card('r1')).toBeUndefined();
        const image = png('pending');
        const sent = await send('r1', image, { 'x-file-name': 'crash.png' });
        expect(sent).toEqual({ status: 201, body: { id: expect.any(String), sha256: sha(image), card: 'pending' } });
        expect(stored('r1')).toEqual([
            expect.objectContaining({ answer: 'pending', attachedAt: null, size: image.byteLength }),
        ]);
        expect(stored('r1')[0]!.data).toEqual(image);
        // A repeat while it waits: the same answer, nothing new.
        expect(await send('r1', image)).toEqual({ status: 200, body: sent.body });
        board.hold = false;
        await tokens.drainCards(Date.now() + CARD_RETRY_MS[0]! + 1);
        expect((await card('r1'))?.attachments).toEqual([
            expect.objectContaining({ name: 'crash.png', sha256: sha(image), uploaderId: 'alice' }),
        ]);
        expect(stored('r1')).toEqual([
            expect.objectContaining({ answer: 'pending', attachedAt: expect.any(Number), data: null }),
        ]);
        expect(board.attached).toBe(1);
        // The first answer stands; another drain adds nothing.
        expect(await send('r1', image)).toEqual({ status: 200, body: sent.body });
        await tokens.drainCards(Date.now() + 60 * 60_000);
        expect((await card('r1'))?.attachments).toHaveLength(1);
    });

    it('tries a failed image again as a card is, adding it once even after a crash past the board', async () => {
        const { f, add, send, tokens, card, stored } = await images();
        await add('r1');
        await tokens.drainCards();
        const repo = (tokens as unknown as { repo: { attachmentDoneNow: (...args: unknown[]) => void } }).repo;
        const mark = vi.spyOn(repo, 'attachmentDoneNow').mockImplementationOnce(() => {
            throw new Error('database is locked');
        });
        const sent = await send('r1', png('crash'));
        expect(sent.body).toMatchObject({ card: 'pending' });
        expect(stored('r1')[0]).toMatchObject({ attempts: 1, attachedAt: null, lastError: 'database is locked' });
        await tokens.drainCards(Date.now() + CARD_RETRY_MS[0]! + 1);
        expect(stored('r1')[0]).toMatchObject({ attachedAt: expect.any(Number), data: null });
        // On the board once: the second try found it there by its SHA-256.
        expect((await card('r1'))?.attachments).toHaveLength(1);
        expect(mark).toHaveBeenCalledTimes(2);
        // One the board keeps refusing is given up after its last try, and kept.
        const logs: string[] = [];
        (tokens as unknown as { deps: { log: (line: string) => void } }).deps.log = (line) => logs.push(line);
        f.platform.data.useIntakeCards({
            file: async () => ({ issueId: 'gone' }),
            attach: async () => {
                throw new Error('its card is gone');
            },
        });
        expect((await send('r1', png('refused'))).body).toMatchObject({ card: 'pending' });
        let at = Date.now();
        for (const wait of CARD_RETRY_MS) {
            at += wait + 1;
            await tokens.drainCards(at);
        }
        expect(stored('r1')[1]).toMatchObject({
            attempts: CARD_RETRY_MS.length + 1,
            failedAt: expect.any(Number),
            attachedAt: null,
        });
        expect(stored('r1')[1]!.data).not.toBeNull();
        expect(logs.at(-1)).toContain('after 5 tries');
    });

    it('answers a repeat sent while the first is still at the board exactly as the first', async () => {
        const { f, add, send, tokens, card, stored } = await images();
        await add('r1', 'r2');
        await tokens.drainCards();
        const real = (tokens as unknown as { filer: IntakeCardFiler }).filer;
        const gates: Array<() => void> = [];
        f.platform.data.useIntakeCards({
            file: (input) => real.file(input),
            attach: async (input) => {
                await new Promise<void>((resolve) => gates.push(resolve));
                return real.attach!(input);
            },
        });
        // In this runtime: the repeat waits for the first's answer.
        const image = png('slow');
        const first = send('r1', image);
        await vi.waitFor(() => expect(gates).toHaveLength(1));
        const repeat = send('r1', image);
        await new Promise((resolve) => setTimeout(resolve, 200));
        gates.shift()!();
        const [one, two] = await Promise.all([first, repeat]);
        expect(one).toMatchObject({ status: 201, body: { card: 'attached' } });
        expect(two).toEqual({ status: 200, body: one.body });
        expect((await card('r1'))?.attachments).toHaveLength(1);
        // From another runtime (no promise to wait for here): it waits a few
        // seconds, then settles the answer from where the image is, and the
        // first request answers the same once it is back.
        const other = png('other runtime');
        const held = send('r2', other);
        await vi.waitFor(() => expect(gates).toHaveLength(1));
        (tokens as unknown as { answering: Map<string, unknown> }).answering.clear();
        const settled = await send('r2', other);
        expect(settled).toMatchObject({ status: 200, body: { card: 'pending' } });
        gates.shift()!();
        const late = await held;
        expect(late).toEqual({ status: 201, body: settled.body });
        expect(stored('r2')).toEqual([expect.objectContaining({ answer: 'pending', attachedAt: expect.any(Number) })]);
        expect(await send('r2', other)).toEqual({ status: 200, body: settled.body });
    }, 20_000);

    it('reaches only the cards its own token filed, even on the same table', async () => {
        const { make, add, send, tokens, stored } = await images();
        await add('r1');
        await tokens.drainCards();
        const image = png('mine');
        const mine = await send('r1', image);
        expect(mine.status).toBe(201);
        // Another token for the same table, with cards or without: not this card,
        // not even a repeat of its image, and none of its row's five places.
        for (const other of [await make({ name: 'Second form', card: CARD }), await make({ name: 'Plain form' })]) {
            for (const data of [image, png('theirs')]) {
                expect(await send('r1', data, {}, { token: other.token })).toMatchObject({
                    status: 409,
                    body: { code: 'dataspace.attachment_no_card' },
                });
            }
        }
        expect(stored('r1').map((entry) => entry.id)).toEqual([mine.body.id]);
    });

    // The rule: an image goes only on the card of a row key that has had
    // exactly one card ever (by any token, waiting or moved), when the
    // sender's token filed it and the row is there. A key used again is
    // refused for good (409 attachment_key_reused), never an older card.
    describe('a key with more than one card never takes an image', () => {
        type Who = 'A' | 'B';
        type Want = { status: number; code?: string; on?: boolean };
        const ok: Want = { status: 201, on: true };
        const again: Want = { status: 200, on: true };
        const reused: Want = { status: 409, code: 'dataspace.attachment_key_reused' };
        const notTheirs: Want = { status: 409, code: 'dataspace.attachment_no_card' };
        const notReady: Want = { status: 503, code: 'dataspace.attachment_card_not_ready' };
        const gone: Want = { status: 404, code: 'dataspace.row_not_found' };
        const cases: Array<{
            name: string;
            /** Its first card stuck in the dataset file, so nothing is on it yet. */
            firstStuck?: boolean;
            readd: Who | 'hand' | 'none' | null;
            stuck?: boolean;
            /** The second card made in the same millisecond as the first. */
            tie?: boolean;
            sender: Who;
            /** A new image, and the image put on the first card before. */
            fresh: Want;
            prior: Want;
        }> = [
            { name: 'one card, A sends', readd: null, sender: 'A', fresh: ok, prior: again },
            { name: 'one card, B sends', readd: null, sender: 'B', fresh: notTheirs, prior: notTheirs },
            {
                name: 'one card still waiting, A sends',
                firstStuck: true,
                readd: null,
                sender: 'A',
                fresh: notReady,
                prior: notReady,
            },
            {
                name: 'one card still waiting, B sends',
                firstStuck: true,
                readd: null,
                sender: 'B',
                fresh: notTheirs,
                prior: notTheirs,
            },
            { name: 'A adds it again (moved), A sends', readd: 'A', sender: 'A', fresh: reused, prior: reused },
            { name: 'A adds it again (moved), B sends', readd: 'A', sender: 'B', fresh: reused, prior: reused },
            { name: 'B adds it again (moved), A sends', readd: 'B', sender: 'A', fresh: reused, prior: reused },
            { name: 'B adds it again (moved), B sends', readd: 'B', sender: 'B', fresh: reused, prior: reused },
            {
                name: 'A adds it again (stuck), A sends',
                readd: 'A',
                stuck: true,
                sender: 'A',
                fresh: reused,
                prior: reused,
            },
            {
                name: 'B adds it again (stuck), A sends',
                readd: 'B',
                stuck: true,
                sender: 'A',
                fresh: reused,
                prior: reused,
            },
            {
                name: 'B adds it again (stuck), B sends',
                readd: 'B',
                stuck: true,
                sender: 'B',
                fresh: reused,
                prior: reused,
            },
            {
                name: 'B adds it again in the same millisecond, A sends',
                readd: 'B',
                tie: true,
                sender: 'A',
                fresh: reused,
                prior: reused,
            },
            {
                name: 'B adds it again in the same millisecond, B sends',
                readd: 'B',
                tie: true,
                sender: 'B',
                fresh: reused,
                prior: reused,
            },
            // Key reuse isn't supported: a row added again by hand files no card, so the key's one card stands.
            { name: 'added again by hand, A sends', readd: 'hand', sender: 'A', fresh: ok, prior: again },
            { name: 'deleted, not added again, A sends', readd: 'none', sender: 'A', fresh: gone, prior: gone },
        ];
        for (const entry of cases) {
            it(entry.name, async () => {
                const {
                    f,
                    alice,
                    admin,
                    sponsors,
                    make,
                    send,
                    tokens,
                    rowsPath,
                    issues,
                    api: apiA,
                    token: tokenA,
                } = await images();
                const b = await make({ name: 'Second form', card: { titleTemplate: 'B: {org_name}' } });
                const insert = (who: Who, org: string) =>
                    (who === 'A' ? apiA : b.api)(rowsPath, 'POST', {
                        rows: [{ id: 'r1', org_name: org }],
                        key: ['id'],
                    });
                const stick = () =>
                    vi.spyOn(tokens, 'acceptIntents').mockImplementation(() => {
                        throw new Error('database is locked');
                    });
                const at = Date.now();
                const clock = entry.tie ? vi.spyOn(Date, 'now').mockReturnValue(at) : undefined;
                let relay = entry.firstStuck ? stick() : undefined;
                expect((await insert('A', 'first')).status).toBe(200);
                await tokens.drainCards();
                const prior = png('on the first card');
                const before = entry.firstStuck ? undefined : await send('r1', prior);
                if (before) {
                    expect(before).toMatchObject({ status: 201, body: { card: 'attached' } });
                }
                if (entry.readd !== null) {
                    expect(
                        (
                            await admin(`/data/datasets/${sponsors}/batch`, 'POST', {
                                statements: [{ sql: "DELETE FROM inquiries WHERE id='r1'" }],
                            })
                        ).status,
                    ).toBe(200);
                }
                relay ??= entry.stuck ? stick() : undefined;
                if (entry.readd === 'A' || entry.readd === 'B') {
                    expect((await insert(entry.readd, 'second')).status).toBe(200);
                } else if (entry.readd === 'hand') {
                    expect(
                        (
                            await admin(`/data/datasets/${sponsors}/tables/inquiries/rows`, 'POST', {
                                rows: [{ id: 'r1', org_name: 'second' }],
                            })
                        ).status,
                    ).toBe(200);
                }
                clock?.mockRestore();
                if (entry.tie) {
                    // Both cards were made in the same millisecond.
                    const made = f.workspace.db
                        .prepare("SELECT DISTINCT createdAt FROM data_intake_cards WHERE rowKey='r1'")
                        .all();
                    expect(made).toHaveLength(1);
                }
                await tokens.drainCards();
                const token = entry.sender === 'A' ? tokenA : b.token;
                const fresh = png('new');
                const outcome = async (data: Uint8Array, want: Want, earlier?: unknown) => {
                    const one = await send('r1', data, {}, { token });
                    expect(one.status, `${entry.name}: ${JSON.stringify(one.body)}`).toBe(want.status);
                    if (want.code) {
                        expect(one.body.code).toBe(want.code);
                    }
                    if (want.status === 200) {
                        expect(one.body).toEqual(earlier);
                    }
                    // A repeat: a 201 answers 200 with the same body; anything else the same again.
                    const two = await send('r1', data, {}, { token });
                    expect(two).toEqual(want.status === 201 ? { status: 200, body: one.body } : one);
                };
                await outcome(fresh, entry.fresh);
                if (before) {
                    await outcome(prior, entry.prior, before.body);
                } else {
                    await outcome(prior, entry.prior);
                }
                relay?.mockRestore();
                // Stuck cards move at boot or on the tick, as here; then everything is filed.
                f.platform.data.relayIntakeCards();
                await tokens.drainCards(Date.now() + 60 * 60_000);
                const on = async (title: string) => {
                    const issue = (await issues()).find((item) => item.title.startsWith(title));
                    if (!issue) {
                        return undefined;
                    }
                    return (
                        (await alice(`/issues/${issue.number}`)).body as unknown as {
                            attachments: Array<{ sha256: string }>;
                        }
                    ).attachments
                        .map((file) => file.sha256)
                        .sort();
                };
                // The first card has what was put on it before, and a new image only when it was taken.
                const first = await on('Sponsor inquiry: first');
                expect(first, 'the first card').toEqual(
                    [
                        ...(before ? [sha(prior)] : []),
                        ...(entry.fresh.on ? [sha(fresh)] : []),
                        ...(!before && entry.prior.on ? [sha(prior)] : []),
                    ].sort(),
                );
                // A second card, when there is one, never has an image.
                if (entry.readd === 'A' || entry.readd === 'B') {
                    expect(await on(entry.readd === 'B' ? 'B: second' : 'Sponsor inquiry: second')).toEqual([]);
                }
            });
        }

        it('records the key the insert made, even when a column named rowid hides the rowid', async () => {
            const { f, alice, sponsors, make, send, tokens, issues } = await images();
            const owner = f.workspace.db.prepare('SELECT ownerUserId FROM data_datasets WHERE id=?').get(sponsors) as {
                ownerUserId: string;
            };
            const file = new DatabaseSync(
                f.platform.data.datasetPath({ id: sponsors, ownerUserId: owner.ownerUserId }),
            );
            file.exec('CREATE TABLE reports (id INTEGER PRIMARY KEY, rowid INTEGER, title TEXT)');
            // Row 1, added by hand, its rowid column saying 2.
            file.exec("INSERT INTO reports (id, rowid, title) VALUES (1, 2, 'By hand')");
            file.close();
            const a = await make({ name: 'Reports', table: 'reports', card: { titleTemplate: 'Report: {title}' } });
            const added = await a.api(`/data/datasets/${sponsors}/tables/reports/rows`, 'POST', {
                rows: [{ rowid: 99, title: 'New submission' }],
            });
            expect(added.status, JSON.stringify(added.body)).toBe(200);
            await tokens.drainCards();
            // The new row is id 2, and its card says so.
            const cards = f.workspace.db
                .prepare("SELECT rowKey FROM data_intake_cards WHERE tableName='reports'")
                .all() as Array<{ rowKey: string }>;
            expect(cards.map((card) => card.rowKey)).toEqual(['2']);
            const reports = { table: 'reports', token: a.token };
            // Row 1 has no card: an image for it goes nowhere.
            expect(await send('1', png('for row 1'), {}, reports)).toMatchObject({
                status: 409,
                body: { code: 'dataspace.attachment_no_card' },
            });
            expect(await send('2', png('for row 2'), {}, reports)).toMatchObject({
                status: 201,
                body: { card: 'attached' },
            });
            const issue = (await issues()).find((item) => item.title === 'Report: New submission');
            const files = (
                (await alice(`/issues/${issue!.number}`)).body as unknown as { attachments: Array<{ sha256: string }> }
            ).attachments.map((one) => one.sha256);
            expect(files).toEqual([sha(png('for row 2'))]);
        });

        it('holds in a WITHOUT ROWID table too', async () => {
            const { f, admin, sponsors, make, send, tokens } = await images();
            // Tables have their own route, which makes rowid tables: this one is made in the file.
            const owner = f.workspace.db.prepare('SELECT ownerUserId FROM data_datasets WHERE id=?').get(sponsors) as {
                ownerUserId: string;
            };
            const file = new DatabaseSync(
                f.platform.data.datasetPath({ id: sponsors, ownerUserId: owner.ownerUserId }),
            );
            file.exec('CREATE TABLE plain (id TEXT PRIMARY KEY, note TEXT) WITHOUT ROWID');
            file.close();
            const a = await make({ name: 'Plain A', table: 'plain', card: { titleTemplate: 'Plain {id}' } });
            const b = await make({ name: 'Plain B', table: 'plain', card: { titleTemplate: 'Plain B {id}' } });
            const path = `/data/datasets/${sponsors}/tables/plain/rows`;
            const plain = { table: 'plain' };
            expect((await a.api(path, 'POST', { rows: [{ id: 'k1' }, { id: 'k2' }] })).status).toBe(200);
            await tokens.drainCards();
            expect((await send('k1', png('one'), {}, { ...plain, token: a.token })).status).toBe(201);
            // Deleted and added again by either token: two cards, refused for good.
            for (const [key, who] of [
                ['k1', a],
                ['k2', b],
            ] as const) {
                expect(
                    (
                        await admin(`/data/datasets/${sponsors}/batch`, 'POST', {
                            statements: [{ sql: `DELETE FROM plain WHERE id='${key}'` }],
                        })
                    ).status,
                ).toBe(200);
                expect((await who.api(path, 'POST', { rows: [{ id: key }] })).status).toBe(200);
                await tokens.drainCards();
                for (const token of [a.token, b.token]) {
                    expect(await send(key, png('two'), {}, { ...plain, token })).toMatchObject({
                        status: 409,
                        body: { code: 'dataspace.attachment_key_reused' },
                    });
                }
            }
        });
    });

    it('names a row by a numeric key past 2^53 exactly', async () => {
        const { admin, sponsors, make, send, tokens } = await images();
        const made = await admin(`/data/datasets/${sponsors}/tables`, 'POST', {
            table: 'big',
            columns: [{ name: 'id', type: 'NUMERIC', primaryKey: true }],
        });
        expect(made.status, JSON.stringify(made.body)).toBe(200);
        const big = await make({ name: 'Big', table: 'big', card: { titleTemplate: 'Big {id}' } });
        const key = '9007199254740993';
        expect(
            (await big.api(`/data/datasets/${sponsors}/tables/big/rows`, 'POST', { rows: [{ id: key }] })).status,
        ).toBe(200);
        await tokens.drainCards();
        expect(tokens.cards(big.intakeToken.id).map((entry) => entry.rowKey)).toEqual([key]);
        const sent = await send(key, png('big'), {}, { token: big.token, table: 'big' });
        expect(sent).toMatchObject({ status: 201, body: { card: 'attached' } });
        // Its neighbor, which a rounded key would be, is no row.
        expect((await send('9007199254740992', png('x'), {}, { token: big.token, table: 'big' })).status).toBe(404);
    });

    it('refuses any type but PNG, JPEG and WebP, and bytes that aren’t what they say', async () => {
        const { add, send, tokens, stored } = await images();
        await add('r1');
        await tokens.drainCards();
        const refused: Array<[string, Uint8Array | string | undefined, Record<string, string>]> = [
            ['a GIF', gif('x'), { 'content-type': 'image/gif' }],
            ['a GIF sent as PNG', gif('x'), {}],
            ['a JPEG sent as PNG', jpeg('x'), {}],
            ['a PNG sent as WebP', png('x'), { 'content-type': 'image/webp' }],
            ['text', 'just text', { 'content-type': 'text/plain' }],
            ['JSON', '{"rows":[]}', { 'content-type': 'application/json' }],
            ['SVG', '<svg xmlns="http://www.w3.org/2000/svg"/>', { 'content-type': 'image/svg+xml' }],
            ['no type', png('x'), { 'content-type': '' }],
            ['an empty body', undefined, {}],
            ['a PNG signature cut short', new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {}],
        ];
        for (const [what, body, headers] of refused) {
            const answer = await send('r1', body, headers);
            expect(answer, what).toMatchObject({ status: 415, body: { code: 'dataspace.attachment_type' } });
        }
        expect(stored('r1')).toEqual([]);
    });

    it('caps the size while reading: an oversized body is refused without being held', async () => {
        const { add, send, tokens, stored } = await images();
        await add('r1');
        await tokens.drainCards();
        // Its Content-Length says too much: refused before a byte is read.
        let pulled = 0;
        let canceled = false;
        const CHUNK = 64 * 1024;
        const endless = () =>
            new ReadableStream<Uint8Array>({
                pull(controller) {
                    const chunk = new Uint8Array(CHUNK);
                    if (!pulled) {
                        chunk.set(png('big'));
                    }
                    pulled += CHUNK;
                    controller.enqueue(chunk);
                },
                cancel() {
                    canceled = true;
                },
            });
        const declared = await send('r1', endless(), { 'content-length': String(MAX + 1) });
        expect(declared).toMatchObject({
            status: 413,
            body: { code: 'dataspace.attachment_too_large', params: { max: 5 } },
        });
        expect(pulled).toBeLessThanOrEqual(2 * CHUNK);
        // None said: read up to the limit, then cut off, the rest never pulled.
        pulled = 0;
        canceled = false;
        const streamed = await send('r1', endless());
        expect(streamed).toMatchObject({ status: 413, body: { code: 'dataspace.attachment_too_large' } });
        expect(pulled).toBeGreaterThan(MAX);
        expect(pulled).toBeLessThanOrEqual(MAX + 3 * CHUNK);
        expect(canceled).toBe(true);
        // One byte over is refused; the limit itself is taken.
        expect((await send('r1', png('over', MAX + 1))).status).toBe(413);
        const full = await send('r1', png('full', MAX));
        expect(full.status, JSON.stringify(full.body)).toBe(201);
        expect(stored('r1').map((image) => image.size)).toEqual([MAX]);
    });

    it('takes at most five images a row', async () => {
        const { add, send, tokens } = await images();
        await add('r1', 'r2');
        await tokens.drainCards();
        const sent = [];
        for (let index = 0; index < INTAKE_ATTACHMENTS_PER_ROW; index++) {
            const answer = await send('r1', png(`image ${index}`));
            expect(answer.status).toBe(201);
            sent.push(answer);
        }
        expect(await send('r1', png('one more'))).toMatchObject({
            status: 409,
            body: { code: 'dataspace.attachment_limit', params: { max: 5 } },
        });
        // A repeat still answers as the first; another row has its own five.
        expect(await send('r1', png('image 0'))).toEqual({ status: 200, body: sent[0]!.body });
        expect((await send('r2', png('one more'))).status).toBe(201);
    });

    it('reaches only rows its own table holds, by their key, and no other token’s', async () => {
        const { f, alice, admin, sponsors, other, make, add, send, tokens, token, intakeToken, stored } =
            await images();
        await add('r1');
        await tokens.drainCards();
        // A row by an exact key, URL-encoded; none by another.
        expect(await send('nope', png('x'))).toMatchObject({
            status: 404,
            body: { code: 'dataspace.row_not_found' },
        });
        expect((await send('R1', png('x'))).status).toBe(404);
        await add('a b/é?');
        await tokens.drainCards();
        expect((await send('a b/é?', png('x'))).status).toBe(201);
        // Rows of another table, or of the same table in another dataset, are out of reach.
        for (const [dataset, table] of [
            [sponsors, 'notes'],
            [other, 'inquiries'],
        ] as const) {
            expect(
                (
                    await admin(`/data/datasets/${dataset}/tables/${table}/rows`, 'POST', {
                        rows: [{ id: 'r1' }],
                    })
                ).status,
            ).toBe(200);
            expect(await send('r1', png('elsewhere'), {}, { dataset, table })).toMatchObject({
                status: 403,
                body: { code: 'dataspace.intake_token_rows_only' },
            });
        }
        // Another intake token, for another table, can't reach this one's rows.
        const notes = await make({ name: 'Notes', table: 'notes', card: { titleTemplate: 'Note {id}' } });
        expect(await send('r1', png('other token'), {}, { token: notes.token })).toMatchObject({
            status: 403,
            body: { code: 'dataspace.intake_token_rows_only' },
        });
        // Nor a data API token, a person or a stranger.
        const api = await alice('/data/api-tokens', 'POST', { name: 'Script', scopes: ['data:write'] });
        const apiToken = (api.body as unknown as CreatedDataApiToken).token;
        expect(await send('r1', '{}', { 'content-type': 'application/json' }, { token: apiToken })).toMatchObject({
            status: 403,
            body: { code: 'dataspace.attachment_intake_only' },
        });
        expect((await send('r1', png('x'), {}, { token: apiToken })).status).toBe(415);
        expect(await send('r1', png('x'), {}, { token: `${token}x` })).toMatchObject({
            status: 401,
            body: { code: 'dataspace.data_token_invalid' },
        });
        const login = await f.http.request('/api/auth/mock/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId: 'alice' }),
        });
        const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
        const person = await f.http.request(`/api/data/datasets/${sponsors}/tables/inquiries/rows/r1/attachments`, {
            method: 'POST',
            headers: { cookie, 'content-type': 'application/json' },
            body: '{}',
        });
        expect(person.status).toBe(403);
        expect(((await person.json()) as { code: string }).code).toBe('dataspace.attachment_intake_only');
        // Only by POST.
        expect((await send('r1', undefined, {}, { method: 'GET' })).status).toBe(403);
        // A revoked token: no more.
        expect((await alice(`/data/intake-tokens/${intakeToken.id}`, 'DELETE')).status).toBe(200);
        expect((await send('r1', png('late'))).status).toBe(401);
        expect(stored('r1')).toEqual([]);
        expect(stored('a b/é?')).toHaveLength(1);
    });

    it('refuses a row without a card, and a table without a one-column primary key (404)', async () => {
        const { admin, sponsors, make, add, send, tokens, rowsPath } = await images();
        // A row someone else added has no card.
        expect(
            (await admin(`/data/datasets/${sponsors}/tables/inquiries/rows`, 'POST', { rows: [{ id: 'by-hand' }] }))
                .status,
        ).toBe(200);
        expect(await send('by-hand', png('x'))).toMatchObject({
            status: 409,
            body: { code: 'dataspace.attachment_no_card' },
        });
        // Nor does a row of a token that files none.
        const plain = await make({ name: 'No cards' });
        expect((await plain.api(rowsPath, 'POST', { rows: [{ id: 'quiet' }] })).status).toBe(200);
        expect((await send('quiet', png('x'), {}, { token: plain.token })).status).toBe(409);
        await add('r1');
        await tokens.drainCards();
        // Tables whose rows no one key names: every row is “not found”.
        for (const [table, columns] of [
            [
                'pairs',
                [
                    { name: 'a', type: 'TEXT', primaryKey: true },
                    { name: 'b', type: 'TEXT', primaryKey: true },
                ],
            ],
            ['loose', [{ name: 'a', type: 'TEXT' }]],
        ] as const) {
            const made = await admin(`/data/datasets/${sponsors}/tables`, 'POST', { table, columns });
            expect(made.status, JSON.stringify(made.body)).toBe(200);
            const token = await make({ name: table, table, card: { titleTemplate: 'Row {a}' } });
            const row = table === 'pairs' ? { a: 'x', b: 'y' } : { a: 'x' };
            expect(
                (await token.api(`/data/datasets/${sponsors}/tables/${table}/rows`, 'POST', { rows: [row] })).status,
            ).toBe(200);
            await tokens.drainCards();
            expect(await send('x', png('x'), {}, { token: token.token, table })).toMatchObject({
                status: 404,
                body: { code: 'dataspace.row_not_found' },
            });
        }
    });

    it('names a row whose key the table assigns by its rowid', async () => {
        const { admin, sponsors, make, send, tokens, stored } = await images();
        const made = await admin(`/data/datasets/${sponsors}/tables`, 'POST', {
            table: 'reports',
            columns: [
                { name: 'id', type: 'INTEGER', primaryKey: true },
                { name: 'title', type: 'TEXT' },
            ],
        });
        expect(made.status, JSON.stringify(made.body)).toBe(200);
        const reports = await make({ name: 'Reports', table: 'reports', card: { titleTemplate: 'Report {title}' } });
        expect(
            (
                await reports.api(`/data/datasets/${sponsors}/tables/reports/rows`, 'POST', {
                    rows: [{ title: 'First' }, { title: 'Second' }],
                })
            ).status,
        ).toBe(200);
        await tokens.drainCards();
        const sent = await send('2', png('second'), {}, { token: reports.token, table: 'reports' });
        expect(sent).toMatchObject({ status: 201, body: { card: 'attached' } });
        expect(stored('2', 'reports')).toHaveLength(1);
        const filed = tokens.cards(reports.intakeToken.id).map((entry) => [entry.title, entry.rowKey]);
        expect(filed.sort()).toEqual([
            ['Report First', '1'],
            ['Report Second', '2'],
        ]);
    });

    it('counts each image as one use of its budget, refused ones too', async () => {
        const { alice, add, send, tokens, intakeToken, lines } = await images(CARD, { rowsPerMinute: 4 });
        await add('r1');
        await tokens.drainCards();
        expect((await send('r1', png('one'))).status).toBe(201);
        expect((await send('r1', gif('bad'), { 'content-type': 'image/gif' })).status).toBe(415);
        expect((await send('r1', png('one'))).status).toBe(200);
        const over = await send('r1', png('two'));
        expect(over).toMatchObject({ status: 429, body: { code: 'dataspace.api_token_rate_limited' } });
        tokens.flush();
        // The row's request was summed up at once; the images', at the flush.
        const summaries = lines().filter((line) => line.action === 'use' && line.targetId === intakeToken.id);
        expect(summaries.map((line) => line.detail.replace(/ since \S+:/, ':'))).toEqual([
            '“Website form”, made by alice: 1 request(s): 1 row(s) added, 0 already there, 0 refused',
            '“Website form”, made by alice: 4 request(s): 0 row(s) added, 0 already there, 2 refused',
        ]);
        const list = (await alice('/data/intake-tokens')).body as unknown as IntakeTokenList;
        expect(list.tokens.find((entry) => entry.id === intakeToken.id)).toMatchObject({ uses: 5, rowsAdded: 1 });
    });
});

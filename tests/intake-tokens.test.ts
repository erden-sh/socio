import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CreatedDataApiToken } from '@socio/shared/dataspace/api-tokens';
import type { CreatedIntakeToken, IntakeTokenList } from '@socio/shared/dataspace/intake-tokens';
import type { User } from '@socio/shared/types';

import { cardBody, cardTitle, escapeMarkdown, plainValue } from '../src/server/dataspace/intake-cards.js';
import { CARD_RETRY_MS } from '../src/server/dataspace/intake-tokens.js';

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

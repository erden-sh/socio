import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it } from 'vitest';

import { backupDatabase } from '@socio/data/backup';
import { userDirName } from '@socio/data/storage/keys';

import { authCli } from '../src/server/auth/cli.js';
import { intakeCli } from '../src/server/composition/intake-cli.js';
import { parseIntakeCommand, parseIntakeSpec } from '../src/server/dataspace/intake-setup.js';

// socio-172: a company dataset, one table and an intake token made from the
// server's shell, as a named workspace admin, through the data API's and
// Settings → Data API's own services, audited `with cli`. The token's value
// goes to stdout alone, never to stderr, the audit or the disk.

const ORIGIN = 'https://socio.example.com';
const SECRET = 'intake-cli-test-session-secret-0123456789';
const TOKEN = /^cbdt_in_[A-Za-z0-9_-]{43}$/;

const SPEC = {
    dataset: { name: 'Infrastructure alerts' },
    table: {
        name: 'alerts',
        columns: [
            { name: 'id', type: 'text', primaryKey: true },
            { name: 'alertname', type: 'text' },
            { name: 'severity', type: 'TEXT' },
            { name: 'site', type: 'text' },
            { name: 'target', type: 'text' },
            { name: 'firedAt', type: 'datetime' },
        ],
    },
    token: {
        name: 'lab-alerts relay',
        fileCards: true,
        titleTemplate: '[{severity}] {alertname} - {site} {target}',
        days: null,
    },
};

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

async function world() {
    const dir = mkdtempSync(join(tmpdir(), 'socio-intake-cli-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const env = {
        AUTH_PROVIDER: 'betterauth',
        APP_ORIGIN: ORIGIN,
        SESSION_SECRET: SECRET,
        DATABASE_PATH: join(dir, 'brain.sqlite'),
        BACKUP_DIR: join(dir, 'backups'),
        USER_DATA_DIR: join(dir, 'userdata'),
    };
    const quiet = () => {};
    await authCli(['create-user', '--email', 'ada@example.com', '--name', 'Ada'], env, quiet);
    await authCli(['create-user', '--email', 'bob@example.com', '--name', 'Bob', '--role', 'member'], env, quiet);
    await authCli(['create-user', '--email', 'alice@example.com', '--name', 'Alice'], env, quiet);
    await authCli(['deactivate', '--email', 'alice@example.com'], env, quiet);
    const db = new DatabaseSync(env.DATABASE_PATH);
    cleanup.push(() => db.isOpen && db.close());
    const run = async (argv: string[], spec: unknown = SPEC) => {
        const out: string[] = [];
        const err: string[] = [];
        let read = 0;
        const code = await intakeCli(argv, env, {
            readStdin: async () => {
                read += 1;
                return typeof spec === 'string' ? spec : JSON.stringify(spec);
            },
            print: (line) => out.push(line),
            note: (line) => err.push(line),
        });
        return { code, out, err: err.join('\n'), read };
    };
    const setup = (as = 'ada@example.com', spec: unknown = SPEC, ...flags: string[]) =>
        run(['setup-intake', '--as', as, ...flags], spec);
    const datasets = () =>
        db.prepare("SELECT id, name FROM data_datasets WHERE ownerUserId = 'ws:workspace'").all() as Array<{
            id: string;
            name: string;
        }>;
    const intakeTokens = () =>
        db
            .prepare('SELECT id, name, hash, createdBy, revokedAt, card, tableName FROM data_intake_tokens')
            .all() as Array<{
            id: string;
            name: string;
            hash: string;
            createdBy: string;
            revokedAt: number | null;
            card: string | null;
            tableName: string;
        }>;
    const apiTokens = () =>
        db.prepare('SELECT id, name, createdBy, revokedAt FROM data_api_tokens').all() as Array<{
            id: string;
            name: string;
            createdBy: string;
            revokedAt: number | null;
        }>;
    const audit = () =>
        db
            .prepare(
                "SELECT actor, action, targetKind, targetId, detail FROM workspace_audit WHERE targetKind IN ('intake_token', 'data_api_token') ORDER BY rowid",
            )
            .all() as Array<{ actor: string; action: string; targetKind: string; targetId: string; detail: string }>;
    const userId = (email: string) =>
        (db.prepare('SELECT appUserId FROM auth_user WHERE email = ?').get(email) as { appUserId: string }).appUserId;
    const columns = (datasetId: string) => {
        const file = new DatabaseSync(
            join(env.USER_DATA_DIR, userDirName('ws:workspace'), 'datasets', `${datasetId}.sqlite`),
        );
        try {
            return file.prepare('PRAGMA table_info(alerts)').all() as Array<{ name: string; type: string; pk: number }>;
        } catch {
            return [];
        } finally {
            file.close();
        }
    };
    return { env, dir, db, run, setup, datasets, intakeTokens, apiTokens, audit, userId, columns };
}

it('reads the command line and the spec, refusing a bad one with its first problem', () => {
    expect(parseIntakeCommand(['setup-intake', '--as', 'Ada@Example.com'])).toEqual({
        as: 'ada@example.com',
        dryRun: false,
        rotate: false,
    });
    expect(parseIntakeCommand(['setup-intake', '--as', 'a@example.com', '--spec', 's.json', '--dry-run'])).toEqual({
        as: 'a@example.com',
        spec: 's.json',
        dryRun: true,
        rotate: false,
    });
    for (const argv of [
        ['setup-intake'],
        ['setup-intake', '--as'],
        ['setup-intake', '--as', 'a@example.com', '--token', 'x'],
        ['make-intake', '--as', 'a@example.com'],
        ['setup-intake', 'extra', '--as', 'a@example.com'],
    ]) {
        expect(() => parseIntakeCommand(argv)).toThrow(/^Use: /);
    }
    expect(parseIntakeSpec(JSON.stringify(SPEC)).table.columns[0]).toMatchObject({ type: 'TEXT', primaryKey: true });
    const bad: Array<[unknown, RegExp]> = [
        ['{', /not JSON/],
        [{ ...SPEC, extra: 1 }, /invalid/],
        [{ ...SPEC, dataset: { name: '' } }, /at dataset\.name/],
        [{ ...SPEC, table: { name: 'alerts', columns: [] } }, /at table\.columns/],
        [
            { ...SPEC, table: { name: 'alerts', columns: [{ name: 'id', type: 'varchar' }] } },
            /at table\.columns\.0\.type/,
        ],
        [{ ...SPEC, token: { ...SPEC.token, days: 0 } }, /at token\.days/],
        [{ ...SPEC, token: { name: 'x', titleTemplate: '{id}' } }, /need "fileCards": true/],
        [{ ...SPEC, token: { ...SPEC.token, titleTemplate: '{nope} here' } }, /names no column “nope”/],
        [{ ...SPEC, token: { ...SPEC.token, titleTemplate: '[{Severity}] here' } }, /names no column “Severity”/],
        [{ ...SPEC, token: { ...SPEC.token, titleTemplate: undefined } }, /at token\.titleTemplate/],
    ];
    for (const [spec, reason] of bad) {
        expect(() => parseIntakeSpec(typeof spec === 'string' ? spec : JSON.stringify(spec))).toThrow(reason);
    }
});

it('makes the dataset, table and token as the admin, the token on stdout alone, audited with cli', async () => {
    const w = await world();
    const made = await w.setup();
    expect(made.code).toBe(0);
    expect(made.out).toHaveLength(1);
    const token = made.out[0]!;
    expect(token).toMatch(TOKEN);
    expect(made.err).not.toContain(token);
    expect(made.err).toMatch(/Made intake token “lab-alerts relay”/);

    const [dataset] = w.datasets();
    expect(dataset).toMatchObject({ name: 'Infrastructure alerts' });
    expect(made.err).toContain(`POST /api/data/datasets/${dataset!.id}/tables/alerts/rows`);
    expect(w.columns(dataset!.id).map((column) => [column.name, column.type, column.pk])).toEqual([
        ['id', 'TEXT', 1],
        ['alertname', 'TEXT', 0],
        ['severity', 'TEXT', 0],
        ['site', 'TEXT', 0],
        ['target', 'TEXT', 0],
        ['firedAt', 'DATETIME', 0],
    ]);

    const ada = w.userId('ada@example.com');
    const [intake] = w.intakeTokens();
    expect(intake).toMatchObject({ name: 'lab-alerts relay', createdBy: ada, revokedAt: null, tableName: 'alerts' });
    expect(JSON.parse(intake!.card!)).toEqual({ titleTemplate: SPEC.token.titleTemplate });
    // The run's own data API token is revoked before it ends.
    const [api] = w.apiTokens();
    expect(api).toMatchObject({ name: 'Intake setup (cli)', createdBy: ada, revokedAt: expect.any(Number) });

    const lines = w.audit();
    expect(lines.map((line) => [line.targetKind, line.action, line.actor])).toEqual([
        ['data_api_token', 'create', ada],
        ['data_api_token', 'use', `token:${api!.id}`],
        ['data_api_token', 'use', `token:${api!.id}`],
        ['data_api_token', 'revoke', ada],
        ['intake_token', 'create', ada],
    ]);
    for (const line of lines) {
        expect(line.detail).toMatch(/; with cli$/);
    }
    expect(lines.at(-1)!.detail).toMatch(/^“lab-alerts relay”: insert into Infrastructure alerts\.alerts; no expiry/);

    // The value is nowhere but stdout: not the audit, the database or any file.
    expect(JSON.stringify(lines)).not.toContain(token);
    expect(JSON.stringify(w.intakeTokens())).not.toContain(token);
    const files = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
        );
    for (const file of files(w.dir)) {
        expect(readFileSync(file).includes(Buffer.from(token.slice(8)))).toBe(false);
    }
});

it('reruns without a second dataset, refuses a live token of the name, and rotates on --rotate', async () => {
    const w = await world();
    const first = await w.setup();
    expect(first.code).toBe(0);

    const again = await w.setup();
    expect(again).toMatchObject({ code: 1, out: [] });
    expect(again.err).toMatch(/has a live intake token named “lab-alerts relay” already: pass --rotate/);
    expect(w.datasets()).toHaveLength(1);
    expect(w.intakeTokens()).toHaveLength(1);

    const rotated = await w.setup('ada@example.com', SPEC, '--rotate');
    expect(rotated.code).toBe(0);
    expect(rotated.out[0]).toMatch(TOKEN);
    expect(rotated.out[0]).not.toBe(first.out[0]);
    expect(rotated.err).toMatch(/Dataset “Infrastructure alerts” \(.+\): exists, kept\./);
    expect(rotated.err).toMatch(/Table alerts: exists with the spec’s columns, kept\./);
    expect(rotated.err).toMatch(/Revoked 1 older one/);
    expect(w.datasets()).toHaveLength(1);
    const tokens = w.intakeTokens();
    expect(tokens).toHaveLength(2);
    expect(tokens.filter((token) => token.revokedAt === null)).toHaveLength(1);
    // Nothing needed making: no second data API token.
    expect(w.apiTokens()).toHaveLength(1);
    expect(
        w
            .audit()
            .slice(-2)
            .map((line) => [line.targetKind, line.action, line.detail]),
    ).toEqual([
        ['intake_token', 'create', expect.stringMatching(/; with cli$/)],
        ['intake_token', 'revoke', '“lab-alerts relay” revoked; with cli'],
    ]);

    // Another token name on the same table: a second token, same dataset.
    const second = await w.setup('ada@example.com', { ...SPEC, token: { name: 'second relay' } });
    expect(second.code).toBe(0);
    expect(w.datasets()).toHaveLength(1);

    // Columns that don't match the table are refused, changing nothing.
    const changed = {
        ...SPEC,
        table: { name: 'alerts', columns: [...SPEC.table.columns.slice(0, 5), { name: 'firedAt', type: 'integer' }] },
        token: { name: 'third relay' },
    };
    const mismatch = await w.setup('ada@example.com', changed);
    expect(mismatch).toMatchObject({ code: 1, out: [] });
    expect(mismatch.err).toMatch(/columns don’t match the spec: “firedAt” is DATETIME, not INTEGER/);
    const missing = await w.setup('ada@example.com', {
        ...changed,
        table: { name: 'alerts', columns: SPEC.table.columns.slice(0, 5) },
    });
    expect(missing.err).toMatch(/it has a column “firedAt” the spec doesn’t/);
    expect(w.intakeTokens()).toHaveLength(3);
    // Names are exact: an intake row's columns and a card's placeholders are read by them.
    const recased = await w.setup('ada@example.com', {
        ...SPEC,
        table: {
            name: 'alerts',
            columns: SPEC.table.columns.map((c) => (c.name === 'severity' ? { ...c, name: 'Severity' } : c)),
        },
        token: { name: 'third relay', fileCards: true, titleTemplate: '[{Severity}] {alertname}' },
    });
    expect(recased).toMatchObject({ code: 1, out: [] });
    expect(recased.err).toMatch(/its column is “severity”, not “Severity”/);
    const retabled = await w.setup('ada@example.com', {
        ...SPEC,
        table: { ...SPEC.table, name: 'Alerts' },
        token: { name: 'third relay' },
    });
    expect(retabled.err).toMatch(/has a table “alerts”, not “Alerts”/);
    expect(w.intakeTokens()).toHaveLength(3);

    // A token of that name on another table is refused even with --rotate.
    const otherTable = await w.setup(
        'ada@example.com',
        { ...SPEC, table: { ...SPEC.table, name: 'other_alerts' } },
        '--rotate',
    );
    expect(otherTable.code).toBe(1);
    expect(otherTable.err).toMatch(/is on Infrastructure alerts\.alerts: give this one another name/);
    expect(w.intakeTokens()).toHaveLength(3);
});

it('makes the table in an existing dataset of that name that lacks it', async () => {
    const w = await world();
    expect(
        (
            await w.setup('ada@example.com', {
                ...SPEC,
                table: { name: 'other', columns: [{ name: 'id' }] },
                token: { name: 'other relay' },
            })
        ).code,
    ).toBe(0);
    const made = await w.setup();
    expect(made.code).toBe(0);
    expect(made.err).toMatch(/exists, kept/);
    expect(made.err).toMatch(/Made table alerts/);
    expect(w.datasets()).toHaveLength(1);
    expect(w.columns(w.datasets()[0]!.id)).toHaveLength(6);
});

it('refuses a non-admin, a deactivated admin and an unknown email before reading the spec', async () => {
    const w = await world();
    for (const [as, reason] of [
        ['bob@example.com', /bob@example.com is not a workspace admin/],
        ['alice@example.com', /alice@example.com is deactivated/],
        ['nobody@example.com', /No account with the email nobody@example.com/],
    ] as const) {
        const outcome = await w.setup(as);
        expect(outcome).toMatchObject({ code: 1, out: [], read: 0 });
        expect(outcome.err).toMatch(reason);
        expect(outcome.err.split('\n')).toHaveLength(1);
    }
    expect((await w.run(['setup-intake'])).code).toBe(2);
    const badSpec = await w.setup('ada@example.com', '{"dataset":');
    expect(badSpec).toMatchObject({ code: 1, out: [] });
    expect(badSpec.err).toMatch(/not JSON/);
    expect(w.datasets()).toEqual([]);
    expect(w.intakeTokens()).toEqual([]);
    expect(w.apiTokens()).toEqual([]);
    expect(w.audit()).toEqual([]);
    const keyless = await intakeCli(
        ['setup-intake', '--as', 'ada@example.com'],
        { ...w.env, SESSION_SECRET: '' },
        {
            readStdin: async () => '',
            print: () => {},
            note: () => {},
        },
    );
    expect(keyless).toBe(1);
});

/** Every file under a directory and its SHA-256 (SQLite's shared-memory index aside, which a reader may touch). */
function snapshot(dir: string): Record<string, string> {
    const walk = (at: string): string[] =>
        readdirSync(at, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory() ? walk(join(at, entry.name)) : [join(at, entry.name)],
        );
    return Object.fromEntries(
        walk(dir)
            // An empty write-ahead log is what opening the database leaves, nothing written.
            .filter((file) => !file.endsWith('-shm') && !(file.endsWith('-wal') && statSync(file).size === 0))
            .map((file) => [file, createHash('sha256').update(readFileSync(file)).digest('hex')]),
    );
}

it('plans on --dry-run and writes nothing', async () => {
    const w = await world();
    const files = snapshot(w.dir);
    const dry = await w.setup('ada@example.com', SPEC, '--dry-run');
    expect(dry).toMatchObject({ code: 0, out: [] });
    expect(dry.err.split('\n')).toEqual([
        'Dataset “Infrastructure alerts”: new company dataset.',
        'Table alerts: new, 6 column(s).',
        'Intake token “lab-alerts relay”: new; no expiry; 60 rows a minute; a board card per new row, titled “[{severity}] {alertname} - {site} {target}”.',
        'As ada@example.com; the workspace audit marks each line with cli.',
        'Dry run: nothing was written.',
    ]);
    expect(w.datasets()).toEqual([]);
    expect(w.intakeTokens()).toEqual([]);
    expect(w.apiTokens()).toEqual([]);
    expect(w.audit()).toEqual([]);
    expect(existsSync(join(w.env.USER_DATA_DIR, userDirName('ws:workspace')))).toBe(false);
    // Not a byte anywhere: no migration, backup or dataset file.
    expect(snapshot(w.dir)).toEqual(files);

    // On a rerun's plan: what is kept, and the refusal a live token gets.
    expect((await w.setup()).code).toBe(0);
    const before = w.audit().length;
    const dryRotate = await w.setup('ada@example.com', SPEC, '--dry-run', '--rotate');
    expect(dryRotate.code).toBe(0);
    expect(dryRotate.err).toMatch(/exists, kept/);
    expect(dryRotate.err).toMatch(/then revokes the live one\(s\) of that name/);
    expect(w.intakeTokens()).toHaveLength(1);
    expect(w.audit()).toHaveLength(before);
});

/** A dry run's outcome against `env`, its stdout and stderr apart. */
async function dryRun(env: Record<string, string>) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await intakeCli(['setup-intake', '--as', 'ada@example.com', '--dry-run'], env, {
        readStdin: async () => JSON.stringify(SPEC),
        print: (line) => out.push(line),
        note: (line) => err.push(line),
    });
    return { code, out, err: err.join('\n') };
}

it('changes not a byte of a restored backup on a dry run, its journal mode included', async () => {
    const w = await world();
    // A backup is a VACUUM INTO copy: rollback journal, not WAL.
    const copy = backupDatabase(w.env.DATABASE_PATH, join(w.dir, 'restored')).path;
    const mode = () => {
        const db = new DatabaseSync(copy, { readOnly: true });
        try {
            return (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
        } finally {
            db.close();
        }
    };
    expect(mode()).toBe('delete');
    const files = snapshot(join(w.dir, 'restored'));
    const dry = await dryRun({ ...w.env, DATABASE_PATH: copy });
    expect(dry).toMatchObject({ code: 0, out: [] });
    expect(dry.err).toMatch(/Dry run: nothing was written\.$/);
    expect(snapshot(join(w.dir, 'restored'))).toEqual(files);
    expect(mode()).toBe('delete');
});

it('plans a dry run on a workspace the server has never opened, seeding nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'socio-intake-cli-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const env = {
        AUTH_PROVIDER: 'betterauth',
        APP_ORIGIN: ORIGIN,
        SESSION_SECRET: SECRET,
        DATABASE_PATH: join(dir, 'brain.sqlite'),
        BACKUP_DIR: join(dir, 'backups'),
        USER_DATA_DIR: join(dir, 'userdata'),
    };
    // Only the first admin: no Space, no socio yet.
    await authCli(['create-user', '--email', 'ada@example.com', '--name', 'Ada'], env, () => {});
    const files = snapshot(dir);
    const dry = await dryRun(env);
    expect(dry).toMatchObject({ code: 0, out: [] });
    expect(dry.err).toMatch(/Dataset “Infrastructure alerts”: new company dataset\./);
    expect(snapshot(dir)).toEqual(files);
});

it('refuses a dry run on a database with migrations pending, migrating nothing', async () => {
    const w = await world();
    // A step the next boot would apply (or adopt): its ledger row gone.
    const last = w.db.prepare('SELECT rowid, * FROM schema_migrations ORDER BY rowid DESC LIMIT 1').get()!;
    w.db.prepare('DELETE FROM schema_migrations WHERE rowid = ?').run(last.rowid as number);
    const files = snapshot(w.dir);
    const dry = await w.setup('ada@example.com', SPEC, '--dry-run');
    expect(dry).toMatchObject({ code: 1, out: [] });
    expect(dry.err).toMatch(/^The database needs 1 migration\(s\) this build would apply/);
    expect(snapshot(w.dir)).toEqual(files);
    // Once the server has migrated it, the dry run plans.
    const { rowid: _rowid, ...row } = last;
    const keys = Object.keys(row);
    w.db
        .prepare(`INSERT INTO schema_migrations (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
        .run(...(Object.values(row) as Array<string | number | null>));
    expect((await w.setup('ada@example.com', SPEC, '--dry-run')).code).toBe(0);
});

it('runs as a process: the spec from a file, the token alone on stdout, exit codes 0, 1 and 2', async () => {
    const w = await world();
    const spec = join(w.dir, 'spec.json');
    writeFileSync(spec, JSON.stringify(SPEC));
    const proc = (argv: string[], stdin = '') =>
        new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
            const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/dataspace/intake-cli.ts', ...argv], {
                cwd: join(import.meta.dirname, '..'),
                env: { PATH: process.env.PATH, HOME: process.env.HOME, ...w.env },
                stdio: ['pipe', 'pipe', 'pipe'],
            });
            const out: Buffer[] = [];
            const err: Buffer[] = [];
            child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
            child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
            child.on('error', reject);
            child.on('close', (code) =>
                resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }),
            );
            child.stdin.end(stdin);
        });
    const done = await proc(['setup-intake', '--as', 'ada@example.com', '--spec', spec]);
    expect(done.code).toBe(0);
    expect(done.stdout).toMatch(new RegExp(`^${TOKEN.source.slice(1, -1)}\\n$`));
    expect(done.stderr).not.toContain(done.stdout.trim());
    expect(done.stderr).toMatch(/Made intake token/);
    const rotated = await proc(['setup-intake', '--as', 'ada@example.com', '--rotate'], JSON.stringify(SPEC));
    expect(rotated.code).toBe(0);
    expect(rotated.stdout.trim()).toMatch(TOKEN);
    const refused = await proc(['setup-intake', '--as', 'bob@example.com', '--spec', spec]);
    expect(refused).toEqual({ code: 1, stdout: '', stderr: 'bob@example.com is not a workspace admin.\n' });
    const usage = await proc(['setup-intake', '--as', 'ada@example.com', '--token', 'x']);
    expect(usage.code).toBe(2);
    expect(usage.stdout).toBe('');
    expect(usage.stderr).toMatch(/^Use: /);
}, 60_000);

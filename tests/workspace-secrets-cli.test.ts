import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it } from 'vitest';

import { authCli } from '../src/server/auth/cli.js';
import { secretsCli, secretsCliHost } from '../src/server/composition/secrets-cli.js';
import { parseSecretsCommand, valueFromStdin } from '../src/server/workspace-secrets/cli.js';
import { workspaceSecrets } from '../src/server/workspace-secrets/layer.js';

// socio-148: a plugin's own Socio Secrets set from the server's shell, as a
// named workspace admin, through the same service methods and audit lines as
// Settings → Secrets, marked `with cli`. The value comes only from stdin and
// never appears in what the command writes.

const ORIGIN = 'https://socio.example.com';
const SECRET = 'secrets-cli-test-session-secret-0123456789';
const VALUE = 'jwk_FirstValue0123456789abcdef';
const NEXT = 'jwk_SecondValue0123456789abcdef';
const PLUGIN = 'reports-review';
const NAME = 'REPORTS_STAFF_CLIENT_JWK';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

async function world() {
    const dir = mkdtempSync(join(tmpdir(), 'socio-secrets-cli-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const env = {
        AUTH_PROVIDER: 'betterauth',
        APP_ORIGIN: ORIGIN,
        SESSION_SECRET: SECRET,
        DATABASE_PATH: join(dir, 'brain.sqlite'),
        BACKUP_DIR: join(dir, 'backups'),
    };
    const quiet = () => {};
    await authCli(['create-user', '--email', 'ada@example.com', '--name', 'Ada'], env, quiet);
    await authCli(['create-user', '--email', 'bob@example.com', '--name', 'Bob', '--role', 'member'], env, quiet);
    await authCli(['create-user', '--email', 'alice@example.com', '--name', 'Alice'], env, quiet);
    await authCli(['deactivate', '--email', 'alice@example.com'], env, quiet);
    const db = new DatabaseSync(env.DATABASE_PATH);
    cleanup.push(() => db.isOpen && db.close());
    const install = (id: string, manifest: Record<string, unknown>) =>
        db
            .prepare(
                "INSERT INTO plugin_installs (id, version, enabled, display, config, permissions, manifest, replicas, audience, installedAt, updatedAt) VALUES (?, '1.0.0', 1, 'tab', '{}', '[]', ?, 1, 'admins', 1, 1)",
            )
            .run(id, JSON.stringify(manifest));
    install(PLUGIN, {
        id: PLUGIN,
        name: 'Reports Review',
        version: '1.0.0',
        service: { image: 'registry.example.com/reports-review:1.0.0', port: 8080 },
        secrets: [
            { name: NAME, required: true, description: 'Staff client key' },
            { name: 'REPORTS_OPTIONAL_TOKEN', required: false },
        ],
    });
    // No service: it runs inside Socio and holds no secrets.
    install('inside', { id: 'inside', name: 'Inside', version: '1.0.0', secrets: [{ name: NAME, required: true }] });
    const userId = (email: string) =>
        (db.prepare('SELECT appUserId FROM auth_user WHERE email = ?').get(email) as { appUserId: string }).appUserId;
    const run = async (argv: string[], stdin = '') => {
        const out: string[] = [];
        const err: string[] = [];
        let read = 0;
        const code = await secretsCli(argv, env, {
            readStdin: async () => {
                read += 1;
                return stdin;
            },
            print: (line) => out.push(line),
            fail: (line) => err.push(line),
        });
        return { code, out: out.join('\n'), err: err.join('\n'), read };
    };
    const set = (stdin: string, as = 'ada@example.com', name = NAME, plugin = PLUGIN) =>
        run(['set-plugin-secret', '--plugin', plugin, '--name', name, '--as', as], stdin);
    const audit = () =>
        db
            .prepare(
                "SELECT actor, action, targetId, detail FROM workspace_audit WHERE targetKind = 'workspace_secret'",
            )
            .all() as Array<{ actor: string; action: string; targetId: string; detail: string }>;
    /** What the plugin reads now, through the server's own service. */
    const served = () => {
        const secrets = workspaceSecrets(db, { legacy: SECRET }, secretsCliHost(db), {
            audit: () => {},
            users: () => [],
        });
        const outcome = secrets.read(`plugin:${PLUGIN}`, NAME);
        return outcome.ok ? outcome.secret : undefined;
    };
    return { env, run, set, audit, served, userId };
}

it('reads the value from stdin alone, less exactly one trailing newline, and refuses an empty one', () => {
    expect(valueFromStdin(`${VALUE}\n`)).toBe(VALUE);
    expect(valueFromStdin(`${VALUE}\r\n`)).toBe(VALUE);
    expect(valueFromStdin(`${VALUE}\n\n`)).toBe(`${VALUE}\n`);
    expect(valueFromStdin(` ${VALUE} `)).toBe(` ${VALUE} `);
    expect(() => valueFromStdin('')).toThrow(/empty/);
    expect(() => valueFromStdin('\n')).toThrow(/empty/);
    // No option takes a value, and a refused command line is never echoed.
    for (const argv of [
        ['set-plugin-secret', '--plugin', PLUGIN, '--name', NAME, '--as', 'ada@example.com', '--value', VALUE],
        ['set-plugin-secret', '--plugin', PLUGIN, '--name', NAME, '--as', 'ada@example.com', VALUE],
        ['set-plugin-secret', '--plugin', PLUGIN, '--name', NAME],
        ['list-plugin-secrets'],
        ['remove-plugin-secret', '--plugin', PLUGIN],
    ]) {
        let message = '';
        try {
            parseSecretsCommand(argv);
        } catch (error) {
            message = (error as Error).message;
            expect((error as { code: number }).code).toBe(2);
        }
        expect(message).toMatch(/^Use: /);
        expect(message).not.toContain(VALUE);
    }
});

it("creates the plugin's own secret, then a new version, audited as the admin with cli", async () => {
    const w = await world();
    expect((await w.run(['list-plugin-secrets', '--plugin', PLUGIN])).out).toBe(
        `${NAME}\tnot set\trequired\nREPORTS_OPTIONAL_TOKEN\tnot set\toptional`,
    );

    const created = await w.set(`${VALUE}\n`);
    expect(created).toMatchObject({ code: 0, err: '' });
    expect(created.out).toBe(`Created ${NAME} for ${PLUGIN}: version 1. Audited as ada@example.com, with cli.`);
    expect(w.served()).toMatchObject({ value: VALUE, version: 1 });

    const replaced = await w.set(NEXT);
    expect(replaced.code).toBe(0);
    expect(replaced.out).toMatch(
        new RegExp(`^Replaced ${NAME} for ${PLUGIN}: version 2; version 1 stays readable until \\S+Z\\. Audited`),
    );
    expect(w.served()).toMatchObject({ value: NEXT, version: 2 });

    const listed = await w.run(['list-plugin-secrets', '--plugin', PLUGIN]);
    expect(listed.out).toBe(`${NAME}\tset\trequired\nREPORTS_OPTIONAL_TOKEN\tnot set\toptional`);

    // The page's audit lines, by the admin's user id, each marked `with cli`.
    const ada = w.userId('ada@example.com');
    const lines = w.audit().filter((line) => line.action !== 'read');
    expect(lines).toEqual([
        {
            actor: ada,
            action: 'create',
            targetId: expect.any(String),
            detail: `${NAME} (workload plugin=${PLUGIN}): version 1 set; with cli`,
        },
        {
            actor: ada,
            action: 'update',
            targetId: lines[0]!.targetId,
            detail: expect.stringMatching(
                new RegExp(
                    `^${NAME} \\(workload plugin=${PLUGIN}\\): version 2 set; version 1 readable until \\S+; with cli$`,
                ),
            ),
        },
    ]);
    // Never the value, in any line or output.
    for (const text of [created.out, replaced.out, listed.out, JSON.stringify(w.audit())]) {
        expect(text).not.toContain(VALUE);
        expect(text).not.toContain(NEXT);
    }
});

it('refuses a non-admin, an undeclared name, a plugin with no service and an empty value, changing nothing', async () => {
    const w = await world();
    const refusals = [
        [await w.set(VALUE, 'bob@example.com'), /bob@example.com is not a workspace admin/],
        [await w.set(VALUE, 'alice@example.com'), /alice@example.com is deactivated/],
        [await w.set(VALUE, 'nobody@example.com'), /No account with the email nobody@example.com/],
        [await w.set(VALUE, 'ada@example.com', 'NOT_DECLARED'), /Reports Review doesn’t declare NOT_DECLARED/],
        [await w.set(VALUE, 'ada@example.com', NAME, 'inside'), /No installed service plugin inside/],
        [await w.set(VALUE, 'ada@example.com', NAME, 'missing'), /No installed service plugin missing/],
    ] as const;
    for (const [outcome, reason] of refusals) {
        expect(outcome.code).toBe(1);
        expect(outcome.out).toBe('');
        expect(outcome.err).toMatch(reason);
        expect(outcome.err.split('\n')).toHaveLength(1);
        expect(outcome.err).not.toContain(VALUE);
        // Refused before the value is read.
        expect(outcome.read).toBe(0);
    }
    for (const empty of ['', '\n', '\r\n']) {
        const outcome = await w.set(empty);
        expect(outcome).toMatchObject({ code: 1, out: '', read: 1 });
        expect(outcome.err).toMatch(/The value is empty/);
    }
    expect((await w.run(['list-plugin-secrets', '--plugin', 'missing'])).code).toBe(1);
    expect((await w.run(['set-plugin-secret', '--plugin', PLUGIN])).code).toBe(2);
    expect(w.audit()).toEqual([]);
    expect(w.served()).toBeUndefined();
    // Without the server's keys nothing could be sealed for it.
    const keyless = await secretsCli(
        ['list-plugin-secrets', '--plugin', PLUGIN],
        { ...w.env, SESSION_SECRET: '' },
        {
            readStdin: async () => '',
            print: () => {},
            fail: () => {},
        },
    );
    expect(keyless).toBe(1);
});

it('runs as a process: the value on stdin, exit codes 0, 1 and 2, the value never printed', async () => {
    const w = await world();
    const proc = (argv: string[], stdin: string) =>
        new Promise<{ code: number | null; output: string }>((resolve, reject) => {
            const child = spawn(
                process.execPath,
                ['--import', 'tsx', 'src/server/workspace-secrets/secrets-cli.ts', ...argv],
                {
                    cwd: join(import.meta.dirname, '..'),
                    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...w.env },
                    stdio: ['pipe', 'pipe', 'pipe'],
                },
            );
            const chunks: Buffer[] = [];
            child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
            child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));
            child.on('error', reject);
            child.on('close', (code) => resolve({ code, output: Buffer.concat(chunks).toString() }));
            child.stdin.end(stdin);
        });
    const args = ['set-plugin-secret', '--plugin', PLUGIN, '--name', NAME, '--as', 'ada@example.com'];
    const done = await proc(args, `${VALUE}\n`);
    expect(done.code).toBe(0);
    expect(done.output).toMatch(/^Created REPORTS_STAFF_CLIENT_JWK for reports-review: version 1\./);
    expect(w.served()).toMatchObject({ value: VALUE });
    // Every byte but the one trailing newline is the value, a leading U+FEFF too.
    const bom = await proc(args, `\uFEFF${NEXT}\n`);
    expect(bom.code).toBe(0);
    expect(w.served()).toMatchObject({ value: `\uFEFF${NEXT}`, version: 2 });
    const refused = await proc([...args.slice(0, -1), 'bob@example.com'], NEXT);
    expect(refused).toEqual({ code: 1, output: 'bob@example.com is not a workspace admin.\n' });
    const usage = await proc([...args, '--value', NEXT], '');
    expect(usage.code).toBe(2);
    expect(usage.output).toMatch(/^Use: /);
    for (const output of [done.output, bom.output, refused.output, usage.output]) {
        expect(output).not.toContain(VALUE);
        expect(output).not.toContain(NEXT);
    }
}, 60_000);

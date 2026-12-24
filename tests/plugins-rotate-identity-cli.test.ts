import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it, vi } from 'vitest';

import { authCli } from '../src/server/auth/cli.js';
import { pluginsCli } from '../src/server/composition/plugins-cli.js';
import { secretsCliHost } from '../src/server/composition/secrets-cli.js';
import { parsePluginsCommand, runPluginsCommand } from '../src/server/plugins/cli.js';
import type { PluginRuntime } from '../src/server/plugins/contract.js';
import { workspaceSecrets } from '../src/server/workspace-secrets/layer.js';

// socio-185: a plugin's identity rotated from the server's shell, as a named
// workspace admin, through the same service call and audit line as the
// plugin page's Rotate identity, marked `with cli`. The apps runtime is a
// fake here; what it is given (the identity token) never appears in what the
// command writes.

const ORIGIN = 'https://socio.example.com';
const SECRET = 'plugins-cli-test-session-secret-0123456789';
const RUNTIME_TOKEN = 'plugins-cli-test-runtime-token-0123456789';
const IMAGE = (name: string) => `company-brain-plugin-${name}@sha256:${'a'.repeat(64)}`;

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

async function world() {
    const dir = mkdtempSync(join(tmpdir(), 'socio-plugins-cli-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const env: Record<string, string> = {
        AUTH_PROVIDER: 'betterauth',
        APP_ORIGIN: ORIGIN,
        APPS_HOST: 'apps.example.com',
        // Loopback, nothing listening: the tests' runtime is the fake below.
        APPS_RUNTIME_URL: 'http://127.0.0.1:9',
        APPS_RUNTIME_TOKEN: RUNTIME_TOKEN,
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
    const install = (id: string, manifest: Record<string, unknown>, enabled = 1) =>
        db
            .prepare(
                "INSERT INTO plugin_installs (id, version, enabled, display, config, permissions, manifest, replicas, audience, installedAt, updatedAt) VALUES (?, '1.0.0', ?, 'tab', '{}', '[]', ?, 1, 'admins', 1, 1)",
            )
            .run(id, enabled, JSON.stringify(manifest));
    const service = (id: string, name: string) => ({
        id,
        name,
        version: '1.0.0',
        service: { image: IMAGE(id), port: 8080 },
    });
    install('reports', service('reports', 'Reports'));
    install('sync', service('sync', 'Bookings sync'));
    install('paused', service('paused', 'Paused'), 0);
    // No service: it runs inside Socio and has no identity.
    install('inside', { id: 'inside', name: 'Inside', version: '1.0.0' });
    db.close();

    const provisions: Array<{ id: string; version?: number }> = [];
    const delivered: string[] = [];
    const failing = new Set<string>();
    const logins: string[] = [];
    const runtime: PluginRuntime = {
        provisionService: async (
            id: string,
            _spec: unknown,
            identity?: { token: string; version: number },
            registry?: { password: string },
        ) => {
            provisions.push({ id, ...(identity ? { version: identity.version } : {}) });
            if (registry) {
                logins.push(registry.password);
            }
            if (identity) {
                delivered.push(identity.token);
            }
            if (failing.has(id)) {
                throw new Error('The runtime refused.');
            }
            return { id };
        },
        scaleService: async () => {},
        removeService: async () => {},
        // No service status: the settle after a provision has nothing to compare.
        serviceStatus: async () => undefined,
    } as unknown as PluginRuntime;
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(console, method));
    cleanup.push(() => vi.restoreAllMocks());
    const run = async (argv: string[], over: Record<string, string> = {}) => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await pluginsCli(
            argv,
            { ...env, ...over },
            { print: (line) => out.push(line), fail: (line) => err.push(line) },
            { runtime },
        );
        // Everything it says goes through print (stdout) and fail (stderr): nothing to the console.
        for (const spy of consoles) {
            expect(spy).not.toHaveBeenCalled();
        }
        return { code, out: out.join('\n'), err: err.join('\n') };
    };
    const rotate = (target: string[], as = 'ada@example.com', extra: string[] = []) =>
        run(['rotate-identity', '--as', as, ...target, ...extra]);
    const read = <T>(sql: string, ...args: string[]) => {
        const reader = new DatabaseSync(env.DATABASE_PATH, { readOnly: true });
        try {
            return reader
                .prepare(sql)
                .all(...args)
                .map((row) => ({ ...row })) as T[];
        } finally {
            reader.close();
        }
    };
    const audit = () =>
        read<{ actor: string; action: string; targetId: string; detail: string }>(
            "SELECT actor, action, targetId, detail FROM workspace_audit WHERE targetKind = 'plugin' ORDER BY id",
        );
    const versions = (id: string) =>
        read<{ version: number }>(
            "SELECT version FROM plugin_identities WHERE pluginId = ? AND state = 'current'",
            id,
        ).map((row) => row.version);
    const userId = (email: string) =>
        read<{ appUserId: string }>('SELECT appUserId FROM auth_user WHERE email = ?', email)[0]!.appUserId;
    /** Nothing secret in what the command wrote: no identity token, the runtime's token or the session secret. */
    const secretFree = (...texts: string[]) => {
        for (const text of texts) {
            for (const secret of [...delivered, RUNTIME_TOKEN, SECRET]) {
                expect(text).not.toContain(secret);
            }
            expect(text).not.toMatch(/cbpi_|proof|CB_ACTOR_KEY|CB_PLUGIN_PROOF/i);
        }
    };
    /** A change to the database as another process would make it. */
    const write = (sql: string) => {
        const writer = new DatabaseSync(env.DATABASE_PATH);
        try {
            writer.exec(sql);
        } finally {
            writer.close();
        }
    };
    /** An admin's PLUGIN_REGISTRY_AUTH workspace secret, as Settings → Secrets saves it. */
    const saveRegistryLogin = async (password: string) => {
        const writer = new DatabaseSync(env.DATABASE_PATH);
        try {
            const secrets = workspaceSecrets(writer, { legacy: SECRET }, secretsCliHost(writer), {
                audit: () => {},
                users: () => [],
            });
            await secrets.create(userId('ada@example.com'), {
                name: 'PLUGIN_REGISTRY_AUTH',
                scope: 'workspace',
                description: '',
                value: JSON.stringify({ registry: 'registry.example.com', username: 'socio-pull', password }),
            });
        } finally {
            writer.close();
        }
    };
    const secretAudit = () =>
        read<{ actor: string; action: string; detail: string }>(
            "SELECT actor, action, detail FROM workspace_audit WHERE targetKind = 'workspace_secret' ORDER BY id",
        );
    return {
        env,
        dir,
        run,
        rotate,
        audit,
        secretAudit,
        versions,
        userId,
        provisions,
        delivered,
        failing,
        logins,
        write,
        saveRegistryLogin,
        secretFree,
    };
}

it('parses one target, --plugin or --all, with --as, and refuses anything else as usage', () => {
    expect(parsePluginsCommand(['rotate-identity', '--as', 'Ada@Example.com', '--plugin', 'sync'])).toEqual({
        kind: 'rotate-identity',
        as: 'ada@example.com',
        target: { pluginId: 'sync' },
        dryRun: false,
    });
    expect(parsePluginsCommand(['rotate-identity', '--as', 'ada@example.com', '--all', '--dry-run'])).toEqual({
        kind: 'rotate-identity',
        as: 'ada@example.com',
        target: 'all',
        dryRun: true,
    });
    for (const argv of [
        [],
        ['rotate-identity', '--plugin', 'sync'],
        ['rotate-identity', '--as', 'ada@example.com'],
        ['rotate-identity', '--as', 'ada@example.com', '--plugin', 'sync', '--all'],
        ['rotate-identity', '--as', 'ada@example.com', '--plugin', ' '],
        ['rotate-identity', '--as', 'ada@example.com', '--all', 'extra'],
        ['rotate-secrets', '--as', 'ada@example.com', '--all'],
        ['rotate-identity', '--as', 'ada@example.com', '--all', '--token', 'x'],
    ]) {
        expect(() => parsePluginsCommand(argv)).toThrow(/^Use: /);
    }
});

it('refuses unknown, deactivated and non-admin accounts, rotating nothing', async () => {
    const w = await world();
    for (const [as, reason] of [
        ['nobody@example.com', 'No account with the email nobody@example.com.'],
        ['alice@example.com', 'alice@example.com is deactivated.'],
        ['bob@example.com', 'bob@example.com is not a workspace admin.'],
    ] as const) {
        expect(await w.rotate(['--all'], as)).toEqual({ code: 1, out: '', err: reason });
        expect(await w.rotate(['--plugin', 'sync'], as)).toEqual({ code: 1, out: '', err: reason });
    }
    expect(w.provisions).toEqual([]);
    expect(w.audit()).toEqual([]);
    expect(w.versions('sync')).toEqual([]);
    // Usage is exit 2, before anything opens.
    expect((await w.run(['rotate-identity', '--all'])).code).toBe(2);
});

it('rotates one plugin with --plugin, as the page does, audited as the admin with cli', async () => {
    const w = await world();
    const first = await w.rotate(['--plugin', 'sync']);
    expect(first).toEqual({
        code: 0,
        out: 'sync: rotated (identity version none → 1).\nAudited as ada@example.com, with cli.',
        // The plugin service's own log line, as the server logs it: stderr.
        err: "Plugins: rotated sync's identity (version 1).",
    });
    const second = await w.rotate(['--plugin', 'sync']);
    expect(second.code).toBe(0);
    expect(second.out).toMatch(/^sync: rotated \(identity version 1 → 2\)\./);
    expect(w.provisions).toEqual([
        { id: 'sync', version: 1 },
        { id: 'sync', version: 2 },
    ]);
    expect(w.versions('sync')).toEqual([2]);
    expect(w.versions('reports')).toEqual([]);
    const ada = w.userId('ada@example.com');
    expect(w.audit()).toEqual([
        { actor: ada, action: 'update', targetId: 'sync', detail: 'identity rotated: version none → 1; with cli' },
        { actor: ada, action: 'update', targetId: 'sync', detail: 'identity rotated: version 1 → 2; with cli' },
    ]);
    w.secretFree(first.out, first.err, second.out, second.err, JSON.stringify(w.audit()));

    // What the service refuses, it refuses here too, with its own words.
    const paused = await w.rotate(['--plugin', 'paused']);
    expect(paused).toEqual({
        code: 1,
        out: '',
        err: 'paused: not rotated: Only an enabled plugin service has an identity to rotate.',
    });
    expect((await w.rotate(['--plugin', 'inside'])).err).toBe(
        'inside: not rotated: Only an enabled plugin service has an identity to rotate.',
    );
    expect((await w.rotate(['--plugin', 'missing'])).err).toBe('missing: not rotated: That plugin is not installed.');
    expect(w.provisions).toHaveLength(2);
    expect(w.audit()).toHaveLength(2);
});

it('rotates every installed, enabled service plugin with --all; a failure on one does not stop the rest', async () => {
    const w = await world();
    w.failing.add('reports');
    const outcome = await w.rotate(['--all']);
    expect(outcome.code).toBe(1);
    expect(outcome.err).toBe(
        ['reports: not rotated: The runtime refused.', "Plugins: rotated sync's identity (version 1)."].join('\n'),
    );
    expect(outcome.out).toBe(
        [
            'sync: rotated (identity version none → 1).',
            '1 of 2 rotated; 1 failed. Audited as ada@example.com, with cli.',
        ].join('\n'),
    );
    // One at a time, in install order; the disabled and in-Socio plugins untouched.
    expect(w.provisions.map((entry) => entry.id)).toEqual(['reports', 'sync']);
    // The failed provision's identity was abandoned: the running service keeps its own.
    expect(w.versions('reports')).toEqual([]);
    expect(w.versions('sync')).toEqual([1]);
    expect(w.audit().map((line) => [line.targetId, line.detail])).toEqual([
        ['sync', 'identity rotated: version none → 1; with cli'],
    ]);
    w.secretFree(outcome.out, outcome.err, JSON.stringify(w.audit()));

    w.failing.clear();
    const again = await w.rotate(['--all']);
    expect(again.code).toBe(0);
    // The abandoned version 1 is retired: reports' first live identity is version 2.
    expect(again.out).toBe(
        [
            'reports: rotated (identity version none → 2).',
            'sync: rotated (identity version 1 → 2).',
            '2 of 2 rotated. Audited as ada@example.com, with cli.',
        ].join('\n'),
    );
    expect(again.err).toBe(
        ["Plugins: rotated reports's identity (version 2).", "Plugins: rotated sync's identity (version 2)."].join(
            '\n',
        ),
    );
    w.secretFree(again.out, again.err);
});

it('lists what --dry-run would rotate and writes nothing, not even a migration backup', async () => {
    const w = await world();
    await w.rotate(['--plugin', 'sync']);
    const before = readFileSync(w.env.DATABASE_PATH);
    const backups = existsSync(w.env.BACKUP_DIR);
    const audited = w.audit();
    const dry = await w.rotate(['--all'], 'ada@example.com', ['--dry-run']);
    expect(dry).toEqual({
        code: 0,
        out: [
            'reports: would rotate (identity version none).',
            'sync: would rotate (identity version 1).',
            'Dry run: nothing was rotated.',
        ].join('\n'),
        err: '',
    });
    const one = await w.rotate(['--plugin', 'paused'], 'ada@example.com', ['--dry-run']);
    expect(one).toEqual({
        code: 1,
        out: 'Dry run: nothing was rotated.',
        err: 'paused: not rotated: Only an enabled plugin service has an identity to rotate.',
    });
    // A dry run checks the admin too.
    expect((await w.rotate(['--all'], 'bob@example.com', ['--dry-run'])).code).toBe(1);
    expect(w.provisions).toHaveLength(1);
    expect(w.audit()).toEqual(audited);
    expect(readFileSync(w.env.DATABASE_PATH).equals(before)).toBe(true);
    expect(existsSync(w.env.BACKUP_DIR)).toBe(backups);
});

it('refuses where it cannot reach the apps runtime, before it opens the database', async () => {
    const w = await world();
    const before = readFileSync(w.env.DATABASE_PATH);
    const unreachable: Array<Record<string, string>> = [
        { APPS_RUNTIME_URL: '' },
        { APPS_RUNTIME_TOKEN: '' },
        { APPS_HOST: '', APP_ORIGIN: '' },
    ];
    for (const over of unreachable) {
        const outcome = await w.run(['rotate-identity', '--as', 'ada@example.com', '--all'], over);
        expect(outcome.code).toBe(1);
        expect(outcome.out).toBe('');
        expect(outcome.err).toMatch(/APPS_RUNTIME_URL|APPS_RUNTIME_TOKEN|APPS_HOST/);
        w.secretFree(outcome.err);
    }
    // Without the server's keys the registry login's Socio Secret can't be read.
    expect((await w.run(['rotate-identity', '--as', 'ada@example.com', '--all'], { SESSION_SECRET: '' })).code).toBe(1);
    expect(w.provisions).toEqual([]);
    expect(readFileSync(w.env.DATABASE_PATH).equals(before)).toBe(true);
});

it('says a rotation happened when only its audit line failed, and writes the line once it can', async () => {
    const w = await world();
    w.write(
        "CREATE TRIGGER no_audit BEFORE INSERT ON workspace_audit BEGIN SELECT RAISE(ABORT, 'audit storage unavailable'); END;",
    );
    const outcome = await w.rotate(['--plugin', 'sync']);
    expect(outcome.code).toBe(1);
    // The identity did change: the status says so, and stderr says the line is missing.
    expect(outcome.out).toBe('sync: rotated (identity version none → 1).');
    expect(outcome.err).toBe(
        [
            "Plugins: rotated sync's identity (version 1).",
            'sync: rotated, but its audit line is not written yet: audit storage unavailable',
            'The audit lines held back could not be written: audit storage unavailable',
        ].join('\n'),
    );
    expect(w.versions('sync')).toEqual([1]);
    expect(w.audit()).toEqual([]);
    w.write('DROP TRIGGER no_audit;');
    const next = await w.rotate(['--plugin', 'sync']);
    expect(next.code).toBe(0);
    expect(w.audit().map((line) => line.detail)).toEqual(['identity rotated: version 1 → 2; with cli']);
    w.secretFree(outcome.out, outcome.err, next.out, next.err);
});

it('tries a held-back audit flush again before it ends, after a failed rotation too', async () => {
    const queued: string[] = [];
    const written: string[] = [];
    let refusals = 1;
    const err: string[] = [];
    const code = await runPluginsCommand(parsePluginsCommand(['rotate-identity', '--as', 'ada@example.com', '--all']), {
        plugins: {
            list: () => [{ id: 'sync', mode: 'service', enabled: true }],
            identityIssue: () => undefined,
            rotateIdentity: async () => {
                // What the attempt read before the runtime refused.
                queued.push('PLUGIN_REGISTRY_AUTH read');
                throw new Error('The runtime refused.');
            },
        },
        admin: () => ({ userId: 'u-ada' }),
        audit: (entry) => queued.push(entry.detail ?? ''),
        flushAudit: async () => {
            if (refusals-- > 0) {
                throw new Error('database is locked');
            }
            written.push(...queued.splice(0));
        },
        print: () => {},
        fail: (line) => err.push(line),
    });
    expect(code).toBe(1);
    expect(written).toEqual(['PLUGIN_REGISTRY_AUTH read']);
    expect(queued).toEqual([]);
    expect(err).toEqual([
        'sync: not rotated: The runtime refused.',
        'The audit lines are not written yet: database is locked',
        'The audit lines held back are written now.',
    ]);
});

it('audits the registry login read when the provision it was for fails', async () => {
    const w = await world();
    const password = 'registry-pull-password-0123456789';
    await w.saveRegistryLogin(password);
    w.failing.add('sync');
    const outcome = await w.rotate(['--plugin', 'sync']);
    expect(outcome).toEqual({ code: 1, out: '', err: 'sync: not rotated: The runtime refused.' });
    // The runtime was given the login, so its read is in the audit, by Socio, with cli.
    expect(w.logins).toEqual([password]);
    expect(w.secretAudit()).toEqual([
        {
            actor: 'system:plugins',
            action: 'read',
            detail: 'PLUGIN_REGISTRY_AUTH: version 1 read by system:plugins; with cli',
        },
    ]);
    expect(w.audit()).toEqual([]);
    w.secretFree(outcome.out, outcome.err);
    expect(outcome.err).not.toContain(password);
});

it('runs as a process: exit codes 0, 1 and 2, statuses only', async () => {
    const w = await world();
    const proc = (argv: string[], over: Record<string, string> = {}) =>
        new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
            const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/plugins/plugins-cli.ts', ...argv], {
                cwd: join(import.meta.dirname, '..'),
                env: { PATH: process.env.PATH, HOME: process.env.HOME, ...w.env, ...over },
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            const stdout: Buffer[] = [];
            const stderr: Buffer[] = [];
            child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
            child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
            child.on('error', reject);
            child.on('close', (code) =>
                resolve({
                    code,
                    stdout: Buffer.concat(stdout).toString(),
                    stderr: Buffer.concat(stderr).toString(),
                }),
            );
        });
    const dry = await proc(['rotate-identity', '--as', 'ada@example.com', '--all', '--dry-run']);
    expect(dry).toEqual({
        code: 0,
        stdout: 'reports: would rotate (identity version none).\nsync: would rotate (identity version none).\nDry run: nothing was rotated.\n',
        stderr: '',
    });
    const refused = await proc(['rotate-identity', '--as', 'ada@example.com', '--all'], { APPS_RUNTIME_URL: '' });
    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toMatch(/^The apps runtime isn’t set here[^\n]*\n$/);
    // The real runtime client, with nothing listening: each plugin fails, none prints a secret.
    const unreachable = await proc(['rotate-identity', '--as', 'ada@example.com', '--plugin', 'sync']);
    expect(unreachable).toEqual({
        code: 1,
        stdout: '',
        stderr: 'sync: not rotated: The workspace app runtime is unavailable right now.\n',
    });
    // A loopback apps runtime that takes the provision: the whole of stdout and stderr is statuses.
    const tokens: string[] = [];
    let bearer = '';
    const server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
            bearer = request.headers.authorization ?? '';
            response.setHeader('content-type', 'application/json');
            if (request.method === 'PUT') {
                const body = JSON.parse(Buffer.concat(chunks).toString()) as { identity?: { token: string } };
                if (body.identity) {
                    tokens.push(body.identity.token);
                }
                response.end(JSON.stringify({ id: 'sync', replicas: 1, image: 'x' }));
                return;
            }
            response.statusCode = 404;
            response.end(JSON.stringify({ error: 'No such service.' }));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));
    const port = (server.address() as AddressInfo).port;
    const live = await proc(['rotate-identity', '--as', 'ada@example.com', '--plugin', 'sync'], {
        APPS_RUNTIME_URL: `http://127.0.0.1:${port}`,
    });
    expect(live).toEqual({
        code: 0,
        // Version 1 was the unreachable attempt's, abandoned.
        stdout: 'sync: rotated (identity version none → 2).\nAudited as ada@example.com, with cli.\n',
        // The plugin service's own log line: stderr, never stdout.
        stderr: "Plugins: rotated sync's identity (version 2).\n",
    });
    expect(bearer).toBe(`Bearer ${RUNTIME_TOKEN}`);
    expect(tokens).toHaveLength(1);
    expect(live.stdout + live.stderr).not.toContain(tokens[0]!);
    const usage = await proc(['rotate-identity', '--all']);
    expect(usage).toEqual({
        code: 2,
        stdout: '',
        stderr: 'Use: rotate-identity --as ADMIN_EMAIL (--plugin ID | --all) [--dry-run]\n',
    });
    for (const outcome of [dry, refused, unreachable, live, usage]) {
        w.secretFree(outcome.stdout, outcome.stderr);
    }
    expect(w.versions('sync')).toEqual([2]);
}, 60_000);

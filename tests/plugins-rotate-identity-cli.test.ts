import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, expect, it } from 'vitest';

import { authCli } from '../src/server/auth/cli.js';
import { pluginsCli } from '../src/server/composition/plugins-cli.js';
import { parsePluginsCommand } from '../src/server/plugins/cli.js';
import type { PluginRuntime } from '../src/server/plugins/contract.js';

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
    const runtime: PluginRuntime = {
        provisionService: async (id: string, _spec: unknown, identity?: { token: string; version: number }) => {
            provisions.push({ id, ...(identity ? { version: identity.version } : {}) });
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
    const run = async (argv: string[], over: Record<string, string> = {}) => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await pluginsCli(
            argv,
            { ...env, ...over },
            { print: (line) => out.push(line), fail: (line) => err.push(line) },
            { runtime },
        );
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
    return { env, dir, run, rotate, audit, versions, userId, provisions, delivered, failing, secretFree };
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
        err: '',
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
    expect(outcome.err).toBe('reports: not rotated: The runtime refused.');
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
    expect(again.err).toBe('');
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

it('runs as a process: exit codes 0, 1 and 2, statuses only', async () => {
    const w = await world();
    const proc = (argv: string[], over: Record<string, string> = {}) =>
        new Promise<{ code: number | null; output: string }>((resolve, reject) => {
            const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/plugins/plugins-cli.ts', ...argv], {
                cwd: join(import.meta.dirname, '..'),
                env: { PATH: process.env.PATH, HOME: process.env.HOME, ...w.env, ...over },
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            const chunks: Buffer[] = [];
            child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
            child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));
            child.on('error', reject);
            child.on('close', (code) => resolve({ code, output: Buffer.concat(chunks).toString() }));
        });
    const dry = await proc(['rotate-identity', '--as', 'ada@example.com', '--all', '--dry-run']);
    expect(dry).toEqual({
        code: 0,
        output: 'reports: would rotate (identity version none).\nsync: would rotate (identity version none).\nDry run: nothing was rotated.\n',
    });
    const refused = await proc(['rotate-identity', '--as', 'ada@example.com', '--all'], { APPS_RUNTIME_URL: '' });
    expect(refused.code).toBe(1);
    expect(refused.output).toMatch(/^The apps runtime isn’t set here/);
    // The real runtime client, with nothing listening: each plugin fails, none prints a secret.
    const unreachable = await proc(['rotate-identity', '--as', 'ada@example.com', '--plugin', 'sync']);
    expect(unreachable.code).toBe(1);
    expect(unreachable.output).toMatch(/^sync: not rotated: /m);
    const usage = await proc(['rotate-identity', '--all']);
    expect(usage.code).toBe(2);
    expect(usage.output).toMatch(/^Use: /);
    w.secretFree(dry.output, refused.output, unreachable.output, usage.output);
    expect(w.versions('sync')).toEqual([]);
}, 60_000);

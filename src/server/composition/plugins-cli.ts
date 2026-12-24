/**
 * The plugins command's construction (socio-185, `plugins/plugins-cli.ts`):
 * the plugin service built over the server's database as the server builds
 * it (`pluginService` with `pluginsConfigOf` and `pluginsHost`, from the
 * environment the boot reads, `pluginsPlatformFromEnv`): the same catalogs,
 * mini apps' settings and apps runtime client (`APPS_RUNTIME_URL`,
 * `APPS_RUNTIME_TOKEN`), and the registry login from Socio Secrets over the
 * environment's. The Better Auth accounts name the admin it acts as. The
 * database is migrated first (with a backup), as the server and the other
 * CLIs do; a dry run instead refuses a database with migrations pending and
 * reads the rest on read-only connections (its own and the sign-in
 * provider's), with no apps runtime client, so it writes and provisions
 * nothing.
 *
 * Without the apps runtime's settings it refuses before it opens anything:
 * the CLI can't reach the runtime, and a rotation half done would leave a
 * new identity no service has.
 *
 * Its audit lines are the ones the plugin page's Rotate identity writes, by
 * the admin's user id, each ending `; with cli` (the `with <how>` the other
 * audit lines use), recorded before the command reports each rotation.
 */
import { DatabaseSync } from 'node:sqlite';

import { openDatabase } from '@socio/data/open';
import { redactAppLog } from '@socio/foundation/apps/log-redact';
import { dataKeysFromEnv } from '@socio/foundation/keys/data-keys';
import type { DataKeyring } from '@socio/foundation/keys/secret-box';

import { BetterAuthProvider } from '../auth/better-auth.js';
import { localBackupFromEnv, localSealer } from '../backup/local-seal.js';
import { bootDatabase, pendingBootMigrations } from '../modules/boot.js';
import { operationsSettingsFromEnv } from '../operations/settings.js';
import { parsePluginsCommand, PluginsCliExit, runPluginsCommand, type PluginsCliCode } from '../plugins/cli.js';
import type { PluginRuntime } from '../plugins/contract.js';
import { pluginService } from '../plugins/layer.js';
import { workspaceSecrets } from '../workspace-secrets/layer.js';
import type { WorkspaceAuditEntry } from '../workspace/contract.js';
import { WorkspaceStore } from '../workspace/workspace.js';

import { authFromEnv } from './auth.js';
import { cliAdmin } from './cli-admin.js';
import { openCoreStore } from './core-store.js';
import { pluginsConfigOf, pluginsHost, pluginsPlatformFromEnv } from './plugins.js';
import { secretsCliHost } from './secrets-cli.js';
import { workspaceStoreParts } from './workspace-parts.js';

/** How the command's audit lines say it was made: the `with <how>` other lines use. */
export const PLUGINS_CLI_WITH = 'cli';

/**
 * `node dist/server/server/plugins/plugins-cli.js …` with the server's
 * environment: rotates service plugins' identities. Returns the exit code
 * (0 done, 1 refused or a rotation failed, 2 usage). `options.runtime`
 * stands in for the apps runtime's client (tests), as the server's
 * `PlatformConfig.plugins.runtime` does.
 */
export async function pluginsCli(
    argv: string[],
    env: Record<string, string | undefined>,
    io: { print(line: string): void; fail(line: string): void },
    options: { runtime?: PluginRuntime } = {},
): Promise<PluginsCliCode> {
    let command;
    try {
        command = parsePluginsCommand(argv);
    } catch (error) {
        if (error instanceof PluginsCliExit) {
            io.fail(error.message);
            return error.code;
        }
        throw error;
    }
    const database = env.DATABASE_PATH ?? 'data/company-brain.sqlite';
    let platform;
    try {
        // The boot's warnings (a retired setting) are the server's to give.
        platform = pluginsPlatformFromEnv(env, database, () => {});
    } catch (error) {
        io.fail(error instanceof Error ? error.message : 'The apps runtime’s settings can’t be read.');
        return 1;
    }
    if (!platform.appsRuntime) {
        io.fail(
            'The apps runtime isn’t set here (APPS_RUNTIME_URL and APPS_RUNTIME_TOKEN, as the server has them): nothing can be rotated. Run this in the Socio app container.',
        );
        return 1;
    }
    if (!platform.apps) {
        io.fail(
            'Mini apps aren’t set here (APPS_HOST and APP_ORIGIN, as the server has them): nothing can be rotated.',
        );
        return 1;
    }
    const sessionSecret = env.SESSION_SECRET?.trim();
    const dataKeys = dataKeysFromEnv(env);
    // The registry login may be a Socio Secret, sealed with the server's keys.
    if (!sessionSecret && !dataKeys.current) {
        io.fail('Set SESSION_SECRET (and DATA_ENCRYPTION_KEY, if the server has one) as the server has them.');
        return 1;
    }
    const keys: DataKeyring = { ...dataKeys, legacy: sessionSecret || 'unused-without-session-secret' };
    const auth = authFromEnv(env, env.HOST ?? '127.0.0.1', { database });
    if (!(auth.provider instanceof BetterAuthProvider)) {
        io.fail('Set AUTH_PROVIDER=betterauth: --as names an admin by their account email.');
        return 1;
    }
    const provider = auth.provider;
    // The plugin service's own notes (a provision again, a registry login it
    // can't use) go to stderr: stdout has the statuses only.
    const serviceLog = (line: string) => io.fail(redactAppLog(line));
    const config = {
        ...platform,
        plugins: { ...platform.plugins, ...(options.runtime ? { runtime: options.runtime } : {}) },
        operations: operationsSettingsFromEnv(env),
    };
    try {
        if (command.dryRun) {
            // A dry run writes nothing, a migration or its backup included.
            let steps;
            try {
                steps = pendingBootMigrations(database);
            } catch (error) {
                io.fail(error instanceof Error ? error.message : 'The database can’t be read.');
                return 1;
            }
            if (steps.length) {
                io.fail(
                    `The database needs ${steps.length} migration(s) this build would apply: start the server on this build first, or run without --dry-run.`,
                );
                return 1;
            }
            const connection = new DatabaseSync(database, { readOnly: true, timeout: 5000 });
            provider.useReadOnlyDatabase();
            try {
                // No runtime client: the plan only reads installs and identity versions.
                const plugins = pluginService(
                    connection,
                    { ...pluginsConfigOf(config), runtime: undefined },
                    {
                        workspaceTimeZone: () => 'UTC',
                        personTimeZone: async () => undefined,
                        sync: () => {},
                        log: serviceLog,
                    },
                );
                return await runPluginsCommand(command, {
                    plugins: {
                        list: () => plugins.list(),
                        identityIssue: (id) => plugins.identityIssue(id),
                    },
                    admin: cliAdmin(provider),
                    audit: () => {},
                    flushAudit: async () => {},
                    print: io.print,
                    fail: io.fail,
                });
            } finally {
                connection.close();
            }
        }
        const local = localBackupFromEnv(env, { dataKey: !!dataKeys.current });
        bootDatabase(database, {
            backupDirectory: env.BACKUP_DIR ?? 'data/backups',
            keep: local.localKeep,
            // As the server seals them (BACKUP_LOCAL_SEAL).
            ...(local.sealLocal ? { seal: localSealer({ ...dataKeys, legacy: 'unused-for-backups' }) } : {}),
            log: () => {},
        });
        const connection = openDatabase(database);
        const workspace = new WorkspaceStore(connection, workspaceStoreParts);
        const store = openCoreStore(connection);
        const pending: WorkspaceAuditEntry[] = [];
        const audit = (entry: WorkspaceAuditEntry) =>
            pending.push({ ...entry, detail: `${entry.detail ? `${entry.detail}; ` : ''}with ${PLUGINS_CLI_WITH}` });
        try {
            // The registry login's Socio Secret is read as the server reads it, audited the same way.
            const secrets = workspaceSecrets(connection, keys, secretsCliHost(connection), {
                audit,
                users: () => workspace.users(),
            });
            const plugins = pluginService(connection, pluginsConfigOf(config), {
                ...pluginsHost(store, workspace, config, secrets),
                log: serviceLog,
            });
            return await runPluginsCommand(command, {
                plugins,
                admin: cliAdmin(provider),
                audit,
                // Kept queued until they are written: a failed write is tried again.
                flushAudit: async () => {
                    const lines = pending.slice();
                    if (lines.length) {
                        await workspace.auditNow(lines);
                        pending.splice(0, lines.length);
                    }
                },
                print: io.print,
                fail: io.fail,
            });
        } finally {
            store.close();
            workspace.close();
            if (connection.isOpen) {
                connection.close();
            }
        }
    } finally {
        provider.close();
    }
}

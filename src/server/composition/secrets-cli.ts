/**
 * The plugin secrets command's construction (socio-148,
 * `workspace-secrets/secrets-cli.ts`): Socio Secrets built over the server's
 * database and data keyring as `composition/workspace-secrets.ts` builds it
 * (`workspaceSecrets` from its layer), with the installed service plugins
 * read from their install rows, the workspace's audit, and the Better Auth
 * accounts that name the admin it acts as. The database is migrated first
 * (with a backup), as the server and the auth CLI do.
 *
 * Its audit lines are the ones Settings → Secrets writes, by the admin's user
 * id, each ending `; with cli` (the `with <how>` the other audit lines use),
 * recorded before the command says it is done.
 */
import { sqliteData, openDatabase } from '@socio/data/open';
import { dataKeysFromEnv } from '@socio/foundation/keys/data-keys';
import type { DataKeyring } from '@socio/foundation/keys/secret-box';
import { pluginMode } from '@socio/shared/plugins/plugins';
import { isAdmin } from '@socio/shared/roles';

import { BetterAuthProvider } from '../auth/better-auth.js';
import { localBackupFromEnv, localSealer } from '../backup/local-seal.js';
import { bootDatabase } from '../modules/boot.js';
import { bundledPlugins } from '../plugins/bundled.js';
import { SqlitePlugins } from '../plugins/infra/repository.js';
import {
    parseSecretsCommand,
    runSecretsCommand,
    SecretsCliExit,
    type SecretsCliCode,
} from '../workspace-secrets/cli.js';
import { workspaceSecrets, type SecretsHostShape } from '../workspace-secrets/layer.js';
import type { WorkspaceAuditEntry } from '../workspace/contract.js';
import { WorkspaceStore } from '../workspace/workspace.js';

import { authFromEnv } from './auth.js';
import { workspaceStoreParts } from './workspace-parts.js';

/** How the command's audit lines say it was made: the `with <how>` other lines use. */
export const SECRETS_CLI_WITH = 'cli';

/**
 * The installed service plugins, as `secretsHost` offers them to the server's
 * Socio Secrets: by their install rows, a bundled plugin's manifest the one
 * this build ships (it has no service, so it holds no secrets). The command
 * serves no workspace apps: it sets plugins' secrets only.
 */
export function secretsCliHost(db: ReturnType<typeof openDatabase>): SecretsHostShape {
    const plugins = new SqlitePlugins(sqliteData(db));
    const secretPlugin = (row: ReturnType<SqlitePlugins['get']>) => {
        if (!row) {
            return undefined;
        }
        const manifest = bundledPlugins[row.id]?.manifest ?? row.manifest;
        return pluginMode(manifest) === 'service'
            ? { id: row.id, name: manifest.name, status: row.enabled ? 'enabled' : 'disabled', manifest }
            : undefined;
    };
    const workload = (row: ReturnType<typeof secretPlugin>) =>
        row ? { id: row.id, name: row.name, status: row.status } : undefined;
    return {
        apps: { list: () => [], get: () => undefined, declared: () => [] },
        plugins: {
            list: () => plugins.list().flatMap((row) => workload(secretPlugin(row)) ?? []),
            get: (id) => workload(secretPlugin(plugins.get(id))),
            declared: (id) => secretPlugin(plugins.get(id))?.manifest.secrets ?? [],
        },
        // Read flags are the server's: the command opens none.
        notifyAdmins: async () => {},
    };
}

/**
 * `node dist/server/server/workspace-secrets/secrets-cli.js …` with the
 * server's environment: sets or lists a plugin's own Socio Secrets. Returns
 * the exit code (0 done, 1 refused, 2 usage); `fail` gets the one-line reason.
 */
export async function secretsCli(
    argv: string[],
    env: Record<string, string | undefined>,
    io: { readStdin(): Promise<string>; print(line: string): void; fail(line: string): void },
): Promise<SecretsCliCode> {
    let command;
    try {
        command = parseSecretsCommand(argv);
    } catch (error) {
        if (error instanceof SecretsCliExit) {
            io.fail(error.message);
            return error.code;
        }
        throw error;
    }
    const sessionSecret = env.SESSION_SECRET?.trim();
    const dataKeys = dataKeysFromEnv(env);
    // The server seals with DATA_ENCRYPTION_KEY, else a key from
    // SESSION_SECRET; without either it uses one of its own, which nothing
    // here could match.
    if (!sessionSecret && !dataKeys.current) {
        io.fail('Set SESSION_SECRET (and DATA_ENCRYPTION_KEY, if the server has one) as the server has them.');
        return 1;
    }
    const keys: DataKeyring = { ...dataKeys, legacy: sessionSecret || 'unused-without-session-secret' };
    const database = env.DATABASE_PATH ?? 'data/company-brain.sqlite';
    const auth = command.kind === 'set' ? authFromEnv(env, env.HOST ?? '127.0.0.1', { database }) : undefined;
    if (auth && !(auth.provider instanceof BetterAuthProvider)) {
        io.fail('Set AUTH_PROVIDER=betterauth: --as names an admin by their account email.');
        return 1;
    }
    const provider = auth?.provider as BetterAuthProvider | undefined;
    try {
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
        const pending: WorkspaceAuditEntry[] = [];
        try {
            const secrets = workspaceSecrets(connection, keys, secretsCliHost(connection), {
                audit: (entry) =>
                    pending.push({
                        ...entry,
                        detail: `${entry.detail ? `${entry.detail}; ` : ''}with ${SECRETS_CLI_WITH}`,
                    }),
                users: () => workspace.users(),
            });
            return await runSecretsCommand(
                command,
                {
                    secrets,
                    admin: (email) => {
                        const account = provider?.accounts().find((entry) => entry.email.toLowerCase() === email);
                        if (!account || !account.userId) {
                            return { refused: `No account with the email ${email}.` };
                        }
                        if (account.deactivated) {
                            return { refused: `${email} is deactivated.` };
                        }
                        if (!isAdmin(account)) {
                            return { refused: `${email} is not a workspace admin.` };
                        }
                        return { userId: account.userId };
                    },
                    readStdin: () => io.readStdin(),
                    flushAudit: () => workspace.auditNow(pending.splice(0)),
                    print: io.print,
                },
                io.fail,
            );
        } finally {
            workspace.close();
            if (connection.isOpen) {
                connection.close();
            }
        }
    } finally {
        provider?.close();
    }
}

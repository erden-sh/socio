/**
 * The intake setup command's construction (socio-172,
 * `dataspace/intake-cli.ts`): the data space built over the server's
 * database and `USER_DATA_DIR` as the server builds it (its keys, its limits
 * and an admin's saved ones), with the workspace's audit, approvals and the
 * Better Auth accounts that name the admin it acts as. The database is
 * migrated first (with a backup), as the server and the other CLIs do;
 * a dry run instead refuses a database with migrations pending and reads
 * the rest on read-only connections (its own and the sign-in provider's),
 * opening no workspace store, so it writes nothing.
 *
 * Its workspace audit lines are the ones Settings → Data API writes, by the
 * admin's user id (the run's own data API token's use by that token), each
 * ending `; with cli` (the `with <how>` the other audit lines use), recorded
 * before the command prints the token.
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { openDatabase } from '@socio/data/open';
import { dataKeysFromEnv } from '@socio/foundation/keys/data-keys';
import type { DataKeyring } from '@socio/foundation/keys/secret-box';
import { isAdmin } from '@socio/shared/roles';

import { sqliteApprovals } from '../approvals/services.js';
import { BetterAuthProvider } from '../auth/better-auth.js';
import { localBackupFromEnv, localSealer } from '../backup/local-seal.js';
import { IntakeCliExit, parseIntakeCommand, runIntakeSetup, type IntakeCliCode } from '../dataspace/intake-setup.js';
import { dataSettingsFromEnv } from '../dataspace/limits.js';
import { DataSpace } from '../dataspace/space.js';
import { bootDatabase, pendingBootMigrations } from '../modules/boot.js';
import { dataOverrides } from '../settings/limits.js';
import { LocalObjectStore } from '../storage/local-store.js';
import { fileMoves } from '../storage/services.js';
import type { WorkspaceAuditEntry } from '../workspace/contract.js';
import { WorkspaceStore } from '../workspace/workspace.js';

import { authFromEnv } from './auth.js';
import { openCoreStore } from './core-store.js';
import { workspaceStoreParts } from './workspace-parts.js';

/** How the command's audit lines say it was made: the `with <how>` other lines use. */
export const INTAKE_CLI_WITH = 'cli';

/**
 * `node dist/server/server/dataspace/intake-cli.js setup-intake …` with the
 * server's environment: makes a company dataset, a table and an intake
 * token from a spec. Returns the exit code (0 done, 1 refused, 2 usage);
 * `print` gets the token's value alone, `note` everything else.
 */
export async function intakeCli(
    argv: string[],
    env: Record<string, string | undefined>,
    io: {
        readStdin(): Promise<string>;
        readFile?(path: string): Promise<string>;
        print(line: string): void;
        note(line: string): void;
    },
): Promise<IntakeCliCode> {
    let command;
    try {
        command = parseIntakeCommand(argv);
    } catch (error) {
        if (error instanceof IntakeCliExit) {
            io.note(error.message);
            return error.code;
        }
        throw error;
    }
    const sessionSecret = env.SESSION_SECRET?.trim();
    const dataKeys = dataKeysFromEnv(env);
    // As the server keys the data space: DATA_ENCRYPTION_KEY, else a key
    // from SESSION_SECRET; without either it uses one of its own.
    if (!sessionSecret && !dataKeys.current) {
        io.note('Set SESSION_SECRET (and DATA_ENCRYPTION_KEY, if the server has one) as the server has them.');
        return 1;
    }
    const keys: DataKeyring = { ...dataKeys, legacy: sessionSecret || 'unused-without-session-secret' };
    const database = env.DATABASE_PATH ?? 'data/company-brain.sqlite';
    const auth = authFromEnv(env, env.HOST ?? '127.0.0.1', { database });
    if (!(auth.provider instanceof BetterAuthProvider)) {
        io.note('Set AUTH_PROVIDER=betterauth: --as names an admin by their account email.');
        return 1;
    }
    const provider = auth.provider;
    try {
        let connection: DatabaseSync;
        if (command.dryRun) {
            // A dry run writes nothing, a migration or its backup included:
            // a database the server hasn't migrated yet is refused, and the
            // rest is read on a read-only connection.
            let steps;
            try {
                steps = pendingBootMigrations(database);
            } catch (error) {
                io.note(error instanceof Error ? error.message : 'The database can’t be read.');
                return 1;
            }
            if (steps.length) {
                io.note(
                    `The database needs ${steps.length} migration(s) this build would apply: start the server on this build first, or run without --dry-run.`,
                );
                return 1;
            }
            connection = new DatabaseSync(database, { readOnly: true, timeout: 5000 });
            provider.useReadOnlyDatabase();
        } else {
            const local = localBackupFromEnv(env, { dataKey: !!dataKeys.current });
            bootDatabase(database, {
                backupDirectory: env.BACKUP_DIR ?? 'data/backups',
                keep: local.localKeep,
                // As the server seals them (BACKUP_LOCAL_SEAL).
                ...(local.sealLocal ? { seal: localSealer({ ...dataKeys, legacy: 'unused-for-backups' }) } : {}),
                log: () => {},
            });
            connection = openDatabase(database);
        }
        // A dry run opens no workspace store, which may seed a new
        // workspace's first Space: the plan reads people from the sign-in
        // provider and needs no Spaces or socios.
        const workspace = command.dryRun ? undefined : new WorkspaceStore(connection, workspaceStoreParts);
        // Settings an admin saved over the environment's limits; a dry run makes nothing they limit.
        const store = command.dryRun ? undefined : openCoreStore(connection);
        const pending: WorkspaceAuditEntry[] = [];
        // As the server's: USER_DATA_DIR, else beside the database.
        const defaultDir = join(dirname(database), 'userdata');
        const data = dataSettingsFromEnv(env, defaultDir);
        const userDataDir = data.userDataDir ?? defaultDir;
        const legacy = new LocalObjectStore(userDataDir);
        const space = new DataSpace(connection, {
            dir: userDataDir,
            // The command reads and writes no files: only datasets, which stay in USER_DATA_DIR.
            objects: legacy,
            legacy,
            moves: fileMoves,
            limits: data.limits,
            overrides: () => (store ? dataOverrides(store.slices.settings.settings()) : {}),
            secret: keys,
            approvals: sqliteApprovals(connection, { dotName: (id) => workspace?.dot(id)?.name }),
            workspace: {
                dot: (id) => workspace?.dot(id),
                dots: () => workspace?.dots() ?? [],
                users: () => workspace?.users() ?? provider.users(),
                spaces: () => workspace?.spaces() ?? [],
                deactivated: (userId) =>
                    workspace ? workspace.isDeactivated(userId) : provider.deactivatedUsers().includes(userId),
                audit: (line) =>
                    pending.push({
                        ...line,
                        detail: `${line.detail ? `${line.detail}; ` : ''}with ${INTAKE_CLI_WITH}`,
                    }),
            },
        });
        // Who is an active admin now, as the server asks: the provider's effective roles.
        space.useActiveUsers(() => provider.users());
        try {
            return await runIntakeSetup(command, {
                space,
                admin: (email) => {
                    const account = provider.accounts().find((entry) => entry.email.toLowerCase() === email);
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
                readSpec: (path) =>
                    path ? (io.readFile ?? ((file: string) => readFile(file, 'utf8')))(path) : io.readStdin(),
                flushAudit: async () => {
                    const lines = pending.splice(0);
                    // A dry run makes no line.
                    if (workspace && lines.length) {
                        await workspace.auditNow(lines);
                    }
                },
                print: io.print,
                note: io.note,
            });
        } finally {
            space.close();
            store?.close();
            workspace?.close();
            if (connection.isOpen) {
                connection.close();
            }
        }
    } finally {
        provider.close();
    }
}

/**
 * The plugins command (socio-185, `plugins-cli.ts`): an operator rotates a
 * service plugin's identity from the server's shell, as a named workspace
 * admin, without tapping Rotate identity on each plugin's page. Right after
 * the apps runtime's token changes, every running service plugin still holds
 * keys from the old one until it is provisioned again; `--all` does that for
 * every installed, enabled service plugin, one at a time.
 *
 * Each rotation is the page's: `PluginService.rotateIdentity`, with the
 * route's audit line (`identityRotationAudit`), which the composition
 * (`composition/plugins-cli.ts`) marks `with cli`. It prints statuses only:
 * plugin ids and identity versions, never a token, proof or key.
 */
import { parseArgs } from 'node:util';

import { redactAppLog } from '@socio/foundation/apps/log-redact';

import type { InstalledPlugin } from './contract.js';
import { identityRotationAudit } from './identity.js';
import { PluginError } from './service.js';

export const PLUGINS_CLI_USAGE = 'Use: rotate-identity --as ADMIN_EMAIL (--plugin ID | --all) [--dry-run]';

/** How the command ended: 0 done, 1 refused (or a rotation failed), 2 a usage error. */
export type PluginsCliCode = 0 | 1 | 2;

/** A refusal (1) or a usage error (2), with its one-line reason. */
export class PluginsCliExit extends Error {
    constructor(
        message: string,
        readonly code: 1 | 2,
    ) {
        super(message);
    }
}

const usage = () => new PluginsCliExit(PLUGINS_CLI_USAGE, 2);

export interface RotateIdentityCommand {
    kind: 'rotate-identity';
    as: string;
    /** One plugin, or every installed, enabled service plugin (`--all`). */
    target: { pluginId: string } | 'all';
    dryRun: boolean;
}

/** The command line, or a usage error. */
export function parsePluginsCommand(argv: string[]): RotateIdentityCommand {
    let parsed;
    try {
        parsed = parseArgs({
            args: argv,
            allowPositionals: true,
            strict: true,
            options: {
                as: { type: 'string' },
                plugin: { type: 'string' },
                all: { type: 'boolean' },
                'dry-run': { type: 'boolean' },
            },
        });
    } catch {
        throw usage();
    }
    const { positionals, values } = parsed;
    const as = values.as?.trim().toLowerCase();
    const pluginId = values.plugin?.trim();
    if (positionals.length !== 1 || positionals[0] !== 'rotate-identity' || !as) {
        throw usage();
    }
    // Exactly one of --plugin and --all.
    if (!!pluginId === !!values.all || (values.plugin !== undefined && !pluginId)) {
        throw usage();
    }
    return {
        kind: 'rotate-identity',
        as,
        target: pluginId ? { pluginId } : 'all',
        dryRun: values['dry-run'] === true,
    };
}

/** What the command needs, built by the composition over the server's database and apps runtime. */
export interface PluginsCliDeps {
    /** The server's plugin service, or what a dry run reads of it. */
    plugins: {
        list(): Pick<InstalledPlugin, 'id' | 'mode' | 'enabled'>[];
        identityIssue(pluginId: string): { version: number } | undefined;
        /** Absent in a dry run: it rotates nothing. */
        rotateIdentity?(pluginId: string): Promise<{ version: number | undefined }>;
    };
    /** The active workspace admin with this email (lowercased), or why not. */
    admin(email: string): { userId: string } | { refused: string };
    /** Queues a workspace audit line (the composition marks it `with cli`). */
    audit(entry: ReturnType<typeof identityRotationAudit>): void;
    /**
     * Writes every queued audit line (the rotation's, and what the attempt
     * read, such as the registry login's Socio Secret). A failure throws and
     * keeps them queued for the next flush.
     */
    flushAudit(): Promise<void>;
    print(line: string): void;
    fail(line: string): void;
}

/** Whether a row is a plugin whose identity can rotate: installed, a service, enabled. */
const rotatable = (row: Pick<InstalledPlugin, 'mode' | 'enabled'>) => row.mode === 'service' && row.enabled;

/** A failure's one line: the service's own words for a refusal, never a token or key. */
function reasonOf(error: unknown) {
    if (error instanceof PluginError) {
        return error.message;
    }
    // The server's route logs other failures and answers with a sentence;
    // the operator's shell is the log here, its first line only.
    const message = error instanceof Error ? redactAppLog(error.message.split('\n')[0] ?? '').slice(0, 300) : '';
    return message || 'The rotation failed.';
}

const version = (value: number | undefined) => (value === undefined ? 'none' : String(value));

/** Runs one command; returns its exit code after printing each plugin's status. */
export async function runPluginsCommand(command: RotateIdentityCommand, deps: PluginsCliDeps): Promise<PluginsCliCode> {
    const admin = deps.admin(command.as);
    if ('refused' in admin) {
        deps.fail(admin.refused);
        return 1;
    }
    const installed = deps.plugins.list();
    let targets: string[];
    if (command.target === 'all') {
        targets = installed.filter(rotatable).map((row) => row.id);
        if (!targets.length) {
            deps.print('No installed, enabled service plugin: nothing to rotate.');
            return 0;
        }
    } else {
        // One plugin: the service refuses one it can't rotate, as the page does.
        targets = [command.target.pluginId];
    }
    if (command.dryRun) {
        let code: PluginsCliCode = 0;
        for (const id of targets) {
            const row = installed.find((entry) => entry.id === id);
            if (!row) {
                deps.fail(`${id}: not rotated: That plugin is not installed.`);
                code = 1;
            } else if (!rotatable(row)) {
                deps.fail(`${id}: not rotated: Only an enabled plugin service has an identity to rotate.`);
                code = 1;
            } else {
                deps.print(
                    `${id}: would rotate (identity version ${version(deps.plugins.identityIssue(id)?.version)}).`,
                );
            }
        }
        deps.print('Dry run: nothing was rotated.');
        return code;
    }
    const rotate = deps.plugins.rotateIdentity;
    if (!rotate) {
        throw new Error('The plugin service can’t rotate identities here.');
    }
    /** Writes the queued audit lines; why not, when it can't. */
    const flushed = async () => {
        try {
            await deps.flushAudit();
            return undefined;
        } catch (error) {
            return reasonOf(error);
        }
    };
    let failed = 0;
    /** Whether a flush failed: its lines stay queued for the next one, and a last try at the end. */
    let held = false;
    for (const id of targets) {
        const from = deps.plugins.identityIssue(id)?.version;
        let rotated;
        try {
            rotated = await rotate.call(deps.plugins, id);
        } catch (error) {
            failed += 1;
            deps.fail(`${id}: not rotated: ${reasonOf(error)}`);
            // What the attempt read is audited all the same.
            const reason = await flushed();
            if (reason) {
                held = true;
                deps.fail(`The audit lines are not written yet: ${reason}`);
            }
            continue;
        }
        deps.audit(identityRotationAudit(admin.userId, id, from, rotated.version));
        // Written before it is reported, a rotation at a time.
        const reason = await flushed();
        deps.print(`${id}: rotated (identity version ${version(from)} → ${version(rotated.version)}).`);
        if (reason) {
            // The identity changed all the same: the line stays queued for the next flush.
            held = true;
            deps.fail(`${id}: rotated, but its audit line is not written yet: ${reason}`);
        }
    }
    // Lines a failed flush kept: one more try before the command ends.
    const lost = held ? await flushed() : undefined;
    if (held) {
        deps.fail(
            lost
                ? `The audit lines held back could not be written: ${lost}`
                : 'The audit lines held back are written now.',
        );
    }
    const rotatedCount = targets.length - failed;
    if (targets.length > 1) {
        deps.print(
            `${rotatedCount} of ${targets.length} rotated${failed ? `; ${failed} failed` : ''}.${
                rotatedCount && !lost ? ` Audited as ${command.as}, with cli.` : ''
            }`,
        );
    } else if (rotatedCount && !lost) {
        deps.print(`Audited as ${command.as}, with cli.`);
    }
    return failed || lost ? 1 : 0;
}

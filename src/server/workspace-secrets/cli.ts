/**
 * The plugin secrets command (socio-148, `secrets-cli.ts`): an operator sets
 * a service plugin's own Socio Secret from the server's shell, as a named
 * workspace admin, without pasting it on Settings → Secrets. The change goes
 * through the same service methods as the page (`create` for a secret the
 * plugin doesn't have yet, `replace` for a new version of its own one), so
 * the checks and audit lines are the page's; the composition
 * (`composition/secrets-cli.ts`) marks those lines `with cli`.
 *
 * The value comes only from stdin. It is never printed or put in an error:
 * every line this command writes has it masked, in case a message ever held it.
 */
import { parseArgs } from 'node:util';

import { ZodError } from 'zod';

import { pluginWorkloadKey } from '@socio/shared/workspace-secrets';

import type { WorkspaceSecretsAdminShape } from './contract.js';
import { SecretError } from './service.js';

export const SECRETS_CLI_USAGE =
    'Use: set-plugin-secret --plugin ID --name NAME --as ADMIN_EMAIL < value-file | list-plugin-secrets --plugin ID';

/** How the command ended: 0 done, 1 refused, 2 a usage error. */
export type SecretsCliCode = 0 | 1 | 2;

/** A refusal (1) or a usage error (2), with its one-line reason. */
export class SecretsCliExit extends Error {
    constructor(
        message: string,
        readonly code: 1 | 2,
    ) {
        super(message);
    }
}

const usage = (message = SECRETS_CLI_USAGE) => new SecretsCliExit(message, 2);
const refuse = (message: string) => new SecretsCliExit(message, 1);

export type SecretsCommand =
    | { kind: 'set'; pluginId: string; name: string; as: string }
    | { kind: 'list'; pluginId: string };

/** The command line, or a usage error. No option takes a value: it comes from stdin. */
export function parseSecretsCommand(argv: string[]): SecretsCommand {
    let parsed;
    try {
        parsed = parseArgs({
            args: argv,
            allowPositionals: true,
            strict: true,
            options: {
                plugin: { type: 'string' },
                name: { type: 'string' },
                as: { type: 'string' },
            },
        });
    } catch {
        // Never echo the arguments: someone may have typed a value there.
        throw usage();
    }
    const { positionals, values } = parsed;
    const pluginId = values.plugin?.trim();
    if (positionals.length !== 1 || !pluginId) {
        throw usage();
    }
    switch (positionals[0]) {
        case 'set-plugin-secret': {
            const name = values.name?.trim();
            const as = values.as?.trim().toLowerCase();
            if (!name || !as) {
                throw usage();
            }
            return { kind: 'set', pluginId, name, as };
        }
        case 'list-plugin-secrets':
            if (values.name !== undefined || values.as !== undefined) {
                throw usage();
            }
            return { kind: 'list', pluginId };
        default:
            throw usage();
    }
}

/**
 * The value as stdin brought it: all of it, less exactly one trailing newline
 * (`\n`, or `\r\n`); refused when nothing is left.
 */
export function valueFromStdin(raw: string): string {
    const value = raw.endsWith('\r\n') ? raw.slice(0, -2) : raw.endsWith('\n') ? raw.slice(0, -1) : raw;
    if (!value) {
        throw refuse('The value is empty: send it on stdin (… < value-file).');
    }
    return value;
}

/** What the command needs, built by the composition over the server's database. */
export interface SecretsCliDeps {
    secrets: Pick<WorkspaceSecretsAdminShape, 'state' | 'create' | 'replace'>;
    /** The active workspace admin with this email (lowercased), or why not. */
    admin(email: string): { userId: string } | { refused: string };
    /** Everything on stdin, as text. */
    readStdin(): Promise<string>;
    /** Writes the audit lines the change made, before the command reports it. */
    flushAudit(): Promise<void>;
    print(line: string): void;
}

/** The plugin's declared secrets as Socio Secrets sees them, or a refusal. */
function pluginNeeds(secrets: SecretsCliDeps['secrets'], pluginId: string) {
    const key = pluginWorkloadKey(pluginId);
    const needs = secrets.state().apps.find((entry) => entry.appId === key && entry.kind === 'plugin');
    if (!needs) {
        throw refuse(`No installed service plugin ${pluginId}: only installed service plugins hold secrets.`);
    }
    return { key, needs };
}

/** A refusal's one line, from the service's own words (never a value). */
function refusalOf(error: unknown): SecretsCliExit | undefined {
    if (error instanceof SecretsCliExit) {
        return error;
    }
    if (error instanceof SecretError) {
        return refuse(error.message);
    }
    if (error instanceof ZodError) {
        return refuse(error.issues[0]?.message ?? 'Invalid value.');
    }
    return undefined;
}

/** Hides `value` wherever it appears in `line` (a value too short to hide in words is left to the rest). */
const masked = (line: string, value: string | undefined) =>
    value && value.length >= 4 ? line.split(value).join('[value]') : line;

/** Runs one command; returns its exit code after printing its result or its one-line reason. */
export async function runSecretsCommand(
    command: SecretsCommand,
    deps: SecretsCliDeps,
    fail: (line: string) => void,
): Promise<SecretsCliCode> {
    let value: string | undefined;
    const print = (line: string) => deps.print(masked(line, value));
    try {
        if (command.kind === 'list') {
            const { needs } = pluginNeeds(deps.secrets, command.pluginId);
            if (!needs.declared.length) {
                print(`${needs.name} (${command.pluginId}) declares no secrets.`);
                return 0;
            }
            for (const declared of needs.declared) {
                const state = !declared.servedBy
                    ? 'not set'
                    : declared.servedBy.scope === 'workspace'
                      ? 'set (workspace secret)'
                      : 'set';
                print(`${declared.name}\t${state}\t${declared.required ? 'required' : 'optional'}`);
            }
            return 0;
        }
        const admin = deps.admin(command.as);
        if ('refused' in admin) {
            throw refuse(admin.refused);
        }
        const { key, needs } = pluginNeeds(deps.secrets, command.pluginId);
        const declared = needs.declared.find((entry) => entry.name === command.name);
        if (!declared) {
            throw refuse(`${needs.name} doesn’t declare ${command.name} in its manifest’s secrets.`);
        }
        if (declared.servedBy?.scope === 'workspace') {
            // A shared workspace secret serves it: a new version would change
            // it for every workload it is granted to.
            throw refuse(
                `${command.name} is served by a shared workspace secret; replace that one on Settings → Secrets.`,
            );
        }
        value = valueFromStdin(await deps.readStdin());
        const view = declared.servedBy
            ? await deps.secrets.replace(admin.userId, declared.servedBy.id, { value })
            : await deps.secrets.create(admin.userId, {
                  name: command.name,
                  scope: 'workload',
                  appId: key,
                  description: '',
                  value,
              });
        await deps.flushAudit();
        const versions = view.versions;
        const current = versions.find((version) => version.state === 'current');
        const previous = versions.find((version) => version.state === 'previous');
        print(
            declared.servedBy
                ? `Replaced ${command.name} for ${command.pluginId}: version ${current?.version ?? '?'}${
                      previous?.retireAt
                          ? `; version ${previous.version} stays readable until ${new Date(previous.retireAt).toISOString()}`
                          : ''
                  }. Audited as ${command.as}, with cli.`
                : `Created ${command.name} for ${command.pluginId}: version ${current?.version ?? 1}. Audited as ${command.as}, with cli.`,
        );
        return 0;
    } catch (error) {
        const refusal = refusalOf(error);
        if (refusal) {
            fail(masked(refusal.message, value));
            return refusal.code;
        }
        fail(masked(error instanceof Error ? error.message : 'Failed.', value));
        return 1;
    }
}

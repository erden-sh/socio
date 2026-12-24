/**
 * The intake setup command (socio-172, `intake-cli.ts`): from a JSON spec,
 * an operator makes a company dataset, one table in it and an intake token
 * on that table from the server's shell, as a named workspace admin, without
 * Settings → Data API. Every change goes through the services the app's
 * routes use, so the checks and audit lines are theirs:
 *
 * - The dataset and its table are made as an admin's import script makes
 *   them, with a data API token (`createCompanyDataset`, then the
 *   `create_table` write): one with `data:admin` only, made for this run as
 *   the admin and revoked before the command ends. Its value never leaves
 *   this process's memory.
 * - The intake token is `IntakeTokens.create`, as `POST /api/data/intake-tokens`
 *   makes it, its maker the admin, so it stops when they stop being an
 *   active admin.
 *
 * The composition (`composition/intake-cli.ts`) marks the workspace audit's
 * lines `with cli`. The token's value goes to `print` (stdout) alone, and
 * nowhere else: every other line goes to `note` (stderr) with it masked.
 *
 * A rerun with the same spec makes nothing twice: a company dataset of that
 * exact name is reused (two of that name are refused, as ambiguous), and so
 * is its table when its columns match the spec's (otherwise refused). A live
 * intake token of the spec's name is refused, unless `--rotate`, which makes
 * a new one and then revokes the old one.
 */
import { parseArgs } from 'node:util';

import { z, ZodError } from 'zod';

import { DataError } from '@socio/foundation/dataspace/data-error';
import { COLUMN_TYPES, WORKSPACE_OWNER_ID, type ColumnInfo } from '@socio/shared/data-types';
import {
    INTAKE_ROWS_PER_MINUTE,
    INTAKE_ROWS_PER_MINUTE_MAX,
    INTAKE_TOKEN_DAYS_MAX,
    intakeCardSchema,
    type IntakeCard,
    type IntakeTokenView,
} from '@socio/shared/dataspace/intake-tokens';
import { ISSUE_LABELS } from '@socio/shared/issues/issue-types';

import type { AgentActor } from './contract.js';
import { templateColumns } from './intake-cards.js';
import type { DataSpace } from './space.js';

export const INTAKE_CLI_USAGE =
    'Use: setup-intake --as ADMIN_EMAIL [--spec FILE] [--dry-run] [--rotate] < spec.json (the token goes to stdout)';

/** How the command ended: 0 done, 1 refused, 2 a usage error. */
export type IntakeCliCode = 0 | 1 | 2;

/** A refusal (1) or a usage error (2), with its one-line reason. */
export class IntakeCliExit extends Error {
    constructor(
        message: string,
        readonly code: 1 | 2,
    ) {
        super(message);
    }
}

const usage = () => new IntakeCliExit(INTAKE_CLI_USAGE, 2);
const refuse = (message: string) => new IntakeCliExit(message, 1);

export interface IntakeCommand {
    as: string;
    /** A file to read the spec from; stdin when unset. */
    spec?: string;
    dryRun: boolean;
    rotate: boolean;
}

/** The command line, or a usage error. */
export function parseIntakeCommand(argv: string[]): IntakeCommand {
    let parsed;
    try {
        parsed = parseArgs({
            args: argv,
            allowPositionals: true,
            strict: true,
            options: {
                as: { type: 'string' },
                spec: { type: 'string' },
                'dry-run': { type: 'boolean' },
                rotate: { type: 'boolean' },
            },
        });
    } catch {
        throw usage();
    }
    const { positionals, values } = parsed;
    const as = values.as?.trim().toLowerCase();
    if (positionals.length !== 1 || positionals[0] !== 'setup-intake' || !as) {
        throw usage();
    }
    const spec = values.spec?.trim();
    if (values.spec !== undefined && !spec) {
        throw usage();
    }
    return {
        as,
        ...(spec && spec !== '-' ? { spec } : {}),
        dryRun: !!values['dry-run'],
        rotate: !!values.rotate,
    };
}

/** The most a spec may hold. */
export const INTAKE_SPEC_MAX_BYTES = 64 * 1024;

const specColumn = z
    .object({
        name: z.string().min(1).max(63),
        // Any case: `text` is `TEXT`.
        type: z
            .string()
            .transform((type) => type.trim().toUpperCase())
            .pipe(z.enum(COLUMN_TYPES))
            .default('TEXT'),
        primaryKey: z.boolean().optional(),
        notNull: z.boolean().optional(),
        unique: z.boolean().optional(),
        default: z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]).optional(),
    })
    .strict();

/** The spec the command reads: a company dataset, one table in it, and its intake token. */
export const intakeSpecSchema = z
    .object({
        dataset: z
            .object({
                name: z.string().trim().min(1).max(80),
                description: z.string().max(500).optional(),
            })
            .strict(),
        table: z
            .object({
                name: z.string().min(1).max(63),
                columns: z.array(specColumn).min(1),
            })
            .strict(),
        token: z
            .object({
                name: z.string().trim().min(1).max(60),
                /** A board card for each new row, titled by `titleTemplate`. */
                fileCards: z.boolean().optional(),
                titleTemplate: z.string().optional(),
                labels: z.array(z.enum(ISSUE_LABELS)).optional(),
                /** Days until it stops; null or left out: until revoked. */
                days: z.number().int().min(1).max(INTAKE_TOKEN_DAYS_MAX).nullable().optional(),
                rowsPerMinute: z.number().int().min(1).max(INTAKE_ROWS_PER_MINUTE_MAX).optional(),
            })
            .strict(),
    })
    .strict();
export type IntakeSpec = z.output<typeof intakeSpecSchema>;

/** A Zod issue as one line: where in the spec, and what is wrong. */
function issueLine(error: ZodError) {
    const issue = error.issues[0];
    const path = issue?.path.length ? issue.path.join('.') : '';
    return `The spec is invalid${path ? ` at ${path}` : ''}: ${issue?.message ?? 'unreadable'}.`;
}

/** The spec from its JSON text, checked; a refusal names the first problem. */
export function parseIntakeSpec(text: string): IntakeSpec & { card: IntakeCard | null } {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        throw refuse('The spec is not JSON.');
    }
    let spec: IntakeSpec;
    try {
        spec = intakeSpecSchema.parse(raw);
    } catch (error) {
        throw error instanceof ZodError ? refuse(issueLine(error)) : error;
    }
    const { fileCards, titleTemplate, labels } = spec.token;
    if (!fileCards && (titleTemplate !== undefined || labels !== undefined)) {
        throw refuse('The spec is invalid at token: titleTemplate and labels need "fileCards": true.');
    }
    let card: IntakeCard | null = null;
    if (fileCards) {
        try {
            card = intakeCardSchema.parse({ titleTemplate: titleTemplate ?? '', ...(labels ? { labels } : {}) });
        } catch (error) {
            throw error instanceof ZodError
                ? refuse(`The spec is invalid at token.titleTemplate: ${error.issues[0]?.message ?? 'invalid'}.`)
                : error;
        }
        // Exactly as declared: a card's title reads each value by its column's own name.
        const columns = new Set(spec.table.columns.map((column) => column.name));
        const unknown = templateColumns(card.titleTemplate).find((column) => !columns.has(column));
        if (unknown) {
            throw refuse(`The title names no column “${unknown}” of “${spec.table.name}”.`);
        }
    }
    return { ...spec, card };
}

/** Why an existing table's columns don't match the spec's, or undefined when they do. */
export function columnsMismatch(spec: IntakeSpec['table']['columns'], existing: readonly ColumnInfo[]) {
    // Names exactly as the table has them: an intake row's columns and a
    // card's placeholders are matched by their exact names.
    const have = new Map(existing.map((column) => [column.name, column]));
    for (const column of spec) {
        const found = have.get(column.name);
        if (!found) {
            const other = existing.find((entry) => entry.name.toLowerCase() === column.name.toLowerCase());
            return other ? `its column is “${other.name}”, not “${column.name}”` : `it has no column “${column.name}”`;
        }
        have.delete(column.name);
        if (found.type.toUpperCase() !== column.type) {
            return `“${column.name}” is ${found.type}, not ${column.type}`;
        }
        if (found.primaryKey !== !!column.primaryKey) {
            return `“${column.name}” is ${found.primaryKey ? '' : 'not '}in its primary key`;
        }
        // SQLite reports an INTEGER PRIMARY KEY as nullable: only an explicit NOT NULL counts.
        if (found.notNull !== !!column.notNull) {
            return `“${column.name}” is ${found.notNull ? '' : 'not '}NOT NULL`;
        }
    }
    const extra = [...have.values()][0];
    return extra ? `it has a column “${extra.name}” the spec doesn’t` : undefined;
}

/** What the data space offers this command: the routes' own services. */
export type IntakeSetupSpace = Pick<
    DataSpace,
    'intakeTokens' | 'apiTokens' | 'engine' | 'datasetPath' | 'createCompanyDataset' | 'write'
>;

/** What the command needs, built by the composition over the server's database. */
export interface IntakeSetupDeps {
    space: IntakeSetupSpace;
    /** The active workspace admin with this email (lowercased), or why not. */
    admin(email: string): { userId: string } | { refused: string };
    /** The spec's text: from `--spec`'s file, else stdin. */
    readSpec(path: string | undefined): Promise<string>;
    /** Writes the audit lines the run made. */
    flushAudit(): Promise<void>;
    /** stdout: the token's value, and nothing else. */
    print(line: string): void;
    /** stderr: the plan, the outcome, and a refusal's reason. */
    note(line: string): void;
}

/** The name the run's own data API token has in Settings and the audit. */
export const INTAKE_SETUP_API_TOKEN_NAME = 'Intake setup (cli)';

const live = (token: IntakeTokenView, now: number) =>
    token.revokedAt === null && (token.expiresAt === null || token.expiresAt > now);

/** A refusal's one line, from the services' own words (never a token). */
function refusalOf(error: unknown): IntakeCliExit | undefined {
    if (error instanceof IntakeCliExit) {
        return error;
    }
    if (error instanceof DataError) {
        return refuse(error.message);
    }
    if (error instanceof ZodError) {
        return refuse(issueLine(error));
    }
    return undefined;
}

/** Hides the token wherever it appears in a line. */
const masked = (line: string, token: string | undefined) => (token ? line.split(token).join('[token]') : line);

/**
 * Runs the command: checks the spec and the admin, works out the plan,
 * prints it (stderr), and, unless a dry run, carries it out, then prints
 * the token's value (stdout). Returns the exit code.
 */
export async function runIntakeSetup(
    command: IntakeCommand,
    deps: IntakeSetupDeps,
    now = () => Date.now(),
): Promise<IntakeCliCode> {
    let token: string | undefined;
    const note = (line: string) => deps.note(masked(line, token));
    let wrote = false;
    try {
        const admin = deps.admin(command.as);
        if ('refused' in admin) {
            throw refuse(admin.refused);
        }
        const text = await deps.readSpec(command.spec);
        if (Buffer.byteLength(text) > INTAKE_SPEC_MAX_BYTES) {
            throw refuse(`A spec is at most ${INTAKE_SPEC_MAX_BYTES / 1024} KiB.`);
        }
        const spec = parseIntakeSpec(text);
        const { space } = deps;
        // The table's declaration as the engine checks it, before anything is made.
        const tableInput = { table: spec.table.name, columns: spec.table.columns };
        space.engine.checkCreateTable(tableInput);

        // The plan, from what the token route lists (admin only).
        const listed = space.intakeTokens.list(admin.userId);
        const named = listed.targets.filter((target) => target.name === spec.dataset.name);
        if (named.length > 1) {
            throw refuse(
                `The workspace has ${named.length} company datasets named “${spec.dataset.name}”: rename all but one in the app first.`,
            );
        }
        const dataset = named[0];
        // SQLite's table names ignore case, intake routes' don't: only the exact name is the spec's table.
        const tableName = dataset?.tables.find((name) => name.toLowerCase() === spec.table.name.toLowerCase());
        if (dataset && tableName && tableName !== spec.table.name) {
            throw refuse(
                `“${dataset.name}” has a table “${tableName}”, not “${spec.table.name}”: use its exact name in the spec.`,
            );
        }
        if (dataset && tableName) {
            const existing = space.engine
                .tables(space.datasetPath({ id: dataset.id, ownerUserId: WORKSPACE_OWNER_ID }), { counts: false })
                .find((table) => table.name === tableName);
            const why = columnsMismatch(spec.table.columns, existing?.columns ?? []);
            if (why) {
                throw refuse(
                    `“${dataset.name}” has a table “${tableName}” whose columns don’t match the spec: ${why}. Change the spec or the table.`,
                );
            }
        }
        const at = now();
        const sameName = listed.tokens.filter((entry) => entry.name === spec.token.name.trim() && live(entry, at));
        const elsewhere = sameName.find(
            (entry) => !dataset || entry.datasetId !== dataset.id || entry.table !== (tableName ?? spec.table.name),
        );
        if (elsewhere) {
            throw refuse(
                `A live intake token named “${elsewhere.name}” is on ${elsewhere.datasetName ?? elsewhere.datasetId}.${elsewhere.table}: give this one another name.`,
            );
        }
        if (sameName.length && !command.rotate) {
            throw refuse(
                `“${dataset!.name}”.${tableName} has a live intake token named “${spec.token.name.trim()}” already: pass --rotate for a new one (the old one is then revoked).`,
            );
        }
        const days = spec.token.days ?? undefined;
        const budget = spec.token.rowsPerMinute ?? INTAKE_ROWS_PER_MINUTE;
        note(
            dataset
                ? `Dataset “${dataset.name}” (${dataset.id}): exists, kept.`
                : `Dataset “${spec.dataset.name}”: new company dataset.`,
        );
        note(
            tableName
                ? `Table ${tableName}: exists with the spec’s columns, kept.`
                : `Table ${spec.table.name}: new, ${spec.table.columns.length} column(s).`,
        );
        note(
            `Intake token “${spec.token.name.trim()}”: new; ${days ? `${days} day(s)` : 'no expiry'}; ${budget} rows a minute; ${
                spec.card ? `a board card per new row, titled “${spec.card.titleTemplate}”` : 'no board cards'
            }${sameName.length ? `; then revokes the live one(s) of that name (${sameName.map((entry) => entry.id).join(', ')})` : ''}.`,
        );
        note(`As ${command.as}; the workspace audit marks each line with cli.`);
        if (command.dryRun) {
            note('Dry run: nothing was written.');
            return 0;
        }

        wrote = true;
        let datasetId = dataset?.id;
        let table = tableName ?? spec.table.name;
        if (!dataset || !tableName) {
            // As an admin's import script makes them: a data API token of
            // theirs with data:admin, for this run only.
            const made = space.apiTokens.create(admin.userId, {
                name: INTAKE_SETUP_API_TOKEN_NAME,
                scopes: ['data:admin'],
                days: 1,
            });
            try {
                const scope = space.apiTokens.resolve(made.token);
                if (!scope?.apiToken) {
                    throw refuse(`${command.as} is not an active workspace admin.`);
                }
                const actor: AgentActor = {
                    kind: 'token',
                    purpose: 'api',
                    userId: scope.userId,
                    dotId: scope.dotId,
                    apiToken: scope.apiToken,
                };
                const step = async <T>(write: boolean, run: () => T | Promise<T>) => {
                    try {
                        const result = await run();
                        space.apiTokens.used(scope.apiToken!.id, { write, status: 200 });
                        return result;
                    } catch (error) {
                        space.apiTokens.used(scope.apiToken!.id, {
                            write,
                            status: error instanceof DataError ? error.status : 500,
                        });
                        throw error;
                    }
                };
                if (!datasetId) {
                    const view = await step(true, () =>
                        space.createCompanyDataset(actor, {
                            name: spec.dataset.name,
                            ...(spec.dataset.description ? { description: spec.dataset.description } : {}),
                        }),
                    );
                    datasetId = view.id;
                    note(`Made dataset “${view.name}” (${view.id}).`);
                }
                const created = await step(true, () =>
                    space.write(actor, datasetId, { op: 'create_table', input: tableInput }),
                );
                if (created.status !== 'done') {
                    throw refuse(`The table wasn’t made: ${created.status}.`);
                }
                table = spec.table.name;
                note(`Made table ${table}.`);
            } finally {
                space.apiTokens.revoke(admin.userId, made.apiToken.id);
            }
        }

        const minted = space.intakeTokens.create(admin.userId, {
            name: spec.token.name,
            datasetId: datasetId!,
            table,
            ...(days ? { days } : {}),
            rowsPerMinute: budget,
            ...(spec.card ? { card: spec.card } : {}),
        });
        token = minted.token;
        const left: string[] = [];
        for (const old of sameName) {
            try {
                space.intakeTokens.revoke(admin.userId, old.id);
            } catch {
                left.push(old.id);
            }
        }
        wrote = false;
        await deps.flushAudit();
        note(
            `Made intake token “${minted.intakeToken.name}” (${minted.intakeToken.id}) for POST /api/data/datasets/${datasetId}/tables/${table}/rows.${
                sameName.length ? ` Revoked ${sameName.length - left.length} older one(s).` : ''
            } Audited as ${command.as}, with cli. Its value is on stdout, shown once.`,
        );
        deps.print(minted.token);
        if (left.length) {
            note(`Couldn’t revoke ${left.join(', ')}: revoke them in Settings → Data API.`);
            return 1;
        }
        return 0;
    } catch (error) {
        if (wrote) {
            // What was made before the failure stays, and so do its audit lines.
            await deps.flushAudit().catch(() => {});
        }
        const refusal = refusalOf(error);
        if (refusal) {
            note(refusal.message);
            return refusal.code;
        }
        note(error instanceof Error ? error.message : 'Failed.');
        return 1;
    }
}

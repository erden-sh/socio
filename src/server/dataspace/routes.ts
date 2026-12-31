import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { Hono, type Context, type Handler, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z, ZodError } from 'zod';

import { isBusyFailure } from '@socio/data/sqlite-errors';
import { DataError } from '@socio/foundation/dataspace/data-error';
import { dataErrorHeaders } from '@socio/foundation/dataspace/dataset-busy';
import { requireFlag, type FlagGate } from '@socio/foundation/flags/guard';
import type { AppEnv, DataTokenScope } from '@socio/foundation/http/app-env';
import { conditionalJson } from '@socio/foundation/http/conditional';
import { errorParamsOf } from '@socio/foundation/http/error-body';
import type { DataSpaceState, DataUsageState } from '@socio/shared/data-types';
import { specRunBody } from '@socio/shared/dataset-query/result';
import { specValidateBody } from '@socio/shared/dataset-query/spec';
import { VIEW_NO_ACCESS, VIEW_NO_ACCESS_CODE, viewQueryBody } from '@socio/shared/dataset-view';
import { DATASET_UPLOAD_NAME_HEADER, VIEW_WRITE_CODES } from '@socio/shared/dataset-views/contract';
import { answerSchema } from '@socio/shared/dataset-views/schema';
import { DATA_API_TOKENS_PATH, dataApiTokenCreateBody, type DataApiScope } from '@socio/shared/dataspace/api-tokens';
import {
    INTAKE_FILE_NAME_HEADER,
    INTAKE_TOKENS_PATH,
    intakeRowsBody,
    intakeTokenCreateBody,
} from '@socio/shared/dataspace/intake-tokens';
import { operationTier, type DataApiOperation } from '@socio/shared/dataspace/operations';
import { ISSUE_ATTACHMENT_MAX_BYTES } from '@socio/shared/issues/issue-types';
import { UPLOAD_HEADER } from '@socio/shared/media-types';
import { isAdmin } from '@socio/shared/roles';
import { ianaTimeZone } from '@socio/shared/time-zone';

import type { ActorActionsShape, ActorsShape } from '../actors/contract.js';
import type { SpacesShape } from '../workspace/contract.js';

import { type AgentActor, type DataActor, type DataCountersShape, type DataQueryTimingsShape } from './contract.js';
import { dataView } from './data-views.js';
import type { ExportFormat } from './dataset-copy.js';
import { contentDisposition, servedDatasetFile } from './dataset-files.js';
import type { ExportAsk, ExportFile } from './exports.js';
import { APPROVAL_HEADER, DataAuthority, OBO_HEADER } from './obo.js';
import { BatchExpectationError } from './query-runner.js';
import { sharedSpecRunner } from './query-spec/run.js';
import { validateSpec } from './query-spec/validate.js';
import type { DataSpace } from './space.js';
import { readAbort, ViewRefusal } from './table-views.js';
import { DatasetViews } from './views.js';

/**
 * The pauses before a busy read is tried again (`run` in the data routes),
 * each jittered to between half and all of it so runtimes that met the
 * same lock don't come back together: about half a second in all, past a
 * brief hold such as Litestream's checkpoint.
 */
export const BUSY_RETRY_PAUSES_MS = [25, 75, 150, 250] as const;
const jittered = (ms: number) => Math.round(ms / 2 + Math.random() * (ms / 2));

/**
 * What the data routes are given: the data space, socio access, and the
 * workspace's pages and Space reads. The consume-once approvals are actors'
 * `ActorActions` (`consumeAppAction`), from the module's services.
 */

export type DataRoutesPlatform = {
    readonly data: DataSpace;
    readonly actors: ActorsShape;
    /**
     * Embedded dataset views read pages (only that a page exists, which
     * pages' `PageStoreShape` satisfies), and who reads a Space.
     */
    readonly workspace: { readonly pages: { get(spaceId: string, id: string): unknown } } & Pick<
        SpacesShape,
        'readsSpace'
    >;
    /** The change counters its conditional answers read (CB-451). */
    readonly counters: DataCountersShape;
    /** Whether a flag is on for a person: the dataset views' routes need `dataset-views`. */
    readonly flags: FlagGate;
    /** Where query spec runs' timings go (Operations' `data_query_runs`, CB-452); none records nothing. */
    readonly timings?: DataQueryTimingsShape;
};

/**
 * The job checkpoint routes (CB-122) the data routes mount at `/data/job`,
 * made where they mount them: schedules' `jobCheckpointRoutesOf` over the
 * app's services, which the module registry (`modules/index.ts`) passes
 * to the module, so dataspace names nothing of schedules but through this
 * signature. They move to the composition root's HTTP files when it mounts
 * them.
 */
export type DataJobRoutes = () => Hono<AppEnv>;

/** File uploads carry base64, so they get their own body limit (app.ts). */
export const DATA_UPLOAD_PATH = /^\/api\/data\/files$/;
/** Appends to an analytical table stream their body to disk under their own limit (CB-369). */
export const DATA_APPEND_PATH = /^\/api\/data\/datasets\/[^/]+\/tables\/[^/]+\/append$/;
/** The one route an intake token reaches: its table's rows, by POST. */
export const INTAKE_ROWS_PATH = /^\/api\/data\/datasets\/([^/]+)\/tables\/([^/]+)\/rows$/;
/** And images for a row's card, by POST: the raw bytes, under the board's limit, read by the route. */
export const INTAKE_ATTACHMENTS_PATH = /^\/api\/data\/datasets\/([^/]+)\/tables\/([^/]+)\/rows\/[^/]+\/attachments$/;

/** A dataset's attachment upload (CB-451): its raw bytes, read by its route under `fileMaxBytes`. */
export const DATASET_FILES_PATH = /^\/api\/data\/datasets\/[^/]+\/files$/;

/**
 * A request's body, read up to `max` bytes: past that (or a Content-Length
 * over it) it stops reading, cancels the rest and refuses with 413
 * (`tooLarge`; an image's by default), so an oversized body is never held whole.
 */
export async function cappedBody(
    request: Request,
    max: number,
    tooLarge: () => DataError = () =>
        new DataError(`Images can be at most ${max / 1_048_576} MB.`, 413, 'dataspace.attachment_too_large', {
            max: max / 1_048_576,
        }),
): Promise<Uint8Array> {
    const length = Number(request.headers.get('content-length') ?? Number.NaN);
    if (Number.isFinite(length) && length > max) {
        throw tooLarge();
    }
    if (!request.body) {
        return new Uint8Array();
    }
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        size += value.byteLength;
        if (size > max) {
            await reader.cancel().catch(() => undefined);
            throw tooLarge();
        }
        chunks.push(value);
    }
    const data = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
        data.set(chunk, at);
        at += chunk.byteLength;
    }
    return data;
}
/** The idempotency key of an append: a retried one adds nothing. */
export const APPEND_ID_HEADER = 'x-cb-append-id';

const value = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const queryBody = z
    .object({
        sql: z.string().min(1).max(20_000),
        params: z.array(value).max(100).optional(),
        maxRows: z.number().int().min(1).optional(),
    })
    .strict();
const datasetBody = z
    .object({
        name: z.string().min(1).max(80),
        description: z.string().max(500).optional(),
        // "New dataset" in a Space (CB-451): made there, under a page or at its root.
        sharedSpaceId: z.string().min(1).max(64).optional(),
        spaceParentId: z.string().min(1).max(64).nullable().optional(),
    })
    .strict();
const datasetPatch = z
    .object({
        name: z.string().min(1).max(80).optional(),
        description: z.string().max(500).optional(),
        retentionDays: z.number().int().min(1).max(3650).nullable().optional(),
        sharedSpaceId: z.string().min(1).max(64).nullable().optional(),
        // The Space the person was asked about: refused when it is in another one, or in none, by now.
        fromSpaceId: z.string().min(1).max(64).optional(),
        // Days kept rows are kept (CB-369); null keeps all of them.
        historyDays: z.number().int().min(1).max(3650).nullable().optional(),
        // Its place in its Space (CB-451): under a page or at the root, at a key.
        spaceParentId: z.string().min(1).max(64).nullable().optional(),
        spacePosition: z.string().min(1).max(80).nullable().optional(),
    })
    .strict();
const grantBody = z
    .object({
        dotId: z.string().min(1).max(64),
        datasetId: z.string().min(1).max(64).optional(),
        folder: z.string().min(1).max(512).optional(),
        access: z.enum(['read', 'write']),
    })
    .strict();
/**
 * A batch (`DataSpace.batch`): statements that change rows, SQL with bound
 * params or rows as the single write takes them. Its length is checked
 * against `batchMaxStatements` (an admin's limit), each statement by the
 * engine (`batchRuns`).
 */
// CB-475: the changes a statement must make, or the whole batch rolls back.
const expectChanges = z.number().int().min(0).optional();
const batchStatement = z.union([
    z
        .object({
            sql: z.string().min(1).max(20_000),
            params: z.array(value).max(100).optional(),
            expectChanges,
        })
        .strict(),
    z
        .object({
            op: z.literal('insert'),
            table: z.string().min(1).max(63),
            rows: z.array(z.record(z.string(), z.unknown())).min(1),
            expectChanges,
        })
        .strict(),
    z
        .object({
            op: z.literal('upsert'),
            table: z.string().min(1).max(63),
            rows: z.array(z.record(z.string(), z.unknown())).min(1),
            key: z.array(z.string().min(1).max(63)).min(1).max(8),
            expectChanges,
        })
        .strict(),
]);
const batchBody = z.object({ statements: z.array(batchStatement).min(1).max(1000) }).strict();
/** A read batch (CB-474): SELECTs, checked against `batchMaxStatements` by `DataSpace.readBatch`. */
const readBatchBody = z
    .object({
        statements: z
            .array(
                z
                    .object({
                        sql: z.string().min(1).max(20_000),
                        params: z.array(value).max(100).optional(),
                    })
                    .strict(),
            )
            .min(1)
            .max(1000),
        maxRows: z.number().int().min(1).optional(),
    })
    .strict();
const exportBody = z
    .object({ format: z.enum(['csv', 'sqlite']), table: z.string().min(1).max(63).optional() })
    .strict();
const budgetBody = z.object({ statementsPerMinute: z.number().nullable() }).strict();
const fileBody = z
    .object({
        path: z.string().min(1).max(512),
        content: z.string(),
        encoding: z.enum(['utf8', 'base64']).default('utf8'),
        mediaType: z.string().max(100).optional(),
    })
    .strict();

const param = (c: Context<AppEnv>, name: string) => c.req.param(name) ?? '';

/** Streams a request body to `file`, refusing it (413) past `maxBytes`. */
async function saveBody(stream: ReadableStream<Uint8Array> | null, file: string, maxBytes: number) {
    if (!stream) {
        throw new DataError('Send the rows in the body.', 400, 'dataspace.body_missing');
    }
    mkdirSync(dirname(file), { recursive: true });
    const out = createWriteStream(file, { flags: 'wx', mode: 0o600 });
    let size = 0;
    try {
        await pipeline(
            Readable.fromWeb(stream as import('node:stream/web').ReadableStream<Uint8Array>),
            new Transform({
                transform(chunk: Buffer, _encoding, done) {
                    size += chunk.length;
                    done(
                        size > maxBytes
                            ? new DataError(
                                  `Send at most ${Math.round(maxBytes / 1048576)} MB per append.`,
                                  413,
                                  'dataspace.append_too_large',
                                  { max: Math.round(maxBytes / 1048576) },
                              )
                            : null,
                        chunk,
                    );
                },
            }),
            out,
        );
    } catch (error) {
        rmSync(file, { force: true });
        throw error instanceof DataError
            ? error
            : new DataError('The body could not be read.', 400, 'dataspace.body_unreadable');
    }
}

/**
 * The scope a data API token needs for each data operation; null: none
 * reaches it (deletes that need a person, and files). A route a token
 * reaches names its operation, or its scope (`DataAccess.apiScope`); one
 * that names neither refuses every data API token.
 */
export const API_SCOPE_OF: Record<DataApiOperation, DataApiScope | null> = {
    read: 'data:read',
    query: 'data:read',
    analyticsQuery: 'data:read',
    insert: 'data:write',
    upsert: 'data:write',
    batch: 'data:write',
    append: 'data:write',
    appendFrom: 'data:write',
    analyze: 'data:write',
    createTable: 'data:admin',
    addColumn: 'data:admin',
    createIndex: 'data:admin',
    dropIndex: 'data:admin',
    tableHistory: 'data:admin',
    deleteRows: null,
    dropTable: null,
    deleteDataset: null,
    'files.read': null,
    'files.write': null,
    'files.delete': null,
};

/** The data operation a route is, for an app's token (CB-232). */
interface DataAccess {
    op?: DataApiOperation | ((c: Context<AppEnv>) => DataApiOperation | Promise<DataApiOperation>);
    /** A route a data API token reaches without a data operation of its own (a user route opened to it): any of these scopes. */
    apiScope?: DataApiScope | readonly DataApiScope[];
    /** The dataset reference the route names. */
    dataset?: (c: Context<AppEnv>) => string;
    /**
     * A consequential route's input for its approval's parameters
     * (`operations.ts`), from the same values the work uses.
     */
    params?: (c: Context<AppEnv>) => unknown;
}
const attachment = (name: string, extension: string) =>
    `attachment; filename="${name.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60) || 'dataset'}.${extension}"`;

/**
 * `/api/data`. A signed-in user manages their own data space; datasets
 * other users shared with a Space are read-only to them. A scoped data
 * token (a computer command, a job) acts as its Dot for its user: the
 * Dot's scratch dataset and grants, nothing else (on a company socio's
 * computer, the socio's shared area and, to read, the grants shared with
 * a Space: CB-224), and never the user-only routes (grants, deletes,
 * exports, settings). Admins see everyone's
 * usage, never their data.
 */
export function dataRoutes(
    platform: DataRoutesPlatform,
    actions: Pick<ActorActionsShape, 'consumeAppAction'>,
    jobRoutes: DataJobRoutes,
) {
    const app = new Hono<AppEnv>();
    const space = platform.data;
    const actorOf = (c: Context<AppEnv>): DataActor => {
        const token = c.get('dataToken');
        if (token) {
            return {
                kind: 'token',
                purpose: token.purpose,
                userId: token.userId,
                dotId: token.dotId,
                datasetIds: token.datasetIds,
                ...(token.appId ? { appId: token.appId } : {}),
                ...(token.reach ? { reach: token.reach } : {}),
                ...(token.pluginId ? { pluginId: token.pluginId } : {}),
                ...(token.purpose === 'api' && token.apiToken ? { apiToken: token.apiToken } : {}),
            };
        }
        return { kind: 'user', userId: c.get('user').id };
    };
    const userOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
        if (c.get('dataToken')) {
            return c.json(
                {
                    error: 'A data token can’t do this; the user does it in the app.',
                    code: 'dataspace.token_user_only',
                },
                403,
            );
        }
        await next();
    };
    const lacksScope = (c: Context<AppEnv>, scope: DataApiScope | readonly DataApiScope[]) =>
        c.json(
            {
                error: `This data API token can’t do this: it needs ${[scope].flat().join(' or ')}.`,
                code: 'dataspace.token_scope_missing',
                params: { scopes: [scope].flat().join(' or ') },
            },
            403,
        );
    const hasScope = (token: DataTokenScope, scope: DataApiScope | readonly DataApiScope[]) =>
        [scope].flat().some((one) => !!token.apiToken?.scopes.includes(one));
    /**
     * A user route an admin's data API token with `scope` also reaches;
     * every other data token is refused as `userOnly` refuses it.
     */
    const userOrApi = (scope: DataApiScope | readonly DataApiScope[]): MiddlewareHandler<AppEnv> =>
        async function userOrApi(c, next) {
            const token = c.get('dataToken');
            if (token && token.purpose !== 'api') {
                return c.json(
                    {
                        error: 'A data token can’t do this; the user does it in the app.',
                        code: 'dataspace.token_user_only',
                    },
                    403,
                );
            }
            if (token && !hasScope(token, scope)) {
                return lacksScope(c, scope);
            }
            await next();
        };
    // A plugin's token reaches its declared datasets, nothing else: no files.
    // Nor does an admin's data API token: the company's datasets only.
    const datasetsOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
        const purpose = c.get('dataToken')?.purpose;
        if (purpose === 'plugin') {
            return c.json(
                {
                    error: 'A plugin’s data token reaches the datasets it declares, not files.',
                    code: 'dataspace.plugin_token_no_files',
                },
                403,
            );
        }
        if (purpose === 'api') {
            return c.json(
                {
                    error: 'A data API token reaches the company’s datasets, not files.',
                    code: 'dataspace.api_token_no_files',
                },
                403,
            );
        }
        await next();
    };
    const tokenOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
        if (!c.get('dataToken')) {
            return c.json(
                {
                    error: 'Socios change datasets; the app browses, exports and deletes them.',
                    code: 'dataspace.token_only',
                },
                403,
            );
        }
        await next();
    };
    // An app's request on behalf of a person or socio (`x-cb-obo`), and a
    // contract app's request without one: CB-232, `obo.ts`.
    // A socio's consequential call consumes its approval through the
    // consume-once approvals (CB-232).
    const authority = new DataAuthority(space, platform.actors, (input) =>
        actions.consumeAppAction({ ...input, kind: 'data' }),
    );
    /**
     * Runs a route's work. `access` names the data operation a route is for
     * an app's token (its fixed tier) and the dataset it touches; a
     * route without one refuses an app's on-behalf-of request and a
     * contract app's, so a new token route can't skip the check.
     */
    const handle =
        (work: (c: Context<AppEnv>) => unknown, access?: DataAccess): Handler<AppEnv> =>
        async (c) => {
            const token = c.get('dataToken');
            // An intake token adds rows to its one table, by its own route, and does nothing else.
            if (token?.apiToken?.intake) {
                return c.json(
                    { error: 'An intake token only adds rows to its one table.', code: 'dataspace.intake_token_only' },
                    403,
                );
            }
            const op = access?.op && (typeof access.op === 'function' ? await access.op(c) : access.op);
            // An admin's data API token: only what its scopes name, on routes
            // that say which (fails closed on any other).
            if (token?.purpose === 'api') {
                const scope = access?.apiScope ?? (op ? API_SCOPE_OF[op] : null);
                if (!scope) {
                    return c.json(
                        {
                            error: 'A data API token can’t do this; an admin does it in the app.',
                            code: 'dataspace.api_token_admin_only',
                        },
                        403,
                    );
                }
                if (!hasScope(token, scope)) {
                    return lacksScope(c, scope);
                }
            }
            const gate = await authority.gate({
                token,
                actor: token ? (actorOf(c) as AgentActor) : undefined,
                obo: c.req.header(OBO_HEADER),
                op,
                dataset: access?.dataset?.(c),
                approval: c.req.header(APPROVAL_HEADER),
                ...(access?.params ? { params: () => access.params!(c) } : {}),
            });
            if (!gate.ok) {
                return c.json({ error: gate.error, code: gate.code }, gate.status);
            }
            let status = 500;
            try {
                const read = ['GET', 'HEAD'].includes(c.req.method) || (!!op && operationTier(op) === 'read');
                const response = await run(c, work, read);
                status = response.status;
                return response;
            } finally {
                gate.after?.(status);
            }
        };
    /**
     * `work`'s answer. A read that met another process's lock on the app's
     * database (SQLITE_BUSY: Litestream's checkpoint holds the write lock
     * for a moment about once a second, and the shared connection has no
     * busy timeout once it serves, `stopLockWaits`) is tried again, off the
     * thread, a few times within about half a second, charged against the
     * operation budget once (`chargedOnce`). Writes are not: a statement
     * may have taken effect before the one that failed, so a write's
     * failure stays the last-resort 500. A read still busy then answers
     * 503 `dataspace.database_busy` with Retry-After, so the caller tries
     * again.
     */
    const run = async (c: Context<AppEnv>, work: (c: Context<AppEnv>) => unknown, read = false): Promise<Response> => {
        const once = space.chargedOnce();
        for (let attempt = 0; ; attempt++) {
            try {
                return await once(() => answer(c, work));
            } catch (error) {
                if (!read || !isBusyFailure(error)) {
                    throw error;
                }
                if (attempt < BUSY_RETRY_PAUSES_MS.length) {
                    await new Promise((resolve) => setTimeout(resolve, jittered(BUSY_RETRY_PAUSES_MS[attempt]!)));
                    continue;
                }
                c.header('Retry-After', '1');
                return c.json(
                    {
                        error: 'The database was busy for a moment, so this read didn’t run. Try again.',
                        code: 'dataspace.database_busy',
                    },
                    503,
                );
            }
        }
    };
    const answer = async (c: Context<AppEnv>, work: (c: Context<AppEnv>) => unknown): Promise<Response> => {
        try {
            const result = await work(c);
            if (result instanceof Response) {
                return result;
            }
            return c.json(result ?? { ok: true });
        } catch (error) {
            // The dataset views' refusals, in the view contract's shape (CB-451).
            if (error instanceof ViewRefusal) {
                return c.json(error.body, error.status);
            }
            if (error instanceof DataError) {
                const params = errorParamsOf(error);
                return c.json(
                    {
                        error: error.message,
                        // Its code and the values its English names (docs/I18N.md, "Error codes").
                        code: error.code,
                        ...(params && Object.keys(params).length ? { params } : {}),
                        ...(error.message === VIEW_NO_ACCESS ? { code: VIEW_NO_ACCESS_CODE } : {}),
                        // CB-475: which statement's expectChanges failed, for a driver to report.
                        ...(error instanceof BatchExpectationError
                            ? {
                                  code: error.code,
                                  index: error.index,
                                  expected: error.expected,
                                  actual: error.actual,
                              }
                            : {}),
                    },
                    error.status,
                    dataErrorHeaders(error),
                );
            }
            if (error instanceof ZodError) {
                return c.json({ error: 'Invalid request.', code: 'dataspace.invalid_request' }, 400);
            }
            throw error;
        }
    };
    const datasetParam = (c: Context<AppEnv>) => param(c, 'id');
    const body = async <T>(c: Context<AppEnv>, schema: z.ZodType<T>) => {
        const parsed = schema.safeParse(await c.req.json().catch(() => null));
        if (!parsed.success) {
            throw new DataError('Invalid request.', 400, 'dataspace.invalid_request');
        }
        return parsed.data;
    };
    const usage = (c: Context<AppEnv>): DataUsageState => {
        const actor = actorOf(c);
        if (actor.kind !== 'user') {
            // A token gets the usage it writes against, without whose (CB-224).
            const own: DataUsageState['own'] = space.tokenUsage(actor);
            delete own.userId;
            return { limits: space.limits, own };
        }
        return {
            limits: space.limits,
            own: space.usage(actor.userId),
            ...(actor.kind === 'user' && isAdmin(c.get('user')) ? { all: space.usageAll() } : {}),
        };
    };

    // `?files=false`: without the file list (the Data page lists files on
    // Media; its first screen and its loader leave them out).
    app.get(
        '/data',
        userOnly,
        handle((c): DataSpaceState =>
            dataView(space, c.get('user'), {
                files: c.req.query('files') !== 'false',
            }),
        ),
    );
    app.get('/data/usage', handle(usage, { op: 'read' }));
    app.get(
        '/data/shared/:dotId/files/raw',
        userOnly,
        handle(async (c) => {
            const { file, data } = await space.getSharedFile(
                c.get('user').id,
                param(c, 'dotId'),
                c.req.query('path') ?? '',
            );
            return new Response(new Uint8Array(data), {
                headers: {
                    'Content-Type': 'application/octet-stream',
                    'Content-Disposition': attachment(file.path.split('/').pop() ?? 'file', 'bin'),
                    'X-Content-Type-Options': 'nosniff',
                    'Cache-Control': 'no-store',
                },
            });
        }),
    );
    app.get(
        '/data/shared',
        userOnly,
        handle((c) => space.sharedAreas(c.get('user').id)),
    );
    app.delete(
        '/data/shared/:dotId/files',
        userOnly,
        handle(async (c) => {
            await space.deleteSharedFile(c.get('user').id, param(c, 'dotId'), c.req.query('path') ?? '');
            return { ok: true };
        }),
    );
    app.delete(
        '/data/shared/:dotId/tables/:table',
        userOnly,
        handle((c) => {
            space.deleteSharedTable(c.get('user').id, param(c, 'dotId'), param(c, 'table'));
            return { ok: true };
        }),
    );
    app.delete(
        '/data/shared/:dotId/tables/:table/rows',
        userOnly,
        handle(async (c) => {
            const input = await body(
                c,
                z.object({ rowids: z.array(z.number().int().safe()).min(1).max(1000) }).strict(),
            );
            return space.deleteSharedRows(c.get('user').id, param(c, 'dotId'), param(c, 'table'), input.rowids);
        }),
    );

    // Embedded dataset views: a page block's query, for whoever is
    // looking at the page, through their own access (views.ts).
    const views = new DatasetViews(space, platform.workspace.pages, {
        readsSpace: (viewer, spaceId) => platform.workspace.readsSpace(viewer, spaceId),
    });
    app.post(
        '/data/views/query',
        userOnly,
        handle(async (c) => views.query(c.get('user').id, await body(c, viewQueryBody))),
    );
    // Query specs (CB-451): checked for the person asking, against a
    // table they may read, every problem at once; nothing runs.
    app.post(
        '/data/specs/validate',
        userOnly,
        bodyLimit({
            maxSize: 256 * 1024,
            onError: (c) => c.json({ error: 'Send a smaller spec.', code: 'dataspace.spec_too_large' }, 413),
        }),
        handle(async (c) => validateSpec(space, c.get('user').id, await body(c, specValidateBody))),
    );
    // Running them: compiled to one statement and run as the person asking,
    // SQLite through the data space's read-only query, DuckDB (analytical
    // tables, CB-452) in the analytics process; a spec with problems answers
    // 400 with every one of them.
    // Each run's timings, off its path: the port only queues them (CB-452).
    const timings = platform.timings;
    const specs = sharedSpecRunner(space);
    if (timings) {
        specs.reportTo((run) => timings.record(run));
    }
    app.post(
        '/data/specs/run',
        userOnly,
        bodyLimit({
            maxSize: 256 * 1024,
            onError: (c) => c.json({ error: 'Send a smaller spec.', code: 'dataspace.spec_too_large' }, 413),
        }),
        handle(async (c) => {
            const answer = await specs.run(c.get('user').id, await body(c, specRunBody));
            return 'ok' in answer
                ? c.json({ error: 'This spec has problems.', code: 'dataspace.spec_problems', ...answer }, 400)
                : answer;
        }),
    );
    app.get(
        '/data/datasets',
        handle(
            (c) => {
                const actor = actorOf(c);
                return actor.kind === 'user' ? space.datasetsFor(actor.userId) : space.list(actor);
            },
            { op: 'read' },
        ),
    );
    // The person's datasets in no Space: the sidebar's "Private" group
    // (CB-451), in the Space items' shape. Theirs alone, so its
    // version is theirs (`private-data:<userId>`) and the socios' names.
    app.get(
        '/data/private-items',
        userOnly,
        handle((c) => {
            const userId = c.get('user').id;
            return conditionalJson(
                c,
                () => space.privateItems(userId),
                () => platform.counters.read([`private-data:${userId}`, 'dots']),
            );
        }),
    );
    app.post(
        '/data/datasets',
        userOrApi('data:admin'),
        handle(
            async (c) => {
                const { sharedSpaceId, spaceParentId, ...input } = await body(c, datasetBody);
                // An admin's data API token: a company dataset (owner `ws:workspace`).
                if (c.get('dataToken')) {
                    return c.json(
                        space.createCompanyDataset(actorOf(c) as AgentActor, {
                            ...input,
                            sharedSpaceId,
                            spaceParentId,
                        }),
                        201,
                    );
                }
                if (sharedSpaceId) {
                    return c.json(
                        space.createInSpace(c.get('user').id, { ...input, sharedSpaceId, spaceParentId }),
                        201,
                    );
                }
                if (spaceParentId) {
                    throw new DataError('Put the dataset in a Space first.', 400, 'dataspace.space_first');
                }
                return c.json(space.createDataset(c.get('user').id, input), 201);
            },
            { apiScope: 'data:admin' },
        ),
    );
    app.get(
        '/data/datasets/:id',
        handle(
            (c) => {
                const actor = actorOf(c);
                return actor.kind === 'user'
                    ? space.detailFor(actor.userId, param(c, 'id'))
                    : space.describe(actor, param(c, 'id'));
            },
            { op: 'read', dataset: datasetParam },
        ),
    );
    app.patch(
        '/data/datasets/:id',
        userOrApi('data:admin'),
        handle(
            async (c) =>
                c.get('dataToken')
                    ? space.updateCompanyDataset(actorOf(c) as AgentActor, param(c, 'id'), await body(c, datasetPatch))
                    : space.updateDataset(c.get('user').id, param(c, 'id'), await body(c, datasetPatch)),
            { apiScope: 'data:admin' },
        ),
    );
    app.delete(
        '/data/datasets/:id',
        userOnly,
        handle((c) => {
            space.deleteDataset(c.get('user').id, param(c, 'id'));
            return { ok: true };
        }),
    );
    app.post(
        '/data/datasets/:id/query',
        handle(
            async (c) => {
                const input = await body(c, queryBody);
                return space.query(actorOf(c), param(c, 'id'), input.sql, input.params ?? [], input.maxRows);
            },
            { op: 'query', dataset: datasetParam },
        ),
    );
    // Several SELECTs read from one snapshot, one operation (CB-474): the
    // read tier, as a query is.
    app.post(
        '/data/datasets/:id/read-batch',
        handle(
            async (c) => {
                const input = await body(c, readBatchBody);
                return space.readBatch(actorOf(c), param(c, 'id'), input.statements, input.maxRows, c.req.raw.signal);
            },
            { op: 'query', dataset: datasetParam },
        ),
    );
    // A plugin's data operation budget (CB-473): an admin's override over
    // the workspace's plugin default, or null to clear it.
    app.get(
        '/data/plugins/:pluginId/budget',
        userOnly,
        handle((c) => space.pluginBudget(c.get('user').id, param(c, 'pluginId'))),
    );
    app.put(
        '/data/plugins/:pluginId/budget',
        userOnly,
        handle(async (c) => {
            const { statementsPerMinute } = await body(c, budgetBody);
            return space.setPluginBudget(c.get('user').id, param(c, 'pluginId'), statementsPerMinute);
        }),
    );
    app.get(
        '/data/datasets/:id/tables/:table/rows',
        userOnly,
        handle((c) => {
            const offset = Math.max(0, Math.floor(Number(c.req.query('offset') ?? 0)) || 0);
            const limit = Math.min(200, Math.max(1, Math.floor(Number(c.req.query('limit') ?? 50)) || 50));
            return space.rowsFor(c.get('user').id, param(c, 'id'), param(c, 'table'), offset, limit);
        }),
    );
    // A table's rows changed since a sync token (CB-451): Socio
    // Mobile's offline caches. `cursor`: the last answer's `next`. Its tag
    // is the answer's own hash, so an unchanged table answers `304`.
    app.get(
        '/data/datasets/:id/tables/:table/changes',
        userOnly,
        handle((c) => {
            const since = c.req.query('since');
            if (!since) {
                throw new DataError(
                    'Send since: the sync token a read answered (<generation>.<value>).',
                    400,
                    'dataspace.since_missing',
                );
            }
            const cursor = c.req.query('cursor');
            const schema = answerSchema(c.req.query('schema'));
            return conditionalJson(c, () => ({
                schema,
                ...space.changesFor(c.get('user').id, param(c, 'id'), param(c, 'table'), since, cursor || undefined),
            }));
        }),
    );
    // Sharing a dataset with plugins' pages (CB-452, step 15b): the person's
    // own grants, read-only; a plugin page reads only what both the person
    // reads and they shared with it. Behind `dashboards`: off, absent.
    const pluginsPath = '/data/datasets/:id/plugins';
    for (const path of [pluginsPath, `${pluginsPath}/*`]) {
        app.use(path, userOnly, requireFlag(platform.flags, 'dashboards'));
    }
    app.get(
        pluginsPath,
        handle((c) => space.pluginSharing(c.get('user').id, param(c, 'id'))),
    );
    app.put(
        `${pluginsPath}/:pluginId`,
        handle((c) => space.sharePluginPage(c.get('user').id, param(c, 'id'), param(c, 'pluginId'))),
    );
    app.delete(
        `${pluginsPath}/:pluginId`,
        handle((c) => space.unsharePluginPage(c.get('user').id, param(c, 'id'), param(c, 'pluginId'))),
    );
    // The datasets a plugin page's `request-dataset` picker offers (step
    // 15f): those the PUT above would share for this person, nothing else.
    const shareablePath = '/data/plugins/:pluginId/shareable-datasets';
    app.use(shareablePath, userOnly, requireFlag(platform.flags, 'dashboards'));
    app.get(
        shareablePath,
        handle((c) => space.pluginShareable(c.get('user').id, param(c, 'pluginId'))),
    );

    // Dataset views (CB-451, table layout): saved views of a table, shared
    // and personal, their drafts, and their rows by keyset with signed
    // cursors and row stamps, as the person asking (`table-views.ts`).
    // Behind `dataset-views`: off, they answer as absent.
    const tableViews = space.tableViews;
    const viewsGate = requireFlag(platform.flags, 'dataset-views');
    const tablePath = '/data/datasets/:id/tables/:table';
    for (const path of [`${tablePath}/views`, `${tablePath}/views/*`, `${tablePath}/rows/lookup`]) {
        app.use(path, userOnly, viewsGate);
    }
    const viewBody = bodyLimit({
        maxSize: 256 * 1024,
        onError: (c) => c.json({ error: 'Send a smaller view.', code: 'dataspace.view_too_large' }, 413),
    });
    const json = (c: Context<AppEnv>) => c.req.json().catch(() => null) as Promise<unknown>;
    const ids = (c: Context<AppEnv>) => [c.get('user').id, param(c, 'id'), param(c, 'table')] as const;
    const zone = (c: Context<AppEnv>) => ianaTimeZone(c.req.query('timeZone')) ?? 'UTC';
    app.get(
        `${tablePath}/views`,
        handle((c) => conditionalJson(c, () => tableViews.list(...ids(c), c.req.query('schema')))),
    );
    app.post(
        `${tablePath}/views`,
        viewBody,
        handle(async (c) => c.json(tableViews.create(...ids(c), await json(c)), 201)),
    );
    app.get(
        `${tablePath}/views/:viewId`,
        handle((c) => conditionalJson(c, () => tableViews.get(...ids(c), param(c, 'viewId'), c.req.query('schema')))),
    );
    app.put(
        `${tablePath}/views/:viewId`,
        viewBody,
        handle(async (c) => tableViews.save(...ids(c), param(c, 'viewId'), await json(c))),
    );
    app.post(
        `${tablePath}/views/:viewId/rows`,
        viewBody,
        handle(async (c) =>
            readAbort.run(c.req.raw.signal, async () =>
                tableViews.rows(...ids(c), param(c, 'viewId'), await json(c), zone(c)),
            ),
        ),
    );
    app.post(
        `${tablePath}/views/:viewId/index`,
        viewBody,
        handle(async (c) =>
            readAbort.run(c.req.raw.signal, async () =>
                tableViews.index(...ids(c), param(c, 'viewId'), await json(c), zone(c)),
            ),
        ),
    );
    app.put(
        `${tablePath}/views/:viewId/draft`,
        viewBody,
        handle(async (c) => tableViews.saveDraft(...ids(c), param(c, 'viewId'), await json(c))),
    );
    app.delete(
        `${tablePath}/views/:viewId/draft`,
        handle((c) => tableViews.deleteDraft(...ids(c), param(c, 'viewId'))),
    );
    app.post(
        `${tablePath}/rows/lookup`,
        viewBody,
        handle(async (c) => readAbort.run(c.req.raw.signal, async () => tableViews.lookup(...ids(c), await json(c)))),
    );
    // Row writes (CB-451, build step 9): a cell's compare-and-set by a
    // person, and (below) a person's new row; both behind `dataset-views`.
    app.patch(
        `${tablePath}/rows/:key`,
        userOnly,
        viewsGate,
        viewBody,
        handle(async (c) => tableViews.editCell(...ids(c), param(c, 'key'), await json(c))),
    );
    // The view's CSV export: streamed, an attachment named after the view.
    app.get(
        `${tablePath}/views/:viewId/export.csv`,
        handle(async (c) => {
            const { name, body } = await readAbort.run(c.req.raw.signal, async () =>
                tableViews.exportCsv(
                    ...ids(c),
                    param(c, 'viewId'),
                    { schema: c.req.query('schema'), useDraft: c.req.query('useDraft') },
                    zone(c),
                ),
            );
            return new Response(body, {
                headers: {
                    'Content-Type': 'text/csv; charset=utf-8',
                    'Content-Disposition': attachment(name, 'csv'),
                    'Cache-Control': 'no-store',
                },
            });
        }),
    );
    // Field settings (CB-451): every field of a table with
    // its kind and settings, for whoever may read the dataset (the Fields
    // panel on its item in its Space, and the phone's Fields sheet); a
    // save, by people who may write it, checked against the column's type
    // and the version it started from.
    app.get(
        '/data/datasets/:id/tables/:table/fields',
        // Reading field settings: data:read, or data:admin, which saves them.
        userOrApi(['data:read', 'data:admin']),
        handle(
            (c) => {
                const schema = answerSchema(c.req.query('schema'));
                const token = c.get('dataToken');
                return conditionalJson(c, () => ({
                    ...(token
                        ? space.fieldSettingsForToken(actorOf(c) as AgentActor, param(c, 'id'), param(c, 'table'))
                        : space.fieldSettingsFor(c.get('user').id, param(c, 'id'), param(c, 'table'))),
                    schema,
                }));
            },
            { apiScope: ['data:read', 'data:admin'] },
        ),
    );
    app.put(
        '/data/datasets/:id/tables/:table/fields/:field',
        userOrApi('data:admin'),
        bodyLimit({
            maxSize: 128 * 1024,
            onError: (c) =>
                c.json({ error: 'Send smaller field settings.', code: 'dataspace.field_settings_too_large' }, 413),
        }),
        handle(
            async (c) => {
                const body = (await c.req.json().catch(() => null)) as unknown;
                const token = c.get('dataToken');
                const outcome = await space.saveFieldSetting(
                    token?.apiToken?.createdBy ?? c.get('user').id,
                    param(c, 'id'),
                    param(c, 'table'),
                    param(c, 'field'),
                    body,
                    token ? (actorOf(c) as AgentActor) : undefined,
                );
                const schema = (body as { schema?: unknown } | null)?.schema;
                return outcome.ok
                    ? c.json({ ...outcome.saved, schema: answerSchema(schema) })
                    : c.json(outcome.refusal, outcome.status);
            },
            { apiScope: 'data:admin' },
        ),
    );
    // People and files for person and file fields (CB-451, build step
    // 10), behind `dataset-views`. Only a signed-in person: never a data
    // token, a service key or a plugin's service (`peopleOnly`).
    const peopleOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
        if (c.get('dataToken') || c.get('serviceKey') || c.get('pluginService')) {
            return c.json(
                {
                    error: 'A data token can’t do this; the user does it in the app.',
                    code: 'dataspace.token_user_only',
                },
                403,
            );
        }
        await next();
    };
    // The workspace's directory: active people by name, searched and paged.
    app.get(
        '/people',
        peopleOnly,
        viewsGate,
        handle((c) => conditionalJson(c, () => space.peopleDirectory(c.req.query()))),
    );
    // Names for ids, deactivated people included (at most 500).
    app.post(
        '/people/lookup',
        peopleOnly,
        viewsGate,
        viewBody,
        handle(async (c) => space.peopleLookup(c.get('user').id, await json(c))),
    );
    // An upload into the dataset's attachment namespace: the raw bytes as
    // `application/octet-stream` with `X-CB-Upload: 1` (the edge lets them
    // past the JSON rule and the API's body limit), read here under the
    // data space's `fileMaxBytes`. Nothing is set in a row.
    app.post(
        '/data/datasets/:id/files',
        peopleOnly,
        viewsGate,
        handle(async (c) => {
            if (
                c.req.header(UPLOAD_HEADER) !== '1' ||
                !c.req.header('content-type')?.startsWith('application/octet-stream')
            ) {
                throw new DataError(
                    `Upload the file's bytes as application/octet-stream with ${UPLOAD_HEADER}: 1.`,
                    415,
                    'dataspace.upload_format',
                    { header: UPLOAD_HEADER },
                );
            }
            const max = space.limits.fileMaxBytes;
            const uploaded = await space.uploadDatasetFile(c.get('user').id, param(c, 'id'), {
                fileName: c.req.header(DATASET_UPLOAD_NAME_HEADER),
                body: () =>
                    cappedBody(
                        c.req.raw,
                        max,
                        () =>
                            new DataError(
                                `Files can be at most ${Math.round(max / 1_048_576)} MB.`,
                                413,
                                VIEW_WRITE_CODES.fileTooLarge,
                                { max: Math.round(max / 1_048_576) },
                            ),
                    ),
            });
            return c.json({ ...uploaded, schema: answerSchema(c.req.query('schema')) }, 201);
        }),
    );
    // An attachment's bytes: only from the dataset's namespace, for people
    // who may read it, served so a browser never runs them.
    app.get(
        '/data/datasets/:id/files/:fileId',
        peopleOnly,
        viewsGate,
        handle(async (c) => {
            const { name, data } = await space.datasetFile(c.get('user').id, param(c, 'id'), param(c, 'fileId'));
            const etag = `"${createHash('sha256').update(data).digest('base64url')}"`;
            // Through c.header: these replace what the API middleware set.
            c.header('ETag', etag);
            c.header('Cache-Control', 'private, no-cache');
            c.header('X-Content-Type-Options', 'nosniff');
            c.header('Content-Security-Policy', "default-src 'none'; sandbox");
            const sent = (c.req.header('if-none-match') ?? '').split(',').map((tag) => tag.trim().replace(/^W\//, ''));
            if (sent.includes(etag)) {
                return c.body(null, 304);
            }
            const served = servedDatasetFile(data, c.req.query('download') === '1');
            c.header('Content-Type', served.contentType);
            c.header('Content-Disposition', contentDisposition(served.inline, name));
            return c.body(new Uint8Array(data));
        }),
    );
    // Exports, each made in a process of its own (exports.ts), then streamed.
    const exportHeaders = (format: ExportFormat) => ({
        'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.sqlite3',
        'Cache-Control': 'no-store',
    });
    const handed = (userId: string, ask: ExportAsk, file: ExportFile) => {
        const { body: bytes, size, name } = space.handExport(userId, ask, file);
        return new Response(Readable.toWeb(bytes) as ReadableStream<Uint8Array>, {
            headers: {
                ...exportHeaders(ask.format),
                'Content-Length': String(size),
                'Content-Disposition': attachment(name, ask.format),
            },
        });
    };
    // The app asks for one, asks how it goes, and fetches its file, once.
    app.post(
        '/data/datasets/:id/exports',
        userOnly,
        handle(async (c) => {
            const { format, table } = await body(c, exportBody);
            const userId = c.get('user').id;
            const ask = space.exportAsk(userId, param(c, 'id'), format, table);
            return c.json(space.askedExports.begin(userId, ask), 202);
        }),
    );
    app.get(
        '/data/exports/:exportId',
        userOnly,
        handle((c) => {
            c.header('Cache-Control', 'no-store');
            return space.askedExports.state(c.get('user').id, param(c, 'exportId'));
        }),
    );
    app.delete(
        '/data/exports/:exportId',
        userOnly,
        handle((c) => {
            space.askedExports.cancel(c.get('user').id, param(c, 'exportId'));
            return { ok: true };
        }),
    );
    app.get(
        '/data/exports/:exportId/file',
        userOnly,
        handle((c) => {
            const userId = c.get('user').id;
            const id = param(c, 'exportId');
            // A HEAD comes here too, and doesn't use the file up.
            if (c.req.method === 'HEAD') {
                space.askedExports.state(userId, id);
                return new Response(null, { headers: { 'Cache-Control': 'no-store' } });
            }
            return space.askedExports.give(userId, id, (ask, file) => handed(userId, ask, file));
        }),
    );
    // The same in one request, which waits: links of a page opened before the above.
    const exported = async (c: Context<AppEnv>, format: ExportFormat, table?: string) => {
        const userId = c.get('user').id;
        const ask = space.exportAsk(userId, param(c, 'id'), format, table);
        // A HEAD comes here too: nothing is made for it.
        if (c.req.method === 'HEAD') {
            return new Response(null, { headers: exportHeaders(format) });
        }
        const file = await space.makeExport(ask, c.req.raw.signal);
        try {
            // Tried again by itself when the app's database is busy: the file is there already.
            return await run(c, () => handed(userId, ask, file), true);
        } finally {
            await file.discard();
        }
    };
    app.get(
        '/data/datasets/:id/export.csv',
        userOnly,
        handle((c) => exported(c, 'csv', c.req.query('table') ?? '')),
    );
    app.get(
        '/data/datasets/:id/export.sqlite',
        userOnly,
        handle((c) => exported(c, 'sqlite')),
    );
    // Schema and row changes come from Dots: tools in a turn, or a token.
    app.post(
        '/data/datasets/:id/tables',
        tokenOnly,
        handle(
            async (c) => {
                const input = await body(
                    c,
                    z
                        .object({
                            table: z.string(),
                            columns: z.array(z.any()).min(1),
                            ifNotExists: z.boolean().optional(),
                            history: z.boolean().optional(),
                            // CB-369: an analytical table, partitioned by a date column.
                            kind: z.enum(['transactional', 'analytical']).optional(),
                            partitionBy: z.unknown().optional(),
                            // CB-387: days its partitions are kept.
                            retainDays: z.unknown().optional(),
                        })
                        .strict(),
                );
                const { kind, partitionBy, retainDays, ...rest } = input;
                if (kind !== 'analytical' && (partitionBy !== undefined || retainDays !== undefined)) {
                    throw new DataError(
                        'partitionBy and retainDays are for analytical tables (kind: "analytical").',
                        400,
                        'dataspace.analytical_only_options',
                    );
                }
                if (kind === 'analytical' && input.history !== undefined) {
                    throw new DataError(
                        'Analytical tables keep no row history: leave out history.',
                        400,
                        'dataspace.analytical_no_history',
                    );
                }
                const actor = actorOf(c) as Exclude<DataActor, { kind: 'user' }>;
                return space.write(actor, param(c, 'id'), {
                    op: 'create_table',
                    input:
                        kind === 'analytical'
                            ? ({
                                  ...rest,
                                  kind,
                                  partitionBy,
                                  ...(retainDays === undefined ? {} : { retainDays }),
                              } as typeof rest)
                            : rest,
                });
            },
            { op: 'createTable', dataset: datasetParam },
        ),
    );
    app.post(
        '/data/datasets/:id/tables/:table/columns',
        tokenOnly,
        handle(
            async (c) => {
                const { column } = await body(c, z.object({ column: z.any() }).strict());
                const actor = actorOf(c) as Exclude<DataActor, { kind: 'user' }>;
                return space.write(actor, param(c, 'id'), {
                    op: 'add_column',
                    table: param(c, 'table'),
                    column,
                });
            },
            { op: 'addColumn', dataset: datasetParam },
        ),
    );
    // A table's row history on or off (CB-369 Phase H): the dataset's owner
    // (an admin, for a plugin's) in the app, or a plugin on its own dataset.
    app.patch(
        '/data/datasets/:id/tables/:table',
        handle(
            async (c) => {
                const { history } = await body(c, z.object({ history: z.boolean() }).strict());
                return space.setTableHistory(actorOf(c), param(c, 'id'), param(c, 'table'), history);
            },
            { op: 'tableHistory', dataset: datasetParam },
        ),
    );
    // An analytical table's retention (CB-387): an admin's override (days, or
    // null to keep everything) that wins over the plugin's manifest until
    // it is cleared, and a preview of what a retention would drop now.
    app.put(
        '/data/datasets/:id/tables/:table/retention',
        userOnly,
        handle(async (c) => {
            const { days } = await body(c, z.object({ days: z.number().nullable() }).strict());
            return space.setTableRetention(c.get('user').id, param(c, 'id'), param(c, 'table'), { days });
        }),
    );
    app.delete(
        '/data/datasets/:id/tables/:table/retention',
        userOnly,
        handle((c) => space.setTableRetention(c.get('user').id, param(c, 'id'), param(c, 'table'), { clear: true })),
    );
    app.get(
        '/data/datasets/:id/tables/:table/retention/preview',
        userOnly,
        handle((c) => {
            const raw = c.req.query('days');
            return space.previewTableRetention(
                c.get('user').id,
                param(c, 'id'),
                param(c, 'table'),
                raw && /^\d+$/.test(raw) ? Number(raw) : raw,
            );
        }),
    );
    // Compact file (CB-369 Phase H): VACUUM at the next nightly run, or not.
    app.post(
        '/data/datasets/:id/compact',
        userOnly,
        handle(async (c) => {
            const input = await body(c, z.object({ cancel: z.boolean().optional() }).strict());
            return space.requestCompact(c.get('user').id, param(c, 'id'), input.cancel);
        }),
    );
    // Declared secondary indexes (CB-355): a socio's or app's token, or the
    // dataset's owner in the app. Never SQL: a name, columns and `unique`.
    const indexBody = z
        .object({
            name: z.string().min(1).max(63),
            columns: z.array(z.string().min(1).max(63)).min(1).max(8),
            unique: z.boolean().optional(),
            ifNotExists: z.boolean().optional(),
        })
        .strict();
    const indexWrite = (
        c: Context<AppEnv>,
        write:
            | { op: 'create_index'; table: string; index: z.infer<typeof indexBody> }
            | {
                  op: 'drop_index';
                  table: string;
                  name: string;
              }
            | { op: 'analyze'; table?: string },
    ) => {
        const actor = actorOf(c);
        return actor.kind === 'user'
            ? space.ownerIndexWrite(actor.userId, param(c, 'id'), write)
            : space.write(actor, param(c, 'id'), write);
    };
    app.post(
        '/data/datasets/:id/tables/:table/indexes',
        handle(
            async (c) =>
                indexWrite(c, { op: 'create_index', table: param(c, 'table'), index: await body(c, indexBody) }),
            { op: 'createIndex', dataset: datasetParam },
        ),
    );
    app.delete(
        '/data/datasets/:id/tables/:table/indexes/:name',
        handle((c) => indexWrite(c, { op: 'drop_index', table: param(c, 'table'), name: param(c, 'name') }), {
            op: 'dropIndex',
            dataset: datasetParam,
        }),
    );
    // SQLite ANALYZE (CB-355): fresh planner statistics for every table, or
    // one. A declared operation, never SQL; it counts toward the per-minute
    // budget like any write.
    app.post(
        '/data/datasets/:id/analyze',
        handle((c) => indexWrite(c, { op: 'analyze' }), { op: 'analyze', dataset: datasetParam }),
    );
    app.post(
        '/data/datasets/:id/tables/:table/analyze',
        handle((c) => indexWrite(c, { op: 'analyze', table: param(c, 'table') }), {
            op: 'analyze',
            dataset: datasetParam,
        }),
    );
    // A signed-in person's new row from a view (CB-451, build step 9): told
    // apart from a token's batch insert by its caller, never by its body.
    // Without `dataset-views` it goes on to the token route, which refuses
    // a person as before.
    app.post('/data/datasets/:id/tables/:table/rows', async (c, next) => {
        if (c.get('dataToken') || !platform.flags.enabled('dataset-views', c.get('user').id)) {
            return next();
        }
        return handle(async (c) => {
            const { status, body } = tableViews.createRow(...ids(c), await json(c));
            return c.json(body, status);
        })(c, next);
    });
    // An intake token's insert (its one table, insert or ignore): before the
    // data API's own insert, which no intake token reaches (it has no scopes).
    app.post('/data/datasets/:id/tables/:table/rows', async (c, next) => {
        const token = c.get('dataToken');
        if (!token?.apiToken?.intake) {
            return next();
        }
        let inserted = 0;
        let ignored = 0;
        const response = await run(c, async () => {
            const input = await body(c, intakeRowsBody);
            const result = space.intakeInsert(actorOf(c) as AgentActor, {
                datasetId: param(c, 'id'),
                table: param(c, 'table'),
                rows: input.rows,
                ...(input.key ? { key: input.key } : {}),
            });
            inserted = result.inserted.length;
            ignored = result.existing.length;
            return result;
        });
        space.intakeTokens.used(token.apiToken.id, { status: response.status, inserted, ignored });
        return response;
    });
    // An intake token's image for a row's card (the row by its one-column
    // primary key): the raw bytes, PNG, JPEG or WebP, under the board's
    // size limit. Any other caller is refused by the data space.
    app.post('/data/datasets/:id/tables/:table/rows/:key/attachments', async (c) => {
        const token = c.get('dataToken');
        const response = await run(c, async () => {
            const result = await space.intakeAttach(actorOf(c) as AgentActor, {
                datasetId: param(c, 'id'),
                table: param(c, 'table'),
                key: param(c, 'key'),
                contentType: c.req.header('content-type'),
                fileName: c.req.header(INTAKE_FILE_NAME_HEADER),
                body: () => cappedBody(c.req.raw, ISSUE_ATTACHMENT_MAX_BYTES),
            });
            return c.json(result.body, result.status);
        });
        // One use of the token, whatever the answer.
        if (token?.apiToken?.intake) {
            space.intakeTokens.used(token.apiToken.id, { status: response.status, inserted: 0, ignored: 0 });
        }
        return response;
    });
    app.post(
        '/data/datasets/:id/tables/:table/rows',
        tokenOnly,
        handle(
            async (c) => {
                const { rows, key } = await body(
                    c,
                    z
                        .object({
                            rows: z.array(z.record(z.string(), z.unknown())).min(1),
                            key: z.array(z.string()).min(1).max(8).optional(),
                        })
                        .strict(),
                );
                const actor = actorOf(c) as Exclude<DataActor, { kind: 'user' }>;
                return space.write(
                    actor,
                    param(c, 'id'),
                    key
                        ? { op: 'upsert', table: param(c, 'table'), rows, key }
                        : { op: 'insert', table: param(c, 'table'), rows },
                );
            },
            {
                // Hono keeps the parsed body for the handler.
                op: async (c) => {
                    const input: unknown = await c.req.json().catch(() => null);
                    return input && typeof input === 'object' && (input as { key?: unknown }).key !== undefined
                        ? 'upsert'
                        : 'insert';
                },
                dataset: datasetParam,
            },
        ),
    );
    // Analytical tables (CB-369 Phase 1): a bulk append of NDJSON or
    // `{ "rows": [...] }`, streamed to disk under `appendMaxBytes`, never held
    // whole here; `x-cb-append-id` makes a retry add nothing.
    app.post(
        '/data/datasets/:id/tables/:table/append',
        tokenOnly,
        handle(
            async (c) => {
                const actor = actorOf(c) as AgentActor;
                const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
                const format =
                    type === 'application/x-ndjson' || type === 'application/jsonl'
                        ? 'ndjson'
                        : type === 'application/json'
                          ? 'json'
                          : undefined;
                if (!format) {
                    throw new DataError(
                        'Send application/x-ndjson (a row per line) or application/json ({ "rows": [...] }).',
                        400,
                        'dataspace.append_content_type',
                    );
                }
                const file = space.appendBodyPath(actor, param(c, 'id'));
                try {
                    await saveBody(c.req.raw.body, file, space.limits.appendMaxBytes);
                    return await space.append(
                        actor,
                        param(c, 'id'),
                        param(c, 'table'),
                        { kind: 'body', file, format },
                        c.req.header(APPEND_ID_HEADER)?.trim() || null,
                    );
                } finally {
                    // Whatever happened, the body never outlives its request.
                    rmSync(file, { force: true });
                }
            },
            { op: 'append', dataset: datasetParam },
        ),
    );
    // Copies a transactional table of the same dataset into an analytical one,
    // read in chunks by the analytics process; the source stays.
    app.post(
        '/data/datasets/:id/tables/:table/append-from',
        tokenOnly,
        handle(
            async (c) => {
                const bound = z.union([z.string().max(100), z.number()]);
                const input = await body(
                    c,
                    z
                        .object({
                            from: z.string().min(1).max(63),
                            where: z
                                .object({
                                    column: z.string().min(1).max(63),
                                    from: bound.optional(),
                                    to: bound.optional(),
                                })
                                .strict()
                                .optional(),
                        })
                        .strict(),
                );
                const where = input.where;
                return space.append(
                    actorOf(c) as AgentActor,
                    param(c, 'id'),
                    param(c, 'table'),
                    { kind: 'sqlite', table: input.from, ...(where ? { where } : {}) },
                    c.req.header(APPEND_ID_HEADER)?.trim() ||
                        // ASCII and bounded whatever the bounds hold.
                        `from:${createHash('sha256')
                            .update(
                                JSON.stringify([
                                    input.from,
                                    where?.column ?? null,
                                    where?.from ?? null,
                                    where?.to ?? null,
                                ]),
                            )
                            .digest('hex')}`,
                );
            },
            { op: 'appendFrom', dataset: datasetParam },
        ),
    );
    // DuckDB SQL over both kinds of table: a plugin's own token, or an
    // admin on the Data page. `POST …/query` stays SQLite and transactional.
    app.post(
        '/data/datasets/:id/analytics/query',
        handle(
            async (c) => {
                const input = await body(c, queryBody);
                return space.analyticsQuery(actorOf(c), param(c, 'id'), input.sql, input.params ?? [], input.maxRows);
            },
            { op: 'analyticsQuery', dataset: datasetParam },
        ),
    );
    // Several row changes in one transaction, all or nothing (`DataSpace.batch`).
    app.post(
        '/data/datasets/:id/batch',
        tokenOnly,
        handle(
            async (c) => {
                const input = await body(c, batchBody);
                const actor = actorOf(c) as Exclude<DataActor, { kind: 'user' }>;
                return space.batch(actor, param(c, 'id'), input.statements);
            },
            { op: 'batch', dataset: datasetParam },
        ),
    );
    app.use('/data/files', datasetsOnly);
    app.use('/data/files/*', datasetsOnly);
    app.get(
        '/data/files',
        handle((c) => space.listFiles(actorOf(c), c.req.query('prefix')), {
            op: 'files.read',
        }),
    );
    app.get(
        '/data/files/raw',
        handle(
            async (c) => {
                const { file, data } = await space.getFile(actorOf(c), c.req.query('path') ?? '');
                return new Response(new Uint8Array(data), {
                    headers: {
                        // Downloads only: never rendered on the app's origin.
                        'Content-Type': 'application/octet-stream',
                        'Content-Disposition': attachment(
                            file.path
                                .split('/')
                                .pop()!
                                .replace(/\.[^.]*$/, ''),
                            file.path.split('.').pop() ?? 'bin',
                        ),
                        'X-Media-Type': file.mediaType.replace(/[^\x20-\x7e]/g, ''),
                        'Cache-Control': 'no-store',
                    },
                });
            },
            { op: 'files.read' },
        ),
    );
    app.put(
        '/data/files',
        // Read per request: an admin may change the limit in Settings.
        (c, next) =>
            bodyLimit({
                maxSize: Math.ceil(space.limits.fileMaxBytes / 3) * 4 + 64 * 1024,
                onError: (c) => c.json({ error: 'The file is too large.', code: 'dataspace.file_too_large' }, 413),
            })(c, next),
        handle(
            async (c) => {
                const input = await body(c, fileBody);
                return space.putFile(
                    actorOf(c),
                    input.path,
                    Buffer.from(input.content, input.encoding),
                    input.mediaType ?? 'application/octet-stream',
                );
            },
            { op: 'files.write' },
        ),
    );
    app.delete(
        '/data/files',
        handle(
            async (c) => {
                const actor = actorOf(c);
                const path = c.req.query('path') ?? '';
                if (actor.kind === 'token') {
                    await space.deleteFileAs(actor, path);
                } else {
                    await space.deleteFile(actor.userId, path);
                }
                return { ok: true };
            },
            // The approval is for this exact path: the value deleted.
            { op: 'files.delete', params: (c) => ({ path: c.req.query('path') }) },
        ),
    );
    app.get(
        '/data/grants',
        userOnly,
        handle((c) => space.grants(c.get('user').id)),
    );
    app.put(
        '/data/grants',
        userOnly,
        handle(async (c) => space.setGrant(c.get('user').id, await body(c, grantBody))),
    );
    app.delete(
        '/data/grants/:id',
        userOnly,
        handle(async (c) => {
            await space.revokeGrant(c.get('user').id, param(c, 'id'));
            return { ok: true };
        }),
    );
    app.get(
        '/data/audit',
        userOnly,
        handle((c) =>
            space.auditFor(c.get('user').id, {
                datasetId: c.req.query('dataset') || undefined,
                limit: Number(c.req.query('limit') ?? 200) || 200,
            }),
        ),
    );
    // Admins' data API tokens: listed, made (the value shown once) and
    // revoked in Settings, with a session only.
    const tokensPath = DATA_API_TOKENS_PATH.replace(/^\/api/, '');
    app.get(
        tokensPath,
        userOnly,
        handle((c) => space.apiTokens.list(c.get('user').id)),
    );
    app.post(
        tokensPath,
        userOnly,
        handle(async (c) =>
            c.json(space.apiTokens.create(c.get('user').id, await body(c, dataApiTokenCreateBody)), 201),
        ),
    );
    app.delete(
        `${tokensPath}/:tokenId`,
        userOnly,
        handle((c) => space.apiTokens.revoke(c.get('user').id, param(c, 'tokenId'))),
    );
    // Admins' intake tokens: the same, in Settings, with a session only.
    const intakePath = INTAKE_TOKENS_PATH.replace(/^\/api/, '');
    app.get(
        intakePath,
        userOnly,
        handle((c) => space.intakeTokens.list(c.get('user').id)),
    );
    app.post(
        intakePath,
        userOnly,
        handle(async (c) =>
            c.json(space.intakeTokens.create(c.get('user').id, await body(c, intakeTokenCreateBody)), 201),
        ),
    );
    app.delete(
        `${intakePath}/:tokenId`,
        userOnly,
        handle((c) => space.intakeTokens.revoke(c.get('user').id, param(c, 'tokenId'))),
    );
    // A job that runs until done keeps its items and checkpoint here (CB-122).
    app.route('/data/job', jobRoutes());
    return app;
}

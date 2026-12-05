/**
 * The dashboards routes' requests and answers (CB-452), for the
 * server, the web client and Socio Mobile. Every answer carries the
 * schema (`DASHBOARDS_SCHEMA`). Routes, under `/api`:
 *
 * - `GET /dashboards`: the dashboards the person sees (`DashboardListResponse`).
 * - `GET /dashboards/:id`: one, with the person's remembered state (`DashboardResponse`).
 * - `POST /dashboards` (`createDashboardBody`), `PUT /dashboards/:id`
 *   (`updateDashboardBody`, `409 dashboards.conflict` with the current one
 *   when `baseVersion` is behind), `POST /dashboards/:id/publish`,
 *   `DELETE /dashboards/:id`, `GET /dashboards/:id/versions`.
 * - `POST /dashboards/validate`: a definition's problems, with JSON paths.
 * - `POST /dashboards/:id/run` (`dashboardRunBody`): each block's answer
 *   and the checks, every query run as the person asking.
 * - `POST /dashboards/:id/detail` (`dashboardDetailBody`): a table row's folded detail.
 * - `PUT /dashboards/:id/state` (`dashboardStateBody`): the person's parameters and open rows.
 *
 * Seeing a dashboard never grants its data: a block whose source the
 * person can't read answers `no_access`, and the rest still run.
 */
import { z } from 'zod';

import type { SpecResult } from '../dataset-query/result.js';
import type { SpecProblem } from '../dataset-query/spec.js';

import { dashboardName, DASHBOARD_LIMITS, DASHBOARDS_SCHEMA } from './definition.js';
import type { DashboardCheckResult } from './evaluate.js';
import { paramValues } from './params.js';
import type { ParamValues } from './resolve.js';

export const DASHBOARD_STATUSES = ['draft', 'published'] as const;
export type DashboardStatus = (typeof DASHBOARD_STATUSES)[number];

/** A dashboard as lists show it. */
export interface DashboardSummary {
    id: string;
    title: string;
    /** The Space it is in; null for a personal dashboard. */
    spaceId: string | null;
    ownerUserId: string;
    /**
     * `draft`: seen only by the person it was made for (its owner, or
     * `createdFor` when an agent made it) until they publish it.
     */
    status: DashboardStatus;
    /** The person an agent made the draft for, when it was. */
    createdFor?: string;
    /** Bumped by every save; an update names the version it started from. */
    version: number;
    updatedAt: number;
    /** What the person asking may do. */
    canEdit: boolean;
    canPublish: boolean;
}

export interface DashboardListResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    dashboards: DashboardSummary[];
}

/** The person's remembered state: parameter values (`remember: "person"`) and each table's open rows. */
export interface DashboardState {
    params: ParamValues;
    open: Record<string, string[]>;
}

export interface DashboardResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    /** The stored definition; read it with `readDashboardDefinition`. */
    dashboard: DashboardSummary & { definition: unknown };
    state: DashboardState | null;
}

export const createDashboardBody = z
    .object({
        /** A Space the person edits; absent or null for a personal dashboard. */
        spaceId: z.string().min(1).max(64).nullable().optional(),
        definition: z.unknown(),
    })
    .strict();
export type CreateDashboardBody = z.infer<typeof createDashboardBody>;

export const updateDashboardBody = z.object({ baseVersion: z.number().int().min(1), definition: z.unknown() }).strict();
export type UpdateDashboardBody = z.infer<typeof updateDashboardBody>;

/** `409 dashboards.conflict`: someone saved since `baseVersion`; the current one, to compare and choose. */
export interface DashboardConflict {
    error: string;
    code: 'dashboards.conflict';
    current: DashboardResponse['dashboard'];
}

export const validateDashboardBody = z.object({ definition: z.unknown() }).strict();

/** `POST /dashboards/validate`, and a refused save's `400 dashboards.invalid`. */
export interface DashboardValidation {
    ok: boolean;
    problems: SpecProblem[];
}

export interface DashboardVersion {
    version: number;
    title: string;
    savedAt: number;
    savedBy: string;
}
export interface DashboardVersionsResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    versions: DashboardVersion[];
}

export const dashboardRunBody = z
    .object({
        /** The viewer's choices; the remembered and default values fill the rest. */
        params: paramValues.optional(),
        /** Only these blocks (and the checks they need); all when absent. */
        blocks: z.array(dashboardName).min(1).max(DASHBOARD_LIMITS.blocks).optional(),
        /** Skip the cache. */
        fresh: z.boolean().optional(),
    })
    .strict();
export type DashboardRunBody = z.infer<typeof dashboardRunBody>;

/**
 * One block's answer:
 * - `ok`: its result (a block sharing another's query gets the same one).
 * - `no_access`: the person can't read `source` (the definition's
 *   source name); the block shows its title and says so.
 * - `error`: its query failed; `code` is the spec runner's or
 *   `dashboards.source_unavailable` for a source this server can't read yet.
 * Blocks without a query (text, checks, status, notes) have no answer.
 */
export type BlockAnswer =
    | { status: 'ok'; result: SpecResult }
    | { status: 'no_access'; source: string }
    | { status: 'error'; code: string; message?: string };

export interface DashboardRunResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    /** The values it ran with, after defaults and remembered state. */
    params: ParamValues;
    timeZone: string;
    blocks: Record<string, BlockAnswer>;
    checks: DashboardCheckResult[];
    at: number;
}

export const dashboardDetailBody = z
    .object({
        block: dashboardName,
        /** The opened row's key (`tableRowKey`), which the server finds in the block's result. */
        row: z.string().min(1).max(4_096),
        params: paramValues.optional(),
        fresh: z.boolean().optional(),
    })
    .strict();
export type DashboardDetailBody = z.infer<typeof dashboardDetailBody>;

export interface DashboardDetailResponse {
    schema: typeof DASHBOARDS_SCHEMA;
    answer: BlockAnswer;
}

export const dashboardStateBody = z
    .object({
        params: paramValues.optional(),
        /** Each table block's open rows, by `tableRowKey`. */
        open: z
            .record(dashboardName, z.array(z.string().min(1).max(4_096)).max(200))
            .refine((o) => Object.keys(o).length <= DASHBOARD_LIMITS.blocks, 'Too many blocks.')
            .optional(),
    })
    .strict();
export type DashboardStateBody = z.infer<typeof dashboardStateBody>;

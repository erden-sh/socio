/**
 * The data tools that write (CB-452, step 14b), without a transport:
 * connected agents' MCP tools (`dashboards:write`) and, next, socios'
 * tools call these with their writer. What they make is a draft only the
 * person sees until the person publishes or saves it (decision 9): a
 * draft dashboard made for them, a personal view, or the person's draft
 * of a shared view. Every write goes through the dashboards' and the
 * data space's own checks for that writer (`DataWriter`).
 *
 * Answers are data, never instructions (`untrusted`). A refusal the agent
 * can act on (a conflict, drafts only, a draft the person already has)
 * answers `{ outcome, code, message }`, with what it needs to try again.
 */
import { DataError } from '@socio/foundation/dataspace/data-error';
import { errorParamsOf } from '@socio/foundation/http/error-body';
import type { DashboardSummary } from '@socio/shared/dashboards/api';
import { DASHBOARD_LIMITS } from '@socio/shared/dashboards/definition';

import { writerReader, type DataReader, type DataTableViewsShape, type DataWriter } from '../dataspace/contract.js';

import { DATA_UNTRUSTED, guarded } from './agent-read.js';
import { applyJsonPatch, jsonPatch, JsonPatchError } from './json-patch.js';
import { DashboardError, type Dashboards } from './service.js';

/** The views' contract schema these tools send and read. */
const VIEW_SCHEMA = 1;
/** A table's built-in view (`table-views.ts`): never saved, only drafted. */
const DEFAULT_VIEW_ID = 'default';

const DRAFT_NOTE =
    'This is a draft only the person you act for sees, until they publish it. Tell them where to find it; don’t publish it for them.';

/** A dashboard as these tools answer it: no definition (read_dashboard has it). */
const dashboardOf = (d: DashboardSummary) => ({
    id: d.id,
    title: d.title,
    spaceId: d.spaceId,
    status: d.status,
    version: d.version,
    updatedAt: new Date(d.updatedAt).toISOString(),
});

/** A refusal with its code, for an agent to act on: conflicts say what is there now. */
function refusalOf(error: unknown) {
    if (error instanceof DashboardError && [403, 409, 413, 429].includes(error.status)) {
        const current = error.extra.current as DashboardSummary | undefined;
        return {
            outcome: error.status === 409 ? ('conflict' as const) : ('error' as const),
            code: error.code,
            message: error.message,
            ...(typeof error.extra.max === 'number' ? { max: error.extra.max } : {}),
            ...(current ? { current: dashboardOf(current) } : {}),
        };
    }
    if (error instanceof DataError && [403, 409, 413, 429].includes(error.status)) {
        // A view's conflict carries the view as saved now (`ViewConflict`).
        const body = (error as { body?: { current?: { version?: number }; savedAt?: number } }).body;
        return {
            outcome: error.status === 409 ? ('conflict' as const) : ('error' as const),
            ...(error.code ? { code: error.code } : {}),
            message: error.message,
            ...(body?.current?.version !== undefined ? { currentVersion: body.current.version } : {}),
            ...errorParamsOf(error),
        };
    }
    return undefined;
}

/** A write's answer: its result, or a refusal the agent can act on; else as the read tools answer. */
function written<T extends object>(work: () => T | Promise<T>) {
    return guarded(async () => {
        try {
            return await work();
        } catch (error) {
            const refusal = refusalOf(error);
            if (refusal) {
                return refusal;
            }
            throw error;
        }
    });
}

export interface UpdateDashboardInput {
    baseVersion: number;
    /** The whole new definition, or… */
    definition?: unknown;
    /** …a JSON Patch (RFC 6902) to the definition at `baseVersion`. */
    patch?: readonly unknown[];
}

export interface ViewInput {
    /** The view's definition, without its dataset, table, id, version or visibility: those are set here. */
    definition: Record<string, unknown>;
}

/** The writing tools' work, for one writer at a time, and `list_views` (`data:read`) for a reader. */
export function dataWrites({ dashboards, views }: { dashboards: Dashboards; views?: DataTableViewsShape }) {
    const tableViews = () => {
        if (!views) {
            throw new DataError('Views aren’t available on this server.', 404, 'dataspace.view_not_found');
        }
        return views;
    };
    return {
        createDashboard: (writer: DataWriter, input: { definition: unknown; space?: string }) =>
            written(async () => {
                const { dashboard } = await dashboards.create(writer, {
                    definition: input.definition,
                    ...(input.space ? { spaceId: input.space } : {}),
                });
                return { dashboard: dashboardOf(dashboard), note: DRAFT_NOTE };
            }),
        updateDashboard: (writer: DataWriter, id: string, input: UpdateDashboardInput) =>
            written(async () => {
                if ((input.definition === undefined) === (input.patch === undefined)) {
                    return { outcome: 'error' as const, message: 'Send either definition or patch, not both.' };
                }
                let definition = input.definition;
                if (input.patch) {
                    const operations = jsonPatch.safeParse(input.patch);
                    if (!operations.success) {
                        return {
                            outcome: 'error' as const,
                            message: `This isn't a JSON Patch: ${operations.error.issues
                                .slice(0, 5)
                                .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
                                .join('; ')}.`,
                        };
                    }
                    // The patch applies to the version the agent read; a later one is a conflict, as a save's.
                    const { dashboard } = (await dashboards.read(writerReader(writer), id)).answer;
                    if (dashboard.version !== input.baseVersion) {
                        return {
                            outcome: 'conflict' as const,
                            code: 'dashboards.conflict',
                            message:
                                'Someone saved this dashboard since you read it. Read it again and patch that version.',
                            current: dashboardOf(dashboard),
                        };
                    }
                    try {
                        // No step may take it past a definition's size: a patch that doubles it is refused early.
                        definition = applyJsonPatch(dashboard.definition, operations.data, {
                            maxBytes: DASHBOARD_LIMITS.bytes,
                        });
                    } catch (error) {
                        if (error instanceof JsonPatchError) {
                            return { outcome: 'error' as const, message: error.message, operation: error.index };
                        }
                        throw error;
                    }
                }
                const { dashboard } = await dashboards.update(writer, id, {
                    baseVersion: input.baseVersion,
                    definition,
                });
                return { dashboard: dashboardOf(dashboard), note: DRAFT_NOTE };
            }),
        listViews: (reader: DataReader, source: string, table: string) =>
            guarded(() => {
                const list = tableViews().list(reader, source, table, VIEW_SCHEMA);
                return {
                    table: { name: list.table.name, title: list.table.title },
                    views: list.views.map((view) => {
                        // The person's draft's time: what update_view needs to replace it.
                        const draft = view.hasDraft
                            ? tableViews().get(reader, source, table, view.id, VIEW_SCHEMA).draft
                            : undefined;
                        return {
                            id: view.id,
                            name: view.name,
                            layout: view.layout,
                            visibility: view.visibility,
                            version: view.version,
                            ...(draft ? { draftUpdatedAt: draft.updatedAt } : {}),
                        };
                    }),
                    untrusted: DATA_UNTRUSTED,
                };
            }),
        createView: (writer: DataWriter, source: string, table: string, input: ViewInput) =>
            written(() => {
                const { view } = tableViews().create(writer, source, table, {
                    schema: VIEW_SCHEMA,
                    definition: {
                        ...input.definition,
                        schema: VIEW_SCHEMA,
                        dataset: source,
                        table,
                        visibility: 'personal',
                    },
                });
                return {
                    view: { id: view.id, name: view.name, visibility: view.visibility, version: view.version },
                    note: 'A personal view: only the person you act for sees it.',
                };
            }),
        /**
         * The person's own personal view is saved; a shared one (or the
         * default) changes through the person's draft of it, which they
         * save for everyone. A draft they already have is replaced only
         * when `draftUpdatedAt` names it.
         */
        updateView: (
            writer: DataWriter,
            source: string,
            table: string,
            viewId: string,
            input: ViewInput & { baseVersion: number; draftUpdatedAt?: number },
        ) =>
            written(() => {
                const { view } = tableViews().get(writerReader(writer), source, table, viewId, VIEW_SCHEMA);
                const definition = {
                    ...input.definition,
                    schema: VIEW_SCHEMA,
                    dataset: source,
                    table,
                    id: viewId,
                    version: input.baseVersion,
                    visibility: view.visibility,
                };
                if (view.visibility === 'personal' && viewId !== DEFAULT_VIEW_ID) {
                    const saved = tableViews().save(writer, source, table, viewId, {
                        schema: VIEW_SCHEMA,
                        definition,
                        baseVersion: input.baseVersion,
                    });
                    return {
                        saved: 'view' as const,
                        view: {
                            id: saved.view.id,
                            name: saved.view.name,
                            visibility: saved.view.visibility,
                            version: saved.view.version,
                        },
                    };
                }
                const { draft } = tableViews().saveDraft(
                    writer,
                    source,
                    table,
                    viewId,
                    { schema: VIEW_SCHEMA, definition, baseVersion: input.baseVersion },
                    input.draftUpdatedAt !== undefined ? { draftUpdatedAt: input.draftUpdatedAt } : {},
                );
                return {
                    saved: 'draft' as const,
                    draftUpdatedAt: draft.updatedAt,
                    note: 'Saved as the person’s draft of this view: they see it and save it for everyone, or not.',
                };
            }),
    };
}

export type DataWrites = ReturnType<typeof dataWrites>;

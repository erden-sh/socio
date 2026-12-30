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
import { DASHBOARD_AGENT_CODES, type DashboardResponse } from '@socio/shared/dashboards/api';
import { SENT_DEFINITION_BYTES } from '@socio/shared/dashboards/definition';

import { writerReader, type DataReader, type DataTableViewsShape, type DataWriter } from '../dataspace/contract.js';

import { DATA_UNTRUSTED, dashboardOf, draftMetricsNote, guarded, refusal } from './agent-read.js';
import { applyJsonPatch, jsonPatch, JsonPatchError } from './json-patch.js';
import type { Dashboards } from './service.js';

/** The views' contract schema these tools send and read. */
const VIEW_SCHEMA = 1;
/** A table's built-in view (`table-views.ts`): never saved, only drafted. */
const DEFAULT_VIEW_ID = 'default';

const DRAFT_NOTE =
    'This is a draft only the person you act for sees, until they publish it. Tell them where to find it; don’t publish it for them.';

/** A write's answer: its result, or a refusal the agent can act on; else as the read tools answer. */
function written<const T extends object>(work: () => T | Promise<T>) {
    return guarded(work);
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
    /** A dashboard as it was just saved, and which of its metrics are drafts too. */
    const saved = async (writer: DataWriter, dashboard: DashboardResponse['dashboard']) => {
        const drafts = await dashboards.draftMetrics(writerReader(writer), dashboard);
        return {
            dashboard: dashboardOf(dashboard),
            ...(drafts.length ? { draftMetrics: drafts } : {}),
            note: drafts.length ? `${DRAFT_NOTE} ${draftMetricsNote(drafts)}` : DRAFT_NOTE,
        };
    };
    return {
        createDashboard: (writer: DataWriter, input: { definition: unknown; space?: string }) =>
            written(async () => {
                const { dashboard } = await dashboards.create(writer, {
                    definition: input.definition,
                    ...(input.space ? { spaceId: input.space } : {}),
                });
                return saved(writer, dashboard);
            }),
        updateDashboard: (writer: DataWriter, id: string, input: UpdateDashboardInput) =>
            written(async () => {
                if ((input.definition === undefined) === (input.patch === undefined)) {
                    return refusal(
                        DASHBOARD_AGENT_CODES.invalidArguments,
                        'Send either definition or patch, not both.',
                    );
                }
                let definition = input.definition;
                if (input.patch) {
                    const operations = jsonPatch.safeParse(input.patch);
                    if (!operations.success) {
                        return refusal(
                            DASHBOARD_AGENT_CODES.invalidPatch,
                            `This isn't a JSON Patch: ${operations.error.issues
                                .slice(0, 5)
                                .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
                                .join('; ')}.`,
                        );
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
                        // No step may take it past the size of a definition a save takes: a patch that doubles it is refused early.
                        definition = applyJsonPatch(dashboard.definition, operations.data, {
                            maxBytes: SENT_DEFINITION_BYTES,
                        });
                    } catch (error) {
                        if (error instanceof JsonPatchError) {
                            return refusal(DASHBOARD_AGENT_CODES.patchFailed, error.message, {
                                operation: error.index,
                            });
                        }
                        throw error;
                    }
                }
                const { dashboard } = await dashboards.update(writer, id, {
                    baseVersion: input.baseVersion,
                    definition,
                });
                return saved(writer, dashboard);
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

/**
 * A plugin page's read of workspace data (CB-452, build step 15): the
 * body of `POST /api/dashboards/plugins/:id/query`, which the host sends for
 * the page on the person's own session. Read-only, inline definitions
 * only: a query spec, a whole dashboard, or one table row's detail. Each
 * runs as the person, on what both the person reads and the plugin
 * reaches (a binding its installed manifest declares, or a dataset the
 * person shared with it); anything else answers the same 404 as a
 * dataset that doesn't exist.
 */
import { z } from 'zod';

import { dashboardDetailBody, dashboardRunBody } from '../dashboards/api.js';
import { specRunBody } from '../dataset-query/result.js';

/** The route a plugin page's query goes to, under `/api`, for an installed plugin's id. */
export const pluginQueryPath = (pluginId: string) => `/dashboards/plugins/${encodeURIComponent(pluginId)}/query`;

export const pluginQueryBody = z.discriminatedUnion('kind', [
    specRunBody.extend({ kind: z.literal('spec') }).strict(),
    dashboardRunBody.extend({ kind: z.literal('dashboard'), definition: z.unknown() }).strict(),
    dashboardDetailBody.extend({ kind: z.literal('detail'), definition: z.unknown() }).strict(),
]);
export type PluginQueryBody = z.infer<typeof pluginQueryBody>;

/**
 * The codes only this route answers, besides the data space's and the
 * dashboards' own (`dataspace.dataset_not_found`, `dataspace.spec_problems`,
 * `DASHBOARD_ROUTE_CODES`). A plugin's page shows them; the host never
 * words them on its own screens.
 */
export const PLUGIN_QUERY_CODES = {
    /** 404: no such plugin, or one the person may not use now (disabled, outside its audience). */
    unavailable: 'plugins.query_unavailable',
    /** 403: the plugin's manifest doesn't ask for `bridge.query`. */
    notDeclared: 'plugins.query_not_declared',
    /** 403: a data token, a service key or a plugin's own service: only the person's session asks. */
    sessionOnly: 'plugins.query_session_only',
} as const;
export type PluginQueryCode = (typeof PLUGIN_QUERY_CODES)[keyof typeof PLUGIN_QUERY_CODES];

/** A dataset's sharing with plugins' pages, for the person asking (`GET /api/data/datasets/:id/plugins`, step 15b). */
export const datasetPluginsPath = (datasetId: string, pluginId?: string) =>
    `/data/datasets/${encodeURIComponent(datasetId)}/plugins${pluginId ? `/${encodeURIComponent(pluginId)}` : ''}`;

/** A plugin whose pages read workspace data and that the person may use now. */
export interface ShareablePlugin {
    id: string;
    name: string;
}

/** The person's own grant of the dataset to a plugin's pages, read-only. */
export interface DatasetPluginGrant {
    id: string;
    pluginId: string;
    /** The plugin's name, or its id once it is gone. */
    name: string;
    createdAt: number;
    /** False while the plugin is disabled or the person may not use it: its pages read nothing meanwhile. */
    available: boolean;
}

export interface DatasetPluginSharing {
    /** Plugins it may be shared with: they ask to read workspace data, and the person may use them. */
    plugins: ShareablePlugin[];
    /** The person's own grants of this dataset, oldest first. Nobody else's are shown. */
    grants: DatasetPluginGrant[];
}

/**
 * The datasets a person may share with a plugin's pages now (step 15f,
 * `GET /api/data/plugins/:pluginId/shareable-datasets`), for the picker a
 * page's `request-dataset` opens: exactly those where `PUT
 * …/datasets/:id/plugins/:pluginId` would share.
 */
export const pluginShareableDatasetsPath = (pluginId: string) =>
    `/data/plugins/${encodeURIComponent(pluginId)}/shareable-datasets`;

/** One dataset the person may share with the plugin. */
export interface ShareableDataset {
    id: string;
    name: string;
}

export interface PluginShareableDatasets {
    /** The datasets the person reads, in the order their dataset list shows them. */
    datasets: ShareableDataset[];
}

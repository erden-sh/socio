import type { SqliteData } from '@socio/data/open';

import type { DataSpaceRepositories } from '../../domain/repositories.js';

import { SqliteDataApiTokens } from './api-tokens.js';
import { SqliteDataAudit } from './audit.js';
import { SqliteDatasetFiles } from './dataset-files.js';
import { SqliteDatasets } from './datasets.js';
import { SqliteFieldSettings } from './field-settings.js';
import { SqliteFiles } from './files.js';
import { SqliteGrants } from './grants.js';
import { SqliteIntakeTokens } from './intake-tokens.js';
import { SqlitePluginBindings } from './plugin-bindings.js';
import { SqlitePluginBudgets } from './plugin-budgets.js';
import { SqlitePluginGrants } from './plugin-grants.js';
import { SqliteViews } from './views.js';

/**
 * The data space's repositories on a migrated connection (CB-110): every
 * write `DataSpace` makes to its datasets, grants, files, audit, plugin
 * bindings, people's grants to plugins, plugin budgets, field settings, data API tokens, intake tokens,
 * dataset views and datasets' attachment namespaces.
 */
export function sqliteDataSpaceRepositories(data: SqliteData): DataSpaceRepositories {
    return {
        datasets: new SqliteDatasets(data),
        grants: new SqliteGrants(data),
        files: new SqliteFiles(data),
        audit: new SqliteDataAudit(data),
        bindings: new SqlitePluginBindings(data),
        pluginGrants: new SqlitePluginGrants(data),
        budgets: new SqlitePluginBudgets(data),
        fields: new SqliteFieldSettings(data),
        apiTokens: new SqliteDataApiTokens(data),
        intakeTokens: new SqliteIntakeTokens(data),
        views: new SqliteViews(data),
        datasetFiles: new SqliteDatasetFiles(data),
    };
}

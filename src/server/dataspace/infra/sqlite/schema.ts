import { primaryKey, sqliteTable } from 'drizzle-orm/sqlite-core';

import { bytes, enumText, id, int, json, ms, str } from '@socio/data/columns.sqlite';
import type { StorageDriver } from '@socio/data/object-store';
import type { GrantAccess } from '@socio/shared/data-types';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';
import type { FieldSettingsValues } from '@socio/shared/dataset-views/field-settings';

/**
 * The data space tables on the new data layer (CB-110), as
 * `dataspace/migrations.ts` makes them: the typed mirror the repositories
 * query. The migrations stay the source of truth;
 * tests/dataspace-repositories.test.ts holds these to them. Defaults (an
 * empty description, zero sizes, `local` storage, the `legacy` seal key)
 * are the migrations'; the repositories write every column.
 */

export const dataDatasets = sqliteTable('data_datasets', {
    id: id().primaryKey(),
    ownerUserId: str().notNull(),
    name: str().notNull(),
    description: str().notNull(),
    createdByDotId: str(),
    scratchForDotId: str(),
    dotDeletedAt: ms(),
    sharedSpaceId: str(),
    retentionDays: int(),
    sizeBytes: int().notNull(),
    tableCount: int().notNull(),
    createdAt: ms().notNull(),
    updatedAt: ms().notNull(),
    deletedAt: ms(),
    deletedBy: str(),
    deletedWith: str(),
    historyBytes: int().notNull(),
    historyDays: int(),
    compactRequestedAt: ms(),
    analyticalBytes: int().notNull(),
    spaceParentId: str(),
    spacePosition: str(),
    spaceAddedAt: ms(),
});

export const dataGrants = sqliteTable('data_grants', {
    id: id().primaryKey(),
    ownerUserId: str().notNull(),
    dotId: str().notNull(),
    datasetId: str(),
    folder: str(),
    access: enumText(['read', 'write']).$type<GrantAccess>().notNull(),
    createdBy: str().notNull(),
    createdAt: ms().notNull(),
});

export const dataFiles = sqliteTable('data_files', {
    id: id().primaryKey(),
    ownerUserId: str().notNull(),
    path: str().notNull(),
    size: int().notNull(),
    storedSize: int().notNull(),
    mediaType: str().notNull(),
    createdByDotId: str(),
    createdAt: ms().notNull(),
    updatedAt: ms().notNull(),
    storage: str().$type<StorageDriver>().notNull(),
    name: str(),
    deletedAt: ms(),
    deletedBy: str(),
    deletedWith: str(),
    sealKey: str().notNull(),
});

export const dataAudit = sqliteTable('data_audit', {
    id: id().primaryKey(),
    ownerUserId: str().notNull(),
    actorKind: str().notNull(),
    actorId: str(),
    dotId: str(),
    datasetId: str(),
    target: str(),
    action: str().notNull(),
    outcome: str().notNull(),
    detail: str(),
    createdAt: ms().notNull(),
    area: str(),
    threadId: str(),
    byUserId: str(),
});

export const dataDatasetDays = sqliteTable(
    'data_dataset_days',
    {
        datasetId: id().notNull(),
        day: int().notNull(),
        sizeBytes: int().notNull(),
        historyBytes: int().notNull(),
        tableCount: int().notNull(),
        measuredAt: ms().notNull(),
    },
    (table) => [primaryKey({ columns: [table.datasetId, table.day] })],
);

/** Plugin needs bound to workspace datasets (CB-451); a binding ends, never goes. */
export const dataPluginBindings = sqliteTable('data_plugin_bindings', {
    id: id().primaryKey(),
    pluginId: str().notNull(),
    need: str().notNull(),
    datasetId: str().notNull(),
    access: enumText(['read', 'write']).$type<GrantAccess>().notNull(),
    boundBy: str().notNull(),
    boundAt: ms().notNull(),
    unboundAt: ms(),
});

/** Datasets a person shared with a plugin's pages, read-only (CB-452, step 15); revoked, never deleted. */
export const dataPluginGrants = sqliteTable('data_plugin_grants', {
    id: id().primaryKey(),
    userId: str().notNull(),
    pluginId: str().notNull(),
    datasetId: str().notNull(),
    createdAt: ms().notNull(),
    revokedAt: ms(),
    revokedBy: str(),
});

/** Admins' data API tokens: by hash only, revoked ones kept. */
export const dataApiTokens = sqliteTable('data_api_tokens', {
    id: id().primaryKey(),
    name: str().notNull(),
    hint: str().notNull(),
    hash: str().notNull(),
    scopes: json<string[]>().notNull(),
    statementsPerMinute: int().notNull(),
    createdBy: str().notNull(),
    createdAt: ms().notNull(),
    expiresAt: ms().notNull(),
    lastUsedAt: ms(),
    uses: int().notNull(),
    revokedAt: ms(),
    revokedBy: str(),
});

/** An admin's intake token: insert-only, one table of one company dataset. */
export const dataIntakeTokens = sqliteTable('data_intake_tokens', {
    id: id().primaryKey(),
    name: str().notNull(),
    hint: str().notNull(),
    hash: str().notNull(),
    datasetId: str().notNull(),
    tableName: str().notNull(),
    rowsPerMinute: int().notNull(),
    card: json<{ titleTemplate: string; labels?: string[] }>(),
    createdBy: str().notNull(),
    createdAt: ms().notNull(),
    expiresAt: ms(),
    lastUsedAt: ms(),
    uses: int().notNull(),
    rowsAdded: int().notNull(),
    revokedAt: ms(),
    revokedBy: str(),
});

/** A board card a new intake row files: an outbox row, retried a few times. */
export const dataIntakeCards = sqliteTable('data_intake_cards', {
    id: id().primaryKey(),
    datasetId: str().notNull(),
    tokenId: str().notNull(),
    createdBy: str().notNull(),
    title: str().notNull(),
    body: str().notNull(),
    labels: json<string[]>().notNull(),
    attempts: int().notNull(),
    nextAt: ms().notNull(),
    claimedAt: ms(),
    filedIssueId: str(),
    doneAt: ms(),
    failedAt: ms(),
    lastError: str(),
    createdAt: ms().notNull(),
    tableName: str(),
    rowKey: str(),
});

/** An image an intake token adds to a row's card: kept until the card is filed and it is on the board. */
export const dataIntakeAttachments = sqliteTable('data_intake_attachments', {
    id: id().primaryKey(),
    tokenId: str().notNull(),
    datasetId: str().notNull(),
    tableName: str().notNull(),
    rowKey: str().notNull(),
    cardId: str().notNull(),
    sha256: str().notNull(),
    name: str().notNull(),
    mediaType: str().notNull(),
    size: int().notNull(),
    data: bytes(),
    answer: enumText(['attached', 'pending']),
    createdBy: str().notNull(),
    createdAt: ms().notNull(),
    attempts: int().notNull(),
    nextAt: ms().notNull(),
    claimedAt: ms(),
    issueAttachmentId: str(),
    attachedAt: ms(),
    failedAt: ms(),
    lastError: str(),
});

/** An admin's data operation budget for one plugin's token (CB-473). */
export const dataPluginBudgets = sqliteTable('data_plugin_budgets', {
    pluginId: str().primaryKey(),
    statementsPerMinute: int().notNull(),
    setBy: str().notNull(),
    setAt: ms().notNull(),
});

/**
 * Columns' field settings (CB-451): kind, label and kind-specific
 * settings per dataset table and column, versioned for saves.
 */
export const dataFieldSettings = sqliteTable(
    'data_field_settings',
    {
        datasetId: id().notNull(),
        tableName: str().notNull(),
        columnName: str().notNull(),
        kind: str().notNull(),
        label: str(),
        settings: json<FieldSettingsValues>().notNull(),
        version: int().notNull(),
        declaredBy: str(),
        updatedBy: str().notNull(),
        updatedAt: ms().notNull(),
    },
    (table) => [primaryKey({ columns: [table.datasetId, table.tableName, table.columnName] })],
);

/** Saved dataset views (CB-451): a table's shared and personal views, saved by version. */
export const dataViews = sqliteTable('data_views', {
    id: id().primaryKey(),
    datasetId: id().notNull(),
    tableName: str().notNull(),
    ownerUserId: str().notNull(),
    visibility: enumText(['personal', 'dataset']).notNull(),
    definition: json<ViewDefinition>().notNull(),
    version: int().notNull(),
    updatedBy: str().notNull(),
    createdAt: ms().notNull(),
    updatedAt: ms().notNull(),
    deletedAt: ms(),
    deletedBy: str(),
    deletedWith: str(),
    createdVia: str(),
});

/** A person's draft of a view (CB-451), `default` included. */
export const dataViewDrafts = sqliteTable(
    'data_view_drafts',
    {
        datasetId: id().notNull(),
        tableName: str().notNull(),
        viewId: str().notNull(),
        userId: str().notNull(),
        definition: json<ViewDefinition>().notNull(),
        baseVersion: int().notNull(),
        updatedAt: ms().notNull(),
        via: str(),
    },
    (table) => [primaryKey({ columns: [table.datasetId, table.tableName, table.viewId, table.userId] })],
);

/** The view each person last opened per table (CB-451). */
export const dataViewRecent = sqliteTable(
    'data_view_recent',
    {
        userId: str().notNull(),
        datasetId: id().notNull(),
        tableName: str().notNull(),
        viewId: str().notNull(),
        usedAt: ms().notNull(),
    },
    (table) => [primaryKey({ columns: [table.userId, table.datasetId, table.tableName] })],
);

/** Tables on their way into a new dataset, which their old one still has to give up (analytics-90). */
export const dataTableMoves = sqliteTable('data_table_moves', {
    datasetId: id().primaryKey(),
    sourceId: id().notNull(),
    tables: str().notNull(),
    mark: str(),
    createdAt: ms().notNull(),
});

/** The views a plugin's manifest declared and Socio created, once each (CB-451 follow-up). */
export const dataPluginViews = sqliteTable(
    'data_plugin_views',
    {
        pluginId: str().notNull(),
        datasetId: id().notNull(),
        tableName: str().notNull(),
        viewKey: str().notNull(),
        viewId: str().notNull(),
        createdAt: ms().notNull(),
    },
    (table) => [primaryKey({ columns: [table.pluginId, table.datasetId, table.tableName, table.viewKey] })],
);

/** A dataset's attachment namespace (CB-451): the files uploaded to it. */
export const dataDatasetFiles = sqliteTable(
    'data_dataset_files',
    {
        datasetId: id().notNull(),
        fileId: id().notNull(),
        addedBy: str().notNull(),
        addedAt: ms().notNull(),
    },
    (table) => [primaryKey({ columns: [table.datasetId, table.fileId] })],
);

/** Every table the data space's migrations make, for the drift test. */
export const dataTables = [
    dataDatasets,
    dataGrants,
    dataFiles,
    dataAudit,
    dataDatasetDays,
    dataPluginBindings,
    dataPluginGrants,
    dataPluginBudgets,
    dataFieldSettings,
    dataApiTokens,
    dataIntakeTokens,
    dataIntakeCards,
    dataIntakeAttachments,
    dataViews,
    dataViewDrafts,
    dataViewRecent,
    dataDatasetFiles,
    dataTableMoves,
    dataPluginViews,
] as const;

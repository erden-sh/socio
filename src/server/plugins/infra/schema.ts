import { sqliteTable } from 'drizzle-orm/sqlite-core';

import { enumText, flag, id, int, json, ms, str } from '@socio/data/columns.sqlite';
import type { PluginManifest } from '@socio/shared/plugins/plugins';

/** The typed mirror of `plugins/migrations.ts`. */
export const pluginInstalls = sqliteTable('plugin_installs', {
    id: id().primaryKey(),
    version: str().notNull(),
    enabled: flag().notNull(),
    display: enumText(['tab', 'embed']).notNull(),
    config: json<Record<string, string>>().notNull(),
    permissions: json<string[]>().notNull(),
    manifest: json<PluginManifest>().notNull(),
    replicas: int().notNull(),
    audience: enumText(['admins', 'members']).notNull().default('admins'),
    installedAt: ms().notNull(),
    updatedAt: ms().notNull(),
});

/** socio-62: a plugin set to install addition-free catalog updates on its own (a row is on). */
export const pluginUpdatePolicies = sqliteTable('plugin_update_policies', {
    pluginId: str().primaryKey(),
    setBy: str().notNull(),
    setAt: ms().notNull(),
});

/** socio-173: Install updates automatically, turned off by a second automatic rollback within 7 days (a row is stopped). */
export const pluginAutoUpdateStops = sqliteTable('plugin_auto_update_stops', {
    pluginId: str().primaryKey(),
    stoppedAt: ms().notNull(),
    reason: str().notNull(),
});

export const pluginCodes = sqliteTable('plugin_codes', {
    hash: str().primaryKey(),
    pluginId: str().notNull(),
    userId: str().notNull(),
    next: str().notNull(),
    createdAt: ms().notNull(),
    expiresAt: ms().notNull(),
});

export const pluginSessions = sqliteTable('plugin_sessions', {
    hash: str().primaryKey(),
    pluginId: str().notNull(),
    userId: str().notNull(),
    createdAt: ms().notNull(),
    expiresAt: ms().notNull(),
    generation: int().notNull(),
});

/** Bumped when plugin sessions and launch codes for a person are ended. */
export const pluginAccessGeneration = sqliteTable('plugin_access_generation', {
    userId: str().primaryKey(),
    generation: int().notNull(),
});

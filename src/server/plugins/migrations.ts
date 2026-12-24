import { createHash } from 'node:crypto';

import type { SchemaSet } from '@socio/data/migrate';

/**
 * Workspace plugins. `plugin_installs` is one row per installed plugin on
 * this instance (empty everywhere until an admin installs one). Launch
 * codes and sessions live here, not in memory, so a second replica of Socio
 * — and any replica of the plugin — can redeem and recognize them.
 */
export const pluginsSchema: SchemaSet = {
    id: 'plugins',
    migrations: [
        {
            version: 1,
            name: 'plugin installs',
            up: `CREATE TABLE plugin_installs(id TEXT PRIMARY KEY, version TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, display TEXT NOT NULL CHECK(display IN ('tab','embed')), config TEXT NOT NULL DEFAULT '{}', permissions TEXT NOT NULL DEFAULT '[]', manifest TEXT NOT NULL, replicas INTEGER NOT NULL DEFAULT 1, installedAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
CREATE TABLE plugin_codes(hash TEXT PRIMARY KEY, pluginId TEXT NOT NULL, userId TEXT NOT NULL, next TEXT NOT NULL, createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL);
CREATE INDEX plugin_codes_plugin ON plugin_codes(pluginId);
CREATE TABLE plugin_sessions(hash TEXT PRIMARY KEY, pluginId TEXT NOT NULL, userId TEXT NOT NULL, createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL);
CREATE INDEX plugin_sessions_plugin ON plugin_sessions(pluginId);`,
        },
        {
            version: 2,
            name: 'plugin session generation',
            up: `ALTER TABLE plugin_sessions ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
CREATE TABLE plugin_access_generation(userId TEXT PRIMARY KEY, generation INTEGER NOT NULL);`,
        },
        {
            // CB-254. Who may use an installed plugin: admins (every install
            // before this one) or members too. Expand only: an older build
            // ignores the column and keeps treating the plugin as admin-only.
            version: 3,
            name: 'plugin audience',
            phase: 'expand',
            up: `ALTER TABLE plugin_installs ADD COLUMN audience TEXT NOT NULL DEFAULT 'admins' CHECK(audience IN ('admins','members'));`,
        },
        {
            // Each plugin's own identity token, hashed, by version (one
            // `current`; a `previous` one until `retireAt`, while the old
            // tasks drain; `retired` is never accepted). Rows are kept as the
            // record of what was issued. Expand only: an older build ignores
            // the table and keeps the shared service token.
            version: 4,
            name: 'plugin identity tokens',
            phase: 'expand',
            compatible:
                'Its unique indexes are on plugin_identities, a table it creates, which no older build uses (CB-108).',
            up: `CREATE TABLE plugin_identities(pluginId TEXT NOT NULL, version INTEGER NOT NULL, hash TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('current','previous','retired')), createdAt INTEGER NOT NULL, retireAt INTEGER, PRIMARY KEY(pluginId, version));
CREATE UNIQUE INDEX plugin_identities_hash ON plugin_identities(hash);
CREATE UNIQUE INDEX plugin_identities_current ON plugin_identities(pluginId) WHERE state='current';`,
        },
        {
            // CB-527: each installed plugin's release notes, read from its
            // manifest at install and update (at most 50 versions kept), the
            // version they were last read for, and the newest version each
            // person has seen of each plugin. Expand only: an older build
            // ignores the tables.
            version: 5,
            name: 'plugin release notes',
            phase: 'expand',
            up: `CREATE TABLE plugin_release_notes(pluginId TEXT NOT NULL, version TEXT NOT NULL, date TEXT NOT NULL, title TEXT, notes TEXT NOT NULL, recordedAt INTEGER NOT NULL, PRIMARY KEY(pluginId, version));
CREATE TABLE plugin_release_state(pluginId TEXT PRIMARY KEY, version TEXT NOT NULL, recordedAt INTEGER NOT NULL);
CREATE TABLE plugin_release_seen(userId TEXT NOT NULL, pluginId TEXT NOT NULL, version TEXT NOT NULL, seenAt INTEGER NOT NULL, PRIMARY KEY(userId, pluginId));
CREATE INDEX plugin_release_seen_plugin ON plugin_release_seen(pluginId);`,
        },
        {
            // socio-7: the catalogs admins add (after the pinned
            // PLUGIN_CATALOGS), in their order, with the name of the Socio
            // Secret holding a catalog's token (never the token), and who added
            // each one and when. Expand only: a new table, which an older build
            // ignores; it keeps offering PLUGIN_CATALOGS alone.
            version: 6,
            name: 'plugin catalogs',
            phase: 'expand',
            compatible:
                'Its unique index is on plugin_catalogs, a table it creates, which no older build uses (socio-7).',
            up: `CREATE TABLE plugin_catalogs(id TEXT PRIMARY KEY, position INTEGER NOT NULL, url TEXT NOT NULL, secretName TEXT, addedBy TEXT NOT NULL, addedAt INTEGER NOT NULL);
CREATE UNIQUE INDEX plugin_catalogs_url ON plugin_catalogs(url);`,
        },
        {
            // socio-62: the plugins an admin set to install catalog updates
            // that add nothing on their own, with who turned it on and when.
            // A row is the setting on; uninstall deletes it. Expand only: a
            // new table, which an older build ignores (its updates wait for
            // an admin's tap).
            version: 7,
            name: 'plugin update policies',
            phase: 'expand',
            up: `CREATE TABLE plugin_update_policies(pluginId TEXT PRIMARY KEY, setBy TEXT NOT NULL, setAt INTEGER NOT NULL);`,
        },
        {
            // socio-157: what each plugin reports of its own jobs
            // (`socio.jobs.report`), at most 16 per plugin, and where the
            // admins' notice about its failing or stale jobs stands. Expand
            // only: new tables, which an older build ignores.
            // Version 8: 7 is plugin_update_policies (socio-62).
            version: 8,
            name: 'plugin job health',
            phase: 'expand',
            up: `CREATE TABLE plugin_jobs(pluginId TEXT NOT NULL, job TEXT NOT NULL, everySeconds INTEGER NOT NULL, lastReportAt INTEGER NOT NULL, lastSuccessAt INTEGER, lastFailureAt INTEGER, streak INTEGER NOT NULL DEFAULT 0, failingSince INTEGER, code TEXT, reason TEXT, PRIMARY KEY(pluginId, job));
CREATE TABLE plugin_job_notices(pluginId TEXT PRIMARY KEY, open INTEGER NOT NULL DEFAULT 0, announced INTEGER NOT NULL DEFAULT 0, noticedAt INTEGER);`,
        },
        {
            // socio-173: every manifest an install adopted, add-only (rows are
            // never changed or deleted; uninstall keeps them and a reinstall
            // starts its own), for rollback and its audit; and the plugins
            // whose Install updates automatically was turned off after a
            // second automatic rollback within 7 days. Each install gets one
            // `baseline` row now: what it runs, the only manifest known.
            // Expand only: new tables, which an older build ignores.
            version: 9,
            name: 'plugin manifest history',
            phase: 'expand',
            up: (db) => {
                db.exec(`CREATE TABLE plugin_manifest_history(seq INTEGER PRIMARY KEY AUTOINCREMENT, pluginId TEXT NOT NULL, installedAt INTEGER NOT NULL, version TEXT NOT NULL, image TEXT, revision TEXT NOT NULL, manifest TEXT NOT NULL, how TEXT NOT NULL CHECK(how IN ('baseline','observed','install','update','site','auto','rollback','auto-rollback')), actor TEXT NOT NULL, fromSeq INTEGER, removedSettings TEXT NOT NULL DEFAULT '[]', priorRunning INTEGER, reason TEXT, adoptedAt INTEGER NOT NULL);
CREATE INDEX plugin_manifest_history_plugin ON plugin_manifest_history(pluginId, installedAt, seq);
CREATE TABLE plugin_auto_update_stops(pluginId TEXT PRIMARY KEY, stoppedAt INTEGER NOT NULL, reason TEXT NOT NULL);`);
                const rows = db
                    .prepare('SELECT id, version, manifest, installedAt, updatedAt FROM plugin_installs')
                    .all() as Array<{
                    id: string;
                    version: string;
                    manifest: string;
                    installedAt: number;
                    updatedAt: number;
                }>;
                const insert = db.prepare(
                    "INSERT INTO plugin_manifest_history(pluginId, installedAt, version, image, revision, manifest, how, actor, adoptedAt) VALUES (?, ?, ?, ?, ?, ?, 'baseline', 'system', ?)",
                );
                for (const row of rows) {
                    let manifest: { service?: { image?: unknown } };
                    try {
                        manifest = JSON.parse(row.manifest) as typeof manifest;
                    } catch {
                        continue;
                    }
                    // The same revision as `manifestRevision` (service.ts).
                    const revision = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
                    const image = typeof manifest.service?.image === 'string' ? manifest.service.image : null;
                    insert.run(row.id, row.installedAt, row.version, image, revision, row.manifest, row.updatedAt);
                }
            },
        },
    ],
};

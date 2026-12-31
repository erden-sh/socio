import type { SchemaSet } from '@socio/data/migrate';
import { MODULE_IDS } from '@socio/shared/modules';

/**
 * The data space's metadata. The data itself is outside the app's
 * database: `USER_DATA_DIR/<user>/datasets/<id>.sqlite`, and encrypted
 * files in the object store (`storage`: the local disk's `files/<id>.bin`,
 * or S3 since CB-54), sealed under `sealKey`. A grant names a dataset or a folder, never both.
 */
export const dataSchema: SchemaSet = {
    id: MODULE_IDS.data,
    migrations: [
        {
            version: 1,
            name: 'data space',
            up: `CREATE TABLE data_datasets(id TEXT PRIMARY KEY, ownerUserId TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', createdByDotId TEXT, scratchForDotId TEXT, dotDeletedAt INTEGER, sharedSpaceId TEXT, retentionDays INTEGER, sizeBytes INTEGER NOT NULL DEFAULT 0, tableCount INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
      CREATE UNIQUE INDEX data_datasets_scratch ON data_datasets(ownerUserId, scratchForDotId) WHERE scratchForDotId IS NOT NULL;
      CREATE INDEX data_datasets_owner ON data_datasets(ownerUserId);
      CREATE TABLE data_grants(id TEXT PRIMARY KEY, ownerUserId TEXT NOT NULL, dotId TEXT NOT NULL, datasetId TEXT, folder TEXT, access TEXT NOT NULL CHECK(access IN ('read','write')), createdBy TEXT NOT NULL, createdAt INTEGER NOT NULL, CHECK((datasetId IS NULL) <> (folder IS NULL)));
      CREATE UNIQUE INDEX data_grants_target ON data_grants(ownerUserId, dotId, COALESCE(datasetId, ''), COALESCE(folder, ''));
      CREATE TABLE data_files(id TEXT PRIMARY KEY, ownerUserId TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, storedSize INTEGER NOT NULL, mediaType TEXT NOT NULL, createdByDotId TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, UNIQUE(ownerUserId, path));
      CREATE TABLE data_audit(id TEXT PRIMARY KEY, ownerUserId TEXT NOT NULL, actorKind TEXT NOT NULL, actorId TEXT, dotId TEXT, datasetId TEXT, target TEXT, action TEXT NOT NULL, outcome TEXT NOT NULL, detail TEXT, createdAt INTEGER NOT NULL);
      CREATE INDEX data_audit_owner ON data_audit(ownerUserId, createdAt);`,
        },
        {
            // CB-54: where each file's sealed bytes are ('local' | 's3') and the
            // original display name (null: the path's last segment). No digest of
            // the plaintext: it would tell equal files apart from the database
            // alone, and the seal already checks the bytes.
            version: 2,
            name: 'file storage',
            up: `ALTER TABLE data_files ADD COLUMN storage TEXT NOT NULL DEFAULT 'local';
      ALTER TABLE data_files ADD COLUMN name TEXT;
      CREATE INDEX data_files_storage ON data_files(storage);`,
        },
        {
            // CB-64 pass 2: deleted datasets and files are hidden and kept, with
            // their bytes. A deleted file's path is free again: `data_files` is
            // rebuilt without its inline UNIQUE, which becomes a partial index
            // over live files; a deleted scratch dataset makes room for a new one.
            version: 3,
            name: 'soft delete',
            up: `ALTER TABLE data_datasets ADD COLUMN deletedAt INTEGER;
      ALTER TABLE data_datasets ADD COLUMN deletedBy TEXT;
      ALTER TABLE data_datasets ADD COLUMN deletedWith TEXT;
      DROP INDEX data_datasets_scratch;
      CREATE UNIQUE INDEX data_datasets_scratch ON data_datasets(ownerUserId, scratchForDotId) WHERE scratchForDotId IS NOT NULL AND deletedAt IS NULL;
      CREATE TABLE data_files_v3(id TEXT PRIMARY KEY, ownerUserId TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, storedSize INTEGER NOT NULL, mediaType TEXT NOT NULL, createdByDotId TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, storage TEXT NOT NULL DEFAULT 'local', name TEXT, deletedAt INTEGER, deletedBy TEXT, deletedWith TEXT);
      INSERT INTO data_files_v3(id, ownerUserId, path, size, storedSize, mediaType, createdByDotId, createdAt, updatedAt, storage, name) SELECT id, ownerUserId, path, size, storedSize, mediaType, createdByDotId, createdAt, updatedAt, storage, name FROM data_files;
      DROP TABLE data_files;
      ALTER TABLE data_files_v3 RENAME TO data_files;
      CREATE UNIQUE INDEX data_files_path ON data_files(ownerUserId, path) WHERE deletedAt IS NULL;
      CREATE INDEX data_files_storage ON data_files(storage);`,
        },
        {
            // CB-62: the data key that sealed each file (its id), or `legacy` for
            // the key from SESSION_SECRET, which sealed every file until now. The
            // re-seal finds what is left by it, and setup counts them.
            version: 4,
            name: 'file seal keys',
            up: `ALTER TABLE data_files ADD COLUMN sealKey TEXT NOT NULL DEFAULT 'legacy';
      CREATE INDEX data_files_seal ON data_files(sealKey);`,
        },
        {
            // SOFT-DELETE 17.2: the versions an overwrite kept of a file are
            // found by `deletedWith` (`file:<id>`), which only deleted rows have.
            // Partial: live files, nearly all of them, stay out of it.
            version: 5,
            name: 'file versions index',
            up: `CREATE INDEX data_files_versions ON data_files(deletedWith) WHERE deletedWith IS NOT NULL;`,
        },
        {
            // SOFT-DELETE 17.3: the bytes of a dataset file that are row history,
            // kept beside `sizeBytes` (the rest of the file, what the quota
            // counts). Zero until the dataset's next write gives it history.
            version: 6,
            name: 'dataset row history',
            up: `ALTER TABLE data_datasets ADD COLUMN historyBytes INTEGER NOT NULL DEFAULT 0;`,
        },
        {
            // A Dot's audit, newest first (the admins' Dots page).
            version: 7,
            name: 'audit by dot',
            up: 'CREATE INDEX data_audit_dot ON data_audit(dotId, createdAt)',
        },
        {
            // CB-191: each dataset's sizes per UTC day (`day`: days since the
            // epoch), the day's last measurement winning, so Operations can show
            // them over time; started from each dataset's sizes now. The audit
            // gets an index in time order, which the analytics ETL reads it by.
            version: 8,
            name: 'dataset size days',
            up: `CREATE TABLE data_dataset_days(datasetId TEXT NOT NULL, day INTEGER NOT NULL, sizeBytes INTEGER NOT NULL, historyBytes INTEGER NOT NULL, tableCount INTEGER NOT NULL, measuredAt INTEGER NOT NULL, PRIMARY KEY(datasetId, day));
      CREATE INDEX data_dataset_days_measured ON data_dataset_days(measuredAt);
      INSERT INTO data_dataset_days SELECT id, updatedAt / 86400000, sizeBytes, historyBytes, tableCount, updatedAt FROM data_datasets;
      CREATE INDEX data_audit_time ON data_audit(createdAt, id);`,
        },
        {
            // CB-229: the company socio's shared area an audit row is about
            // (`socio:<id>`, CB-224), whoever acted, so its view can say who put
            // each item there. Rows about its shared dataset say so already.
            version: 9,
            name: 'shared area audit',
            up: `ALTER TABLE data_audit ADD COLUMN area TEXT;
      CREATE INDEX data_audit_area ON data_audit(area, createdAt) WHERE area IS NOT NULL;
      UPDATE data_audit SET area = (SELECT d.ownerUserId FROM data_datasets d WHERE d.id = data_audit.datasetId) WHERE datasetId IN (SELECT id FROM data_datasets WHERE ownerUserId LIKE 'socio:%');`,
        },
        {
            // CB-194: the chat a socio's tool acted in, so Operations can say
            // which chats a dataset grounded. Older rows, and a user's or a
            // token's, have none.
            version: 10,
            name: 'audit chat',
            up: `ALTER TABLE data_audit ADD COLUMN threadId TEXT;`,
        },
        {
            // CB-369 Phase H: how many days a dataset keeps the rows its writes
            // replace (null: all of them, as before), and an owner's request to
            // compact its file at the next nightly run. Expand only: the
            // previous release reads and writes rows without them.
            version: 11,
            name: 'dataset history retention',
            up: `ALTER TABLE data_datasets ADD COLUMN historyDays INTEGER;
      ALTER TABLE data_datasets ADD COLUMN compactRequestedAt INTEGER;`,
        },
        {
            // CB-369 Phase 1: the bytes of a dataset's live analytical parts
            // (Parquet files beside it), which its owner's analytical budget
            // counts apart from `sizeBytes`. Zero for every dataset until its
            // first append. Expand only.
            version: 12,
            name: 'dataset analytical bytes',
            up: `ALTER TABLE data_datasets ADD COLUMN analyticalBytes INTEGER NOT NULL DEFAULT 0;`,
        },
        {
            // CB-451: which workspace dataset each plugin need is bound to,
            // with its access. A binding ends (`unboundAt`), never goes:
            // reinstalling offers the last one again. At most one live writer
            // per dataset, and one live binding per need. Expand only: moving
            // `plugin:<id>` datasets to the workspace is the data space's boot
            // step (`adoptPluginOwnedDatasets`), as it moves files.
            version: 13,
            name: 'plugin dataset bindings',
            compatible:
                'Its unique indexes are on data_plugin_bindings, a table it creates, which no older build uses (CB-451).',
            up: `CREATE TABLE data_plugin_bindings(id TEXT PRIMARY KEY, pluginId TEXT NOT NULL, need TEXT NOT NULL, datasetId TEXT NOT NULL, access TEXT NOT NULL CHECK(access IN ('read','write')), boundBy TEXT NOT NULL, boundAt INTEGER NOT NULL, unboundAt INTEGER);
      CREATE UNIQUE INDEX data_plugin_bindings_writer ON data_plugin_bindings(datasetId) WHERE access = 'write' AND unboundAt IS NULL;
      CREATE UNIQUE INDEX data_plugin_bindings_need ON data_plugin_bindings(pluginId, need COLLATE NOCASE) WHERE unboundAt IS NULL;
      CREATE INDEX data_plugin_bindings_dataset ON data_plugin_bindings(datasetId, unboundAt);
      CREATE INDEX data_plugin_bindings_plugin ON data_plugin_bindings(pluginId, boundAt);`,
        },
        {
            // CB-473: an admin's data operation budget for one plugin's
            // token, over the workspace's plugin default. A row only while
            // an override is set. Expand only: a new table no older build reads.
            version: 14,
            name: 'plugin data budgets',
            up: `CREATE TABLE data_plugin_budgets(pluginId TEXT PRIMARY KEY, statementsPerMinute INTEGER NOT NULL CHECK(statementsPerMinute > 0), setBy TEXT NOT NULL, setAt INTEGER NOT NULL);`,
        },
        {
            // CB-451: a dataset is an item of the Space it is shared with,
            // under one of its pages (`spaceParentId`) or at its root, at a
            // stored place among its siblings (`spacePosition`) or in the order
            // it joined (`spaceAddedAt`). Every existing share stays at the
            // root, in the order it was last changed. Expand only.
            version: 15,
            name: 'datasets in Spaces',
            up: `ALTER TABLE data_datasets ADD COLUMN spaceParentId TEXT;
      ALTER TABLE data_datasets ADD COLUMN spacePosition TEXT;
      ALTER TABLE data_datasets ADD COLUMN spaceAddedAt INTEGER;
      UPDATE data_datasets SET spaceAddedAt = updatedAt WHERE sharedSpaceId IS NOT NULL;
      CREATE INDEX data_datasets_space ON data_datasets(sharedSpaceId, spaceParentId) WHERE sharedSpaceId IS NOT NULL AND deletedAt IS NULL;`,
        },
        {
            // CB-451: a column's field kind, label and
            // kind-specific settings, per table, beside the dataset's
            // metadata. One row per column, its name matched as SQLite
            // matches column names (without regard to case); a setting
            // whose column is gone stays (orphaned, not deleted). `version`
            // is what a save is checked against; `declaredBy` is the plugin
            // whose manifest set it, until a person saves it. Expand only:
            // a new table no older build reads.
            version: 16,
            name: 'field settings',
            up: `CREATE TABLE data_field_settings(datasetId TEXT NOT NULL, tableName TEXT NOT NULL COLLATE NOCASE, columnName TEXT NOT NULL COLLATE NOCASE, kind TEXT NOT NULL, label TEXT, settings TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL CHECK(version > 0), declaredBy TEXT, updatedBy TEXT NOT NULL, updatedAt INTEGER NOT NULL, PRIMARY KEY(datasetId, tableName, columnName));`,
        },
        {
            // Data API tokens: an admin's credential for a script of theirs
            // on the company's datasets, kept by SHA-256 hash only, with its
            // scopes, expiry, budget and maker. A revoked one keeps its row,
            // so the list and the audit still name it. `byUserId` on the data
            // audit: the admin a token's line is attributed to. Expand only.
            version: 17,
            name: 'data api tokens',
            up: `CREATE TABLE data_api_tokens(id TEXT PRIMARY KEY, name TEXT NOT NULL, hint TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, scopes TEXT NOT NULL, statementsPerMinute INTEGER NOT NULL CHECK(statementsPerMinute > 0), createdBy TEXT NOT NULL, createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, lastUsedAt INTEGER, uses INTEGER NOT NULL DEFAULT 0, revokedAt INTEGER, revokedBy TEXT);
      CREATE INDEX data_api_tokens_created ON data_api_tokens(createdAt);
      ALTER TABLE data_audit ADD COLUMN byUserId TEXT;`,
        },
        {
            // Intake tokens: an admin's insert-only credential for one table
            // of one company dataset (a website form's), kept by SHA-256 hash
            // only, with its maker, its rows-a-minute budget, an optional
            // expiry (none: until revoked) and its card settings (JSON: a
            // title template and labels). `data_intake_cards`: the board card
            // each new row files (an outbox), relayed from the dataset file's
            // own `_intake_cards`, which the insert wrote in the row's
            // transaction; its id is that key, so a relay twice adds it once.
            // Filed, then retried a few times on failure; the board takes its
            // id as the filing key, so a card is never filed twice. What is
            // filed is rendered from the row as inserted. Expand only: new
            // tables no older build reads.
            version: 18,
            name: 'intake tokens',
            up: `CREATE TABLE data_intake_tokens(id TEXT PRIMARY KEY, name TEXT NOT NULL, hint TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, datasetId TEXT NOT NULL, tableName TEXT NOT NULL, rowsPerMinute INTEGER NOT NULL CHECK(rowsPerMinute > 0), card TEXT, createdBy TEXT NOT NULL, createdAt INTEGER NOT NULL, expiresAt INTEGER, lastUsedAt INTEGER, uses INTEGER NOT NULL DEFAULT 0, rowsAdded INTEGER NOT NULL DEFAULT 0, revokedAt INTEGER, revokedBy TEXT);
      CREATE INDEX data_intake_tokens_created ON data_intake_tokens(createdAt);
      CREATE TABLE data_intake_cards(id TEXT PRIMARY KEY, datasetId TEXT NOT NULL, tokenId TEXT NOT NULL, createdBy TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, labels TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, nextAt INTEGER NOT NULL, claimedAt INTEGER, filedIssueId TEXT, doneAt INTEGER, failedAt INTEGER, lastError TEXT, createdAt INTEGER NOT NULL);
      CREATE INDEX data_intake_cards_due ON data_intake_cards(nextAt) WHERE doneAt IS NULL AND failedAt IS NULL;`,
        },
        {
            // CB-451: saved dataset views (`data_views`): a table's shared
            // views (`dataset`) and people's own (`personal`), each a whole
            // definition saved by version, soft-deleted with their dataset
            // (`deletedWith dataset:<id>`); a person's draft of a view,
            // `default` included (`data_view_drafts`); and the view each
            // person last opened per table (`data_view_recent`). Expand
            // only: new tables no older build reads.
            version: 19,
            name: 'dataset views',
            up: `CREATE TABLE data_views(id TEXT PRIMARY KEY, datasetId TEXT NOT NULL, tableName TEXT NOT NULL COLLATE NOCASE, ownerUserId TEXT NOT NULL, visibility TEXT NOT NULL CHECK(visibility IN ('personal','dataset')), definition TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0), updatedBy TEXT NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, deletedAt INTEGER, deletedBy TEXT, deletedWith TEXT);
      CREATE INDEX data_views_table ON data_views(datasetId, tableName) WHERE deletedAt IS NULL;
      CREATE TABLE data_view_drafts(datasetId TEXT NOT NULL, tableName TEXT NOT NULL COLLATE NOCASE, viewId TEXT NOT NULL, userId TEXT NOT NULL, definition TEXT NOT NULL, baseVersion INTEGER NOT NULL CHECK(baseVersion >= 0), updatedAt INTEGER NOT NULL, PRIMARY KEY(datasetId, tableName, viewId, userId));
      CREATE TABLE data_view_recent(userId TEXT NOT NULL, datasetId TEXT NOT NULL, tableName TEXT NOT NULL COLLATE NOCASE, viewId TEXT NOT NULL, usedAt INTEGER NOT NULL, PRIMARY KEY(userId, datasetId, tableName));`,
        },
        {
            // Intake attachments: images an intake token adds to the board
            // card of a row its table holds. `data_intake_cards` learns the
            // row it was filed for (its table and one-column primary key, as
            // stored; none for a card from before, or a table without one).
            // `data_intake_attachments`: each image, once per card and
            // SHA-256, with the answer it first got (set once, by whichever
            // request sets it first; none while its first request decides);
            // its bytes wait here
            // until the card is filed and they are on the board (the board's
            // `issue_attachments`), then are dropped. Tried again as cards
            // are. Expand only: new columns and a new table no older build reads.
            version: 20,
            name: 'intake attachments',
            up: `ALTER TABLE data_intake_cards ADD COLUMN tableName TEXT;
      ALTER TABLE data_intake_cards ADD COLUMN rowKey TEXT;
      CREATE INDEX data_intake_cards_row ON data_intake_cards(datasetId, tableName, rowKey) WHERE rowKey IS NOT NULL;
      CREATE TABLE data_intake_attachments(id TEXT PRIMARY KEY, tokenId TEXT NOT NULL, datasetId TEXT NOT NULL, tableName TEXT NOT NULL, rowKey TEXT NOT NULL, cardId TEXT NOT NULL, sha256 TEXT NOT NULL, name TEXT NOT NULL, mediaType TEXT NOT NULL, size INTEGER NOT NULL, data BLOB, answer TEXT CHECK(answer IN ('attached','pending')), createdBy TEXT NOT NULL, createdAt INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, nextAt INTEGER NOT NULL, claimedAt INTEGER, issueAttachmentId TEXT, attachedAt INTEGER, failedAt INTEGER, lastError TEXT, UNIQUE(cardId, sha256));
      CREATE INDEX data_intake_attachments_card ON data_intake_attachments(cardId) WHERE attachedAt IS NULL AND failedAt IS NULL;`,
        },
        {
            // CB-451, build step 10: each dataset's attachment namespace.
            // A file becomes a dataset's attachment only by being uploaded
            // to it (`POST /api/data/datasets/:id/files`); a file cell may
            // name only these, and only these are served through the
            // dataset. Written by the data space alone. Expand only: a new
            // table no older build reads.
            version: 21,
            name: 'dataset files',
            up: `CREATE TABLE data_dataset_files(datasetId TEXT NOT NULL, fileId TEXT NOT NULL, addedBy TEXT NOT NULL, addedAt INTEGER NOT NULL, PRIMARY KEY(datasetId, fileId));
      CREATE INDEX data_dataset_files_file ON data_dataset_files(fileId);`,
        },
        {
            // CB-452, build step 15: datasets a person shared with a
            // plugin's pages, read-only. A plugin page's query reaches a
            // dataset only through a live binding its installed manifest
            // declares or one of these, and always as the person. Revoked,
            // never deleted; uninstalling the plugin revokes them all.
            // Expand only: a new table no older build reads.
            version: 22,
            name: 'plugin grants',
            compatible:
                'The unique index is on a table this migration creates, so no older build writes it and no row exists to refuse.',
            up: `CREATE TABLE data_plugin_grants(id TEXT PRIMARY KEY, userId TEXT NOT NULL, pluginId TEXT NOT NULL, datasetId TEXT NOT NULL, createdAt INTEGER NOT NULL, revokedAt INTEGER, revokedBy TEXT);
      CREATE UNIQUE INDEX data_plugin_grants_live ON data_plugin_grants(userId, pluginId, datasetId) WHERE revokedAt IS NULL;
      CREATE INDEX data_plugin_grants_plugin ON data_plugin_grants(pluginId) WHERE revokedAt IS NULL;`,
        },
        {
            // CB-451 follow-up: the shared views a plugin's manifest declared
            // and install, enable or update created, one row per plugin,
            // dataset, table and view key, so each is created once: an
            // admin's edit, an admin's delete and a key a later manifest
            // drops all stay as they are. Kept when the plugin is
            // uninstalled. Expand only: a new table no older build reads.
            version: 23,
            name: 'plugin views',
            up: `CREATE TABLE data_plugin_views(pluginId TEXT NOT NULL, datasetId TEXT NOT NULL, tableName TEXT NOT NULL COLLATE NOCASE, viewKey TEXT NOT NULL COLLATE NOCASE, viewId TEXT NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY(pluginId, datasetId, tableName, viewKey));`,
        },
        {
            // CB-452: the agent or socio a view or a view draft came
            // through (`agent:<grantId>`, `socio:<dotId>`; none for a
            // person's own), so the drafts agents hold for a person can be
            // counted against a limit. Expand only: nullable columns no
            // older build reads or writes.
            version: 24,
            name: 'agent view drafts',
            up: `ALTER TABLE data_views ADD COLUMN createdVia TEXT;
      ALTER TABLE data_view_drafts ADD COLUMN via TEXT;`,
        },
        {
            // analytics-90: tables on their way out of a dataset, saved with
            // the new one and removed once the old one gave them up, so that a
            // start after a crash in between can finish it. `mark` is the old
            // one's last write when it was copied. Expand only: a new table no
            // older build reads.
            version: 25,
            name: 'table moves',
            up: `CREATE TABLE data_table_moves(datasetId TEXT PRIMARY KEY, sourceId TEXT NOT NULL, tables TEXT NOT NULL, mark TEXT, createdAt INTEGER NOT NULL);`,
        },
    ],
};

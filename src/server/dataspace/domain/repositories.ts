import type { GrantAccess } from '@socio/shared/data-types';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';
import type { FieldSettingsValues } from '@socio/shared/dataset-views/field-settings';

import type { Dataset, DeletedStamp, FileRepository } from '../contract.js';

/**
 * The data space's repositories (CB-110): one per aggregate,
 * taking and returning plain domain types; only `dataspace/infra`
 * implements them. Async writes work inside or outside a unit of work:
 * outside one they open their own.
 *
 * Methods named `…Now` are synchronous: they run at once on the connection,
 * in the caller's transaction if one is open, exactly as the raw statements
 * they replaced did. They serve the data space's synchronous calls (a
 * socio's scratch dataset made on first sight, dataset and grant changes,
 * forgetting a deleted socio), which callers outside this module (mini
 * app promotion, page tools, views) make without waiting. Records nothing
 * reads back at once (`recordSizes`, the audit) are written soon, as
 * `writeSoon` writes them.
 */

/** What a new dataset starts with: empty, unshared, kept. */
export type NewDataset = Pick<
    Dataset,
    'id' | 'ownerUserId' | 'name' | 'description' | 'createdByDotId' | 'scratchForDotId' | 'createdAt' | 'updatedAt'
>;

/** A dataset's sizes as a write measured them. */
export interface DatasetSizes {
    sizeBytes: number;
    historyBytes: number;
    tableCount: number;
}

/** The settings its owner changes. */
export type DatasetSettings = Pick<Dataset, 'name' | 'description' | 'retentionDays' | 'sharedSpaceId'> &
    Pick<Dataset, 'historyDays'> &
    Partial<DatasetPlacement>;

/** Where a dataset sits in its Space (CB-451). */
export type DatasetPlacement = Pick<Dataset, 'spaceParentId' | 'spacePosition' | 'spaceAddedAt'>;

/** Dataset metadata. Its writes are the data space's synchronous ones. */
/** Tables on their way from `sourceId` into the new dataset `datasetId`. */
export interface TableMove {
    datasetId: string;
    sourceId: string;
    tables: string[];
    /** The source's last write when it was copied; null when it can't say. */
    mark: string | null;
    createdAt: number;
}

export interface DatasetRepository {
    insertNow(dataset: NewDataset): void;
    /**
     * A Dot's scratch dataset, unless its owner has a live one for that Dot
     * already (two first uses at once); whether this one was made.
     */
    insertScratchNow(dataset: NewDataset): boolean;
    /** `inSpace`: only while it is in that Space. Whether it was saved. */
    updateNow(id: string, settings: DatasetSettings, inSpace?: string): boolean;
    /** Its live analytical parts' bytes after an append (CB-369), and its change time. */
    recordAnalyticalBytesNow(id: string, bytes: number, at: number): void;
    /** Asks for (a time) or clears (null) a compaction at the next nightly run (CB-369). */
    requestCompactNow(id: string, at: number | null): void;
    /** Clears the compaction request made at `at`, and no newer one. */
    clearCompactNow(id: string, at: number): void;
    /** Its sizes after maintenance, leaving its change time as it was (CB-369). */
    recordSizesNow(id: string, sizes: DatasetSizes): void;
    /** Its sizes and change time, written soon (never awaited). */
    recordSizes(id: string, sizes: DatasetSizes, at: number): void;
    /** Hides a live one (CB-64); a deleted one keeps its stamp. */
    markDeletedNow(id: string, stamp: DeletedStamp): void;
    /** Notes that tables are on their way into a new dataset, in the unit of work that makes it. */
    recordMoveNow(move: TableMove): void;
    /** The moves whose source hasn't given its tables up yet, as far as this knows. */
    openMoves(): TableMove[];
    /** The move into `datasetId` is over. */
    forgetMoveNow(datasetId: string): void;
    /** Gives a dataset of `from` to `to` (CB-451's move of plugin datasets to the workspace); whether it moved. */
    moveOwnerNow(id: string, from: string, to: string): boolean;
    /**
     * Moves the live datasets of `spaceId` placed under any of `pageIds` to
     * `parentId` (CB-451: their pages were deleted or left the Space),
     * keeping their keys, so their order among themselves; how many.
     */
    reparentNow(spaceId: string, pageIds: readonly string[], parentId: string | null): number;
    /** Marks a deleted Dot's scratch datasets, once; how many. */
    markDotDeletedNow(dotId: string, at: number): number;
}

/** A Dot's access to one of its user's datasets or folders: one, never both. */
export interface DataGrant {
    id: string;
    ownerUserId: string;
    dotId: string;
    datasetId: string | null;
    folder: string | null;
    access: GrantAccess;
    createdBy: string;
    createdAt: number;
}

/** A folder grant a folder move carried (CB-65). */
export interface MovedGrant extends DataGrant {
    folder: string;
    /** Where it went. */
    to: string;
    /** The access of the Dot's grant already there, which it merged into. */
    mergedInto?: GrantAccess;
}

export interface GrantRepository {
    /**
     * Grants `grant`'s access on its target: the Dot's grant there already
     * keeps its id and creation time and takes the access and `createdBy`;
     * else `grant` is added. The grant's id.
     */
    setNow(grant: DataGrant): string;
    /** Ends a dataset's grants; the ones that ended. */
    removeForDatasetNow(datasetId: string): DataGrant[];
    /** Moves a dataset's grants to its new owner (CB-451), keeping them as they are. */
    moveDatasetOwnerNow(datasetId: string, to: string): void;
    /** Ends a deleted Dot's grants; the users they were from, each once. */
    removeForDotNow(dotId: string): string[];
    /** Ends one of a user's grants; undefined when there is none. */
    remove(ownerUserId: string, id: string): Promise<DataGrant | undefined>;
    /**
     * Moves the folder grants on `from` and its subfolders under `to`,
     * by folder. One that lands where the Dot has a grant already merges
     * into it, which keeps its access.
     */
    moveFolders(ownerUserId: string, from: string, to: string): Promise<MovedGrant[]>;
    /** Ends the folder grants on `folder` and its subfolders; those, by folder. */
    removeUnder(ownerUserId: string, folder: string): Promise<Array<DataGrant & { folder: string }>>;
}

/** One line of the data audit: who did what to which data, and how it went. */
export interface DataAuditRecord {
    id: string;
    /** The user whose data it is (a shared area's owner too). */
    ownerUserId: string;
    actorKind: 'user' | 'dot' | 'token' | 'system' | 'plugin';
    actorId: string | null;
    dotId: string | null;
    datasetId: string | null;
    target: string | null;
    action: string;
    outcome: 'ok' | 'denied' | 'error' | 'pending';
    detail: string | null;
    createdAt: number;
    /** The company socio's shared area it is about (CB-229). */
    area: string | null;
    /** The chat a socio's tool acted in (CB-194). */
    threadId: string | null;
    /** A data API token's line: the admin who made the token. */
    byUserId: string | null;
}

/** The data audit: written soon, in order, never making the action wait. */
export interface DataAuditLog {
    record(entry: DataAuditRecord): void;
    /** Resolves once the entry is stored for good; rejects when it can't be, or in a transaction, which could still undo it. */
    recordNow(entry: DataAuditRecord): Promise<void>;
}

/** A plugin need bound to a workspace dataset (CB-451); live while `unboundAt` is null. */
export interface PluginBinding {
    id: string;
    pluginId: string;
    /** The need's name in the plugin's manifest. */
    need: string;
    datasetId: string;
    access: GrantAccess;
    /** Who bound it: an admin's id, or `system` for an automatic binding. */
    boundBy: string;
    boundAt: number;
    unboundAt: number | null;
}

/**
 * Plugin needs' bindings (CB-451). Synchronous, as the install, update and
 * token paths that read and write them are. The unique indexes hold one
 * live writer per dataset and one live binding per need.
 */
export interface PluginBindingRepository {
    /** Adds a live binding; throws when the dataset already has a live writer or the need a live binding. */
    bindNow(binding: Omit<PluginBinding, 'unboundAt'>): void;
    /** Ends one live binding; whether it was live. */
    unbindNow(id: string, at: number): boolean;
    /** The plugin's live bindings, oldest first. */
    liveForPlugin(pluginId: string): PluginBinding[];
    /** A dataset's live bindings, oldest first. */
    liveForDataset(datasetId: string): PluginBinding[];
    /** Every live binding, oldest first. */
    live(): PluginBinding[];
    /** Whether any binding, live or ended, ever named the dataset. */
    everBound(datasetId: string): boolean;
    /** The plugin's bindings that ended, newest first. */
    endedForPlugin(pluginId: string): PluginBinding[];
    /** The newest ended write binding of each dataset in `ids` with no live writer. */
    lastWriters(ids: readonly string[]): Map<string, PluginBinding>;
}

/** An admin's data operation budget for one plugin's token (CB-473). */
export interface PluginBudget {
    pluginId: string;
    statementsPerMinute: number;
    /** The admin who set it. */
    setBy: string;
    setAt: number;
}

/** Plugins' budgets (CB-473): a row only while an admin's override is set. */
export interface PluginBudgetRepository {
    get(pluginId: string): PluginBudget | undefined;
    /** Sets or replaces the plugin's override. */
    set(budget: PluginBudget): void;
    /** Clears it; whether there was one. */
    clear(pluginId: string): boolean;
}

/** A column's field setting (CB-451), as `data_field_settings` keeps it. */
export interface FieldSettingRow {
    datasetId: string;
    tableName: string;
    columnName: string;
    kind: string;
    label: string | null;
    settings: FieldSettingsValues;
    /** 1 when first saved, one more on every save. */
    version: number;
    /** The plugin whose manifest set it, until a person saves it. */
    declaredBy: string | null;
    /** A user id, or `plugin:<id>` for a manifest's. */
    updatedBy: string;
    updatedAt: number;
}

/**
 * Field settings (CB-451). Synchronous, as the reads that check specs
 * and the install path are. Table and column names match without regard
 * to case, as SQLite's do.
 */
export interface FieldSettingRepository {
    /** A table's settings, orphaned ones too, in the order they were first saved. */
    forTable(datasetId: string, table: string): FieldSettingRow[];
    get(datasetId: string, table: string, column: string): FieldSettingRow | undefined;
    /**
     * Saves one setting if it is still at `baseVersion` (0: none saved),
     * at `baseVersion + 1`; whether it saved. Never overwrites a newer one.
     */
    saveNow(row: Omit<FieldSettingRow, 'version'>, baseVersion: number): boolean;
}

/** An admin's data API token, as `data_api_tokens` keeps it: never its value. */
export interface DataApiTokenRow {
    id: string;
    name: string;
    hint: string;
    hash: string;
    scopes: string[];
    statementsPerMinute: number;
    createdBy: string;
    createdAt: number;
    expiresAt: number;
    lastUsedAt: number | null;
    uses: number;
    revokedAt: number | null;
    revokedBy: string | null;
}

/** Data API tokens. Synchronous: the request's check reads one at once. */
export interface DataApiTokenRepository {
    insertNow(row: DataApiTokenRow): void;
    byHash(hash: string): DataApiTokenRow | undefined;
    byId(id: string): DataApiTokenRow | undefined;
    /** Every token, newest first. */
    all(): DataApiTokenRow[];
    /** Revokes a live one; whether it was live (not revoked before). */
    revokeNow(id: string, at: number, by: string): boolean;
    /** Revokes every live token this person made; the rows it revoked. */
    revokeMadeByNow(createdBy: string, at: number, by: string): DataApiTokenRow[];
    /** Adds requests to its count and its last use, soon. */
    recordUse(id: string, at: number, requests: number): void;
}

/** An admin's intake token, as `data_intake_tokens` keeps it: never its value. */
export interface IntakeTokenRow {
    id: string;
    name: string;
    hint: string;
    hash: string;
    datasetId: string;
    tableName: string;
    rowsPerMinute: number;
    card: { titleTemplate: string; labels?: string[] } | null;
    createdBy: string;
    createdAt: number;
    expiresAt: number | null;
    lastUsedAt: number | null;
    uses: number;
    rowsAdded: number;
    revokedAt: number | null;
    revokedBy: string | null;
}

/** A board card a new intake row files (`data_intake_cards`). */
export interface IntakeCardRow {
    /** The key the dataset file kept it under (`_intake_cards`). */
    id: string;
    datasetId: string;
    tokenId: string;
    createdBy: string;
    title: string;
    body: string;
    labels: string[];
    attempts: number;
    nextAt: number;
    claimedAt: number | null;
    /** The board card it filed, once filed. */
    filedIssueId: string | null;
    doneAt: number | null;
    failedAt: number | null;
    lastError: string | null;
    createdAt: number;
    /** The row it was filed for: its table and one-column primary key, as stored (none before data 20). */
    tableName?: string | null;
    rowKey?: string | null;
}

/** An image an intake token added to a row's card (`data_intake_attachments`). */
export interface IntakeAttachmentRow {
    id: string;
    tokenId: string;
    datasetId: string;
    tableName: string;
    rowKey: string;
    /** The row's card in the outbox (`data_intake_cards.id`). */
    cardId: string;
    sha256: string;
    name: string;
    mediaType: string;
    size: number;
    /** The bytes, until they are on the board. */
    data: Uint8Array | null;
    /** What its first request was answered: none while that request is still deciding. Set once. */
    answer: 'attached' | 'pending' | null;
    /** Who it is attached as: the token's maker. */
    createdBy: string;
    createdAt: number;
    attempts: number;
    nextAt: number;
    claimedAt: number | null;
    /** The board's attachment (`issue_attachments.id`), once there. */
    issueAttachmentId: string | null;
    attachedAt: number | null;
    failedAt: number | null;
    lastError: string | null;
}

/** An attachment due to go on its card, with the card it goes on. */
export interface DueIntakeAttachment extends IntakeAttachmentRow {
    issueId: string;
}

/** Intake tokens and their cards' outbox. Synchronous, as data API tokens'. */
export interface IntakeTokenRepository {
    insertNow(row: IntakeTokenRow): void;
    byHash(hash: string): IntakeTokenRow | undefined;
    byId(id: string): IntakeTokenRow | undefined;
    /** Every token, newest first. */
    all(): IntakeTokenRow[];
    revokeNow(id: string, at: number, by: string): boolean;
    revokeMadeByNow(createdBy: string, at: number, by: string): IntakeTokenRow[];
    /** Adds requests and new rows to its counts and its last use, soon. */
    recordUse(id: string, at: number, requests: number, rows: number): void;
    /** New cards to file, in one write. */
    /** Adds the cards not in the outbox yet (by id); how many it added. */
    queueCardsNow(rows: IntakeCardRow[]): number;
    /**
     * When the next pending card may be claimed: its `nextAt`, or when
     * another runtime's claim on it lapses (`leaseMs`). None when none waits.
     */
    nextCardAt(leaseMs: number): number | undefined;
    /**
     * Claims the cards due at `at` (not filed, not given up, not claimed by
     * another runtime in the last `leaseMs`), up to `limit`: the rows it claimed.
     */
    claimDueCardsNow(at: number, leaseMs: number, limit: number): IntakeCardRow[];
    cardFiledNow(id: string, at: number, issueId: string): void;
    /** A failed try: when to try again, or `failed` (given up). */
    cardFailedNow(id: string, attempts: number, error: string, next: { at: number } | 'failed', now: number): void;
    /** A token's cards (tests and the list): every row. */
    cardsOf(tokenId: string): IntakeCardRow[];
    /** Every card ever filed for a row key of a table, by any token. */
    cardsForKey(datasetId: string, tableName: string, rowKey: string): IntakeCardRow[];
    /** A card's image by its SHA-256. */
    attachmentBySha(cardId: string, sha256: string): IntakeAttachmentRow | undefined;
    /** How many images a card has, waiting or on it. */
    attachmentCount(cardId: string): number;
    /**
     * Adds an image unless its card has `max` already or this one (by
     * SHA-256): in one statement, so two runtimes can't pass the count
     * together. Whether it added it.
     */
    addAttachmentNow(row: IntakeAttachmentRow, max: number): boolean;
    /** Claims the images due to go on cards that are filed now, up to `limit`. */
    claimDueAttachmentsNow(at: number, leaseMs: number, limit: number): DueIntakeAttachment[];
    /** An image is on the board: its bytes are dropped here. */
    attachmentDoneNow(id: string, at: number, issueAttachmentId: string): void;
    /** Sets an image's answer unless it has one; the answer that stands (none: no such image). */
    answerNow(id: string, answer: 'attached' | 'pending'): 'attached' | 'pending' | undefined;
    attachmentById(id: string): IntakeAttachmentRow | undefined;
    /** A failed try, as `cardFailedNow`. */
    attachmentFailedNow(
        id: string,
        attempts: number,
        error: string,
        next: { at: number } | 'failed',
        now: number,
    ): void;
    /** When the next image waiting on a filed card may be claimed. */
    nextAttachmentAt(leaseMs: number): number | undefined;
    /** A row's images, oldest first (tests). */
    attachmentsOf(datasetId: string, tableName: string, rowKey: string): IntakeAttachmentRow[];
}

/** A saved dataset view (CB-451), as `data_views` keeps it. */
export interface StoredView {
    id: string;
    datasetId: string;
    tableName: string;
    /** Who made it: a personal view is theirs alone. */
    ownerUserId: string;
    visibility: 'personal' | 'dataset';
    definition: ViewDefinition;
    /** 1 when made, one more on every save. */
    version: number;
    updatedBy: string;
    createdAt: number;
    updatedAt: number;
    /** The agent or socio that made it (`agent:<grantId>`, `socio:<dotId>`); none for a person's own. */
    createdVia?: string | null;
}

/** A person's draft of a view (CB-451), `default` included. */
export interface StoredDraft {
    datasetId: string;
    tableName: string;
    viewId: string;
    userId: string;
    definition: ViewDefinition;
    baseVersion: number;
    updatedAt: number;
    /** The agent or socio that wrote it; none for the person's own. */
    via?: string | null;
}

/**
 * Dataset views (CB-451): live ones only, by table. Synchronous, as the
 * routes that read and save them are. Table names match without regard
 * to case, as SQLite's do.
 */
export interface ViewRepository {
    /** A table's live views, oldest first. */
    forTable(datasetId: string, table: string): StoredView[];
    get(datasetId: string, table: string, id: string): StoredView | undefined;
    insertNow(view: StoredView): void;
    /**
     * `insertNow` for a view an agent or a socio made: the count of what
     * agents hold for its owner (`countAgentMade`) and the insert are one
     * transaction. False, nothing written, when that is `limit` already.
     */
    insertCappedNow(view: StoredView, limit: number): boolean;
    /**
     * Saves a view's definition if it is still at `baseVersion`, at
     * `baseVersion + 1`; whether it saved. Never overwrites a newer one.
     */
    saveNow(
        id: string,
        change: Pick<StoredView, 'definition' | 'visibility' | 'updatedBy' | 'updatedAt'>,
        baseVersion: number,
    ): boolean;
    /** Soft-deletes a dataset's views with it. */
    deleteForDatasetNow(datasetId: string, stamp: DeletedStamp): void;
    /**
     * What agents and socios hold for a person on live datasets: views they
     * made (not deleted) plus drafts they wrote and the person hasn't replaced.
     */
    countAgentMade(userId: string): number;
    /** A person's drafts on a table. */
    draftsOf(datasetId: string, table: string, userId: string): StoredDraft[];
    saveDraftNow(draft: StoredDraft): void;
    /**
     * `saveDraftNow` for a draft an agent or a socio writes: one transaction
     * counts what agents hold for the person and writes. A draft that already
     * counts (agent-written) is replaced freely; any other (the person's own,
     * or none) takes a new place, so false, nothing written, when the limit
     * is reached.
     */
    saveDraftCappedNow(draft: StoredDraft, limit: number): boolean;
    /** Whether there was one. */
    deleteDraftNow(datasetId: string, table: string, viewId: string, userId: string): boolean;
    /** The view a person last opened on a table. */
    lastUsed(userId: string, datasetId: string, table: string): string | undefined;
    /** Records it, soon (never awaited). */
    usedSoon(userId: string, datasetId: string, table: string, viewId: string, at: number): void;
    /** The keys of the views a plugin's manifest declared that were created on a table (CB-451 follow-up). */
    declaredKeys(pluginId: string, datasetId: string, table: string): Set<string>;
    /** The view a plugin's declared key became on a table (factory-292), compared without regard to case. */
    declaredViewId(pluginId: string, datasetId: string, table: string, key: string): string | undefined;
    /**
     * Records a declared view's key, in the transaction that stores its
     * view: whether this record is the first (another runtime's wins).
     */
    claimDeclaredNow(record: DeclaredViewRecord): boolean;
}

/** A view a plugin's manifest declared, created once (`data_plugin_views`). */
export interface DeclaredViewRecord {
    pluginId: string;
    datasetId: string;
    tableName: string;
    viewKey: string;
    viewId: string;
    createdAt: number;
}

/**
 * A dataset's attachment namespace (CB-451, `data_dataset_files`): the
 * files uploaded to it. Its reads are synchronous, as the write checks
 * that read it are; its write is a unit of work of its own.
 */
export interface DatasetFileRepository {
    add(row: { datasetId: string; fileId: string; addedBy: string; addedAt: number }): Promise<void>;
    /** The ids of `fileIds` that are in the dataset's namespace. */
    within(datasetId: string, fileIds: readonly string[]): Set<string>;
}

/** A dataset a person shared with a plugin's pages (CB-452, step 15): read-only, revocable. */
export interface PluginGrant {
    id: string;
    userId: string;
    pluginId: string;
    datasetId: string;
    createdAt: number;
    revokedAt: number | null;
    revokedBy: string | null;
}

/** People's grants to plugins' pages; one live grant per person, plugin and dataset. Writes are units of work of their own. */
export interface PluginGrantRepository {
    /** Adds a live grant, or answers the live one already there. */
    grant(row: Omit<PluginGrant, 'revokedAt' | 'revokedBy'>): Promise<PluginGrant>;
    /** Revokes one live grant of the person's; whether it was live. */
    revoke(userId: string, id: string, at: number, by: string): Promise<boolean>;
    /** Revokes every live grant to the plugin (its uninstall); how many. */
    revokeForPlugin(pluginId: string, at: number, by: string): Promise<number>;
    /** The person's live grant of the dataset to the plugin, if any. */
    live(userId: string, pluginId: string, datasetId: string): PluginGrant | undefined;
    /** The person's live grants, oldest first; to one plugin when `pluginId` is given. */
    liveFor(userId: string, pluginId?: string): PluginGrant[];
}

export interface DataSpaceRepositories {
    datasets: DatasetRepository;
    grants: GrantRepository;
    files: FileRepository;
    audit: DataAuditLog;
    bindings: PluginBindingRepository;
    pluginGrants: PluginGrantRepository;
    budgets: PluginBudgetRepository;
    fields: FieldSettingRepository;
    apiTokens: DataApiTokenRepository;
    intakeTokens: IntakeTokenRepository;
    views: ViewRepository;
    datasetFiles: DatasetFileRepository;
}

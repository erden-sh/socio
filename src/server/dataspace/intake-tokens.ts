import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { DATA_TOKEN_PREFIX } from '@socio/foundation/actors/redact';
import { DataError } from '@socio/foundation/dataspace/data-error';
import type { DataTokenScope } from '@socio/foundation/http/app-env';
import { WORKSPACE_OWNER_ID } from '@socio/shared/data-types';
import {
    INTAKE_ATTACHMENTS_PER_ROW,
    INTAKE_ROWS_PER_MINUTE,
    INTAKE_ROWS_PER_MINUTE_MAX,
    INTAKE_ROWS_PER_REQUEST,
    INTAKE_TOKEN_DAYS_MAX,
    INTAKE_TOKEN_INFIX,
    intakeTokenActor,
    type CreatedIntakeToken,
    type IntakeAttachmentResult,
    type IntakeAttachmentType,
    type IntakeCard,
    type IntakeTarget,
    type IntakeTokenCreate,
    type IntakeTokenList,
    type IntakeTokenView,
} from '@socio/shared/dataspace/intake-tokens';
import { ISSUE_LABELS, type IssueLabel } from '@socio/shared/issues/issue-types';

import type {
    DueIntakeAttachment,
    IntakeAttachmentRow,
    IntakeCardRow,
    IntakeTokenRepository,
    IntakeTokenRow,
} from './domain/repositories.js';
import type { IntakeIntent, IntakeIntentInput } from './engine.js';
import { cardBody, cardTitle, intakeFileName, templateColumns } from './intake-cards.js';

const DAY_MS = 86_400_000;
/** How often a token's last use and counts are written (not on every request). */
const TOUCH_MS = 60_000;
/** How often a token's use is summed up in the workspace audit, at most. */
export const INTAKE_USE_SUMMARY_MS = 15 * 60_000;
/** A card's tries: the first at once, then after each of these. */
export const CARD_RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000, 60 * 60_000];
/** How long a repeat of an image waits for its first request's answer, from another runtime. */
export const ANSWER_WAIT_MS = 5000;
/** How long a runtime holds a card it is filing before another may. */
const CARD_LEASE_MS = 2 * 60_000;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
/** What an intake token's value starts with. */
export const INTAKE_TOKEN_PREFIX = `${DATA_TOKEN_PREFIX}${INTAKE_TOKEN_INFIX}`;

/** A line of the workspace audit about an intake token (`workspace_audit`). */
export interface IntakeTokenAuditLine {
    actor: string;
    action: 'create' | 'use' | 'revoke';
    targetKind: 'intake_token';
    targetId: string;
    detail: string;
}

/** Where cards go: the Improvements board, wired by the composition. */
export interface IntakeCardFiler {
    /**
     * Files one card as `makerId`; its id. `key` is the card's own id: a
     * second filing with it files nothing and answers the first one's id.
     * Throws when it can't.
     */
    file(card: {
        key: string;
        title: string;
        body: string;
        labels: IssueLabel[];
        makerId: string;
    }): Promise<{ issueId: string }>;
    /**
     * Puts an image on a filed card as `makerId`, through the board's own
     * attachments (its checks and limits); its attachment id. An image
     * with the same SHA-256 on the card already is that one, so a retry
     * after a crash adds nothing. Throws when it can't. Without it, images
     * wait.
     */
    attach?(file: {
        issueId: string;
        name: string;
        mediaType: IntakeAttachmentType;
        data: Uint8Array;
        sha256: string;
        makerId: string;
    }): Promise<{ attachmentId: string }>;
}

export interface IntakeTokensDeps {
    activeAdmin(userId: string): boolean;
    deactivatedSince(userId: string, at: number): boolean;
    userName(userId: string): string | null;
    audit(line: IntakeTokenAuditLine): void;
    /** The company's datasets no plugin is bound to, with their tables: what a token may be made for. */
    targets(): IntakeTarget[];
    /** A table's columns, for the template's placeholders. */
    columns(datasetId: string, table: string): string[];
    log(line: string): void;
}

interface UseTally {
    requests: number;
    rows: number;
    ignored: number;
    refused: number;
    since: number;
    unsavedRequests: number;
    unsavedRows: number;
    savedAt: number;
    summedAt: number;
}

/** What an intake token stands for once resolved: on `DataTokenScope.apiToken.intake`. */
export type IntakeScope = NonNullable<NonNullable<DataTokenScope['apiToken']>['intake']>;

/**
 * Admins' intake tokens: insert-only credentials for one table of one
 * company dataset, made in Settings, shown once, kept as SHA-256 hashes
 * in `data_intake_tokens`. A token resolves to a data API token scope with
 * no scopes (so no data API route takes it) and its one table
 * (`apiToken.intake`), which only the intake insert reads. Each request
 * reads its row: a revoke or an expiry holds at once, and a token whose
 * maker is no longer an active admin is revoked for good. With a card
 * setting, each new row files a card on the board, through an outbox
 * (`data_intake_cards`) retried a few times.
 */
export class IntakeTokens {
    private tallies = new Map<string, UseTally>();
    /** Images whose first request is still deciding its answer, here: settled when it has. */
    private answering = new Map<string, Promise<void>>();
    private filer?: IntakeCardFiler;
    private draining?: Promise<number>;
    private timer?: ReturnType<typeof setTimeout>;
    private closed = false;
    constructor(
        private repo: IntakeTokenRepository,
        private deps: IntakeTokensDeps,
    ) {}

    useFiler(filer: IntakeCardFiler) {
        this.filer = filer;
    }

    private view(row: IntakeTokenRow, targets = this.deps.targets()): IntakeTokenView {
        return {
            id: row.id,
            name: row.name,
            hint: row.hint,
            datasetId: row.datasetId,
            datasetName: targets.find((target) => target.id === row.datasetId)?.name ?? null,
            table: row.tableName,
            rowsPerMinute: row.rowsPerMinute,
            card: row.card ? (row.card as IntakeCard) : null,
            createdAt: row.createdAt,
            createdBy: row.createdBy,
            createdByName: this.deps.userName(row.createdBy),
            expiresAt: row.expiresAt,
            lastUsedAt: row.lastUsedAt,
            uses: row.uses,
            rowsAdded: row.rowsAdded,
            revokedAt: row.revokedAt,
            revokedBy: row.revokedBy,
        };
    }
    private requireAdmin(userId: string) {
        if (!this.deps.activeAdmin(userId)) {
            throw new DataError(
                'Only a workspace admin manages intake tokens.',
                403,
                'dataspace.intake_token_admin_required',
            );
        }
    }
    list(userId: string): IntakeTokenList {
        this.requireAdmin(userId);
        const targets = this.deps.targets();
        return {
            tokens: this.repo.all().map((row) => this.view(row, targets)),
            targets,
            labels: ISSUE_LABELS,
            rowsPerMinuteDefault: INTAKE_ROWS_PER_MINUTE,
            rowsPerMinuteMax: INTAKE_ROWS_PER_MINUTE_MAX,
            rowsPerRequest: INTAKE_ROWS_PER_REQUEST,
            daysMax: INTAKE_TOKEN_DAYS_MAX,
        };
    }
    create(userId: string, input: IntakeTokenCreate, now = Date.now()): CreatedIntakeToken {
        this.requireAdmin(userId);
        const name = input.name.trim();
        if (!name || name.length > 60) {
            throw new DataError('Name the token (1 to 60 characters).', 400, 'dataspace.token_name_length');
        }
        const target = this.deps.targets().find((entry) => entry.id === input.datasetId);
        if (!target) {
            throw new DataError(
                'Pick one of the company’s datasets no plugin is bound to: an intake token reaches no other.',
                404,
                'dataspace.intake_dataset_invalid',
            );
        }
        const table = target.tables.find((entry) => entry === input.table);
        if (!table) {
            throw new DataError(
                `“${target.name}” has no table “${input.table}”.`,
                404,
                'dataspace.dataset_table_not_found',
                { dataset: target.name, table: input.table },
            );
        }
        if (
            input.days !== undefined &&
            (!Number.isInteger(input.days) || input.days < 1 || input.days > INTAKE_TOKEN_DAYS_MAX)
        ) {
            throw new DataError(
                `An expiry is 1 to ${INTAKE_TOKEN_DAYS_MAX} days, or none.`,
                400,
                'dataspace.intake_token_days',
                { max: INTAKE_TOKEN_DAYS_MAX },
            );
        }
        const budget = input.rowsPerMinute ?? INTAKE_ROWS_PER_MINUTE;
        if (!Number.isInteger(budget) || budget < 1 || budget > INTAKE_ROWS_PER_MINUTE_MAX) {
            throw new DataError(
                `A token’s budget is a whole number of rows a minute, 1 to ${INTAKE_ROWS_PER_MINUTE_MAX}.`,
                400,
                'dataspace.intake_token_budget',
                { max: INTAKE_ROWS_PER_MINUTE_MAX },
            );
        }
        let card: IntakeCard | null = null;
        if (input.card) {
            const columns = new Set(this.deps.columns(target.id, table).map((column) => column.toLowerCase()));
            const unknown = templateColumns(input.card.titleTemplate).filter(
                (column) => !columns.has(column.toLowerCase()),
            );
            if (unknown.length) {
                throw new DataError(
                    `The title names no column “${unknown[0]}” of “${table}”.`,
                    400,
                    'dataspace.card_title_column_unknown',
                    { column: unknown[0]!, table },
                );
            }
            card = {
                titleTemplate: input.card.titleTemplate.trim(),
                ...(input.card.labels?.length ? { labels: [...new Set(input.card.labels)] } : {}),
            };
        }
        const secret = randomBytes(32).toString('base64url');
        const token = `${INTAKE_TOKEN_PREFIX}${secret}`;
        const row: IntakeTokenRow = {
            id: randomUUID(),
            name,
            hint: secret.slice(0, 6),
            hash: digest(token),
            datasetId: target.id,
            tableName: table,
            rowsPerMinute: budget,
            card,
            createdBy: userId,
            createdAt: now,
            expiresAt: input.days ? now + input.days * DAY_MS : null,
            lastUsedAt: null,
            uses: 0,
            rowsAdded: 0,
            revokedAt: null,
            revokedBy: null,
        };
        this.repo.insertNow(row);
        this.deps.audit({
            actor: userId,
            action: 'create',
            targetKind: 'intake_token',
            targetId: row.id,
            detail: `“${name}”: insert into ${target.name}.${table}; ${input.days ? `${input.days} day(s)` : 'no expiry'}; ${budget} rows a minute${card ? '; a board card per new row' : ''}`,
        });
        return { intakeToken: this.view(row), token };
    }
    revoke(userId: string, id: string, now = Date.now()): IntakeTokenView {
        this.requireAdmin(userId);
        const row = this.repo.byId(id);
        if (!row) {
            throw new DataError('Token not found.', 404, 'dataspace.token_not_found');
        }
        if (this.repo.revokeNow(id, now, userId)) {
            this.end(row, userId, 'revoked', now);
        }
        return this.view(this.repo.byId(id)!);
    }
    private end(row: IntakeTokenRow, by: string, why: string, now: number) {
        this.summarize(row.id, now, true);
        this.tallies.delete(row.id);
        this.deps.audit({
            actor: by,
            action: 'revoke',
            targetKind: 'intake_token',
            targetId: row.id,
            detail: `“${row.name}” ${why}`,
        });
    }
    /** Revokes every live intake token a person made, for good; their names. */
    revokeMadeBy(userId: string, by: string, why: string, now = Date.now()): string[] {
        return this.repo.revokeMadeByNow(userId, now, by).map((row) => {
            this.end(row, by, `revoked: ${why}`, now);
            return row.name;
        });
    }
    /** Revokes, for good, every live token whose maker is not an active admin now. */
    revokeWhereMakerInactive(now = Date.now()): string[] {
        const makers = new Set(
            this.repo
                .all()
                .filter((row) => row.revokedAt === null && !this.deps.activeAdmin(row.createdBy))
                .map((row) => row.createdBy),
        );
        return [...makers].flatMap((maker) =>
            this.revokeMadeBy(maker, 'system', 'its maker is no longer an active admin', now),
        );
    }
    /**
     * The scope a live token stands for: a data API token's with no scopes
     * (no data route takes it) and its one table. Not revoked, not expired,
     * its maker still an active admin (else revoked for good, by the system).
     */
    resolve(token: string | undefined, now = Date.now()): DataTokenScope | undefined {
        if (!token?.startsWith(INTAKE_TOKEN_PREFIX)) {
            return undefined;
        }
        const row = this.repo.byHash(digest(token));
        if (!row || row.revokedAt !== null || (row.expiresAt !== null && row.expiresAt <= now)) {
            return undefined;
        }
        if (!this.deps.activeAdmin(row.createdBy) || this.deps.deactivatedSince(row.createdBy, row.createdAt)) {
            if (this.repo.revokeNow(row.id, now, 'system')) {
                this.end(row, 'system', 'revoked: whoever made it is no longer an active admin', now);
            }
            return undefined;
        }
        return {
            userId: WORKSPACE_OWNER_ID,
            dotId: '',
            purpose: 'api',
            session: `intake-token:${row.id}`,
            apiToken: {
                id: row.id,
                createdBy: row.createdBy,
                scopes: [],
                statementsPerMinute: row.rowsPerMinute,
                intake: { datasetId: row.datasetId, table: row.tableName, name: row.name },
            },
            // An expiry for the scope's type; the row decides on every request.
            expiresAt: row.expiresAt ?? Number.MAX_SAFE_INTEGER,
        };
    }
    /** Counts one request, once answered: rows added and ignored, and its summary line at most every 15 minutes. */
    used(id: string, outcome: { status: number; inserted: number; ignored: number }, now = Date.now()) {
        let tally = this.tallies.get(id);
        if (!tally) {
            tally = {
                requests: 0,
                rows: 0,
                ignored: 0,
                refused: 0,
                since: now,
                unsavedRequests: 0,
                unsavedRows: 0,
                savedAt: 0,
                summedAt: 0,
            };
            this.tallies.set(id, tally);
        }
        tally.requests++;
        tally.unsavedRequests++;
        tally.rows += outcome.inserted;
        tally.unsavedRows += outcome.inserted;
        tally.ignored += outcome.ignored;
        if (outcome.status >= 400) {
            tally.refused++;
        }
        if (tally.savedAt + TOUCH_MS <= now) {
            this.save(id, tally, now);
        }
        if (tally.summedAt + INTAKE_USE_SUMMARY_MS <= now) {
            this.summarize(id, now);
        }
    }
    private save(id: string, tally: UseTally, now: number) {
        this.repo.recordUse(id, now, tally.unsavedRequests, tally.unsavedRows);
        tally.unsavedRequests = 0;
        tally.unsavedRows = 0;
        tally.savedAt = now;
    }
    private summarize(id: string, now: number, final = false) {
        const tally = this.tallies.get(id);
        if (!tally) {
            return;
        }
        if (tally.unsavedRequests || tally.unsavedRows) {
            this.save(id, tally, now);
        }
        if (!tally.requests) {
            return;
        }
        const row = this.repo.byId(id);
        this.deps.audit({
            actor: intakeTokenActor(id),
            action: 'use',
            targetKind: 'intake_token',
            targetId: id,
            detail: `${row ? `“${row.name}”, made by ${row.createdBy}: ` : ''}${tally.requests} request(s) since ${new Date(tally.since).toISOString()}: ${tally.rows} row(s) added, ${tally.ignored} already there, ${tally.refused} refused${final ? '; its last' : ''}`,
        });
        Object.assign(tally, { requests: 0, rows: 0, ignored: 0, refused: 0, since: now, summedAt: now });
    }
    /** Writes every pending summary (shutdown, tests). */
    flush(now = Date.now()) {
        for (const id of this.tallies.keys()) {
            this.summarize(id, now);
        }
    }

    // ---- cards ------------------------------------------------------------

    /**
     * What an insert keeps for each row it adds, in the row's own
     * transaction (`_intake_cards` in the dataset file): the card, rendered
     * from the row as sent. Undefined for a token without a card setting.
     */
    cardIntent(
        token: { id: string; createdBy: string },
        where: { dataset: string; table: string; key?: readonly string[] },
    ): ((row: Record<string, unknown>, rowid: number, rowKey?: string) => IntakeIntentInput) | undefined {
        const stored = this.repo.byId(token.id);
        const card = stored?.card as IntakeCard | null | undefined;
        if (!stored || !card) {
            return undefined;
        }
        return (row, rowid, rowKey) => {
            const rowRef = where.key?.length
                ? where.key.map((name) => `${name} ${String(row[name])}`).join(', ')
                : `rowid ${rowid}`;
            return {
                key: randomUUID(),
                tokenId: token.id,
                rowRef,
                card: {
                    createdBy: token.createdBy,
                    title: cardTitle(card.titleTemplate, row, `New row in ${where.table}`),
                    body: cardBody({ row, dataset: where.dataset, table: where.table, rowRef, token: stored.name }),
                    labels: card.labels ?? [],
                    // The row, for its images (`attach`): by its one-column primary key.
                    table: where.table,
                    ...(rowKey === undefined ? {} : { rowKey }),
                },
            };
        };
    }
    /**
     * Takes the cards a dataset file kept into the outbox (by their key: a
     * card relayed twice is added once), then files them in the background.
     * The keys it holds now, for the file to mark relayed.
     */
    acceptIntents(datasetId: string, intents: readonly IntakeIntent[], now = Date.now()): string[] {
        const rows = intents.flatMap((intent): IntakeCardRow[] => {
            const card = intent.card as {
                createdBy?: unknown;
                title?: unknown;
                body?: unknown;
                labels?: unknown;
                table?: unknown;
                rowKey?: unknown;
            };
            if (typeof card.createdBy !== 'string' || typeof card.title !== 'string' || typeof card.body !== 'string') {
                this.deps.log(
                    `Data space: an intake card kept in a dataset is unreadable; it is skipped (${intent.key}).`,
                );
                return [];
            }
            return [
                {
                    id: intent.key,
                    datasetId,
                    tokenId: intent.tokenId,
                    createdBy: card.createdBy,
                    title: card.title,
                    body: card.body,
                    labels: Array.isArray(card.labels) ? card.labels.filter((label) => typeof label === 'string') : [],
                    attempts: 0,
                    nextAt: now,
                    claimedAt: null,
                    filedIssueId: null,
                    doneAt: null,
                    failedAt: null,
                    lastError: null,
                    createdAt: intent.createdAt,
                    tableName: typeof card.table === 'string' ? card.table : null,
                    rowKey: typeof card.rowKey === 'string' ? card.rowKey : null,
                },
            ];
        });
        if (this.repo.queueCardsNow(rows)) {
            void this.drainCards().catch(() => undefined);
        }
        // An unreadable one is marked too: it would never read better.
        return intents.map((intent) => intent.key);
    }
    /**
     * Files the cards that are due, one at a time; a failure is tried again
     * later (`CARD_RETRY_MS`), then given up and logged. How many it filed.
     * One drain at a time per runtime; the claim keeps two runtimes apart,
     * and the filing key keeps a card from being filed twice (a crash after
     * filing, before it was marked filed, files nothing new on the next try).
     */
    drainCards(now?: number): Promise<number> {
        this.draining ??= this.drainOnce(now ?? Date.now()).finally(() => {
            this.draining = undefined;
            this.scheduleNext();
        });
        return this.draining;
    }
    private async drainOnce(now: number): Promise<number> {
        const filer = this.filer;
        if (!filer) {
            return 0;
        }
        let filed = 0;
        for (const card of this.repo.claimDueCardsNow(now, CARD_LEASE_MS, 50)) {
            try {
                const { issueId } = await filer.file({
                    key: card.id,
                    title: card.title,
                    body: card.body,
                    labels: card.labels.filter((label): label is IssueLabel =>
                        (ISSUE_LABELS as readonly string[]).includes(label),
                    ),
                    makerId: card.createdBy,
                });
                this.repo.cardFiledNow(card.id, Date.now(), issueId);
                filed++;
            } catch (error) {
                this.failed(card, error);
            }
        }
        // Then the images of filed cards: those just filed included.
        await this.drainAttachments(now);
        return filed;
    }
    /** Records a failed try: when it is tried again, or given up. */
    private failed(card: IntakeCardRow, error: unknown) {
        const attempts = card.attempts + 1;
        const wait = CARD_RETRY_MS[attempts - 1];
        const why = error instanceof Error ? error.message : 'failed';
        const now = Date.now();
        this.repo.cardFailedNow(card.id, attempts, why, wait === undefined ? 'failed' : { at: now + wait }, now);
        this.deps.log(
            wait === undefined
                ? `Data space: an intake token's board card could not be filed after ${attempts} tries; its row is kept (card ${card.id}).`
                : `Data space: an intake token's board card could not be filed (try ${attempts}); it is tried again in ${Math.round(wait / 1000)} s; its row is kept.`,
        );
    }
    /**
     * The timer for the next card due in this process: at the earliest
     * pending `nextAt` (or claim lapse), at least a second away. The hourly
     * tick catches what a restart left.
     */
    private scheduleNext() {
        if (this.closed || !this.filer) {
            return;
        }
        const card = this.repo.nextCardAt(CARD_LEASE_MS);
        const image = this.filer.attach ? this.repo.nextAttachmentAt(CARD_LEASE_MS) : undefined;
        const next = card === undefined ? image : image === undefined ? card : Math.min(card, image);
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        if (next === undefined) {
            return;
        }
        this.timer = setTimeout(
            () => {
                this.timer = undefined;
                void this.drainCards().catch(() => undefined);
            },
            Math.max(1000, next - Date.now()),
        );
        this.timer.unref?.();
    }
    // ---- images on cards ---------------------------------------------------

    /**
     * Adds an image to the card this token filed for a row of its table (by
     * the row's one-column primary key, as stored): once per row and
     * SHA-256 (a repeat answers exactly what the first one got, 200), at
     * most `INTAKE_ATTACHMENTS_PER_ROW` a row. On the card at once when it
     * is filed; else kept, and put on it once it is (`drainCards`), tried
     * again as cards are.
     *
     * Which card: a row key that has had exactly one card ever, by any
     * token, the outbox's and those still `waiting` in the dataset file
     * counted once each by id. More than one (the row deleted and added
     * again under its key, by any token) is 409 `attachment_key_reused`:
     * key reuse isn't supported for images, so no image can reach a card
     * of another row. That one card must be this token's (else 409
     * `attachment_no_card`), and in the outbox (else 503, not ready yet).
     */
    async attach(
        input: {
            token: { id: string; createdBy: string };
            datasetId: string;
            table: string;
            rowKey: string;
            /** Its cards still in the dataset file, not yet in the outbox. */
            waiting: ReadonlyArray<{ key: string; tokenId: string }>;
            data: Uint8Array;
            mediaType: IntakeAttachmentType;
            fileName?: string;
        },
        now = Date.now(),
    ): Promise<{ status: 200 | 201; body: IntakeAttachmentResult }> {
        // The card first: before a repeat or the count says anything about the row.
        const filed = this.repo.cardsForKey(input.datasetId, input.table, input.rowKey);
        const ids = new Set([...filed.map((one) => one.id), ...input.waiting.map((one) => one.key)]);
        if (ids.size > 1) {
            throw new DataError(
                'This row’s key has had more than one board card, so images can’t be added to it.',
                409,
                'dataspace.attachment_key_reused',
            );
        }
        const card = filed[0];
        const owner = card?.tokenId ?? input.waiting[0]?.tokenId;
        if (owner !== input.token.id) {
            throw new DataError('This row has no board card to add images to.', 409, 'dataspace.attachment_no_card');
        }
        if (!card) {
            throw new DataError(
                'This row’s board card isn’t ready yet; try again in a minute.',
                503,
                'dataspace.attachment_card_not_ready',
            );
        }
        const sha256 = createHash('sha256').update(input.data).digest('hex');
        // On the key's one card: once per image.
        const first = this.repo.attachmentBySha(card.id, sha256);
        if (first) {
            return { status: 200, body: { id: first.id, sha256, card: await this.answerOf(first) } };
        }
        const limit = () =>
            new DataError(
                `A row can have at most ${INTAKE_ATTACHMENTS_PER_ROW} images.`,
                409,
                'dataspace.attachment_limit',
                { max: INTAKE_ATTACHMENTS_PER_ROW },
            );
        const count = this.repo.attachmentCount(card.id);
        if (count >= INTAKE_ATTACHMENTS_PER_ROW) {
            throw limit();
        }
        const filer = this.filer;
        const issueId = filer?.attach ? card.filedIssueId : null;
        const row: IntakeAttachmentRow = {
            id: randomUUID(),
            tokenId: input.token.id,
            datasetId: input.datasetId,
            tableName: input.table,
            rowKey: input.rowKey,
            cardId: card.id,
            sha256,
            name: intakeFileName(input.fileName, count + 1, input.mediaType),
            mediaType: input.mediaType,
            size: input.data.byteLength,
            data: input.data,
            // Set once this request knows it (`answer`): a repeat meanwhile waits for it.
            answer: null,
            createdBy: input.token.createdBy,
            createdAt: now,
            attempts: 0,
            nextAt: now,
            // Held by this request while it puts it on the card.
            claimedAt: issueId ? now : null,
            issueAttachmentId: null,
            attachedAt: null,
            failedAt: null,
            lastError: null,
        };
        let settled!: () => void;
        this.answering.set(row.id, new Promise<void>((resolve) => (settled = resolve)));
        try {
            if (!this.repo.addAttachmentNow(row, INTAKE_ATTACHMENTS_PER_ROW)) {
                // Another request added it, or the row's last free place, meanwhile.
                const raced = this.repo.attachmentBySha(card.id, sha256);
                if (raced) {
                    return { status: 200, body: { id: raced.id, sha256, card: await this.answerOf(raced) } };
                }
                throw limit();
            }
            let state: IntakeAttachmentResult['card'] = 'pending';
            if (issueId) {
                try {
                    const { attachmentId } = await filer!.attach!({
                        issueId,
                        name: row.name,
                        mediaType: input.mediaType,
                        data: input.data,
                        sha256,
                        makerId: row.createdBy,
                    });
                    this.repo.attachmentDoneNow(row.id, Date.now(), attachmentId);
                    state = 'attached';
                } catch (error) {
                    this.attachFailed(row, error);
                    this.scheduleNext();
                }
            } else {
                // Its card may be due now: filing it puts this image on it too.
                void this.drainCards().catch(() => undefined);
            }
            return { status: 201, body: { id: row.id, sha256, card: this.answer(row.id, state) } };
        } finally {
            this.answering.delete(row.id);
            settled();
        }
    }
    /** Sets an image's answer unless one is set already; the one that stands. */
    private answer(id: string, state: IntakeAttachmentResult['card']) {
        return this.repo.answerNow(id, state) ?? state;
    }
    /**
     * What a repeat of an image answers: its first request's answer, once
     * that request has set it. While it is still at the board, the repeat
     * waits for it (in this runtime, for its promise; in another, a few
     * seconds); one that never sets it (a crash) is settled by the repeat,
     * from where the image is now. Set once, it never changes.
     */
    private async answerOf(image: IntakeAttachmentRow): Promise<IntakeAttachmentResult['card']> {
        if (image.answer) {
            return image.answer;
        }
        const until = Date.now() + ANSWER_WAIT_MS;
        for (;;) {
            const busy = this.answering.get(image.id);
            await (busy ?? new Promise((resolve) => setTimeout(resolve, 100)));
            const now = this.repo.attachmentById(image.id);
            if (now?.answer) {
                return now.answer;
            }
            if (!busy && Date.now() >= until) {
                return this.answer(image.id, now?.attachedAt ? 'attached' : 'pending');
            }
        }
    }
    /** Puts the images due on their filed cards, one at a time; a failure is tried again later. */
    private async drainAttachments(now: number) {
        const filer = this.filer;
        if (!filer?.attach) {
            return;
        }
        for (const image of this.repo.claimDueAttachmentsNow(now, CARD_LEASE_MS, 50)) {
            try {
                if (!image.data) {
                    throw new Error('its bytes are gone');
                }
                const { attachmentId } = await filer.attach({
                    issueId: image.issueId,
                    name: image.name,
                    mediaType: image.mediaType as IntakeAttachmentType,
                    data: image.data,
                    sha256: image.sha256,
                    makerId: image.createdBy,
                });
                this.repo.attachmentDoneNow(image.id, Date.now(), attachmentId);
            } catch (error) {
                this.attachFailed(image, error);
            }
        }
    }
    /** Records a failed try at putting an image on its card: when it is tried again, or given up. */
    private attachFailed(image: IntakeAttachmentRow | DueIntakeAttachment, error: unknown) {
        const attempts = image.attempts + 1;
        const wait = CARD_RETRY_MS[attempts - 1];
        const why = error instanceof Error ? error.message : 'failed';
        const now = Date.now();
        this.repo.attachmentFailedNow(image.id, attempts, why, wait === undefined ? 'failed' : { at: now + wait }, now);
        this.deps.log(
            wait === undefined
                ? `Data space: an intake image could not be put on its board card after ${attempts} tries; it is kept (image ${image.id}).`
                : `Data space: an intake image could not be put on its board card (try ${attempts}); it is tried again in ${Math.round(wait / 1000)} s.`,
        );
    }
    /** A row's images, for tests. */
    attachmentsOf(datasetId: string, table: string, rowKey: string) {
        return this.repo.attachmentsOf(datasetId, table, rowKey);
    }
    /** A token's cards, for tests. */
    cards(tokenId: string) {
        return this.repo.cardsOf(tokenId);
    }
    close() {
        this.closed = true;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
    }
}

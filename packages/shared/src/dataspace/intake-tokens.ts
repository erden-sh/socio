import { z } from 'zod';

import { ISSUE_LABELS, type IssueLabel } from '../issues/issue-types.js';

/**
 * Intake tokens: a narrower, longer-lived kind of data API token, for an
 * outside form (a website's Worker) that adds rows to one company table.
 * Made by a workspace admin in Settings → Data API. Each one may only
 * insert rows into its one table of one company dataset (no reads,
 * updates, deletes or schema). A row whose key is already there is ignored,
 * never overwritten. It lives until revoked, or an optional expiry, and
 * stops when its maker stops being an active admin. Optionally, each new
 * row files a card on the Improvements board, and the token may add images
 * to the card of a row its table holds.
 */

/** Where admins list, make and revoke them. */
export const INTAKE_TOKENS_PATH = '/api/data/intake-tokens';
/** What a token's value starts with after the data token prefix (`cbdt_in_…`). */
export const INTAKE_TOKEN_INFIX = 'in_';
/** Rows one request may send. */
export const INTAKE_ROWS_PER_REQUEST = 25;
/** Rows a token may add a minute unless the admin sets its own, and the most it may be given. */
export const INTAKE_ROWS_PER_MINUTE = 60;
export const INTAKE_ROWS_PER_MINUTE_MAX = 6000;
/** An optional expiry, in days. */
export const INTAKE_TOKEN_DAYS_MAX = 3650;
/** The card title template's longest form, and a card title's. */
export const INTAKE_TITLE_TEMPLATE_MAX = 200;

/** Who an intake token's rows are recorded as: in row history and the data audit, as a data API token's. */
export const intakeTokenActor = (id: string) => `token:${id}`;

/** A board card for each new row: its title template (`{column}` placeholders) and labels. */
export const intakeCardSchema = z
    .object({
        titleTemplate: z.string().trim().min(3).max(INTAKE_TITLE_TEMPLATE_MAX),
        labels: z.array(z.enum(ISSUE_LABELS)).max(ISSUE_LABELS.length).optional(),
    })
    .strict();
export type IntakeCard = z.infer<typeof intakeCardSchema>;

/** `POST /api/data/intake-tokens`. */
export const intakeTokenCreateBody = z
    .object({
        name: z.string().trim().min(1).max(60),
        datasetId: z.string().min(1).max(100),
        table: z.string().min(1).max(63),
        /** Days until it stops; none: until revoked. */
        days: z.number().int().min(1).max(INTAKE_TOKEN_DAYS_MAX).optional(),
        rowsPerMinute: z.number().int().min(1).max(INTAKE_ROWS_PER_MINUTE_MAX).optional(),
        card: intakeCardSchema.optional(),
    })
    .strict();
export type IntakeTokenCreate = z.input<typeof intakeTokenCreateBody>;

/** `POST /api/data/datasets/:id/tables/:table/rows` with an intake token. */
export const intakeRowsBody = z
    .object({
        rows: z.array(z.record(z.string(), z.unknown())).min(1),
        /** The table's unique key: a row whose key is there already is ignored. */
        key: z.array(z.string().min(1).max(63)).min(1).max(8).optional(),
    })
    .strict();

/** What an intake insert answers: each row, by its index, new or already there. */
export interface IntakeInsertResult {
    status: 'done';
    dataset: string;
    table: string;
    inserted: number[];
    existing: number[];
}

/**
 * `POST /api/data/datasets/:id/tables/:table/rows/:key/attachments` with an
 * intake token: an image for the board card of a row its table holds, by
 * the row's one-column primary key. The raw bytes are the body.
 */
export const INTAKE_ATTACHMENT_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type IntakeAttachmentType = (typeof INTAKE_ATTACHMENT_TYPES)[number];
/** Images one row may have. */
export const INTAKE_ATTACHMENTS_PER_ROW = 5;
/** The optional header naming the file, and its longest form once cleaned. */
export const INTAKE_FILE_NAME_HEADER = 'x-file-name';
export const INTAKE_FILE_NAME_MAX = 120;

/** What an intake attachment answers: 201 when new, 200 with the first answer when sent again. */
export interface IntakeAttachmentResult {
    id: string;
    /** The image's SHA-256, in hex: with its row, what makes a repeat a repeat. */
    sha256: string;
    /** On the row's card already, or kept until the card is filed. */
    card: 'attached' | 'pending';
}

export interface IntakeTokenView {
    id: string;
    name: string;
    /** The value's first characters after `cbdt_in_`, to tell tokens apart. */
    hint: string;
    datasetId: string;
    /** The dataset's name now; null once it is gone. */
    datasetName: string | null;
    table: string;
    rowsPerMinute: number;
    card: IntakeCard | null;
    createdAt: number;
    createdBy: string;
    createdByName: string | null;
    /** Null: until revoked. */
    expiresAt: number | null;
    lastUsedAt: number | null;
    uses: number;
    rowsAdded: number;
    revokedAt: number | null;
    revokedBy: string | null;
}

/** A company dataset an intake token may be made for, with its tables. */
export interface IntakeTarget {
    id: string;
    name: string;
    tables: string[];
}

/** `GET /api/data/intake-tokens`. */
export interface IntakeTokenList {
    tokens: IntakeTokenView[];
    /** The company's datasets no plugin is bound to, with their tables. */
    targets: IntakeTarget[];
    /** The labels a card may carry. */
    labels: readonly IssueLabel[];
    rowsPerMinuteDefault: number;
    rowsPerMinuteMax: number;
    rowsPerRequest: number;
    daysMax: number;
}

/** `POST /api/data/intake-tokens`: the token, whose value is shown this once. */
export interface CreatedIntakeToken {
    intakeToken: IntakeTokenView;
    token: string;
}

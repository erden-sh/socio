/**
 * The board card an intake token files for each new row: its title from
 * the token's template (`{column}` placeholders), and a body listing the
 * row's columns. Row values come from outside (a website form): every one
 * is treated as untrusted text, stripped of control characters, capped,
 * and escaped for the board's Markdown (and the HTML under it).
 */

import { INTAKE_FILE_NAME_MAX, type IntakeAttachmentType } from '@socio/shared/dataspace/intake-tokens';

/** The longest value a card shows, and how many columns it lists. */
export const CARD_VALUE_MAX = 300;
export const CARD_COLUMNS_MAX = 40;
/** The board's limits on a title and a body (issues/store.ts). */
const TITLE_MIN = 3;
const TITLE_MAX = 200;
const BODY_MAX = 20_000;

/** `{column}`: a placeholder in a title template (a SQLite column name). */
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]{0,62})\}/g;

/** The columns a template names, in order, once each. */
export const templateColumns = (template: string) => [
    ...new Set([...template.matchAll(PLACEHOLDER)].map((match) => match[1]!)),
];

// oxlint-disable-next-line no-control-regex -- control characters are what this removes
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g;

/** A value as one line of plain text: no control or direction characters, spaces collapsed, capped. */
export function plainValue(value: unknown, max = CARD_VALUE_MAX): string {
    if (value === null || value === undefined) {
        return '';
    }
    const text =
        typeof value === 'string'
            ? value
            : typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint'
              ? String(value)
              : (JSON.stringify(value) ?? '');
    const flat = text.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * Plain text made safe for the board's Markdown: every character Markdown
 * or its inline HTML could read as syntax is escaped with a backslash, so
 * a value shows as typed and never as a link, an image, a heading, a list,
 * emphasis or a tag.
 */
export const escapeMarkdown = (text: string) => text.replace(/[\\`*_{}[\]()#+\-.!|<>~&"'=:@/]/g, (char) => `\\${char}`);

/** The card's title: the template with each `{column}` the row's value, or a dash when it has none. */
export function cardTitle(template: string, row: Record<string, unknown>, fallback: string): string {
    const rendered = plainValue(
        template.replace(PLACEHOLDER, (_, column: string) => plainValue(row[column], 120) || '—'),
        TITLE_MAX,
    );
    return rendered.replace(/[—\s]/g, '').length >= TITLE_MIN ? rendered : plainValue(fallback, TITLE_MAX);
}

/** The card's body: the row's columns as a short list, then where the row is. */
export function cardBody(input: {
    row: Record<string, unknown>;
    dataset: string;
    table: string;
    rowRef: string;
    token: string;
}): string {
    const entries = Object.entries(input.row);
    const lines = entries.slice(0, CARD_COLUMNS_MAX).map(([column, value]) => {
        const text = plainValue(value);
        // A column name as code: a SQLite identifier, which has no backtick.
        const name = plainValue(column, 63).replace(/`/g, "'");
        return `- \`${name}\`: ${text ? escapeMarkdown(text) : '—'}`;
    });
    if (entries.length > CARD_COLUMNS_MAX) {
        lines.push(`- …and ${entries.length - CARD_COLUMNS_MAX} more column(s)`);
    }
    const body = [
        ...lines,
        '',
        `Row ${escapeMarkdown(plainValue(input.rowRef, 200))} in ${escapeMarkdown(plainValue(input.table, 63))}, dataset ${escapeMarkdown(plainValue(input.dataset, 80))}.`,
        '',
        `Filed for the intake token ${escapeMarkdown(plainValue(input.token, 60))}.`,
    ].join('\n');
    return body.length > BODY_MAX ? `${body.slice(0, BODY_MAX - 1)}…` : body;
}

/** What a file name loses: control, line and direction characters, and the quote. */
// oxlint-disable-next-line no-control-regex -- control characters are what this removes
const NAME_STRIP = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069"]+/g;
/** An intake image's extension, and the ones its name may already end in. */
const EXTENSION: Record<IntakeAttachmentType, string[]> = {
    'image/png': ['png'],
    'image/jpeg': ['jpg', 'jpeg'],
    'image/webp': ['webp'],
};

/**
 * An intake image's name on the card, from its optional `X-File-Name`
 * (percent-encoded UTF-8 is decoded): no folders, no control or direction
 * characters, spaces collapsed, ending in an extension of its type (added
 * when it doesn't), at most 120 characters. `screenshot-<n>.<ext>` when
 * none is sent or nothing is left.
 */
export function intakeFileName(sent: string | undefined, n: number, type: IntakeAttachmentType): string {
    const extensions = EXTENSION[type];
    const fallback = `screenshot-${n}.${extensions[0]}`;
    let text = sent ?? '';
    try {
        text = decodeURIComponent(text);
    } catch {
        // Not percent-encoded: taken as sent.
    }
    const base = text
        .split(/[\\/]/)
        .pop()!
        .replace(NAME_STRIP, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[.\s]+/, '');
    const dot = base.lastIndexOf('.');
    const named = dot > 0 && extensions.includes(base.slice(dot + 1).toLowerCase());
    const suffix = named ? base.slice(dot) : `.${extensions[0]}`;
    const stem = [...(named ? base.slice(0, dot) : base)]
        .slice(0, INTAKE_FILE_NAME_MAX - suffix.length)
        .join('')
        .trim();
    return stem ? `${stem}${suffix}` : fallback;
}

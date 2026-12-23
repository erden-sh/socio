/**
 * How many rows a model should write in one call (socio-133). A tool's hard
 * limit (a thousand rows) is far more than a small model's reply can hold:
 * one that reads "up to 1000 per call" as "all of it in one call" runs out of
 * output tokens before the call ends. The suggestion comes from the reply's
 * room (its output tokens), leaving about half of it for reasoning and text.
 */

/** A row's rough cost in a call's arguments, room for reasoning included. */
const TOKENS_PER_ROW = 100;
/** The fewest rows a batch suggests, however small the reply. */
const MIN_BATCH_ROWS = 10;
/** The most, however large: a bigger batch saves little and risks more. */
const MAX_BATCH_ROWS = 50;
/** The suggestion when the reply's room is not known. */
export const DEFAULT_BATCH_ROWS = 40;

/** Rows per call for a reply of `outputTokens`, within `max` (the tool's own limit). */
export function batchRows(outputTokens?: number, max = Infinity) {
    const rows =
        outputTokens && outputTokens > 0
            ? Math.min(MAX_BATCH_ROWS, Math.max(MIN_BATCH_ROWS, Math.floor(outputTokens / TOKENS_PER_ROW)))
            : DEFAULT_BATCH_ROWS;
    return Math.max(1, Math.min(rows, max));
}

/**
 * What the model is told when a reply hit the length limit before it made
 * any call: take smaller steps.
 */
export const smallerStepsNote = (rows: number) =>
    `Your last reply hit the model’s length limit before it made any tool call, so nothing ran. Take smaller steps: make one tool call at a time, keep text short, and write rows in batches of about ${rows} per call (data_insert or data_upsert several times for hundreds of rows).`;

/**
 * Every `outcome` a socio's own tool may answer with, and whether the tool
 * then did what its step in a chat says ("Filed on the board"). A refusal
 * did nothing, and says why in `message`: the step shows as failed. Socio's
 * `defineTool` takes no other word, so a new one is put on a side here.
 */
export const TOOL_OUTCOMES = {
    // The board: items, votes, comments, requests, subscriptions.
    already_requested: 'done',
    already_triggered: 'done',
    already_voted: 'done',
    already_watching: 'done',
    cancelled: 'done',
    commented: 'done',
    created: 'done',
    edited: 'done',
    filed: 'done',
    merged: 'done',
    not_voted: 'done',
    subscribed: 'done',
    unchanged: 'done',
    updated: 'done',
    voted: 'done',
    withdrawn: 'done',
    // Nothing is filed, or set as a goal, until the person says it's another one.
    possible_duplicates: 'refused',
    // Notifications: they are looking at the chat, or using Socio.
    present: 'done',
    sent: 'done',
    shown_in_app: 'done',
    unreachable: 'refused',
    // A room's handoff, an inline chart.
    formatted: 'done',
    handed_off: 'done',
    // Any tool's.
    found: 'done',
    conflict: 'refused',
    error: 'refused',
    forbidden: 'refused',
    invalid: 'refused',
    not_found: 'refused',
    rate_limited: 'refused',
    refused: 'refused',
} as const satisfies Record<string, 'done' | 'refused'>;

export type ToolOutcome = keyof typeof TOOL_OUTCOMES;
export type ToolRefusal = {
    [Word in ToolOutcome]: (typeof TOOL_OUTCOMES)[Word] extends 'refused' ? Word : never;
}[ToolOutcome];

/** The `status` of an answer that did nothing: `denied` is an approval's, by the automatic review. */
const REFUSED_STATUSES = ['error', 'failed', 'denied', 'refused'] as const;
export type RefusedStatus = (typeof REFUSED_STATUSES)[number];
/** The `status` of an answer whose approval was given, so what it asked for is done. */
export type ApprovedStatus = 'approved' | 'created' | 'saved';

/** Whether an answer says that its tool did nothing, by its `outcome` or its `status`. */
export const refusedAnswer = ({ outcome, status }: { outcome?: unknown; status?: unknown }): boolean =>
    REFUSED_STATUSES.some((refused) => refused === status) ||
    (typeof outcome === 'string' &&
        Object.hasOwn(TOOL_OUTCOMES, outcome) &&
        TOOL_OUTCOMES[outcome as ToolOutcome] === 'refused');

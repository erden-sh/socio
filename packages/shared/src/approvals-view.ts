import { APPROVAL_CAPABILITIES, type ApprovalView } from './approvals.js';
import { activeLocale, lowerText } from './locale.js';
import type { SocioAccessCard } from './socio-access.js';

/**
 * The rules of an approval request's card and bar, shared by the web and
 * the app. Rules only: each client keeps its own words for them.
 */

/**
 * Whether Approve must wait: the details are too long
 * to show inline and the person hasn't opened them all yet. The server
 * refuses it too; this keeps the button honest.
 */
export const mustOpenFirst = (view: Pick<ApprovalView, 'review'>) => !!view.review?.mustOpen && !view.review.opened;

/**
 * Whether only the card itself can allow it: an action, access beyond
 * read, or a coding session (CB-239: repository, model, budget and push
 * are on its card only). A bar that shows a line of
 * summary, not the parameters, origin, owner, task or room, offers Deny
 * and Show request there, never Allow. So is what a column holds: the card
 * says whose figures it changes.
 */
export const decidedOnCard = (card: SocioAccessCard | null | undefined, capability?: string) =>
    capability === APPROVAL_CAPABILITIES.columnUnit ||
    (!!card && (card.kind !== 'app_access' || card.access !== 'read'));

/** Whether the socio is still to carry on after this decision (CB-58). */
export const carryingOn = (view?: Pick<ApprovalView, 'continuation'>) =>
    view?.continuation?.status === 'waiting' || view?.continuation?.status === 'running';

/**
 * The namespace of the capabilities' words: each capability's label, lowered at its start as
 * `approvalAsk` lowers it ("create datasets"), under `capabilityKey(id)`.
 */
export const CAPABILITY_WORDS = 'approvals.capabilities';

/**
 * A capability id's key in CAPABILITY_WORDS: every run of characters other than a to z and 0 to 9 as
 * one `-` (`data.create_dataset` → `data-create-dataset`), since a `.` nests a key, a `:` names a
 * namespace and an `_` reads as a plural or a context.
 */
export const capabilityKey = (id: string) => id.replace(/[^a-z0-9]+/g, '-');

/** `text` with its first character lowered: a label inside a sentence ("Create datasets" → "create datasets"). */
export const lowerStart = (text: string) => `${lowerText(text.slice(0, 1))}${text.slice(1)}`;

/** `text` with its first character upper-cased: a capability's words as a heading or after a colon. */
export const upperStart = (text: string) => `${text.slice(0, 1).toLocaleUpperCase(activeLocale())}${text.slice(1)}`;

/**
 * What a request asks, as data: the socio; the capability's label lowered at its start, which a
 * client says when it has no words for the capability (a plugin's, or a newer server's); and the
 * `ns:key` of its words.
 */
export interface ApprovalAsk {
    socio: string;
    capability: string;
    key: string;
}

/** The `ns:key` of a capability's words, from its id. */
export const capabilityWordsKey = (id: string) => `${CAPABILITY_WORDS}:${capabilityKey(id)}`;

/** Who asks and for what ("Ada", "create datasets"), from the capability's id and label. */
export function approvalAsk(view: Pick<ApprovalView, 'dotName' | 'capability' | 'capabilityLabel'>): ApprovalAsk {
    return {
        socio: view.dotName,
        capability: lowerStart(view.capabilityLabel),
        key: capabilityWordsKey(view.capability),
    };
}

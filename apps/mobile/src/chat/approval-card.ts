import type { AppAccessLevel } from '@socio/shared/actor-scopes';
import { APPROVAL_STATUSES, type ApprovalStatus, type ApprovalView, autoReasonLine } from '@socio/shared/approvals';
import {
    CAPABILITY_WORDS,
    capabilityKey,
    capabilityWordsKey,
    decidedOnCard,
    lowerStart,
    mustOpenFirst,
} from '@socio/shared/approvals-view';
import type { CodingRuntimeCard, CodingSessionCard } from '@socio/shared/coding/coding-sessions';
import { lowerText } from '@socio/shared/locale';
import { COLUMN_UNDO_LINE } from '@socio/shared/metrics/column-unit';
import {
    ACTION_PARAMS,
    type AppAccessCard,
    type AppActionCard,
    type CardAppFacts,
    type SocioAccessCard,
} from '@socio/shared/socio-access';
import { inertText } from '@socio/shared/text/inert-text';

import { BUNDLED } from '../i18n/bundled';
import { approvalCard, approvals, codingCard, type Line, socioAccess, type Words } from '../i18n/words';
import {
    type ApprovalBlock,
    type ApprovalOutcome,
    type ApprovalRequestState,
    approvalRule,
} from '../sync/approval-actions';

import { ACTIONS } from './long-press';

// The approval card and bar in a chat, in words, under Node. The data and the
// decisions are src/sync/approval-actions.ts's; this says what the card and
// the bar show.
// - **The card** (the web's ApprovalCard and SocioAccessCardBody, natively):
//   what is asked ("Ada asks to create datasets"), the status badge from the
//   app's copy table (status by `decidedVia`), the structured card's
//   platform facts (the app, its origin and owner, the room that sees the
//   answers), the parameters as inert text, the socio's or the app's own
//   words quoted last, the auto review's reason, and the decided line (how
//   the socio carries on). Everything a socio or an app wrote goes through
//   shared's `inertText`, as on the web.
// - **Its actions:** Deny and Approve ("Allow", "Allow for this task") while
//   it waits, "Open details" when the request has long details (the sheet,
//   `POST …/open`), which Approve waits for when the request says so, and
//   Undo for an automatic approval that can be. Offline, while the server is
//   away or writes wait, Approve and Deny are disabled with "Needs a
//   connection" (or the sign-in's or update's words); each disabled Approve's
//   reason is its accessibility hint.
// - **The bar** above the composer (the web's ApprovalBar, T3 Code's
//   pending-approval panel): the oldest request waiting among the chat's
//   cards, "1 of 2" in its label, Deny and Approve, or Deny and Show request
//   when only the card may allow it (`decidedOnCard`) or its details must be
//   opened first. Only requests this device can read take part: the server
//   answers only the reader's own (a room's other members' requests read as
//   gone), so in a room the bar shows only the reader's.
// The app never shows the server's refusal text: a 409 or 404 is
// worded from the request as read again.

// Every word of the app's own is a key of `app.approvals` (`approvals()`), said by the screen; what the
// web's card says the same way is its `approvals.card` key (`approvalCard()`: "Ada asks to …", Approve
// and Deny, the decided lines, the auto review's lead-ins, the bar's), Undo the shared button
// (`app.shell`), an access level's verb and its duration the web's `settings.shared` keys (shared's
// ACCESS_VERB and minutesText, in English, are the web's words for the same). What a
// socio, an app or the server wrote stays as it is: the capability's label in "asks to …", the
// summary, the details, the parameters, the allowed list and the never line, the outcome and the auto
// review's reason (shared's `autoReasonLine`, which the web shows in English too).

export const NEEDS_YOUR_APPROVAL = approvals('status.pending');
export const UNDONE = approvals('status.undone');
export const NEEDS_CONNECTION = approvals('blocked.offline');
export const SIGN_IN_TO_DECIDE = approvals('blocked.sign-in');
export const UPDATE_TO_DECIDE = approvals('blocked.update');
export const OPEN_TO_APPROVE = approvals('notices.open-to-approve');
export const UNCONFIRMED = approvals('notices.unconfirmed');
export const UNCONFIRMED_NOTE = approvals('notices.unconfirmed-note');
export const GONE = approvals('notices.gone');
export const NOT_CHECKED = approvals('notices.not-checked');
export const NOT_SENT = approvals('notices.not-sent');
export const ON_CARD = approvalCard('bar.on-card');
export const OPEN_FIRST_ON_BAR = approvals('bar.open-first');
export const APPROVE = approvalCard('card.approve');
export const ALLOW = socioAccess('access.allow');
export const ALLOW_FOR_TASK = socioAccess('access.allowForTask');
export const DENY = approvalCard('card.deny');
/** Undo on an automatic approval: the shared button. */
export const UNDO = ACTIONS.undo;
export const OPEN_DETAILS = approvals('actions.open-details');
/** The details sheet's title while its request isn't read, and its lines. */
export const DETAILS_TITLE = approvals('details.title');
export const OPENING_DETAILS = approvals('details.opening');
export const DETAILS_NOT_OPENED = approvals('details.failed');
/** The lead-in over an action's own description, shown last as the app's words. */
export const DESCRIBED = socioAccess('action.describedLead');
export const SHOW_REQUEST = approvalCard('bar.show');

/** How a request was decided, as the copy table keys it (`none`: not yet, or not said). */
export const DECIDED_VIA = ['user', 'bypass', 'auto', 'expiry', 'none'] as const;
export type DecidedVia = (typeof DECIDED_VIA)[number];

/**
 * The status badge's line: "Needs your approval", "Approved automatically", "Approved by your
 * setting". The status is the key; `bypass` and `auto` are its context for approved and denied.
 */
export function statusLine(status: ApprovalStatus, via: DecidedVia): Words {
    return (status === 'approved' || status === 'denied') && (via === 'bypass' || via === 'auto')
        ? approvals(`status.${status}`, { context: via })
        : approvals(`status.${status}`);
}

export type BadgeTone = 'waiting' | 'approved' | 'other';

/** The badge: its line and tone. An undone automatic approval says so first. */
export function statusBadge(view: Pick<ApprovalView, 'status' | 'decidedVia' | 'auto' | 'outcomeUnknown'>): {
    text: Words;
    tone: BadgeTone;
} {
    const tone: BadgeTone = view.status === 'pending' ? 'waiting' : view.status === 'approved' ? 'approved' : 'other';
    if (view.auto?.undoneAt) {
        return { text: UNDONE, tone: 'other' };
    }
    if (view.outcomeUnknown) {
        return { text: approvals('status.unknown'), tone: 'other' };
    }
    return { text: statusLine(view.status, view.decidedVia ?? 'none'), tone };
}

/**
 * What a capability lets a socio do ("create datasets", the web's `useCapabilityWords`): its words by
 * id (`approvals.capabilities`), which a locale that lacks one takes from en-US, when the app has
 * them; else (a plugin's capability, or a newer server's) the server's label, lowered at its start.
 */
export function capabilityWords(view: Pick<ApprovalView, 'capability' | 'capabilityLabel'>): Line {
    return BUNDLED['en-US']?.[CAPABILITY_WORDS]?.[capabilityKey(view.capability)] === undefined
        ? lowerStart(view.capabilityLabel)
        : { key: capabilityWordsKey(view.capability) };
}

/** "Ada asks to create datasets" (the web's `asksTo`): the socio's name is data, the capability words by id. */
export function asksTo(view: Pick<ApprovalView, 'dotName' | 'capability' | 'capabilityLabel'>): Words {
    return approvalCard('bar.asks', { socio: view.dotName, capability: capabilityWords(view) });
}

/** What Approve says: "Allow" on a structured card, "Allow for this task" for access beyond read, else "Approve". */
export function approveLabel(card: SocioAccessCard | null | undefined): Words {
    if (!card) {
        return APPROVE;
    }
    return card.kind === 'app_access' && card.access !== 'read' ? ALLOW_FOR_TASK : ALLOW;
}

/** The words for why nothing can be sent now. */
export function blockWords(block: ApprovalBlock): Words {
    return block === 'sign-in' ? SIGN_IN_TO_DECIDE : block === 'update' ? UPDATE_TO_DECIDE : NEEDS_CONNECTION;
}

/** The decided lines the web's card words as the phone's does. */
const WEB_DECIDED = new Set(['decided.plain', 'decided.waiting', 'decided.running']);

/**
 * The decided line (the web's `decidedLine`, with "socio"): how the socio carries on after the
 * person's decision, or how it was decided otherwise. A denial is each line's `denied` context.
 */
export function decidedLine(view: ApprovalView): Words {
    if (view.decidedVia === 'auto') {
        return approvalCard('decided.auto');
    }
    if (view.status === 'expired') {
        return approvalCard('decided.expired');
    }
    if (view.status === 'failed') {
        return approvals('decided.failed');
    }
    const denied: Record<string, string> = view.status === 'denied' ? { context: 'denied' } : {};
    // The web's card's words where it says the same (`approvals.card`), the app's own where it says "chat".
    const line = (key: string, values: Words['values'] = {}) => {
        const all = { ...denied, ...values };
        const words = WEB_DECIDED.has(key) ? approvalCard : approvals;
        return Object.keys(all).length === 0 ? words(key) : words(key, all);
    };
    const continuation = view.continuation;
    if (!continuation) {
        return line('decided.plain');
    }
    const others = continuation.waitingFor;
    switch (continuation.status) {
        case 'waiting':
            return others ? line('decided.waiting', { count: others }) : line('decided.running');
        case 'running':
            return line('decided.running');
        case 'done':
            return line('decided.done');
        case 'failed':
            return line('decided.not-carried-on');
        case 'skipped':
            return line('decided.skipped');
    }
}

/** A waiting request's line: "Nothing happens until you decide. Expires Nov 8, 3:45 PM.", the date through Intl. */
export const untilLine = (expiresAt: number): Words => approvals('until', { expires: expiresAt });

// ----- The card's body -----

export interface BodyFact {
    readonly label: Words;
    readonly value: Line;
    /** An address, a branch or code: monospace. */
    readonly mono: boolean;
}

export interface BodyLine {
    /** A line of the app's own, or the server's (the never line), as it is. */
    readonly text: Line;
    readonly tone: 'default' | 'muted' | 'warning';
}

/** What the card says between its heading and its actions, from the request's structured card or its summary. */
export interface ApprovalBody {
    /** One sentence: what is asked, in the platform's words (a summary as the module wrote it). */
    readonly lead: Line;
    /** "Consequential", for an app's action. */
    readonly tag: Words | null;
    readonly facts: readonly BodyFact[];
    /** "This lets it" and its lines (the server's). */
    readonly list: { readonly title: Words; readonly items: readonly string[] } | null;
    readonly lines: readonly BodyLine[];
    /** An action's parameters, as Socio received them (inert, wrapping). */
    readonly params: {
        readonly title: Words;
        readonly counts: readonly Words[];
        readonly text: string;
        /** "Showing the first 2.0 KB of 9.0 KB.", while not all of it shows. */
        readonly note: Words | null;
    } | null;
    /** The app's own description of it, shown last as its own. */
    readonly display: readonly { readonly label: string; readonly value: string }[];
    /** The socio's words, quoted as theirs, under "Ada says:". */
    readonly quote: { readonly said: Words; readonly text: string } | null;
    /** A coding runtime request's exact command or change, in monospace. */
    readonly code: string | null;
    /** Where to look at what it changes, a path of the workspace. */
    readonly link?: string | null;
}

/** Text from a socio or an app, inert whatever it holds. */
export const inert = (value: string, max: number = ACTION_PARAMS.maxBytes + 1): string => inertText(value, { max });

/** Canonical JSON, indented when the whole of it parses; else as is (the web's `readable`). */
export function readableParams(text: string): string {
    try {
        return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
        return text;
    }
}

/** A size: "512 bytes", "2.0 KB", through Intl. */
export const sizeText = (bytes: number): Words =>
    bytes < 1024
        ? approvals('body.action.bytes', { count: bytes })
        : approvals('body.action.kb', { kb: Number((bytes / 1024).toFixed(1)) });

const tokensText = (value: number) => (value >= 1000 ? `${Math.round(value / 1000)}k` : String(value));

/** For how long a grant lasts ("1 hour", "90 minutes"): the web's keys, shared's `minutesText` rule. */
export const durationLine = (minutes: number): Words =>
    minutes % 60 === 0
        ? socioAccess('access.hours', { count: minutes / 60 })
        : socioAccess('access.minutes', { count: minutes });

/** What an access level lets the socio do ("read and change"): the web's keys for shared's ACCESS_VERB. */
export const accessVerbLine = (access: AppAccessLevel): Words => socioAccess(`access.verb.${access}`);

const EMPTY_BODY = {
    tag: null,
    facts: [],
    list: null,
    lines: [],
    params: null,
    display: [],
    quote: null,
    code: null,
} as const;

function appFacts(app: CardAppFacts): BodyFact[] {
    return [
        { label: socioAccess('access.facts.app'), value: inert(app.label, 200), mono: false },
        { label: socioAccess('access.facts.address'), value: app.origin, mono: true },
        { label: socioAccess('access.facts.owner'), value: inert(app.owner, 200), mono: false },
    ];
}

const visibleLine = (said: Words | null): BodyLine[] => (said === null ? [] : [{ text: said, tone: 'default' }]);

function accessBody(card: AppAccessCard): ApprovalBody {
    return {
        ...EMPTY_BODY,
        lead: approvals('body.access.lead', {
            socio: card.socioName,
            verb: accessVerbLine(card.access),
            app: inert(card.app.label, 200),
            duration: durationLine(card.minutes),
        }),
        facts: appFacts(card.app),
        list: { title: socioAccess('access.letsIt'), items: card.allows },
        lines: [
            { text: card.never, tone: 'muted' },
            ...visibleLine(
                card.visibleTo === null
                    ? null
                    : socioAccess('access.visibleTo', { socio: card.socioName, place: inert(card.visibleTo, 200) }),
            ),
            ...(card.app.development ? [{ text: socioAccess('access.development'), tone: 'warning' as const }] : []),
            ...(card.widens ? [{ text: approvals('body.access.widens'), tone: 'muted' as const }] : []),
            ...(card.alwaysAsk ? [{ text: socioAccess('access.alwaysAsk'), tone: 'muted' as const }] : []),
        ],
        quote: { said: socioAccess('access.says', { who: card.socioName }), text: inert(card.task, 600) },
    };
}

function actionBody(card: AppActionCard, view: ApprovalView): ApprovalBody {
    const { params } = card;
    // The card holds only the inline cut: the whole text lives in the details sheet, so a cut
    // preview always says it is cut, opened or not (the web counts it whole only once it holds it).
    const nextStep: Record<string, string> =
        view.review?.opened === true ? { context: 'opened' } : view.status === 'pending' ? { context: 'pending' } : {};
    return {
        ...EMPTY_BODY,
        lead: card.operation
            ? approvals('body.action.lead', {
                  context: 'operation',
                  socio: card.socioName,
                  words: inert(card.operation.words, 200),
                  app: inert(card.app.label, 200),
                  op: inert(card.operation.op, 100),
              })
            : approvals('body.action.lead', {
                  socio: card.socioName,
                  action: inert(card.action, 200),
                  app: inert(card.app.label, 200),
              }),
        tag: approvals('body.action.tag'),
        facts: appFacts(card.app),
        params: {
            title: approvals('body.action.params', { size: sizeText(params.bytes) }),
            counts: params.counts.map((item) =>
                approvals('body.action.items', { count: item.count, path: inert(item.path, 200) }),
            ),
            text: params.complete ? readableParams(inert(params.preview)) : inert(params.preview),
            note: params.complete
                ? null
                : approvals('body.action.showing', {
                      ...nextStep,
                      shown: sizeText(ACTION_PARAMS.inlineBytes),
                      total: sizeText(params.bytes),
                  }),
        },
        display: card.display.map((line) => ({ label: inert(line.label, 100), value: inert(line.value, 400) })),
    };
}

function codingBody(card: CodingSessionCard): ApprovalBody {
    const agent = card.harness?.label ?? 'OpenCode';
    const host = card.model.host;
    const model = card.plan
        ? codingCard('model-route', { context: 'plan', model: card.model.label })
        : card.model.outsideProvider
          ? host
              ? codingCard('model-route', { context: 'outside', model: card.model.label, host })
              : codingCard('model-route', { context: 'outside-unknown', model: card.model.label })
          : codingCard('model-route', { model: card.model.label });
    return {
        ...EMPTY_BODY,
        lead: approvals('body.coding.lead', {
            socio: card.socioName,
            repository: card.repository,
            duration: durationLine(card.minutes),
        }),
        facts: [
            {
                label: codingCard('agent'),
                value:
                    card.harness?.route === 'subscription'
                        ? codingCard('agent-route', { context: 'subscription', agent })
                        : codingCard('agent-route', { agent }),
                mono: false,
            },
            { label: codingCard('base'), value: card.base, mono: true },
            ...(card.push ? [{ label: codingCard('branch'), value: card.branchPattern, mono: true }] : []),
            { label: codingCard('model'), value: model, mono: false },
            {
                label: codingCard('budget'),
                value:
                    card.budgetTokens === null
                        ? approvals('body.coding.budget-not-tracked')
                        : approvals('body.coding.budget', { tokens: tokensText(card.budgetTokens) }),
                mono: false,
            },
        ],
        list: { title: codingCard('can'), items: card.allows },
        lines: [
            ...(card.plan
                ? [{ text: approvals('body.coding.plan', { plan: card.plan.label }), tone: 'warning' as const }]
                : card.model.outsideProvider
                  ? [
                        {
                            text: host
                                ? codingCard('outside', { host })
                                : codingCard('outside', { context: 'unknown' }),
                            tone: 'warning' as const,
                        },
                    ]
                  : []),
            { text: card.never, tone: 'muted' },
            ...visibleLine(
                card.visibleTo === null
                    ? null
                    : codingCard('visible', { socio: card.socioName, room: inert(card.visibleTo, 200) }),
            ),
        ],
        quote: { said: codingCard('says', { socio: card.socioName }), text: inert(card.task, 600) },
    };
}

function runtimeBody(card: CodingRuntimeCard): ApprovalBody {
    return {
        ...EMPTY_BODY,
        lead: approvals('body.runtime.lead', {
            socio: card.socioName,
            kind: lowerText(card.kindLabel),
            repository: card.repository,
        }),
        code: inert(card.action),
    };
}

/** The card's body, with what the request would change, whichever kind of card it has. */
export function approvalBody(view: ApprovalView): ApprovalBody {
    const body = ownBody(view);
    const lines = [...body.lines, ...affectsLines(view.affects)];
    // The app's dataset screen lists its tables: a link with a query would open the browser instead (`appPathOf`).
    return { ...body, lines, link: view.affects?.link.split('?')[0] ?? null };
}

/** The structured card's, else the summary and its detail lines. */
function ownBody(view: ApprovalView): ApprovalBody {
    const card = view.card;
    if (card?.kind === 'app_access') {
        return accessBody(card);
    }
    if (card?.kind === 'app_action') {
        return actionBody(card, view);
    }
    if (card?.kind === 'coding_session') {
        return codingBody(card);
    }
    if (card?.kind === 'coding_runtime') {
        return runtimeBody(card);
    }
    const summary = view.summary.trim();
    return {
        ...EMPTY_BODY,
        lead: summary === '' || /[.!?…]$/.test(summary) ? summary : `${summary}.`,
        lines: view.details.map((line, i) => ({
            // The stored line says where the web sets it; the app has a screen of its own.
            text:
                view.words?.code === 'column.unit' && i === COLUMN_UNDO_LINE
                    ? approvalCard('affects.undo-app')
                    : inert(line, 2000),
            tone: 'muted',
        })),
    };
}

/** The dashboards it changes, as its person sees them now. */
function affectsLines(affects: ApprovalView['affects']): BodyLine[] {
    if (affects === undefined) {
        return [];
    }
    if (affects === null) {
        return [{ text: approvalCard('affects.unknown'), tone: 'default' }];
    }
    const titles = affects.dashboards.map((title) => inert(title, 200)).join(', ');
    const text =
        titles === ''
            ? approvalCard('affects.none')
            : affects.more > 0
              ? approvalCard('affects.more', { titles, count: affects.more })
              : approvalCard('affects.dashboards', { titles });
    return [{ text, tone: 'default' }];
}

// ----- Actions -----

export type ApprovalButtonKey = 'approve' | 'deny' | 'open' | 'undo' | 'show';

/** A button of the card or the bar: its words, its look, and why it can't be pressed. */
export interface ApprovalButton {
    readonly key: ApprovalButtonKey;
    readonly label: Words;
    readonly variant: 'primary' | 'secondary' | 'ghost';
    readonly disabled: boolean;
    /** Its request in flight. */
    readonly busy: boolean;
    /** Why it is disabled, read out with it, or null. */
    readonly hint: Words | null;
}

/** What the card or the bar knows of the request on this device. */
export interface ApprovalContext {
    readonly state: ApprovalRequestState;
    /** Why nothing can be sent now (`approvals.blocked()`), or null. */
    readonly blocked: ApprovalBlock | null;
}

const button = (
    key: ApprovalButtonKey,
    label: Words,
    variant: ApprovalButton['variant'],
    busy: ApprovalRequestState['busy'],
    hint: Words | null = null,
): ApprovalButton => ({
    key,
    label,
    variant,
    // One request at a time per request: every button waits while one is in flight.
    disabled: hint !== null || (busy !== null && busy !== key),
    busy: busy === key,
    hint,
});

/** Why a request to the server can't go now: the block's words, or the unconfirmed decision. */
function sendHint(context: ApprovalContext): Words | null {
    if (context.blocked !== null) {
        return blockWords(context.blocked);
    }
    return context.state.unconfirmed ? UNCONFIRMED : null;
}

export interface ApprovalCardView {
    readonly id: string;
    /** "Ada asks to create datasets". */
    readonly title: Words;
    readonly badge: { readonly text: Words; readonly tone: BadgeTone };
    readonly body: ApprovalBody;
    /** What the decision came to, in the server's words (a failure in red, one nobody knows in plain text). */
    readonly outcome: { readonly text: string; readonly tone: 'failed' | 'unknown' | 'quiet' } | null;
    /** The auto review: its verdict and reason (shared's `autoReasonLine`, as the web shows it). */
    readonly auto: { readonly lead: Words; readonly reason: string } | null;
    /** "Nothing happens until you decide. Expires …", or the decided line. */
    readonly line: Words;
    /** Why it can't be decided now, the unconfirmed decision, or what the last tap came to. */
    readonly notice: Words | null;
    readonly actions: readonly ApprovalButton[];
    /** The card's label for a screen reader: what is asked and where it stands. */
    readonly accessibilityLabel: Words;
}

/** What an action's outcome leaves on the card, beyond the request read again (never the server's text). */
export function outcomeNotice(outcome: ApprovalOutcome): Words | null {
    switch (outcome.kind) {
        case 'blocked':
            return blockWords(outcome.reason);
        case 'refused':
            return outcome.view === null ? GONE : outcome.view === undefined ? NOT_CHECKED : null;
        case 'unconfirmed':
            return UNCONFIRMED_NOTE;
        case 'failed':
            return NOT_SENT;
        case 'not-allowed':
            return outcome.reason === 'open-first' ? OPEN_TO_APPROVE : null;
        default:
            return null;
    }
}

/** The auto review's lead-in, by its verdict. */
const autoLead = (verdict: string): Words =>
    verdict === 'escalated'
        ? approvalCard('auto.escalated')
        : verdict === 'approved'
          ? approvalCard('auto.approved')
          : approvalCard('auto.denied');

/**
 * The card of a request this device has read: its words, and its buttons
 * with each one's state. `notice` is what the last tap came to, if anything.
 */
export function approvalCardView(
    view: ApprovalView,
    context: ApprovalContext,
    notice: Words | null = null,
): ApprovalCardView {
    const { busy } = context.state;
    const waiting = view.status === 'pending';
    const send = sendHint(context);
    const actions: ApprovalButton[] = [];
    if (view.review) {
        actions.push(button('open', OPEN_DETAILS, 'secondary', busy, context.blocked === null ? null : send));
    }
    if (waiting) {
        actions.push(button('deny', DENY, 'secondary', busy, send));
        actions.push(
            button('approve', approveLabel(view.card), 'primary', busy, mustOpenFirst(view) ? OPEN_TO_APPROVE : send),
        );
    }
    const auto = view.auto;
    if (view.status === 'approved' && view.decidedVia === 'auto' && auto?.undoable && !auto.undoneAt) {
        actions.push(button('undo', UNDO, 'secondary', busy, send));
    }
    const badge = statusBadge(view);
    const title = asksTo(view);
    const unconfirmed = context.state.unconfirmed ? UNCONFIRMED_NOTE : null;
    const blocked =
        context.blocked !== null && actions.some((action) => action.key !== 'open')
            ? blockWords(context.blocked)
            : null;
    return {
        id: view.id,
        title,
        badge,
        body: approvalBody(view),
        outcome: view.outcome
            ? {
                  text: view.outcome,
                  tone: view.status === 'failed' ? 'failed' : view.outcomeUnknown ? 'unknown' : 'quiet',
              }
            : null,
        auto: auto ? { lead: autoLead(auto.verdict), reason: autoReasonLine(auto) } : null,
        line: waiting ? untilLine(view.expiresAt) : decidedLine(view),
        notice: blocked ?? unconfirmed ?? notice,
        actions,
        accessibilityLabel: approvals('card.label', { title, status: badge.text }),
    };
}

// ----- The bar -----

/** The requests waiting among a chat's cards, oldest first: only those this device has read. */
export function waitingInChat(ids: readonly string[], view: (id: string) => ApprovalView | undefined): ApprovalView[] {
    const seen = new Set<string>();
    const waiting: ApprovalView[] = [];
    for (const id of ids) {
        const found = seen.has(id) ? undefined : view(id);
        seen.add(id);
        if (found?.status === 'pending') {
            waiting.push(found);
        }
    }
    return waiting.sort((a, b) => a.createdAt - b.createdAt);
}

export interface ApprovalBarView {
    /** The request it decides: the oldest waiting. */
    readonly id: string;
    readonly title: Words;
    /** The module's one line, as it wrote it. */
    readonly summary: string;
    /** "1 of 2" while more wait, else null. */
    readonly count: Words | null;
    /** The bar's label for a screen reader, with the count. */
    readonly accessibilityLabel: Words;
    /** "Needs a connection", or why it must be decided on the card. */
    readonly note: Words | null;
    /** Deny and Approve, or Deny and Show request. */
    readonly actions: readonly ApprovalButton[];
}

/** The bar above the composer for `waiting` (oldest first), or null when nothing waits. */
export function approvalBarView(waiting: readonly ApprovalView[], context: ApprovalContext): ApprovalBarView | null {
    const first = waiting[0];
    if (first === undefined) {
        return null;
    }
    const { busy } = context.state;
    const send = sendHint(context);
    const onCard = decidedOnCard(first);
    const openFirst = !onCard && mustOpenFirst(first);
    const title = asksTo(first);
    const count = waiting.length > 1 ? approvalCard('bar.position', { total: waiting.length }) : null;
    return {
        id: first.id,
        title,
        summary: first.summary,
        count,
        accessibilityLabel:
            count === null
                ? approvals('bar.label', { title })
                : approvals('bar.label', { context: 'more', title, position: count }),
        note: send ?? (onCard ? ON_CARD : openFirst ? OPEN_FIRST_ON_BAR : null),
        actions: [
            button('deny', DENY, 'secondary', busy, send),
            onCard || openFirst
                ? { key: 'show', label: SHOW_REQUEST, variant: 'primary', disabled: false, busy: false, hint: null }
                : button('approve', approveLabel(first.card), 'primary', busy, send),
        ],
    };
}

/** Every status the copy table covers, for its tests. */
export const COPY_STATUSES: readonly ApprovalStatus[] = APPROVAL_STATUSES;

// ----- The Inbox's row -----

/** The Inbox row's line when its request must be decided on its page. */
export const OPEN_TO_DECIDE = approvals('notices.open-to-decide');

/** An Inbox row's decision: Deny and Approve in place, or none, and the row opens the request. */
export interface InboxDecisionView {
    /** Deny and Approve, or empty when the request must be opened to decide. */
    readonly actions: readonly ApprovalButton[];
    /** Why the buttons can't be pressed, the unconfirmed decision, what the last tap came to, or why to open it. */
    readonly note: Words | null;
}

/**
 * Deny and Approve on an Inbox row, as the web's approval cards decide in place, by the request
 * page's rules (`approvalRule`): one whose long details must be opened first (`mustOpenFirst`), or
 * whose card asks for more than a yes (`decidedOnCard`), has no buttons, and its row opens the
 * request. Online only, as every decision (`blocked`). `notice` is what the last tap came to.
 */
export function inboxDecisionView(
    view: ApprovalView,
    context: ApprovalContext,
    notice: Words | null = null,
): InboxDecisionView {
    if (view.status !== 'pending') {
        return { actions: [], note: notice };
    }
    if (approvalRule(view, 'approve') === 'open-first') {
        return { actions: [], note: OPEN_TO_APPROVE };
    }
    if (decidedOnCard(view)) {
        return { actions: [], note: OPEN_TO_DECIDE };
    }
    const send = sendHint(context);
    const { busy } = context.state;
    return {
        actions: [
            button('deny', DENY, 'secondary', busy, send),
            button('approve', approveLabel(view.card), 'primary', busy, send),
        ],
        note:
            (context.blocked === null ? null : blockWords(context.blocked)) ??
            (context.state.unconfirmed ? UNCONFIRMED_NOTE : null) ??
            notice,
    };
}

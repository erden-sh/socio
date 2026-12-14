import { PAGE_CONTENT_MAX, PAGE_TITLE_MAX, pageDraftError } from '@socio/shared/pages/page-draft';
import type { ReviewedPage } from '@socio/shared/pages/page-library';
import {
    draftProblem,
    matchesReviewedDraft,
    type PageReviewRequest,
    parsePageReviewArgs,
    restorePageReview,
} from '@socio/shared/pages/page-review';
import { simpleHtmlToMarkdown } from '@socio/shared/text/simple-html';

import { type Line, pageReview, pages, webPages, type Words } from '../i18n/words';
import type { AuthedFetch } from '../net/authed-fetch';
import { readJson } from '../net/read-body';
import type { OverlayItem } from '../sync/outbox-overlay';
import type { EditorText } from '../sync/page-drafts';
import { type PageReviewOverlay, reviewedPagePath } from '../sync/page-review';

import type { Card } from './cards';
import { NO_ACCESS_LINE } from './composer';
import { ACTIONS } from './long-press';

// The page review's words: its card in the transcript and its sheet, the
// web's PageReviewCard's states with Save and Skip, and Edit.
// - The card says where the review stands: open ("Ready for your review",
//   which opens the sheet), the decision on its way ("Saving…",
//   "Skipping…"), refused (opens the sheet again: Retry, or Skip), or ended
//   (saved, with "Open page"; skipped, "No page was saved.").
// - The sheet shows the draft (its title and Markdown, through the
//   reply's renderer) and asks the receipt as it opens, online only: a decision
//   already saved is restored from it (Save reads "Continue", which answers
//   the socio with that page), one saved from another draft or deleted since
//   offers only Skip, as does a draft that doesn't read (Skip sends it back
//   with what to fix). Offline the receipt can't be had: Save and Skip still
//   queue, and the decision asks for the receipt itself before it saves.
// - Editing: wherever Save is offered, Edit opens the draft in the
//   page editor; the sheet then shows the person's version, Save saves it
//   (over the limits, Save waits with the web's words) and Discard edits goes
//   back to the socio's. Skip clears the edits too, so with edits it asks
//   first, as Discard edits does (`skipConfirm`). A review decided elsewhere, or saved from another
//   draft, keeps the edits with Copy and "Save as a new page"; so does one
//   saved elsewhere from the socio's draft, whose Continue answers with that
//   page and doesn't send the edits.
// Every line is a key (words.ts): the web's review card's (`pages.review`) where the phone says what
// the web says (a phase's title, its hints, Untitled draft, Saving…), the phone's own of `app.pages`
// (`review.*`), and the shared buttons. The draft's title and text are data.
// No React Native here: tests/chat runs it under Node.

export type PageReviewCard = Extract<Card, { kind: 'page-review' }>;

const line = (key: string, values?: Words['values']): Words => pages(`review.${key}`, values);

export const REVIEW_READY = pageReview('phase.ready.title');
export const REVIEW_SAVED = pageReview('phase.saved.title');
export const REVIEW_ENDED = pageReview('phase.ended.title');
export const REVIEW_NOT_SAVED = pageReview('hint.not-saved');
export const REVIEW_NOTHING_YET = line('nothing-yet');
export const REVIEW_ON_ITS_WAY = pageReview('phase.waiting.title');
export const REVIEW_CHECKING = pageReview('hint.checking');
export const REVIEW_CONFLICT = line('conflict');
export const REVIEW_DELETED = pageReview('hint.deleted');
export const REVIEW_EDITED = line('edited');
export const REVIEW_EDITS_KEPT = line('edits-kept');
export const REVIEW_CHANGED = pageReview('phase.conflict.title');
export const REVIEW_SAVED_DELETED = pageReview('phase.deleted.title');
export const REVIEW_INVALID = pageReview('phase.invalid.title');
export const UNTITLED_DRAFT = pageReview('untitled');
export const EDIT_DRAFT = line('edit');
export const SKIP = line('skip');
export const CONTINUE = line('continue');
export const DISCARD_EDITS = line('discard-edits');
/** Edits decided elsewhere: saved as a new page (the conflict banner's Space picker), or copied. */
export const SAVE_EDITS_AS_NEW = line('save-as-new');
/** The sheet's lines when its review left the chat, and when saving the edits as a new page failed. */
export const REVIEW_GONE = line('gone');
export const EDITS_FAILED = { title: pages('failed'), message: line('edits-failed') } as const;

/** A confirm before the person's edits go: the title, the line and the destructive button. */
export interface EditsConfirm {
    readonly title: Words;
    readonly message: Words;
    readonly action: Words;
}

/** Discard edits asks first. */
export const DISCARD_EDITS_CONFIRM: EditsConfirm = {
    title: line('discard-confirm.title'),
    message: line('discard-confirm.message'),
    action: ACTIONS.discard,
};

/**
 * Skip with edits asks first too: a Skip clears them (sync/page-review.ts's
 * `reviewDecided`). It asks in Discard edits' words (its title and button), so
 * losing the edits reads the same from either button; only the line says what Skip does.
 */
export const SKIP_EDITS_CONFIRM: EditsConfirm = {
    title: DISCARD_EDITS_CONFIRM.title,
    message: line('skip-confirm'),
    action: DISCARD_EDITS_CONFIRM.action,
};

/**
 * What Skip asks before it goes: the web's review ends with
 * nothing left over ("No page was saved."), so Skip still clears the edits,
 * but never silently: with edits it asks first, as Discard edits does.
 */
export function skipConfirm(edits: EditorText | null): EditsConfirm | null {
    return edits === null ? null : SKIP_EDITS_CONFIRM;
}

/** What a refused decision says, by its reason (never the server's text). */
export function refusalLine(reason: string | null): Words {
    switch (reason) {
        case 'conflict':
            return REVIEW_CONFLICT;
        case 'deleted':
            return REVIEW_DELETED;
        case 'invalid-draft':
            return line('invalid-short');
        case 'gone':
            return NO_ACCESS_LINE;
        default:
            return line('not-sent');
    }
}

/**
 * Why the edits can't be saved from this review (sync/review-edits.ts's `reviewEditsError`, said as
 * a key): over the web's limits in the web's words, or no text left; undefined when they can.
 */
export function reviewEditsLine(edits: EditorText): Words | undefined {
    if (pageDraftError({ title: edits.title, content: edits.content, parentId: null }) !== undefined) {
        return webPages('document.save-errors.invalid', { title: PAGE_TITLE_MAX, content: PAGE_CONTENT_MAX });
    }
    return edits.content.trim() === '' ? line('empty') : undefined;
}

/** The draft's title and Markdown as shown: the person's edits when there are some, else the socio's draft. */
export function reviewDraftShown(
    args: unknown,
    edits: EditorText | null = null,
): { readonly title: Line; readonly content: string } {
    if (edits !== null) {
        return { title: edits.title.trim() || UNTITLED_DRAFT, content: edits.content };
    }
    const draft = parsePageReviewArgs(args);
    const value = (draft.success ? draft.data : (args ?? {})) as Record<string, unknown>;
    const title = typeof value.title === 'string' ? value.title.trim() : '';
    const content = typeof value.content === 'string' ? value.content : '';
    return { title: title || UNTITLED_DRAFT, content: simpleHtmlToMarkdown(content) };
}

/** The decision row laid over a review (the outbox's overlay of `PAGE_REVIEW_VIEW`), if any. */
export function reviewDecision(overlays: readonly OverlayItem[], toolCallId: string): OverlayItem | undefined {
    return overlays.find((item) => (item.value as PageReviewOverlay).toolCallId === toolCallId);
}

export interface ReviewCardView {
    readonly heading: Words;
    readonly note: Words | null;
    /** `review` opens the sheet; `open-page` the saved page on the web. */
    readonly action: { readonly kind: 'review' } | { readonly kind: 'open-page'; readonly href: string } | null;
    /** The person decides now: the card is drawn in the primary tone. */
    readonly waiting: boolean;
    readonly problem: boolean;
}

/**
 * The card's words. `open` is whether the chat's newest stored run waits on
 * this review (sync/page-review.ts's `openReviews`); `stored` whether the
 * call comes from a stored run (else from the live turn).
 */
export function reviewCardView(
    card: PageReviewCard,
    { open, stored, decision }: { open: boolean; stored: boolean; decision: OverlayItem | undefined },
): ReviewCardView {
    const view = (heading: Words, note: Words | null, action: ReviewCardView['action'] = null) => ({
        heading,
        note,
        action,
        waiting: false,
        problem: false,
    });
    if (card.result !== null) {
        const { page } = card.result;
        if (!card.result.approved) {
            return view(REVIEW_ENDED, REVIEW_NOT_SAVED);
        }
        return view(
            REVIEW_SAVED,
            null,
            page === null ? null : { kind: 'open-page', href: reviewedPagePath(page.spaceId, page.pageId) },
        );
    }
    if (decision !== undefined) {
        const approved = (decision.value as PageReviewOverlay).approved;
        switch (decision.state) {
            case 'unsent':
                return {
                    heading: approved ? line('save-failed') : line('skip-failed'),
                    note: refusalLine(decision.reason),
                    action: { kind: 'review' },
                    waiting: false,
                    problem: true,
                };
            case 'sent':
                return approved ? view(REVIEW_SAVED, null) : view(REVIEW_ENDED, REVIEW_NOT_SAVED);
            default:
                return view(approved ? pageReview('saving') : line('skipping'), null);
        }
    }
    if (open) {
        return {
            heading: REVIEW_READY,
            note: REVIEW_NOTHING_YET,
            action: { kind: 'review' },
            waiting: true,
            problem: false,
        };
    }
    return stored ? view(REVIEW_ENDED, REVIEW_NOT_SAVED) : view(REVIEW_ON_ITS_WAY, null);
}

/** Where the receipt stands, as the sheet asked it (`GET …/reviewed-page/:toolCallId`). */
export type ReviewReceipt =
    | { readonly kind: 'checking' }
    /** Offline, or the server failed: decided without it (the decision asks again). */
    | { readonly kind: 'unknown' }
    | { readonly kind: 'none' }
    | { readonly kind: 'saved'; readonly page: ReviewedPage }
    /** The page this review saved was deleted since (410). */
    | { readonly kind: 'deleted' };

export interface ReviewSheetView {
    readonly heading: Words;
    /** Lines under the draft: why Save isn't offered, a refusal, the receipt check. */
    readonly lines: readonly { readonly text: Words; readonly problem: boolean }[];
    /** Save's label ("Save", or "Continue" for a review already saved), or null when not offered. */
    readonly save: Words | null;
    readonly skip: boolean;
    /** The saved page's path, for "Open page". */
    readonly page: string | null;
    /** Offer Edit: wherever a new Save is. */
    readonly edit: boolean;
    /** Offer Discard edits: the person's edits are kept. */
    readonly discard: boolean;
    /** The edits outlived their review: offer Copy and "Save as a new page". */
    readonly keep: boolean;
    /**
     * Save sends the edits: false for Continue on a receipt that doesn't hold
     * them (saved elsewhere from the socio's draft, or an older receipt with
     * no draft), which answers with the stored page and keeps the edits.
     */
    readonly sendEdits: boolean;
}

/** Whether a receipt holds these edits (the web's check: the title trimmed). */
function holdsEdits(page: ReviewedPage, edits: EditorText | null): boolean {
    return (
        edits !== null &&
        page.reviewDraft !== undefined &&
        page.reviewDraft !== null &&
        page.reviewDraft.title === edits.title.trim() &&
        page.reviewDraft.content === edits.content
    );
}

/** The sheet's state: what it says and which of Save, Skip and Edit it offers. */
export function reviewSheetView(
    card: PageReviewCard,
    {
        open,
        receipt,
        decision,
        edits = null,
    }: { open: boolean; receipt: ReviewReceipt; decision: OverlayItem | undefined; edits?: EditorText | null },
): ReviewSheetView {
    const cardView = reviewCardView(card, { open, stored: true, decision });
    const pageOf = (view: ReviewCardView) => (view.action?.kind === 'open-page' ? view.action.href : null);
    const refused = decision?.state === 'unsent';
    const edited = edits !== null;
    const none = { edit: false, discard: false, keep: false, sendEdits: false };
    /** The review can't take the edits any more: they stay, with Copy and Save as a new page. */
    const kept = edited ? { edit: false, discard: true, keep: true, sendEdits: false } : none;
    // Decided already (stored, or a decision on its way): nothing more to choose.
    if (card.result !== null || (decision !== undefined && !refused) || (!open && !refused)) {
        // This phone's own decision clears its edits; any left were decided elsewhere.
        const keep = edited && decision === undefined;
        return {
            heading: cardView.heading,
            lines: keep ? [{ text: REVIEW_EDITS_KEPT, problem: false }] : [],
            save: null,
            skip: false,
            page: pageOf(cardView),
            ...(keep ? kept : none),
        };
    }
    const lines: { text: Words; problem: boolean }[] = [];
    if (refused) {
        lines.push({ text: refusalLine(decision.reason), problem: true });
    }
    const draft = parsePageReviewArgs(card.args);
    if (receipt.kind === 'saved') {
        if (!matchesReviewedDraft(receipt.page, card.args) && !holdsEdits(receipt.page, edits)) {
            lines.push({ text: REVIEW_CONFLICT, problem: true });
            return { heading: REVIEW_CHANGED, lines, save: null, skip: true, page: null, ...kept };
        }
        // Saved with these edits: Continue sends them (edited: true) and they go.
        // Saved elsewhere from the socio's draft (or an older receipt with no
        // draft): Continue answers with that page, and the edits stay.
        const holds = holdsEdits(receipt.page, edits);
        if (edited && !holds) {
            lines.push({ text: REVIEW_EDITS_KEPT, problem: false });
        }
        return {
            heading: REVIEW_SAVED,
            lines,
            save: CONTINUE,
            skip: false,
            page: reviewedPagePath(receipt.page.spaceId, receipt.page.id),
            ...(holds ? { ...none, sendEdits: true } : kept),
        };
    }
    if (receipt.kind === 'deleted') {
        lines.push({ text: REVIEW_DELETED, problem: true });
        return { heading: REVIEW_SAVED_DELETED, lines, save: null, skip: true, page: null, ...kept };
    }
    if (!draft.success) {
        // The problem is shared's technical description (a field and its rule), as the web's card says it.
        lines.push({ text: line('invalid', { problem: draftProblem(draft.error) }), problem: true });
        return { heading: REVIEW_INVALID, lines, save: null, skip: true, page: null, ...none };
    }
    if (refused && decision.reason === 'conflict' && edited) {
        // Saved elsewhere from another draft: these edits can't go to this review.
        return { heading: cardView.heading, lines, save: null, skip: true, page: null, ...kept };
    }
    const problem = edits === null ? undefined : reviewEditsLine(edits);
    if (problem !== undefined) {
        lines.push({ text: problem, problem: true });
    } else if (receipt.kind === 'checking') {
        lines.push({ text: REVIEW_CHECKING, problem: false });
    } else if (edited && !refused) {
        lines.push({ text: REVIEW_EDITED, problem: false });
    } else if (!refused) {
        lines.push({ text: REVIEW_NOTHING_YET, problem: false });
    }
    return {
        heading: refused ? cardView.heading : REVIEW_READY,
        lines,
        save: problem === undefined ? ACTIONS.save : null,
        skip: true,
        page: null,
        edit: true,
        discard: edited,
        keep: false,
        sendEdits: edited,
    };
}

/** A receipt request's answer that was neither 2xx nor 410. */
class ReceiptFailed extends Error {
    override name = 'ReceiptFailed';
}

/** The review's receipt, asked once as the sheet opens (shared's `restorePageReview`). Never throws. */
export async function readReviewReceipt(
    fetch: AuthedFetch,
    threadId: string,
    toolCallId: string,
    signal?: AbortSignal,
): Promise<ReviewReceipt> {
    let deleted = false;
    const request: PageReviewRequest = async <T>(path: string) => {
        const response = await fetch(`/api${path}`, { signal });
        if (response.status === 410) {
            deleted = true;
        }
        if (!response.ok) {
            throw new ReceiptFailed(`HTTP ${response.status}`);
        }
        return (await readJson(response, signal)) as T;
    };
    try {
        const page = await restorePageReview(request, threadId, toolCallId);
        return page === null ? { kind: 'none' } : { kind: 'saved', page };
    } catch {
        return deleted ? { kind: 'deleted' } : { kind: 'unknown' };
    }
}

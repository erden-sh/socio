import type { Params } from 'react-router';

import type { AskContextRef } from '@socio/shared/ask';
import type { Dot } from '@socio/shared/types';

import type { UiHints } from '../../shell/ui-hints';

/** The screen's item, from the deepest route's params; none: `general`. */
export function askContextOf(params: Params): AskContextRef & {
    /** A page's Space: only socios with access to it may answer. */
    spaceId?: string;
} {
    if (params.spaceId && params.pageId) {
        return { kind: 'page', id: params.pageId, spaceId: params.spaceId };
    }
    if (params.issueKey) {
        return { kind: 'issue', id: params.issueKey };
    }
    if (params.datasetId) {
        return { kind: 'dataset', id: params.datasetId };
    }
    if (params.scheduleId) {
        return { kind: 'schedule', id: params.scheduleId };
    }
    return { kind: 'general', id: '' };
}

/**
 * The socios the panel offers: the person's own and the company's in use
 * (the workspace lists no one else's personal socios), and for a page,
 * those with access to its Space. The server checks the same again.
 */
export const askableSocios = (dots: readonly Dot[], spaceId?: string) =>
    dots.filter((dot) => !dot.archivedAt && (!spaceId || dot.spaceIds.includes(spaceId)));

/**
 * What an opening asks of the panel, besides opening it: text for its
 * message box, filled in and not sent (the person edits and sends it), and
 * an item that stands in for the screen's for this opening (a dataset a
 * New dashboard is about). The server checks that item for the person as
 * it does on the item's own screen.
 */
export interface AskOpening {
    draft?: string;
    context?: { kind: 'dataset' | 'home'; id: string };
    /** The socio to open with, instead of the one last asked. */
    dotId?: string;
}

/**
 * Opens the panel from anywhere in this tab (the palette's command): once
 * the dialog it was run from has closed and given focus back (at most a
 * second), so the panel keeps the focus it takes.
 */
export const OPEN_ASK = 'socio:open-ask';

/** How long an opening waits for the panel to be ready (its words still loading). */
export const PENDING_ASK_MS = 30_000;
/**
 * The last opening the panel hasn't taken yet: the header's button mounts
 * its listener only once the panel's words are in (`onDemand`), so an
 * opening asked for before then (a redirect, a click on a cold load) waits
 * here and the button takes it when it mounts. One at a time: the latest
 * wins.
 */
let pending: { opening: AskOpening; at: number } | undefined;

/** The opening still waiting for the panel, if any and recent; taken once. */
export function takePendingAsk(now = performance.now()): AskOpening | undefined {
    const waiting = pending;
    pending = undefined;
    return waiting && now - waiting.at < PENDING_ASK_MS ? waiting.opening : undefined;
}

export function openAsk(opening: AskOpening = {}) {
    const start = performance.now();
    const open = () => {
        if (
            document.querySelector('[role="dialog"]:not([data-slot="sheet-content"])') &&
            performance.now() - start < 1000
        ) {
            requestAnimationFrame(open);
        } else {
            pending = { opening, at: performance.now() };
            window.dispatchEvent(new CustomEvent<AskOpening>(OPEN_ASK, { detail: opening }));
        }
    };
    requestAnimationFrame(open);
}

/** `text` added to a message box holding `box`: after it, and not again once it's there. */
export const withAskDraft = (box: string, text: string) =>
    !text.trim() || box.includes(text.trim()) ? box : box.trim() ? `${box}\n\n${text}` : text;

/**
 * Whether a key press toggles the panel: ⌘J / Ctrl+J, which no browser
 * field or the page editor uses; not while an IME is composing.
 */
export function isAskShortcut(event: KeyboardEvent) {
    return (
        !event.defaultPrevented &&
        !event.isComposing &&
        event.key.toLowerCase() === 'j' &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey
    );
}

/** The panel's shortcut as shown: "⌘J" on Apple platforms, else "Ctrl J". */
export const askShortcut = ({ mac }: UiHints) => (mac ? '⌘J' : 'Ctrl J');

/** The docked panel's narrowest width, in CSS pixels: its width before it could be resized. */
export const ASK_MIN_WIDTH = 440;
/** The share of the window the docked panel may take at most: the view keeps the rest. */
export const ASK_MAX_SHARE = 0.5;
/** How far an arrow key moves the panel's edge; Shift moves it four times as far. */
export const ASK_WIDTH_STEP = 16;

/** The widest the docked panel may be in a window this wide (never below the narrowest). */
export const askMaxWidth = (viewport: number) => Math.max(ASK_MIN_WIDTH, Math.floor(viewport * ASK_MAX_SHARE));

/** `width` within what the docked panel may be in a window this wide. */
export const clampAskWidth = (width: number, viewport: number) =>
    Math.min(askMaxWidth(viewport), Math.max(ASK_MIN_WIDTH, Math.round(Number.isFinite(width) ? width : 0)));

/** `localStorage` key of a person's panel width: each person on a browser has their own. */
export const askWidthKey = (userId: string) => `socio:ask:${encodeURIComponent(userId)}:width`;

/** The width the person last gave the panel, in this browser; the narrowest when none. */
export function readAskWidth(userId: string | undefined): number {
    try {
        const saved = userId ? Number(localStorage.getItem(askWidthKey(userId))) : NaN;
        return Number.isFinite(saved) && saved > 0 ? saved : ASK_MIN_WIDTH;
    } catch {
        return ASK_MIN_WIDTH;
    }
}

export function writeAskWidth(userId: string | undefined, width: number) {
    if (!userId) {
        return;
    }
    try {
        localStorage.setItem(askWidthKey(userId), String(Math.round(width)));
    } catch {
        // Storage off or full: the width lasts for this visit.
    }
}

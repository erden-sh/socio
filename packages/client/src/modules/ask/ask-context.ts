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
    context?: { kind: 'dataset'; id: string };
}

/**
 * Opens the panel from anywhere in this tab (the palette's command): once
 * the dialog it was run from has closed and given focus back (at most a
 * second), so the panel keeps the focus it takes.
 */
export const OPEN_ASK = 'socio:open-ask';
export function openAsk(opening: AskOpening = {}) {
    const start = performance.now();
    const open = () => {
        if (
            document.querySelector('[role="dialog"]:not([data-slot="sheet-content"])') &&
            performance.now() - start < 1000
        ) {
            requestAnimationFrame(open);
        } else {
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

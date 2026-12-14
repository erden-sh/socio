import { PAGE_CONTENT_MAX, PAGE_TITLE_MAX } from '@socio/shared/pages/page-draft';
import type { Page } from '@socio/shared/pages/page-library';

import { reviewEditsLine } from '../chat/page-review';
import { type Line, pages, spaces, webPages, type Words } from '../i18n/words';
import type { OutboxRow, UnsentWrite } from '../sync/outbox';
import type { EditorDraft, EditorText } from '../sync/page-drafts';
import {
    decodeSave,
    PAGE_CREATE_KIND,
    PAGE_SAVE_KIND,
    pageConflictLane,
    type PageCreateText,
    pageWriteLanes,
} from '../sync/page-save';

// The page editor's view models, with no React Native: where the
// editor starts, and the save line under the title. tests/editor/page-editor.test.ts.
// Its words are lines (words.ts): the editor's own of `app.pages` (`editor.*`), and
// the web's page view's (`pages`: Saving…, Visual editor, Markdown source, a draft
// over the limits) and a Space's (`app.spaces`: Waiting to send, Untitled page)
// where the phone says what they say. A page's title and text are data.

/** What the outbox holds that the editor reads (the open scope's). */
export interface EditorOutbox {
    rows(): OutboxRow[];
    unsent(): UnsentWrite[];
    resolve(kind: string, localId: string): string | null;
}

const parse = <T>(text: string): T | null => {
    try {
        return JSON.parse(text) as T;
    } catch {
        return null;
    }
};

/**
 * Where the editor opens, newest first: the editor draft a kill or a dead
 * WebView left (the draft's `stored`), then the page's newest save still in the
 * outbox (its draft, on the base that row stands on), then a create made on
 * the phone that hasn't gone, then the body the phone holds. Null when there
 * is none (offline, never opened): the screen says to open it online. A
 * refused save (a conflict) is never where it opens: the page shows theirs
 * under the banner, as the reader does.
 */
export function editorStart(
    stored: EditorDraft | undefined,
    outbox: EditorOutbox,
    pageId: string,
    body: Page | null,
): EditorDraft | null {
    if (stored !== undefined) {
        return stored;
    }
    const lanes = pageWriteLanes(outbox, pageId);
    const writes = outbox.rows().filter((row) => lanes.has(row.lane));
    for (const row of [...writes].reverse()) {
        if (row.kind === PAGE_SAVE_KIND) {
            try {
                const save = decodeSave(row.payload);
                return {
                    spaceId: save.spaceId,
                    revision: save.base.revision,
                    title: save.draft.title,
                    content: save.draft.content,
                };
            } catch {
                continue;
            }
        }
        if (row.kind === PAGE_CREATE_KIND) {
            const create = parse<PageCreateText>(row.payload);
            if (create !== null && typeof create.title === 'string' && typeof create.content === 'string') {
                return { spaceId: create.spaceId, revision: 1, title: create.title, content: create.content };
            }
        }
    }
    return body === null
        ? null
        : { spaceId: body.spaceId, revision: body.revision, title: body.title, content: body.content };
}

/** The editor's bar title: a page's, or a page review's draft's. */
export const EDIT_PAGE = pages('editor.title');
export const EDIT_REVIEW_DRAFT = pages('editor.title-review');
/** The bar's button to the other mode, as the web's page menu names them. */
export const SHOW_RICH = webPages('document.menu.visual');
export const SHOW_SOURCE = webPages('document.menu.source');
/** Source mode's heading over its field, and the field's name for screen readers (the web's). */
export const SOURCE_HEADING = webPages('document.source.heading');
export const SOURCE_LABEL = webPages('document.source.label');
/** Source mode's title field's name for screen readers (the web's). */
export const TITLE_FIELD_LABEL = webPages('title.label');

/** The save line's words: the editor's own Saved and Couldn't save, the web's Saving…, a Space's Waiting to send. */
export const SAVED = pages('editor.saved');
export const SAVING = webPages('document.status.saving');
export const WAITING_TO_SEND = spaces('library.waiting');
export const COULDNT_SAVE = pages('editor.not-saved');

export type SaveLineTone = 'muted' | 'destructive';

export interface SaveLine {
    readonly text: Words;
    readonly tone: SaveLineTone;
    /** The draft's own problem (a page's limits, the web's words), under the line. */
    readonly detail: Line | null;
}

export interface SaveLineInput {
    readonly outbox: Pick<EditorOutbox, 'rows' | 'unsent' | 'resolve'>;
    readonly pageId: string;
    /** The draft's problem (`draftProblem`): a draft over a page's limits never queues. */
    readonly draftError: Line | undefined;
    /** Changed within the draft's debounce (the session's `editing`). */
    readonly editing: boolean;
    /** False only when NetInfo says there is no network. */
    readonly connected: boolean;
    /** The outbox holds every lane for a sign-in (a 401), or writes wait for an update. */
    readonly held: boolean;
}

/**
 * The editor's save line, from the outbox's state (the web's "Saving…" and
 * "Could not save", with the phone's "Waiting to send"): a refused save of the
 * page, or a draft over a page's limits, is "Couldn't save"; a row in flight
 * "Saving…"; a row waiting while offline or held "Waiting to send"; typing not
 * yet handed to the outbox "Saving…"; otherwise "Saved".
 */
export function saveLine(input: SaveLineInput): SaveLine {
    const { outbox, pageId } = input;
    if (input.draftError !== undefined) {
        return { text: COULDNT_SAVE, tone: 'destructive', detail: input.draftError };
    }
    const lanes = pageWriteLanes(outbox, pageId);
    for (const lane of [...lanes]) {
        if (lane.startsWith('page:')) {
            lanes.add(pageConflictLane(lane.slice('page:'.length)));
        }
    }
    const saves = (write: { readonly lane: string; readonly kind: string }) =>
        lanes.has(write.lane) && (write.kind === PAGE_SAVE_KIND || write.kind === PAGE_CREATE_KIND);
    if (outbox.unsent().some(saves)) {
        return { text: COULDNT_SAVE, tone: 'destructive', detail: null };
    }
    const rows = outbox.rows().filter(saves);
    if (rows.some((row) => row.state === 'inflight')) {
        return { text: SAVING, tone: 'muted', detail: null };
    }
    if (rows.length > 0) {
        return {
            text: input.connected && !input.held ? SAVING : WAITING_TO_SEND,
            tone: 'muted',
            detail: null,
        };
    }
    if (input.editing) {
        return { text: input.connected && !input.held ? SAVING : WAITING_TO_SEND, tone: 'muted', detail: null };
    }
    return { text: SAVED, tone: 'muted', detail: null };
}

/** A page's draft over the limits, in the web's words (`pageDraftError`'s, as a key). */
export const PAGE_LIMITS = webPages('document.save-errors.invalid', {
    title: PAGE_TITLE_MAX,
    content: PAGE_CONTENT_MAX,
});

/**
 * The draft's problem as the save line says it, from its `error()` (shared's English, never shown):
 * a page's over the limits; a review's draft over them or with no text (`reviewEditsLine`).
 */
export function draftProblem(error: string | undefined, text: EditorText, kind: 'page' | 'review'): Line | undefined {
    if (error === undefined) {
        return undefined;
    }
    return kind === 'review' ? (reviewEditsLine(text) ?? error) : PAGE_LIMITS;
}

export const REVIEW_EDITS_HERE = pages('editor.review-line');
export const REVIEW_CANT_SAVE = pages('editor.review-cant-save');

/**
 * A page review's editor's line: nothing goes until the review's Save, so it
 * says where the edits are, or what keeps them from saving (a page's limits
 * and the review's: some text).
 */
export function reviewEditLine(draftError: Line | undefined): SaveLine {
    return draftError === undefined
        ? { text: REVIEW_EDITS_HERE, tone: 'muted', detail: null }
        : { text: REVIEW_CANT_SAVE, tone: 'destructive', detail: draftError };
}

/** Advanced mode's line: the editor's base revision, the base the queued save stands on, and its lane. */
export function advancedLine(outbox: EditorOutbox, pageId: string, revision: number): Words {
    const lanes = pageWriteLanes(outbox, pageId);
    const row = outbox
        .rows()
        .filter((each) => lanes.has(each.lane) && each.kind === PAGE_SAVE_KIND)
        .at(-1);
    let base = '–';
    if (row !== undefined) {
        try {
            base = String(decodeSave(row.payload).base.revision);
        } catch {
            base = '?';
        }
    }
    const lane = row?.lane ?? [...lanes][0] ?? '';
    return pages('editor.advanced', { revision: String(revision), base, lane });
}

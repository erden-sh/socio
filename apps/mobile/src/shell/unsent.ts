import { PROFILE_FIELDS, PROFILE_LABELS } from '@socio/shared/memory';
import { pageTitle } from '@socio/shared/pages/page-draft';

import { chat, inbox, type Line, moduleName, PAGES, pages, unsent, UNSENT, type Words } from '../i18n/words';
import {
    CHAT_DELETE_KIND,
    CHAT_UPDATE_KIND,
    type ChatUpdatePayload,
    REACTION_KIND,
    STEERING_CANCEL_KIND,
    STEERING_EDIT_KIND,
    type SteeringEditPayload,
} from '../sync/chat-manage';
import { CHAT_MESSAGE_KIND, type ChatMessagePayload } from '../sync/chat-send';
import {
    ISSUE_ATTACHMENT_KIND,
    ISSUE_ATTACHMENT_REFUSALS,
    type IssueAttachmentPayload,
} from '../sync/issue-attachments';
import {
    COMMENT_DELETE_KIND,
    COMMENT_EDIT_KIND,
    COMMENT_REFUSALS,
    type CommentEditPayload,
    ISSUE_COMMENT_KIND,
    type IssueCommentPayload,
} from '../sync/issue-comments';
import { ISSUE_CREATE_KIND, type IssueCreatePayload, ISSUE_REFUSALS, unsentIssueFields } from '../sync/issue-create';
import {
    ISSUE_EDIT_REFUSALS,
    ISSUE_UPDATE_KIND,
    ISSUE_VOTE_KIND,
    type IssueUpdatePayload,
    type IssueVotePayload,
} from '../sync/issue-edit';
import { isLocalIssue } from '../sync/local-ids';
import {
    MEMORY_ADD_KIND,
    MEMORY_APPROVE_KIND,
    MEMORY_CONFIRM_KIND,
    MEMORY_DELETE_KIND,
    MEMORY_REASON,
    MEMORY_UPDATE_KIND,
    type MemoryAddPayload,
    type MemoryUpdatePayload,
    PROFILE_CLEAR_KIND,
    PROFILE_SAVE_KIND,
    type ProfileSavePayload,
} from '../sync/memory-writes';
import { NEW_CHAT_KIND, type NewChatPayload } from '../sync/new-chat';
import { type HoldGroup, UNSENT_GONE, type UnsentWrite } from '../sync/outbox';
import {
    PAGE_COVER_KIND,
    PAGE_DELETE_KIND,
    PAGE_FOLDER_KIND,
    PAGE_MANAGE_REFUSALS,
    PAGE_MOVE_KIND,
    type PageCoverPayload,
    type PageCreatePayload,
} from '../sync/page-manage';
import {
    decodeSave,
    isLocalPage,
    PAGE_CREATE_KIND,
    PAGE_SAVE_KIND,
    PAGE_SAVE_REFUSALS,
    type PageText,
} from '../sync/page-save';
import { pageOfLane } from '../sync/pages';
import { ROOM_MESSAGE_KIND } from '../sync/room-send';
import {
    GOAL_COMMENT_KIND,
    type GoalCommentPayload,
    SCHEDULE_ACTION_KIND,
    SCHEDULE_REASON,
    type ScheduleActionPayload,
} from '../sync/schedule-writes';

import { UNTITLED_CHAT_LINE } from './chat-list';
import { UNTITLED_PAGE_LINE } from './space-library';

// The account sheet's Unsent list: every write
// the server refused, oldest first, with what it was, where it went, why it
// didn't go (plain words, never the server's text), what it holds back, and
// the text Copy takes. A chat that answered 404 or 410 says "You no longer have
// access". Every word of its own is a line (`app.unsent`, and the app's or the
// web's keys where the words and their sense are the same); titles, names and
// what the person wrote are data. No React Native, so tests/shell runs it under Node.

/** An Unsent line: `key` in UNSENT. */
const line = (key: string, values?: Words['values']): Words => unsent(key, values);
const reason = (key: string) => `${UNSENT}:reason.${key}`;
/** A page write's reason: the page menus' words for it (`app.pages`' `not-saved.why`). */
const pageReason = (key: string) => `${PAGES}:not-saved.why.${key}`;

/**
 * The key of a refusal's code (`ns:key`), never the server's text; any other code says
 * `UNSENT_FALLBACK`.
 */
export const UNSENT_REASON_KEYS: Readonly<Record<string, string>> = {
    [UNSENT_GONE]: reason('gone'),
    'no-chat': reason('no-chat'),
    'socio-gone': reason('socio-gone'),
    'too-large': reason('too-large'),
    'http-413': reason('too-large'),
    content: reason('invalid'),
    'http-400': reason('invalid'),
    refused: reason('refused'),
    'http-403': reason('refused'),
    'attachment-failed': reason('file-failed'),
    'attachment-expired': reason('file-failed'),
    'copy-failed': reason('file-failed'),
    delivered: reason('delivered'),
    conflict: reason('conflict'),
    // A filing's refusals, never the server's text ("Only an admin can change this.").
    [ISSUE_REFUSALS.invalid]: reason('issue-invalid'),
    [ISSUE_REFUSALS.forbidden]: reason('issue-refused'),
    [ISSUE_REFUSALS.runGone]: reason('run-gone'),
    // Issue comments.
    [COMMENT_REFUSALS.invalid]: reason('invalid'),
    [COMMENT_REFUSALS.notYours]: reason('comment-not-yours'),
    [COMMENT_REFUSALS.noIssue]: reason('no-issue'),
    [COMMENT_REFUSALS.noComment]: reason('no-comment'),
    // Issue field edits and votes (no-issue is the comments' code, worded above).
    [ISSUE_EDIT_REFUSALS.conflict]: reason('issue-conflict'),
    [ISSUE_EDIT_REFUSALS.invalid]: reason('issue-edit-invalid'),
    [ISSUE_EDIT_REFUSALS.forbidden]: reason('issue-edit-refused'),
    // Files on an issue (a 413 is either cause: the server answers both alike).
    [ISSUE_ATTACHMENT_REFUSALS.tooLarge]: reason('issue-file-too-large'),
    [ISSUE_ATTACHMENT_REFUSALS.type]: reason('issue-file-type'),
    [ISSUE_ATTACHMENT_REFUSALS.invalid]: reason('issue-file-invalid'),
    [ISSUE_ATTACHMENT_REFUSALS.missing]: reason('issue-file-missing'),
    // Memories.
    [MEMORY_REASON.gone]: reason('memory-gone'),
    [MEMORY_REASON.noMemory]: reason('no-memory'),
    // Schedules and goals.
    [SCHEDULE_REASON.closed]: reason('schedule-closed'),
    [SCHEDULE_REASON.gone]: reason('schedule-gone'),
    [SCHEDULE_REASON.goalClosed]: reason('goal-closed'),
    [SCHEDULE_REASON.goalGone]: reason('goal-gone'),
    // A page's save ("Couldn’t save"; a conflict's `conflict` is worded above, and its page's banner
    // settles it), and creating, moving and deleting pages, and covers: the page menus' words.
    [PAGE_SAVE_REFUSALS.deleted]: pageReason('page-deleted'),
    [PAGE_SAVE_REFUSALS.refused]: pageReason('page-refused'),
    [PAGE_SAVE_REFUSALS.invalid]: pageReason('page-invalid'),
    [PAGE_SAVE_REFUSALS.noPage]: pageReason('no-page'),
    [PAGE_SAVE_REFUSALS.folder]: pageReason('page-is-folder'),
    [PAGE_MANAGE_REFUSALS.noParent]: pageReason('no-parent'),
    [PAGE_MANAGE_REFUSALS.parentDeleted]: pageReason('parent-deleted'),
    [PAGE_MANAGE_REFUSALS.moveTarget]: pageReason('move-target'),
    [PAGE_MANAGE_REFUSALS.newSubpages]: pageReason('new-subpages'),
    [PAGE_MANAGE_REFUSALS.hasSubpages]: pageReason('has-subpages'),
    [PAGE_MANAGE_REFUSALS.deleteRefused]: pageReason('delete-refused'),
    [PAGE_MANAGE_REFUSALS.coverTooLarge]: pageReason('cover-too-large'),
    [PAGE_MANAGE_REFUSALS.coverType]: pageReason('cover-type'),
    [PAGE_MANAGE_REFUSALS.coverGone]: pageReason('cover-gone'),
    'upload-failed': pageReason('upload-failed'),
    'upload-missing': pageReason('upload-missing'),
    // A chat's model the server doesn't take (chat-manage.ts).
    model: reason('model'),
    // A room's refusals, by the code the server sends, and a Telegram topic's.
    archived: reason('room-archived'),
    rooms_off: reason('rooms-off'),
    read_only: reason('read-only'),
    not_admin: reason('not-admin'),
    not_initiator: reason('not-initiator'),
    telegram: reason('telegram'),
};
/** The writes on one issue, which say `CB-<n>` where they went. */
const ISSUE_KINDS = new Set([
    ISSUE_COMMENT_KIND,
    COMMENT_EDIT_KIND,
    COMMENT_DELETE_KIND,
    ISSUE_UPDATE_KIND,
    ISSUE_VOTE_KIND,
    ISSUE_ATTACHMENT_KIND,
]);
/** An issue filed offline, not numbered yet (the filing's `CB-?`). */
const PENDING_ISSUE_REF = 'CB-?';
/** Why, for a code with no words of its own. */
export const UNSENT_FALLBACK = line('reason.other');
/** What a filing is: a new issue, here and in the label of the Board's unnumbered (`CB-?`) row. */
export const NEW_ISSUE = line('what.new-issue');
/** Where a filing went: the board. */
export const ISSUE_BOARD = line('where.board');
/** A chat the workspace no longer lists. */
export const UNKNOWN_CHAT = line('where.a-chat');
/** Where a memory's write went: the feature's name. */
export const MEMORIES_WHERE = moduleName('title.memories');
/** Where a profile's write went. */
export const PROFILE_WHERE = line('where.profile');
/** Where a schedule's or a goal's write went: the feature's short name. */
export const SCHEDULES_WHERE = moduleName('nav.schedules');
/** A page save's button when its page is gone: the review sheet's words. */
export const SAVE_AS_NEW_PAGE = pages('review.save-as-new');
/** A page conflict's button: its page, where the banner settles it (a page review card's words). */
export const OPEN_PAGE = chat('cards.review.open-page');
/** Where a page's write went when the phone doesn't list its Space (the Inbox's words). */
export const SOME_SPACE = inbox('pages.some-space');

/** A memory's or the profile's conflict on Memories, where Keep mine and Keep theirs follow. */
export const UNSENT_SAVE_CONFLICT = line('reason.conflict', { context: 'save' });

/** The list's heading in the Account sheet, and the Unsent page's title. */
export const UNSENT_TITLE = line('title');
/** The Unsent page with nothing in it. */
export const UNSENT_EMPTY = line('empty');
/** A refused filing's button: File an issue, on what was written. */
export const UNSENT_EDIT = line('edit');
/** Discard's question: it won't be sent, and what was written goes with it when there is any. */
export const discardQuestion = (written: boolean) => ({
    title: line('discard.title'),
    message: written ? line('discard.message', { context: 'written' }) : line('discard.message'),
});
/** The alert when Save as a new page didn't work (the page conflict's title). */
export const SAVE_AS_NEW_FAILED = { title: pages('failed'), message: line('not-saved-as-new') } as const;

// The outbox's words for a write still on the phone (`OUTBOX_COPY`'s), as the composer says them under
// a message: the Board's unnumbered filings and Schedules' pending lines say them too.
/** A write the outbox holds or is sending. */
export const OUTBOX_WAITING = chat('composer.waiting');
/** A write the phone sent but can't tell arrived. */
export const OUTBOX_UNCONFIRMED = chat('composer.unconfirmed');
/** A refused write, where why is said elsewhere or not at all (a goal's comment). */
export const OUTBOX_NOT_SENT = chat('composer.not-sent');

/** The page writes, which say their Space where they went and the page's title in what. */
const PAGE_KINDS: readonly string[] = [
    PAGE_SAVE_KIND,
    PAGE_CREATE_KIND,
    PAGE_MOVE_KIND,
    PAGE_DELETE_KIND,
    PAGE_COVER_KIND,
    PAGE_FOLDER_KIND,
];
/** A save refused because its page is gone: the list offers Save as a new page. */
const PAGE_GONE: readonly string[] = [PAGE_SAVE_REFUSALS.deleted, PAGE_SAVE_REFUSALS.noPage, UNSENT_GONE];

/** A schedule action's what: the action, as the line's context ("Pause schedule"). */
const SCHEDULE_ACTIONS: readonly string[] = ['pause', 'resume', 'cancel'];

const MEMORY_KINDS: readonly string[] = [
    MEMORY_ADD_KIND,
    MEMORY_UPDATE_KIND,
    MEMORY_APPROVE_KIND,
    MEMORY_CONFIRM_KIND,
    MEMORY_DELETE_KIND,
];
const PROFILE_KINDS: readonly string[] = [PROFILE_SAVE_KIND, PROFILE_CLEAR_KIND];

export interface UnsentListRow {
    readonly id: string;
    /** What it was: "Message", "Rename", ... */
    readonly what: Words;
    /** Where it went: the chat's title (data), Memories, Your profile or Schedules. */
    readonly where: Line;
    /** Why it didn't go, in plain words. */
    readonly why: Words;
    /** "2 more wait behind it", or null. */
    readonly holding: Words | null;
    /** What the person wrote, shown and copied; null when there is nothing to copy (a reaction, a delete). */
    readonly text: string | null;
    /** Whether it offers Edit: a refused filing reopens FileIssue with what was written. */
    readonly editable: boolean;
    /** A page's save whose page is gone: Save as a new page, in this Space by default. */
    readonly saveAsNew: { readonly spaceId: string; readonly mine: PageText } | null;
    /** Whether it offers Retry: a page's save refused because its page is a folder now, sent once it is a page again. */
    readonly retry: boolean;
    /** A page's conflict: Open page, where its banner settles it. */
    readonly opens: { readonly spaceId: string; readonly pageId: string } | null;
    /** What a screen reader says for the row, its parts joined by ", ". */
    readonly accessibilityLabel: readonly Line[];
}

export interface UnsentListContext {
    /** A chat's title by its server id, or null when the workspace doesn't list it. */
    readonly chatTitle: (threadId: string) => string | null;
    /** A local id's server id (new chats), or null. */
    readonly resolve: (localId: string) => string | null;
    /** An issue's local key's number (`ids`' `issue`), or null while its create hasn't resolved. */
    readonly issueNumber?: (localKey: string) => string | null;
    /** A Space's name, or null when the phone doesn't list it. */
    readonly spaceName?: (spaceId: string) => string | null;
    /** A page's title as the phone holds it (its summary), or null. */
    readonly pageTitle?: (spaceId: string, pageId: string) => string | null;
    /** A page's server id for its local id (`ids`' `page`), or null while its create hasn't resolved. */
    readonly pageId?: (localId: string) => string | null;
}

/** The badge's label: null for none, `9+` past nine. */
export function unsentBadge(count: number): string | null {
    if (count <= 0) {
        return null;
    }
    return count > 9 ? '9+' : String(count);
}

/** Why a write didn't go, by its code: never the server's text. */
export function unsentWhy(code: string): Words {
    const key = UNSENT_REASON_KEYS[code];
    return key === undefined ? UNSENT_FALLBACK : { key };
}

/**
 * A refused write's line where its row has no other room for why, as the Board's unnumbered filings
 * say it: "Not sent: That run is no longer available".
 */
export const notSentWhy = (code: string): Words => line('not-sent', { why: unsentWhy(code) });

function parse(write: UnsentWrite): Record<string, unknown> | null {
    try {
        const value: unknown = JSON.parse(write.payload);
        return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** A page's title as a line's `title`: its own, else "Untitled page". */
const titled = (title: string): Line => pageTitle(title) || UNTITLED_PAGE_LINE;

/** A page's title and text as Copy takes them: the title, a blank line, then the text when it has one. */
const pageCopy = (page: Partial<PageText> | null) => {
    const title = text(page?.title);
    const body = text(page?.content);
    return title !== null && body !== null ? `${title}\n\n${body}` : (title ?? body);
};

/** A page write's what: "Couldn’t save “Roadmap”", "Move “Roadmap”", ... */
function describePage(
    write: UnsentWrite,
    payload: Record<string, unknown> | null,
    context: UnsentListContext,
): { what: Words; text: string | null } {
    const spaceId = typeof payload?.spaceId === 'string' ? payload.spaceId : null;
    const pageId = typeof payload?.pageId === 'string' ? payload.pageId : null;
    const held = spaceId === null || pageId === null ? null : (context.pageTitle?.(spaceId, pageId) ?? null);
    /** Its words with the page's title when the phone holds it ("Move “Roadmap”"), else without ("Move a page"). */
    const named = (key: string) =>
        held === null ? line(`what.${key}`) : line(`what.${key}`, { context: 'named', title: titled(held) });
    switch (write.kind) {
        case PAGE_SAVE_KIND: {
            const draft = (payload?.draft ?? null) as Partial<PageText> | null;
            const title = typeof draft?.title === 'string' ? draft.title : (held ?? '');
            return { what: line('what.save', { title: titled(title) }), text: pageCopy(draft) };
        }
        case PAGE_CREATE_KIND: {
            const create = payload as Partial<PageCreatePayload> | null;
            const title = titled(typeof create?.title === 'string' ? create.title : '');
            return {
                what: line(create?.folder === true ? 'what.new-folder' : 'what.new-page', { title }),
                text: pageCopy(create),
            };
        }
        case PAGE_MOVE_KIND:
            return { what: named('move'), text: null };
        case PAGE_DELETE_KIND:
            return { what: named('delete'), text: null };
        case PAGE_FOLDER_KIND:
            // CB-426: the web's menu words, with the page's title.
            return { what: named(payload?.folder === true ? 'to-folder' : 'to-page'), text: null };
        default: {
            const removed = (payload as Partial<PageCoverPayload> | null)?.change?.kind === 'remove';
            return { what: named(removed ? 'remove-cover' : 'cover'), text: null };
        }
    }
}

/** A page's save whose page is gone, with what the person wrote: Save as a new page takes it. */
function savedAsNew(write: UnsentWrite): UnsentListRow['saveAsNew'] {
    if (write.kind !== PAGE_SAVE_KIND || !PAGE_GONE.includes(write.reason)) {
        return null;
    }
    try {
        const save = decodeSave(write.payload);
        return { spaceId: save.spaceId, mine: { title: save.draft.title, content: save.draft.content } };
    } catch {
        return null;
    }
}

/** A page's conflict opens its page, by the id its lane names (the server's once its create resolved). */
function conflictPage(
    write: UnsentWrite,
    payload: Record<string, unknown> | null,
    context: UnsentListContext,
): UnsentListRow['opens'] {
    if (write.kind !== PAGE_SAVE_KIND || write.reason !== PAGE_SAVE_REFUSALS.conflict) {
        return null;
    }
    const theirs = payload?.theirs as { spaceId?: unknown } | undefined;
    const spaceId =
        typeof theirs?.spaceId === 'string'
            ? theirs.spaceId
            : typeof payload?.spaceId === 'string'
              ? payload.spaceId
              : null;
    const named = pageOfLane(write.lane) ?? (typeof payload?.pageId === 'string' ? payload.pageId : null);
    if (spaceId === null || named === null) {
        return null;
    }
    return { spaceId, pageId: isLocalPage(named) ? (context.pageId?.(named) ?? named) : named };
}

/** What the write was and what of it the person wrote. */
function describe(
    write: UnsentWrite,
    payload: Record<string, unknown> | null,
    context: UnsentListContext,
): { what: Words; text: string | null } {
    if (PAGE_KINDS.includes(write.kind)) {
        return describePage(write, payload, context);
    }
    switch (write.kind) {
        case CHAT_MESSAGE_KIND:
        case ROOM_MESSAGE_KIND: {
            const message = payload as Partial<ChatMessagePayload> | null;
            const files = Array.isArray(message?.attachments) ? message.attachments.length : 0;
            const what = files === 0 ? line('what.message') : line('what.message', { context: 'files', count: files });
            return { what, text: text(message?.text) };
        }
        case ISSUE_CREATE_KIND: {
            const filing = payload as Partial<IssueCreatePayload> | null;
            const title = text(filing?.title);
            const body = text(filing?.body);
            return {
                what: NEW_ISSUE,
                text: title !== null && body !== null ? `${title}\n\n${body}` : (title ?? body),
            };
        }
        case ISSUE_COMMENT_KIND:
            return { what: line('what.comment'), text: text((payload as Partial<IssueCommentPayload> | null)?.body) };
        case COMMENT_EDIT_KIND:
            return {
                what: line('what.edited-comment'),
                text: text((payload as Partial<CommentEditPayload> | null)?.body),
            };
        case COMMENT_DELETE_KIND:
            return { what: line('what.delete-comment'), text: null };
        case ISSUE_UPDATE_KIND: {
            // What the person wrote: a new title and description, when they changed them.
            const fields = (payload as Partial<IssueUpdatePayload> | null)?.fields;
            const written = [fields?.title?.value, fields?.body?.value, fields?.resolution?.value]
                .map(text)
                .filter((value): value is string => value !== null);
            return { what: line('what.issue-edit'), text: written.length === 0 ? null : written.join('\n\n') };
        }
        case ISSUE_VOTE_KIND:
            return {
                what: line(
                    (payload as Partial<IssueVotePayload> | null)?.vote === false ? 'what.remove-vote' : 'what.vote',
                ),
                text: null,
            };
        case ISSUE_ATTACHMENT_KIND: {
            const name = text((payload as Partial<IssueAttachmentPayload> | null)?.name);
            return {
                what: name === null ? line('what.file') : line('what.file', { context: 'named', name }),
                text: null,
            };
        }
        case NEW_CHAT_KIND:
            return { what: line('what.new-chat'), text: text((payload as Partial<NewChatPayload> | null)?.title) };
        case STEERING_EDIT_KIND:
            return {
                what: line('what.edited-message'),
                text: text((payload as Partial<SteeringEditPayload> | null)?.text),
            };
        case STEERING_CANCEL_KIND:
            return { what: line('what.cancel-queued'), text: null };
        case CHAT_UPDATE_KIND: {
            const update = payload as Partial<ChatUpdatePayload> | null;
            const title = text(update?.title);
            if (title !== null) {
                return { what: line('what.rename'), text: title };
            }
            if (update?.inference !== undefined && update.archived === undefined) {
                return { what: line('what.chat-model'), text: null };
            }
            return { what: line(update?.archived === false ? 'what.unarchive' : 'what.archive'), text: null };
        }
        case CHAT_DELETE_KIND:
            return { what: line('what.delete-chat'), text: null };
        case REACTION_KIND:
            return { what: line('what.reaction'), text: null };
        case MEMORY_ADD_KIND:
            return { what: line('what.new-memory'), text: text((payload as Partial<MemoryAddPayload> | null)?.text) };
        case MEMORY_UPDATE_KIND: {
            const update = payload as Partial<MemoryUpdatePayload> | null;
            const edited = text(update?.text);
            if (edited !== null) {
                return { what: line('what.edited-memory'), text: edited };
            }
            return {
                what: line(update?.shareable === false ? 'what.stop-sharing-memory' : 'what.share-memory'),
                text: null,
            };
        }
        case MEMORY_APPROVE_KIND:
            return { what: line('what.approve-memory'), text: null };
        case MEMORY_CONFIRM_KIND:
            return { what: line('what.still-true'), text: null };
        case MEMORY_DELETE_KIND:
            return { what: line('what.delete-memory'), text: null };
        case PROFILE_SAVE_KIND: {
            const fields = (payload as Partial<ProfileSavePayload> | null)?.fields ?? {};
            const lines = PROFILE_FIELDS.flatMap((field) =>
                typeof fields[field] === 'string' ? [`${PROFILE_LABELS[field]}: ${fields[field]}`] : [],
            );
            return { what: line('what.profile'), text: lines.length === 0 ? null : lines.join('\n') };
        }
        case PROFILE_CLEAR_KIND:
            return { what: line('what.clear-profile'), text: null };
        case SCHEDULE_ACTION_KIND: {
            const action = (payload as Partial<ScheduleActionPayload> | null)?.action;
            return {
                what:
                    action !== undefined && SCHEDULE_ACTIONS.includes(action)
                        ? line('what.schedule', { context: action })
                        : line('what.schedule'),
                text: null,
            };
        }
        case GOAL_COMMENT_KIND:
            return {
                what: line('what.goal-comment'),
                text: text((payload as Partial<GoalCommentPayload> | null)?.body),
            };
        default:
            return { what: line('what.change'), text: null };
    }
}

function chatOf(write: UnsentWrite, payload: Record<string, unknown> | null, context: UnsentListContext): Line {
    if (write.kind === ISSUE_CREATE_KIND) {
        return ISSUE_BOARD;
    }
    if (ISSUE_KINDS.has(write.kind)) {
        // Issue comments, edits and votes: the issue it was on, `CB-?` while one filed offline has no number.
        const issue = typeof payload?.issue === 'string' ? payload.issue : null;
        const number = issue === null ? null : isLocalIssue(issue) ? (context.issueNumber?.(issue) ?? null) : issue;
        return number === null ? PENDING_ISSUE_REF : `CB-${number}`;
    }
    if (MEMORY_KINDS.includes(write.kind)) {
        return MEMORIES_WHERE;
    }
    if (PROFILE_KINDS.includes(write.kind)) {
        return PROFILE_WHERE;
    }
    if (write.kind === SCHEDULE_ACTION_KIND || write.kind === GOAL_COMMENT_KIND) {
        return SCHEDULES_WHERE;
    }
    if (PAGE_KINDS.includes(write.kind)) {
        const spaceId = typeof payload?.spaceId === 'string' ? payload.spaceId : null;
        return (spaceId === null ? null : (context.spaceName?.(spaceId) ?? null)) ?? SOME_SPACE;
    }
    const named = typeof payload?.threadId === 'string' ? payload.threadId : null;
    // A new chat's create is its own row: its id is the chat's local id.
    const local = named ?? (write.kind === NEW_CHAT_KIND ? write.id : null);
    if (local === null) {
        return UNKNOWN_CHAT;
    }
    if (write.kind === NEW_CHAT_KIND) {
        return text((payload as Partial<NewChatPayload> | null)?.title) ?? UNTITLED_CHAT_LINE;
    }
    const title = context.chatTitle(context.resolve(local) ?? local);
    return title === null ? UNKNOWN_CHAT : title.trim() === '' ? UNTITLED_CHAT_LINE : title;
}

/** At most this many characters of a row's text go in its screen-reader label: a page's whole body would be read out. */
export const UNSENT_LABEL_TEXT_MAX = 200;

/** A row's text for its label: one line, at most UNSENT_LABEL_TEXT_MAX characters, cut at a word with "…". */
export function labelExcerpt(text: string | null): string | null {
    const line = text?.replace(/\s+/g, ' ').trim() ?? '';
    if (line === '') {
        return null;
    }
    if (line.length <= UNSENT_LABEL_TEXT_MAX) {
        return line;
    }
    const cut = line.slice(0, UNSENT_LABEL_TEXT_MAX - 1);
    const space = cut.lastIndexOf(' ');
    return `${(space > UNSENT_LABEL_TEXT_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The list's rows, oldest first, each with how many rows its refusal holds back (`holds()`). */
export function unsentListRows(
    writes: readonly UnsentWrite[],
    groups: readonly HoldGroup[],
    context: UnsentListContext,
): UnsentListRow[] {
    const held = new Map(groups.map((group) => [group.root.id, group.rows.length]));
    return [...writes]
        .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((write) => {
            const payload = parse(write);
            const { what, text: written } = describe(write, payload, context);
            const where = chatOf(write, payload, context);
            const why = unsentWhy(write.reason);
            const behind = held.get(write.id) ?? 0;
            const holding = behind === 0 ? null : line('holding', { count: behind });
            return {
                id: write.id,
                what,
                where,
                why,
                holding,
                text: written,
                editable: unsentIssueFields(write) !== null,
                saveAsNew: savedAsNew(write),
                retry: write.kind === PAGE_SAVE_KIND && write.reason === PAGE_SAVE_REFUSALS.folder,
                opens: conflictPage(write, payload, context),
                accessibilityLabel: [what, where, labelExcerpt(written), why, holding].filter(
                    (part): part is Line => part !== null && part !== '',
                ),
            };
        });
}

/**
 * At most this many rows show in the Account sheet; past them, "See all" opens the Unsent page with every
 * row. Two, so See all and Sign out stay on the screen: five pushed both off it on both platforms.
 */
export const UNSENT_SHOWN = 2;

/**
 * The rows the sheet draws, and the label of the button to the Unsent page when there are more
 * ("See all 3 unsent").
 * The sheet sizes to its content, and on iOS a ScrollView inside it was taken as the sheet's own (its
 * top cut off), so the sheet doesn't scroll: it shows the oldest `UNSENT_SHOWN`, and the page (its
 * own ScrollView) lists them all, each with Copy and Discard.
 */
export function shownUnsent<Row>(rows: readonly Row[]): {
    readonly shown: readonly Row[];
    readonly seeAll: Words | null;
} {
    return {
        shown: rows.slice(0, UNSENT_SHOWN),
        seeAll: rows.length > UNSENT_SHOWN ? line('see-all', { count: rows.length }) : null,
    };
}

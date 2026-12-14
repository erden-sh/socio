import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';

import { ACTIONS } from '../../src/chat/long-press';
import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { type Line, say, type Translate, UNSENT, type Words } from '../../src/i18n/words';
import { pendingIssueRows } from '../../src/shell/issue-filing';
import {
    discardQuestion,
    ISSUE_BOARD,
    MEMORIES_WHERE,
    NEW_ISSUE,
    notSentWhy,
    OPEN_PAGE,
    OUTBOX_NOT_SENT,
    OUTBOX_UNCONFIRMED,
    OUTBOX_WAITING,
    PROFILE_WHERE,
    SAVE_AS_NEW_FAILED,
    SAVE_AS_NEW_PAGE,
    SCHEDULES_WHERE,
    shownUnsent,
    SOME_SPACE,
    UNKNOWN_CHAT,
    UNSENT_EDIT,
    UNSENT_EMPTY,
    UNSENT_FALLBACK,
    UNSENT_REASON_KEYS,
    UNSENT_SAVE_CONFLICT,
    UNSENT_TITLE,
    type UnsentListContext,
    unsentListRows,
    type UnsentListRow,
    unsentWhy,
} from '../../src/shell/unsent';
import {
    CHAT_DELETE_KIND,
    CHAT_UPDATE_KIND,
    REACTION_KIND,
    STEERING_CANCEL_KIND,
    STEERING_EDIT_KIND,
} from '../../src/sync/chat-manage';
import { CHAT_MESSAGE_KIND } from '../../src/sync/chat-send';
import { ISSUE_ATTACHMENT_KIND, ISSUE_ATTACHMENT_REFUSALS } from '../../src/sync/issue-attachments';
import {
    COMMENT_DELETE_KIND,
    COMMENT_EDIT_KIND,
    COMMENT_REFUSALS,
    ISSUE_COMMENT_KIND,
} from '../../src/sync/issue-comments';
import { ISSUE_CREATE_KIND, ISSUE_REFUSALS } from '../../src/sync/issue-create';
import { ISSUE_EDIT_REFUSALS, ISSUE_UPDATE_KIND, ISSUE_VOTE_KIND } from '../../src/sync/issue-edit';
import {
    MEMORY_ADD_KIND,
    MEMORY_APPROVE_KIND,
    MEMORY_CONFIRM_KIND,
    MEMORY_DELETE_KIND,
    MEMORY_REASON,
    MEMORY_UPDATE_KIND,
    PROFILE_CLEAR_KIND,
    PROFILE_SAVE_KIND,
} from '../../src/sync/memory-writes';
import { NEW_CHAT_KIND } from '../../src/sync/new-chat';
import { UNSENT_GONE, type UnsentWrite } from '../../src/sync/outbox';
import { PAGE_COVER_KIND, PAGE_DELETE_KIND, PAGE_MANAGE_REFUSALS, PAGE_MOVE_KIND } from '../../src/sync/page-manage';
import { PAGE_CREATE_KIND, PAGE_FOLDER_KIND, PAGE_SAVE_KIND, PAGE_SAVE_REFUSALS } from '../../src/sync/page-save';
import { ROOM_MESSAGE_KIND } from '../../src/sync/room-send';
import { GOAL_COMMENT_KIND, SCHEDULE_ACTION_KIND, SCHEDULE_REASON } from '../../src/sync/schedule-writes';

// Mobile i18n wave: the Unsent list (screens/unsent-list.tsx, rows from shell/unsent.ts). Every
// word it says is a line: `app.unsent`'s keys, and the app's or the web's where the words and their
// sense are the same (the frame's buttons, the page menus' reasons, a Space's "Untitled page", a
// chat's "New chat", the features' names). Titles, names, file names and what the person wrote are
// data and stay as they come. In en-US the list says exactly what it said before.

const locales = join(import.meta.dirname, '../../../../packages/i18n/locales');
const src = join(import.meta.dirname, '../../src');

const read = (locale: string, ns: string) =>
    JSON.parse(readFileSync(join(locales, locale, `${ns}.json`), 'utf8')) as Dictionary;

/** Every leaf of a dictionary, as its dotted key. */
function leaves(dictionary: Dictionary, prefix = ''): Map<string, string> {
    const found = new Map<string, string>();
    for (const [key, value] of Object.entries(dictionary)) {
        const at = prefix === '' ? key : `${prefix}.${key}`;
        if (typeof value === 'string') {
            found.set(at, value);
        } else {
            for (const [deep, words] of leaves(value, at)) {
                found.set(deep, words);
            }
        }
    }
    return found;
}

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');
const sayEn = (line: Line) => (typeof line === 'string' ? line : say(en, line));

/** The reasons' English before this wave (the list's UNSENT_REASON_COPY), by code. */
const REASONS_BEFORE: Readonly<Record<string, string>> = {
    [UNSENT_GONE]: 'You no longer have access',
    'no-chat': 'Its chat was never created',
    'socio-gone': 'That socio is no longer here',
    'too-large': 'Too long to send',
    'http-413': 'Too long to send',
    content: 'It couldn’t be sent as written',
    'http-400': 'It couldn’t be sent as written',
    refused: 'You can’t send this there',
    'http-403': 'You can’t send this there',
    'attachment-failed': 'A file couldn’t be sent',
    'attachment-expired': 'A file couldn’t be sent',
    'copy-failed': 'A file couldn’t be sent',
    delivered: 'It had gone to the socio already',
    conflict: 'It changed somewhere else first',
    [ISSUE_REFUSALS.invalid]: 'It couldn’t be filed as written',
    [ISSUE_REFUSALS.forbidden]: 'You can’t file it like this',
    [ISSUE_REFUSALS.runGone]: 'That run is no longer available',
    [COMMENT_REFUSALS.invalid]: 'It couldn’t be sent as written',
    [COMMENT_REFUSALS.notYours]: 'You can change only your own comments',
    [COMMENT_REFUSALS.noIssue]: 'Its issue was never filed',
    [COMMENT_REFUSALS.noComment]: 'Its comment was never sent',
    [ISSUE_EDIT_REFUSALS.conflict]: 'Couldn’t save: someone changed it first',
    [ISSUE_EDIT_REFUSALS.invalid]: 'It couldn’t be saved as written',
    [ISSUE_EDIT_REFUSALS.forbidden]: 'You can’t change this',
    [ISSUE_ATTACHMENT_REFUSALS.tooLarge]: 'Too large, or the issue already has 10 files',
    [ISSUE_ATTACHMENT_REFUSALS.type]: 'Only images, PDFs and plain text can be attached',
    [ISSUE_ATTACHMENT_REFUSALS.invalid]: 'The file couldn’t be sent as it is',
    [ISSUE_ATTACHMENT_REFUSALS.missing]: 'The file is no longer on this phone',
    [MEMORY_REASON.gone]: 'That memory was deleted',
    [MEMORY_REASON.noMemory]: 'Its memory was never added',
    [SCHEDULE_REASON.closed]: 'That schedule was cancelled, or its socio is archived',
    [SCHEDULE_REASON.gone]: 'That schedule is no longer here',
    [SCHEDULE_REASON.goalClosed]: 'That goal is closed, or keeps no more comments',
    [SCHEDULE_REASON.goalGone]: 'That goal is no longer here',
    [PAGE_SAVE_REFUSALS.deleted]: 'This page was deleted',
    [PAGE_SAVE_REFUSALS.refused]: 'You can’t edit this page',
    [PAGE_SAVE_REFUSALS.invalid]: 'It couldn’t be saved as written',
    [PAGE_SAVE_REFUSALS.noPage]: 'Its page was never created',
    [PAGE_SAVE_REFUSALS.folder]:
        'This page is now a folder, so this change wasn’t saved. Turn it back into a page to save it',
    [PAGE_MANAGE_REFUSALS.noParent]: 'Its parent page was never created',
    [PAGE_MANAGE_REFUSALS.parentDeleted]: 'Its parent page was deleted',
    [PAGE_MANAGE_REFUSALS.moveTarget]: 'That Space or parent page is no longer there',
    [PAGE_MANAGE_REFUSALS.newSubpages]: 'This page has new subpages',
    [PAGE_MANAGE_REFUSALS.hasSubpages]: 'This page has subpages. Delete them with it, or move them first',
    [PAGE_MANAGE_REFUSALS.deleteRefused]: 'Only an admin or the person who created a page can delete it',
    [PAGE_MANAGE_REFUSALS.coverTooLarge]: 'Images can be at most 5 MB',
    [PAGE_MANAGE_REFUSALS.coverType]: 'Use a PNG, JPEG or WebP image',
    [PAGE_MANAGE_REFUSALS.coverGone]: 'That image is no longer there',
    'upload-failed': 'The image couldn’t be uploaded',
    'upload-missing': 'The image is no longer on this phone',
    model: 'That model isn’t available to you',
    archived: 'This room is archived',
    rooms_off: 'Rooms are turned off',
    read_only: 'This room is read-only',
    not_admin: 'Only a room admin can do that',
    not_initiator: 'Only its sender or a room admin can do that',
    telegram: 'Send this one in Telegram',
};

const CONTEXT: UnsentListContext = {
    chatTitle: (id) => (id === 'c1' ? 'Budget' : id === 'c2' ? ' ' : null),
    resolve: () => null,
    issueNumber: (key) => (key === 'pending-issue-1' ? '7' : null),
    spaceName: (id) => (id === 's1' ? 'Engineering' : null),
    pageTitle: (_space, id) => (id === 'p1' ? 'Roadmap' : id === 'p2' ? '' : null),
};

let made = 0;
/** One refused write's row. */
function rowOf(kind: string, payload: unknown, reason: string = UNSENT_GONE, held = 0): UnsentListRow {
    made += 1;
    const write: UnsentWrite = {
        id: `w${made}`,
        kind,
        lane: 'lane',
        dependsOn: null,
        payloadVersion: 1,
        payload: JSON.stringify(payload),
        reason,
        createdAt: made,
    };
    const groups =
        held === 0
            ? []
            : [
                  {
                      root: { id: write.id, kind, lane: 'lane', cause: 'unsent' as const, reason },
                      rows: Array(held) as never[],
                  },
              ];
    const [row] = unsentListRows([write], groups, CONTEXT);
    return row!;
}

/** Each kind's what, where and why, with the English the list said before. */
const ROWS: readonly (readonly [UnsentListRow, string, string])[] = [
    [rowOf(CHAT_MESSAGE_KIND, { threadId: 'c1', text: 'hi' }), 'Message', 'Budget'],
    [rowOf(CHAT_MESSAGE_KIND, { threadId: 'c1', text: 'hi', attachments: [{}] }), 'Message with 1 file', 'Budget'],
    [rowOf(ROOM_MESSAGE_KIND, { threadId: 'c9', attachments: [{}, {}] }), 'Message with 2 files', 'A chat'],
    [rowOf(ISSUE_CREATE_KIND, { title: 'Export fails' }, ISSUE_REFUSALS.invalid), 'New issue', 'Board'],
    [rowOf(ISSUE_COMMENT_KIND, { issue: '41', body: 'Me too' }), 'Comment', 'CB-41'],
    [rowOf(COMMENT_EDIT_KIND, { issue: 'pending-issue-1', body: 'Edited' }), 'Edited comment', 'CB-7'],
    [rowOf(COMMENT_DELETE_KIND, { issue: 'pending-issue-2' }), 'Delete comment', 'CB-?'],
    [rowOf(ISSUE_UPDATE_KIND, { issue: '41', fields: {} }), 'Issue edit', 'CB-41'],
    [rowOf(ISSUE_VOTE_KIND, { issue: '41', vote: true }), 'Vote', 'CB-41'],
    [rowOf(ISSUE_VOTE_KIND, { issue: '41', vote: false }), 'Remove vote', 'CB-41'],
    [rowOf(ISSUE_ATTACHMENT_KIND, { issue: '41' }), 'File', 'CB-41'],
    [rowOf(ISSUE_ATTACHMENT_KIND, { issue: '41', name: 'big.png' }), 'File “big.png”', 'CB-41'],
    [rowOf(NEW_CHAT_KIND, { title: '' }), 'New chat', 'New chat'],
    [rowOf(STEERING_EDIT_KIND, { threadId: 'c2', text: 'Again' }), 'Edited message', 'New chat'],
    [rowOf(STEERING_CANCEL_KIND, { threadId: 'c1' }), 'Cancel a queued message', 'Budget'],
    [rowOf(CHAT_UPDATE_KIND, { threadId: 'c1', title: 'Plans' }), 'Rename', 'Budget'],
    [rowOf(CHAT_UPDATE_KIND, { threadId: 'c1', inference: null }), 'Chat model', 'Budget'],
    [rowOf(CHAT_UPDATE_KIND, { threadId: 'c1', archived: true }), 'Archive', 'Budget'],
    [rowOf(CHAT_UPDATE_KIND, { threadId: 'c1', archived: false }), 'Unarchive', 'Budget'],
    [rowOf(CHAT_DELETE_KIND, { threadId: 'c1' }), 'Delete chat', 'Budget'],
    [rowOf(REACTION_KIND, { threadId: 'c1' }), 'Reaction', 'Budget'],
    [rowOf(MEMORY_ADD_KIND, { text: 'Tea' }), 'New memory', 'Memories'],
    [rowOf(MEMORY_UPDATE_KIND, { memoryId: 'm', text: 'Coffee' }), 'Edited memory', 'Memories'],
    [rowOf(MEMORY_UPDATE_KIND, { memoryId: 'm', shareable: true }), 'Share a memory', 'Memories'],
    [rowOf(MEMORY_UPDATE_KIND, { memoryId: 'm', shareable: false }), 'Stop sharing a memory', 'Memories'],
    [rowOf(MEMORY_APPROVE_KIND, { memoryId: 'm' }), 'Approve a memory', 'Memories'],
    [rowOf(MEMORY_CONFIRM_KIND, { memoryId: 'm' }), 'Still true', 'Memories'],
    [rowOf(MEMORY_DELETE_KIND, { memoryId: 'm' }), 'Delete memory', 'Memories'],
    [rowOf(PROFILE_SAVE_KIND, { fields: {} }), 'Profile', 'Your profile'],
    [rowOf(PROFILE_CLEAR_KIND, {}), 'Clear profile', 'Your profile'],
    [rowOf(SCHEDULE_ACTION_KIND, { action: 'pause' }), 'Pause schedule', 'Schedules'],
    [rowOf(SCHEDULE_ACTION_KIND, { action: 'resume' }), 'Resume schedule', 'Schedules'],
    [rowOf(SCHEDULE_ACTION_KIND, { action: 'cancel' }), 'Cancel schedule', 'Schedules'],
    [rowOf(SCHEDULE_ACTION_KIND, { action: 'teapot' }), 'Schedule', 'Schedules'],
    [rowOf(GOAL_COMMENT_KIND, { body: 'Done?' }), 'Goal comment', 'Schedules'],
    [rowOf('a-kind-from-a-newer-build', {}), 'Change', 'A chat'],
    [
        rowOf(PAGE_SAVE_KIND, {
            spaceId: 's1',
            pageId: 'p1',
            draft: { title: 'Roadmap', content: 'x' },
        }),
        'Couldn’t save “Roadmap”',
        'Engineering',
    ],
    [
        rowOf(PAGE_SAVE_KIND, { spaceId: 's1', pageId: 'p2', draft: { title: ' ' } }),
        'Couldn’t save “Untitled page”',
        'Engineering',
    ],
    [rowOf(PAGE_CREATE_KIND, { spaceId: 's9', title: 'Plans' }), 'New page “Plans”', 'A Space'],
    [rowOf(PAGE_CREATE_KIND, { spaceId: 's1', title: '', folder: true }), 'New folder “Untitled page”', 'Engineering'],
    [rowOf(PAGE_MOVE_KIND, { spaceId: 's1', pageId: 'p1' }), 'Move “Roadmap”', 'Engineering'],
    [rowOf(PAGE_MOVE_KIND, { spaceId: 's1', pageId: 'p9' }), 'Move a page', 'Engineering'],
    [rowOf(PAGE_DELETE_KIND, { spaceId: 's1', pageId: 'p1' }), 'Delete “Roadmap”', 'Engineering'],
    [rowOf(PAGE_DELETE_KIND, { spaceId: 's1', pageId: 'p9' }), 'Delete a page', 'Engineering'],
    [
        rowOf(PAGE_FOLDER_KIND, { spaceId: 's1', pageId: 'p1', folder: true }),
        'Turn “Roadmap” into a folder',
        'Engineering',
    ],
    [
        rowOf(PAGE_FOLDER_KIND, { spaceId: 's1', pageId: 'p9', folder: true }),
        'Turn a page into a folder',
        'Engineering',
    ],
    [
        rowOf(PAGE_FOLDER_KIND, { spaceId: 's1', pageId: 'p2', folder: false }),
        'Turn “Untitled page” into a page',
        'Engineering',
    ],
    [
        rowOf(PAGE_FOLDER_KIND, { spaceId: 's1', pageId: 'p9', folder: false }),
        'Turn a folder into a page',
        'Engineering',
    ],
    [
        rowOf(PAGE_COVER_KIND, { spaceId: 's1', pageId: 'p1', change: { kind: 'set' } }),
        'Cover of “Roadmap”',
        'Engineering',
    ],
    [rowOf(PAGE_COVER_KIND, { spaceId: 's1', pageId: 'p9', change: { kind: 'set' } }), 'Page cover', 'Engineering'],
    [
        rowOf(PAGE_COVER_KIND, { spaceId: 's1', pageId: 'p1', change: { kind: 'remove' } }),
        'Remove the cover of “Roadmap”',
        'Engineering',
    ],
    [
        rowOf(PAGE_COVER_KIND, { spaceId: 's1', pageId: 'p9', change: { kind: 'remove' } }),
        'Remove a cover',
        'Engineering',
    ],
];

/** The list's other lines, with the English it said before. */
const SCREEN: readonly (readonly [Line, string])[] = [
    [UNSENT_TITLE, 'Unsent'],
    [UNSENT_EMPTY, 'Nothing is waiting: every change was sent or discarded.'],
    [UNSENT_EDIT, 'Edit'],
    [ACTIONS.retry, 'Retry'],
    [ACTIONS.copy, 'Copy'],
    [ACTIONS.discard, 'Discard'],
    [ACTIONS.cancel, 'Cancel'],
    [OPEN_PAGE, 'Open page'],
    [SAVE_AS_NEW_PAGE, 'Save as a new page'],
    [SAVE_AS_NEW_FAILED.title, 'That didn’t work'],
    [SAVE_AS_NEW_FAILED.message, 'What you wrote is still here. Try again.'],
    [discardQuestion(false).title, 'Discard this?'],
    [discardQuestion(false).message, 'It won’t be sent.'],
    [discardQuestion(true).message, 'It won’t be sent, and what you wrote is gone. Copy it first to keep it.'],
    [shownUnsent([1, 2, 3]).seeAll!, 'See all 3 unsent'],
    [shownUnsent(Array.from({ length: 1000 }, (_, at) => at)).seeAll!, 'See all 1000 unsent'],
    [rowOf(CHAT_MESSAGE_KIND, { threadId: 'c1' }, UNSENT_GONE, 1).holding!, '1 more waits behind it'],
    [rowOf(CHAT_MESSAGE_KIND, { threadId: 'c1' }, UNSENT_GONE, 2).holding!, '2 more wait behind it'],
    [rowOf(CHAT_MESSAGE_KIND, { threadId: 'c1' }, UNSENT_GONE, 1000).holding!, '1000 more wait behind it'],
    [UNSENT_FALLBACK, 'It wasn’t sent'],
    [UNSENT_SAVE_CONFLICT, 'Couldn’t save: it changed somewhere else first'],
    [ISSUE_BOARD, 'Board'],
    [UNKNOWN_CHAT, 'A chat'],
    [MEMORIES_WHERE, 'Memories'],
    [PROFILE_WHERE, 'Your profile'],
    [SCHEDULES_WHERE, 'Schedules'],
    [SOME_SPACE, 'A Space'],
];

/**
 * The outbox's words where the Board's unnumbered filings and Schedules' pending lines say them, with
 * the English they said before (OUTBOX_COPY's, and "Not sent: " and why).
 */
const OUTBOX: readonly (readonly [Line, string])[] = [
    [OUTBOX_WAITING, 'Waiting to send'],
    [OUTBOX_UNCONFIRMED, 'Couldn’t confirm this was sent'],
    [OUTBOX_NOT_SENT, 'Not sent'],
    [NEW_ISSUE, 'New issue'],
    [notSentWhy(ISSUE_REFUSALS.runGone), 'Not sent: That run is no longer available'],
    [notSentWhy('A sentence the server wrote'), 'Not sent: It wasn’t sent'],
];

/** A line and the lines inside its values ("Couldn’t save “{{title}}”" holds "Untitled page"). */
const withNested = (line: Words): Words[] => [
    line,
    ...Object.values(line.values ?? {}).flatMap((value) =>
        typeof value === 'object' && value !== null && !Array.isArray(value) ? withNested(value as Words) : [],
    ),
];

/** Every line the list says. */
const everyLine = (): Words[] =>
    [
        ...ROWS.flatMap(([row]) => [row.what, row.where, row.why]),
        ...SCREEN.map(([line]) => line),
        ...Object.keys(REASONS_BEFORE).map(unsentWhy),
        ...OUTBOX.map(([line]) => line),
        ...Object.keys(REASONS_BEFORE).map(notSentWhy),
    ]
        .filter((line): line is Words => typeof line !== 'string')
        .flatMap(withNested);

/** The app's and the web's keys the list says, with their en-US words: dropping one fails. */
const REUSED: Readonly<Record<string, string>> = {
    'app.shell:actions.retry': 'Retry',
    'app.shell:actions.copy': 'Copy',
    'app.shell:actions.discard': 'Discard',
    'app.shell:actions.cancel': 'Cancel',
    'app.chat:cards.review.open-page': 'Open page',
    'app.chat:list.untitled': 'New chat',
    'app.inbox:pages.some-space': 'A Space',
    'app.spaces:library.untitled-page': 'Untitled page',
    'app.pages:review.save-as-new': 'Save as a new page',
    'app.pages:failed': 'That didn’t work',
    'app.pages:not-saved.why.page-deleted': 'This page was deleted',
    'app.pages:not-saved.why.page-refused': 'You can’t edit this page',
    'app.pages:not-saved.why.page-invalid': 'It couldn’t be saved as written',
    'app.pages:not-saved.why.no-page': 'Its page was never created',
    'app.pages:not-saved.why.page-is-folder':
        'This page is now a folder, so this change wasn’t saved. Turn it back into a page to save it',
    'app.pages:not-saved.why.no-parent': 'Its parent page was never created',
    'app.pages:not-saved.why.parent-deleted': 'Its parent page was deleted',
    'app.pages:not-saved.why.move-target': 'That Space or parent page is no longer there',
    'app.pages:not-saved.why.new-subpages': 'This page has new subpages',
    'app.pages:not-saved.why.has-subpages': 'This page has subpages. Delete them with it, or move them first',
    'app.pages:not-saved.why.delete-refused': 'Only an admin or the person who created a page can delete it',
    'app.pages:not-saved.why.cover-too-large': 'Images can be at most 5 MB',
    'app.pages:not-saved.why.cover-type': 'Use a PNG, JPEG or WebP image',
    'app.pages:not-saved.why.cover-gone': 'That image is no longer there',
    'app.pages:not-saved.why.upload-failed': 'The image couldn’t be uploaded',
    'app.pages:not-saved.why.upload-missing': 'The image is no longer on this phone',
    'modules:title.memories': 'Memories',
    'modules:nav.schedules': 'Schedules',
};

/**
 * The composer's outbox words the Board and Schedules say, with their en-US words (OUTBOX_COPY's):
 * dropping one fails.
 */
const OUTBOX_REUSED: Readonly<Record<string, string>> = {
    'app.chat:composer.waiting': 'Waiting to send',
    'app.chat:composer.unconfirmed': 'Couldn’t confirm this was sent',
    'app.chat:composer.not-sent': 'Not sent',
};

const OWN = `${UNSENT}:`;
/** A leaf's key with its plural and context suffixes taken off, as a line names it. */
const baseOf = (key: string) => key.replace(/_(zero|one|two|few|many|other)$/, '').replace(/_[a-z]+$/, '');

describe('the Unsent list in en-US', () => {
    it('says what each write was and where it went exactly as before', () => {
        expect(ROWS.map(([row]) => [sayEn(row.what), sayEn(row.where)])).toEqual(
            ROWS.map(([, what, where]) => [what, where]),
        );
    });

    it('says every reason exactly as before, by its code, and any other code as “It wasn’t sent”', () => {
        expect(Object.fromEntries(Object.keys(REASONS_BEFORE).map((code) => [code, sayEn(unsentWhy(code))]))).toEqual(
            REASONS_BEFORE,
        );
        expect(Object.keys(UNSENT_REASON_KEYS).sort()).toEqual(Object.keys(REASONS_BEFORE).sort());
        expect(sayEn(unsentWhy('A sentence the server wrote'))).toBe('It wasn’t sent');
        expect(sayEn(unsentWhy(''))).toBe('It wasn’t sent');
    });

    it('says the screen’s own words, buttons and questions exactly as before', () => {
        expect(SCREEN.map(([line]) => sayEn(line))).toEqual(SCREEN.map(([, words]) => words));
    });

    it('says a row’s label as its parts, as before', () => {
        const row = rowOf(CHAT_MESSAGE_KIND, { threadId: 'c1', text: 'hi', attachments: [{}, {}] }, 'http-413', 2);
        expect(row.accessibilityLabel.map(sayEn).join(', ')).toBe(
            'Message with 2 files, Budget, hi, Too long to send, 2 more wait behind it',
        );
    });

    it('says the Board’s unnumbered filings and Schedules’ pending lines exactly as before', () => {
        expect(OUTBOX.map(([line]) => sayEn(line))).toEqual(OUTBOX.map(([, words]) => words));
        for (const [code, words] of Object.entries(REASONS_BEFORE)) {
            expect(sayEn(notSentWhy(code)), code).toBe(`Not sent: ${words}`);
        }
        const filing = (state: 'queued' | 'unconfirmed' | 'unsent') => ({
            id: `pending-issue-${state}`,
            collection: 'issues',
            key: `pending-issue-${state}`,
            mode: 'insert' as const,
            value: { title: 'A<b & *c_d*', body: '' },
            state,
            reason: state === 'unsent' ? ISSUE_REFUSALS.runGone : null,
            createdAt: state === 'queued' ? 3 : state === 'unconfirmed' ? 2 : 1,
        });
        const rows = pendingIssueRows([filing('unsent'), filing('unconfirmed'), filing('queued')]);
        expect(rows.map((row) => [sayEn(row.words), row.accessibilityLabel.map(sayEn).join(', ')])).toEqual([
            ['Waiting to send', 'New issue, A<b & *c_d*, Waiting to send'],
            ['Couldn’t confirm this was sent', 'New issue, A<b & *c_d*, Couldn’t confirm this was sent'],
            [
                'Not sent: That run is no longer available',
                'New issue, A<b & *c_d*, Not sent: That run is no longer available',
            ],
        ]);
    });

    it('keeps data as it is, never through a key', () => {
        const odd = 'A<b & *c_d*';
        const chat = rowOf(CHAT_MESSAGE_KIND, { threadId: 'c1', text: odd });
        expect([chat.text, chat.accessibilityLabel.map(sayEn).join(', ')]).toEqual([
            odd,
            `Message, Budget, ${odd}, You no longer have access`,
        ]);
        const page = rowOf(PAGE_SAVE_KIND, {
            spaceId: 's1',
            pageId: 'p1',
            draft: { title: odd, content: '' },
        });
        expect(sayEn(page.what)).toBe(`Couldn’t save “${odd}”`);
        const file = rowOf(ISSUE_ATTACHMENT_KIND, { issue: '41', name: odd });
        expect(sayEn(file.what)).toBe(`File “${odd}”`);
        const named = rowOf(NEW_CHAT_KIND, { title: odd });
        expect([named.where, named.text]).toEqual([odd, odd]);
    });
});

describe('the Unsent list’s keys', () => {
    it('names only keys en-US has, and says every key of app.unsent', () => {
        const said = new Set(everyLine().map((line) => line.key));
        const own = [...leaves(read('en-US', UNSENT)).keys()].map((key) => `${OWN}${baseOf(key)}`);
        expect([...said].filter((key) => key.startsWith(OWN)).sort()).toEqual([...new Set(own)].sort());
        // Everything else it says is one of the app's or the web's keys, pinned below.
        expect([...said].filter((key) => !key.startsWith(OWN)).sort()).toEqual(
            [...Object.keys(REUSED), ...Object.keys(OUTBOX_REUSED)].sort(),
        );
    });

    it('reuses keys only where the English is the list’s own, and fails if one goes', () => {
        for (const [key, words] of Object.entries({ ...REUSED, ...OUTBOX_REUSED })) {
            const [ns, path] = key.split(':') as [string, string];
            expect(leaves(read('en-US', ns)).get(path), key).toBe(words);
        }
    });

    it('has a translator note for every key, and notes the reused ones for the Unsent list', () => {
        const notesOf = (ns: string) =>
            JSON.parse(readFileSync(join(locales, '../notes', `${ns}.json`), 'utf8')) as Record<string, string>;
        const notes = notesOf(UNSENT);
        for (const key of leaves(read('en-US', UNSENT)).keys()) {
            expect(notes[key] ?? notes[baseOf(key)] ?? notes[key.replace(/_(one|other)$/, '')], key).toMatch(/\w/);
        }
        for (const key of Object.keys(REUSED)) {
            const [ns, path] = key.split(':') as [string, string];
            expect(notesOf(ns)[path], key).toMatch(/Unsent/);
        }
        for (const key of Object.keys(OUTBOX_REUSED)) {
            const [ns, path] = key.split(':') as [string, string];
            expect(notesOf(ns)[path], key).toMatch(/Schedules/);
        }
        expect(notes['not-sent']).toMatch(/Board/);
        expect(notes['what.new-issue']).toMatch(/Board/);
    });

    it('en-XA: every line is said, with no raw key and no English left', () => {
        const t = translate('en-XA');
        const offenders = everyLine()
            .filter((line) => {
                const words = say(t, line);
                return words === say(en, line) || /\b(app\.\w+|modules):/.test(words);
            })
            .map((line) => `${line.key}: ${say(t, line)}`);
        expect(offenders).toEqual([]);
    });

    it('falls back to en-US key by key in a locale that lacks one, never the raw key', () => {
        const SPANISH = {
            [UNSENT]: { title: 'No enviado', reason: { gone: 'Ya no tienes acceso' } },
            'app.shell': { actions: { discard: 'Descartar' } },
        };
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPANISH as Record<string, Dictionary> });
        expect(say(t, UNSENT_TITLE)).toBe('No enviado');
        expect(say(t, unsentWhy(UNSENT_GONE))).toBe('Ya no tienes acceso');
        expect(say(t, ACTIONS.discard)).toBe('Descartar');
        // Missing in es-419: en-US's words, never `app.unsent:…`, `app.pages:…` or `modules:…`.
        expect(say(t, UNSENT_EMPTY)).toBe('Nothing is waiting: every change was sent or discarded.');
        expect(say(t, unsentWhy(PAGE_SAVE_REFUSALS.deleted))).toBe('This page was deleted');
        expect(say(t, MEMORIES_WHERE)).toBe('Memories');
        expect(say(t, shownUnsent([1, 2, 3]).seeAll!)).toBe('See all 3 unsent');
        expect(say(t, ROWS[1]![0].what)).toBe('Message with 1 file');
    });

    it('falls back key by key for the Board’s and Schedules’ outbox words too', () => {
        const SPANISH = {
            [UNSENT]: { reason: { gone: 'Ya no tienes acceso' } },
            'app.chat': { composer: { waiting: 'Esperando para enviar' } },
        };
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPANISH as Record<string, Dictionary> });
        expect(say(t, OUTBOX_WAITING)).toBe('Esperando para enviar');
        // Missing in es-419: en-US's words, never `app.chat:…` or `app.unsent:…`.
        expect(say(t, OUTBOX_UNCONFIRMED)).toBe('Couldn’t confirm this was sent');
        expect(say(t, OUTBOX_NOT_SENT)).toBe('Not sent');
        expect(say(t, NEW_ISSUE)).toBe('New issue');
        // The line's own words and its reason each fall back on their own.
        expect(say(t, notSentWhy(UNSENT_GONE))).toBe('Not sent: Ya no tienes acceso');
        const withLine = translate('es-419', {
            ...BUNDLED,
            'es-419': { [UNSENT]: { 'not-sent': 'No enviado: {{why}}' } } as Record<string, Dictionary>,
        });
        expect(say(withLine, notSentWhy(ISSUE_REFUSALS.runGone))).toBe('No enviado: That run is no longer available');
    });
});

describe('the Unsent list’s source', () => {
    const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    it('holds no English of its own', () => {
        for (const file of ['shell/unsent.ts', 'screens/unsent-list.tsx']) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8'));
            const strings = [
                ...(code.match(/'[A-Z][a-z]+[ ,.:!?…’][^']*'/g) ?? []),
                ...(code.match(
                    /'(?:Message|Comment|Vote|File|Rename|Archive|Unarchive|Reaction|Profile|Schedule|Change|Board|Memories|Schedules|Edit|Retry|Copy|Discard|Cancel)'/g,
                ) ?? []),
                ...(code.match(/\b(?:label|accessibilityLabel|placeholder|title)="[^"]*[A-Za-z]{2}[^"]*"/g) ?? []),
                ...(code.match(/\b(?:label|title|text|what): '[^']*[A-Za-z]{2}[^']*'/g) ?? []),
                ...(code.match(/`[A-Z][a-z]+ [^`]*\$\{/g) ?? []),
                ...(code.match(/>\s*[A-Z][a-z]+[^<{]*</g) ?? []),
            ];
            expect(strings, file).toEqual([]);
        }
    });

    it('drops the chats’ English twin, narrows the pages’ one, and leaves no TODO of this wave', () => {
        const chatList = readFileSync(join(src, 'shell/chat-list.ts'), 'utf8');
        expect(chatList).not.toMatch(/export const UNTITLED_CHAT = /);
        // A Space's tree sorts by its said titles (i18n/spaces.test.ts): the English twin and its TODO are gone.
        const library = readFileSync(join(src, 'shell/space-library.ts'), 'utf8');
        expect(library).not.toContain('TODO(i18n wave Space tree)');
        expect(library).not.toMatch(/\bUNTITLED_PAGE\b(?!_LINE)/);
        expect(readFileSync(join(src, 'shell/unsent.ts'), 'utf8')).not.toMatch(/\bUNTITLED_(PAGE|CHAT)\b(?!_LINE)/);
        const files: string[] = [];
        const walk = (dir: string) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const at = join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(at);
                } else if (/\.tsx?$/.test(entry.name)) {
                    files.push(at);
                }
            }
        };
        walk(src);
        for (const file of files) {
            expect(readFileSync(file, 'utf8'), file).not.toContain('TODO(i18n wave Unsent list)');
        }
    });

    it('drops the English twin for the Board and Schedules, and their TODOs', () => {
        expect(readFileSync(join(src, 'shell/unsent.ts'), 'utf8')).not.toContain('unsentWhyEnglish');
        for (const file of ['shell/issue-filing.ts', 'shell/schedules.ts']) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8'));
            expect(code, file).not.toMatch(/unsentWhyEnglish|OUTBOX_COPY|'Not sent|'New issue/);
        }
        expect(readFileSync(join(src, 'shell/issue-filing.ts'), 'utf8')).not.toContain('TODO(i18n wave Board)');
        expect(readFileSync(join(src, 'shell/schedules.ts'), 'utf8')).not.toContain('TODO(i18n wave Schedules)');
    });

    it('says the Board’s filings and Schedules’ pending lines through useSay', () => {
        const board = readFileSync(join(src, 'screens/board.tsx'), 'utf8');
        expect(board).toContain('{say(row.words)}');
        expect(board).toContain("accessibilityLabel={row.accessibilityLabel.map(say).join(', ')}");
        const schedules = readFileSync(join(src, 'screens/schedules.tsx'), 'utf8');
        for (const said of [
            '{say(row.pending)}',
            '{say(comment.pending)}',
            '{say(view.pending)}',
            "accessibilityLabel={row.accessibilityLabel.map(say).join(', ')}",
        ]) {
            expect(schedules).toContain(said);
        }
    });

    it('says the Unsent page’s title and every row’s words through useSay', () => {
        const screen = readFileSync(join(src, 'screens/unsent-list.tsx'), 'utf8');
        expect(screen).toContain('useNativeBar({ title: say(UNSENT_TITLE) });');
        expect(screen).toContain("accessibilityLabel={row.accessibilityLabel.map(say).join(', ')}");
    });
});

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import {
    QUOTED_COMMAND_NOTE,
    quoteOf,
    REMOVE_QUOTE,
    replyingTo,
    spokenMessage,
    withQuote,
} from '@socio/shared/chat/quote-reply';
import { REACTION_LABELS, type ReactionKind } from '@socio/shared/chat/reactions';
import { CODING_END_WORDS, CODING_PRIVATE_LINE } from '@socio/shared/coding/coding-sessions';
import { problemText, type RoomTurnProblem } from '@socio/shared/rooms/room-view';
import {
    ROOM_FAILURE_NOTES,
    ROOM_PROBLEM_FALLBACK,
    TURN_FAILURE_MESSAGES,
    TURN_PROBLEM_FALLBACK,
    timeLimitMessage,
    type TurnFailure,
} from '@socio/shared/turn-failures';

import { fileChipView } from '../../src/chat/attachment-info';
import { FAILURE_COPY, PICK_LINES, addProblemsLine, failedTileAction, trayItems } from '../../src/chat/attachment-tray';
import {
    APPROVAL_REQUESTED,
    APPROVED_AUTOMATICALLY,
    CODING_END,
    CODING_PRIVATE,
    CODING_TITLE,
    CODING_WORKING,
    DENIED_AUTOMATICALLY,
    SCREENSHOT_ON_WEB,
    SEE_IN_APPROVALS,
    codingCard,
    receiptLabel,
    screenshotCard,
} from '../../src/chat/cards';
import { chartNote, chartSummary } from '../../src/chat/chart';
import {
    CHAT_MENU_LABEL,
    SAVE_PAGE_COPY,
    SAVE_PAGE_LABEL,
    chatInputLabel,
    chatMenu,
    chatPlaceholder,
    socioLineLabel,
    socioStatus,
} from '../../src/chat/chat-header';
import {
    CONVERSATION_NOT_FOUND,
    MISSING_CHAT_CAPTION,
    MISSING_CHAT_TITLE,
    OPEN_IN_APPROVALS_LINE,
    OPEN_IN_BROWSER_LINE,
    ROOM_GONE_CAPTION,
    ROOM_GONE_TITLE,
    emptyTranscriptLine,
} from '../../src/chat/chat-view';
import {
    FILE_EXPIRED,
    FILE_FAILED,
    HELD_LINE,
    JUMP_TO_LATEST,
    NOT_SENT,
    NO_ACCESS_LINE,
    REVIEW_HOLD,
    SEND_FAILED,
    SENDING,
    STOP_FAILED,
    TEAM_LINE,
    TELEGRAM_LINE,
    UNCONFIRMED,
    UPDATE_LINE,
    UPLOADING_FILES,
    WAITING_TO_SEND,
    WRITING,
    candidateSaid,
    waitLine,
    writtenAgoLine,
} from '../../src/chat/composer';
import {
    ACTIONS,
    CHAT_ARCHIVED,
    COPIED,
    DELETE_TITLE,
    MORE,
    REACTION_NOT_SAVED,
    RENAME_LABEL,
    RENAME_TITLE,
    chatRowMenu,
    deleteSentence,
    messageMenu,
    titleLimit,
} from '../../src/chat/long-press';
import { OPEN, OPENS_IN_BROWSER, webSignInLine } from '../../src/chat/markdown-links';
import {
    MODELS_OFFLINE,
    MODEL_PICKER_HINT,
    MODEL_PICKER_LABEL,
    MODEL_PICKER_RUNNING_HINT,
    MODEL_SHEET_TITLE,
    modelPickerView,
} from '../../src/chat/model-picker';
import {
    ACCEPT,
    CUSTOMIZE,
    NAME_PROMPT_TITLE,
    NOT_NOW,
    SUGGESTED_NAME,
    SUGGESTION_FAILED,
} from '../../src/chat/name-suggestion';
import { REACTION_WORDS, reactionButtons, reactionSaid } from '../../src/chat/reactions';
import { SELECT_TEXT_HINT, SELECT_TEXT_TITLE } from '../../src/chat/select-text';
import { OPEN_SOCIO_PAGE, SOCIO_MENU_HINT, SOCIO_SETTINGS_ON_WEB, socioMenu } from '../../src/chat/socio-menu';
import { bubbleLabel, repliedAnnouncement, runNoteText } from '../../src/chat/transcript';
import {
    ITS_SENDER,
    ROOM_FAILURE_LINES,
    ROOM_PROBLEM_FALLBACK_LINE,
    TURN_FAILURE_LINES,
    TURN_PROBLEM_FALLBACK_LINE,
    problemLine,
    timeLimitLine,
} from '../../src/chat/turn-failure-copy';
import { STEP_FAILED, STEP_STOPPED, THINKING, WORKING, thoughtLine } from '../../src/chat/turn-trace';
import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { CHAT, chat, type Line, say, SHELL, type Translate, type Words } from '../../src/i18n/words';
import { chatListItem, listTime } from '../../src/shell/chat-marks';
import { COMPOSE_LABEL, NEW_CHAT_ITEM, NEW_ROOM_ITEM } from '../../src/shell/new-room';
import { SWIPE_ARCHIVE, SWIPE_DELETE, SWIPE_READ } from '../../src/shell/swipe-actions';
import { tooLong } from '../../src/shell/text-prompt';

// Mobile i18n wave 5: the Chats list, a chat (its bar, transcript, composer and model sheet), a
// message's long-press menu with Select text, the attachments, a reply's steps and why a turn failed
// say every line through `app.chat`, and the shared buttons through `app.shell`. As in waves 2 to 4
// the tests run under Node, so a screen "renders" as its copy tables and view models said through
// the app's own i18next instance, and its source is read for English left in it.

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

const ENGLISH: Record<string, Map<string, string>> = {
    [CHAT]: leaves(read('en-US', CHAT)),
    [SHELL]: leaves(read('en-US', SHELL)),
};

const PLURALS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

const NOV_8 = Date.UTC(2026, 10, 8, 15, 5);

/** Values for any key's variables: names and texts as data, dates and numbers as numbers. */
const VALUES: Record<string, string | number | readonly string[]> = {
    socio: 'Mingo',
    status: 'Here with you',
    name: 'report.pdf',
    title: 'Plans',
    author: 'Ada',
    excerpt: 'Lunch at noon?',
    rest: 'Sure',
    text: 'Hi',
    words: 'Hi',
    time: '12s',
    reaction: 'Good reply',
    model: 'Self-hosted · qwen',
    automatic: 'Self-hosted · qwen',
    workspace: 'Acme',
    host: 'acme.example.test',
    unread: '3',
    size: '1.2 MB',
    problem: 'Too large to attach',
    who: 'Ben',
    why: 'The socio couldn’t finish this turn.',
    said: 'No model is available.',
    steps: '3 steps',
    end: 'Completed',
    code: 'completed',
    tokens: '12,000',
    age: 'written 2 min ago',
    description: 'Monthly totals',
    y: 'Total',
    x: 'Month',
    range: '3 points, from 1 to 3.',
    min: '1',
    max: 80,
    version: '0.2.9',
    date: NOV_8,
    when: -3,
    position: 2,
    total: 3,
    // The app lock's workspaces, a list.
    names: ['Acme', 'Globex'],
    count: 2,
    number: 12,
    value: 34_436,
    seconds: 12,
    percent: 25,
    round: 2,
    retry: 1,
    kb: 9,
};

/** A leaf key as a line: its base, context and a count when it is a plural form. */
function lineOf(ns: string, leaf: string): Words {
    const [base = '', ...rest] = leaf.split('_');
    const plural = rest.length > 0 && PLURALS.has(rest.at(-1)!) ? rest.pop() : undefined;
    const values: Record<string, string | number | readonly string[]> = { ...VALUES };
    if (plural !== undefined) {
        values.count = plural === 'one' ? 1 : 3;
    }
    if (rest.length > 0) {
        values.context = rest.join('_');
    }
    return { key: `${ns}:${base}`, values };
}

const parts = (label: readonly (Line | null | undefined)[]) =>
    label.filter((part): part is Words => typeof part === 'object' && part !== null);

const NOW = new Date(2026, 10, 11, 15, 30).getTime();

const chatRow = (room: boolean) => ({
    id: room ? 'r1' : 'c1',
    title: '',
    titleLine: chat('list.untitled'),
    socio: room ? null : 'Mingo',
    character: 'stoneCrab' as never,
    room,
    roomRole: room ? chat('list.room-admin') : null,
    unread: room ? 3 : null,
    unreadLabel: room ? '3' : null,
    label: room ? [chat('list.untitled'), chat('list.room-label')] : [chat('list.untitled')],
});

const attachment = (fields: object) =>
    ({
        id: 'f-1',
        name: 'photo.jpg',
        mime: 'image/jpeg',
        bytes: 2048,
        kind: 'image',
        state: 'uploading',
        error: null,
        serverId: null,
        uploadedAt: null,
        draftScope: 'chat:c1',
        outboxId: null,
        lane: 'chat:c1',
        path: '/data/f-1.jpg',
        createdAt: 1,
        ...fields,
    }) as never;

const messageFile = {
    id: 'cbatt_1',
    name: 'report.pdf',
    mime: 'application/pdf',
    extension: 'PDF',
    local: null,
} as never;

const CODES = Object.keys(TURN_FAILURE_MESSAGES) as TurnFailure[];

const problem = (fields: Partial<RoomTurnProblem>): RoomTurnProblem => ({
    runId: 'run-1',
    status: 'failed',
    ...fields,
});

const PROBLEMS: readonly RoomTurnProblem[] = [
    ...CODES.flatMap((code) => [
        problem({ code, author: { name: 'Ada', you: true } as never }),
        problem({ code, author: { name: 'Ben' } as never }),
        problem({ code, author: { name: '' } as never }),
        problem({ code }),
    ]),
    problem({ code: 'made_up', author: { name: 'Ada', you: true } as never, message: 'Provider said: overloaded' }),
    problem({ code: 'made_up', author: { name: 'Ben' } as never, message: 'Provider said: overloaded' }),
    problem({ message: 'Provider said: overloaded' }),
    problem({ code: 'time_limit', author: { name: 'Ada', you: true } as never, message: timeLimitMessage(300_000) }),
    problem({ code: 'time_limit', author: { name: 'Ada', you: true } as never, message: timeLimitMessage(90_000) }),
    problem({ code: 'time_limit', author: { name: 'Ada', you: true } as never, message: timeLimitMessage(45_000) }),
    problem({ code: 'time_limit', author: { name: 'Ada', you: true } as never, message: 'Stopped after 300000 ms' }),
];

const CHART = {
    kind: 'bar',
    title: 'Sales',
    description: 'Monthly totals',
    xLabel: 'Month',
    yLabel: 'Total',
    points: [
        { x: 'Jan', y: 120 },
        { x: 'Feb', y: 340 },
    ],
} as never;

/** What the Chats list, a chat and its sheets say, from their copy tables and view models. */
const SURFACES: readonly Words[] = [
    // The Chats list.
    ...[false, true].flatMap((room) => {
        const item = chatListItem(chatRow(room), { approvals: 2, working: true, activeAt: NOW - 5 * 60_000 }, NOW);
        return [...parts(item.label), ...parts(item.subtitle ?? []), item.approval!, item.working!];
    }),
    ...[20_000, 60_000, 2 * 60_000, 3 * 3_600_000, 26 * 3_600_000, 3 * 86_400_000, 40 * 86_400_000, 400 * 86_400_000]
        .map((ago) => listTime(NOW - ago, NOW))
        .flatMap((time) => [time.short, time.spoken]),
    SWIPE_ARCHIVE.label,
    SWIPE_DELETE.label,
    SWIPE_READ.label,
    COMPOSE_LABEL,
    NEW_CHAT_ITEM.label,
    NEW_ROOM_ITEM.label,
    ...chatRowMenu({ room: false }).map((action) => action.label),
    CHAT_ARCHIVED,
    RENAME_TITLE,
    RENAME_LABEL,
    titleLimit(80),
    DELETE_TITLE,
    deleteSentence('Plans'),
    deleteSentence(chat('manage.this-chat')),
    REACTION_NOT_SAVED,
    tooLong(80),
    ...Object.values(ACTIONS),
    // A message's menu, Select text and reactions.
    ...messageMenu(
        reactionButtons({ shared: true, messages: { a1: { counts: { up: 2 }, mine: ['up'] } } }, 'a1'),
        true,
    ).map((action) => action.label),
    ...reactionButtons({ shared: true, messages: { a1: { counts: { up: 2 }, mine: [] } } }, 'a1').flatMap((button) =>
        parts([button.label, button.accessibilityLabel]),
    ),
    reactionSaid('up', true),
    reactionSaid('down', false),
    MORE,
    COPIED,
    SELECT_TEXT_TITLE,
    SELECT_TEXT_HINT,
    // The chat's bar, model sheet and name suggestion.
    socioStatus(false),
    socioStatus(true),
    socioLineLabel('Mingo', socioStatus(false)),
    socioLineLabel(null, socioStatus(true)),
    CHAT_MENU_LABEL,
    ...chatMenu(false).map((action) => action.label),
    ...chatMenu(false, true).map((action) => action.label),
    // The title's socio menu: every item, Model dimmed while a reply runs.
    SOCIO_MENU_HINT,
    OPEN_SOCIO_PAGE,
    SOCIO_SETTINGS_ON_WEB,
    ...socioMenu({ socio: { name: 'Mingo', archived: false, editable: true }, local: false, running: false }).map(
        (action) => action.label,
    ),
    ...socioMenu({ socio: { name: 'Mingo', archived: false, editable: true }, local: false, running: true }).map(
        (action) => action.label,
    ),
    SAVE_PAGE_LABEL,
    ...Object.values(SAVE_PAGE_COPY),
    MODEL_PICKER_LABEL,
    MODEL_SHEET_TITLE,
    MODELS_OFFLINE,
    MODEL_PICKER_HINT,
    MODEL_PICKER_RUNNING_HINT,
    ...[
        modelPickerView({ value: null, dotDefault: null, models: null }),
        modelPickerView({
            value: { source: 'shared', backendId: 'gone' },
            dotDefault: { source: 'shared', backendId: 'local' },
            models: {
                automatic: 'Self-hosted · qwen',
                options: [
                    { source: 'shared', backendId: 'local', label: 'qwen', provider: 'Self-hosted', available: true },
                    { source: 'byo', backendId: 'astra', label: 'Astra', provider: 'ChatGPT', available: false },
                ],
            } as never,
        }),
    ].flatMap((view) => [
        ...parts([view.label, view.accessibilityLabel, view.note]),
        ...view.rows.flatMap((row) => parts([row.label, ...row.accessibilityLabel])),
    ]),
    SUGGESTED_NAME,
    ACCEPT,
    NOT_NOW,
    CUSTOMIZE,
    SUGGESTION_FAILED,
    NAME_PROMPT_TITLE,
    // The transcript.
    emptyTranscriptLine(false),
    emptyTranscriptLine(true),
    MISSING_CHAT_TITLE,
    CONVERSATION_NOT_FOUND,
    MISSING_CHAT_CAPTION,
    ROOM_GONE_TITLE,
    ROOM_GONE_CAPTION,
    OPEN_IN_BROWSER_LINE,
    OPEN_IN_APPROVALS_LINE,
    repliedAnnouncement('Mingo'),
    repliedAnnouncement(null),
    ...parts([
        bubbleLabel({ text: withQuote(quoteOf('Ada', 'Lunch?'), 'Sure'), at: NOW }, NOW),
        bubbleLabel({ text: withQuote(quoteOf('Ada', 'Lunch?'), '') }),
        bubbleLabel({ text: 'Hi', speaker: { kind: 'person', name: 'Ben', initials: 'B' } as never, at: NOW }, NOW),
        runNoteText({ note: 'background' }, 'Mingo'),
        runNoteText({ note: 'report' }, null),
    ]),
    OPENS_IN_BROWSER,
    OPEN,
    webSignInLine('Acme', true),
    webSignInLine('Acme', false),
    chartSummary(CHART),
    chartSummary({ ...(CHART as object), kind: 'line', points: [] } as never),
    chartNote(CHART),
    // The cards.
    APPROVAL_REQUESTED,
    SEE_IN_APPROVALS,
    APPROVED_AUTOMATICALLY,
    DENIED_AUTOMATICALLY,
    CODING_TITLE,
    CODING_WORKING,
    CODING_PRIVATE,
    SCREENSHOT_ON_WEB,
    ...Object.values(CODING_END),
    ...['starting', 'ready', 'working', 'done', 'opened', 'failed', 'lost', 'stopped', 'ended'].flatMap((state) => {
        const card = codingCard({
            status: state,
            session: { state, pullRequest: { number: 12, url: 'https://github.com/a/b/pull/12' } },
        });
        return card.kind === 'coding' ? parts([card.title, card.status, card.pullRequest?.label]) : [];
    }),
    ...[screenshotCard({ error: 'none' }, null), screenshotCard({}, 'Mingo')].flatMap((card) =>
        card.kind === 'screenshot' ? parts([card.title, card.note]) : [],
    ),
    receiptLabel({ status: 'ended', startedAt: 0, endedAt: 12_000 }),
    receiptLabel({ status: 'active', startedAt: 0, endedAt: null }),
    receiptLabel({ status: 'failed', startedAt: 0, endedAt: 1 }),
    // The composer and the bubbles waiting under it.
    TELEGRAM_LINE,
    TEAM_LINE,
    HELD_LINE,
    UPDATE_LINE,
    chatPlaceholder('Mingo'),
    chatPlaceholder(null),
    chatInputLabel('Mingo'),
    NOT_SENT,
    UNCONFIRMED,
    NO_ACCESS_LINE,
    STOP_FAILED,
    SEND_FAILED,
    JUMP_TO_LATEST,
    UPLOADING_FILES,
    FILE_FAILED,
    FILE_EXPIRED,
    WAITING_TO_SEND,
    SENDING,
    REVIEW_HOLD,
    WRITING,
    ...[0, 5 * 60_000, 3 * 3_600_000, 3 * 86_400_000].map((ago) => writtenAgoLine(NOW - ago, NOW)),
    ...parts([waitLine('turn', 'Mingo'), waitLine('queue', chat('composer.your-socio'))]),
    candidateSaid(['a'], 'a'),
    candidateSaid(['a', 'b'], 'b'),
    // The attachments.
    ...Object.values(PICK_LINES),
    ...Object.values(FAILURE_COPY),
    ...trayItems([
        attachment({}),
        attachment({ id: 'f-2', state: 'failed', error: 'too-large' }),
        attachment({ id: 'f-3', state: 'failed', error: 'missing' }),
        attachment({ id: 'f-4', state: 'uploaded' }),
    ]).flatMap((item) => {
        const action = failedTileAction(item);
        return [
            ...parts([item.label, item.problem]),
            ...(action === null ? [] : parts([action.label, action.accessibilityLabel])),
        ];
    }),
    ...parts(
        (['too-large', 'too-many', 'empty', 'read-only', 'copy-failed'] as const).flatMap((reason) => [
            addProblemsLine([{ name: 'a.mov', reason }], { fileMaxBytes: 25 * 1024 * 1024, maxFiles: 10 } as never),
            addProblemsLine(
                [
                    { name: 'a.mov', reason },
                    { name: 'b.mov', reason },
                ],
                { fileMaxBytes: 25 * 1024 * 1024, maxFiles: 10 } as never,
            ),
        ]),
    ),
    ...[null, { state: 'there', size: 12_800 } as const].flatMap((info) => {
        const view = fileChipView(messageFile, info);
        return parts([view.note, view.accessibilityLabel]);
    }),
    ...parts([
        fileChipView(messageFile, { state: 'gone' }).note,
        fileChipView(messageFile, { state: 'gone' }).accessibilityLabel,
    ]),
    // A reply's steps.
    THINKING,
    WORKING,
    STEP_FAILED,
    STEP_STOPPED,
    thoughtLine(undefined),
    thoughtLine(2),
    // Why a turn failed.
    ...Object.values(TURN_FAILURE_LINES),
    ...Object.values(ROOM_FAILURE_LINES).flatMap((note) => [note('Ben'), note(ITS_SENDER)]),
    TURN_PROBLEM_FALLBACK_LINE,
    ROOM_PROBLEM_FALLBACK_LINE,
    timeLimitLine(300_000),
    timeLimitLine(45_000),
    ...PROBLEMS.map(problemLine),
];

/** Every leaf key, as a line, so a key only a screen names is said too. */
const EVERY_KEY: readonly Words[] = Object.entries(ENGLISH).flatMap(([ns, keys]) =>
    [...keys.keys()].map((leaf) => lineOf(ns, leaf)),
);

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

describe('the chats in another language', () => {
    // en-XA is made from en-US, so every line said in it shows whether it went through a key: a line
    // left in English, a raw key or an unfilled variable would show plain.
    const t = translate('en-XA');
    it('en-XA: every line is said, with no raw key and no English left', () => {
        expect(SURFACES.findIndex((line) => line === undefined || line === null)).toBe(-1);
        const offenders: string[] = [];
        for (const line of [...SURFACES, ...EVERY_KEY]) {
            const english = say(en, line);
            const words = say(t, line);
            const raw = words.includes(`${CHAT}:`) || words.includes(`${SHELL}:`) || words.includes(line.key);
            const left = !words.startsWith('[') || words === english;
            const unfilled = /\{\{|\}\}/.test(words);
            if (raw || left || unfilled) {
                offenders.push(`${line.key} ${JSON.stringify(line.values ?? {})}: ${words}`);
            }
        }
        expect(offenders).toEqual([]);
        expect(SURFACES.length).toBeGreaterThan(250);
        expect(EVERY_KEY.length).toBeGreaterThan(350);
    });

    it('says a message’s menu with Select text, and the Select text sheet', () => {
        expect(messageMenu(null, true).map((action) => say(en, action.label))).toEqual([
            'Reply',
            'Copy',
            'Select text',
            'Share',
        ]);
        expect(say(en, SELECT_TEXT_HINT)).toBe('Select any part to copy or share it.');
        expect(messageMenu(null).every((action) => say(t, action.label).startsWith('['))).toBe(true);
    });
});

describe('Intl in the chats’ words', () => {
    it('says a chat’s time in the list through Intl, in the English it said before', () => {
        const at = (...date: [number, number, number, number?]) =>
            listTime(new Date(date[0], date[1], date[2], date[3] ?? 0).getTime(), NOW);
        const said = (time: ReturnType<typeof listTime>) => [say(en, time.short), say(en, time.spoken)];
        expect(said(listTime(NOW - 2 * 60_000, NOW))).toEqual(['2m', '2 minutes ago']);
        expect(said(at(2026, 10, 11, 12))).toEqual(['3h', '3 hours ago']);
        expect(said(at(2026, 10, 9, 9))).toEqual(['Mon', 'Monday']);
        expect(said(at(2026, 10, 4, 9))).toEqual(['Nov 4', 'November 4']);
        expect(said(at(2025, 11, 31, 9))).toEqual(['Dec 31, 2025', 'December 31, 2025']);
    });

    it('formats counts through Intl', () => {
        expect(say(en, chat('trace.steps', { count: 1_234 }))).toBe('1,234 steps');
        expect(say(en, chat('trace.steps', { count: 1 }))).toBe('1 step');
        expect(say(en, chat('list.needs-approval-requests', { count: 12 }))).toBe('Needs your approval, 12 requests');
        expect(say(en, chat('chart.range', { count: 1, min: '1', max: '1' }))).toBe('1 point, from 1 to 1.');
    });
});

describe('why a turn failed', () => {
    it('maps every code to a key whose English is shared’s, word for word', () => {
        for (const code of CODES) {
            expect(say(en, TURN_FAILURE_LINES[code]), code).toBe(TURN_FAILURE_MESSAGES[code]);
            expect(say(en, ROOM_FAILURE_LINES[code]('Ben')), code).toBe(ROOM_FAILURE_NOTES[code]('Ben'));
            expect(say(en, ROOM_FAILURE_LINES[code](ITS_SENDER)), code).toBe(ROOM_FAILURE_NOTES[code]('Its sender'));
        }
        expect(say(en, TURN_PROBLEM_FALLBACK_LINE)).toBe(TURN_PROBLEM_FALLBACK);
        expect(say(en, ROOM_PROBLEM_FALLBACK_LINE)).toBe(ROOM_PROBLEM_FALLBACK);
        for (const ms of [60_000, 300_000, 45_000, 90_000]) {
            expect(say(en, timeLimitLine(ms)), String(ms)).toBe(timeLimitMessage(ms));
        }
    });

    it('says a room’s problem line as shared’s problemText does, and never the server’s text', () => {
        for (const found of PROBLEMS) {
            const said = say(en, problemLine(found));
            // A message stamped with no name is a team member's (the room's speaker line too), where shared
            // would leave the name out; the reason reads the same.
            const expected =
                found.author?.name === '' ? problemText(found).replace(/^’s /, 'Team member’s ') : problemText(found);
            expect(said, JSON.stringify(found)).toBe(expected);
            expect(said).not.toContain('Provider said');
            expect(said).not.toContain('300000 ms');
        }
    });

    it('keeps the coding cards’, the quotes’ and the reactions’ English as shared’s', () => {
        for (const [reason, words] of Object.entries(CODING_END_WORDS)) {
            expect(say(en, CODING_END[reason]!), reason).toBe(words);
        }
        expect(Object.keys(CODING_END).sort()).toEqual(Object.keys(CODING_END_WORDS).sort());
        expect(say(en, CODING_PRIVATE)).toBe(CODING_PRIVATE_LINE);
        for (const kind of Object.keys(REACTION_LABELS) as ReactionKind[]) {
            expect(say(en, REACTION_WORDS[kind]), kind).toBe(REACTION_LABELS[kind]);
        }
        expect(say(en, chat('quote.remove'))).toBe(REMOVE_QUOTE);
        expect(say(en, chat('quote.replying-to', { author: 'Ada' }))).toBe(replyingTo('Ada'));
        expect(say(en, chat('quote.command-note'))).toBe(QUOTED_COMMAND_NOTE);
        const quoted = withQuote(quoteOf('Ada', 'Lunch at *noon*?'), 'Sure');
        expect(say(en, bubbleLabel({ text: quoted }) as Words)).toBe(spokenMessage(quoted));
    });
});

/** A sparse es-419, as an exported translation might be, built here: the repository has none yet. */
const SPARSE_SPANISH = {
    [CHAT]: { message: { 'select-text': 'Seleccionar texto' }, list: { 'all-chats': 'Todos los chats' } },
    [SHELL]: { actions: { cancel: 'Cancelar' } },
};

describe('a key a language lacks', () => {
    it('falls back to en-US’s words, never the key', () => {
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPARSE_SPANISH as Record<string, Dictionary> });
        expect(messageMenu(null).map((action) => say(t, action.label))).toEqual(['Copy', 'Seleccionar texto', 'Share']);
        expect(say(t, chat('list.all-chats'))).toBe('Todos los chats');
        expect(say(t, ACTIONS.cancel)).toBe('Cancelar');
        expect(say(t, ACTIONS.save)).toBe('Save');
        expect(say(t, SELECT_TEXT_HINT)).toBe('Select any part to copy or share it.');
        expect(say(t, TURN_FAILURE_LINES.cycle_rate)).toBe(TURN_FAILURE_MESSAGES.cycle_rate);
        expect(say(t, chat('trace.steps', { count: 3 }))).toBe('3 steps');
    });
});

/** The Chats list's and a chat's screens, which draw these view models. */
const SCREENS = [
    'screens/chats.tsx',
    'screens/chat-rows.tsx',
    'screens/chat.tsx',
    'screens/chat-header.tsx',
    'screens/chat-composer.tsx',
    'screens/chat-cards.tsx',
    'screens/chat-model.tsx',
    'screens/chat-markdown.tsx',
    'screens/message-text.tsx',
    'screens/select-text.tsx',
    'screens/attachments.tsx',
    'screens/attachment-viewer.tsx',
    'screens/turn-trace.tsx',
    'screens/turn-disclosure.tsx',
];

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('the chats’ source', () => {
    it('keeps no English of its own: every label, hint and line is a key', () => {
        const offenders: string[] = [];
        for (const file of SCREENS) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8'));
            const patterns = [
                /\b(?:label|accessibilityLabel|accessibilityHint|hint|placeholder|title|headline|line|subtitle|error)="[^"]*[A-Za-z]{2}[^"]*"/g,
                /\b(?:label|title|text|headline|placeholder|accessibilityHint|accessibilityLabel): '[^']*[A-Za-z]{2}[^']*'/g,
                />\s*[A-Z][a-z][^<>{}();=]*</g,
                /`[A-Z][a-z]+ [^`]*\$\{/g,
                /\{'[^']*[A-Za-z]{2}[^']*'\}/g,
                /\? '[A-Z][a-z][^']*' :/g,
                /Alert\.alert\(\s*'/g,
            ];
            for (const pattern of patterns) {
                for (const match of code.matchAll(pattern)) {
                    offenders.push(`${file}: ${match[0].trim()}`);
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    it('names only keys en-US has', () => {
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
        const named: Record<string, Set<string>> = { [CHAT]: new Set<string>(), [SHELL]: new Set<string>() };
        for (const file of files) {
            const code = readFileSync(file, 'utf8');
            const imports = /import \{([^}]*)\} from '\.\.\/i18n\/words'/.exec(code)?.[1] ?? '';
            const aliases: [string, string][] = [];
            for (const part of imports.split(',').map((name) => name.trim())) {
                const alias = /^(chat|shell)(?: as (\w+))?$/.exec(part);
                if (alias !== null) {
                    aliases.push([alias[1] === 'chat' ? CHAT : SHELL, alias[2] ?? alias[1]!]);
                }
            }
            for (const [ns, name] of aliases) {
                for (const match of code.matchAll(new RegExp(`\\b${name}\\(\\s*'([^']+)'`, 'g'))) {
                    named[ns]!.add(match[1]!);
                }
                // A key chosen by a ternary: line(x ? 'a' : 'b').
                for (const match of code.matchAll(new RegExp(`\\b${name}\\([^'()]*\\? '([^']+)' : '([^']+)'`, 'g'))) {
                    named[ns]!.add(match[1]!);
                    named[ns]!.add(match[2]!);
                }
            }
            // A run's Advanced rows name their key by the row's name (turn-trace.ts's `row`).
            if (file.endsWith(join('chat', 'turn-trace.ts'))) {
                for (const match of code.matchAll(/\brow\('([a-z-]+)'/g)) {
                    named[CHAT].add(`trace.advanced.${match[1]!}`);
                }
            }
        }
        expect(named[CHAT].size).toBeGreaterThan(300);
        expect(named[SHELL].size).toBeGreaterThan(20);
        const missing = Object.entries(named).flatMap(([ns, keys]) => {
            const english = ENGLISH[ns]!;
            return [...keys]
                .filter((key) => !key.includes('${'))
                .filter((key) => !english.has(key) && ![...english.keys()].some((leaf) => leaf.startsWith(`${key}_`)))
                .map((key) => `${ns}:${key}`);
        });
        expect(missing).toEqual([]);
    });
});

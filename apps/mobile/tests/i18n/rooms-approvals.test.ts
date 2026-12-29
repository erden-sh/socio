import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import type { ApprovalView } from '@socio/shared/approvals';
import type { CodingRuntimeCard, CodingSessionCard } from '@socio/shared/coding/coding-sessions';
import { type LiveTurn, NO_LIVE_TURN } from '@socio/shared/rooms/live-turn';
import { ROOM_NOTIFY_CHOICES } from '@socio/shared/rooms/room-notices';
import { presenceLine, readOnlyReason, roomStatus, runningNote } from '@socio/shared/rooms/room-view';
import type { RoomView } from '@socio/shared/rooms/rooms';
import { ACCESS_VERB, type AppAccessCard, type AppActionCard, minutesText } from '@socio/shared/socio-access';
import type { Dot } from '@socio/shared/types';

import {
    accessVerbLine,
    ALLOW,
    ALLOW_FOR_TASK,
    APPROVE,
    type ApprovalContext,
    approvalBarView,
    approvalCardView,
    asksTo,
    COPY_STATUSES,
    DECIDED_VIA,
    decidedLine,
    DENY,
    DESCRIBED,
    DETAILS_NOT_OPENED,
    DETAILS_TITLE,
    durationLine,
    inboxDecisionView,
    OPEN_DETAILS,
    OPEN_TO_DECIDE,
    OPENING_DETAILS,
    outcomeNotice,
    SHOW_REQUEST,
    sizeText,
    statusBadge,
    statusLine,
    UNDO,
} from '../../src/chat/approval-card';
import { OPEN_IN_APPROVALS_LINE, OPEN_IN_BROWSER_LINE } from '../../src/chat/chat-view';
import { ACTIONS } from '../../src/chat/long-press';
import {
    LENGTH_SHOWN_WITHIN,
    lengthNotice,
    MENTION_LIST_LABEL,
    mentionPicker,
    mentionsSaid,
    ROOM_INPUT_LABEL,
    roomPlaceholder,
    STOP_NEEDS_CONNECTION,
    THE_SOCIO,
} from '../../src/chat/room-composer';
import {
    headerLabel,
    MANAGE_ON_WEB,
    MEMBERS_HINT,
    MEMBERS_OFFLINE,
    MEMBERS_TITLE,
    memberLabel,
    membersView,
    PEOPLE_TITLE,
    presenceSaid,
    type ReadOnlyKind,
    ROOM_MENU,
    roomHeader,
    roomReadOnlyKind,
    roomReadOnlyLine,
    roomStatusParts,
    SOCIOS_TITLE,
    statusSaid,
} from '../../src/chat/room-people';
import {
    A_SOCIO,
    CANCEL_QUEUED,
    cancelAnswer,
    cancelLabel,
    type CancelOutcome,
    MENTIONS_YOU,
    othersBubbles,
    type RoomContext,
    roomRows,
    roomRunningNote,
    SOCIO_BADGE,
    TEAM_MEMBER,
    YOU,
    YOU_BADGE,
} from '../../src/chat/room-transcript';
import { problemLine } from '../../src/chat/turn-failure-copy';
import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import {
    APPROVAL_CARD,
    APPROVALS,
    APPROVALS_PAGE,
    approvals,
    CODING_CARD,
    type Line,
    ROOM_DIALOGS,
    ROOM_MEMBERS,
    ROOMS,
    rooms,
    say,
    SHELL,
    SOCIO_ACCESS,
    type Translate,
    WEB_ROOMS,
    type WordValue,
    type Words,
} from '../../src/i18n/words';
import {
    APPROVALS_INTRO,
    approvalsList,
    inboxApprovals,
    NO_DECISIONS,
    NOTHING_WAITING,
    READ_WHEN_ONLINE,
    READING_REQUEST,
    RECENT_TITLE,
    REQUEST_TITLE,
    WAITING_TITLE,
} from '../../src/shell/approvals';
import {
    ADD_PEOPLE,
    ADD_SOCIOS,
    chosenCount,
    CREATE_ROOM,
    DISCARD_ROOM,
    DISCARD_ROOM_QUESTION,
    LEAD,
    NEW_ROOM_INTRO,
    NEW_ROOM_REFUSAL_COPY,
    NEW_ROOM_TITLE,
    NO_COMPANY_SOCIO,
    PEOPLE_HINT,
    PEOPLE_LABEL,
    peopleNote,
    PICKER_DONE,
    pickerRows,
    ROOM_BLOCK_COPY,
    ROOM_NAME_LABEL,
    ROOM_NAME_PLACEHOLDER,
    roomChips,
    roomCreateCopy,
    SEARCH_PEOPLE,
    SEARCH_SOCIOS,
    SOCIOS_HINT,
    SOCIOS_LABEL,
    sociosNote,
} from '../../src/shell/new-room';
import {
    inviteHint,
    leaveQuestion,
    letInLabel,
    memberOptionsLabel,
    roomAdminNotice,
    socioRemoveLabel,
} from '../../src/shell/room-admin';
import {
    ACTION_FALLBACK,
    BLOCK_COPY,
    DECLINE,
    declinedLine,
    INVITE_GONE,
    JOIN,
    JOIN_HINT,
    joinedLine,
    MEMBERS,
    NEW_ROOM,
    NEW_ROOM_HINT,
    NO_ANSWER,
    NOTIFICATIONS_TITLE,
    notifyChoices,
    NOTIFY_OFFLINE,
    NOTIFY_RETRY,
    REFUSAL_COPY,
    ROOM_GONE,
    roomActionCopy,
} from '../../src/shell/room-invites';

// Mobile i18n wave 7: Rooms and Approvals. A room's bar, its speakers and queued messages, its
// composer and `@` list, its menu and Members, an invite's sheet and New room say `app.rooms`; an
// approval's card, the bar above a chat's composer, the Inbox's rows and the Approvals pages say
// `app.approvals`. What the web says the same way stays the web's key (`rooms`, `approvals.card`,
// `approvals`, `settings.shared`), so it is translated once. As in the earlier waves the tests run
// under Node: a screen "renders" as its view models said through the app's own i18next instance,
// and its source is read for English left in it.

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
    [ROOMS]: leaves(read('en-US', ROOMS)),
    [APPROVALS]: leaves(read('en-US', APPROVALS)),
};

const PLURALS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

/** Values for any key's variables: names and texts as data, dates and numbers as numbers. */
const VALUES: Record<string, WordValue> = {
    name: 'Ana',
    socio: 'Sebas',
    capability: 'create datasets',
    title: 'Launch',
    status: 'Needs your approval',
    summary: 'Create dataset “Leads”',
    position: '1 of 2',
    expires: new Date(2026, 10, 8, 15, 45).getTime(),
    verb: 'read and change',
    app: 'Ledger',
    duration: '1 hour',
    words: 'delete rows',
    op: 'rows.delete',
    action: 'send_invoice',
    size: '9.0 KB',
    path: 'lines',
    shown: '2.0 KB',
    total: 9,
    kb: 2,
    tokens: '200k',
    repository: 'socio',
    agent: 'OpenCode',
    model: 'Qwen',
    host: 'api.example.test',
    plan: 'ChatGPT',
    kind: 'command approval',
    room: 'Launch room',
    detail: 'Admin',
    length: 7_600,
    max: 8_000,
    names: ['Sebas', 'Manny'],
    first: 'Ana',
    second: 'Bo',
    caption: 'Ben · Queued · written 2 min ago',
    files: '1 file',
    written: 'written 2 min ago',
    label: 'Everything',
    note: 'Nothing from this room.',
    role: 'Member',
    count: 2,
};

/** A leaf key as a line: its base, context and a count when it is a plural form. */
function lineOf(ns: string, leaf: string): Words {
    const [base = '', ...rest] = leaf.split('_');
    const plural = rest.length > 0 && PLURALS.has(rest.at(-1)!) ? rest.pop() : undefined;
    const values: Record<string, WordValue> = { ...VALUES };
    if (plural !== undefined) {
        values.count = plural === 'one' ? 1 : 3;
    }
    if (rest.length > 0) {
        values.context = rest.join('_');
    }
    return { key: `${ns}:${base}`, values };
}

const isWords = (value: unknown): value is Words =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Words).key === 'string' &&
    /^(app\.[a-z-]+|rooms|approvals|approvals\.card|settings\.shared|coding\.card|rooms\.dialogs|rooms\.members|modules):[\w.-]+$/.test(
        (value as Words).key,
    );

/** Every line inside a view model, nested values included. */
function linesIn(value: unknown, found: Words[] = []): Words[] {
    if (isWords(value)) {
        found.push(value);
        for (const nested of Object.values(value.values ?? {})) {
            linesIn(nested, found);
        }
    } else if (Array.isArray(value)) {
        for (const item of value) {
            linesIn(item, found);
        }
    } else if (typeof value === 'object' && value !== null) {
        for (const item of Object.values(value)) {
            linesIn(item, found);
        }
    }
    return found;
}

// ----- Fixtures -----

const ADA = 'u-ada';
const BEN = 'u-ben';
const CY = 'u-cy';
const SEBAS = 'd-sebas';
const MANNY = 'd-manny';

const member = (userId: string, name: string, fields: Partial<RoomView['members'][number]> = {}) => ({
    userId,
    name,
    role: 'member' as const,
    status: 'active' as const,
    invitedBy: null,
    invitedAt: 1,
    inviteExpiresAt: null,
    acceptedAt: 1,
    ...fields,
});

const roomView = (fields: Partial<RoomView> = {}): RoomView =>
    ({
        id: 'room-1',
        dotId: SEBAS,
        title: 'Launch',
        role: 'admin',
        roomsEnabled: true,
        archivedAt: null,
        members: [member(ADA, 'Ada', { role: 'admin' }), member(BEN, 'Ben'), member(CY, 'Cy', { status: 'invited' })],
        socios: [
            { dotId: SEBAS, name: 'Sebas', status: 'active', lead: true },
            { dotId: MANNY, name: 'Manny', status: 'requested', lead: false },
        ],
        ...fields,
    }) as RoomView;

const DOTS = [
    { id: SEBAS, name: 'Sebas', character: 'sebas' },
    { id: MANNY, name: 'Manny', character: 'manny' },
] as unknown as Dot[];

const context = (view: RoomView | null): RoomContext => ({
    view,
    leadId: SEBAS,
    dots: DOTS,
    me: ADA,
    failure: () => undefined,
});

const turn = (phase?: LiveTurn['phase']): LiveTurn => ({
    running: true,
    messages: [],
    ...(phase === undefined ? {} : { phase }),
});

const APP = { label: 'Ledger', origin: 'https://ledger.example.test', owner: 'Ada', development: false };

const access = (fields: Partial<AppAccessCard> = {}): AppAccessCard => ({
    kind: 'app_access',
    socioName: 'Sebas',
    access: 'write',
    minutes: 60,
    app: APP,
    allows: ['Read entries'],
    never: 'It can’t change the app’s settings.',
    visibleTo: 'Launch room',
    task: 'Log the invoices',
    widens: true,
    alwaysAsk: true,
    ...fields,
});

const action = (fields: Partial<AppActionCard> = {}): AppActionCard => ({
    kind: 'app_action',
    socioName: 'Sebas',
    app: APP,
    action: 'send_invoice',
    tier: 'consequential',
    params: { preview: '{"to":"x"}', bytes: 9000, complete: false, counts: [{ path: 'lines', count: 3 }] },
    display: [{ label: 'To', value: 'Acme' }],
    ...fields,
});

const coding = (fields: Partial<CodingSessionCard> = {}): CodingSessionCard =>
    ({
        kind: 'coding_session',
        socioName: 'Sebas',
        repository: 'socio',
        base: 'main',
        branchPattern: 'socio/sebas/…',
        push: true,
        minutes: 90,
        model: { label: 'Qwen', outsideProvider: false, host: null },
        budgetTokens: 200_000,
        allows: ['Read the code'],
        never: 'It never pushes to main.',
        visibleTo: null,
        task: 'Fix the tests',
        ...fields,
    }) as CodingSessionCard;

const runtime: CodingRuntimeCard = {
    kind: 'coding_runtime',
    socioName: 'Sebas',
    repository: 'socio',
    kindLabel: 'Command approval',
    action: 'pnpm test',
};

const approval = (id: string, fields: Partial<ApprovalView> = {}): ApprovalView =>
    ({
        id,
        dotId: SEBAS,
        dotName: 'Sebas',
        capability: 'data.create_dataset',
        capabilityLabel: 'Create datasets',
        summary: 'Create dataset “Leads”',
        details: ['Columns: name'],
        status: 'pending',
        decidedVia: null,
        createdAt: 1,
        expiresAt: new Date(2026, 10, 8, 15, 45).getTime(),
        ...fields,
    }) as ApprovalView;

const AUTO = {
    verdict: 'approved' as const,
    risk: 'low' as const,
    reason: 'Looks routine',
    cause: 'model' as const,
    model: 'm',
    backend: null,
    latencyMs: null,
    at: 1,
    undoneAt: null,
    undoOutcome: null,
    undoable: true,
};

const idle: ApprovalContext = { state: { busy: null, unconfirmed: false }, blocked: null };

const CONTEXTS: readonly ApprovalContext[] = [
    idle,
    { ...idle, blocked: 'offline' },
    { ...idle, blocked: 'sign-in' },
    { ...idle, blocked: 'update' },
    { state: { busy: null, unconfirmed: true }, blocked: null },
];

const REQUESTS: readonly ApprovalView[] = [
    approval('plain'),
    approval('open-first', { review: { mustOpen: true, opened: false } }),
    approval('read', { card: access({ access: 'read', widens: false, alwaysAsk: false, visibleTo: null }) }),
    approval('write', { card: access({ app: { ...APP, development: true } }) }),
    approval('action', { card: action(), review: { mustOpen: true, opened: false } }),
    approval('opened', { card: action(), review: { mustOpen: true, opened: true } }),
    approval('operation', {
        status: 'denied',
        decidedVia: 'user',
        card: action({ operation: { words: 'delete rows', op: 'rows.delete' } } as Partial<AppActionCard>),
    }),
    approval('small', { card: action({ params: { preview: '1', bytes: 1, complete: true, counts: [] } }) }),
    approval('coding', { card: coding({ harness: { id: 'oc', label: 'OpenCode', route: 'subscription' } }) }),
    approval('plan', { card: coding({ plan: { label: 'ChatGPT' }, visibleTo: 'Launch room' }) }),
    approval('outside', {
        card: coding({ model: { label: 'Qwen', outsideProvider: true, host: 'api.example.test' } }),
    }),
    approval('unknown', { card: coding({ model: { label: 'Qwen', outsideProvider: true, host: null } }) }),
    approval('runtime', { card: runtime }),
    approval('auto', { status: 'approved', decidedVia: 'auto', auto: AUTO }),
    approval('escalated', { auto: { ...AUTO, verdict: 'escalated' } }),
    approval('auto-denied', { status: 'denied', decidedVia: 'auto', auto: { ...AUTO, verdict: 'denied' } }),
    approval('undone', { status: 'approved', decidedVia: 'auto', auto: { ...AUTO, undoneAt: 2, undoable: false } }),
    approval('expired', { status: 'expired', decidedVia: 'expiry' }),
    approval('failed', { status: 'failed', decidedVia: 'user', outcome: 'It broke' }),
    ...(['waiting', 'running', 'done', 'failed', 'skipped'] as const).flatMap((status) =>
        (['approved', 'denied'] as const).flatMap((decided) =>
            [1, 2].map((waitingFor) =>
                approval(`${decided}-${status}-${waitingFor}`, {
                    status: decided,
                    decidedVia: 'user',
                    continuation: { status, id: null, detail: null, waitingFor },
                }),
            ),
        ),
    ),
    approval('decided', { status: 'approved', decidedVia: 'user' }),
    approval('denied', { status: 'denied', decidedVia: 'user' }),
    // A session on the person's own Claude plan: no token budget to show.
    approval('subscription', { card: coding({ budgetTokens: null }) }),
    approval('unknown', { status: 'approved', decidedVia: 'user', outcome: 'Not known', outcomeUnknown: true }),
    approval('column', { affects: { link: '/data/datasets/d1', dashboards: ['Sales'], more: 0 } }),
    approval('columns', { affects: { link: '/data/datasets/d1', dashboards: ['Sales', 'Rates'], more: 2 } }),
    approval('column-unknown', { affects: null }),
    approval('column-alone', { affects: { link: '/data/datasets/d1', dashboards: [], more: 0 } }),
];

const OUTCOMES = [
    { kind: 'blocked', reason: 'offline' },
    { kind: 'blocked', reason: 'sign-in' },
    { kind: 'blocked', reason: 'update' },
    { kind: 'refused', view: null },
    { kind: 'refused', view: undefined },
    { kind: 'unconfirmed' },
    { kind: 'failed', status: 403 },
    { kind: 'not-allowed', reason: 'open-first' },
] as const;

const CANCELS: readonly CancelOutcome[] = ['delivered', 'archived', 'rooms-off', 'refused', 'failed', 'offline'];

const ROOM_REFUSALS = ['expired', 'rooms_off', 'archived', 'disclosure', 'http-401', 'http-429', 'other'];

const NEW_ROOM_REFUSALS = [
    'invalid',
    'invalid_title',
    'rooms_off',
    'personal_socio',
    'not_found',
    'not_eligible',
    'http-401',
    'http-403',
    'http-429',
    'server words',
];

const people = [
    { userId: BEN, name: 'Ben' },
    { userId: CY, name: 'Cy' },
];

/** What the Rooms and Approvals screens say, through their view models. */
const ROOM_SURFACES: readonly unknown[] = [
    // The room's bar.
    roomHeader({ title: 'Launch', view: roomView(), dots: DOTS, paused: true, present: [], me: ADA }),
    ...[1, 2, 3, 4].map((count) => presenceSaid(['Ana', 'Bo', 'Cy', 'Di'].slice(0, count))),
    roomStatusParts(null, [], false),
    roomStatusParts(roomView({ role: 'member' }), [{ name: 'Sebas' }], false),
    roomStatusParts(roomView(), [{ name: 'Sebas' }, { name: 'Manny' }], true),
    MEMBERS_TITLE,
    MEMBERS_HINT,
    ROOM_MENU,
    ...(['rooms-off', 'archived', 'no-lead'] as const).map((kind) => rooms(`read-only.${kind}`)),
    roomReadOnlyLine({}, roomView(), false),
    roomReadOnlyLine({ archivedAt: 1 }, roomView(), true),
    roomReadOnlyLine({}, roomView({ socios: [] }), true),
    // Members.
    MEMBERS_OFFLINE,
    PEOPLE_TITLE,
    SOCIOS_TITLE,
    MANAGE_ON_WEB,
    ...(() => {
        const members = membersView('room-1', roomView(), DOTS, ADA);
        return [...members.people, ...members.socios].map((row) => [row.name, row.detail, memberLabel(row)]);
    })(),
    // The transcript: speakers, the running note, the queued messages and Cancel.
    MENTIONS_YOU,
    YOU_BADGE,
    SOCIO_BADGE,
    YOU,
    TEAM_MEMBER,
    A_SOCIO,
    ...[undefined, 'thinking', 'writing'].map((phase) =>
        roomRunningNote(turn(phase as LiveTurn['phase']), context(roomView({ socios: [roomView().socios[0]!] }))),
    ),
    roomRunningNote(
        turn('thinking'),
        context(roomView({ socios: roomView().socios.map((socio) => ({ ...socio, status: 'active' })) })),
    ),
    roomRunningNote(turn(), { ...context(null), dots: [] }),
    othersBubbles(
        [
            { id: 'q1', text: 'hi', files: 0, author: { name: 'Ben' }, createdAt: 0, updatedAt: 0 },
            { id: 'q2', text: 'yo', files: 1, author: { name: 'Cy' }, held: true, createdAt: 0, updatedAt: 0 },
            { id: 'q3', text: 'yo', files: 3, author: { name: 'Cy' }, createdAt: 0, updatedAt: 0 },
        ],
        { stored: () => false, inTurn: new Set() },
        3 * 60 * 60_000,
        true,
    ).map((bubble) => [bubble.caption, cancelLabel(bubble)]),
    CANCEL_QUEUED,
    ...CANCELS.map((outcome) => cancelAnswer(outcome).notice),
    problemLine({ runId: 'r', status: 'failed', code: 'model_rejected', author: { id: BEN, name: '', you: false } }),
    // The composer and the `@` list.
    ROOM_INPUT_LABEL,
    MENTION_LIST_LABEL,
    STOP_NEEDS_CONNECTION,
    roomPlaceholder([roomView().socios[0]!], 'Sebas'),
    roomPlaceholder([roomView().socios[0]!], THE_SOCIO),
    roomPlaceholder(
        roomView().socios.map((socio) => ({ ...socio, status: 'active' as const })),
        'Sebas',
    ),
    lengthNotice('x'.repeat(8_000 - LENGTH_SHOWN_WITHIN + 1)),
    lengthNotice('x'.repeat(8_001)),
    mentionPicker({
        text: '@',
        caret: 1,
        dismissed: null,
        view: roomView({ socios: roomView().socios.map((socio) => ({ ...socio, status: 'active' as const })) }),
        me: ADA,
        dots: DOTS,
    }),
    ...[[{ kind: 'person' }], [{ kind: 'socio' }, { kind: 'socio' }], [{ kind: 'person' }, { kind: 'socio' }]].map(
        (candidates) => mentionsSaid(candidates as never),
    ),
    // The room's menu.
    NOTIFICATIONS_TITLE,
    MEMBERS,
    NOTIFY_OFFLINE,
    NOTIFY_RETRY,
    OPEN_IN_BROWSER_LINE,
    notifyChoices('mentions'),
    // An invite's sheet.
    JOIN,
    DECLINE,
    JOIN_HINT,
    joinedLine('Launch'),
    declinedLine('Launch'),
    Object.values(BLOCK_COPY),
    ...ROOM_REFUSALS.map((reason) => roomActionCopy({ kind: 'refused', reason }, 'invite')),
    roomActionCopy({ kind: 'gone' }, 'invite'),
    roomActionCopy({ kind: 'gone' }, 'room'),
    roomActionCopy({ kind: 'no-answer' }, 'room'),
    // New room.
    NEW_ROOM,
    NEW_ROOM_HINT,
    NEW_ROOM_TITLE,
    NEW_ROOM_INTRO,
    ROOM_NAME_LABEL,
    ROOM_NAME_PLACEHOLDER,
    CREATE_ROOM,
    SOCIOS_LABEL,
    PEOPLE_LABEL,
    ADD_SOCIOS,
    ADD_PEOPLE,
    SEARCH_SOCIOS,
    SEARCH_PEOPLE,
    PICKER_DONE,
    SOCIOS_HINT,
    PEOPLE_HINT,
    NO_COMPANY_SOCIO,
    LEAD,
    ...[1, 3].map(chosenCount),
    pickerRows([{ id: SEBAS, name: 'Sebas', character: 'sebas', person: null }], [SEBAS], '', true),
    roomChips([{ id: SEBAS, name: 'Sebas', character: 'sebas', person: null }], [SEBAS], true),
    peopleNote(null, 0, ''),
    peopleNote({ kind: 'blocked', reason: 'offline' }, 0, ''),
    peopleNote({ kind: 'no-answer' }, 0, ''),
    peopleNote({ kind: 'done', people: [] }, 0, ''),
    peopleNote({ kind: 'done', people }, 0, 'zz'),
    sociosNote(0, 0),
    sociosNote(2, 0),
    Object.values(ROOM_BLOCK_COPY),
    ...NEW_ROOM_REFUSALS.map((reason) => roomCreateCopy({ kind: 'refused', reason })),
    roomCreateCopy({ kind: 'no-answer' }),
    DISCARD_ROOM_QUESTION,
    DISCARD_ROOM.label,
    ACTIONS.cancel,
    // A room's administration (src/shell/room-admin.ts).
    letInLabel('Nova'),
    inviteHint('member'),
    inviteHint('admin'),
    socioRemoveLabel('Nova'),
    memberOptionsLabel('Bo'),
    ...['not_admin', 'access.admin_only', 'last_admin', 'not_eligible', 'conflict', 'http-500'].map((reason) =>
        roomAdminNotice({ kind: 'remove', name: 'Bo', invited: false }, { kind: 'refused', reason }),
    ),
    roomAdminNotice({ kind: 'invite', name: 'Bo' }, { kind: 'gone' }),
    roomAdminNotice({ kind: 'invitable' }, { kind: 'refused', reason: 'http-500' }),
    roomAdminNotice({ kind: 'leave', title: 'Launch', plan: 'archive' }, { kind: 'done', value: null }),
    leaveQuestion(null, 'u-ana', 'Launch'),
];

const APPROVAL_SURFACES: readonly unknown[] = [
    ...COPY_STATUSES.flatMap((status) => DECIDED_VIA.map((via) => statusLine(status, via))),
    ...REQUESTS.flatMap((request) =>
        CONTEXTS.map((given) => approvalCardView(request, given, outcomeNotice({ kind: 'failed', status: 500 }))),
    ),
    ...REQUESTS.map(asksTo),
    ...REQUESTS.map(decidedLine),
    ...REQUESTS.map(statusBadge),
    ...OUTCOMES.map((outcome) => outcomeNotice(outcome as never)),
    ...CONTEXTS.flatMap((given) => [
        approvalBarView([approval('a'), approval('b')], given),
        approvalBarView([approval('a')], given),
        approvalBarView([REQUESTS[4]!], given),
        approvalBarView([REQUESTS[1]!], given),
        inboxDecisionView(approval('a'), given),
        inboxDecisionView(REQUESTS[4]!, given),
        inboxDecisionView(REQUESTS[1]!, given),
    ]),
    ...[1, 512, 2_048, 9_000].map(sizeText),
    ...[1, 60, 90, 120].map(durationLine),
    ...(['read', 'write', 'act'] as const).map(accessVerbLine),
    APPROVE,
    ALLOW,
    ALLOW_FOR_TASK,
    DENY,
    UNDO,
    OPEN_DETAILS,
    SHOW_REQUEST,
    OPEN_TO_DECIDE,
    DETAILS_TITLE,
    OPENING_DETAILS,
    DETAILS_NOT_OPENED,
    DESCRIBED,
    OPEN_IN_APPROVALS_LINE,
    // The Approvals list and a request's page.
    APPROVALS_INTRO,
    WAITING_TITLE,
    RECENT_TITLE,
    NOTHING_WAITING,
    NO_DECISIONS,
    REQUEST_TITLE,
    READING_REQUEST,
    READ_WHEN_ONLINE,
    approvalsList([]).waitingTitle,
    approvalsList([approval('a'), approval('b')]).waitingTitle,
    approvalsList([approval('a')]).waitingTitle,
    inboxApprovals([approval('a'), approval('b', { summary: ' ' })]).rows,
];

const SURFACES: readonly Words[] = linesIn([ROOM_SURFACES, APPROVAL_SURFACES]);

/** Every leaf key of the two namespaces, as a line, so a key only a screen names is said too. */
const EVERY_KEY: readonly Words[] = Object.entries(ENGLISH).flatMap(([ns, keys]) =>
    [...keys.keys()].map((leaf) => lineOf(ns, leaf)),
);

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

const NAMESPACES = [
    ROOMS,
    APPROVALS,
    WEB_ROOMS,
    APPROVAL_CARD,
    APPROVALS_PAGE,
    SOCIO_ACCESS,
    CODING_CARD,
    ROOM_DIALOGS,
    ROOM_MEMBERS,
    SHELL,
];

describe('Rooms and Approvals in another language', () => {
    // en-XA is made from en-US, so every line said in it shows whether it went through a key: a line
    // left in English, a raw key or an unfilled variable would show plain.
    const t = translate('en-XA');
    it('en-XA: every line is said, with no raw key and no English left', () => {
        const offenders: string[] = [];
        for (const line of [...SURFACES, ...EVERY_KEY]) {
            const english = say(en, line);
            const words = say(t, line);
            const raw = NAMESPACES.some((ns) => words.includes(`${ns}:`));
            const left = !words.startsWith('[') || words === english;
            const unfilled = /\{\{|\}\}/.test(words);
            if (raw || left || unfilled || words.includes(line.key)) {
                offenders.push(`${line.key} ${JSON.stringify(line.values ?? {})}: ${words}`);
            }
        }
        expect(offenders).toEqual([]);
        expect(SURFACES.length).toBeGreaterThan(400);
        expect(EVERY_KEY.length).toBeGreaterThan(150);
    });

    it('says every key of both namespaces from a surface, none only in the dictionary', () => {
        const said = new Set(SURFACES.map((line) => line.key));
        const unsaid = [...new Set(EVERY_KEY.map((line) => line.key))].filter((key) => !said.has(key));
        expect(unsaid).toEqual([]);
    });

    it('says the surfaces only through keys of the namespaces the app bundles', () => {
        const outside = SURFACES.map((line) => line.key.split(':')[0]!).filter((ns) => !NAMESPACES.includes(ns));
        expect([...new Set(outside)]).toEqual(['app.chat']);
    });
});

describe('the English the screens said before', () => {
    it('says the room’s bar, its speakers and queued messages as before, in en-US', () => {
        const header = roomHeader({
            title: 'Launch',
            view: roomView(),
            dots: DOTS,
            paused: true,
            present: [
                { userId: BEN, name: 'Ben' },
                { userId: ADA, name: 'Ada' },
            ],
            me: ADA,
        });
        const sayEn = (line: Line) => (typeof line === 'string' ? line : say(en, line));
        expect(statusSaid(header, sayEn)).toBe('Room · 2 people · Sebas answers · you’re an admin · all socios paused');
        expect(headerLabel(header, sayEn)).toBe(
            'Launch. Room · 2 people · Sebas answers · you’re an admin · all socios paused. Ben is here',
        );
        expect(say(en, roomRunningNote(turn('writing'), context(roomView()))!)).toBe('Sebas is writing…');
        expect(say(en, cancelLabel({ author: 'Ben' }))).toBe('Cancel Ben’s message');
        expect(say(en, roomPlaceholder([roomView().socios[0]!], THE_SOCIO))).toBe('Message the room and the socio…');
        expect(say(en, chosenCount(1_234))).toBe('1,234 chosen');
        expect(say(en, NEW_ROOM_REFUSAL_COPY.invalid!)).toBe('Choose a socio and name the room in 1 to 80 characters.');
        expect(say(en, joinedLine('Launch'))).toBe('You joined Launch.');
        expect(say(en, declinedLine('Launch'))).toBe('Declined Launch.');
    });

    it('names a reply whose socio nobody knows "A socio", never a blank', () => {
        const runs = [
            {
                runId: 'run',
                status: 'completed',
                light: {},
                times: { messages: [], tools: [], reasoning: [] },
                messages: [{ id: 'reply', role: 'assistant', content: 'Hello' }],
            },
        ];
        const rows = roomRows(runs as never, NO_LIVE_TURN, {
            ...context(null),
            leadId: 'unknown-socio',
            dots: [],
        });
        const speakers = rows.flatMap((row) => (row.kind === 'reply' ? [row.speaker] : []));
        expect(speakers.map((speaker) => speaker?.name)).toEqual([A_SOCIO]);
        expect(say(en, A_SOCIO)).toBe('A socio');
    });

    it('says the approval card as before, in en-US', () => {
        const card = approvalCardView(REQUESTS[3]!, idle);
        expect(say(en, card.title)).toBe('Sebas asks to create datasets');
        expect(say(en, card.body.lead as Words)).toBe('Sebas wants to read and change Ledger for you for 1 hour.');
        const coding = approvalCardView(REQUESTS[9]!, idle);
        expect(say(en, coding.body.lead as Words)).toBe('Sebas wants to work on socio for you for 90 minutes.');
        expect(coding.body.facts.map((fact) => [say(en, fact.label), say(en, fact.value as Words)])).toContainEqual([
            'Model',
            'Qwen, on your own plan',
        ]);
        expect(say(en, sizeText(1))).toBe('1 byte');
        expect(say(en, sizeText(512))).toBe('512 bytes');
        expect(say(en, sizeText(2_048))).toBe('2.0 KB');
        expect(say(en, approvalBarView([approval('a'), approval('b')], idle)!.accessibilityLabel)).toBe(
            'Pending approval: Sebas asks to create datasets, 1 of 2',
        );
    });
});

describe('the words shared gives the web in English', () => {
    it('keeps the room’s status line, who is here, why it is read-only and the running note word for word', () => {
        const sayEn = (line: Line) => (typeof line === 'string' ? line : say(en, line));
        for (const [view, socios, paused] of [
            [roomView(), [{ name: 'Sebas' }], false],
            [roomView({ role: 'member' }), [{ name: 'Sebas' }, { name: 'Manny' }], true],
            [roomView({ members: [member(ADA, 'Ada')] }), [], false],
        ] as const) {
            expect(roomStatusParts(view, socios, paused).map(sayEn).join(' · ')).toBe(roomStatus(view, socios, paused));
        }
        for (const names of [['Ben'], ['Ben', 'Cy'], ['Ben', 'Cy', 'Di'], ['Ben', 'Cy', 'Di', 'Ed']]) {
            expect(say(en, presenceSaid(names)!)).toBe(
                `${presenceLine(names)} ${names.length === 1 ? 'is' : 'are'} here`,
            );
        }
        const cases: [Parameters<typeof roomReadOnlyKind>, ReadOnlyKind | null][] = [
            [[{}, roomView(), false], 'rooms-off'],
            [[{}, roomView({ roomsEnabled: false }), true], 'rooms-off'],
            [[{ archivedAt: 5 }, roomView(), true], 'archived'],
            [[{}, roomView({ archivedAt: 5 }), true], 'archived'],
            [[{}, roomView({ socios: [] }), true], 'no-lead'],
            [[{}, roomView(), true], null],
            [[{}, null, true], null],
        ];
        for (const [args, kind] of cases) {
            expect(roomReadOnlyKind(...args)).toBe(kind);
            const [room, view, enabled] = args;
            const shared = readOnlyReason(
                { archivedAt: room.archivedAt ?? view?.archivedAt ?? undefined },
                view ?? undefined,
                enabled,
            );
            const line = roomReadOnlyLine(...args);
            expect(line === null ? undefined : say(en, line)).toBe(shared);
        }
        for (const phase of [undefined, 'thinking', 'writing'] as const) {
            expect(say(en, roomRunningNote(turn(phase), context(roomView()))!)).toBe(runningNote('Sebas', phase));
        }
        expect(roomRunningNote(NO_LIVE_TURN, context(roomView()))).toBeNull();
    });

    it('keeps the notification choices word for word', () => {
        expect(
            notifyChoices(null).map((choice) => [choice.level, say(en, choice.label), say(en, choice.note)]),
        ).toEqual(ROOM_NOTIFY_CHOICES.map((choice) => [choice.level, choice.label, choice.note]));
        expect(say(en, notifyChoices('all')[0]!.accessibilityLabel)).toBe(
            `${ROOM_NOTIFY_CHOICES[0]!.label}. ${ROOM_NOTIFY_CHOICES[0]!.note}`,
        );
    });

    it('says an access level and how long through the web’s keys, word for word', () => {
        for (const level of ['read', 'write', 'act'] as const) {
            expect(accessVerbLine(level).key).toBe(`${SOCIO_ACCESS}:access.verb.${level}`);
            expect(say(en, accessVerbLine(level))).toBe(ACCESS_VERB[level]);
        }
        for (const minutes of [1, 30, 60, 90, 120, 1_440]) {
            expect(say(en, durationLine(minutes)), String(minutes)).toBe(minutesText(minutes));
        }
        // The web's access card says the same keys.
        const web = readFileSync(
            join(import.meta.dirname, '../../../../packages/client/src/modules/settings/SocioAccessCard.tsx'),
            'utf8',
        );
        expect(web).toContain('settings.shared:access.verb.');
        expect(web).toMatch(/settings\.shared:access\.(minutes|hours)/);
        // Allow, the app's facts and the access card's notes are the web's keys too, and the coding card's.
        const keys = linesIn(APPROVAL_SURFACES).map((line) => line.key);
        for (const key of ['access.allow', 'access.allowForTask', 'access.facts.app', 'access.letsIt', 'access.says']) {
            expect(keys).toContain(`${SOCIO_ACCESS}:${key}`);
            expect(web).toContain(`'${SOCIO_ACCESS}:${key}'`);
        }
        const coding = readFileSync(
            join(import.meta.dirname, '../../../../packages/client/src/modules/coding/CodingSessionCard.tsx'),
            'utf8',
        );
        for (const key of [
            'agent',
            'agent-route',
            'base',
            'branch',
            'model',
            'model-route',
            'budget',
            'outside',
            'can',
            'visible',
            'says',
        ]) {
            expect(keys).toContain(`${CODING_CARD}:${key}`);
            expect(coding).toContain(`'${CODING_CARD}:${key}'`);
        }
    });

    it('says "asks to" and who is here through the web’s own keys', () => {
        expect(asksTo(approval('a'))).toEqual({
            key: `${APPROVAL_CARD}:bar.asks`,
            values: { socio: 'Sebas', capability: { key: 'approvals.capabilities:data-create-dataset' } },
        });
        expect(presenceSaid(['Ben'])!.key).toBe(`${WEB_ROOMS}:presence.here`);
        expect(presenceSaid(['Ben', 'Cy', 'Di'])!.key).toBe(`${WEB_ROOMS}:presence.more`);
        const client = join(import.meta.dirname, '../../../../packages/client/src/modules');
        expect(readFileSync(join(client, 'approvals/ApprovalBar.tsx'), 'utf8')).toContain(
            "t('approvals.card:bar.asks', { socio, capability })",
        );
        const presence = readFileSync(join(client, 'rooms/RoomPresence.tsx'), 'utf8');
        expect(presence).toContain("t('rooms:presence.here'");
        expect(presence).toContain("t('rooms:presence.more'");
    });
});

describe('codes map to keys, never the server’s text', () => {
    it('words every outcome and refusal from its kind or code alone', () => {
        const offenders: string[] = [];
        const check = (line: Words | null, server: string) => {
            if (line !== null && say(en, line).includes(server)) {
                offenders.push(line.key);
            }
        };
        for (const reason of ROOM_REFUSALS) {
            const line = roomActionCopy({ kind: 'refused', reason }, 'invite');
            expect(line?.key.startsWith(`${ROOMS}:`)).toBe(true);
            check(line, 'server words');
        }
        for (const reason of NEW_ROOM_REFUSALS) {
            const line = roomCreateCopy({ kind: 'refused', reason });
            expect(line?.key.startsWith(`${ROOMS}:`)).toBe(true);
        }
        expect(roomCreateCopy({ kind: 'refused', reason: 'server words' })).toEqual(rooms('new.failed'));
        expect(roomActionCopy({ kind: 'refused', reason: 'server words' }, 'room')).toEqual(ACTION_FALLBACK);
        expect(roomActionCopy({ kind: 'gone' }, 'invite')).toEqual(INVITE_GONE);
        expect(roomActionCopy({ kind: 'gone' }, 'room')).toEqual(ROOM_GONE);
        expect(roomActionCopy({ kind: 'no-answer' }, 'room')).toEqual(NO_ANSWER);
        for (const [code, key] of Object.entries(REFUSAL_COPY)) {
            expect(key.key, code).toMatch(/^app\.rooms:outcomes\./);
        }
        for (const outcome of CANCELS) {
            expect(cancelAnswer(outcome).notice!.key, outcome).toBe(`${ROOMS}:queued.cancel-outcome.${outcome}`);
        }
        for (const outcome of OUTCOMES) {
            const line = outcomeNotice(outcome as never);
            expect(line?.key.startsWith(`${APPROVALS}:`), outcome.kind).toBe(true);
        }
        // The decision's outcome and the auto review's reason are the server's, shown as they are, never a key.
        const failed = approvalCardView(REQUESTS[18]!, idle);
        expect(failed.outcome).toEqual({ text: 'It broke', tone: 'failed' });
        // Sent, and nobody knows whether it worked: never said to have failed, or as if it were done.
        const unknown = approvalCardView(
            approval('unknown', { status: 'approved', decidedVia: 'user', outcome: 'Not known', outcomeUnknown: true }),
            idle,
        );
        expect(unknown.badge).toEqual({ text: approvals('status.unknown'), tone: 'other' });
        expect(unknown.outcome).toEqual({ text: 'Not known', tone: 'unknown' });
        expect(unknown.line).toEqual({ key: `${APPROVAL_CARD}:decided.plain` });
        expect(approvalCardView(REQUESTS[13]!, idle).auto?.reason).toBe('Looks routine. (risk low)');
        expect(offenders).toEqual([]);
    });

    it('words every status by how it was decided, the status the key and the way its context', () => {
        expect(statusLine('approved', 'auto')).toEqual(approvals('status.approved', { context: 'auto' }));
        expect(statusLine('denied', 'bypass')).toEqual(approvals('status.denied', { context: 'bypass' }));
        expect(statusLine('expired', 'expiry')).toEqual(approvals('status.expired'));
        expect(say(en, statusLine('pending', 'none'))).toBe('Needs your approval');
    });
});

/** A sparse es-419, as an exported translation might be, built here: the repository has none yet. */
const SPARSE_SPANISH = {
    [ROOMS]: { invite: { join: 'Unirse' }, new: { create: 'Crear' } },
    [ROOM_DIALOGS]: { create: { title: 'Nueva sala' } },
    [APPROVALS]: { status: { pending: 'Necesita tu aprobación' } },
    [APPROVAL_CARD]: { card: { deny: 'Rechazar' } },
};

describe('a key a language lacks', () => {
    it('falls back to en-US’s words, never the key', () => {
        const t = translate('es-419', { ...BUNDLED, 'es-419': SPARSE_SPANISH as Record<string, Dictionary> });
        expect(say(t, JOIN)).toBe('Unirse');
        expect(say(t, DECLINE)).toBe('Decline');
        expect(say(t, NEW_ROOM_TITLE)).toBe('Nueva sala');
        expect(say(t, NEW_ROOM_INTRO)).toMatch(/^A room is one conversation/);
        expect(say(t, CREATE_ROOM)).toBe('Crear');
        expect(say(t, ADD_PEOPLE)).toBe('Add people');
        expect(say(t, approvalCardView(approval('a'), idle).badge.text)).toBe('Necesita tu aprobación');
        expect(say(t, DENY)).toBe('Rechazar');
        expect(say(t, APPROVE)).toBe('Approve');
        expect(say(t, asksTo(approval('a')))).toBe('Sebas asks to create datasets');
        expect(say(t, presenceSaid(['Ben'])!)).toBe('Ben is here');
        expect(say(t, durationLine(90))).toBe('90 minutes');
    });
});

/** The screens that draw these view models. */
const SCREENS = [
    'screens/approval-card.tsx',
    'screens/approvals.tsx',
    'screens/room-composer.tsx',
    'screens/room-parts.tsx',
    'screens/room-menu.tsx',
    'screens/room-members.tsx',
    'screens/room-invite.tsx',
    'screens/new-room.tsx',
];

/** The view models behind them. */
const MODELS = [
    'chat/approval-card.ts',
    'shell/approvals.ts',
    'chat/room-composer.ts',
    'chat/room-people.ts',
    'chat/room-transcript.ts',
    'shell/room-invites.ts',
    'shell/new-room.ts',
];

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('the source', () => {
    it('keeps no English of its own in the screens: every label, hint and line is a key', () => {
        const offenders: string[] = [];
        for (const file of SCREENS) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8'));
            const patterns = [
                /\b(?:label|accessibilityLabel|accessibilityHint|hint|placeholder|title|headline|line|subtitle|error)="[^"]*[A-Za-z]{2}[^"]*"/g,
                /\b(?:label|title|text|headline|placeholder|accessibilityHint|accessibilityLabel|subtitle): '[^']*[A-Za-z]{2}[^']*'/g,
                />\s*[A-Z][a-z][^<>{}();=]*</g,
                />\s*[a-z]{2,}\s*</g,
                /`[A-Z][a-z]+ [^`]*\$\{/g,
                /`\$\{[^`]*\} [a-z]+[^`]*`/g,
                /\{'[^']*[A-Za-z]{2}[^']*'\}/g,
                /\? '[A-Z][a-z][^']*' :/g,
                /Alert\.alert\(\s*'/g,
                /\bannounce(?:ForAccessibility)?\(`/g,
            ];
            for (const pattern of patterns) {
                for (const match of code.matchAll(pattern)) {
                    offenders.push(`${file}: ${match[0].trim()}`);
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    it('keeps no English in the view models’ lines', () => {
        // The one English left: an unknown socio's name inside shared's handoff line, shown as data.
        const allowed = new Set(["'A socio'"]);
        for (const file of MODELS) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8'));
            const strings = [
                ...(code.match(/'[A-Z][a-z]+[ ,.:!?…][^']*'/g) ?? []),
                ...(code.match(/'[A-Z][a-z]{2,}'/g) ?? []),
                ...(code.match(/`[^`]*[A-Za-z]{2} [^`]*\$\{[^`]*`/g) ?? []),
            ].filter((found) => !allowed.has(found));
            expect(strings, file).toEqual([]);
        }
    });

    it('names only keys en-US has, and every key of both namespaces is named or said', () => {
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
        const helpers: Record<string, string> = {
            rooms: ROOMS,
            approvals: APPROVALS,
            webRooms: WEB_ROOMS,
            approvalCard: APPROVAL_CARD,
            approvalsPage: APPROVALS_PAGE,
            socioAccess: SOCIO_ACCESS,
            codingCard: CODING_CARD,
            roomDialogs: ROOM_DIALOGS,
            roomMembers: ROOM_MEMBERS,
        };
        const named = new Map<string, Set<string>>(Object.values(helpers).map((ns) => [ns, new Set()]));
        for (const file of files) {
            const code = readFileSync(file, 'utf8');
            const imports = /import \{([^}]*)\} from '\.\.\/i18n\/words'/.exec(code)?.[1] ?? '';
            for (const part of imports.split(',').map((name) => name.trim().replace(/^type /, ''))) {
                const alias = /^(\w+)(?: as (\w+))?$/.exec(part);
                const ns = alias === null ? undefined : helpers[alias[1]!];
                if (ns === undefined) {
                    continue;
                }
                for (const match of code.matchAll(new RegExp(`\\b${alias![2] ?? alias![1]}\\(\\s*'([^']+)'`, 'g'))) {
                    named.get(ns)!.add(match[1]!);
                }
            }
        }
        expect(named.get(ROOMS)!.size).toBeGreaterThan(60);
        expect(named.get(APPROVALS)!.size).toBeGreaterThan(30);
        const missing = [...named].flatMap(([ns, keys]) => {
            const english = leaves(read('en-US', ns));
            return [...keys]
                .filter((key) => !english.has(key) && ![...english.keys()].some((leaf) => leaf.startsWith(`${key}_`)))
                .map((key) => `${ns}:${key}`);
        });
        expect(missing).toEqual([]);
    });

    it('drops the English twins the Rooms and Approvals waves named', () => {
        const chatView = readFileSync(join(src, 'chat/chat-view.ts'), 'utf8');
        expect(chatView).not.toContain('OPEN_IN_APPROVALS =');
        expect(chatView).not.toContain('TODO(i18n wave Approvals)');
        expect(readFileSync(join(src, 'chat/composer.ts'), 'utf8')).not.toContain('export function writtenAgo(');
        for (const file of [...SCREENS, ...MODELS, 'chat/composer.ts', 'chat/chat-view.ts', 'screens/chat.tsx']) {
            const code = readFileSync(join(src, file), 'utf8');
            expect(code, file).not.toMatch(/TODO\(i18n wave (Rooms|Approvals)\)/);
            expect(code, file).not.toMatch(/until the (Rooms|Approvals) wave/);
        }
        // The page reader's twin stays until its wave; a room's menu says the key.
        expect(readFileSync(join(src, 'screens/room-menu.tsx'), 'utf8')).toContain('say(OPEN_IN_BROWSER_LINE)');
    });
});

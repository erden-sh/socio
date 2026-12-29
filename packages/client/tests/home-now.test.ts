import { describe, expect, test } from 'vitest';

import type { ApprovalView } from '@socio/shared/approvals';
import type { IssueSummary } from '@socio/shared/issues/issue-types';
import type { RoomInvite } from '@socio/shared/rooms/rooms';
import type { Conversation, Space, Task } from '@socio/shared/types';

import type { ModuleEntry } from '../src/modules/derive';
import { assembleHome, take, type HomeSources } from '../src/shell/home-now/assemble';
import { resolveShortcuts } from '../src/shell/home-now/shortcuts';
import { suggestForNewPerson } from '../src/shell/home-now/suggest';

const nothing: HomeSources = {
    approvals: [],
    invites: [],
    issues: [],
    conversations: [],
    latestTurns: {},
    pages: [],
    tasks: [],
    paused: false,
    waitingShown: true,
};

const approval = (id: string, over: Partial<ApprovalView> = {}) =>
    ({ id, status: 'pending', expiresAt: 100, threadId: null, ...over }) as ApprovalView;
const issue = (number: number, over: Partial<IssueSummary> = {}) =>
    ({ number, status: 'open', priority: 'medium', updatedAt: number, ...over }) as IssueSummary;
const chat = (id: string, createdAt: number, over: Partial<Conversation> = {}): Conversation => ({
    id,
    dotId: 'dot',
    ownerId: 'ada',
    title: id,
    createdAt,
    kind: 'private',
    ...over,
});
const task = (id: string, nextRunAt: number | null, status: Task['status'] = 'scheduled') =>
    ({ id, nextRunAt, status }) as Task;
const resumed = (sources: Partial<HomeSources>) =>
    assembleHome({ ...nothing, ...sources }).resume.map((item) => (item.kind === 'chat' ? item.chat.id : item.page.id));

describe('what the new Home’s widgets show (socio-196)', () => {
    test('a person with nothing gets nothing', () => {
        expect(assembleHome(nothing)).toEqual({
            waiting: { approvals: [], invites: [] },
            assigned: [],
            resume: [],
            upcoming: [],
        });
    });

    test('waiting holds only what is blocked on them: pending approvals by expiry, and invitations', () => {
        const { waiting, assigned } = assembleHome({
            ...nothing,
            approvals: [
                approval('late', { expiresAt: 9 }),
                approval('soon', { expiresAt: 1 }),
                approval('decided', { status: 'approved' }),
            ],
            invites: [{ roomId: 'r1' } as RoomInvite],
            conversations: [chat('unread', 2, { kind: 'room', unread: 2 })],
            issues: [issue(1)],
        });
        expect(waiting.approvals.map((item) => item.id)).toEqual(['soon', 'late']);
        expect(waiting.invites).toHaveLength(1);
        expect(assigned.map((item) => item.number)).toEqual([1]);
    });

    test('assigned issues are the open ones, by priority then latest change', () => {
        const { assigned } = assembleHome({
            ...nothing,
            issues: [
                issue(1, { priority: 'low' }),
                issue(2, { priority: 'critical' }),
                issue(3, { status: 'done', priority: 'critical' }),
                issue(4, { status: 'wont_fix' }),
                issue(5),
                issue(6),
                issue(7),
            ],
        });
        expect(assigned.map((item) => item.number)).toEqual([2, 7, 6, 5, 1]);
        // A widget shows its count of them, and says how many it leaves out.
        expect(take(assigned, 3)).toMatchObject({ more: 2 });
        expect(take(assigned, 20)).toMatchObject({ more: 0 });
    });

    test('pick up: unread Rooms first, then chats and pages by last use', () => {
        expect(
            resumed({
                approvals: [approval('a', { threadId: 'asking' })],
                conversations: [
                    chat('asking', 90),
                    chat('unread', 1, { kind: 'room', unread: 1 }),
                    chat('old-but-used', 2),
                    chat('archived', 70, { archivedAt: 71 }),
                    chat('c1', 10),
                    chat('c2', 20),
                    chat('c3', 30),
                    chat('c4', 40),
                ],
                latestTurns: { 'old-but-used': 100 },
                pages: [{ id: 'page', spaceId: 's', title: 'Page', at: 35 }],
            }),
        ).toEqual(['unread', 'old-but-used', 'c4', 'page', 'c3', 'c2', 'c1']);
    });

    test('a chat with a pending approval comes back to Pick up when Waiting on you isn’t on the page', () => {
        const sources = {
            approvals: [approval('a', { threadId: 'asking' })],
            conversations: [chat('asking', 90)],
        };
        expect(resumed(sources)).toEqual([]);
        expect(resumed({ ...sources, waitingShown: false })).toEqual(['asking']);
    });

    test('pick up leaves out a chat only schedules have run in', () => {
        expect(
            resumed({
                conversations: [chat('scheduled-only', 90), chat('mine', 10)],
                latestTurns: { 'scheduled-only': 0 },
            }),
        ).toEqual(['mine']);
    });

    test('coming up: scheduled runs, next first, and none while socios are paused', () => {
        const tasks = [
            task('d', 40),
            task('a', 10),
            task('paused', 1, 'paused'),
            task('none', null),
            task('c', 30),
            task('b', 20),
        ];
        expect(assembleHome({ ...nothing, tasks }).upcoming.map((item) => item.id)).toEqual(['a', 'b', 'c', 'd']);
        expect(assembleHome({ ...nothing, tasks, paused: true }).upcoming).toEqual([]);
    });
});

const card = (id: string) => ({ id }) as ModuleEntry;

describe('Home’s Shortcuts (socio-196)', () => {
    const cards = ['chat', 'spaces', 'issues', 'app:board'].map(card);
    const apps = [{ id: 'board', createdAt: 5 }];
    const ids = (items: Parameters<typeof resolveShortcuts>[0]['items'], count?: number) =>
        resolveShortcuts({ items, count }, cards, apps).shown.map((entry) => entry.id);

    test('the default is a short set of what the person may open', () => {
        expect(ids(undefined)).toEqual(['issues', 'spaces']);
    });

    test('a saved reference shows only what the launcher has for them', () => {
        expect(ids([{ id: 'operator' }, { id: 'chat' }, { id: 'plugin:gone' }])).toEqual(['chat']);
    });

    test('a count cuts one’s own choice and says so; a larger one extends the default', () => {
        const chosen = [{ id: 'chat' }, { id: 'spaces' }, { id: 'issues' }];
        expect(resolveShortcuts({ items: chosen, count: 2 }, cards, apps)).toMatchObject({ more: 1 });
        // The default, asked for fewer, says what it leaves out too.
        expect(resolveShortcuts({ count: 1 }, cards, apps)).toMatchObject({ more: 1 });
        expect(ids(undefined, 1)).toEqual(['issues']);
        expect(ids(undefined, 12)).toEqual(['issues', 'spaces', 'chat']);
    });

    test('an app’s reference never moves to a new app that took its id', () => {
        expect(ids([{ id: 'app:board', createdAt: 5 }])).toEqual(['app:board']);
        expect(ids([{ id: 'app:board', createdAt: 4 }])).toEqual([]);
        expect(ids([{ id: 'app:board' }])).toEqual([]);
        expect(
            resolveShortcuts({ items: [{ id: 'app:board', createdAt: 5 }] }, cards, [{ id: 'board' }]).shown,
        ).toEqual([]);
    });
});

describe('ideas for someone new (socio-196)', () => {
    const spaces = [{ id: 's', name: 'Everyday' } as Space];

    test('only what they can open, and no prompts when nothing can be asked', () => {
        expect(suggestForNewPerson({ canAsk: true, spaces, reachable: new Set(['spaces', 'schedules']) })).toEqual({
            prompts: ['help', 'summarize', 'draft', 'schedule'],
            space: 'Everyday',
        });
        expect(suggestForNewPerson({ canAsk: true, spaces, reachable: new Set() })).toEqual({
            prompts: ['help'],
        });
        expect(suggestForNewPerson({ canAsk: false, spaces, reachable: new Set(['spaces']) })).toEqual({
            prompts: [],
            space: 'Everyday',
        });
    });
});

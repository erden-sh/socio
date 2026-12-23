import { describe, expect, it } from 'vitest';

import type { IssueDetail, TriageProposal } from '@socio/shared/issues/issue-types';

import {
    DELETE_ISSUE,
    deleteFileLabel,
    deleteFileQuestion,
    deleteIssueQuestion,
    issueAdminNotice,
    KEEP,
    TRIAGE_APPLY,
    TRIAGE_IGNORE,
} from '../../src/shell/issue-admin';
import { ADMIN_ON_WEB, type IssueDetailInput, issueDetailView, NEEDS_CONNECTION } from '../../src/shell/issue-detail';
import { ISSUE_ATTACHMENTS } from '../../src/sync/issue-attachments';
import { en } from '../helpers/words';

// An admin's actions on an issue: who sees them (the web's `canTriage` and
// `canDeleteAttachment`, through the view model) and the web's words for
// them, their question and what came of each.

const T = Date.UTC(2026, 10, 8, 14, 45);
const ADA = 'u-ada';
const BEN = 'u-ben';
const ada = { id: ADA, name: 'Ada', role: 'admin' as const };
const ben = { id: BEN, name: 'Ben', role: 'member' as const };

const proposal = (fields: Partial<TriageProposal> = {}): TriageProposal => ({
    state: 'proposed',
    kind: 'bug',
    area: null,
    priority: 'high',
    labels: [],
    components: [],
    reason: 'Looks like a bug.',
    commentId: null,
    createdAt: T,
    decidedAt: null,
    decidedBy: null,
    ...fields,
});

function detail(fields: Partial<IssueDetail> = {}): IssueDetail {
    return {
        issue: {
            id: 'i12',
            number: 12,
            title: 'Search misses accents',
            body: '',
            status: 'triage',
            priority: 'medium',
            kind: 'bug',
            area: null,
            labels: [],
            reporterId: BEN,
            assigneeId: null,
            resolution: null,
            source: 'web',
            createdAt: T,
            updatedAt: T,
            closedAt: null,
        },
        comments: [],
        attachments: [
            {
                id: 'a-ben',
                issueId: 'i12',
                commentId: null,
                name: 'shot.png',
                mediaType: 'image/png',
                size: 10,
                sha256: 'x',
                uploaderId: BEN,
                createdAt: T,
            },
            {
                id: 'a-ada',
                issueId: 'i12',
                commentId: null,
                name: 'log.txt',
                mediaType: 'text/plain',
                size: 10,
                sha256: 'y',
                uploaderId: ADA,
                createdAt: T,
            },
        ],
        events: [],
        users: { [BEN]: 'Ben', [ADA]: 'Ada' },
        triage: proposal(),
        ...fields,
    };
}

function input(fields: Partial<IssueDetailInput> = {}): IssueDetailInput {
    return {
        key: '12',
        detail: detail(),
        item: { gone: false, settled: true, failed: false, fetchedAt: T },
        overlays: [],
        unsent: [],
        user: ben,
        me: BEN,
        resolve: () => null,
        timeZone: 'UTC',
        ...fields,
    };
}

describe('who sees the admin actions', () => {
    it('gives an admin Apply, Ignore and Delete issue, and every file’s delete', () => {
        const view = issueDetailView(input({ user: ada, me: ADA }));
        expect(view.triage).toMatchObject({ canDecide: true, note: null });
        expect(view.canDelete).toBe(true);
        expect(view.files.map((file) => [file.id, file.canDelete])).toEqual([
            ['a-ben', true],
            ['a-ada', true],
        ]);
    });

    it('gives a member none of them, but the delete of a file they uploaded', () => {
        const view = issueDetailView(input());
        expect(view.triage).toMatchObject({ canDecide: false });
        expect(en(view.triage!.note)).toBe('An admin can apply or ignore it. Nothing has changed yet.');
        expect(view.canDelete).toBe(false);
        expect(view.files.map((file) => [file.id, file.canDelete])).toEqual([
            ['a-ben', true],
            ['a-ada', false],
        ]);
    });

    it('offers no decision once the proposal was decided', () => {
        const view = issueDetailView(
            input({
                user: ada,
                me: ADA,
                detail: detail({ triage: proposal({ state: 'applied', decidedAt: T + 1, decidedBy: ADA }) }),
            }),
        );
        expect(view.triage).toMatchObject({ canDecide: false });
        expect(view.triage!.decided).toMatch(/^Applied by Ada · /);
    });

    it('offers no delete on a file still waiting to send, nor on a filing the server has not numbered', () => {
        const waiting = issueDetailView(
            input({
                overlays: [
                    {
                        collection: ISSUE_ATTACHMENTS,
                        mode: 'insert',
                        key: 'row-f',
                        id: 'row-f',
                        state: 'queued',
                        reason: null,
                        createdAt: T + 1,
                        value: { issue: '12', commentId: null, name: 'new.png', mediaType: 'image/png' },
                    },
                ],
            }),
        );
        expect(waiting.files.find((file) => file.id === 'row-f')).toMatchObject({ canDelete: false });
        const filing = issueDetailView(input({ user: ada, me: ADA, detail: null, item: { ...input().item } }));
        expect(filing.canDelete).toBe(false);
    });

    it('leaves only linking issues on the web, in the web’s words', () => {
        expect(en(ADMIN_ON_WEB)).toBe('Link an issue');
    });
});

describe('the actions’ words', () => {
    it('are the web’s for the buttons and the delete’s question', () => {
        expect([TRIAGE_APPLY, TRIAGE_IGNORE, DELETE_ISSUE, KEEP].map((words) => en(words))).toEqual([
            'Apply',
            'Ignore',
            'Delete issue',
            'Keep',
        ]);
        const question = deleteIssueQuestion('CB-12');
        expect(en(question.title)).toBe('Delete CB-12');
        expect(en(question.message)).toBe(
            'Delete CB-12 with its comments and attachments? It’s removed from the tracker for everyone, and its number isn’t used again.',
        );
        expect(en(question.confirm)).toBe('Delete CB-12');
        expect(en(question.keep)).toBe('Keep');
        const file = deleteFileQuestion('shot.png');
        expect([en(file.title), file.message, en(file.confirm), en(file.keep)]).toEqual([
            'Delete shot.png',
            null,
            'Delete shot.png',
            'Keep',
        ]);
        expect(en(deleteFileLabel('log.txt'))).toBe('Delete log.txt');
    });

    it('say what came of each, as the web’s toasts', () => {
        const done = { outcome: 'done' } as const;
        const refused = { outcome: 'refused', reason: 'http-403' } as const;
        const lost = { outcome: 'no-answer' } as const;
        const say = (line: ReturnType<typeof issueAdminNotice>) => (line === null ? null : en(line));
        expect(say(issueAdminNotice({ kind: 'triage', decision: 'apply' }, done))).toBe('Triage proposal applied');
        expect(say(issueAdminNotice({ kind: 'triage', decision: 'ignore' }, done))).toBe('Proposal ignored');
        expect(say(issueAdminNotice({ kind: 'triage', decision: 'apply' }, refused))).toBe(
            'Could not save the decision.',
        );
        expect(say(issueAdminNotice({ kind: 'delete-issue', label: 'CB-12' }, done))).toBe('Deleted CB-12');
        expect(say(issueAdminNotice({ kind: 'delete-issue', label: 'CB-12' }, lost))).toBe(
            'Could not delete the issue.',
        );
        expect(issueAdminNotice({ kind: 'delete-file' }, done)).toBeNull();
        expect(say(issueAdminNotice({ kind: 'delete-file' }, refused))).toBe('Could not delete the attachment.');
        for (const action of [
            { kind: 'triage', decision: 'ignore' },
            { kind: 'delete-issue', label: 'CB-12' },
            { kind: 'delete-file' },
        ] as const) {
            expect(issueAdminNotice(action, { outcome: 'offline' })).toBe(NEEDS_CONNECTION);
        }
    });
});

import { randomUUID } from 'node:crypto';

import type { DomainEvents } from '@socio/data/events';
import type { UnitOfWork } from '@socio/data/uow';
import { issuePath } from '@socio/shared/issues/issue-board';
import { issueKey, type Issue, type IssueComment, type IssueCommentMention } from '@socio/shared/issues/issue-types';
import { confirmedMentions, type PersonMention } from '@socio/shared/rooms/room-people-mentions';
import { reservedOwnerId } from '@socio/shared/rooms/rooms';

import type { ServerNoticeWords } from '../notifications/contract.js';

import type { BoardMentions, DeliveriesShape } from './contract.js';
import type { BoardEvents } from './domain/events.js';
import type { CommentMentionRow, CommentMentionRepository } from './domain/repositories.js';
import type { IssueStore } from './store.js';

/** How many notices one pass sends. */
const FLUSH_BATCH = 20;

/** What mentions read of the workspace's people. */
export interface MentionPeople {
    userExists(id: string): boolean;
    deactivated(id: string): boolean;
    name(id: string): string | undefined;
}

/**
 * The words of a mention's notice: the English, and the same by key with
 * its values, kept in the outbox as JSON so it is written in the
 * recipient's language when it goes and when it is shown.
 */
export function mentionNotice(person: string, number: number, title: string) {
    const issue = issueKey(number);
    return {
        title: `${person} mentioned you`,
        message: `On ${issue}: ${title}`,
        words: JSON.stringify({
            title: { key: 'notifications:app.issues.mention.title', values: { person } },
            message: { key: 'notifications:app.issues.mention.message', values: { issue, title } },
        } satisfies ServerNoticeWords),
    };
}

/**
 * Comments' @mentions (CB-542), by the rules a room message's people
 * mentions follow (CB-216, `confirmedMentions`): the author's picker
 * records whom they chose, by id with the name it put in the text; the
 * server keeps a pick only while that `@Name` is in the comment, the name
 * is the person's own, and the person may be mentioned. Who may be: a
 * workspace member who can read the issue (today every active person
 * reads every live issue), never a deactivated person, a service account,
 * a sentinel id, or the author. Anyone else is dropped without a word, as
 * text that only looks like a mention is: the answer tells nothing about
 * who is a member.
 *
 * Each mentioned person is told once per comment: the first save that
 * mentions them writes their notice in the same unit of work, and the row
 * stays (an edit that takes the mention out only stamps `removedAt`), so
 * an edit, or taking a mention out and putting it back, never tells them
 * again. The notice goes through the app's notifications
 * (`queueFromApp`: in the app, push, Telegram, by the person's choices)
 * after a second check: the person may still be mentioned and read the
 * issue, the comment is still there and still mentions them, and its
 * author is still active.
 */
export class CommentMentions implements BoardMentions {
    private isService: (userId: string) => boolean = (userId) => userId.startsWith('svc_');

    constructor(
        private uow: UnitOfWork,
        private repo: CommentMentionRepository,
        private issues: Pick<IssueStore, 'byId' | 'comments'>,
        private people: MentionPeople,
        private bus: DomainEvents<BoardEvents>,
    ) {}

    /** Service accounts, as their feature knows them (bound by the composition root). */
    useAccounts(accounts: { isService(userId: string): boolean }) {
        this.isService = (userId) => userId.startsWith('svc_') || accounts.isService(userId);
    }

    /** Whether `userId` may be mentioned on an issue, and so be told of it. */
    mayMention(userId: string) {
        return (
            !reservedOwnerId(userId) &&
            !userId.startsWith('dot:') &&
            this.people.userExists(userId) &&
            !this.people.deactivated(userId) &&
            !this.isService(userId)
        );
    }

    /** Calls `listener` after a saved comment mentions someone new; returns the unsubscribe. */
    onMentioned(listener: () => void) {
        return this.bus.subscribe('mentioned', () => listener());
    }

    /**
     * Records whom a saved comment mentions: its stored mentions and the
     * author's new picks, checked against its text now. New ones get their
     * notice; ones the text lost are stamped. Run it in the comment's unit
     * of work. What is kept, in the order picked.
     */
    async record(
        issue: Pick<Issue, 'id' | 'number' | 'title'>,
        comment: Pick<IssueComment, 'id' | 'body' | 'authorId'>,
        picked: readonly PersonMention[] = [],
        now = Date.now(),
    ): Promise<IssueCommentMention[]> {
        const authorId = comment.authorId;
        if (!authorId) {
            return [];
        }
        return this.uow.run(
            async () => {
                const rows = await this.repo.forComment(comment.id);
                const stored = new Map(rows.map((row) => [row.userId, row]));
                const current = rows.filter((row) => row.removedAt === null);
                // A new pick is held to the person's name now; a stored one to
                // the name it was written with, so a rename since keeps it.
                const fresh = picked.filter((mention) => stored.get(mention.userId)?.removedAt !== null);
                const names = new Map<string, string>();
                for (const row of current) {
                    if (this.mayMention(row.userId)) {
                        names.set(row.userId, row.label);
                    }
                }
                for (const mention of fresh) {
                    const name = this.mayMention(mention.userId) ? this.people.name(mention.userId) : undefined;
                    if (name) {
                        names.set(mention.userId, name);
                    }
                }
                const kept = confirmedMentions(
                    comment.body,
                    [...current.map(({ userId, label }) => ({ userId, label })), ...fresh],
                    { names, authorId },
                );
                const keptIds = new Set(kept.map((mention) => mention.userId));
                for (const row of current) {
                    if (!keptIds.has(row.userId)) {
                        await this.repo.remove(comment.id, row.userId, now);
                    }
                }
                let added = false;
                for (const mention of kept) {
                    const before = stored.get(mention.userId);
                    if (before?.removedAt === null) {
                        continue;
                    }
                    if (before) {
                        await this.repo.restore(comment.id, mention.userId, mention.label);
                        continue;
                    }
                    const person = this.people.name(authorId) ?? 'Someone';
                    await this.repo.add(
                        {
                            commentId: comment.id,
                            issueId: issue.id,
                            userId: mention.userId,
                            label: mention.label,
                            authorId,
                            createdAt: now,
                            removedAt: null,
                        },
                        {
                            id: randomUUID(),
                            commentId: comment.id,
                            userId: mention.userId,
                            ...mentionNotice(person, issue.number, issue.title),
                            path: issuePath(issue.number),
                            createdAt: now,
                            claimedAt: null,
                        },
                    );
                    added = true;
                }
                if (added) {
                    this.bus.publish('mentioned', { commentId: comment.id });
                }
                return kept.map(({ userId, label }) => ({ userId, label }));
            },
            { label: 'record comment mentions' },
        );
    }

    /** An issue's comments' current mentions, by comment. */
    async forIssue(issueId: string): Promise<Map<string, IssueCommentMention[]>> {
        const byComment = new Map<string, IssueCommentMention[]>();
        for (const row of await this.repo.current(issueId)) {
            byComment.set(row.commentId, [
                ...(byComment.get(row.commentId) ?? []),
                { userId: row.userId, label: row.label },
            ]);
        }
        return byComment;
    }

    /** Why a waiting notice must not go now, if it must not. */
    private async unavailable(row: CommentMentionRow | undefined) {
        if (!row || row.removedAt !== null) {
            return true;
        }
        if (!this.mayMention(row.userId)) {
            return true;
        }
        if (!this.people.userExists(row.authorId) || this.people.deactivated(row.authorId)) {
            return true;
        }
        const issue = await this.issues.byId(row.issueId);
        if (!issue) {
            return true;
        }
        return !(await this.issues.comments(issue.id)).some((comment) => comment.id === row.commentId);
    }

    /**
     * Claims waiting notices and queues them (`queueFromApp`), each in one
     * unit of work with its claim; external sends happen after commit. One
     * that must not go any more is claimed and dropped.
     */
    async flush(notifications: Pick<DeliveriesShape, 'queueFromApp'>, now = Date.now()) {
        for (const initial of await this.repo.pending(FLUSH_BATCH)) {
            await this.uow.run(
                async () => {
                    const skip = await this.unavailable(await this.repo.get(initial.commentId, initial.userId));
                    const claimed = await this.repo.claim(initial.id, now);
                    if (!claimed || skip) {
                        return;
                    }
                    const parsed = storedWords(claimed.words);
                    await notifications.queueFromApp({
                        id: claimed.id,
                        userId: claimed.userId,
                        trigger: 'issue_mention',
                        title: claimed.title,
                        message: claimed.message,
                        path: claimed.path,
                        ...(parsed ? { words: parsed } : {}),
                    });
                },
                { label: 'claim comment mention notice' },
            );
        }
    }
}

/** An outbox row's words, or undefined for none or JSON this build can't read (the English goes instead). */
function storedWords(stored: string | null): ServerNoticeWords | undefined {
    if (!stored) {
        return undefined;
    }
    try {
        // notifications checks the whole shape (`checkWords`) and falls back to the English.
        return JSON.parse(stored) as ServerNoticeWords;
    } catch {
        return undefined;
    }
}

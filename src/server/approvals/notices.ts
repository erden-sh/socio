import { approvalButtons } from '@socio/foundation/telegram/buttons';
import { approvalText } from '@socio/shared/approval-words';
import { autoReasonLine, type ApprovalView } from '@socio/shared/approvals';

import type { ServerT } from '../i18n/contract.js';

import type { ApprovalNoticeSources, NoticeConversationKind } from './sources.js';

/** The most of a request's details a notice shows; the app has them all. */
const DETAILS_MAX = 1500;

/** The reader's words for a notice: `t` as plain text (the bot sends no parse mode), and their locale. */
export interface NoticeReader {
    readonly t: ServerT;
    readonly locale: string;
}

/**
 * The direct message a Telegram user gets for an approval their Dot asked
 * for, decided with its Approve and Deny buttons (CB-145) or in the app;
 * its details (a goal's instructions, CB-131) as the card shows them, and
 * an auto review that passed it to them adds its reason, which never
 * holds email addresses or secrets.
 *
 * With `reader`, it is in their language (`telegram.bot:approval.notice.*`),
 * and so are the summary and details of a request that has words
 * (`approvalText`); without, the English it always was, which en-US gives
 * byte for byte (tests/approval-words-i18n.test.ts). Plain text, never
 * escaped: the bot sends it without a parse mode. The auto review's
 * reason stays as the review wrote it.
 */
export function approvalNotice(
    view: Pick<ApprovalView, 'dotName' | 'summary' | 'id' | 'auto'> &
        Partial<Pick<ApprovalView, 'details' | 'card' | 'affects' | 'words'>>,
    origin?: string,
    kind: NoticeConversationKind = 'dm',
    reader?: NoticeReader,
) {
    if (reader) {
        return noticeFor(view, reader, origin, kind);
    }
    const where = origin ? `${origin.replace(/\/$/, '')}/approvals/${view.id}` : 'Approvals in Socio';
    // A request with a card (CB-232), or whose card says what it changes, is decided on that card only:
    // its facts, its quoted words and its parameters don't fit a message.
    if (view.card || view.affects !== undefined) {
        return `Approval needed: ${view.summary}.\nDecide on its card in Socio: ${where}`;
    }
    const details = (view.details ?? []).join('\n');
    const shown = details
        ? `\n${details.length > DETAILS_MAX ? `${details.slice(0, DETAILS_MAX)}… (the rest is in the app)` : details}`
        : '';
    const review = view.auto ? `\nAuto review passed it to you: ${autoReasonLine(view.auto).slice(0, 240)}` : '';
    // The Dot replies by itself once the user decides (CB-58), in the
    // conversation that asked; the notice is always a direct message.
    const carriesOn = kind === 'dm' ? 'here' : kind === 'topic' ? 'in the topic' : 'in the group';
    return `Approval needed: ${view.summary}.${shown}${review}\nApprove or deny it below, or in Socio: ${where}\nThe socio carries on ${carriesOn} once you decide.`;
}

/** `approvalNotice` in the reader's words. */
function noticeFor(
    view: Parameters<typeof approvalNotice>[0],
    { t, locale }: NoticeReader,
    origin: string | undefined,
    kind: NoticeConversationKind,
) {
    const where = origin
        ? `${origin.replace(/\/$/, '')}/approvals/${view.id}`
        : t('telegram.bot:approval.notice.where');
    const text = approvalText({ ...view, details: view.details ?? [] }, t, locale);
    const needed = t('telegram.bot:approval.notice.needed', { summary: text.summary });
    if (view.card || view.affects !== undefined) {
        return `${needed}\n${t('telegram.bot:approval.notice.card', { where })}`;
    }
    const details = text.details.join('\n');
    const shown = details
        ? `\n${details.length > DETAILS_MAX ? t('telegram.bot:approval.notice.more', { details: details.slice(0, DETAILS_MAX) }) : details}`
        : '';
    const review = view.auto
        ? `\n${t('telegram.bot:approval.notice.review', { reason: autoReasonLine(view.auto).slice(0, 240) })}`
        : '';
    return `${needed}${shown}${review}\n${t('telegram.bot:approval.notice.decide', { where })}\n${t(`telegram.bot:approval.notice.carries_on.${kind}`)}`;
}

/**
 * Requests from a Telegram conversation can't show a card there, so the
 * linked user gets a short direct message with Approve and Deny buttons
 * and a link to the request, in their language when `text` is given.
 * Nothing in it identifies anyone; it never blocks the request.
 */
export function approvalNotices(sources: ApprovalNoticeSources) {
    sources.approvals.onPending((view, { userId, threadId }) => {
        const telegram = sources.telegram();
        if (!threadId || !telegram || telegram.status !== 'online') {
            return;
        }
        void (async () => {
            const conversation = await sources.links.threadInfo(threadId);
            if (!conversation) {
                return;
            }
            const link = await sources.links.linkFor(userId);
            if (!link) {
                return;
            }
            const reader = sources.text
                ? { t: sources.text.tFor(userId, 'plain'), locale: sources.text.localeFor(userId) }
                : undefined;
            await telegram.sendDirect(
                link.telegramUserId,
                approvalNotice(view, sources.config.appOrigin, conversation.kind, reader),
                undefined,
                // No Approve button for a carded request: decided on its card.
                view.card || view.affects !== undefined
                    ? {}
                    : {
                          buttons: approvalButtons(
                              view.id,
                              reader && {
                                  approve: reader.t('telegram.bot:approval.notice.approve'),
                                  deny: reader.t('telegram.bot:approval.notice.deny'),
                              },
                          ),
                      },
            );
        })().catch(() => console.log('Approvals: the Telegram notice could not be sent.'));
    });
}

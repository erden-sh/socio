import type { ResourceState } from '../net/factory/resource';
import type {
    ApprovalAnswers,
    AskedQuestion,
    SessionApproval,
    WaitingApproval,
    WaitingList,
    WaitingQuestion,
    WaitingResult,
    WaitingSession,
    WaitingSignin,
} from '../net/factory/waiting';
import type { WorkList } from '../net/factory/work';
import type { ToneName } from '../theme/theme';
import type { SymbolName } from '../ui/symbols';

import { profileName } from './profile-words';
import { requestFromText, type RequestView } from './request-view';
import { ago } from './waiting-view';

// What the Inbox says about the broker's waiting list (board I1–I3), without React Native, so Node
// tests hold it. Needs you first (questions and approvals, newest first), then Finished (results,
// newest first). Names only, never an id.

export const INBOX_EMPTY = 'Nothing needs you.';
export const INBOX_EMPTY_NEXT = 'Questions and approvals from your sessions show up here.';

export type NeedsYou = WaitingQuestion | WaitingApproval;

export interface InboxSections {
    /** Questions and approvals: what waits on a task. */
    readonly needsYou: readonly NeedsYou[];
    /** Questions and approvals left open by a task that has ended: shown, never answered (newest first). */
    readonly unanswered: readonly NeedsYou[];
    /** Interactive sessions waiting on the owner (`needs-you` only: an idle one is its Sessions row, board S1). */
    readonly sessions: readonly WaitingSession[];
    /** Interactive sessions' permission requests and questions (the factory-agent ask hook). */
    readonly sessionApprovals: readonly SessionApproval[];
    readonly finished: readonly WaitingResult[];
    /** Accounts that need a Claude sign-in (factory-316). */
    readonly signins: readonly WaitingSignin[];
    /** Items the app could not read, left out. */
    readonly unreadable: number;
}

const newestFirst = (a: { readonly at: number }, b: { readonly at: number }) => b.at - a.at;

/**
 * The interactive sessions that wait on the owner, newest first. The broker's list also holds sessions
 * that went idle after a finished turn (past `http.idle_minutes`): those ask nothing, so they stay out
 * of Needs you, the badge and Android's Waiting. Their last message is their Sessions row (board I1, S1).
 */
export function sessionsNeedingYou(list: Pick<WaitingList, 'sessions'>): readonly WaitingSession[] {
    return list.sessions.filter((item) => item.state === 'needs-you').sort(newestFirst);
}

/** `ended`: the tasks known to have ended (done, failed, canceled), from the work list. */
export function inboxSections(list: WaitingList, ended: ReadonlySet<string> = new Set()): InboxSections {
    const asks = list.items.filter((item): item is NeedsYou => item.type !== 'result').sort(newestFirst);
    return {
        needsYou: asks.filter((item) => !ended.has(item.task)),
        unanswered: asks.filter((item) => ended.has(item.task)),
        sessions: sessionsNeedingYou(list),
        sessionApprovals: [...list.sessionApprovals].sort(newestFirst),
        finished: list.items.filter((item): item is WaitingResult => item.type === 'result').sort(newestFirst),
        signins: [...list.signins].sort(newestFirst),
        unreadable: list.unreadable,
    };
}

/**
 * A card in Needs you: a task's question or approval, a session's request, a session waiting, or an
 * account's sign-in.
 */
export type NeedsYouCard = NeedsYou | SessionApproval | WaitingSession | WaitingSignin;

/**
 * Needs you as the Inbox shows it, newest first: tasks' questions and approvals, interactive sessions'
 * requests, and waiting sessions.
 */
export function needsYouCards(sections: InboxSections): readonly NeedsYouCard[] {
    return [...sections.needsYou, ...sections.sessionApprovals, ...sections.sessions, ...sections.signins].sort(
        newestFirst,
    );
}

/** The tab's badge: how many need you, or none at zero. */
export function inboxBadge(sections: InboxSections): string | undefined {
    const count =
        sections.needsYou.length +
        sections.sessionApprovals.length +
        sections.sessions.length +
        sections.signins.length;
    return count === 0 ? undefined : String(count);
}

/** Nothing waits, as far as the app can tell: nothing to show, and nothing it had to leave out. */
export const inboxEmpty = (sections: InboxSections) =>
    sections.unreadable === 0 &&
    sections.needsYou.length === 0 &&
    sections.unanswered.length === 0 &&
    sections.sessions.length === 0 &&
    sections.sessionApprovals.length === 0 &&
    sections.signins.length === 0 &&
    sections.finished.length === 0;

/** A waiting session's state, in words: "Needs you", "Idle". */
export function sessionStateWord(item: WaitingSession): string {
    return item.state === 'needs-you'
        ? 'Needs you'
        : item.state.charAt(0).toUpperCase() + item.state.slice(1).replaceAll('-', ' ');
}

/** What the Inbox says when the broker sent items this app can't read, or null when it read them all. */
export function unreadableLine(sections: InboxSections): string | null {
    const count = sections.unreadable;
    if (count === 0) {
        return null;
    }
    const what = count === 1 ? 'One waiting item' : `${count} waiting items`;
    const shown =
        sections.needsYou.length +
        sections.unanswered.length +
        sections.sessions.length +
        sections.sessionApprovals.length +
        sections.signins.length +
        sections.finished.length;
    return shown === 0
        ? `${what} couldn't be read by this version of the app. Update the app to see ${count === 1 ? 'it' : 'them'}.`
        : `${what} couldn't be read by this version of the app; the rest are here.`;
}

/** A card's kind, in its word. */
export const KIND_WORD: Readonly<Record<NeedsYou['type'] | 'session', string>> = {
    question: 'Question',
    approval: 'Approval',
    session: 'Session',
};

/** A card's kind as the board draws it (I1): its icon on a tile in the kind's tone, the word in that tone. */
export interface KindLook {
    readonly tone: ToneName;
    readonly icon: SymbolName;
}

/**
 * Each kind's look. Question and Approval are I1's; the board has no session or sign-in card, so those
 * take a tone no other kind uses (violet for a session, as its row in Sessions; mint, the app's own, for
 * a sign-in to an account).
 */
export const KIND_LOOK: Readonly<Record<NeedsYou['type'] | 'session' | 'signin', KindLook>> = {
    question: { tone: 'amber', icon: 'message-circle-question' },
    approval: { tone: 'sky', icon: 'shield-check' },
    session: { tone: 'violet', icon: 'messages-square' },
    signin: { tone: 'mint', icon: 'key-round' },
};

/**
 * A finished task's look (I1's Finished row): done in emerald, failed in rose. The board's row shows a
 * merged PR's icon; the broker's result names no PR, so a plain check stands in for it.
 */
export function resultLook(item: Pick<WaitingResult, 'state'>): KindLook {
    return item.state === 'failed' ? { tone: 'rose', icon: 'circle-alert' } : { tone: 'emerald', icon: 'circle-check' };
}

/** How long ago, as a card's corner says it: "4 min", "3 h", "now". */
export function shortAge(at: number, now: number): string {
    const words = ago(at, now);
    return words === 'just now' ? 'now' : words.replace(/ ago$/, '');
}

/** A sheet's line under its title: "Question · 4 min ago". */
export function sheetSubtitle(item: NeedsYou, now: number): string {
    return `${KIND_WORD[item.type]} · ${ago(item.at, now)}`;
}

/** A finished row's second line: how it ended and where. */
export function finishedLine(item: WaitingResult): string {
    return withWhere(item.state === 'failed' ? 'Failed' : 'Done', item);
}

/** A finished line's end, " · Main", by the profile's name; none for a made-up label (profile-words.ts). */
function withWhere(text: string, item: WaitingResult): string {
    const where = profileName(item.label);
    return where === null ? text : `${text} · ${where}`;
}

/**
 * Finished items older than this fold into one line under the recent ones (I1 shows a short Finished list
 * and names no aging rule; the lead's rule, 2026-12-25: a day).
 */
export const FINISHED_RECENT_MS = 24 * 60 * 60 * 1000;

/** The finished items of the last day, and the older ones that fold into one line, each newest first. */
export function finishedSplit(
    finished: readonly WaitingResult[],
    now: number,
): { readonly recent: readonly WaitingResult[]; readonly earlier: readonly WaitingResult[] } {
    return {
        recent: finished.filter((item) => now - item.at < FINISHED_RECENT_MS),
        earlier: finished.filter((item) => now - item.at >= FINISHED_RECENT_MS),
    };
}

/** The folded line: "12 finished earlier". */
export const finishedEarlierLine = (count: number) => `${count} finished earlier`;
export const FINISHED_EARLIER_SHOW = 'Shows each one.';
export const FINISHED_EARLIER_HIDE = 'Folds them back into one line.';
export const DISMISS_ALL = 'Dismiss all';
export const DISMISS_ALL_HINT = 'Dismisses every item finished more than a day ago.';

/** After Dismiss all, when some weren't dismissed: how many, and the first reason. */
export function dismissAllProblem(failed: number, total: number, reason: string): string {
    return `${failed} of ${total} ${total === 1 ? 'item was' : 'items were'} not dismissed: ${reason}`;
}

/**
 * A finished row's second line (I1: "PR #227 merged · Factory Mobile"): what it said, its first line, and
 * where; with nothing said, how it ended ("Failed · Ada · Web"). A failed one always says Failed first.
 */
export function finishedRowLine(item: WaitingResult): string {
    const said =
        item.text
            .split('\n')
            .find((part) => part.trim() !== '')
            ?.trim() ?? '';
    if (said === '') {
        return finishedLine(item);
    }
    return withWhere(item.state === 'failed' ? `Failed: ${said}` : said, item);
}

/** A question's key in the list: the same question answered twice is one card. */
export const questionKey = (item: Pick<WaitingQuestion, 'task' | 'question'>) => `${item.task}:${item.question}`;

/** The item a sheet was opened for, if the list still has it (it leaves the list once answered). */
export function findQuestion(list: WaitingList | null, task: string, question: string): WaitingQuestion | null {
    const found = list?.items.find(
        (item): item is WaitingQuestion => item.type === 'question' && item.task === task && item.question === question,
    );
    return found ?? null;
}

export function findApproval(list: WaitingList | null, id: number): WaitingApproval | null {
    const found = list?.items.find((item): item is WaitingApproval => item.type === 'approval' && item.id === id);
    return found ?? null;
}

/** What a sheet says once its item has left the list: someone answered it, or it ran out. */
export const ANSWERED = 'This was already answered.';

/** The slice of a sheet's navigation an action needs: whether it is still showing, and how to close it. */
export interface Closable {
    isFocused(): boolean;
    goBack(): void;
}

/**
 * Runs a sheet's action (an answer, a decision). When it succeeds, the sheet closes, but only while it
 * is still the screen showing: a person may have swiped it away or opened the session while the
 * request was out, and an untargeted Back would then close that instead. Resolves to the failure's
 * words, or null.
 */
export async function submitThenClose(
    action: () => Promise<void>,
    sheet: Closable,
    after?: () => void,
): Promise<string | null> {
    const failure = await action().then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : 'That did not go through.'),
    );
    if (failure === null) {
        after?.();
        if (sheet.isFocused()) {
            sheet.goBack();
        }
    }
    return failure;
}

/**
 * When the work list, which says which tasks have ended, failed: a question here may be from a task that
 * has ended (Sol r1 on #253). Null when it read, is still loading, or nothing waits on a task.
 */
export function endedCheckNote(work: ResourceState<WorkList>, sections: InboxSections | null): string | null {
    if (work.kind !== 'failed' || sections === null || sections.needsYou.length === 0) {
        return null;
    }
    return work.list === null
        ? "Which tasks have ended couldn't be checked, so a question here may be from a task that has ended."
        : "Which tasks have ended couldn't be checked again, so a question here may be from a task that has ended since.";
}

/** What an interactive session's request is: a question (AskUserQuestion), an MCP form, or a permission. */
export function sessionAskKind(item: SessionApproval): 'question' | 'form' | 'permission' {
    return item.questions !== null ? 'question' : item.form !== null ? 'form' : 'permission';
}

/** A session request's card word: "Question" for a question or a form, "Approval" for a permission. */
export function sessionAskWord(item: SessionApproval): string {
    return sessionAskKind(item) === 'permission' ? KIND_WORD.approval : KIND_WORD.question;
}

/** A permission's request in words (factory-330), from the list's text; null for a question or a form. */
export function sessionAskRequest(item: SessionApproval): RequestView | null {
    return sessionAskKind(item) === 'permission' ? requestFromText(item.text) : null;
}

/** A session request's card text: the question, the form's message, or what the tool asks to do. */
export function sessionAskText(item: SessionApproval): string {
    const kind = sessionAskKind(item);
    if (kind === 'question') {
        const [first, ...rest] = item.questions ?? [];
        const text = first?.question ?? item.text;
        return rest.length === 0
            ? text
            : `${text} (and ${rest.length} more ${rest.length === 1 ? 'question' : 'questions'})`;
    }
    if (kind === 'form') {
        return item.form?.message === '' || item.form === null ? 'A form to fill in.' : item.form.message;
    }
    return requestFromText(item.text).title;
}

/**
 * The choices a card offers as one tap each (board I1's chips): only for one question with one answer
 * and at most four choices, so a tap can answer the whole request. Null otherwise (the sheet asks).
 */
export function quickChoices(item: SessionApproval): readonly string[] | null {
    const questions = item.questions;
    if (questions === null || questions.length !== 1) {
        return null;
    }
    const [only] = questions;
    if (only === undefined || only.multi || only.options.length === 0 || only.options.length > 4) {
        return null;
    }
    return only.options.map((option) => option.label);
}

/** The answer one tapped choice makes, for a request with a single question. */
export function oneChoiceAnswer(question: AskedQuestion, label: string): ApprovalAnswers {
    return { [question.question]: label };
}

/**
 * What the person picked or typed, as the answers the broker takes (each question's text to its
 * answer; several labels joined with ", ", as Claude Code joins them), or null while a question has
 * no answer. A typed answer, when there is one, wins over the picks.
 */
export function questionAnswers(
    questions: readonly AskedQuestion[],
    picked: Readonly<Record<string, readonly string[]>>,
    typed: Readonly<Record<string, string>> = {},
): ApprovalAnswers | null {
    const answers: Record<string, string> = {};
    for (const question of questions) {
        const own = (typed[question.question] ?? '').trim();
        const picks = (picked[question.question] ?? []).filter((label) =>
            question.options.some((option) => option.label === label),
        );
        const answer = own !== '' ? own : picks.join(', ');
        if (answer === '') {
            return null;
        }
        answers[question.question] = answer;
    }
    return answers;
}

/** A pick toggled: one answer replaces the last, several add or remove it. */
export function togglePick(question: AskedQuestion, current: readonly string[], label: string): readonly string[] {
    if (!question.multi) {
        return [label];
    }
    return current.includes(label) ? current.filter((each) => each !== label) : [...current, label];
}

/** A session's request the sheet was opened for, if the list still has it. */
export function findSessionApproval(list: WaitingList | null, id: number): SessionApproval | null {
    return list?.sessionApprovals.find((item) => item.id === id) ?? null;
}

/** What a session request's sheet says once it has left the list. */
export const SESSION_ASK_GONE =
    'This is no longer waiting: it was answered, or the session stopped waiting and asked in its terminal.';

/** A form this app can't fill in yet. */
export const FORM_AT_TERMINAL =
    "This form has fields the app can't fill in. Fill it in at the terminal, or decline it here.";

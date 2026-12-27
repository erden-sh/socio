import type { SessionAsk } from '../net/factory/session-ask';
import type { WaitingList } from '../net/factory/waiting';

import { inboxSections, sessionAskText } from './inbox-view';

// What a waiting interactive session waits on you for, and where you can answer it (socio-231), without React Native,
// so Node tests hold it. The broker says it (`ask`, socio-plugins session-ask.ts): while the factory-agent ask hook
// waits (about 90 s), the request is in the waiting list and this phone answers it (the session's ask card). After
// that, Claude Code opens its own dialog on the computer, and nothing from this phone reaches it: no answer can be
// handed in, and a reply waits in the session's inbox until the dialog is closed. A reply the delivery mod hasn't taken
// within 10 minutes expires; one it took stays queued for the session, however long the dialog stays open. The app says so,
// naming the machine and the session, instead of offering a sheet or a reply that does nothing.

export const ANSWER_ON_COMPUTER = 'Answer on the computer';

/** A session's wait as the app shows it: what it asks, if it waits on you now. */
export interface SessionWaitSource {
    readonly name: string;
    readonly state: string;
    readonly ask?: SessionAsk | null;
    readonly machine?: string;
}

/** What it asks, while it waits on you; null when it doesn't wait on you, or the broker doesn't say what for. */
export function waitAsk(session: SessionWaitSource): SessionAsk | null {
    return session.state === 'needs-you' ? (session.ask ?? null) : null;
}

/** Whether it waits on a prompt only the computer (or the Claude app) can answer. */
export const answersOnComputer = (session: SessionWaitSource) => waitAsk(session)?.where === 'computer';

/** The kind of ask, in a word: "Question", "Approval", "Form". */
export function askKindWord(ask: Pick<SessionAsk, 'kind'>): string {
    return ask.kind === 'question' ? 'Question' : ask.kind === 'form' ? 'Form' : 'Approval';
}

/** Where its prompt is open: "beastie", or the words for a machine the broker didn't name. */
const whereWords = (session: SessionWaitSource) =>
    session.machine === undefined || session.machine === '' ? 'the computer it runs on' : session.machine;

/**
 * Why it can't be answered here, and where it can: "Claude Code asks this in Socio Factory on beastie. This app
 * can't answer it: answer it there, or in the Claude app."
 */
export function answerElsewhereLine(session: SessionWaitSource): string {
    const ask = waitAsk(session);
    const there = ask?.remote === true ? 'answer it there, or in the Claude app' : 'answer it there';
    return `Claude Code asks this in ${session.name} on ${whereWords(session)}. This app can't answer it: ${there}.`;
}

/** Under the reply box while the prompt is open: what becomes of a reply sent meanwhile. */
export const REPLY_WAITS_FOR_PROMPT =
    'A reply waits until the prompt on the computer is answered. It may expire if the session doesn’t take it within 10 minutes.';

// socio-230: "Waiting on you" only for something asked, always with what it is; a session at its prompt with nothing
// asked is the person's turn, a quiet state that no badge counts.

/** A session that finished its turn and waits at its prompt, with nothing asked: the person's turn, not a wait. */
export const YOUR_TURN = 'Your turn';

/** The line under Waiting on you in the session's info. */
export const WAITING_FOR = 'Waiting for';

/** What a session waits on you for, and where it is answered: `where` null while this phone answers it. */
export interface SessionWait {
    readonly reason: string;
    readonly where: string | null;
}

const placeOf = (machine: string | undefined) =>
    machine === undefined || machine === '' ? 'On the computer' : `On ${machine}`;

/**
 * What a session waits on you for, in one line, and where to answer it, read together from one source so the two
 * never disagree; null when nothing says it asks anything. In order: its newest request the waiting list holds (the
 * ask hook's: this phone answers it); the broker's `ask` on its waiting item, then on the session itself (Claude
 * Code's own prompt, socio-231); then its waiting item's text, as an older broker without `ask` sends it.
 */
export function sessionWait(
    session: { readonly id: string } & Pick<SessionWaitSource, 'state' | 'ask' | 'machine'>,
    waiting: WaitingList | null,
): SessionWait | null {
    const sections = waiting === null ? null : inboxSections(waiting);
    const request = sections?.sessionApprovals
        .filter((item) => item.session === session.id)
        .sort((a, b) => b.at - a.at)[0];
    if (request !== undefined) {
        return { reason: sessionAskText(request), where: null };
    }
    const item = sections?.sessions.find((each) => each.session === session.id);
    for (const source of [item, { name: '', ...session }]) {
        const ask = source === undefined ? null : waitAsk(source);
        if (ask !== null) {
            return {
                reason: ask.text,
                where: ask.where === 'computer' ? placeOf(source?.machine ?? session.machine) : null,
            };
        }
    }
    return item !== undefined && item.text !== '' ? { reason: item.text, where: null } : null;
}

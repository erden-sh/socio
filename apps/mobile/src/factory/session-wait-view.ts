import type { SessionAsk } from '../net/factory/session-ask';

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

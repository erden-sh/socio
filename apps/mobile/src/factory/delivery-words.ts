import type { ReplyOutcome } from '../net/factory/sessions';

// What the app says about a reply into a session (POST /api/session-send, socio-plugins#283). One plain
// sentence per outcome. Only a reply the session's delivery mod took while the session is busy says it
// is queued; every reply that didn't go through says what the person can do from the phone (their reply
// stays in the box), never what to do at the session's own computer. The broker's details are written
// for logs ("held at Socio Factory: needs the owner's approval in that session; …").

/** What a reply that went through says: delivered, queued, waiting in the inbox, or handed over. */
export const REPLY_OUTCOME_TEXT: Record<ReplyOutcome, string> = {
    delivered: 'Delivered to the session.',
    queued: 'Queued: it arrives when the session is free.',
    waiting: "Waiting: it may expire if the session doesn't take it within 10 minutes.",
    'handed-over': 'Handed over. The session reads it when it next looks.',
};

const NOT_DELIVERED = /^not delivered:\s*/i;
const STILL_HERE = 'Your reply is still here if you want to send it again.';

/** The reply's failure as the composer's banner says it; a message that isn't a delivery verdict is kept as it is. */
export function deliveryFailureText(message: string): string {
    if (!NOT_DELIVERED.test(message)) {
        return message;
    }
    const detail = message.replace(NOT_DELIVERED, '').trim();
    // The session's delivery mod turned it away (socio-plugins#283).
    const refused = /^the session's mod refused it:\s*(.*)$/i.exec(detail);
    if (refused) {
        const reason = refused[1]!.replace(/[.\s]*$/, '');
        return `Not delivered: the session turned the message away${reason === '' ? '' : ` (${reason})`}. ${STILL_HERE}`;
    }
    // Claude Code holds a message from another session until someone allows it there (crossSessionInbound).
    const held = /^held at (.+?): needs the owner's approval in that session\b/i.exec(detail);
    if (held) {
        return `Not delivered: ${held[1]} is holding the message for an approval and drops it if nobody allows it. ${STILL_HERE}`;
    }
    const late = /^it did not appear in the session's transcript within (\d+) s$/i.exec(detail);
    if (late) {
        return `Not delivered: the message didn't show up in the session within ${late[1]} seconds. ${STILL_HERE}`;
    }
    if (/^there is no message text to look for$/i.test(detail)) {
        return 'Not delivered: there was no text to send.';
    }
    if (detail === '' || detail === 'undefined') {
        return `Not delivered: the session didn't take the message. ${STILL_HERE}`;
    }
    // A reason this app doesn't know yet: the broker's words, as a sentence.
    return `Not delivered: ${detail.replace(/[.\s]*$/, '')}.`;
}

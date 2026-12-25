// What the app says when the broker could not deliver a reply into a session (POST /api/session-send
// answers `not delivered: <detail>`, sessions.ts deliverToSession). The broker's details are written
// for logs ("held at Socio Factory: needs the owner's approval in that session; …"); the phone says
// the same reason in plain words. Every case stays "not delivered": nothing here says a message is
// queued or will arrive (the broker's busy state is factory-337's to define).

const NOT_DELIVERED = /^not delivered:\s*/i;

/** The reply's failure as the composer's banner says it; a message that isn't a delivery verdict is kept as it is. */
export function deliveryFailureText(message: string): string {
    if (!NOT_DELIVERED.test(message)) {
        return message;
    }
    const detail = message.replace(NOT_DELIVERED, '').trim();
    // Claude Code holds a message from another session until someone allows it there (crossSessionInbound).
    const held = /^held at (.+?): needs the owner's approval in that session\b/i.exec(detail);
    if (held) {
        return `Not delivered: ${held[1]} asks for your OK in its terminal before it takes a message. If nobody allows it before that prompt expires, the message is dropped.`;
    }
    const late = /^it did not appear in the session's transcript within (\d+) s$/i.exec(detail);
    if (late) {
        return `Not delivered: the message didn't show up in the session within ${late[1]} seconds.`;
    }
    if (/^there is no message text to look for$/i.test(detail)) {
        return 'Not delivered: there was no text to send.';
    }
    if (detail === '' || detail === 'undefined') {
        return "Not delivered: the session didn't take the message.";
    }
    // A reason this app doesn't know yet: the broker's words, as a sentence.
    return `Not delivered: ${detail.replace(/[.\s]*$/, '')}.`;
}

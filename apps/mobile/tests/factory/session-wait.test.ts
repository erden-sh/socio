import { describe, expect, it } from 'vitest';

import { answerElsewhereLine, answersOnComputer, askKindWord, waitAsk } from '../../src/factory/session-wait-view';
import { readAsk, readSessions } from '../../src/net/factory/sessions';
import { readWaiting } from '../../src/net/factory/waiting';

// socio-231: an interactive session's question can be answered from the phone only while the ask hook waits; after
// that Claude Code's own prompt is open on the computer, and the app must say so instead of offering an answer.

const computer = {
    kind: 'question',
    text: 'Ship build 6073?',
    header: 'Ship',
    where: 'computer',
    approval: null,
    remote: true,
} as const;

describe('a session’s ask, as the broker sends it', () => {
    it('reads what it can and leaves out what it can’t, never failing the list', () => {
        expect(readAsk(computer)).toEqual(computer);
        expect(readAsk({ ...computer, kind: 'newer' })?.kind).toBe('permission');
        expect(readAsk({ ...computer, where: 'elsewhere' })).toBeNull();
        expect(readAsk({ ...computer, text: ' ' })).toBeNull();
        expect(readAsk('Ship build 6073?')).toBeNull();
        expect(readAsk(undefined)).toBeNull();
        const base = { id: 's', name: 'Socio Factory', label: 'Main', state: 'needs-you', since: 1, text: '' };
        const list = readSessions({
            now: 1,
            sessions: [
                { ...base, ask: computer },
                { ...base, id: 't', ask: 7 },
            ],
        });
        expect(list.sessions.map((each) => each.ask)).toEqual([computer, null]);
        const waiting = readWaiting({
            now: 1,
            items: [
                {
                    type: 'session',
                    session: 's',
                    goal: 'Socio Factory',
                    state: 'needs-you',
                    rev: 1,
                    at: 1,
                    label: 'Main',
                    ask: computer,
                    machine: 'beastie',
                },
            ],
        });
        expect(waiting.sessions[0]).toMatchObject({ ask: computer, machine: 'beastie' });
    });
});

describe('where a waiting session can be answered', () => {
    const session = { name: 'Socio Factory', state: 'needs-you', ask: computer, machine: 'beastie' };

    it('says the computer, the machine and the session, and the Claude app for a Remote Control session', () => {
        expect(answersOnComputer(session)).toBe(true);
        expect(answerElsewhereLine(session)).toBe(
            "Claude Code asks this in Socio Factory on beastie. This app can't answer it: answer it there, or in the Claude app.",
        );
        expect(answerElsewhereLine({ ...session, machine: undefined, ask: { ...computer, remote: false } })).toBe(
            "Claude Code asks this in Socio Factory on the computer it runs on. This app can't answer it: answer it there.",
        );
        expect(askKindWord(computer)).toBe('Question');
        expect(askKindWord({ kind: 'permission' })).toBe('Approval');
    });

    it('is nothing to answer elsewhere while the phone can answer it, or once the session stopped waiting', () => {
        expect(answersOnComputer({ ...session, ask: { ...computer, where: 'phone', approval: 3 } })).toBe(false);
        expect(waitAsk({ ...session, state: 'idle' })).toBeNull();
        expect(waitAsk({ ...session, state: 'working' })).toBeNull();
        expect(waitAsk({ ...session, ask: undefined })).toBeNull();
    });
});

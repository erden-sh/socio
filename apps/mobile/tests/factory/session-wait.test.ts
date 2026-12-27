import { describe, expect, it } from 'vitest';

import { liveSessionInfo } from '../../src/factory/session-info-view';
import {
    answerElsewhereLine,
    answersOnComputer,
    askKindWord,
    sessionWait,
    WAITING_FOR,
    waitAsk,
    YOUR_TURN,
} from '../../src/factory/session-wait-view';
import { sessionRows } from '../../src/factory/sessions-view';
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

describe('Waiting on you only with what it is (socio-230)', () => {
    const base = {
        id: 's-9',
        name: 'Socio Factory',
        label: 'Main',
        account: 'CBN',
        harness: 'claude',
        project: null,
        since: 1,
        text: 'All done.',
        more: false,
        reply: true,
        undelivered: [],
    } as const;

    it('reads an idle session at its prompt as your turn, quiet, never waiting on you', () => {
        const row = sessionRows(null, [{ ...base, state: 'idle' }], null)[0]!;
        expect(row).toMatchObject({ state: YOUR_TURN, tone: 'quiet', group: 'done' });
        expect(sessionWait({ ...base, state: 'idle' }, null)).toBeNull();
    });

    it('says what a waiting session asks on its row, its info and from the waiting list', () => {
        const waitingSession = { ...base, state: 'needs-you' as const, ask: computer };
        const row = sessionRows(null, [waitingSession], null)[0]!;
        expect(row).toMatchObject({ state: 'Waiting on you', preview: 'Ship build 6073?', group: 'attention' });
        const info = liveSessionInfo({ ...waitingSession, machine: 'beastie' }, null, 0, null);
        expect(info.rows.slice(0, 3)).toEqual([
            { label: 'State', value: 'Waiting on you' },
            { label: WAITING_FOR, value: 'Ship build 6073?' },
            { label: 'Answer', value: 'On beastie' },
        ]);
        // A request the ask hook holds is the reason, though the sessions list reads the session working.
        const waiting = readWaiting({
            now: 1,
            items: [
                {
                    type: 'approval',
                    interactive: true,
                    id: 5,
                    goal: 'Socio Factory',
                    session: 's-9',
                    account: 'CBN',
                    label: 'Main',
                    chat: false,
                    text: 'AskUserQuestion {}',
                    more: false,
                    questions: [{ question: 'Which build?', header: 'Build', multi: false, options: [] }],
                    at: 1,
                    waited: 1,
                    notices: 1,
                    escalated: false,
                },
            ],
        });
        expect(sessionWait({ ...base, state: 'working' }, waiting)).toEqual({ reason: 'Which build?', where: null });
        const working = liveSessionInfo({ ...base, state: 'working' }, null, 0, waiting);
        expect(working.rows.slice(0, 2)).toEqual([
            { label: 'State', value: 'Waiting on you' },
            { label: WAITING_FOR, value: 'Which build?' },
        ]);
    });

    const sessionItem = (fields: Record<string, unknown>) =>
        readWaiting({
            now: 1,
            items: [
                {
                    type: 'session',
                    session: 's-9',
                    state: 'needs-you',
                    rev: 1,
                    at: 1,
                    goal: 'Socio Factory',
                    account: 'CBN',
                    label: 'Main',
                    chat: false,
                    text: 'Please choose a build',
                    more: false,
                    ...fields,
                },
            ],
        });

    // Sol r1 on #542: an older broker sends no `ask`, only the waiting item's line.
    it("falls back to the waiting item's line when no broker says what it asks", () => {
        const waiting = sessionItem({});
        const older = { ...base, state: 'needs-you' as const };
        expect(sessionWait(older, waiting)).toEqual({ reason: 'Please choose a build', where: null });
        expect(liveSessionInfo(older, null, 0, waiting).rows.slice(0, 2)).toEqual([
            { label: 'State', value: 'Waiting on you' },
            { label: WAITING_FOR, value: 'Please choose a build' },
        ]);
    });

    // Sol r1 on #542: the reason and where to answer it come from one source, whichever list is newer.
    it('says where to answer from the same source as what it asks', () => {
        // The waiting list has a new request this phone answers; the sessions list still has the old computer prompt.
        const request = readWaiting({
            now: 1,
            items: [
                {
                    type: 'approval',
                    interactive: true,
                    id: 6,
                    goal: 'Socio Factory',
                    session: 's-9',
                    account: 'CBN',
                    label: 'Main',
                    chat: false,
                    text: 'AskUserQuestion {}',
                    more: false,
                    questions: [{ question: 'Which build?', header: 'Build', multi: false, options: [] }],
                    at: 1,
                    waited: 1,
                    notices: 1,
                    escalated: false,
                },
            ],
        });
        const stale = { ...base, state: 'needs-you' as const, ask: computer, machine: 'beastie' };
        expect(sessionWait(stale, request)).toEqual({ reason: 'Which build?', where: null });
        expect(liveSessionInfo(stale, null, 0, request).rows.map((row) => row.label)).not.toContain('Answer');
        // The waiting list has the computer prompt first; the sessions list still reads the session working.
        const prompt = sessionItem({ ask: computer, machine: 'beastie' });
        expect(sessionWait({ ...base, state: 'working' }, prompt)).toEqual({
            reason: 'Ship build 6073?',
            where: 'On beastie',
        });
        expect(liveSessionInfo({ ...base, state: 'working' }, null, 0, prompt).rows.slice(0, 3)).toEqual([
            { label: 'State', value: 'Waiting on you' },
            { label: WAITING_FOR, value: 'Ship build 6073?' },
            { label: 'Answer', value: 'On beastie' },
        ]);
    });
});

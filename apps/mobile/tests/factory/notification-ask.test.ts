import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { fixtureAnswers } from '../../src/factory/dev/fixture-broker';
import {
    askSettled,
    createAskTrigger,
    endedTasks,
    FACTORY_ASK_COPY,
    waitsOnYou,
} from '../../src/factory/notification-ask-view';
import { readWaiting, type WaitingList } from '../../src/net/factory/waiting';
import { readWork } from '../../src/net/factory/work';
import type { AskDecision } from '../../src/push/permission-ask';

// The Factory app's notification ask: it asks when something the person can act on waits on them,
// in words about that, and tries again after a skip that can change.

const answers = fixtureAnswers(Date.UTC(2026, 11, 11, 9, 41));
const list = readWaiting(answers.waiting);
const ended = endedTasks(readWork(answers.work));
const none: WaitingList = { ...list, items: [], sessions: [], sessionApprovals: [], signins: [], unreadable: 0 };
const running = (item: { task: string }) => !ended.has(item.task);

describe('what makes the Factory app ask', () => {
    const question = list.items.filter((item) => item.type === 'question' && running(item));
    const approval = list.items.filter((item) => item.type === 'approval' && running(item));
    const results = list.items.filter((item) => item.type === 'result');
    const leftover = list.items.filter((item) => item.type !== 'result' && !running(item));
    const needing = list.sessions.filter((session) => session.state === 'needs-you');
    const otherSessions = list.sessions.filter((session) => session.state !== 'needs-you');
    const sessionRequest = list.sessionApprovals.length
        ? list.sessionApprovals
        : // The fixture has no session request: one as the broker sends it.
          readWaiting({
              now: list.now,
              items: [
                  {
                      type: 'approval',
                      interactive: true,
                      id: 'sa-1',
                      session: 's-1',
                      at: list.now - 60_000,
                      tool: 'Bash',
                      summary: 'Run the tests',
                  },
              ],
          }).sessionApprovals;

    it('has a case of each kind to test with', () => {
        for (const cases of [question, approval, results, leftover, needing, otherSessions, sessionRequest]) {
            expect(cases.length).toBeGreaterThan(0);
        }
        expect(ended.size).toBeGreaterThan(0);
    });

    it('asks for a running task’s question, its approval, a session’s request, or a session needing the person', () => {
        expect(waitsOnYou({ ...none, items: question.slice(0, 1) }, ended)).toBe(true);
        expect(waitsOnYou({ ...none, items: approval.slice(0, 1) }, ended)).toBe(true);
        expect(waitsOnYou({ ...none, sessionApprovals: sessionRequest.slice(0, 1) }, ended)).toBe(true);
        expect(waitsOnYou({ ...none, sessions: needing.slice(0, 1) }, ended)).toBe(true);
    });

    it('never for finished work, an ended task’s leftover asks, other sessions or nothing', () => {
        expect(waitsOnYou(none, ended)).toBe(false);
        expect(waitsOnYou({ ...none, items: results }, ended)).toBe(false);
        expect(waitsOnYou({ ...none, items: leftover }, ended)).toBe(false);
        expect(waitsOnYou({ ...none, sessions: otherSessions }, ended)).toBe(false);
        // The same leftover asks count while their task runs.
        expect(waitsOnYou({ ...none, items: leftover }, new Set())).toBe(true);
    });
});

describe('the ask’s trigger', () => {
    const skip = (reason: Extract<AskDecision, { kind: 'skip' }>['reason']): AskDecision => ({ kind: 'skip', reason });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('settles once it asked or the answer can’t change this run, and tries again otherwise', () => {
        expect(askSettled({ kind: 'ask' })).toBe(true);
        for (const reason of ['granted', 'denied', 'not-now', 'build', 'first-launch'] as const) {
            expect(askSettled(skip(reason))).toBe(true);
        }
        for (const reason of ['background', 'unknown', 'showing'] as const) {
            expect(askSettled(skip(reason))).toBe(false);
        }
    });

    it('asks again after a background skip once the app is back, one request at a time, until it asked', async () => {
        const decisions: AskDecision[] = [skip('background'), skip('unknown'), { kind: 'ask' }];
        const ask = vi.fn(async () => decisions.shift()!);
        const trigger = createAskTrigger(ask);
        trigger.poke(false);
        expect(ask).not.toHaveBeenCalled();
        // Something waits while the app is in the background.
        trigger.poke(true);
        trigger.poke(true);
        expect(ask).toHaveBeenCalledTimes(1);
        await settle();
        expect(trigger.settled).toBe(false);
        // Back in the foreground, before the permission is read; then read.
        trigger.poke(true);
        await settle();
        trigger.poke(true);
        await settle();
        expect(ask).toHaveBeenCalledTimes(3);
        expect(trigger.settled).toBe(true);
        trigger.poke(true);
        await settle();
        expect(ask).toHaveBeenCalledTimes(3);
    });

    it('stays ready after a failed request', async () => {
        const ask = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce({ kind: 'ask' });
        const trigger = createAskTrigger(ask);
        trigger.poke(true);
        await settle();
        trigger.poke(true);
        await settle();
        expect(ask).toHaveBeenCalledTimes(2);
        expect(trigger.settled).toBe(true);
    });
});

describe('the Factory app’s ask', () => {
    it('says what the person gets, in plain words, and is the sheet the Factory app shows', () => {
        expect(FACTORY_ASK_COPY.title).toBe('Turn on notifications');
        // One plain line of why (lead, 2026-12-26).
        expect(FACTORY_ASK_COPY.body).toBe('Get a notification when a session needs you.');
        for (const line of Object.values(FACTORY_ASK_COPY)) {
            expect(line).not.toMatch(/@|\bDots?\b|Socio|push|relay|token/i);
        }
        const app = readFileSync(join(__dirname, '../../src/factory/app.tsx'), 'utf8');
        expect(app).toContain('screen: FactoryNotificationAskSheet');
        expect(app.match(/layout: NotificationAskLayout/g)).toHaveLength(2);
        // It pokes the trigger on the app's return to the foreground and on the permission's changes.
        const ask = readFileSync(join(__dirname, '../../src/factory/notification-ask.tsx'), 'utf8');
        expect(ask).toContain('appState.subscribe');
        expect(ask).toMatch(/foreground, askState\.availability, askState\.permission/);
        // It asks right after sign-in (this layout shows only once signed in), with the waiting trigger as a fallback.
        expect(ask).toContain("askForNotifications('factory-signin')");
        expect(ask).toContain("askForNotifications('factory-waiting')");
        expect(ask).toContain('signedIn.poke(true)');
    });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fixtureAnswers } from '../../src/factory/dev/fixture-broker';
import { FACTORY_ASK_COPY, waitsOnYou } from '../../src/factory/notification-ask-view';
import { readWaiting } from '../../src/net/factory/waiting';

// The Factory app's notification ask: it asks when something waits on the person, in words about that.

const list = readWaiting(fixtureAnswers(Date.UTC(2026, 11, 11, 9, 41)).waiting);
const none = { items: [], sessions: [], sessionApprovals: [] };

describe('the Factory app’s notification ask', () => {
    it('asks when an approval, a question or a session waits on the person, not for finished work alone', () => {
        expect(waitsOnYou(list)).toBe(true);
        expect(waitsOnYou(none)).toBe(false);
        const results = list.items.filter((item) => item.type === 'result');
        expect(results.length).toBeGreaterThan(0);
        expect(waitsOnYou({ ...none, items: results })).toBe(false);
        const asks = list.items.filter((item) => item.type !== 'result');
        expect(waitsOnYou({ ...none, items: asks.slice(0, 1) })).toBe(true);
        const needing = list.sessions.filter((session) => session.state === 'needs-you');
        if (needing.length > 0) {
            expect(waitsOnYou({ ...none, sessions: needing })).toBe(true);
        }
        const other = list.sessions.filter((session) => session.state !== 'needs-you');
        expect(waitsOnYou({ ...none, sessions: other })).toBe(false);
    });

    it('says what the person gets, in plain words, and is the sheet the Factory app shows', () => {
        expect(FACTORY_ASK_COPY.title).toBe('Know when an agent needs you');
        for (const line of Object.values(FACTORY_ASK_COPY)) {
            expect(line).not.toMatch(/@|\bDots?\b|Socio|push|relay|token/i);
        }
        const app = readFileSync(join(__dirname, '../../src/factory/app.tsx'), 'utf8');
        expect(app).toContain('screen: FactoryNotificationAskSheet');
        expect(app.match(/layout: NotificationAskLayout/g)).toHaveLength(2);
    });
});

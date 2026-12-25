import { describe, expect, it } from 'vitest';

import { fixtureAnswers } from '../../src/factory/dev/fixture-broker';
import { readChat } from '../../src/net/factory/chat';
import { readApprovalDetail, readWaiting } from '../../src/net/factory/waiting';

import {
    BROKER_APPROVAL_DETAILS,
    BROKER_CHAT_APPROVAL,
    BROKER_CHAT_QUESTION,
    BROKER_WAITING_ITEMS,
    UNREAD_KINDS,
    waitingVariant,
} from './broker-shapes';

// The fixture broker and the parsers against what the broker really sends (broker-shapes.ts). Until
// 2026-12-24 the fixtures still sent `expires_in` on approvals, six days after the broker dropped it, so
// every test and screenshot passed while the app read no approval from a real broker (factory-313).

type Json = Readonly<Record<string, unknown>>;
const keys = (value: object) => Object.keys(value).sort();
const NOW = Date.UTC(2026, 11, 24, 9, 41);

describe("the broker's answers", () => {
    it('are read whole: every kind the app knows, none of them left out as unreadable', () => {
        const all = Object.values(BROKER_WAITING_ITEMS);
        const read = readWaiting({ items: all, now: 1 }, 1);
        expect(read.unreadable).toBe(UNREAD_KINDS.length);
        // A task's offered answers (factory-136).
        expect(read.items.find((item) => item.type === 'question')).toMatchObject({
            choices: [{ label: 'Main', text: 'Build from main.' }],
        });
        expect(read.items.length + read.sessions.length + read.sessionApprovals.length + read.signins.length).toBe(
            all.length - UNREAD_KINDS.length,
        );
        expect(
            readChat({
                task: 't-1',
                state: 'running',
                goal: 'x',
                items: [],
                approvals: [BROKER_CHAT_APPROVAL],
                questions: [BROKER_CHAT_QUESTION],
                last: 0,
                more: false,
            }).approvals,
        ).toHaveLength(1);
        expect(
            readChat({
                task: 't-1',
                state: 'running',
                goal: 'x',
                items: [],
                approvals: [],
                questions: [BROKER_CHAT_QUESTION],
                last: 0,
                more: false,
            }).questions[0]?.choices,
        ).toEqual(BROKER_CHAT_QUESTION.choices);
        // An account's sign-in (factory-316): its page, and when it runs out, counted from when the list arrived.
        expect(read.signins).toEqual([
            {
                type: 'signin',
                id: 'signin:Work',
                account: 'Work',
                goal: 'Sign in to Claude for this account',
                text: 'Open the sign-in page, sign in, and paste the code it shows here.',
                url: 'https://claude.example/login',
                at: 1,
                expiresAt: 1 + 600_000,
            },
        ]);
        for (const detail of Object.values(BROKER_APPROVAL_DETAILS)) {
            expect(readApprovalDetail(detail).id).toBe(detail.id);
        }
    });
});

describe("the fixture broker's answers", () => {
    const answers = fixtureAnswers(NOW);
    const items = answers.waiting.items as readonly Json[];
    const shapes = BROKER_WAITING_ITEMS as Readonly<Record<string, Json>>;

    it("carry exactly the broker's fields on every waiting item, no more and no fewer", () => {
        for (const item of items) {
            const variant = waitingVariant(item);
            expect(shapes[variant], `a fixture item of a kind the broker doesn't send: ${variant}`).toBeDefined();
            expect(keys(item), variant).toEqual(keys(shapes[variant]!));
        }
    });

    it('show every kind and variant the app reads, so a screenshot covers what a broker sends', () => {
        const shown = new Set(items.map(waitingVariant));
        const read = Object.keys(BROKER_WAITING_ITEMS).filter(
            (variant) => !UNREAD_KINDS.includes(variant as keyof typeof BROKER_WAITING_ITEMS),
        );
        expect([...shown].sort()).toEqual(read.sort());
    });

    it("carry the broker's fields on chat approvals and approval details", () => {
        for (const chat of Object.values(answers.chats) as {
            approvals: readonly Json[];
            questions: readonly Json[];
        }[]) {
            for (const approval of chat.approvals) {
                expect(keys(approval)).toEqual(keys(BROKER_CHAT_APPROVAL));
            }
            for (const question of chat.questions) {
                expect(keys(question)).toEqual(keys(BROKER_CHAT_QUESTION));
            }
        }
        for (const detail of Object.values(answers.approvals) as Json[]) {
            const shape = detail.task === null ? BROKER_APPROVAL_DETAILS.session : BROKER_APPROVAL_DETAILS.task;
            expect(keys(detail)).toEqual(keys(shape));
        }
    });
});

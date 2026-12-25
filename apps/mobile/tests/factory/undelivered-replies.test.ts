import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createFixtureBroker, fixtureAnswers, LOSES_REPLIES } from '../../src/factory/dev/fixture-broker';
import {
    dismissUndelivered,
    forgetReplies,
    KEEP_MS,
    keptCounts,
    MATCH_MS,
    rememberReply,
    replyMemory,
    undeliveredRows,
} from '../../src/factory/reply-memory';
import { readSessions, replyToSession } from '../../src/net/factory/sessions';

// The phone's replies that ended not delivered (socio-plugins#283): the broker lists each by time and
// state only, so the words come from what this phone sent, matched by time.

const BROKER = Date.UTC(2026, 11, 25, 9, 0);
/** This phone's clock runs 30 s ahead of the broker's. */
const LOCAL = BROKER + 30_000;
const MIN = 60_000;
const rows = (entries: readonly { at: number; state: string }[], localNow = LOCAL) =>
    undeliveredRows('s-1', entries, { brokerNow: BROKER, readAt: LOCAL }, localNow, replyMemory.version());

beforeEach(() => forgetReplies());

describe("the sessions list's undelivered replies", () => {
    const base = fixtureAnswers(BROKER).sessions;
    const withEntries = (undelivered: unknown) => ({
        ...base,
        sessions: [{ ...base.sessions[0], undelivered }, ...base.sessions.slice(1)],
    });

    it('reads time and state, and none when the broker sends no list', () => {
        const list = readSessions(withEntries([{ at: BROKER - MIN, state: 'expired' }]));
        expect(list.sessions[0]?.undelivered).toEqual([{ at: BROKER - MIN, state: 'expired' }]);
        expect(list.sessions[1]?.undelivered).toEqual([]);
    });

    it('skips an entry it cannot read rather than failing the session', () => {
        const list = readSessions(
            withEntries([
                { at: 'soon', state: 'expired' },
                { at: BROKER, state: 3 },
                null,
                { at: BROKER, state: 'held' },
            ]),
        );
        expect(list.sessions[0]?.undelivered).toEqual([{ at: BROKER, state: 'held' }]);
        expect(readSessions(withEntries('lost')).sessions[0]?.undelivered).toEqual([]);
    });
});

describe('an undelivered reply, matched to what this phone sent', () => {
    it("shows the words this phone sent nearest the broker's time, with when and why", () => {
        rememberReply('s-1', 'Merge it.', 0, LOCAL - 5 * MIN);
        rememberReply('s-1', 'Wait for main.', 0, LOCAL - 2 * MIN);
        expect(rows([{ at: BROKER - 5 * MIN + 2000, state: 'expired' }])).toEqual([
            {
                key: `s-1|${BROKER - 5 * MIN + 2000}`,
                title: 'Not delivered · 4 min ago',
                reason: 'It expired before the session took it.',
                text: 'Merge it.',
                pictures: null,
            },
        ]);
    });

    it('says why for each state the broker sends, and plainly for one it does not know', () => {
        rememberReply('s-1', 'a', 0, LOCAL);
        const reasons = ['refused', 'held', 'unconfirmed', 'error', 'lost-in-space'].map(
            (state) => rows([{ at: BROKER, state }])[0]?.reason,
        );
        expect(reasons).toEqual([
            'The session turned it away.',
            'The session held it for an approval.',
            'It never showed up in the session.',
            "The send didn't go through.",
            "The session didn't take it.",
        ]);
    });

    it('matches each sent reply once, newest entry first', () => {
        rememberReply('s-1', 'first', 0, LOCAL - 3 * MIN);
        rememberReply('s-1', 'second', 0, LOCAL - 2 * MIN);
        const shown = rows([
            { at: BROKER - 3 * MIN, state: 'expired' },
            { at: BROKER - 2 * MIN - 10_000, state: 'refused' },
        ]);
        expect(shown.map((row) => row.text)).toEqual(['second', 'first']);
    });

    it('has no words for a reply this phone did not send, or sent too far from its time', () => {
        rememberReply('s-1', 'Merge it.', 0, LOCAL - 10 * MIN);
        rememberReply('s-2', 'Elsewhere.', 0, LOCAL);
        const [row] = rows([{ at: BROKER - 10 * MIN + MATCH_MS + 1000, state: 'expired' }]);
        expect(row?.text).toBe(null);
    });

    it('forgets replies older than an hour', () => {
        rememberReply('s-1', 'Old.', 0, LOCAL - KEEP_MS - MIN);
        expect(rows([{ at: BROKER - KEEP_MS - MIN, state: 'expired' }])[0]?.text).toBe(null);
    });

    it("says how many pictures went with it, which Send again doesn't bring back", () => {
        rememberReply('s-1', 'See this.', 2, LOCAL);
        rememberReply('s-1', '', 1, LOCAL - 3 * MIN);
        const shown = rows([
            { at: BROKER, state: 'expired' },
            { at: BROKER - 3 * MIN, state: 'expired' },
        ]);
        expect(shown.map((row) => [row.text, row.pictures])).toEqual([
            ['See this.', "With 2 pictures, which Send again doesn't put back."],
            ['', "With 1 picture, which Send again doesn't put back."],
        ]);
    });

    it('drops a reply once Send again put it back in the box', () => {
        rememberReply('s-1', 'Merge it.', 0, LOCAL);
        const before = replyMemory.version();
        dismissUndelivered(`s-1|${BROKER}`, LOCAL);
        expect(replyMemory.version()).toBeGreaterThan(before);
        expect(rows([{ at: BROKER, state: 'expired' }])).toEqual([]);
    });

    it("keeps each card's words when another card is dismissed (Sol r1 on #503)", () => {
        rememberReply('s-1', 'first', 0, LOCAL - MIN);
        rememberReply('s-1', 'second', 0, LOCAL);
        const entries = [
            { at: BROKER - 15_000, state: 'expired' },
            { at: BROKER, state: 'expired' },
        ];
        expect(rows(entries).map((row) => row.text)).toEqual(['second', 'first']);
        dismissUndelivered(`s-1|${BROKER}`, LOCAL);
        expect(rows(entries).map((row) => row.text)).toEqual(['first']);
    });

    it('lines the clocks up by when the list arrived, not by now', () => {
        // A list read 5 minutes ago, shown now: the reply still matches, and its age counts from now.
        rememberReply('s-1', 'Merge it.', 0, LOCAL - MIN);
        const [row] = rows([{ at: BROKER - MIN, state: 'expired' }], LOCAL + 5 * MIN);
        expect(row?.text).toBe('Merge it.');
        expect(row?.title).toBe('Not delivered · 6 min ago');
    });

    it("forgets every session's old replies and dismissals without another send to it", () => {
        rememberReply('s-2', 'Abandoned.', 0, LOCAL - KEEP_MS);
        dismissUndelivered('s-2|1', LOCAL - KEEP_MS);
        expect(keptCounts()).toEqual({ replies: 1, dismissed: 1 });
        rememberReply('s-1', 'Later.', 0, LOCAL);
        expect(keptCounts()).toEqual({ replies: 1, dismissed: 0 });
        dismissUndelivered('s-1|2', LOCAL + KEEP_MS);
        expect(keptCounts()).toEqual({ replies: 0, dismissed: 1 });
    });

    it('forgets them an hour on while nothing else happens (Sol r2 on #503)', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(LOCAL);
            rememberReply('s-2', 'Abandoned.', 0, LOCAL);
            vi.setSystemTime(LOCAL + 10 * MIN);
            dismissUndelivered('s-2|1', LOCAL + 10 * MIN);
            const before = replyMemory.version();
            // The reply turns an hour old 50 minutes on, the dismissal 10 minutes after it.
            vi.advanceTimersByTime(KEEP_MS - 10 * MIN - 1);
            expect(keptCounts()).toEqual({ replies: 1, dismissed: 1 });
            vi.advanceTimersByTime(1);
            expect(keptCounts()).toEqual({ replies: 0, dismissed: 1 });
            expect(replyMemory.version()).toBeGreaterThan(before);
            vi.advanceTimersByTime(10 * MIN);
            expect(keptCounts()).toEqual({ replies: 0, dismissed: 0 });
        } finally {
            forgetReplies();
            vi.useRealTimers();
        }
    });
});

describe("the fixture broker's lost replies", () => {
    it('lists words sent to its losing session as expired, and keeps other sends delivered', async () => {
        const broker = createFixtureBroker(() => BROKER);
        await expect(replyToSession(broker, { id: LOSES_REPLIES }, 'Index it.')).resolves.toBe('waiting');
        await expect(replyToSession(broker, { id: 's-1' }, 'Merge it.')).resolves.toBe('handed-over');
        const list = readSessions(await (await broker.fetch('https://factory.example/api/sessions', {})).json());
        expect(list.sessions.find((entry) => entry.id === LOSES_REPLIES)?.undelivered).toEqual([
            { at: BROKER, state: 'expired' },
        ]);
        expect(list.sessions.find((entry) => entry.id === 's-1')?.undelivered).toEqual([]);
    });

    it('lists them for an hour, as the broker does', async () => {
        const clock = { now: BROKER };
        const broker = createFixtureBroker(() => clock.now);
        await replyToSession(broker, { id: LOSES_REPLIES }, 'Index it.');
        clock.now = BROKER + 2 * 3_600_000;
        const list = readSessions(await (await broker.fetch('https://factory.example/api/sessions', {})).json());
        expect(list.sessions.find((entry) => entry.id === LOSES_REPLIES)?.undelivered).toEqual([]);
    });
});

import { describe, expect, it } from 'vitest';

import { inboxSections, needsYouCards } from '../../src/factory/inbox-view';
import { sessionRows, WAITING_ON_YOU } from '../../src/factory/sessions-view';
import {
    FILTER_ON_SYMBOL,
    filterButtonLabel,
    filterHeading,
    filterOn,
    SESSIONS_SHOW,
    type SessionsShow,
    showRows,
} from '../../src/factory/tab-bar-view';
import { readSessions } from '../../src/net/factory/sessions';
import { readWaiting } from '../../src/net/factory/waiting';
import { readWork } from '../../src/net/factory/work';

// socio-222: on the owner's real data, choosing a Sessions filter "nothing visibly changed". These lists have the
// live broker's shapes (socio-plugins factory/broker/src/broker.ts work(), sessionsView(), waiting(), as the plugin
// passes them on): most rows are finished tasks and idle interactive sessions, and a session whose permission request
// the broker holds (the factory-agent ask hook) reads `working` in the sessions list, because Claude Code is busy
// while the hook waits. Only the waiting list says it waits on you.

const NOW = Date.UTC(2026, 11, 27, 20);
const MIN = 60_000;

/** A task as broker.ts work() sends it. */
function task(id: string, state: string, extra: Record<string, unknown> = {}) {
    return {
        id,
        parent: null,
        item: `socio-${id.slice(2)}`,
        harness: 'claude',
        state,
        kind: 'medium',
        goal: `Backlog item ${id}: read .task/BRIEF.md in this folder`,
        label: 'Socio',
        account: 'Claude main',
        wait_reason: null,
        session_state: state === 'running' ? 'running' : state === 'parked' ? 'parked' : 'done',
        park_reason: null,
        turns: 12,
        pct_5h: 10,
        pct_7d: 2,
        updated: NOW - Number(id.slice(2)) * MIN,
        open: ['queued', 'running', 'parked'].includes(state),
        chat: true,
        ...extra,
    };
}

/** A session as the plugin passes broker.ts sessionsView() on: no text in the push, `more` set. */
function session(id: string, name: string, state: string, ago: number) {
    return {
        id,
        name,
        label: 'Socio',
        account: 'Claude main',
        harness: 'claude',
        project: { id: `p${id}`, name: 'socio', letter: 'S' },
        state,
        since: NOW - ago * MIN,
        text: '',
        more: true,
        reply: true,
    };
}

const work = readWork({
    tasks: [
        task('t-301', 'running'),
        task('t-302', 'parked', { park_reason: 'five_hour' }),
        task('t-303', 'queued', { wait_reason: 'no account has room' }),
        ...Array.from({ length: 17 }, (_, index) => task(`t-${200 + index}`, 'done')),
        task('t-220', 'failed'),
        task('t-221', 'canceled'),
    ],
    profiles: [{ label: 'Socio', cwds: ['/work/socio'] }],
    kinds: ['small', 'medium', 'long'],
    now: NOW,
});

const sessions = readSessions({
    now: NOW,
    sessions: [
        // Its push to main waits for you in the broker: the list says working.
        session('a1', 'Socio Main', 'working', 3),
        session('a2', 'Socio Mobile', 'working', 1),
        session('a3', 'Craft Anything', 'working', 2),
        // Claude Code's own dialog, seen by the Notification hook.
        session('a4', 'Socio Cloud', 'needs-you', 6),
        ...['Socio Factory', 'Socio I18N', 'Data Views', 'Session Review', 'Erden Main', 'FNF Platform'].map(
            (name, index) => session(`b${index}`, name, 'idle', 20 + index * 15),
        ),
    ],
});

const waiting = readWaiting(
    {
        now: NOW,
        items: [
            {
                type: 'approval',
                interactive: true,
                id: 7,
                goal: 'Socio Main',
                session: 'a1',
                account: 'Claude main',
                label: 'Socio',
                chat: false,
                text: 'Bash {"command":"git push origin main","description":"Push 2 commits to main"}',
                more: false,
                at: NOW - 3 * MIN,
                waited: 180,
                notices: 1,
                escalated: false,
            },
            {
                type: 'session',
                session: 'a4',
                state: 'needs-you',
                rev: NOW - 6 * MIN,
                at: NOW - 6 * MIN,
                goal: 'Socio Cloud',
                account: 'Claude main',
                label: 'Socio',
                chat: false,
                text: 'Deploy the issuer to production now?',
                more: false,
            },
            // Idle past http.idle_minutes: in the waiting list, but asking nothing (not in Needs you).
            {
                type: 'session',
                session: 'b0',
                state: 'idle',
                rev: NOW - 20 * MIN,
                at: NOW - 20 * MIN,
                goal: 'Socio Factory',
                account: 'Claude main',
                label: 'Socio',
                chat: false,
                text: 'Done. The PR is open.',
                more: false,
            },
            // A finished task's result.
            {
                type: 'result',
                task: 't-200',
                state: 'done',
                rev: 1,
                goal: 'Backlog item t-200',
                account: 'Claude main',
                label: 'Socio',
                chat: true,
                text: 'Opened the PR; the gate passed.',
                more: false,
                at: NOW - 200 * MIN,
            },
        ],
    },
    0,
);

const rows = sessionRows(work.tasks, sessions.sessions, waiting);
const shown = (show: SessionsShow) => showRows(rows, show).map((row) => row.key);

describe('the Sessions filter on real-shaped data (socio-222)', () => {
    it("says a session waits on you while the broker holds its request, though the list says it's working", () => {
        const main = rows.find((row) => row.key === 'session:a1');
        expect(main?.state).toBe(WAITING_ON_YOU);
        expect(main?.preview).toBe('Push 2 commits to main');
        expect(shown('attention')).toContain('session:a1');
        expect(shown('working')).not.toContain('session:a1');
        // Needs you first, as the Inbox: both sessions that wait lead the list.
        expect(rows.slice(0, 2).map((row) => row.key)).toEqual(['session:a1', 'session:a4']);
    });

    it("counts in Waiting on you exactly the Inbox's Needs you", () => {
        const inbox = needsYouCards(inboxSections(waiting)).map((card) =>
            card.type === 'session' || (card.type === 'approval' && card.interactive)
                ? `session:${card.session}`
                : card.type === 'signin'
                  ? `signin:${card.account}`
                  : `task:${card.task}`,
        );
        expect(new Set(shown('attention'))).toEqual(new Set(inbox));
    });

    it('keeps an idle session listed in the waiting list (it asks nothing) under Idle or done', () => {
        expect(shown('done')).toContain('session:b0');
        expect(shown('attention')).not.toContain('session:b0');
    });

    it('narrows the list with every choice, and every row is under one choice', () => {
        const everything = shown('all');
        expect(everything).toHaveLength(work.tasks.length + sessions.sessions.length);
        const counts = Object.fromEntries(
            SESSIONS_SHOW.filter((choice) => choice.value !== 'all').map((choice) => [
                choice.value,
                shown(choice.value).length,
            ]),
        );
        expect(counts).toEqual({ attention: 2, working: 3, held: 2, failed: 1, done: 6 + 18 });
        for (const count of Object.values(counts)) {
            expect(count).toBeGreaterThan(0);
            expect(count).toBeLessThan(everything.length);
        }
        const union = SESSIONS_SHOW.flatMap((choice) => (choice.value === 'all' ? [] : shown(choice.value)));
        expect(new Set(union)).toEqual(new Set(everything));
        expect(union).toHaveLength(everything.length);
    });

    it('changes what the first screen shows for each choice (the rows at the top differ)', () => {
        const top = (show: SessionsShow) => shown(show).slice(0, 4).join(',');
        const tops = new Set(SESSIONS_SHOW.map((choice) => top(choice.value)));
        expect(tops.size).toBe(SESSIONS_SHOW.length);
    });
});

describe('a filter says it is on (socio-222)', () => {
    const filter = (value: SessionsShow) => ({ label: 'Show', choices: SESSIONS_SHOW, value });

    it('names the choice and its count above the list, and nothing under Everything', () => {
        expect(filterHeading(filter('attention'), shown('attention').length)).toBe('Waiting on you · 2');
        expect(filterHeading(filter('done'), 0)).toBe('Idle or done · 0');
        expect(filterHeading(filter('all'), rows.length)).toBeNull();
    });

    it('marks the bar button and says the choice to a screen reader', () => {
        expect(filterOn(filter('all'))).toBeNull();
        expect(filterOn(filter('working'))?.label).toBe('Working');
        expect(filterButtonLabel(filter('all'))).toBe('Show');
        expect(filterButtonLabel(filter('working'))).toBe('Show: Working');
        expect(FILTER_ON_SYMBOL).toBe('line.3.horizontal.decrease.circle.fill');
    });
});

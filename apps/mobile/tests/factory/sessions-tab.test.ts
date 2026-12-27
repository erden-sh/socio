import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fixtureAnswers } from '../../src/factory/dev/fixture-broker';
import { inboxSections } from '../../src/factory/inbox-view';
import { taskRequest } from '../../src/factory/request-view';
import {
    attentionNote,
    chatSubtitle,
    newSessionLeave,
    rowLabel,
    rowTime,
    sessionRows,
    taskEnded,
    WAITING_ON_YOU,
} from '../../src/factory/sessions-view';
import { showsRawId } from '../../src/net/factory/names';
import { type FactorySession, readSessions, replyOutcome, replyToSession } from '../../src/net/factory/sessions';
import { type BrokerConnection, readWaiting } from '../../src/net/factory/waiting';
import { readWork, type WorkTask } from '../../src/net/factory/work';

// The Sessions tab (board S1) and the chat's bar (S2), from the fixture broker's lists.

const NOW = Date.UTC(2026, 11, 11, 12);
const answers = fixtureAnswers(NOW);
const work = readWork(answers.work);
const sessions = readSessions(answers.sessions);
const waiting = readWaiting(answers.waiting);
const rows = sessionRows(work.tasks, sessions.sessions, waiting);
const byKey = (key: string) => rows.find((row) => row.key === key);

describe('the Sessions list (S1)', () => {
    it('puts what needs you first, then what works or is parked, then the rest, each newest first', () => {
        expect(rows.map((row) => row.rank)).toEqual([...rows.map((row) => row.rank)].sort());
        for (const rank of [0, 1, 2]) {
            const times = rows.filter((row) => row.rank === rank).map((row) => row.at ?? -Infinity);
            expect(times, `rank ${rank}`).toEqual([...times].sort((a, b) => b - a));
        }
        expect(rows.map((row) => `${row.rank} ${row.title}`)).toEqual([
            '0 Ship the sign-in screen',
            '0 factory-app',
            // Waiting on Claude Code's own prompt on the computer (socio-231).
            '0 release-notes',
            '0 Move images to arm64',
            '0 Retire the old registry',
            '0 registry-cleanup',
            // Its form waits in the Inbox: waiting on you, though the list read it idle (socio-222).
            '0 docs-search',
            '1 gates-arm64',
            '1 Draft the release notes',
            '2 Sign-in screen',
            '2 Approval cards',
            '2 Session list rows',
        ]);
    });

    it('agrees with the Inbox: a task with a question or approval waiting is waiting on you, with its words', () => {
        const ended = new Set(work.tasks.filter((task) => taskEnded(task.state)).map((task) => task.id));
        const needsYou = inboxSections(waiting, ended).needsYou;
        expect(needsYou.length).toBeGreaterThan(0);
        for (const item of needsYou) {
            const row = byKey(`task:${item.task}`);
            expect(row?.rank, item.task).toBe(0);
            expect(row?.state).toBe(WAITING_ON_YOU);
        }
        // Only those: a task nobody waits on is never waiting on you.
        const asked = new Set(needsYou.map((item) => `task:${item.task}`));
        for (const row of rows.filter((candidate) => candidate.key.startsWith('task:') && candidate.rank === 0)) {
            expect(asked.has(row.key), row.key).toBe(true);
        }
        expect(byKey('task:t-ada-1')?.preview).toBe(
            'Build from the stack, or wait for main? Main is 2 commits behind and CI is red on ios-build.',
        );
    });

    it("says a task's approval in words, as the Inbox card does, never the tool's JSON (5832 feedback)", () => {
        const approval = waiting.items.find((item) => item.type === 'approval' && item.task === 't-bob-2')!;
        expect(approval.text).toMatch(/^Bash \{/);
        const preview = byKey('task:t-bob-2')?.preview ?? '';
        expect(preview).not.toMatch(/[{}"]/);
        expect(preview).toBe(taskRequest(approval.text, null).title);
        for (const row of rows) {
            expect(row.preview ?? '', row.key).not.toMatch(/^[A-Za-z]+ \{"/);
        }
    });

    it("shows a finished task's result under it (S1: Done, then what it said)", () => {
        expect(byKey('task:t-ada-4')).toMatchObject({ state: 'Done', preview: 'PR #227 merged into main.' });
        // A finished task with no result in the waiting list shows none.
        const quiet: WorkTask = { ...work.tasks.find((task) => task.id === 't-ada-4')!, id: 't-quiet' };
        expect(sessionRows([quiet], null, waiting)[0]?.preview).toBe(null);
    });

    it("counts a session as waiting only when the broker says needs-you, on the live broker's shape", () => {
        // broker.ts sessionsView: { id, name, label, account, state, since, text, more, reply }, state from stateOf.
        const live = readSessions({
            now: NOW,
            sessions: (['needs-you', 'working', 'idle', 'unknown', 'shell'] as const).map((state, index) => ({
                id: `s-live-${index}`,
                name: `live-${state}`,
                label: 'Ada · Web',
                account: 'Claude main',
                state,
                since: NOW - index * 60_000,
                text: `Last message ${index}`,
                more: false,
                reply: true,
            })),
        });
        const states = sessionRows(null, live.sessions, null).map((row) => [
            row.title,
            row.state,
            row.tone,
            row.preview,
        ]);
        expect(states).toEqual([
            ['live-needs-you', WAITING_ON_YOU, 'waiting', 'Last message 0'],
            ['live-working', 'Working', 'working', 'Last message 1'],
            // At its prompt with nothing asked: the person's turn, quiet (socio-230).
            ['live-idle', 'Your turn', 'quiet', 'Last message 2'],
            ['live-unknown', 'State unknown', 'quiet', 'Last message 3'],
            // A state this app doesn't know yet is never waiting.
            ['live-shell', 'State unknown', 'quiet', 'Last message 4'],
        ]);
    });

    it('never says a task that has ended waits on you, whatever it left open', () => {
        expect(waiting.items.some((item) => item.type === 'question' && item.task === 't-ada-4')).toBe(true);
        expect(byKey('task:t-ada-4')).toMatchObject({ state: 'Done', rank: 2 });
        for (const state of ['done', 'failed', 'canceled']) {
            const ended: WorkTask = { ...work.tasks.find((task) => task.id === 't-ada-4')!, state };
            expect(sessionRows([ended], null, waiting)[0]?.state, state).not.toBe(WAITING_ON_YOU);
            expect(taskEnded(state)).toBe(true);
        }
        expect(taskEnded('running')).toBe(false);
    });

    it('says why a task is parked, and that a finished one is done', () => {
        expect(byKey('task:t-ada-5')).toMatchObject({ state: 'Parked: the 5-hour limit', tone: 'waiting', rank: 1 });
        expect(byKey('task:t-ada-4')).toMatchObject({ state: 'Done', tone: 'quiet', rank: 2 });
        const running: WorkTask = { ...work.tasks[0]!, id: 't-9', state: 'running' };
        expect(sessionRows([running], null, waiting)[0]).toMatchObject({ state: 'Working', tone: 'working', rank: 1 });
    });

    it('keeps tasks and sessions apart by key, even when their ids are alike', () => {
        const task = work.tasks[0]!;
        const twin: FactorySession = { ...sessions.sessions[0]!, id: task.id };
        const both = sessionRows([task], [twin], null);
        expect(both.map((row) => row.key).sort()).toEqual([`session:${task.id}`, `task:${task.id}`]);
        expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
    });

    it('keeps Stop for an open task whose chat the phone may not open, and only for it (Sol r1)', () => {
        const hidden: WorkTask = { ...work.tasks[0]!, id: 't-hidden', chat: false, open: true };
        const closedHidden: WorkTask = { ...hidden, id: 't-closed', open: false, state: 'done' };
        const [open, closed] = sessionRows([hidden, closedHidden], null, null);
        expect(open).toMatchObject({ key: 'task:t-hidden', target: null, stop: hidden });
        expect(closed).toMatchObject({ key: 'task:t-closed', target: null, stop: null });
        // A task with its chat keeps Stop in the chat's ⋯; a session has none.
        expect(rows.every((row) => row.stop === null)).toBe(true);
    });

    it('leads a task to its chat, a session to its page, and a chat the phone may not open nowhere', () => {
        expect(byKey('task:t-bob-2')?.target).toEqual({ kind: 'task', task: 't-bob-2' });
        expect(byKey('session:s-4')?.target).toEqual({ kind: 'session', id: 's-4' });
        const closed: WorkTask = { ...work.tasks[0]!, chat: false };
        expect(sessionRows([closed], null, null)[0]?.target).toBe(null);
    });

    it('puts a session with no time last in its part, and shows no time for it', () => {
        const quiet = sessions.sessions.filter((session) => session.state === 'idle');
        const timeless: FactorySession = { ...quiet[0]!, id: 's-9', name: 'no-time', since: null };
        const listed = sessionRows(null, [timeless, ...quiet], null);
        expect(listed.at(-1)?.title).toBe('no-time');
        expect(rowTime(listed.at(-1)!, NOW)).toBe('');
    });

    it('shows no id on any line, and says each row whole to a screen reader', () => {
        for (const row of rows) {
            const lines = [row.title, row.who, row.state, row.preview ?? '', rowTime(row, NOW), rowLabel(row, NOW)];
            for (const line of lines) {
                expect(showsRawId(line), `${row.key}: ${line}`).toBe(false);
            }
            expect(rowLabel(row, NOW)).toContain(row.title);
            expect(rowLabel(row, NOW)).toContain(row.state);
        }
    });

    it('reads with either list missing', () => {
        expect(sessionRows(null, null, null)).toEqual([]);
        expect(sessionRows(work.tasks, null, null).every((row) => row.key.startsWith('task:'))).toBe(true);
    });
});

describe('the chat bar (S2)', () => {
    const task = work.tasks.find((candidate) => candidate.id === 't-bob-2')!;
    it('says the live state and the account, and waiting on you while the chat asks', () => {
        expect(chatSubtitle(task, 'running', false)).toBe('Working · Claude team');
        expect(chatSubtitle(task, 'running', true)).toBe(`${WAITING_ON_YOU} · Claude team`);
        expect(chatSubtitle(null, 'waiting_on_child', false)).toBe('Waiting on child');
    });
});

describe('a reply into an interactive session', () => {
    it('posts the session and the words to /api/session-send', async () => {
        const sent: { url: string; body: unknown }[] = [];
        const connection: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: async (url, init) => {
                sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
                return new Response(JSON.stringify({ ok: true }), { status: 200 });
            },
        };
        await expect(replyToSession(connection, { id: 's-4' }, 'Yes, open the PR.')).resolves.toBe('handed-over');
        expect(sent).toEqual([
            { url: 'https://factory.example/api/session-send', body: { session: 's-4', text: 'Yes, open the PR.' } },
        ]);
    });

    it("reads what became of it from the broker's answer (socio-plugins#283)", () => {
        expect(replyOutcome({ ok: true, via: 'inbox', state: 'delivered' })).toBe('delivered');
        expect(replyOutcome({ ok: true, via: 'inbox', state: 'queued', receipt: 'taken', detail: 'queued: …' })).toBe(
            'queued',
        );
        expect(replyOutcome({ ok: true, via: 'inbox', state: 'queued', receipt: 'unconfirmed' })).toBe('waiting');
        // A queued answer with no receipt is not known to be taken: it waits.
        expect(replyOutcome({ ok: true, via: 'inbox', state: 'queued' })).toBe('waiting');
        expect(replyOutcome({ ok: true, via: 'socket' })).toBe('handed-over');
        expect(replyOutcome({ ok: true, via: 'tmux' })).toBe('handed-over');
        expect(replyOutcome({ ok: true, via: 'inbox', state: 'something-new' })).toBe('handed-over');
        expect(replyOutcome({ ok: true })).toBe('handed-over');
        expect(replyOutcome(null)).toBe('handed-over');
    });
});

describe('the screens', () => {
    const source = (file: string) => readFileSync(join(import.meta.dirname, '../../src/factory', file), 'utf8');

    it('a Sessions row is one element a screen reader can press (it has no button inside)', () => {
        const ui = source('phone-ui.tsx');
        const row = ui.slice(ui.indexOf('export function TapRow'), ui.indexOf('export function TapCard'));
        expect(row).toMatch(/\n\s+accessible\n/);
        expect(row).toContain("accessibilityRole={onPress === null ? undefined : 'button'}");
        expect(row).toContain('accessibilityLabel={label}');
        const screen = source('sessions-screen.tsx');
        const tapRow = screen.slice(screen.indexOf('<TapRow'), screen.indexOf('</TapRow>'));
        expect(tapRow).toContain('<RowBody');
        expect(
            source('sessions-screen.tsx').slice(
                screen.indexOf('function RowBody'),
                screen.indexOf('function StoppableRow'),
            ),
        ).not.toContain('<FactoryButton');
    });

    it('the chat keeps Stop (in ⋯) for an open task, now that the Work tab has gone', () => {
        const chat = source('chat-screen.tsx');
        expect(chat).toContain('listed?.open === true');
        expect(chat).toContain("{ name: 'stop', label: 'Stop', destructive: true");
        expect(chat).toContain('cancelTask(connection, listed)');
    });

    it('an interactive session says a reply was handed over, not read (the socket gives no receipt)', () => {
        expect(source('session-reply.tsx')).toContain("HANDED_OVER = REPLY_OUTCOME_TEXT['handed-over']");
        expect(source('delivery-words.ts')).toContain(
            "'handed-over': 'Handed over. The session reads it when it next looks.'",
        );
    });
});

describe('what the list says it cannot know (Sol r1)', () => {
    it('says a task may wait on you when the waiting list failed, or left items out, and nothing otherwise', () => {
        expect(attentionNote({ kind: 'failed', message: 'The broker answered 502.', list: null })).toMatch(
            /may be waiting on you/,
        );
        expect(attentionNote({ kind: 'ready', list: { ...waiting, unreadable: 1 } })).toMatch(/may be waiting on you/);
        // A failed read again: the last list may miss a question asked since (Sol r3 on #249).
        expect(attentionNote({ kind: 'failed', message: 'x', list: waiting })).toMatch(/may have asked since/);
        expect(attentionNote({ kind: 'ready', list: waiting })).toBe(null);
        expect(attentionNote({ kind: 'loading' })).toBe(null);
    });

    it("the screen shows the waiting list's failure and waits for it before saying nothing runs", () => {
        const screen = readFileSync(join(import.meta.dirname, '../../src/factory/sessions-screen.tsx'), 'utf8');
        expect(screen).toContain('[work.state, sessions.state, waiting.state]');
        expect(screen).toContain("waiting.state.kind !== 'loading'");
        expect(screen).toContain('attentionNote(waiting.state)');
    });
});

describe('New session on its way out (Sol r1)', () => {
    const sheet = readFileSync(join(import.meta.dirname, '../../src/factory/new-session-sheet.tsx'), 'utf8');

    it('goes when empty, asks with a draft, and stays while a start is out', () => {
        expect(newSessionLeave({ draft: false, busy: false })).toBe('go');
        expect(newSessionLeave({ draft: true, busy: false })).toBe('ask');
        expect(newSessionLeave({ draft: true, busy: true })).toBe('wait');
        expect(newSessionLeave({ draft: false, busy: true })).toBe('wait');
    });

    it('blocks removal unless it may go, lets its own replace through, and disables Cancel while starting', () => {
        expect(sheet).toContain("usePreventRemove(leave !== 'go'");
        expect(sheet).toContain("data.action.type === 'REPLACE'");
        expect(sheet).toContain('cancelDisabled={busy}');
    });

    it('replaces only itself, in its own navigator, and only while it still shows', () => {
        expect(sheet).toContain('source: route.key');
        expect(sheet).toContain('target: state.key');
        expect(sheet).toContain('state.routes.some((candidate) => candidate.key === route.key)');
        expect(sheet).toContain('if (mounted.current)');
    });
});

describe("the Factory app's words", () => {
    it("gives the shared components Socio's words, so a menu says Cancel, not its key", () => {
        const app = readFileSync(join(import.meta.dirname, '../../src/factory/app.tsx'), 'utf8');
        // The root draws the Factory's screens inside it: onboarding, the lock, the tabs and the plugin check.
        const roots = [
            [
                app.slice(app.indexOf('export function FactoryApp'), app.indexOf('function Gate')),
                ['<Navigation', '<Gate', '<PluginCoverLayer'],
            ],
        ] as const;
        for (const [root, screensOf] of roots) {
            expect(root.indexOf('<I18nRoot>')).toBeGreaterThan(-1);
            for (const screens of screensOf) {
                expect(root.indexOf('<I18nRoot>')).toBeLessThan(root.indexOf(screens));
                expect(root.lastIndexOf(screens)).toBeLessThan(root.indexOf('</I18nRoot>'));
            }
        }
    });
});

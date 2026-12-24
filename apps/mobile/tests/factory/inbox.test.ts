import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { fixtureAnswers } from '../../src/factory/dev/fixture-broker';
import {
    ANSWERED,
    findApproval,
    findQuestion,
    finishedLine,
    inboxBadge,
    endedCheckNote,
    inboxSections,
    inboxEmpty,
    needsYouCards,
    sessionAsksLine,
    sessionStateWord,
    shortAge,
    sheetSubtitle,
    unreadableLine,
    submitThenClose,
} from '../../src/factory/inbox-view';
import { taskEnded } from '../../src/factory/sessions-view';
import { showsRawId } from '../../src/net/factory/names';
import { readWaiting } from '../../src/net/factory/waiting';
import { readWork } from '../../src/net/factory/work';

// The Inbox's words and order (board I1–I3), on the fixture broker's list.

const NOW = Date.UTC(2026, 11, 11, 9, 41);
const answers = fixtureAnswers(NOW);
const list = readWaiting(answers.waiting);
// The tasks that have ended, as the Inbox reads them from the work list.
const ended = new Set(
    readWork(answers.work)
        .tasks.filter((task) => taskEnded(task.state))
        .map((task) => task.id),
);

describe('the Inbox', () => {
    it('puts what needs you first, newest first, and what finished after', () => {
        const sections = inboxSections(list, ended);
        expect(sections.needsYou.map((item) => [item.type, shortAge(item.at, NOW)])).toEqual([
            ['question', '4 min'],
            ['approval', '12 min'],
            ['question', '18 min'],
        ]);
        expect(sections.finished.map((item) => finishedLine(item))).toEqual(['Done · Ada · Web']);
    });

    it('sets apart what a task left open when it ended: not answered, not counted, with its age', () => {
        const sections = inboxSections(list, ended);
        expect(sections.unanswered.map((item) => [item.task, item.type, shortAge(item.at, NOW)])).toEqual([
            ['t-ada-4', 'question', '14 h'],
        ]);
        expect(sections.needsYou.some((item) => item.task === 't-ada-4')).toBe(false);
        // Only these ones: the Inbox doesn't empty out what still waits.
        expect(inboxSections(list).unanswered).toEqual([]);
        const onlyEnded = inboxSections(
            { ...list, items: sections.unanswered, sessions: [], sessionApprovals: [] },
            ended,
        );
        expect(inboxBadge(onlyEnded)).toBe(undefined);
        expect(inboxEmpty(onlyEnded)).toBe(false);
    });

    it("warns when which tasks have ended couldn't be read, first time or again (Sol r1 on #253)", () => {
        const workList = readWork(answers.work);
        const fail = (stale: typeof workList | null) =>
            ({ kind: 'failed', message: 'The factory could not be reached.', list: stale, readAt: null }) as const;
        // Never read: nothing is known to have ended, so the done task's question is among what needs you.
        const blind = inboxSections(list, new Set());
        expect(blind.needsYou.some((item) => item.task === 't-ada-4')).toBe(true);
        expect(endedCheckNote(fail(null), blind)).toBe(
            "Which tasks have ended couldn't be checked, so a question here may be from a task that has ended.",
        );
        // Read once, then failed: the last copy still sorts, but may be stale.
        expect(endedCheckNote(fail(workList), inboxSections(list, ended))).toBe(
            "Which tasks have ended couldn't be checked again, so a question here may be from a task that has ended since.",
        );
        // Read, loading, or nothing waiting on a task: no note.
        expect(endedCheckNote({ kind: 'ready', list: workList }, inboxSections(list, ended))).toBe(null);
        expect(endedCheckNote({ kind: 'loading' }, blind)).toBe(null);
        expect(endedCheckNote(fail(null), inboxSections({ ...list, items: [] }))).toBe(null);
    });

    it("shows a failed work read with the Inbox's own failures", () => {
        const source = readFileSync(join(__dirname, '../../src/factory/inbox-screen.tsx'), 'utf8');
        expect(source).toContain('<FailureBanners states={[state, work.state]} />');
        expect(source).toContain('endedCheckNote(work.state, sections)');
    });

    it('badges the tab with how many need you, and nothing at zero', () => {
        // Two questions, an approval, a waiting interactive session and three session requests.
        expect(inboxBadge(inboxSections(list, ended))).toBe('7');
        const finishedOnly = {
            ...list,
            items: list.items.filter((item) => item.type === 'result'),
            sessions: [],
            sessionApprovals: [],
        };
        expect(inboxBadge(inboxSections(finishedOnly))).toBe(undefined);
    });

    it('puts waiting sessions among the tasks by time, not after them', () => {
        const session = list.sessions[0]!;
        const newest = Math.max(...list.items.map((item) => item.at));
        const oldest = Math.min(...list.items.map((item) => item.at));
        const mixed = inboxSections({
            ...list,
            sessionApprovals: [],
            sessions: [
                { ...session, session: 's-new', name: 'newest-session', at: newest + 60_000 },
                { ...session, session: 's-old', name: 'oldest-session', at: oldest - 60_000 },
            ],
        });
        const cards = needsYouCards(mixed);
        expect(cards[0]).toMatchObject({ type: 'session', name: 'newest-session' });
        expect(cards.at(-1)).toMatchObject({ type: 'session', name: 'oldest-session' });
        expect(cards.map((card) => card.at)).toEqual([...cards.map((card) => card.at)].sort((a, b) => b - a));
        expect(sessionStateWord(session)).toBe('Needs you');
    });

    it('is not empty with only a waiting session, and badges it', () => {
        const onlySession = inboxSections({ ...list, items: [], sessionApprovals: [] });
        expect(onlySession.sessions).toHaveLength(1);
        expect(inboxEmpty(onlySession)).toBe(false);
        expect(inboxBadge(onlySession)).toBe('1');
        expect(needsYouCards(onlySession)).toHaveLength(1);
    });

    it('never says nothing needs you when it left items out, and says what it could not read', () => {
        const allUnreadable = inboxSections(readWaiting({ items: [{ type: 'poll' }], now: NOW }));
        expect(allUnreadable.unreadable).toBe(1);
        expect(inboxEmpty(allUnreadable)).toBe(false);
        expect(unreadableLine(allUnreadable)).toBe(
            "One waiting item couldn't be read by this version of the app. Update the app to see it.",
        );
        const some = inboxSections({ ...list, unreadable: 2 });
        expect(unreadableLine(some)).toBe(
            "2 waiting items couldn't be read by this version of the app; the rest are here.",
        );
        expect(unreadableLine(inboxSections(list))).toBe(null);
        expect(inboxEmpty(inboxSections({ ...list, items: [], sessions: [], sessionApprovals: [] }))).toBe(true);
    });

    it("counts a session's permission, question or form alone: never empty, badged and said (Sol r1 on #458)", () => {
        for (const id of [42, 43, 44]) {
            const only = inboxSections({
                ...list,
                items: [],
                sessions: [],
                sessionApprovals: list.sessionApprovals.filter((item) => item.id === id),
            });
            expect(only.sessionApprovals, String(id)).toHaveLength(1);
            expect(inboxEmpty(only), String(id)).toBe(false);
            expect(inboxBadge(only), String(id)).toBe('1');
            expect(sessionAsksLine(only), String(id)).toBe(
                "A session is waiting on a permission or a question you can't answer here yet. Answer in the session's terminal.",
            );
        }
        expect(sessionAsksLine(inboxSections(list))).toMatch(/^3 sessions are waiting/);
        expect(sessionAsksLine(inboxSections({ ...list, sessionApprovals: [] }))).toBe(null);
    });

    it('says ages the way a card corner does', () => {
        expect(shortAge(NOW - 20_000, NOW)).toBe('now');
        expect(shortAge(NOW - 3 * 3_600_000, NOW)).toBe('3 h');
        const question = inboxSections(list).needsYou[0]!;
        expect(sheetSubtitle(question, NOW)).toBe('Question · 4 min ago');
    });

    it("finds a sheet's item while it waits, and not once it has left the list", () => {
        expect(findQuestion(list, 't-ada-1', 'q-1')?.text).toContain('Build from the stack');
        expect(findApproval(list, 41)?.task).toBe('t-bob-2');
        expect(findQuestion(list, 't-ada-1', 'q-gone')).toBe(null);
        expect(findApproval(list, 99)).toBe(null);
        expect(findQuestion(null, 't-ada-1', 'q-1')).toBe(null);
        expect(ANSWERED).toBe('This was already answered.');
    });

    it('shows no id in any line it writes', () => {
        const sections = inboxSections(list);
        const lines = [
            ...sections.needsYou.flatMap((item) => [item.label, item.text, sheetSubtitle(item, NOW)]),
            ...sections.finished.map((item) => finishedLine(item)),
        ];
        for (const line of lines) {
            expect(showsRawId(line), line).toBe(false);
        }
    });
});

describe('a card for screen readers', () => {
    const source = (file: string) => readFileSync(join(import.meta.dirname, '../../src/factory', file), 'utf8');

    it('is not one element, which would hide its buttons; its button says which card it is', () => {
        const card = source('phone-ui.tsx');
        expect(card.slice(card.indexOf('export function TapCard'))).toContain('accessible={false}');
        const inbox = source('inbox-screen.tsx');
        const body = inbox.slice(inbox.indexOf('<TapCard'), inbox.indexOf('</TapCard>'));
        expect(body).toContain('<FactoryButton');
        expect(body).toContain('accessibilityHint={');
    });
});

describe("a screen's navigation", () => {
    it('comes from useNavigation, never its props: React Navigation 8 passes a screen its route alone', () => {
        const dir = join(import.meta.dirname, '../../src/factory');
        for (const file of readdirSync(dir).filter((name) => name.endsWith('.tsx'))) {
            const text = readFileSync(join(dir, file), 'utf8');
            expect(text, file).not.toMatch(/\{\s*route,\s*navigation\s*\}/);
            expect(text, file).not.toMatch(/ScreenProps<[^>]*>\['navigation'\]/);
        }
    });
});

describe("a sheet's action", () => {
    function deferred() {
        let settle: { resolve: () => void; reject: (error: Error) => void } | undefined;
        const promise = new Promise<void>((resolve, reject) => {
            settle = { resolve, reject };
        });
        return { promise, ...settle! };
    }
    function sheet() {
        let focused = true;
        return { isFocused: () => focused, goBack: vi.fn(), leave: () => (focused = false) };
    }

    it('closes the sheet when it succeeds while the sheet still shows', async () => {
        const request = deferred();
        const answer = sheet();
        const after = vi.fn();
        const done = submitThenClose(() => request.promise, answer, after);
        request.resolve();
        expect(await done).toBe(null);
        expect(after).toHaveBeenCalledTimes(1);
        expect(answer.goBack).toHaveBeenCalledTimes(1);
    });

    it('closes nothing when the person left the sheet (swiped it away, opened the session) while it was out', async () => {
        for (const kind of ['answer', 'approval']) {
            const request = deferred();
            const open = sheet();
            const after = vi.fn();
            const done = submitThenClose(() => request.promise, open, after);
            open.leave();
            request.resolve();
            expect(await done, kind).toBe(null);
            // The list is still read again; no screen is closed.
            expect(after, kind).toHaveBeenCalledTimes(1);
            expect(open.goBack, kind).not.toHaveBeenCalled();
        }
    });

    it('keeps the sheet open and says why when it fails', async () => {
        const request = deferred();
        const open = sheet();
        const done = submitThenClose(() => request.promise, open);
        request.reject(new Error('The broker answered 409.'));
        expect(await done).toBe('The broker answered 409.');
        expect(open.goBack).not.toHaveBeenCalled();
    });

    it('is how both sheets act, and their scroll makes room for the keyboard', () => {
        const source = readFileSync(join(import.meta.dirname, '../../src/factory/inbox-sheets.tsx'), 'utf8');
        expect(source).toContain('submitThenClose(action, sheet, after)');
        expect(source.match(/useAction\(navigation\)/g)).toHaveLength(2);
        expect(source).toContain("from './sheet-parts'");
        const parts = readFileSync(join(import.meta.dirname, '../../src/factory/sheet-parts.tsx'), 'utf8');
        expect(parts).toContain('automaticallyAdjustKeyboardInsets');
    });
});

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
    oneChoiceAnswer,
    questionAnswers,
    quickChoices,
    findSessionApproval,
    FORM_AT_TERMINAL,
    SESSION_ASK_GONE,
    sessionAskKind,
    sessionAskRequest,
    sessionAskText,
    sessionAskWord,
    togglePick,
    sessionStateWord,
    sessionsNeedingYou,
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
        expect(sections.finished.map((item) => finishedLine(item))).toEqual([
            'Done · Ada · Web',
            'Failed · Ada · Web',
            'Done · Ada · Web',
        ]);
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
            { ...list, items: sections.unanswered, sessions: [], sessionApprovals: [], signins: [] },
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
        // Two questions, an approval, a waiting interactive session, three session requests and a sign-in.
        expect(inboxBadge(inboxSections(list, ended))).toBe('9');
        const finishedOnly = {
            ...list,
            items: list.items.filter((item) => item.type === 'result'),
            sessions: [],
            sessionApprovals: [],
            signins: [],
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
        const onlySession = inboxSections({
            ...list,
            items: [],
            sessionApprovals: [],
            signins: [],
            sessions: list.sessions.filter((item) => item.session !== 's-5'),
        });
        expect(onlySession.sessions).toHaveLength(1);
        expect(inboxEmpty(onlySession)).toBe(false);
        expect(inboxBadge(onlySession)).toBe('1');
        expect(needsYouCards(onlySession)).toHaveLength(1);
    });

    it("leaves idle sessions' finished reports out of Needs you and the badge (5832 feedback, board I1 and S1)", () => {
        const waiting = list.sessions.filter((item) => item.state === 'needs-you');
        const idle = list.sessions.find((item) => item.state === 'idle')!;
        // The fixture lists both, as the broker does.
        expect(idle).toMatchObject({ session: 's-4', name: 'docs-search' });
        const sections = inboxSections(list, ended);
        // Newest first: s-5 (its prompt open on the computer, socio-231) asked after s-3.
        expect(sections.sessions.map((item) => item.session)).toEqual(['s-5', 's-3']);
        expect(waiting.map((item) => item.session).sort()).toEqual(['s-3', 's-5']);
        expect(needsYouCards(sections).some((card) => card.type === 'session' && card.session === 's-4')).toBe(false);
        // Only idle sessions waiting: nothing needs you, no badge, and the Inbox says so.
        const idleOnly = inboxSections({
            ...list,
            items: [],
            sessionApprovals: [],
            signins: [],
            sessions: [idle, { ...idle, session: 's-8', name: 'other', state: 'idle' }],
        });
        expect(idleOnly.sessions).toEqual([]);
        expect(inboxBadge(idleOnly)).toBe(undefined);
        expect(needsYouCards(idleOnly)).toEqual([]);
        expect(inboxEmpty(idleOnly)).toBe(true);
        expect(sessionsNeedingYou({ sessions: [idle, waiting[0]!] })).toEqual([waiting[0]]);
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
        expect(inboxEmpty(inboxSections({ ...list, items: [], sessions: [], sessionApprovals: [], signins: [] }))).toBe(
            true,
        );
    });

    it("counts a session's permission, question or form alone: never empty, and badged (Sol r1 on #458)", () => {
        for (const id of [42, 43, 44]) {
            const only = inboxSections({
                ...list,
                items: [],
                sessions: [],
                signins: [],
                sessionApprovals: list.sessionApprovals.filter((item) => item.id === id),
            });
            expect(only.sessionApprovals, String(id)).toHaveLength(1);
            expect(inboxEmpty(only), String(id)).toBe(false);
            expect(inboxBadge(only), String(id)).toBe('1');
            expect(needsYouCards(only), String(id)).toHaveLength(1);
        }
    });

    it("counts an account's sign-in alone: never empty, badged, among the cards by time (factory-316)", () => {
        const only = inboxSections({ ...list, items: [], sessions: [], sessionApprovals: [] });
        expect(only.signins.map((item) => item.account)).toEqual(['Claude main']);
        expect(inboxEmpty(only)).toBe(false);
        expect(inboxBadge(only)).toBe('1');
        expect(needsYouCards(inboxSections(list, ended)).at(-1)).toMatchObject({ type: 'signin' });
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

describe("an interactive session's request in the Inbox", () => {
    const asks = inboxSections(list).sessionApprovals;
    const byId = (id: number) => asks.find((item) => item.id === id)!;
    const question = byId(43).questions![0]!;

    it('lists the permission, the question and the form among Needs you, newest first', () => {
        expect(asks.map((item) => [item.id, sessionAskKind(item), sessionAskWord(item)])).toEqual([
            [43, 'question', 'Question'],
            [42, 'permission', 'Approval'],
            [44, 'form', 'Question'],
        ]);
        const cards = needsYouCards(inboxSections(list));
        expect(cards.filter((card) => card.type === 'approval' && card.interactive)).toHaveLength(3);
    });

    it("says what each asks, in the session's words", () => {
        expect(sessionAskText(byId(43))).toBe('Delete the 2019 tags too?');
        expect(sessionAskText(byId(44))).toBe('Where should the index go?');
        // A permission says what the tool asks to do, never its JSON (factory-330).
        expect(sessionAskText(byId(42))).toBe('Push 2 commits to main');
        expect(sessionAskRequest(byId(42))?.command).toBe('git push origin main');
        expect(sessionAskRequest(byId(43))).toBeNull();
        const two = { ...byId(43), questions: [question, { ...question, question: 'And the 2020 ones?' }] };
        expect(sessionAskText(two)).toBe('Delete the 2019 tags too? (and 1 more question)');
        expect(FORM_AT_TERMINAL).toContain('at the terminal');
    });

    it('offers chips only when one tap answers the whole request', () => {
        expect(quickChoices(byId(43))).toEqual(['Delete them', 'Keep them']);
        expect(quickChoices(byId(42))).toBe(null);
        expect(quickChoices(byId(44))).toBe(null);
        expect(quickChoices({ ...byId(43), questions: [{ ...question, multi: true }] })).toBe(null);
        const five = Array.from({ length: 5 }, (_, index) => ({ label: `Choice ${index}`, description: '' }));
        expect(quickChoices({ ...byId(43), questions: [{ ...question, options: five }] })).toBe(null);
        expect(quickChoices({ ...byId(43), questions: [question, question] })).toBe(null);
        expect(oneChoiceAnswer(question, 'Keep them')).toEqual({ 'Delete the 2019 tags too?': 'Keep them' });
    });

    it('answers each question by its text, several picks joined, a typed answer first', () => {
        const multi = { ...question, question: 'Which registries?', multi: true };
        const questions = [question, multi];
        expect(questionAnswers(questions, { [question.question]: ['Delete them'] })).toBe(null);
        expect(
            questionAnswers(questions, {
                [question.question]: ['Delete them'],
                [multi.question]: ['Keep them', 'Delete them'],
            }),
        ).toEqual({ 'Delete the 2019 tags too?': 'Delete them', 'Which registries?': 'Keep them, Delete them' });
        expect(
            questionAnswers(
                questions,
                { [question.question]: ['Delete them'] },
                { [multi.question]: ' only the old one ' },
            ),
        ).toEqual({ 'Delete the 2019 tags too?': 'Delete them', 'Which registries?': 'only the old one' });
        // A pick that is no choice of the question's is not an answer.
        expect(questionAnswers([question], { [question.question]: ['Something else'] })).toBe(null);
    });

    it('takes one pick for a single answer and toggles picks for several', () => {
        expect(togglePick(question, ['Delete them'], 'Keep them')).toEqual(['Keep them']);
        const multi = { ...question, multi: true };
        expect(togglePick(multi, ['Delete them'], 'Keep them')).toEqual(['Delete them', 'Keep them']);
        expect(togglePick(multi, ['Delete them', 'Keep them'], 'Delete them')).toEqual(['Keep them']);
    });

    it("finds the sheet's request while it waits, and says so once it left", () => {
        expect(findSessionApproval(list, 43)?.name).toBe('registry-cleanup');
        expect(findSessionApproval(list, 41)).toBe(null);
        expect(findSessionApproval(null, 43)).toBe(null);
        expect(SESSION_ASK_GONE).toContain('asked in its terminal');
    });

    it('shows no id in any line it writes', () => {
        for (const item of asks) {
            for (const line of [item.name, item.label, sessionAskText(item)]) {
                expect(showsRawId(line), line).toBe(false);
            }
        }
    });

    it('is a sheet in the Inbox tab that opens the live session, and acts through useAction', () => {
        const dir = join(import.meta.dirname, '../../src/factory');
        const sheet = readFileSync(join(dir, 'session-ask-sheet.tsx'), 'utf8');
        expect(sheet).toContain('useAction(navigation)');
        expect(sheet).toContain("navigate('LiveSession', { id: item.session })");
        expect(sheet).toContain('<DecideButtons');
        const tabs = readFileSync(join(dir, 'tabs-navigator.tsx'), 'utf8');
        expect(tabs).toMatch(
            /InboxSessionAsk: \{\s*screen: SessionAskSheet,\s*options: \(\) => onPlatform\(sheet\(\{ detent: 0\.6 \}\)/,
        );
    });
});

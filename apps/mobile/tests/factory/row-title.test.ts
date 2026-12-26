import { describe, expect, it } from 'vitest';

import { rowTitle, sameWords, sessionAskTitle, sessionRows } from '../../src/factory/sessions-view';
import type { FactorySession } from '../../src/net/factory/sessions';
import { readWaiting, type SessionApproval } from '../../src/net/factory/waiting';
import type { WorkTask } from '../../src/net/factory/work';

// A row names itself, and says its question once (lead on the 5972 side-by-sides): a task whose goal is the
// question it asks, or a session named by its last words, takes its profile's label as its title instead.

const task = (over: Partial<WorkTask> = {}): WorkTask => ({
    id: 't-1',
    parent: null,
    item: null,
    state: 'waiting',
    kind: null,
    goal: 'Ship the sign-in screen',
    label: 'Ada · Web',
    account: 'Claude main',
    waitReason: null,
    sessionState: null,
    parkReason: null,
    turns: 1,
    pct5h: null,
    pct7d: null,
    updated: 1_000,
    open: true,
    chat: true,
    ...over,
});

const session = (over: Partial<FactorySession> = {}): FactorySession => ({
    id: 's-1',
    name: 'Erden registry',
    label: 'Ada · Registry',
    account: 'Claude main',
    harness: null,
    project: null,
    state: 'needs-you',
    since: 1_000,
    text: 'Keep the v1 tags on the old registry for 30 days?',
    reply: true,
    more: false,
    undelivered: [],
    ...over,
});

const asking = (text: string) =>
    readWaiting({
        now: 2_000,
        items: [
            {
                type: 'question',
                task: 't-1',
                question: 'q-1',
                goal: 'x',
                account: 'Claude main',
                label: 'Ada · Web',
                chat: true,
                text,
                more: false,
                choices: [],
                at: 900,
            },
        ],
    });

describe('a row title', () => {
    it('tells a name that repeats its line from one that names the work', () => {
        expect(sameWords('Delete the 2019 tags too?', 'delete the 2019  tags too')).toBe(true);
        expect(sameWords('Build from the stack, or wait…', 'Build from the stack, or wait for main?')).toBe(true);
        expect(sameWords('Build from the stack, or wait for main?', 'Build from the stack, or wait…')).toBe(true);
        expect(sameWords('Build', 'Build from the stack, or wait for main?')).toBe(false);
        expect(sameWords('Erden registry', 'Keep the v1 tags?')).toBe(false);
        expect(sameWords('Erden registry', null)).toBe(false);
        expect(sameWords('…', '…')).toBe(false);
        expect(rowTitle('Where should the index go?', 'Where should the index go?', 'Ada · Docs')).toBe('Ada · Docs');
        expect(rowTitle('docs-search', 'Where should the index go?', 'Ada · Docs')).toBe('docs-search');
    });

    it("keeps a task's goal and a session's name as the title, the question only under it", () => {
        const rows = sessionRows([task()], [session()], asking('Build from the stack, or wait for main?'));
        expect(rows.map((row) => [row.title, row.preview])).toEqual([
            ['Ship the sign-in screen', 'Build from the stack, or wait for main?'],
            ['Erden registry', 'Keep the v1 tags on the old registry for 30 days?'],
        ]);
    });

    it('takes the label when the goal or the name is the question itself', () => {
        const question = 'Where should the index go?';
        const rows = sessionRows(
            [task({ goal: question })],
            [session({ name: 'Keep the v1 tags on the old registry…', label: 'Ada · Registry' })],
            asking(question),
        );
        expect(rows.map((row) => [row.title, row.preview])).toEqual([
            ['Ada · Web', question],
            ['Ada · Registry', 'Keep the v1 tags on the old registry for 30 days?'],
        ]);
        // An ended task whose result only repeats its goal: its label; with no result, its goal.
        const ended = task({ state: 'done', open: false, goal: 'PR #227 merged.' });
        const result = readWaiting({
            now: 2_000,
            items: [
                {
                    type: 'result',
                    task: 't-1',
                    state: 'done',
                    rev: 1,
                    goal: 'PR #227 merged.',
                    account: 'Claude main',
                    label: 'Ada · Web',
                    chat: true,
                    text: 'PR #227 merged',
                    more: false,
                    at: 900,
                },
            ],
        });
        expect(sessionRows([ended], [], result).map((row) => [row.title, row.preview])).toEqual([
            ['Ada · Web', 'PR #227 merged'],
        ]);
        expect(sessionRows([ended], [], null)[0]?.title).toBe('PR #227 merged.');
    });
});

describe("a session request's title", () => {
    const ask = (over: Partial<SessionApproval> = {}): SessionApproval => ({
        type: 'approval',
        interactive: true,
        id: 7,
        session: 's-1',
        name: 'docs-search',
        account: 'Claude main',
        label: 'Ada · Docs',
        text: 'AskUserQuestion {}',
        more: false,
        at: 900,
        waited: 0,
        questions: [{ question: 'Where should the index go?', header: '', multi: false, options: [] }],
        form: null,
        ...over,
    });
    const second = { question: 'Rebuild it now?', header: '', multi: false, options: [] };

    it('keeps the session name when it names the session', () => {
        expect(sessionAskTitle(ask())).toBe('docs-search');
        expect(sessionAskTitle(ask({ questions: [ask().questions![0]!, second] }))).toBe('docs-search');
    });

    it('takes the label when the name repeats any question, a form message or the text', () => {
        const first = ask().questions![0]!;
        // Several questions: the card shows the first and counts the rest, so the name is compared with each.
        expect(sessionAskTitle(ask({ name: 'Where should the index go?', questions: [first, second] }))).toBe(
            'Ada · Docs',
        );
        expect(sessionAskTitle(ask({ name: 'Rebuild it now?', questions: [first, second] }))).toBe('Ada · Docs');
        expect(
            sessionAskTitle(
                ask({
                    name: 'Pick a folder',
                    questions: null,
                    form: { message: 'Pick a folder.', fields: [], more: false },
                }),
            ),
        ).toBe('Ada · Docs');
    });
});

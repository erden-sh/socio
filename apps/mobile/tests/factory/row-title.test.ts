import { describe, expect, it } from 'vitest';

import { rowTitle, sameWords, sessionRows } from '../../src/factory/sessions-view';
import type { FactorySession } from '../../src/net/factory/sessions';
import { readWaiting } from '../../src/net/factory/waiting';
import type { WorkTask } from '../../src/net/factory/work';

// A row names itself, and says its question once (lead on the 5972 side-by-sides): a task whose goal is the
// question it asks, or a session named by its last words, takes its profile's label as its title instead.

const task = (over: Partial<WorkTask> = {}): WorkTask => ({
    id: 't-1',
    parent: null,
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
        // An ended task whose result only repeats its goal.
        const done = sessionRows([task({ state: 'done', open: false, goal: 'PR #227 merged.' })], [], null);
        expect(done[0]?.title).toBe('PR #227 merged.');
    });
});

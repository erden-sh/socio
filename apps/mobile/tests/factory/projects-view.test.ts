import { describe, expect, it } from 'vitest';

import {
    findGoal,
    findProject,
    goalProgress,
    goalSections,
    goalStateWord,
    goalUnseen,
    NO_GOAL_TASKS,
    orderGoals,
    projectLine,
    projectStateWord,
    unseenLine,
} from '../../src/factory/projects-view';
import type { Goal, Project, ProjectsAnswer } from '../../src/net/factory/projects';
import { readWaiting } from '../../src/net/factory/waiting';
import type { WorkList, WorkTask } from '../../src/net/factory/work';

// Projects (board P1–P4): progress is shown only when every one of a goal's tasks is in view, and only
// `done` counts as done.

const task = (id: string, state: string, open: boolean) =>
    ({
        id,
        state,
        open,
        goal: id,
        label: 'Ada · Web',
        account: 'Claude main',
        kind: null,
        waitReason: null,
        sessionState: null,
        parkReason: null,
        turns: 0,
        pct5h: null,
        pct7d: null,
        updated: 0,
        chat: true,
        parent: null,
    }) as unknown as WorkTask;
const work = (...tasks: WorkTask[]) => ({ now: 0, kinds: [], profiles: [], tasks }) as unknown as WorkList;
const goal = (taskIds: string[], hiddenTasks = 0, state = 'doing', id = 'g-1'): Goal => ({
    id,
    title: 'Ship',
    state,
    taskIds,
    hiddenTasks,
    counts: null,
});

describe("a goal's progress", () => {
    it('counts done when every task is in view; a failed or canceled task is not done', () => {
        const list = work(
            task('t-1', 'done', false),
            task('t-2', 'failed', false),
            task('t-3', 'canceled', false),
            task('t-4', 'running', true),
        );
        expect(goalProgress(goal(['t-1', 't-2', 't-3', 't-4']), list)).toEqual({
            total: 4,
            done: 1,
            inProgress: 1,
            pct: 25,
            line: '1 of 4 tasks done',
        });
    });

    it('shows no done count or percent while a task is out of view', () => {
        const list = work(task('t-1', 'done', false), task('t-2', 'running', true));
        // One the work list dropped (finished long ago).
        expect(goalProgress(goal(['t-1', 't-2', 't-9']), list)).toEqual({
            total: 3,
            done: null,
            inProgress: 1,
            pct: null,
            line: '3 tasks · 1 in progress',
        });
        // One the broker doesn't share with this phone.
        expect(goalProgress(goal(['t-1'], 1), list)).toMatchObject({
            total: 2,
            done: null,
            pct: null,
            line: '2 tasks',
        });
        // No work list at all.
        expect(goalProgress(goal(['t-1']), null)).toMatchObject({ done: null, pct: null, line: '1 task' });
    });

    it("takes the broker's own counts when it sends them, tasks out of view or not", () => {
        const list = work(task('t-2', 'running', true));
        expect(goalProgress({ ...goal(['t-2', 't-9'], 3), counts: { done: 4, total: 6 } }, list)).toEqual({
            total: 6,
            done: 4,
            inProgress: 1,
            pct: 67,
            line: '4 of 6 tasks done',
        });
        expect(goalProgress({ ...goal([]), counts: { done: 0, total: 0 } }, list)).toMatchObject({
            pct: null,
            line: NO_GOAL_TASKS,
        });
    });

    it('says a goal with no tasks has none', () => {
        expect(goalProgress(goal([]), work())).toMatchObject({ total: 0, pct: null, line: NO_GOAL_TASKS });
    });

    it("says how many of a goal's tasks it can't show, and why it may be", () => {
        const g = goal(['t-1', 't-9'], 2);
        expect(goalUnseen(g, work(task('t-1', 'done', false)))).toBe(3);
        expect(unseenLine(3)).toBe('3 tasks not shown here: finished a while ago, or not shared with this phone.');
        expect(unseenLine(0)).toBeNull();
    });

    it('splits its tasks into to do and finished, in its order', () => {
        const list = work(task('t-1', 'done', false), task('t-2', 'running', true), task('t-3', 'queued', true));
        const sections = goalSections(goal(['t-3', 't-1', 't-2']), list);
        expect(sections.toDo.map((t) => t.id)).toEqual(['t-3', 't-2']);
        expect(sections.finished.map((t) => t.id)).toEqual(['t-1']);
    });
});

describe('the words', () => {
    it("words goal and project states, keeping one it doesn't know as written", () => {
        expect(['open', 'doing', 'done', 'dropped', 'on_hold'].map(goalStateWord)).toEqual([
            'Not started',
            'In progress',
            'Done',
            'Dropped',
            'On hold',
        ]);
        expect(['active', 'paused', 'done', 'archived'].map(projectStateWord)).toEqual([
            null,
            'Paused',
            'Done',
            'Archived',
        ]);
    });

    it('orders goals: in progress, not started, unknown, done, dropped', () => {
        const goals = [
            goal([], 0, 'dropped', 'a'),
            goal([], 0, 'done', 'b'),
            goal([], 0, 'later', 'c'),
            goal([], 0, 'open', 'd'),
            goal([], 0, 'doing', 'e'),
        ];
        expect(orderGoals(goals).map((g) => g.id)).toEqual(['e', 'd', 'c', 'b', 'a']);
    });

    it("says a project's goals and what is working or waiting on you in it", () => {
        const project: Project = {
            id: 'p-1',
            name: 'Web',
            state: 'paused',
            goals: [goal(['t-1', 't-2', 't-3']), goal(['t-2'], 0, 'open', 'g-2')],
        };
        const list = work(task('t-1', 'running', true), task('t-2', 'running', true), task('t-3', 'done', false));
        const waiting = readWaiting({
            now: 0,
            items: [
                {
                    type: 'question',
                    question: 'q-1',
                    task: 't-2',
                    goal: 't-2',
                    account: 'Claude main',
                    label: 'Ada · Web',
                    chat: true,
                    text: 'Merge now?',
                    more: false,
                    at: 0,
                },
            ],
        });
        expect(projectLine(project, list, waiting)).toBe('Paused · 2 goals · 1 working · 1 waiting on you');
        expect(projectLine({ ...project, state: 'active', goals: [] }, list, null)).toBe('No goals yet');
    });

    it('finds a project and a goal, and nothing while projects are not available', () => {
        const answer: ProjectsAnswer = {
            available: true,
            rev: 1,
            now: 0,
            projects: [{ id: 'p-1', name: 'Web', state: 'active', goals: [goal([])] }],
        };
        expect(findGoal(findProject(answer, 'p-1'), 'g-1')?.title).toBe('Ship');
        expect(findProject(answer, 'p-9')).toBeNull();
        expect(findProject({ available: false }, 'p-1')).toBeNull();
    });
});

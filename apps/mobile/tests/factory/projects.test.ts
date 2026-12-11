import { describe, expect, it } from 'vitest';

import { RELEVANT } from '../../src/net/factory/factory-data';
import { loadProjects, readProjects, taskCounts } from '../../src/net/factory/projects';
import type { BrokerConnection } from '../../src/net/factory/waiting';

const body = {
    rev: 7,
    now: 1_000,
    projects: [
        {
            id: 'pr-1',
            name: 'Factory app',
            state: 'active',
            goals: [
                { id: 'g-1', title: 'On the phone', state: 'doing', task_ids: ['t-1', 't-2', 't-3'] },
                { id: 'g-2', title: 'Later', state: 'parked-by-owner', task_ids: [] },
            ],
        },
    ],
};

const connection = (answer: unknown, status = 200): BrokerConnection => ({
    origin: 'https://factory.example',
    headers: () => ({}),
    fetch: () => Promise.resolve(new Response(JSON.stringify(answer), { status })),
});

describe('the projects', () => {
    it('reads the agreed shape, keeping a state it does not know as written', () => {
        const answer = readProjects(body);
        expect(answer).toEqual({
            available: true,
            rev: 7,
            now: 1_000,
            projects: [
                {
                    id: 'pr-1',
                    name: 'Factory app',
                    state: 'active',
                    goals: [
                        {
                            id: 'g-1',
                            title: 'On the phone',
                            state: 'doing',
                            taskIds: ['t-1', 't-2', 't-3'],
                            hiddenTasks: 0,
                            counts: null,
                        },
                        {
                            id: 'g-2',
                            title: 'Later',
                            state: 'parked-by-owner',
                            taskIds: [],
                            hiddenTasks: 0,
                            counts: null,
                            counts: null,
                        },
                    ],
                },
            ],
        });
    });

    it('counts the tasks the phone cannot see instead of showing them', () => {
        const answer = readProjects(body);
        const goal = answer.available ? answer.projects[0]?.goals[0] : undefined;
        expect(goal && taskCounts(goal, new Set(['t-2']))).toEqual({ shown: ['t-2'], hidden: 2 });
    });

    it("reads the broker's count of tasks not shown to this phone, and counts them as hidden", () => {
        const goal = (hidden: unknown) => {
            const answer = readProjects({
                rev: 1,
                now: 1,
                projects: [
                    {
                        id: 'p-1',
                        name: 'Web',
                        state: 'active',
                        goals: [{ id: 'g-1', title: 'Ship', state: 'doing', task_ids: ['t-1'], hidden_tasks: hidden }],
                    },
                ],
            });
            return answer.available ? answer.projects[0]?.goals[0] : undefined;
        };
        expect(goal(2)?.hiddenTasks).toBe(2);
        expect(goal(2) && taskCounts(goal(2)!, new Set(['t-1']))).toEqual({ shown: ['t-1'], hidden: 2 });
        expect(goal(2)?.counts).toBeNull();
        // An older broker sends none; a count that isn't a whole number above 0 is none.
        for (const odd of [undefined, -1, 1.5, '2', null]) {
            expect(goal(odd)?.hiddenTasks).toBe(0);
        }
    });

    it("reads the broker's optional done and total, and drops a pair that doesn't add up", () => {
        const counts = (done: unknown, total: unknown) => {
            const answer = readProjects({
                rev: 1,
                now: 1,
                projects: [
                    {
                        id: 'p-1',
                        name: 'Web',
                        state: 'active',
                        goals: [{ id: 'g-1', title: 'Ship', state: 'doing', task_ids: [], done, total }],
                    },
                ],
            });
            return answer.available ? answer.projects[0]?.goals[0]?.counts : undefined;
        };
        expect(counts(4, 6)).toEqual({ done: 4, total: 6 });
        expect(counts(0, 0)).toEqual({ done: 0, total: 0 });
        for (const [done, total] of [
            [7, 6],
            [-1, 6],
            [1.5, 6],
            ['4', 6],
            [4, undefined],
            [undefined, undefined],
        ]) {
            expect(counts(done, total)).toBeNull();
        }
    });

    it('reports no route (404) as not available yet, and fails on other answers', async () => {
        expect(await loadProjects(connection({ error: 'not found' }, 404))).toEqual({ available: false });
        await expect(loadProjects(connection({ error: 'boom' }, 500))).rejects.toThrow('boom');
        await expect(loadProjects(connection({ ...body, rev: 'x' }))).rejects.toThrow(TypeError);
    });

    it('reads again on projects-changed and on a reconnect only', () => {
        expect(RELEVANT.projects({ type: 'projects-changed', task: null })).toBe(true);
        expect(RELEVANT.projects({ type: 'reconnected', task: null })).toBe(true);
        expect(RELEVANT.projects({ type: 'task-added', task: 't-1' })).toBe(false);
    });
});

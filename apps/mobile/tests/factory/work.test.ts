import { describe, expect, it } from 'vitest';

import { orderTasks, startProblem, stateLine, usageLine, whoLine } from '../../src/factory/work-view';
import type { BrokerConnection } from '../../src/net/factory/waiting';
import { cancelTask, loadWork, readWork, startTask } from '../../src/net/factory/work';

const task = {
    id: 't-1',
    parent: null,
    state: 'parked',
    kind: 'code',
    goal: 'Fix it',
    label: 'Main',
    account: 'Work',
    wait_reason: null,
    session_state: 'parked',
    park_reason: 'five_hour_limit',
    turns: 3,
    pct_5h: 42,
    pct_7d: null,
    updated: 100,
    open: true,
    chat: true,
};
const work = { tasks: [task], profiles: [{ label: 'Main', cwds: ['/work/app'] }], kinds: ['code'], now: 200 };

const connection = (answer: () => Response) => {
    const calls: { url: string; body: unknown }[] = [];
    const conn: BrokerConnection = {
        origin: 'https://factory.example',
        headers: () => ({}),
        fetch: (url, init) => {
            calls.push({ url, body: init.body });
            return Promise.resolve(answer());
        },
    };
    return { conn, calls };
};

describe('the work list', () => {
    it('reads tasks, profiles with their folders, and kinds', () => {
        const read = readWork(work);
        expect(read.tasks[0]).toMatchObject({
            id: 't-1',
            parkReason: 'five_hour_limit',
            pct5h: 42,
            pct7d: null,
            open: true,
        });
        expect(read.profiles).toEqual([{ label: 'Main', cwds: ['/work/app'] }]);
        // The backlog item a task works on (socio-plugins #298): null from an older broker, or when it isn't text.
        expect(read.tasks[0]!.item).toBeNull();
        expect(readWork({ ...work, tasks: [{ ...task, item: 'factory-231' }] }).tasks[0]!.item).toBe('factory-231');
        expect(readWork({ ...work, tasks: [{ ...task, item: 7 }] }).tasks[0]!.item).toBeNull();
        expect(() => readWork({ ...work, tasks: [{ ...task, updated: 'x' }] })).toThrow(TypeError);
        expect(() => readWork({ ...work, profiles: 'none' })).toThrow(TypeError);
    });

    it('says state, who and usage in plain words', () => {
        const [read] = readWork(work).tasks;
        expect(stateLine(read!)).toBe('parked: five hour limit');
        expect(whoLine(read!)).toBe('Work · Main');
        expect(usageLine(read!)).toBe('42% of 5 h');
        expect(usageLine({ ...read!, pct5h: null })).toBeNull();
    });

    it('lists open tasks first, newest first', () => {
        const [a] = readWork(work).tasks;
        const tasks = [
            { ...a!, id: 'old', open: false, updated: 900 },
            { ...a!, id: 'b', updated: 1 },
            { ...a!, id: 'c', updated: 5 },
        ];
        expect(orderTasks(tasks).map((t) => t.id)).toEqual(['c', 'b', 'old']);
    });
});

describe('starting and stopping', () => {
    it('needs a profile, one of its folders and a goal', () => {
        expect(startProblem(null, null, 'x')).toBe('Pick an account profile.');
        expect(startProblem('Main', null, 'x')).toBe('Pick a folder this profile has used.');
        expect(startProblem('Main', '/work/app', '  ')).toBe('Say what the task is.');
        expect(startProblem('Main', '/work/app', 'Fix it')).toBeNull();
    });

    it('posts the start and the stop, and answers the new task id', async () => {
        const { conn, calls } = connection(() => new Response(JSON.stringify({ task: 't-9', state: 'queued' })));
        await expect(
            startTask(conn, { profile: 'Main', cwd: '/work/app', goal: 'Fix it', kind: 'code' }),
        ).resolves.toBe('t-9');
        await cancelTask(conn, readWork(work).tasks[0]!);
        expect(calls.map((c) => [c.url.replace('https://factory.example', ''), c.body])).toEqual([
            ['/api/start', JSON.stringify({ profile: 'Main', cwd: '/work/app', goal: 'Fix it', kind: 'code' })],
            ['/api/cancel', JSON.stringify({ task: 't-1' })],
        ]);
    });

    it('loads from /api/work', async () => {
        const { conn, calls } = connection(() => new Response(JSON.stringify(work)));
        await expect(loadWork(conn)).resolves.toMatchObject({ now: 200 });
        expect(calls[0]?.url).toBe('https://factory.example/api/work');
    });
});

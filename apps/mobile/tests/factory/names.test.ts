import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { accountMetaLine, parkedLine, statusLine, windowLine } from '../../src/factory/accounts-view';
import { metaLine } from '../../src/factory/waiting-view';
import { stateLine, usageLine, whoLine, workMetaLine } from '../../src/factory/work-view';
import { readAccounts } from '../../src/net/factory/accounts';
import { createFactoryData, LEARN } from '../../src/net/factory/factory-data';
import { LOCAL_MACHINE_ID, readMachines } from '../../src/net/factory/machines';
import {
    cleanName,
    createNameBook,
    type IdKind,
    showsRawId,
    taskName,
    THIS_MACHINE,
    UNKNOWN_NAME,
} from '../../src/net/factory/names';
import { readProjects } from '../../src/net/factory/projects';
import { readSessions } from '../../src/net/factory/sessions';
import { type BrokerConnection, readWaiting } from '../../src/net/factory/waiting';
import { readWork } from '../../src/net/factory/work';

const KINDS: readonly IdKind[] = ['machine', 'partition', 'profile', 'account', 'session', 'task', 'project', 'goal'];

describe('the name book', () => {
    it('shows a learned name, and the kind in words for an id it does not know', () => {
        const book = createNameBook();
        book.learn('task', 't-4', 'Fix the build');
        expect(book.displayName('task', 't-4')).toBe('Fix the build');
        expect(book.displayName('task', 't-5')).toBe('a task');
        for (const kind of KINDS) {
            expect(book.displayName(kind, 'm-0a1b2c3d')).toBe(UNKNOWN_NAME[kind]);
            expect(book.displayName(kind, null)).toBe(UNKNOWN_NAME[kind]);
            expect(showsRawId(UNKNOWN_NAME[kind])).toBe(false);
        }
    });

    it('never takes an id, a placeholder or "null" as a name', () => {
        const book = createNameBook();
        for (const name of [
            't-4',
            'm-0a1b2c3d',
            'q-77aa00',
            '0f9e8d7c-1234-4abc-9def-001122334455',
            'null',
            '(unnamed)',
            '  ',
            null,
        ]) {
            book.learn('session', 's', name);
        }
        expect(book.known('session', 's')).toBeNull();
        expect(book.displayName('session', 's')).toBe('a session');
    });

    it('keeps a name that only mentions an id or the word null: those are the person words', () => {
        expect(cleanName('Fix the null check in t-4')).toBe('Fix the null check in t-4');
        expect(cleanName('  Socio   Factory ')).toBe('Socio Factory');
    });

    it('knows a task id with its machine (the plugin transport’s) for an id, never a name', () => {
        expect(cleanName('t-2@beastie')).toBeNull();
        expect(showsRawId('Waiting on t-12@rog')).toBe(true);
    });

    it('tells its listeners once per change, and a view per version is a new object', () => {
        const book = createNameBook();
        const heard = vi.fn();
        book.subscribe(heard);
        const before = book.at(book.version());
        book.learn('machine', 'rog', 'rog');
        book.learn('machine', 'rog', 'rog');
        expect(heard).toHaveBeenCalledTimes(1);
        const after = book.at(book.version());
        expect(after).not.toBe(before);
        expect(after.displayName('machine', 'rog')).toBe('rog');
    });

    it('names a task by the first plain line of its goal', () => {
        expect(taskName('## Fix the build\n\nthen ship')).toBe('Fix the build');
        expect(taskName('   ')).toBeNull();
        expect(taskName('word '.repeat(30))?.endsWith('…')).toBe(true);
    });
});

describe('learning from the broker answers', () => {
    it('learns tasks from Work and Waiting, sessions by name, machines by label', () => {
        const book = createNameBook();
        LEARN.work(
            book,
            readWork({
                tasks: [
                    {
                        id: 't-1',
                        parent: null,
                        state: 'running',
                        kind: null,
                        goal: 'Ship the app',
                        label: 'Main',
                        account: null,
                        updated: 1,
                    },
                ],
                profiles: [],
                kinds: [],
                now: 2,
            }),
        );
        LEARN.waiting(
            book,
            readWaiting({
                items: [
                    {
                        type: 'question',
                        task: 't-2',
                        goal: 'Answer Ada',
                        account: null,
                        label: 'Main',
                        chat: false,
                        text: 'Which?',
                        more: false,
                        at: 1,
                        question: 'q1',
                    },
                ],
                now: 2,
            }),
        );
        LEARN.sessions(
            book,
            readSessions({
                sessions: [
                    {
                        id: 'a1',
                        name: 'Socio Factory',
                        label: 'Main',
                        account: null,
                        state: 'idle',
                        since: 1,
                        text: '',
                        more: false,
                        reply: true,
                    },
                    {
                        id: 'a2',
                        name: '(unnamed)',
                        label: 'Main',
                        account: null,
                        state: 'idle',
                        since: 1,
                        text: '',
                        more: false,
                        reply: true,
                    },
                ],
                now: 2,
            }),
        );
        LEARN.machines(
            book,
            readMachines({
                at: 1,
                host: {},
                remoteHosts: [
                    { id: 'rog', label: 'rog', state: 'unknown' },
                    { id: 'm-9f8e7d', state: 'unknown' },
                ],
            }),
        );
        expect(book.displayName('task', 't-1')).toBe('Ship the app');
        expect(book.displayName('task', 't-2')).toBe('Answer Ada');
        expect(book.displayName('session', 'a1')).toBe('Socio Factory');
        expect(book.displayName('session', 'a2')).toBe('a session');
        expect(book.displayName('machine', LOCAL_MACHINE_ID)).toBe(THIS_MACHINE);
        expect(book.displayName('machine', 'rog')).toBe('rog');
        expect(book.displayName('machine', 'm-9f8e7d')).toBe('a machine');
        LEARN.projects(
            book,
            readProjects({
                rev: 1,
                now: 1,
                projects: [
                    {
                        id: 'pr-1',
                        name: 'Factory app',
                        state: 'active',
                        goals: [{ id: 'g-1', title: 'On the phone', state: 'open', task_ids: [] }],
                    },
                ],
            }),
        );
        LEARN.projects(book, { available: false });
        expect(book.displayName('project', 'pr-1')).toBe('Factory app');
        expect(book.displayName('goal', 'g-1')).toBe('On the phone');
    });
});

describe('what the screens say', () => {
    it('never shows an id or "null", whatever ids and gaps the broker sends', () => {
        const book = createNameBook();
        const now = 10_000_000;
        const waiting = readWaiting({
            items: [
                {
                    type: 'approval',
                    task: 't-41',
                    goal: 'Deploy',
                    account: null,
                    label: 'Main',
                    chat: true,
                    text: 'Bash',
                    more: false,
                    at: now - 60_000,
                    id: 7,
                    waited: 60,
                    notices: 1,
                    escalated: false,
                },
                {
                    type: 'result',
                    task: 't-42',
                    goal: 'Review',
                    account: 'Work',
                    label: 'Main',
                    chat: true,
                    text: 'Done',
                    more: false,
                    at: now,
                    state: 'failed',
                    rev: 2,
                },
            ],
            now,
        });
        const accounts = readAccounts({
            accounts: [
                {
                    account: 'Work',
                    harness: 'claude',
                    pct_5h: null,
                    pct_7d: 80,
                    resets_5h: null,
                    resets_7d: null,
                    status: 'five_hour_limit',
                    paid_risk: false,
                    parked: [{ task: 't-43', reason: 'five_hour_limit', until: null }],
                },
            ],
            now,
        });
        const work = readWork({
            tasks: [
                {
                    id: 't-44',
                    parent: 't-1',
                    state: 'waiting',
                    kind: null,
                    goal: 'x',
                    label: 'Main',
                    account: null,
                    wait_reason: null,
                    pct_5h: null,
                    pct_7d: null,
                    updated: 1,
                },
            ],
            profiles: [],
            kinds: [],
            now,
        });
        const lines = [
            ...waiting.items.map((item) => metaLine(item, now)),
            ...accounts.accounts.flatMap((account) => [
                statusLine(account),
                accountMetaLine(account),
                windowLine('5-hour', account.pct5h, account.resets5h, now),
                windowLine('Weekly', account.pct7d, account.resets7d, now),
                ...account.parked.map((parked) =>
                    parkedLine(book.displayName('task', parked.task), parked.reason, parked.until, now),
                ),
            ]),
            ...work.tasks.flatMap((task) => [
                stateLine(task),
                whoLine(task),
                workMetaLine(task, now),
                usageLine(task) ?? '',
            ]),
        ];
        for (const line of lines) {
            expect(showsRawId(line), line).toBe(false);
        }
    });

    it('draw no id: no screen puts a task or item id inside a Text, except through displayName', () => {
        const dir = join(import.meta.dirname, '../../src/factory');
        const screens = readdirSync(dir).filter((file) => file.endsWith('.tsx'));
        expect(screens.length).toBeGreaterThan(0);
        for (const file of screens) {
            const source = readFileSync(join(dir, file), 'utf8');
            for (const match of source.matchAll(/<Text\b[^>]*>([\s\S]*?)<\/Text>/g)) {
                // An id may reach a Text only through the name book, which never draws it.
                const children = (match[1] ?? '').replace(/displayName\([^)]*\)/g, 'displayName()');
                expect(children, `${file}: ${children.trim()}`).not.toMatch(/\.(id|task)\b/);
            }
        }
    });
});

describe('names from reads that were dropped', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('are not learned: an older answer that lands after a newer one leaves the newer name', async () => {
        vi.useFakeTimers();
        // Each answer's head comes at once and its body when the test sends it: the abort lands mid-body,
        // which neither fetch nor the body reader notices once the body has started.
        const answers: ((goal: string) => void)[] = [];
        const connection: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: () => {
                const body = new ReadableStream<Uint8Array>({
                    start: (controller) => {
                        answers.push((goal) => {
                            const work = {
                                tasks: [
                                    {
                                        id: 't-1',
                                        parent: null,
                                        state: 'running',
                                        kind: null,
                                        goal,
                                        label: 'Main',
                                        account: null,
                                        updated: 1,
                                    },
                                ],
                                profiles: [],
                                kinds: [],
                                now: 1,
                            };
                            controller.enqueue(new TextEncoder().encode(JSON.stringify(work)));
                            controller.close();
                        });
                    },
                });
                return Promise.resolve(new Response(body));
            },
        };
        const data = createFactoryData(connection);
        const stop = data.work.subscribe(() => {});
        await vi.advanceTimersByTimeAsync(0);
        stop();
        data.work.subscribe(() => {});
        await vi.advanceTimersByTimeAsync(0);
        expect(answers).toHaveLength(2);
        answers[1]?.('Newer goal');
        await vi.advanceTimersByTimeAsync(0);
        answers[0]?.('Older goal');
        await vi.advanceTimersByTimeAsync(0);
        expect(data.names.displayName('task', 't-1')).toBe('Newer goal');
    });
});

describe('a goal that is itself an id', () => {
    it('names nothing, even past the length where it would be cut', () => {
        const hex = 'ab12'.repeat(16);
        expect(taskName(hex)).toBeNull();
        const book = createNameBook();
        LEARN.work(
            book,
            readWork({
                tasks: [
                    {
                        id: 't-9',
                        parent: null,
                        state: 'running',
                        kind: null,
                        goal: hex,
                        label: 'Main',
                        account: null,
                        updated: 1,
                    },
                ],
                profiles: [],
                kinds: [],
                now: 1,
            }),
        );
        LEARN.waiting(
            book,
            readWaiting({
                items: [
                    {
                        type: 'question',
                        task: 't-8',
                        goal: hex,
                        account: null,
                        label: 'Main',
                        chat: false,
                        text: '',
                        more: false,
                        at: 1,
                        question: 'q',
                    },
                ],
                now: 1,
            }),
        );
        expect(book.displayName('task', 't-9')).toBe('a task');
        expect(book.displayName('task', 't-8')).toBe('a task');
    });
});

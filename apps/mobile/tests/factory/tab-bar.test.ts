import { createElement as h, type ReactNode } from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { loadWord, machineRowLine, machineSessions } from '../../src/factory/capacity-view';
import type { NeedsYouCard } from '../../src/factory/inbox-view';
import type { SessionRow } from '../../src/factory/sessions-view';
import { INBOX_SHOW, showCards, showRows } from '../../src/factory/tab-bar-view';
import type { Machine } from '../../src/net/factory/machines';
import type { WorkList, WorkTask } from '../../src/net/factory/work';

// The Factory tab roots' bars (board I1, S1, P1, C1): the avatar, ⊕ and a filter over what the tab read; and
// C1's machine rows.

const card = (type: string, extra: Record<string, unknown> = {}) => ({ type, ...extra }) as unknown as NeedsYouCard;
const row = (key: string, tone: SessionRow['tone']) => ({ key, tone }) as unknown as SessionRow;

describe("a tab's filter", () => {
    const cards = [
        card('question'),
        card('approval', { interactive: false }),
        card('approval', { interactive: true, questions: [{ question: 'Which?' }] }),
        card('approval', { interactive: true, questions: null }),
        card('session'),
        card('signin'),
    ];

    it("shows Needs you's cards of one kind, a session's own question among the questions", () => {
        expect(showCards(cards, 'all')).toHaveLength(6);
        expect(showCards(cards, 'questions')).toEqual([cards[0], cards[2]]);
        expect(showCards(cards, 'approvals')).toEqual([cards[1], cards[3]]);
        expect(showCards(cards, 'sessions')).toEqual([cards[4]]);
        expect(showCards(cards, 'signins')).toEqual([cards[5]]);
        expect(INBOX_SHOW.map((choice) => choice.label)).toEqual([
            'Everything',
            'Questions',
            'Approvals',
            'Sessions',
            'Sign-ins',
        ]);
    });

    it("shows Sessions' rows in one state", () => {
        const rows = [row('a', 'working'), row('b', 'waiting'), row('c', 'quiet')];
        expect(showRows(rows, 'all')).toEqual(rows);
        expect(showRows(rows, 'waiting').map((r) => r.key)).toEqual(['b']);
    });
});

describe("C1's machine rows", () => {
    const machine = (over: Partial<Machine> = {}): Machine => ({
        id: 'local',
        label: null,
        state: 'ok',
        load5: 6,
        cores: 24,
        memoryUsed: 0.5,
        gatesRunning: 1,
        gatesQueued: null,
        readAt: 0,
        ...over,
    });
    const task = (id: string, state: string) => ({ id, state }) as WorkTask;
    const work = {
        tasks: [task('t-1', 'running'), task('t-2', 'waiting'), task('t-3', 'queued'), task('t-4@rog', 'running')],
    } as unknown as WorkList;

    it('counts the sessions on each machine by the machine its task id names', () => {
        expect(machineSessions(machine(), work)).toBe(2);
        expect(machineSessions(machine({ id: 'rog' }), work)).toBe(1);
        expect(machineSessions(machine(), null)).toBeNull();
    });

    it('says its sessions and its load in a word, and why not when it does not answer', () => {
        expect(machineRowLine(machine(), 3, 0)).toBe('3 sessions · load OK');
        expect(machineRowLine(machine({ load5: 21 }), 1, 0)).toBe('1 session · load busy');
        expect(machineRowLine(machine({ load5: 30 }), null, 0)).toBe('overloaded');
        expect(machineRowLine(machine({ cores: null }), 0, 0)).toBe('0 sessions · Load 6.0');
        expect(machineRowLine(machine({ state: 'unreachable', readAt: null }), 2, 0)).toBe('Unreachable');
        expect(loadWord(machine({ load5: null }))).toBeNull();
    });
});

const bars: unknown[] = [];
vi.mock('../../src/navigation/native-bar', () => ({ useNativeBar: (bar: unknown) => bars.push(bar) }));
vi.mock('../../src/live/scope-context', () => ({ useHasWorkspaceScope: () => false, useWorkspaceScope: () => null }));
vi.mock('../../src/screens/action-menu', () => ({ useActionMenu: () => ({ open: vi.fn(), element: null }) }));
vi.mock('../../src/screens/sign-out-ask', () => ({ askThenSignOut: vi.fn() }));
vi.mock('../../src/screens/workspace-logo', () => ({
    WorkspaceLogo: () => h('logo'),
    useWorkspaceLogoPath: () => null,
}));
vi.mock('../../src/shell/account', () => ({ workspaceName: () => 'Ingenio' }));
vi.mock('../../src/factory/phone-ui', () => ({
    TapAvatar: ({ children }: { children: ReactNode }) => h('avatar', null, children),
}));

const { useTabRootBar } = await import('../../src/factory/tab-bar');

describe("a tab root's bar", () => {
    it('leads with the avatar, then ⊕ at the end and the filter beside it, its choice checked', () => {
        const onChange = vi.fn();
        const add = vi.fn();
        function Root() {
            useTabRootBar({
                add: { id: 'inbox-new', label: 'New session', onPress: add },
                filter: { id: 'inbox', label: 'Show', choices: INBOX_SHOW, value: 'approvals', onChange },
            });
            return null;
        }
        bars.length = 0;
        act(() => {
            create(h(Root));
        });
        const bar = bars.at(-1) as {
            left: { id: string }[];
            right: {
                id: string;
                onPress: () => void;
                menu?: { actions: { name: string; checked: boolean }[]; onAction: (name: string) => void };
            }[];
        };
        expect(bar.left.map((item) => item.id)).toEqual(['factory-workspace']);
        expect(bar.right.map((item) => item.id)).toEqual(['inbox-new', 'inbox-filter']);
        bar.right[0]!.onPress();
        expect(add).toHaveBeenCalled();
        const menu = bar.right[1]!.menu!;
        expect(menu.actions.filter((action) => action.checked).map((action) => action.name)).toEqual(['approvals']);
        menu.onAction('questions');
        expect(onChange).toHaveBeenCalledWith('questions');
    });

    it('has only the avatar on a tab with no button to show', () => {
        function Root() {
            useTabRootBar({});
            return null;
        }
        bars.length = 0;
        act(() => {
            create(h(Root));
        });
        expect(bars.at(-1)).toMatchObject({ left: [{ id: 'factory-workspace' }], right: [] });
    });
});

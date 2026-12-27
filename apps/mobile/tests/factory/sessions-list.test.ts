import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { fixtureAnswers } from '../../src/factory/dev/fixture-broker';
import { readSessions } from '../../src/net/factory/sessions';
import { readWaiting } from '../../src/net/factory/waiting';
import { readWork } from '../../src/net/factory/work';

// Sessions as the board draws it (L2, S1; factory-328): a plain list on the page, each row bare, with a
// hairline above every row but the first, Stop rows included. Socio's components are plain elements,
// the lists are the fixture broker's.

const NOW = Date.UTC(2026, 11, 24, 9, 41);
const answers = fixtureAnswers(NOW);
const read = readWork(answers.work);
// One open task the phone may not open, so a Stop row sits in the list too (sessions-view.ts).
const work = { ...read, tasks: [...read.tasks, { ...read.tasks[0]!, id: 't-hidden', chat: false, open: true }] };
const ready = (list: unknown) => () => ({ state: { kind: 'ready', list }, refresh: () => Promise.resolve() });

// The bar's filter as the screen last set it (socio-222).
const bars = vi.hoisted(() => [] as { filter?: { value: string; onChange: (value: string) => void } }[]);
vi.mock('../../src/factory/tab-bar', () => ({
    useTabRootBar: (bar: (typeof bars)[number]) => {
        bars.push(bar);
    },
}));
vi.mock('../../src/factory/use-work', () => ({ useWork: ready(work) }));
vi.mock('../../src/factory/use-sessions', () => ({ useSessions: ready(readSessions(answers.sessions)) }));
vi.mock('../../src/factory/use-waiting', () => ({ useWaiting: ready(readWaiting(answers.waiting)) }));
// The shared session avatar draws with the theme's native colors: its look is what these tests check.
vi.mock('../../src/factory/session-avatar', () => ({
    SessionAvatar: ({ look, surface, testID }: { look: unknown; surface?: string; testID?: string }) =>
        h('avatar', { look, surface, testID }),
}));
vi.mock('../../src/factory/connection', () => ({
    useConnection: () => ({ origin: 'https://factory.example', fetch: vi.fn(), headers: () => ({}) }),
}));
vi.mock('../../src/factory/failure-banners', () => ({ FailureBanners: () => null }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock('../../src/navigation/native-bar', () => ({ useNativeBar: () => {} }));
vi.mock('react-native', () => ({ View: (props: Record<string, unknown>) => h('view', props) }));
vi.mock('../../src/theme/native-colors', () => ({ useToneColor: (tone: string) => `tone:${tone}` }));
vi.mock('../../src/ui', () => ({
    Banner: ({ children }: { children: ReactNode }) => h('banner', null, children),
    Text: ({
        children,
        tone,
        style,
        className,
    }: {
        children: ReactNode;
        tone?: string;
        style?: unknown;
        className?: string;
    }) => h('text', { tone, style, className }, children),
    Screen: ({ children }: { children: ReactNode }) => h('screen', null, children),
    RowSeparator: (props: Record<string, unknown>) => h('separator', props),
    usePullToRefresh: () => undefined,
}));
vi.mock('../../src/factory/phone-ui', () => ({
    SectionTitle: ({ children }: { children: ReactNode }) => h('text', null, children),
    FactoryButton: (props: Record<string, unknown>) => h('button', props),
    TapRow: ({ children, ...props }: { children: ReactNode }) => h('tap-row', props, children),
    TapChip: (props: Record<string, unknown>) => h('chip', props),
}));
const { SessionsScreen } = await import('../../src/factory/sessions-screen');

describe('the Sessions list (factory-328)', () => {
    it("puts the shared avatar on every row: a session's project letter and agent badge, none when not known", () => {
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(h(SessionsScreen));
        });
        const avatars = tree.root.findAll((node) => (node.type as unknown) === 'avatar');
        const looks = new Map(avatars.map((node) => [node.props.testID as string, node.props]));
        expect(avatars.every((node) => node.props.surface === 'screen')).toBe(true);
        expect(looks.get('sessions-session:s-1-avatar')?.look).toMatchObject({
            letter: 'S',
            badge: { icon: 'sparkle', tone: 'orange' },
        });
        expect(looks.get('sessions-session:s-3-avatar')?.look).toMatchObject({
            letter: 'E',
            badge: { icon: 'terminal', tone: 'sky' },
        });
        // Each row's label says the agent its badge shows, which screen readers don't see there (Sol r1 on #518).
        const label = (key: string) =>
            tree.root.find((node) => node.props.testID === `sessions-${key}` && (node.type as unknown) === 'tap-row')
                .props.label as string;
        expect(label('session:s-3')).toContain('. Codex.');
        expect(label('session:s-1')).toContain('. Claude.');
        expect(label('session:s-4')).not.toMatch(/\. (Claude|Codex)\./);
        // No harness in the push: the avatar, its own letter, no badge.
        expect(looks.get('sessions-session:s-4-avatar')?.look).toMatchObject({ letter: 'D', badge: null });
        // A task row too, with its goal's letter and no badge (the work list names no agent).
        const tasks = avatars.filter((node) => String(node.props.testID).startsWith('sessions-task:'));
        expect(tasks.length).toBeGreaterThan(0);
        expect(tasks.every((node) => (node.props.look as { badge: unknown }).badge === null)).toBe(true);
    });

    it('is a plain list: bare rows, a hairline above each but the first, Stop rows too (board L2, S1)', () => {
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(h(SessionsScreen));
        });
        const list = tree.root.find(
            (node) => (node.type as unknown) === 'view' && node.props.testID === 'sessions-list',
        );
        // Each row in order: a tap row's own flags, or a Stop row's hairline (it draws its own).
        const rows = list.children
            .filter((child): child is ReactTestRenderer['root'] => typeof child !== 'string')
            // A component's own node holds its drawn element: look at that.
            .map((row) => {
                let host = row;
                while (typeof host.type !== 'string' && typeof host.children[0] !== 'string' && host.children[0]) {
                    host = host.children[0];
                }
                return host;
            })
            .map((row) =>
                (row.type as unknown) === 'tap-row'
                    ? { kind: 'tap', bare: row.props.bare, separated: row.props.separated, inset: row.props.inset }
                    : {
                          kind: 'stop',
                          separated: row.findAll((node) => (node.type as unknown) === 'separator').length === 1,
                      },
            );
        expect(rows.length).toBeGreaterThan(3);
        expect(rows.map((row) => row.separated)).toEqual(rows.map((_, index) => index > 0));
        for (const row of rows.filter((each) => each.kind === 'tap')) {
            expect(row).toMatchObject({ bare: true, inset: 0 });
        }
        // The task the phone may not open has its Stop row in the same list.
        expect(rows.some((row) => row.kind === 'stop')).toBe(true);
    });

    it("draws each row's state in its color after a dot of it (board S1)", () => {
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(h(SessionsScreen));
        });
        const stateOf = (key: string) => {
            const node = tree.root.find((candidate) => candidate.props.testID === `sessions-${key}-state`);
            const dot = node.find((candidate) => candidate.props.testID === `sessions-${key}-dot`);
            const text = node.find((candidate) => (candidate.type as unknown) === 'text');
            return { words: text.props.children, tone: text.props.tone, style: text.props.style, dot };
        };
        // Waiting on you: amber, the words and the dot.
        const waiting = stateOf('session:s-1');
        expect(waiting.words).toBe('Waiting on you');
        expect(waiting.style).toEqual({ color: 'tone:amber' });
        expect(waiting.dot.props.style).toEqual({ backgroundColor: 'tone:amber' });
        // Working: teal (the primary color).
        const working = stateOf('session:s-2');
        expect(working).toMatchObject({ words: 'Working', tone: 'primary', style: undefined });
        expect(working.dot.props.className).toContain('bg-primary');
        // At rest: gray (a finished task; docs-search's form waits in the Inbox, so it waits on you: socio-222).
        const idle = stateOf('task:t-ada-4');
        expect(idle).toMatchObject({ words: 'Done', tone: 'muted' });
        expect(stateOf('session:s-4').words).toBe('Waiting on you');
        expect(idle.dot.props.className).toContain('bg-muted-foreground');
        // A long reason wraps beside the dot, which keeps its size (Sol r1 on #481).
        const parked = tree.root.find((candidate) => candidate.props.testID === 'sessions-task:t-ada-5-state');
        const words = parked.find((candidate) => (candidate.type as unknown) === 'text');
        expect(words.props.children).toBe('Parked: the 5-hour limit');
        expect(words.props.className).toBe('min-w-0 flex-1');
        expect(idle.dot.props.className).toContain('shrink-0');
        // The dot is decoration: a screen reader reads the words.
        expect(idle.dot.props.accessibilityElementsHidden).toBe(true);
    });
});

describe('the Sessions filter on the screen (socio-222)', () => {
    it('says which filter is on and how many it shows, narrows the rows, and goes back to everything in one tap', () => {
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(h(SessionsScreen));
        });
        const rowKeys = () =>
            tree.root
                .findAll((node) => (node.type as unknown) === 'tap-row')
                .map((node) => node.props.testID as string);
        const heading = () =>
            tree.root.findAll(
                (node) => (node.type as unknown) === 'view' && node.props.testID === 'sessions-filter-on',
            );
        const everything = rowKeys();
        expect(heading()).toHaveLength(0);
        act(() => {
            bars.at(-1)!.filter!.onChange('attention');
        });
        expect(bars.at(-1)!.filter!.value).toBe('attention');
        const waiting = rowKeys();
        expect(waiting.length).toBeGreaterThan(0);
        expect(waiting.length).toBeLessThan(everything.length);
        const [shown] = heading();
        const words = shown!.find((node) => (node.type as unknown) === 'text');
        expect(words.props.children).toBe(`Waiting on you · ${waiting.length}`);
        const clear = shown!.find((node) => (node.type as unknown) === 'chip');
        expect(clear.props.label).toBe('Show everything');
        act(() => {
            (clear.props.onPress as () => void)();
        });
        expect(bars.at(-1)!.filter!.value).toBe('all');
        expect(heading()).toHaveLength(0);
        expect(rowKeys()).toEqual(everything);
    });
});

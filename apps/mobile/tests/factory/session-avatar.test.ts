import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { projectTone } from '../../src/factory/backlog-view';
import { agentWords, avatarLook, sessionAvatar } from '../../src/factory/session-avatar-view';

// The one session avatar (board S1's `.c-av` and `.c-agent`): the project's letter in its tone, and the agent's
// badge at its lower right, Claude's star on orange or Codex's prompt on sky; no badge for an agent not known.

describe("a session avatar's look", () => {
    it("takes the project badge's letter and the project's tone, else the name's", () => {
        const socio = { id: 'p', name: 'socio', letter: 's' };
        expect(avatarLook(socio, 'factory-app', null)).toEqual({
            letter: 'S',
            tone: projectTone('socio'),
            badge: null,
        });
        expect(avatarLook(null, 'factory-app', null)).toEqual({
            letter: 'F',
            tone: projectTone('factory-app'),
            badge: null,
        });
        expect(avatarLook(null, '  42 docs', null).letter).toBe('4');
        expect(avatarLook(null, '—', null).letter).toBe('?');
        // A list kept from before these fields (undefined) reads as not known.
        expect(avatarLook(undefined, 'gates', undefined)).toEqual({
            letter: 'G',
            tone: projectTone('gates'),
            badge: null,
        });
    });

    it("gives Claude and Codex their badges, and an agent it doesn't know none", () => {
        expect(avatarLook(null, 'x', 'claude').badge).toEqual({
            icon: 'sparkle',
            tone: 'orange',
            filled: true,
            name: 'Claude',
        });
        expect(avatarLook(null, 'x', 'codex').badge).toEqual({
            icon: 'terminal',
            tone: 'sky',
            filled: false,
            name: 'Codex',
        });
        expect(avatarLook(null, 'x', 'gemini').badge).toBeNull();
        // Names an object inherits are agents it doesn't know too, never a badge (Sol r1 on #518).
        for (const inherited of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
            expect(avatarLook(null, 'x', inherited).badge, inherited).toBeNull();
        }
        expect(agentWords(avatarLook(null, 'x', 'codex'))).toBe('Codex');
        expect(agentWords(avatarLook(null, 'x', null))).toBeNull();
        expect(
            sessionAvatar({
                id: 's',
                name: 'docs',
                label: 'Ada',
                account: null,
                harness: 'codex',
                project: { id: 'p', name: 'erden', letter: 'E' },
                state: 'idle',
                since: null,
                text: '',
                more: false,
                reply: false,
                undelivered: [],
            }),
        ).toEqual({ letter: 'E', tone: projectTone('erden'), badge: avatarLook(null, 'x', 'codex').badge });
    });
});

vi.mock('react-native', () => ({ View: (props: Record<string, unknown>) => h('view', props) }));
// iOS's system colors are objects (PlatformColor), not strings: the mocks hand them over in that shape.
const { PAGE, CARD } = vi.hoisted(() => ({
    PAGE: { semantic: ['systemBackground'] },
    CARD: { semantic: ['secondarySystemGroupedBackground'] },
}));
vi.mock('../../src/theme/native-colors', () => ({
    useToneColor: (tone: string) => `tone:${tone}`,
    useColorValue: (token: string) => (token === 'screen' ? PAGE : { token }),
}));
vi.mock('../../src/theme/scheme', () => ({ useScheme: () => 'dark' }));
vi.mock('../../src/ui', () => ({
    AppSymbol: (props: Record<string, unknown>) => h('symbol', props),
    Text: ({ children, ...props }: { children: ReactNode }) => h('text', props, children),
    useCardSurface: () => ({ backgroundColor: CARD }),
}));
const { AVATAR_PT, SessionAvatar } = await import('../../src/factory/session-avatar');

const draw = (element: ReturnType<typeof h>) => {
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(element);
    });
    return tree;
};

describe('the session avatar', () => {
    it("draws the board's sizes: 52 pt round, a 20 pt letter, a 22 pt badge 3 pt past its corner in a 2.5 pt ring", () => {
        const look = avatarLook({ id: 'p', name: 'socio', letter: 'S' }, 'x', 'claude');
        const tree = draw(h(SessionAvatar, { look, surface: 'card', testID: 'a' }));
        const views = tree.root.findAll((node) => (node.type as unknown) === 'view');
        const [outer, tile] = views;
        expect(AVATAR_PT).toBe(52);
        expect(outer!.props.style).toEqual({ width: 52, height: 52 });
        expect(tile!.props.style).toMatchObject({ width: 52, height: 52, borderRadius: 26 });
        const letter = tree.root.find((node) => (node.type as unknown) === 'text');
        expect(letter.props.variant).toBe('title3');
        expect(letter.props.weight).toBe('bold');
        expect(letter.props.style).toEqual({ color: `tone:${projectTone('socio')}` });
        expect(letter.props.children).toBe('S');
        const badge = tree.root.find((node) => node.props.testID === 'a-badge' && (node.type as unknown) === 'view');
        expect(badge.props.style).toMatchObject({
            position: 'absolute',
            right: -5.5,
            bottom: -5.5,
            width: 27,
            height: 27,
            borderRadius: 13.5,
            borderWidth: 2.5,
            borderColor: CARD,
        });
        const mark = tree.root.find((node) => (node.type as unknown) === 'symbol');
        expect(mark.props).toMatchObject({ name: 'sparkle', size: 12, filled: true, color: { value: 'tone:orange' } });
    });

    it('rings the badge in the page color on the page, and draws no badge for an agent not known', () => {
        const onPage = draw(h(SessionAvatar, { look: avatarLook(null, 'gates', 'codex'), testID: 'a' }));
        const badge = onPage.root.find((node) => node.props.testID === 'a-badge' && (node.type as unknown) === 'view');
        expect(badge.props.style).toMatchObject({ borderColor: PAGE });
        const none = draw(h(SessionAvatar, { look: avatarLook(null, 'gates', 'gemini'), testID: 'a' }));
        expect(none.root.findAll((node) => node.props.testID === 'a-badge')).toEqual([]);
        expect(none.root.findAll((node) => (node.type as unknown) === 'symbol')).toEqual([]);
    });
});

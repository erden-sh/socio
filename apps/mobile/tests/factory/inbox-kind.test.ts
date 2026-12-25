import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { KIND_LOOK, KIND_WORD, resultLook } from '../../src/factory/inbox-view';
import { SIGNIN_WORD } from '../../src/factory/signin-view';
import { SYMBOLS } from '../../src/ui/symbols';

// The Inbox cards' kinds as board I1 draws them: an icon on a tile in the kind's tone and the word in
// that tone; a card its task left behind, quiet; a finished task's tile in the Finished row.

vi.mock('react-native', () => ({ View: (props: Record<string, unknown>) => h('view', props) }));
vi.mock('../../src/theme/native-colors', () => ({ useToneColor: (tone: string) => `tone:${tone}` }));
vi.mock('../../src/ui', () => ({
    Text: ({ children, ...props }: { children: ReactNode }) => h('text', props, children),
    ToneTile: (props: Record<string, unknown>) => h('tile', props),
}));

const { KindHead, ResultTile } = await import('../../src/factory/inbox-kind');

function draw(element: ReturnType<typeof h>) {
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(element);
    });
    return tree.root;
}

describe("each kind's look", () => {
    it("is I1's for a question and an approval, and a tone of its own for a session and a sign-in", () => {
        expect(KIND_LOOK).toEqual({
            question: { tone: 'amber', icon: 'message-circle-question' },
            approval: { tone: 'sky', icon: 'shield-check' },
            session: { tone: 'violet', icon: 'messages-square' },
            signin: { tone: 'mint', icon: 'key-round' },
        });
        const tones = Object.values(KIND_LOOK).map((look) => look.tone);
        expect(new Set(tones).size).toBe(tones.length);
        for (const look of Object.values(KIND_LOOK)) {
            expect(SYMBOLS[look.icon]).toBeDefined();
        }
    });

    it('is emerald for a finished task, rose for a failed one', () => {
        expect(resultLook({ state: 'done' })).toEqual({ tone: 'emerald', icon: 'circle-check' });
        expect(resultLook({ state: 'failed' })).toEqual({ tone: 'rose', icon: 'circle-alert' });
    });
});

describe("a card's first line", () => {
    const head = (quiet: boolean) =>
        draw(
            h(KindHead, {
                look: KIND_LOOK.question,
                word: KIND_WORD.question,
                who: 'Factory Mobile · Factory',
                corner: h('text', null, '4 min'),
                quiet,
            }),
        );

    it("draws the kind's tile on the card, its word in the kind's tone, who it's from and the corner", () => {
        const root = head(false);
        expect(root.find((node) => (node.type as unknown) === 'tile').props).toMatchObject({
            tone: 'amber',
            icon: 'message-circle-question',
            surface: 'card',
            size: 26,
        });
        const words = root.findAll((node) => (node.type as unknown) === 'text');
        expect(words.map((node) => node.props.children)).toEqual(['Question', 'Factory Mobile · Factory', '4 min']);
        expect(words[0]!.props.style).toEqual({ color: 'tone:amber' });
    });

    it('is quiet for a card its task left behind: a slate tile, the word muted', () => {
        const root = head(true);
        expect(root.find((node) => (node.type as unknown) === 'tile').props.tone).toBe('slate');
        const word = root.findAll((node) => (node.type as unknown) === 'text')[0]!;
        expect(word.props).toMatchObject({ tone: 'muted', style: undefined });
    });

    it("leads a Finished row with the result's 32 pt tile", () => {
        const tile = draw(h(ResultTile, { look: resultLook({ state: 'failed' }) })).find(
            (node) => (node.type as unknown) === 'tile',
        );
        expect(tile.props).toMatchObject({ tone: 'rose', icon: 'circle-alert', size: 32 });
    });

    it('names a sign-in by its own word', () => {
        expect(SIGNIN_WORD).toBe('Sign-in');
    });
});

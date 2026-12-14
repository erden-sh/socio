import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { fixtureAnswers } from '../../src/factory/dev/fixture-broker';
import { readWaiting } from '../../src/net/factory/waiting';

// A question in the chat: when it was asked, and no reply box once its task has ended (a done task's
// question the broker kept open read "Waiting on you" on the owner's phone, 2026-12-11).

vi.mock('react-native', () => ({ View: ({ children }: { children: ReactNode }) => h('view', null, children) }));
vi.mock('../../src/ui', () => ({
    Banner: ({ children }: { children: ReactNode }) => h('banner', null, children),
    Text: ({ children, testID }: { children: ReactNode; testID?: string }) => h('text', { testID }, children),
}));
vi.mock('../../src/factory/phone-ui', () => ({
    FactoryCard: (props: Record<string, unknown>) => h('factory-card', props),
    FactoryButton: ({ label }: { label: string }) => h('button', { label }),
    FactoryField: ({ label }: { label: string }) => h('field', { label }),
}));

const { askedLine, QuestionPanel } = await import('../../src/factory/question-panel');

const NOW = Date.UTC(2026, 11, 11, 9, 41);
const waiting = readWaiting(fixtureAnswers(NOW).waiting);
const connection = { fetch: vi.fn() } as never;

const render = (ended: boolean) => {
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(
            h(QuestionPanel, {
                connection,
                task: 't-ada-4',
                id: 'q-3',
                text: 'I cannot read the brief. Where is it?',
                asked: askedLine(waiting, 't-ada-4', 'q-3'),
                ended,
                done: async () => {},
            }),
        );
    });
    return tree.root;
};

describe("a chat's question", () => {
    it('says when it was asked, from the waiting list, or nothing when the list lacks it', () => {
        expect(askedLine(waiting, 't-ada-4', 'q-3')).toBe('Asked 14 h ago');
        expect(askedLine(waiting, 't-ada-1', 'q-1')).toBe('Asked 4 min ago');
        expect(askedLine(waiting, 't-ada-4', 'q-9')).toBe(null);
        expect(askedLine(null, 't-ada-4', 'q-3')).toBe(null);
    });

    it('offers no reply once its task has ended, and says it went unanswered', () => {
        const ended = render(true);
        expect(ended.findAllByType('field' as never)).toHaveLength(0);
        expect(ended.findAllByType('button' as never)).toHaveLength(0);
        expect(ended.findByProps({ testID: 'question-q-3-ended' }).props.children).toBe('Task ended, not answered');
        expect(ended.findByProps({ testID: 'question-q-3-asked' }).props.children).toBe('Asked 14 h ago');
    });

    it('keeps the reply box while its task runs', () => {
        const open = render(false);
        expect(open.findAllByType('field' as never)).toHaveLength(1);
        expect(open.findAllByType('button' as never)).toHaveLength(1);
        expect(open.findAllByProps({ testID: 'question-q-3-ended' })).toHaveLength(0);
    });
});

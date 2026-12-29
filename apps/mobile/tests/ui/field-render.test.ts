import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

// Which fields let a swipe that starts on them scroll what they are in: iOS's
// ones that are as tall as their text. React Native's views are host elements.

const native = vi.hoisted(() => ({ os: 'ios' }));
vi.mock('react-native', () => ({
    View: (props: Record<string, unknown>): ReactNode => h('View', props),
    TextInput: (props: Record<string, unknown>): ReactNode => h('TextInput', props),
    Platform: {
        get OS() {
            return native.os;
        },
    },
    useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
}));
vi.mock('../../src/theme/scheme', () => ({ useColors: () => ({}), useScheme: () => 'light' }));
vi.mock('../../src/ui/text', () => ({ Text: 'Text' }));
vi.mock('../../src/ui/use-announcement', () => ({ useAnnouncement: () => {} }));

const { Field } = await import('../../src/ui/field');

describe('a field’s own scrolling', () => {
    it.each([
        ['ios', 'one as tall as its text', { multiline: true }, false],
        ['ios', 'one that stops at three lines', { multiline: true, numberOfLines: 3 }, undefined],
        ['ios', 'a one-line one', {}, undefined],
        ['android', 'one as tall as its text', { multiline: true }, undefined],
    ])('on %s, %s', (os, _name, props, scrolls) => {
        Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
        native.os = os;
        let tree!: ReactTestRenderer;
        act(() => {
            tree = create(h(Field, { label: 'Note', ...props }));
        });
        expect(tree.root.findByType('TextInput' as never).props.scrollEnabled).toBe(scrolls);
        act(() => tree.unmount());
    });
});

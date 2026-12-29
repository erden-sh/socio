import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';

import { useAnnouncement } from '../../src/ui/use-announcement';

// A message said again with the same words: only when what the person did ended in them once more.

const said = vi.hoisted(() => [] as string[]);
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('../../src/ui/announce', () => ({ announce: (text: string) => said.push(text) }));

function Says({ words, again }: { words: string | undefined; again: number }) {
    useAnnouncement(words, { onAppear: true, shown: false, again });
    return null;
}

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    said.length = 0;
});

it('says the same words again for another pull, and not for a render', () => {
    let root!: ReactTestRenderer;
    const show = (words: string | undefined, again: number) =>
        act(() => (root ? root.update(h(Says, { words, again })) : void (root = create(h(Says, { words, again })))));
    show(undefined, 0);
    show('Figures from 12:37 PM.', 1);
    show('Figures from 12:37 PM.', 1);
    expect(said).toEqual(['Figures from 12:37 PM.']);
    show('Figures from 12:37 PM.', 2);
    expect(said).toHaveLength(2);
    act(() => root.unmount());
});

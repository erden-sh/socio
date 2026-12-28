import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import type { ResourceState } from '../../src/net/factory/resource';
import { NOT_ANSWERED } from '../../src/net/factory/waiting';

// Owner, build 6023: a read that failed for a while is a quiet line with Retry over what still shows, never red,
// and never a server's words for its admins; a lasting refusal stays red, in plain words.

vi.mock('../../src/ui', () => ({
    Banner: (props: { children: ReactNode; tone: string; action?: { label: string; onPress: () => void } }) =>
        h('banner', { tone: props.tone, action: props.action }, props.children),
}));

const { FailureBanners } = await import('../../src/factory/failure-banners');

function render(states: readonly ResourceState<unknown>[]) {
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(h(FailureBanners, { states }));
    });
    return tree.root.findAllByType('banner' as never).map((node) => ({
        tone: node.props.tone as string,
        text: node.props.children as string,
        action: node.props.action as { label: string; onPress: () => void } | undefined,
    }));
}

describe("a screen's failure banners", () => {
    it('show a temporary failure as an info line whose Retry reads again', () => {
        const retry = vi.fn(() => Promise.resolve());
        const [banner, ...rest] = render([
            { kind: 'failed', message: NOT_ANSWERED, list: 1, readAt: Date.now(), temporary: true, retry },
        ]);
        expect(rest).toEqual([]);
        expect(banner).toMatchObject({ tone: 'info', text: "Couldn't refresh. Showing what was read just now." });
        expect(banner!.text).not.toMatch(/server logs|database/i);
        expect(banner!.action?.label).toBe('Retry');
        banner!.action!.onPress();
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('show a temporary failure with no way to read again without a Retry', () => {
        expect(render([{ kind: 'failed', message: NOT_ANSWERED, list: null, temporary: true }])).toEqual([
            { tone: 'info', text: "Couldn't load this just now.", action: undefined },
        ]);
    });

    it('keep a lasting refusal red, with no Retry', () => {
        expect(render([{ kind: 'failed', message: 'Sign in again.', list: null }])).toEqual([
            { tone: 'error', text: 'Sign in again.', action: undefined },
        ]);
    });
});

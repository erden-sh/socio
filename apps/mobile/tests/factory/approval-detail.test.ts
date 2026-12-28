import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { BrokerError } from '../../src/net/factory/waiting';

// An approval's whole request (approval-detail.tsx), shared by the Waiting card, the Inbox sheet, a chat's panel
// and a session's question sheet (Sol r1 on #524): a temporary failure is a quiet line whose Retry reads it again;
// a lasting one is red, in plain words; Approve stays off until it loads.

vi.mock('../../src/ui', () => ({
    Banner: (props: { children: ReactNode; tone: string; action?: { label: string; onPress: () => void } }) =>
        h('banner', { tone: props.tone, action: props.action }, props.children),
}));
const answers: (() => Promise<unknown>)[] = [];
const asked = vi.fn();
vi.mock('../../src/net/factory/waiting', async (original) => ({
    ...(await original<typeof import('../../src/net/factory/waiting')>()),
    loadApprovalDetail: (_connection: unknown, id: number) => {
        asked(id);
        return answers.shift()!();
    },
}));

const { DETAIL_NOT_LOADED, DetailFailure, useApprovalDetail } = await import('../../src/factory/approval-detail');
type Detail = ReturnType<typeof useApprovalDetail>;

const connection = { origin: 'https://factory.example', headers: () => ({}), fetch: vi.fn() };

async function mount(id: number | null) {
    const held: { now: Detail | null } = { now: null };
    const Probe = () => {
        const state = useApprovalDetail(connection, id);
        held.now = state;
        return h(DetailFailure, state);
    };
    let tree!: ReactTestRenderer;
    await act(async () => {
        tree = create(h(Probe));
    });
    return { held, tree };
}

const banners = (tree: ReactTestRenderer) =>
    tree.root.findAllByType('banner' as never).map((node) => ({
        tone: node.props.tone as string,
        text: node.props.children as string,
        action: node.props.action as { label: string; onPress: () => void } | undefined,
    }));

describe("an approval's whole request", () => {
    it('shows a temporary failure as a quiet line whose Retry reads it again, then the request', async () => {
        answers.push(
            () => Promise.reject(new BrokerError(503, 'The factory didn’t answer just now.')),
            () => Promise.resolve({ tool: 'Bash', input: {}, cwd: '/work' }),
        );
        const { held, tree } = await mount(7);
        expect(held.now!.detail).toMatchObject({ kind: 'failed', temporary: true });
        const [banner] = banners(tree);
        expect(banner).toMatchObject({ tone: 'info', text: DETAIL_NOT_LOADED });
        await act(async () => {
            banner!.action!.onPress();
        });
        expect(asked).toHaveBeenCalledTimes(2);
        expect(held.now!.detail).toMatchObject({ kind: 'ready', detail: { tool: 'Bash' } });
        expect(banners(tree)).toEqual([]);
    });

    it('shows a lasting failure in red, in plain words, with no Retry', async () => {
        answers.push(() => Promise.reject(new BrokerError(404, 'That approval is gone.')));
        const { tree } = await mount(8);
        expect(banners(tree)).toEqual([
            {
                tone: 'error',
                text: 'The full request could not be loaded, so it can only be denied. That approval is gone.',
                action: undefined,
            },
        ]);
    });

    it('reads nothing for an item that is not an approval', async () => {
        asked.mockClear();
        const { held } = await mount(null);
        expect(held.now!.detail).toEqual({ kind: 'none' });
        expect(asked).not.toHaveBeenCalled();
    });
});

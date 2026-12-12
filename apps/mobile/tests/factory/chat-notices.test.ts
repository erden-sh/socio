import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountsList } from '../../src/net/factory/accounts';
import type { ResourceState } from '../../src/net/factory/resource';
import type { WorkList } from '../../src/net/factory/work';

// Over a chat: every read it rests on that failed, and a parked note whose resume time comes only from
// an accounts read that answered this time (Sol r1 on #251).

vi.mock('../../src/ui', () => ({
    Banner: ({ children, tone }: { children: ReactNode; tone: string }) => h('banner', { tone }, children),
}));

const { ChatNotices } = await import('../../src/factory/chat-notices');

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const WORK = {
    now: NOW,
    kinds: [],
    profiles: [],
    tasks: [{ id: 't-ada-5', state: 'parked', parkReason: 'the 5-hour limit' }],
} as unknown as WorkList;
const ACCOUNTS = {
    now: NOW,
    accounts: [{ parked: [{ task: 't-ada-5', reason: 'limit', until: (NOW + 47 * MIN) / 1000 }] }],
} as unknown as AccountsList;
const OK: ResourceState<unknown> = { kind: 'loading' };
const unreachable = <T>(list: T, readAt: number): ResourceState<T> => ({
    kind: 'failed',
    message: 'The factory could not be reached.',
    list,
    readAt,
    unreachable: true,
});

const banners = (work: ResourceState<WorkList>, accounts: ResourceState<AccountsList>) => {
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(h(ChatNotices, { task: 't-ada-5', chat: OK, work, accounts }));
    });
    return tree.root
        .findAll((node) => (node.type as unknown) === 'banner')
        .map((node) => [node.props.tone, String(node.props.children)]);
};

describe("a chat's notices", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('says when it resumes from an accounts read that answered', () => {
        expect(banners({ kind: 'ready', list: WORK }, { kind: 'ready', list: ACCOUNTS })).toEqual([
            ['warning', 'Parked: the 5-hour limit. It resumes in 47 min.'],
        ]);
    });

    it("drops the resume time and says so when the accounts read failed, though the chat's answered", () => {
        expect(banners({ kind: 'ready', list: WORK }, unreachable(ACCOUNTS, NOW - 60 * MIN))).toEqual([
            ['warning', 'Offline. Showing what was read 1 h ago.'],
            ['warning', 'Parked: the 5-hour limit.'],
        ]);
    });

    it('says a failed work read, which the bar and the note rest on', () => {
        expect(banners(unreachable(WORK, NOW - 5 * MIN), { kind: 'ready', list: ACCOUNTS })).toEqual([
            ['warning', 'Offline. Showing what was read 5 min ago.'],
            ['warning', 'Parked: the 5-hour limit. It resumes in 47 min.'],
        ]);
    });

    it("leaves a failed accounts read out of a chat that isn't parked", () => {
        const running = {
            ...WORK,
            tasks: [{ id: 't-ada-5', state: 'running', parkReason: null }],
        } as unknown as WorkList;
        expect(banners({ kind: 'ready', list: running }, unreachable(ACCOUNTS, NOW - 5 * MIN))).toEqual([]);
    });
});

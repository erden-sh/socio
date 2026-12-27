import { describe, expect, it } from 'vitest';

import { createPresentedInbox, type NotificationLike } from '../../src/platform/presented-inbox';

// iOS's inbox read from the delivered notifications' `userInfo.socio` (socio-225: the build has no app
// group, so the extension writes no inbox files).

const ACME = 'ws-acme';

function note(identifier: string, date: number, socio?: unknown): NotificationLike {
    return {
        date,
        request: {
            identifier,
            content: { data: {} },
            trigger: { type: 'push', payload: socio === undefined ? {} : { socio } },
        } as NotificationLike['request'],
    };
}

describe('the presented inbox', () => {
    it('reads each delivered target, oldest first, and skips notifications without one', async () => {
        const presented = [
            note('b', 20, { workspaceId: ACME, link: '/chats/2', tag: '2' }),
            note('generic', 15),
            note('a', 10, { workspaceId: ACME, link: '/', tag: null }),
        ];
        const inbox = createPresentedInbox({ presented: async () => presented });
        expect(await inbox.read()).toEqual({
            entries: [
                { id: 'a', workspaceId: ACME, link: '/', tag: null, receivedAt: 10 },
                { id: 'b', workspaceId: ACME, link: '/chats/2', tag: '2', receivedAt: 20 },
            ],
            unreadable: [],
        });
    });

    it('reads a handled entry no more in this launch, though it stays delivered', async () => {
        const presented = [note('a', 10, { workspaceId: ACME, link: '/chats/1', tag: '1' })];
        const inbox = createPresentedInbox({ presented: async () => presented });
        await inbox.remove(['a']);
        expect((await inbox.read()).entries).toEqual([]);
    });

    it('takes a notification that came in front, presented or not, once', async () => {
        let presented: NotificationLike[] = [];
        const inbox = createPresentedInbox({ presented: async () => presented });
        const came = note('c', 30, { workspaceId: ACME, link: '/chats/3', tag: '3' });
        inbox.receive(came);
        expect((await inbox.read()).entries.map((entry) => entry.id)).toEqual(['c']);
        presented = [came];
        expect((await inbox.read()).entries.map((entry) => entry.id)).toEqual(['c']);
        await inbox.remove(['c']);
        inbox.receive(came);
        expect((await inbox.read()).entries).toEqual([]);
    });
});

import { describe, expect, it } from 'vitest';

import { createPresentedInbox, type NotificationLike } from '../../src/platform/presented-inbox';
import { createInboxDrain, type InboxPulls } from '../../src/push/inbox';

// iOS's inbox read from the delivered notifications' `userInfo.socio` (socio-225: the build has no app
// group, so the extension writes no inbox files). expo-notifications' iOS record gives `date` in seconds.

const ACME = 'ws-acme';
const BETA = 'ws-beta';

function note(identifier: string, seconds: number, socio?: unknown): NotificationLike {
    return {
        date: seconds,
        request: {
            identifier,
            content: { data: {} },
            trigger: { type: 'push', payload: socio === undefined ? {} : { socio } },
        } as NotificationLike['request'],
    };
}

describe('the presented inbox', () => {
    it('reads each delivered target, oldest first, in ms, and skips notifications without one', async () => {
        const presented = [
            note('b', 20, { workspaceId: ACME, link: '/chats/2', tag: '2' }),
            note('generic', 15),
            note('a', 10, { workspaceId: ACME, link: '/', tag: null }),
        ];
        const inbox = createPresentedInbox({ presented: async () => presented });
        expect(await inbox.read()).toEqual({
            entries: [
                { id: 'a', workspaceId: ACME, link: '/', tag: null, receivedAt: 10_000 },
                { id: 'b', workspaceId: ACME, link: '/chats/2', tag: '2', receivedAt: 20_000 },
            ],
            unreadable: [],
        });
    });

    it('reads a handled entry no more in this launch, though it stays delivered', async () => {
        const presented = [note('a', 10, { workspaceId: ACME, link: '/chats/1', tag: '1' })];
        const inbox = createPresentedInbox({ presented: async () => presented });
        await inbox.read();
        await inbox.remove(['a']);
        expect((await inbox.read()).entries).toEqual([]);
    });

    it('takes a notification that came in front or was tapped, presented or not, once', async () => {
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

    it("keeps another workspace's entry after its notification leaves Notification Center", async () => {
        let presented = [note('b1', 10, { workspaceId: BETA, link: '/chats/9', tag: '9' })];
        const inbox = createPresentedInbox({ presented: async () => presented });
        expect((await inbox.read()).entries.map((entry) => entry.id)).toEqual(['b1']);
        presented = [];
        expect((await inbox.read()).entries.map((entry) => entry.id)).toEqual(['b1']);
    });
});

describe('the presented inbox under the drain', () => {
    // A notification from a minute ago, as iOS dates it; the drain's clock is ms.
    const nowMs = 1_798_000_000_000;
    const recent = nowMs / 1000 - 60;

    function drainOver(presented: () => NotificationLike[], open: { id: string | null }) {
        const inbox = createPresentedInbox({ presented: async () => presented() });
        const pulls: { workspaceId: string; pulls: InboxPulls }[] = [];
        const drain = createInboxDrain({
            read: () => inbox.read(),
            remove: (ids) => inbox.remove(ids),
            open: () => open.id,
            known: async (id) => id === ACME || id === BETA,
            pull: (workspaceId, next) => pulls.push({ workspaceId, pulls: next }),
            now: () => nowMs,
        });
        return { inbox, drain, pulls };
    }

    it("pulls another workspace's recent push once it opens, though it was dismissed meanwhile", async () => {
        let presented = [note('b1', recent, { workspaceId: BETA, link: '/chats/9', tag: '9' })];
        const open = { id: ACME as string | null };
        const { drain, pulls } = drainOver(() => presented, open);
        await drain.drain();
        expect(pulls).toEqual([]);
        presented = [];
        open.id = BETA;
        await drain.drain();
        expect(pulls).toEqual([
            { workspaceId: BETA, pulls: { conversations: ['9'], shell: true, invites: false, approvals: [] } },
        ]);
        await drain.drain();
        expect(pulls).toHaveLength(1);
    });

    it('pulls a tapped push that was never in the delivered list', async () => {
        const open = { id: BETA as string | null };
        const { inbox, drain, pulls } = drainOver(() => [], open);
        inbox.receive(note('t1', recent, { workspaceId: BETA, link: '/chats/4', tag: '4' }));
        await drain.drain();
        expect(pulls.map((each) => each.pulls.conversations)).toEqual([['4']]);
    });
});
